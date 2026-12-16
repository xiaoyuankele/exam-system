from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool

from . import paper
from .models import ErrorResponse, Text


class PaperRegion(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)
    question_id: Text
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)
    note: Text = ""

    @model_validator(mode="after")
    def check_bounds(self):
        if self.x + self.width > 1 or self.y + self.height > 1:
            raise ValueError("选区超出原图。")
        return self


class PageRegions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    regions: list[PaperRegion]
    base_revision: str = Field(min_length=1)


class PaperPage(BaseModel):
    id: UUID
    url: str
    filename: str
    regions: list[PaperRegion]
    revision: str


class PaperPages(BaseModel):
    pages: list[PaperPage]


class PaperTransfer(BaseModel):
    url: str
    qr_url: str
    expires_at: AwareDatetime


class RecognitionCandidate(BaseModel):
    question_id: str
    option_id: str


class PaperRecognition(BaseModel):
    text: str
    candidates: list[RecognitionCandidate]


def paper_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/tasks/{task_id}", tags=["纸上作答"])
    errors = {
        404: {"model": ErrorResponse, "description": "任务或答卷页不存在"},
        409: {"model": ErrorResponse, "description": "任务类型、交卷状态、图片内容或批注版本冲突"},
        422: {"model": ErrorResponse, "description": "文件、区域或题目归属无效"},
    }
    optional = {**errors, 503: {"model": ErrorResponse, "description": "本机暂无法使用该功能"}}
    types = ("image/jpeg", "image/png", "image/webp")
    images = {mime: {"schema": {"type": "string", "format": "binary"}} for mime in types}

    @router.get("/pages", response_model=PaperPages, responses=errors, operation_id="getPaperPages")
    def pages(task_id: str):
        return paper.list_pages(path, task_id)

    @router.get("/pages/{page_id}", response_class=Response, operation_id="getPaperImage",
                responses={**errors, 200: {"content": images}})
    def image(task_id: str, page_id: UUID):
        raw, mime = paper.image(path, task_id, str(page_id))
        return Response(raw, media_type=mime, headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @router.put("/pages/{page_id}", response_model=PaperPage, operation_id="savePaperPage",
                responses={**errors, 413: {"model": ErrorResponse, "description": "超过图片限制"}},
                openapi_extra={"requestBody": {"required": True, "content": images}})
    async def save_page(task_id: str, page_id: UUID, request: Request, filename: str | None = None):
        raw = bytearray()
        async for chunk in request.stream():
            paper.check_size(len(raw) + len(chunk))
            raw.extend(chunk)
        return await run_in_threadpool(paper.save_page, path, task_id, str(page_id), bytes(raw), filename)

    @router.put("/pages/{page_id}/regions", response_model=PaperPage, responses=errors,
                operation_id="savePaperRegions")
    def save_regions(task_id: str, page_id: UUID, body: PageRegions):
        return paper.save_regions(path, task_id, str(page_id), body.model_dump()["regions"], body.base_revision)

    @router.delete("/pages/{page_id}", status_code=204, response_class=Response,
                   responses=errors, operation_id="deletePaperPage")
    def delete_page(task_id: str, page_id: UUID, base_revision: str = Query(min_length=1)):
        paper.delete_page(path, task_id, str(page_id), base_revision)

    @router.post("/transfer", response_model=PaperTransfer, responses=optional, operation_id="startPaperTransfer")
    def start_transfer(task_id: str, request: Request):
        return request.app.state.transfers.start(task_id)

    @router.delete("/transfer", status_code=204, response_class=Response,
                   responses=errors, operation_id="stopPaperTransfer")
    def stop_transfer(task_id: str, request: Request):
        request.app.state.transfers.stop(task_id)

    @router.post("/pages/{page_id}/recognize", response_model=PaperRecognition,
                 responses=optional, operation_id="recognizePaperPage")
    def recognize(task_id: str, page_id: UUID):
        return paper.recognize(path, task_id, str(page_id))

    return router
