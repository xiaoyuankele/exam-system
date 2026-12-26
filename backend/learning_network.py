"""Traceable edges from explicit choices, current outlines and shared evidence."""

import json
from collections import defaultdict
from itertools import combinations
from uuid import uuid4

from . import learning
from .bank_store import _fingerprint
from .exam_store import StoreError, _transaction


def create(path, from_id, to_id, reason):
    if from_id == to_id:
        raise StoreError(422, "self_link", "请关联两个不同的概念。")
    with _transaction(path, write=True) as db:
        for cid in (from_id, to_id):
            learning._require_concept(db, cid)
        uid = str(uuid4())
        added = db.execute("INSERT INTO concept_links VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
                           (uid, from_id, to_id, reason))
        if not added.rowcount:
            raise StoreError(409, "duplicate_link", "这两个概念已有手动关联。")
        return {"id": uid, "from_id": from_id, "to_id": to_id, "kind": "manual", "reason": reason}


def remove(path, link_id):
    if link_id.startswith(("outline:", "evidence:")):
        raise StoreError(409, "derived_link", "这条关系来自学习证据，请在来源中调整。")
    with _transaction(path, write=True) as db:
        if not db.execute("DELETE FROM concept_links WHERE id=?", (link_id,)).rowcount:
            raise StoreError(404, "link_missing", "找不到这条手动关系。")


def _outlines(db, add):
    bindings = defaultdict(dict)
    for row in db.execute("SELECT * FROM outline_bindings"):
        bindings[row["document_id"], row["version"]][row["node_id"]] = row["concept_id"]
    versions = db.execute("""
        SELECT v.document_id, v.title, v.version, v.nodes_json, c.version AS latest
        FROM outline_versions v JOIN current_outlines c USING(document_id)
        WHERE EXISTS (SELECT 1 FROM outline_bindings b WHERE b.document_id=v.document_id AND b.version=v.version)
        ORDER BY v.document_id, v.version DESC
    """)
    sources = {}
    for doc, title, version, raw, latest in versions:
        links = bindings[doc, version]
        ancestors = {}
        for node in json.loads(raw):
            nid = node["id"]
            cid = links.get(nid)
            parent = ancestors.get(node["parent_id"])
            ancestors[nid] = cid or parent
            if not cid:
                continue
            sources.setdefault((doc, nid, cid), {
                "concept_id": cid, "document_id": doc, "node_id": nid, "version": version,
                "title": title, "path": node["path"], "archived": version != latest,
            })
            if version == latest and parent:
                add(parent, cid, "outline", f"《{title}》的上下级节点 · {node['path']}")
    return list(sources.values())


def _evidence(db, add):
    for row in db.execute("SELECT day, concept_ids_json FROM visible_captures WHERE status='filed'"):
        for left, right in combinations(sorted(set(json.loads(row["concept_ids_json"]))), 2):
            add(left, right, "evidence", f"{row['day']} 的同一条速记拆分归档")
    questions = defaultdict(set)
    for paper, qid, cid in db.execute("""
        SELECT paper, qid, concept_id FROM learning_links UNION
        SELECT r.value ->> 'paper', r.value ->> 'qid', l.concept_id
        FROM visible_records l, json_each(l.entry_json, '$.question_refs') r
    """):
        questions[paper, qid].add(cid)
    for (paper, qid), ids in questions.items():
        for left, right in combinations(sorted(ids), 2):
            add(left, right, "evidence", f"共同关联《{paper}》的题目 {qid}")


def read(path):
    with _transaction(path) as db:
        concepts = learning._concepts(db)
        nodes = [{key: c[key] for key in ("id", "module", "concept")} for c in concepts.values()]
        edges = [dict(row) for row in db.execute("SELECT *, 'manual' AS kind FROM concept_links ORDER BY rowid")]
        emitted = set()

        def add(left, right, kind, reason):
            key = (kind, left, right)
            if left == right or left not in concepts or right not in concepts or key in emitted:
                return
            emitted.add(key)
            edges.append({"id": kind + ":" + _fingerprint(key)[:32], "from_id": left, "to_id": right,
                          "kind": kind, "reason": reason})

        sources = _outlines(db, add)
        _evidence(db, add)
        return {"nodes": nodes, "edges": edges, "sources": sources}
