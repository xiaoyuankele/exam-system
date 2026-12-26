from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from . import materials
from .models import ErrorResponse, Text


class MaterialInfo(BaseModel):
    id: str
    title: str
    module: str
    course: str
    teacher: str
    chapter: str
    tags: list[str]
    metadata_revision: int = Field(ge=0)
    filename: str
    kind: Literal["pdf", "text", "video", "audio"]
    url: str
    size: int
    position: float
    updated_at: AwareDatetime
    transcript_status: Literal["empty", "running", "ready", "failed"]
    transcript_source: Literal["original", "manual", "machine"] | None = None
    transcript_revision: int = Field(ge=0)
    duration_seconds: float | None
    error: str | None
    segment_count: int


class MaterialImportResult(MaterialInfo):
    import_status: Literal["created", "existing"]


class MaterialList(BaseModel):
    materials: list[MaterialInfo]


class MaterialRevision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    base_revision: int = Field(ge=0)


class MaterialPatch(MaterialRevision):
    title: Text = Field(default_factory=str, min_length=1)
    module: Text = Field(default_factory=str)
    course: Text = Field(default_factory=str)
    teacher: Text = Field(default_factory=str)
    chapter: Text = Field(default_factory=str)
    tags: list[Text] = Field(default_factory=list)

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, tags):
        return list(dict.fromkeys(tag for tag in tags if tag))

    @model_validator(mode="after")
    def require_edit(self):
        if not self.model_fields_set - {"base_revision"}:
            raise ValueError("请至少选择一项资料信息。")
        return self


class MaterialBatchItem(MaterialRevision):
    id: Text = Field(min_length=1)


class MaterialBatchPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    items: list[MaterialBatchItem] = Field(min_length=1)
    module: Text

    @field_validator("items")
    @classmethod
    def unique_ids(cls, items):
        if len({item.id for item in items}) != len(items):
            raise ValueError("同一份资料只能选择一次。")
        return items


class MaterialPosition(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)
    position: float = Field(ge=0)


class MaterialBookmarkInput(MaterialPosition):
    note: Text
    concept_id: str | None = None


class MaterialBookmark(MaterialBookmarkInput):
    id: str


class MaterialSegment(BaseModel):
    position: float
    text: str


class MaterialDetail(BaseModel):
    material: MaterialInfo
    segments: list[MaterialSegment]
    bookmarks: list[MaterialBookmark]


class TranscriptInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Text = Field(min_length=1)
    base_revision: int = Field(strict=True, ge=0)


def materials_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/materials", tags=["课程与讲义"])
    invalid = {422: {"model": ErrorResponse, "description": "文件、定位或字幕格式无效"}}
    missing = {**invalid, 404: {"model": ErrorResponse, "description": "资料、原件、书签或概念不存在"}}
    conflicts = {**missing, 409: {"model": ErrorResponse, "description": "操作与资料类型或当前状态冲突"}}
    storage = {507: {"model": ErrorResponse, "description": "保存失败，请检查本机存储空间与权限"}}
    binary = {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}}

    @router.get("", response_model=MaterialList, operation_id="listMaterials")
    def list_materials():
        return materials.list_materials(path)

    @router.post("", response_model=MaterialImportResult, operation_id="uploadMaterial",
                 responses={**invalid, **storage, 415: {"model": ErrorResponse, "description": "不支持的资料格式"}},
                 openapi_extra={"requestBody": {"required": True, "content": binary}})
    async def upload(request: Request, filename: Annotated[str, Query(min_length=1)],
                     module: str = "未分类", title: str | None = None):
        return await materials.upload(path, request.stream(), filename, module, title)

    @router.patch("", response_model=MaterialList, operation_id="patchMaterials", responses=conflicts)
    def patch_batch(body: MaterialBatchPatch):
        revisions = {item.id: item.base_revision for item in body.items}
        return {"materials": materials.edit_metadata(path, revisions, {"module": body.module})}

    @router.patch("/{id}", response_model=MaterialInfo, operation_id="patchMaterial", responses=conflicts)
    def patch_one(id: str, body: MaterialPatch):
        fields = body.model_dump(exclude_unset=True, exclude={"base_revision"})
        return materials.edit_metadata(path, {id: body.base_revision}, fields)[0]

    @router.get("/{id}", response_model=MaterialDetail, responses=missing, operation_id="getMaterial")
    def detail(id: str):
        return materials.detail(path, id)

    @router.get("/{id}/file", response_class=FileResponse, operation_id="getMaterialFile",
                responses={**missing, 200: {"content": binary}, 206: {"content": binary},
                           416: {"description": "请求的文件范围无效"}})
    @router.head("/{id}/file", include_in_schema=False)
    def file(id: str):
        original, info = materials.original(path, id)
        return FileResponse(original, media_type=info["mime"], filename=info["filename"],
                            content_disposition_type="inline", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"})

    @router.put("/{id}/position", status_code=204, response_class=Response, responses=missing,
                operation_id="saveMaterialPosition")
    def position(id: str, body: MaterialPosition):
        materials.save_position(path, id, body.position)

    @router.put("/{id}/bookmarks/{uuid}", status_code=204, response_class=Response,
                responses=conflicts, operation_id="saveMaterialBookmark")
    def bookmark(id: str, uuid: UUID, body: MaterialBookmarkInput):
        materials.save_bookmark(path, id, str(uuid), body.position, body.note, body.concept_id)

    @router.delete("/{id}/bookmarks/{uuid}", status_code=204, response_class=Response,
                   responses=missing, operation_id="deleteMaterialBookmark")
    def delete_bookmark(id: str, uuid: UUID):
        materials.delete_bookmark(path, id, str(uuid))

    @router.put("/{id}/transcript", response_model=MaterialInfo, responses={**conflicts, **storage},
                operation_id="saveMaterialTranscript")
    def transcript(id: str, body: TranscriptInput):
        return materials.save_transcript(path, id, body.text, body.base_revision)

    @router.post("/{id}/transcribe", response_model=MaterialInfo, responses=conflicts,
                 operation_id="transcribeMaterial")
    def transcribe(id: str, request: Request):
        return request.app.state.transcriber.start(id)

    return router
