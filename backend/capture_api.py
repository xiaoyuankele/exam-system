"""One-sentence capture, optional local analysis and explicit filing."""

from datetime import date
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.routing import APIRoute
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from . import captures
from .json_upload import limited_request
from .models import ErrorResponse, Text
from .study_time_api import Day


Status = Literal["pending", "filed", "skipped"]
AttachmentKind = Literal["image", "audio"]


class CaptureRoute(APIRoute):
    """Cap JSON before FastAPI buffers it, including requests sent in chunks."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def limited(request: Request):
            limit = 15 * 1024 * 1024 if request.method == "PUT" else 2 * 1024 * 1024
            return await handler(limited_request(request, limit, "速记请求过大，请缩小附件或分批处理。"))

        return limited


def _optional(**bounds):
    return Field(None, exclude_if=lambda value: value is None, **bounds)


class CaptureContext(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    kind: Literal["manual", "plan", "material", "knowledge", "practice", "review"]
    title: Text | None = _optional()
    module: Text | None = _optional()
    concept: Text | None = _optional()
    concept_id: Text | None = _optional()
    material_id: Text | None = _optional()
    position: float | None = _optional(ge=0)
    task_id: Text | None = _optional()
    question_id: Text | None = _optional()
    plan_item_id: Text | None = _optional()
    quote: Text | None = _optional()


class CaptureAttachment(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: AttachmentKind
    mime: Text = Field(max_length=150)
    data_base64: Text


class CaptureInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    day: Day
    text: Text = Field(max_length=10000)
    context: CaptureContext = Field(default_factory=lambda: CaptureContext(kind="manual"))
    attachment: CaptureAttachment | None = None

    @model_validator(mode="after")
    def not_empty(self):
        if not self.text.strip() and not self.attachment:
            raise ValueError("请填写速记或选择附件。")
        return self


class CaptureEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    module: Text = Field(min_length=1)
    concept: Text = Field(min_length=1)
    kind: Literal["note", "question", "tip", "reflection"]
    content: Text = Field(min_length=1, max_length=10000)


class CaptureSuggestion(BaseModel):
    module: str
    concept: str
    kind: Literal["note", "question", "tip", "reflection"]
    content: str
    reason: str
    origin: Literal["rule", "model"]


class Capture(BaseModel):
    id: UUID
    day: date
    source_missing: bool = Field(default=False, json_schema_extra={"readOnly": True})
    source_plan_day: date | None = Field(default=None, json_schema_extra={"readOnly": True},
                                         description="来源任务当前计划日，速记日期仍为 day。")
    text: str
    context: CaptureContext
    status: Status
    version: int
    created_at: AwareDatetime
    attachment_kind: AttachmentKind | None
    extracted_text: str
    suggestions: list[CaptureSuggestion]
    filed_entries: list[CaptureEntry] = Field(default_factory=list)
    duplicate_of: UUID | None
    concept_ids: list[str]
    notice: str


class CaptureList(BaseModel):
    items: list[Capture]


class CaptureAnalyze(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(strict=True, ge=0)


class CaptureResolveItem(CaptureAnalyze):
    id: UUID
    action: Literal["file", "skip", "restore"]
    entries: list[CaptureEntry] = Field(default_factory=list)

    @model_validator(mode="after")
    def check_entries(self):
        if (self.action == "file") != bool(self.entries):
            raise ValueError("只有归档需要填写一项或多项内容。")
        return self


class CaptureResolve(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[CaptureResolveItem] = Field(min_length=1)


def capture_router(path: Path):
    router = APIRouter(prefix="/api/learning/captures", tags=["学习速记"], route_class=CaptureRoute)
    errors = {code: {"model": ErrorResponse, "description": description} for code, description in (
        (404, "找不到记录、来源或附件"), (409, "记录或版本冲突"),
        (413, "附件或请求过大"), (422, "输入、来源或媒体无效"),
    )}

    @router.get("", response_model=CaptureList, operation_id="listCaptures", responses=errors)
    def listing(status: Status | None = None, day: Day | None = None, q: Text | None = None):
        return captures.listing(path, status, day, q)

    @router.post("/resolve", response_model=CaptureList, operation_id="resolveCaptures", responses=errors)
    def resolve(body: CaptureResolve):
        return captures.resolve(path, body.model_dump(mode="json")["items"])

    @router.put("/{id}", response_model=Capture, operation_id="saveCapture", responses=errors)
    def save(id: UUID, body: CaptureInput):
        return captures.save(path, str(id), body.model_dump(mode="json", exclude_none=True))

    @router.get("/{id}", response_model=Capture, operation_id="getCapture", responses=errors)
    def get(id: UUID):
        return captures.get(path, str(id))

    @router.get("/{id}/attachment", response_class=Response, operation_id="getCaptureAttachment",
                responses={**errors, 200: {"content": {mime: {"schema": {"type": "string", "format": "binary"}}
                                                       for mime in ("image/*", "audio/*")}}})
    def attachment(id: UUID):
        data, mime = captures.attachment(path, str(id))
        return Response(data, media_type=mime, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @router.post("/{id}/analyze", response_model=Capture, operation_id="analyzeCapture", responses=errors)
    def analyze(id: UUID, body: CaptureAnalyze):
        return captures.analyze(path, str(id), body.version)

    return router
