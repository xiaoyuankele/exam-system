"""Confirmed PDF references. Only a bank question's stable key crosses this boundary."""

import json
from uuid import uuid4

from . import materials, trash_state
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction, exam_transaction
from .question_parser import normalized


def require_pdf(db, material_id, page=None):
    info = materials.info(db, material_id)
    if info["kind"] != "pdf":
        raise StoreError(422, "pdf_required", "请从 PDF 讲义中选取例题。")
    if page is not None and not 1 <= page <= info["segment_count"]:
        raise StoreError(422, "invalid_page", "请核对 PDF 物理页码。")
    return info


def _binding(db, question_id):
    if question_id is None:
        return None
    row = db.execute("""
        SELECT q.question_key, current.question_id FROM question_versions q
        JOIN bank_versions b ON b.question_id=q.id
        LEFT JOIN bank_current current ON current.question_id=q.id WHERE q.id=?
    """, (question_id,)).fetchone()
    if row is None:
        raise StoreError(404, "question_not_found", "找不到要关联的题库题目。")
    if row["question_id"] is None:
        raise StoreError(409, "stale_question", "题库已更新，请重新核对要关联的题目。")
    return row["question_key"]


def _fingerprint_candidate(candidate):
    if not candidate["stem"].strip():
        raise StoreError(422, "empty_stem", "请核对并填写题干。")
    options = {o["id"]: normalized(o["text"]) for o in candidate["options"]}
    return _fingerprint([normalized(candidate["stem"]), [options.get(k, "") for k in "ABCD"]])


_SELECT = "SELECT * FROM course_examples s WHERE s.material_id=?"


def contact(db, item_id, key):
    """Transfer confirmed exposure on binding without erasing an older binding."""
    label = db.execute("SELECT * FROM course_labels WHERE example_id=?", (item_id,)).fetchone()
    if key and label and label["contacted"]:
        db.execute("""
            INSERT INTO course_contacts(question_key,witness,taught) VALUES (?,?,?)
            ON CONFLICT(question_key,witness) DO UPDATE SET taught=excluded.taught
        """, (key, _fingerprint(item_id), label["label"] == "taught"))


def _public(row):
    return {"exposure": row["exposure"], "exposure_label": row["exposure_label"],
            "id": row["id"], "material_id": row["material_id"], "material_title": row["material_title"],
            "page": row["page"], "candidate": json.loads(row["candidate_json"]),
            "question_id": row["question_id"], "revision": row["revision"]}


def _one(db, material_id, item_id):
    row = db.execute(_SELECT + " AND s.id=?", (material_id, item_id)).fetchone()
    if row is None:
        raise StoreError(404, "example_not_found", "该讲义下找不到这道例题。")
    return row


def list_saved(path, material_id):
    with _transaction(path) as db:
        require_pdf(db, material_id)
        rows = db.execute(_SELECT + " ORDER BY s.page, s.sequence", (material_id,))
        return {"items": [_public(row) for row in rows]}


def _check(db, material_id, page, digest, key, exclude=None):
    existing = db.execute("""
        SELECT * FROM material_questions WHERE material_id=? AND page=? AND id IS NOT ?
        AND (fingerprint=? OR question_key=?)
    """, (material_id, page, exclude, digest, key)).fetchone()
    if existing:
        trash_state.generation(db, "example", existing["id"])
    if existing and (exclude or existing["fingerprint"] != digest or existing["question_key"] != key):
        raise StoreError(409, "source_conflict", "该页已有相同例题或关联，请先核对已收录记录。")
    return existing


def save(path, material_id, page, candidate, question_id):
    digest = _fingerprint_candidate(candidate)
    with exam_transaction(path) as (db, _):
        require_pdf(db, material_id, page)
        key = _binding(db, question_id)
        existing = _check(db, material_id, page, digest, key)
        item_id = existing["id"] if existing else str(uuid4())
        if not existing:
            trash_state.writable(db, "example", item_id)
            db.execute("""
                INSERT INTO material_questions(id, material_id, page, candidate_json, fingerprint, question_key)
                VALUES (?,?,?,?,?,?)
            """, (item_id, material_id, page, _json(candidate), digest, key))
        return {"item": _public(_one(db, material_id, item_id)), "existing": bool(existing)}


def edit(path, material_id, item_id, base_revision, candidate, question_id):
    digest = _fingerprint_candidate(candidate)
    with exam_transaction(path) as (db, _):
        old = _one(db, material_id, item_id)
        if old["revision"] != base_revision:
            raise StoreError(409, "stale_source", "例题已在其他窗口修改，请刷新后核对。")
        key = _binding(db, question_id)
        data = _json(candidate)
        if old["question_key"] == key and old["candidate_json"] == data:
            return _public(old)
        _check(db, material_id, old["page"], digest, key, item_id)
        db.execute("""
            UPDATE material_questions SET candidate_json=?, fingerprint=?, question_key=?, revision=revision+1
            WHERE id=?
        """, (data, digest, key, item_id))
        contact(db, item_id, key)
        return _public(_one(db, material_id, item_id))
