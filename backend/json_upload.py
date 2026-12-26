"""Bound JSON upload buffers, including bodies streamed in chunks."""

import json
from ipaddress import ip_address
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from .exam_store import StoreError


class _UploadRequest(Request):
    async def json(self):
        data = await self.body()
        if len(data) > 1024**2:
            return await run_in_threadpool(json.loads, data)
        return await super().json()


def limited_request(request, limit, message):
    size = 0
    length = request.headers.get("content-length", "")
    if length.isascii() and length.isdecimal() and (len(length) > 16 or int(length) > limit):
        raise HTTPException(413, message)

    async def receive():
        nonlocal size
        chunk = await request.receive()
        size += len(chunk.get("body", b""))
        if size > limit:
            raise HTTPException(413, message)
        return chunk

    return _UploadRequest(request.scope, receive)


def _local(request):
    # Real network peers must be loopback, regardless of the Host header.
    if not request.client:
        return False
    try:
        if request.client.host != "testclient" and not ip_address(request.client.host).is_loopback:
            return False
        host = request.url.hostname
        if host not in ("localhost", "127.0.0.1", "::1", "testserver"):
            return False
        origin = request.headers.get("origin")
        if origin and urlsplit(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
            return False
        return request.headers.get("sec-fetch-site") not in ("cross-site", "same-site")
    except ValueError:
        return False


class LocalRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        limit = {"uploadScratch": 21, "uploadNoteImage": 21, "saveArtwork": 44}.get(self.operation_id, 1) * 1024**2

        async def local_only(request: Request):
            if not _local(request):
                raise StoreError(403, "local_only", "此内容仅允许从本机打开。")
            response = await handler(limited_request(request, limit, "请求过大，请缩小照片或文字后重试。"))
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
            response.headers["X-Content-Type-Options"] = "nosniff"
            return response

        return local_only
