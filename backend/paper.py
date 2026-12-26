"""Original paper answer sheets and question regions."""

import base64
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from collections import defaultdict
from io import BytesIO
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import quote

from PIL import Image

from . import objective
from .exam_store import StoreError, _transaction, record_contact
from .offline import offline_env


MAX_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 50_000_000
FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
IMAGE_DECODE = BoundedSemaphore(1)


def check_size(size):
    if size > MAX_BYTES:
        raise StoreError(413, "image_too_large", "每张照片最多 15 MiB。")


def image_bytes(encoded):
    if len(encoded) > 4 * ((MAX_BYTES + 2) // 3):
        raise StoreError(413, "image_too_large", "每张照片最多 15 MiB。")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except ValueError as exc:
        raise StoreError(422, "invalid_base64", "照片编码无效，请重新选择图片。") from exc
    check_size(len(raw))
    return raw


def _validate_image(raw):
    return decode_image(raw)[0]


def decode_image(raw, derive=None):
    """Verify the full image once; optionally derive a preview before closing it."""
    check_size(len(raw))
    try:
        with Image.open(BytesIO(raw), formats=list(FORMATS)) as picture:
            media_type = FORMATS[picture.format]
            if picture.width * picture.height > MAX_PIXELS or max(picture.size) > 12000:
                raise StoreError(413, "image_too_large", "请将图片缩至 5000 万像素以内，单边不超过 12000 像素。")
            if getattr(picture, "n_frames", 1) != 1:
                raise StoreError(422, "animated_image", "请上传单张静态照片。")
            picture.verify()
        # JPEG's verify() alone does not detect all truncated image streams.
        with Image.open(BytesIO(raw), formats=list(FORMATS)) as picture:
            picture.load()
            return media_type, derive(picture) if derive else None
    except Image.DecompressionBombError as exc:
        raise StoreError(413, "image_too_large", "图片像素过多，请缩小后上传。") from exc
    except (OSError, SyntaxError, ValueError, OverflowError) as exc:
        raise StoreError(422, "invalid_image", "请上传完整的 JPEG、PNG 或 WebP 照片。") from exc


def require_paper(connection, task_id, *, writable=False):
    task = connection.execute("""
        SELECT t.kind, a.id AS attempt_id FROM tasks t
        LEFT JOIN attempts a ON a.task_id = t.id WHERE t.id = ?
    """, (task_id,)).fetchone()
    if task is None:
        raise StoreError(404, "task_not_found", "找不到该任务。")
    if task["kind"] != "paper":
        raise StoreError(409, "not_paper", "此功能仅用于纸上作答。")
    if writable and task["attempt_id"]:
        raise StoreError(409, "paper_locked", "本次纸卷已交卷，原稿已锁定。")


def _page(row):
    encoded = row["regions_json"]
    regions = json.loads(encoded)
    return {
        "id": row["id"], "filename": row["filename"], "regions": regions,
        "revision": row["revision"],
        "url": f"/api/tasks/{quote(row['task_id'], safe='')}/pages/{row['id']}",
    }


def _lookup(connection, task_id, page_id):
    row = connection.execute("""
        SELECT id, task_id, filename, regions_json, revision FROM paper_pages WHERE task_id = ? AND id = ?
    """, (task_id, page_id)).fetchone()
    if not row:
        raise StoreError(404, "page_not_found", "该任务下没有这张答卷。")
    return _page(row)


def list_pages(path, task_id):
    with _transaction(path) as connection:
        require_paper(connection, task_id)
        rows = connection.execute("""
            SELECT id, task_id, filename, regions_json, revision FROM paper_pages WHERE task_id = ? ORDER BY rowid
        """, (task_id,))
        return {"pages": [_page(row) for row in rows]}


def image(path, task_id, page_id):
    with _transaction(path) as connection:
        row = connection.execute("""
            SELECT original, media_type FROM paper_pages WHERE task_id = ? AND id = ?
        """, (task_id, page_id)).fetchone()
        if row is None:
            raise StoreError(404, "page_not_found", "该任务下没有这张答卷。")
        return row["original"], row["media_type"]


def save_page(path, task_id, page_id, raw, filename=None, *, session_valid=None):
    media_type = _validate_image(raw)
    name = (filename or "").replace("\\", "/").split("/")[-1].strip()[:255]
    name = name or "答卷." + media_type.split("/")[-1]
    with _transaction(path, write=True) as connection:
        if session_valid is not None and not session_valid():
            raise StoreError(410, "transfer_ended", "本次传图已结束，请重新扫码。")
        require_paper(connection, task_id, writable=True)
        saved = connection.execute("""
            INSERT INTO paper_pages(id, task_id, filename, media_type, original, revision)
            VALUES (?, ?, ?, ?, ?, lower(hex(randomblob(16))))
            ON CONFLICT(id) DO NOTHING
        """, (page_id, task_id, name, media_type, raw))
        if not saved.rowcount and not connection.execute("""
            SELECT 1 FROM paper_pages WHERE id = ? AND task_id = ? AND original = ?
        """, (page_id, task_id, raw)).fetchone():
            raise StoreError(409, "page_conflict", "答卷页编号已使用，请重新选择照片。")
        return _lookup(connection, task_id, page_id)


def _check_revision(page, base_revision):
    if page["revision"] != base_revision:
        raise StoreError(409, "stale_page", "答卷批注已更新，请保留草稿，重新核对后再操作。")


def save_regions(path, task_id, page_id, regions, base_revision):
    with _transaction(path, write=True) as connection:
        require_paper(connection, task_id, writable=True)
        page = _lookup(connection, task_id, page_id)
        ids = {r[0] for r in connection.execute("SELECT question_id FROM task_questions WHERE task_id = ?", (task_id,))}
        if any(region["question_id"] not in ids for region in regions):
            raise StoreError(422, "invalid_question", "选区关联的题目不属于这份纸卷。")
        if page["regions"] == regions:
            return page
        _check_revision(page, base_revision)
        for question_id in {region["question_id"] for region in regions}:
            record_contact(connection, task_id, question_id)
        connection.execute("""
            UPDATE paper_pages SET regions_json = ?, revision = lower(hex(randomblob(16)))
            WHERE task_id = ? AND id = ?
        """, (json.dumps(regions, ensure_ascii=False), task_id, page_id))
        return _lookup(connection, task_id, page_id)


def delete_page(path, task_id, page_id, base_revision):
    with _transaction(path, write=True) as connection:
        require_paper(connection, task_id, writable=True)
        _check_revision(_lookup(connection, task_id, page_id), base_revision)
        connection.execute("DELETE FROM paper_pages WHERE task_id = ? AND id = ?", (task_id, page_id))


def recognize_text(raw):
    if sys.platform == "darwin" and shutil.which("swift"):
        cache = Path(tempfile.gettempdir()) / "exam-vision-module-cache"
        command = ["swift", "-module-cache-path", str(cache), str(Path(__file__).with_name("recognize.swift"))]
    elif shutil.which("tesseract"):
        command = ["tesseract", "stdin", "stdout", "--psm", "6"]
    else:
        raise OSError("No local OCR runtime")
    result = subprocess.run(command, input=raw, capture_output=True, timeout=60, check=True, env=offline_env())
    return result.stdout.decode("utf-8").strip()


def _candidates(rows, text):
    questions = defaultdict(list)
    for row in rows:
        questions[row["number"]].append(row)
    lines = defaultdict(list)
    for line in text.splitlines():
        line = unicodedata.normalize("NFKC", line).strip()
        prefix = re.match(r"^(?:第\s*)?([0-9]{1,9})", line)
        if prefix:
            lines[int(prefix[1])].append(line)
    candidates = []
    for number, matches in lines.items():
        if len(matches) != 1 or len(questions[number]) != 1:
            continue
        row = questions[number][0]
        if row["selected"] is not None or row["question_type"] == "written":
            continue
        answer = re.fullmatch(r"(?:第\s*)?[0-9]+(?:\s*题\s*[:.、]?|\s*[:.、]|\s+)\s*([\w-]+(?:[,、]\s*[A-Z])*)", matches[0])
        if answer:
            if row["question_type"] in objective.COMBINATIONS:
                ids = {o["id"] for o in json.loads(row["options_json"])}
                try:
                    combination = objective.reference(row["question_type"], answer[1], ids)
                except ValueError:
                    continue
                candidates.append({"question_id": row["id"], "option_id": combination})
                continue
            options = [o["id"] for o in json.loads(row["options_json"]) if o["id"].casefold() == answer[1].casefold()]
            if len(options) == 1:
                candidates.append({"question_id": row["id"], "option_id": options[0]})
    return candidates


def recognize(path, task_id, page_id):
    with _transaction(path) as connection:
        require_paper(connection, task_id, writable=True)
    raw, _ = image(path, task_id, page_id)
    try:
        text = recognize_text(raw)
    except (OSError, subprocess.SubprocessError, UnicodeError) as exc:
        raise StoreError(503, "ocr_unavailable", "本机暂时无法识别，请对照原图手动填涂并核对答案。") from exc
    # A slow local recognizer may finish after a page was deleted or a selection changed.
    with _transaction(path) as connection:
        require_paper(connection, task_id, writable=True)
        if not connection.execute("""
            SELECT 1 FROM paper_pages WHERE task_id = ? AND id = ? AND original = ?
        """, (task_id, page_id, raw)).fetchone():
            raise StoreError(409, "page_changed", "识别期间答卷页已变更，请重新核对。")
        rows = connection.execute("""
            SELECT q.id, b.number, q.options_json, q.question_type, d.payload ->> 'selected' AS selected
            FROM task_questions tq JOIN question_versions q ON q.id = tq.question_id
            JOIN bank_versions b ON b.question_id = q.id
            LEFT JOIN task_decisions d ON d.task_id = tq.task_id AND d.question_id = tq.question_id
            WHERE tq.task_id = ?
        """, (task_id,))
        return {"text": text, "candidates": _candidates(rows, text)}
