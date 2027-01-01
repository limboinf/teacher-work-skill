"""班级与学生名单：名单导入、页面绑学生、收集进度、按学生导出、班级知识点地图与个人学情档案。

名单有三种模式：实名（需确认已获授权）、化名、仅学号；展示名按 姓名 > 化名 > 学号 取。
学情只汇总已绑定学生的页面，判定以老师复核后的结果为准。
"""

from __future__ import annotations

import base64
import csv
import io
import re
import sqlite3
import uuid
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import datetime
from html import escape
from pathlib import Path

from .learning_report import crop_box
from .report_exports import crop_image, safe_name

MODES = ("name", "alias", "id")
MODE_LABELS = {"name": "实名", "alias": "化名", "id": "学号"}
MAX_STUDENTS = 200
MAX_CLASS_NAME = 40
MAX_FIELD_LENGTH = 30
SCOPE = ("只统计已绑定学生的页面；判定以老师复核后为准，知识点标签由 AI 提供，"
         "反映的是这几次作业的表现，不代表长期掌握能力。")
PRIVACY_NOTICE = "实名名单需要先确认已获得学生和家长的授权"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS classes (
    id TEXT PRIMARY KEY, school_id TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    name TEXT NOT NULL, grade TEXT, subject TEXT, mode TEXT NOT NULL DEFAULT 'name',
    privacy_confirmed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY, class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '', student_no TEXT NOT NULL DEFAULT '', alias TEXT NOT NULL DEFAULT '',
    seat TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
    UNIQUE(class_id, position)
);
CREATE INDEX IF NOT EXISTS classes_owner_idx ON classes(school_id, owner_user_id);
CREATE INDEX IF NOT EXISTS students_class_idx ON students(class_id, position);
"""


def ensure_schema(db):
    """建班级/学生表，并给批次、页面加上归属列；由 BatchService 初始化时调用。"""
    db.executescript(_SCHEMA)
    for table, column in (("batches", "class_id"), ("pages", "student_id")):
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
        if not exists:
            continue
        columns = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
        if column not in columns:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT")


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _clean(value, limit: int = MAX_FIELD_LENGTH) -> str:
    return re.sub(r"\s+", " ", "" if value is None else str(value)).strip()[:limit]


def _looks_like_no(token: str) -> bool:
    """学号：1–20 位字母数字（含连字符），且至少有一个数字。"""
    return bool(re.fullmatch(r"[A-Za-z0-9\-_/]{1,20}", token)) and any(ch.isdigit() for ch in token)


def display_name(student: dict) -> str:
    return _clean(student.get("name")) or _clean(student.get("alias")) or _clean(student.get("student_no")) or "未命名"


def _labels(question) -> list[str]:
    labels = question.get("knowledge_points")
    if isinstance(labels, str):
        labels = [labels]
    return list(dict.fromkeys(str(label).strip() for label in (labels or []) if label and str(label).strip()))


def _verdict(answer) -> str:
    value = answer.get("is_correct")
    if value is True:
        return "correct"
    if value is False:
        return "wrong"
    return "partial" if value == "partial" else "unknown"


def _credit(state: str) -> float:
    """得分系数：半对 0.5。"""
    return 1.0 if state == "correct" else 0.5 if state == "partial" else 0.0


def _ratio(correct, total: int):
    """得分率（correct 可含半对的 0.5）。"""
    return round(correct / total, 4) if total else None


def _key(student: dict):
    """去重键：学号优先，其次姓名、化名。"""
    for field in ("student_no", "name", "alias"):
        value = _clean(student.get(field)).lower()
        if value:
            return f"{field}:{value}"
    return None


# ---------- 名单解析 ----------

_HEADER_WORDS = {"姓名", "名字", "学生", "学生姓名", "化名", "别名", "昵称", "学号", "编号", "考号",
                 "座号", "座位", "序号", "号数", "号码"}
_HEADER_COLUMNS = {"name": ("姓名", "名字", "学生姓名", "学生"), "alias": ("化名", "别名", "昵称"),
                   "student_no": ("学号", "编号", "考号", "号数", "号码"), "seat": ("座号", "座位")}
_SPLIT = re.compile(r"[,，;；、\t|]+|\s+")
_STUDENT_FIELDS = ("name", "student_no", "alias", "seat")


def parse_roster(text: str, mode: str = "name") -> list[dict]:
    """粘贴的名单：每行一个学生，空白、逗号或制表符分隔；表头行自动跳过。"""
    students = []
    for raw in (text or "").splitlines():
        line = raw.strip().lstrip("\ufeff").strip()
        tokens = [token.strip() for token in _SPLIT.split(line) if token and token.strip()]
        if not tokens or all(token in _HEADER_WORDS for token in tokens):
            continue
        student = _student_from_tokens(tokens, mode)
        if student:
            students.append(student)
    return students


def _student_from_tokens(tokens: list[str], mode: str) -> dict | None:
    """列序自由：像学号的记为学号，其余第一个记为姓名（化名模式记为化名），第二个记为座号。"""
    student = dict.fromkeys(_STUDENT_FIELDS, "")
    words = []
    for token in tokens:
        if not student["student_no"] and _looks_like_no(token):
            student["student_no"] = token
        else:
            words.append(token)
    if mode == "id":
        # 学号模式只留学号，忽略姓名以保护隐私
        return student if student["student_no"] else None
    key = "alias" if mode == "alias" else "name"
    if words:
        student[key] = words[0]
    if len(words) > 1:
        student["seat"] = words[1]
    return student if (student[key] or student["student_no"]) else None


def parse_roster_rows(rows: list[list], mode: str = "name") -> list[dict]:
    """CSV/Excel 的二维行：首行是表头就按列名取值，否则按自由列序猜。"""
    rows = [[str(cell).strip() if cell is not None else "" for cell in row] for row in rows]
    rows = [row for row in rows if any(row)]
    if not rows:
        return []
    columns = {field: index for field, names in _HEADER_COLUMNS.items()
               for index, cell in enumerate(rows[0]) if cell in names}
    if not columns:
        return [s for s in (_student_from_tokens([c for c in row if c], mode) for row in rows) if s]
    students = []
    for row in rows[1:]:
        student = {field: _clean(row[columns[field]]) if field in columns and columns[field] < len(row) else ""
                   for field in _STUDENT_FIELDS}
        if mode == "alias" and not student["alias"]:
            student["alias"], student["name"] = student["name"], ""
        if mode == "id":
            student["name"] = student["alias"] = student["seat"] = ""
        if student["name"] or student["student_no"] or student["alias"]:
            students.append(student)
    return students


def decode_roster_file(filename: str, data: bytes) -> list[list]:
    """xlsx 走 openpyxl；其余按文本处理（UTF-8 优先，兼容 Excel 导出的 GBK CSV）。"""
    if data[:2] == b"PK":
        try:
            import openpyxl
        except ImportError:
            raise ValueError("读取 Excel 需要安装 openpyxl，或先另存为 CSV 再上传") from None
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        try:
            return [list(row) for row in workbook.worksheets[0].iter_rows(values_only=True)]
        finally:
            workbook.close()
    text = None
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError("无法识别文件编码，请另存为 UTF-8 或 CSV 后重试")
    if (filename or "").lower().endswith(".csv"):
        return [list(row) for row in csv.reader(io.StringIO(text))]
    return [line.split("\t") for line in text.splitlines()]


# ---------- 服务 ----------

class RosterService:
    def __init__(self, db_path: Path, *, combined_result=None, image_bytes=None):
        self.db_path = Path(db_path)
        # 复用批次服务的结果合并（含老师改判）与原图读取，避免重复实现
        self._combined_result = combined_result
        self._image_bytes = image_bytes
        with self._db() as db:
            ensure_schema(db)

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

    # ----- 班级 -----

    def create_class(self, *, school_id: str, owner_user_id: str, name: str, grade: str | None = None,
                     subject: str | None = None, mode: str = "name", privacy_confirmed: bool = False) -> dict:
        name = _clean(name, MAX_CLASS_NAME)
        if not name:
            raise ValueError("请填写班级名称")
        if mode not in MODES:
            raise ValueError("名单模式无效")
        if mode == "name" and not privacy_confirmed:
            raise ValueError(PRIVACY_NOTICE)
        class_id = _new_id("cls")
        with self._db() as db:
            db.execute("""INSERT INTO classes (id, school_id, owner_user_id, name, grade, subject, mode,
                privacy_confirmed, created_at) VALUES (?,?,?,?,?,?,?,?,?)""",
                       (class_id, school_id, owner_user_id, name, grade or None, subject or None, mode,
                        1 if privacy_confirmed else 0, _now()))
        return self.get_class(class_id, school_id=school_id)

    def list_classes(self, *, school_id: str | None = None, owner_user_id: str | None = None) -> list[dict]:
        query = ("SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.active=1) AS student_count "
                 "FROM classes c")
        clauses, params = [], []
        if school_id:
            clauses.append("c.school_id=?")
            params.append(school_id)
        if owner_user_id:
            clauses.append("c.owner_user_id=?")
            params.append(owner_user_id)
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        with self._db() as db:
            rows = [dict(r) for r in db.execute(query + " ORDER BY c.created_at DESC, c.name", params)]
        return [_class(r) for r in rows]

    def get_class(self, class_id: str, *, school_id: str | None = None,
                  owner_user_id: str | None = None) -> dict:
        with self._db() as db:
            return _class(self._class_row(db, class_id, school_id, owner_user_id))

    def update_class(self, class_id: str, changes: dict, *, school_id: str, owner_user_id: str) -> dict:
        with self._db() as db:
            row = self._class_row(db, class_id, school_id, owner_user_id)
            fields = {}
            if "name" in changes:
                name = _clean(changes["name"], MAX_CLASS_NAME)
                if not name:
                    raise ValueError("请填写班级名称")
                fields["name"] = name
            for key in ("grade", "subject"):
                if key in changes:
                    fields[key] = changes[key] or None
            if "mode" in changes and changes["mode"] != row["mode"]:
                if changes["mode"] not in MODES:
                    raise ValueError("名单模式无效")
                fields["mode"] = changes["mode"]
            if changes.get("privacy_confirmed"):
                fields["privacy_confirmed"] = 1
            mode = fields.get("mode", row["mode"])
            confirmed = fields.get("privacy_confirmed", row["privacy_confirmed"])
            if mode == "name" and not confirmed:
                raise ValueError(PRIVACY_NOTICE)
            if fields:
                db.execute(f"UPDATE classes SET {','.join(k + '=?' for k in fields)} WHERE id=?",
                           (*fields.values(), class_id))
        return self.get_class(class_id, school_id=school_id)

    def delete_class(self, class_id: str, *, school_id: str, owner_user_id: str) -> None:
        with self._db() as db:
            self._class_row(db, class_id, school_id, owner_user_id)
            db.execute("UPDATE batches SET class_id=NULL WHERE class_id=?", (class_id,))
            db.execute("UPDATE pages SET student_id=NULL WHERE student_id IN (SELECT id FROM students WHERE class_id=?)",
                       (class_id,))
            db.execute("DELETE FROM classes WHERE id=?", (class_id,))

    def _class_row(self, db, class_id: str, school_id: str | None, owner_user_id: str | None) -> sqlite3.Row:
        query, params = "SELECT * FROM classes WHERE id=?", [class_id]
        if school_id is not None:
            query += " AND school_id=?"
            params.append(school_id)
        if owner_user_id is not None:
            query += " AND owner_user_id=?"
            params.append(owner_user_id)
        row = db.execute(query, params).fetchone()
        if row is None:
            raise ValueError("班级不存在")
        return row

    # ----- 学生 -----

    def list_students(self, class_id: str, *, school_id: str | None = None,
                      owner_user_id: str | None = None, include_inactive: bool = False) -> list[dict]:
        with self._db() as db:
            self._class_row(db, class_id, school_id, owner_user_id)
            rows = [dict(r) for r in db.execute(
                "SELECT * FROM students WHERE class_id=? " + ("" if include_inactive else "AND active=1 ")
                + "ORDER BY position, created_at", (class_id,))]
        return [_student(r) for r in rows]

    def get_student(self, student_id: str, *, school_id: str | None = None,
                    owner_user_id: str | None = None) -> dict:
        with self._db() as db:
            row = db.execute("""SELECT s.*, c.school_id AS school_id, c.owner_user_id AS owner_user_id,
                c.name AS class_name FROM students s JOIN classes c ON c.id=s.class_id WHERE s.id=?""",
                (student_id,)).fetchone()
            if row is None or (school_id is not None and row["school_id"] != school_id) or \
                    (owner_user_id is not None and row["owner_user_id"] != owner_user_id):
                raise ValueError("学生不存在")
        return {**_student(dict(row)), "school_id": row["school_id"], "owner_user_id": row["owner_user_id"],
                "class_name": row["class_name"]}

    def replace_students(self, class_id: str, items: list[dict], *, append: bool = False,
                         school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        """覆盖或追加名单；同一班级内学号/姓名/化名重复的跳过。覆盖时页面绑定随之清空。"""
        with self._db() as db:
            row = self._class_row(db, class_id, school_id, owner_user_id)
            existing = [dict(r) for r in db.execute("SELECT * FROM students WHERE class_id=? ORDER BY position",
                                                    (class_id,))]
            keys = {_key(s) for s in existing if _key(s)}
            position = max((s["position"] for s in existing), default=-1) + 1
            if not append:
                db.execute("UPDATE pages SET student_id=NULL WHERE student_id IN (SELECT id FROM students WHERE class_id=?)",
                           (class_id,))
                db.execute("DELETE FROM students WHERE class_id=?", (class_id,))
                existing, keys, position = [], set(), 0
            added, skipped = [], []
            for item in items:
                student = {"name": _clean(item.get("name")) if row["mode"] != "id" else "",
                           "student_no": _clean(item.get("student_no"), 20),
                           "alias": _clean(item.get("alias")) if row["mode"] == "alias" else "",
                           "seat": _clean(item.get("seat"), 10) if row["mode"] != "id" else ""}
                if row["mode"] == "alias" and not student["alias"]:
                    student["alias"], student["name"] = student["name"], ""
                if row["mode"] == "id" and not student["student_no"]:
                    skipped.append(item)
                    continue
                if row["mode"] != "id" and not (student["name"] or student["alias"]):
                    skipped.append(item)
                    continue
                key = _key(student)
                if key in keys:
                    skipped.append(item)
                    continue
                if len(existing) + len(added) >= MAX_STUDENTS:
                    raise ValueError(f"一个班级最多 {MAX_STUDENTS} 名学生")
                student_id = _new_id("stu")
                db.execute("""INSERT INTO students (id, class_id, name, student_no, alias, seat, active, position, created_at)
                    VALUES (?,?,?,?,?,?,1,?,?)""",
                           (student_id, class_id, student["name"], student["student_no"], student["alias"],
                            student["seat"], position, _now()))
                position += 1
                keys.add(key)
                added.append({**student, "id": student_id})
        return {"added": added, "skipped": skipped,
                "students": self.list_students(class_id, school_id=school_id, owner_user_id=owner_user_id)}

    def import_students(self, class_id: str, *, text: str | None = None, filename: str | None = None,
                        data: bytes | None = None, append: bool = False,
                        school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        mode = self.get_class(class_id, school_id=school_id, owner_user_id=owner_user_id)["mode"]
        if data:
            items = parse_roster_rows(decode_roster_file(filename or "", data), mode)
        else:
            items = parse_roster(text or "", mode)
        if not items:
            raise ValueError("没有解析到学生，请检查格式：每行一个学生，如「01 张三」")
        return {"parsed": len(items), **self.replace_students(class_id, items, append=append, school_id=school_id,
                                                              owner_user_id=owner_user_id)}

    def update_student(self, student_id: str, changes: dict, *, school_id: str, owner_user_id: str) -> dict:
        self.get_student(student_id, school_id=school_id, owner_user_id=owner_user_id)
        fields = {}
        for key, limit in (("name", MAX_FIELD_LENGTH), ("student_no", 20), ("alias", MAX_FIELD_LENGTH), ("seat", 10)):
            if key in changes:
                fields[key] = _clean(changes[key], limit)
        if "active" in changes:
            fields["active"] = 1 if changes["active"] else 0
        if fields:
            with self._db() as db:
                db.execute(f"UPDATE students SET {','.join(k + '=?' for k in fields)} WHERE id=?",
                           (*fields.values(), student_id))
        return self.get_student(student_id, school_id=school_id, owner_user_id=owner_user_id)

    def delete_student(self, student_id: str, *, school_id: str, owner_user_id: str) -> None:
        self.get_student(student_id, school_id=school_id, owner_user_id=owner_user_id)
        with self._db() as db:
            db.execute("UPDATE pages SET student_id=NULL WHERE student_id=?", (student_id,))
            db.execute("DELETE FROM students WHERE id=?", (student_id,))

    # ----- 绑定 -----

    def set_batch_class(self, batch_id: str, class_id: str | None, *, school_id: str, owner_user_id: str) -> dict:
        with self._db() as db:
            self._owned_batch(db, batch_id, school_id, owner_user_id)
            if class_id:
                self._class_row(db, class_id, school_id, owner_user_id)
                # 换班级时清掉不属于新班级的绑定
                db.execute("UPDATE pages SET student_id=NULL WHERE batch_id=? AND student_id IS NOT NULL AND student_id NOT IN "
                           "(SELECT id FROM students WHERE class_id=?)", (batch_id, class_id))
            db.execute("UPDATE batches SET class_id=? WHERE id=?", (class_id or None, batch_id))
        return {"batch_id": batch_id, "class_id": class_id or None}

    def set_page_student(self, page_id: str, student_id: str | None, *, school_id: str, owner_user_id: str) -> dict:
        with self._db() as db:
            page = db.execute("SELECT p.id, p.batch_id FROM pages p JOIN batches b ON b.id=p.batch_id "
                              "WHERE p.id=? AND b.school_id=? AND b.owner_user_id=?",
                              (page_id, school_id, owner_user_id)).fetchone()
            if page is None:
                raise ValueError("作业页不存在")
            if student_id:
                student = db.execute("""SELECT s.id, s.class_id FROM students s JOIN classes c ON c.id=s.class_id
                    WHERE s.id=? AND c.school_id=? AND c.owner_user_id=?""",
                    (student_id, school_id, owner_user_id)).fetchone()
                if student is None:
                    raise ValueError("学生不存在")
                # 批次还没选班级时，按学生所在的班级补上
                db.execute("UPDATE batches SET class_id=? WHERE id=? AND (class_id IS NULL OR class_id='')",
                           (student["class_id"], page["batch_id"]))
            db.execute("UPDATE pages SET student_id=? WHERE id=?", (student_id or None, page_id))
        return {"page_id": page_id, "student_id": student_id or None}

    def auto_bind(self, batch_id: str, *, school_id: str, owner_user_id: str) -> dict:
        """按文件名匹配学生：文件名等于学号/姓名/化名，或紧挨着分隔符（如「张三-1」「01_第2页」）。"""
        with self._db() as db:
            batch = self._owned_batch(db, batch_id, school_id, owner_user_id)
            if not batch["class_id"]:
                raise ValueError("请先给批次选择班级")
            students = [dict(r) for r in db.execute(
                "SELECT * FROM students WHERE class_id=? AND active=1", (batch["class_id"],))]
            pages = [dict(r) for r in db.execute(
                "SELECT id, name FROM pages WHERE batch_id=? AND (student_id IS NULL OR student_id='') ORDER BY position",
                (batch_id,))]
        keys: dict[str, set[str]] = defaultdict(set)
        for student in students:
            for field in ("student_no", "name", "alias"):
                value = _clean(student.get(field)).lower()
                if len(value) >= 2 or field == "student_no":
                    keys[value].add(student["id"])
        bound, ambiguous = 0, []
        with self._db() as db:
            for page in pages:
                stem = Path(page["name"]).stem.lower()
                hits: dict[str, int] = {}
                for key, ids in keys.items():
                    if _matches(stem, key):
                        length = len(key)
                        for sid in ids:
                            hits[sid] = max(hits.get(sid, 0), length)
                if not hits:
                    continue
                # 「王」和「王小明」同时存在时取最长的那个
                longest = max(hits.values())
                best = [sid for sid, length in hits.items() if length == longest]
                if len(best) == 1:
                    db.execute("UPDATE pages SET student_id=? WHERE id=?", (best[0], page["id"]))
                    bound += 1
                else:
                    ambiguous.append(page["name"])
        return {"bound": bound, "ambiguous": ambiguous}

    def collection_progress(self, batch_id: str, *, school_id: str, owner_user_id: str | None = None) -> dict:
        """收集进度：每个学生交了哪几页、谁没交、还有哪些页面没绑学生。"""
        with self._db() as db:
            batch = self._owned_batch(db, batch_id, school_id, owner_user_id, read_only=True)
            students = [dict(r) for r in db.execute(
                "SELECT * FROM students WHERE class_id=? AND active=1 ORDER BY position",
                (batch["class_id"],))] if batch["class_id"] else []
            pages = [dict(r) for r in db.execute(
                "SELECT id, name, position, status, student_id FROM pages WHERE batch_id=? ORDER BY position",
                (batch_id,))]
        by_student: dict[str, list] = defaultdict(list)
        unbound = []
        for page in pages:
            entry = {k: page[k] for k in ("id", "name", "position", "status")}
            (by_student[page["student_id"]] if page["student_id"] else unbound).append(entry)
        rows = [{**_student(s), "pages": by_student.get(s["id"], [])} for s in students]
        return {"batch_id": batch_id, "class_id": batch["class_id"], "students": rows,
                "submitted": [r for r in rows if r["pages"]], "missing": [r for r in rows if not r["pages"]],
                "unbound": unbound}

    def _owned_batch(self, db, batch_id: str, school_id: str | None, owner_user_id: str | None,
                     *, read_only: bool = False) -> dict:
        query = "SELECT id, school_id, owner_user_id, class_id, title, created_at, subject, grade FROM batches WHERE id=?"
        params: list = [batch_id]
        if school_id is not None:
            query += " AND school_id=?"
            params.append(school_id)
        if owner_user_id is not None and not read_only:
            query += " AND owner_user_id=?"
            params.append(owner_user_id)
        row = db.execute(query, params).fetchone()
        if row is None:
            raise ValueError("批次不存在")
        return dict(row)

    def class_batches(self, class_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> list[dict]:
        with self._db() as db:
            self._class_row(db, class_id, school_id, owner_user_id)
            return [dict(r) for r in db.execute(
                "SELECT id, title, created_at, subject, grade FROM batches WHERE class_id=? ORDER BY created_at DESC",
                (class_id,))]

    def class_names(self, class_ids) -> dict[str, str]:
        ids = [cid for cid in class_ids if cid]
        if not ids:
            return {}
        with self._db() as db:
            rows = db.execute(f"SELECT id, name FROM classes WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
        return {r["id"]: r["name"] for r in rows}

    def class_summary_stats(self, class_ids) -> dict[str, dict]:
        """批量查班级名与活跃学生数，供作业列表计算实交/缺交。"""
        ids = list(dict.fromkeys(cid for cid in class_ids if cid))
        if not ids:
            return {}
        with self._db() as db:
            rows = db.execute(
                f"""SELECT c.id, c.name,
                    (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.active=1) AS student_count
                    FROM classes c WHERE c.id IN ({','.join('?' * len(ids))})""",
                ids,
            ).fetchall()
        return {r["id"]: {"name": r["name"], "student_count": r["student_count"]} for r in rows}

    def validate_class_students(self, class_id: str, student_ids: list[str | None] | None = None, *,
                                school_id: str, owner_user_id: str) -> dict:
        """校验班级与学生归属（供建批次前置绑班/绑人），返回班级记录。"""
        with self._db() as db:
            cls = _class(self._class_row(db, class_id, school_id, owner_user_id))
            non_empty = list(dict.fromkeys(sid for sid in (student_ids or []) if sid))
            if non_empty:
                found = {
                    r["id"]
                    for r in db.execute(
                        f"SELECT id FROM students WHERE class_id=? AND id IN ({','.join('?' * len(non_empty))})",
                        (class_id, *non_empty),
                    ).fetchall()
                }
                if len(found) != len(non_empty):
                    raise ValueError("存在不属于该班级的学生")
        return cls

    def class_gradebook(self, class_id: str, *, school_id: str | None = None,
                        owner_user_id: str | None = None, limit: int = 10) -> dict:
        """班级作业台账：全班活跃学生 × 最近 N 次作业的提交状态、正确率、连续缺交与趋势。"""
        limit = max(1, min(int(limit or 10), 30))
        cls = self.get_class(class_id, school_id=school_id, owner_user_id=owner_user_id)
        students = self.list_students(class_id, school_id=school_id, owner_user_id=owner_user_id)
        recent_batches = self.class_batches(class_id, school_id=school_id, owner_user_id=owner_user_id)[:limit]
        batch_ids = [b["id"] for b in recent_batches]

        # 收集每个批次里每个学生交了哪些页
        pages_by_batch_student: dict[str, dict[str, list[str]]] = {bid: defaultdict(list) for bid in batch_ids}
        if batch_ids:
            with self._db() as db:
                page_rows = db.execute(
                    f"""SELECT id, batch_id, student_id FROM pages
                        WHERE batch_id IN ({','.join('?' * len(batch_ids))})
                          AND student_id IS NOT NULL AND student_id != ''
                        ORDER BY position""",
                    batch_ids,
                ).fetchall()
            for r in page_rows:
                pages_by_batch_student[r["batch_id"]][r["student_id"]].append(r["id"])

        # 聚合每次作业每名学生的作答正确率（仅依赖 combined_result）
        stats_by_batch_student: dict[str, dict[str, dict]] = {bid: {} for bid in batch_ids}
        batch_totals: dict[str, dict] = {bid: {"answers": 0, "correct": 0.0, "wrong": 0} for bid in batch_ids}
        if self._combined_result:
            for batch in recent_batches:
                bid = batch["id"]
                try:
                    result = self._combined_result(bid) or {}
                except ValueError:
                    continue
                page_students = self._page_students(bid)
                for page in result.get("pages") or []:
                    sid = page_students.get(page.get("page_id"))
                    if not sid or page.get("error") or page.get("status") in ("FAIL", "failed"):
                        continue
                    cell = stats_by_batch_student[bid].setdefault(sid, {"answers": 0, "correct": 0.0, "wrong": 0})
                    for question in page.get("questions") or []:
                        for answer in question.get("answers") or []:
                            state = _verdict(answer)
                            if state == "unknown":
                                continue
                            credit = _credit(state)
                            cell["answers"] += 1
                            cell["correct"] += credit
                            batch_totals[bid]["answers"] += 1
                            batch_totals[bid]["correct"] += credit
                            if state != "correct":
                                cell["wrong"] += 1
                                batch_totals[bid]["wrong"] += 1

        active_ids = {s["id"] for s in students}
        batch_rows = []
        for batch in recent_batches:
            bid = batch["id"]
            submitted_students = sum(1 for sid in pages_by_batch_student[bid] if sid in active_ids)
            totals = batch_totals[bid]
            batch_rows.append({
                "id": bid,
                "title": batch["title"],
                "created_at": batch["created_at"],
                "subject": batch.get("subject"),
                "grade": batch.get("grade"),
                "submitted_count": submitted_students,
                "missing_count": max(0, len(students) - submitted_students),
                "accuracy": _ratio(totals["correct"], totals["answers"]),
            })

        student_rows = []
        for student in students:
            sid = student["id"]
            cells = {}
            submitted_total = 0
            missing_total = 0
            missing_streak = 0
            streak_broken = False
            total_answers = 0
            total_correct = 0.0
            scored_series: list[float] = []
            for batch in recent_batches:
                bid = batch["id"]
                page_ids = pages_by_batch_student[bid].get(sid, [])
                if page_ids:
                    submitted_total += 1
                    streak_broken = True
                    st = stats_by_batch_student[bid].get(sid, {"answers": 0, "correct": 0.0, "wrong": 0})
                    acc = _ratio(st["correct"], st["answers"])
                    total_answers += st["answers"]
                    total_correct += st["correct"]
                    if acc is not None:
                        scored_series.append(acc)
                    cells[bid] = {
                        "status": "submitted",
                        "page_ids": page_ids,
                        "accuracy": acc,
                        "wrong": st["wrong"],
                        "answers": st["answers"],
                    }
                else:
                    missing_total += 1
                    if not streak_broken:
                        missing_streak += 1
                    cells[bid] = {
                        "status": "missing",
                        "page_ids": [],
                        "accuracy": None,
                        "wrong": 0,
                        "answers": 0,
                    }
            # recent_batches 最新在前：scored_series[0] 是最近一次有判定的作业
            delta = None
            if len(scored_series) >= 2:
                prev_avg = sum(scored_series[1:]) / len(scored_series[1:])
                delta = round(scored_series[0] - prev_avg, 4)
            student_rows.append({
                "id": sid,
                "display_name": student["display_name"],
                "student_no": student["student_no"],
                "seat": student["seat"],
                "submitted_total": submitted_total,
                "missing_total": missing_total,
                "missing_streak": missing_streak,
                "accuracy": _ratio(total_correct, total_answers),
                "delta": delta,
                "cells": cells,
            })

        return {"class": cls, "scope": SCOPE, "batches": batch_rows, "students": student_rows}

    def display_names(self, student_ids) -> dict[str, str]:
        ids = [sid for sid in student_ids if sid]
        if not ids:
            return {}
        with self._db() as db:
            rows = db.execute(f"SELECT * FROM students WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
        return {r["id"]: display_name(dict(r)) for r in rows}

    # ----- 学情 -----

    def _page_students(self, batch_id: str) -> dict[str, str]:
        with self._db() as db:
            return {r["id"]: r["student_id"] for r in db.execute(
                "SELECT id, student_id FROM pages WHERE batch_id=?", (batch_id,))}

    def _iter_graded(self, class_id: str, student_id: str | None = None):
        """逐批、逐页、逐题产出 (batch, page, student_id, question)；只看已绑定学生的页面。"""
        if not self._combined_result:
            return
        for batch in self.class_batches(class_id):
            try:
                result = self._combined_result(batch["id"]) or {}
            except ValueError:
                continue
            page_students = self._page_students(batch["id"])
            for page_number, page in enumerate(result.get("pages") or [], 1):
                sid = page_students.get(page.get("page_id"))
                if not sid or (student_id and sid != student_id):
                    continue
                if page.get("error") or page.get("status") in ("FAIL", "failed"):
                    continue
                for question in page.get("questions") or []:
                    yield batch, {**page, "page_number": page_number}, sid, question

    def class_map(self, class_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        """班级知识点地图：每个知识点的全班正确率、最容易错的学生，以及每个学生的薄弱点。"""
        cls = self.get_class(class_id, school_id=school_id, owner_user_id=owner_user_id)
        students = {s["id"]: s for s in self.list_students(class_id, school_id=school_id, owner_user_id=owner_user_id,
                                                           include_inactive=True)}
        points: dict[str, dict] = {}
        per_student: dict[str, dict] = {}
        batches: dict[str, dict] = {}
        for batch, _page, sid, question in self._iter_graded(class_id):
            summary = batches.setdefault(batch["id"], {**batch, "answers": 0, "correct": 0, "wrong": 0})
            student = per_student.setdefault(sid, {"id": sid, "total": 0, "correct": 0, "wrong": 0, "points": {}})
            for answer in question.get("answers") or []:
                state = _verdict(answer)
                if state == "unknown":
                    continue
                summary["answers"] += 1
                student["total"] += 1
                summary["correct"] += _credit(state)
                student["correct"] += _credit(state)
                if state != "correct":
                    summary["wrong"] += 1
                    student["wrong"] += 1
                for label in _labels(question) or ["未标注"]:
                    point = points.setdefault(label, {"label": label, "total": 0, "correct": 0, "wrong": 0,
                                                      "students": defaultdict(lambda: {"total": 0, "wrong": 0})})
                    weak = student["points"].setdefault(label, {"total": 0, "wrong": 0})
                    point["total"] += 1
                    weak["total"] += 1
                    point["students"][sid]["total"] += 1
                    point["correct"] += _credit(state)
                    if state != "correct":
                        point["wrong"] += 1
                        weak["wrong"] += 1
                        point["students"][sid]["wrong"] += 1
        batch_rows = [{**b, "accuracy": _ratio(b["correct"], b["answers"])} for b in
                      sorted(batches.values(), key=lambda b: b["created_at"] or "")]
        point_rows = []
        for point in points.values():
            struggling = sorted(point["students"].items(), key=lambda kv: (-kv[1]["wrong"], kv[0]))
            point_rows.append({"label": point["label"], "total": point["total"], "correct": point["correct"],
                               "wrong": point["wrong"], "accuracy": _ratio(point["correct"], point["total"]),
                               "struggling": [{"student_id": sid, "wrong": v["wrong"], "total": v["total"],
                                               "display_name": display_name(students.get(sid, {"id": sid}))}
                                              for sid, v in struggling[:5] if v["wrong"]]})
        point_rows.sort(key=lambda p: (-p["wrong"], -p["total"], p["label"]))
        student_rows = []
        for sid, row in per_student.items():
            weak = sorted(({"label": label, **v} for label, v in row["points"].items()),
                          key=lambda p: (-p["wrong"], p["label"]))
            student_rows.append({**row, "display_name": display_name(students.get(sid, {"id": sid})),
                                 "accuracy": _ratio(row["correct"], row["total"]),
                                 "weak_points": [w["label"] for w in weak[:3] if w["wrong"]]})
        student_rows.sort(key=lambda r: (r["accuracy"] if r["accuracy"] is not None else 2, r["display_name"]))
        return {"class": cls, "scope": SCOPE, "batches": batch_rows, "points": point_rows, "students": student_rows}

    def student_profile(self, student_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        """学生个人学情档案：每次作业的正确率、知识点掌握情况与全部错题。"""
        student = self.get_student(student_id, school_id=school_id, owner_user_id=owner_user_id)
        batches: dict[str, dict] = {}
        points: dict[str, dict] = {}
        mistakes = []
        for batch, page, _sid, question in self._iter_graded(student["class_id"], student_id):
            summary = batches.setdefault(batch["id"], {**batch, "answers": 0, "correct": 0, "wrong": 0})
            labels = _labels(question) or ["未标注"]
            for answer in question.get("answers") or []:
                state = _verdict(answer)
                if state == "unknown":
                    continue
                summary["answers"] += 1
                summary["correct"] += _credit(state)
                if state != "correct":
                    summary["wrong"] += 1
                for label in labels:
                    point = points.setdefault(label, {"label": label, "total": 0, "correct": 0, "wrong": 0})
                    point["total"] += 1
                    point["correct"] += _credit(state)
                    if state != "correct":
                        point["wrong"] += 1
                if state != "correct":
                    mistakes.append({
                        "batch_id": batch["id"], "batch_title": batch["title"], "created_at": batch["created_at"],
                        "page_id": page.get("page_id"), "page_name": page.get("image_name") or page.get("page_name") or "",
                        "page_number": page["page_number"], "question_index": question.get("index"),
                        "question_title": str(question.get("title") or ""),
                        "answer": str(answer.get("handwriting") or ""),
                        "right_answer": str(answer.get("right_answer") or question.get("right_answer") or ""),
                        "analysis": str(answer.get("analysis") or question.get("analysis") or ""),
                        "knowledge_points": labels, "teacher_comment": answer.get("teacher_comment") or "",
                        "box": crop_box(answer.get("box") or question.get("box"), page.get("width"), page.get("height"))})
        batch_rows = sorted(({**b, "accuracy": _ratio(b["correct"], b["answers"])} for b in batches.values()),
                            key=lambda b: b["created_at"] or "", reverse=True)
        total = sum(b["answers"] for b in batch_rows)
        correct = sum(b["correct"] for b in batch_rows)
        class_batches_all = self.class_batches(student["class_id"])
        submitted_ids = set(batches.keys())
        if class_batches_all:
            with self._db() as db:
                submitted_ids |= {
                    r["batch_id"]
                    for r in db.execute(
                        f"SELECT DISTINCT batch_id FROM pages WHERE student_id=? AND batch_id IN ({','.join('?' * len(class_batches_all))})",
                        (student_id, *(b["id"] for b in class_batches_all)),
                    ).fetchall()
                }
        missing_batches = [
            {"id": b["id"], "title": b["title"], "created_at": b["created_at"]}
            for b in class_batches_all if b["id"] not in submitted_ids
        ]
        return {"student": student, "scope": SCOPE, "batches": batch_rows,
                "missing_batches": missing_batches,
                "knowledge_points": sorted(points.values(), key=lambda p: (-p["wrong"], p["label"])),
                "mistakes": mistakes,
                "totals": {"batches": len(batch_rows), "answers": total, "correct": correct,
                           "wrong": total - correct, "accuracy": _ratio(correct, total)}}

    def mistake_crops(self, profile: dict, *, max_items: int = 60, max_size: int = 900) -> list[bytes | None]:
        """与 profile["mistakes"] 对齐的错题截图（JPEG），没有原图或坐标的为 None。"""
        crops = []
        for item in profile["mistakes"][:max_items]:
            crop = None
            if item["box"] and item["page_id"] and self._image_bytes:
                data = self._image_bytes(item["page_id"])
                if data:
                    try:
                        crop = crop_image(data, (item["box"]["x"], item["box"]["y"], item["box"]["w"], item["box"]["h"]),
                                          max_size=max_size)
                    except ValueError:
                        crop = None
            crops.append(crop)
        return crops

    def mistake_images(self, student_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> list[tuple[str, bytes]]:
        """错题截图按文件名（批次-页-题）排列，供排成 PDF。"""
        profile = self.student_profile(student_id, school_id=school_id, owner_user_id=owner_user_id)
        images = []
        for item, crop in zip(profile["mistakes"], self.mistake_crops(profile, max_size=1400)):
            if crop:
                images.append((f"{safe_name(item['batch_title'])}-第{item['page_number']}页-第{item['question_index']}题.jpg", crop))
        return images

    def export_by_student(self, batch_id: str, images: list[tuple[str, bytes]], *, school_id: str,
                          owner_user_id: str | None = None) -> list[tuple[str, bytes]]:
        """整批留痕图按学生重命名：单页「张三.png」、多页「张三-1.png」，未绑定的放「未绑定/」。

        images 必须是 export_marked_images(combined_result(batch_id)) 的输出，顺序与可导出页面一致。
        """
        if not self._combined_result:
            raise ValueError("导出服务不可用")
        progress = self.collection_progress(batch_id, school_id=school_id, owner_user_id=owner_user_id)
        names = {row["id"]: display_name(row) for row in progress["students"]}
        page_student = {p["id"]: row["id"] for row in progress["students"] for p in row["pages"]}
        exportable = [p for p in (self._combined_result(batch_id).get("pages") or [])
                      if not p.get("error") and p.get("image_data_url")]
        if len(exportable) != len(images):
            raise ValueError("导出结果与页面不一致，请刷新后重试")
        students_of = [page_student.get(p.get("page_id")) for p in exportable]
        counts = Counter(sid for sid in students_of if sid)
        seen: Counter = Counter()
        renamed = []
        for (name, data), sid in zip(images, students_of):
            if not sid:
                renamed.append((f"未绑定/{name}", data))
                continue
            seen[sid] += 1
            stem = safe_name(names.get(sid, "学生"))
            renamed.append((f"{stem}.png" if counts[sid] == 1 else f"{stem}-{seen[sid]}.png", data))
        return renamed


def _matches(stem: str, key: str) -> bool:
    """文件名（去扩展名、小写）等于关键字，或关键字紧挨着分隔符（避免「王」命中「王五」要靠长度优先）。"""
    edge = r"(?![0-9a-z\u4e00-\u9fff])"
    start = r"(?<![0-9a-z\u4e00-\u9fff])"
    return stem == key or re.match(re.escape(key) + edge, stem) is not None or re.search(start + re.escape(key) + r"$", stem) is not None


def _class(row) -> dict:
    row = dict(row)
    row["privacy_confirmed"] = bool(row.get("privacy_confirmed"))
    row["mode_label"] = MODE_LABELS.get(row["mode"], row["mode"])
    return row


def _student(row) -> dict:
    row = dict(row)
    row["active"] = bool(row.get("active", 1))
    row["display_name"] = display_name(row)
    return row


# ---------- 错题本 HTML ----------

def mistakes_html(profile: dict, crops: list[bytes | None]) -> str:
    """单文件错题本：按批次倒序列出错题截图、题目、正确答案与涉及知识点；crops 与 mistakes 对齐。"""
    student = profile["student"]
    totals = profile["totals"]
    parts = [f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>错题本 · {escape(display_name(student))}</title>
<style>
body{{font-family:-apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif;max-width:860px;margin:0 auto;padding:24px;color:#1f2328}}
h1{{font-size:22px;margin:0 0 4px}} .meta{{color:#6b7280;font-size:13px;margin-bottom:20px}}
.scope{{background:#fff8e6;border:1px solid #f3d98b;border-radius:8px;padding:10px 12px;font-size:13px;margin-bottom:20px}}
.item{{display:flex;gap:16px;border:1px solid #e5e7eb;border-radius:10px;padding:12px;margin-bottom:14px;break-inside:avoid}}
.item img{{width:280px;max-height:280px;object-fit:contain;background:#fafafa;border-radius:6px;flex:none}}
.q{{font-size:14px;line-height:1.6}} .q .title{{font-weight:600}}
.tag{{display:inline-block;background:#eef2ff;color:#3730a3;border-radius:999px;padding:1px 8px;font-size:12px;margin:2px 6px 0 0}}
.sub{{color:#6b7280;font-size:13px}} .wrong{{color:#b91c1c}} .right{{color:#15803d}}
</style></head><body>
<h1>错题本 · {escape(display_name(student))}</h1>
<div class="meta">{escape(student.get("class_name") or "")} · {totals['batches']} 次作业 · 错题 {totals['wrong']} / {totals['answers']} 题</div>
<div class="scope">{escape(SCOPE)}</div>"""]
    current = None
    for item, crop in zip(profile["mistakes"], crops):
        if item["batch_id"] != current:
            current = item["batch_id"]
            parts.append(f'<h2 style="font-size:16px;margin:22px 0 10px">{escape(item["batch_title"])}'
                         f'<span class="sub"> · {escape((item["created_at"] or "")[:10])}</span></h2>')
        image = f'<img src="data:image/jpeg;base64,{base64.b64encode(crop).decode()}" alt="错题截图">' if crop else ""
        points = "".join(f'<span class="tag">{escape(p)}</span>' for p in item["knowledge_points"])
        extra = ""
        if item["analysis"]:
            extra += f'<div class="sub">解析：{escape(item["analysis"])}</div>'
        if item["teacher_comment"]:
            extra += f'<div class="sub">老师批语：{escape(item["teacher_comment"])}</div>'
        parts.append(f"""<div class="item">{image}<div class="q">
<div class="sub">第 {item['page_number']} 页 · 第 {escape(str(item["question_index"]))} 题</div>
<div class="title">{escape(item["question_title"])}</div>
<div>学生作答：<span class="wrong">{escape(item["answer"] or "（未识别）")}</span></div>
<div>正确答案：<span class="right">{escape(item["right_answer"] or "—")}</span></div>
{extra}<div>{points}</div></div></div>""")
    parts.append("</body></html>")
    return "".join(parts)
