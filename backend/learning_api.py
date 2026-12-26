from datetime import date
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Response
from pydantic import (
    AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator,
)

from . import learning, learning_import
from .models import ErrorResponse, ImportResult, PracticeResult, QuestionType
from .study_time_api import Day


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
ConfirmedMode = Literal["independent", "assisted", "guess"]


class LearningInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class LearningRef(LearningInput):
    paper: Name
    qid: Name
    seen: bool = True


class LearningEntry(LearningInput):
    id: Name
    module: Name
    concept: Name
    location: str = ""
    question: str = ""
    explanation: str = ""
    self_explanation: str = ""
    unresolved: str = ""
    example: str = ""
    next_step: str = ""
    aliases: list[Name] = Field(default_factory=list)
    question_refs: list[LearningRef] = Field(default_factory=list)

    @model_validator(mode="after")
    def require_content(self):
        if not any((self.location, self.question, self.explanation, self.self_explanation,
                    self.unresolved, self.example, self.next_step, self.question_refs)):
            raise ValueError("请至少填写一项学习内容。")
        return self


class LearningArchive(LearningInput):
    version: Literal[1]
    day: Day
    source_id: Name
    source: Name
    entries: list[LearningEntry] = Field(min_length=1)

    @field_validator("version", mode="before")
    @classmethod
    def require_version_number(cls, value):
        if type(value) is not int:
            raise ValueError("归档版本应为整数 1。")
        return value


class LearningPreviewItem(BaseModel):
    id: str
    status: Literal["new", "duplicate", "revised"]
    matched_concept: str | None = None
    matched_concept_id: str | None = None
    issues: list[str]


class LearningPreview(BaseModel):
    id: str
    archive: LearningArchive
    items: list[LearningPreviewItem]
    issues: list[str]


class LearningImportResult(ImportResult):
    concept_ids: dict[str, str] = Field(default_factory=dict, description="归档条目 ID 对应的实际概念 ID。")


class LearningInboxFile(BaseModel):
    name: str
    archive: LearningArchive


class LearningInbox(BaseModel):
    files: list[LearningInboxFile]
    issues: list[str]


class LearningRecord(LearningEntry):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)
    day: Day
    source: str
    source_id: str
    source_missing: bool = Field(default=False, json_schema_extra={"readOnly": True})
    revision: int = Field(ge=1)


class LearningLink(BaseModel):
    paper: str
    qid: str
    question_type: QuestionType | None = None
    seen: bool
    question_id: str | None
    number: int | None


class LearningPractice(BaseModel):
    task_id: str
    attempt_id: str | None
    question_id: str
    outcome: Literal["correct", "wrong", "unanswered"] | None
    mode: Literal["unknown", "independent", "assisted", "guess", "repeat"]
    submitted_at: AwareDatetime | None


LearningAction = Literal["clarify", "link", "practice", "continue", "verify", "retest", "done"]


class LearningSuggestion(BaseModel):
    action: LearningAction
    reason: str


class MaterialReference(BaseModel):
    id: str
    material_id: str
    title: str
    kind: Literal["pdf", "text", "video", "audio"]
    position: float
    note: str


class LearningConcept(BaseModel):
    id: str
    module: str
    concept: str
    aliases: list[str]
    records: list[LearningRecord]
    links: list[LearningLink]
    practices: list[LearningPractice]
    reflection: str
    resolved: bool
    defer_until: date | None
    suggestion: LearningSuggestion
    material_bookmarks: list[MaterialReference] = Field(default_factory=list)


class LearningCenter(BaseModel):
    today: date
    concepts: list[LearningConcept]


class LearningProgress(LearningInput):
    reflection: str
    resolved: bool
    defer_until: Day | None


class LearningLinks(LearningInput):
    question_ids: list[Name] = Field(min_length=1)


class PracticeMode(LearningInput):
    mode: ConfirmedMode


def learning_router(path: Path, inbox: Path | None) -> APIRouter:
    router = APIRouter(prefix="/api/learning", tags=["学习中心"])
    invalid = {422: {"model": ErrorResponse, "description": "学习记录或请求格式无效"}}
    missing = {**invalid, 404: {"model": ErrorResponse, "description": "指定记录不存在"}}
    conflict = {**missing, 409: {"model": ErrorResponse, "description": "记录已变化或当前无法完成操作"}}

    @router.post("/imports/preview", response_model=LearningPreview, responses=conflict,
                 operation_id="previewLearningImport")
    def preview(archive: LearningArchive):
        return learning_import.preview(path, archive.model_dump(mode="json"))

    @router.post("/imports/{id}/commit", response_model=LearningImportResult, responses=conflict,
                 operation_id="commitLearningImport")
    def commit(id: str):
        return learning_import.commit(path, id)

    @router.get("/inbox", response_model=LearningInbox, operation_id="getLearningInbox")
    def get_inbox():
        return learning_import.read_inbox(path, inbox, LearningArchive)

    @router.get("", response_model=LearningCenter, operation_id="getLearningCenter")
    def center():
        return learning.center(path)

    @router.put("/concepts/{id}/progress", status_code=204, response_class=Response,
                responses=missing, operation_id="updateLearningProgress")
    def progress(id: str, body: LearningProgress):
        learning.progress(path, id, body.reflection, body.resolved, body.defer_until)

    @router.put("/concepts/{id}/links", status_code=204, response_class=Response,
                responses=missing, operation_id="linkLearningQuestions")
    def links(id: str, body: LearningLinks):
        learning.link_questions(path, id, body.question_ids)

    @router.post("/concepts/{id}/practice", response_model=PracticeResult, responses=conflict,
                 operation_id="createLearningPractice")
    def practice(id: str):
        return learning.practice(path, id)

    @router.put("/practices/{task_id}/mode", status_code=204, response_class=Response,
                responses=conflict, operation_id="setLearningPracticeMode")
    def mode(task_id: str, body: PracticeMode):
        learning.set_mode(path, task_id, body.mode)

    return router
