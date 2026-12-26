"""Transactional recycling of private study data. Only an explicit purge removes bytes."""

import hmac
import sqlite3
from datetime import datetime, timezone
from uuid import uuid4

from . import artworks, learning_import, trash_files, trash_state
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction


# Never read BLOBs or unbounded input text to display a recycle-bin preview.
_OBJECT = {
    "material": """SELECT title, metadata_revision, revision, transcript_status, job_id, position,
                   digest, filename, size FROM materials WHERE id=?""",
    "note": """SELECT fields_json ->> 'title' AS title, material_id, revision, fingerprint
               FROM course_notes_current WHERE note_id=?""",
    "example": """SELECT substr(candidate_json ->> 'stem',1,100) AS title, material_id, page,
                  question_key, revision, fingerprint FROM material_questions WHERE id=?""",
    "scratch": """SELECT day || ' · ' || coalesce(nullif(topic,''),'演草纸') AS title, revision,
                  digest, concept_id, question_id FROM scratch_sheets WHERE id=?""",
    "capture": """SELECT coalesce(nullif(substr(trim(text),1,90),''), day || ' · 附件速记') AS title,
                  version, status, fingerprint, duplicate_of, context_json ->> 'material_id' AS source_material
                  FROM learning_captures WHERE id=?""",
    "record": """SELECT (entry_json ->> 'concept') || ' · ' || source AS title, revision, concept_id, fingerprint
                 FROM learning_current WHERE entry_id=? AND day=? AND source_id=?""",
}


def _key(target):
    return target["kind"], target["id"], target.get("day", ""), target.get("source_id", "")


def _state(db, key):
    row = db.execute("""
        SELECT generation, deleted_at FROM trash_state
        WHERE kind=? AND object_id=? AND day=? AND source_id=?
    """, key).fetchone()
    return tuple(row) if row else ("", None)


def _object(db, key):
    kind, uid, day, source = key
    params = (uid, day, source) if kind == "record" else (uid,)
    row = db.execute(_OBJECT[kind], params).fetchone()
    if not row:
        raise StoreError(404, "trash_missing", "所选内容已不存在，请刷新列表后重新选择。")
    return dict(row)


def _inspect(db, path, action, target, chosen):
    key = _key(target)
    kind, uid, day, source = key
    cycle, deleted = _state(db, key)
    obj = _object(db, key)
    facts = [cycle, obj]
    impacts = []
    reason = ""

    def count(label, number):
        if number:
            impacts.append({"label": label, "count": number})

    def related(label, sql, *args):
        rows = sorted(tuple(r) for r in db.execute(sql, args or (uid,)))
        facts.append(rows)
        count(label, len(rows))
        return rows

    def records(label, where, *params):
        rows = related(label, f"""
            SELECT l.day,l.source_id,l.entry_id,l.revision,l.concept_id,l.fingerprint,
                   coalesce(t.generation,''),t.deleted_at
            FROM learning_current l LEFT JOIN trash_state t ON t.kind='record'
              AND t.object_id=l.entry_id AND t.day=l.day AND t.source_id=l.source_id
            WHERE {where}""", *params)
        keys = [_fingerprint(["record", (entry, d, src)]) for d, src, entry, *_ in rows]
        if keys:
            facts.append([tuple(r) for r in db.execute("""
                SELECT digest,generation FROM retired_requests
                WHERE digest IN (SELECT value FROM json_each(?)) ORDER BY digest
            """, (_json(keys),))])
        return rows

    def source_status(parent_kind, parent_id, name):
        state = _state(db, (parent_kind, parent_id, "", ""))
        parent = db.execute(_OBJECT[parent_kind], (parent_id,)).fetchone()
        facts.append((state, dict(parent) if parent else None))
        suffix = "已失效" if not parent else "在回收站" if state[1] else "（保留）"
        count("来源" + name + suffix, 1)

    if kind in ("note", "example", "capture"):
        related("画稿与标注", "SELECT id,revision FROM artworks WHERE kind=? AND owner_id=?", kind, uid)
    if kind == "material":
        related("笔记及例题画稿", """
            SELECT id,revision FROM artworks WHERE (kind='note' AND material_id=?1) OR
              (kind='example' AND owner_id IN (SELECT id FROM material_questions WHERE material_id=?1))""")
        related("独立速记中的截图（保留）", """
            SELECT id,revision FROM artworks WHERE kind='capture' AND source_json ->> 'material_id'=?""")
        notes = related("课程笔记", """
            SELECT n.note_id,n.revision,coalesce(t.generation,'') FROM course_notes_current n
            LEFT JOIN trash_state t ON t.kind='note' AND t.object_id=n.note_id WHERE n.material_id=?""")
        examples = related("已收录例题", """
            SELECT e.id,e.revision,coalesce(t.generation,'') FROM material_questions e
            LEFT JOIN trash_state t ON t.kind='example' AND t.object_id=e.id WHERE e.material_id=?""")
        related("课段书签", "SELECT id,position,note,concept_id FROM material_bookmarks WHERE material_id=?")
        related("笔记原图", "SELECT id FROM course_note_images WHERE material_id=?")
        related("独立速记（保留）", """
            SELECT c.id,c.version,coalesce(t.generation,'') FROM learning_captures c
            LEFT JOIN trash_state t ON t.kind='capture' AND t.object_id=c.id
            WHERE c.context_json ->> 'material_id'=?""")
        records("学习记录（保留）", "l.source_id=?", "material-" + uid)
        related("关联知识点", """
            SELECT module,concept FROM learning_concepts WHERE id IN (
                SELECT concept_id FROM material_bookmarks WHERE material_id=?1
                UNION SELECT concept_id FROM learning_current WHERE source_id='material-'||?1
                UNION SELECT context_json ->> 'concept_id' FROM learning_captures
                      WHERE context_json ->> 'material_id'=?1
            )
            UNION SELECT r.module,r.topic FROM course_note_refs r JOIN course_notes_current n USING(note_id,revision)
            WHERE n.material_id=?1 AND r.kind='knowledge' AND NOT r.detached""")
        if obj["transcript_status"] == "running":
            reason = "资料正在转写，请等转写结束再操作。"
        if action == "purge":
            if any((k, row[0]) not in chosen for k, rows in (("note", notes), ("example", examples)) for row in rows):
                reason = "还有未处理的笔记或例题。请先恢复资料并回收子项，再一并选择永久删除。"
            try:
                stamp = trash_files.stamp(path, obj)
                facts.append(stamp)
                count("将移除原件" if stamp else "原件已缺失", 1)
            except (OSError, StoreError):
                reason = "原件路径、类型或大小异常，请先检查原件和备份。"
    elif kind in ("note", "example"):
        parent = obj["material_id"]
        state = _state(db, ("material", parent, "", ""))
        facts.append((state, _object(db, ("material", parent, "", ""))))
        if state[1]:
            count("所属资料在回收站", 1)
            if action in ("restore", "trash") and ("material", parent) not in chosen:
                reason = "请先恢复所属资料，或与所属资料一起恢复。"
        if kind == "note":
            count("笔记版本", obj["revision"])
            related("笔记原图", "SELECT id FROM course_note_images WHERE note_id=?")
            related("引用来源（保留）", """
                SELECT r.kind,r.ref_id,r.module,r.topic,r.detached,coalesce(t.generation,'')
                FROM course_note_refs r LEFT JOIN trash_state t ON t.kind=r.kind AND t.object_id=r.ref_id
                WHERE r.note_id=? AND r.revision=?""", uid, obj["revision"])
        else:
            count("关联题库题目（保留）", int(bool(obj["question_key"])))
    elif kind == "scratch":
        count("关联考点（保留）", int(bool(obj["concept_id"])))
        count("关联题库题目（保留）", int(bool(obj["question_id"])))
        related("共用原图的其他演草纸（保留）", """
            SELECT s.id,s.revision,coalesce(t.generation,'') FROM scratch_sheets s LEFT JOIN trash_state t
            ON t.kind='scratch' AND t.object_id=s.id WHERE s.digest=? AND s.id<>?""", obj["digest"], uid)
    elif kind == "capture":
        related("附件", "SELECT kind,mime FROM capture_media WHERE capture_id=?")
        records("已归档学习记录（保留）", "l.source_id=?", "capture:" + uid)
        related("重复速记（保留）", """
            SELECT c.id,c.version,coalesce(t.generation,'') FROM learning_captures c
            LEFT JOIN trash_state t ON t.kind='capture' AND t.object_id=c.id WHERE c.duplicate_of=?""")
        if obj["source_material"]:
            source_status("material", obj["source_material"], "资料")
    else:
        if not cycle:
            facts.append(trash_state.record_generations(db, day, source, [uid]))
        count("学习记录版本", obj["revision"])
        cid = obj["concept_id"]
        if source.startswith("capture:"):
            source_status("capture", source[8:], "速记")
        if source.startswith("material-"):
            source_status("material", source[9:], "资料")
        records("同考点其他记录（保留）", "l.concept_id=? AND (l.day,l.source_id,l.entry_id)<>(?,?,?)",
                cid, day, source, uid)
        related("关联计划（保留）", """
            SELECT id,day,status,concept_id,review_concept_id FROM plan_items
            WHERE concept_id=? OR review_concept_id=?""", cid, cid)
        related("大纲关联（保留）", """
            SELECT document_id,version,node_id FROM outline_bindings WHERE concept_id=?""", cid)
        related("手动关系（保留）", "SELECT id,from_id,to_id FROM concept_links WHERE from_id=? OR to_id=?", cid, cid)
        related("手动关联题目（保留）", "SELECT paper,qid FROM learning_links WHERE concept_id=?", cid)
        related("演草纸（保留）", """
            SELECT s.id,s.revision,coalesce(t.generation,'') FROM scratch_sheets s
            LEFT JOIN trash_state t ON t.kind='scratch' AND t.object_id=s.id WHERE s.concept_id=?""", cid)
        related("复盘（保留）", "SELECT attempt_id,question_id,version FROM review_items WHERE concept_id=?", cid)
        related("已关联练习（保留）", "SELECT task_id FROM learning_practices WHERE concept_id=?", cid)
        related("课段书签（保留）", """
            SELECT b.id,b.material_id,coalesce(t.generation,'') FROM material_bookmarks b
            LEFT JOIN trash_state t ON t.kind='material' AND t.object_id=b.material_id WHERE b.concept_id=?""", cid)
        related("自检记录（保留）", "SELECT id FROM knowledge_checks WHERE concept_id=?", cid)
        facts.append(tuple(db.execute("SELECT * FROM learning_concepts WHERE id=?", (cid,)).fetchone()))
    if kind in ("scratch", "capture", "example"):
        refs = related("引用此项的笔记", """
            SELECT n.note_id,n.revision,coalesce(t.generation,'') FROM course_note_refs r
            JOIN course_notes_current n USING(note_id,revision)
            LEFT JOIN trash_state t ON t.kind='note' AND t.object_id=n.note_id
            WHERE r.kind=? AND r.ref_id=? AND NOT r.detached""", kind, uid)
        if action == "purge" and any(("note", n) not in chosen for n, *_ in refs):
            reason = "仍有笔记引用此项，请先移除正文和来源引用，或一并选择已回收的笔记。"
    if action and (action == "trash") == bool(deleted):
        reason = "该内容已经在回收站。" if deleted else "请先将内容移入回收站。"
    item = {"target": target, "title": obj["title"], "deleted_at": deleted,
            "impacts": impacts, "blocked_reason": reason}
    return item, facts


def listing(path):
    with _transaction(path) as db:
        targets = [{"kind": k, "id": uid, **({"day": d, "source_id": s} if k == "record" else {})}
                   for k, uid, d, s in db.execute("""
                       SELECT kind,object_id,day,source_id FROM recycled ORDER BY deleted_at DESC,object_id
                   """)]
        return {"items": [_inspect(db, path, None, target, set())[0] for target in targets]}


def _preview(db, path, action, targets):
    chosen = {(t["kind"], t["id"]) for t in targets}
    results = [_inspect(db, path, action, t, chosen) for t in targets]
    secret = db.execute("SELECT secret FROM trash_key").fetchone()[0]
    token = hmac.digest(secret, _json([action, results]).encode(), "sha256").hex()
    items = [item for item, _ in results]
    return {"items": items, "token": token, "allowed": not any(i["blocked_reason"] for i in items)}


def preview(path, action, targets):
    with _transaction(path) as db:
        return _preview(db, path, action, targets)


def _drop_images(db, column, uid):
    # The only possible selectors are the note or its parent. Include images
    # uploaded before the first save and aliases from same-content retries.
    images = f"SELECT id FROM course_note_images WHERE {column}=?"
    trash_state.retire(db, "upload", [r[0] for r in db.execute(
        f"SELECT request_id FROM course_note_uploads WHERE image_id IN ({images})", (uid,))])
    db.execute(f"DELETE FROM course_note_uploads WHERE image_id IN ({images})", (uid,))
    db.execute(f"DELETE FROM course_note_images WHERE {column}=?", (uid,))


def _purge(db, key, obj):
    kind, uid, day, source = key
    if kind in ("note", "example", "capture"):
        artworks.retire(db, [r[0] for r in db.execute(
            "SELECT id FROM artworks WHERE kind=? AND owner_id=?", (kind, uid))])
    if kind == "material":
        pending = db.execute("SELECT id,owner_id FROM artworks WHERE kind='note' AND material_id=?", (uid,)).fetchall()
        trash_state.retire(db, "note", [r["owner_id"] for r in pending])
        artworks.retire(db, [r["id"] for r in pending])
        trash_state.retire(db, "note", [r[0] for r in db.execute(
            "SELECT DISTINCT note_id FROM course_note_images WHERE material_id=?", (uid,))])
        _drop_images(db, "material_id", uid)
        for table in ("material_bookmarks", "material_segments", "material_transcripts"):
            db.execute(f"DELETE FROM {table} WHERE material_id=?", (uid,))
        db.execute("DELETE FROM materials WHERE id=?", (uid,))
        trash_state.retire(db, kind, [uid])
    elif kind == "note":
        _drop_images(db, "note_id", uid)
        db.execute("DELETE FROM course_note_refs WHERE note_id=?", (uid,))
        db.execute("DELETE FROM course_note_versions WHERE note_id=?", (uid,))
        trash_state.retire(db, kind, [uid])
    elif kind == "example":
        db.execute("DELETE FROM material_questions WHERE id=?", (uid,))
        trash_state.retire(db, kind, [uid])
    elif kind == "scratch":
        aliases = [r[0] for r in db.execute("SELECT id FROM scratch_uploads WHERE sheet_id=?", (uid,))]
        trash_state.retire(db, kind, [uid, *aliases])
        db.execute("DELETE FROM scratch_uploads WHERE sheet_id=?", (uid,))
        db.execute("DELETE FROM scratch_sheets WHERE id=?", (uid,))
        db.execute("""
            DELETE FROM scratch_images WHERE digest=?
            AND NOT EXISTS (SELECT 1 FROM scratch_sheets WHERE digest=?)
        """, (obj["digest"], obj["digest"]))
    elif kind == "capture":
        trash_state.retire(db, kind, [uid])
        db.execute("UPDATE learning_captures SET duplicate_of=NULL WHERE duplicate_of=?", (uid,))
        db.execute("DELETE FROM capture_media WHERE capture_id=?", (uid,))
        db.execute("DELETE FROM learning_captures WHERE id=?", (uid,))
    else:
        # A stale import confirmation must not replay a purged record. Remove
        # cached source copies as well as every revision of this entry.
        db.execute("""
            DELETE FROM learning_imports WHERE archive_json ->> 'day'=? AND archive_json ->> 'source_id'=?
            AND EXISTS (SELECT 1 FROM json_each(archive_json,'$.entries') WHERE value ->> 'id'=?)
        """, (day, source, uid))
        db.execute("DELETE FROM learning_records WHERE day=? AND source_id=? AND entry_id=?", (day, source, uid))
        trash_state.retire(db, "record", [(uid, day, source)])
    db.execute("DELETE FROM trash_state WHERE kind=? AND object_id=? AND day=? AND source_id=?", key)


def _change(db, path, action, targets, moved):
    now = datetime.now(timezone.utc).isoformat(timespec="microseconds")
    generation = uuid4().hex
    affected = set()
    released = set()
    # Purge dependent rows before their parent regardless of selection order.
    for key in sorted(map(_key, targets), key=lambda k: k[0] == "material"):
        kind, uid, day, source = key
        obj = _object(db, key)
        if kind == "record":
            affected.add(obj["concept_id"])
            if action == "purge":
                db.execute("""
                    INSERT INTO prior_exposure(paper,qid,day)
                    SELECT r.value ->> 'paper',r.value ->> 'qid',l.day
                    FROM learning_current l,json_each(l.entry_json,'$.question_refs') r
                    WHERE l.day=? AND l.source_id=? AND l.entry_id=? AND r.value ->> 'seen'=1
                    ON CONFLICT(paper,qid) DO UPDATE SET day=min(day,excluded.day)
                """, (day, source, uid))
        if action == "purge":
            if kind == "material":
                released.update(r[0] for r in db.execute("""
                    SELECT DISTINCT concept_id FROM material_bookmarks
                    WHERE material_id=? AND concept_id IS NOT NULL
                """, (uid,)))
                trash_files.stage(db, path, obj, moved)
            elif kind == "scratch" and obj["concept_id"]:
                released.add(obj["concept_id"])
            _purge(db, key, obj)
        else:
            db.execute("""
                INSERT INTO trash_state VALUES (?,?,?,?,?,?)
                ON CONFLICT(kind,object_id,day,source_id) DO UPDATE SET
                    generation=excluded.generation,deleted_at=excluded.deleted_at
            """, (*key, generation, now if action == "trash" else None))
    if affected:
        learning_import._refresh_names(db, affected)
    # A recycled sheet or bookmark may keep the last FK alive across a
    # separate record purge. Retire the orphan when that final owner goes.
    if action == "purge" and (affected or released):
        db.execute("""
            DELETE FROM learning_concepts WHERE id IN (SELECT value FROM json_each(?))
              AND NOT EXISTS (SELECT 1 FROM learning_records WHERE concept_id=learning_concepts.id)
              AND id NOT IN (SELECT id FROM independent_concepts WHERE id IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM scratch_sheets WHERE concept_id=learning_concepts.id)
              AND NOT EXISTS (SELECT 1 FROM material_bookmarks WHERE concept_id=learning_concepts.id)
        """, (_json(sorted(affected | released)),))


def apply(path, action, targets, token):
    moved = []
    try:
        with _transaction(path, write=True) as db:
            current = _preview(db, path, action, targets)
            if not hmac.compare_digest(current["token"].encode(), token.encode()):
                raise StoreError(409, "stale_trash", "内容、关联或回收状态已经变化，请重新预览。")
            if not current["allowed"]:
                reason = next(i["blocked_reason"] for i in current["items"] if i["blocked_reason"])
                raise StoreError(409, "trash_blocked", reason)
            _change(db, path, action, targets, moved)
    except Exception as exc:
        trash_files.rollback(moved)
        if isinstance(exc, (OSError, sqlite3.IntegrityError)):
            raise StoreError(409, "trash_conflict", "原件或关联无法安全处理，整批操作已撤销。") from exc
        raise
    if moved:
        trash_files.recover(path)
    return {"count": len(targets)}
