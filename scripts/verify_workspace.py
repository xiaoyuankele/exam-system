"""Run a built workspace and a browser against a disposable study database."""

import argparse
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.study import create_study_app


def exercise(folder: Path, dist: Path):
    # Neither inherited settings nor a running developer server may select the user's database.
    settings = {
        "EXAM_DB_PATH": str(folder / "check.sqlite3"),
        "EXAM_LEARNING_INBOX": str(folder / "inbox"),
        "EXAM_SEED_DEMO": "0",
        "EXAM_WEB_DIST": str(dist.resolve()),
        "EXAM_AI_PYTHON": str(folder / "no-model"),
        # A developer's real account and local OCR installation stay outside this gate.
        "DASHSCOPE_API_KEY": "",
        "EXAM_AI_BUDGET_CNY": "",
        "EXAM_MINERU_PYTHON": str(folder / "no-mineru"),
        "EXAM_TRANSFER_HOST": "127.0.0.1",
        "STUDY_CHECK_ID": secrets.token_hex(),
    }
    with patch.dict(os.environ, settings), socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        app = create_study_app()

        @app.get("/api/test-workspace")
        def identity():
            return {"id": settings["STUDY_CHECK_ID"]}

        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
        worker = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()
        limit = time.monotonic() + 15
        try:
            while not server.started:
                if not worker.is_alive() or time.monotonic() > limit:
                    raise RuntimeError("隔离测试服务未能启动")
                worker.join(timeout=0.03)
            subprocess.run(
                ["node", "scripts/verify_workspace.mjs", str(port)],
                cwd=ROOT, check=True, timeout=120,
            )
        finally:
            server.should_exit = True
            worker.join(timeout=10)
            if worker.is_alive():
                raise RuntimeError("隔离测试服务未正常退出")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="用临时学习库联调构建后的工作台")
    parser.add_argument("--dist", type=Path, default=ROOT / "frontend/dist",
                        help="待验收的前端构建目录，默认使用 frontend/dist")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="study-check-") as tmp:
        exercise(Path(tmp), args.dist)
