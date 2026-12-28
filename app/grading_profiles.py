"""分学科、分年级批改策略路由与本地规则校验层。

定位：
- 专注小学（1–6 年级）与初中（7–9 年级），专注语文、数学、英语三科。
- 负责把「学科 × 年级 × 作业类型」映射为云端接口路由、调用参数以及本地后处理校验规则。
- 预留 SecondaryReviewer 协议，后续接入多模态大模型（VLM）按年级课标做二次复核时无需改动调度层。
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path
import re
from typing import Protocol

from .consistency import find_conflict

# ---------------------------------------------------------------------------
# 单点注册表（供 API 下发给前端，以及后端强校验）
# ---------------------------------------------------------------------------

SUBJECTS: tuple[dict[str, str], ...] = (
    {"id": "math", "label": "数学"},
    {"id": "chinese", "label": "语文"},
    {"id": "english", "label": "英语"},
)

GRADES: tuple[dict[str, str], ...] = (
    {"id": "g1", "label": "一年级", "stage": "primary_low", "stage_label": "小学低年级"},
    {"id": "g2", "label": "二年级", "stage": "primary_low", "stage_label": "小学低年级"},
    {"id": "g3", "label": "三年级", "stage": "primary_low", "stage_label": "小学低年级"},
    {"id": "g4", "label": "四年级", "stage": "primary_high", "stage_label": "小学高年级"},
    {"id": "g5", "label": "五年级", "stage": "primary_high", "stage_label": "小学高年级"},
    {"id": "g6", "label": "六年级", "stage": "primary_high", "stage_label": "小学高年级"},
    {"id": "g7", "label": "七年级", "stage": "middle", "stage_label": "初中"},
    {"id": "g8", "label": "八年级", "stage": "middle", "stage_label": "初中"},
    {"id": "g9", "label": "九年级", "stage": "middle", "stage_label": "初中"},
)

TASK_TYPES: tuple[dict, ...] = (
    {
        "id": "general",
        "label": "常规作业 / 试卷",
        "subjects": ["math", "chinese", "english"],
    },
    {
        "id": "essay",
        "label": "作文批改",
        "subjects": ["chinese", "english"],
    },
)

SUBJECT_MAP = {item["id"]: item for item in SUBJECTS}
GRADE_MAP = {item["id"]: item for item in GRADES}
TASK_TYPE_MAP = {item["id"]: item for item in TASK_TYPES}

_SUBJECT_ALIASES = {
    "数学": "math",
    "math": "math",
    "mathematics": "math",
    "语文": "chinese",
    "chinese": "chinese",
    "英语": "english",
    "英文": "english",
    "english": "english",
}


@dataclass(frozen=True)
class GradingProfile:
    subject: str
    subject_label: str
    grade: str
    grade_label: str
    stage: str
    stage_label: str
    task_type: str
    task_type_label: str
    engine: str  # "question_mark" | "essay_mark"
    step_correction: bool
    default_step_correction: bool
    enable_deep_think: bool
    use_coord_assist: bool
    enable_image_crop: bool
    knowledge_points: bool
    true_answer: bool
    structure_and_content: bool
    summary: str
    rules: tuple[str, ...]

    def to_dict(self) -> dict:
        data = asdict(self)
        data["rules"] = list(self.rules)
        return data


class SecondaryReviewer(Protocol):
    """预留的二次复核协议（例如接入 VLM 按学科/年级 Rubric 复判）。"""

    def review(self, result: dict, profile: GradingProfile,
               image_path: Path | None = None, *,
               essay_full_score: int | None = None) -> dict: ...


class NoopReviewer:
    """默认空实现：不发起额外模型调用。"""

    def review(self, result: dict, profile: GradingProfile,
               image_path: Path | None = None, *,
               essay_full_score: int | None = None) -> dict:
        return result


def validate_selection(subject: str | None, grade: str | None,
                       task_type: str | None = "general") -> tuple[str, str, str]:
    sub = (subject or "").strip().lower()
    grd = (grade or "").strip().lower()
    tt = (task_type or "general").strip().lower() or "general"
    if sub not in SUBJECT_MAP:
        raise ValueError("请选择正确的学科（语文、数学或英语）")
    if grd not in GRADE_MAP:
        raise ValueError("请选择正确的年级（一年级至九年级）")
    if tt not in TASK_TYPE_MAP:
        raise ValueError("不支持的作业类型")
    if sub not in TASK_TYPE_MAP[tt]["subjects"]:
        raise ValueError(f"{SUBJECT_MAP[sub]['label']}不支持「{TASK_TYPE_MAP[tt]['label']}」")
    return sub, grd, tt


def resolve_profile(subject: str, grade: str, task_type: str = "general", *,
                    step_correction: bool | None = None) -> GradingProfile:
    """将学科、年级、作业类型映射为具体云端参数与本地规则。"""
    sub, grd, tt = validate_selection(subject, grade, task_type)
    sub_info = SUBJECT_MAP[sub]
    grade_info = GRADE_MAP[grd]
    task_info = TASK_TYPE_MAP[tt]
    stage = grade_info["stage"]

    if tt == "essay":
        # 低年级看图写话/短作文聚焦字词句；三年级及以上开启篇章结构与内容点评。
        structure_and_content = grd not in {"g1", "g2"}
        if sub == "chinese":
            if stage == "primary_low":
                summary = f"{grade_info['label']}语文作文：使用作文批改引擎，重点检查错别字、拼音替代与基本句意。"
                rules = (
                    "切换至腾讯云作文批改 Agent（SubmitMarkEssayAgentJob）",
                    "侧重错别字、词语与语句通顺度，结合低年级写话要求复核",
                )
            elif stage == "primary_high":
                summary = f"{grade_info['label']}语文作文：使用作文批改引擎，检查字词句并补充篇章结构与内容建议。"
                rules = (
                    "切换至腾讯云作文批改 Agent，开启篇章结构与内容点评",
                    "保留原图修改定位，供老师结合叙事完整度复核",
                )
            else:
                summary = f"{grade_info['label']}语文作文：使用作文批改引擎，检查语病、逻辑、篇章结构与立意。"
                rules = (
                    "切换至腾讯云作文批改 Agent，开启篇章结构与内容点评",
                    "标记语法硬伤、逻辑与结构建议，由老师最终打分",
                )
        else:
            summary = f"{grade_info['label']}英语作文：使用作文批改引擎，检查拼写、语法、搭配与表达流畅度。"
            rules = (
                "切换至腾讯云中英文作文批改 Agent",
                "标记拼写与语法修改建议，保留定位供老师复核",
            )
        return GradingProfile(
            subject=sub,
            subject_label=sub_info["label"],
            grade=grd,
            grade_label=grade_info["label"],
            stage=stage,
            stage_label=grade_info["stage_label"],
            task_type=tt,
            task_type_label=task_info["label"],
            engine="essay_mark",
            step_correction=False,
            default_step_correction=False,
            enable_deep_think=False,
            use_coord_assist=False,
            enable_image_crop=False,
            knowledge_points=False,
            true_answer=False,
            structure_and_content=structure_and_content,
            summary=summary,
            rules=rules,
        )

    # 常规练习 / 试卷（SubmitQuestionMarkAgentJob）
    # 注意：enable_image_crop 保持 False，确保云端坐标与未裁剪原图像素一一对齐。
    if sub == "math":
        if stage == "primary_low":
            default_step = False
            deep_think = False
            coord_assist = True
            summary = f"{grade_info['label']}数学：快速算式模式（默认关步骤拆解，开启坐标精调），适配口算与竖式密集空位。"
            rules = (
                "默认关闭步骤批改、开启坐标精调，适配口算与竖式密集空位",
                "学科错配自动告警并转待复核",
            )
        elif stage == "primary_high":
            default_step = True
            deep_think = False
            coord_assist = False
            summary = f"{grade_info['label']}数学：步骤批改模式，核对脱式/方程/应用题过程并提示单位差异。"
            rules = (
                "默认开启步骤级批改，适配分数、小数、简易方程与应用题",
                "学科错配自动告警并转待复核",
                "数值一致但缺少或差异化单位时给出重点复核提示",
            )
        else:
            default_step = True
            deep_think = True
            coord_assist = False
            summary = f"{grade_info['label']}数学：步骤批改 + 深度思考，适配代数与几何解答题，证明类主观题转待复核。"
            rules = (
                "默认开启步骤批改与深度思考，提升复杂代数与几何判分精度",
                "几何证明、作图类主观题自动转待复核，保留 AI 原判",
                "学科错配自动告警并转待复核",
            )
    elif sub == "chinese":
        default_step = False
        deep_think = stage == "middle"
        coord_assist = stage == "primary_low"
        if stage == "primary_low":
            summary = f"{grade_info['label']}语文：基础字词/拼音模式（开启坐标精调），造句与看图写话自动转待复核。"
            rules = (
                "开启坐标精调，适配拼音与田字格填空定位",
                "造句、看图写话、开放问答自动转待复核，保留 AI 原判",
                "学科错配自动告警并转待复核",
            )
        elif stage == "primary_high":
            summary = f"{grade_info['label']}语文：字词默写直接判分，阅读理解、仿写与主观问答自动转待复核。"
            rules = (
                "客观字词、古诗默写保留严格比对",
                "阅读理解、仿写与开放主观题自动转待复核",
                "学科错配自动告警并转待复核",
            )
        else:
            summary = f"{grade_info['label']}语文：开启深度思考，古诗文默写与客观题直接判分，阅读赏析等主观题自动转待复核。"
            rules = (
                "开启深度思考辅助理解文言与阅读语境",
                "现代文阅读、赏析、主观问答自动转待复核",
                "学科错配自动告警并转待复核",
            )
    else:  # english
        default_step = False
        deep_think = stage == "middle"
        coord_assist = stage == "primary_low"
        if stage == "middle":
            summary = f"{grade_info['label']}英语：开启深度思考，客观选择与拼写直判，翻译/书面表达转待复核并标记大小写争议。"
            rules = (
                "开启深度思考辅助语法与语境判断",
                "翻译、书面表达、开放阅读问答自动转待复核",
                "仅大小写或标点差异的错题给出醒目复核提示",
            )
        else:
            summary = f"{grade_info['label']}英语：基础单词/句型模式，翻译与造句转待复核，提示大小写与标点差异。"
            rules = (
                "客观选择与基础填空直判，低年级开启坐标精调",
                "翻译、连词成句、看图写话自动转待复核",
                "仅大小写或标点差异的错题给出醒目复核提示",
            )

    effective_step = default_step if step_correction is None else bool(step_correction)
    return GradingProfile(
        subject=sub,
        subject_label=sub_info["label"],
        grade=grd,
        grade_label=grade_info["label"],
        stage=stage,
        stage_label=grade_info["stage_label"],
        task_type=tt,
        task_type_label=task_info["label"],
        engine="question_mark",
        step_correction=effective_step,
        default_step_correction=default_step,
        enable_deep_think=deep_think,
        use_coord_assist=coord_assist,
        enable_image_crop=False,
        knowledge_points=True,
        true_answer=True,
        structure_and_content=False,
        summary=summary,
        rules=rules,
    )


def list_grading_options() -> dict:
    """供前端获取学科、年级、作业类型与各组合默认策略预览。"""
    profiles = {}
    for sub in SUBJECTS:
        for grd in GRADES:
            for tt in TASK_TYPES:
                if sub["id"] not in tt["subjects"]:
                    continue
                key = f"{sub['id']}:{grd['id']}:{tt['id']}"
                profiles[key] = resolve_profile(sub["id"], grd["id"], tt["id"]).to_dict()
    return {
        "subjects": list(SUBJECTS),
        "grades": list(GRADES),
        "task_types": list(TASK_TYPES),
        "profiles": profiles,
    }


# ---------------------------------------------------------------------------
# 本地规则后处理（不覆盖 ai_is_correct，仅增加 review_flags 与必要的转待复核）
# ---------------------------------------------------------------------------

_OBJECTIVE_TYPES = ("选择题", "单选题", "多选题", "判断题", "默写", "听写", "口算", "算式")
_CHINESE_SUBJECTIVE_TYPES = ("阅读", "简答", "问答", "主观", "作文", "习作", "赏析", "仿写", "写话", "造句", "表达")
_CHINESE_SUBJECTIVE_PROMPTS = (
    "用自己的话", "谈谈你的", "你的理解", "你的看法", "有什么感受", "有何体会",
    "为什么说", "表达了作者", "赏析", "仿照例句", "仿写", "看图写话", "造句",
    "写一段话", "概括文章", "概括主要内容", "说说理由",
)
_ENGLISH_SUBJECTIVE_TYPES = ("作文", "写作", "书面表达", "翻译", "汉译英", "英译汉", "问答", "主观", "造句")
_ENGLISH_SUBJECTIVE_PROMPTS = (
    "书面表达", "写一篇", "翻译下列", "译成英语", "译成汉语", "根据短文回答问题",
    "answer the question", "translate", "write a passage", "write an email",
)
_MATH_PROOF_KEYWORDS = ("证明", "求证", "说明理由", "作图", "画图")

_ENGLISH_NORM_RE = re.compile(r"[\s.,!?;:'\"“”‘’。，！？；：]+")
_UNIT_NUM_RE = re.compile(r"^\s*([-+]?\d+(?:\.\d+)?(?:/\d+)?)\s*([a-zA-Z%℃°\u4e00-\u9fff/²³]*)\s*$")


def _normalize_subject(raw: str | None) -> str | None:
    text = (raw or "").strip()
    if not text:
        return None
    low = text.lower()
    if low in _SUBJECT_ALIASES:
        return _SUBJECT_ALIASES[low]
    for alias, canonical in _SUBJECT_ALIASES.items():
        if alias in low:
            return canonical
    return text  # 其他学科原样返回，用于触发不匹配告警


def _strip_latex(text: str) -> str:
    return re.sub(r"[$\\{}]", "", text or "").strip()


def _detect_subjective_reason(question: dict, profile: GradingProfile) -> str | None:
    qtype = str(question.get("type") or "")
    title = _strip_latex(str(question.get("title") or ""))
    title_low = title.lower()

    if any(t in qtype for t in _OBJECTIVE_TYPES):
        return None

    if profile.subject == "chinese":
        if any(k in qtype for k in _CHINESE_SUBJECTIVE_TYPES) or any(k in title for k in _CHINESE_SUBJECTIVE_PROMPTS):
            return "语文开放/主观题"
    elif profile.subject == "english":
        if any(k in qtype for k in _ENGLISH_SUBJECTIVE_TYPES) or any(k in title_low for k in _ENGLISH_SUBJECTIVE_PROMPTS):
            return "英语主观表达/翻译题"
    elif profile.subject == "math" and profile.stage in {"middle", "primary_high"}:
        if any(k in qtype for k in _MATH_PROOF_KEYWORDS) or any(k in title for k in _MATH_PROOF_KEYWORDS):
            return "数学证明/作图主观题"
    return None


def _is_english_case_or_punct_only(answer: dict) -> bool:
    hw = str(answer.get("handwriting") or "").strip()
    ra = str(answer.get("right_answer") or "").strip()
    if not hw or not ra or hw == ra:
        return False
    hw_norm = _ENGLISH_NORM_RE.sub("", hw).lower()
    ra_norm = _ENGLISH_NORM_RE.sub("", ra).lower()
    return bool(hw_norm) and hw_norm == ra_norm


def _is_math_unit_only_diff(answer: dict, question: dict) -> bool:
    hw = _strip_latex(str(answer.get("handwriting") or ""))
    ra = _strip_latex(str(answer.get("right_answer") or question.get("right_answer") or ""))
    if not hw or not ra or hw == ra:
        return False
    m_hw = _UNIT_NUM_RE.match(hw)
    m_ra = _UNIT_NUM_RE.match(ra)
    if not m_hw or not m_ra:
        return False
    return m_hw.group(1) == m_ra.group(1) and m_hw.group(2) != m_ra.group(2)


def _add_flag(target: dict, flag: str) -> None:
    flags = target.setdefault("review_flags", [])
    if flag not in flags:
        flags.append(flag)


def _escalate_to_review(answer: dict, flag: str) -> None:
    _add_flag(answer, flag)
    if not answer.get("reviewed"):
        answer["needs_review"] = True
        answer.setdefault("ai_is_correct", answer.get("is_correct"))
        answer["is_correct"] = None


def apply_post_rules(result: dict, profile: GradingProfile) -> dict:
    """按学科与年级对归一化结果施加确定性校验规则（原地更新并返回）。"""
    result["profile"] = profile.to_dict()
    if result.get("status") == "FAIL" or result.get("error"):
        return result

    flagged_answers = 0
    subject_mismatches = 0
    escalated = 0

    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            q_flags = question.setdefault("review_flags", [])
            answers = question.get("answers") or []

            if profile.engine == "essay_mark":
                for answer in answers:
                    _add_flag(answer, f"AI 作文批改建议（{profile.grade_label}{profile.subject_label}），请老师复核")
                    if not answer.get("reviewed"):
                        answer["needs_review"] = True
                    flagged_answers += 1
                continue

            # 1. 学科错配检查
            detected_raw = str(question.get("subject") or "").strip()
            detected_norm = _normalize_subject(detected_raw)
            mismatch_flag = None
            if detected_norm and detected_norm != profile.subject:
                detected_label = SUBJECT_MAP.get(detected_norm, {}).get("label", detected_raw)
                mismatch_flag = f"学科不匹配：已选{profile.subject_label}，识别为{detected_label}，请核对"
                _add_flag(question, mismatch_flag)
                subject_mismatches += 1

            # 2. 开放主观题保护
            subjective_reason = _detect_subjective_reason(question, profile)
            if subjective_reason:
                _add_flag(question, f"{subjective_reason}，建议老师复核")

            for answer in answers:
                was_correct = answer.get("is_correct")
                # 5. 识别结果与参考答案自相矛盾（例如判对但 eat≠eats）：先算，后面规则可能改写 is_correct
                conflict = find_conflict(question, answer, was_correct)
                if mismatch_flag:
                    _escalate_to_review(answer, mismatch_flag)

                if subjective_reason:
                    _escalate_to_review(answer, f"{subjective_reason}，AI 判定仅供参考，已转待复核")

                # 3. 英语大小写/标点轻微差异提示（不自动改判，仅标红提醒老师留意）
                if profile.subject == "english" and answer.get("is_correct") is False and _is_english_case_or_punct_only(answer):
                    _add_flag(answer, f"仅大小写或标点差异，请按{profile.grade_label}英语要求核对")
                    if not answer.get("reviewed"):
                        answer["needs_review"] = True

                # 4. 数学单位差异提示
                if profile.subject == "math" and answer.get("is_correct") is False and _is_math_unit_only_diff(answer, question):
                    _add_flag(answer, "数值一致但单位写法不同，请老师核对")
                    if not answer.get("reviewed"):
                        answer["needs_review"] = True

                if conflict:
                    answer["consistency_conflict"] = True
                    _escalate_to_review(answer, conflict)

                if answer.get("review_flags"):
                    flagged_answers += 1
                if was_correct is not None and answer.get("is_correct") is None:
                    escalated += 1

            if not q_flags:
                question.pop("review_flags", None)

    result["review_summary"] = {
        "flagged_answers": flagged_answers,
        "escalated_to_review": escalated,
        "subject_mismatches": subject_mismatches,
    }
    return result


def _reapply_llm_review(answer: dict) -> None:
    review = answer.get("llm_review")
    if not isinstance(review, dict):
        return
    if review.get("error"):
        _add_flag(answer, "LLM 复核未完成，保留 AI 原判")
        return
    agree = review.get("agree")
    if agree is None:
        _add_flag(answer, "LLM 复核也无法确认，请老师看原图")
        if not answer.get("reviewed"):
            answer["needs_review"] = True
    elif agree is False:
        cloud = answer["ai_is_correct"] if "ai_is_correct" in answer else answer.get("is_correct")
        llm = review.get("verdict")
        reason = str(review.get("reason") or "").strip()
        verdict_text = {True: "对", False: "错", None: "待定"}
        _add_flag(
            answer,
            f"AI 判{verdict_text.get(cloud, '待定')}，LLM 复核判{verdict_text.get(llm, '待定')}：{reason}".rstrip("："),
        )
        if not answer.get("reviewed"):
            answer["needs_review"] = True
            answer.setdefault("ai_is_correct", answer.get("is_correct"))
            answer["is_correct"] = None


def reapply_post_rules(result: dict, profile: GradingProfile) -> dict:
    """原地按新策略重算本地规则（不重新调用云端），保留人工复核与已有 LLM 复核记录。"""
    if result.get("status") == "FAIL" or result.get("error"):
        result["profile"] = profile.to_dict()
        return result

    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            question.pop("review_flags", None)
            for answer in question.get("answers") or []:
                answer.pop("review_flags", None)
                answer.pop("consistency_conflict", None)
                if answer.get("reviewed"):
                    answer["needs_review"] = False
                else:
                    if "ai_is_correct" in answer:
                        answer["is_correct"] = answer.pop("ai_is_correct")
                    answer["needs_review"] = False

    apply_post_rules(result, profile)

    flagged_answers = 0
    escalated = 0
    for page in result.get("pages") or []:
        for question in page.get("questions") or []:
            for answer in question.get("answers") or []:
                _reapply_llm_review(answer)
                if answer.get("review_flags"):
                    flagged_answers += 1
                if (
                    not answer.get("reviewed")
                    and "ai_is_correct" in answer
                    and answer.get("ai_is_correct") is not None
                    and answer.get("is_correct") is None
                ):
                    escalated += 1

    summary = result.get("review_summary") or {}
    summary["flagged_answers"] = flagged_answers
    summary["escalated_to_review"] = escalated
    result["review_summary"] = summary
    return result
