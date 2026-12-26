"""Local editable artwork, immutable source pixels and separately rendered previews."""

import hashlib
import json
from urllib.parse import quote

from . import materials, note_images, paper, trash_state
from .bank_store import _json
from .exam_store import StoreError, _transaction
from .material_questions import require_pdf


_META = """SELECT id,kind,owner_id,material_id,question_id,revision,source_json,
                  original_digest,preview_digest FROM artworks"""


def _missing():
    return StoreError(404, "artwork_missing", "画稿、宿主或图片不存在，请重新打开原记录。")


def _conflict():
    return StoreError(409, "stale_artwork", "画稿或关联内容已变化，请保留草稿并刷新核对。")


def _wrong_owner():
    return StoreError(409, "artwork_owner", "画稿与所选记录、讲义或原页不一致，请核对来源。")


def _owner(row):
    owner = {"kind": row["kind"], "id": row["owner_id"]}
    for field in ("material_id", "question_id"):
        if row[field] is not None:
            owner[field] = row[field]
    return owner


def _host(db, owner):
    """Resolve the actual parent, its page and version without opening the reader."""
    kind, uid = owner["kind"], owner["id"]
    mid = owner.get("material_id")
    page = None
    if kind == "note":
        materials.info(db, mid)
        if db.execute("SELECT 1 FROM recycled WHERE kind='note' AND object_id=?", (uid,)).fetchone():
            raise _missing()
        note_images.require_owner(db, mid, uid)
        row = db.execute("SELECT revision FROM course_notes_current WHERE note_id=?", (uid,)).fetchone()
        version = row[0] if row else 0
    elif kind == "example":
        row = db.execute("SELECT material_id,page,revision FROM visible_examples WHERE id=?", (uid,)).fetchone()
        if not row:
            raise _missing()
        mid, page, version = row
    elif kind == "capture":
        row = db.execute("SELECT context_json,version FROM visible_captures WHERE id=?", (uid,)).fetchone()
        if not row:
            raise _missing()
        ctx = json.loads(row["context_json"])
        mid = ctx.get("material_id") if ctx["kind"] == "material" else None
        page, version = ctx.get("position"), row["version"]
    else:
        row = db.execute("""
            SELECT r.version FROM review_items r JOIN attempts a ON a.id=r.attempt_id
            JOIN task_questions q ON q.task_id=a.task_id AND q.question_id=r.question_id
            WHERE r.attempt_id=? AND r.question_id=?
        """, (uid, owner["question_id"])).fetchone()
        if not row:
            raise _missing()
        version = row["version"]
    if owner.get("material_id") and mid != owner["material_id"]:
        raise _wrong_owner()
    # An independent capture is still editable with a recycled source.
    parent_cycle = db.execute("""
        SELECT generation FROM trash_state WHERE kind='material' AND object_id=?
    """, (mid,)).fetchone() if mid else None
    return mid, page, version, trash_state.generation(db, kind, uid), parent_cycle


def _summary(path, db, row, links=None):
    source = json.loads(row["source_json"]) if row["source_json"] else None
    url = None
    if source:
        mid = source["material_id"]
        links = {} if links is None else links
        if mid not in links:
            m = db.execute("SELECT digest,filename,size FROM visible_materials WHERE id=? AND kind='pdf'", (mid,)).fetchone()
            links[mid] = False
            if m:
                file = materials._file(path, m)
                try:
                    links[mid] = not file.is_symlink() and file.is_file() and file.stat().st_size == m["size"]
                except OSError:
                    pass
        if links[mid]:
            url = f"/materials/{quote(mid, safe='')}?position={source['page']}"
    base = "/api/artworks/" + row["id"]
    return {"id": row["id"], "owner": _owner(row), "revision": row["revision"],
            "source": source, "source_url": url, "preview_url": base + "/preview",
            "original_url": base + "/original" if row["original_digest"] else None}


def _get(db, uid):
    row = db.execute(_META + " WHERE id=?", (uid,)).fetchone()
    if not row:
        raise _missing()
    _host(db, _owner(row))
    return row


def get(path, uid):
    with _transaction(path) as db:
        item = _summary(path, db, _get(db, uid))
        scene = db.execute("SELECT scene_json FROM artworks WHERE id=?", (uid,)).fetchone()[0]
        return {**item, "scene": json.loads(scene)}


def listing(path, kind, owner_id, question_id):
    with _transaction(path) as db:
        _host(db, {"kind": kind, "id": owner_id, "question_id": question_id})
        rows = db.execute(_META + " WHERE kind=? AND owner_id=? AND question_id IS ? ORDER BY rowid",
                          (kind, owner_id, question_id))
        links = {}
        return {"items": [_summary(path, db, row, links) for row in rows]}


def image(path, uid, *, original):
    with _transaction(path) as db:
        _get(db, uid)
        fields = "original,original_mime" if original else "preview,preview_mime"
        row = db.execute(f"SELECT {fields} FROM artworks WHERE id=?", (uid,)).fetchone()
        if not row[0]:
            raise _missing()
        return tuple(row)


def example_original(db, example_id, artwork_id):
    """Accept the example's base pixels or an explicitly selected clip from that exact PDF page."""
    row = _get(db, artwork_id)
    if row["kind"] != "example" or row["owner_id"] != example_id:
        example = db.execute("SELECT material_id,page FROM visible_examples WHERE id=?", (example_id,)).fetchone()
        source = json.loads(row["source_json"] or "{}")
        if not example or (source.get("material_id"), source.get("page")) != tuple(example):
            raise _wrong_owner()
    if not row["original_digest"]:
        raise _missing()
    return tuple(db.execute("SELECT original,original_mime FROM artworks WHERE id=?", (artwork_id,)).fetchone())


def _pixels(data):
    raw = paper.image_bytes(data)
    with paper.IMAGE_DECODE:
        mime, _ = paper.decode_image(raw)
    return raw, mime, hashlib.sha256(raw).hexdigest()


def _check(db, uid, owner, source):
    trash_state.writable(db, "artwork", uid)
    host = _host(db, owner)
    old = db.execute(_META + " WHERE id=?", (uid,)).fetchone()
    if old:
        if _owner(old) != owner or (source and old["source_json"] != _json(source)):
            raise _wrong_owner()
    elif source:
        mid, page = host[:2]
        if mid != source["material_id"] or (owner["kind"] != "note" and page != source["page"]):
            raise _wrong_owner()
        require_pdf(db, mid, source["page"])
    return host, old


def save(path, uid, body):
    owner, source, base = body["owner"], body.get("source"), body["base_revision"]
    scene = _json(body["scene"])
    if len(scene.encode()) > 2 * 1024**2:
        raise StoreError(413, "scene_limit", "可编辑画稿最多 2 MiB，请拆分画稿。")
    with _transaction(path) as db:
        before, previous = _check(db, uid, owner, source)
        if not previous and source and not body.get("original_base64"):
            raise StoreError(422, "artwork_original", "讲义截图需同时保存未标注底图。")

    # No writer lock while decompressing either raster. The two checks also
    # cover a recycle/restore or a host edit during the upload.
    preview = _pixels(body["preview_base64"])
    original = _pixels(body["original_base64"]) if body.get("original_base64") else (None, None, None)
    with _transaction(path, write=True) as db:
        after, old = _check(db, uid, owner, source)
        if before != after:
            raise _conflict()
        if old:
            # A create retry must identify the same original and crop. Only
            # subsequent edits may omit them and inherit immutable fields.
            if not base and (bool(source) != bool(old["source_json"]) or original[2] != old["original_digest"]):
                raise _conflict()
            if original[2] and old["original_digest"] != original[2]:
                raise StoreError(409, "artwork_original", "底图已固定，请另存新画稿。")
            saved = db.execute("SELECT scene_json FROM artworks WHERE id=?", (uid,)).fetchone()[0]
            if base <= old["revision"] and old["preview_digest"] == preview[2] and json.loads(saved) == body["scene"]:
                return _summary(path, db, old)
            if owner["kind"] == "note" or base != old["revision"]:
                raise _conflict()
            db.execute("""
                UPDATE artworks SET scene_json=?,preview=?,preview_mime=?,preview_digest=?,revision=revision+1
                WHERE id=?
            """, (scene, *preview, uid))
        else:
            if base:
                raise _conflict()
            db.execute("""
                INSERT INTO artworks(id,kind,owner_id,material_id,question_id,revision,source_json,scene_json,
                                     original,original_mime,original_digest,preview,preview_mime,preview_digest)
                VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?)
            """, (uid, owner["kind"], owner["id"], owner.get("material_id"), owner.get("question_id"),
                  _json(source) if source else None, scene, *original, *preview))
        row = db.execute(_META + " WHERE id=?", (uid,)).fetchone()
        return _summary(path, db, row)


def remove(path, uid, base):
    with _transaction(path, write=True) as db:
        row = _get(db, uid)
        if row["kind"] == "note":
            raise StoreError(409, "note_artwork", "请从笔记正文移除画稿，旧版仍可读取。")
        if row["revision"] != base:
            raise _conflict()
        retire(db, [uid])


def retire(db, ids):
    trash_state.retire(db, "artwork", ids)
    db.executemany("DELETE FROM artworks WHERE id=?", [(uid,) for uid in ids])


def check_blocks(db, mid, note_id, ids):
    if not ids:
        return
    rows = db.execute("""
        SELECT a.kind,a.owner_id,a.material_id FROM json_each(?) j LEFT JOIN artworks a ON a.id=j.value
    """, (_json(sorted(ids)),))
    for row in rows:
        if row["kind"] is None:
            raise _missing()
        if tuple(row) != ("note", note_id, mid):
            raise _wrong_owner()
