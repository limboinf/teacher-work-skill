"""个人资料库：讲评课教案、家校沟通草稿、学情报告等自动沉淀到这里，按老师隔离。

只服务老师个人（及后期教研组），不做公开分享；每份资料带来源批次，便于回溯依据。
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

KINDS = {
    "lesson_plan": "讲评课教案",
    "notice": "班级通报草稿",
    "message": "个别沟通草稿",
    "report": "学情报告",
}
SUMMARY_CHARS = 160


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _new_id() -> str:
    return uuid.uuid4().hex[:16]


SCHEMA = """
CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY, school_id TEXT, owner_user_id TEXT, kind TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, source_batch_id TEXT, meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS materials_owner ON materials(school_id, owner_user_id, kind, created_at);
"""


def ensure_schema(db):
    db.executescript(SCHEMA)


def summary_of(body: str) -> str:
    text = " ".join((body or "").split())
    return text[:SUMMARY_CHARS] + ("…" if len(text) > SUMMARY_CHARS else "")


class MaterialStore:
    def __init__(self, db_path):
        self.db_path = db_path
        with self._db() as db:
            ensure_schema(db)

    @contextmanager
    def _db(self, *, write: bool = False):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def _describe(row, *, uid: str | None, admin: bool, with_body: bool = False) -> dict:
        out = {k: row[k] for k in ("id", "school_id", "owner_user_id", "kind", "title", "source_batch_id",
                                   "meta", "created_at", "updated_at", "batch_title")}
        out["kind_label"] = KINDS.get(out["kind"], out["kind"])
        out["meta"] = json.loads(out["meta"] or "{}")
        out["can_edit"] = bool(admin or (uid is None and out["owner_user_id"] is None) or out["owner_user_id"] == uid)
        if with_body:
            out["body"] = row["body"]
        else:
            out["summary"] = summary_of(row["body"])
        return out

    def _scope(self, *, school_id: str | None, owner_user_id: str | None, read_only: bool):
        """返回 (WHERE 片段列表, 参数, 当前用户 id, 是否学校管理员)。单租户部署没有 school/owner：全部可见可改。"""
        if school_id is None and owner_user_id is None:
            return [], {}, None, True
        if read_only:
            return ["m.school_id = :sid"], {"sid": school_id}, owner_user_id, False
        return ["m.school_id = :sid", "m.owner_user_id = :uid"], {"sid": school_id, "uid": owner_user_id}, owner_user_id, False

    def create(self, kind: str, title: str, body: str, *, source_batch_id: str | None = None, meta: dict | None = None,
               school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        if kind not in KINDS:
            raise ValueError("未知资料类型")
        title, body = (title or "").strip()[:120], body or ""
        if not title or not body.strip():
            raise ValueError("资料需要标题和内容")
        mid, now = _new_id(), _now()
        with self._db(write=True) as db:
            db.execute("INSERT INTO materials(id, school_id, owner_user_id, kind, title, body, source_batch_id, meta, created_at, updated_at) "
                       "VALUES (?,?,?,?,?,?,?,?,?,?)",
                       (mid, school_id, owner_user_id, kind, title, body, source_batch_id, json.dumps(meta or {}, ensure_ascii=False), now, now))
        return self.get(mid, school_id=school_id, owner_user_id=owner_user_id)

    def list(self, *, kind: str | None = None, q: str | None = None, source_batch_id: str | None = None,
             school_id: str | None = None, owner_user_id: str | None = None, read_only: bool = False) -> list[dict]:
        with self._db() as db:
            clauses, args, uid, admin = self._scope(school_id=school_id, owner_user_id=owner_user_id, read_only=read_only)
            if kind:
                clauses.append("m.kind = :kind")
                args["kind"] = kind
            if source_batch_id:
                clauses.append("m.source_batch_id = :bid")
                args["bid"] = source_batch_id
            if q:
                clauses.append("(m.title LIKE :q OR m.body LIKE :q)")
                args["q"] = f"%{q.strip()}%"
            rows = db.execute("SELECT m.*, b.title AS batch_title FROM materials m LEFT JOIN batches b ON b.id = m.source_batch_id" +
                              (" WHERE " + " AND ".join(clauses) if clauses else "") +
                              " ORDER BY m.created_at DESC, m.id DESC LIMIT 500", args).fetchall()
            return [self._describe(row, uid=uid, admin=admin) for row in rows]

    def get(self, material_id: str, *, school_id: str | None = None, owner_user_id: str | None = None,
            read_only: bool = False) -> dict:
        with self._db() as db:
            clauses, args, uid, admin = self._scope(school_id=school_id, owner_user_id=owner_user_id, read_only=read_only)
            clauses.append("m.id = :mid")
            args["mid"] = material_id
            row = db.execute("SELECT m.*, b.title AS batch_title FROM materials m LEFT JOIN batches b ON b.id = m.source_batch_id" +
                             " WHERE " + " AND ".join(clauses), args).fetchone()
            if row is None:
                raise ValueError("资料不存在")
            return self._describe(row, uid=uid, admin=admin, with_body=True)

    def update(self, material_id: str, *, title: str | None = None, body: str | None = None,
               school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        with self._db(write=True) as db:
            current = self.get(material_id, school_id=school_id, owner_user_id=owner_user_id)
            new_title = (title if title is not None else current["title"]).strip()[:120]
            if not new_title or not (body if body is not None else current["body"]).strip():
                raise ValueError("资料需要标题和内容")
            db.execute("UPDATE materials SET title=?, body=?, updated_at=? WHERE id=?",
                       (new_title, body if body is not None else current["body"], _now(), material_id))
        return self.get(material_id, school_id=school_id, owner_user_id=owner_user_id)

    def delete(self, material_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> None:
        with self._db(write=True) as db:
            self.get(material_id, school_id=school_id, owner_user_id=owner_user_id)
            db.execute("DELETE FROM materials WHERE id=?", (material_id,))

    def count_by_kind(self, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        with self._db() as db:
            clauses, args, _, _ = self._scope(school_id=school_id, owner_user_id=owner_user_id, read_only=False)
            return {r["kind"]: r["n"] for r in db.execute(
                "SELECT m.kind AS kind, COUNT(*) AS n FROM materials m" + (" WHERE " + " AND ".join(clauses) if clauses else "") + " GROUP BY m.kind", args)}
