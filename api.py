"""Web 前端使用的 HTTP 接口；业务规则全部留在 BatchService。

启动：.venv/bin/uvicorn api:app --port 8765
"""

from __future__ import annotations

import base64
import binascii
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from batch_service import BatchService
from homework_marker import load_dotenv

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

service = BatchService(ROOT / "reports" / "workbench")
app = FastAPI(title="批改台 API")


def _public_page(page: dict) -> dict:
    """不向浏览器暴露服务器文件路径。"""
    return {k: v for k, v in page.items() if k != "image_path"}


def _batch_or_404(batch_id: str) -> dict:
    try:
        return service.get_batch(batch_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


def _page_or_404(page_id: str) -> dict:
    try:
        return service.get_page(page_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from None


@app.get("/api/batches")
def list_batches():
    return service.list_batches()


@app.post("/api/batches")
async def create_batch(
    files: list[UploadFile] = File(...),
    title: str = Form(""),
    step_correction: bool = Form(True),
):
    uploads = [(f.filename or "image", await f.read()) for f in files]
    try:
        batch_id = service.create_batch(title, uploads, step_correction=step_correction)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    service.start(batch_id)
    return {"id": batch_id}


@app.get("/api/batches/{batch_id}")
def get_batch(batch_id: str):
    batch = _batch_or_404(batch_id)
    return {
        **batch,
        "pages": [_public_page(p) for p in batch["pages"]],
        "running": service.is_running(batch_id),
    }


@app.post("/api/batches/{batch_id}/start")
def start_batch(batch_id: str):
    _batch_or_404(batch_id)
    return {"running": service.start(batch_id)}


class RetryRequest(BaseModel):
    allow_resubmit: bool = False


@app.post("/api/pages/{page_id}/retry")
def retry_page(page_id: str, body: RetryRequest):
    page = _page_or_404(page_id)
    try:
        service.retry_page(page_id, allow_resubmit=body.allow_resubmit)
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    return {"running": service.start(page["batch_id"])}


@app.get("/api/pages/{page_id}/image")
def page_image(page_id: str):
    page = _page_or_404(page_id)
    if page.get("image_path") and Path(page["image_path"]).is_file():
        return FileResponse(page["image_path"], headers={"Cache-Control": "max-age=86400"})
    # 导入的历史结果没有原图文件，原图内嵌在结果里
    result = service.get_result(page_id) or {}
    for output in result.get("pages", []):
        header, _, data = (output.get("image_data_url") or "").partition(",")
        if header.startswith("data:image/") and data:
            try:
                return Response(base64.b64decode(data), media_type=header[5:].split(";")[0])
            except binascii.Error:
                break
    raise HTTPException(404, "原图不存在")


@app.get("/api/pages/{page_id}/result")
def page_result(page_id: str):
    page = _page_or_404(page_id)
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
        "pages": pages,
    }


class VerdictChange(BaseModel):
    question_index: int
    answer_index: int
    is_correct: bool | None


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
def save_canvas(page_id: str, body: CanvasSave):
    _page_or_404(page_id)
    try:
        revision = service.save_canvas(
            page_id,
            body.page_index,
            body.expected_revision,
            body.annotations,
            [v.model_dump() for v in body.verdicts],
            body.event_id,
            [m.model_dump() for m in body.marks],
        )
    except ValueError as error:
        status = 409 if "新的复核结果" in str(error) else 400
        raise HTTPException(status, str(error)) from None
    return {"revision": revision}
