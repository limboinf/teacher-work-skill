"""题目与空位匹配：把模板里的题目/空位对到一份答卷（云端归一化结果）的具体作答上。

策略（方案 §5）：先用题号路径（从题干解析的印刷题号）缩小候选，再用题干相似度确认；
候选不唯一、题号缺失、答案数量不符时返回 needs_review，不强行选一个。
匹配只读云端切题结果里的题干与作答，不读云端判定。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher

from .homework_marker import latex_to_text

MATCHED, NEEDS_REVIEW, UNMATCHED = "matched", "needs_review", "unmatched"
REASON_NO_CANDIDATE = "NO_CANDIDATE"
REASON_AMBIGUOUS = "MATCH_AMBIGUOUS"
REASON_SLOT_COUNT = "SLOT_COUNT_MISMATCH"
REASON_LOW_SIMILARITY = "TITLE_MISMATCH"
REASON_DUP_PATH = "DUPLICATE_PATH"
REASON_MISSING_PAGE = "MISSING_PAGE"
REASON_DIFFERENT_EDITION = "DIFFERENT_EDITION"

SIMILARITY_LIMIT = 0.6
# 题号后面必须紧跟分隔符（. 、 ）- 空格），避免把「1, 2, 4, 7」这类填空序列当成题号 1
_PATH_PREFIX = re.compile(r"^\s*[（(]?([0-9一二三四五六七八九十]+(?:[.、．)）\-][0-9一二三四五六七八九十]+)*)[)）.、．\-]\s*")


@dataclass
class QuestionMatch:
    question_id: str
    display_path: list[str]
    status: str
    reason: str | None = None
    candidates: list[int] = field(default_factory=list)   # 云端结果里的题目下标
    similarity: float = 0.0
    # 槽位 → 云端作答 (question_index, answer_index)
    slot_bindings: dict[str, tuple[int, int]] = field(default_factory=dict)


def printed_path(title: str) -> list[str]:
    """从题干开头解析印刷题号：「4.」「(1)」「二、3」「3(1)」→ ['4'] / ['1'] / ['二','3'] / ['3','1']。"""
    text = latex_to_text(title or "").strip()
    m = _PATH_PREFIX.match(text)
    if not m or not m.group(1):
        return []
    return [p for p in re.split(r"[.、．)）\-\s]+", m.group(1)) if p]


def _norm(text: str) -> str:
    t = latex_to_text(text or "")
    t = re.sub(r"[_＿{ }$\\]+", "", t)             # 填空下划线、LaTeX 残留
    t = re.sub(r"[（(][)）]?", "", t)
    return re.sub(r"\s+", "", t).lower()


def similarity(a: str, b: str) -> float:
    na, nb = _norm(a), _norm(b)
    if not na or not nb:
        return 0.0
    if na in nb or nb in na:
        return 0.95
    return SequenceMatcher(None, na, nb).ratio()


def match_paper(template: dict, result: dict) -> dict:
    """把一份答卷（单页 result 或合并 result 的 pages）对到模板。

    返回 {questions: [QuestionMatch...], edition_warning: bool, missing_expected: [...]}。
    """
    pages = [p for p in (result or {}).get("pages") or [] if not p.get("error")]
    cloud: list[tuple[int, int, dict]] = []          # (page_no, qi, question)
    for pn, page in enumerate(pages, 1):
        for qi, q in enumerate(page.get("questions") or []):
            cloud.append((pn, qi, q))

    out: list[QuestionMatch] = []
    taken: set[int] = set()        # 已被占用的云端题下标：同一道云端题不能对到两道模板题
    for tq in template.get("questions") or []:
        path = [str(p) for p in tq.get("display_path") or []]
        summary = tq.get("question_summary") or ""
        expected = int(tq.get("expected_slots") or len(tq.get("slots") or []))
        candidates = []
        for pn, qi, q in cloud:
            cpath = printed_path(q.get("title") or "")
            path_ok = cpath == path if cpath and path else None
            sim = similarity(summary, q.get("title") or "") if summary else 0.0
            if path_ok or (path_ok is None and sim >= SIMILARITY_LIMIT) or sim >= 0.9:
                candidates.append((pn, qi, q, sim, path_ok))
        if not candidates:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_NO_CANDIDATE))
            continue
        # 题号精确命中优先，其次相似度
        exact = [c for c in candidates if c[4] is True]
        pool = exact or candidates
        # 题号相同但题干不同（不同卷版）：不能沿用模板，进复核；模板没填题干时只按题号
        pool = [c for c in pool if c[3] >= SIMILARITY_LIMIT] if (exact and summary) else pool
        if exact and not pool:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_LOW_SIMILARITY,
                                     candidates=[c[1] for c in exact[:3]], similarity=exact[0][3]))
            continue
        pool = [c for c in pool if c[1] not in taken]
        if not pool:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_AMBIGUOUS,
                                     candidates=[c[1] for c in (exact or candidates)[:3]]))
            continue
        pool.sort(key=lambda c: -c[3])
        if len(pool) > 1 and (pool[0][3] - pool[1][3]) < 0.1 and not exact:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_AMBIGUOUS,
                                     candidates=[qi for _, qi, _, _, _ in pool[:3]], similarity=pool[0][3]))
            continue
        if len(exact) > 1:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_AMBIGUOUS,
                                     candidates=[qi for _, qi, _, _, _ in exact[:3]]))
            continue
        pn, qi, q, sim, _ = pool[0]
        answers = q.get("answers") or []
        taken.add(qi)
        if len(answers) != expected:
            out.append(QuestionMatch(tq["question_id"], path, NEEDS_REVIEW, REASON_SLOT_COUNT,
                                     candidates=[qi], similarity=sim))
            continue
        bindings = {slot["slot_id"]: (qi, ai) for ai, slot in enumerate(tq["slots"])}
        out.append(QuestionMatch(tq["question_id"], path, MATCHED, similarity=sim,
                                 candidates=[qi], slot_bindings=bindings))
    return {"questions": out}
