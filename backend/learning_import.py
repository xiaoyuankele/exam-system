"""Preview and commit versioned learning records."""

import json
import os
import re
import unicodedata
from collections import defaultdict
from datetime import date
from uuid import uuid4

from . import trash_state
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction, exam_transaction


ARCHIVE_NAME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-f0-9]{16}\.json")


def read_inbox(path, inbox, archive_model):
    files, issues = [], []
    response = {"files": files, "issues": issues}
    if inbox is None or inbox.is_symlink() or not inbox.exists():
        return response
    candidates = []
    try:
        with os.scandir(inbox) as entries:
            for entry in entries:
                if ARCHIVE_NAME.fullmatch(entry.name) and entry.is_file(follow_symlinks=False):
                    candidates.append((entry.stat(follow_symlinks=False).st_mtime_ns, entry.name))
    except OSError:
        issues.append("无法读取本地学习归档目录。")
        return response

    with _transaction(path) as connection:
        known = set(map(tuple, connection.execute("""
            SELECT day, source_id, entry_id, fingerprint FROM learning_records
        """)))
        hidden = set(map(tuple, connection.execute("""
            SELECT day,source_id,object_id FROM recycled WHERE kind='record'
        """)))
    covered = set()
    for _, name in sorted(candidates, reverse=True):
        try:
            with open(inbox / name, encoding="utf-8-sig",
                      opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as stream:
                archive = archive_model.model_validate_json(stream.read()).model_dump(mode="json")
        except (OSError, ValueError):
            issues.append(f"{name} 无法读取或归档格式无效。")
            continue
        if len({entry["id"] for entry in archive["entries"]}) != len(archive["entries"]):
            issues.append(f"{name} 的条目 ID 重复，请核对后再导入。")
            continue
        pending = []
        for entry in archive["entries"]:
            identity = (archive["day"], archive["source_id"], entry["id"])
            if identity in covered or identity in hidden:
                continue
            # A newer file supersedes older drafts even after it has been committed.
            covered.add(identity)
            fingerprint = _fingerprint([archive["source"], entry])
            if (*identity, fingerprint) not in known:
                pending.append(entry)
        if pending:
            files.append({"name": name, "archive": {**archive, "entries": pending}})
            if len(files) == 20:
                break
    return response


def _key(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def _names(entry):
    module = _key(entry["module"])
    return [(module, _key(name), name) for name in [entry["concept"], *entry["aliases"]]]


def _match_concepts(connection, archive, changes, items):
    """Match names after removing the revisions that this import would supersede."""
    if not changes:
        return {}, []
    replaced = {entry["id"] for entry, _, prior in changes if prior}
    known = defaultdict(set)
    modules = defaultdict(set)
    # Starting a check/practice can create a concept before its first course record.
    for row in connection.execute("""
        SELECT c.* FROM visible_concepts c
        WHERE NOT EXISTS (
            SELECT 1 FROM learning_current r WHERE r.concept_id = c.id
              AND json_extract(r.entry_json, '$.concept') = c.concept
        )
    """):
        module = _key(row["module"])
        known[module, _key(row["concept"])].add(row["id"])
        modules[row["id"]].add(module)
    for row in connection.execute("SELECT * FROM learning_current"):
        if (replaced and row["day"] == archive["day"] and row["source_id"] == archive["source_id"]
                and row["entry_id"] in replaced):
            continue
        for module, key, _ in _names(json.loads(row["entry_json"])):
            known[module, key].add(row["concept_id"])
            modules[row["concept_id"]].add(module)

    # An entry revision keeps its existing concept and its personal progress.
    # Resolve aliases in the whole batch before adding any records.
    groups = {}
    items_by_id = {item["id"]: item for item in items}
    for entry, _, prior in changes:
        names = {(module, key) for module, key, _ in _names(entry)}
        if prior:
            for alias in json.loads(prior["aliases_json"]):
                old_key = (_key(prior["module"]), _key(alias))
                if old_key not in names and prior["concept_id"] in known[old_key]:
                    items_by_id[entry["id"]]["issues"].append(
                        f"本条已移除别名「{alias}」。此前合并到同一概念的其他记录仍会保留，请核对。"
                    )
            module = _key(entry["module"])
            known[module, _key(entry["concept"])].add(prior["concept_id"])
            modules[prior["concept_id"]].add(module)
        for name in tuple(names):
            names.update(groups.get(name, ()))
        for name in names:
            groups[name] = names

    matches = {}
    issues = []
    for entry, _, _ in changes:
        name = (_key(entry["module"]), _key(entry["concept"]))
        group = groups[name]
        ids = {concept_id for key in group for concept_id in known[key]}
        if len(ids) > 1:
            issues.append(f"「{entry['concept']}」的名称和别名指向多个概念，请核对后重试。")
            continue
        concept_id = next(iter(ids), None) or str(uuid4())
        if len(modules[concept_id]) > 1:
            issues.append(f"「{entry['concept']}」仍有其他模块下的记录，请核对归属后再修订。")
            continue
        for key in group:
            known[key].add(concept_id)
        matches[entry["id"]] = concept_id
    return matches, issues


def _refresh_names(connection, concept_ids):
    ids = _json(sorted(concept_ids))
    connection.execute("""
        DELETE FROM learning_names WHERE concept_id IN (SELECT value FROM json_each(?))
    """, (ids,))
    rows = connection.execute("""
        SELECT concept_id, entry_json FROM visible_records
        WHERE concept_id IN (SELECT value FROM json_each(?)) ORDER BY sequence
    """, (ids,))
    for row in rows:
        connection.executemany("""
            INSERT INTO learning_names(module_key, name_key, name, concept_id) VALUES (?, ?, ?, ?)
            ON CONFLICT(module_key, name_key) DO NOTHING
        """, [(*name, row["concept_id"]) for name in _names(json.loads(row["entry_json"]))])


def file_captures(connection, records):
    """Fresh sources only. Match every entry together, inside the caller's transaction."""
    sources = _json(list({source_id for _, source_id, _, _ in records}))
    if connection.execute("""
        SELECT 1 FROM learning_records WHERE source_id IN (SELECT value FROM json_each(?)) LIMIT 1
    """, (sources,)).fetchone():
        raise StoreError(409, "capture_conflict", "速记来源编号已被占用，请核对原记录。")
    changes = [(entry, _fingerprint([source, entry]), None) for _, _, source, entry in records]
    matches, issues = _match_concepts(connection, None, changes, [])
    if issues:
        raise StoreError(409, "concept_conflict", issues[0])
    connection.executemany("""
        INSERT INTO learning_concepts(id, module, concept) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING
    """, [(matches[e["id"]], e["module"], e["concept"]) for e, _, _ in changes])
    rows = [(day, source_id, e["id"], source, matches[e["id"]], _json(e), digest)
            for (day, source_id, source, e), (_, digest, _) in zip(records, changes)]
    connection.executemany("""
        INSERT INTO learning_records(day, source_id, entry_id, revision, source, concept_id, entry_json, fingerprint)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?)
    """, rows)
    connection.executemany("UPDATE learning_concepts SET resolved = 0 WHERE id = ?",
                           [(matches[e["id"]],) for e, _, _ in changes if e["unresolved"]])
    _refresh_names(connection, set(matches.values()))
    return matches


def _guard_archive(connection, archive):
    # Recheck confirmations too, including previously successful retries.
    source, day = archive["source_id"], archive["day"]
    if source.startswith("material-"):
        trash_state.writable(connection, "material", source[9:])
    if source.startswith("capture:") and not connection.execute(
        "SELECT 1 FROM learning_captures WHERE id=?", (source[8:],)
    ).fetchone():
        trash_state.writable(connection, "capture", source[8:])
    return trash_state.record_generations(connection, day, source, [e["id"] for e in archive["entries"]])


def _inspect(connection, archive):
    cycles = _guard_archive(connection, archive)
    history = defaultdict(list)
    previous = {}
    rows = connection.execute("""
        SELECT entry_id, revision, fingerprint, concept_id,
               json_extract(entry_json, '$.module') AS module,
               json_extract(entry_json, '$.concept') AS concept,
               json_extract(entry_json, '$.aliases') AS aliases_json,
               json_extract(entry_json, '$.unresolved') AS unresolved
        FROM learning_records
        WHERE day = ? AND source_id = ? ORDER BY revision
    """, (archive["day"], archive["source_id"]))
    for row in rows:
        history[row["entry_id"]].append(row["fingerprint"])
        previous[row["entry_id"]] = row

    base = {}
    changes = []
    issues = []
    items = []
    # Recheck on commit as well: an external preview may predate the capture.
    if archive["source_id"].startswith("capture:") and connection.execute(
        "SELECT 1 FROM learning_captures WHERE id = ?", (archive["source_id"].removeprefix("capture:"),)
    ).fetchone():
        issues.append("此来源编号属于已保存的速记，请为外部归档使用其他来源编号。")
    for entry in archive["entries"]:
        entry_id = entry["id"]
        if entry_id in base:
            issues.append(f"归档中的条目 ID「{entry_id}」重复。")
        versions = history[entry_id]
        base[entry_id] = {"revision": len(versions)}
        if entry_id in cycles:
            base[entry_id]["generation"] = cycles[entry_id]
        fingerprint = _fingerprint([archive["source"], entry])
        status = "duplicate"
        if fingerprint not in versions:
            status = "revised" if versions else "new"
            changes.append((entry, fingerprint, previous.get(entry_id)))
        items.append({"id": entry_id, "status": status, "issues": []})
    matches, conflicts = _match_concepts(connection, archive, changes, items)
    # Only persisted targets are visible to the user. New concepts get temporary
    # UUIDs during matching, which must not affect preview identity or retries.
    labels = dict(connection.execute("SELECT id, concept FROM learning_concepts"))
    for item in items:
        entry_id = item["id"]
        target = matches.get(entry_id)
        if item["status"] == "duplicate":
            target = previous[entry_id]["concept_id"]
        if target in labels:
            item["matched_concept"] = labels[target]
            item["matched_concept_id"] = target
            base[entry_id].update(concept_id=target, concept=labels[target])
        if item["issues"]:
            base[entry_id]["warnings"] = item["issues"].copy()
    return base, changes, matches, items, issues + conflicts


def preview(path, archive):
    with _transaction(path, write=True) as connection:
        base, _, _, items, issues = _inspect(connection, archive)
        refs = [(ref["paper"], ref["qid"]) for entry in archive["entries"] for ref in entry["question_refs"]]
        if refs:
            found = set(map(tuple, connection.execute("""
                SELECT paper, qid FROM bank_current WHERE (paper, qid) IN (
                    SELECT value ->> 0, value ->> 1 FROM json_each(?)
                )
            """, (_json(refs),))))
            for item, entry in zip(items, archive["entries"]):
                for ref in entry["question_refs"]:
                    if (ref["paper"], ref["qid"]) not in found:
                        item["issues"].append(f"{ref['paper']} · {ref['qid']} 暂未入库，保留题号待关联。")
        import_id = _fingerprint([archive, base, issues])
        connection.execute("""
            INSERT INTO learning_imports(id, archive_json, base_json, issues_json) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING
        """, (import_id, _json(archive), _json(base), _json(issues)))
        return {"id": import_id, "archive": archive, "items": items, "issues": issues}


def _mark_exposed_practices(connection, changes):
    # This write shares the submission lock. Same-day examples can only mark
    # tasks still open at import time, never an already completed first answer.
    seen = [(ref["paper"], ref["qid"]) for entry, _, _ in changes
            for ref in entry["question_refs"] if ref["seen"]]
    if seen:
        connection.execute("""
            UPDATE learning_practices SET mode = 'repeat'
            WHERE task_id NOT IN (SELECT task_id FROM attempts)
              AND question_id IN (
                  SELECT question_id FROM bank_versions WHERE (paper, qid) IN (
                      SELECT value ->> 0, value ->> 1 FROM json_each(?)
                  )
              )
        """, (_json(seen),))


def commit(path, import_id):
    with exam_transaction(path) as (connection, _):
        saved = connection.execute("SELECT * FROM learning_imports WHERE id = ?", (import_id,)).fetchone()
        if saved is None:
            raise StoreError(404, "import_not_found", "找不到这次学习归档预览。")
        if saved["result_json"]:
            _guard_archive(connection, json.loads(saved["archive_json"]))
            result = json.loads(saved["result_json"])
            if "concept_ids" not in result:
                # Earlier confirmations stored counts only. Recover links without replaying revisions.
                archive = json.loads(saved["archive_json"])
                result["concept_ids"] = dict(connection.execute("""
                    SELECT entry_id, concept_id FROM learning_current
                    WHERE day = ? AND source_id = ? AND entry_id IN (SELECT value FROM json_each(?))
                """, (archive["day"], archive["source_id"], _json([e["id"] for e in archive["entries"]]))))
            return result
        if json.loads(saved["issues_json"]):
            raise StoreError(422, "import_issues", "请修正归档中的冲突后重新预览。")
        archive = json.loads(saved["archive_json"])
        previous = json.loads(saved["base_json"])
        base, changes, matches, items, issues = _inspect(connection, archive)
        if issues or any(base[e["id"]] != previous[e["id"]] for e, _, _ in changes):
            raise StoreError(409, "stale_preview", "预览后学习记录或概念已有变化，请重新预览。")

        concept_ids = {item["id"]: matches.get(item["id"]) or item["matched_concept_id"] for item in items}
        result = {"added": 0, "skipped": len(items) - len(changes), "revised": 0, "concept_ids": concept_ids}
        for entry, fingerprint, prior in changes:
            concept_id = matches[entry["id"]]
            connection.execute("""
                INSERT INTO learning_concepts(id, module, concept) VALUES (?, ?, ?)
                ON CONFLICT(id) DO NOTHING
            """, (concept_id, entry["module"], entry["concept"]))
            if prior and (prior["concept"] != entry["concept"] or prior["module"] != entry["module"]):
                connection.execute(
                    "UPDATE learning_concepts SET module = ?, concept = ? WHERE id = ?",
                    (entry["module"], entry["concept"], concept_id),
                )
            revision = base[entry["id"]]["revision"] + 1
            connection.execute("""
                INSERT INTO learning_records
                    (day, source_id, entry_id, revision, source, concept_id, entry_json, fingerprint)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (archive["day"], archive["source_id"], entry["id"], revision,
                  archive["source"], concept_id, _json(entry), fingerprint))
            if entry["unresolved"] and (not prior or prior["unresolved"] != entry["unresolved"]):
                connection.execute("UPDATE learning_concepts SET resolved = 0 WHERE id = ?", (concept_id,))
            result["added" if revision == 1 else "revised"] += 1
        if changes:
            _refresh_names(connection, set(matches.values()))
            if archive["day"] <= date.today().isoformat():
                _mark_exposed_practices(connection, changes)
        connection.execute(
            "UPDATE learning_imports SET result_json = ? WHERE id = ?", (_json(result), import_id)
        )
        return result
