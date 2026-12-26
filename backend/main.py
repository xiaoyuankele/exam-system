import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from . import exam_store, learning, materials, trash_files, written
from .artworks_api import artwork_router
from .bank_api import bank_router
from .capture_api import capture_router
from .course_notes_api import course_notes_router
from .course_practice_api import course_practice_router
from .knowledge_api import knowledge_router
from .learning_api import learning_router
from .local_review import ReviewService
from .material_questions_api import material_questions_router
from .materials_api import materials_router
from .outline_api import outline_router
from .plan_api import plan_router
from .performance_api import performance_router
from .paper_api import paper_router
from .review_api import review_router
from .scratch_api import scratch_router
from .study_time_api import study_time_router
from .transfer import TransferManager
from .transcription import Transcriber
from .trash_api import trash_router
from .workspace_api import workspace_router
from .models import (
    Annotation, AnnotationInput, AnnotationList, Attempt, AttemptList, ErrorResponse, OpenTasks,
    Submission, SubmissionResult, TaskResponse, TaskVisibility, TodayResponse, WrittenAssessment, WrittenAssessmentInput,
)


DEFAULT_DB = Path(__file__).parent / "data" / "exam.sqlite3"


def create_app(db_path: str | Path | None = None, seed_demo: bool | None = None) -> FastAPI:
    path = Path(db_path or os.getenv("EXAM_DB_PATH") or DEFAULT_DB)
    if seed_demo is None:
        seed_demo = os.getenv("EXAM_SEED_DEMO", "1") != "0"

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        exam_store.initialize(path, seed=seed_demo)
        trash_files.recover(path)
        materials.backfill_durations(path)
        app.state.transfers = TransferManager(path)
        app.state.scratch_transfers = TransferManager(path)
        app.state.transcriber = Transcriber(path)
        app.state.reviews = ReviewService(path)
        try:
            yield
        finally:
            app.state.transfers.stop()
            app.state.scratch_transfers.stop()
            app.state.reviews.close()
            app.state.transcriber.close()

    app = FastAPI(title="个人考公软件", version="0.1.0", lifespan=lifespan)
    app.include_router(artwork_router(path))
    app.include_router(bank_router(path))
    app.include_router(knowledge_router(path))
    inbox = os.getenv("EXAM_LEARNING_INBOX")
    inbox_dir = Path(inbox) if inbox else None
    if not inbox and path.absolute() == DEFAULT_DB.absolute():
        inbox_dir = DEFAULT_DB.parents[2] / ".local-data" / "learning" / "inbox"
    app.include_router(learning_router(path, inbox_dir))
    app.include_router(materials_router(path))
    app.include_router(plan_router(path))
    app.include_router(performance_router(path))
    app.include_router(paper_router(path))
    app.include_router(review_router(path))
    app.include_router(study_time_router(path))
    app.include_router(workspace_router(path))
    app.include_router(capture_router(path))
    app.include_router(outline_router(path))
    app.include_router(material_questions_router(path))
    app.include_router(scratch_router(path))
    app.include_router(course_notes_router(path))
    app.include_router(course_practice_router(path))
    app.include_router(trash_router(path))

    @app.exception_handler(exam_store.StoreError)
    async def store_error(request: Request, exc: exam_store.StoreError):
        error = {"code": exc.code, "message": exc.message}
        if request.url.path.startswith("/api/trash"):
            error["detail"] = exc.message
        return JSONResponse(error, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        if request.url.path.startswith("/api/trash"):
            message = "请检查回收操作、所选内容和确认信息。"
            if any("永久删除须再次确认" in error["msg"] for error in exc.errors()):
                message = "永久删除须再次确认。"
            return JSONResponse({"code": "invalid_request", "message": message, "detail": message}, status_code=422)
        return JSONResponse(
            {"code": "invalid_request", "message": "请求格式无效，请检查必填字段、数据类型和文本编码。"},
            status_code=422,
        )

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        return JSONResponse(
            {"code": f"http_{exc.status_code}", "message": str(exc.detail)},
            status_code=exc.status_code,
            headers=exc.headers,
        )

    @app.get("/api/tasks/today", response_model=TodayResponse, operation_id="getTodayTask")
    def get_today():
        return {**exam_store.today(path), "learning": learning.today_hint(path)}

    @app.get("/api/tasks/open", response_model=OpenTasks, operation_id="getOpenTasks")
    def get_open_tasks(include_hidden: bool = False):
        return exam_store.open_tasks(path, include_hidden)

    @app.put("/api/tasks/{task_id}/visibility", response_class=Response, status_code=204,
             operation_id="setTaskVisibility", responses={
                 404: {"model": ErrorResponse, "description": "任务不存在"},
                 409: {"model": ErrorResponse, "description": "模考或已交任务不能收起或恢复"},
                 422: {"model": ErrorResponse, "description": "请求格式错误"},
             })
    def set_task_visibility(task_id: str, body: TaskVisibility):
        exam_store.set_visibility(path, task_id, body.hidden)
        return Response(status_code=204)

    @app.get(
        "/api/tasks/{task_id}",
        response_model=TaskResponse,
        operation_id="getTaskById",
        responses={
            404: {"model": ErrorResponse, "description": "任务不存在"},
            422: {"model": ErrorResponse, "description": "请求格式错误"},
        },
    )
    def get_task(task_id: str):
        return exam_store.task_by_id(path, task_id)

    annotation_errors = {
        404: {"model": ErrorResponse, "description": "任务不存在"},
        422: {"model": ErrorResponse, "description": "请求格式、题目归属或原文范围无效"},
    }
    annotation_write_errors = {
        **annotation_errors,
        409: {"model": ErrorResponse, "description": "任务已交卷或同一批注 ID 的定位发生变化"},
    }

    @app.get(
        "/api/tasks/{task_id}/annotations",
        response_model=AnnotationList,
        operation_id="getTaskAnnotations",
        responses=annotation_errors,
    )
    def get_annotations(task_id: str):
        return exam_store.list_annotations(path, task_id)

    @app.put(
        "/api/tasks/{task_id}/annotations/{annotation_id}",
        response_model=Annotation,
        operation_id="putTaskAnnotation",
        responses=annotation_write_errors,
    )
    def put_annotation(task_id: str, annotation_id: str, annotation: AnnotationInput):
        return exam_store.put_annotation(path, task_id, annotation_id, annotation.model_dump())

    @app.delete(
        "/api/tasks/{task_id}/annotations/{annotation_id}",
        status_code=204,
        response_class=Response,
        operation_id="deleteTaskAnnotation",
        responses=annotation_write_errors,
    )
    def delete_annotation(task_id: str, annotation_id: str):
        exam_store.delete_annotation(path, task_id, annotation_id)
        return Response(status_code=204)

    @app.get(
        "/api/questions/{question_id}/images/{image_id}",
        response_class=Response,
        operation_id="getQuestionImage",
        responses={
            200: {"content": {"image/*": {"schema": {"type": "string", "format": "binary"}}}},
            404: {"model": ErrorResponse, "description": "图片不存在或不属于该题目"},
            422: {"model": ErrorResponse, "description": "请求格式错误"},
        },
    )
    def get_image(question_id: str, image_id: str):
        data, media_type = exam_store.image(path, question_id, image_id)
        return Response(content=data, media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})

    @app.put(
        "/api/tasks/{task_id}/submission",
        response_model=SubmissionResult,
        operation_id="submitTask",
        responses={
            404: {"model": ErrorResponse, "description": "任务不存在"},
            409: {"model": ErrorResponse, "description": "草稿版本已变化，或该任务已用其他答案交卷"},
            422: {"model": ErrorResponse, "description": "请求格式或答案无效"},
        },
    )
    def submit_task(task_id: str, submission: Submission, request: Request):
        versions = submission.decision_versions if "decision_versions" in submission.model_fields_set else None
        result = exam_store.submit(path, task_id, submission.answers, versions)
        request.app.state.transfers.stop(task_id)
        return result

    @app.get("/api/attempts", response_model=AttemptList, operation_id="listAttempts")
    def list_attempts():
        return exam_store.list_attempts(path)

    @app.get(
        "/api/attempts/{attempt_id}",
        response_model=Attempt,
        operation_id="getAttempt",
        responses={
            404: {"model": ErrorResponse, "description": "作答不存在"},
            422: {"model": ErrorResponse, "description": "请求格式错误"},
        },
    )
    def get_attempt(attempt_id: str):
        return exam_store.attempt(path, attempt_id)

    @app.put(
        "/api/attempts/{attempt_id}/written/{question_id}", response_model=WrittenAssessment,
        operation_id="assessWrittenAnswer",
        responses={
            404: {"model": ErrorResponse, "description": "作答或题目不存在"},
            409: {"model": ErrorResponse, "description": "自评已在其他窗口更新"},
            422: {"model": ErrorResponse, "description": "题型、自评分数或反思无效"},
        },
    )
    def assess_written(attempt_id: str, question_id: str, body: WrittenAssessmentInput):
        return written.assess(path, attempt_id, question_id, body.score, body.reflection, body.version)

    @app.put(
        "/api/attempts/{id}/study-time", response_class=Response, status_code=204,
        operation_id="recordMockTime",
        responses={
            404: {"model": ErrorResponse, "description": "作答不存在"},
            409: {"model": ErrorResponse, "description": "作答非限时模考，或用时与已登记模考重叠"},
            422: {"model": ErrorResponse, "description": "请求格式错误"},
        },
    )
    def record_mock_time(id: str):
        exam_store.record_mock_time(path, id)

    @app.get(
        "/api/attempts/{attempt_id}/questions/{question_id}/images/{image_id}",
        response_class=Response,
        operation_id="getAttemptExplanationImage",
        responses={
            200: {"content": {"image/*": {"schema": {"type": "string", "format": "binary"}}}},
            404: {"model": ErrorResponse, "description": "该次作答的本题解析中没有这张图片"},
            422: {"model": ErrorResponse, "description": "请求格式错误"},
        },
    )
    def get_explanation_image(attempt_id: str, question_id: str, image_id: str):
        data, media_type = exam_store.explanation_image(path, attempt_id, question_id, image_id)
        return Response(content=data, media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})

    return app


app = create_app()
