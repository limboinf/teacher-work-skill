"""错因自动分类：用云端解析文本、题型与作答形态做规则归类，不额外调用模型。

五个类别（可多选，首个为主错因）：
  calculation   计算错误   —— 数值算错、口算/竖式结果错
  concept       概念不清   —— 定义、公式、法则用错（解析里出现「定义/公式/法则/概念」）
  misread       审题错误   —— 要求与作答类型不符（选了多个、答非所问、单位漏写、题目要求「不要求解」却算到底）
  steps         步骤缺失   —— 解答题过程缺关键步骤（解析提到「步骤/过程/缺少」）
  handwriting   书写不规范 —— 字迹/格式问题（解析提到「书写/格式/规范/涂改」）
分类只是 AI 建议，老师可在复核台改成任意类别或清空。
"""

from __future__ import annotations

import re


ERROR_TYPES = {
    "calculation": "计算错误",
    "concept": "概念不清",
    "misread": "审题错误",
    "steps": "步骤缺失",
    "handwriting": "书写不规范",
}

_HINTS = (
    ("calculation", ("计算错误", "计算结果", "算错", "计算有误", "计算过程错误", "得数", "结果应为", "计算不正确",
                     "运算错误", "计算时", "加法", "减法", "乘法", "除法", "进位", "退位", "借位", "通分", "约分")),
    ("concept", ("定义", "概念", "公式", "法则", "定理", "性质", "概念不清", "混淆", "用错", "运用错误", "不理解",
                 "未掌握", "公式使用错误", "法则运用")),
    ("misread", ("审题", "题目要求", "读题", "看错", "理解题意", "答非所问", "单位", "漏写单位", "题目中要求",
                 "不应", "而不是", "题目让", "多选", "只选", "未按题目")),
    ("steps", ("步骤", "过程不完整", "缺少", "缺步骤", "没有写过程", "未写出", "解题过程", "缺少关键", "过程缺失",
               "跳步", "省略了")),
    ("handwriting", ("书写", "字迹", "格式", "规范", "涂改", "潦草", "不清晰", "卷面", "写法不规范")),
)

# 作答形态直接指向审题问题：选择题答案数量与参考不一致
_LETTERS = re.compile(r"[A-Da-d]")
_MATH_HINT = re.compile(r"[\d+\-×÷=/\.\(\)√^]")


def _text(value) -> str:
    # 延迟导入：homework_marker 依赖 grading_profiles，避免循环
    from .homework_marker import latex_to_text
    return latex_to_text(str(value or "")) if value else ""


def classify_error(question: dict, answer: dict) -> list[str]:
    """只对判错的作答分类；返回类别键列表（首个为主错因），分不出来返回 []。"""
    if answer.get("is_correct") is not False:
        return []
    analysis = _text(answer.get("analysis") or question.get("analysis"))
    qtype = _text(question.get("type"))
    title = _text(question.get("title"))
    handwriting = _text(answer.get("handwriting"))
    right = _text(answer.get("right_answer") or question.get("right_answer"))
    haystack = f"{analysis} {qtype} {title}"

    # 1. 作答形态：选择题选了多个/一个没选 → 审题；空答 → 不分类（可能是漏做）
    if re.search(r"选择|单选|多选|判断", qtype) or (right and len(right) == 1 and _LETTERS.fullmatch(right)):
        if handwriting and len(re.sub(r"[^A-Za-z]", "", handwriting)) > 1:
            return ["misread"]
    if not handwriting.strip():
        return []

    scores = {key: 0 for key in ERROR_TYPES}
    for key, hints in _HINTS:
        for hint in hints:
            if hint in analysis:
                scores[key] += 2 if len(hint) >= 3 else 1
    # 解析同时提到「结果对/错」和「步骤」时，缺步骤是更具体的原因，优先
    if scores["steps"] and "步骤" in analysis and scores["steps"] >= scores["calculation"]:
        scores["steps"] += 1
    # 2. 解析没提原因时按题型兜底：解答/应用题默认步骤；算式/数值作答默认计算错误
    if not any(scores.values()):
        if any(k in qtype or k in title for k in ("解答", "应用", "证明", "计算题", "列式", "解决问题", "看图列式")):
            scores["steps"] = 1
        elif _MATH_HINT.search(handwriting) or _MATH_HINT.search(right) or re.search(r"[=＋＋+\-]", title) \
                or "计算" in qtype or "填空" in qtype or "口算" in qtype:
            scores["calculation"] = 1
    elif qtype and any(k in qtype for k in ("解答", "应用", "证明", "problem-solving")):
        # 解答题里「计算错误」之外往往也缺步骤
        if scores["calculation"] and not scores["steps"]:
            scores["steps"] = max(scores["steps"], 1)
    # 3. 数值形态：作答和答案都是数且位数相同 → 更像算错；位数不同/空 → 概念
    if scores.get("concept") and scores.get("calculation") and scores["concept"] == scores["calculation"]:
        if re.fullmatch(r"-?\d+(\.\d+)?", handwriting.strip()) and re.fullmatch(r"-?\d+(\.\d+)?", right.strip()):
            scores["calculation"] += 1
    ranked = sorted((key for key, score in scores.items() if score), key=lambda key: (-scores[key], key))
    return ranked[:2]


def apply_error_types(result: dict) -> dict:
    """给每处判错作答补 error_type / error_types / error_type_label；已复核过的保持老师的选择。"""
    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            for answer in question.get("answers") or []:
                # 老师显式选过错因（含清空）的作答不再自动覆盖；但改判为对/半对/待定后错因无意义，清掉
                if answer.get("_error_type_touched"):
                    if answer.get("is_correct") is not False:
                        answer.pop("error_type", None)
                        answer.pop("error_types", None)
                        answer.pop("error_type_label", None)
                    continue
                types = classify_error(question, answer)
                if answer.get("is_correct") is not False:
                    answer.pop("error_type", None)
                    answer.pop("error_types", None)
                    answer.pop("error_type_label", None)
                    continue
                answer["error_types"] = types
                answer["error_type"] = types[0] if types else None
                answer["error_type_label"] = ERROR_TYPES.get(types[0]) if types else None
    return result


def error_type_summary(result: dict) -> dict[str, int]:
    """整页/整批按主错因计数（只统计判错且已分类的作答）。"""
    counts: dict[str, int] = {}
    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            for answer in question.get("answers") or []:
                key = answer.get("error_type")
                if answer.get("is_correct") is False and key in ERROR_TYPES:
                    counts[key] = counts.get(key, 0) + 1
    return counts
