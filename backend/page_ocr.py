"""Read the current PDF text layer or run a local single-page OCR fallback."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from threading import BoundedSemaphore

from . import materials, paper
from .exam_store import StoreError, _transaction
from .material_questions import require_pdf
from .offline import offline_env


_LOCAL = Path(__file__).resolve().parents[1] / ".local-data"
_SLOT = BoundedSemaphore(1)
_MODELS = json.loads(Path(__file__).with_name("mineru_files.json").read_text())


def runtime():
    python = Path(os.getenv("EXAM_MINERU_PYTHON") or _LOCAL / "mineru-runtime/bin/python")
    config = Path(os.getenv("EXAM_MINERU_CONFIG") or _LOCAL / "mineru-models/mineru.json")
    try:
        directory = Path(json.loads(config.read_text(encoding="utf-8"))["models-dir"]["pipeline"])
        if (directory.is_absolute() and python.is_file() and os.access(python, os.X_OK)
                and all((directory / "models" / name).is_file() for name in _MODELS)):
            return python, config.resolve()
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return None


def fallback():
    if sys.platform == "darwin" and shutil.which("swift"):
        return "Vision"
    return "Tesseract" if shutil.which("tesseract") else None


def engine():
    return "MinerU" if runtime() else fallback() or "PDF 文本层"


def source(path, material_id, page):
    with _transaction(path) as db:
        row = require_pdf(db, material_id, page)
        segment = db.execute("""
            SELECT text FROM material_segments WHERE material_id=? AND revision=? AND position=?
        """, (material_id, row["revision"], page)).fetchone()
    original, _ = materials.original(path, material_id)
    try:
        with original.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != row["digest"]:
                raise StoreError(409, "original_changed", "原件与导入时不一致，请先重新上传原件。")
    except OSError as exc:
        raise StoreError(404, "original_missing", "请先重新上传同一份讲义恢复原件。") from exc
    return original, segment["text"].strip() if segment else ""


def render(original, page):
    result = subprocess.run(
        [sys.executable, "-I", "-B", str(Path(__file__).with_name("page_render.py")), str(original), str(page)],
        env=offline_env(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=True, timeout=30,
    )
    if not result.stdout.startswith(b"\x89PNG\r\n\x1a\n") or len(result.stdout) > 9 * 1024**2:
        raise ValueError("invalid page image")
    return result.stdout


def mineru(original, page, settings):
    python, config = settings
    env = offline_env()
    env.update(MINERU_TOOLS_CONFIG_JSON=str(config), OMP_NUM_THREADS="3", OPENBLAS_NUM_THREADS="1",
               VECLIB_MAXIMUM_THREADS="3", MKL_NUM_THREADS="3", MINERU_MODEL_SOURCE="local")
    with _SLOT:
        result = subprocess.run(
            [str(python), "-I", "-B", str(Path(__file__).with_name("mineru_worker.py")), str(original), str(page)],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=240, check=True,
        )
    output = json.loads(result.stdout)
    if not isinstance(output, dict) or not isinstance(output.get("text"), str) or type(output.get("figure")) is not bool:
        raise ValueError("invalid local OCR response")
    output["text"].encode("utf-8")
    return output["text"].strip(), output["figure"]


FAILURES = (OSError, subprocess.SubprocessError, ValueError, RecursionError)


def recognize(original, page, text):
    notices = []
    image = None
    if settings := runtime():
        try:
            raw, figure = mineru(original, page, settings)
            if raw:
                return raw, "MinerU", figure, image, notices
        except FAILURES:
            pass
        notices.append("MinerU 未能读取本页。")
    if name := fallback():
        try:
            image = render(original, page)
            raw = paper.recognize_text(image).strip()
            if raw:
                return raw, name, False, image, notices
        except FAILURES:
            pass
        notices.append(f"{name} 未能读取本页。")
    if not text:
        notices.append("没有识别到文字，可对照原页手动整理。")
    return text, "PDF 文本层", False, image, notices
