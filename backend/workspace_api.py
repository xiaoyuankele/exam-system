from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import reports, search
from .models import ErrorResponse, Text
from .study_time_api import Activity, Day


class ReportDay(BaseModel):
    day: date
    seconds: int
    by_activity: dict[Activity, int]
    planned_tasks: int
    done_tasks: int
    entries: int
    retellings: int
    checks: int
    attempts: int
    objective_total: int
    objective_correct: int
    independent_total: int
    independent_correct: int
    written: int


class ReportPeriod(BaseModel):
    start: date
    end: date
    through: date
    planned_minutes: int | None
    days: list[ReportDay]


class WeekReport(BaseModel):
    today: date
    current: ReportPeriod
    previous: ReportPeriod


SearchScope = Literal["knowledge", "material", "question", "review", "plan"]


class SearchInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)
    query: Text = Field(min_length=1, max_length=80)
    scope: Literal["all"] | SearchScope = "all"


class SearchResult(BaseModel):
    title: str
    snippet: str
    url: str


class SearchGroup(BaseModel):
    scope: SearchScope
    total: int
    results: list[SearchResult]


class SearchResponse(BaseModel):
    groups: list[SearchGroup]


def workspace_router(path: Path):
    router = APIRouter(prefix="/api", tags=["每周回顾与查找"])
    errors = {422: {"model": ErrorResponse, "description": "日期、检索内容或范围无效"}}

    @router.get("/reports/week", response_model=WeekReport, operation_id="getWeekReport", responses=errors)
    def report(day: Day | None = None):
        return reports.week(path, day)

    @router.post("/search", response_model=SearchResponse, operation_id="searchWorkspace", responses=errors)
    def search_workspace(body: SearchInput):
        return search.find(path, body.query, body.scope)

    return router
