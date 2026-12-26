"""Durable raw notes. Only explicit filing contributes to the learning record."""

import hashlib
import json
import subprocess

from . import capture_media, capture_suggestions, materials, review, trash_state
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction, exam_transaction
from .learning_api import LearningEntry
from .learning_import import _key, file_captures


_SELECT = """
    SELECT c.*, m.kind AS attachment_kind, p.day AS source_plan_day,
           (c.context_json ->> 'kind'='material' AND NOT EXISTS (
               SELECT 1 FROM visible_materials v WHERE v.id=(c.context_json ->> 'material_id'))) AS source_missing,
           (SELECT d.id FROM visible_captures d WHERE d.id=c.duplicate_of) AS visible_duplicate,
           (SELECT json_group_array(value) FROM json_each(c.concept_ids_json)
            WHERE value IN (SELECT id FROM visible_concepts)) AS visible_ids,
           ((c.context_json ->> 'concept_id') IS NOT NULL AND
            (c.context_json ->> 'concept_id') NOT IN (SELECT id FROM visible_concepts)) AS lost_concept
    FROM visible_captures c
    LEFT JOIN capture_media m ON m.capture_id = c.id
    LEFT JOIN plan_items p ON p.id = (c.context_json ->> 'plan_item_id')
"""
_TRUNCATED = "识别结果较长，仅展示前 10000 字，原件已保留。"
_LINKS = {
    "manual": set(), "knowledge": set(), "plan": {"plan_item_id"},
    "material": {"material_id", "position"},
    "practice": {"task_id", "question_id"}, "review": {"task_id", "question_id"},
}


def _invalid():
    raise StoreError(422, "invalid_capture_source", "请核对速记来源、关联对象与定位。")


def _require(db, sql, *params):
    if not all(params):
        _invalid()
    row = db.execute(sql, params).fetchone()
    if not row:
        raise StoreError(404, "capture_source_missing", "速记来源不存在，请重新打开原记录。")
    return row


def _context(db, supplied, labels):
    ctx = {k: v.strip() if isinstance(v, str) else v for k, v in supplied.items()
           if not isinstance(v, str) or v.strip()}
    kind = ctx["kind"]
    if ctx.keys() - _LINKS[kind] - {"kind", "title", "module", "concept", "concept_id", "quote"}:
        _invalid()
    if kind == "material":
        if not ctx.get("material_id"):
            _invalid()
        item = materials.info(db, ctx["material_id"])
        position = materials._check_position(item, ctx.get("position", item["position"]))
        ctx.update(title=item["title"], module=item["module"], position=position)
    elif kind == "plan":
        row = _require(db, "SELECT * FROM plan_items WHERE id = ?", ctx.get("plan_item_id"))
        ctx["title"] = row["title"]
        if row["concept_id"]:
            ctx["concept_id"] = row["concept_id"]
        elif row["review_topic"]:
            ctx.update(module=row["review_module"], concept=row["review_topic"])
    elif kind in ("practice", "review"):
        task = _require(db, """
            SELECT t.title, a.id AS attempted FROM tasks t
            LEFT JOIN attempts a ON a.task_id=t.id WHERE t.id=?
        """, ctx.get("task_id"))
        if kind == "review" and not task["attempted"]:
            raise StoreError(409, "not_submitted", "交卷后才能从复盘记录速记。")
        ctx["title"] = task["title"]
        if ctx.get("question_id"):
            # Neither answer fields nor explanations are loaded, even for a review.
            q = db.execute("""
                SELECT c.module, c.topic, coalesce(b.number, t.position + 1) AS number FROM task_questions t
                JOIN question_versions q ON t.question_id=q.id
                LEFT JOIN bank_versions b ON b.question_id=q.id
                LEFT JOIN question_classifications c ON c.question_key=q.question_key
                WHERE t.task_id=? AND t.question_id=?
            """, (ctx["task_id"], ctx["question_id"])).fetchone()
            if not q:
                _invalid()
            ctx["title"] += f" · 第 {q['number']} 题"
            linked = review._linked_concepts(db, ctx["task_id"]).get(ctx["question_id"])
            if linked:
                ctx["concept_id"] = linked
            for field, key in (("module", "module"), ("topic", "concept")):
                if q[field] and q[field] != "未分类":
                    ctx[key] = q[field]
    if ctx.get("concept_id"):
        row = _require(db, "SELECT module, concept FROM visible_concepts WHERE id=?", ctx["concept_id"])
        ctx.update(row)
    elif kind == "knowledge":
        key = _key(ctx.get("module", "")), _key(ctx.get("concept", ""))
        if key not in labels and not db.execute("""
            SELECT 1 FROM question_classifications WHERE module=? AND topic=? AND topic <> '未分类' LIMIT 1
        """, (ctx.get("module"), ctx.get("concept"))).fetchone():
            _invalid()
    if ctx.get("module") == "未分类":
        ctx.pop("module")
    return ctx


def _public(row):
    ctx = json.loads(row["context_json"])
    if row["lost_concept"]:
        ctx.pop("concept_id", None)
    missing = bool(row["source_missing"] or (ctx["kind"] == "knowledge" and row["lost_concept"]))
    return {
        "id": row["id"], "day": row["day"], "text": row["text"], "context": ctx,
        "source_plan_day": row["source_plan_day"], "source_missing": missing,
        "status": row["status"], "version": row["version"], "created_at": row["created_at"],
        "attachment_kind": row["attachment_kind"], "extracted_text": row["extracted_text"],
        "filed_entries": json.loads(row["filed_entries_json"]),
        "suggestions": json.loads(row["suggestions_json"]), "duplicate_of": row["visible_duplicate"],
        "concept_ids": json.loads(row["visible_ids"]), "notice": row["notice"],
    }


def _one(db, capture_id):
    row = db.execute(_SELECT + " WHERE c.id=?", (capture_id,)).fetchone()
    if not row:
        raise StoreError(404, "capture_missing", "找不到这条速记。")
    return row


def get(path, capture_id):
    with _transaction(path) as db:
        return _public(_one(db, capture_id))


def listing(path, status, day, q):
    with _transaction(path) as db:
        rows = db.execute(_SELECT + """
            WHERE (:status IS NULL OR c.status=:status) AND (:day IS NULL OR c.day=:day)
            ORDER BY c.created_at DESC, c.rowid DESC
        """, {"status": status, "day": day.isoformat() if day else None})
        term = _key(q or "")
        return {"items": [_public(row) for row in rows if not term or term in _key(row["text"])
                          or term in _key(row["extracted_text"])]}


def attachment(path, capture_id):
    with _transaction(path) as db:
        media = db.execute("SELECT original, mime FROM capture_media JOIN visible_captures ON id=capture_id WHERE capture_id=?", (capture_id,)).fetchone()
        if not media:
            raise StoreError(404, "attachment_missing", "找不到速记附件。")
        return media["original"], media["mime"]


def save(path, capture_id, body):
    media = body.pop("attachment", None)
    digest = None
    if media:
        raw, mime = capture_media.decode(media)
        digest = hashlib.sha256(raw).hexdigest()
    fingerprint = _fingerprint([body, digest])
    text = body["text"]
    duplicate_key = _fingerprint(_key(text) or ["media", digest])
    with exam_transaction(path) as (db, now):
        trash_state.writable(db, "capture", capture_id)
        prior = db.execute(_SELECT + " WHERE c.id=?", (capture_id,)).fetchone()
        if prior:
            if prior["fingerprint"] != fingerprint:
                raise StoreError(409, "capture_conflict", "此编号已有其他速记，请核对原件。")
            return _public(prior)
        if db.execute("SELECT 1 FROM learning_records WHERE source_id=? LIMIT 1",
                      ("capture:" + capture_id,)).fetchone():
            raise StoreError(409, "capture_conflict", "该编号已被旧归档使用，请换一个速记编号。")
        labels = capture_suggestions.catalog(db)
        ctx = _context(db, body["context"], labels)
        suggestions = capture_suggestions.suggest(labels, ctx, text)
        db.execute("""
            INSERT INTO learning_captures(id, day, text, context_json, created_at, fingerprint, duplicate_key,
                                          duplicate_of, suggestions_json)
            VALUES (?, ?, ?, ?, ?, ?, ?,
                    (SELECT id FROM visible_captures WHERE duplicate_key=? ORDER BY rowid LIMIT 1), ?)
        """, (capture_id, body["day"], text, _json(ctx), now.isoformat(), fingerprint, duplicate_key,
              duplicate_key, _json(suggestions)))
        if media:
            db.execute("INSERT INTO capture_media VALUES (?,?,?,?)", (capture_id, media["kind"], mime, raw))
        return _public(_one(db, capture_id))


def _pending(row, version, expected="pending"):
    if row["status"] != expected or row["version"] != version:
        raise StoreError(409, "stale_capture", "这条速记的状态或内容已更新，请刷新后核对。")


def _records(row, entries):
    ctx = json.loads(row["context_json"])
    source = ctx.get("title") or ctx.get("concept") or {
        "manual": "随手记录", "practice": "练习", "review": "复盘", "material": "课程",
        "knowledge": "知识地图", "plan": "计划",
    }[ctx["kind"]]
    location = []
    if "position" in ctx:
        location.append(f"位置 {ctx['position']:g}")
    if ctx.get("quote"):
        location.append(ctx["quote"])
    for i, item in enumerate(entries, 1):
        kind, content = item["kind"], item["content"]
        # A personal reflection or model suggestion is not a verified retelling.
        values = {"question": {"question": content, "unresolved": content},
                  "tip": {"next_step": content}, "reflection": {"explanation": content},
                  "note": {"explanation": content}}
        entry = LearningEntry(
            id=f"{row['id']}:{i}", module=item["module"], concept=item["concept"],
            location=" · ".join(location), **values[kind],
        )
        yield row["day"], "capture:" + row["id"], "速记 · " + source, entry.model_dump()


def resolve(path, items):
    ids = [item["id"] for item in items]
    if len(set(ids)) != len(ids):
        raise StoreError(422, "duplicate_capture", "同一批次不能重复处理一条速记。")
    selection = _SELECT + " WHERE c.id IN (SELECT value FROM json_each(?))"
    with exam_transaction(path) as (db, _):
        rows = {r["id"]: r for r in db.execute(selection, (_json(ids),))}
        if len(rows) != len(items):
            raise StoreError(404, "capture_missing", "有速记已不存在，请刷新后核对。")
        records = []
        for item in items:
            row = rows[item["id"]]
            _pending(row, item["version"], "skipped" if item["action"] == "restore" else "pending")
            if item["action"] == "file":
                records.extend(_records(row, item["entries"]))
        matches = file_captures(db, records) if records else {}
        states = {"file": "filed", "skip": "skipped", "restore": "pending"}
        for item in items:
            concepts = [matches[f"{item['id']}:{n}"] for n in range(1, len(item["entries"]) + 1)]
            db.execute("""
                UPDATE learning_captures SET status=?, version=version+1, concept_ids_json=?, filed_entries_json=?
                WHERE id=?
            """, (states[item["action"]], _json(list(dict.fromkeys(concepts))), _json(item["entries"]), item["id"]))
        result = {r["id"]: _public(r) for r in db.execute(selection, (_json(ids),))}
        return {"items": [result[cid] for cid in ids]}


def analyze(path, capture_id, version):
    # Serialize the optional high-memory jobs. No DB lock is held while a
    # recognizer or the model runs, so filing and skipping remain available.
    with capture_media.ANALYSIS_SLOT:
        with _transaction(path) as db:
            row = _one(db, capture_id)
            _pending(row, version)
            cycle = trash_state.generation(db, "capture", capture_id)
            ctx = json.loads(row["context_json"])
            labels = capture_suggestions.catalog(db)
        extracted = row["extracted_text"]
        # A cached extraction retains its own warning across model retries.
        notices = [_TRUNCATED] if extracted and _TRUNCATED in row["notice"] else []
        if row["attachment_kind"] and not extracted:
            raw, mime = attachment(path, capture_id)
            try:
                recognized = capture_media.extract(raw, mime, ctx.get("module")).strip()
                if not recognized:
                    raise ValueError("no text")
                recognized.encode("utf-8")
                extracted = recognized[:10000]
                if len(recognized) > len(extracted):
                    notices.append(_TRUNCATED)
            except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError, StoreError):
                notices.append("本机暂时未能识别附件，原件已保留，可手动整理或重试。")
        rules = capture_suggestions.suggest(labels, ctx, row["text"], extracted)
        suggestions, notice = capture_suggestions.refine(rules)
        if notice:
            # A retry may lose access to the model. Retain prior verified choices
            # for unchanged excerpts, without dropping newly recognized text.
            previous = json.loads(row["suggestions_json"])
            retained = False
            for i, (old, new) in enumerate(zip(previous, suggestions)):
                if (old["origin"] == "model" and new["origin"] == "rule"
                        and old["content"] == new["content"] and new["concept"] in ("", old["concept"])):
                    suggestions[i] = old
                    retained = True
            notices.append("本次整理未全部完成，已保留先前的可用建议。" if retained else notice)
        with _transaction(path, write=True) as db:
            _pending(_one(db, capture_id), version)
            if cycle != trash_state.generation(db, "capture", capture_id):
                raise StoreError(409, "stale_capture", "速记状态已变化，请重新分析。")
            db.execute("""
                UPDATE learning_captures SET extracted_text=?, suggestions_json=?, notice=?, version=version+1
                WHERE id=?
            """, (extracted, _json(suggestions), "".join(notices), capture_id))
            return _public(_one(db, capture_id))
