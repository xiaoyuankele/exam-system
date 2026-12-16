from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from . import review
from .models import Attempt, ErrorResponse, ReviewItem, Text
from .study_time_api import Day


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["rules", "local"] = "rules"


class ReviewCorrection(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    cause: Text
    reflection: Text
    version: int = Field(ge=0)


class ReviewAdoption(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    day: Day
    minutes: int = Field(strict=True, ge=1, le=1440)
    title: Text = Field(min_length=1)


def review_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/attempts/{attempt_id}/review", tags=["作答复盘"])
    errors = {
        404: {"model": ErrorResponse, "description": "作答或对应复盘项不存在"},
        409: {"model": ErrorResponse, "description": "订正已更新或计划冲突"},
        422: {"model": ErrorResponse, "description": "请求格式或计划字段无效"},
    }

    @router.post("", response_model=Attempt, operation_id="reviewAttempt",
                 responses={**errors, 202: {"model": Attempt, "description": "本机追问生成中"}})
    def generate(attempt_id: str, request: Request, response: Response, body: ReviewRequest | None = None):
        result = request.app.state.reviews.start(attempt_id, body.mode if body else "rules")
        if result["review_status"] == "running":
            response.status_code = 202
        return result

    @router.put("/{question_id}", response_model=ReviewItem, operation_id="correctReviewItem", responses=errors)
    def correct(attempt_id: str, question_id: str, body: ReviewCorrection):
        return review.correct(path, attempt_id, question_id, body.cause, body.reflection, body.version)

    @router.post("/{question_id}/adopt", response_model=ReviewItem, operation_id="adoptReviewItem", responses=errors)
    def adopt(attempt_id: str, question_id: str, body: ReviewAdoption):
        return review.adopt(path, attempt_id, question_id, body.day, body.minutes, body.title)

    return router
