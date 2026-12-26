"""Local course originals, reading positions and revisioned transcripts."""

import hashlib
import json
import os
import re
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from pypdf import PdfReader
from pypdf.errors import PyPdfError
from starlette.concurrency import run_in_threadpool

from . import trash_state
from .exam_store import StoreError, _transaction


FORMATS = {
    ".pdf": ("pdf", "application/pdf"),
    ".txt": ("text", "text/plain"),
    ".md": ("text", "text/markdown"),
    ".mp4": ("video", "video/mp4"),
    ".webm": ("video", "video/webm"),
    ".m4a": ("audio", "audio/mp4"),
    ".mp3": ("audio", "audio/mpeg"),
    ".wav": ("audio", "audio/wav"),
}

_INFO = """
    SELECT m.*, m.revision AS transcript_revision, t.source AS transcript_source,
           coalesce(t.segment_count, 0) AS segment_count
    FROM visible_materials m LEFT JOIN material_transcripts t
      ON t.material_id = m.id AND t.revision = m.revision
"""


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def directory(path):
    return path.with_name(path.name + ".materials")


def _file(path, row):
    return directory(path) / (row["digest"] + Path(row["filename"]).suffix.lower())


def _material(row):
    item = dict(row)
    item["tags"] = json.loads(item.pop("tags_json"))
    item["url"] = f"/api/materials/{row['id']}/file"
    return item


def info(connection, material_id):
    row = connection.execute(_INFO + " WHERE m.id = ?", (material_id,)).fetchone()
    if row is None:
        raise StoreError(404, "material_not_found", "找不到该资料。")
    return _material(row)


def list_materials(path):
    with _transaction(path) as connection:
        rows = connection.execute(_INFO + " ORDER BY m.updated_at DESC, m.rowid DESC")
        return {"materials": [_material(row) for row in rows]}


def _selection(db, ids):
    rows = db.execute(_INFO + " JOIN json_each(?) s ON s.value = m.id ORDER BY s.key", (ids,))
    return [_material(row) for row in rows]


def edit_metadata(path, revisions, fields):
    """Validate the entire selection before changing any row under the same writer lock."""
    if "module" in fields and not fields["module"]:
        fields = {**fields, "module": "未分类"}
    ids = json.dumps(list(revisions))
    with _transaction(path, write=True) as db:
        selected = _selection(db, ids)
        if len(selected) != len(revisions):
            raise StoreError(404, "material_not_found", "找不到所选资料，请刷新资料库。")
        changed = []
        for row in selected:
            base = revisions[row["id"]]
            current = row["metadata_revision"]
            # Retrying an already-applied patch leaves unrelated newer fields intact.
            if base <= current and all(row[key] == value for key, value in fields.items()):
                continue
            if base != current:
                raise StoreError(409, "stale_metadata", "资料信息已在其他窗口更新，请刷新后核对，未保存本次修改。")
            changed.append(row["id"])
        if not changed:
            return selected

        # Only fixed column names enter the SQL. A batch changes just the module.
        updates = {k: fields[k] for k in ("title", "module", "course", "teacher", "chapter") if k in fields}
        if "tags" in fields:
            updates["tags_json"] = json.dumps(fields["tags"], ensure_ascii=False)
        assignments = ", ".join(f"{column} = ?" for column in updates)
        db.execute(f"""
            UPDATE materials SET {assignments}, metadata_revision = metadata_revision + 1
            WHERE id IN (SELECT value FROM json_each(?))
        """, (*updates.values(), json.dumps(changed)))
        return _selection(db, ids)


def original(path, material_id):
    with _transaction(path) as connection:
        row = info(connection, material_id)
    file = _file(path, row)
    if not file.is_file() or file.is_symlink() or file.stat().st_size != row["size"]:
        raise StoreError(404, "original_missing", "原件缺失或大小异常，请重新上传同一文件恢复原件。")
    return file, row


def detail(path, material_id):
    with _transaction(path, write=True) as connection:
        # Opening a course counts as use. Range and HEAD requests never move it.
        connection.execute("UPDATE materials SET updated_at = ? WHERE id = ?", (_now(), material_id))
        row = info(connection, material_id)
        segments = connection.execute("""
            SELECT position, text FROM material_segments WHERE material_id = ? AND revision = ?
            ORDER BY ordinal
        """, (material_id, row["revision"]))
        bookmarks = connection.execute("""
            SELECT id, position, note, concept_id FROM material_bookmarks WHERE material_id = ?
            ORDER BY position, rowid
        """, (material_id,))
        return {"material": row, "segments": [dict(s) for s in segments],
                "bookmarks": [dict(b) for b in bookmarks]}


def _extract(file, kind):
    if kind == "pdf":
        try:
            with file.open("rb") as stream:
                if stream.read(5) != b"%PDF-":
                    raise ValueError
                stream.seek(0)
                reader = PdfReader(stream, strict=True)
                if reader.is_encrypted:
                    raise StoreError(422, "encrypted_pdf", "请先解除 PDF 密码保护再导入。")
                # Include image-only pages so clicking text always opens its actual page.
                pages = [(i, (page.extract_text() or "").strip()) for i, page in enumerate(reader.pages, 1)]
                if not pages:
                    raise ValueError
                return pages
        except (PyPdfError, ValueError, IndexError, KeyError, TypeError, RecursionError) as exc:
            raise StoreError(422, "invalid_pdf", "PDF 损坏或无法读取，请检查原件。") from exc
    if kind == "text":
        try:
            with file.open(encoding="utf-8-sig") as stream:
                paragraphs = [line.strip() for line in stream if line.strip()]
            if not paragraphs or any("\x00" in text for text in paragraphs):
                raise ValueError
            return list(enumerate(paragraphs, 1))
        except ValueError as exc:
            raise StoreError(422, "invalid_text", "请上传有内容的 UTF-8 文本或 Markdown。") from exc


def _check_wav_size(file):
    """First-frame decoding alone accepts a partially copied recording."""
    size = file.stat().st_size
    with file.open("rb") as stream:
        header = stream.read(12)
        if header[:4] != b"RIFF" or header[8:] != b"WAVE":
            return  # Let the demuxer handle other containers such as RF64.
        declared = int.from_bytes(header[4:8], "little")
        if declared != 0xffffffff and declared + 8 > size:
            raise StoreError(422, "truncated_wav", "WAV 文件短于声明的长度，请重新复制完整录音。")
        while chunk := stream.read(8):
            if len(chunk) != 8:
                raise StoreError(422, "truncated_wav", "WAV 文件块不完整，请检查原件。")
            length = int.from_bytes(chunk[4:], "little")
            if chunk[:4] == b"data" and length in (0, 0xffffffff):
                break  # Streaming encoders can leave the data length unspecified.
            if stream.tell() + length > size:
                raise StoreError(422, "truncated_wav", "WAV 音频数据不完整，请重新上传原件。")
            stream.seek(length + length % 2, os.SEEK_CUR)


def _media_duration(file, kind, suffix):
    import av

    if suffix == ".wav":
        _check_wav_size(file)
    demuxer = {".mp4": "mov", ".m4a": "mov", ".webm": "matroska", ".mp3": "mp3", ".wav": "wav"}[suffix]
    try:
        with file.open("rb") as stream, av.open(stream, format=demuxer, options={"protocol_whitelist": "pipe"}) as media:
            tracks = [track for track in media.streams if track.type == kind]
            if not tracks or next(media.decode(tracks[0]), None) is None:
                raise ValueError
            if media.duration_estimation_method in ("pts", "stream") and media.duration and media.duration > 0:
                return media.duration / av.time_base
            return None
    except (av.FFmpegError, ValueError, EOFError) as exc:
        raise StoreError(422, "invalid_media", "音视频与文件类型不符或无法解码，请检查原件。") from exc


def backfill_durations(path):
    """Probe old course files outside the SQLite writer lock."""
    with _transaction(path) as db:
        rows = db.execute("""
            SELECT id, digest, filename, kind FROM visible_materials
            WHERE kind IN ('audio', 'video') AND duration_seconds IS NULL
        """).fetchall()
    updates = []
    for row in rows:
        file = _file(path, row)
        if file.is_symlink():
            continue
        try:
            duration = _media_duration(file, row["kind"], file.suffix)
        except (OSError, StoreError):
            continue
        if duration is not None:
            updates.append((duration, row["id"]))
    if updates:
        with _transaction(path, write=True) as db:
            db.executemany("""
                UPDATE materials SET duration_seconds = ? WHERE id = ? AND duration_seconds IS NULL
            """, updates)


def write_revision(connection, row, source, segments, raw_text=None):
    if source != "original":
        segments = [(_media_position(row["duration_seconds"], pos), text) for pos, text in segments]
    revision = row["revision"] + 1
    now = _now()
    connection.execute("""
        INSERT INTO material_transcripts(material_id, revision, source, raw_text, created_at, segment_count)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (row["id"], revision, source, raw_text, now, len(segments)))
    connection.executemany("""
        INSERT INTO material_segments(material_id, revision, ordinal, position, text) VALUES (?, ?, ?, ?, ?)
    """, ((row["id"], revision, i, pos, text) for i, (pos, text) in enumerate(segments)))
    connection.execute("""
        UPDATE materials SET revision = ?, transcript_status = 'ready', error = NULL,
            worker_pid = NULL, job_id = NULL, updated_at = ? WHERE id = ?
    """, (revision, now, row["id"]))


def _publish(path, temp, digest, filename, title, module, kind, mime):
    size = temp.stat().st_size
    if not size:
        raise StoreError(422, "empty_material", "文件为空，请重新选择。")
    with _transaction(path) as db:
        known = db.execute("""
            SELECT id, digest, filename, kind, duration_seconds FROM materials WHERE digest = ?
        """, (digest,)).fetchone()
        if known:
            trash_state.generation(db, "material", known["id"])
    if known:
        # Trust the previously validated format, even if the copy was renamed.
        # Keep large-file verification outside the SQLite writer lock.
        existing = _file(path, known)
        duration = None
        if known["kind"] in ("audio", "video") and known["duration_seconds"] is None:
            duration = _media_duration(temp, known["kind"], existing.suffix)
        intact = False
        if existing.is_file() and not existing.is_symlink() and existing.stat().st_size == size:
            with existing.open("rb") as stream:
                intact = hashlib.file_digest(stream, "sha256").hexdigest() == digest
        with _transaction(path, write=True) as db:
            trash_state.generation(db, "material", known["id"])
            info(db, known["id"])
            if not intact:
                os.replace(temp, existing)
            if duration is not None:
                db.execute("UPDATE materials SET duration_seconds = ? WHERE id = ? AND duration_seconds IS NULL",
                           (duration, known["id"]))
            return {**info(db, known["id"]), "import_status": "existing"}

    media = kind in ("audio", "video")
    duration = _media_duration(temp, kind, Path(filename).suffix.lower()) if media else None
    segments = [] if media else _extract(temp, kind)
    with _transaction(path, write=True) as db:
        other = db.execute("SELECT id FROM materials WHERE digest = ?", (digest,)).fetchone()
        if other:
            trash_state.generation(db, "material", other["id"])
            return {**info(db, other["id"]), "import_status": "existing"}
        material_id = str(uuid4())
        trash_state.writable(db, "material", material_id)
        db.execute("""
            INSERT INTO materials(id, digest, title, module, filename, kind, mime, size, position,
                                  updated_at, duration_seconds)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (material_id, digest, title, module, filename, kind, mime, size, 1 if segments else 0, _now(), duration))
        row = info(db, material_id)
        if segments:
            write_revision(db, row, "original", segments)
        os.replace(temp, _file(path, row))
        return {**info(db, material_id), "import_status": "created"}


def _write_chunk(stream, digest, chunk):
    stream.write(chunk)
    digest.update(chunk)


async def upload(path, chunks, filename, module, title):
    name = Path(filename.replace("\\", "/")).name.strip()
    suffix = Path(name).suffix.lower()
    if suffix not in FORMATS:
        raise StoreError(415, "unsupported_material", "支持 PDF、TXT、MD、MP4、WebM、M4A、MP3 和 WAV 文件。")
    title = (title or "").strip() or Path(name).stem
    module = module.strip() or "未分类"
    temp = None
    try:
        directory(path).mkdir(mode=0o700, parents=True, exist_ok=True)
        digest = hashlib.sha256()
        with tempfile.NamedTemporaryFile(dir=directory(path), delete=False, suffix=".part") as stream:
            temp = Path(stream.name)
            async for chunk in chunks:
                await run_in_threadpool(_write_chunk, stream, digest, chunk)
        return await run_in_threadpool(_publish, path, temp, digest.hexdigest(), name, title, module, *FORMATS[suffix])
    except (OSError, sqlite3.OperationalError) as exc:
        raise StoreError(507, "storage_error", "保存资料失败，请检查本机可用空间与目录权限。") from exc
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def _media_position(duration, position):
    if duration is None or position <= duration:
        return position
    if position <= duration + 0.001:
        return duration  # Browser floating point and millisecond subtitle rounding.
    raise StoreError(422, "invalid_position", "定位时间超过音视频时长，请核对时间。")


def _check_position(row, position):
    if row["kind"] in ("pdf", "text") and (not position.is_integer() or not 1 <= position <= row["segment_count"]):
        raise StoreError(422, "invalid_position", "请填写资料中有效的页码或段落序号，从 1 开始。")
    return _media_position(row["duration_seconds"], position)


def save_position(path, material_id, position):
    with _transaction(path, write=True) as db:
        position = _check_position(info(db, material_id), position)
        db.execute("UPDATE materials SET position = ?, updated_at = ? WHERE id = ?", (position, _now(), material_id))


def save_bookmark(path, material_id, bookmark_id, position, note, concept_id):
    with _transaction(path, write=True) as db:
        position = _check_position(info(db, material_id), position)
        if concept_id is not None and not db.execute(
            "SELECT 1 FROM visible_concepts WHERE id = ?", (concept_id,)
        ).fetchone():
            raise StoreError(404, "concept_not_found", "关联的学习概念不存在。")
        saved = db.execute("""
            INSERT INTO material_bookmarks(id, material_id, position, note, concept_id) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET position = excluded.position, note = excluded.note,
                concept_id = excluded.concept_id WHERE material_bookmarks.material_id = excluded.material_id
        """, (bookmark_id, material_id, position, note, concept_id))
        if saved.rowcount == 0:
            raise StoreError(409, "bookmark_conflict", "此书签编号已属于其他资料。")
        db.execute("UPDATE materials SET updated_at = ? WHERE id = ?", (_now(), material_id))


def delete_bookmark(path, material_id, bookmark_id):
    with _transaction(path, write=True) as db:
        info(db, material_id)
        deleted = db.execute("DELETE FROM material_bookmarks WHERE material_id = ? AND id = ?",
                             (material_id, bookmark_id))
        if deleted.rowcount:
            db.execute("UPDATE materials SET updated_at = ? WHERE id = ?", (_now(), material_id))


_TIMESTAMP = re.compile(r"(?:(\d{1,5}):)?([0-5]?\d):([0-5]\d)(?:[,.](\d{1,3}))?")


def _seconds(value):
    match = _TIMESTAMP.fullmatch(value)
    if not match:
        raise StoreError(422, "invalid_timestamp", "字幕时间格式无效，请检查 SRT 或 VTT 时间行。")
    hours, minutes, seconds, fraction = match.groups("0")
    return 3600 * int(hours) + 60 * int(minutes) + int(seconds) + int(fraction.ljust(3, "0")) / 1000


def _parse_subtitles(text, duration):
    source = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not source or "\x00" in source:
        raise StoreError(422, "empty_transcript", "请填写有效的字幕或笔记。")
    if "-->" not in source and not source.startswith("WEBVTT"):
        # Plain text supplies no timing evidence. Link back to the beginning.
        return [(0, line.strip()) for line in source.splitlines() if line.strip()]
    segments = []
    for block in re.split(r"\n[ \t]*\n+", source):
        lines = block.strip().splitlines()
        if not lines or lines[0].split()[0] in {"NOTE", "STYLE", "REGION"}:
            continue
        if lines[0].startswith("WEBVTT") and "-->" not in block:
            continue
        if "-->" not in lines[0]:
            lines = lines[1:]  # optional SRT sequence number or VTT cue ID
        if not lines or "-->" not in lines[0]:
            raise StoreError(422, "invalid_subtitle", "字幕片段缺少起止时间，请核对后重新导入。")
        bounds = re.fullmatch(r"(\S+)\s*-->\s*(\S+)(?:\s+.*)?", lines[0].strip())
        if not bounds:
            raise StoreError(422, "invalid_subtitle", "请检查字幕起止时间。")
        start, end = _seconds(bounds[1]), _seconds(bounds[2])
        body = "\n".join(lines[1:]).strip()
        if end <= start or not body or "-->" in body:
            raise StoreError(422, "invalid_subtitle", "请检查字幕时间顺序、片段内容和分隔空行。")
        _media_position(duration, end)
        segments.append((start, body))
    if not segments:
        raise StoreError(422, "empty_transcript", "未找到可用的字幕片段。")
    return sorted(segments, key=lambda segment: segment[0])


def require_media(row):
    if row["kind"] not in ("video", "audio"):
        raise StoreError(409, "not_media", "字幕和语音转写仅用于音视频资料。")


def save_transcript(path, material_id, text, base_revision):
    with _transaction(path, write=True) as db:
        row = info(db, material_id)
        require_media(row)
        same = db.execute("""
            SELECT 1 FROM material_transcripts
            WHERE material_id = ? AND revision = ? AND source = 'manual' AND raw_text = ?
        """, (material_id, row["revision"], text)).fetchone()
        if same:
            return row
        if row["revision"] != base_revision:
            raise StoreError(409, "stale_transcript", "字幕已更新，请保留草稿并对照最新版本后再保存。")
        segments = _parse_subtitles(text, row["duration_seconds"])
        write_revision(db, row, "manual", segments, text)
        return info(db, material_id)
