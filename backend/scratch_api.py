"""Local archive of daily, ungraded scratch work."""

from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from . import scratch
from .json_upload import LocalRoute
from .models import ErrorResponse, Text
from .study_time_api import Day


class ScratchBatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    day: Day
    topic: Text = ""
    module: Text = ""
    tags: list[Text] = Field(default_factory=list)

    @field_validator("topic", "module")
    @classmethod
    def strip_field(cls, value):
        return value.strip()

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, tags):
        return list(dict.fromkeys(t.strip() for t in tags if t.strip()))


class ScratchUpload(ScratchBatch):
    id: UUID = Field(strict=False)
    data_base64: Text = Field(min_length=1, description="单张原图的裸 Base64，解码后不超过 15 MiB。")


class ScratchRevision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    base_revision: int = Field(ge=0)


class ScratchPatch(ScratchBatch, ScratchRevision):
    day: Day = Field(default_factory=date.today)
    note: Text = Field(default_factory=str)
    next_step: Text = Field(default_factory=str)
    corrected_text: Text = Field(default_factory=str)
    reviewed: bool = False
    question_id: Text | None = Field(None, min_length=1)
    concept_id: Text | None = Field(None, min_length=1)

    @model_validator(mode="after")
    def check_update(self):
        if not self.model_fields_set - {"base_revision"}:
            raise ValueError("至少提供一项改动。")
        return self


class Sheet(BaseModel):
    id: UUID
    day: date
    topic: str
    module: str
    tags: list[str]
    note: str
    next_step: str
    ocr_text: str
    corrected_text: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    image_url: str
    thumbnail_url: str
    reviewed: bool
    revision: int
    ocr_status: Literal["pending", "ready", "failed"]
    ocr_notice: str
    question_id: str | None
    concept_id: str | None


class ScratchResult(BaseModel):
    item: Sheet
    existing: bool


class ScratchList(BaseModel):
    items: list[Sheet]
    total: int
    reviewed_count: int
    topics: list[str]
    modules: list[str]


class ScratchExport(BaseModel):
    schema_version: Literal[1]
    items: list[Sheet]
    total: int


class ScratchTransfer(BaseModel):
    id: UUID
    url: str
    qr_url: str
    expires_at: AwareDatetime


def _filters(start: Day | None = None, end: Day | None = None, topic: Text | None = None,
             module: Text | None = None, q: Text | None = None, reviewed: bool | None = None):
    return dict(start=start, end=end, topic=topic, module=module, q=q, reviewed=reviewed)


Filters = Annotated[dict, Depends(_filters)]


def scratch_router(path: Path):
    router = APIRouter(prefix="/api/scratch", tags=["每日演草纸"], route_class=LocalRoute)
    errors = {code: {"model": ErrorResponse, "description": desc} for code, desc in (
        (403, "仅限本机访问"), (404, "记录或关联不存在"), (409, "记录版本、日期或上传编号冲突"),
        (413, "文件或请求过大"), (422, "无效的图片、筛选条件或记录字段"),
    )}

    @router.post("", response_model=ScratchResult, operation_id="uploadScratch", responses=errors)
    def upload(body: ScratchUpload):
        fields = body.model_dump(mode="json", exclude={"id", "data_base64"})
        return scratch.upload(path, str(body.id), fields, body.data_base64)

    @router.get("", response_model=ScratchList, operation_id="listScratch", responses=errors)
    def listing(filters: Filters, offset: int = Query(0, ge=0, le=2**63-1), limit: int = Query(30, ge=1, le=100)):
        return scratch.listing(path, filters, offset, limit)

    @router.get("/export", response_model=ScratchExport, operation_id="exportScratch", responses=errors)
    def export(response: Response, filters: Filters):
        response.headers["Content-Disposition"] = 'attachment; filename="scratch.json"'
        return scratch.export(path, filters)

    @router.post("/transfer", response_model=ScratchTransfer, operation_id="startScratchTransfer",
                 responses={**errors, 503: {"model": ErrorResponse, "description": "本机暂时无法开启手机传图"}})
    def start_transfer(body: ScratchBatch, request: Request):
        return request.app.state.scratch_transfers.start_scratch(body.model_dump(mode="json"))

    @router.delete("/transfer/{id}", status_code=204, response_class=Response, operation_id="stopScratchTransfer",
                   responses=errors)
    def stop_transfer(id: UUID, request: Request):
        request.app.state.scratch_transfers.stop(transfer_id=str(id))
        return Response(status_code=204)

    @router.get("/{id}", response_model=Sheet, operation_id="getScratch", responses=errors)
    def detail(id: UUID):
        return scratch.get(path, str(id))

    @router.patch("/{id}", response_model=Sheet, operation_id="patchScratch", responses=errors)
    def edit(id: UUID, body: ScratchPatch):
        fields = body.model_dump(mode="json", exclude_unset=True, exclude={"base_revision"})
        return scratch.edit(path, str(id), body.base_revision, fields)

    @router.post("/{id}/extract", response_model=Sheet, operation_id="extractScratch", responses=errors)
    def extract(id: UUID, body: ScratchRevision):
        return scratch.extract(path, str(id), body.base_revision)

    images = {mime: {"schema": {"type": "string", "format": "binary"}}
              for mime in ("image/jpeg", "image/png", "image/webp")}

    @router.get("/{id}/image", response_class=Response, operation_id="getScratchImage",
                responses={**errors, 200: {"content": images}})
    def original(id: UUID):
        raw, mime = scratch.image(path, str(id))
        return Response(raw, media_type=mime)

    @router.get("/{id}/thumbnail", response_class=Response, operation_id="getScratchThumbnail",
                responses={**errors, 200: {"content": {"image/jpeg": images["image/jpeg"]}}})
    def thumbnail(id: UUID):
        return Response(scratch.thumbnail(path, str(id)), media_type="image/jpeg")

    return router
