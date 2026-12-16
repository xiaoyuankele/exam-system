from pathlib import Path

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

from . import bank_parser, bank_store
from .exam_store import StoreError
from .models import (
    BankQuestionList, ErrorResponse, ImportPreview, ImportResult, PracticeResult, PracticeSelection,
)


STARTER_FILE = Path(__file__).resolve().parents[1] / "content" / "analysis-starter.md"
MIXED_FILE = STARTER_FILE.with_name("mixed-practice.md")


def _template_bytes(file):
    try:
        if file.resolve() != file or not file.is_file():
            raise FileNotFoundError
        with file.open("rb") as stream:
            raw = stream.read(bank_parser.MAX_FILE_BYTES + 1)
    except (OSError, RuntimeError) as exc:
        raise StoreError(404, "starter_unavailable", "找不到内置原创专项，请检查题包文件是否完整。") from exc
    if len(raw) > bank_parser.MAX_FILE_BYTES:
        raise StoreError(413, "markdown_too_large", "Markdown 题包不能超过 8 MiB。")
    return raw


def bank_router(path: Path) -> APIRouter:
    router = APIRouter(prefix="/api/bank", tags=["题库"])
    invalid = {"model": ErrorResponse, "description": "导入内容、选题或请求格式无效"}
    missing = {"model": ErrorResponse, "description": "指定的记录不存在"}

    @router.post(
        "/imports/preview",
        response_model=ImportPreview,
        operation_id="previewBankImport",
        responses={
            413: {"model": ErrorResponse, "description": "ZIP 或 Markdown 超出导入限制"},
            415: {"model": ErrorResponse, "description": "须上传 ZIP 或 UTF-8 Markdown"},
            422: invalid,
        },
        openapi_extra={"requestBody": {"required": True, "content": {
            "application/zip": {"schema": {"type": "string", "format": "binary"}},
            "text/markdown": {"schema": {"type": "string"}},
        }}},
    )
    async def preview_import(request: Request):
        mime = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        if mime == "application/zip":
            parse, limit = bank_parser.parse_archive, bank_parser.MAX_ARCHIVE_BYTES
        elif mime == "text/markdown":
            parse, limit = bank_parser.parse_markdown, bank_parser.MAX_FILE_BYTES
        else:
            raise StoreError(415, "unsupported_bank_format", "请上传 ZIP 题包或 UTF-8 Markdown 文件。")
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > limit:
                raise StoreError(413, "archive_too_large", "ZIP 题包上限 32 MiB，Markdown 文件上限 8 MiB。")
            raw.extend(chunk)
        parsed = await run_in_threadpool(parse, bytes(raw))
        return await run_in_threadpool(bank_store.preview, path, *parsed)

    starter_errors = {404: missing, 413: {"model": ErrorResponse, "description": "模板过大"}, 422: invalid}

    @router.post("/imports/mixed", response_model=ImportPreview, responses=starter_errors,
                 operation_id="previewMixedImport")
    @router.post("/imports/starter", response_model=ImportPreview, responses=starter_errors,
                 operation_id="previewStarterImport")
    async def starter_import(request: Request):
        if request.query_params:
            raise StoreError(422, "invalid_starter_request", "原创专项仅支持内置题包。")
        async for chunk in request.stream():
            if chunk:
                raise StoreError(422, "invalid_starter_request", "原创专项无需上传内容。")
        file = MIXED_FILE if request.url.path.endswith("/mixed") else STARTER_FILE
        raw = await run_in_threadpool(_template_bytes, file)
        parsed = await run_in_threadpool(bank_parser.parse_markdown, raw)
        return await run_in_threadpool(bank_store.preview, path, *parsed)

    @router.get("/mixed.md", response_class=Response, operation_id="downloadMixed",
                responses={**starter_errors, 200: {"content": {"text/markdown": {"schema": {"type": "string"}}}}})
    @router.get("/starter.md", response_class=Response, operation_id="downloadStarter",
                responses={**starter_errors, 200: {"content": {"text/markdown": {"schema": {"type": "string"}}}}})
    def starter_template(request: Request):
        if request.query_params:
            raise StoreError(422, "invalid_starter_request", "只提供内置 Markdown 模板。")
        file = MIXED_FILE if request.url.path.endswith("/mixed.md") else STARTER_FILE
        return Response(_template_bytes(file), media_type="text/markdown", headers={
            "Content-Disposition": f'attachment; filename="{file.name}"',
            "X-Content-Type-Options": "nosniff",
        })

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
