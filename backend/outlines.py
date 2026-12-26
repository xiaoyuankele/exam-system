"""Versioned outlines. Imports produce immutable text; bindings are personal data."""

import json
from collections import defaultdict
from pathlib import Path
from uuid import uuid4

from . import exam_store, outline_parser
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction
from .learning_import import _key


_DOC = "document_id AS id, title, version, updated_at, node_count"
_UNSET = object()


def _missing():
    return StoreError(404, "outline_missing", "找不到这份大纲、版本或节点。")


def _conflict():
    return StoreError(409, "stale_outline", "大纲版本或归属已变化，请重新预览或刷新。")


def _docs(db):
    return [dict(r) for r in db.execute(f"SELECT {_DOC} FROM current_outlines ORDER BY updated_at DESC, id")]


def listing(path):
    with _transaction(path) as db:
        return {"items": _docs(db)}


def _bindings(db, document_id, version):
    return dict(db.execute("SELECT node_id, concept_id FROM outline_bindings WHERE document_id=? AND version=?",
                           (document_id, version)))


def _snapshot(db, doc_id, version=None):
    row = db.execute(f"""
        SELECT {_DOC}, nodes_json FROM outline_versions WHERE document_id=? AND (? IS NULL OR version=?)
        ORDER BY version DESC LIMIT 1
    """, (doc_id, version, version)).fetchone()
    if not row:
        raise _missing()
    doc = dict(row)
    nodes = json.loads(doc.pop("nodes_json"))
    links = _bindings(db, doc_id, doc["version"])
    for n in nodes:
        n["concept_id"] = links.get(n["id"])
    return doc, nodes


def detail(path, doc_id, version):
    with _transaction(path) as db:
        doc, nodes = _snapshot(db, doc_id, version)
        versions = db.execute("SELECT version FROM outline_versions WHERE document_id=? ORDER BY version DESC", (doc_id,))
        return {"document": doc, "nodes": nodes, "versions": [r[0] for r in versions]}


def _pairs(old, incoming):
    """Reuse only mutually unique identities; never break ties by ordinal."""
    matched, used, issues = {}, set(), []

    def index(rows, fields):
        groups = defaultdict(list)
        for i, n in enumerate(rows):
            key = tuple(n[k] for k in fields)
            if key[0]:
                groups[key].append(i)
        return groups

    # Numbered IDs can be reassigned during export. An identity that still
    # exists under a different number contradicts a silent rename.
    old_paths = index(old, ("path",))
    new_paths = index(incoming, ("path",))
    for fields in [("external",), ("path", "note"), ("path",), ("title", "note")]:
        left, right = index(old, fields), index(incoming, fields)
        for key, indices in right.items():
            if not left.get(key) or len(indices) != 1 or len(left[key]) != 1:
                if fields == ("external",) and (len(indices) > 1 or len(left[key]) > 1):
                    issues.append("导出文件有重复的节点编号，无法唯一匹配的节点将作为新增处理。")
                continue
            i, j = indices[0], left[key][0]
            if i in matched or j in used:
                continue
            if fields == ("external",) and old[j]["path"] != incoming[i]["path"]:
                if (old[j]["path"],) in new_paths and (incoming[i]["path"],) in old_paths:
                    issues.append("节点编号与原路径冲突，可能已重新编号，请手动核对关联。")
                    continue
            if fields != ("external",) and (old[j]["external"] or incoming[i]["external"]):
                continue
            if fields == ("title", "note") and not incoming[i]["note"]:
                continue
            matched[i] = old[j]["id"]
            used.add(j)
    old_titles = {n["title"] for n in old}
    if any(n["concept_id"] and i not in used for i, n in enumerate(old)):
        issues.append("有已关联节点被删除或无法唯一匹配。原关联保留在历史版本，新节点请手动核对。")
    elif any(i not in matched and n["title"] in old_titles for i, n in enumerate(incoming)):
        issues.append("同名节点缺少唯一依据，按新增处理，未自动转移关联。")
    return matched, list(dict.fromkeys(issues))


def _changes(old, nodes):
    previous = {n["id"]: n for n in old}
    changes = []
    for node in nodes:
        before = previous.pop(node["id"], None)
        if not before:
            kind = "added"
        elif any(node[k] != before[k] for k in ("title", "note")):
            kind = "modified"
        elif any(node[k] != before[k] for k in ("parent_id", "position", "path")):
            kind = "moved"
        else:
            kind = "unchanged"
        change = {"kind": kind, "node_id": node["id"], **node}
        if before:
            change.update({"old_" + k: before[k] for k in ("title", "note", "path", "position")})
        changes.append(change)
    for before in previous.values():
        changes.append({"kind": "deleted", "node_id": before["id"], **before,
                        **{"old_" + k: before[k] for k in ("title", "note", "path", "position")}})
    return changes


def _candidates(db, title, filename, root_key):
    return [dict(row) for row in db.execute(f"""
        SELECT {_DOC} FROM current_outlines WHERE title=? OR filename=? OR root_key=?
        ORDER BY updated_at DESC
    """, (title, filename, root_key))]


def preview(path, filename, target, raw):
    title, incoming = outline_parser.parse(filename, raw)
    digest = _fingerprint([title, incoming])
    title = title or Path(filename).stem
    root_key = incoming[0]["external"]
    explicit_new = target == "new"
    doc_id = None if explicit_new else target
    with _transaction(path, write=True) as db:
        candidates = _candidates(db, title, filename, root_key)
        existing = dict(db.execute("SELECT document_id, version FROM outline_versions WHERE digest=?", (digest,)))
        if not doc_id and len(existing) == 1:
            doc_id = next(iter(existing))
        issues, old, base = [], [], 0
        if doc_id:
            doc, old = _snapshot(db, doc_id)
            base = doc["version"]
            if existing.get(doc_id) == base:
                status = "duplicate"
            elif doc_id in existing:
                status = "historical"
                issues.append("该内容为已导入的历史版本，不会覆盖当前大纲。")
            else:
                status = "update"
        elif candidates and not explicit_new:
            status = "choose"
            issues.append("请选择要更新的大纲，或明确另建一份。")
        else:
            status = "new"

        preview_id = _fingerprint([filename, digest, target, doc_id, base, status])
        if status == "duplicate":
            nodes = old
        else:
            pairs, warnings = _pairs(old, incoming)
            issues.extend(warnings)
            nodes = []
            for i, row in enumerate(incoming):
                parent = row.pop("parent")
                node_id = pairs.get(i) or _fingerprint([preview_id, i])[:32]
                nodes.append({**row, "id": node_id, "parent_id": nodes[parent]["id"] if parent is not None else None})
        db.execute("""
            INSERT INTO outline_previews(id,title,filename,digest,document_id,base_version,status,nodes_json,explicit_new)
            VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING
        """, (preview_id, title, filename, digest, doc_id, base, status, _json(nodes), explicit_new))
        return {"id": preview_id, "title": title, "status": status, "document_id": doc_id,
                "base_version": base, "candidates": candidates, "changes": _changes(old, nodes), "issues": issues}


def commit(path, preview_id):
    with _transaction(path, write=True) as db:
        saved = db.execute("SELECT * FROM outline_previews WHERE id=?", (preview_id,)).fetchone()
        if not saved:
            raise _missing()
        if saved["result_json"]:
            return json.loads(saved["result_json"])
        if saved["status"] in ("choose", "historical"):
            raise _conflict()
        doc_id, base = saved["document_id"], saved["base_version"]
        if doc_id:
            prior = db.execute(f"SELECT {_DOC} FROM current_outlines WHERE document_id=?", (doc_id,)).fetchone()
            if not prior or prior["version"] != base:
                raise _conflict()
        if saved["status"] == "duplicate":
            result = dict(prior)
        else:
            nodes = json.loads(saved["nodes_json"])
            root = nodes[0]["external"]
            if not doc_id:
                if db.execute("SELECT 1 FROM outline_versions WHERE digest=?", (saved["digest"],)).fetchone():
                    raise _conflict()
                if not saved["explicit_new"] and _candidates(db, saved["title"], saved["filename"], root):
                    raise _conflict()
                doc_id = str(uuid4())
            updated = exam_store.utc_now().isoformat()
            db.execute("""
                INSERT INTO outline_versions(document_id,version,title,filename,digest,root_key,updated_at,node_count,nodes_json)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, (doc_id, base + 1, saved["title"], saved["filename"], saved["digest"], root,
                  updated, len(nodes), saved["nodes_json"]))
            # Copy surviving links at confirmation, including edits made after preview.
            db.execute("""
                INSERT INTO outline_bindings(document_id,version,node_id,concept_id)
                SELECT document_id, version+1, node_id, concept_id FROM outline_bindings
                WHERE document_id=? AND version=? AND node_id IN (SELECT value ->> 'id' FROM json_each(?))
            """, (doc_id, base, saved["nodes_json"]))
            result = {"id": doc_id, "title": saved["title"], "version": base+1,
                      "updated_at": updated, "node_count": len(nodes)}
        db.execute("UPDATE outline_previews SET result_json=? WHERE id=?", (_json(result), preview_id))
        return result


def _bindable(db, cid):
    # An explicitly created outline concept may have just lost its last
    # binding. Re-link that bare ID, but never revive a hidden source.
    return db.execute("""
        SELECT 1 FROM visible_concepts WHERE id=?1
        UNION ALL SELECT 1 FROM learning_concepts WHERE id=?1
          AND NOT EXISTS (SELECT 1 FROM learning_records WHERE concept_id=?1)
          AND NOT EXISTS (SELECT 1 FROM scratch_sheets WHERE concept_id=?1)
          AND NOT EXISTS (SELECT 1 FROM material_bookmarks WHERE concept_id=?1)
    """, (cid,)).fetchone()


def _concept(db, module, concept):
    key = _key(module), _key(concept)
    matches = {r["id"] for r in db.execute("SELECT id,module,concept FROM learning_concepts")
               if (_key(r["module"]), _key(r["concept"])) == key}
    matches.update(r[0] for r in db.execute("SELECT concept_id FROM learning_names WHERE module_key=? AND name_key=?", key))
    if len(matches) > 1:
        raise StoreError(409, "ambiguous_concept", "存在多个同名概念，请直接选择已有概念。")
    if matches:
        cid = matches.pop()
        if not _bindable(db, cid):
            raise StoreError(409, "concept_hidden", "对应学习记录在回收站，请先恢复再关联。")
        return cid
    cid = str(uuid4())
    db.execute("INSERT INTO learning_concepts(id,module,concept) VALUES (?,?,?)", (cid, module, concept))
    return cid


def link(path, doc_id, node_id, version, concept_id=None, module=None, concept=None, expected_concept_id=_UNSET):
    with _transaction(path, write=True) as db:
        doc, nodes = _snapshot(db, doc_id)
        if doc["version"] != version:
            raise _conflict()
        node = next((n for n in nodes if n["id"] == node_id), None)
        if not node:
            raise _missing()
        if expected_concept_id is not _UNSET and expected_concept_id != node["concept_id"]:
            raise StoreError(409, "stale_outline_link", "该节点的关联已在其他窗口更改，请刷新后核对。")
        if concept_id and not _bindable(db, concept_id):
            raise StoreError(404, "concept_not_found", "找不到该概念。")
        if module:
            concept_id = _concept(db, module, concept)
        if concept_id:
            db.execute("""
                INSERT INTO outline_bindings(document_id,version,node_id,concept_id) VALUES (?,?,?,?)
                ON CONFLICT(document_id,version,node_id) DO UPDATE SET concept_id=excluded.concept_id
            """, (doc_id, version, node_id, concept_id))
        else:
            db.execute("DELETE FROM outline_bindings WHERE document_id=? AND version=? AND node_id=?",
                       (doc_id, version, node_id))
        return {**node, "concept_id": concept_id}
