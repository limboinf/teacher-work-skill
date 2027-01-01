"""标准答案批改的确定性规则比较：无网络、无存储副作用，同版本同输入产生同结论。

支持的规则（与 docs/标准答案批改技术方案.md §6.1 一致）：
  single_choice / boolean   明确识别为一个合法选项时比较教师答案
  multiple_choice           选项作为集合，首版要求完全一致
  text_set                  命中老师认可的完整答案之一；大小写/空白/标点逐题设置
  numeric                   受限整数、小数、分数；容差、单位必填与列出的单位换算
  rubric                    只给建议，最终判定需人工确认
不处理的：任意表达式、有效数字、定义域、证明过程；模糊字形、涂改、多候选一律进复核。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

RULE_VERSION = 1
RULE_TYPES = ("single_choice", "boolean", "multiple_choice", "text_set", "numeric", "rubric")
AUTO_TYPES = ("single_choice", "boolean", "multiple_choice", "text_set", "numeric")

# 判定状态（方案 §6.2）
CORRECT, WRONG, PARTIAL, PENDING, UNGRADED = "correct", "wrong", "partial", "pending_review", "ungraded"
REASON_MATCH_AMBIGUOUS = "MATCH_AMBIGUOUS"
REASON_READING_AMBIGUOUS = "READING_AMBIGUOUS"
REASON_NO_KEY = "NO_TEACHER_KEY"
REASON_UNSUPPORTED = "UNSUPPORTED_RULE"
REASON_BLANK = "BLANK_ANSWER"

_OPTION_RE = re.compile(r"^[A-Ha-h]$")
_ROMAN = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_CN_NUM = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


@dataclass(frozen=True)
class Outcome:
    status: str                      # correct / wrong / pending_review / ungraded
    score: Decimal | None = None
    max_score: Decimal | None = None
    reason_code: str | None = None
    normalized: str | None = None    # 用于比较的规范化值（展示给老师）

    def as_dict(self) -> dict:
        return {"status": self.status,
                "score": None if self.score is None else format(self.score, "f"),
                "max_score": None if self.max_score is None else format(self.max_score, "f"),
                "reason_code": self.reason_code, "normalized": self.normalized}


def _dec(value) -> Decimal | None:
    try:
        return Decimal(str(value).strip())
    except (InvalidOperation, ValueError, AttributeError):
        return None


def _max_score(rule: dict) -> Decimal | None:
    if rule.get("scoring_mode", "scored") == "unscored":
        return None
    return _dec(rule.get("max_score", 1))


def evaluate(rule: dict, recognized: str | None) -> Outcome:
    """把一处作答的有效转写与规则比较。返回的 Outcome 只看规则与转写，不读云端判定。"""
    kind = rule.get("type")
    max_score = _max_score(rule)
    text = (recognized or "").strip()
    if not text:
        return Outcome(UNGRADED, None, max_score, REASON_BLANK, "")
    if kind not in RULE_TYPES:
        return Outcome(PENDING, None, max_score, REASON_UNSUPPORTED, text)
    if kind == "rubric":
        return Outcome(PENDING, None, max_score, REASON_UNSUPPORTED, text)
    outcome = {
        "single_choice": _choice, "boolean": _boolean, "multiple_choice": _multiple,
        "text_set": _text_set, "numeric": _numeric,
    }[kind](rule, text)
    if outcome.status == CORRECT:
        return Outcome(CORRECT, max_score, max_score, outcome.reason_code, outcome.normalized)
    if outcome.status == WRONG:
        return Outcome(WRONG, Decimal(0), max_score, outcome.reason_code, outcome.normalized)
    return Outcome(outcome.status, None, max_score, outcome.reason_code, outcome.normalized)


# ---------- 各规则 ----------

def _choice(rule: dict, text: str) -> Outcome:
    """单选：转写必须恰好是一个合法选项字母；多勾/带其它字符 → 复核。"""
    letters = re.findall(r"[A-Ha-h]", text)
    if len(text) > 2 or len(letters) != 1:
        return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
    value = letters[0].upper()
    accepted = {str(a).strip().upper() for a in rule.get("accepted_answers") or []}
    return Outcome(CORRECT if value in accepted else WRONG, normalized=value)


def _boolean(rule: dict, text: str) -> Outcome:
    """判断：对/错、√/×、T/F、正确/错误。"""
    norm = text.replace(" ", "")
    truthy = {"对", "√", "✓", "正确", "T", "t", "true", "是"}
    falsy = {"错", "×", "✗", "错误", "F", "f", "false", "否"}
    if norm in truthy:
        value = "true"
    elif norm in falsy:
        value = "false"
    else:
        return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
    accepted = {str(a).strip().lower() for a in rule.get("accepted_answers") or []}
    accepted = {"true" if a in truthy else "false" if a in falsy else a for a in accepted}
    return Outcome(CORRECT if value in accepted else WRONG, normalized=value)


def _multiple(rule: dict, text: str) -> Outcome:
    """多选：选项集合完全一致才对；转写里有非选项字符 → 复核。"""
    letters = re.findall(r"[A-Ha-h]", text)
    cleaned = re.sub(r"[A-Ha-h,，、\s]", "", text)
    if cleaned or not letters or len(set(letters)) != len(letters):
        return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
    value = "".join(sorted(set(l.upper() for l in letters)))
    accepted = {"".join(sorted(str(a).upper() for a in re.findall(r"[A-Ha-h]", str(k)))) for k in rule.get("accepted_answers") or []}
    return Outcome(CORRECT if value in accepted else WRONG, normalized=value)


def _text_set(rule: dict, text: str) -> Outcome:
    """固定文字：命中任一认可答案；大小写/空白/标点按规则设置。"""
    ignore_case = bool(rule.get("ignore_case", True))
    ignore_space = bool(rule.get("ignore_space", True))
    ignore_punct = bool(rule.get("ignore_punct", False))
    norm = _normalize_text(text, ignore_case, ignore_space, ignore_punct)
    accepted = {_normalize_text(str(a), ignore_case, ignore_space, ignore_punct) for a in rule.get("accepted_answers") or []}
    return Outcome(CORRECT if norm in accepted else WRONG, normalized=norm)


_PUNCT = re.compile(r"[\s.,;:!?。，；：！？、'\"“”‘’~～\-—_]+")


def _normalize_text(text: str, ignore_case: bool, ignore_space: bool, ignore_punct: bool) -> str:
    t = text.strip()
    if ignore_case:
        t = t.lower()
    if ignore_space:
        t = re.sub(r"\s+", "", t)
    if ignore_punct:
        t = _PUNCT.sub("", t)
    return t


# 数值：整数/小数/分数（a/b 或 \\frac{a}{b}），可带单位
_NUM_RE = re.compile(r"^(?P<sign>[-−–]?)(?:(?P<whole>\d+)(?:\.(?P<frac>\d+))?)?"
                     r"(?:\s*[/／]\s*(?P<den>\d+)|\\frac\{(?P<num>\d+)\}\{(?P<den2>\d+)\})?\s*(?P<unit>[A-Za-zμ°℃%％\u4e00-\u9fff·^/\d]*)$")
_UNIT_ALIASES = {"cm": "cm", "厘米": "cm", "公分": "cm", "m": "m", "米": "m", "mm": "mm", "毫米": "mm",
                 "km": "km", "千米": "km", "公里": "km", "g": "g", "克": "g", "kg": "kg", "千克": "kg", "公斤": "kg",
                 "元": "元", "角": "角", "分": "分", "时": "时", "小时": "时", "h": "时", "分^1": "分",
                 "秒": "秒", "s": "秒", "L": "L", "升": "L", "mL": "mL", "毫升": "mL", "%": "%", "％": "%"}


def parse_number(text: str) -> tuple[Decimal | None, str | None, str | None]:
    """解析受限数值：返回 (数值, 规范单位, 规范化字符串)；解析不了返回 (None, None, 原文)。"""
    t = text.strip().replace("−", "-").replace("–", "-")
    if not t:
        return None, None, ""
    m = _NUM_RE.match(t)
    if not m:
        return None, None, text
    sign = Decimal(-1) if m.group("sign") else Decimal(1)
    den = m.group("den") or m.group("den2")
    if m.group("whole") is None and m.group("num") is None:
        return None, None, text
    whole = Decimal(m.group("whole") or 0)
    frac = m.group("frac")
    if m.group("num") is not None:          # \frac{a}{b}：a 在 num 里，whole 为空不成立，改从 num 取
        value = sign * Decimal(m.group("num")) / Decimal(den)
        form = "fraction"
    elif den:
        value = sign * whole / Decimal(den)
        form = "fraction"
    elif frac is not None:
        value = sign * Decimal(f"{m.group('whole')}.{frac}")
        form = "decimal"
    else:
        value = sign * whole
        form = "integer"
    unit = (m.group("unit") or "").strip()
    if unit in ("cm", "m", "mm", "km"):
        pass
    elif unit in _UNIT_ALIASES:
        unit = _UNIT_ALIASES[unit]
    elif unit:
        return None, None, text   # 未列出的单位/符号 → 不处理
    canonical = f"{format(value.normalize(), 'f')}{('|' + form) if form == 'fraction' else ''}"
    return value, unit or None, canonical


def _numeric(rule: dict, text: str) -> Outcome:
    """受限数值：满足数值、容差、单位与书写形式要求。"""
    value, unit, canonical = parse_number(text)
    if value is None:
        return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
    target = _dec(rule.get("canonical_value"))
    if target is None:
        return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
    # 单位
    unit_required = bool(rule.get("unit_required", False))
    factors = {k: _dec(v) for k, v in (rule.get("allowed_unit_factors") or {}).items()}
    if unit:
        factor = factors.get(unit)
        if factor is None:
            return Outcome(PENDING, reason_code=REASON_READING_AMBIGUOUS, normalized=text)
        value = value * factor
    elif unit_required:
        return Outcome(WRONG, normalized=canonical)   # 数值对但没写单位 → 按规则判错
    tolerance = _dec(rule.get("absolute_tolerance", "0")) or Decimal(0)
    ok = abs(value - target) <= tolerance
    # 书写形式：要求分数/小数/最简分数时检查
    form = rule.get("required_form", "any_numeric")
    if ok and form == "fraction":
        ok = "/" in text or "\\frac" in text
    elif ok and form == "decimal":
        ok = "." in text
    elif ok and form == "simplest_fraction":
        ok = ("/" in text or "\\frac" in text) and _is_simplest(text)
    elif ok and form == "integer":
        ok = "." not in text and "/" not in text and "\\frac" not in text
    return Outcome(CORRECT if ok else WRONG, normalized=canonical)


def _is_simplest(text: str) -> bool:
    m = re.search(r"(\d+)\s*[/／]\s*(\d+)", text) or re.search(r"\\frac\{(\d+)\}\{(\d+)\}", text)
    if not m:
        return False
    a, b = int(m.group(1)), int(m.group(2))
    from math import gcd
    return gcd(a, b) == 1


def validate_rule(rule: dict) -> list[str]:
    """发布前校验：所有认可答案都必须能被规则接受；分值非负。"""
    errors = []
    kind = rule.get("type")
    if kind not in RULE_TYPES:
        return [f"规则类型无效：{kind}"]
    accepted = rule.get("accepted_answers")
    if kind in ("single_choice", "boolean", "multiple_choice", "text_set"):
        if not accepted:
            errors.append("缺少认可答案")
        for a in accepted or []:
            if evaluate(rule, str(a)).status != CORRECT:
                errors.append(f"认可答案「{a}」不被规则接受")
    if kind == "numeric":
        if _dec(rule.get("canonical_value")) is None:
            errors.append("数值规则缺少 canonical_value")
        for a in accepted or []:
            if evaluate(rule, str(a)).status != CORRECT:
                errors.append(f"认可答案「{a}」与数值规则不一致")
        if _dec(rule.get("absolute_tolerance", "0")) is None:
            errors.append("absolute_tolerance 无效")
    if rule.get("scoring_mode", "scored") == "scored" and (_max_score(rule) is None or _max_score(rule) < 0):
        errors.append("计分题的 max_score 必须是非负数")
    return errors
