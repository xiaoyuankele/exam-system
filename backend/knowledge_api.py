from datetime import date
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from . import knowledge
from .learning_api import LearningAction, MaterialReference, Name
from .models import ErrorResponse, Text
from .study_time_api import Day


Rating = Literal["again", "hard", "good", "easy"]


class KnowledgePracticeInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)
    module: Text = Field(min_length=1)
    topic: Text = Field(min_length=1)


class KnowledgeCheckInput(KnowledgePracticeInput):
    answer: Text = Field(min_length=1)
    rating: Rating


class KnowledgeCheck(BaseModel):
    id: str
    day: date
    answer: str
    rating: Rating
    question: str | None
    reference: str | None
    interval_days: int
    due_day: date


class KnowledgeTopic(BaseModel):
    module: str
    category: str
    topic: str
    builtin: bool
    question: str | None
    reference: str | None
    concept_ids: list[str]
    learned: bool
    retold: bool
    unresolved: bool
    material_bookmarks: list[MaterialReference]
    reasons: list[str]
    open_task_id: str | None
    open_concept_id: str | None
    available: int
    attempted: int
    correct: int
    wrong: int
    unanswered: int
    assisted: int
    guess: int
    due_day: date | None
    interval_days: int
    last_rating: Rating | None
    history: list[KnowledgeCheck]


class KnowledgeMap(BaseModel):
    today: date
    topics: list[KnowledgeTopic]


class KnowledgePracticeResult(BaseModel):
    task_id: str
    concept_id: str


class KnowledgeScheduleInput(KnowledgePracticeInput):
    day: Day
    concept_id: Name | None = None
    action: LearningAction | None = None
    minutes: int | None = Field(None, ge=1, le=1440)


class KnowledgeScheduleResult(BaseModel):
    id: str


def knowledge_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/knowledge", tags=["知识地图"])
    errors = {
        404: {"model": ErrorResponse, "description": "找不到该模块下的考点"},
        409: {"model": ErrorResponse, "description": "自检编号冲突或暂无可用新题"},
        422: {"model": ErrorResponse, "description": "考点、作答或评级无效"},
    }

    @router.get("", response_model=KnowledgeMap, operation_id="getKnowledge")
    def get_knowledge():
        return knowledge.overview(path)

    @router.put("/checks/{uuid}", status_code=204, response_class=Response,
                responses=errors, operation_id="saveKnowledgeCheck")
    def check(uuid: UUID, body: KnowledgeCheckInput):
        knowledge.check(path, str(uuid), body.module, body.topic, body.answer, body.rating)

    @router.post("/practice", response_model=KnowledgePracticeResult,
                 responses=errors, operation_id="startKnowledgePractice")
    def practice(body: KnowledgePracticeInput):
        return knowledge.practice(path, body.module, body.topic)

    @router.post("/schedule", response_model=KnowledgeScheduleResult, responses=errors,
                 operation_id="scheduleKnowledgeReview")
    def schedule(body: KnowledgeScheduleInput):
        return knowledge.schedule(path, **body.model_dump())

    return router
