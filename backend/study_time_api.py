from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from . import study_time
from .models import ErrorResponse


Activity = Literal["theory", "practice", "mock", "review"]


def calendar_day(value: object) -> date:
    # Pydantic date also accepts timestamps. This API only accepts calendar dates.
    if not isinstance(value, str) or len(value) != 10 or value[4] != "-" or value[7] != "-":
        raise ValueError("请使用 YYYY-MM-DD 日期。")
    return date.fromisoformat(value)


Day = Annotated[date, BeforeValidator(calendar_day)]


class WeekPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: Day
    planned_minutes: int | None = Field(strict=True, ge=1, le=10080)


class StudyEntryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: Day
    activity: Activity
    seconds: int = Field(strict=True, ge=1, le=86400)
    plan_item_id: UUID | None = None


class StudyEntry(BaseModel):
    id: UUID
    day: date
    activity: Activity
    seconds: int
    source: Literal["manual", "timer"]
    plan_item_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)


class StudyTimer(BaseModel):
    id: UUID
    day: date
    activity: Activity
    state: Literal["running", "paused"]
    elapsed_seconds: int
    version: int
    plan_item_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)


class StudyTime(BaseModel):
    today: date
    week_start: date
    planned_minutes: int | None
    total_seconds: int
    entries: list[StudyEntry]
    timer: StudyTimer | None


class TimerCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    action: Literal["start", "pause", "resume", "finish"]
    version: int = Field(strict=True, ge=0)
    activity: Activity | None = None
    plan_item_id: UUID | None = None

    @model_validator(mode="after")
    def check_start(self):
        if self.action == "start" and (self.version != 0 or self.activity is None):
            raise ValueError("开始计时需要活动和版本 0。")
        if self.action != "start" and self.plan_item_id is not None:
            raise ValueError("请在开始计时时关联计划任务。")
        return self


def study_time_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/study-time", tags=["备考时间"])
    invalid = {422: {"model": ErrorResponse, "description": "日期、时长或请求格式无效"}}
    conflicts = {
        **invalid,
        404: {"model": ErrorResponse, "description": "关联的计划任务不存在"},
        409: {"model": ErrorResponse, "description": "计时或计划状态已变化，请重新读取"},
    }

    @router.get("", response_model=StudyTime, operation_id="getStudyTime", responses=invalid)
    def get_study_time(day: Day | None = None):
        return study_time.read_week(path, day)

    @router.put(
        "/plan", status_code=204, response_class=Response,
        operation_id="setStudyPlan", responses=invalid,
    )
    def set_plan(plan: WeekPlan):
        study_time.set_plan(path, plan.day, plan.planned_minutes)

    @router.put(
        "/entries/{id}", status_code=204, response_class=Response,
        operation_id="saveStudyEntry", responses=conflicts,
    )
    def save_entry(id: UUID, entry: StudyEntryInput):
        link = entry.model_dump(mode="json", include={"plan_item_id"}, exclude_unset=True)
        study_time.save_entry(path, str(id), entry.day, entry.activity, entry.seconds, **link)

    @router.post(
        "/timer", status_code=204, response_class=Response,
        operation_id="updateStudyTimer", responses=conflicts,
    )
    def timer(command: TimerCommand):
        link = str(command.plan_item_id) if command.plan_item_id else None
        study_time.update_timer(path, str(command.id), command.action, command.version, command.activity, link)

    return router
