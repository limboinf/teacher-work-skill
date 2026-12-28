"""确定性一致性校验：比较手写识别结果与参考答案，找出云端判定自相矛盾的作答。

只处理短小的客观作答（选择、填空、口算结果）；解答过程、作文、长句不做字符串比较，
避免把等价写法误报为冲突。冲突只说明「需要人看一眼」，不推断哪一方正确。
"""

from __future__ import annotations

from fractions import Fraction
import re
import unicodedata

# 超过这个长度的作答多半是过程或句子，不适合逐字比较
MAX_COMPARE_LEN = 24
_OPEN_TYPE_KEYWORDS = (
    "解答", "计算", "应用", "证明", "作图", "画图", "作文", "写作", "阅读", "简答",
    "问答", "翻译", "书面表达", "造句", "仿写", "problem-solving",
)

_LATEX_SYMBOLS = {
    r"\angle": "∠", r"\triangle": "△", r"\circ": "°", r"\degree": "°",
    r"\times": "×", r"\div": "÷", r"\cdot": "·", r"\pm": "±",
    r"\le": "≤", r"\ge": "≥", r"\ne": "≠", r"\pi": "π", r"\%": "%",
}
_LATEX_CMD_RE = re.compile(r"\\[a-zA-Z]+|\\%")
_FRAC_RE = re.compile(r"\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}")
_NOISE_RE = re.compile(r"[\s$]+")
_EDGE_PUNCT = ".,;:!?。，；：！？、'\"“”‘’"
_NUMBER_UNIT_RE = re.compile(r"^([-+]?\d+(?:\.\d+)?(?:/\d+(?:\.\d+)?)?)(%?)(.*)$")


def canonical(text: str | None) -> str:
    """统一 LaTeX 符号、全半角与空白；不改大小写。"""
    t = unicodedata.normalize("NFKC", str(text or ""))
    t = _FRAC_RE.sub(lambda m: f"{m.group(1)}/{m.group(2)}", t)
    t = t.replace("^{\\circ}", "°").replace("^\\circ", "°")
    t = _LATEX_CMD_RE.sub(lambda m: _LATEX_SYMBOLS.get(m.group(0), ""), t)
    t = _NOISE_RE.sub("", t).replace("{", "").replace("}", "")
    return t.strip(_EDGE_PUNCT)


def _number_with_unit(text: str) -> tuple[Fraction, str] | None:
    m = _NUMBER_UNIT_RE.match(text)
    if not m:
        return None
    raw, percent, unit = m.groups()
    try:
        if "/" in raw:
            num, den = raw.split("/", 1)
            value = Fraction(num) / Fraction(den)
        else:
            value = Fraction(raw)
    except (ValueError, ZeroDivisionError):
        return None
    if percent:
        value /= 100
    return value, unit


def equivalent(handwriting: str | None, right_answer: str | None, *,
               ignore_case: bool) -> bool:
    a, b = canonical(handwriting), canonical(right_answer)
    if not a or not b:
        return False
    if ignore_case:
        a, b = a.lower(), b.lower()
    if a == b:
        return True
    na, nb = _number_with_unit(a), _number_with_unit(b)
    return bool(na and nb and na[0] == nb[0] and na[1] == nb[1])


def _comparable(question: dict, answer: dict) -> bool:
    qtype = str(question.get("type") or "")
    if any(k in qtype for k in _OPEN_TYPE_KEYWORDS):
        return False
    hw = canonical(answer.get("handwriting"))
    ra = canonical(answer.get("right_answer") or question.get("right_answer"))
    return bool(hw and ra) and len(hw) <= MAX_COMPARE_LEN and len(ra) <= MAX_COMPARE_LEN


def find_conflict(question: dict, answer: dict, cloud_verdict: bool | None) -> str | None:
    """返回冲突说明；没有冲突或不适合比较时返回 None。"""
    if cloud_verdict is None or not _comparable(question, answer):
        return None
    hw = answer.get("handwriting")
    ra = answer.get("right_answer") or question.get("right_answer")
    # 判对方向宽松（忽略大小写），判错方向严格（必须完全一致），两头都尽量少误报
    if cloud_verdict is True and not equivalent(hw, ra, ignore_case=True):
        return f"AI 判对，但作答「{canonical(hw)}」与参考答案「{canonical(ra)}」不一致，请核对"
    if cloud_verdict is False and equivalent(hw, ra, ignore_case=False):
        return "AI 判错，但作答与参考答案一致，请核对"
    return None
