"""Local-only drawing hosts, vector scene and raster endpoints."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import artworks
from .exam_store import StoreError
from .json_upload import LocalRoute
from .models import ErrorResponse, Text


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class ArtworkOwner(Strict):
    kind: Literal["note", "example", "capture", "review"]
    id: Text = Field(min_length=1)
    material_id: Text | None = None
    question_id: Text | None = None

    @model_validator(mode="after")
    def valid_key(self):
        if self.kind == "note":
            self.id = str(UUID(self.id))
            if not self.material_id:
                raise ValueError("请指定笔记所属资料。")
        if self.kind == "review":
            if not self.question_id or self.material_id is not None:
                raise ValueError("请指定已交卷的复盘题目。")
        elif self.question_id is not None:
            raise ValueError("只有复盘使用题目编号。")
        if not self.id.strip() or any(v is not None and not v.strip() for v in (self.material_id, self.question_id)):
            raise ValueError("请核对来源编号。")
        return self


class ArtworkSource(Strict):
    material_id: Text = Field(min_length=1)
    page: int = Field(ge=1)
    x: float = Field(ge=0, lt=1)
    y: float = Field(ge=0, lt=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def bounds(self):
        if self.x + self.width > 1 + 1e-12 or self.y + self.height > 1 + 1e-12:
            raise ValueError("选框超出原页。")
        return self


class ArtworkStroke(Strict):
    tool: Literal["pen", "eraser", "line", "arrow", "rect", "ellipse", "text", "highlight"]
    color: Text = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    size: float = Field(gt=0, le=256)
    points: list[int | float]
    text: Text | None = None

    @model_validator(mode="after")
    def geometry(self):
        n = len(self.points)
        if n < 2 or n % 2 or (self.tool in ("line", "arrow", "rect", "ellipse") and n != 4):
            raise ValueError("请核对画笔坐标。")
        if self.tool == "text":
            if n != 2 or not (self.text or "").strip():
                raise ValueError("文字需要一个起点和内容。")
            if len(self.text) > 2000:
                raise StoreError(413, "artwork_text_limit", "单处文字最多 2000 字。")
        elif self.text:
            raise ValueError("仅文字工具接受文字。")
        return self


class ArtworkScene(Strict):
    version: Literal[1]
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    strokes: list[ArtworkStroke]

    @field_validator("version", mode="before")
    @classmethod
    def integer_version(cls, value):
        if type(value) is not int:
            raise ValueError("画稿格式版本应为整数。")
        return value

    @field_validator("strokes", mode="before")
    @classmethod
    def count_points(cls, value):
        if isinstance(value, list) and (len(value) > 2000 or sum(
            len(s["points"]) for s in value if isinstance(s, dict) and isinstance(s.get("points"), list)
        ) > 200_000):
            raise StoreError(413, "stroke_limit", "笔画或点数超限，请拆分画稿。")
        return value

    @model_validator(mode="after")
    def validate_scene(self):
        if max(self.width, self.height) > 8192 or self.width * self.height > 16_000_000:
            raise StoreError(413, "artwork_limit", "画布尺寸超限，请缩小画布。")
        for stroke in self.strokes:
            if any(value < 0 or value > (self.height if i % 2 else self.width)
                   for i, value in enumerate(stroke.points)):
                raise ValueError("坐标超出画布。")
        return self


class ArtworkInput(Strict):
    owner: ArtworkOwner
    base_revision: int = Field(ge=0)
    source: ArtworkSource | None = None
    scene: ArtworkScene
    original_base64: Text | None = None
    preview_base64: Text = Field(min_length=1)


class ArtworkSummary(BaseModel):
    id: UUID
    owner: ArtworkOwner
    revision: int
    source: ArtworkSource | None
    source_url: str | None
    preview_url: str
    original_url: str | None


class Artwork(ArtworkSummary):
    scene: ArtworkScene


class ArtworkList(BaseModel):
    items: list[ArtworkSummary]


def artwork_router(path):
    errors = {status: {"model": ErrorResponse} for status in (403, 404, 409, 413, 422)}
    router = APIRouter(prefix="/api/artworks", tags=["手绘与截图标注"], route_class=LocalRoute, responses=errors)

    @router.put("/{id}", response_model=ArtworkSummary, response_model_exclude_unset=True, operation_id="saveArtwork")
    def save(id: UUID, body: ArtworkInput):
        return artworks.save(path, str(id), body.model_dump(mode="json", exclude_none=True))

    @router.get("", response_model=ArtworkList, response_model_exclude_unset=True, operation_id="listArtworks")
    def listing(kind: Literal["example", "capture", "review"], id: Text = Query(min_length=1),
                question_id: Text | None = Query(default=None, min_length=1)):
        if (kind == "review") != (question_id is not None):
            raise StoreError(422, "invalid_owner", "仅复盘需要提供题目编号。")
        return artworks.listing(path, kind, id, question_id)

    @router.get("/{id}", response_model=Artwork, response_model_exclude_unset=True, operation_id="getArtwork")
    def detail(id: UUID):
        return artworks.get(path, str(id))

    @router.delete("/{id}", status_code=204, response_class=Response, operation_id="deleteArtwork")
    def remove(id: UUID, base_revision: int = Query(ge=1)):
        artworks.remove(path, str(id), base_revision)

    binary = {200: {"content": {mime: {"schema": {"type": "string", "format": "binary"}}
                                for mime in ("image/jpeg", "image/png", "image/webp")}}}

    @router.get("/{id}/preview", response_class=Response, responses=binary, operation_id="getArtworkPreview")
    def preview(id: UUID):
        data, mime = artworks.image(path, str(id), original=False)
        return Response(data, media_type=mime)

    @router.get("/{id}/original", response_class=Response, responses=binary, operation_id="getArtworkOriginal")
    def original(id: UUID):
        data, mime = artworks.image(path, str(id), original=True)
        return Response(data, media_type=mime)

    return router
