"""Versioned course notes and explicitly chosen, server-resolved source links."""

from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from . import course_notes, note_images
from .json_upload import LocalRoute
from .models import ErrorResponse, Text
from .study_time_api import Day


Kind = Literal["capture", "bookmark", "example", "scratch", "knowledge"]
Identifier = Annotated[UUID, Field(strict=False)]


class NoteFields(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)
    title: Text = Field(min_length=1)
    day: Day
    position: float = Field(ge=0)
    summary: Text
    theory: Text
    techniques: Text
    pitfalls: Text
    questions: Text
    reflection: Text
    next_step: Text


class NoteRef(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)
    kind: Kind
    id: Text
    module: Text
    topic: Text

    @model_validator(mode="after")
    def check_target(self):
        if self.kind == "knowledge":
            if self.id or not self.module or not self.topic:
                raise ValueError("请选择考点的模块和名称。")
        elif not self.id or self.module or self.topic:
            raise ValueError("请选择一个来源编号。")
        return self


class NoteSource(NoteRef):
    label: str
    excerpt: str
    url: str
    position: float | None
    missing: bool


class NoteBlock(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    id: Identifier
    kind: Literal["plain", "markdown", "formula", "image", "drawing", "table", "flow", "reference"]
    text: Text
    asset_id: Identifier | None
    ref: NoteRef | None

    @model_validator(mode="after")
    def check_target(self):
        if (self.kind in ("image", "drawing")) != (self.asset_id is not None):
            raise ValueError("仅图片和画稿块需要素材编号。")
        if (self.kind == "reference") != (self.ref is not None):
            raise ValueError("仅引用块需要引用来源。")
        return self


class NoteImageInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    id: Identifier
    data_base64: Text = Field(min_length=1, description="静态 JPEG、PNG 或 WebP 原图的裸 Base64，解码后最多 15 MiB。")


class NoteImage(BaseModel):
    id: UUID
    url: str
    mime: Literal["image/jpeg", "image/png", "image/webp"]
    size: int
    width: int
    height: int
    existing: bool


class CourseNoteInput(NoteFields):
    base_revision: int = Field(ge=0)
    refs: list[NoteRef]
    blocks: list[NoteBlock] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_body(self):
        if not self.title.strip():
            raise ValueError("请填写课程笔记标题。")
        if len({b.id for b in self.blocks}) != len(self.blocks):
            raise ValueError("同一篇笔记内的内容块编号不能重复。")
        return self


class CourseNote(NoteFields):
    id: str
    material_id: str
    material_title: str
    revision: int
    created_at: AwareDatetime = Field(strict=False)
    updated_at: AwareDatetime = Field(strict=False)
    refs: list[NoteSource]
    blocks: list[NoteBlock] = Field(default_factory=list)


class NoteSourceList(BaseModel):
    items: list[NoteSource]
    total: int


class CourseNoteList(BaseModel):
    items: list[CourseNote]
    total: int


class CourseNoteHistory(BaseModel):
    items: list[CourseNote]


def course_notes_router(path: Path):
    router = APIRouter(prefix="/api", tags=["课程总结笔记"])
    errors = {code: {"model": ErrorResponse, "description": message} for code, message in (
        (404, "找不到对应资料、笔记或来源"), (409, "版本或来源归属冲突"), (422, "输入、位置或引用无效"),
    )}

    @router.get("/materials/{material_id}/note-sources", response_model=NoteSourceList, responses=errors,
                operation_id="listNoteSources")
    def sources(material_id: str, kind: Kind, q: Text | None = None,
                offset: int = Query(0, ge=0, le=2**63-1), limit: int = Query(30, ge=1, le=100)):
        return course_notes.sources(path, material_id, kind, q, offset, limit)

    route = "/materials/{material_id}/notes/{note_id}"
    images = APIRouter(route_class=LocalRoute)
    image_errors = {**errors, 403: {"model": ErrorResponse, "description": "仅本机可访问"},
                    413: {"model": ErrorResponse, "description": "原图体积或像素数超限"}}

    @images.post(route + "/images", response_model=NoteImage, responses=image_errors, operation_id="uploadNoteImage")
    def upload_image(material_id: str, note_id: UUID, body: NoteImageInput):
        return note_images.upload(path, material_id, str(note_id), str(body.id), body.data_base64)

    @images.get(route + "/images/{asset_id}", response_class=Response, operation_id="getNoteImage",
                responses={**image_errors, 200: {"content": {
                    mime: {"schema": {"type": "string", "format": "binary"}}
                    for mime in ("image/jpeg", "image/png", "image/webp")
                }}})
    def get_image(material_id: str, note_id: UUID, asset_id: UUID):
        raw, mime = note_images.original(path, material_id, str(note_id), str(asset_id))
        return Response(content=raw, media_type=mime)

    router.include_router(images)

    @router.put(route, response_model=CourseNote, responses=errors, operation_id="saveCourseNote")
    def save(material_id: str, note_id: UUID, body: CourseNoteInput):
        return course_notes.save(path, material_id, str(note_id), body.model_dump(mode="json", exclude_unset=True))

    @router.get(route, response_model=CourseNote, responses=errors, operation_id="getCourseNote")
    def get(material_id: str, note_id: UUID):
        return course_notes.get(path, material_id, str(note_id))

    @router.get(route + "/history", response_model=CourseNoteHistory, responses=errors,
                operation_id="getCourseNoteHistory")
    def history(material_id: str, note_id: UUID):
        return course_notes.history(path, material_id, str(note_id))

    @router.get("/course-notes", response_model=CourseNoteList, responses=errors, operation_id="listCourseNotes")
    def listing(material_id: Text | None = None, q: Text | None = None, kind: Kind | None = None,
                ref_id: Text | None = None, module: Text | None = None, topic: Text | None = None,
                offset: int = Query(0, ge=0, le=2**63-1), limit: int = Query(30, ge=1, le=100)):
        return course_notes.listing(path, material_id, q, kind, ref_id, module, topic, offset, limit)

    return router
