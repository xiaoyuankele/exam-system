"""Local comparison, confirmation and exercise endpoints for lecture examples."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, field_validator

from . import course_practice
from .json_upload import LocalRoute
from .material_questions_api import Exposure, SavedQuestion, StrictInput
from .models import BankQuestion, ErrorResponse, QuestionType, Text


class CourseOption(BaseModel):
    id: str
    text: str


class CourseMatch(BaseModel):
    question: BankQuestion
    options: list[CourseOption]
    score: float
    relation: Literal["exact", "similar"]
    year: int | None
    reasons: list[str]


class CourseMatches(BaseModel):
    revision: int
    items: list[CourseMatch]


class CoursePublish(StrictInput):
    base_revision: int = Field(ge=1)
    answer: Text = Field(pattern="^[A-D]$")
    explanation: Text
    module: Text
    category: Text
    topic: Text
    confirmed: Literal[True]
    passage: Text | None = None
    figure_id: UUID | None = Field(default=None, strict=False)

    @field_validator("confirmed", mode="before")
    @classmethod
    def confirm(cls, value):
        if value is not True:
            raise ValueError("需本人核对后确认。")
        return value


class CoursePublished(BaseModel):
    item: SavedQuestion
    question_id: str
    existing: bool


class CourseExample(BaseModel):
    item: SavedQuestion
    course: str
    teacher: str
    chapter: str
    module: str
    category: str
    topic: str
    paper: str | None
    question_type: QuestionType | None
    number: int | None
    exposure: Exposure


class CourseExamples(BaseModel):
    items: list[CourseExample]


class CourseExposure(StrictInput):
    base_revision: int = Field(ge=1)
    exposure: Literal["unknown", "unseen", "taught"]


class CourseSelection(StrictInput):
    example_id: Text = Field(min_length=1)
    revision: int = Field(ge=1)
    question_id: Text = Field(min_length=1)


class CourseSet(StrictInput):
    items: list[CourseSelection] = Field(min_length=1)


class CourseSetResult(BaseModel):
    task_id: str
    count: int
    duplicates: int


class CourseCounts(BaseModel):
    total: int
    correct: int
    unanswered: int


class CourseStats(BaseModel):
    taught: CourseCounts
    independent: CourseCounts
    other: CourseCounts


def course_practice_router(path):
    errors = {status: {"model": ErrorResponse} for status in (403, 404, 409, 413, 422)}
    router = APIRouter(prefix="/api", tags=["讲义例题专项练习"], route_class=LocalRoute, responses=errors)
    route = "/materials/{material_id}/questions/{item_id}"

    @router.get(route + "/matches", response_model=CourseMatches, operation_id="matchMaterialQuestion")
    def matches(material_id: str, item_id: str):
        return course_practice.matches(path, material_id, item_id)

    @router.post(route + "/publish", response_model=CoursePublished, operation_id="publishMaterialQuestion")
    def publish(material_id: str, item_id: str, body: CoursePublish):
        return course_practice.publish(path, material_id, item_id, body.model_dump(mode="json"))

    @router.get("/course-practice/examples", response_model=CourseExamples, operation_id="listCourseExamples")
    def examples():
        return course_practice.examples(path)

    @router.put("/course-practice/exposures/{example_id}", response_model=SavedQuestion,
                operation_id="setCourseExposure")
    def exposure(example_id: str, body: CourseExposure):
        return course_practice.exposure(path, example_id, body.base_revision, body.exposure)

    @router.put("/course-practice/sets/{request_id}", response_model=CourseSetResult,
                operation_id="createCoursePractice")
    def create(request_id: UUID, body: CourseSet):
        return course_practice.create(path, str(request_id), body.model_dump()["items"])

    @router.get("/course-practice/stats", response_model=CourseStats, operation_id="getCoursePracticeStats")
    def stats(task_id: Text | None = Query(default=None, min_length=1)):
        return course_practice.stats(path, task_id)

    return router
