#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
作业批改 CLI（腾讯云 OCR · 试题批改 Agent）

用法:
    export TENCENTCLOUD_SECRET_ID=AKIDxxxxxx
    export TENCENTCLOUD_SECRET_KEY=xxxxxx
    python3 -m app.homework_marker data/一年级.jpg [更多图片...]

流程（对应腾讯云两个异步接口）:
    1. SubmitQuestionMarkAgentJob  提交图片 -> JobId（计费发生在提交后）
    2. DescribeQuestionMarkAgentJob 轮询 JobStatus: WAIT/RUN -> DONE/FAIL
    3. 归一化结果 -> reports/<名字_时间>/result.json（原始响应 raw.json）
    4. 渲染独立 HTML 报告 report.html（原图 + 坐标标记回显，双击即开，可单文件分发）

无密钥时: 打印获取指引并退出，不做 mock。
"""

import argparse
import base64
import io
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

from .grading_profiles import apply_post_rules, resolve_profile
from .rich_text import markdown_html, math_assets

REGION_DEFAULT = "ap-guangzhou"
POLL_INTERVAL = 3.0          # 轮询间隔（秒）
POLL_TIMEOUT = 300.0         # 单图最长等待（秒）
MAX_BASE64_BYTES = 10 * 1024 * 1024
RATE_LIMIT_HINT = 10         # 官方限制 10 张/分钟
SCHEMA_VERSION = 1           # 批改结果 schema_version（对外契约，见 app/schemas.py）


# ---------------------------------------------------------------------------
# 腾讯云调用（SDK 延迟导入：离线做归一化/渲染时不需要安装 SDK）
# ---------------------------------------------------------------------------

def load_dotenv(path=".env"):
    """极简 .env 加载：KEY=VALUE 每行一条，不覆盖已有环境变量。"""
    p = Path(path)
    if not p.is_file():
        return
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        k, v = k.strip(), v.strip()
        if k and k not in os.environ:
            os.environ[k] = v


def get_credentials(args):
    """从参数或环境变量取密钥；取不到返回 (None, None)。"""
    sid = args.secret_id or os.environ.get("TENCENTCLOUD_SECRET_ID")
    skey = args.secret_key or os.environ.get("TENCENTCLOUD_SECRET_KEY")
    return sid, skey


def print_credential_guide():
    print(
        "\n未检测到腾讯云密钥（TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY）。\n"
        "\n获取步骤：\n"
        "  1. 登录腾讯云控制台，打开「访问管理 -> API 密钥管理」：\n"
        "       https://console.cloud.tencent.com/capi\n"
        "  2. 点「新建密钥」，得到 SecretId 和 SecretKey（SecretKey 只显示一次，注意保存）。\n"
        "  3. 确认已开通「文字识别 OCR」服务（试题批改 Agent 属于 OCR）：\n"
        "       https://console.cloud.tencent.com/ocr\n"
        "     本接口按提交后的切题数量计费，建议先在控制台了解计价/资源包。\n"
        "  4. 在终端设置环境变量后重试：\n"
        "       export TENCENTCLOUD_SECRET_ID=你的SecretId\n"
        "       export TENCENTCLOUD_SECRET_KEY=你的SecretKey\n"
        "     （或用 --secret-id / --secret-key 参数传入）\n",
        file=sys.stderr,
    )


def build_client(args):
    from tencentcloud.common import credential  # noqa: 延迟导入
    from tencentcloud.ocr.v20181119 import ocr_client

    sid, skey = get_credentials(args)
    cred = credential.Credential(sid, skey)
    return ocr_client.OcrClient(cred, args.region or REGION_DEFAULT)


def image_to_base64(image_path: Path) -> str:
    data = Path(image_path).read_bytes()
    b64 = base64.b64encode(data).decode()
    if len(b64) > MAX_BASE64_BYTES:
        raise ValueError(f"{Path(image_path).name} 经 Base64 编码后超过 10MB 限制，请先压缩图片后重试")
    return b64


def submit_job(client, image_path: Path, args, extra_images: list[Path] | None = None):
    """提交批改任务，返回 (tencent_job_id, question_count, submit_raw_dict)。

    extra_images 非空时走多图联合批改（ImageBase64List，AssistMarkType=0）：几张图作为一个任务
    一起切题批改，用于单题跨页；坐标分别落在各自图的像素坐标系里。
    """
    from tencentcloud.ocr.v20181119 import models

    if extra_images:
        req = models.SubmitQuestionMarkAgentJobRequest()
        req.ImageBase64List = [image_to_base64(path) for path in (image_path, *extra_images)]
        raw = sdk_to_dict(client.SubmitQuestionMarkAgentJob(req))
        return raw.get("JobId", ""), int(raw.get("QuestionCount") or 0), raw
    b64 = image_to_base64(image_path)
    config = {
        "KnowledgePoints": bool(args.knowledge_points),
        "TrueAnswer": bool(args.true_answer),
        "StepCorrection": bool(args.step_correction),
    }
    if getattr(args, "use_coord_assist", False):
        config["UseCoordAssist"] = True

    req = models.SubmitQuestionMarkAgentJobRequest()
    req.ImageBase64 = b64
    req.QuestionConfigMap = json.dumps(config)
    if getattr(args, "enable_deep_think", False):
        req.EnableDeepThink = True
    if args.enable_image_crop:
        req.EnableImageCrop = True

    resp = client.SubmitQuestionMarkAgentJob(req)
    raw = sdk_to_dict(resp)
    return raw.get("JobId", ""), int(raw.get("QuestionCount") or 0), raw


def submit_essay_job(client, image_path: Path, args):
    """提交中英文作文批改任务，返回 (tencent_job_id, question_count, submit_raw_dict)。"""
    from tencentcloud.ocr.v20181119 import models

    data = image_path.read_bytes()
    b64 = base64.b64encode(data).decode()
    if len(b64) > MAX_BASE64_BYTES:
        raise ValueError(
            f"{image_path.name} 经 Base64 编码后超过 10MB 限制，请先压缩图片后重试"
        )

    req = models.SubmitMarkEssayAgentJobRequest()
    req.ImageBase64List = [b64]
    if getattr(args, "structure_and_content", True):
        req.QuestionConfigMap = json.dumps({"StructureAndContent": 1})

    resp = client.SubmitMarkEssayAgentJob(req)
    raw = sdk_to_dict(resp)
    job_ids = raw.get("JobIds") or []
    job_id = job_ids[0] if job_ids else raw.get("JobId", "")
    return job_id, (1 if job_id else 0), raw


def _poll_until_done(fetch_raw, job_id: str, quiet: bool = False, on_status=None):
    start = time.time()
    last_status = ""
    while True:
        raw = fetch_raw()
        status = raw.get("JobStatus", "")
        if status != last_status:
            if on_status:
                on_status(status)
            if not quiet:
                print(f"  状态 {status}（{time.time() - start:.1f}s）")
            last_status = status

        if status in {"FAIL", "DONE"}:
            return raw
        if time.time() - start > POLL_TIMEOUT:
            raise TimeoutError(f"任务 {job_id} 超过 {POLL_TIMEOUT:.0f}s 未完成")
        time.sleep(POLL_INTERVAL)


def poll_job(client, job_id: str, quiet: bool = False, on_status=None):
    """轮询直到 DONE/FAIL 或超时，返回 describe 响应 dict；状态变化时回调 on_status(status)。"""
    from tencentcloud.ocr.v20181119 import models

    req = models.DescribeQuestionMarkAgentJobRequest()
    req.JobId = job_id
    return _poll_until_done(
        lambda: sdk_to_dict(client.DescribeQuestionMarkAgentJob(req)),
        job_id,
        quiet=quiet,
        on_status=on_status,
    )


def poll_essay_job(client, job_id: str, quiet: bool = False, on_status=None):
    """轮询作文批改任务直到 DONE/FAIL 或超时，返回 describe 响应 dict。"""
    from tencentcloud.ocr.v20181119 import models

    req = models.DescribeMarkEssayAgentJobRequest()
    req.JobId = job_id
    return _poll_until_done(
        lambda: sdk_to_dict(client.DescribeMarkEssayAgentJob(req)),
        job_id,
        quiet=quiet,
        on_status=on_status,
    )


# ---------------------------------------------------------------------------
# SDK 对象 -> 普通 dict（通用遍历，不依赖每个字段手写）
# ---------------------------------------------------------------------------

def sdk_to_dict(o):
    if hasattr(o, "_serialize"):  # AbstractModel：实例属性带 _ 前缀，输出时剥掉
        return {k[1:]: sdk_to_dict(v)
                for k, v in vars(o).items()
                if k.startswith("_") and not k.startswith("__") and v is not None}
    if isinstance(o, list):
        return [sdk_to_dict(i) for i in o]
    if isinstance(o, dict):
        return {k: sdk_to_dict(v) for k, v in o.items()}
    return o


# ---------------------------------------------------------------------------
# 归一化：把 Describe 响应整理成前端/下游好用的标注结构
# ---------------------------------------------------------------------------

def flat8_to_points(arr):
    """[x1,y1,x2,y2,...] (8 个数) -> [(x1,y1), ...] 四个角点。"""
    if not isinstance(arr, list) or len(arr) < 8:
        return None
    pts = [(arr[i], arr[i + 1]) for i in range(0, 8, 2)]
    return pts if all(isinstance(p[0], (int, float)) for p in pts) else None


def coord_obj_to_points(coord):
    """Coord 对象 {LeftTop:{X,Y},...} -> 四角点列表（LT,RT,RB,LB 顺序）。"""
    if not isinstance(coord, dict):
        return None
    keys = ("LeftTop", "RightTop", "RightBottom", "LeftBottom")
    pts = []
    for k in keys:
        p = coord.get(k)
        if isinstance(p, dict) and "X" in p and "Y" in p:
            pts.append((p["X"], p["Y"]))
    return pts if len(pts) == 4 else None


def join_elements(elements):
    """Element 列表 -> 纯文本（拼接 Text）。"""
    if not isinstance(elements, list):
        return ""
    texts = [e.get("Text", "") for e in elements if isinstance(e, dict)]
    return " ".join(t for t in texts if t).strip()


def union_points(boxes):
    """多个四角点框取外接矩形，返回四角点。"""
    pts = [p for b in boxes if b for p in b]
    if not pts:
        return None
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    l, r, t, b = min(xs), max(xs), min(ys), max(ys)
    return [(l, t), (r, t), (r, b), (l, b)]


def build_answers(q, mark):
    """
    一个叶子题的作答列表。判定与坐标的统一出口是 QuestionInfo 树:
      Answer[].AnswerElement{IsCorrect, RightAnswer, AnswerAnalysis} + Answer[].Coord
    MarkInfos（旧字段，仅顶层题）作为无 AnswerElement 时的兜底。
    """
    answers = []
    for e in q.get("Answer") or []:
        if not isinstance(e, dict):
            continue
        ae = e.get("AnswerElement") or {}
        if ae or e.get("Text"):
            answers.append({
                "handwriting": e.get("Text", ""),
                "is_correct": ae.get("IsCorrect"),
                "right_answer": ae.get("RightAnswer", ""),
                "analysis": ae.get("AnswerAnalysis", ""),
                "box": coord_obj_to_points(e.get("Coord") or {}),
            })
    if not answers and mark and isinstance(mark.get("AnswerInfos"), list):
        for a in mark["AnswerInfos"]:
            if not isinstance(a, dict):
                continue
            answers.append({
                "handwriting": a.get("HandwriteInfo", ""),
                "is_correct": a.get("IsCorrect"),
                "right_answer": a.get("RightAnswer", ""),
                "analysis": a.get("AnswerAnalysis", ""),
                "box": flat8_to_points(a.get("HandwriteInfoPositions") or []),
            })
    return answers


def walk_blocks(blocks, marks, out, stats):
    """
    递归展开题目块。两种形态:
      - 组块（口算/分与合等）: Question[].ResultList[] 里是子题，继续下钻
      - 叶子题: 题干 + 作答，判定走 AnswerElement
    返回 (questions, stats)
    """
    for qi, q in enumerate(blocks):
        if not isinstance(q, dict):
            continue
        subs = [s for qe in (q.get("Question") or [])
                if isinstance(qe, dict)
                for s in (qe.get("ResultList") or []) if isinstance(s, dict)]
        if subs:
            walk_blocks(subs, None, out, stats)  # 子题无 MarkInfos
            continue

        mark = (marks[qi] if marks and qi < len(marks)
                and isinstance(marks[qi], dict) else None)
        answers = build_answers(q, mark)
        title = join_elements(q.get("Question")) or (mark or {}).get("MarkItemTitle", "")
        if not title and not answers:
            continue  # 纯空块跳过

        # 题号统一用顺序号（卷面印刷题号/小题号已在题干文字里，不重复解析）
        no = str(len(out) + 1)

        box = None
        coords = q.get("Coord") or []
        if coords:
            box = coord_obj_to_points(coords[0])
        if not box:  # 子题常缺整题框，用全部作答框的外接矩形兜底
            box = union_points([a["box"] for a in answers])

        out.append({
            "index": no,
            "subject": q.get("Subject", ""),
            "type": (mark or {}).get("QuestionType", "")
            or next((e.get("GroupType") for e in (q.get("Question") or [])
                     if isinstance(e, dict) and e.get("GroupType")), ""),
            "title": title,
            "options": [e.get("Text", "") for e in (q.get("Option") or []) if isinstance(e, dict)],
            "right_answer": q.get("RightAnswer", "") or (mark or {}).get("RightAnswer", ""),
            "knowledge_points": q.get("KnowledgePoints") or [],
            "analysis": join_elements(q.get("Parse")),
            "box": box,
            "answers": answers,
        })

        stats["answers"] += len(answers)
        for a in answers:
            stats[state_key(a["is_correct"])] += 1


# 判定四态：true 对 / false 错 / "partial" 半对 / null 待定（云端只有布尔，半对来自老师改判）
VERDICT_STATES = ("correct", "wrong", "partial", "unknown")
_VERDICT_TEXT = {"correct": "对", "wrong": "错", "partial": "半对", "unknown": "待定"}


def state_key(value) -> str:
    """判定值 → 统计键：correct / wrong / partial / unknown。"""
    if value is True:
        return "correct"
    if value is False:
        return "wrong"
    return "partial" if value == "partial" else "unknown"


def verdict_text(value) -> str:
    return _VERDICT_TEXT[state_key(value)]


def score_of(value) -> float:
    """一处作答的得分系数：对 1、半对 0.5、错/待定 0。"""
    return {"correct": 1.0, "partial": 0.5}.get(state_key(value), 0.0)


def new_stats() -> dict:
    return {"questions": 0, "answers": 0, "correct": 0, "wrong": 0, "partial": 0, "unknown": 0}


def _round_half(value: float):
    """分数精确到 0.5；整数就存整数，避免卷面出现 29.0/30。"""
    value = round(float(value) * 2) / 2
    return int(value) if value == int(value) else value


def recount(result: dict) -> dict:
    """按四态重新汇总 stats，并给每题/每页补分值（每空默认 1 分，半对 0.5；full_score 可改）。"""
    stats = new_stats()
    for page in result.get("pages") or []:
        questions = page.get("questions") or []
        stats["questions"] += len(questions)
        page_score = page_full = 0.0
        for question in questions:
            answers = question.get("answers") or []
            full = sum(float(a.get("full_score") or 1) for a in answers)
            score = sum(score_of(a.get("is_correct")) * float(a.get("full_score") or 1) for a in answers)
            question["score"], question["full_score"] = _round_half(score), _round_half(full)
            page_score, page_full = page_score + score, page_full + full
            for answer in answers:
                stats["answers"] += 1
                stats[state_key(answer.get("is_correct"))] += 1
        page["score"], page["full_score"] = _round_half(page_score), _round_half(page_full)
    result["stats"] = stats
    return result


def image_data_url(b64: str) -> str:
    """按文件头判断 MIME，拼 data URL（浏览器对 JPEG/PNG 自适配，这里求准确）。"""
    try:
        head = base64.b64decode(b64[:24])[:8]
    except Exception:
        head = b""
    mime = "image/png" if head.startswith(b"\x89PNG") else "image/jpeg"
    return f"data:{mime};base64,{b64}"


def _essay_position_points(positions):
    """MarkEssaySuggestions.Positions -> 首个有效四角点框（跨行取首行位置，避免框过大偏移）。"""
    if not isinstance(positions, list):
        return None
    for item in positions:
        if isinstance(item, dict):
            pts = flat8_to_points(item.get("Position") or item.get("Points") or [])
        else:
            pts = flat8_to_points(item)
        if pts:
            return pts
    return None


def normalize_essay_result(describe_raw: dict, image_files: list, *,
                           width: int = 0, height: int = 0,
                           subject_label: str = "语文") -> dict:
    """将 DescribeMarkEssayAgentJob 响应归一化为与试题批改兼容的标注结构。"""
    result = {
        # 对外契约版本（app/schemas.py）：1 = 基础字段；规则引擎发布会改成 2（追加可选字段）
        "schema_version": SCHEMA_VERSION,
        "status": describe_raw.get("JobStatus", ""),
        "error": None,
        "pages": [],
        "stats": new_stats(),
    }
    if result["status"] == "FAIL":
        result["error"] = {
            "code": describe_raw.get("ErrorCode", ""),
            "message": describe_raw.get("ErrorMessage", ""),
        }
        return result

    image_name, image_b64 = image_files[0] if image_files else ("", "")
    suggestions = describe_raw.get("SentenceSuggests") or []
    questions = []
    stats = result["stats"]

    for idx, item in enumerate(suggestions, start=1):
        if not isinstance(item, dict):
            continue
        m_type = str(item.get("Type") or "").strip()
        sub_type = str(item.get("SubType") or "").strip()
        origin = str(item.get("Origin") or "").strip()
        replace = str(item.get("Replace") or "").strip()
        message = str(item.get("Message") or "").strip()
        box = _essay_position_points(item.get("Positions"))

        label_parts = [p for p in (m_type, sub_type) if p]
        q_type = " · ".join(dict.fromkeys(label_parts)) or "作文点评"

        if "优美" in sub_type or "亮点" in sub_type or "好句" in sub_type:
            is_correct = True
        elif replace or m_type in {"词汇", "语句"}:
            is_correct = False
        else:
            is_correct = None

        answer = {
            "handwriting": origin or "（整篇点评）",
            "is_correct": is_correct,
            "right_answer": replace,
            "analysis": message,
            "box": box or [],
        }
        questions.append({
            "index": str(idx),
            "subject": subject_label,
            "type": q_type,
            "title": origin or q_type,
            "options": [],
            "right_answer": replace,
            "knowledge_points": [sub_type] if sub_type else ([m_type] if m_type else []),
            "analysis": message,
            "box": box,
            "answers": [answer],
        })
        stats["answers"] += 1
        stats[state_key(is_correct)] += 1

    stats["questions"] = len(questions)
    result["pages"].append({
        "image_name": image_name,
        "image_data_url": image_data_url(image_b64) if image_b64 else "",
        "width": width,
        "height": height,
        "angle": describe_raw.get("Angle", 0) or 0,
        "questions": questions,
    })
    return result


def normalize_result(describe_raw: dict, image_files: list) -> dict:
    """
    describe_raw  : DescribeQuestionMarkAgentJob 的响应 dict
    image_files   : [(文件名, base64 图片数据)]，与 QuestionInfo 页一一对应
    返回标注结构:
    {
      "status": "DONE", "error": null,
      "pages": [{
        "image_name": ..., "image_data_url": "data:image/jpeg;base64,...",
        "width": px, "height": px,          # 坐标基准（QuestionInfo.Width/Height）
        "questions": [{
          "index": 1, "subject": ..., "type": ..., "title": ...,
          "options": [...], "right_answer": ..., "knowledge_points": [...],
          "analysis": ..., "box": [[x,y]x4]|null,
          "answers": [{"handwriting":..., "is_correct": true/false/null,
                        "right_answer":..., "analysis":..., "box":[...]}]
        }]
      }],
      "stats": {"questions": n, "answers": n, "correct": n, "wrong": n, "unknown": n}
    }
    """
    result = {
        # 对外契约版本（app/schemas.py）：1 = 基础字段；规则引擎发布会改成 2（追加可选字段）
        "schema_version": SCHEMA_VERSION,
        "status": describe_raw.get("JobStatus", ""),
        "error": None,
        "pages": [],
        "stats": new_stats(),
    }
    if result["status"] == "FAIL":
        result["error"] = {
            "code": describe_raw.get("ErrorCode", ""),
            "message": describe_raw.get("ErrorMessage", ""),
        }
        return result

    pages_raw = describe_raw.get("QuestionInfo") or []
    marks_raw = describe_raw.get("MarkInfos") or []

    stats = result["stats"]
    for pi, page in enumerate(pages_raw):
        width = page.get("Width") or page.get("OrgWidth") or 0
        height = page.get("Height") or page.get("OrgHeight") or 0
        image_name, image_b64 = (
            image_files[pi] if pi < len(image_files) else ("", "")
        )

        questions = []
        walk_blocks(page.get("ResultList") or [], marks_raw, questions, stats)
        stats["questions"] += len(questions)
        result["pages"].append({
            "image_name": image_name,
            "image_data_url": image_data_url(image_b64) if image_b64 else "",
            "width": width,
            "height": height,
            # 多图任务里云端按页返回 PageIndex；单图任务恒为 0
            "page_index": page.get("PageIndex") if isinstance(page.get("PageIndex"), int) else pi,
            # 旋转角按页返回（顶层的 Angle 恒为 0）；坐标仍在用户上传图的像素坐标系里
            "angle": int(page.get("Angle") or describe_raw.get("Angle") or 0) % 360,
            "questions": questions,
        })

    return result


# ---------------------------------------------------------------------------
# LaTeX -> 可读文本（渲染报告用，覆盖初中数学常见符号；result.json 保留原文）
# ---------------------------------------------------------------------------

SUPERSCRIPT = {'0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵',
               '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻', '+': '⁺',
               'n': 'ⁿ', 'm': 'ᵐ'}

LATEX_SYMBOLS = {
    'times': '×', 'cdot': '·', 'div': '÷', 'ne': '≠', 'neq': '≠', 'le': '≤', 'ge': '≥',
    'pm': '±', 'approx': '≈', 'infty': '∞', 'pi': 'π', 'alpha': 'α', 'beta': 'β',
    'theta': 'θ', 'cdots': '…', 'ldots': '…', 'left': '', 'right': '', 'quad': '  ',
}
# 按完整命令名匹配：避免 \le 吃掉 \left 的前缀、\ne 吃掉 \neq
LATEX_CMD_RE = re.compile(r'\\([a-zA-Z]+)')


def _to_sup(s):
    return ''.join(SUPERSCRIPT.get(c, c) for c in s)


def _frac(num, den):
    wrap = lambda x: x if len(x) == 1 else f'({x})'
    return f'{wrap(num)}/{wrap(den)}'


def latex_to_text(s):
    if not isinstance(s, str):
        return s
    if '$' not in s and '\\' not in s:
        return s
    t = s
    t = re.sub(r'\\begin\{aligned\}|\\end\{aligned\}', '', t)
    t = t.replace('\\\\', '\n').replace('&', '')
    # 云端题干里混有字面 "\n" 转义（后接大写选项/中文），不是 LaTeX 命令
    t = re.sub(r'\\n(?![a-z])', '\n', t)
    t = re.sub(r'\\[dt]?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}',
               lambda m: _frac(m.group(1), m.group(2)), t)
    t = re.sub(r'\\sqrt\s*\{([^{}]+)\}', r'√(\1)', t)
    t = re.sub(r'\^\{([^{}]+)\}|\^(\w)', lambda m: _to_sup(m.group(1) or m.group(2)), t)
    t = LATEX_CMD_RE.sub(lambda m: LATEX_SYMBOLS.get(m.group(1), m.group(0)), t)
    t = re.sub(r'\\[,;]', ' ', t).replace('\u00a0', ' ')
    t = t.replace('$', '')
    return t


def prettify_for_display(payload):
    """保留原始公式，为报告补充经过安全解析的 Markdown HTML。"""
    for page in payload.get("pages", []):
        for q in page.get("questions", []):
            for k in ("title", "right_answer", "analysis"):
                q[k + "_html"] = markdown_html(q.get(k))
            q["options_html"] = [markdown_html(o) for o in q.get("options") or []]
            for a in q.get("answers", []):
                for k in ("handwriting", "right_answer", "analysis", "teacher_comment"):
                    a[k + "_html"] = markdown_html(a.get(k))
    return payload


# ---------------------------------------------------------------------------
# 独立 HTML 报告（单文件、无外部依赖、双击即开）
# ---------------------------------------------------------------------------

HTML_TEMPLATE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>作业批改报告</title>
<style>
  :root {
    --ok: #16a34a; --bad: #dc2626; --unknown: #9ca3af;
    --qbox: #2563eb; --bg: #f5f7fa; --card: #ffffff; --ink: #1f2937;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
         background: var(--bg); color: var(--ink); padding: 24px; }
  header { max-width: 1200px; margin: 0 auto 16px; }
  h1 { font-size: 22px; margin-bottom: 4px; }
  .meta { color: #6b7280; font-size: 13px; margin-bottom: 12px; }
  .stats { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 20px; }
  .chip { background: var(--card); border: 1px solid #e5e7eb; border-radius: 999px;
          padding: 6px 14px; font-size: 14px; }
  .chip b { font-size: 16px; }
  .chip.ok b { color: var(--ok); } .chip.bad b { color: var(--bad); }
  .chip.half b { color: #b45309; }
  .page { max-width: 1200px; margin: 0 auto 32px; }
  .page-head { display: flex; align-items: center; justify-content: space-between;
               gap: 12px; max-width: 640px; margin-bottom: 8px; }
  .page-title { font-size: 15px; color: #6b7280; min-width: 0; overflow: hidden;
                text-overflow: ellipsis; white-space: nowrap; }
  .view-toggle { display: inline-flex; flex-shrink: 0; background: #e5e7eb;
                 border-radius: 8px; padding: 3px; }
  .view-toggle button { border: 0; background: transparent; color: #4b5563;
                        font: inherit; font-size: 13px; padding: 5px 14px;
                        border-radius: 6px; cursor: pointer; }
  .view-toggle button[aria-pressed="true"] { background: #fff; color: var(--ink);
                        font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.12); }
  .view-toggle button:focus-visible { outline: 2px solid var(--qbox); outline-offset: 1px; }
  .ink-layer { transition: opacity .18s ease; }
  .img-wrap.raw .ink-layer { opacity: 0; pointer-events: none; }
  .img-wrap.raw .penmark { pointer-events: none; }
  .layout { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
  .img-wrap { position: relative; flex: 1 1 420px; max-width: 640px;
              border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;
              background: #fff; }
  .img-wrap img { display: block; width: 100%; height: auto; }
  /* 老师红笔批注：整页 SVG 叠层，multiply 叠印让墨迹透出底下的手写字 */
  .ink-layer { position: absolute; inset: 0; width: 100%; height: 100%;
               mix-blend-mode: multiply; pointer-events: none; }
  .penmark { cursor: pointer; pointer-events: visiblePainted; opacity: .9;
             filter: url(#penrough); }
  .penmark:hover { opacity: 1; }
  .penmark.flash { filter: url(#penrough) drop-shadow(0 0 6px rgba(37,99,235,.75)); }
  .q-list { flex: 1 1 320px; max-width: 520px; display: flex; flex-direction: column; gap: 10px; }
  .q-card { background: var(--card); border: 1px solid #e5e7eb; border-radius: 8px;
            padding: 12px 14px; cursor: pointer; transition: box-shadow .15s; }
  .q-card:hover { box-shadow: 0 2px 10px rgba(0,0,0,.08); }
  .q-card.flash { box-shadow: 0 0 0 3px var(--qbox); }
  .q-head { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; flex-wrap: wrap; }
  .q-no { background: var(--qbox); color: #fff; border-radius: 4px; padding: 2px 8px;
          font-size: 12px; }
  .q-type { color: #6b7280; font-size: 12px; }
  .q-title { font-size: 14px; line-height: 1.6; white-space: pre-line; }
  .kv { display: flex; gap: 8px; font-size: 13px; margin-top: 6px; flex-wrap: wrap; }
  .kv .k { color: #6b7280; flex-shrink: 0; }
  .kv .v-ok { color: var(--ok); font-weight: 600; }
  .kv .v-bad { color: var(--bad); font-weight: 600; }
  .kv .v-half { color: #b45309; font-weight: 600; }
  .err-type { display: inline-block; background: #fff7ed; color: #9a3412; border-radius: 4px;
              padding: 1px 8px; font-size: 12px; }
  .kv .v-mono { white-space: pre-line; font-size: 13px; }
  .kp { display: inline-block; background: #eef2ff; color: #4338ca; border-radius: 4px;
        padding: 1px 8px; font-size: 12px; margin: 2px 4px 0 0; }
  details { margin-top: 8px; font-size: 13px; color: #4b5563; }
  summary { cursor: pointer; color: var(--qbox); }
  .q-card > summary { display: flex; margin: 0; list-style: none; }
  .q-card > summary::before { content: "▸"; }
  .q-card[open] > summary::before { content: "▾"; }
  .q-card[open] > summary { margin-bottom: 8px; }
  .rich-text { min-width: 0; overflow-wrap: anywhere; line-height: 1.7; white-space: normal; }
  .rich-text p + p { margin-top: .5em; }
  .rich-text ul, .rich-text ol { padding-left: 1.5em; }
  .rich-text .math.block, .rich-text .katex-display { max-width: 100%; overflow-x: auto; overflow-y: hidden; }
  .q-list, .q-card { min-width: 0; }
  .toc { max-width: 1200px; margin: 0 auto 20px; display: flex; flex-wrap: wrap; gap: 8px; }
  .toc a { display: inline-flex; gap: 8px; align-items: center; background: var(--card);
           border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px 12px;
           font-size: 14px; color: var(--ink); text-decoration: none; }
  .toc a:hover { border-color: var(--qbox); }
  .toc-ok { color: var(--ok); font-size: 12px; } .toc-bad { color: var(--bad); font-size: 12px; }
  .page { scroll-margin-top: 16px; }
  .err { max-width: 1200px; margin: 0 auto; background: #fef2f2; color: var(--bad);
         border: 1px solid #fecaca; border-radius: 8px; padding: 14px 16px; }
</style>
__MATH_ASSETS__
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <!-- 墨迹质感：细噪声让笔画边缘轻微毛糙 + 墨色深浅不匀（圆珠/中性笔走纸） -->
    <filter id="penrough" x="-5%" y="-5%" width="110%" height="110%">
      <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" result="d"/>
      <feTurbulence type="fractalNoise" baseFrequency="0.35" numOctaves="1" seed="3" result="g"/>
      <feColorMatrix in="g" type="matrix"
        values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -0.9 1.15" result="ga"/>
      <feComposite in="d" in2="ga" operator="in"/>
    </filter>
  </defs>
</svg>
<header>
  <h1>作业批改报告</h1>
  <div class="meta" id="meta"></div>
  <div class="stats" id="stats"></div>
</header>
<div id="body"></div>
<script>
const DATA = __DATA__;

const $ = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

// HTML 仅来自 Python 的 Markdown 解析器（禁用原始 HTML），不直接插入识别原文。
function rich(html, cls = "") {
  const el = $("div", "rich-text " + cls);
  el.innerHTML = html || "";
  return el;
}

function pct(v, total) { return (total ? v / total * 100 : 0).toFixed(3) + "%"; }

const SVGNS = "http://www.w3.org/2000/svg";

function rectPts(points) {
  if (!points) return null;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const l = Math.min(...xs), r = Math.max(...xs);
  const t = Math.min(...ys), b = Math.max(...ys);
  return [l, t, r - l, b - t];
}

/* ---------- 手绘墨迹生成 ----------
   原理（参考真实红色中性笔批卷）：
   - 整页一张 SVG 叠层，viewBox 即原图像素，墨迹直接按原图坐标画：
     所有批注笔宽一致，圈不会被框的长宽比拉扁。
   - 笔画 = 沿贝塞尔中心线按宽度剖面挤出的填充多边形：
     起笔略钝（落笔小墨团）、行笔有轻微压力波动、收笔甩尾变细。
   - 每个批注用坐标做种子，形状/角度/大小各自抖动，没有两个一模一样的勾。 */
function prng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const jit = (rnd, amp) => (rnd() - 0.5) * 2 * amp;
function cubicPt(c, t) {
  const u = 1 - t;
  return [u*u*u*c[0][0] + 3*u*u*t*c[1][0] + 3*u*t*t*c[2][0] + t*t*t*c[3][0],
          u*u*u*c[0][1] + 3*u*u*t*c[1][1] + 3*u*t*t*c[2][1] + t*t*t*c[3][1]];
}
function cubicTan(c, t) {
  const u = 1 - t;
  return [3*u*u*(c[1][0]-c[0][0]) + 6*u*t*(c[2][0]-c[1][0]) + 3*t*t*(c[3][0]-c[2][0]),
          3*u*u*(c[1][1]-c[0][1]) + 6*u*t*(c[2][1]-c[1][1]) + 3*t*t*(c[3][1]-c[2][1])];
}
/* 宽度剖面：head=起笔加粗段占比，tail=收笔变细段占比（0 表示不收尖） */
function penWidth(t, w, head, tail, ph) {
  let k = 1 + 0.12 * Math.sin(t * 9 + ph);                       // 手腕压力波动
  if (t < head) k *= 1.25 - 0.25 * (t / head);                   // 落笔略钝
  if (tail > 0 && t > 1 - tail) k *= 0.18 + 0.82 * Math.pow((1 - t) / tail, 0.7);
  return w * k * 0.5;
}
function strokeD(cubics, w, head, tail, ph) {
  const n = cubics.length, steps = 24, total = n * steps;
  const L = [], R = [];
  for (let i = 0; i <= total; i++) {
    const tt = i / total, sf = tt * n, seg = Math.min(n - 1, Math.floor(sf));
    const lt = Math.min(sf - seg, 1);
    const p = cubicPt(cubics[seg], lt), d = cubicTan(cubics[seg], lt);
    const len = Math.hypot(d[0], d[1]) || 1;
    const hw = penWidth(tt, w, head, tail, ph);
    L.push((p[0] - d[1] / len * hw).toFixed(1) + "," + (p[1] + d[0] / len * hw).toFixed(1));
    R.push((p[0] + d[1] / len * hw).toFixed(1) + "," + (p[1] - d[0] / len * hw).toFixed(1));
  }
  return "M" + L.join("L") + "L" + R.reverse().join("L") + "Z";
}
function rotatePts(cubics, cx, cy, deg) {
  const a = deg * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  return cubics.map(c => c.map(([x, y]) =>
    [cx + (x - cx) * ca - (y - cy) * sa, cy + (x - cx) * sa + (y - cy) * ca]));
}

/* 对勾：一笔连写——短下撇到底点，不抬笔转向长上挑，尾部甩出变细。
   (vx,vy) 为底点，s 为对勾高度 */
function checkStroke(rnd, vx, vy, s, pen) {
  const ax = vx - s * (0.4 + jit(rnd, 0.06)), ay = vy - s * (0.5 + jit(rnd, 0.08));
  const ex = vx + s * (0.7 + jit(rnd, 0.1)),   ey = vy - s * (0.95 + jit(rnd, 0.08));
  const down = [[ax, ay], [ax + (vx - ax) * 0.35, ay + (vy - ay) * 0.45],
                [vx - s * 0.06, vy - s * 0.04], [vx, vy]];
  const bow = 0.12 + jit(rnd, 0.06);                               // 上挑略向左上鼓
  const up = [[vx, vy], [vx + (ex - vx) * 0.25 - s * bow * 0.3, vy - s * 0.18],
              [vx + (ex - vx) * 0.6 - s * bow, vy + (ey - vy) * 0.62],
              [ex, ey]];
  const c = rotatePts([down, up], vx, vy, jit(rnd, 7));
  return [strokeD(c, pen, 0.06, 0.38, rnd() * 6)];
}

/* 叉：两笔，第一笔左上→右下，第二笔右上→左下，第二笔更快更飘 */
function crossStrokes(rnd, cx, cy, s, pen) {
  const h = s / 2;
  const line = (x0, y0, x1, y1, b) => {
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, nx = -(y1 - y0) * b, ny = (x1 - x0) * b;
    return [[x0, y0], [x0 + (mx - x0) * 0.7 + nx, y0 + (my - y0) * 0.7 + ny],
            [x1 + (mx - x1) * 0.7 + nx, y1 + (my - y1) * 0.7 + ny], [x1, y1]];
  };
  const a = line(cx - h + jit(rnd, h * .12), cy - h + jit(rnd, h * .12),
                 cx + h * 0.9 + jit(rnd, h * .1), cy + h * 0.95 + jit(rnd, h * .1), jit(rnd, .06));
  const b = line(cx + h * 0.95 + jit(rnd, h * .12), cy - h * 0.9 + jit(rnd, h * .12),
                 cx - h * 0.85 + jit(rnd, h * .1), cy + h + jit(rnd, h * .1), jit(rnd, .08));
  const rot = jit(rnd, 6);
  return [strokeD(rotatePts([a], cx, cy, rot), pen, 0.08, 0.3, rnd() * 6),
          strokeD(rotatePts([b], cx, cy, rot), pen * 0.95, 0.05, 0.4, rnd() * 6)];
}

/* 手绘圈：从右上方起笔逆时针绕一圈多一点（真实画圈首尾会出头），半径缓慢漂移 */
function circleStroke(rnd, cx, cy, rx, ry, pen) {
  const N = 12, sweep = -Math.PI * 2 * (1.1 + rnd() * 0.08);
  const a0 = -Math.PI * (0.2 + rnd() * 0.25), ph = rnd() * 6.28, drift = 0.08 + rnd() * 0.06;
  const pt = (t) => {
    const ang = a0 + t * sweep;
    const k = 1 + 0.05 * Math.sin(t * 7 + ph) + drift * (t - 0.5);   // 收尾圈略大/小，不闭合重叠
    return [cx + Math.cos(ang) * rx * k, cy + Math.sin(ang) * ry * k];
  };
  // 采样点转 Catmull-Rom → 三次贝塞尔，交给 strokeD 统一出笔触
  const P = Array.from({ length: N + 1 }, (_, i) => pt(i / N));
  const cubics = [];
  for (let i = 0; i < N; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(N, i + 2)];
    cubics.push([p1, [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
                 [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6], p2]);
  }
  return [strokeD(cubics, pen * 0.9, 0.04, 0.12, rnd() * 6)];
}

function inkLayer(imgWrap, page) {
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("class", "ink-layer");
  svg.setAttribute("viewBox", "0 0 " + page.width + " " + page.height);
  svg.setAttribute("preserveAspectRatio", "none");
  imgWrap.append(svg);
  return svg;
}

function placeInk(layer, dList, fill, qid, wire, aid = null, offset = null) {
  const g = document.createElementNS(SVGNS, "g");
  g.setAttribute("class", "penmark");
  g.dataset.q = qid;
  if (aid !== null) g.dataset.answer = aid;
  // 老师在卷面上拖动过勾叉：导出时沿用同样的偏移
  if (offset && (offset[0] || offset[1])) g.setAttribute("transform", "translate(" + offset[0] + " " + offset[1] + ")");
  dList.forEach(d => {
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", fill);
    g.append(p);
  });
  wire(g);
  layer.append(g);
}

/* ---- 批注避让：卷面上所有题目框、作答框都是「手写内容」，红笔只落在空白处 ----
   page.obstacles = [[x, y, w, h], ...]（由 Python 预先算好：全部题目框与作答框）。
   候选位置按「离答案多近」排序，第一个与任何障碍物不相交的胜出；全都撞上时退回默认位置。 */
function overlaps(box, obstacles, pad = 0) {
  const [x, y, w, h] = box;
  return obstacles.some(o => x < o[0] + o[2] + pad && x + w + pad > o[0] && y < o[1] + o[3] + pad && y + h + pad > o[1]);
}
function insidePage(box, W, H) {
  return box[0] >= 0 && box[1] >= 0 && box[0] + box[2] <= W && box[1] + box[3] <= H;
}
/* 对勾：以 (vx,vy) 为底点、高 s；候选落点依次为答案右下角内、右侧、右上方、下方、左上方。
   对勾本来就压在答案上，所以只避让其它题/作答框（ownBox 排除）。 */
function placeCheck(rnd, r, s, W, H, obstacles) {
  const [x, y, w, h] = r;
  const candidates = [
    [x + w * 0.62, y + h * 0.92],
    [x + w + s * 0.75, y + h * 0.9],
    [x + w + s * 0.2, y - s * 0.35],
    [x + w * 0.62, y + h + s * 0.95],
    [x - s * 0.1, y - s * 0.4],
  ];
  for (const [vx, vy] of candidates) {
    const box = [vx - s * 0.5, vy - s * 1.05, s * 1.3, s * 1.1];
    if (insidePage(box, W, H) && !overlaps(box, obstacles, s * 0.08)) return [vx, vy];
  }
  return candidates[0];
}
/* 叉 / 问号：中心点候选，优先答案右侧同行空白 */
function placeGlyph(rnd, r, s, W, H, obstacles) {
  const [x, y, w, h] = r;
  const cy = y + h / 2;
  const candidates = [
    [x + w + s * 0.75, cy], [x + w + s * 0.75, y - s * 0.55], [x + w + s * 0.75, y + h + s * 0.55],
    [x - s * 0.75, cy], [x + w / 2, y - s * 0.65], [x + w / 2, y + h + s * 0.65],
  ];
  for (const [cx, cyy] of candidates) {
    const box = [cx - s * 0.6, cyy - s * 0.6, s * 1.2, s * 1.2];
    if (insidePage(box, W, H) && !overlaps(box, obstacles, s * 0.1)) return [cx, cyy];
  }
  return candidates[0];
}

/* 卷面红笔批注（参考真实老师批卷）：正确=对勾落在答案旁的空白；错误=细圈圈住错处+空白处小叉；
   半对=对勾+一短撇；未判定=灰圈。圈只画在作答框外沿，不压手写字。 */
function addPenMarks(layer, a, page, card, qid, aid = null) {
  const r = rectPts(a.box);
  if (!r || !page.width || !page.height) return;
  // 老师隐藏的标记不导出；拖动过的按保存的偏移摆放
  const mark = a.mark || {};
  if (mark.hidden) return;
  const offset = (mark.dx || mark.dy) ? [mark.dx, mark.dy] : null;
  const W = page.width, H = page.height;
  const wire = (el) => el.addEventListener("click", () => {
    document.querySelectorAll(".q-card.flash").forEach(x => x.classList.remove("flash"));
    card.classList.add("flash");
    card.open = true;
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
  // 同一作答点每次生成一致的手绘抖动（伪随机种子取自坐标）
  const rnd = prng(Math.round(r[0] * 17 + r[1] * 7 + 3));
  const pen = W * (0.0042 + rnd() * 0.0008);                      // 中性笔约 0.5mm
  const fill = "hsl(" + (354 + rnd() * 8).toFixed(0) + ", " + (78 + rnd() * 10).toFixed(0)
             + "%, " + (40 + rnd() * 6).toFixed(0) + "%)";
  const [x, y, w, h] = r;
  const obstacles = page.obstacles || [];
  const state = stateOf(a);

  if (state === "correct" || state === "partial") {
    const s = Math.min(Math.max(h * (1.15 + rnd() * 0.25), W * 0.03), W * 0.075);
    // 对勾默认画在答案上；只有当答案框很小（口算填空）且右侧有空白时才挪出去，避免压住数字
    const others = obstacles.filter(o => !(o[0] === r[0] && o[1] === r[1] && o[2] === r[2] && o[3] === r[3]));
    const tight = w < s * 1.6 || h < s * 0.9;
    const [vx, vy] = tight ? placeCheck(rnd, r, s, W, H, others)
                           : [x + w * (0.55 + rnd() * 0.25), y + h * (0.8 + rnd() * 0.15)];
    let d = checkStroke(rnd, vx, vy, s, pen);
    if (state === "partial") {
      const [cx, cyy] = placeGlyph(rnd, r, s * 0.45, W, H, others);
      d = d.concat(crossStrokes(rnd, cx, cyy, s * 0.35, pen * 0.9));
    }
    placeInk(layer, d, fill, qid, wire, aid, offset);
    return;
  }
  const pad = Math.max(h * 0.18, W * 0.008);
  const rx = w / 2 + pad + jit(rnd, pad * 0.3), ry = h / 2 + pad + jit(rnd, pad * 0.3);
  const cx = x + w / 2 + jit(rnd, pad * 0.3), cy = y + h / 2 + jit(rnd, pad * 0.3);
  if (state === "wrong") {
    const s = Math.min(Math.max(h * 0.6, W * 0.022), W * 0.045);
    const others = obstacles.filter(o => !(o[0] === r[0] && o[1] === r[1] && o[2] === r[2] && o[3] === r[3]));
    const [mx, my] = placeGlyph(rnd, r, s, W, H, others);
    placeInk(layer, circleStroke(rnd, cx, cy, rx, ry, pen)
               .concat(crossStrokes(rnd, mx, my, s, pen)), fill, qid, wire, aid, offset);
  } else {
    placeInk(layer, circleStroke(rnd, cx, cy, rx, ry, pen), "#8a8f98", qid, wire, aid, offset);
  }
}

/* 老师自由笔迹：原图坐标不随界面缩放改变，报告与PNG导出共用。 */
function renderTeacherAnnotations(layer, page) {
  (page.teacher_annotations || []).forEach(a => {
    const group = document.createElementNS(SVGNS, "g");
    group.setAttribute("class", "teacher-annotation");
    group.dataset.annotationId = a.id;
    if (a.type === "path") {
      const path = document.createElementNS(SVGNS, "path");
      path.setAttribute("d", a.d);
      path.setAttribute("fill", a.fill || "none");
      path.setAttribute("stroke", a.stroke || "none");
      path.setAttribute("stroke-width", a.stroke_width || 0);
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      group.append(path);
    } else if (a.type === "text") {
      const text = document.createElementNS(SVGNS, "text");
      text.setAttribute("x", a.x);
      text.setAttribute("y", a.y);
      text.setAttribute("fill", a.color);
      text.setAttribute("font-size", a.font_size);
      text.setAttribute("font-family", '"Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif');
      a.text.split(String.fromCharCode(10)).forEach((line, i) => {
        const span = document.createElementNS(SVGNS, "tspan");
        span.setAttribute("x", a.x);
        span.setAttribute("dy", i ? a.font_size * 1.3 : 0);
        span.textContent = line;
        text.append(span);
      });
      group.append(text);
    }
    layer.append(group);
  });
}

/* 原图 / 批改后 切换：只隐藏墨迹叠层，原图始终在底下，切换不重排 */
function viewToggle(imgWrap) {
  const seg = $("div", "view-toggle");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "卷面视图");
  const btns = { marked: $("button", null, "批改后"), raw: $("button", null, "原图") };
  imgWrap.setView = (v) => {
    imgWrap.classList.toggle("raw", v === "raw");
    for (const k in btns) btns[k].setAttribute("aria-pressed", String(k === v));
  };
  for (const k in btns) {
    btns[k].type = "button";
    btns[k].addEventListener("click", () => imgWrap.setView(k));
    seg.append(btns[k]);
  }
  imgWrap.setView("marked");
  return seg;
}

/* 判定四态：true 对 / false 错 / "partial" 半对 / 其它 待定 */
const stateOf = (a) => a.is_correct === true ? "correct" : a.is_correct === false ? "wrong"
                  : a.is_correct === "partial" ? "partial" : "unknown";
const STATE_MARK = { correct: "✓", wrong: "✗", partial: "◒", unknown: "?" };
const scoreOf = (s) => s === "correct" ? 1 : s === "partial" ? 0.5 : 0;
const fmtScore = (v) => Number.isInteger(v) ? String(v) : v.toFixed(1);

/* 单页小计（合并报告里每张卷面各自显示）：四态计数 + 得分 */
function pageTally(page) {
  if (!page.questions) return null;
  const all = page.questions.flatMap(q => q.answers);
  const t = { correct: 0, wrong: 0, partial: 0, unknown: 0, score: 0, full: 0 };
  all.forEach(a => {
    const st = stateOf(a), full = Number(a.full_score) || 1;
    t[st] += 1; t.full += full; t.score += scoreOf(st) * full;
  });
  return t;
}

function render() {
  document.getElementById("meta").textContent = DATA.meta_text || "";
  const statsEl = document.getElementById("stats");
  const s = DATA.stats;
  const items = [
    ["题目", s.questions], ["作答", s.answers],
    ["正确", s.correct, "ok"], ["错误", s.wrong, "bad"],
    ["半对", s.partial || 0, "half"], ["未判定", s.unknown],
  ];
  for (const [name, val, cls] of items) {
    const chip = $("div", "chip" + (cls ? " " + cls : ""));
    chip.append(document.createTextNode(name + " "), $("b", null, String(val)));
    statsEl.append(chip);
  }
  const judged = s.correct + s.wrong + (s.partial || 0);
  if (judged > 0) {
    const chip = $("div", "chip");
    const rate = Math.round((s.correct + (s.partial || 0) * 0.5) / judged * 100);
    chip.append(document.createTextNode("已判定作答正确率 "), $("b", null, rate + "%"));
    statsEl.append(chip);
  }

  const body = document.getElementById("body");
  if (DATA.error) {
    const err = $("div", "err");
    err.textContent = "任务失败：" + (DATA.error.code || "") + " " + (DATA.error.message || "");
    body.append(err);
    return;
  }

  // 多张合并：顶部目录，点击跳到对应卷面
  if (DATA.pages.length > 1) {
    const nav = $("nav", "toc");
    DATA.pages.forEach((page, pi) => {
      const link = $("a", null, (pi + 1) + ". " + page.image_name);
      link.href = "#page-" + (pi + 1);
      const t = pageTally(page);
      if (t) link.append($("span", t.wrong ? "toc-bad" : "toc-ok",
                           t.wrong ? "✗" + t.wrong + (t.partial ? " ◒" + t.partial : "")
                             : t.unknown ? "待判定 " + t.unknown
                             : t.partial ? "半对 " + t.partial : t.correct ? "全对" : "无作答"));
      if (page.error) link.append($("span", "toc-bad", "失败"));
      nav.append(link);
    });
    body.append(nav);
  }

  DATA.pages.forEach((page, pi) => {
    const wrap = $("div", "page");
    wrap.id = "page-" + (pi + 1);
    if (page.error) {
      wrap.append($("div", "page-title", page.image_name));
      wrap.append($("div", "err", "任务失败：" + (page.error.code || "") + " "
                                  + (page.error.message || "")));
      body.append(wrap);
      return;
    }
    const layout = $("div", "layout");
    const imgWrap = $("div", "img-wrap");
    const img = new Image();
    img.src = page.image_data_url;
    img.alt = page.image_name;
    imgWrap.append(img);
    const layer = inkLayer(imgWrap, page);
    // 普通作业出现半对时，首页右上角写「得分/总分」，与作文分同一位置、同一种红笔字
    const ownTally = pageTally(page);
    if (pi === 0 && !DATA.essay_score_text && DATA.stats && DATA.stats.partial && ownTally && ownTally.full) {
      const score = document.createElementNS(SVGNS, "text");
      score.setAttribute("class", "penmark essay-score");
      score.setAttribute("x", page.width * 0.97);
      score.setAttribute("y", page.height * 0.015 + page.width * 0.045);
      score.setAttribute("text-anchor", "end");
      score.setAttribute("fill", "#d92d20");
      score.setAttribute("font-size", Math.round(page.width * 0.045));
      score.setAttribute("font-weight", "bold");
      score.setAttribute("font-family", '"Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif');
      const totalScore = DATA.pages.reduce((n, p) => n + (pageTally(p)?.score || 0), 0);
      const totalFull = DATA.pages.reduce((n, p) => n + (pageTally(p)?.full || 0), 0);
      const half = (v) => Math.round(v * 2) / 2;
      score.textContent = fmtScore(half(totalScore)) + "/" + fmtScore(half(totalFull));
      layer.append(score);
    }
    // 作文分写在首页右上角（老师确认的分数优先），随红笔图层一起导出
    if (pi === 0 && DATA.essay_score_text) {
      const score = document.createElementNS(SVGNS, "text");
      score.setAttribute("class", "penmark essay-score");
      score.setAttribute("x", page.width * 0.97);
      score.setAttribute("y", page.height * 0.015 + page.width * 0.045);
      score.setAttribute("text-anchor", "end");
      score.setAttribute("fill", "#d92d20");
      score.setAttribute("font-size", Math.round(page.width * 0.045));
      score.setAttribute("font-weight", "bold");
      score.setAttribute("font-family", '"Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif');
      score.textContent = DATA.essay_score_text;
      layer.append(score);
    }

    const head = $("div", "page-head");
    const tally = pageTally(page);
    head.append($("div", "page-title",
      (DATA.pages.length > 1 ? (pi + 1) + ". " : "") + page.image_name
      + (DATA.pages.length > 1 && tally ? " · ✓" + tally.correct + " ✗" + tally.wrong
          + (tally.partial ? " ◒" + tally.partial : "") : "")));
    head.append(viewToggle(imgWrap));
    wrap.append(head);

    const list = $("div", "q-list");
    page.questions.forEach((q, qi) => {
      const card = $("details", "q-card");
      card.addEventListener("toggle", () => {
        if (!card.open) return;
        imgWrap.setView("marked");
        document.querySelectorAll(".penmark.flash").forEach(x => x.classList.remove("flash"));
        const marks = imgWrap.querySelectorAll('[data-q="' + pi + "-" + qi + '"]');
        marks.forEach(x => x.classList.add("flash"));
        if (marks.length) marks[0].scrollIntoView({ behavior: "smooth", block: "center" });
      });

      const head = $("summary", "q-head");
      head.append($("span", "q-no", "第" + q.index + "题"));
      head.append($("span", "q-type", q.answers.length + " 个作答"));
      const states = q.answers.map(stateOf);
      const count = (k) => states.filter(st => st === k).length;
      const partial = count("partial"), unknown = count("unknown");
      head.append($("span", "q-type", "✓" + count("correct") + " ✗" + count("wrong")
        + (partial ? " ◒" + partial : "") + (unknown ? " 待判定" + unknown : "")));
      if (q.full_score) head.append($("span", "q-type", fmtScore(q.score) + "/" + fmtScore(q.full_score) + " 分"));
      if (q.type) head.append($("span", "q-type", q.type));
      if (q.subject) head.append($("span", "q-type", q.subject));
      card.append(head);

      if (q.title) card.append(rich(q.title_html, "q-title"));
      if (q.options && q.options.length)
        q.options_html.forEach(option => card.append(rich(option, "q-title")));

      q.answers.forEach((a) => {
        const kv = $("div", "kv");
        kv.append($("span", "k", "作答："));
        const st = stateOf(a);
        const kind = st === "correct" ? "v-ok" : st === "wrong" ? "v-bad" : st === "partial" ? "v-half" : "";
        const verdict = " " + STATE_MARK[st];
        kv.append(rich(a.handwriting ? a.handwriting_html : "（未识别）", kind));
        kv.append($("span", kind, verdict));
        if (a.error_type) kv.append($("span", "err-type", "错因：" + (a.error_type_label || a.error_type)));
        card.append(kv);
        if (a.right_answer || q.right_answer) {
          const kv2 = $("div", "kv");
          kv2.append($("span", "k", "正确答案："));
          kv2.append(rich(a.right_answer ? a.right_answer_html : q.right_answer_html));
          card.append(kv2);
        }
        if (a.reviewed) {
          const review = $("div", "kv");
          review.append($("span", "k", "老师已复核"));
          if (a.teacher_comment) review.append(rich(a.teacher_comment_html));
          card.append(review);
        }
        if (a.analysis || q.analysis) {
          const analysis = $("div", "kv");
          analysis.append($("span", "k", "解析："));
          analysis.append(rich(a.analysis ? a.analysis_html : q.analysis_html));
          card.append(analysis);
        }
      });

      if (q.knowledge_points && q.knowledge_points.length) {
        const kpWrap = $("div", "kv");
        kpWrap.append($("span", "k", "知识点："));
        const span = $("span");
        q.knowledge_points.forEach(kp => span.append($("span", "kp", kp)));
        kpWrap.append(span);
        card.append(kpWrap);
      }

      list.append(card);

      // 卷面标记：只打红笔批注（无虚线框等 UI 元素）
      q.answers.forEach((a, ai) => addPenMarks(layer, a, page, card, pi + "-" + qi,
                                             pi + "-" + qi + "-" + ai));
    });
    renderTeacherAnnotations(layer, page);

    layout.append(imgWrap, list);
    wrap.append(layout);
    body.append(wrap);
  });
}
render();
document.querySelectorAll(".math-source").forEach(source => {
  katex.render(source.textContent, source, {
    displayMode: source.dataset.display === "true", throwOnError: false, trust: false
  });
});
</script>
</body>
</html>
"""


def merge_results(named_results: list) -> dict:
    """[(图片名, result)] -> 一份多页 result：pages 依次拼接、stats 加总；
    单张失败不丢，作为带 error 的页保留在原位置。"""
    merged = {"status": "DONE", "error": None, "pages": [], "stats": new_stats()}
    for name, r in named_results:
        if r.get("error"):
            merged["pages"].append({"image_name": name, "error": r["error"]})
            continue
        merged["pages"].extend(r["pages"])
        for k in merged["stats"]:
            merged["stats"][k] += (r.get("stats") or {}).get(k, 0)
    return merged


def write_combined(named_results: list, out_root: Path, label: str) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir = out_root / f"combined_{stamp}"
    out_dir.mkdir(parents=True, exist_ok=True)
    merged = merge_results(named_results)
    (out_dir / "result.json").write_text(
        json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    meta = f"{len(named_results)} 张合并 · {stamp} · {label}"
    (out_dir / "report.html").write_text(render_report_html(merged, meta), encoding="utf-8")
    s = merged["stats"]
    print(f"\n[合并] {len(named_results)} 张：题目 {s['questions']}，作答 {s['answers']}"
          f"（✓ {s['correct']} / ✗ {s['wrong']} / 未判定 {s['unknown']}）")
    print(f"  报告: {out_dir / 'report.html'}")
    return out_dir


def rotate_point(x, y, angle, width, height):
    """把上传图坐标系里的点换到转正后的坐标系（逆时针旋转 angle 度，90 的倍数）。"""
    if angle == 90:
        return y, width - x
    if angle == 180:
        return width - x, height - y
    if angle == 270:
        return height - y, x
    return x, y


def _rotate_box(box, angle, width, height):
    if not isinstance(box, list):
        return box
    rotated = []
    for point in box:
        if isinstance(point, (list, tuple)) and len(point) >= 2:
            rotated.append(list(rotate_point(float(point[0]), float(point[1]), angle, width, height)))
        else:
            rotated.append(point)
    return rotated


def apply_orientation(result: dict, image_bytes: bytes):
    """云端报了 90° 倍数的 Angle 时，把页面转正并把坐标换到转正后的坐标系。

    坐标本身是相对上传图给出的，和转正无关；这里转正是为了让老师看到的卷面是正向的，
    转正后 Width/Height 与坐标一一对应，导出和截图都用同一套。返回转正后的 PNG 字节或 None。
    """
    pages = (result or {}).get("pages") or []
    if len(pages) != 1:
        return None
    page = pages[0]
    angle = int(page.get("angle") or 0) % 360
    if angle not in {90, 180, 270}:
        return None
    from PIL import Image

    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            image = image.convert("RGB")
            width, height = image.size
            upright = image.rotate(angle, expand=True, fillcolor=(255, 255, 255))
    except Exception:
        return None
    new_width, new_height = upright.size
    output = io.BytesIO()
    upright.save(output, format="PNG")
    page["source_angle"] = angle
    page["angle"] = 0
    page["width"], page["height"] = new_width, new_height
    page["image_data_url"] = "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()
    for question in page.get("questions") or []:
        if question.get("box") is not None:
            question["box"] = _rotate_box(question["box"], angle, width, height)
        for answer in question.get("answers") or []:
            if answer.get("box") is not None:
                answer["box"] = _rotate_box(answer["box"], angle, width, height)
    return output.getvalue()


def essay_score_text(result: dict) -> str | None:
    """卷面右上角的作文分数：老师确认的优先，其次 AI 建议；都没有则不写。"""
    for key in ("essay_review_teacher", "essay_review"):
        review = (result or {}).get(key)
        if not isinstance(review, dict) or review.get("status") != "done":
            continue
        if review.get("total") is not None and review.get("full_score") is not None:
            return f"{review['total']}/{review['full_score']}"
        level = str(review.get("level") or "").strip()
        if level:
            return level
    return None


def _rect_of(points) -> tuple[float, float, float, float] | None:
    """四点框 → (x, y, w, h)。"""
    if not isinstance(points, (list, tuple)) or len(points) < 3:
        return None
    try:
        xs = [float(p[0]) for p in points]
        ys = [float(p[1]) for p in points]
    except (TypeError, ValueError, IndexError):
        return None
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    return (x0, y0, x1 - x0, y1 - y0) if x1 - x0 >= 1 and y1 - y0 >= 1 else None


def ink_obstacles(page: dict) -> list[list[float]]:
    """卷面上不能被红笔压住的区域：题目框与作答框（外扩一点），供批注落点避让。"""
    obstacles, seen = [], set()
    for question in page.get("questions") or []:
        for box in [question.get("box")] + [a.get("box") for a in question.get("answers") or []]:
            rect = _rect_of(box)
            if not rect:
                continue
            pad = max(rect[2], rect[3]) * 0.04
            x, y = round(rect[0] - pad), round(rect[1] - pad)
            w, h = round(rect[2] + 2 * pad), round(rect[3] + 2 * pad)
            if (x, y, w, h) not in seen:
                seen.add((x, y, w, h))
                obstacles.append([x, y, w, h])
    return obstacles


def render_report_html(result: dict, meta_text: str) -> str:
    payload = prettify_for_display(json.loads(json.dumps(result)))
    for page in payload.get("pages") or []:
        page["obstacles"] = ink_obstacles(page)
    payload["meta_text"] = meta_text
    payload["essay_score_text"] = essay_score_text(result)
    # 文件名和识别文本也可能包含 </script>；避免提前结束报告的数据脚本。
    data = json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c").replace(
        ">", "\\u003e").replace("&", "\\u0026")
    return HTML_TEMPLATE.replace("__MATH_ASSETS__", math_assets()).replace("__DATA__", data)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def process_image(client, image_path: Path, args, out_root: Path):
    print(f"\n[批改] {image_path.name}")
    b64 = base64.b64encode(image_path.read_bytes()).decode()

    profile = None
    if getattr(args, "subject", "") or getattr(args, "grade", "") or getattr(args, "task_type", "general") != "general":
        step_override = True if getattr(args, "step_correction", False) else None
        profile = resolve_profile(args.subject, args.grade, args.task_type, step_correction=step_override)
        args = argparse.Namespace(
            **{
                **vars(args),
                "step_correction": profile.step_correction,
                "enable_deep_think": profile.enable_deep_think,
                "use_coord_assist": profile.use_coord_assist,
                "knowledge_points": profile.knowledge_points if args.knowledge_points else False,
                "true_answer": profile.true_answer if args.true_answer else False,
                "structure_and_content": profile.structure_and_content,
            }
        )
        print(f"  策略：{profile.summary}")

    is_essay = bool(profile and profile.engine == "essay_mark")
    if is_essay:
        job_id, question_count, submit_raw = submit_essay_job(client, image_path, args)
    else:
        job_id, question_count, submit_raw = submit_job(client, image_path, args)
    print(f"  提交成功 JobId={job_id}（切题数：{question_count}，计费以此为准）")

    describe_raw = poll_essay_job(client, job_id) if is_essay else poll_job(client, job_id)
    if describe_raw.get("JobStatus") == "FAIL":
        code = describe_raw.get("ErrorCode", "")
        msg = describe_raw.get("ErrorMessage", "")
        print(f"  任务失败：{code} {msg}", file=sys.stderr)
        result = normalize_essay_result(describe_raw, []) if is_essay else normalize_result(describe_raw, [])
    else:
        image_files = [(image_path.name, b64)]
        if is_essay:
            from PIL import Image
            with Image.open(image_path) as img:
                w, h = img.size
            result = normalize_essay_result(
                describe_raw, image_files, width=w, height=h,
                subject_label=profile.subject_label if profile else "语文",
            )
        else:
            result = normalize_result(describe_raw, image_files)
        if profile is not None:
            apply_post_rules(result, profile)
            # 重新汇总统计，确保本地规则转待复核后的计数一致
            recount(result)

    # 歪拍/横拍：按云端 Angle 转正页面与坐标，另存 upright.png（原图不动）
    upright = apply_orientation(result, image_path.read_bytes())
    if upright:
        print(f"  检测到旋转 {result['pages'][0].get('source_angle')}°，已转正并换算坐标")

    # 输出目录 reports/<stem>_<时间>/
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir = out_root / f"{image_path.stem}_{stamp}"
    out_dir.mkdir(parents=True, exist_ok=True)
    if upright:
        (out_dir / "upright.png").write_bytes(upright)
    (out_dir / "result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "raw_describe.json").write_text(
        json.dumps(describe_raw, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "raw_submit.json").write_text(
        json.dumps(submit_raw, ensure_ascii=False, indent=2), encoding="utf-8")

    meta = (f"{image_path.name} · {stamp} · 腾讯云试题批改Agent"
            + ("（演示数据）" if args.dry_run else ""))
    html = render_report_html(result, meta)
    (out_dir / "report.html").write_text(html, encoding="utf-8")

    # 控制台摘要
    s = result["stats"]
    print(f"  完成：题目 {s['questions']}，作答 {s['answers']}"
          f"（✓ {s['correct']} / ✗ {s['wrong']} / 未判定 {s['unknown']}）")
    for page in result["pages"]:
        for q in page["questions"]:
            for a in q["answers"]:
                v = "✓" if a["is_correct"] else ("✗" if a["is_correct"] is False else "？")
                print(f"    第{q['index']}题 {v} 作答: {a['handwriting'] or '（未识别）'}"
                      + (f" | 正确答案: {a['right_answer']}" if a["right_answer"] else ""))
    print(f"  报告: {out_dir / 'report.html'}")
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="作业批改 CLI（腾讯云 OCR · 试题批改 Agent）")
    parser.add_argument("images", nargs="*", help="作业图片路径（PNG/JPG/BMP 或 PDF，建议 600x800 以上）")
    parser.add_argument("--out-dir", default="reports", help="报告输出目录（默认 ./reports）")
    parser.add_argument("--region", default="", help=f"地域（默认 {REGION_DEFAULT}）")
    parser.add_argument("--secret-id", default="", help="腾讯云 SecretId（默认读环境变量）")
    parser.add_argument("--secret-key", default="", help="腾讯云 SecretKey（默认读环境变量）")
    parser.add_argument("--no-knowledge-points", dest="knowledge_points",
                        action="store_false", help="不输出知识点（默认输出）")
    parser.add_argument("--no-true-answer", dest="true_answer",
                        action="store_false", help="不输出正确答案（默认输出）")
    parser.add_argument("--subject", default="", choices=["", "math", "chinese", "english"],
                        help="学科（math/chinese/english），配合 --grade 启用分学科分年级策略")
    parser.add_argument("--grade", default="",
                        choices=["", "g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9"],
                        help="年级（g1~g9，覆盖小学与初中）")
    parser.add_argument("--task-type", default="general", choices=["general", "essay"],
                        help="作业类型（general 常规练习/试卷；essay 作文，仅语英支持）")
    parser.add_argument("--step-correction", action="store_true",
                        help="启用步骤级批改（较慢）")
    parser.add_argument("--enable-image-crop", action="store_true",
                        help="开启切边/弯曲/方向矫正（注意：坐标将基于矫正后图片）")
    parser.add_argument("--env-file", default=".env", help="密钥文件（默认 ./ .env，格式 KEY=VALUE）")
    parser.add_argument("--reprocess", metavar="REPORT_DIR", default="",
                        help="不重新调云端：读取该报告目录下的 raw_describe.json，"
                             "配合 images 参数的原图重新生成 result.json / report.html（免二次计费）")
    parser.add_argument("--combine", nargs="+", metavar="REPORT_DIR", default=[],
                        help="把多个已有报告目录（读各自 result.json）合并成一份 HTML，不调云端")
    parser.add_argument("--dry-run", action="store_true",
                        help="跳过云端调用，用内置示例数据生成报告（仅供调试渲染）")
    args = parser.parse_args(argv)
    load_dotenv(args.env_file)

    out_root = Path(args.out_dir)
    if args.combine:
        named = []
        for d in args.combine:
            f = Path(d) / "result.json"
            if not f.is_file():
                parser.error(f"{f} 不存在")
            r = json.loads(f.read_text(encoding="utf-8"))
            name = (r.get("pages") or [{}])[0].get("image_name") or Path(d).name
            named.append((name, r))
        write_combined(named, out_root, "合并已有报告")
        return 0

    # 校验图片（dry-run 只调渲染，不需要真实文件）
    if not args.images and not args.dry_run:
        parser.error("请至少提供一张图片")
    paths = []
    for p in args.images:
        path = Path(p)
        if not path.is_file() and not args.dry_run:
            parser.error(f"文件不存在: {p}")
        if path.is_file() and path.read_bytes()[:5] == b"%PDF-":
            # PDF 按页拆成 PNG，落到输出目录下的隐藏文件夹，页序即文件名序号
            from .ingest import split_pdf
            page_dir = out_root / ".pdf-pages" / path.stem
            page_dir.mkdir(parents=True, exist_ok=True)
            extracted = []
            for page_name, page_bytes in split_pdf(path.read_bytes(), path.stem):
                target = page_dir / page_name
                target.write_bytes(page_bytes)
                extracted.append(target)
            print(f"PDF {path.name} 拆为 {len(extracted)} 页", file=sys.stderr)
            paths.extend(extracted)
            continue
        paths.append(path)
    if len(paths) > RATE_LIMIT_HINT:
        print(f"提示：接口限制 {RATE_LIMIT_HINT} 张/分钟，本次 {len(paths)} 张，"
              f"若报限频错误请分批执行。", file=sys.stderr)

    if args.reprocess:
        rdir = Path(args.reprocess)
        raw_file = rdir / "raw_describe.json"
        if not raw_file.is_file():
            parser.error(f"{raw_file} 不存在")
        if len(paths) != 1:
            parser.error("--reprocess 需要恰好一张原图（用于内嵌与坐标基准）")
        describe_raw = json.loads(raw_file.read_text(encoding="utf-8"))
        b64 = base64.b64encode(paths[0].read_bytes()).decode()
        result = normalize_result(describe_raw, [(paths[0].name, b64)])
        (rdir / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        meta = f"{paths[0].name} · 重处理 {datetime.now().strftime('%Y%m%d-%H%M%S')} · 腾讯云试题批改Agent"
        (rdir / "report.html").write_text(
            render_report_html(result, meta), encoding="utf-8")
        s = result["stats"]
        print(f"[reprocess] 题目 {s['questions']}，作答 {s['answers']}"
              f"（✓ {s['correct']} / ✗ {s['wrong']} / 未判定 {s['unknown']}）")
        print(f"  报告: {rdir / 'report.html'}")
        return 0

    if args.dry_run:
        # 有真实图片就嵌入（fake 响应坐标基于 1080x1440，配 data/一年级.jpg 刚好对齐）
        image_files = []
        for p in paths:
            if p.is_file():
                image_files.append((p.name, base64.b64encode(p.read_bytes()).decode()))
                break
        result = normalize_result(fake_describe_response(), image_files)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        out_dir = out_root / f"dryrun_{stamp}"
        out_dir.mkdir(parents=True, exist_ok=True)
        html = render_report_html(result, f"内置示例数据 · {stamp} · dry-run 调试渲染")
        (out_dir / "report.html").write_text(html, encoding="utf-8")
        (out_dir / "result.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[dry-run] 调试报告: {out_dir / 'report.html'}")
        return 0

    # 密钥检查（不 mock，直接指引）
    sid, skey = get_credentials(args)
    if not sid or not skey:
        print_credential_guide()
        return 2

    client = build_client(args)
    failed = 0
    named = []
    for path in paths:
        try:
            named.append((path.name, process_image(client, path, args, out_root)))
        except Exception as e:  # 单张失败不中断后续，合并报告里留一页失败说明
            failed += 1
            print(f"  失败: {type(e).__name__}: {e}", file=sys.stderr)
            named.append((path.name, {"error": {"code": type(e).__name__, "message": str(e)}}))
    if len(paths) > 1:
        write_combined(named, out_root, "腾讯云试题批改Agent")
    return 1 if failed else 0


def fake_describe_response():
    """dry-run 用的伪造响应（结构与 DescribeQuestionMarkAgentJob 响应一致）。"""
    def coord(x, y, w, h):
        return {"LeftTop": {"X": x, "Y": y}, "RightTop": {"X": x + w, "Y": y},
                "RightBottom": {"X": x + w, "Y": y + h}, "LeftBottom": {"X": x, "Y": y + h}}

    q_defs = [
        ("23 + 15 = □", "38", True, "38", "两位数加法（不进位）"),
        ("40 - 17 = □", "13", False, "23", "两位数减法（退位）"),
        ("6 × 7 = □", "42", True, "42", "乘法口诀"),
        ("56 ÷ 8 = □", "9", False, "7", "除法口诀"),
    ]
    page_w, page_h = 1080, 1440
    questions, marks = [], []
    for i, (title, hw, ok, right, kp) in enumerate(q_defs):
        y = 100 + i * 300
        questions.append({
            "Question": [{"Text": title}],
            "Coord": [coord(60, y, 640, 240)],
            "RightAnswer": right,
            "Subject": "数学",
            "KnowledgePoints": [kp],
            "Parse": [{"Text": f"示例解析：{title} 的正确结果是 {right}。"}],
            "Answer": [],
        })
        marks.append({
            "MarkItemTitle": title,
            "QuestionType": "口算题",
            "AnswerInfos": [{
                "HandwriteInfo": hw, "IsCorrect": ok, "RightAnswer": right,
                "AnswerAnalysis": f"示例解析：正确答案是 {right}。",
                "HandwriteInfoPositions": [740, y + 60, 1000, y + 60,
                                           1000, y + 200, 740, y + 200],
            }],
        })
    return {
        "JobStatus": "DONE", "Angle": 0, "MarkInfos": marks,
        "QuestionInfo": [{
            "Width": page_w, "Height": page_h,
            "OrgWidth": page_w, "OrgHeight": page_h,
            "ResultList": questions,
        }],
    }


if __name__ == "__main__":
    sys.exit(main())
