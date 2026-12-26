"""Local-only previews and explicit lifecycle changes."""

from typing import Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from . import trash
from .json_upload import LocalRoute
from .models import ErrorResponse, Text
from .study_time_api import Day


class TrashTarget(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    kind: Literal["material", "note", "example", "scratch", "capture", "record"]
    id: Text
    day: Day | None = None
    source_id: Text | None = None

    @model_validator(mode="after")
    def check_key(self):
        if not self.id.strip():
            raise ValueError("请选择有效编号。")
        if self.kind == "record":
            if not self.day or not (self.source_id or "").strip():
                raise ValueError("学习记录需要日期和来源。")
        elif self.day is not None or self.source_id is not None:
            raise ValueError("只有学习记录使用日期和来源。")
        return self


class TrashRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    action: Literal["trash", "restore", "purge"]
    items: list[TrashTarget] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique(self):
        if len({(x.kind, x.id, x.day, x.source_id) for x in self.items}) != len(self.items):
            raise ValueError("不能重复选择同一条记录。")
        return self

    def targets(self):
        return [item.model_dump(mode="json", exclude_none=True) for item in self.items]


class TrashApply(TrashRequest):
    token: Text = Field(min_length=1)
    confirm_permanent: bool = False

    @model_validator(mode="after")
    def check_confirmation(self):
        if self.action == "purge" and not self.confirm_permanent:
            raise ValueError("永久删除须再次确认。")
        return self


class TrashImpact(BaseModel):
    label: str
    count: int


class TrashItem(BaseModel):
    target: TrashTarget
    title: str
    deleted_at: AwareDatetime | None
    impacts: list[TrashImpact]
    blocked_reason: str


class TrashList(BaseModel):
    items: list[TrashItem]


class TrashPreview(TrashList):
    token: str
    allowed: bool


class TrashResult(BaseModel):
    count: int


def trash_router(path):
    errors = {code: {"model": ErrorResponse} for code in (403, 404, 409, 422)}
    router = APIRouter(prefix="/api/trash", tags=["回收站"], route_class=LocalRoute, responses=errors)

    @router.get("", response_model=TrashList, response_model_exclude_unset=True, operation_id="listTrash")
    def listing():
        return trash.listing(path)

    @router.post("/preview", response_model=TrashPreview, response_model_exclude_unset=True,
                 operation_id="previewTrash")
    def preview(body: TrashRequest):
        return trash.preview(path, body.action, body.targets())

    @router.post("/apply", response_model=TrashResult, operation_id="applyTrash")
    def apply(body: TrashApply):
        return trash.apply(path, body.action, body.targets(), body.token)

    return router
