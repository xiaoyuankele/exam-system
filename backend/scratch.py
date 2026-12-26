"""Daily scratch work stays separate from attempts, grades and study-time entries."""

import hashlib
import json
import subprocess
from datetime import datetime, timezone
from io import BytesIO
from threading import BoundedSemaphore
from uuid import UUID, uuid5

from PIL import Image, ImageOps

from . import paper, trash_state
from .exam_store import StoreError, _transaction
from .question_parser import normalized


_OCR = BoundedSemaphore(1)
_SELECT = """
    SELECT s.*, (
        SELECT latest.id FROM question_versions q
        JOIN question_versions latest ON latest.question_key=q.question_key
        WHERE q.id=s.question_id ORDER BY latest.version DESC LIMIT 1
    ) AS current_question FROM visible_sheets s
"""


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _missing():
    return StoreError(404, "sheet_not_found", "找不到这张演草纸。")


def _read(db, sheet_id):
    row = db.execute(_SELECT + " WHERE s.id=?", (sheet_id,)).fetchone()
    if not row:
        raise _missing()
    return row


def _public(row):
    item = dict(row)
    base = "/api/scratch/" + item["id"]
    del item["digest"]
    item.update(question_id=item.pop("current_question"), tags=json.loads(item.pop("tags_json")),
                reviewed=bool(item["reviewed"]), image_url=base + "/image", thumbnail_url=base + "/thumbnail")
    return item


def get(path, sheet_id):
    with _transaction(path) as db:
        return _public(_read(db, sheet_id))


def _image_row(path, sheet_id, columns):
    with _transaction(path) as db:
        row = db.execute(f"""
            SELECT {columns} FROM visible_sheets s JOIN scratch_images i USING(digest) WHERE s.id=?
        """, (sheet_id,)).fetchone()
        if row is None:
            raise _missing()
        return row


def image(path, sheet_id):
    return tuple(_image_row(path, sheet_id, "i.original, i.media_type"))


def thumbnail(path, sheet_id):
    return _image_row(path, sheet_id, "i.thumbnail")[0]


def _preview(picture):
    picture.thumbnail((480, 480), Image.Resampling.LANCZOS)
    oriented = ImageOps.exif_transpose(picture).convert("RGBA")
    white = Image.new("RGB", oriented.size, "white")
    white.paste(oriented, mask=oriented.getchannel("A"))
    out = BytesIO()
    white.save(out, format="JPEG", quality=82)
    return out.getvalue()


def upload(path, request_id, fields, encoded):
    return save(path, request_id, fields, paper.image_bytes(encoded))


def _check_session(valid):
    if valid is not None and not valid():
        raise StoreError(410, "transfer_ended", "本次传图已结束，请重新扫码。")


def save(path, request_id, fields, raw, *, session_valid=None, session_id=None):
    paper.check_size(len(raw))
    digest = hashlib.sha256(raw).hexdigest()
    if session_id:
        # Browsers resend a file without a client UUID. A retry within the
        # same batch still finds the original sheet after a date correction.
        request_id = str(uuid5(UUID(session_id), digest))
    day = fields["day"]
    # Never hold a SQLite writer while decompressing or resizing large images.
    with _transaction(path) as db:
        known = db.execute("SELECT 1 FROM scratch_images WHERE digest=?", (digest,)).fetchone()
    if not known:
        with paper.IMAGE_DECODE:
            _check_session(session_valid)
            mime, thumb = paper.decode_image(raw, _preview)

    with _transaction(path, write=True) as db:
        _check_session(session_valid)
        trash_state.writable(db, "scratch", request_id)
        prior = db.execute("""
            SELECT u.original_day, s.id, s.digest FROM scratch_uploads u
            JOIN scratch_sheets s ON s.id=u.sheet_id WHERE u.id=?
        """, (request_id,)).fetchone()
        if prior:
            trash_state.generation(db, "scratch", prior["id"])
            if (prior["original_day"], prior["digest"]) != (day, digest):
                raise StoreError(409, "upload_conflict", "本次上传编号已使用，请重新选择照片。")
            return {"item": _public(_read(db, prior["id"])), "existing": True}
        same = db.execute("SELECT id FROM scratch_sheets WHERE day=? AND digest=?", (day, digest)).fetchone()
        if same:
            trash_state.generation(db, "scratch", same["id"])
        elif known and not db.execute("SELECT 1 FROM scratch_images WHERE digest=?", (digest,)).fetchone():
            raise StoreError(409, "image_changed", "原图已被清除，请重新选择照片。")
        sheet_id = same["id"] if same else request_id
        if not same:
            if not known:
                db.execute("INSERT INTO scratch_images VALUES (?,?,?,?) ON CONFLICT(digest) DO NOTHING",
                           (digest, mime, raw, thumb))
            now = _now()
            db.execute("""
                INSERT INTO scratch_sheets(id,digest,day,topic,module,tags_json,created_at,updated_at)
                VALUES (?,?,?,?,?,?,?,?)
            """, (sheet_id, digest, day, fields["topic"], fields["module"],
                  json.dumps(fields["tags"], ensure_ascii=False), now, now))
        db.execute("INSERT INTO scratch_uploads VALUES (?,?,?)", (request_id, sheet_id, day))
        result = _public(_read(db, sheet_id))
        _check_session(session_valid)
        return {"item": result, "existing": bool(same)}


def _version(row, base_revision):
    if row["revision"] != base_revision:
        raise StoreError(409, "stale_sheet", "这张演草纸已在其他窗口更新，请保留草稿并刷新核对。")


def edit(path, sheet_id, base_revision, fields):
    with _transaction(path, write=True) as db:
        row = _read(db, sheet_id)
        _version(row, base_revision)
        item = _public(row)
        changes = {k: v for k, v in fields.items() if item[k] != v}
        if not changes:
            return item
        if "day" in changes and db.execute("SELECT 1 FROM scratch_sheets WHERE day=? AND digest=?",
                                            (changes["day"], row["digest"])).fetchone():
            raise StoreError(409, "duplicate_sheet", "目标日期已有同一张演草纸，请先核对两份记录。")
        if changes.get("question_id") and not db.execute(
                "SELECT 1 FROM bank_current WHERE question_id=?", (changes["question_id"],)).fetchone():
            raise StoreError(404, "question_not_found", "找不到该题库题目，请重新选择。")
        if changes.get("concept_id") and not db.execute(
                "SELECT 1 FROM visible_concepts WHERE id=?", (changes["concept_id"],)).fetchone():
            raise StoreError(404, "concept_not_found", "找不到该学习概念，请重新选择。")
        if "tags" in changes:
            changes["tags_json"] = json.dumps(changes.pop("tags"), ensure_ascii=False)
        # The patch model forbids all fields outside this list, including OCR state.
        allowed = ("day", "topic", "module", "tags_json", "note", "next_step", "corrected_text", "reviewed",
                   "question_id", "concept_id")
        keys = [key for key in allowed if key in changes]
        setters = ", ".join(f"{k}=?" for k in keys)
        db.execute(f"UPDATE scratch_sheets SET {setters}, revision=revision+1, updated_at=? WHERE id=?",
                   [*(changes[k] for k in keys), _now(), sheet_id])
        return _public(_read(db, sheet_id))


def extract(path, sheet_id, base_revision):
    with _OCR:
        with _transaction(path) as db:
            row = _read(db, sheet_id)
            _version(row, base_revision)
            cycle = trash_state.generation(db, "scratch", sheet_id)
            raw = db.execute("SELECT original FROM scratch_images WHERE digest=?", (row["digest"],)).fetchone()[0]
        try:
            text = paper.recognize_text(raw).strip()
            if not text:
                raise ValueError("empty recognition")
            text.encode("utf-8")
            status, notice = "ready", "手写、公式和图形可能漏识，请对照原图校对。"
        except (OSError, ValueError, subprocess.SubprocessError):
            text = row["ocr_text"]
            status = "failed"
            notice = "本机暂时无法识别，已保留原图" + ("和上次识别稿" if text else "") + "，可重试或手动录入。"
        with _transaction(path, write=True) as db:
            _version(_read(db, sheet_id), base_revision)
            if cycle != trash_state.generation(db, "scratch", sheet_id):
                raise StoreError(409, "stale_sheet", "演草纸状态已变化，请重新识别。")
            db.execute("""
                UPDATE scratch_sheets SET ocr_status=?, ocr_text=?, ocr_notice=?, revision=revision+1,
                                          updated_at=? WHERE id=?
            """, (status, text, notice, _now(), sheet_id))
            return _public(_read(db, sheet_id))


def _filter(db, start, end, topic, module, q, reviewed):
    if start and end and start > end:
        raise StoreError(422, "invalid_date_range", "开始日期不能晚于结束日期。")
    clauses, params = [], []
    if start:
        clauses.append("s.day>=?")
        params.append(start.isoformat())
    if end:
        clauses.append("s.day<=?")
        params.append(end.isoformat())
    for key, value in (("topic", topic), ("module", module), ("reviewed", reviewed)):
        if value is not None:
            clauses.append(f"s.{key}=?")
            params.append(value.strip() if isinstance(value, str) else value)
    # Fold fullwidth letters and whitespace, never x₁ to x1 or 2² to 22.
    term = normalized(q or "").casefold()
    if term:
        def matches(tags, *texts):
            return any(term in normalized(t).casefold() for t in (*texts, *json.loads(tags)))
        db.create_function("scratch_match", 7, matches, deterministic=True)
        clauses.append("scratch_match(s.tags_json,s.topic,s.module,s.ocr_text,s.corrected_text,s.note,s.next_step)")
    return (" WHERE " + " AND ".join(clauses) if clauses else ""), params


_ORDER = " ORDER BY s.day DESC, s.rowid ASC"


def listing(path, filters, offset, limit):
    with _transaction(path) as db:
        where, params = _filter(db, **filters)
        total, reviewed = db.execute(
            "SELECT count(*),coalesce(sum(reviewed),0) FROM visible_sheets s" + where, params
        ).fetchone()
        rows = db.execute(_SELECT + where + _ORDER + " LIMIT ? OFFSET ?", [*params, limit, offset])
        return {
            "items": [_public(r) for r in rows], "total": total, "reviewed_count": reviewed,
            "topics": [r[0] for r in db.execute("SELECT DISTINCT topic FROM visible_sheets WHERE topic<>'' ORDER BY topic")],
            "modules": [r[0] for r in db.execute("SELECT DISTINCT module FROM visible_sheets WHERE module<>'' ORDER BY module")],
        }


def export(path, filters):
    with _transaction(path) as db:
        where, params = _filter(db, **filters)
        items = [_public(row) for row in db.execute(_SELECT + where + _ORDER, params)]
        return {"schema_version": 1, "items": items, "total": len(items)}
