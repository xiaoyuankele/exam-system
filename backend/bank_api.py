from pathlib import Path

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

from . import bank_parser, bank_store
from .exam_store import StoreError
from .models import (
    BankQuestionList, ErrorResponse, ImportPreview, ImportResult, PracticeResult, PracticeSelection,
)


def bank_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/bank", tags=["题库"])
    invalid = {"model": ErrorResponse, "description": "导入内容、选题或请求格式无效"}
    missing = {"model": ErrorResponse, "description": "指定的记录不存在"}

    @router.post(
        "/imports/preview",
        response_model=ImportPreview,
        operation_id="previewBankImport",
        responses={
            413: {"model": ErrorResponse, "description": "ZIP 超出导入限制"},
            415: {"model": ErrorResponse, "description": "须上传 application/zip 原始字节"},
            422: invalid,
        },
        openapi_extra={"requestBody": {"required": True, "content": {
            "application/zip": {"schema": {"type": "string", "format": "binary"}}
        }}},
    )
    async def preview_import(request: Request):
        if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/zip":
            raise StoreError(415, "expected_zip", "请以 application/zip 发送 ZIP 文件。")
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > bank_parser.MAX_ARCHIVE_BYTES:
                raise StoreError(413, "zip_too_large", "ZIP 压缩包应小于或等于 32 MiB。")
            raw.extend(chunk)
        parsed = await run_in_threadpool(bank_parser.parse_archive, bytes(raw))
        return await run_in_threadpool(bank_store.preview, path, *parsed)

    @router.post(
        "/imports/{id}/commit",
        response_model=ImportResult,
        operation_id="commitBankImport",
        responses={404: missing, 409: {"model": ErrorResponse, "description": "导入状态冲突"}, 422: invalid},
    )
    def commit_import(id: str):
        return bank_store.commit(path, id)

    @router.get(
        "/imports/{id}/images/{image_id}",
        response_class=Response,
        operation_id="getImportImage",
        responses={
            200: {"content": {"image/*": {"schema": {"type": "string", "format": "binary"}}}},
            404: missing, 422: invalid,
        },
    )
    def get_import_image(id: str, image_id: str):
        data, media_type = bank_store.preview_image(path, id, image_id)
        return Response(data, media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})

    @router.get("/questions", response_model=BankQuestionList, operation_id="listBankQuestions")
    def list_questions():
        return bank_store.list_questions(path)

    @router.post(
        "/practices",
        response_model=PracticeResult,
        operation_id="createBankPractice",
        responses={422: invalid},
    )
    def create_practice(selection: PracticeSelection):
        kind = selection.kind if "kind" in selection.model_fields_set else None
        return bank_store.create_practice(path, selection.question_ids, kind, selection.duration_minutes)

    return router
