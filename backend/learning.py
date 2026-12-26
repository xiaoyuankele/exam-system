"""Learning evidence, recommendations and single-question practice."""

import json
from collections import defaultdict
from datetime import date

from .bank_store import insert_practice
from .exam_store import StoreError, _outcome, exam_transaction
from .learning_import import _key


def _suggest(concept):
    if not concept["resolved"] and any(record["unresolved"] for record in concept["records"]):
        return "clarify", "还有未解决的疑问，先回看原问题和讲解。"
    latest = concept["practices"][0] if concept["practices"] else None
    if latest:
        if latest["attempt_id"] is None:
            return "continue", "上次练习尚未交卷，可以接着做。"
        if latest["mode"] == "unknown" and latest["outcome"] != "unanswered":
            return "verify", "已经交卷，请确认这次是独立作答、看过提示还是猜答。"
        if latest["mode"] == "independent" and latest["outcome"] == "correct":
            return "done", "已独立答对一道新题。"
    if not _available_question(concept):
        return "link", "还缺一道未见过的题，请导入或关联新题。"
    if latest:
        return "retest", "上次练习尚未独立答对，请换一道新题验证。"
    return "practice", "已有未见过的关联题，可以独立练习。"


def _available_question(concept):
    return next((link["question_id"] for link in concept["links"]
                 if link["question_id"] and link["question_type"] != "written" and not link["seen"]), None)


def _practices(connection, concepts, first_seen_day, contacts):
    # Each learning task owns one pinned question. Ordinary bank attempts count
    # towards prior exposure but do not acquire a concept or an editable mode.
    rows = connection.execute("""
        SELECT p.concept_id, p.task_id, p.question_id, p.mode, q.question_key, b.paper, b.qid,
               a.id AS attempt_id, a.answers_json, a.grading_snapshot_json,
               strftime('%Y-%m-%dT%H:%M:%fZ', a.submitted_at) AS submitted_at,
               date(a.submitted_at, 'localtime') AS submitted_day, e.exposure AS course_exposure
        FROM learning_practices p JOIN question_versions q ON q.id = p.question_id
        JOIN bank_versions b ON b.question_id = p.question_id
        LEFT JOIN attempts a ON a.task_id = p.task_id
        LEFT JOIN course_attempts e ON e.attempt_id=a.id AND e.question_id=p.question_id
        ORDER BY p.rowid DESC
    """)
    pending = set()
    for row in rows:
        mode = row["mode"]
        outcome = None
        if row["attempt_id"] is None:
            pending.add(row["question_key"])
        else:
            question, = json.loads(row["grading_snapshot_json"])["questions"]
            outcome = _outcome(question, json.loads(row["answers_json"]))
            # A later review of the same question cannot invalidate a first answer.
            seen_day = first_seen_day.get((row["paper"], row["qid"]))
            first = contacts.get(row["question_key"])
            if (row["course_exposure"] in ("known", "taught") or (first and first["task_id"] != row["task_id"])
                    or (seen_day and seen_day < row["submitted_day"])):
                mode = "repeat"
            elif first and first["assisted"] and mode not in ("unknown", "repeat"):
                mode = "assisted"
            elif first and first["exposed_elsewhere"]:
                mode = "repeat"
        concept = concepts[row["concept_id"]]
        concept["practices"].append({
            "task_id": row["task_id"], "question_id": row["question_id"],
            "attempt_id": row["attempt_id"], "submitted_at": row["submitted_at"],
            "outcome": outcome, "mode": mode,
        })
    return pending


def _concepts(connection):
    concepts = {}
    for row in connection.execute("SELECT * FROM learning_concepts WHERE id IN (SELECT id FROM visible_concepts) ORDER BY rowid"):
        concepts[row["id"]] = {
            **dict(row), "resolved": bool(row["resolved"]),
            "records": [], "links": [], "aliases": [], "practices": [],
        }
    if not concepts:
        return {}
    for row in connection.execute("SELECT concept_id, name FROM learning_names WHERE concept_id IN (SELECT id FROM visible_concepts) ORDER BY rowid"):
        concept = concepts[row["concept_id"]]
        if row["name"] != concept["concept"]:
            concept["aliases"].append(row["name"])

    refs = defaultdict(dict)
    first_seen_day = {(paper, qid): day for paper, qid, day in connection.execute("SELECT * FROM all_seen_examples")}
    # Explicit selections first, then source references, then exact topic matches.
    for row in connection.execute("SELECT * FROM learning_links ORDER BY rowid"):
        refs[row["concept_id"]][(row["paper"], row["qid"])] = None
    rows = connection.execute("""
        SELECT l.*, CASE
            WHEN l.source_id LIKE 'material-%' THEN NOT EXISTS (
                SELECT 1 FROM visible_materials m WHERE m.id=substr(l.source_id,10))
            WHEN l.source_id LIKE 'capture:%' THEN NOT EXISTS (
                SELECT 1 FROM visible_captures c WHERE c.id=substr(l.source_id,9))
            ELSE 0 END AS source_missing
        FROM visible_records l ORDER BY day DESC, sequence DESC
    """)
    for row in rows:
        entry = json.loads(row["entry_json"])
        concepts[row["concept_id"]]["records"].append({
            **entry, "day": row["day"], "source_id": row["source_id"],
            "source": row["source"], "revision": row["revision"], "source_missing": bool(row["source_missing"]),
        })
        for ref in entry["question_refs"]:
            key = (ref["paper"], ref["qid"])
            refs[row["concept_id"]][key] = None
    names = defaultdict(set)
    for concept_id, concept in concepts.items():
        for name in [concept["concept"], *concept["aliases"]]:
            names[_key(concept["module"]), _key(name)].add(concept_id)
    rows = connection.execute("""
        SELECT b.paper, b.qid, c.module, c.topic FROM bank_current b
        JOIN question_versions q ON b.question_id = q.id
        JOIN question_classifications c ON c.question_key = q.question_key
        WHERE c.topic <> '未分类' AND c.module <> '未分类' AND q.question_type <> 'written'
        ORDER BY b.paper, b.number
    """)
    for row in rows:
        for concept_id in names.get((_key(row["module"]), _key(row["topic"])), ()):
            refs[concept_id][(row["paper"], row["qid"])] = None

    contacts = {row["question_key"]: row for row in connection.execute("SELECT * FROM question_contacts")}
    course_known = {r[0] for r in connection.execute("SELECT question_key FROM course_known")}
    pending = _practices(connection, concepts, first_seen_day, contacts)
    # Look up the current version now, so a missing paper can be imported later.
    keys = {key for group in refs.values() for key in group}
    questions = connection.execute("""
        SELECT b.paper, b.qid, b.question_id, b.number, q.question_key, q.question_type
        FROM bank_current b JOIN question_versions q ON b.question_id = q.id
        WHERE (b.paper, b.qid) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))
    """, (json.dumps(list(keys)),))
    bank = {(row["paper"], row["qid"]): row for row in questions}
    for concept_id, concept in concepts.items():
        for key in refs[concept_id]:
            question = bank.get(key)
            question_key = question["question_key"] if question else None
            concept["links"].append({
                "paper": key[0], "qid": key[1],
                "question_id": question["question_id"] if question else None,
                "question_type": question["question_type"] if question else None,
                "number": question["number"] if question else None,
                "seen": (key in first_seen_day or question_key in contacts
                         or question_key in pending or question_key in course_known),
            })
        action, reason = _suggest(concept)
        concept["suggestion"] = {"action": action, "reason": reason}
    return concepts


def concepts_with_bookmarks(connection):
    concepts = _concepts(connection)
    rows = connection.execute("""
        SELECT b.concept_id, b.id, b.material_id, b.position, b.note, m.title, m.kind
        FROM material_bookmarks b JOIN visible_materials m ON m.id = b.material_id
        WHERE b.concept_id IS NOT NULL ORDER BY m.updated_at DESC, b.position
    """)
    for row in rows:
        concept = concepts.get(row["concept_id"])
        if concept:
            concept.setdefault("material_bookmarks", []).append(dict(row))
    return concepts


def center(path):
    with exam_transaction(path) as (connection, _):
        concepts = concepts_with_bookmarks(connection)
        return {"today": date.today(), "concepts": list(concepts.values())}


def today_hint(path):
    today = date.today().isoformat()
    priority = ["clarify", "continue", "verify", "retest", "practice", "link"]
    with exam_transaction(path) as (connection, _):
        concepts = _concepts(connection).values()
        hidden = {row[0] for row in connection.execute("SELECT id FROM tasks WHERE hidden")}
    for action in priority:
        for concept in concepts:
            if (concept["defer_until"] or "") > today:
                continue
            if concept["suggestion"]["action"] == action:
                if action == "continue" and concept["practices"][0]["task_id"] in hidden:
                    continue
                return {"concept_id": concept["id"], "concept": concept["concept"],
                        "reason": concept["suggestion"]["reason"]}
    return None


def _require_concept(connection, concept_id):
    if not connection.execute("SELECT 1 FROM visible_concepts WHERE id = ?", (concept_id,)).fetchone():
        raise StoreError(404, "concept_not_found", "找不到该学习概念。")


def progress(path, concept_id, reflection, resolved, defer_until):
    with exam_transaction(path) as (connection, _):
        _require_concept(connection, concept_id)
        connection.execute("""
            UPDATE learning_concepts SET reflection = ?, resolved = ?, defer_until = ? WHERE id = ?
        """, (reflection, resolved, defer_until.isoformat() if defer_until else None, concept_id))


def link_questions(path, concept_id, question_ids):
    with exam_transaction(path) as (connection, _):
        _require_concept(connection, concept_id)
        rows = connection.execute("""
            SELECT q.question_id, q.paper, q.qid FROM bank_current q
            JOIN json_each(?) selected ON selected.value = q.question_id ORDER BY selected.key
        """, (json.dumps(question_ids),)).fetchall()
        if len(rows) != len(question_ids):
            raise StoreError(422, "invalid_selection", "部分题目不在当前题库，请重新选择。")
        connection.executemany("""
            INSERT INTO learning_links(concept_id, paper, qid) VALUES (?, ?, ?)
            ON CONFLICT DO NOTHING
        """, [(concept_id, row["paper"], row["qid"]) for row in rows])


def practice(path, concept_id):
    with exam_transaction(path) as (connection, _):
        concept = _concepts(connection).get(concept_id)
        if not concept:
            raise StoreError(404, "concept_not_found", "找不到该学习概念。")
        for prior in concept["practices"]:
            if prior["attempt_id"] is None:
                resume_practice(connection, prior["task_id"])
                return {"task_id": prior["task_id"]}
        question_id = _available_question(concept)
        if not question_id:
            raise StoreError(409, "no_new_question", "请先关联一道未见过的新题。")
        return {"task_id": insert_learning_practice(connection, concept_id, question_id, concept["concept"])}


def resume_practice(connection, task_id):
    # Only called on a deliberate POST after selecting an unsubmitted learning task.
    connection.execute("UPDATE tasks SET hidden = 0 WHERE id = ? AND hidden", (task_id,))


def insert_learning_practice(connection, concept_id, question_id, title):
    # Keep a durable source link only once the user actually starts this question.
    connection.execute("""
        INSERT INTO learning_links(concept_id, paper, qid)
        SELECT ?, paper, qid FROM bank_versions WHERE question_id = ?
        ON CONFLICT DO NOTHING
    """, (concept_id, question_id))
    task_id = insert_practice(connection, [question_id], title + "专项练习")
    connection.execute("""
        INSERT INTO learning_practices(task_id, question_id, concept_id) VALUES (?, ?, ?)
    """, (task_id, question_id, concept_id))
    return task_id


def set_mode(path, task_id, mode):
    from . import review

    with exam_transaction(path) as (connection, _):
        row = connection.execute("""
            SELECT a.id FROM learning_practices p LEFT JOIN attempts a ON a.task_id = p.task_id
            WHERE p.task_id = ?
        """, (task_id,)).fetchone()
        if row is None:
            raise StoreError(404, "practice_not_found", "找不到这次学习练习。")
        if row["id"] is None:
            raise StoreError(409, "practice_not_submitted", "请先交卷，再确认作答方式。")
        connection.execute("""
            UPDATE learning_practices SET mode = ? WHERE task_id = ? AND mode <> 'repeat'
        """, (mode, task_id))
        review.prepare(connection, row["id"], refresh=True)
