"""Original images owned by a single course note, including before first save."""

import hashlib
from urllib.parse import quote

from . import materials, paper, trash_state
from .bank_store import _json
from .exam_store import StoreError, _transaction


_METADATA = "SELECT id,material_id,note_id,digest,mime,size,width,height FROM course_note_images"


def _missing():
    return StoreError(404, "note_image_missing", "找不到这篇笔记中的原图，请重新插入。")


def require_owner(db, material_id, note_id):
    # Both upload and save call this under BEGIN IMMEDIATE. Whichever arrives
    # first pins the UUID to the course, even when the other is still pending.
    trash_state.writable(db, "note", note_id)
    row = db.execute("""
        SELECT material_id FROM course_note_images WHERE note_id=?
        UNION ALL SELECT material_id FROM course_note_versions WHERE note_id=?
        UNION ALL SELECT material_id FROM artworks WHERE kind='note' AND owner_id=? LIMIT 1
    """, (note_id, note_id, note_id)).fetchone()
    if row and row["material_id"] != material_id:
        raise StoreError(409, "note_owner_conflict", "笔记编号已属于另一份资料，请保留手稿并核对。")


def check_assets(db, material_id, note_id, ids):
    if not ids:
        return
    for row in db.execute("""
        SELECT i.material_id,i.note_id FROM json_each(?) j
        LEFT JOIN course_note_images i ON i.id=j.value
    """, (_json(sorted(ids)),)):
        if row["note_id"] is None:
            raise _missing()
        if (row["material_id"], row["note_id"]) != (material_id, note_id):
            raise StoreError(409, "note_image_conflict", "原图属于其他笔记，请重新插入。")


def _public(row, existing):
    url = f"/api/materials/{quote(row['material_id'], safe='')}/notes/{row['note_id']}/images/{row['id']}"
    return {key: row[key] for key in ("id", "mime", "size", "width", "height")} | {
        "url": url, "existing": existing,
    }


def _retry(db, request_id, material_id, note_id, digest):
    trash_state.writable(db, "upload", request_id)
    row = db.execute(_METADATA + " JOIN course_note_uploads ON id=image_id WHERE request_id=?",
                     (request_id,)).fetchone()
    if row and (row["material_id"], row["note_id"], row["digest"]) != (material_id, note_id, digest):
        raise StoreError(409, "note_upload_conflict", "上传编号已用于其他图片或笔记，请重新插入。")
    return row


def upload(path, material_id, note_id, request_id, encoded):
    raw = paper.image_bytes(encoded)
    digest = hashlib.sha256(raw).hexdigest()
    lookup = _METADATA + " WHERE note_id=? AND digest=?"
    with _transaction(path) as db:
        materials.info(db, material_id)
        require_owner(db, material_id, note_id)
        retry = _retry(db, request_id, material_id, note_id, digest)
        if retry:
            return _public(retry, True)
        known = db.execute(lookup, (note_id, digest)).fetchone()

    # Only new bytes need validation. Keep decompression outside the writer.
    if not known:
        with paper.IMAGE_DECODE:
            mime, (width, height) = paper.decode_image(raw, lambda image: image.size)

    with _transaction(path, write=True) as db:
        materials.info(db, material_id)
        require_owner(db, material_id, note_id)
        retry = _retry(db, request_id, material_id, note_id, digest)
        if retry:
            return _public(retry, True)
        row = known or db.execute(lookup, (note_id, digest)).fetchone()
        existing = row is not None
        if not existing:
            db.execute("""
                INSERT INTO course_note_images(id,material_id,note_id,digest,mime,size,width,height,original)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, (request_id, material_id, note_id, digest, mime, len(raw), width, height, raw))
            row = db.execute(lookup, (note_id, digest)).fetchone()
        db.execute("INSERT INTO course_note_uploads(request_id,image_id) VALUES (?,?)", (request_id, row["id"]))
        return _public(row, existing)


def original(path, material_id, note_id, asset_id):
    with _transaction(path) as db:
        row = db.execute("""
            SELECT i.original,i.mime FROM course_note_images i JOIN visible_materials m ON m.id=i.material_id
            WHERE i.material_id=? AND i.note_id=? AND i.id=?
            AND NOT EXISTS (SELECT 1 FROM recycled WHERE kind='note' AND object_id=i.note_id)
        """, (material_id, note_id, asset_id)).fetchone()
        if not row:
            raise _missing()
        return tuple(row)
