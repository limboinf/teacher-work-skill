#!/usr/bin/env python3
"""合并离线 SQLite 工作台；默认 dry-run，仅输出计数，不输出业务内容或哈希。

先停目标 API/worker，再将两份源数据库及图片复制到隔离目录。源目录保留原始
相对布局；SQLite 处于 WAL 模式时用 SQLite backup API 导出一致快照，不只复制
主 .sqlite3 文件。本工具以只读方式打开源，不改源 schema，不搬运 session、
audit、login attempts、queue 或 service_state。

例（原 image_path 为 /Users/example/old-workbench/batches/...）：
  python3 deploy/migrate_local_data.py --target-db /srv/workbench/batches.sqlite3 \
    --target-root /srv/workbench \
    --source /staging/old/batches.sqlite3 /staging/old /Users/example/old-workbench \
    --source /staging/new/batches.sqlite3 /staging/new /Users/example/new-workbench
确认 dry-run 计数后用完全相同参数加 --apply。第三个 source 参数为原始根目录，
无需改写时填 -。目标库必须已存在；支持旧批次 schema 和当前多租户 schema。

apply 自动在目标根 migration-backups/ 下用 SQLite backup 生成权限 0600 的
迁移前备份（含账号哈希/历史数据，按敏感备份保管）。所有数据库变更一次提交；
任何主键重叠（包括相同记录）、大小写不敏感账号冲突、学校名称冲突、归属不完整、
未知字段或不安全图片路径均终止。不会覆盖目标图片，也不会推断历史批次归属。
新批次目录、图片和首次创建的 worker 锁继承目标根目录 uid/gid，支持 root 执行
后由独立服务用户读取；备份目录/文件仍只允许执行迁移的用户访问。
失败可能留下不被数据库引用的新图片，可在停机核对后删除；不会留下半提交关系。
回滚时停服务，用 SQLite backup 将备份恢复到目标库，勿在有 WAL 时直接覆盖文件。
已成功迁移不可直接重跑：重复 ID 会拒绝，先查目标与备份再决定下一步。
"""
from __future__ import annotations

import argparse
from contextlib import ExitStack, closing, contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import uuid


class MigrationError(Exception):
    """不含账号、密码哈希、图片名或学生数据的安全错误。"""


@dataclass(frozen=True)
class Source:
    db_path: Path
    root: Path
    original_root: Path | None = None


@dataclass
class Summary:
    applied: bool
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(
        ("auth_schools", "auth_users", "auth_memberships", "batches", "pages", "images"), 0))
    backup: str | None = None


BATCH_BASE = ("id", "title", "created_at", "mode")
BATCH_OWNER = ("school_id", "owner_user_id")
BATCH_PROFILE = ("subject", "grade", "task_type", "engine")
PAGE_BASE = ("id", "batch_id", "position", "name", "image_path", "width", "height",
             "status", "job_id", "error", "result", "reviewed")
PROGRESS = ("question_count", "cloud_status", "submitted_at", "finished_at")
AUTH_COLUMNS = {
    "auth_schools": ("id", "name", "status", "created_at"),
    "auth_users": ("id", "username", "display_name", "password_hash", "platform_admin",
                   "status", "must_change_password", "created_at"),
    "auth_memberships": ("user_id", "school_id", "role", "status"),
}
AUTH_DDL = (
    "CREATE TABLE IF NOT EXISTS auth_schema_versions(version INTEGER PRIMARY KEY, applied_at REAL NOT NULL)",
    """CREATE TABLE IF NOT EXISTS auth_schools(id TEXT PRIMARY KEY, name TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')), created_at REAL NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS auth_users(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
       display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
       platform_admin INTEGER NOT NULL DEFAULT 0 CHECK(platform_admin IN (0,1)),
       status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
       must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)), created_at REAL NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS auth_memberships(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
       school_id TEXT NOT NULL REFERENCES auth_schools(id), role TEXT NOT NULL CHECK(role IN ('teacher','school_admin')),
       status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')), UNIQUE(user_id,school_id))""",
    """CREATE TABLE IF NOT EXISTS auth_sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id),
       created_at REAL NOT NULL, expires_at REAL NOT NULL, revoked_at REAL)""",
    "CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id)",
    """CREATE TABLE IF NOT EXISTS auth_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT, created_at REAL NOT NULL,
       actor_user_id TEXT, action TEXT NOT NULL, target_id TEXT, details TEXT NOT NULL DEFAULT '{}')""",
    """CREATE TABLE IF NOT EXISTS auth_login_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,
       created_at REAL NOT NULL, username_hash TEXT NOT NULL, ip_hash TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS auth_attempt_time ON auth_login_attempts(created_at)",
)
SAFE_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")


def _connect(path: Path, *, readonly: bool = False) -> sqlite3.Connection:
    db = sqlite3.connect(path.as_uri() + ("?mode=ro" if readonly else "?mode=rw"), uri=True, timeout=5)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def _columns(db: sqlite3.Connection, table: str) -> set[str]:
    # table names are exclusively constants defined above.
    kind = db.execute("SELECT type FROM sqlite_master WHERE name=?", (table,)).fetchone()
    if not kind:
        return set()
    if kind[0] != "table":
        raise MigrationError("schema 包含不支持的视图")
    return {row["name"] for row in db.execute(f'PRAGMA table_info("{table}")')}


def _check_columns(db, table, required, optional=()):
    columns = _columns(db, table)
    if not set(required) <= columns or columns - set(required) - set(optional):
        raise MigrationError(f"{table} schema 不受支持（缺少必要字段或含未知字段）")
    pk = "user_id" if table == "auth_memberships" else "id"
    primary = [row["name"] for row in db.execute(f'PRAGMA table_info("{table}")') if row["pk"]]
    if primary != [pk]:
        raise MigrationError(f"{table} 主键 schema 不受支持")
    return columns


def _check_schema(db, *, target=False):
    has_batches = bool(_columns(db, "batches"))
    has_pages = bool(_columns(db, "pages"))
    if has_batches != has_pages or (target and not has_batches):
        raise MigrationError("工作台 schema 不完整")
    if has_batches:
        columns = _check_columns(db, "batches", BATCH_BASE, BATCH_OWNER + BATCH_PROFILE)
        if len(columns & set(BATCH_OWNER)) not in (0, 2):
            raise MigrationError("批次归属 schema 不完整")
        _check_columns(db, "pages", PAGE_BASE, PROGRESS)
    auth = [bool(_columns(db, table)) for table in AUTH_COLUMNS]
    auxiliaries = ("auth_schema_versions", "auth_sessions", "auth_audit_logs", "auth_login_attempts")
    if (any(auth) and not all(auth)) or (not all(auth) and any(_columns(db, table) for table in auxiliaries)):
        raise MigrationError("账号 schema 不完整")
    if all(auth):
        for table, columns in AUTH_COLUMNS.items():
            _check_columns(db, table, columns)
        if _columns(db, "auth_schema_versions") != {"version", "applied_at"}:
            raise MigrationError("账号 schema 版本表缺失或不受支持")
        versions = [row[0] for row in db.execute("SELECT version FROM auth_schema_versions")]
        if versions != [1]:
            raise MigrationError("账号 schema 版本不受支持")
    if not has_batches and not all(auth):
        raise MigrationError("源数据库没有受支持的数据表")
    if db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise MigrationError("SQLite 完整性检查失败")
    _validate_source_relations(db, has_batches=has_batches, has_auth=all(auth))
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise MigrationError("SQLite 外键检查失败")
    return has_batches, all(auth)


def _validate_source_relations(db, *, has_batches, has_auth):
    # Check each source independently: missing source parents may never silently
    # bind to unrelated rows that happen to exist in the target or another source.
    if has_batches and db.execute("""SELECT 1 FROM pages p LEFT JOIN batches b ON p.batch_id=b.id
            WHERE b.id IS NULL LIMIT 1""").fetchone():
        raise MigrationError("源页面引用了不存在的源批次")
    if has_auth and db.execute("""SELECT 1 FROM auth_memberships m
            LEFT JOIN auth_users u ON u.id=m.user_id LEFT JOIN auth_schools s ON s.id=m.school_id
            WHERE u.id IS NULL OR s.id IS NULL LIMIT 1""").fetchone():
        raise MigrationError("源成员引用了不存在的源学校或账号")
    if not has_batches or "school_id" not in _columns(db, "batches"):
        return
    owned = db.execute("SELECT 1 FROM batches WHERE school_id IS NOT NULL OR owner_user_id IS NOT NULL LIMIT 1").fetchone()
    if owned and not has_auth:
        raise MigrationError("源批次含归属但源账号表缺失")
    if owned and db.execute("""SELECT 1 FROM batches b LEFT JOIN auth_memberships m ON b.owner_user_id=m.user_id
            WHERE (b.school_id IS NULL)!=(b.owner_user_id IS NULL)
            OR (b.school_id IS NOT NULL AND (m.user_id IS NULL OR m.school_id!=b.school_id)) LIMIT 1""").fetchone():
        raise MigrationError("源批次学校与源账号归属不一致")


def _initialize_target(db):
    columns = _columns(db, "batches")
    for name in BATCH_OWNER + BATCH_PROFILE:
        if name not in columns:
            db.execute(f"ALTER TABLE batches ADD COLUMN {name} TEXT")
    columns = _columns(db, "pages")
    for name in PROGRESS:
        if name not in columns:
            kind = "INTEGER" if name == "question_count" else "TEXT"
            db.execute(f"ALTER TABLE pages ADD COLUMN {name} {kind}")
    db.execute("CREATE INDEX IF NOT EXISTS batches_owner_idx ON batches(school_id,owner_user_id)")
    db.execute("CREATE INDEX IF NOT EXISTS batches_subject_grade_idx ON batches(subject,grade)")
    for statement in AUTH_DDL:
        db.execute(statement)
    db.execute("INSERT OR IGNORE INTO auth_schema_versions VALUES(1,?)", (datetime.now(timezone.utc).timestamp(),))


def _validate_relations(db):
    if db.execute("""SELECT 1 FROM pages p LEFT JOIN batches b ON p.batch_id=b.id WHERE b.id IS NULL LIMIT 1""").fetchone():
        raise MigrationError("页面引用了不存在的批次")
    if db.execute("""SELECT 1 FROM batches b LEFT JOIN auth_memberships m ON b.owner_user_id=m.user_id
        WHERE (b.school_id IS NULL)!=(b.owner_user_id IS NULL)
        OR (b.school_id IS NOT NULL AND (m.user_id IS NULL OR m.school_id!=b.school_id)) LIMIT 1""").fetchone():
        raise MigrationError("批次学校与账号归属不一致")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise MigrationError("合并后外键检查失败")


def _insert(db, table, row):
    pk = "user_id" if table == "auth_memberships" else "id"
    if not isinstance(row[pk], str) or not SAFE_ID.fullmatch(row[pk]):
        raise MigrationError(f"{table} 含不受支持的 ID")
    if db.execute(f'SELECT 1 FROM "{table}" WHERE "{pk}"=?', (row[pk],)).fetchone():
        raise MigrationError(f"{table} 主键冲突；不会覆盖或合并现有记录")
    if table == "auth_users":
        if not isinstance(row["username"], str) or row["username"] != row["username"].strip():
            raise MigrationError("账号格式不受支持")
        usernames = (r[0].casefold() for r in db.execute("SELECT username FROM auth_users"))
        if row["username"].casefold() in usernames:
            raise MigrationError("账号或邮箱冲突；需要人工核对身份")
    if table == "auth_schools":
        if not isinstance(row["name"], str) or not row["name"].strip():
            raise MigrationError("学校名称格式不受支持")
        names = (r[0].strip().casefold() for r in db.execute("SELECT name FROM auth_schools"))
        if row["name"].strip().casefold() in names:
            raise MigrationError("学校名称冲突；需要人工核对学校")
    columns = tuple(row)
    db.execute(f'INSERT INTO "{table}" ({",".join(columns)}) VALUES ({",".join("?" for _ in columns)})',
               tuple(row[name] for name in columns))


def _image(source: Source, raw: str, batch_id: str, page_id: str, target_root: Path):
    if not isinstance(raw, str) or "\\" in raw or "\x00" in raw:
        raise MigrationError("图片路径格式不受支持")
    path = Path(raw)
    if ".." in path.parts:
        raise MigrationError("图片路径包含目录穿越")
    if path.is_absolute():
        anchor = source.original_root or source.root
        try:
            relative = path.relative_to(anchor)
        except ValueError:
            raise MigrationError("图片绝对路径不在声明的源根目录内") from None
    else:
        relative = path
    try:
        local = (source.root / relative).resolve(strict=True)
        local.relative_to(source.root)
    except (OSError, ValueError):
        raise MigrationError("源图片缺失或越过源根目录") from None
    if not local.is_file() or local.suffix.lower() not in {".png", ".jpg", ".jpeg", ".bmp"}:
        raise MigrationError("源图片不是受支持的普通图片文件")
    if not SAFE_ID.fullmatch(batch_id) or not SAFE_ID.fullmatch(page_id):
        raise MigrationError("图片所属 ID 不安全")
    destination = target_root / "batches" / batch_id / f"{page_id}{local.suffix.lower()}"
    for parent in [destination, *destination.parents]:
        if parent == target_root:
            break
        if parent.is_symlink() or (parent == destination and parent.exists()):
            raise MigrationError("目标图片路径已存在或包含符号链接")
        if parent.exists() and parent != destination and not parent.is_dir():
            raise MigrationError("目标图片目录被普通文件占用")
    with local.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").digest()
    return local, destination, digest


def _merge(db, sources, target_root, summary):
    images = []
    for source, source_db, has_batches, has_auth in sources:
        if has_auth:
            for table in AUTH_COLUMNS:
                for row in source_db.execute(f'SELECT * FROM "{table}"'):
                    _insert(db, table, dict(row))
                    summary.counts[table] += 1
        if not has_batches:
            continue
        for row in source_db.execute("SELECT * FROM batches"):
            batch = dict(row)
            for name in BATCH_OWNER + BATCH_PROFILE:
                batch.setdefault(name, None)
            _insert(db, "batches", batch)
            summary.counts["batches"] += 1
        for row in source_db.execute("SELECT * FROM pages"):
            page = dict(row)
            if page["image_path"]:
                item = _image(source, page["image_path"], page["batch_id"], page["id"], target_root)
                images.append(item)
                page["image_path"] = str(item[1])
            _insert(db, "pages", page)
            summary.counts["pages"] += 1
    _validate_relations(db)
    summary.counts["images"] = len(images)
    return images


def _safe_directory(root: Path, relative: Path, *, owner=None):
    current = root
    for part in relative.parts:
        current /= part
        try:
            current.mkdir(mode=0o700)
        except FileExistsError:
            pass
        else:
            if owner is not None:
                os.chown(current, *owner, follow_symlinks=False)
        if not stat.S_ISDIR(current.lstat().st_mode):
            raise MigrationError("目标目录含符号链接或普通文件")
    return current


def _copy_image(local: Path, destination: Path, digest: bytes, target_root: Path):
    root_stat = target_root.stat()
    owner = (root_stat.st_uid, root_stat.st_gid)
    _safe_directory(target_root, destination.parent.relative_to(target_root), owner=owner)
    # O_EXCL + O_NOFOLLOW prevents replacing existing files, including symlinks.
    descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    copied_digest = hashlib.sha256()
    with os.fdopen(descriptor, "wb") as output, local.open("rb") as stream:
        os.fchown(output.fileno(), *owner)
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            copied_digest.update(chunk)
            output.write(chunk)
        output.flush()
        os.fsync(output.fileno())
    if copied_digest.digest() != digest:
        raise MigrationError("源图片在迁移期间发生变化")


def _backup(target_db: Path, root: Path):
    directory = _safe_directory(root, Path("migration-backups"))
    name = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex + ".sqlite3"
    destination = directory / name
    fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    with closing(_connect(target_db, readonly=True)) as source, closing(sqlite3.connect(destination)) as backup:
        source.backup(backup)
    return str(destination)


@contextmanager
def _worker_lock(root: Path):
    try:
        descriptor = os.open(root / ".worker.lock", os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            root_stat = root.stat()
            os.fchown(descriptor, root_stat.st_uid, root_stat.st_gid)
        except BaseException:
            os.close(descriptor)
            raise
    except FileExistsError:
        descriptor = os.open(root / ".worker.lock", os.O_RDWR | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise MigrationError("目标批改 worker 正在运行；请停机后重试") from None
        yield
    finally:
        os.close(descriptor)


def migrate(target_db: Path, target_root: Path, sources: list[Source], *, apply: bool = False) -> Summary:
    """同一参数支持预演和执行。源只读；apply 时先备份、再单事务提交。"""
    try:
        return _migrate(Path(target_db), Path(target_root), sources, apply=apply)
    except MigrationError:
        raise
    except (sqlite3.Error, OSError, ValueError, TypeError):
        # sqlite3 errors can embed usernames or SQL values; do not expose them.
        raise MigrationError("迁移失败：SQLite 约束、磁盘或路径检查未通过；目标事务已回滚") from None


def _migrate(target_db, target_root, sources, *, apply):
    if not sources:
        raise MigrationError("至少需要一份源数据库")
    target_root = target_root.resolve(strict=True)
    target_db = target_db.resolve(strict=True)
    if not target_root.is_dir() or not target_db.is_file() or not target_db.is_relative_to(target_root):
        raise MigrationError("目标数据库必须位于目标根目录内且已存在")
    normalized = []
    for source in sources:
        root = Path(source.root).resolve(strict=True)
        path = Path(source.db_path).resolve(strict=True)
        original = Path(source.original_root) if source.original_root is not None else None
        if original is not None and (not original.is_absolute() or ".." in original.parts):
            raise MigrationError("原始源根目录必须是无目录穿越的绝对路径")
        if not root.is_dir() or not path.is_file() or not path.is_relative_to(root):
            raise MigrationError("源数据库必须位于声明的源根目录内")
        if path == target_db or os.path.samefile(path, target_db) or any(path == s.db_path for s in normalized):
            raise MigrationError("源数据库重复或与目标数据库相同")
        if root == target_root or root.is_relative_to(target_root) or target_root.is_relative_to(root):
            raise MigrationError("源根与目标根必须相互隔离")
        normalized.append(Source(path, root, original or Path(source.root).absolute()))
    summary = Summary(applied=apply)
    with ExitStack() as stack:
        snapshots = []
        for source in normalized:
            connection = _connect(source.db_path, readonly=True)
            stack.callback(connection.close)
            connection.execute("BEGIN")
            batch, auth = _check_schema(connection)
            snapshots.append((source, connection, batch, auth))
        if apply:
            stack.enter_context(_worker_lock(target_root))
            db = _connect(target_db)
            stack.callback(db.close)
            db.execute("BEGIN IMMEDIATE")
        else:
            # Dry-run runs exactly the same SQL on an in-memory target snapshot.
            db = sqlite3.connect(":memory:")
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            stack.callback(db.close)
            with closing(_connect(target_db, readonly=True)) as target_snapshot:
                target_snapshot.backup(db)
            db.execute("BEGIN")
        try:
            _check_schema(db, target=True)
            if apply:
                # BEGIN IMMEDIATE blocks writers, while this reader can still back up
                # the pre-migration state. Back up before SQL writes take stronger locks.
                summary.backup = _backup(target_db, target_root)
            _initialize_target(db)
            images = _merge(db, snapshots, target_root, summary)
            if apply:
                for local, destination, digest in images:
                    _copy_image(local, destination, digest, target_root)
                db.commit()
            else:
                db.rollback()
        except BaseException:
            db.rollback()
            raise
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--target-db", type=Path, required=True)
    parser.add_argument("--target-root", type=Path, required=True)
    parser.add_argument("--source", nargs=3, action="append", required=True,
                        metavar=("DB", "ROOT", "ORIGINAL_ROOT"), help="可重复；原始根无需映射时填 -")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="自动备份并执行事务；需要先停 API/worker")
    mode.add_argument("--dry-run", action="store_true", help="默认模式；仅在内存中验证，不写源或目标")
    args = parser.parse_args(argv)
    sources = [Source(Path(db), Path(root), None if original == "-" else Path(original))
               for db, root, original in args.source]
    try:
        summary = migrate(args.target_db, args.target_root, sources, apply=args.apply)
    except MigrationError as error:
        print(str(error), file=sys.stderr)
        return 1
    print(json.dumps({"mode": "apply" if summary.applied else "dry-run", "counts": summary.counts,
                      "backup": summary.backup}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
