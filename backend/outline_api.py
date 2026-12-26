"""Local outlines, explicit links, evidence and tomorrow's study choices."""

from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool

from . import learning_network, outlines, strategy
from .exam_store import StoreError
from .learning_api import LearningAction, Name
from .models import ErrorResponse


class OutlineDoc(BaseModel):
    id: str
    title: str
    version: int
    updated_at: AwareDatetime
    node_count: int


class OutlineChange(BaseModel):
    kind: Literal["added", "modified", "moved", "deleted", "unchanged"]
    node_id: str
    title: str
    path: str
    note: str
    position: int
    old_title: str | None = None
    old_path: str | None = None
    old_note: str | None = None
    old_position: int | None = None


class OutlinePreview(BaseModel):
    id: str
    title: str
    status: Literal["new", "choose", "update", "duplicate", "historical"]
    document_id: str | None
    base_version: int
    candidates: list[OutlineDoc]
    changes: list[OutlineChange]
    issues: list[str]


class OutlineNode(BaseModel):
    id: str
    parent_id: str | None
    title: str
    note: str
    path: str
    depth: int
    position: int
    concept_id: str | None


class OutlineList(BaseModel):
    items: list[OutlineDoc]


class OutlineDetail(BaseModel):
    document: OutlineDoc
    versions: list[int]
    nodes: list[OutlineNode]


class OutlineLinkInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    version: int = Field(ge=1)
    expected_concept_id: Name | None = Field(None, description="编辑时的关联，未关联传 null。省略兼容旧调用。")
    concept_id: Name | None = None
    module: Name | None = None
    concept: Name | None = None

    @model_validator(mode="after")
    def choose_link(self):
        if bool(self.module) != bool(self.concept) or (self.concept_id and self.module):
            raise ValueError("请选择一个已有概念，或同时填写模块与概念。")
        return self


class NetworkNode(BaseModel):
    id: str
    module: str
    concept: str


class NetworkLinkInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    from_id: Name
    to_id: Name
    reason: Name


class NetworkEdge(BaseModel):
    id: str
    from_id: str
    to_id: str
    kind: Literal["manual", "outline", "evidence"]
    reason: str


class NetworkSource(BaseModel):
    concept_id: str
    document_id: str
    node_id: str
    version: int
    title: str
    path: str
    archived: bool


class LearningNetwork(BaseModel):
    nodes: list[NetworkNode]
    edges: list[NetworkEdge]
    sources: list[NetworkSource]


class StrategyItem(BaseModel):
    concept_id: str | None
    module: str
    concept: str
    action: LearningAction
    reason: str
    minutes: int
    correct: int
    total: int
    plan_item_id: str | None


class StudyStrategy(BaseModel):
    day: date
    budget: int
    used: int
    items: list[StrategyItem]


def outline_router(path: Path):
    router = APIRouter(prefix="/api/learning", tags=["大纲、关系与策略"])
    errors = {code: {"model": ErrorResponse, "description": description} for code, description in (
        (404, "找不到对应记录"), (409, "版本、关联或文档归属冲突"),
        (413, "文件过大或大纲过深"), (422, "输入或大纲格式无效"),
    )}

    @router.post("/outlines/preview", response_model=OutlinePreview, responses=errors,
                 operation_id="previewOutline", openapi_extra={"requestBody": {"required": True, "content": {
                     "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}}}})
    async def preview(request: Request, filename: str = Query(min_length=1, description="幕布导出的 FreeMind（.mm）、OPML 或 Markdown 文件名"),
                      document_id: str | None = None):
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 5 * 1024**2:
                raise StoreError(413, "outline_too_large", "大纲文件超过 5 MiB。")
            raw.extend(chunk)
        return await run_in_threadpool(outlines.preview, path, filename, document_id, bytes(raw))

    @router.post("/outlines/previews/{id}/commit", response_model=OutlineDoc, operation_id="commitOutline",
                 responses=errors)
    def commit(id: str):
        return outlines.commit(path, id)

    @router.get("/outlines", response_model=OutlineList, operation_id="listOutlines", responses=errors)
    def listing():
        return outlines.listing(path)

    @router.get("/outlines/{id}", response_model=OutlineDetail, operation_id="getOutlineDocument", responses=errors)
    def detail(id: str, version: int | None = Query(None, ge=1, le=2**63-1)):
        return outlines.detail(path, id, version)

    @router.put("/outlines/{id}/nodes/{node_id}/concept", response_model=OutlineNode,
                operation_id="linkOutlineConcept", responses=errors)
    def link(id: str, node_id: str, body: OutlineLinkInput):
        return outlines.link(path, id, node_id, **body.model_dump(exclude_unset=True))

    @router.get("/network", response_model=LearningNetwork, operation_id="getLearningNetwork", responses=errors)
    def network():
        return learning_network.read(path)

    @router.post("/network/links", response_model=NetworkEdge, operation_id="addNetworkLink", responses=errors)
    def create_link(body: NetworkLinkInput):
        return learning_network.create(path, **body.model_dump())

    @router.delete("/network/links/{id}", status_code=204, response_class=Response,
                   operation_id="deleteNetworkLink", responses=errors)
    def delete_link(id: str):
        learning_network.remove(path, id)

    @router.get("/strategy", response_model=StudyStrategy, operation_id="getLearningStrategy", responses=errors)
    def recommendations(minutes: int = Query(15, ge=0, le=1440)):
        return strategy.read(path, minutes)

    return router
