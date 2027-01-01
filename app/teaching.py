"""延伸文本：家校沟通草稿（班级通报 / 个别沟通）与讲评课教案草稿。

原则：只生成草稿，老师复制后自行发送；文本只引用真实批改数据（错题、知识点、完成情况）。
默认用确定性模板生成；配置了 LLM（LLM_API_KEY / LLM_BASE_URL / LLM_MODEL）时可选「润色」。
"""
from __future__ import annotations

from .homework_marker import latex_to_text

NOTICE_STYLES = {
    "brief": "简短",
    "formal": "正式",
    "warm": "温和",
}
MAX_POINTS = 5
MAX_EXAMPLES = 3


def _pct(numerator: int, denominator: int) -> str:
    return f"{numerator / denominator:.0%}" if denominator else "—"


def _clean(text) -> str:
    return latex_to_text(str(text or "")).strip()


UNTAGGED_LABEL = "未标注"


def _refs(refs: list[str], limit: int = 6) -> str:
    """题号引用最多列 limit 条，多出来的用「…」收尾，不把某条引用截成半截。"""
    return "、".join(refs[:limit]) + ("…" if len(refs) > limit else "")


def _short(text: str, limit: int = 40) -> str:
    """给家长看的摘录：题干 / 作答 / 正确答案都截到 limit 字以内。"""
    text = str(text or "").strip()
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def _strip_latex_all(text: str) -> str:
    import re
    text = re.sub(r"\$[^$]*\$", lambda m: latex_to_text(m.group(0)), text or "")
    return " ".join(text.split())


# ---------- 家校沟通：班级通报 ----------

def class_notice(batch: dict, report: dict, *, style: str, submitted: int | None, missing: list[str],
                praise: list[str], include_praise: bool = True, include_missing_names: bool = False) -> dict:
    """家长群通报草稿。调用方已算好交作业 / 未交 / 全对学生名单；默认不点名未交学生。"""
    if style not in NOTICE_STYLES:
        raise ValueError("未知的通报风格")
    totals = report.get("totals") or {}
    accuracy = report.get("accuracy")
    title = batch.get("title") or "本次作业"
    weak = sorted((p for p in report.get("knowledge_points") or [] if p.get("wrong")),
                  key=lambda p: -p["wrong"])[:MAX_POINTS]
    has_weak = bool(weak)
    weak_text = "、".join(f"{p['name']}（{_pct(p['wrong'], p['questions'])}的同学出错）" for p in weak) or (
        "本次错题暂未归到知识点，请对照批注逐题订正" if totals.get("wrong") else "暂无明显薄弱点")
    if style == "brief":
        lines = [f"各位家长好，{title}已批改完成。"]
        if accuracy is not None:
            lines.append(f"整体得分率约 {accuracy:.0%}。" + (f"需要重点关注：{weak_text}。" if has_weak else ""))
        if submitted is not None:
            lines.append(f"已交 {submitted} 人" + (f"，未交 {len(missing)} 人" if missing else "") + "。")
        if include_praise and praise:
            lines.append(f"全对表扬：{'、'.join(praise)}。")
        lines.append("请提醒孩子对照批注订正错题，谢谢配合！")
    elif style == "formal":
        lines = [f"各位家长：{title}已完成批改，现将情况通报如下。"]
        lines.append(f"一、整体情况：共 {totals.get('questions', 0)} 题，" +
                     (f"已判定作答得分率 {accuracy:.0%}。" if accuracy is not None else "部分作答尚待复核。"))
        if has_weak:
            lines.append(f"二、主要问题：{weak_text}。建议针对以上知识点复习巩固。")
        else:
            lines.append("二、主要问题：" + ("本次错题暂未归到知识点，建议对照批注逐题订正。" if totals.get("wrong") else "暂无明显薄弱点。"))
        if submitted is not None:
            names = "、".join(missing) if include_missing_names and missing else ""
            lines.append(f"三、完成情况：已交 {submitted} 人，未交 {len(missing)} 人" + (f"（{names}）" if names else "") + "。")
        if include_praise and praise:
            lines.append(("四" if submitted is not None else "三") + f"、全对表扬：{'、'.join(praise)}。")
        lines.append("请家长督促孩子认真订正错题，并完成同知识点变式练习。感谢配合！")
    else:
        lines = [f"亲爱的家长们，{title}批好啦，和大家分享一下孩子们的表现～"]
        if accuracy is not None:
            mood = "大部分孩子掌握得不错" if accuracy >= 0.7 else "还有不少需要巩固的地方"
            lines.append(f"这次整体得分率 {accuracy:.0%}，{mood}。")
        if has_weak:
            lines.append(f"比较容易出错的地方是：{weak_text}。这些都是接下来学习的重点，孩子们订正时可以多聊聊错在哪里。")
        elif totals.get("wrong"):
            lines.append("这次有错题还没归到具体知识点，请孩子们对照批注逐题订正。")
        if submitted is not None and missing:
            lines.append(f"还有 {len(missing)} 位同学没交，请家长帮忙提醒一下～")
        if include_praise and praise:
            lines.append(f"这次全对的孩子：{'、'.join(praise)}，给你们点赞！")
        lines.append("请大家抽空陪孩子看看错题、说说思路，谢谢！")
    return {"title": f"{title} · 班级通报", "style": style, "text": "\n".join(lines), "weak_points": [p["name"] for p in weak]}


# ---------- 家校沟通：个别沟通 ----------

def student_message(profile: dict, *, style: str = "warm", teacher_name: str = "") -> dict:
    """针对一个学生的沟通草稿：只包含该学生自己的信息，引用真实错题作证据。"""
    if style not in NOTICE_STYLES:
        raise ValueError("未知的沟通风格")
    student = profile.get("student") or {}
    name = student.get("display_name") or "孩子"
    totals = profile.get("totals") or {}
    mistakes = profile.get("mistakes") or []
    recent = (profile.get("batches") or [])[:3]
    points = (profile.get("knowledge_points") or [])[:MAX_POINTS]
    # 「未标注」只是占位，不能当成知识点写给家长
    weak = [p for p in points if p.get("wrong") and (p.get("label") or "") not in ("", UNTAGGED_LABEL)]
    accuracy = totals.get("accuracy")

    signature = teacher_name if (not teacher_name or teacher_name.endswith("老师")) else f"{teacher_name}老师"
    lines: list[str] = []
    if style == "brief":
        lines.append(f"{name}家长您好，最近几次作业整体得分率 {accuracy:.0%}。" if accuracy is not None else f"{name}家长您好。")
        if weak:
            lines.append("薄弱点：" + "、".join(p["label"] for p in weak) + "。")
            lines.append("请督促订正错题，有事随时联系。")
        else:
            lines.append(("这次的错题暂未归到知识点，请对照批注逐题订正。" if mistakes else "请继续保持。") + "有事随时联系。")
    elif style == "formal":
        lines.append(f"{name}家长您好，我是{signature}，向您反馈近期作业情况。")
        lines.append("一、整体情况：" + (f"近期 {totals.get('batches', 0)} 次作业，作答正确率 {accuracy:.0%}。" if accuracy is not None else "近期作答尚待复核。"))
        if recent:
            lines.append("二、各次作业：" + "；".join(f"{b.get('batch_title') or b.get('title')} {b.get('accuracy'):.0%}" for b in recent if b.get("accuracy") is not None) + "。")
        if weak:
            lines.append("三、薄弱知识点：" + "、".join(f"{p['label']}（错 {p['wrong']} 题）" for p in weak) + "。")
        elif mistakes:
            lines.append("三、主要问题：错题暂未归到知识点，建议对照批注逐题订正。")
        lines.append("四、建议：督促孩子独立订正错题，复述关键步骤；完成同知识点变式练习。感谢配合！")
    else:
        lines.append(f"{name}家长您好，想跟您聊聊孩子最近的作业情况～")
        if accuracy is not None:
            lines.append(f"最近几次作业整体得分率 {accuracy:.0%}。")
        if weak:
            lines.append("目前容易出错的地方是：" + "、".join(p["label"] for p in weak) + "，这些是接下来学习的重点。")
        elif mistakes:
            lines.append("这次有错题还没归到具体知识点，建议先对照批注逐题订正。")
        lines.append("建议让孩子把错题重新做一遍，说说当时是怎么想的；有需要随时联系我。")
    # 证据：最近 3 道错题（题干 / 孩子的答案 / 正确答案）
    examples = []
    for m in mistakes[:MAX_EXAMPLES]:
        title = _strip_latex_all(m.get("question_title"))
        tags = [t for t in (m.get("knowledge_points") or []) if t and t != UNTAGGED_LABEL]
        # 正确答案常是云端的长篇解析，发给家长前截短
        examples.append(f"· {m.get('batch_title') or ''} 第{m.get('question_index')}题 {_short(_clean(title))}：孩子写「{_short(_clean(m.get('answer')))}」，正确答案「{_short(_clean(m.get('right_answer')))}」"
                        + (f"（{', '.join(tags)}）" if tags else ""))
    if examples:
        lines.extend(["", "错题摘录：", *examples])
    return {"title": f"{name} · 沟通草稿", "style": style, "text": "\n".join(lines), "weak_points": [p["label"] for p in weak]}


# ---------- 备课：讲评课教案 ----------

def review_lesson_plan(batch: dict, report: dict, *, duration: int = 40, teacher_name: str = "") -> dict:
    """基于讲评清单生成讲评课教案草稿（Markdown）。时间按 40 分钟为基准按比例分配。"""
    if duration < 10 or duration > 120:
        raise ValueError("课时长度需在 10–120 分钟之间")
    totals = report.get("totals") or {}
    accuracy = report.get("accuracy")
    title = batch.get("title") or "本次作业"
    subject = batch.get("subject_label") or ""
    checklist = report.get("review_checklist") or []
    points = sorted((p for p in report.get("knowledge_points") or [] if p.get("wrong")), key=lambda p: -p["wrong"])
    unit = duration / 40.0

    def mins(base: int) -> int:
        return max(1, round(base * unit))

    objectives = [f"通过订正与讲评，掌握「{p['name']}」的相关概念与方法，能说清出错原因" for p in points[:3]] or ["通过订正与讲评，厘清本次作业中的典型错误"]
    key_points = [p["name"] for p in points[:2]] or ["本次作业典型错题"]
    # 典型错题：按错的人数排序，取前 N 题
    typical = checklist[:6 if duration >= 40 else 4]
    difficulty = [f"「{p['name']}」中 {_pct(p['wrong'], p['questions'])} 的同学出错" for p in points[:2]]

    plan = mins(3), mins(5), mins(15), mins(10), mins(5)
    process = [
        (f"一、导入与整体反馈（{plan[0] + plan[1]} 分钟）", [
            f"反馈整体情况：共 {totals.get('questions', 0)} 题" + (f"，得分率 {accuracy:.0%}" if accuracy is not None else "") + "；表扬全对与进步的同学。",
            "学生先独立订正：只改自己能确定的错题，标出看不懂的地方。",
        ]),
        ("二、典型错题讲评（%d 分钟）" % plan[2], [
            "按错的人数从多到少讲评：" + "；".join(f"第{item.get('index')}题（{item.get('wrong')} 人错，{', '.join(item.get('knowledge_points') or ['无标签'])}）" for item in typical) or "无典型错题，抽查解题步骤。",
            "每题先展示典型错例，让学生说思路，再对照正确答案找出错在哪一步。",
        ]),
        (f"三、变式练习（{plan[3]} 分钟）", [
            "围绕 " + "、".join(key_points) + " 各练 1 题，学生独立完成，同桌互批。",
        ]),
        (f"四、小结与作业（{plan[4]} 分钟）", [
            "归纳关键步骤与易错点；作业：订正本次错题并完成同知识点变式题。",
        ]),
    ]
    header = f"学科：{subject}　课时：{duration} 分钟" + (f"　班级：{batch['class_name']}" if batch.get("class_name") else "")
    sections = [f"# {title} · 讲评课教案", "", header, "",
                "## 一、教学目标"] + [f"{i + 1}. {o}" for i, o in enumerate(objectives)] + [
                "", "## 二、教学重难点", f"- 重点：{'；'.join(key_points)}", f"- 难点：{'；'.join(difficulty) or '典型错题的错因分析'}",
                "", "## 三、学情分析",
                f"- 本次作业共 {totals.get('questions', 0)} 题、{totals.get('answers', 0)} 份作答，" +
                (f"得分率 {accuracy:.0%}；" if accuracy is not None else "") + f"错 {totals.get('wrong', 0)} 份、半对 {totals.get('partial', 0)} 份、未判定 {totals.get('unknown', 0)} 份。",
                ] + ([f"- 「{p['name']}」：{_pct(p['wrong'], p['questions'])} 的同学出错" +
                     (f"（{_refs(p.get('references') or [])}）" if p.get("references") else "") for p in points[:MAX_POINTS]]
                    or ["- 暂无带知识点标签的错题"]) + [
                "", "## 四、教学过程"] + [line for head, items in process for line in (head, *[f"- {x}" for x in items])] + [
                "", "## 五、板书设计", "- 课题：" + "、".join(key_points),
                "- 左侧：知识点关键步骤；右侧：典型错例 → 错因 → 正确解法",
                "", "## 六、作业布置", "- 订正本次作业错题，写明错因；完成 " + "、".join(key_points) + " 的 1–2 道变式题。", "",
                "## 附：讲评清单"] + [f"- 第{item.get('index')}题　{item.get('title') or ''}　错 {item.get('wrong')} / {item.get('total')}" +
                                     (f"　典型错例：{'、'.join(e.get('handwriting') or '' for e in item.get('examples') or [])}" if item.get("examples") else "")
                                     for item in typical]
    return {"title": f"{title} · 讲评课教案", "text": "\n".join(sections), "knowledge_points": key_points, "duration": duration}


# ---------- 可选 LLM 润色 ----------

def llm_available() -> bool:
    from .llm_review import LLMConfig
    return LLMConfig.from_env() is not None


def polish(text: str, *, kind: str, instructions: str = "") -> str:
    """用配置好的 LLM 润色草稿。保留事实（数字、知识点、名单），只改措辞。没配置直接抛错。"""
    from .llm_review import LLMClient, LLMConfig
    config = LLMConfig.from_env()
    if config is None:
        raise ValueError("未配置 LLM（需要 LLM_API_KEY、LLM_BASE_URL、LLM_MODEL），无法润色；可直接复制当前草稿")
    system = ("你是中小学老师的助教，负责把家校沟通或教案草稿润色得更通顺自然。"
              "严格保留原文的数字、学生姓名、知识点与事实，不新增任何未出现的信息，不评价学生人品，"
              "语气尊重家长与学生，不使用威胁性或排名性表述。只输出 JSON：{\"text\": \"润色后的全文\"}。")
    reply = LLMClient(config).chat_json(system, f"文本类型：{kind}\n补充要求：{instructions or '无'}\n\n{text}", [])
    out = str(reply.get("text") or "").strip()
    if not out:
        raise ValueError("LLM 没有返回润色结果")
    return out


# ---------- 班级通报所需的完成情况 / 表扬名单 ----------

def batch_progress_and_praise(service, roster, batch: dict, *, school_id: str | None, owner_user_id: str | None
                              ) -> tuple[dict | None, int | None, list[str], list[str]]:
    """返回 (收集进度, 已交人数, 未交名单, 全对名单)。批次没绑班级时只有全对名单（按页面绑定的学生）。"""
    progress = None
    if batch.get("class_id"):
        progress = roster.collection_progress(batch["id"], school_id=school_id, owner_user_id=owner_user_id)
    pages = {p["id"]: p for p in batch.get("pages") or []}
    by_student: dict[str, list[bool]] = {}
    for page in service.combined_result(batch["id"]).get("pages") or []:
        student_id = (pages.get(page.get("page_id")) or {}).get("student_id")
        if not student_id:
            continue
        for question in page.get("questions") or []:
            for answer in question.get("answers") or []:
                if answer.get("is_correct") is not None:
                    by_student.setdefault(student_id, []).append(answer["is_correct"] is True)
    names = roster.display_names(by_student) if by_student else {}
    praise = sorted(names[sid] for sid, states in by_student.items() if states and all(states))
    submitted = len(progress["submitted"]) if progress else None
    missing = [s["display_name"] for s in progress["missing"]] if progress else []
    return progress, submitted, missing, praise
