"""从当前作业事实生成学情报告，不保存或推断学生长期能力。"""

import re
import string
from html import escape

from .rich_text import markdown_html, math_assets, math_markdown


SCOPE = "仅反映本次作业，不代表长期掌握能力；知识点标签、识别文本和解析由 AI 提供，需由老师复核。"


def _text(value):
    return "" if value is None else str(value)


def _items(value):
    return value if isinstance(value, list) else []


def _labels(question):
    labels = question.get("knowledge_points")
    if isinstance(labels, str):
        labels = [labels]
    return list(dict.fromkeys(_text(label).strip() for label in _items(labels)
                              if isinstance(label, str) and label.strip()))


def _verdict(answer):
    value = answer.get("is_correct")
    return "correct" if value is True else "wrong" if value is False else "unknown"


def _coverage(result, batch, pages):
    details = []
    if batch is not None:
        batch_pages = _items(batch.get("pages"))
        for index, page in enumerate(batch_pages, 1):
            status = _text(page.get("status"))
            details.append({"reference": f"第{index}页", "image_name": _text(page.get("name")),
                            "status": status, "error": _text(page.get("error"))})
        if batch_pages:
            total = len(batch_pages)
            done = sum(page.get("status") == "done" for page in batch_pages)
            failed = sum(page.get("status") in {"failed", "uncertain"} for page in batch_pages)
        else:
            total = max(0, int(batch.get("total") or 0))
            failed = min(total, max(0, int(batch.get("failed") or 0)))
            done = min(total - failed, max(0, int(batch.get("done") or 0)))
    else:
        for index, page in enumerate(pages, 1):
            failed_page = bool(page.get("error")) or page.get("status") in {"FAIL", "failed"}
            details.append({"reference": f"第{index}页", "image_name": _text(page.get("image_name")),
                            "status": "failed" if failed_page else "done",
                            "error": _text(page.get("error"))})
        if not pages and (result.get("error") or result.get("status") == "FAIL"):
            details.append({"reference": "第1页", "image_name": "", "status": "failed",
                            "error": _text(result.get("error"))})
        total = len(details)
        failed = sum(page["status"] == "failed" for page in details)
        done = total - failed
    return {"total": total, "done": done, "failed": failed,
            "pending": max(0, total - done - failed), "pages": details}


def build_learning_report(result, batch=None):
    """返回可 JSON 序列化的报告；正确率只使用当前已判定作答。"""
    result = result or {}
    pages = _items(result.get("pages"))
    totals = dict.fromkeys(("pages", "questions", "answers", "correct", "wrong", "unknown", "reviewed"), 0)
    totals["pages"] = len(pages)
    points, wrong, unknown, comments = {}, [], [], []
    untagged, empty_questions = [], []
    for page_number, page in enumerate(pages, 1):
        if page.get("error") or page.get("status") in {"FAIL", "failed"}:
            continue
        for question_number, question in enumerate(_items(page.get("questions")), 1):
            totals["questions"] += 1
            question_ref = f"第{page_number}页·第{_text(question.get('index') or question_number)}题"
            labels = _labels(question)
            answers = _items(question.get("answers"))
            states = []
            if not labels:
                untagged.append(question_ref)
            if not answers:
                empty_questions.append(question_ref)
            for answer_number, answer in enumerate(answers, 1):
                state = _verdict(answer)
                states.append(state)
                totals["answers"] += 1
                totals[state] += 1
                reviewed = answer.get("reviewed") is True
                totals["reviewed"] += reviewed
                evidence = {
                    "reference": f"{question_ref}·作答{answer_number}",
                    "image_name": _text(page.get("image_name")),
                    "title": _text(question.get("title")),
                    "handwriting": _text(answer.get("handwriting")),
                    "right_answer": _text(answer.get("right_answer") or question.get("right_answer")),
                    "analysis": _text(answer.get("analysis") or question.get("analysis")),
                    "teacher_comment": _text(answer.get("teacher_comment")),
                    "reviewed": reviewed, "knowledge_points": labels,
                }
                if state == "wrong":
                    wrong.append(evidence)
                elif state == "unknown":
                    unknown.append(evidence)
                if evidence["teacher_comment"]:
                    comments.append({"reference": evidence["reference"],
                                     "teacher_comment": evidence["teacher_comment"]})
            # 一题多空仍是一题；混合状态先报告错误，再报告尚未判定。
            question_state = "wrong" if "wrong" in states else "unknown" if not states or "unknown" in states else "correct"
            for label in labels:
                point = points.setdefault(label, {"name": label, "questions": 0, "correct": 0,
                                                  "wrong": 0, "unknown": 0, "references": []})
                point["questions"] += 1
                point[question_state] += 1
                point["references"].append(question_ref)
    coverage = _coverage(result, batch, pages)
    judged = totals["correct"] + totals["wrong"]
    accuracy = totals["correct"] / judged if judged else None
    summary = (f"本次已纳入{totals['questions']}题、{totals['answers']}份作答："
               f"正确{totals['correct']}份，错误{totals['wrong']}份，未判定{totals['unknown']}份。")
    summary += f"已判定作答正确率为{accuracy:.1%}。" if accuracy is not None else "暂无已判定作答，暂不计算正确率。"
    if coverage["failed"] or coverage["pending"]:
        summary += f"另有{coverage['failed']}张图片失败、{coverage['pending']}张图片未完成，尚未纳入表现统计。"
    knowledge_points = sorted(points.values(), key=lambda point: (-point["wrong"], -point["unknown"]))
    recommendations = []
    if unknown:
        recommendations.append("先复核未判定作答（" + "、".join(item["reference"] for item in unknown) + "），确认判定后再安排讲评。")
    if empty_questions:
        recommendations.append("核对尚无作答记录的题目（" + "、".join(empty_questions) + "），确认是未作答还是识别遗漏。")
    if coverage["failed"] or coverage["pending"]:
        recommendations.append("先处理失败或未完成图片；补齐后重新生成报告，避免把缺失图片视为已完成。")
    wrong_references = {}
    for evidence in wrong:
        question_ref = evidence["reference"].rsplit("·作答", 1)[0]
        for label in evidence["knowledge_points"] or [None]:
            references = wrong_references.setdefault(label, [])
            if question_ref not in references:
                references.append(question_ref)
    for point in knowledge_points:
        references = wrong_references.get(point["name"])
        if references:
            recommendations.append(f"「{point['name']}」（{'、'.join(references)}）：核对原题和参考答案，"
                                   "围绕这些错题讲评，让学生独立订正并复述关键步骤；再做1—2道同知识点变式题并复查。解析仅作 AI 参考。")
    if None in wrong_references:
        recommendations.append("无标签错题（" + "、".join(wrong_references[None]) +
                               "）：先由老师补充知识点标签，核对原题和参考答案后讲评，让学生独立订正、复述关键步骤，"
                               "再做1—2道同知识点变式题并复查；解析仅作 AI 参考。")
    if untagged and not any(not item["knowledge_points"] for item in wrong):
        recommendations.append("补充知识点标签（" + "、".join(untagged) + "），再按标签组织本次讲评。")
    if not wrong and judged:
        recommendations.append("本次已判定作答未发现错答；结合题号抽查解题步骤和原卷，保留尚待复核项。")
    if not totals["questions"]:
        recommendations.append("当前没有可分析的题目；先完成批改并核对识别结果，再生成讲评内容。")
    return {"totals": totals, "accuracy": accuracy, "summary": summary,
            "knowledge_points": knowledge_points, "wrong_answers": wrong,
            "unknown_answers": unknown, "teacher_comments": comments,
            "untagged_questions": untagged, "recommendations": recommendations,
            "review": {"reviewed": totals["reviewed"],
                       "unreviewed": totals["answers"] - totals["reviewed"],
                       "empty_questions": empty_questions},
            "coverage": coverage, "scope": SCOPE}


_MATH = re.compile(r"(\$\$[\s\S]*?\$\$|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+\$)")
_PUNCTUATION = re.compile("([" + re.escape(string.punctuation) + "])")


def _safe_source(value):
    """原文仅能写入引用段；保留公式，转义正文 Markdown 和 HTML。"""
    parts = _MATH.split(math_markdown(_text(value)))
    return "".join(part if index % 2 else _PUNCTUATION.sub(r"\\\1", part)
                   for index, part in enumerate(parts))


def _quote(value):
    return "\n".join("> " + line for line in (_safe_source(value) or "未提供").split("\n"))


def _evidence_markdown(items):
    lines = []
    for item in items:
        lines.extend([f"### {_safe_source(item['reference'])}", "", "来源图片：", "", _quote(item["image_name"]), ""])
        for label, key in (("题目原文", "title"), ("识别作答（AI）", "handwriting"),
                           ("参考答案（AI）", "right_answer"), ("解析（AI 提供）", "analysis"),
                           ("老师批语", "teacher_comment")):
            lines.extend([label + "：", "", _quote(item[key]), ""])
        lines.extend(["复核状态：" + ("老师已复核" if item["reviewed"] else "待老师复核"), ""])
    return lines or ["暂无。", ""]


def learning_report_markdown(report, title="本次作业学情报告"):
    """完整离线报告正文；外来文本不能注入报告标题、链接或图片。"""
    totals, coverage, review = report["totals"], report["coverage"], report["review"]
    lines = ["# " + _safe_source(title).replace("\n", " "), "", "## 本次概况", "",
             _safe_source(report["summary"]), "",
             f"图片进度：共{coverage['total']}张；完成：{coverage['done']}张；失败：{coverage['failed']}张；未完成：{coverage['pending']}张。", "",
             "## 讲评与订正建议", "", "先复核未判定与缺失项，再按错题知识点讲评、订正和复查。", ""]
    for index, recommendation in enumerate(report["recommendations"], 1):
        lines.extend([f"{index}. " + _safe_source(recommendation).replace("\n", " "), ""])
    lines.extend(["## 知识点本次表现", "", "按题统计，同题多份作答不重复；同题有错误记为错误，有未判定且无错误记为未判定。标签由 AI 提供。", ""])
    for point in report["knowledge_points"]:
        name = _safe_source(point["name"]).replace("\n", " ")
        references = _safe_source("、".join(point["references"])).replace("\n", " ")
        lines.extend([f"- {name}：正确{point['correct']}题，错误{point['wrong']}题，未判定{point['unknown']}题；题号：{references}。", ""])
    if not report["knowledge_points"]:
        lines.extend(["暂无知识点标签，待老师补充；不推断知识点。", ""])
    if report["untagged_questions"]:
        lines.extend(["标签待补充：" + _safe_source("、".join(report["untagged_questions"])), ""])
    lines.extend(["## 错题证据和来源", ""])
    lines.extend(_evidence_markdown(report["wrong_answers"]))
    lines.extend(["## 未判定作答", ""])
    lines.extend(_evidence_markdown(report["unknown_answers"]))
    lines.extend(["## 老师批语汇总", ""])
    for comment in report["teacher_comments"]:
        lines.extend([_safe_source(comment["reference"]), "", _quote(comment["teacher_comment"]), ""])
    if not report["teacher_comments"]:
        lines.extend(["暂无老师批语。", ""])
    lines.extend(["## 复核与未完成状态", "",
                  f"共{totals['answers']}份作答，老师已复核{review['reviewed']}份，待复核{review['unreviewed']}份；未判定{totals['unknown']}份。", ""])
    if review["empty_questions"]:
        lines.extend(["尚无作答记录：" + _safe_source("、".join(review["empty_questions"])), ""])
    for page in coverage["pages"]:
        if page["status"] != "done":
            lines.extend([_safe_source(f"{page['reference']}（{page['image_name']}）：{page['status']}"), "",
                          _quote(page["error"]), ""])
    lines.extend(["## 报告范围", "", _safe_source(report["scope"]), ""])
    return "\n".join(lines)


def learning_report_html(report, title="本次作业学情报告"):
    """内嵌 KaTeX 和字体的单文件 HTML，可直接离线打开。"""
    # 正文已规范公式并转义原文，不能把转义后的普通括号再次当成 TeX 分隔符。
    content = markdown_html(learning_report_markdown(report, title), normalize=False)
    return ("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f"<title>{escape(_text(title))}</title>" + math_assets() + """
<style>body{max-width:960px;margin:32px auto;padding:0 24px;font:16px/1.8 system-ui,sans-serif;color:#243246;background:#fff}
h1,h2,h3{line-height:1.4}h2{margin-top:2em;border-bottom:1px solid #dde3ea;padding-bottom:.4em}
blockquote{margin:8px 0;padding:4px 16px;border-left:3px solid #cbd5e1;background:#f7f9fc;overflow-wrap:anywhere}
blockquote p{margin:.3em 0}.katex-display{overflow:auto} @media print{body{margin:0;max-width:none}h2,h3{break-after:avoid}blockquote{break-inside:avoid}}</style>
</head><body><main>""" + content + """</main><script>
document.querySelectorAll('.math-source').forEach(source => {
  katex.render(source.textContent, source, {
    displayMode: source.dataset.display === 'true', throwOnError: false, trust: false
  });
});
</script></body></html>""")
