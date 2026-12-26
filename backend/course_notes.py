"""Append-only course notes. Reading or saving never opens the material."""

import json
from collections import defaultdict

from . import artworks, materials, note_images, note_sources
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction


_CURRENT = """
    SELECT n.*, m.title AS current_title FROM visible_notes n
    JOIN materials m ON m.id=n.material_id
"""


def _missing():
    return StoreError(404, "note_missing", "找不到这份资料下的课程笔记。")


def _conflict():
    return StoreError(409, "stale_note", "课程笔记已在其他窗口更新，请保留手稿并核对最新版本。")


def _key(row):
    return row["kind"], row["ref_id"], row["module"], row["topic"]


def sources(path, material_id, kind, q, offset, limit):
    term = note_sources.keyword(q)
    with _transaction(path) as db:
        materials.info(db, material_id)
        items, total = [], 0
        for source in note_sources.load(db, kind, material_id=material_id):
            item = source.data
            if term and not any(term in note_sources.keyword(v) for v in (
                item["label"], item["excerpt"], source.search, item["module"], item["topic"],
            )):
                continue
            if offset <= total < offset + limit:
                items.append(item)
            total += 1
        return {"items": items, "total": total}


def _is_live(row, source, owner):
    return (not row["detached"] and source is not None and source.owner in (None, owner)
            and row["origin"] == source.origin)


def _display(rows, live, material_id, historical):
    result = []
    for row in rows:
        source = live.get(_key(row))
        if not _is_live(row, source, material_id):
            result.append({**json.loads(row["snapshot_json"]), "missing": True, "url": ""})
        elif historical:
            result.append(json.loads(row["snapshot_json"]))
        else:
            result.append(source.data)
    return result


def _public(db, versions, historical=False):
    if not versions:
        return []
    wanted = [(v["note_id"], v["revision"]) for v in versions]
    refs = defaultdict(list)
    keys = set()
    for r in db.execute("""
        SELECT r.* FROM json_each(?) j JOIN course_note_refs r
        ON r.note_id=(j.value ->> 0) AND r.revision=(j.value ->> 1) ORDER BY r.ordinal
    """, (_json(wanted),)):
        refs[r["note_id"], r["revision"]].append(r)
        if not r["detached"]:
            keys.add(_key(r))
    live = note_sources.selected(db, keys)
    return [{
        **json.loads(row["fields_json"]), "id": row["note_id"], "material_id": row["material_id"],
        "material_title": row["material_title"] if historical else row["current_title"],
        "revision": row["revision"], "created_at": row["created_at"], "updated_at": row["updated_at"],
        "refs": _display(refs[row["note_id"], row["revision"]], live, row["material_id"], historical),
    } for row in versions]


def get(path, material_id, note_id):
    with _transaction(path) as db:
        row = db.execute(_CURRENT + " WHERE n.note_id=? AND n.material_id=?", (note_id, material_id)).fetchone()
        if not row:
            raise _missing()
        return _public(db, [row])[0]


def history(path, material_id, note_id):
    with _transaction(path) as db:
        versions = db.execute("""
            SELECT v.* FROM course_note_versions v JOIN visible_notes n ON n.note_id=v.note_id
            WHERE v.note_id=? AND v.material_id=? ORDER BY v.revision DESC
        """, (note_id, material_id)).fetchall()
        if not versions:
            raise _missing()
        return {"items": _public(db, versions, historical=True)}


def _resolve(db, material_id, note_id, keys):
    # A removed source may be retained or restored only if this same note
    # already referenced it. Never resolve a reused ID to a replacement object.
    prior = {}
    if keys:
        for r in db.execute("""
            SELECT r.* FROM json_each(?) j JOIN course_note_refs r ON r.rowid=(
                SELECT rowid FROM course_note_refs old
                WHERE old.note_id=? AND old.kind=(j.value ->> 0) AND old.ref_id=(j.value ->> 1)
                    AND old.module=(j.value ->> 2) AND old.topic=(j.value ->> 3)
                ORDER BY old.revision DESC LIMIT 1
            )
        """, (_json(list(keys)), note_id)):
            prior[_key(r)] = r
    live = note_sources.selected(db, keys)
    resolved = []
    for key in keys:
        old = prior.get(key)
        source = live.get(key)
        if old and not _is_live(old, source, material_id):
            # Temporary invisibility must not sever an association on the next save.
            detached = old["detached"] or source is not None
            resolved.append((old["origin"], old["snapshot_json"], int(detached)))
        elif source is None:
            raise StoreError(404, "note_source_missing", "引用来源不存在或已更名，请重新选择。")
        elif source.owner not in (material_id, None):
            raise StoreError(409, "note_source_conflict", "课段和例题必须来自当前资料。")
        else:
            resolved.append((source.origin, _json(source.data), 0))
    return resolved


def _prepare_body(body, keys, current):
    blocks = body.get("blocks")
    if blocks is None and current and json.loads(current["fields_json"]).get("blocks"):
        raise StoreError(409, "note_blocks_required", "这篇笔记含图文内容，请保留手稿并刷新后再编辑。")
    assets = defaultdict(set)
    if blocks:
        body["summary"] = "\n\n".join(block["text"] for block in blocks if block["text"])
        for block in blocks:
            if block["asset_id"]:
                assets[block["kind"]].add(block["asset_id"])
            if block["ref"] and note_sources.identity(block["ref"]) not in keys:
                raise StoreError(422, "note_ref_required", "正文仍在使用这条引用，请先移除对应引用块。")
    else:
        # Omitted and explicit empty blocks must hash exactly like a 026 body.
        body.pop("blocks", None)
    if not assets and not keys and not any(body[k].strip() for k in (
        "summary", "theory", "techniques", "pitfalls", "questions", "reflection", "next_step"
    )):
        raise StoreError(422, "empty_note", "请写下至少一项内容、插入图片或选择一条引用。")
    return assets


def save(path, material_id, note_id, body):
    base = body.pop("base_revision")
    keys = dict.fromkeys(note_sources.identity(ref) for ref in body.pop("refs"))
    with _transaction(path, write=True) as db:
        material = materials.info(db, material_id)
        note_images.require_owner(db, material_id, note_id)
        current = db.execute(_CURRENT + " WHERE n.note_id=?", (note_id,)).fetchone()
        assets = _prepare_body(body, keys, current)
        body["position"] = materials._check_position(material, body["position"])
        digest = _fingerprint([body, list(keys)])
        revision = current["revision"] if current else 0
        if current and current["fingerprint"] == digest and base <= revision:
            return _public(db, [current])[0]
        if base != revision:
            raise _conflict()
        note_images.check_assets(db, material_id, note_id, assets["image"])
        artworks.check_blocks(db, material_id, note_id, assets["drawing"])
        resolved = _resolve(db, material_id, note_id, keys)
        now = materials._now()
        created = current["created_at"] if current else now
        revision += 1
        db.execute("""
            INSERT INTO course_note_versions(note_id,revision,material_id,material_title,fields_json,
                                             fingerprint,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?)
        """, (note_id, revision, material_id, material["title"], _json(body), digest, created, now))
        db.executemany("""
            INSERT INTO course_note_refs(note_id,revision,ordinal,kind,ref_id,module,topic,origin,snapshot_json,detached)
            VALUES (?,?,?,?,?,?,?,?,?,?)
        """, ((note_id, revision, pos, *key, *snapshot)
              for pos, (key, snapshot) in enumerate(zip(keys, resolved))))
        saved = db.execute(_CURRENT + " WHERE n.note_id=?", (note_id,)).fetchone()
        return _public(db, [saved])[0]


def listing(path, material_id, q, kind, ref_id, module, topic, offset, limit):
    if ((ref_id is not None and (not ref_id.strip() or not kind or kind == "knowledge"))
            or ((module is not None or topic is not None)
                and (kind != "knowledge" or not (module or "").strip() or not (topic or "").strip()))):
        raise StoreError(422, "invalid_note_filter", "请按来源类型传入编号，或同时选择模块和考点。")
    clauses, args = [], []
    if material_id is not None:
        clauses.append("n.material_id=?")
        args.append(material_id)
    with _transaction(path) as db:
        if kind:
            ref = "r.note_id=n.note_id AND r.revision=n.revision AND r.kind=?"
            args.append(kind)
            if ref_id:
                if not note_sources.selected(db, {(kind, ref_id.strip(), "", "")}):
                    return {"items": [], "total": 0}
                ref += " AND r.ref_id=? AND NOT r.detached"
                args.append(ref_id.strip())
            if module and topic:
                key = ("knowledge", "", module.strip(), topic.strip())
                target = note_sources.selected(db, {key}).get(key)
                if target is None:
                    return {"items": [], "total": 0}
                # The live origin is part of the filter, before either count or
                # pagination. A later concept can reuse an old module/name pair.
                ref += " AND r.module=? AND r.topic=? AND r.origin=? AND NOT r.detached"
                args.extend([key[2], key[3], target.origin])
            clauses.append("EXISTS (SELECT 1 FROM course_note_refs r WHERE " + ref + ")")
        term = note_sources.keyword(q)
        if term:
            def matches(title, raw):
                values = json.loads(raw)
                return any(term in note_sources.keyword(v) for v in (title, *values.values()) if isinstance(v, str))
            db.create_function("note_matches", 2, matches, deterministic=True)
            clauses.append("note_matches(m.title, n.fields_json)")
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        total = db.execute("SELECT count(*) FROM (" + _CURRENT + where + ")", args).fetchone()[0]
        rows = db.execute(_CURRENT + where + " ORDER BY n.updated_at DESC, n.sequence DESC LIMIT ? OFFSET ?",
                          [*args,limit,offset]).fetchall()
        return {"items": _public(db, rows), "total": total}
