from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from . import materials
from .models import ErrorResponse, Text


class MaterialInfo(BaseModel):
    id: str
    title: str
    module: str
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


class MaterialList(BaseModel):
    materials: list[MaterialInfo]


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

    @router.post("", response_model=MaterialInfo, operation_id="uploadMaterial",
                 responses={**invalid, **storage, 415: {"model": ErrorResponse, "description": "不支持的资料格式"}},
                 openapi_extra={"requestBody": {"required": True, "content": binary}})
    async def upload(request: Request, filename: Annotated[str, Query(min_length=1)],
                     module: str = "未分类", title: str | None = None):
        return await materials.upload(path, request.stream(), filename, module, title)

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
                            content_disposition_type="inline", headers={"X-Content-Type-Options": "nosniff"})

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
