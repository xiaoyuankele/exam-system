"""Run the built study workspace and its API on one loopback port."""

import argparse
import os
from pathlib import Path

import uvicorn
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

from .main import create_app


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DIST = ROOT / "frontend" / "dist"
ASSET_TYPES = {
    ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
    ".wasm": "application/wasm", ".bcmap": "application/octet-stream",
    ".icc": "application/vnd.iccprofile", ".pfb": "application/x-font-type1",
    ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".ico": "image/x-icon", ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif",
}


def _html_navigation(headers):
    if headers.get("sec-fetch-mode", "navigate") != "navigate":
        return False
    for part in headers.get("accept", "").lower().split(","):
        mime, *params = (value.strip() for value in part.split(";"))
        if mime in ("text/html", "application/xhtml+xml"):
            return not any(p.startswith("q=") and p[2:].strip("0.") == "" for p in params)
    return False


class StudyFiles(StaticFiles):
    async def get_response(self, path, scope):
        parts = scope["path"].strip("/").split("/")
        if (scope["method"] not in {"GET", "HEAD"} or parts[0] == "api"
                or any(p.startswith(".") or "\\" in p or "\x00" in p for p in parts)):
            raise HTTPException(404)
        suffix = Path(path).suffix.lower()
        if path in (".", "index.html"):
            path = "index.html"
        elif not suffix and parts[0] not in ("assets", "pdfjs"):
            if not _html_navigation(Headers(scope=scope)):
                raise HTTPException(404)
            path = "index.html"
        elif suffix not in ASSET_TYPES:
            raise HTTPException(404)
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            if path == "index.html":
                response.headers["Cache-Control"] = "no-cache"
            else:
                response.headers["Content-Type"] = ASSET_TYPES[suffix]
            response.headers["X-Content-Type-Options"] = "nosniff"
        return response


def create_study_app():
    if not os.getenv("EXAM_DB_PATH"):
        from scripts.study_backup import workspace_root

        runtime = Path.home() / "Library/Application Support/io.github.xiaoyuankele.exam-system/study"
        try:
            workspace_root(ROOT, runtime)
        except (ValueError, OSError) as exc:
            raise RuntimeError(f"学习库位置校验失败，已停止启动。{exc}") from exc
    dist = Path(os.getenv("EXAM_WEB_DIST") or DEFAULT_DIST).resolve()
    index = dist / "index.html"
    if dist == ROOT or not index.is_file() or index.is_symlink():
        raise RuntimeError("找不到前端构建产物，请在仓库根目录运行 npm --prefix frontend run build。")
    app = create_app(seed_demo=os.getenv("EXAM_SEED_DEMO") == "1")
    # Let FastAPI resolve known routes, redirects and method errors first.
    app.router.default = StudyFiles(directory=dist)
    return app


def main():
    parser = argparse.ArgumentParser(description="在本机启动考公备考软件")
    parser.add_argument("--port", type=int, default=5173)
    args = parser.parse_args()
    try:
        app = create_study_app()
    except RuntimeError as exc:
        parser.error(str(exc))
    uvicorn.run(app, host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
