"""标准答案批改的服务层：答卷归组、判分运行、快照发布、影响预览与批量重判。

与 BatchService 共用同一个 SQLite；这里只负责 answer_key 模式特有的表与流程：
  submissions      一名学生的一份答卷（可含多页）
  grading_runs     一次判分运行：批次 + 模板版本 + 规则版本 + 输入摘要 + 结果快照
  batches.paper_version_id / grading_run_id  当前生效的模板版本与运行

并发保护（方案 §8）：预览时固定批次 revision、各页 revision、模板版本；发布时在同一事务里重新核对，
任一输入变化就拒绝过期快照。人工改判（teacher）永远优先于规则结果，批量重判不覆盖。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime

from . import grading_rules
from .answer_matching import MATCHED, NEEDS_REVIEW, match_paper
from .error_types import apply_error_types
from .homework_marker import recount, state_key
from .paper_templates import ensure_schema as ensure_template_schema

RULES_VERSION = grading_rules.RULE_VERSION
MAX_SUBMISSIONS = 300

SCHEMA = """
CREATE TABLE IF NOT EXISTS submissions (
    submission_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, label TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
    UNIQUE(batch_id, position)
);
CREATE TABLE IF NOT EXISTS grading_runs (
    grading_run_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, paper_version_id TEXT NOT NULL,
    rules_version INTEGER NOT NULL, input_digest TEXT NOT NULL, status TEXT NOT NULL,
    snapshot TEXT, preview TEXT, idempotency_key TEXT, created_at TEXT NOT NULL, published_at TEXT,
    created_by TEXT
);
CREATE INDEX IF NOT EXISTS grading_runs_batch_idx ON grading_runs(batch_id, created_at);
"""

BATCH_COLUMNS = {"grading_mode": "TEXT", "paper_version_id": "TEXT", "grading_run_id": "TEXT",
                 "revision": "INTEGER DEFAULT 0"}
PAGE_COLUMNS = {"submission_id": "TEXT", "submission_page": "INTEGER"}


def ensure_schema(db):
    db.executescript(SCHEMA)
    ensure_template_schema(db)
    for table, columns in (("batches", BATCH_COLUMNS), ("pages", PAGE_COLUMNS)):
        existing = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
        for name, kind in columns.items():
            if name not in existing:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()[:32]


class AnswerKeyService:
    def __init__(self, batch_service):
        self.service = batch_service
        self.db_path = batch_service.db_path
        with self._db() as db:
            ensure_schema(db)

    @contextmanager
    def _db(self):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout=30000")
        try:
            with db:
                yield db
        finally:
            db.close()

    # ---------- 归组 ----------

    def group_submissions(self, batch_id: str, groups: list[dict], *, school_id: str | None = None,
                          owner_user_id: str | None = None) -> list[dict]:
        """按老师确认的归组写 submissions：groups = [{label, page_ids: [...]}]。

        一页只能属于一份答卷；重名文件不会合并——每份答卷有独立 submission_id，label 只是显示。
        """
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.service._owned_batch(db, batch_id, school_id, owner_user_id)
            page_ids = {r["id"] for r in db.execute("SELECT id FROM pages WHERE batch_id=?", (batch_id,))}
            seen: set[str] = set()
            for index, group in enumerate(groups):
                label = str(group.get("label") or f"答卷 {index + 1:03d}")[:60]
                ids = [p for p in group.get("page_ids") or [] if p]
                if not ids:
                    raise ValueError(f"「{label}」没有页面")
                for pid in ids:
                    if pid not in page_ids:
                        raise ValueError("页面不存在")
                    if pid in seen:
                        raise ValueError(f"页面 {pid} 出现在多份答卷里，请检查归组")
                    seen.add(pid)
            if len(groups) > MAX_SUBMISSIONS:
                raise ValueError(f"一个批次最多 {MAX_SUBMISSIONS} 份答卷")
            db.execute("DELETE FROM submissions WHERE batch_id=?", (batch_id,))
            db.execute("UPDATE pages SET submission_id=NULL, submission_page=NULL WHERE batch_id=?", (batch_id,))
            out = []
            for index, group in enumerate(groups):
                sid = _new_id("sub")
                db.execute("INSERT INTO submissions (submission_id, batch_id, label, position, created_at) VALUES (?,?,?,?,?)",
                           (sid, batch_id, str(group.get("label") or f"答卷 {index + 1:03d}")[:60], index, _now()))
                for pno, pid in enumerate(group["page_ids"], 1):
                    db.execute("UPDATE pages SET submission_id=?, submission_page=? WHERE id=?", (sid, pno, pid))
                out.append({"submission_id": sid, "label": group.get("label") or f"答卷 {index + 1:03d}", "page_ids": group["page_ids"]})
            self._bump_batch_revision(db, batch_id)
        return out

    def suggest_groups(self, batch_id: str) -> list[dict]:
        """优先按已绑定的学生归组（一人多页自动合并为一份答卷）；未绑定的页面回退按文件名前缀建议。"""
        pages = self.service.get_batch(batch_id)["pages"]
        student_ids = [p["student_id"] for p in pages if p.get("student_id")]
        student_names: dict[str, str] = {}
        if student_ids:
            unique_ids = list(dict.fromkeys(student_ids))
            with self._db() as db:
                rows = db.execute(
                    f"SELECT id, name, alias, student_no FROM students WHERE id IN ({','.join('?' * len(unique_ids))})",
                    unique_ids,
                ).fetchall()
            for r in rows:
                student_names[r["id"]] = (r["name"] or r["alias"] or r["student_no"] or "未命名").strip()

        by_student: dict[str, list[str]] = {}
        unbound_pages: list[dict] = []
        for page in pages:
            sid = page.get("student_id")
            if sid:
                by_student.setdefault(sid, []).append(page["id"])
            else:
                unbound_pages.append(page)

        groups: list[dict] = [
            {"label": student_names.get(sid, f"学生 {i + 1}"), "page_ids": ids}
            for i, (sid, ids) in enumerate(by_student.items())
        ]

        suggestions: dict[str, list[str]] = {}
        for page in unbound_pages:
            stem = _page_stem(page["name"])
            suggestions.setdefault(stem, []).append(page["id"])
        # 一个前缀对应多页且页码后缀不重复 → 一份答卷多页；否则每页一份
        for stem, ids in suggestions.items():
            if len(ids) == 1:
                groups.append({"label": stem, "page_ids": ids})
            else:
                numbered = [_page_number(self.service.get_page(i)["name"]) for i in ids]
                if all(n is not None for n in numbered) and len(set(numbered)) == len(numbered):
                    groups.append({"label": stem, "page_ids": [i for _, i in sorted(zip(numbered, ids))]})
                else:
                    groups.extend({"label": f"{stem} ({n + 1})", "page_ids": [i]} for n, i in enumerate(ids))
        return groups

    def list_submissions(self, batch_id: str) -> list[dict]:
        with self._db() as db:
            rows = [dict(r) for r in db.execute("SELECT * FROM submissions WHERE batch_id=? ORDER BY position", (batch_id,))]
            pages = [dict(r) for r in db.execute("SELECT id, position, name, status, submission_id, submission_page FROM pages WHERE batch_id=? ORDER BY position", (batch_id,))]
        by_sub: dict[str, list] = {}
        for p in pages:
            by_sub.setdefault(p["submission_id"], []).append(p)
        for r in rows:
            r["pages"] = by_sub.get(r["submission_id"], [])
        return rows

    # ---------- 判分运行 ----------

    def bind_template(self, batch_id: str, paper_version_id: str, *, school_id: str | None = None,
                      owner_user_id: str | None = None) -> dict:
        """把批次切到 answer_key 模式并绑定一个已确认的模板版本（不自动判分）。"""
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.service._owned_batch(db, batch_id, school_id, owner_user_id)
            row = db.execute("SELECT state, template FROM paper_versions WHERE paper_version_id=?", (paper_version_id,)).fetchone()
            if row is None:
                raise ValueError("模板版本不存在")
            if row["state"] != "confirmed":
                raise ValueError("只能绑定已确认的模板版本")
            db.execute("UPDATE batches SET grading_mode='answer_key', paper_version_id=? WHERE id=?", (paper_version_id, batch_id))
            self._bump_batch_revision(db, batch_id)
        return {"batch_id": batch_id, "grading_mode": "answer_key", "paper_version_id": paper_version_id}

    def _inputs(self, db, batch_id: str) -> dict:
        """固定判分输入：模板版本 + 每页结果 revision + 归组。用于预览/发布的版本核对。"""
        batch = db.execute("SELECT id, grading_mode, paper_version_id, revision FROM batches WHERE id=?", (batch_id,)).fetchone()
        if batch is None:
            raise ValueError("批次不存在")
        if batch["grading_mode"] != "answer_key" or not batch["paper_version_id"]:
            raise ValueError("批次尚未绑定答案模板")
        pages = {r["id"]: r["revision"] for r in db.execute(
            "SELECT p.id, COALESCE(json_extract(p.result, '$.revision'), 0) AS revision FROM pages p WHERE p.batch_id=?", (batch_id,))}
        # 全部用 JSON 原生类型（list/dict），保证预览落库再读回后比较相等
        subs = [[r[0], r[1]] for r in db.execute("SELECT submission_id, group_concat(id) FROM (SELECT p.submission_id, p.id FROM pages p WHERE p.batch_id=? AND p.submission_id IS NOT NULL ORDER BY p.submission_id, p.submission_page) GROUP BY submission_id", (batch_id,))]
        return {"paper_version_id": batch["paper_version_id"], "batch_revision": batch["revision"] or 0,
                "pages": pages, "submissions": subs}

    def _compute(self, db, batch_id: str, paper_version_id: str) -> dict:
        """基于已有识别证据计算候选快照（不请求云端）。"""
        version = db.execute("SELECT template FROM paper_versions WHERE paper_version_id=?", (paper_version_id,)).fetchone()
        template = json.loads(version["template"])
        submissions = [dict(r) for r in db.execute("SELECT * FROM submissions WHERE batch_id=? ORDER BY position", (batch_id,))]
        pages = [dict(r) for r in db.execute("SELECT id, position, name, status, error, result, submission_id FROM pages WHERE batch_id=? ORDER BY position", (batch_id,))]
        by_sub: dict[str, list] = {}
        for p in pages:
            if p["submission_id"]:
                by_sub.setdefault(p["submission_id"], []).append(p)
        candidates = []
        for sub in submissions:
            sub_pages = by_sub.get(sub["submission_id"], [])
            merged = {"pages": []}
            for p in sub_pages:
                result = json.loads(p["result"]) if p["result"] else None
                if not result or result.get("error"):
                    merged["pages"].append({"page_id": p["id"], "error": {"code": p["status"], "message": p["error"] or "未完成"}, "questions": []})
                    continue
                for output in result.get("pages") or []:
                    merged["pages"].append({**output, "page_id": p["id"]})
            match = match_paper(template, merged)
            for qm in match["questions"]:
                tq = next(q for q in template["questions"] if q["question_id"] == qm.question_id)
                slot_out = []
                if qm.status == MATCHED:
                    for slot in tq["slots"]:
                        qi, ai = qm.slot_bindings[slot["slot_id"]]
                        # 找到 (qi, ai) 对应的实际作答：匹配是在合并 result 上做的，按顺序重走
                        answer, page_id, page_no, cloud_question = _locate(merged, qi, ai)
                        effective = (answer.get("recognized_text_effective") or answer.get("handwriting") or "") if answer else ""
                        outcome = grading_rules.evaluate(slot["rule"], effective)
                        slot_out.append({"slot_id": slot["slot_id"], "page_id": page_id, "page_number": page_no,
                                         "question_index": qi, "answer_index": ai,
                                         "recognized_text_raw": answer.get("handwriting", "") if answer else "",
                                         "recognized_text_effective": effective,
                                         "rule_result": outcome.as_dict(),
                                         "cloud_result": {"status": state_key(answer.get("is_correct")) if answer else None} if answer else None,
                                         "teacher_override": bool(answer and answer.get("reviewed")) if answer else False,
                                         "teacher_value": answer.get("is_correct") if answer and answer.get("reviewed") else None})
                else:
                    slot_out = [{"slot_id": slot["slot_id"], "page_id": None, "rule_result": {"status": grading_rules.PENDING, "reason_code": qm.reason},
                                 "cloud_result": None, "teacher_override": False} for slot in tq["slots"]]
                candidates.append({"submission_id": sub["submission_id"], "label": sub["label"], "question_id": qm.question_id,
                                   "display_path": qm.display_path, "match_status": qm.status, "match_reason": qm.reason,
                                   "match_candidates": qm.candidates, "slots": slot_out})
        return {"paper_version_id": paper_version_id, "rules_version": RULES_VERSION, "items": candidates}

    def preview(self, batch_id: str, *, school_id: str | None = None, owner_user_id: str | None = None,
                paper_version_id: str | None = None, idempotency_key: str | None = None) -> dict:
        """计算候选快照与影响预览，不落库为生效结果。返回 preview 供老师确认。"""
        with self._db() as db:
            self.service._owned_batch(db, batch_id, school_id, owner_user_id)
            inputs = self._inputs(db, batch_id)
            target = paper_version_id or inputs["paper_version_id"]
            current = db.execute("SELECT grading_run_id FROM batches WHERE id=?", (batch_id,)).fetchone()["grading_run_id"]
            snapshot = self._compute(db, batch_id, target)
            digest = _digest({"inputs": inputs, "snapshot": snapshot})
            run_id = _new_id("run")
            db.execute("""INSERT INTO grading_runs (grading_run_id, batch_id, paper_version_id, rules_version, input_digest,
                status, preview, idempotency_key, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                       (run_id, batch_id, target, RULES_VERSION, digest, "preview", json.dumps({"inputs": inputs, "snapshot": snapshot}, ensure_ascii=False),
                        idempotency_key, _now(), owner_user_id))
        return {"grading_run_id": run_id, "input_digest": digest, "inputs": inputs, "snapshot": snapshot,
                "impact": _impact(snapshot), "current_run_id": current, "target_version_id": target}

    def publish(self, batch_id: str, grading_run_id: str, *, school_id: str | None = None,
                owner_user_id: str | None = None) -> dict:
        """把预览过的候选快照发布为生效结果：事务内核对输入未变，逐页写回（不覆盖人工改判）。"""
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.service._owned_batch(db, batch_id, school_id, owner_user_id)
            run = db.execute("SELECT * FROM grading_runs WHERE grading_run_id=? AND batch_id=?", (grading_run_id, batch_id)).fetchone()
            if run is None:
                raise ValueError("判分运行不存在")
            if run["status"] == "published":
                return {"grading_run_id": grading_run_id, "status": "published", "unchanged": True}
            preview = json.loads(run["preview"])
            inputs_now = self._inputs(db, batch_id)
            if inputs_now != preview["inputs"]:
                raise ValueError("输入已变化（有新的复核保存或归组调整），请重新预览后再发布")
            if inputs_now["paper_version_id"] != preview["snapshot"]["paper_version_id"]:
                # 目标模板版本与当前绑定不同：发布时一并切换
                pass
            snapshot = preview["snapshot"]
            # 逐页写回：规则结果投影到 is_correct，但老师已复核的作答保持老师的判定
            written = 0
            for item in snapshot["items"]:
                page_ids = sorted({s["page_id"] for s in item["slots"] if s.get("page_id")})
                for page_id in page_ids:
                    row = db.execute("SELECT result FROM pages WHERE id=?", (page_id,)).fetchone()
                    result = json.loads(row["result"]) if row and row["result"] else None
                    if not result:
                        continue
                    changed = False
                    for s in item["slots"]:
                        if s.get("page_id") != page_id or not s.get("rule_result"):
                            continue
                        answer = _answer_at(result, s["question_index"], s["answer_index"])
                        if answer is None:
                            continue
                        rule_status = s["rule_result"]["status"]
                        rule_value = True if rule_status == grading_rules.CORRECT else False if rule_status == grading_rules.WRONG else None
                        answer["rule_result"] = s["rule_result"]
                        answer["paper_version_id"] = snapshot["paper_version_id"]
                        answer["grading_run_id"] = grading_run_id
                        if s.get("teacher_override") and s.get("teacher_value") is not None:
                            # 老师已明确判定：保留老师的判定与记录，不静默覆盖
                            answer["decision_source"] = "teacher"
                            answer["grading_status"] = state_key(s["teacher_value"])
                            answer["is_correct"] = s["teacher_value"]
                            answer["reason_code"] = None
                            # 但规则结果与老师判定冲突 → 标记需要重新确认（依据变了）
                            conflicts = rule_value is not None and rule_value != (s["teacher_value"] is True)
                            answer["needs_review"] = bool(conflicts)
                            answer["rule_conflict"] = bool(conflicts)
                            if conflicts:
                                answer["review_flags"] = sorted(set((answer.get("review_flags") or []) + ["答案模板已更新，规则结果与你的判定不一致，请重新确认"]))
                        else:
                            answer["decision_source"] = "rule"
                            answer["grading_status"] = rule_status
                            answer["is_correct"] = rule_value
                            answer["needs_review"] = rule_status in (grading_rules.PENDING, grading_rules.UNGRADED)
                            answer["reason_code"] = s["rule_result"].get("reason_code")
                        changed = True
                    if changed:
                        result["grading_run_id"] = grading_run_id
                        result["paper_version_id"] = snapshot["paper_version_id"]
                        result["schema_version"] = 2
                        result["revision"] = result.get("revision", 0) + 1
                        recount(result)
                        db.execute("UPDATE pages SET result=? WHERE id=?", (json.dumps(result, ensure_ascii=False), page_id))
                        written += 1
            db.execute("UPDATE grading_runs SET status='published', snapshot=preview, published_at=? WHERE grading_run_id=?", (_now(), grading_run_id))
            db.execute("UPDATE batches SET grading_run_id=?, paper_version_id=? WHERE id=?",
                       (grading_run_id, snapshot["paper_version_id"], batch_id))
            self._bump_batch_revision(db, batch_id)
        return {"grading_run_id": grading_run_id, "status": "published", "pages_written": written}

    def current_snapshot(self, batch_id: str) -> dict | None:
        with self._db() as db:
            row = db.execute("""SELECT r.* FROM grading_runs r JOIN batches b ON b.grading_run_id=r.grading_run_id
                WHERE b.id=? AND r.status='published'""", (batch_id,)).fetchone()
        if row is None:
            return None
        out = dict(row)
        out["snapshot"] = json.loads(out["snapshot"])["snapshot"]
        out["impact"] = _impact(out["snapshot"])
        return out

    def _bump_batch_revision(self, db, batch_id: str):
        db.execute("UPDATE batches SET revision=COALESCE(revision, 0) + 1 WHERE id=?", (batch_id,))


# ---------- 辅助 ----------

def _locate(merged: dict, qi: int, ai: int):
    """在合并 result 里按 (qi, ai) 找作答：匹配时 cloud 题目是按页顺序展平的下标。"""
    n = 0
    for page_no, page in enumerate(merged["pages"], 1):
        for question in page.get("questions") or []:
            if n == qi:
                answers = question.get("answers") or []
                if ai < len(answers):
                    return answers[ai], page.get("page_id"), page_no, question
                return None, page.get("page_id"), page_no, question
            n += 1
    return None, None, None, None


def _answer_at(result: dict, qi: int, ai: int):
    n = 0
    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            if n == qi:
                answers = question.get("answers") or []
                return answers[ai] if ai < len(answers) else None
            n += 1
    return None


def _page_stem(name: str) -> str:
    import re
    stem = re.sub(r"\.[^.]+$", "", name)
    return re.sub(r"[-_ ]?(?:第)?\d+\s*(?:页)?$", "", stem).strip("-_ ") or stem


def _page_number(name: str):
    import re
    m = re.search(r"(\d+)\s*(?:页)?\.[^.]+$", name)
    return int(m.group(1)) if m else None


def _impact(snapshot: dict) -> dict:
    """影响预览：按状态计数、涉及答卷数、人工改判数、分值变化。"""
    counts = {"correct": 0, "wrong": 0, "pending_review": 0, "ungraded": 0}
    subs, overrides, score, full = set(), 0, 0.0, 0.0
    for item in snapshot["items"]:
        subs.add(item["submission_id"])
        for s in item["slots"]:
            rr = s.get("rule_result") or {}
            counts[rr.get("status", "ungraded")] = counts.get(rr.get("status", "ungraded"), 0) + 1
            overrides += 1 if s.get("teacher_override") else 0
            full += float(rr.get("max_score") or 0)
            score += float(rr.get("score") or 0)
    return {"submissions": len(subs), "slots": sum(counts.values()), "counts": counts,
            "teacher_overrides": overrides, "score": round(score, 2), "max_score": round(full, 2),
            "complete": counts["pending_review"] == 0 and counts["ungraded"] == 0}
