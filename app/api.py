"""Web 前端使用的 HTTP 接口；业务规则全部留在 BatchService。

启动：.venv/bin/uvicorn app.api:app --port 8765
"""

from __future__ import annotations

import base64
import binascii
from contextlib import asynccontextmanager
import json
from datetime import datetime
import os
from pathlib import Path
import time
from urllib.parse import quote

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from .auth import AuthService, Identity, create_auth_router, get_current_identity
from .batch_service import BatchService
from .grading_profiles import list_grading_options
from .homework_marker import load_dotenv
from .learning_report import learning_report_html, learning_report_markdown
from .llm_review import reviewer_from_env
from .report_exports import crop_image, export_marked_images, pdf_from_images, safe_name, zip_marked_images
from .roster import RosterService, mistakes_html
from .answer_key import AnswerKeyService
from .knowledge_tree import match_labels, stage_of_grade
from .knowledge_tree import tree as knowledge_tree
from .materials import KINDS as MATERIAL_KINDS
from .materials import MaterialStore
from .teaching import (NOTICE_STYLES, batch_progress_and_praise, class_notice, llm_available, polish, review_lesson_plan,
                       student_message)
from .usage import QuotaExceeded, UsageService, current_month
from .mcp_server import build_mcp, current_identity as mcp_identity
from .openapi_v1 import create_v1_router
from .webhooks import WebhookService
from .paper_templates import TemplateStore, parse_answer_text, template_from_results

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

DATA_ROOT = Path(os.environ.get("TEACHER_WORK_DATA_DIR", ROOT / "reports" / "workbench"))
service = BatchService(DATA_ROOT, secondary_reviewer=reviewer_from_env())
roster = RosterService(service.db_path, combined_result=service.combined_result, image_bytes=service.page_image_bytes)
answer_keys = AnswerKeyService(service)
templates = TemplateStore(service.db_path)
materials = MaterialStore(service.db_path)
usage = UsageService(service.db_path)
webhooks = WebhookService(service.db_path)
# 批次结束时（全部页面到终态）投递 Webhook；hook 内部异常不影响批改 worker
service.batch_hooks.append(webhooks.on_batch_finished)
mcp = build_mcp(service, roster, materials, usage)
mcp_app = mcp.streamable_http_app()


@asynccontextmanager
async def lifespan(_: FastAPI):
    # 重启后把上次没发完的 Webhook 重试捡起来
    webhooks.kick()
    # MCP Streamable HTTP 的会话管理器要随服务启停
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="批改台 API", version="2.0", lifespan=lifespan,
             docs_url="/api/docs", openapi_url="/api/openapi.json",
             description="作业批改台。`/api/v1/*` 是面向外部集成的稳定契约（创建批次、查状态、拉结果与错题汇总、下载留痕图、Webhook），"
                         "用个人 Token（Authorization: Bearer twt_…）访问；`/mcp` 是 MCP Streamable HTTP 入口（同一套 Token）。"
                         "其余 `/api/*` 供 Web 前端使用，不承诺兼容。")
app.state.auth = AuthService(service.db_path,
                             cookie_secure=os.environ.get("TEACHER_INSECURE_LOCAL_COOKIE") != "1",
                             public_origin=os.environ.get("TEACHER_PUBLIC_ORIGIN"))
app.include_router(create_auth_router(app.state.auth))
app.include_router(create_v1_router(service, webhooks, usage))
app.mount("/mcp", mcp_app)


def _mcp_error(status: int, message: str) -> Response:
    return Response(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32001, "message": message}}, ensure_ascii=False),
                    status_code=status, media_type="application/json",
                    headers={"WWW-Authenticate": "Bearer"} if status == 401 else None)


@app.middleware("http")
async def private_api_responses(request: Request, call_next):
    started = time.perf_counter()
    if request.url.path.rstrip("/") == "/mcp":
        # MCP Streamable HTTP：无状态、只收 POST；鉴权沿用个人 Token（或浏览器会话），Tool 内再按 scope 细分
        try:
            identity = app.state.auth.require_identity(request)
        except HTTPException as error:
            return _mcp_error(error.status_code, error.detail if error.status_code != 401 else
                              "未授权：请在 MCP 客户端配置 Authorization: Bearer <个人 API Token>")
        if request.method in ("GET", "PUT", "PATCH"):
            return _mcp_error(405, "此 MCP 服务为无状态模式，只接受 POST 请求")
        if request.method == "DELETE":
            return Response(status_code=200)
        if request.url.path != "/mcp/":
            # 文档与 Nginx 写的都是 POST /mcp；Mount 只认 /mcp/，不补斜杠会被 307 到 /mcp/（精确匹配的 Nginx location 接不住）
            request.scope["path"] = "/mcp/"
        token = mcp_identity.set(identity)
        try:
            return await call_next(request)
        finally:
            mcp_identity.reset(token)
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
        # 个人 API Token 的每次调用都留审计：接口、状态、耗时、本次提交的页数
        identity = getattr(request.state, "identity", None)
        token_id = getattr(request.state, "token_id", None)
        if token_id and identity is not None:
            app.state.auth.record_api_call(
                token_id, identity.user_id, request.method, request.url.path, response.status_code,
                int((time.perf_counter() - started) * 1000), getattr(request.state, "pages_submitted", 0))
    return response


@app.get("/api/health")
def health():
    return {"status": "ok"}


def teacher_identity(identity: Identity = Depends(get_current_identity)) -> Identity:
    if not identity.school_id or identity.role not in {"teacher", "school_admin"}:
        raise HTTPException(403, "只有学校成员可以访问作业")
    return identity


def _public_page(page: dict) -> dict:
    """不向浏览器暴露服务器文件路径。"""
    return {k: v for k, v in page.items() if k != "image_path"}


def _batch_or_404(batch_id: str, identity: Identity, *, read_only: bool = False) -> dict:
    try:
        if read_only and identity.role == "school_admin":
            return service.get_school_batch(batch_id, identity.school_id)
        return service.get_batch(batch_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


def _page_or_404(page_id: str, identity: Identity, *, read_only: bool = False) -> dict:
    try:
        if read_only and identity.role == "school_admin":
            service.require_page_school(page_id, identity.school_id)
        else:
            service.require_page_owner(page_id, identity.school_id, identity.user_id)
        return service.get_page(page_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


def _describe_batches(batches: list[dict], identity: Identity) -> list[dict]:
    with app.state.auth._db() as db:
        rows = db.execute("""SELECT u.id, u.display_name FROM auth_users u
            JOIN auth_memberships m ON m.user_id=u.id WHERE m.school_id=?""", (identity.school_id,)).fetchall()
    names = {row["id"]: row["display_name"] for row in rows}
    class_stats = roster.class_summary_stats(b.get("class_id") for b in batches)
    described = []
    for batch in batches:
        cid = batch.get("class_id") or None
        cinfo = class_stats.get(cid) if cid else None
        submitted = int(batch.get("submitted_count") or 0)
        unreviewed = int(batch.get("unreviewed_count") or 0)
        missing = max(0, cinfo["student_count"] - submitted) if cinfo else None
        described.append({
            **batch,
            "owner_name": names.get(batch["owner_user_id"], "未知老师"),
            "can_edit": batch["owner_user_id"] == identity.user_id,
            "class_id": cid,
            "class_name": cinfo["name"] if cinfo else None,
            "submitted_count": submitted,
            "missing_count": missing,
            "unreviewed_count": unreviewed,
        })
    return described


@app.get("/api/grading/options")
def grading_options(identity: Identity = Depends(teacher_identity)):
    return {**list_grading_options(), "draft_styles": NOTICE_STYLES, "llm_available": llm_available()}


@app.get("/api/batches")
def list_batches(
    subject: str | None = None,
    grade: str | None = None,
    class_id: str | None = None,
    identity: Identity = Depends(teacher_identity),
):
    try:
        if identity.role == "school_admin":
            batches = service.list_school_batches(identity.school_id, subject=subject, grade=grade, class_id=class_id)
        else:
            batches = service.list_batches(
                school_id=identity.school_id,
                owner_user_id=identity.user_id,
                subject=subject,
                grade=grade,
                class_id=class_id,
            )
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return _describe_batches(batches, identity)


@app.post("/api/batches")
async def create_batch(
    request: Request,
    files: list[UploadFile] = File(...),
    title: str = Form(""),
    subject: str = Form(""),
    grade: str = Form(""),
    task_type: str = Form("general"),
    step_correction: bool | None = Form(None),
    essay_full_score: int | None = Form(None),
    class_id: str | None = Form(None),
    student_ids: str | None = Form(None),
    paper_version_id: str | None = Form(None),
    identity: Identity = Depends(teacher_identity),
):
    uploads = [(f.filename or "image", await f.read()) for f in files]
    request.state.pages_submitted = len(uploads)
    _ensure_quota(len(uploads), identity)

    parsed_students: list[str | None] | None = None
    if student_ids:
        try:
            raw_students = json.loads(student_ids)
        except json.JSONDecodeError:
            raise HTTPException(400, "student_ids 必须是合法的 JSON 数组") from None
        if not isinstance(raw_students, list) or len(raw_students) != len(uploads):
            raise HTTPException(400, "student_ids 数量必须与上传文件一致")
        parsed_students = [str(s).strip() if s else None for s in raw_students]

    effective_class_id = (class_id or "").strip() or None
    effective_subject = (subject or "").strip()
    effective_grade = (grade or "").strip()
    if effective_class_id:
        try:
            cls = roster.validate_class_students(
                effective_class_id,
                parsed_students,
                school_id=identity.school_id,
                owner_user_id=identity.user_id,
            )
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        if not effective_subject and cls.get("subject"):
            effective_subject = cls["subject"]
        if not effective_grade and cls.get("grade"):
            effective_grade = cls["grade"]
    elif parsed_students and any(parsed_students):
        raise HTTPException(400, "绑定学生前请先选择班级")

    effective_paper_version = (paper_version_id or "").strip() or None
    if effective_paper_version:
        with answer_keys._db() as db:
            ver = db.execute(
                "SELECT state FROM paper_versions WHERE paper_version_id=?",
                (effective_paper_version,),
            ).fetchone()
        if ver is None:
            raise HTTPException(400, "模板版本不存在")
        if ver["state"] != "confirmed":
            raise HTTPException(400, "只能绑定已确认的模板版本")

    try:
        batch_id = service.create_batch(
            title,
            uploads,
            step_correction=step_correction,
            subject=effective_subject,
            grade=effective_grade,
            task_type=task_type,
            essay_full_score=essay_full_score,
            class_id=effective_class_id,
            student_ids=parsed_students,
            school_id=identity.school_id,
            owner_user_id=identity.user_id,
        )
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    if effective_paper_version:
        try:
            answer_keys.bind_template(
                batch_id,
                effective_paper_version,
                school_id=identity.school_id,
                owner_user_id=identity.user_id,
            )
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
    service.enqueue(batch_id)
    return {"id": batch_id}


@app.get("/api/batches/{batch_id}")
def get_batch(batch_id: str, identity: Identity = Depends(teacher_identity)):
    batch = _batch_or_404(batch_id, identity, read_only=True)
    pages = [_public_page(p) for p in batch["pages"]]
    names = roster.display_names(p["student_id"] for p in pages)
    for page in pages:
        page["student_name"] = names.get(page["student_id"])
    classes = roster.class_names([batch["class_id"]]) if batch.get("class_id") else {}
    return {
        **_describe_batches([batch], identity)[0],
        "class_name": classes.get(batch.get("class_id")),
        "grading_mode": batch.get("grading_mode") or "ai_only",
        "paper_version_id": batch.get("paper_version_id"),
        "grading_run_id": batch.get("grading_run_id"),
        "batch_revision": batch.get("revision") or 0,
        "pages": pages,
        "running": service.is_running(batch_id),
    }


class BatchProfileUpdate(BaseModel):
    grade: str


@app.patch("/api/batches/{batch_id}/profile")
def update_batch_profile(
    batch_id: str,
    body: BatchProfileUpdate,
    identity: Identity = Depends(teacher_identity),
):
    _batch_or_404(batch_id, identity)
    try:
        updated = service.update_batch_profile(
            batch_id,
            grade=body.grade,
            school_id=identity.school_id,
            owner_user_id=identity.user_id,
        )
    except ValueError as error:
        message = str(error)
        status = 409 if "正在批改" in message else 404 if "不存在" in message else 400
        raise HTTPException(status, message) from None
    batch = updated["batch"]
    return {
        "batch": {
            **_describe_batches([batch], identity)[0],
            "pages": [_public_page(p) for p in batch["pages"]],
            "running": service.is_running(batch_id),
        },
        "profile": updated["profile"],
        "updated_pages": updated["updated_pages"],
    }


@app.post("/api/batches/{batch_id}/start")
def start_batch(batch_id: str, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity)
    return {"running": service.enqueue(batch_id)}


def _ensure_quota(pages: int, identity: Identity) -> None:
    """月限额只拦截新上传，不中断进行中的批改。"""
    try:
        usage.ensure_capacity(school_id=identity.school_id, owner_user_id=identity.user_id, additional_pages=pages)
    except QuotaExceeded as error:
        raise HTTPException(402, str(error)) from None


def _owned_error(error: ValueError) -> HTTPException:
    message = str(error)
    status = 409 if "正在批改" in message else 404 if "不存在" in message else 400
    return HTTPException(status, message)


class BatchRename(BaseModel):
    title: str


@app.patch("/api/batches/{batch_id}")
def rename_batch(batch_id: str, body: BatchRename, identity: Identity = Depends(teacher_identity)):
    try:
        title = service.rename_batch(batch_id, body.title, school_id=identity.school_id,
                                     owner_user_id=identity.user_id)
    except ValueError as error:
        raise _owned_error(error) from None
    return {"id": batch_id, "title": title}


@app.delete("/api/batches/{batch_id}")
def delete_batch(batch_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        service.delete_batch(batch_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise _owned_error(error) from None
    return Response(status_code=204)


@app.post("/api/batches/{batch_id}/pages")
async def append_pages(batch_id: str, request: Request, files: list[UploadFile] = File(...),
                       identity: Identity = Depends(teacher_identity)):
    uploads = [(f.filename or "image", await f.read()) for f in files]
    request.state.pages_submitted = len(uploads)
    _ensure_quota(len(uploads), identity)
    try:
        page_ids = service.add_pages(batch_id, uploads, school_id=identity.school_id,
                                     owner_user_id=identity.user_id)
    except ValueError as error:
        raise _owned_error(error) from None
    return {"ids": page_ids, "running": service.enqueue(batch_id)}


def _attachment(filename: str) -> str:
    ascii_name = filename.encode("ascii", "ignore").decode().replace('"', "") or "download"
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"


def _embed_example_images(report: dict) -> dict:
    """离线报告把典型错例截图内嵌为 data URL，单文件即可打开。"""
    images: dict[str, bytes | None] = {}
    for item in report.get("review_checklist", []):
        for example in item.get("examples", []):
            crop = example.get("crop")
            if not crop:
                continue
            page_id = item.get("page_id")
            if page_id not in images:
                images[page_id] = service.page_image_bytes(page_id) if page_id else None
            if not images[page_id]:
                continue
            try:
                data = crop_image(images[page_id], (crop["x"], crop["y"], crop["w"], crop["h"]))
            except ValueError:
                continue
            example["image"] = "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")
    return report


@app.get("/api/batches/{batch_id}/report")
def batch_report(batch_id: str, format: str = "json", identity: Identity = Depends(teacher_identity)):
    batch = _batch_or_404(batch_id, identity, read_only=True)
    student_names = roster.display_names(p.get("student_id") for p in batch.get("pages") or [])
    if format == "json":
        return service.batch_report(batch_id, student_names=student_names)
    if format not in {"html", "markdown"}:
        raise HTTPException(400, "format 仅支持 json、html、markdown")
    title = f"{batch['title']}·学情报告"
    report = _embed_example_images(service.batch_report(batch_id, student_names=student_names))
    if format == "html":
        content, media_type, ext = learning_report_html(report, title), "text/html; charset=utf-8", "html"
    else:
        content, media_type, ext = learning_report_markdown(report, title), "text/markdown; charset=utf-8", "md"
    return Response(content.encode("utf-8"), media_type=media_type,
                    headers={"Content-Disposition": _attachment(f"{safe_name(title)}.{ext}")})


def _marked_images(batch_id: str) -> list[tuple[str, bytes]]:
    try:
        return export_marked_images(service.combined_result(batch_id))
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.get("/api/batches/{batch_id}/export/images.zip")
def export_batch_zip(batch_id: str, identity: Identity = Depends(teacher_identity)):
    batch = _batch_or_404(batch_id, identity, read_only=True)
    data = zip_marked_images(_marked_images(batch_id))
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": _attachment(f"{safe_name(batch['title'])}-留痕图.zip")})


@app.get("/api/batches/{batch_id}/export/print.pdf")
def export_batch_pdf(batch_id: str, identity: Identity = Depends(teacher_identity)):
    batch = _batch_or_404(batch_id, identity, read_only=True)
    try:
        data = pdf_from_images(_marked_images(batch_id), title=batch["title"])
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return Response(data, media_type="application/pdf",
                    headers={"Content-Disposition": _attachment(f"{safe_name(batch['title'])}-整班打印.pdf"),
                             "Cache-Control": "private, no-store"})


class RetryRequest(BaseModel):
    allow_resubmit: bool = False


class JointRequest(BaseModel):
    page_ids: list[str]


@app.post("/api/pages/{page_id}/retry")
def retry_page(page_id: str, body: RetryRequest, identity: Identity = Depends(teacher_identity)):
    page = _page_or_404(page_id, identity)
    try:
        service.retry_page(page_id, allow_resubmit=body.allow_resubmit)
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    return {"running": service.enqueue(page["batch_id"])}


@app.post("/api/batches/{batch_id}/joint")
def grade_jointly(batch_id: str, body: JointRequest, identity: Identity = Depends(teacher_identity)):
    """多图联合批改：把几页合成一个任务（单题跨页），结果按页拆回。"""
    _batch_or_404(batch_id, identity)
    try:
        return service.grade_jointly(batch_id, body.page_ids, school_id=identity.school_id,
                                     owner_user_id=identity.user_id)
    except ValueError as error:
        code = 404 if "不存在" in str(error) else 409
        raise HTTPException(code, str(error)) from None


@app.get("/api/pages/{page_id}/image")
def page_image(page_id: str, identity: Identity = Depends(teacher_identity)):
    page = _page_or_404(page_id, identity, read_only=True)
    if page.get("image_path") and Path(page["image_path"]).is_file():
        return FileResponse(page["image_path"], headers={"Cache-Control": "private, no-store"})
    # 导入的历史结果没有原图文件，原图内嵌在结果里
    result = service.get_result(page_id) or {}
    for output in result.get("pages", []):
        header, _, data = (output.get("image_data_url") or "").partition(",")
        if header.startswith("data:image/") and data:
            try:
                return Response(base64.b64decode(data), media_type=header[5:].split(";")[0],
                                headers={"Cache-Control": "private, no-store"})
            except binascii.Error:
                break
    raise HTTPException(404, "原图不存在")


@app.get("/api/pages/{page_id}/crop")
def page_crop(page_id: str, x: float, y: float, w: float, h: float,
              max_size: int = Query(480, alias="max", ge=64, le=1600),
              identity: Identity = Depends(teacher_identity)):
    """按卷面坐标截取局部图片（典型错例、按题复核）。"""
    _page_or_404(page_id, identity, read_only=True)
    data = service.page_image_bytes(page_id)
    if not data:
        raise HTTPException(404, "原图不存在")
    try:
        crop = crop_image(data, (x, y, w, h), max_size=max_size)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return Response(crop, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@app.get("/api/pages/{page_id}/result")
def page_result(page_id: str, identity: Identity = Depends(teacher_identity)):
    page = _page_or_404(page_id, identity, read_only=True)
    result = service.get_result(page_id)
    if result is None:
        raise HTTPException(404, "本页尚无批改结果")
    pages = [{k: v for k, v in p.items() if k != "image_data_url"} for p in result.get("pages", [])]
    return {
        "page_id": page["id"],
        "name": page["name"],
        "status": page["status"],
        "revision": result.get("revision", 0),
        "stats": result.get("stats", {}),
        "profile": result.get("profile"),
        "review_summary": result.get("review_summary"),
        "llm_summary": result.get("llm_summary"),
        "essay_review": result.get("essay_review"),
        "essay_review_teacher": result.get("essay_review_teacher"),
        "pages": pages,
    }


class EssayReviewUpdate(BaseModel):
    total: float | None = None
    level: str | None = None
    comment: str | None = None
    dimensions: list[dict] = Field(default_factory=list)


@app.put("/api/pages/{page_id}/essay-review")
def save_essay_review(page_id: str, body: EssayReviewUpdate,
                      identity: Identity = Depends(teacher_identity)):
    """老师确认作文总分、分项分、等级与评语；AI 原建议保留用于对照。"""
    _page_or_404(page_id, identity)
    try:
        return service.save_essay_review(page_id, body.model_dump(exclude_unset=True))
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


class VerdictChange(BaseModel):
    """一次复核动作：改判（is_correct 为 true/false/"partial"/null=待定）、仅确认、写批语、改错因可任意组合。"""
    question_index: int
    answer_index: int
    is_correct: bool | str | None = None
    confirm: bool = False
    teacher_comment: str | None = None
    error_type: str | None = None


class MarkChange(BaseModel):
    question_index: int
    answer_index: int
    dx: float
    dy: float
    hidden: bool


class CanvasSave(BaseModel):
    page_index: int = 0
    expected_revision: int
    event_id: str
    annotations: list[dict] = Field(default_factory=list)
    verdicts: list[VerdictChange] = Field(default_factory=list)
    marks: list[MarkChange] = Field(default_factory=list)


@app.put("/api/pages/{page_id}/canvas")
def save_canvas(page_id: str, body: CanvasSave, identity: Identity = Depends(teacher_identity)):
    _page_or_404(page_id, identity)
    try:
        revision = service.save_canvas(
            page_id,
            body.page_index,
            body.expected_revision,
            body.annotations,
            [v.model_dump(exclude_unset=True) for v in body.verdicts],
            body.event_id,
            [m.model_dump() for m in body.marks],
        )
    except ValueError as error:
        status = 409 if "新的复核结果" in str(error) else 400
        raise HTTPException(status, str(error)) from None
    return {"revision": revision}


# ---------- 班级与名单 ----------

def _class_or_404(class_id: str, identity: Identity, *, owner: bool = False) -> dict:
    try:
        return roster.get_class(class_id, school_id=identity.school_id,
                                owner_user_id=identity.user_id if owner else None)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


def _student_or_404(student_id: str, identity: Identity, *, owner: bool = False) -> dict:
    try:
        return roster.get_student(student_id, school_id=identity.school_id,
                                  owner_user_id=identity.user_id if owner else None)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


def _describe_classes(classes: list[dict], identity: Identity) -> list[dict]:
    with app.state.auth._db() as db:
        rows = db.execute("""SELECT u.id, u.display_name FROM auth_users u
            JOIN auth_memberships m ON m.user_id=u.id WHERE m.school_id=?""", (identity.school_id,)).fetchall()
    names = {row["id"]: row["display_name"] for row in rows}
    return [{**cls, "owner_name": names.get(cls["owner_user_id"], "未知老师"),
             "can_edit": cls["owner_user_id"] == identity.user_id} for cls in classes]


class ClassCreate(BaseModel):
    name: str
    grade: str | None = None
    subject: str | None = None
    mode: str = "name"
    privacy_confirmed: bool = False


class ClassUpdate(BaseModel):
    name: str | None = None
    grade: str | None = None
    subject: str | None = None
    mode: str | None = None
    privacy_confirmed: bool | None = None


class StudentItem(BaseModel):
    name: str = ""
    student_no: str = ""
    alias: str = ""
    seat: str = ""


class StudentsReplace(BaseModel):
    items: list[StudentItem]
    append: bool = False


class StudentUpdate(BaseModel):
    name: str | None = None
    student_no: str | None = None
    alias: str | None = None
    seat: str | None = None
    active: bool | None = None


class BatchClass(BaseModel):
    class_id: str | None = None


class PageStudent(BaseModel):
    student_id: str | None = None


@app.get("/api/classes")
def list_classes(identity: Identity = Depends(teacher_identity)):
    mine_only = identity.role != "school_admin"
    classes = roster.list_classes(school_id=identity.school_id, owner_user_id=identity.user_id if mine_only else None)
    return _describe_classes(classes, identity)


@app.post("/api/classes")
def create_class(body: ClassCreate, identity: Identity = Depends(teacher_identity)):
    try:
        cls = roster.create_class(school_id=identity.school_id, owner_user_id=identity.user_id, **body.model_dump())
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return _describe_classes([cls], identity)[0]


@app.get("/api/classes/{class_id}")
def get_class(class_id: str, identity: Identity = Depends(teacher_identity)):
    return _describe_classes([_class_or_404(class_id, identity)], identity)[0]


@app.patch("/api/classes/{class_id}")
def update_class(class_id: str, body: ClassUpdate, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.update_class(class_id, body.model_dump(exclude_unset=True), school_id=identity.school_id,
                                   owner_user_id=identity.user_id)
    except ValueError as error:
        code = 404 if "不存在" in str(error) else 400
        raise HTTPException(code, str(error)) from None


@app.delete("/api/classes/{class_id}")
def delete_class(class_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        roster.delete_class(class_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None
    return {"ok": True}


@app.get("/api/classes/{class_id}/students")
def list_students(class_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.list_students(class_id, school_id=identity.school_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.post("/api/classes/{class_id}/students")
def replace_students(class_id: str, body: StudentsReplace, identity: Identity = Depends(teacher_identity)):
    _class_or_404(class_id, identity, owner=True)
    try:
        return roster.replace_students(class_id, [item.model_dump() for item in body.items], append=body.append,
                                       school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.post("/api/classes/{class_id}/students/import")
async def import_students(class_id: str, identity: Identity = Depends(teacher_identity),
                          append: bool = Form(False), text: str | None = Form(None),
                          file: UploadFile | None = File(None)):
    _class_or_404(class_id, identity, owner=True)
    data = await file.read() if file else None
    if data and len(data) > 2 * 1024 * 1024:
        raise HTTPException(400, "名单文件不能超过 2MB")
    try:
        return roster.import_students(class_id, text=text, filename=file.filename if file else None, data=data,
                                      append=append, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.patch("/api/students/{student_id}")
def update_student(student_id: str, body: StudentUpdate, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.update_student(student_id, body.model_dump(exclude_unset=True), school_id=identity.school_id,
                                     owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.delete("/api/students/{student_id}")
def delete_student(student_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        roster.delete_student(student_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None
    return {"ok": True}


@app.get("/api/classes/{class_id}/batches")
def class_batches(class_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.class_batches(class_id, school_id=identity.school_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.get("/api/classes/{class_id}/map")
def class_map(class_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.class_map(class_id, school_id=identity.school_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.get("/api/classes/{class_id}/gradebook")
def class_gradebook(class_id: str, limit: int = 10, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.class_gradebook(class_id, school_id=identity.school_id, limit=limit)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.get("/api/students/{student_id}/profile")
def student_profile(student_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.student_profile(student_id, school_id=identity.school_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.get("/api/students/{student_id}/mistakes")
def export_mistakes(student_id: str, format: str = "json", identity: Identity = Depends(teacher_identity)):
    student = _student_or_404(student_id, identity)
    profile = roster.student_profile(student_id, school_id=identity.school_id)
    name = safe_name(profile["student"]["display_name"])
    if format == "json":
        return profile
    if format == "html":
        html = mistakes_html(profile, roster.mistake_crops(profile))
        return Response(html.encode("utf-8"), media_type="text/html; charset=utf-8",
                        headers={"Content-Disposition": _attachment(f"错题本-{name}.html")})
    if format == "pdf":
        try:
            data = pdf_from_images(roster.mistake_images(student_id, school_id=identity.school_id),
                                   title=f"错题本 · {profile['student']['display_name']}")
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        return Response(data, media_type="application/pdf",
                        headers={"Content-Disposition": _attachment(f"错题本-{name}.pdf")})
    raise HTTPException(400, "format 只支持 json / html / pdf")


@app.get("/api/batches/{batch_id}/roster")
def batch_roster(batch_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        progress = roster.collection_progress(batch_id, school_id=identity.school_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None
    progress["class"] = roster.get_class(progress["class_id"], school_id=identity.school_id) if progress["class_id"] else None
    return progress


@app.put("/api/batches/{batch_id}/class")
def set_batch_class(batch_id: str, body: BatchClass, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.set_batch_class(batch_id, body.class_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        code = 404 if "不存在" in str(error) else 400
        raise HTTPException(code, str(error)) from None


@app.post("/api/batches/{batch_id}/roster/auto-bind")
def auto_bind(batch_id: str, identity: Identity = Depends(teacher_identity)):
    try:
        return roster.auto_bind(batch_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        code = 404 if "不存在" in str(error) else 400
        raise HTTPException(code, str(error)) from None


@app.put("/api/pages/{page_id}/student")
def set_page_student(page_id: str, body: PageStudent, identity: Identity = Depends(teacher_identity)):
    _page_or_404(page_id, identity)
    try:
        return roster.set_page_student(page_id, body.student_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.get("/api/batches/{batch_id}/export/by-student.zip")
def export_by_student(batch_id: str, identity: Identity = Depends(teacher_identity)):
    batch = _batch_or_404(batch_id, identity, read_only=True)
    try:
        images = roster.export_by_student(batch_id, _marked_images(batch_id), school_id=identity.school_id)
        data = zip_marked_images(images)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": _attachment(f"{safe_name(batch['title'])}-按学生.zip")})


# ---------- 标准答案批改 ----------

def _key_or_404(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except ValueError as error:
        raise HTTPException(404 if "不存在" in str(error) else 400, str(error)) from None


class PaperCreate(BaseModel):
    name: str
    edition: str | None = None


class TemplateBody(BaseModel):
    questions: list[dict]
    name: str | None = None
    edition: str | None = None


class GroupsBody(BaseModel):
    groups: list[dict]


class BindBody(BaseModel):
    paper_version_id: str


class BatchBody(BaseModel):
    batch_id: str


class PreviewBody(BaseModel):
    paper_version_id: str | None = None


class PublishBody(BaseModel):
    grading_run_id: str


@app.get("/api/papers")
def list_papers(identity: Identity = Depends(teacher_identity)):
    return templates.list_papers(school_id=identity.school_id, owner_user_id=identity.user_id)


@app.post("/api/papers")
def create_paper(body: PaperCreate, identity: Identity = Depends(teacher_identity)):
    return _key_or_404(templates.create_paper, name=body.name, edition=body.edition or "",
                      school_id=identity.school_id, owner_user_id=identity.user_id)


@app.get("/api/papers/{paper_id}")
def get_paper(paper_id: str, identity: Identity = Depends(teacher_identity)):
    scope = {"school_id": identity.school_id, "owner_user_id": identity.user_id}
    paper = _key_or_404(templates.get_paper, paper_id, **scope)
    paper["versions"] = templates.list_versions(paper_id, **scope)
    paper["latest_confirmed"] = templates.latest_confirmed(paper_id, **scope)
    return paper


@app.post("/api/papers/{paper_id}/versions")
def create_version(paper_id: str, body: TemplateBody, identity: Identity = Depends(teacher_identity)):
    doc = {"name": body.name, "edition": body.edition, "questions": body.questions}
    return _key_or_404(templates.create_draft, paper_id, doc, created_by=identity.user_id,
                       school_id=identity.school_id, owner_user_id=identity.user_id)


@app.post("/api/papers/{paper_id}/versions/from-batch")
def create_version_from_batch(paper_id: str, body: BatchBody, identity: Identity = Depends(teacher_identity)):
    """拍照上传的标准答案卷：先当普通批次识别，再把这个批次的识别结果导入为模板草稿。"""
    paper = _key_or_404(templates.get_paper, paper_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    try:
        with service._db() as db:
            service._owned_batch(db, body.batch_id, identity.school_id, identity.user_id)
            rows = db.execute("SELECT result FROM pages WHERE batch_id=? AND result IS NOT NULL ORDER BY position",
                              (body.batch_id,)).fetchall()
    except ValueError as error:
        raise HTTPException(404, str(error)) from None
    results = []
    for row in rows:
        try:
            results.append(json.loads(row["result"] or "null") or {})
        except (TypeError, ValueError):
            continue
    try:
        doc = template_from_results(paper, results)
        return _key_or_404(templates.create_draft, paper_id, doc, created_by=identity.user_id,
                           school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.post("/api/papers/{paper_id}/versions/{version_id}/confirm")
def confirm_version(paper_id: str, version_id: str, identity: Identity = Depends(teacher_identity)):
    current = _key_or_404(templates.get_version, version_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    if current["paper_id"] != paper_id:
        raise HTTPException(404, "模板版本不存在")
    try:
        return templates.confirm(paper_id, confirmed_by=identity.user_id,
                                 school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.post("/api/papers/parse-answers")
def parse_answers(body: dict, identity: Identity = Depends(teacher_identity)):
    """粘贴的答案文本 → 模板草稿槽位（纯解析，不落库）。"""
    return {"slots": parse_answer_text(str(body.get("text") or ""))}


@app.post("/api/batches/{batch_id}/answer-key/bind")
def bind_answer_key(batch_id: str, body: BindBody, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity)
    return _key_or_404(answer_keys.bind_template, batch_id, body.paper_version_id,
                       school_id=identity.school_id, owner_user_id=identity.user_id)


@app.get("/api/batches/{batch_id}/answer-key/submissions")
def list_submissions(batch_id: str, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity, read_only=True)
    return {"groups": answer_keys.list_submissions(batch_id), "suggested": answer_keys.suggest_groups(batch_id)}


@app.put("/api/batches/{batch_id}/answer-key/submissions")
def group_submissions(batch_id: str, body: GroupsBody, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity)
    return {"groups": _key_or_404(answer_keys.group_submissions, batch_id, body.groups,
                                  school_id=identity.school_id, owner_user_id=identity.user_id)}


@app.post("/api/batches/{batch_id}/answer-key/preview")
def preview_answer_key(batch_id: str, body: PreviewBody | None = None, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity)
    target = body.paper_version_id if body and body.paper_version_id else None
    return _key_or_404(answer_keys.preview, batch_id, school_id=identity.school_id,
                       owner_user_id=identity.user_id, paper_version_id=target)


@app.post("/api/batches/{batch_id}/answer-key/publish")
def publish_answer_key(batch_id: str, body: PublishBody, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity)
    try:
        return answer_keys.publish(batch_id, body.grading_run_id, school_id=identity.school_id,
                                   owner_user_id=identity.user_id)
    except ValueError as error:
        code = 409 if "输入已变化" in str(error) else 404 if "不存在" in str(error) else 400
        raise HTTPException(code, str(error)) from None


@app.get("/api/batches/{batch_id}/answer-key")
def current_answer_key(batch_id: str, identity: Identity = Depends(teacher_identity)):
    _batch_or_404(batch_id, identity, read_only=True)
    snapshot = answer_keys.current_snapshot(batch_id)
    return {"snapshot": snapshot}


# ---------- 延伸闭环：知识点树、家校沟通草稿、讲评课教案、个人资料、用量与额度 ----------

class MaterialBody(BaseModel):
    kind: str
    title: str
    body: str
    source_batch_id: str | None = None
    meta: dict | None = None


class MaterialPatch(BaseModel):
    title: str | None = None
    body: str | None = None


class DraftBody(BaseModel):
    style: str = "warm"
    include_praise: bool = True
    include_missing_names: bool = False
    polish: bool = False
    instructions: str = ""


class LessonPlanBody(BaseModel):
    duration: int = 40
    polish: bool = False
    instructions: str = ""


class MatchBody(BaseModel):
    subject: str
    grade: str | None = None
    labels: list[str]


class QuotaBody(BaseModel):
    scope: str
    id: str
    monthly_pages: int | None = None


@app.get("/api/knowledge/tree")
def get_knowledge_tree(subject: str, grade: str | None = None, identity: Identity = Depends(get_current_identity)):
    if subject not in ("math", "chinese", "english"):
        raise HTTPException(400, "subject 仅支持 math、chinese、english")
    stage = stage_of_grade(grade)
    return {"subject": subject, "grade": grade, "stage": stage, "nodes": knowledge_tree(subject, stage),
            "llm_available": llm_available()}


@app.post("/api/knowledge/match")
def match_knowledge(body: MatchBody, identity: Identity = Depends(get_current_identity)):
    """把自由文本知识点对到预置树；对不上的返回 None（保留原文）。"""
    return {"matches": match_labels(body.labels, body.subject, stage_of_grade(body.grade))}


def _materials_scope(identity: Identity, *, read_only: bool = False):
    school_id = None if identity.role == "platform_admin" else identity.school_id
    owner = None if identity.role in ("platform_admin", "school_admin") and read_only else identity.user_id
    return {"school_id": school_id, "owner_user_id": owner, "read_only": read_only}


@app.get("/api/materials")
def list_materials(kind: str | None = None, q: str | None = None, batch_id: str | None = None,
                   all: bool = False, identity: Identity = Depends(get_current_identity)):
    scope = _materials_scope(identity, read_only=all)
    return materials.list(kind=kind, q=q, source_batch_id=batch_id, **scope)


@app.post("/api/materials")
def create_material(body: MaterialBody, identity: Identity = Depends(get_current_identity)):
    if body.source_batch_id:
        _batch_or_404(body.source_batch_id, identity)
    try:
        return materials.create(body.kind, body.title, body.body, source_batch_id=body.source_batch_id, meta=body.meta,
                                school_id=identity.school_id, owner_user_id=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.get("/api/materials/{material_id}")
def get_material(material_id: str, identity: Identity = Depends(get_current_identity)):
    return _key_or_404(materials.get, material_id, **_materials_scope(identity, read_only=True))


@app.patch("/api/materials/{material_id}")
def update_material(material_id: str, body: MaterialPatch, identity: Identity = Depends(get_current_identity)):
    return _key_or_404(materials.update, material_id, title=body.title, body=body.body,
                       school_id=identity.school_id, owner_user_id=identity.user_id)


@app.delete("/api/materials/{material_id}")
def delete_material(material_id: str, identity: Identity = Depends(get_current_identity)):
    _key_or_404(materials.delete, material_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    return {"ok": True}


def _polished(text: str, body: DraftBody | LessonPlanBody, kind: str) -> tuple[str, bool]:
    if not body.polish:
        return text, False
    try:
        return polish(text, kind=kind, instructions=body.instructions), True
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.post("/api/batches/{batch_id}/communication/notice")
def batch_notice(batch_id: str, body: DraftBody, identity: Identity = Depends(teacher_identity)):
    """班级通报草稿：只生成、自动沉淀到「我的资料」，由老师复制后自行发送。"""
    batch = _batch_or_404(batch_id, identity)
    report = service.batch_report(batch_id)
    progress, submitted, missing, praise = batch_progress_and_praise(
        service, roster, batch, school_id=identity.school_id, owner_user_id=identity.user_id)
    draft = class_notice(batch, report, style=body.style, submitted=submitted, missing=missing, praise=praise,
                         include_praise=body.include_praise, include_missing_names=body.include_missing_names)
    text, polished = _polished(draft["text"], body, "班级通报")
    material = materials.create("notice", draft["title"], text, source_batch_id=batch_id, school_id=identity.school_id,
                                owner_user_id=identity.user_id, meta={"style": body.style, "polished": polished,
                                                                       "weak_points": draft["weak_points"]})
    return {**draft, "text": text, "polished": polished, "material_id": material["id"]}


@app.post("/api/students/{student_id}/communication/message")
def student_communication(student_id: str, body: DraftBody, identity: Identity = Depends(teacher_identity)):
    """个别沟通草稿：只引用该学生自己的作答证据。"""
    profile = _key_or_404(roster.student_profile, student_id, school_id=identity.school_id, owner_user_id=identity.user_id)
    draft = student_message(profile, style=body.style, teacher_name=identity.name)
    text, polished = _polished(draft["text"], body, "个别沟通")
    material = materials.create("message", draft["title"], text, school_id=identity.school_id, owner_user_id=identity.user_id,
                                meta={"style": body.style, "polished": polished, "student_id": student_id, "weak_points": draft["weak_points"]})
    return {**draft, "text": text, "polished": polished, "material_id": material["id"]}


@app.post("/api/batches/{batch_id}/lesson-plan")
def batch_lesson_plan(batch_id: str, body: LessonPlanBody, identity: Identity = Depends(teacher_identity)):
    """讲评课教案草稿：基于讲评清单与知识点树，自动沉淀到「我的资料」。"""
    batch = _batch_or_404(batch_id, identity)
    report = service.batch_report(batch_id)
    try:
        draft = review_lesson_plan(batch, report, duration=body.duration)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    text, polished = _polished(draft["text"], body, "讲评课教案")
    tree = match_labels(draft["knowledge_points"], batch.get("subject") or "math", stage_of_grade(batch.get("grade")))
    material = materials.create("lesson_plan", draft["title"], text, source_batch_id=batch_id, school_id=identity.school_id,
                                owner_user_id=identity.user_id,
                                meta={"duration": body.duration, "polished": polished, "knowledge_points": draft["knowledge_points"],
                                      "tree": tree})
    return {**draft, "text": text, "polished": polished, "tree": tree, "material_id": material["id"]}


@app.get("/api/usage")
def get_usage(month: str | None = None, identity: Identity = Depends(get_current_identity)):
    """本月用量与额度：老师看自己；学校管理员/平台管理员看全校（按老师拆分）。"""
    month = month or current_month()
    try:
        datetime.strptime(month, "%Y-%m")
    except ValueError:
        raise HTTPException(400, "month 格式应为 YYYY-MM") from None
    if identity.role == "teacher":
        summary = usage.summary(school_id=identity.school_id, owner_user_id=identity.user_id, month=month)
    else:
        names = {u["id"]: u.get("display_name") or u.get("username") for u in app.state.auth.list_users(identity)}
        summary = usage.summary(school_id=None if identity.role == "platform_admin" else identity.school_id,
                                owner_user_id=None, month=month, names=names)
    summary["school_quota"] = usage.summary(school_id=identity.school_id, owner_user_id=None, month=month)["quota"] if identity.school_id else None
    summary["llm_available"] = llm_available()
    return summary


@app.put("/api/admin/quota")
def set_quota(body: QuotaBody, identity: Identity = Depends(get_current_identity)):
    """月限额：平台管理员可设任何学校/老师；学校管理员只能设本校与本校老师；老师无权。"""
    if identity.role == "teacher":
        raise HTTPException(403, "只有管理员可以调整限额")
    if identity.role == "school_admin":
        allowed = {identity.school_id} if body.scope == "school" else {
            u["id"] for u in app.state.auth.list_users(identity)}
        if body.id not in allowed:
            raise HTTPException(404, "对象不存在")
    try:
        return usage.set_quota(scope=body.scope, target_id=body.id, monthly_pages=body.monthly_pages, updated_by=identity.user_id)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
