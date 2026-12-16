from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from . import plan
from .models import ErrorResponse
from .study_time_api import Activity, Day


Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class PlanStageInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: Title
    start_day: Day
    end_day: Day
    goal: str
    archived: bool = Field(strict=True)

    @model_validator(mode="after")
    def check_range(self):
        if self.end_day < self.start_day:
            raise ValueError("阶段结束日应在开始日当天或之后。")
        return self


class PlanStage(PlanStageInput):
    id: UUID


class PlanFocusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage_id: UUID
    week_start: Day
    title: Title

    @model_validator(mode="after")
    def check_week(self):
        if self.week_start.weekday() != 0:
            raise ValueError("周重点的起始日应为周一。")
        return self


class PlanFocus(PlanFocusInput):
    id: UUID


class PlanItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    day: Day
    title: Title
    activity: Activity
    minutes: int = Field(strict=True, ge=1, le=1440)
    criterion: str
    focus_id: UUID | None
    concept_id: UUID | None
    status: Literal["todo", "done", "cancelled"]


class PlanItem(PlanItemInput):
    id: UUID
    original_day: date
    original_focus_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    actual_seconds: int
    source_attempt_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    source_task_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    source_question_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    review_module: str | None = Field(default=None, exclude_if=lambda value: value is None)
    review_topic: str | None = Field(default=None, exclude_if=lambda value: value is None)


class PlanWeek(BaseModel):
    today: date
    week_start: date
    stages: list[PlanStage]
    focuses: list[PlanFocus]
    items: list[PlanItem]
    carryover: list[PlanItem]


def plan_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/plan", tags=["学习计划"])
    invalid = {422: {"model": ErrorResponse, "description": "日期、预计时长或计划内容无效"}}
    errors = {
        **invalid,
        404: {"model": ErrorResponse, "description": "关联的阶段、周重点或学习概念不存在"},
        409: {"model": ErrorResponse, "description": "调整与已有计划或已完成记录冲突"},
    }

    @router.get("", response_model=PlanWeek, operation_id="getPlan", responses=invalid)
    def get_plan(day: Day | None = None):
        return plan.read_week(path, day)

    @router.put("/stages/{id}", operation_id="savePlanStage", status_code=204,
                response_class=Response, responses=errors)
    def save_stage(id: UUID, stage: PlanStageInput):
        plan.save_stage(path, str(id), stage.model_dump(mode="json"))

    @router.put("/focuses/{id}", operation_id="savePlanFocus", status_code=204,
                response_class=Response, responses=errors)
    def save_focus(id: UUID, focus: PlanFocusInput):
        plan.save_focus(path, str(id), focus.model_dump(mode="json"))

    @router.put("/items/{id}", operation_id="savePlanItem", status_code=204,
                response_class=Response, responses=errors)
    def save_item(id: UUID, item: PlanItemInput):
        plan.save_item(path, str(id), item.model_dump(mode="json"))

    return router
