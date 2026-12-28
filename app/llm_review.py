"""多模态 LLM 复核层：给腾讯云批改结果提供「第二意见」。

- 试题：只把有疑点的题按题目框裁图后送给模型，提示词要求先独立解题、再看学生作答。
  模型与云端一致则记为双重确认；不一致则转待复核，任何一方都不单独改判。
- 作文：整页图按年级评分标准出分项分、总分和评语，并补充云端漏掉的错别字、病句。

使用 OpenAI 兼容的 /chat/completions 接口，环境变量切换供应商：
    LLM_API_KEY      必填，不配置时整层关闭
    LLM_BASE_URL     例如 https://dashscope.aliyuncs.com/compatible-mode/v1
    LLM_MODEL        例如 qwen-vl-max、doubao-1.5-vision-pro
    LLM_REVIEW_SCOPE flagged（默认，只复核疑点题）或 all
"""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import io
import json
import os
from pathlib import Path
import re
import threading
import urllib.error
import urllib.request

from PIL import Image

from .grading_profiles import GradingProfile, NoopReviewer, SecondaryReviewer

MAX_QUESTIONS_PER_PAGE = 20
CROP_MAX_SIDE = 1600
ESSAY_MAX_SIDE = 2400
_MATH_REVIEW_TYPES = ("problem-solving", "解答", "计算", "应用", "证明", "作图", "几何")
_MATH_REVIEW_KEYWORDS = ("度数", "求证", "证明", "作图", "画出", "∠", "\\angle", "三角形", "平行", "垂直")


# ---------------------------------------------------------------------------
# OpenAI 兼容客户端（标准库实现，不引入新依赖）
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class LLMConfig:
    api_key: str
    base_url: str
    model: str
    timeout: float = 90.0
    max_concurrency: int = 4
    scope: str = "flagged"

    @classmethod
    def from_env(cls) -> "LLMConfig | None":
        key = os.environ.get("LLM_API_KEY", "").strip()
        base = os.environ.get("LLM_BASE_URL", "").strip().rstrip("/")
        model = os.environ.get("LLM_MODEL", "").strip()
        if not (key and base and model):
            return None
        return cls(api_key=key, base_url=base, model=model,
                   timeout=float(os.environ.get("LLM_TIMEOUT", "90")),
                   max_concurrency=max(1, int(os.environ.get("LLM_MAX_CONCURRENCY", "4"))),
                   scope=os.environ.get("LLM_REVIEW_SCOPE", "flagged").strip() or "flagged")


class LLMClient:
    """chat_json(system, text, images) -> dict；全局信号量限制并发，失败重试一次。"""

    def __init__(self, config: LLMConfig):
        self.config = config
        self.model = config.model
        self._slots = threading.BoundedSemaphore(config.max_concurrency)

    def chat_json(self, system: str, text: str, images: list[bytes]) -> dict:
        content = [{"type": "text", "text": text}] + [
            {"type": "image_url",
             "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(img).decode()}}
            for img in images
        ]
        body = json.dumps({
            "model": self.config.model,
            "temperature": 0,
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": content}],
        }).encode()
        request = urllib.request.Request(
            self.config.base_url + "/chat/completions", data=body, method="POST",
            headers={"Content-Type": "application/json",
                     "Authorization": f"Bearer {self.config.api_key}"})
        last_error: Exception | None = None
        for _ in range(2):
            try:
                with self._slots, urllib.request.urlopen(request, timeout=self.config.timeout) as resp:
                    payload = json.loads(resp.read().decode())
                return parse_json_reply(payload["choices"][0]["message"]["content"])
            except urllib.error.HTTPError as error:
                last_error = RuntimeError(f"HTTP {error.code}")
                if error.code < 500 and error.code != 429:
                    break
            except Exception as error:  # 网络、超时、模型没按 JSON 回复
                last_error = error
        raise RuntimeError(f"LLM 调用失败：{last_error}")


def parse_json_reply(content) -> dict:
    """容忍 ```json 包裹、前后废话；取第一个完整 JSON 对象。"""
    if isinstance(content, list):  # 部分供应商返回分段内容
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    text = str(content or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    start = text.find("{")
    if start < 0:
        raise ValueError("模型回复中没有 JSON")
    obj, _ = json.JSONDecoder().raw_decode(text[start:])
    if not isinstance(obj, dict):
        raise ValueError("模型回复不是 JSON 对象")
    return obj


# ---------------------------------------------------------------------------
# 图片处理
# ---------------------------------------------------------------------------

def _jpeg(image: Image.Image, max_side: int) -> bytes:
    image = image.convert("RGB")
    scale = max_side / max(image.size)
    if scale < 1:
        image = image.resize((round(image.width * scale), round(image.height * scale)))
    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=88)
    return buf.getvalue()


def question_bbox(question: dict) -> tuple[float, float, float, float] | None:
    pts = [p for p in (question.get("box") or []) if p]
    for answer in question.get("answers") or []:
        pts += [p for p in (answer.get("box") or []) if p]
    if not pts:
        return None
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def crop_question(image: Image.Image, question: dict) -> bytes:
    """按题目框（并上作答框）外扩约 8% 裁图；没有坐标时退回整页。"""
    box = question_bbox(question)
    if not box:
        return _jpeg(image, CROP_MAX_SIDE)
    left, top, right, bottom = box
    pad = max(24.0, 0.08 * max(right - left, bottom - top))
    crop = image.crop((max(0, int(left - pad)), max(0, int(top - pad)),
                       min(image.width, int(right + pad)), min(image.height, int(bottom + pad))))
    return _jpeg(crop, CROP_MAX_SIDE)


# ---------------------------------------------------------------------------
# 试题复核
# ---------------------------------------------------------------------------

def cloud_verdict(answer: dict) -> bool | None:
    """云端原判：规则转待复核前的值保存在 ai_is_correct。"""
    return answer["ai_is_correct"] if "ai_is_correct" in answer else answer.get("is_correct")


def needs_llm(question: dict, profile: GradingProfile, scope: str = "flagged") -> bool:
    answers = question.get("answers") or []
    if not answers:
        return False
    if scope == "all":
        return True
    if any(a.get("needs_review") or a.get("is_correct") is None for a in answers):
        return True
    if profile.subject == "math" and profile.stage == "middle":
        qtype = str(question.get("type") or "")
        title = str(question.get("title") or "")
        return any(k in qtype for k in _MATH_REVIEW_TYPES) or any(k in title for k in _MATH_REVIEW_KEYWORDS)
    return False


_QUESTION_SYSTEM = "你是一位严谨的{grade}{subject}老师，正在复核 AI 的作业批改结果。只输出 JSON。"

_QUESTION_PROMPT = """图片是学生作业中的一道题（已裁剪），包含印刷题干和学生的手写作答。
OCR 识别的题干（可能有误，以图片为准）：
{title}

需要复核的作答（按卷面顺序编号，OCR 结果可能有误，以图片为准）：
{answers}

请严格分两步完成：
第一步：只依据题干和插图独立解题，得出每处作答的正确答案。这一步不要参考学生写了什么。
第二步：再看图中学生的手写作答，逐处判定对错。
判定要求：
- 数学：数值等价即算对（如 0.5 与 1/2）；单位、角度符号缺失按{grade}常规要求判断；看过程的题按最终结论和关键步骤判断。
- 英语：拼写、单复数、时态、大小写必须正确。
- 语文：字词必须一字不差。
- 字迹无法辨认时 verdict 填 "unclear"，不要猜。

只输出如下 JSON：
{{"solution": "第一步的简要解题过程",
  "items": [{{"answer_index": 0, "student_answer": "你读到的学生作答", "reference_answer": "正确答案",
             "verdict": "correct 或 wrong 或 unclear", "confidence": "high 或 medium 或 low",
             "reason": "一句话理由"}}]}}"""

_VERDICT_MAP = {"correct": True, "wrong": False, "incorrect": False}
_VERDICT_TEXT = {True: "对", False: "错", None: "待定"}


def _question_prompt(question: dict, profile: GradingProfile) -> tuple[str, str]:
    lines = [f"{i}. OCR 识别：「{a.get('handwriting') or '（未识别）'}」"
             for i, a in enumerate(question.get("answers") or [])]
    system = _QUESTION_SYSTEM.format(grade=profile.grade_label, subject=profile.subject_label)
    text = _QUESTION_PROMPT.format(title=question.get("title") or "（无）",
                                   answers="\n".join(lines), grade=profile.grade_label)
    return system, text


def _add_flag(answer: dict, flag: str) -> None:
    flags = answer.setdefault("review_flags", [])
    if flag not in flags:
        flags.append(flag)


def merge_question_review(question: dict, reply: dict, model: str) -> dict:
    """把模型回复合并进作答；返回 {agreed, disagreed, unclear} 计数。"""
    counts = {"agreed": 0, "disagreed": 0, "unclear": 0}
    items = reply.get("items") if isinstance(reply.get("items"), list) else []
    by_index = {}
    for pos, item in enumerate(items):
        if isinstance(item, dict):
            idx = item.get("answer_index")
            by_index[idx if isinstance(idx, int) else pos] = item
    for ai, answer in enumerate(question.get("answers") or []):
        item = by_index.get(ai)
        if item is None:
            continue
        llm = _VERDICT_MAP.get(str(item.get("verdict") or "").strip().lower())
        confidence = str(item.get("confidence") or "").strip().lower() or "medium"
        cloud = cloud_verdict(answer)
        reason = str(item.get("reason") or "").strip()
        review = {
            "model": model,
            "verdict": llm,
            "confidence": confidence,
            "student_answer": str(item.get("student_answer") or "").strip(),
            "reference_answer": str(item.get("reference_answer") or "").strip(),
            "reason": reason,
            "solution": str(reply.get("solution") or "").strip(),
        }
        if llm is None or confidence == "low":
            review["agree"] = None
            counts["unclear"] += 1
            _add_flag(answer, "LLM 复核也无法确认，请老师看原图")
            answer["needs_review"] = True
        elif cloud is not None and llm == cloud:
            review["agree"] = True
            counts["agreed"] += 1
        else:
            review["agree"] = False
            counts["disagreed"] += 1
            _add_flag(answer, f"AI 判{_VERDICT_TEXT[cloud]}，LLM 复核判{_VERDICT_TEXT[llm]}：{reason}".rstrip("："))
            answer["needs_review"] = True
            if not answer.get("reviewed"):
                answer.setdefault("ai_is_correct", answer.get("is_correct"))
                answer["is_correct"] = None
        answer["llm_review"] = review
    return counts


def mark_failed(question: dict, message: str) -> None:
    for answer in question.get("answers") or []:
        answer["llm_review"] = {"error": message}
        _add_flag(answer, "LLM 复核未完成，保留 AI 原判")


# ---------------------------------------------------------------------------
# 作文评分
# ---------------------------------------------------------------------------

# (维度, 占比) ；小学低年级写话只给等级
_ESSAY_RUBRICS = {
    ("chinese", "primary_low"): (None, (("语句通顺", 1), ("用字正确", 1), ("内容完整", 1))),
    ("chinese", "primary_high"): (30, (("内容", 10), ("结构", 8), ("语言", 9), ("书写", 3))),
    ("chinese", "middle"): (50, (("立意与内容", 20), ("结构", 10), ("语言", 15), ("书写", 5))),
    ("english", "primary_low"): (10, (("内容", 4), ("语言", 4), ("书写与格式", 2))),
    ("english", "primary_high"): (10, (("内容", 4), ("语言", 4), ("书写与格式", 2))),
    ("english", "middle"): (15, (("内容要点", 6), ("语言", 6), ("结构连贯", 2), ("书写", 1))),
}
_LEVELS = ("优", "良", "中", "待提高")


def essay_rubric(profile: GradingProfile, full_score: int | None = None) -> tuple[int | None, list[dict]]:
    stage = profile.stage
    # 语文一二年级是看图写话只评等级；三年级开始写习作，按中高年级打分
    if profile.subject == "chinese" and stage == "primary_low" and profile.grade not in {"g1", "g2"}:
        stage = "primary_high"
    base_full, dims = _ESSAY_RUBRICS.get((profile.subject, stage),
                                         _ESSAY_RUBRICS[("chinese", "middle")])
    if base_full is None:
        return None, [{"name": name, "max": None} for name, _ in dims]
    full = full_score if full_score and full_score > 0 else base_full
    weights = sum(w for _, w in dims)
    maxes = [round(full * w / weights) for _, w in dims]
    maxes[-1] += full - sum(maxes)  # 四舍五入的零头补到最后一项
    return full, [{"name": name, "max": m} for (name, _), m in zip(dims, maxes)]


_ESSAY_SYSTEM = "你是一位经验丰富的{grade}{subject}老师，正在批改学生作文。只输出 JSON。"

_ESSAY_PROMPT = """图片是一篇{grade}{subject}学生手写作文。请完整阅读后批改。

评分标准（{scale}）：
{dims}

系统已经在卷面上标出了以下问题，不要重复列出：
{known}

要求：
1. 逐项给分并写一句评语，分数不得超过该项满分；{level_rule}
2. 找出上面没有列出的错别字、病句、标点误用，origin 必须是原文中的片段。
3. 总评写 2~3 句，先肯定优点，再给 1~2 条最重要的修改建议，语气适合{grade}学生。

只输出如下 JSON：
{{"title": "作文题目", "dimensions": [{{"name": "维度名", "score": 0, "comment": "评语"}}],
  "level": "优/良/中/待提高", "comment": "总评",
  "extra_issues": [{{"type": "错别字/病句/标点", "origin": "原文", "replace": "修改为", "message": "说明"}}]}}"""


def _essay_prompt(result: dict, profile: GradingProfile, full: int | None,
                  dims: list[dict]) -> tuple[str, str]:
    known = []
    for page in result.get("pages") or []:
        for q in page.get("questions") or []:
            for a in q.get("answers") or []:
                if a.get("handwriting") and a.get("right_answer"):
                    known.append(f"- {a['handwriting']} → {a['right_answer']}")
    if full is None:
        scale = "只评等级，不打分"
        dim_text = "\n".join(f"- {d['name']}" for d in dims)
        level_rule = "score 填 null，level 从 优/良/中/待提高 中选一个。"
    else:
        scale = f"满分 {full} 分"
        dim_text = "\n".join(f"- {d['name']}：满分 {d['max']} 分" for d in dims)
        level_rule = "level 按总分比例给出。"
    system = _ESSAY_SYSTEM.format(grade=profile.grade_label, subject=profile.subject_label)
    text = _ESSAY_PROMPT.format(grade=profile.grade_label, subject=profile.subject_label,
                                scale=scale, dims=dim_text, level_rule=level_rule,
                                known="\n".join(known[:60]) or "（无）")
    return system, text


def build_essay_review(reply: dict, full: int | None, dims: list[dict], model: str) -> dict:
    """校验模型输出：分数截断到各项满分，总分由程序求和，不信任模型自报总分。"""
    by_name = {str(d.get("name")): d for d in reply.get("dimensions") or [] if isinstance(d, dict)}
    out_dims = []
    for dim in dims:
        got = by_name.get(dim["name"], {})
        score = got.get("score")
        if dim["max"] is None or not isinstance(score, (int, float)) or isinstance(score, bool):
            score = None
        else:
            score = max(0, min(dim["max"], round(float(score) * 2) / 2))
        out_dims.append({**dim, "score": score, "comment": str(got.get("comment") or "").strip()})
    total = None
    if full is not None and all(d["score"] is not None for d in out_dims):
        total = sum(d["score"] for d in out_dims)
    level = str(reply.get("level") or "").strip()
    if full is not None and total is not None:
        ratio = total / full
        level = _LEVELS[0 if ratio >= 0.85 else 1 if ratio >= 0.7 else 2 if ratio >= 0.6 else 3]
    elif level not in _LEVELS:
        level = None
    issues = []
    for item in reply.get("extra_issues") or []:
        if isinstance(item, dict) and str(item.get("origin") or "").strip():
            issues.append({k: str(item.get(k) or "").strip()
                           for k in ("type", "origin", "replace", "message")})
    return {"status": "done", "model": model, "title": str(reply.get("title") or "").strip(),
            "full_score": full, "total": total, "level": level, "dimensions": out_dims,
            "comment": str(reply.get("comment") or "").strip(), "extra_issues": issues[:30]}


# ---------------------------------------------------------------------------
# 复核器
# ---------------------------------------------------------------------------

class LLMReviewer:
    """SecondaryReviewer 实现。任何异常都吞掉并留痕，绝不让批改页面失败。"""

    def __init__(self, client, *, scope: str = "flagged"):
        self.client = client
        self.scope = scope
        self.max_workers = getattr(getattr(client, "config", None), "max_concurrency", 4)

    def review(self, result: dict, profile: GradingProfile,
               image_path: Path | None = None, *, essay_full_score: int | None = None) -> dict:
        if result.get("error") or not image_path or not Path(image_path).is_file():
            return result
        try:
            with Image.open(image_path) as source:
                image = source.copy()
        except Exception:
            return result
        if profile.engine == "essay_mark":
            result["essay_review"] = self._review_essay(result, profile, image, essay_full_score)
        else:
            result["llm_summary"] = self._review_questions(result, profile, image)
        return result

    def _review_questions(self, result: dict, profile: GradingProfile, image: Image.Image) -> dict:
        targets = [q for page in result.get("pages") or [] for q in page.get("questions") or []
                   if needs_llm(q, profile, self.scope)][:MAX_QUESTIONS_PER_PAGE]
        summary = {"model": self.client.model, "reviewed": len(targets),
                   "agreed": 0, "disagreed": 0, "unclear": 0, "failed": 0}

        def run(question: dict):
            system, text = _question_prompt(question, profile)
            return self.client.chat_json(system, text, [crop_question(image, question)])

        with ThreadPoolExecutor(max(1, self.max_workers), thread_name_prefix="LLM复核") as pool:
            futures = [(q, pool.submit(run, q)) for q in targets]
            for question, future in futures:
                try:
                    counts = merge_question_review(question, future.result(), self.client.model)
                except Exception as error:
                    summary["failed"] += 1
                    mark_failed(question, str(error)[:200])
                    continue
                for key, value in counts.items():
                    summary[key] += value
        return summary

    def _review_essay(self, result: dict, profile: GradingProfile, image: Image.Image,
                      full_score: int | None) -> dict:
        full, dims = essay_rubric(profile, full_score)
        try:
            system, text = _essay_prompt(result, profile, full, dims)
            reply = self.client.chat_json(system, text, [_jpeg(image, ESSAY_MAX_SIDE)])
            return build_essay_review(reply, full, dims, self.client.model)
        except Exception as error:
            return {"status": "failed", "model": self.client.model, "full_score": full,
                    "error": str(error)[:200]}


def reviewer_from_env() -> SecondaryReviewer:
    config = LLMConfig.from_env()
    if config is None:
        return NoopReviewer()
    return LLMReviewer(LLMClient(config), scope=config.scope)
