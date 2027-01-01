"""本地批次存储和串行批改队列。"""

from __future__ import annotations

import base64
import binascii
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import shutil
import sqlite3
import statistics
import threading
import time
from types import SimpleNamespace
import uuid

from PIL import Image

from .annotations import validate_annotations
from .ingest import normalize_uploads, normalize_uploads_with_source, validate_image
from .grading_profiles import (
    GRADE_MAP,
    SUBJECT_MAP,
    TASK_TYPE_MAP,
    GradingProfile,
    NoopReviewer,
    SecondaryReviewer,
    apply_post_rules,
    reapply_post_rules,
    resolve_profile,
)
from .learning_report import build_learning_report, essay_summary, review_checklist
from .roster import ensure_schema
from .answer_key import ensure_schema as ensure_answer_key_schema
from .error_types import ERROR_TYPES, apply_error_types
from . import homework_marker as marker

SUBMIT_INTERVAL = 6.2
MAX_TITLE_LENGTH = 100
MAX_COMMENT_LENGTH = 500
# 云端任务彼此独立：按限流逐张提交，已提交的并行轮询，不必等上一张批完。
MAX_PARALLEL_POLLS = 10
# 预计耗时取同模式最近若干张的中位数；没有历史时用保守默认值。
ETA_SAMPLES = 20
DEFAULT_ETA_SECONDS = 60
# 进度字段：提交时识别出的题数、云端状态（WAIT/RUN）、提交与完成时刻。
_PROGRESS_COLUMNS = {"question_count": "INTEGER", "cloud_status": "TEXT",
                     "submitted_at": "TEXT", "finished_at": "TEXT",
                     # 多图联合批改：同一任务的页面共享一个 group id，首页为 leader
                     "joint_group": "TEXT", "joint_role": "TEXT"}
MAX_JOINT_PAGES = 6
_BATCH_PROFILE_COLUMNS = {"subject": "TEXT", "grade": "TEXT",
                          "task_type": "TEXT", "engine": "TEXT",
                          "essay_full_score": "INTEGER"}
_PAGE_FIELDS = ("id,batch_id,position,name,status,job_id,error,reviewed,image_path,"
                "width,height,student_id,submission_id,submission_page," + ",".join(_PROGRESS_COLUMNS))
_STATS = ("questions", "answers", "correct", "wrong", "partial", "unknown")
VERDICT_VALUES = (True, False, None, "partial")
_REGISTRY_LOCK = threading.RLock()
_WORKERS: dict[str, tuple[str, threading.Thread]] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _check_verdict(value) -> None:
    if value is not None and not isinstance(value, bool) and value != "partial":
        raise ValueError("判定必须为正确、错误、半对或未判定")


def _half(value) -> int | float:
    """分数精确到 0.5；整数就存整数，避免卷面出现 29.0/30。"""
    value = round(float(value) * 2) / 2
    return int(value) if value == int(value) else value


def essay_teacher_review(ai: dict, base: dict, changes: dict) -> dict:
    """把老师的修改合到当前确认值（首次为 AI 建议）上；分数截断到各项满分。

    总分：显式给的总分优先；改了分项就按分项求和；都没动就沿用。
    等级：显式给的优先；有满分时按总分比例重算；否则沿用。
    """
    full = ai.get("full_score")
    overrides = {}
    for item in changes.get("dimensions") or []:
        if isinstance(item, dict) and item.get("name") is not None:
            overrides[str(item["name"])] = item.get("score")
    base_dims = {str(d.get("name")): d for d in base.get("dimensions") or [] if isinstance(d, dict)}
    dims = []
    for dim in ai.get("dimensions") or []:
        name = str(dim.get("name"))
        score = overrides[name] if name in overrides else base_dims.get(name, dim).get("score")
        if dim.get("max") is None or not isinstance(score, (int, float)) or isinstance(score, bool):
            score = None
        else:
            score = _half(max(0, min(dim["max"], float(score))))
        dims.append({"name": dim.get("name"), "max": dim.get("max"), "score": score,
                     "comment": dim.get("comment", "")})
    total = changes.get("total", base.get("total"))
    if total is not None and (isinstance(total, bool) or not isinstance(total, (int, float))
                              or full is None or not 0 <= total <= full):
        raise ValueError(f"总分须为 0 到 {full} 之间的数字")
    if "total" not in changes and overrides and all(d["score"] is not None for d in dims):
        total = sum(d["score"] for d in dims)
    if total is not None:
        total = _half(total)
    level = str(changes.get("level") or base.get("level") or "").strip()
    if len(level) > 20:
        raise ValueError("等级不能超过 20 个字")
    if "level" not in changes and full and total is not None:
        ratio = total / full
        level = ("优", "良", "中", "待提高")[0 if ratio >= 0.85 else 1 if ratio >= 0.7 else 2 if ratio >= 0.6 else 3]
    comment = str(changes.get("comment", base.get("comment")) or "").strip()
    if len(comment) > 2000:
        raise ValueError("评语不能超过 2000 个字")
    return {"status": "done", "source": "teacher", "full_score": full, "total": total,
            "level": level or None, "dimensions": dims, "comment": comment,
            "ai_total": ai.get("total"), "ai_level": ai.get("level"), "confirmed_at": _now()}


def _recount(result: dict) -> dict:
    """四态汇总（含半对）并补每题/每页分值；委托 homework_marker.recount 保持与 CLI 一致。"""
    return marker.recount(result)


def _validate_image(data: bytes) -> tuple[str, int, int]:
    """兼容旧调用：只校验单张图片，返回 (扩展名, 宽, 高)。完整预处理见 ingest.normalize_uploads。"""
    ext, _, width, height = validate_image(data)
    return ext, width, height


class BatchService:
    """SQLite 是任务真相来源；进程锁保证同一根目录最多一个执行者。"""

    def __init__(self, root: Path, *, secondary_reviewer: SecondaryReviewer | None = None):
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "batches.sqlite3"
        self.secondary_reviewer: SecondaryReviewer = secondary_reviewer or NoopReviewer()
        # 批次到达终态时回调（Webhook 等）；签名为 (batch_id, event, batch_dict)
        self.batch_hooks: list = []
        with self._db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS batches (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL,
                    created_at TEXT NOT NULL, mode TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS pages (
                    id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id),
                    position INTEGER NOT NULL, name TEXT NOT NULL, image_path TEXT,
                    width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL, job_id TEXT, error TEXT, result TEXT,
                    reviewed INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(batch_id, position)
                );
                CREATE TABLE IF NOT EXISTS batch_queue (
                    batch_id TEXT PRIMARY KEY REFERENCES batches(id),
                    enqueued_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS service_state (
                    key TEXT PRIMARY KEY, value TEXT NOT NULL
                );
            """)
            batch_columns = {row["name"] for row in db.execute("PRAGMA table_info(batches)")}
            for column in ("school_id", "owner_user_id"):
                if column not in batch_columns:
                    db.execute(f"ALTER TABLE batches ADD COLUMN {column} TEXT")
            for name, kind in _BATCH_PROFILE_COLUMNS.items():
                if name not in batch_columns:
                    db.execute(f"ALTER TABLE batches ADD COLUMN {name} {kind}")
            db.execute("CREATE INDEX IF NOT EXISTS batches_owner_idx ON batches(school_id, owner_user_id)")
            db.execute("CREATE INDEX IF NOT EXISTS batches_subject_grade_idx ON batches(subject, grade)")
            existing = {row["name"] for row in db.execute("PRAGMA table_info(pages)")}
            for name, kind in _PROGRESS_COLUMNS.items():
                if name not in existing:
                    db.execute(f"ALTER TABLE pages ADD COLUMN {name} {kind}")
        # 班级/学生表与批次、页面的归属列（名单功能）；标准答案批改的表与列
        with self._db() as db:
            ensure_schema(db)
            ensure_answer_key_schema(db)
        # 只在能取得执行锁时恢复，避免 rerun 将仍在运行的提交误判为中断。
        lock = self._try_execution_lock()
        if lock is not None:
            try:
                self._recover_interrupted()
            finally:
                self._release_execution_lock(lock)
        self._kick_queue()

    @contextmanager
    def _db(self):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=30000")
        try:
            with db:
                yield db
        finally:
            db.close()

    def _try_execution_lock(self):
        lock = (self.root / ".worker.lock").open("a+")
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            return None
        return lock

    @staticmethod
    def _release_execution_lock(lock):
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        lock.close()

    def _recover_interrupted(self):
        with self._db() as db:
            db.execute("""UPDATE pages SET status='uncertain', error=?
                WHERE status='submitting' AND (job_id IS NULL OR job_id='')""",
                       ("提交时进程中断，是否已计费未知。请确认后明确重新提交。",))
            db.execute("""UPDATE pages SET status='timeout', error=?
                WHERE status IN ('submitting','polling') AND job_id IS NOT NULL AND job_id!=''""",
                       ("上次查询中断，可继续查询原任务。",))

    @staticmethod
    def _enrich_batch(batch: dict) -> dict:
        subject = batch.get("subject")
        grade = batch.get("grade")
        task_type = batch.get("task_type") or "general"
        engine = batch.get("engine") or ("essay_mark" if task_type == "essay" else "question_mark")
        sub_info = SUBJECT_MAP.get(subject or "")
        grade_info = GRADE_MAP.get(grade or "")
        task_info = TASK_TYPE_MAP.get(task_type)
        profile_summary = None
        if sub_info and grade_info:
            try:
                step_override = True if batch.get("mode") == "step" else False if batch.get("mode") == "standard" else None
                profile_summary = resolve_profile(subject, grade, task_type, step_correction=step_override).summary
            except ValueError:
                profile_summary = None
        return {
            **batch,
            "subject": subject,
            "subject_label": sub_info["label"] if sub_info else None,
            "grade": grade,
            "grade_label": grade_info["label"] if grade_info else None,
            "stage": grade_info["stage"] if grade_info else None,
            "stage_label": grade_info["stage_label"] if grade_info else None,
            "task_type": task_type,
            "task_type_label": task_info["label"] if task_info else None,
            "engine": engine,
            "profile_summary": profile_summary,
        }

    def create_batch(self, title: str, uploads: list[tuple[str, bytes]],
                     step_correction: bool | None = None, *,
                     subject: str | None = None, grade: str | None = None,
                     task_type: str = "general",
                     essay_full_score: int | None = None,
                     class_id: str | None = None,
                     student_ids: list[str | None] | None = None,
                     school_id: str | None = None,
                     owner_user_id: str | None = None) -> str:
        if (school_id is None) != (owner_user_id is None):
            raise ValueError("批次归属不完整")
        if not uploads:
            raise ValueError("请至少上传一张图片")
        if student_ids is not None and len(student_ids) != len(uploads):
            raise ValueError("学生归属数量与上传文件数量不一致")
        if essay_full_score is not None and not (isinstance(essay_full_score, int)
                                                 and 1 <= essay_full_score <= 150):
            raise ValueError("作文满分须为 1–150 的整数")
        profile: GradingProfile | None = None
        if subject is not None or grade is not None or (task_type and task_type != "general"):
            profile = resolve_profile(subject or "", grade or "", task_type, step_correction=step_correction)
            mode = "essay" if profile.engine == "essay_mark" else ("step" if profile.step_correction else "standard")
            stored_subject = profile.subject
            stored_grade = profile.grade
            stored_task_type = profile.task_type
            stored_engine = profile.engine
            stored_full_score = essay_full_score if profile.engine == "essay_mark" else None
        else:
            mode = "step" if bool(step_correction) else "standard"
            stored_subject = None
            stored_grade = None
            stored_task_type = "general"
            stored_engine = "question_mark"
            stored_full_score = None
        # PDF 自动拆页、EXIF 方向烘进像素、伪装扩展名按真实格式落盘；PDF 拆页继承原文件学生归属
        validated = [
            (source_index, name, data, (ext, width, height))
            for source_index, name, data, ext, width, height in normalize_uploads_with_source(uploads)
        ]
        batch_id = uuid.uuid4().hex
        directory = self.root / "batches" / batch_id
        directory.mkdir(parents=True)
        try:
            with self._db() as db:
                db.execute("""INSERT INTO batches
                    (id,title,created_at,mode,school_id,owner_user_id,subject,grade,task_type,engine,
                     essay_full_score,class_id)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                           (batch_id, title.strip() or "未命名批次", _now(),
                            mode, school_id, owner_user_id,
                            stored_subject, stored_grade, stored_task_type, stored_engine,
                            stored_full_score, class_id or None))
                for position, (source_index, name, data, (ext, width, height)) in enumerate(validated):
                    page_id = uuid.uuid4().hex
                    path = directory / f"{page_id}{ext}"
                    path.write_bytes(data)
                    page_student_id = (student_ids[source_index] or None) if student_ids is not None else None
                    db.execute("""INSERT INTO pages
                        (id,batch_id,position,name,image_path,width,height,status,student_id)
                        VALUES (?,?,?,?,?,?,?,'pending',?)""",
                               (page_id, batch_id, position, name,
                                str(path), width, height, page_student_id))
        except Exception:
            shutil.rmtree(directory)
            raise
        return batch_id

    def import_results(self, title: str, named_results: list[tuple[str, dict]]) -> str:
        if not named_results:
            raise ValueError("没有可导入的批改结果")
        batch_id = uuid.uuid4().hex
        with self._db() as db:
            db.execute("INSERT INTO batches (id,title,created_at,mode) VALUES (?,?,?,?)",
                       (batch_id, title.strip() or "导入批次", _now(), "imported"))
            for position, (name, source) in enumerate(named_results):
                result = _recount(json.loads(json.dumps(source, ensure_ascii=False)))
                result.setdefault("pages", [])
                failed = bool(result.get("error")) or result.get("status") == "FAIL"
                error = "导入的批改结果包含失败页" if failed else None
                db.execute("""INSERT INTO pages
                    (id,batch_id,position,name,status,error,result) VALUES (?,?,?,?,?,?,?)""",
                           (uuid.uuid4().hex, batch_id, position, name,
                            "failed" if failed else "done", error,
                            json.dumps(result, ensure_ascii=False)))
        return batch_id

    def list_batches(self, *, school_id: str | None = None,
                     owner_user_id: str | None = None,
                     subject: str | None = None,
                     grade: str | None = None,
                     class_id: str | None = None) -> list[dict]:
        if (school_id is None) != (owner_user_id is None):
            raise ValueError("批次归属不完整")
        clauses: list[str] = []
        params: list = []
        if school_id is not None:
            clauses.append("b.school_id=? AND b.owner_user_id=?")
            params.extend((school_id, owner_user_id))
        return self._list_batches_filtered(clauses, params, subject=subject, grade=grade, class_id=class_id)

    def list_school_batches(self, school_id: str, *,
                            subject: str | None = None,
                            grade: str | None = None,
                            class_id: str | None = None) -> list[dict]:
        if not school_id:
            raise ValueError("学校归属不完整")
        return self._list_batches_filtered(
            ["b.school_id=? AND b.owner_user_id IS NOT NULL"], [school_id],
            subject=subject, grade=grade, class_id=class_id,
        )

    def _list_batches_filtered(self, clauses: list[str], params: list, *,
                               subject: str | None = None,
                               grade: str | None = None,
                               class_id: str | None = None) -> list[dict]:
        if subject:
            sub = subject.strip().lower()
            if sub not in SUBJECT_MAP:
                raise ValueError("无效的学科筛选条件")
            clauses.append("b.subject=?")
            params.append(sub)
        if grade:
            grd = grade.strip().lower()
            if grd not in GRADE_MAP:
                raise ValueError("无效的年级筛选条件")
            clauses.append("b.grade=?")
            params.append(grd)
        if class_id:
            cid = class_id.strip()
            if cid == "unassigned":
                clauses.append("(b.class_id IS NULL OR b.class_id='')")
            else:
                clauses.append("b.class_id=?")
                params.append(cid)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return self._list_batches(where, tuple(params))

    def _list_batches(self, where: str, params: tuple) -> list[dict]:
        with self._db() as db:
            rows = db.execute(f"""SELECT b.*, COUNT(p.id) AS total,
                COALESCE(SUM(p.status='done'), 0) AS done,
                COALESCE(SUM(p.status IN ('failed','uncertain')), 0) AS failed,
                COALESCE(SUM(p.status IN ('pending','submitting','polling','timeout')), 0) AS pending,
                COALESCE(SUM(p.status='done' AND p.reviewed=0), 0) AS unreviewed_count,
                COUNT(DISTINCT CASE WHEN p.student_id IS NOT NULL AND p.student_id!='' THEN p.student_id END) AS submitted_count
                FROM batches b LEFT JOIN pages p ON p.batch_id=b.id
                {where} GROUP BY b.id ORDER BY b.created_at DESC""", params).fetchall()
        return [self._enrich_batch(dict(row)) for row in rows]

    def require_batch_owner(self, batch_id: str, school_id: str, user_id: str) -> None:
        with self._db() as db:
            row = db.execute("SELECT 1 FROM batches WHERE id=? AND school_id=? AND owner_user_id=?",
                             (batch_id, school_id, user_id)).fetchone()
        if row is None:
            raise ValueError("批次不存在")

    def require_page_owner(self, page_id: str, school_id: str, user_id: str) -> None:
        with self._db() as db:
            row = db.execute("""SELECT 1 FROM pages p JOIN batches b ON b.id=p.batch_id
                                WHERE p.id=? AND b.school_id=? AND b.owner_user_id=?""",
                             (page_id, school_id, user_id)).fetchone()
        if row is None:
            raise ValueError("作业页不存在")

    def get_school_batch(self, batch_id: str, school_id: str) -> dict:
        if not school_id:
            raise ValueError("学校归属不完整")
        with self._db() as db:
            row = db.execute("SELECT owner_user_id FROM batches WHERE id=? AND school_id=? AND owner_user_id IS NOT NULL",
                             (batch_id, school_id)).fetchone()
        if row is None:
            raise ValueError("批次不存在")
        return self.get_batch(batch_id, school_id=school_id, owner_user_id=row["owner_user_id"])

    def require_page_school(self, page_id: str, school_id: str) -> None:
        if not school_id:
            raise ValueError("学校归属不完整")
        with self._db() as db:
            row = db.execute("""SELECT 1 FROM pages p JOIN batches b ON b.id=p.batch_id
                WHERE p.id=? AND b.school_id=? AND b.owner_user_id IS NOT NULL""",
                (page_id, school_id)).fetchone()
        if row is None:
            raise ValueError("作业页不存在")

    def get_batch(self, batch_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        with self._db() as db:
            if school_id is not None and owner_user_id is not None:
                row = db.execute("SELECT * FROM batches WHERE id=? AND school_id=? AND owner_user_id=?",
                                 (batch_id, school_id, owner_user_id)).fetchone()
            elif school_id is None and owner_user_id is None:
                row = db.execute("SELECT * FROM batches WHERE id=?", (batch_id,)).fetchone()
            else:
                raise ValueError("批次归属不完整")
            if row is None:
                raise ValueError("批次不存在")
            pages = [dict(p) for p in db.execute(f"""SELECT {_PAGE_FIELDS} FROM pages
                WHERE batch_id=? ORDER BY position""", (batch_id,))]
        for page in pages:
            page["reviewed"] = bool(page["reviewed"])
        return {**self._enrich_batch(dict(row)), "pages": pages, "total": len(pages),
                "eta_seconds": self._eta_seconds(row["mode"], school_id=school_id, owner_user_id=owner_user_id),
                "done": sum(p["status"] == "done" for p in pages),
                "failed": sum(p["status"] in {"failed", "uncertain"} for p in pages),
                "pending": sum(p["status"] in {"pending", "submitting", "polling", "timeout"}
                               for p in pages)}

    def get_page(self, page_id: str) -> dict:
        with self._db() as db:
            row = db.execute(f"SELECT {_PAGE_FIELDS} FROM pages WHERE id=?",
                             (page_id,)).fetchone()
        if row is None:
            raise ValueError("作业页不存在")
        return {**dict(row), "reviewed": bool(row["reviewed"])}

    def _eta_seconds(self, mode: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> int:
        """同模式最近完成页的提交→完成耗时中位数，供前端估算剩余时间。"""
        with self._db() as db:
            scope = " AND b.school_id=? AND b.owner_user_id=?" if school_id is not None else ""
            params = (mode, school_id, owner_user_id, ETA_SAMPLES) if school_id is not None else (mode, ETA_SAMPLES)
            rows = db.execute(f"""SELECT p.submitted_at, p.finished_at FROM pages p
                JOIN batches b ON b.id=p.batch_id
                WHERE b.mode=? AND p.status='done' AND p.submitted_at IS NOT NULL
                  AND p.finished_at IS NOT NULL {scope}
                ORDER BY p.finished_at DESC LIMIT ?""", params).fetchall()
        durations = [(datetime.fromisoformat(r["finished_at"])
                      - datetime.fromisoformat(r["submitted_at"])).total_seconds() for r in rows]
        return round(statistics.median(durations)) if durations else DEFAULT_ETA_SECONDS

    def get_result(self, page_id: str) -> dict | None:
        with self._db() as db:
            row = db.execute("SELECT result FROM pages WHERE id=?", (page_id,)).fetchone()
        return json.loads(row["result"]) if row and row["result"] else None

    def _update(self, page_id: str, **fields):
        # 调用者仅传代码内固定字段；所有用户数据均使用 SQL 参数。
        with self._db() as db:
            db.execute(f"UPDATE pages SET {','.join(k + '=?' for k in fields)} WHERE id=?",
                       (*fields.values(), page_id))

    def enqueue(self, batch_id: str) -> bool:
        """Persist a request before starting work, so a busy worker never loses it."""
        self.get_batch(batch_id)
        with self._db() as db:
            db.execute("INSERT OR IGNORE INTO batch_queue(batch_id,enqueued_at) VALUES (?,?)",
                       (batch_id, _now()))
        self._kick_queue()
        return self.is_running(batch_id)

    def _kick_queue(self) -> None:
        key = str(self.root)
        with _REGISTRY_LOCK:
            current = _WORKERS.get(key)
            if current and current[1].is_alive() and current[1] is not threading.current_thread():
                return
            lock = self._try_execution_lock()
            if lock is None:
                return
            try:
                with self._db() as db:
                    row = db.execute("SELECT batch_id FROM batch_queue ORDER BY enqueued_at, batch_id LIMIT 1").fetchone()
                    if row is None:
                        self._release_execution_lock(lock)
                        return
                    batch_id = row["batch_id"]
                    db.execute("INSERT OR REPLACE INTO service_state VALUES ('active_batch',?)", (batch_id,))
                worker = threading.Thread(target=self._run, args=(batch_id, lock),
                                          name=f"批改-{batch_id[:8]}", daemon=True)
                _WORKERS[key] = (batch_id, worker)
                worker.start()
            except Exception:
                self._release_execution_lock(lock)
                raise

    def start(self, batch_id: str) -> bool:
        self.get_batch(batch_id)
        key = str(self.root)
        with _REGISTRY_LOCK:
            existing = _WORKERS.get(key)
            if existing and existing[1].is_alive():
                return existing[0] == batch_id
            lock = self._try_execution_lock()
            if lock is None:
                # 其它进程负责执行；当前批次是否活跃可从持久状态判断。
                return self.is_running(batch_id)
            self._recover_interrupted()
            with self._db() as db:
                db.execute("INSERT OR REPLACE INTO service_state VALUES ('active_batch',?)",
                           (batch_id,))
            worker = threading.Thread(target=self._run, args=(batch_id, lock),
                                      name=f"批改-{batch_id[:8]}", daemon=True)
            _WORKERS[key] = (batch_id, worker)
            try:
                worker.start()
            except Exception:
                _WORKERS.pop(key, None)
                self._release_execution_lock(lock)
                raise
            return True

    def is_running(self, batch_id: str) -> bool:
        with _REGISTRY_LOCK:
            existing = _WORKERS.get(str(self.root))
            if existing and existing[1].is_alive():
                return existing[0] == batch_id
        lock = self._try_execution_lock()
        if lock is not None:
            self._release_execution_lock(lock)
            return False
        with self._db() as db:
            row = db.execute("SELECT value FROM service_state WHERE key='active_batch'").fetchone()
        return bool(row and row["value"] == batch_id)

    def update_batch_profile(self, batch_id: str, *, grade: str,
                             school_id: str | None = None,
                             owner_user_id: str | None = None) -> dict:
        """原地修改批次年级并本地重算已完成页的规则（不重新调云端）。"""
        if (school_id is None) != (owner_user_id is None):
            raise ValueError("批次归属不完整")
        with _REGISTRY_LOCK, self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            if school_id is not None:
                row = db.execute(
                    "SELECT * FROM batches WHERE id=? AND school_id=? AND owner_user_id=?",
                    (batch_id, school_id, owner_user_id),
                ).fetchone()
            else:
                row = db.execute("SELECT * FROM batches WHERE id=?", (batch_id,)).fetchone()
            if row is None:
                raise ValueError("批次不存在")
            if self.is_running(batch_id):
                raise ValueError("批次正在批改中，请等待完成后再切换年级")
            batch = dict(row)
            subject = batch.get("subject")
            if not subject:
                raise ValueError("历史导入批次未绑定学科，不支持切换年级")
            task_type = batch.get("task_type") or "general"
            step_override = True if batch.get("mode") == "step" else False if batch.get("mode") == "standard" else None
            profile = resolve_profile(subject, grade, task_type, step_correction=step_override)
            if profile.engine != (batch.get("engine") or "question_mark"):
                raise ValueError("不支持在常规批改与作文批改之间切换")

            db.execute("UPDATE batches SET grade=? WHERE id=?", (profile.grade, batch_id))
            pages = db.execute("SELECT id, status, result FROM pages WHERE batch_id=?", (batch_id,)).fetchall()
            updated_pages = 0
            for page in pages:
                if page["status"] != "done" or not page["result"]:
                    continue
                result = json.loads(page["result"])
                reapply_post_rules(result, profile)
                apply_error_types(result)
                result["revision"] = result.get("revision", 0) + 1
                db.execute(
                    "UPDATE pages SET result=? WHERE id=?",
                    (json.dumps(_recount(result), ensure_ascii=False), page["id"]),
                )
                updated_pages += 1
        return {
            "batch": self.get_batch(batch_id, school_id=school_id, owner_user_id=owner_user_id),
            "profile": profile.to_dict(),
            "updated_pages": updated_pages,
        }

    def retry_page(self, page_id: str, allow_resubmit: bool = False) -> None:
        with _REGISTRY_LOCK, self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM pages WHERE id=?", (page_id,)).fetchone()
            if row is None:
                raise ValueError("图片不存在")
            if row["status"] == "done":
                return
            if self.is_running(row["batch_id"]):
                raise ValueError("批次正在执行，请等待完成后重试")
            if row["status"] == "failed" and row["job_id"] and allow_resubmit:
                if not row["image_path"]:
                    raise ValueError("此页没有可重新提交的原图")
                db.execute("""UPDATE pages SET status='pending',job_id=NULL,result=NULL,
                    error=NULL,reviewed=0,question_count=NULL,cloud_status=NULL,
                    submitted_at=NULL,finished_at=NULL WHERE id=?""", (page_id,))
                return
            if row["joint_role"] == "member" and row["joint_group"]:
                # 联合批改的成员页跟着 leader 走：把 leader 重新排队即可
                leader = db.execute("""SELECT id,status FROM pages WHERE joint_group=? AND joint_role='leader'""",
                                    (row["joint_group"],)).fetchone()
                if leader is None:
                    raise ValueError("联合批改的任务页不存在")
                db.execute("UPDATE pages SET status='joint_wait',error=NULL WHERE id=?", (page_id,))
                if leader["status"] != "done":
                    db.execute("UPDATE pages SET status='polling',error=NULL WHERE id=?", (leader["id"],))
                return
            if row["job_id"]:
                status = "polling"
            else:
                if row["status"] in {"uncertain", "submitting"} and not allow_resubmit:
                    raise ValueError("提交结果未知，必须明确确认重新提交后才能继续")
                if not row["image_path"]:
                    raise ValueError("此页没有可重新提交的原图")
                status = "pending"
            db.execute("UPDATE pages SET status=?,error=NULL WHERE id=?", (status, page_id))

    def grade_jointly(self, batch_id: str, page_ids: list[str], *, school_id: str, owner_user_id: str) -> dict:
        """把几页合成一个多图任务（ImageBase64List，AssistMarkType=0）联合批改，解决单题跨页。

        选中的页必须是同一批次、未在跑、未批改过；第一页作为 leader 提交并轮询，拿到结果后按
        云端 PageIndex 把每一页写回对应 page 行。其余页标记为 joint 状态跟随 leader。
        """
        if not 2 <= len(page_ids) <= MAX_JOINT_PAGES:
            raise ValueError(f"联合批改需要选择 2–{MAX_JOINT_PAGES} 页")
        if len(set(page_ids)) != len(page_ids):
            raise ValueError("页面重复")
        with _REGISTRY_LOCK, self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._owned_batch(db, batch_id, school_id, owner_user_id)
            if self.is_running(batch_id):
                raise ValueError("批次正在执行，请等待完成后再联合批改")
            rows = []
            for page_id in page_ids:
                row = db.execute(f"SELECT {_PAGE_FIELDS} FROM pages WHERE id=? AND batch_id=?",
                                 (page_id, batch_id)).fetchone()
                if row is None:
                    raise ValueError("作业页不存在")
                if row["status"] == "done":
                    raise ValueError("已批改的页面不能参与联合批改，请先重新提交")
                if not row["image_path"]:
                    raise ValueError("此页没有原图，无法联合批改")
                rows.append(dict(row))
            rows.sort(key=lambda r: r["position"])
            group = uuid.uuid4().hex
            for index, row in enumerate(rows):
                db.execute("""UPDATE pages SET status=?,job_id=NULL,result=NULL,error=NULL,reviewed=0,
                    question_count=NULL,cloud_status=NULL,submitted_at=NULL,finished_at=NULL,
                    joint_group=?,joint_role=? WHERE id=?""",
                           ("joint_wait" if index else "pending", group, "member" if index else "leader", row["id"]))
        return {"group": group, "page_ids": [r["id"] for r in rows], "running": self.enqueue(batch_id)}

    def save_review(self, page_id: str, page_index: int, question_index: int,
                    answer_index: int, is_correct: bool | None, teacher_comment: str) -> None:
        _check_verdict(is_correct)
        if min(page_index, question_index, answer_index) < 0:
            raise ValueError("题目位置不存在")
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT result,status FROM pages WHERE id=?", (page_id,)).fetchone()
            if not row or not row["result"] or row["status"] != "done":
                raise ValueError("本页尚无可复核的批改结果")
            result = json.loads(row["result"])
            try:
                answer = result["pages"][page_index]["questions"][question_index]["answers"][answer_index]
            except (KeyError, IndexError, TypeError):
                raise ValueError("题目位置不存在") from None
            answer.setdefault("ai_is_correct", answer.get("is_correct"))
            answer.update(is_correct=is_correct, teacher_comment=str(teacher_comment), reviewed=True)
            result["revision"] = result.get("revision", 0) + 1
            db.execute("UPDATE pages SET result=?,reviewed=1 WHERE id=?",
                       (json.dumps(_recount(result), ensure_ascii=False), page_id))

    def save_canvas(self, page_id: str, page_index: int, expected_revision: int,
                    annotations: list, verdicts: list, event_id: str,
                    marks: list | None = None) -> int:
        """一次事务保存卷面笔迹、改判与判定标记的摆放；过期草稿不得覆盖另一次复核。

        marks 只改卷面上勾叉的位置和显隐（answer["mark"]），不影响对错统计。
        """
        marks = [] if marks is None else marks
        if not isinstance(marks, list) or len(marks) > 2000:
            raise ValueError("标记调整内容无效")
        if not isinstance(page_index, int) or isinstance(page_index, bool) or page_index < 0:
            raise ValueError("作业页不存在")
        if not isinstance(expected_revision, int) or isinstance(expected_revision, bool) or expected_revision < 0:
            raise ValueError("批改版本无效")
        if not isinstance(event_id, str) or not event_id or len(event_id) > 100:
            raise ValueError("保存请求编号无效")
        if not isinstance(verdicts, list) or len(verdicts) > 2000:
            raise ValueError("改判内容无效")
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT result,status FROM pages WHERE id=?", (page_id,)).fetchone()
            if not row or not row["result"] or row["status"] != "done":
                raise ValueError("本页尚无可编辑的批改结果")
            result = json.loads(row["result"])
            revision = result.get("revision", 0)
            if result.get("canvas_last_event") == event_id:
                return revision
            if revision != expected_revision:
                raise ValueError("这页已有新的复核结果。当前草稿尚未保存，请重新载入已保存版本后再修改。")
            try:
                page = result["pages"][page_index]
            except (KeyError, IndexError, TypeError):
                raise ValueError("作业页不存在") from None
            cleaned = validate_annotations(annotations, page.get("width"), page.get("height"))
            seen = set()
            for change in verdicts:
                if not isinstance(change, dict):
                    raise ValueError("改判内容无效")
                qi, ai, value = change.get("question_index"), change.get("answer_index"), change.get("is_correct")
                if any(isinstance(i, bool) or not isinstance(i, int) or i < 0 for i in (qi, ai)):
                    raise ValueError("题目位置不存在")
                has_verdict = "is_correct" in change
                if has_verdict:
                    _check_verdict(value)
                confirm, comment = change.get("confirm", False), change.get("teacher_comment")
                if not isinstance(confirm, bool):
                    raise ValueError("确认标记无效")
                if comment is not None and (not isinstance(comment, str) or len(comment) > MAX_COMMENT_LENGTH):
                    raise ValueError(f"批语不能超过 {MAX_COMMENT_LENGTH} 个字")
                if not has_verdict and not confirm and comment is None and "error_type" not in change:
                    raise ValueError("改判内容无效")
                if (qi, ai) in seen:
                    raise ValueError("同一作答不能重复改判")
                seen.add((qi, ai))
                try:
                    answer = page["questions"][qi]["answers"][ai]
                except (KeyError, IndexError, TypeError):
                    raise ValueError("题目位置不存在") from None
                error_type = change.get("error_type", ...)
                if error_type is not ...:
                    if error_type is not None and error_type not in ERROR_TYPES:
                        raise ValueError("错因类别无效")
                if has_verdict:
                    answer.setdefault("ai_is_correct", answer.get("is_correct"))
                    answer["is_correct"] = value
                    # 改判后错因跟着重算；老师显式选过的错因（_error_type_touched）保留
                    if not answer.get("_error_type_touched"):
                        answer.pop("error_type", None)
                # 改判、确认都代表老师看过了：清掉系统标记，进入已复核统计
                if has_verdict or confirm:
                    answer.update(reviewed=True, needs_review=False)
                if comment is not None:
                    answer["teacher_comment"] = comment.strip()
                if error_type is not ...:
                    answer["_error_type_touched"] = True
                    answer["error_type"] = error_type or None
                    answer["error_type_label"] = ERROR_TYPES.get(error_type) if error_type else None
                    answer["error_types"] = [error_type] if error_type else []
            apply_error_types(result)
            extent = max(float(page.get("width") or 1080), float(page.get("height") or 1440))
            placed = set()
            for change in marks:
                if not isinstance(change, dict):
                    raise ValueError("标记调整内容无效")
                qi, ai = change.get("question_index"), change.get("answer_index")
                if any(isinstance(i, bool) or not isinstance(i, int) or i < 0 for i in (qi, ai)):
                    raise ValueError("题目位置不存在")
                if (qi, ai) in placed:
                    raise ValueError("同一作答不能重复调整标记")
                placed.add((qi, ai))
                dx, dy, hidden = change.get("dx"), change.get("dy"), change.get("hidden")
                for offset in (dx, dy):
                    if isinstance(offset, bool) or not isinstance(offset, (int, float)) \
                            or not -extent <= offset <= extent:
                        raise ValueError("标记位置超出卷面")
                if not isinstance(hidden, bool):
                    raise ValueError("标记显隐无效")
                try:
                    answer = page["questions"][qi]["answers"][ai]
                except (KeyError, IndexError, TypeError):
                    raise ValueError("题目位置不存在") from None
                answer["mark"] = {"dx": dx, "dy": dy, "hidden": hidden}
            page["teacher_annotations"] = cleaned
            page["annotation_version"] = 1
            result["revision"] = revision + 1
            result["canvas_last_event"] = event_id
            db.execute("UPDATE pages SET result=?,reviewed=1 WHERE id=?",
                       (json.dumps(_recount(result), ensure_ascii=False), page_id))
            return result["revision"]

    def combined_result(self, batch_id: str) -> dict:
        """整批合并结果；每页带上 page_id，供报告截图与导出定位回作业页。"""
        batch = self.get_batch(batch_id)
        merged = {"status": "DONE", "error": None, "pages": [],
                  "stats": {key: 0 for key in _STATS}}
        for page in batch["pages"]:
            result = self.get_result(page["id"])
            if result is None:
                result = {"error": {"code": page["status"],
                                    "message": page["error"] or "本页尚未完成批改"}}
            elif page["status"] != "done" and not result.get("error"):
                result = {"error": {"code": page["status"],
                                    "message": page["error"] or "本页批改失败"}}
            if result.get("error"):
                merged["pages"].append({"image_name": page["name"], "error": result["error"],
                                        "page_id": page["id"], "status": page["status"]})
                continue
            outputs = result.get("pages") or []
            for output in outputs:
                merged["pages"].append({**output, "page_id": page["id"], "page_name": page["name"],
                                        "student_id": page.get("student_id"),
                                        "essay_review": result.get("essay_review"),
                                        "essay_review_teacher": result.get("essay_review_teacher")})
            for key in _STATS:
                merged["stats"][key] += (result.get("stats") or {}).get(key, 0)
        return _recount(merged)

    def batch_report(self, batch_id: str, *, student_names: dict[str, str] | None = None) -> dict:
        """单次作业学情报告：高频错题、知识点分布、讲评清单与典型错例截图区域。"""
        batch = self.get_batch(batch_id)
        combined = self.combined_result(batch_id)
        report = build_learning_report(combined, batch, student_names=student_names)
        report["review_checklist"] = review_checklist(report)
        report["essays"] = essay_summary(combined) if batch.get("engine") == "essay_mark" else []
        report["batch"] = {"id": batch_id, "title": batch["title"], "mode": batch["mode"],
                           "subject_label": batch.get("subject_label"), "grade_label": batch.get("grade_label"),
                           "task_type": batch.get("task_type"), "total": batch["total"], "done": batch["done"],
                           "class_id": batch.get("class_id")}
        return report

    def page_image_bytes(self, page_id: str) -> bytes | None:
        """原图字节：优先服务器文件，导入的历史结果回退到内嵌 data URL。"""
        page = self.get_page(page_id)
        if page.get("image_path") and Path(page["image_path"]).is_file():
            return Path(page["image_path"]).read_bytes()
        result = self.get_result(page_id) or {}
        for output in result.get("pages", []):
            header, _, data = (output.get("image_data_url") or "").partition(",")
            if header.startswith("data:image/") and data:
                try:
                    return base64.b64decode(data)
                except binascii.Error:
                    break
        return None

    def save_essay_review(self, page_id: str, changes: dict) -> dict:
        """老师确认作文评分：总分/分项分/等级/评语。AI 原建议保留在 essay_review 不动。"""
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT result,status FROM pages WHERE id=?", (page_id,)).fetchone()
            if not row or not row["result"] or row["status"] != "done":
                raise ValueError("本页尚无可复核的批改结果")
            result = json.loads(row["result"])
            ai = result.get("essay_review")
            if not isinstance(ai, dict) or ai.get("status") != "done":
                raise ValueError("本页没有可确认的作文评分")
            teacher = essay_teacher_review(ai, result.get("essay_review_teacher") or ai, changes)
            result["essay_review_teacher"] = teacher
            result["revision"] = result.get("revision", 0) + 1
            db.execute("UPDATE pages SET result=?,reviewed=1 WHERE id=?",
                       (json.dumps(_recount(result), ensure_ascii=False), page_id))
            return {"revision": result["revision"], "essay_review_teacher": teacher}

    def rename_batch(self, batch_id: str, title, *, school_id: str, owner_user_id: str) -> str:
        title = str(title or "").strip()
        if not title:
            raise ValueError("批次名称不能为空")
        if len(title) > MAX_TITLE_LENGTH:
            raise ValueError(f"批次名称不能超过 {MAX_TITLE_LENGTH} 个字")
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._owned_batch(db, batch_id, school_id, owner_user_id)
            db.execute("UPDATE batches SET title=? WHERE id=?", (title, batch_id))
        return title

    def delete_batch(self, batch_id: str, *, school_id: str, owner_user_id: str) -> None:
        """删除批次及其图片文件；执行中的批次不能删，避免线程写到已删目录。"""
        with _REGISTRY_LOCK, self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._owned_batch(db, batch_id, school_id, owner_user_id)
            if self.is_running(batch_id):
                raise ValueError("批次正在批改中，请等待完成后再删除")
            db.execute("DELETE FROM pages WHERE batch_id=?", (batch_id,))
            db.execute("DELETE FROM batch_queue WHERE batch_id=?", (batch_id,))
            db.execute("DELETE FROM batches WHERE id=?", (batch_id,))
        shutil.rmtree(self.root / "batches" / batch_id, ignore_errors=True)

    def add_pages(self, batch_id: str, uploads: list[tuple[str, bytes]], *,
                  school_id: str, owner_user_id: str) -> list[str]:
        """向已有批次末尾补传作业页，返回新页 id；调用方负责重新入队。"""
        if not uploads:
            raise ValueError("请至少上传一张图片")
        # PDF 自动拆页、EXIF 方向烘进像素、伪装扩展名按真实格式落盘
        validated = [(name, data, (ext, width, height))
                     for name, data, ext, width, height in normalize_uploads(uploads)]
        with _REGISTRY_LOCK, self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._owned_batch(db, batch_id, school_id, owner_user_id)
            if self.is_running(batch_id):
                raise ValueError("批次正在批改中，请等待完成后再补传")
            directory = self.root / "batches" / batch_id
            directory.mkdir(parents=True, exist_ok=True)
            position = db.execute("SELECT COALESCE(MAX(position),-1)+1 FROM pages WHERE batch_id=?",
                                  (batch_id,)).fetchone()[0]
            page_ids, written = [], []
            try:
                for name, data, (ext, width, height) in validated:
                    page_id = uuid.uuid4().hex
                    path = directory / f"{page_id}{ext}"
                    path.write_bytes(data)
                    written.append(path)
                    db.execute("""INSERT INTO pages
                        (id,batch_id,position,name,image_path,width,height,status)
                        VALUES (?,?,?,?,?,?,?,'pending')""",
                               (page_id, batch_id, position, name,
                                str(path), width, height))
                    page_ids.append(page_id)
                    position += 1
            except Exception:
                for path in written:
                    path.unlink(missing_ok=True)
                raise
        return page_ids

    def _owned_batch(self, db, batch_id: str, school_id: str | None, owner_user_id: str | None) -> sqlite3.Row:
        """批次归属校验；school_id 为 None 表示单租户（CLI/本地）模式。"""
        if school_id is None and owner_user_id is None:
            row = db.execute("SELECT id FROM batches WHERE id=?", (batch_id,)).fetchone()
        else:
            row = db.execute("SELECT id FROM batches WHERE id=? AND school_id=? AND owner_user_id=?",
                             (batch_id, school_id, owner_user_id)).fetchone()
        if row is None:
            raise ValueError("批次不存在")
        return row

    def _wait_submit_slot(self):
        with self._db() as db:
            row = db.execute("SELECT value FROM service_state WHERE key='last_submit_at'").fetchone()
        if row:
            delay = SUBMIT_INTERVAL - (time.time() - float(row["value"]))
            if delay > 0:
                time.sleep(delay)
        self._record_submit_attempt()

    def _record_submit_attempt(self):
        with self._db() as db:
            db.execute("INSERT OR REPLACE INTO service_state VALUES ('last_submit_at',?)",
                       (str(time.time()),))

    @staticmethod
    def _client_args(step_correction: bool, profile: GradingProfile | None = None):
        if profile is not None:
            return SimpleNamespace(
                secret_id=None,
                secret_key=None,
                region=marker.REGION_DEFAULT,
                knowledge_points=profile.knowledge_points,
                true_answer=profile.true_answer,
                step_correction=profile.step_correction,
                enable_deep_think=profile.enable_deep_think,
                use_coord_assist=profile.use_coord_assist,
                enable_image_crop=profile.enable_image_crop,
                structure_and_content=profile.structure_and_content,
            )
        return SimpleNamespace(secret_id=None, secret_key=None, region=marker.REGION_DEFAULT,
                               knowledge_points=True, true_answer=True,
                               step_correction=step_correction, enable_deep_think=False,
                               use_coord_assist=False, enable_image_crop=False,
                               structure_and_content=True)

    @staticmethod
    def _batch_profile(batch: dict) -> GradingProfile | None:
        if not batch.get("subject") or not batch.get("grade"):
            return None
        step_override = True if batch.get("mode") == "step" else False if batch.get("mode") == "standard" else None
        return resolve_profile(
            batch["subject"],
            batch["grade"],
            batch.get("task_type") or "general",
            step_correction=step_override,
        )

    def _run(self, batch_id: str, lock):
        try:
            batch = self.get_batch(batch_id)
            if not any(p["status"] in {"pending", "polling", "timeout"} for p in batch["pages"]):
                return
            profile = self._batch_profile(batch)
            args = self._client_args(batch["mode"] == "step", profile)
            try:
                client = marker.build_client(args)
            except Exception:
                missing = not all(os.environ.get(k) for k in ("TENCENTCLOUD_SECRET_ID", "TENCENTCLOUD_SECRET_KEY"))
                hint = ("缺少腾讯云密钥：请设置 TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY（获取方式见 README「密钥获取」）。"
                        if missing else "无法初始化云客户端，请检查服务器密钥及 SDK 配置。")
                for page in batch["pages"]:
                    if page["status"] in {"pending", "polling", "timeout"}:
                        self._update(page["id"], status="timeout" if page["job_id"] else "failed", error=hint)
                return
            # 提交在本线程按限流串行；轮询交给线程池，与后续提交重叠进行。
            with ThreadPoolExecutor(MAX_PARALLEL_POLLS, thread_name_prefix="轮询") as pool:
                # 联合批改的成员页跟 leader 一起提交：先按组收齐未完成的成员，再逐个 leader 提交
                ordered = sorted(batch["pages"], key=lambda p: p["position"])
                members_by_leader: dict[str, list[dict]] = {}
                for page in ordered:
                    if page.get("joint_group") and page.get("joint_role") == "member" and page["status"] != "done":
                        members_by_leader.setdefault(page["joint_group"], []).append(page)
                for page in ordered:
                    if page.get("joint_group") and page.get("joint_role") == "member":
                        continue
                    if page["status"] not in {"pending", "polling", "timeout"}:
                        continue
                    members = members_by_leader.pop(page.get("joint_group") or "", [])
                    job_id = page["job_id"] or self._submit_page(client, page, args, profile, members)
                    if job_id:
                        pool.submit(self._poll_page, client, page, job_id, profile,
                                    batch.get("essay_full_score"), members)
        finally:
            # 保持注册项直到线程退出；不要在释放文件锁前开放新线程。
            with self._db() as db:
                db.execute("DELETE FROM batch_queue WHERE batch_id=?", (batch_id,))
            self._release_execution_lock(lock)
            self._kick_queue()
            self._notify_finished(batch_id)

    def _notify_finished(self, batch_id: str) -> None:
        """批次全部页面到终态后触发回调：全部失败 → batch.failed，否则 batch.completed（含部分失败）。"""
        if not self.batch_hooks:
            return
        try:
            batch = self.get_batch(batch_id)
            pages = batch["pages"]
            if not pages or any(p["status"] in {"pending", "submitting", "polling", "timeout", "joint_wait"} for p in pages):
                return
            event = "batch.failed" if all(p["status"] in {"failed", "uncertain"} for p in pages) else "batch.completed"
            summary = {"title": batch["title"], "status": "failed" if event.endswith("failed") else "partial" if batch["failed"] else "done"}
            for hook in self.batch_hooks:
                try:
                    hook(batch_id, event, summary)
                except Exception:
                    pass
        except Exception:
            pass

    def _submit_page(self, client, page: dict, args, profile: GradingProfile | None = None,
                     members: list[dict] | None = None) -> str | None:
        """提交一页并返回任务编号；提交未确认时记录原因并返回 None。

        members 非空时为多图联合批改：leader 与成员页一起作为一个任务提交。
        """
        page_id, job_id = page["id"], None
        is_essay = bool(profile and profile.engine == "essay_mark")
        members = [] if is_essay else (members or [])
        try:
            self._wait_submit_slot()
            self._update(page_id, status="submitting", error=None)
            submit_fn = marker.submit_essay_job if is_essay else marker.submit_job
            if members:
                job_id, question_count, _ = submit_fn(client, Path(page["image_path"]), args,
                                                       extra_images=[Path(m["image_path"]) for m in members])
            else:
                job_id, question_count, _ = submit_fn(client, Path(page["image_path"]), args)
            if not job_id:
                self._record_submit_attempt()
                self._update(page_id, status="uncertain", error="云端未返回任务编号，是否已计费未知。请确认后重新提交。")
                return None
            self._update(page_id, status="polling", job_id=job_id, error=None,
                         question_count=question_count, submitted_at=_now(), finished_at=None)
            for member in members:
                self._update(member["id"], status="joint_wait", job_id=job_id, error=None,
                             submitted_at=_now(), finished_at=None)
            # 从响应结束计时，保证实际请求之间至少间隔 6.2 秒。
            self._record_submit_attempt()
            return job_id
        except Exception:
            self._record_submit_attempt()
            self._update(page_id, status="timeout" if job_id else "uncertain", job_id=job_id,
                         error="查询中断，可继续查询原任务。" if job_id else
                         "提交未能确认，是否已计费未知。请确认后明确重新提交。")
            return None

    def _upright_page(self, page: dict, page_id: str, result: dict, image_data: bytes) -> None:
        """按云端 Angle 转正页面：坐标、尺寸、内嵌图一起换到新坐标系，原图另存为 *.orig。"""
        upright = marker.apply_orientation(result, image_data)
        if not upright or not page.get("image_path"):
            return
        original = Path(page["image_path"])
        backup = original.with_name(f"{original.stem}.orig{original.suffix}")
        if original.is_file() and not backup.exists():
            shutil.copy2(original, backup)
        target = original.with_suffix(".png")
        target.write_bytes(upright)
        output = result["pages"][0]
        page["image_path"] = str(target)
        page["width"], page["height"] = output["width"], output["height"]
        self._update(page_id, image_path=str(target), width=page["width"], height=page["height"])

    def _finish_joint(self, raw: dict, leader: dict, members: list[dict], profile: GradingProfile | None) -> None:
        """多图任务完成：按云端 PageIndex 把结果页拆回各自 page 行（0 = leader，其余按提交顺序）。"""
        infos = raw.get("QuestionInfo") or []
        rows = [leader, *members]
        job_status = raw.get("JobStatus")
        status = "done" if job_status == "DONE" else "failed" if job_status == "FAIL" else "timeout"
        for index, row in enumerate(rows):
            info = infos[index] if index < len(infos) else None
            image_data = Path(row["image_path"]).read_bytes() if row["image_path"] else b""
            single_raw = {**raw, "QuestionInfo": [info] if info else []}
            # 单图任务的 MarkInfos 是顶层的；多图里每页各自的 MarkInfos 在 QuestionInfo 项内
            if info and isinstance(info, dict) and "MarkInfos" in info:
                single_raw["MarkInfos"] = info.get("MarkInfos") or []
            result = marker.normalize_result(
                single_raw, [(row["name"], base64.b64encode(image_data).decode())]) if info else {
                "status": raw.get("JobStatus", ""), "error": {"code": "missing_page", "message": "云端未返回本页结果"},
                "pages": [], "stats": marker.new_stats()}
            if status != "done":
                result["error"] = {"code": "cloud_failure", "message": "云端联合批改失败，可重新提交。"}
                result["status"] = "FAIL" if status == "failed" else result.get("status", "")
            elif not result["pages"]:
                result["pages"] = [{"image_name": row["name"],
                                    "image_data_url": marker.image_data_url(base64.b64encode(image_data).decode()),
                                    "width": row["width"], "height": row["height"], "questions": []}]
            for output in result.get("pages", []):
                output["width"] = output.get("width") or row["width"]
                output["height"] = output.get("height") or row["height"]
                output["joint_group"] = leader.get("joint_group")
            if status == "done":
                self._upright_page(row, row["id"], result, image_data)
                if profile is not None:
                    apply_post_rules(result, profile)
                apply_error_types(result)
            # 超时：leader 保持可继续查询（timeout），成员继续等待；失败：整组标失败
            row_status = status if status != "timeout" or row is leader else "joint_wait"
            self._update(row["id"], status=row_status, finished_at=_now() if status == "done" else None,
                         result=json.dumps(_recount(result), ensure_ascii=False) if status == "done" else None,
                         error=None if status == "done" else "云端联合批改失败，可重新提交。" if status == "failed"
                         else "云端仍在处理，可继续查询原任务。")

    def _secondary_review(self, result: dict, profile: GradingProfile, page: dict,
                          essay_full_score: int | None) -> dict:
        """二次复核只是增强：出任何异常都保留云端结果，不能让已批完的页变成失败。"""
        image_path = Path(page["image_path"]) if page["image_path"] else None
        # 只在设置了满分时才传新参数，兼容只实现三参数协议的复核器
        options = {"essay_full_score": essay_full_score} if essay_full_score is not None else {}
        try:
            return self.secondary_reviewer.review(result, profile, image_path, **options)
        except Exception as error:
            result["llm_summary"] = {"error": f"LLM 复核异常：{str(error)[:200]}"}
            return result

    def _poll_page(self, client, page: dict, job_id: str, profile: GradingProfile | None = None,
                   essay_full_score: int | None = None, members: list[dict] | None = None):
        page_id = page["id"]
        members = [dict(m) for m in (members or []) if m.get("id") != page_id]
        is_essay = bool(profile and profile.engine == "essay_mark")
        self._update(page_id, status="polling", error=None)
        try:
            poll_fn = marker.poll_essay_job if is_essay else marker.poll_job
            raw = poll_fn(client, job_id, quiet=True,
                          on_status=lambda s: self._update(page_id, cloud_status=s))
            if members:
                return self._finish_joint(raw, page, members, profile)
            if raw.get("JobStatus") not in {"DONE", "FAIL"}:
                self._update(page_id, status="timeout", error="云端仍在处理，可继续查询原任务。")
                return
            image_data = Path(page["image_path"]).read_bytes() if page["image_path"] else b""
            image_files = [(page["name"], base64.b64encode(image_data).decode())]
            if is_essay:
                result = marker.normalize_essay_result(
                    raw, image_files, width=page["width"], height=page["height"],
                    subject_label=profile.subject_label if profile else "语文",
                )
            else:
                result = marker.normalize_result(raw, image_files)
            if raw.get("JobStatus") == "DONE" and not result["pages"]:
                # 未切出题目时仍保留原图，供老师核对，不能显示一张空白卷面。
                result["pages"] = [{"image_name": page["name"],
                                    "image_data_url": marker.image_data_url(image_files[0][1]),
                                    "width": page["width"], "height": page["height"],
                                    "questions": []}]
            # BMP 需明确 MIME；归一化函数的历史默认值只覆盖 PNG/JPEG。
            for output in result.get("pages", []):
                output["width"] = output.get("width") or page["width"]
                output["height"] = output.get("height") or page["height"]
                if image_data.startswith(b"BM"):
                    output["image_data_url"] = "data:image/bmp;base64," + image_files[0][1]
            # 歪拍/横拍：云端报 90° 倍数 Angle 时把页面转正，坐标同步换算；原上传图另存备查
            if raw.get("JobStatus") != "FAIL":
                self._upright_page(page, page_id, result, image_data)
            failed = raw.get("JobStatus") == "FAIL"
            if failed:
                result["error"] = {"code": "cloud_failure", "message": "云端批改失败，可查询原任务或检查图片。"}
            elif profile is not None:
                apply_post_rules(result, profile)
                result = self._secondary_review(result, profile, page, essay_full_score)
            if not failed:
                apply_error_types(result)
            self._update(page_id, status="failed" if failed else "done", finished_at=_now(),
                         result=json.dumps(_recount(result), ensure_ascii=False),
                         error="云端批改失败，可查询原任务或检查图片。" if failed else None)
        except Exception:
            self._update(page_id, status="timeout", error="查询中断或超时，可继续查询原任务，无需重新提交。")
