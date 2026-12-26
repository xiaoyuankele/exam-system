"""Extract drafts on demand; only a separate personal confirmation writes a source."""

from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import material_questions, question_ai
from .exam_store import StoreError
from .models import ErrorResponse, QuestionSource, Text


class AIUsage(BaseModel):
    calls: int
    input_tokens: int
    output_tokens: int
    cost_cny: float
    limit_cny: float | None


class AIStatus(BaseModel):
    provider: str
    model: str
    configured: bool
    available: bool
    local_engine: str
    notice: str
    usage: AIUsage


class StrictInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class ExtractionInput(StrictInput):
    page: int = Field(ge=1)
    mode: Literal["local", "cloud"] = "local"
    consent: bool = False
    request_id: UUID = Field(strict=False)


class CandidateOption(StrictInput):
    id: Text = Field(pattern="^[A-D]$")
    text: Text


class Candidate(StrictInput):
    stem: Text
    options: list[CandidateOption] = Field(max_length=4)
    source_label: Text
    source_number: Text
    evidence: Text
    warnings: list[Text]
    needs_figure: bool

    @model_validator(mode="after")
    def check_labels(self):
        if len({o.id for o in self.options}) != len(self.options):
            raise ValueError("选项标号重复。")
        return self


class ExtractionResult(BaseModel):
    page: int
    engine: str
    notice: str
    candidates: list[Candidate]


class QuestionConfirmation(StrictInput):
    page: int = Field(ge=1)
    candidate: Candidate
    question_id: Text | None = Field(default=None, min_length=1)


class SavedQuestionPatch(StrictInput):
    base_revision: int = Field(ge=0)
    candidate: Candidate
    question_id: Text | None = Field(min_length=1)


Exposure = Literal["unknown", "unseen", "taught", "known"]


class SavedQuestion(QuestionSource):
    exposure: Exposure = "unknown"
    exposure_label: Literal["unknown", "unseen", "taught"] = "unknown"
    candidate: Candidate
    question_id: str | None
    revision: int


class SavedQuestionResult(BaseModel):
    item: SavedQuestion
    existing: bool


class SavedQuestionList(BaseModel):
    items: list[SavedQuestion]


def _authorize(request, body):
    if body.mode != "cloud":
        return
    if not body.consent:
        raise StoreError(422, "consent_required", "请先确认向云端发送本页及计费方式。")
    origin = request.headers.get("origin")
    content_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    valid = content_type == "application/json" and request.headers.get("sec-fetch-site") in (None, "same-origin")
    if origin is not None:
        try:
            url = urlsplit(origin)
            valid = valid and url.hostname in ("localhost", "127.0.0.1", "::1") and not url.username and (
                origin == f"{request.url.scheme}://{request.headers.get('host')}")
        except ValueError:
            valid = False
    if not valid or request.query_params:
        raise StoreError(422, "invalid_origin", "仅允许本机同源页面提交已确认的 JSON 请求。")


def material_questions_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["讲义提题与出处"])
    extractor = question_ai.Extractor(path)
    errors = {code: {"model": ErrorResponse, "description": desc} for code, desc in (
        (404, "资料、原件、题目或记录不存在"), (409, "版本、关联或请求编号冲突"),
        (422, "资料类型、页码或候选内容无效"),
    )}

    @router.get("/ai/status", response_model=AIStatus, operation_id="getAIStatus")
    def status():
        return question_ai.status(path)

    route = "/materials/{id}/questions"

    @router.post(route + "/extract", response_model=ExtractionResult,
                 operation_id="extractMaterialQuestions", responses=errors)
    def extract(id: str, body: ExtractionInput, request: Request):
        _authorize(request, body)
        return extractor.extract(id, **body.model_dump(mode="json"))

    @router.get(route, response_model=SavedQuestionList, operation_id="listMaterialQuestions", responses=errors)
    def list_saved(id: str):
        return material_questions.list_saved(path, id)

    @router.post(route, response_model=SavedQuestionResult, operation_id="saveMaterialQuestion", responses=errors)
    def save(id: str, body: QuestionConfirmation):
        return material_questions.save(path, id, **body.model_dump())

    @router.patch(route + "/{item_id}", response_model=SavedQuestion, operation_id="patchMaterialQuestion",
                  responses=errors)
    def edit(id: str, item_id: str, body: SavedQuestionPatch):
        return material_questions.edit(path, id, item_id, **body.model_dump())

    return router
