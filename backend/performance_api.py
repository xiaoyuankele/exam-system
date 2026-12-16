from pathlib import Path

from fastapi import APIRouter, Response

from . import bank_store, performance
from .models import (
    ClassificationInput, Decision, DecisionInput, DecisionList, ErrorResponse,
    Outline, Performance, PracticeResult, PracticeSelection,
)
from .study_time_api import Day


def performance_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["决策与统计"])
    invalid = {422: {"model": ErrorResponse, "description": "请求格式、日期、选项或题目归属无效"}}
    missing = {**invalid, 404: {"model": ErrorResponse, "description": "指定的任务、作答或题目不存在"}}
    conflict = {**missing, 409: {"model": ErrorResponse, "description": "草稿已更新或任务已交卷"}}

    @router.get("/outline", response_model=Outline, operation_id="getOutline")
    def outline():
        return {"groups": bank_store.outline()}

    @router.put("/bank/classification", status_code=204, response_class=Response,
                responses=missing, operation_id="classifyQuestions")
    def classify(body: ClassificationInput):
        bank_store.classify(path, body.question_ids, body.module, body.category, body.topic)

    @router.get("/tasks/{task_id}/decisions", response_model=DecisionList,
                responses=missing, operation_id="getTaskDecisions")
    def decisions(task_id: str):
        return performance.decisions(path, task_id)

    @router.put("/tasks/{task_id}/decisions/{question_id}", response_model=Decision,
                responses=conflict, operation_id="saveTaskDecision")
    def save_decision(task_id: str, question_id: str, body: DecisionInput):
        return performance.save_decision(path, task_id, question_id, body.model_dump())

    @router.get("/performance", response_model=Performance, responses=invalid, operation_id="getPerformance")
    def get_performance(start: Day | None = None, end: Day | None = None):
        return performance.report(path, start, end)

    @router.post("/attempts/{id}/retry", response_model=PracticeResult,
                 responses=missing, operation_id="retryAttempt")
    def retry(id: str, selection: PracticeSelection):
        return performance.retry(path, id, selection.question_ids)

    return router
