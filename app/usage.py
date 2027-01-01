"""用量与额度：按学校、老师维度统计每月批改页数 / 题数，并支持设置月限额。

用量直接从 batches/pages 推导（按批次创建月份归属），历史数据天然可统计，重试不重复计。
限额只拦截新的上传，不中断进行中的批改；达到 80% 时前端提醒。
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import date

WARN_RATIO = 0.8
QUOTA_SCHEMA = """
CREATE TABLE IF NOT EXISTS quota_settings (
    scope TEXT NOT NULL CHECK(scope IN ('school','user')), target_id TEXT NOT NULL,
    monthly_pages INTEGER, updated_at TEXT NOT NULL, updated_by TEXT,
    PRIMARY KEY(scope, target_id)
);
"""


class QuotaExceeded(ValueError):
    def __init__(self, message: str, summary: dict):
        super().__init__(message)
        self.summary = summary


def ensure_schema(db):
    db.executescript(QUOTA_SCHEMA)


def current_month(today: date | None = None) -> str:
    return (today or date.today()).strftime("%Y-%m")


def _now() -> str:
    from datetime import datetime
    return datetime.now().isoformat(timespec="seconds")


def _month_range(month: str) -> tuple[str, str]:
    """[本月 1 日, 下月 1 日)：批次 created_at 是 ISO 字符串，按字典序比较即可。"""
    year, mon = (int(x) for x in month.split("-")[:2])
    if mon == 12:
        return f"{year}-12-01", f"{year + 1}-01-01"
    return f"{year:04d}-{mon:02d}-01", f"{year:04d}-{mon + 1:02d}-01"


def _questions_of(result_text: str | None) -> int:
    try:
        result = json.loads(result_text) if result_text else None
    except (TypeError, ValueError):
        return 0
    return sum(len(p.get("questions") or []) for p in (result or {}).get("pages") or [])


class UsageService:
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

    # ---- 用量 ----
    def usage(self, *, school_id: str | None = None, owner_user_id: str | None = None, month: str | None = None) -> dict:
        """{(owner_user_id or ''): {pages, questions, batches}}；单租户部署（两者皆空）按全部批次统计。"""
        month = month or current_month()
        clauses, args = ["b.created_at >= ? AND b.created_at < ?"], list(_month_range(month))
        if school_id is not None:
            clauses.append("b.school_id = ?")
            args.append(school_id)
        if owner_user_id is not None:
            clauses.append("b.owner_user_id = ?")
            args.append(owner_user_id)
        out: dict[str, dict] = {}
        with self._db() as db:
            rows = db.execute("SELECT b.owner_user_id AS uid, b.id AS batch_id, p.result FROM batches b "
                              "JOIN pages p ON p.batch_id = b.id WHERE " + " AND ".join(clauses), args).fetchall()
        for row in rows:
            entry = out.setdefault(row["uid"] or "", {"pages": 0, "questions": 0, "batches": set()})
            entry["pages"] += 1
            entry["questions"] += _questions_of(row["result"])
            entry["batches"].add(row["batch_id"])
        for entry in out.values():
            entry["batches"] = len(entry["batches"])
        return out

    # ---- 限额 ----
    def quota(self, db, *, school_id: str | None, owner_user_id: str | None) -> int | None:
        """老师级限额优先于学校级；都为空表示不限。"""
        if owner_user_id is not None:
            row = db.execute("SELECT monthly_pages FROM quota_settings WHERE scope='user' AND target_id=?", (owner_user_id,)).fetchone()
            if row and row["monthly_pages"] is not None:
                return int(row["monthly_pages"])
        if school_id is not None:
            row = db.execute("SELECT monthly_pages FROM quota_settings WHERE scope='school' AND target_id=?", (school_id,)).fetchone()
            if row and row["monthly_pages"] is not None:
                return int(row["monthly_pages"])
        return None

    def set_quota(self, *, scope: str, target_id: str, monthly_pages: int | None, updated_by: str | None) -> dict:
        if scope not in ("school", "user"):
            raise ValueError("scope 只能是 school 或 user")
        if monthly_pages is not None and monthly_pages < 0:
            raise ValueError("限额不能为负数")
        with self._db(write=True) as db:
            db.execute("INSERT INTO quota_settings(scope, target_id, monthly_pages, updated_at, updated_by) VALUES (?,?,?,?,?) "
                       "ON CONFLICT(scope, target_id) DO UPDATE SET monthly_pages=excluded.monthly_pages, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                       (scope, target_id, monthly_pages, _now(), updated_by))
            row = db.execute("SELECT * FROM quota_settings WHERE scope=? AND target_id=?", (scope, target_id)).fetchone()
            return dict(row)

    def summary(self, *, school_id: str | None = None, owner_user_id: str | None = None, month: str | None = None,
                names: dict[str, str] | None = None) -> dict:
        """老师看自己（含学校剩余额度）；学校管理员看全校与各位老师。"""
        month = month or current_month()
        own = self.usage(school_id=school_id, owner_user_id=owner_user_id, month=month)
        me = own.get(owner_user_id or "", {"pages": 0, "questions": 0, "batches": 0})
        with self._db() as db:
            quota = self.quota(db, school_id=school_id, owner_user_id=owner_user_id)
        remaining = None if quota is None else max(0, quota - me["pages"])
        out = {"month": month, "pages": me["pages"], "questions": me["questions"], "batches": me["batches"],
               "quota": quota, "remaining": remaining,
               "ratio": None if quota in (None, 0) else round(me["pages"] / quota, 3),
               "warn": bool(quota and me["pages"] >= quota * WARN_RATIO),
               "exhausted": bool(quota is not None and me["pages"] >= quota)}
        if owner_user_id is None:
            # 学校/平台视角：按老师拆分，并带上各位老师的限额
            by_teacher = []
            with self._db() as db:
                for uid, usage in sorted(own.items(), key=lambda kv: -kv[1]["pages"]):
                    by_teacher.append({"user_id": uid, "name": (names or {}).get(uid, uid or "单租户"),
                                       **usage, "quota": self.quota(db, school_id=school_id, owner_user_id=uid or None)})
            out["teachers"] = by_teacher
        return out

    def ensure_capacity(self, *, school_id: str | None, owner_user_id: str | None, additional_pages: int, month: str | None = None) -> dict:
        """新上传前检查：本月已用 + 新增页数不能超过限额；超了抛 QuotaExceeded（不中断进行中的批改）。"""
        month = month or current_month()
        summary = self.summary(school_id=school_id, owner_user_id=owner_user_id, month=month)
        quota = summary["quota"]
        if quota is not None and summary["pages"] + additional_pages > quota:
            raise QuotaExceeded(
                f"本月批改额度不足：已用 {summary['pages']} 页 / 限额 {quota} 页，本次还要上传 {additional_pages} 页。"
                "请联系管理员调整限额，或下月再试。", summary)
        return summary
