"""Question decisions and results across submitted attempts."""

import json
from datetime import date

from . import objective
from .bank_parser import IMAGE_MARKER
from .bank_store import UNCLASSIFIED, _json, insert_practice
from .exam_store import ATTEMPT_ORDER, StoreError, _outcome, _transaction, exam_transaction, record_contact, written_text


def _decision(row):
    return {**json.loads(row["payload"]), "question_id": row["question_id"], "version": row["version"]}


def decisions(path, task_id):
    with _transaction(path) as connection:
        if not connection.execute("SELECT 1 FROM tasks WHERE id = ?", (task_id,)).fetchone():
            raise StoreError(404, "task_not_found", "找不到该任务。")
        rows = connection.execute("""
            SELECT d.* FROM task_decisions d JOIN task_questions tq USING(task_id, question_id)
            WHERE d.task_id = ? ORDER BY tq.position
        """, (task_id,))
        return {"decisions": [_decision(row) for row in rows]}


def _validate_options(options, kind, body):
    if kind == "written":
        if body["choices"] or body["excluded"] or body["uncertain"]:
            raise StoreError(422, "invalid_marks", "主观题请直接保存正文，无需选项记录。")
        body["selected"] = written_text(body["selected"])
        return
    valid = {option["id"] for option in options}
    excluded = set(body["excluded"])
    uncertain = set(body["uncertain"])
    if not (excluded | uncertain) <= valid:
        raise StoreError(422, "invalid_option", "决策中包含不属于这道题的选项。")
    if body["selected"] == "" and kind in objective.COMBINATIONS:
        body["selected"] = None
    try:
        if body["selected"] is not None:
            body["selected"] = objective.normalize(kind, body["selected"], valid)
        body["choices"] = [
            "" if value == "" and kind in objective.COMBINATIONS else objective.normalize(kind, value, valid)
            for value in body["choices"]
        ]
    except ValueError as exc:
        raise StoreError(422, "invalid_option", str(exc)) from exc
    selected = set(body["selected"] or "") if kind in objective.COMBINATIONS else {body["selected"]}
    if (excluded & uncertain or selected & excluded or len(excluded) != len(body["excluded"])
            or len(uncertain) != len(body["uncertain"])):
        raise StoreError(422, "invalid_marks", "选项标记有重复或冲突，请检查排除、待定和当前选择。")


def save_decision(path, task_id, question_id, body):
    expected = body.pop("version", None)
    with exam_transaction(path) as (connection, _):
        row = connection.execute("""
            SELECT a.id AS attempt_id, q.options_json, q.question_type, d.payload, d.version
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id
            LEFT JOIN task_questions tq ON tq.task_id = t.id AND tq.question_id = ?
            LEFT JOIN question_versions q ON q.id = tq.question_id
            LEFT JOIN task_decisions d ON d.task_id = t.id AND d.question_id = tq.question_id
            WHERE t.id = ?
        """, (question_id, task_id)).fetchone()
        if row is None:
            raise StoreError(404, "task_not_found", "找不到该任务。")
        if row["attempt_id"] is not None:
            raise StoreError(409, "decisions_locked", "任务已交卷，作答思路已定稿。")
        if row["options_json"] is None:
            raise StoreError(422, "invalid_question", "这道题不属于该任务。")
        _validate_options(json.loads(row["options_json"]), row["question_type"], body)
        version = row["version"] or 0
        payload = _json(body)
        if row["payload"] == payload:
            return {**body, "question_id": question_id, "version": version}
        if expected is not None and expected != version:
            raise StoreError(409, "stale_decision", "其他页面已更新这道题，请重新读取后再保存。")
        if row["payload"]:
            old = json.loads(row["payload"])
            # Older callers may omit the version. Elapsed time and choice history only grow.
            if ((old["seconds"] is not None and (body["seconds"] is None or body["seconds"] < old["seconds"]))
                    or body["choices"][:len(old["choices"])] != old["choices"]):
                raise StoreError(409, "stale_decision", "保存的用时或选择记录已更新，请重新读取。")
        connection.execute("""
            INSERT INTO task_decisions(task_id, question_id, payload, version, hint_used) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(task_id, question_id) DO UPDATE SET payload=excluded.payload, version=excluded.version,
                hint_used = max(task_decisions.hint_used, excluded.hint_used)
        """, (task_id, question_id, payload, version + 1, body["confidence"] == "assisted"))
        if (body["selected"] is not None or body["choices"] or body["excluded"] or body["uncertain"]
                or body["note"].strip() or body["confidence"] != "unknown"):
            record_contact(connection, task_id, question_id, assisted=body["confidence"] == "assisted")
        return {**body, "question_id": question_id, "version": version + 1}


def _mode(row, decision, contact):
    repeated = contact["task_id"] != row["task_id"] if contact else row["repeated"]
    if (repeated or row["seen"] or row["learning_mode"] == "repeat"
            or row["course_exposure"] in ("taught", "known")):
        return "repeat"
    if contact and contact["assisted"] and row["learning_mode"] != "unknown":
        return "assisted"
    if contact and contact.get("exposed_elsewhere"):
        return "repeat"
    if row["learning_mode"] is not None:
        return row["learning_mode"]
    mode = decision["confidence"] if decision else "unknown"
    if mode == "independent" and row["course_exposure"] == "unknown":
        return "unknown"
    return mode


def evidence(connection, attempt_ids):
    """Batch-load the same per-question evidence for history and filtered reports."""
    if not attempt_ids or not connection.execute("SELECT 1 FROM schema_migrations WHERE version = 7").fetchone():
        return {}
    contacts = {}
    if connection.execute("SELECT 1 FROM schema_migrations WHERE version = 13").fetchone():
        contacts = {row["question_key"]: dict(row) for row in connection.execute("SELECT * FROM question_contacts")}
    hint_column = "d.hint_used" if connection.execute(
        "SELECT 1 FROM schema_migrations WHERE version = 15"
    ).fetchone() else "0"
    # Old snapshots may be inspected before their schema upgrade.
    examples = "SELECT * FROM all_seen_examples" if connection.execute(
        "SELECT 1 FROM schema_migrations WHERE version=28"
    ).fetchone() else """
        SELECT ref.value ->> 'paper' AS paper, ref.value ->> 'qid' AS qid, MIN(l.day) AS first_day
        FROM learning_current l, json_each(l.entry_json, '$.question_refs') ref
        WHERE ref.value ->> 'seen' = 1 GROUP BY paper, qid
    """
    course = "SELECT * FROM course_attempts" if connection.execute(
        "SELECT 1 FROM schema_migrations WHERE version=30"
    ).fetchone() else "SELECT NULL AS attempt_id,NULL AS question_id,NULL AS exposure WHERE 0"
    rows = connection.execute(f"""
        WITH ranked AS ({ATTEMPT_ORDER}), prior_examples AS ({examples}), course AS ({course})
        SELECT a.id AS attempt_id, a.task_id, r.question_id, r.question_key, b.number, c.module, c.category, c.topic,
               d.payload, d.version, {hint_column} AS hint_used, p.mode AS learning_mode, r.n > 1 AS repeated,
               course.exposure AS course_exposure,
               e.attempt_id IS NOT NULL OR x.first_day < date(a.submitted_at,'localtime') AS seen
        FROM ranked r JOIN attempts a ON a.id = r.id
        LEFT JOIN bank_versions b ON b.question_id = r.question_id
        LEFT JOIN question_classifications c ON c.question_key = r.question_key
        LEFT JOIN task_decisions d ON d.task_id = a.task_id AND d.question_id = r.question_id
        LEFT JOIN learning_practices p ON p.task_id = a.task_id AND p.question_id = r.question_id
        LEFT JOIN attempt_exposures e ON e.attempt_id = a.id AND e.question_id = r.question_id
        LEFT JOIN prior_examples x ON x.paper = b.paper AND x.qid = b.qid
        LEFT JOIN course ON course.attempt_id=a.id AND course.question_id=r.question_id
        WHERE a.id IN (SELECT value FROM json_each(?))
    """, (_json(attempt_ids),))
    facts = {}
    for row in rows:
        decision = _decision(row) if row["payload"] else None
        contact = contacts.get(row["question_key"])
        facts[row["attempt_id"], row["question_id"]] = {
            "course_exposure": row["course_exposure"],
            "number": row["number"], "decision": decision, "mode": _mode(row, decision, contact),
            "hint_used": bool(row["hint_used"] or row["learning_mode"] == "assisted"
                              or (contact and contact["task_id"] == row["task_id"] and contact["assisted"])),
            "module": row["module"] or UNCLASSIFIED, "category": row["category"] or UNCLASSIFIED,
            "topic": row["topic"] or UNCLASSIFIED,
        }
    return facts


def result_fields(fact):
    return {key: fact.get(key, "unknown" if key == "mode" else UNCLASSIFIED)
            for key in ("module", "category", "topic", "mode")}


def report(path, start, end):
    if start and end and start > end:
        raise StoreError(422, "invalid_date_range", "开始日期应早于或等于结束日期。")
    with exam_transaction(path) as (connection, _):
        return {"today": date.today(), "rows": report_rows(connection, start, end)}


def report_rows(connection, start=None, end=None, *, task_id=None):
    attempts = connection.execute("""
        SELECT a.id, a.task_id, t.title, t.kind, date(a.submitted_at, 'localtime') AS day,
               a.grading_snapshot_json, a.answers_json
        FROM attempts a JOIN tasks t ON t.id = a.task_id
        WHERE date(a.submitted_at, 'localtime') BETWEEN ? AND ?
          AND (? IS NULL OR a.task_id=?)
        ORDER BY julianday(a.submitted_at) DESC, a.rowid DESC
    """, ((start or date.min).isoformat(), (end or date.max).isoformat(), task_id, task_id)).fetchall()
    facts = evidence(connection, [a["id"] for a in attempts])
    rows = []
    for attempt in attempts:
        answers = json.loads(attempt["answers_json"])
        questions = json.loads(attempt["grading_snapshot_json"])["questions"]
        for position, question in enumerate(questions, 1):
            qid = question["id"]
            fact = facts[attempt["id"], qid]
            decision = fact["decision"]
            kind = question.get("question_type", "single")
            written = kind == "written"
            choices = [] if written else objective.history(kind, decision or {}, answers.get(qid))
            outcome = _outcome(question, answers)
            earned = question["points"] if outcome == "correct" else 0
            stem = IMAGE_MARKER.sub("〔题图〕", question["stem"]) or "〔题图〕"
            rows.append({
                "attempt_id": attempt["id"], "task_id": attempt["task_id"], "title": attempt["title"],
                "day": attempt["day"], "question_id": qid, "question_key": question["question_key"],
                "number": fact["number"], "position": position, "stem": " ".join(stem.split())[:120],
                **result_fields(fact), "outcome": outcome, "points": None if written else question["points"],
                "earned": None if written else earned,
                "seconds": decision["seconds"] if decision else None, "changed": objective.changed(kind, choices),
                "question_type": kind,
                "hint_used": fact["hint_used"],
                "course_exposure": fact["course_exposure"],
                "kind": attempt["kind"],
            })
    return rows


def retry(path, attempt_id, question_ids):
    with _transaction(path, write=True) as connection:
        row = connection.execute("""
            SELECT a.grading_snapshot_json, t.title FROM attempts a JOIN tasks t ON t.id = a.task_id
            WHERE a.id = ?
        """, (attempt_id,)).fetchone()
        if not row:
            raise StoreError(404, "attempt_not_found", "找不到该作答记录。")
        questions = json.loads(row["grading_snapshot_json"])["questions"]
        points = {q["id"]: q["points"] for q in questions}
        if len(set(question_ids)) != len(question_ids) or not set(question_ids) <= points.keys():
            raise StoreError(422, "invalid_selection", "请从该次作答中选择题目，每题只能出现一次。")
        task_id = insert_practice(connection, question_ids, row["title"] + " · 重练", points)
        connection.execute("INSERT INTO task_retries(task_id, attempt_id) VALUES (?, ?)", (task_id, attempt_id))
        return {"task_id": task_id}
