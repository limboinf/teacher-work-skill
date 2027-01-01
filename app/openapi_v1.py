"""面向外部集成的版本化接口 /api/v1/*：创建批次、查状态、拉结果与错题汇总、下载留痕图、Webhook 管理。

与 Web 前端用的 /api/* 共用同一套服务层与鉴权（个人 Token 或浏览器会话），但这里承诺：
- 路径带版本号，破坏性变更只会出现在 /api/v2；
- 响应带 schema_version（见 app/schemas.py），同一大版本内只追加可选字段；
- 每个响应都有 Pydantic 模型，OpenAPI 文档由它们生成（/api/docs）。
"""
from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from .auth import Identity, get_current_identity
from .report_exports import export_marked_images, safe_name, zip_marked_images
from .schemas import (GRADING_RESULT_SCHEMA_VERSION, REPORT_SCHEMA_VERSION, SCHEMAS, V1Batch, V1Delivery, V1Page,
                      V1Report, V1Result, V1Webhook)
from .usage import QuotaExceeded
from .webhooks import EVENTS

TERMINAL_FAIL = {"failed", "uncertain"}
WAITING = {"pending", "submitting", "polling", "timeout", "joint_wait"}


def status_of(*, total: int, done: int, failed: int, pending: int, running: bool = False) -> str:
    """pending 排队中 / running 批改中 / done 全部完成 / partial 部分失败 / failed 全部失败。"""
    if pending > 0:
        return "running" if running else "pending"
    if total == 0:
        return "pending"
    if failed == total:
        return "failed"
    return "partial" if failed else "done"


class WebhookBody(BaseModel):
    url: str
    events: list[str] | None = None


class ActiveBody(BaseModel):
    active: bool


def create_v1_router(service, webhooks, usage) -> APIRouter:
    router = APIRouter(prefix="/api/v1", tags=["v1"])

    def owned_batch(batch_id: str, identity: Identity) -> dict:
        try:
            return service.get_batch(batch_id, school_id=identity.school_id, owner_user_id=identity.user_id)
        except ValueError as error:
            raise HTTPException(404, str(error)) from None

    def describe(batch: dict) -> V1Batch:
        return V1Batch(id=batch["id"], title=batch["title"], created_at=batch["created_at"],
                       status=status_of(total=batch["total"], done=batch["done"], failed=batch["failed"], pending=batch["pending"]),
                       total=batch["total"], done=batch["done"], failed=batch["failed"], pending=batch["pending"],
                       subject=batch.get("subject"), grade=batch.get("grade"), grading_mode=batch.get("grading_mode"))

    def page_model(page: dict) -> V1Page:
        return V1Page(id=page["id"], position=page["position"], name=page["name"], status=page["status"], error=page.get("error"),
                      question_count=page.get("question_count"),
                      image_url=f"/api/v1/pages/{page['id']}/image", marked_image_url=f"/api/v1/pages/{page['id']}/marked")

    @router.get("/schema")
    def schemas():
        """批改结果与学情报告的 JSON Schema（带 schema_version），供客户端做兼容校验。"""
        return {"versions": {"result": GRADING_RESULT_SCHEMA_VERSION, "report": REPORT_SCHEMA_VERSION},
                "schemas": SCHEMAS, "webhook_events": list(EVENTS)}

    @router.post("/batches", response_model=V1Batch, status_code=201, summary="创建批次并开始批改")
    async def create_batch(
        files: list[UploadFile] = File(...), title: str = Form(""), subject: str = Form(""), grade: str = Form(""),
        task_type: str = Form("general"), step_correction: bool | None = Form(None), essay_full_score: int | None = Form(None),
        webhook_url: str | None = Form(None),
        identity: Identity = Depends(get_current_identity),
    ):
        uploads = [(f.filename or "image", await f.read()) for f in files]
        try:
            usage.ensure_capacity(school_id=identity.school_id, owner_user_id=identity.user_id, additional_pages=len(uploads))
            batch_id = service.create_batch(title, uploads, subject=subject or None, grade=grade or None, task_type=task_type,
                                            essay_full_score=essay_full_score, step_correction=step_correction,
                                            school_id=identity.school_id, owner_user_id=identity.user_id)
        except QuotaExceeded as error:
            raise HTTPException(402, str(error)) from None
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        if webhook_url:
            try:
                existing = next((e for e in webhooks.list(school_id=identity.school_id, owner_user_id=identity.user_id)
                                 if e["url"] == webhook_url.strip() and e["active"]), None)
                if existing is None:
                    webhooks.create(webhook_url, list(EVENTS), school_id=identity.school_id, owner_user_id=identity.user_id)
            except ValueError as error:
                raise HTTPException(400, str(error)) from None
        running = service.enqueue(batch_id)
        out = describe(owned_batch(batch_id, identity))
        if running and out.status == "pending":
            out.status = "running"
        return out

    @router.get("/batches", response_model=list[V1Batch], summary="列出自己的批次")
    def list_batches(identity: Identity = Depends(get_current_identity)):
        return [describe(b) for b in service.list_batches(school_id=identity.school_id, owner_user_id=identity.user_id)]

    @router.get("/batches/{batch_id}", response_model=V1Batch, summary="批次状态")
    def get_batch(batch_id: str, identity: Identity = Depends(get_current_identity)):
        batch = owned_batch(batch_id, identity)
        out = describe(batch)
        out.status = status_of(total=out.total, done=out.done, failed=out.failed, pending=out.pending,
                               running=any(p["status"] in ("submitting", "polling") for p in batch["pages"]))
        return out

    @router.get("/batches/{batch_id}/pages", response_model=list[V1Page], summary="批次的页面列表")
    def list_pages(batch_id: str, identity: Identity = Depends(get_current_identity)):
        return [page_model(p) for p in owned_batch(batch_id, identity)["pages"]]

    @router.get("/batches/{batch_id}/result", response_model=V1Result, summary="合并后的批改结果（带 schema_version）")
    def get_result(batch_id: str, identity: Identity = Depends(get_current_identity)):
        batch = owned_batch(batch_id, identity)
        result = service.combined_result(batch_id)
        result.setdefault("schema_version", GRADING_RESULT_SCHEMA_VERSION)
        return V1Result(schema_version=result["schema_version"], batch_id=batch_id, title=batch["title"],
                        pages=[page_model(p) for p in batch["pages"]], result=result,
                        report_url=f"/api/v1/batches/{batch_id}/report")

    @router.get("/batches/{batch_id}/report", response_model=V1Report, summary="学情报告与错题汇总")
    def get_report(batch_id: str, identity: Identity = Depends(get_current_identity)):
        batch = owned_batch(batch_id, identity)
        report = service.batch_report(batch_id)
        groups: dict[str | None, dict] = {}
        for item in report.get("wrong_answers") or []:
            for label in item.get("knowledge_points") or [None]:
                entry = groups.setdefault(label, {"knowledge_point": label, "wrong": 0, "references": []})
                entry["wrong"] += 0.5 if item.get("partial") else 1
                reference = item["reference"].rsplit("·作答", 1)[0]
                if reference not in entry["references"]:
                    entry["references"].append(reference)
        mistakes = sorted(groups.values(), key=lambda g: (-g["wrong"], g["knowledge_point"] or ""))
        return V1Report(schema_version=report.get("schema_version", REPORT_SCHEMA_VERSION), batch_id=batch_id, title=batch["title"],
                        accuracy=report.get("accuracy"), totals=report.get("totals") or {},
                        knowledge_points=report.get("knowledge_points") or [], mistakes=mistakes,
                        questions=report.get("questions") or [], review_checklist=report.get("review_checklist") or [], recommendations=report.get("recommendations") or [])

    @router.get("/batches/{batch_id}/export/images.zip", summary="整批留痕图 ZIP")
    def export_zip(batch_id: str, identity: Identity = Depends(get_current_identity)):
        batch = owned_batch(batch_id, identity)
        try:
            payload = zip_marked_images(export_marked_images(service.combined_result(batch_id)))
        except Exception as error:
            raise HTTPException(503, f"留痕图导出暂不可用：{error}") from None
        return Response(payload, media_type="application/zip",
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(safe_name(batch['title']))}.zip"})

    def page_batch(page_id: str, identity: Identity) -> dict:
        try:
            batch = service.get_page(page_id)["batch_id"]
        except ValueError as error:
            raise HTTPException(404, str(error)) from None
        return owned_batch(batch, identity)

    @router.get("/pages/{page_id}/image", summary="页面原图")
    def page_image(page_id: str, identity: Identity = Depends(get_current_identity)):
        page_batch(page_id, identity)
        data = service.page_image_bytes(page_id)
        if data is None:
            raise HTTPException(404, "原图不存在")
        return Response(data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})

    @router.get("/pages/{page_id}/marked", summary="页面留痕图（批注渲染后的 PNG）")
    def page_marked(page_id: str, identity: Identity = Depends(get_current_identity)):
        batch = page_batch(page_id, identity)
        index = next((i for i, p in enumerate(batch["pages"]) if p["id"] == page_id), None)
        try:
            images = export_marked_images(service.combined_result(batch["id"]))
        except Exception as error:
            raise HTTPException(503, f"留痕图导出暂不可用：{error}") from None
        if index is None or index >= len(images):
            raise HTTPException(404, "留痕图不存在")
        name, data = images[index]
        return Response(data, media_type="image/png",
                        headers={"Content-Disposition": f"inline; filename*=UTF-8''{quote(safe_name(name))}.png",
                                 "Cache-Control": "private, no-store"})

    # ---- Webhook ----
    @router.get("/webhooks", response_model=list[V1Webhook], response_model_exclude_none=True, summary="列出自己的 Webhook")
    def list_webhooks(identity: Identity = Depends(get_current_identity)):
        return webhooks.list(school_id=identity.school_id, owner_user_id=identity.user_id)

    @router.post("/webhooks", response_model=V1Webhook, status_code=201, summary="登记 Webhook（secret 只返回这一次）")
    def create_webhook(body: WebhookBody, identity: Identity = Depends(get_current_identity)):
        try:
            return webhooks.create(body.url, body.events, school_id=identity.school_id, owner_user_id=identity.user_id)
        except ValueError as error:
            raise HTTPException(400, str(error)) from None

    @router.delete("/webhooks/{endpoint_id}", summary="删除 Webhook")
    def delete_webhook(endpoint_id: str, identity: Identity = Depends(get_current_identity)):
        try:
            webhooks.delete(endpoint_id, school_id=identity.school_id, owner_user_id=identity.user_id)
        except ValueError as error:
            raise HTTPException(404, str(error)) from None
        return {"ok": True}

    @router.post("/webhooks/{endpoint_id}/active", response_model=V1Webhook, response_model_exclude_none=True,
                 summary="启用 / 停用 Webhook")
    def set_webhook_active(endpoint_id: str, body: ActiveBody, identity: Identity = Depends(get_current_identity)):
        try:
            return webhooks.set_active(endpoint_id, body.active, school_id=identity.school_id, owner_user_id=identity.user_id)
        except ValueError as error:
            raise HTTPException(404, str(error)) from None

    @router.get("/webhooks/deliveries", response_model=list[V1Delivery], summary="投递记录")
    def list_deliveries(endpoint_id: str | None = None, identity: Identity = Depends(get_current_identity)):
        return webhooks.deliveries(endpoint_id=endpoint_id, school_id=identity.school_id, owner_user_id=identity.user_id)

    @router.post("/deliveries/{delivery_id}/retry", summary="重试一条投递")
    def retry_delivery(delivery_id: str, identity: Identity = Depends(get_current_identity)):
        try:
            webhooks.retry(delivery_id, school_id=identity.school_id, owner_user_id=identity.user_id)
        except ValueError as error:
            raise HTTPException(404, str(error)) from None
        return {"ok": True}

    return router
