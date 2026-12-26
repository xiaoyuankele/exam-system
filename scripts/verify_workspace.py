"""Run a built workspace and a browser against a disposable study database."""

import argparse
import hashlib
import os
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.study import create_study_app
from fastapi.testclient import TestClient
from scripts.study_backup import backup, verify


def note_drawings(history):
    """Collect both current and historical note drawing ids."""
    expected = {}
    for versions in history.values():
        for note in versions:
            for block in note.get("blocks", []):
                if block["kind"] == "drawing":
                    expected[block["asset_id"]] = "note"
    return expected


def learning_evidence(database: Path):
    """Compare the learner's notes, versions, source links and images on fresh starts."""
    with patch.dict(os.environ, EXAM_DB_PATH=str(database)), TestClient(create_study_app()) as client:
        export = client.get("/api/scratch/export").raise_for_status().json()
        assert export["total"] == len(export["items"]) > 0
        assert any(row["reviewed"] and row["corrected_text"] for row in export["items"])
        hashes = {}
        for row in export["items"]:
            for field in ("image_url", "thumbnail_url"):
                url = row[field]
                assert url.startswith("/api/scratch/")
                raw = client.get(url).raise_for_status().content
                assert raw
                hashes[url] = hashlib.sha256(raw).hexdigest()
        notes = client.get("/api/course-notes").raise_for_status().json()
        assert notes["total"] == len(notes["items"]) >= 2
        history = {}
        note_images = {}
        for note in notes["items"]:
            base = f"/api/materials/{note['material_id']}/notes/{note['id']}"
            versions = client.get(base + "/history").raise_for_status().json()["items"]
            history[note["id"]] = versions
            for version in versions:
                for block in version.get("blocks", []):
                    if block["kind"] != "image":
                        continue
                    url = f"{base}/images/{block['asset_id']}"
                    if url not in note_images:
                        raw = client.get(url).raise_for_status().content
                        assert raw
                        note_images[url] = hashlib.sha256(raw).hexdigest()
        assert len(note_images) >= 2, "应覆盖现版与仅在历史版本中保留的原图"
        assert any(len(versions) > 1 for versions in history.values())
        assert any(len(row["refs"]) >= 5 for row in notes["items"])
        assets = note_drawings(history)
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
            assets.update(conn.execute("SELECT id,kind FROM artworks WHERE kind <> 'note'"))
        assert set(assets.values()) == {"note", "capture", "example", "review"}
        drawings_by_id = {}
        for uid, kind in assets.items():
            art = client.get("/api/artworks/" + uid).raise_for_status().json()
            assert art["owner"]["kind"] == kind
            for field in ("original_url", "preview_url"):
                if url := art[field]:
                    assert url.startswith(f"/api/artworks/{uid}/")
                    raw = client.get(url).raise_for_status().content
                    assert raw
                    hashes[url] = hashlib.sha256(raw).hexdigest()
            drawings_by_id[uid] = art
        classroom = client.get("/api/course-practice/examples").raise_for_status().json()
        totals = client.get("/api/course-practice/stats").raise_for_status().json()
        assert totals["independent"]["correct"] >= 1 and totals["taught"]["correct"] >= 1
        attempts = client.get("/api/attempts").raise_for_status().json()["attempts"]
        grades = {}
        practice_images = {}
        for attempt in attempts:
            result = client.get("/api/attempts/" + attempt["id"]).raise_for_status().json()
            counts = client.get("/api/course-practice/stats",
                                params={"task_id": attempt["task_id"]}).raise_for_status().json()
            grades[attempt["id"]] = result["answers"], result["score"], counts
            task = client.get("/api/tasks/" + attempt["task_id"]).raise_for_status().json()["task"]
            if task.get("is_course_practice"):
                for question in task["questions"]:
                    for image in question.get("images", []):
                        url = image["url"]
                        assert url.startswith("/api/questions/")
                        data = client.get(url).raise_for_status().content
                        practice_images[url] = hashlib.sha256(data).hexdigest()
        assert any(c["taught"]["correct"] and c["independent"]["correct"] for _, _, c in grades.values())
        assert practice_images, "含图补录题应保留本人的未批注底图"
        return export, hashes, notes, history, note_images, drawings_by_id, classroom, totals, grades, practice_images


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
                cwd=ROOT, check=True, timeout=420,
            )
        finally:
            server.should_exit = True
            worker.join(timeout=10)
            if worker.is_alive():
                raise RuntimeError("隔离测试服务未正常退出")

        # Use the same backup command as the daily workspace. Only start the copy.
        source = Path(settings["EXAM_DB_PATH"])
        expected = learning_evidence(source)
        snapshot = backup(source, folder / "backups", None)
        restore = folder / "restored"
        shutil.copytree(snapshot, restore)
        assert learning_evidence(restore / "exam.sqlite3") == expected
        assert verify(snapshot)
        print("通过。恢复备份后原件、笔记历史、引用、画稿、例题状态、原答案、成绩和各类统计一致。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="用临时学习库联调构建后的工作台")
    parser.add_argument("--dist", type=Path, default=ROOT / "frontend/dist",
                        help="待验收的前端构建目录，默认使用 frontend/dist")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="study-check-") as tmp:
        exercise(Path(tmp), args.dist)
