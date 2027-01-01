"""作业批改台 MCP Server：同一套服务层同时暴露为 MCP Tools / Resources。

两种传输：
- stdio（本地直连）：`python -m app.mcp_stdio`，直接读写本地数据目录，身份由环境变量指定；
- Streamable HTTP（远程鉴权）：挂在 Web 服务的 `/mcp`，用个人 API Token（Authorization: Bearer twt_…）。

Tool 级权限按 Token scope 判定：读要 grading:read，写要 grading:write，结果 / 报告 / 留痕图要 report:read。
所有返回都是 JSON 文本，字段与 /api/v1 一致（带 schema_version）。
"""
from __future__ import annotations

import base64
import binascii
import contextvars
import json
import os
from typing import Any

from mcp.server.fastmcp import FastMCP

current_identity = contextvars.ContextVar("mcp_identity", default=None)
SCHEMA_VERSION = 1


def _json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def _scope() -> tuple[str | None, str | None]:
    """(school_id, owner_user_id)：HTTP 模式来自 Token 身份；stdio 模式来自环境变量，两者都空即单租户全量。"""
    identity = current_identity.get()
    if identity is not None:
        return identity.school_id, identity.user_id
    school = os.environ.get("TEACHER_MCP_SCHOOL_ID", "").strip() or None
    owner = os.environ.get("TEACHER_MCP_OWNER_USER_ID", "").strip() or None
    if (school is None) != (owner is None):
        raise ValueError("TEACHER_MCP_SCHOOL_ID 与 TEACHER_MCP_OWNER_USER_ID 必须同时设置")
    return school, owner


def _require(scope: str) -> None:
    identity = current_identity.get()
    if identity is not None and identity.token_id and scope not in identity.token_scopes:
        raise ValueError(f"此 Token 缺少权限 {scope}，请在设置页重新创建带该权限的 Token")


def _owned(service, batch_id: str) -> dict:
    school, owner = _scope()
    try:
        return service.get_batch(batch_id, school_id=school, owner_user_id=owner)
    except ValueError as error:
        raise ValueError(f"批次不存在或无权访问：{batch_id}") from error


def _page(service, page_id: str) -> dict:
    school, owner = _scope()
    try:
        page = service.get_page(page_id)
        service.get_batch(page["batch_id"], school_id=school, owner_user_id=owner)
    except ValueError as error:
        raise ValueError(f"页面不存在或无权访问：{page_id}") from error
    return page


def _public_page(page: dict, base: str) -> dict:
    return {k: v for k, v in page.items() if k != "image_path"} | {
        "image_url": f"{base}/api/v1/pages/{page['id']}/image", "marked_image_url": f"{base}/api/v1/pages/{page['id']}/marked"}


def _strip_images(result: dict) -> dict:
    """结果里的 image_data_url 很大，MCP 返回时去掉，只保留图片地址。"""
    out = json.loads(json.dumps(result))
    for page in out.get("pages") or []:
        page.pop("image_data_url", None)
    return out


def _base_url() -> str:
    return (os.environ.get("TEACHER_PUBLIC_ORIGIN") or "").rstrip("/")


def _status_of_counts(b: dict) -> str:
    """列表项只有计数：按待处理 / 失败 / 完成数判断。"""
    if b["pending"]:
        return "running" if b["done"] else "pending"
    if b["total"] and b["failed"] == b["total"]:
        return "failed"
    return "partial" if b["failed"] else "done"


def _status(batch: dict) -> str:
    pages = batch["pages"]
    if not pages or any(p["status"] in {"pending", "submitting", "polling", "timeout", "joint_wait"} for p in pages):
        return "running" if any(p["status"] in ("submitting", "polling") for p in pages) else "pending"
    if all(p["status"] in {"failed", "uncertain"} for p in pages):
        return "failed"
    return "partial" if any(p["status"] in {"failed", "uncertain"} for p in pages) else "done"


def allowed_hosts(extra: list[str] | None = None) -> list[str]:
    """Streamable HTTP 的 Host 白名单（防 DNS 重绑定）：本机 + TEACHER_PUBLIC_ORIGIN + TEACHER_MCP_ALLOWED_HOSTS。

    SDK 拿完整的 Host 头（含端口）做精确比较，只有以 ``:*`` 结尾的条目才匹配任意端口；
    所以不带端口的条目都会再补一条 ``host:*``，否则本机 ``127.0.0.1:8765``、``localhost:5173`` 这类带端口的访问一律 421。
    要限定端口就把条目写成 ``host:port``。
    """
    import re
    from urllib.parse import urlparse
    entries = ["localhost", "127.0.0.1", "[::1]"]
    origin = os.environ.get("TEACHER_PUBLIC_ORIGIN", "").strip()
    if origin:
        parsed = urlparse(origin if "://" in origin else f"//{origin}")
        entries += [parsed.netloc or origin, parsed.hostname or origin]
    entries += [h.strip() for h in os.environ.get("TEACHER_MCP_ALLOWED_HOSTS", "").split(",") if h.strip()]
    entries += [h for h in (extra or []) if h]
    hosts: list[str] = []
    for host in entries:
        hosts.append(host)
        if not host.endswith(":*") and not re.search(r":\d+$", host):
            hosts.append(f"{host}:*")
    return list(dict.fromkeys(hosts))


def build_mcp(service, roster, materials, usage, *, instructions: str | None = None,
              allowed_hosts_: list[str] | None = None) -> FastMCP:
    from mcp.server.transport_security import TransportSecuritySettings
    mcp = FastMCP(
        "teacher-work",
        instructions=instructions or (
            "作业批改台：提交作业图片批改、查询批次/单页进度、获取结构化批改结果与错题、生成学情/讲评摘要、"
            "重试失败页；还能查班级学情、检索个人资料、生成讲评课教案与家校通报草稿（只生成草稿，不代发）。"
            "长流程建议：submit_homework → 轮询 get_batch 直到 status 为 done/partial/failed → get_batch_result / list_mistakes / get_learning_report。"),
        stateless_http=True, json_response=True, streamable_http_path="/",
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=allowed_hosts(allowed_hosts_)),
    )

    # ---------- Tools ----------
    @mcp.tool()
    def submit_homework(title: str, files: list[str] | None = None, images_base64: list[str] | None = None,
                        subject: str | None = None, grade: str | None = None, task_type: str = "general",
                        essay_full_score: int | None = None, step_correction: bool | None = None) -> str:
        """提交作业批改。files 是本地图片/PDF 路径（stdio 模式）；images_base64 是图片内容（HTTP 模式）。
        subject: math/chinese/english；grade: g1–g9；task_type: general 或 essay（作文需 essay_full_score）。返回 batch_id。"""
        _require("grading:write")
        school, owner = _scope()
        uploads: list[tuple[str, bytes]] = []
        for path in files or []:
            if not os.path.isfile(path):
                raise ValueError(f"文件不存在：{path}")
            with open(path, "rb") as fh:
                uploads.append((os.path.basename(path), fh.read()))
        for i, data in enumerate(images_base64 or []):
            raw = data.split(",", 1)[1] if data.startswith("data:") else data
            try:
                uploads.append((f"page_{i + 1}.png", base64.b64decode(raw)))
            except (binascii.Error, ValueError) as error:
                raise ValueError(f"第 {i + 1} 张图片不是合法的 base64") from error
        if not uploads:
            raise ValueError("请提供 files（本地路径）或 images_base64（图片内容）")
        try:
            usage.ensure_capacity(school_id=school, owner_user_id=owner, additional_pages=len(uploads))
            batch_id = service.create_batch(title or "MCP 提交", uploads, step_correction=step_correction, subject=subject, grade=grade,
                                            task_type=task_type, essay_full_score=essay_full_score, school_id=school, owner_user_id=owner)
        except ValueError as error:
            raise ValueError(str(error)) from error
        running = service.enqueue(batch_id)
        return _json({"batch_id": batch_id, "pages": len(uploads), "status": "running" if running else "pending"})

    @mcp.tool()
    def list_batches(limit: int = 20) -> str:
        """列出最近的批次（状态、页数进度、学科年级）。"""
        _require("grading:read")
        school, owner = _scope()
        batches = service.list_batches(school_id=school, owner_user_id=owner)[: max(1, min(limit, 100))]
        return _json([{"id": b["id"], "title": b["title"], "created_at": b["created_at"], "status": _status_of_counts(b),
                       "total": b["total"], "done": b["done"], "failed": b["failed"], "pending": b["pending"],
                       "subject": b.get("subject"), "grade": b.get("grade")} for b in batches])

    @mcp.tool()
    def get_batch(batch_id: str) -> str:
        """批次状态与每一页的进度（done / failed / pending 等），用于轮询。"""
        _require("grading:read")
        batch = _owned(service, batch_id)
        base = _base_url()
        return _json({"id": batch["id"], "title": batch["title"], "status": _status(batch), "total": batch["total"],
                      "done": batch["done"], "failed": batch["failed"], "pending": batch["pending"],
                      "progress": round(batch["done"] / batch["total"], 3) if batch["total"] else None,
                      "pages": [_public_page(p, base) for p in batch["pages"]]})

    @mcp.tool()
    def get_page(page_id: str) -> str:
        """单页的批改结果（带 schema_version；不含图片内容，图片用 image_url / marked_image_url 取）。"""
        _require("report:read")
        page = _page(service, page_id)
        result = service.get_result(page_id) or {}
        result.setdefault("schema_version", SCHEMA_VERSION)
        return _json({"page": _public_page(page, _base_url()), "result": _strip_images(result)})

    @mcp.tool()
    def get_batch_result(batch_id: str) -> str:
        """整批合并后的结构化批改结果（题目、作答、对错/半对、分值、知识点、批语），带 schema_version。"""
        _require("report:read")
        batch = _owned(service, batch_id)
        result = service.combined_result(batch_id)
        result.setdefault("schema_version", SCHEMA_VERSION)
        return _json({"batch_id": batch_id, "title": batch["title"], "status": _status(batch),
                      "pages": [_public_page(p, _base_url()) for p in batch["pages"]], "result": _strip_images(result)})

    @mcp.tool()
    def list_mistakes(batch_id: str) -> str:
        """本次作业的错题列表：题号、题干、学生写法、正确答案、知识点、老师批语（半对单独标注），以及错因统计。"""
        _require("report:read")
        batch = _owned(service, batch_id)
        report = service.batch_report(batch_id)
        items = [{k: item.get(k) for k in ("reference", "title", "handwriting", "right_answer", "knowledge_points", "teacher_comment", "partial")}
                 for item in report.get("wrong_answers") or []]
        return _json({"batch_id": batch_id, "title": batch["title"], "count": len(items), "error_types": report.get("error_types") or {},
                      "mistakes": items})

    @mcp.tool()
    def get_learning_report(batch_id: str) -> str:
        """单次学情 / 讲评摘要：得分率、逐题对错人数、知识点掌握、讲评清单（按错的人数排序）与讲评建议。"""
        _require("report:read")
        batch = _owned(service, batch_id)
        report = service.batch_report(batch_id)
        checklist = [{k: v for k, v in item.items() if k != "examples"} for item in report.get("review_checklist") or []]
        return _json({"schema_version": report.get("schema_version", 1), "batch_id": batch_id, "title": batch["title"],
                      "totals": report.get("totals"), "accuracy": report.get("accuracy"), "summary": report.get("summary"),
                      "knowledge_points": report.get("knowledge_points"), "error_types": report.get("error_types"),
                      "review_checklist": checklist, "recommendations": report.get("recommendations"),
                      "untagged_questions": report.get("untagged_questions")})

    @mcp.tool()
    def retry_page(page_id: str, allow_resubmit: bool = False) -> str:
        """重试一页失败的批改。allow_resubmit=True 才会重新提交云端（可能再次计费），默认只重新查询原任务。"""
        _require("grading:write")
        page = _page(service, page_id)
        try:
            service.retry_page(page_id, allow_resubmit=allow_resubmit)
        except ValueError as error:
            raise ValueError(str(error)) from error
        running = service.enqueue(page["batch_id"])
        return _json({"page_id": page_id, "batch_id": page["batch_id"], "status": "running" if running else "queued"})

    @mcp.tool()
    def list_classes() -> str:
        """老师的班级列表（人数、名单模式）。"""
        _require("grading:read")
        school, owner = _scope()
        return _json(roster.list_classes(school_id=school, owner_user_id=owner))

    @mcp.tool()
    def get_student_profile(student_id: str) -> str:
        """学生个人学情档案：各次作业正确率、知识点掌握、全部错题。"""
        _require("report:read")
        school, owner = _scope()
        try:
            profile = roster.student_profile(student_id, school_id=school, owner_user_id=owner)
        except ValueError as error:
            raise ValueError(f"学生不存在或无权访问：{student_id}") from error
        return _json(profile)

    @mcp.tool()
    def search_materials(query: str = "", kind: str | None = None, limit: int = 20) -> str:
        """检索个人资料库（讲评课教案 / 班级通报 / 沟通草稿 / 学情报告）。kind: lesson_plan / notice / message / report。"""
        _require("report:read")
        school, owner = _scope()
        items = materials.list(kind=kind, q=query or None, school_id=school, owner_user_id=owner)[: max(1, min(limit, 100))]
        return _json([{k: m[k] for k in ("id", "kind", "kind_label", "title", "summary", "source_batch_id", "batch_title", "updated_at")} for m in items])

    @mcp.tool()
    def read_material(material_id: str) -> str:
        """读取一份资料的全文（Markdown）。"""
        _require("report:read")
        school, owner = _scope()
        try:
            material = materials.get(material_id, school_id=school, owner_user_id=owner)
        except ValueError as error:
            raise ValueError(f"资料不存在或无权访问：{material_id}") from error
        return _json({k: material[k] for k in ("id", "kind", "title", "body", "meta", "source_batch_id", "updated_at")})

    @mcp.tool()
    def create_lesson_plan(batch_id: str, duration: int = 40) -> str:
        """基于讲评清单生成讲评课教案草稿（Markdown），自动存入个人资料库。duration 为课时分钟数（10–120）。"""
        _require("grading:write")
        from .teaching import review_lesson_plan
        batch = _owned(service, batch_id)
        report = service.batch_report(batch_id)
        draft = review_lesson_plan(batch, report, duration=duration)
        school, owner = _scope()
        material = materials.create("lesson_plan", draft["title"], draft["text"], source_batch_id=batch_id, school_id=school, owner_user_id=owner,
                                    meta={"duration": duration, "polished": False, "knowledge_points": draft["knowledge_points"]})
        return _json({"material_id": material["id"], **draft})

    @mcp.tool()
    def create_parent_notice(batch_id: str, style: str = "brief", include_praise: bool = True,
                             include_missing_names: bool = False) -> str:
        """生成班级通报草稿（只生成，由老师复制后自行发送）。style: brief / formal / warm。默认不点名未交学生。"""
        _require("grading:write")
        from .teaching import batch_progress_and_praise, class_notice
        batch = _owned(service, batch_id)
        report = service.batch_report(batch_id)
        school, owner = _scope()
        progress, submitted, missing, praise = batch_progress_and_praise(service, roster, batch, school_id=school, owner_user_id=owner)
        draft = class_notice(batch, report, style=style, submitted=submitted, missing=missing, praise=praise,
                             include_praise=include_praise, include_missing_names=include_missing_names)
        material = materials.create("notice", draft["title"], draft["text"], source_batch_id=batch_id, school_id=school, owner_user_id=owner,
                                    meta={"style": style, "polished": False, "weak_points": draft["weak_points"]})
        return _json({"material_id": material["id"], **draft})

    # ---------- Resources ----------
    @mcp.resource("teacher-work://batches", mime_type="application/json")
    def batches_resource() -> str:
        school, owner = _scope()
        return _json(service.list_batches(school_id=school, owner_user_id=owner))

    @mcp.resource("teacher-work://batches/{batch_id}", mime_type="application/json")
    def batch_resource(batch_id: str) -> str:
        batch = _owned(service, batch_id)
        return _json({"id": batch["id"], "title": batch["title"], "status": _status(batch), "total": batch["total"], "done": batch["done"],
                      "failed": batch["failed"], "pages": [_public_page(p, _base_url()) for p in batch["pages"]]})

    @mcp.resource("teacher-work://batches/{batch_id}/result", mime_type="application/json")
    def result_resource(batch_id: str) -> str:
        _owned(service, batch_id)
        result = service.combined_result(batch_id)
        result.setdefault("schema_version", SCHEMA_VERSION)
        return _json(_strip_images(result))

    @mcp.resource("teacher-work://batches/{batch_id}/report", mime_type="application/json")
    def report_resource(batch_id: str) -> str:
        _owned(service, batch_id)
        report = service.batch_report(batch_id)
        report.pop("review_checklist", None)
        return _json(report)

    @mcp.resource("teacher-work://batches/{batch_id}/images", mime_type="application/json")
    def images_resource(batch_id: str) -> str:
        """留痕图地址：每页原图 / 留痕图 URL，以及整批 ZIP。"""
        batch = _owned(service, batch_id)
        base = _base_url()
        return _json({"batch_id": batch_id, "zip_url": f"{base}/api/v1/batches/{batch_id}/export/images.zip",
                      "pages": [{"page_id": p["id"], "name": p["name"], "image_url": f"{base}/api/v1/pages/{p['id']}/image",
                                 "marked_image_url": f"{base}/api/v1/pages/{p['id']}/marked"} for p in batch["pages"]]})

    @mcp.resource("teacher-work://classes", mime_type="application/json")
    def classes_resource() -> str:
        school, owner = _scope()
        return _json(roster.list_classes(school_id=school, owner_user_id=owner))

    @mcp.resource("teacher-work://students/{student_id}/profile", mime_type="application/json")
    def student_resource(student_id: str) -> str:
        school, owner = _scope()
        return _json(roster.student_profile(student_id, school_id=school, owner_user_id=owner))

    return mcp
