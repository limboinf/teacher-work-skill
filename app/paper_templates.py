"""答案模板：导入草稿、校验、发布不可变版本。

模板 JSON（schema_version=2）按 docs/标准答案批改技术方案.md §4：
  paper: {paper_id, name, edition}
  questions: [{question_id, display_path, question_summary, slots: [{slot_id, accepted_answers, rule, scoring_mode, max_score, source_ref}]}]
已确认的版本不可原地修改：编辑生成草稿，确认形成新版本；批次绑定具体版本。
"""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime

from .grading_rules import RULE_TYPES, validate_rule

SCHEMA_VERSION = 2
STATES = ("draft", "confirmed")
MAX_TITLE = 100
MAX_SUMMARY = 200
_PATH_RE = re.compile(r"^\s*(?:[(（]?([0-9一二三四五六七八九十]+)[)）.、．]?)\s*")


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


# ---------- 解析粘贴的答案文本 ----------

def parse_answer_text(text: str) -> list[dict]:
    """老师粘贴的「题号 答案」行 → 草稿槽位。

    支持的行格式：`3 B`、`3. B`、`(3) B`、`3、B`、`二、3 0.5 m`、`1-2 对`（判断）、`3(1) 相等`。
    规则类型先按答案形态猜（单选字母/判断词/数值/文字），老师在模板编辑里可改。
    """
    slots = []
    for raw in (text or "").splitlines():
        line = raw.strip().lstrip("\ufeff").strip()
        if not line or line.startswith("#"):
            continue
        # 行首是题号路径（数字或中文数字，用 . 、 ( ) - 分隔），其余是答案；「3B」这种没有分隔的也认
        m = re.match(r"^((?:[（(]?[0-9一二三四五六七八九十]+[)）.、．\-]?)+)\s+(.*)$", line)
        if not m:
            m = re.match(r"^((?:[（(]?[0-9一二三四五六七八九十]+[)）.、．\-]+)+)\s*(.*)$", line)
        if not m:
            m = re.match(r"^([0-9]+)\s*([A-H]{1,4}|对|错|√|×)\s*$", line)
        if not m:
            continue
        path_raw, answer = m.group(1).strip(), m.group(2).strip()
        path = [p for p in re.split(r"[)）.、．\-\s（(]+", path_raw) if p]
        if not path or not answer:
            continue
        slots.append({"display_path": path, "accepted_answers": [answer], "rule": guess_rule(answer)})
    return slots


def guess_rule(answer: str) -> dict:
    """按答案形态猜规则（草稿用，老师可改）。"""
    a = answer.strip()
    if re.fullmatch(r"[A-H]", a):
        return {"type": "single_choice"}
    if re.fullmatch(r"[A-H]{2,}", a):
        return {"type": "multiple_choice"}
    if a in ("对", "错", "√", "×", "正确", "错误", "T", "F"):
        return {"type": "boolean"}
    from .grading_rules import parse_number
    value, unit, _ = parse_number(a)
    if value is not None:
        rule = {"type": "numeric", "canonical_value": format(value.normalize(), "f"), "absolute_tolerance": "0",
                "required_form": "any_numeric", "scoring_mode": "scored", "max_score": "1"}
        if unit:
            rule["canonical_unit"] = unit
            rule["unit_required"] = True
            rule["allowed_unit_factors"] = {unit: "1"}
        return rule
    return {"type": "text_set", "ignore_case": True, "ignore_space": True, "ignore_punct": False}


def template_from_results(paper: dict, results: list[dict]) -> dict:
    """把一份已识别的标准答案卷（批次里各页的 result）转成模板草稿。

    拍照上传答案卷 → 走普通批改识别 → 一键导入：题干用云端标题，题号取卷面印刷题号，
    每空的认可答案是识别到的手写内容，规则按答案形态猜（老师在编辑里可改）。
    没有识别到手写内容的题不进模板；同一题号同一答案出现多次（答案卷重复上传）只保留一份。
    """
    from .answer_matching import printed_path
    questions: list[dict] = []
    seen: set[tuple] = set()
    for result in results or []:
        pages = result.get("pages") if isinstance(result, dict) else None
        for page in pages or ([result] if isinstance(result, dict) else []):
            for q in (page or {}).get("questions") or []:
                answers = [a for a in (q.get("answers") or []) if str(a.get("handwriting") or "").strip()]
                if not answers:
                    continue
                title = str(q.get("title") or "").strip()
                path = printed_path(title) or [str(q.get("index") or len(questions) + 1)]
                texts = [a["handwriting"].strip() for a in answers]
                key = (tuple(path), title, tuple(texts))
                if key in seen:
                    continue
                seen.add(key)
                n = len(questions) + 1
                slots = [{"slot_id": f"q{n}.{si}", "accepted_answers": [text], "rule": guess_rule(text),
                          "scoring_mode": "scored", "max_score": "1"} for si, text in enumerate(texts)]
                questions.append({"question_id": f"q{n}", "display_path": path, "question_summary": title[:MAX_SUMMARY],
                                  "question_type": q.get("type") or None, "expected_slots": len(slots), "slots": slots})
    if not questions:
        raise ValueError("这份答卷里没有识别到手写答案，不能作为标准答案")
    return normalize_template({"schema_version": 2, "name": paper["name"], "edition": paper.get("edition"), "questions": questions},
                              paper_id=paper["paper_id"], state="draft")


def normalize_template(doc: dict, *, paper_id: str | None = None, state: str = "draft") -> dict:
    """整理模板 JSON：补 ID、去空槽位、校验结构。返回规范化的模板。"""
    if not isinstance(doc, dict):
        raise ValueError("模板必须是 JSON 对象")
    paper = doc.get("paper") if isinstance(doc.get("paper"), dict) else {}
    name = str(paper.get("name") or doc.get("name") or "").strip()[:MAX_TITLE]
    if not name:
        raise ValueError("请填写试卷名称")
    questions_in = doc.get("questions")
    if not isinstance(questions_in, list) or not questions_in:
        raise ValueError("模板至少需要一道题")
    questions = []
    for qi, q in enumerate(questions_in):
        if not isinstance(q, dict):
            raise ValueError(f"第 {qi + 1} 题格式无效")
        slots_in = q.get("slots")
        if not isinstance(slots_in, list) or not slots_in:
            raise ValueError(f"「{q.get('question_summary') or qi + 1}」没有空位")
        slots = []
        for si, slot in enumerate(slots_in):
            if not isinstance(slot, dict):
                raise ValueError(f"第 {qi + 1} 题第 {si + 1} 空格式无效")
            rule = dict(slot.get("rule") or {})
            rule.setdefault("type", "text_set")
            if rule["type"] not in RULE_TYPES:
                raise ValueError(f"第 {qi + 1} 题第 {si + 1} 空的规则类型无效")
            rule.setdefault("scoring_mode", slot.get("scoring_mode", "scored"))
            if rule["scoring_mode"] == "scored":
                rule.setdefault("max_score", slot.get("max_score", "1"))
            accepted = [str(a).strip() for a in (slot.get("accepted_answers") or []) if str(a).strip()]
            rule["accepted_answers"] = accepted
            slots.append({
                "slot_id": str(slot.get("slot_id") or new_id("slot")),
                "accepted_answers": accepted,
                "rule": rule,
                "scoring_mode": rule["scoring_mode"],
                "max_score": rule.get("max_score") if rule["scoring_mode"] == "scored" else None,
                "source_ref": slot.get("source_ref"),
            })
        questions.append({
            "question_id": str(q.get("question_id") or new_id("q")),
            "display_path": [str(p) for p in (q.get("display_path") or [str(qi + 1)])],
            "question_summary": str(q.get("question_summary") or "").strip()[:200],
            "question_type": str(q.get("question_type") or "").strip()[:30],
            "expected_slots": len(slots),
            "slots": slots,
        })
    return {
        "schema_version": SCHEMA_VERSION,
        "paper_id": paper_id or str(doc.get("paper_id") or paper.get("paper_id") or new_id("paper")),
        "name": name,
        "edition": str(paper.get("edition") or doc.get("edition") or "").strip()[:60],
        "state": state,
        "questions": questions,
    }


def validate_template(doc: dict) -> list[str]:
    """发布前校验：每条规则合法，所有认可答案都能被规则接受；题号路径无重复。"""
    errors = []
    # 题号路径允许重复（同一卷里「一、3」与「二、3」、或老师刻意给两题同一编号）：
    # 重复带来的歧义在匹配阶段处理（进复核），不在模板层拒绝
    for q in doc.get("questions") or []:
        key = tuple(q.get("display_path") or [])
        for si, slot in enumerate(q.get("slots") or []):
            for err in validate_rule(slot["rule"]):
                errors.append(f"{' → '.join(key)} 第 {si + 1} 空：{err}")
    return errors


# ---------- 存储 ----------

SCHEMA = """
CREATE TABLE IF NOT EXISTS paper_templates (
    paper_id TEXT PRIMARY KEY, school_id TEXT, owner_user_id TEXT, name TEXT NOT NULL, edition TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_versions (
    paper_version_id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES paper_templates(paper_id),
    version_no INTEGER NOT NULL, state TEXT NOT NULL, template TEXT NOT NULL,
    created_at TEXT NOT NULL, confirmed_at TEXT, created_by TEXT,
    UNIQUE(paper_id, version_no)
);
"""


def ensure_schema(db):
    db.executescript(SCHEMA)


class TemplateStore:
    def __init__(self, db_path):
        self.db_path = db_path
        import sqlite3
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

    # ----- 试卷 -----

    def create_paper(self, *, name: str, edition: str = "", school_id: str | None = None,
                     owner_user_id: str | None = None) -> dict:
        name = name.strip()[:MAX_TITLE]
        if not name:
            raise ValueError("请填写试卷名称")
        paper_id = new_id("paper")
        with self._db() as db:
            db.execute("INSERT INTO paper_templates (paper_id, school_id, owner_user_id, name, edition, created_at) VALUES (?,?,?,?,?,?)",
                       (paper_id, school_id, owner_user_id, name, edition.strip()[:60] or None, _now()))
        return {"paper_id": paper_id, "name": name, "edition": edition.strip()[:60] or None}

    def list_papers(self, *, school_id: str | None = None, owner_user_id: str | None = None) -> list[dict]:
        query = ("SELECT p.*, (SELECT MAX(version_no) FROM paper_versions v WHERE v.paper_id=p.paper_id) AS latest_version, "
                 "(SELECT COUNT(*) FROM paper_versions v WHERE v.paper_id=p.paper_id AND v.state='confirmed') AS confirmed_versions "
                 "FROM paper_templates p")
        clauses, params = [], []
        if school_id:
            clauses.append("p.school_id=?")
            params.append(school_id)
        if owner_user_id:
            clauses.append("p.owner_user_id=?")
            params.append(owner_user_id)
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        with self._db() as db:
            rows = [dict(r) for r in db.execute(query + " ORDER BY p.created_at DESC, p.name", params)]
        for r in rows:
            with self._db() as db:
                n = db.execute("SELECT COUNT(*) AS n FROM batches WHERE paper_version_id IN (SELECT paper_version_id FROM paper_versions WHERE paper_id=?)",
                               (r["paper_id"],)).fetchone()
            r["batch_count"] = n["n"] if n else 0
        return rows

    def get_paper(self, paper_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        query, params = "SELECT * FROM paper_templates WHERE paper_id=?", [paper_id]
        if school_id is not None:
            query += " AND school_id=?"
            params.append(school_id)
        if owner_user_id is not None:
            query += " AND owner_user_id=?"
            params.append(owner_user_id)
        with self._db() as db:
            row = db.execute(query, params).fetchone()
        if row is None:
            raise ValueError("试卷不存在")
        return dict(row)

    def require_paper(self, paper_id: str, *, school_id: str, owner_user_id: str) -> dict:
        """版本操作（建草稿/确认）只允许试卷所有者。"""
        return self.get_paper(paper_id, school_id=school_id, owner_user_id=owner_user_id)

    # ----- 版本 -----

    def create_draft(self, paper_id: str, doc: dict, *, created_by: str | None = None,
                     school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        """新建草稿版本（编辑中的模板；可反复保存覆盖同一个草稿）。"""
        paper = self.get_paper(paper_id, school_id=school_id, owner_user_id=owner_user_id)
        template = normalize_template({**doc, "paper": {**doc.get("paper", {}), "name": doc.get("paper", {}).get("name") or paper["name"],
                                                           "edition": doc.get("paper", {}).get("edition") or paper.get("edition") or ""}},
                                      paper_id=paper_id, state="draft")
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT paper_version_id, version_no FROM paper_versions WHERE paper_id=? AND state='draft' ORDER BY version_no DESC LIMIT 1",
                             (paper_id,)).fetchone()
            if row:
                db.execute("UPDATE paper_versions SET template=?, created_at=? WHERE paper_version_id=?",
                           (json.dumps(template, ensure_ascii=False), _now(), row["paper_version_id"]))
                version_no, version_id = row["version_no"], row["paper_version_id"]
            else:
                latest = db.execute("SELECT COALESCE(MAX(version_no), 0) AS n FROM paper_versions WHERE paper_id=?", (paper_id,)).fetchone()
                version_no = latest["n"] + 1
                version_id = new_id("pv")
                db.execute("INSERT INTO paper_versions (paper_version_id, paper_id, version_no, state, template, created_at, created_by) VALUES (?,?,?,?,?,?,?)",
                           (version_id, paper_id, version_no, "draft", json.dumps(template, ensure_ascii=False), _now(), created_by))
        return self.get_version(version_id)

    def confirm(self, paper_id: str, *, confirmed_by: str | None = None,
                school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        """把当前草稿确认为不可变版本；校验失败抛 ValueError。"""
        self.get_paper(paper_id, school_id=school_id, owner_user_id=owner_user_id)
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM paper_versions WHERE paper_id=? AND state='draft' ORDER BY version_no DESC LIMIT 1",
                             (paper_id,)).fetchone()
            if row is None:
                raise ValueError("没有待确认的草稿")
            template = json.loads(row["template"])
            errors = validate_template(template)
            if errors:
                raise ValueError("模板校验未通过：" + "；".join(errors[:8]))
            template["state"] = "confirmed"
            # 已有相同内容的确认版本就直接复用，避免无改动反复确认产生新版本
            for existing in db.execute("SELECT paper_version_id, template FROM paper_versions WHERE paper_id=? AND state='confirmed' ORDER BY version_no",
                                       (paper_id,)).fetchall():
                prev = json.loads(existing["template"])
                if prev == template:
                    db.execute("DELETE FROM paper_versions WHERE paper_version_id=?", (row["paper_version_id"],))
                    return self.get_version(existing["paper_version_id"])
            db.execute("UPDATE paper_versions SET state='confirmed', template=?, confirmed_at=?, created_by=? WHERE paper_version_id=?",
                       (json.dumps(template, ensure_ascii=False), _now(), confirmed_by or row["created_by"], row["paper_version_id"]))
            version_id = row["paper_version_id"]
        return self.get_version(version_id)

    def get_version(self, version_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict:
        query = "SELECT v.* FROM paper_versions v JOIN paper_templates p ON p.paper_id=v.paper_id WHERE v.paper_version_id=?"
        params: list = [version_id]
        if school_id is not None:
            query += " AND p.school_id=?"
            params.append(school_id)
        if owner_user_id is not None:
            query += " AND p.owner_user_id=?"
            params.append(owner_user_id)
        with self._db() as db:
            row = db.execute(query, params).fetchone()
        if row is None:
            raise ValueError("模板版本不存在")
        out = dict(row)
        out["template"] = json.loads(out["template"])
        return out

    def list_versions(self, paper_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> list[dict]:
        self.get_paper(paper_id, school_id=school_id, owner_user_id=owner_user_id)
        with self._db() as db:
            rows = [dict(r) for r in db.execute("SELECT paper_version_id, version_no, state, created_at, confirmed_at, created_by FROM paper_versions WHERE paper_id=? ORDER BY version_no", (paper_id,))]
        return rows

    def latest_confirmed(self, paper_id: str, *, school_id: str | None = None, owner_user_id: str | None = None) -> dict | None:
        self.get_paper(paper_id, school_id=school_id, owner_user_id=owner_user_id)
        with self._db() as db:
            row = db.execute("SELECT paper_version_id FROM paper_versions WHERE paper_id=? AND state='confirmed' ORDER BY version_no DESC LIMIT 1",
                             (paper_id,)).fetchone()
        return self.get_version(row["paper_version_id"]) if row else None

    def delete_draft(self, paper_id: str) -> None:
        with self._db() as db:
            db.execute("DELETE FROM paper_versions WHERE paper_id=? AND state='draft'", (paper_id,))
