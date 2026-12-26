"""SQLite storage for the local practice app. Each operation owns its connection."""

import json
import sqlite3
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from .demo import demo_explanation, demo_task
from . import objective


BACKEND_DIR = Path(__file__).resolve().parent

# Rank the complete history before applying any report date filter.
ATTEMPT_ORDER = """
    SELECT a.id, tq.question_id, q.question_key,
           row_number() OVER (
               PARTITION BY q.question_key ORDER BY julianday(a.submitted_at), a.rowid
           ) AS n
    FROM attempts a JOIN task_questions tq ON tq.task_id = a.task_id
    JOIN question_versions q ON q.id = tq.question_id
"""


class StoreError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def utc_now():
    now = datetime.now(timezone.utc)
    return now.replace(microsecond=now.microsecond // 1000 * 1000)


@contextmanager
def _transaction(path, *, write=False, migrate=False):
    connection = sqlite3.connect(path, timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    try:
        # SQLite table rebuilds require FK enforcement off before BEGIN. Check all
        # references after the migration, while a failure can still roll it back.
        connection.execute("PRAGMA foreign_keys = OFF" if migrate else "PRAGMA foreign_keys = ON")
        with connection:
            # Reserve the writer before reading the current submission.
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection
            if migrate and connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise sqlite3.IntegrityError("Migration left a broken foreign key")
    finally:
        connection.close()


def _migrate(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)
    applied = {row["version"] for row in connection.execute("SELECT version FROM schema_migrations")}
    for migration in sorted((BACKEND_DIR / "migrations").glob("[0-9]*_*.sql")):
        version = int(migration.name.split("_", 1)[0])
        if version in applied:
            continue
        # executescript() would commit the transaction before executing the migration.
        statement = ""
        for line in migration.read_text(encoding="utf-8").splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                connection.execute(statement)
                statement = ""
        if statement.strip():
            raise ValueError(f"Unfinished SQL statement in {migration.name}")
        connection.execute("INSERT INTO schema_migrations(version) VALUES (?)", (version,))


def _seed_today(connection):
    day = date.today().isoformat()
    if connection.execute("SELECT 1 FROM tasks WHERE scheduled_date = ?", (day,)).fetchone():
        return
    fixtures = BACKEND_DIR / "fixtures"
    demo = demo_task()
    task_id = f"demo-{day}"
    connection.execute(
        "INSERT INTO tasks(id, scheduled_date, title) VALUES (?, ?, ?)",
        (task_id, day, demo["title"]),
    )
    for position, question in enumerate(demo["questions"]):
        connection.execute("""
            INSERT INTO question_versions
                (id, question_key, version, source, stem, options_json, correct_option_id)
            VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
        """, (question["id"], question["question_key"], question["version"], question["source"],
              question["stem"], json.dumps(question["options"], ensure_ascii=False),
              question["correct_option_id"]))
        connection.execute("""
            INSERT INTO task_questions(task_id, question_id, position, points) VALUES (?, ?, ?, ?)
        """, (task_id, question["id"], position, question["points"]))
        for index, item in enumerate(question["images"]):
            connection.execute("""
                INSERT INTO question_images(id, question_id, position, alt, media_type, image_bytes)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
            """, (item["id"], question["id"], index, item["alt"], item["media_type"],
                  (fixtures / item["file"]).read_bytes()))


def initialize(path, seed=True):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with _transaction(path, write=True, migrate=True) as connection:
        _migrate(connection)
        if seed:
            _seed_today(connection)
        _settle_due(connection, utc_now())


def _settle_due(connection, now):
    expired = connection.execute("""
        SELECT t.id, t.deadline FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id
        WHERE t.kind = 'mock' AND a.id IS NULL AND julianday(t.deadline) <= julianday(?)
        ORDER BY t.deadline, t.rowid
    """, (now.isoformat(),)).fetchall()
    for task in expired:
        answers = dict(connection.execute("""
            SELECT question_id, payload ->> 'selected' FROM task_decisions
            WHERE task_id = ? AND payload ->> 'selected' IS NOT NULL
        """, (task["id"],)))
        _finalize(connection, task["id"], answers, task["deadline"])
    return bool(expired)


@contextmanager
def exam_transaction(path):
    """Read the clock after acquiring SQLite's writer lock, before accepting input."""
    with _transaction(path, write=True) as connection:
        now = utc_now()
        migrated = connection.execute("SELECT 1 FROM schema_migrations WHERE version = 8").fetchone()
        if migrated and _settle_due(connection, now):
            # A rejected late edit must not roll back a completed auto-submission.
            connection.execute("SAVEPOINT after_deadline")
            try:
                yield connection, now
            except StoreError:
                connection.execute("ROLLBACK TO after_deadline")
                connection.commit()
                raise
        else:
            yield connection, now


def _task_questions(connection, task_id):
    rows = connection.execute("""
        SELECT q.*, tq.points
        FROM task_questions AS tq
        JOIN question_versions AS q ON q.id = tq.question_id
        WHERE tq.task_id = ? ORDER BY tq.position
    """, (task_id,))
    questions = []
    for row in rows:
        question = dict(row)
        question.setdefault("question_type", "single")
        question["options"] = json.loads(question.pop("options_json"))
        if explanation := demo_explanation(question):
            question["explanation"] = explanation
        questions.append(question)
    return questions


def _image_links(images, base_url):
    return [{**image, "url": f"{base_url}/{quote(image['id'], safe='')}"} for image in images]


def question_with_image_urls(question, base_url):
    result = {**question, "images": _image_links(question["images"], base_url)}
    result["options"] = [
        {**option, "images": _image_links(option["images"], base_url)} if "images" in option else option
        for option in question["options"]
    ]
    if material := question.get("material"):
        result["material"] = {**material, "images": _image_links(material["images"], base_url)}
    if "explanation_images" in question:
        result["explanation_images"] = _image_links(question["explanation_images"], base_url)
    return result


def _task_response(connection, task, now=None):
    questions = {}
    rows = connection.execute("""
        SELECT q.*, b.number, b.images_json, m.document_json
        FROM task_questions tq JOIN question_versions q ON q.id = tq.question_id
        LEFT JOIN bank_versions b ON b.question_id = q.id
        LEFT JOIN bank_materials m ON m.version_id = b.material_version_id
        WHERE tq.task_id = ? ORDER BY tq.position
    """, (task["id"],))
    for row in rows:
        question = {
            "id": row["id"], "stem": row["stem"], "options": json.loads(row["options_json"]),
            "question_type": row["question_type"] if "question_type" in row.keys() else "single",
            "images": json.loads(row["images_json"]) if row["images_json"] else [],
        }
        if question["question_type"] == "written":
            question.update(word_limit=row["word_limit"], self_max_score=row["self_max_score"])
        if row["number"] is not None:
            question["number"] = row["number"]
        if row["document_json"] is not None:
            question["material"] = json.loads(row["document_json"])
        questions[row["id"]] = question
    images = connection.execute("""
        SELECT i.id, i.question_id, i.alt
        FROM task_questions tq JOIN question_images i ON i.question_id = tq.question_id
        WHERE tq.task_id = ? ORDER BY tq.position, i.position
    """, (task["id"],))
    for image in images:
        questions[image["question_id"]]["images"].append({"id": image["id"], "alt": image["alt"]})
    data = dict(task)
    # A bank paper can have the same title. Pre-030 snapshots have no course sets.
    if (connection.execute("SELECT 1 FROM schema_migrations WHERE version=30").fetchone()
            and connection.execute("SELECT 1 FROM course_sets WHERE task_id=?", (task["id"],)).fetchone()):
        data["is_course_practice"] = True
    if data.get("started_at") and now is not None:
        data["server_now"] = now.isoformat()
    return {"task": {**data, "questions": [
        question_with_image_urls(question, f"/api/questions/{quote(qid, safe='')}/images")
        for qid, question in questions.items()
    ]}}


def today(path):
    with _transaction(path) as connection:
        task = connection.execute("""
            SELECT t.*, a.id AS attempt_id
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id
            WHERE t.scheduled_date = ?
        """, (date.today().isoformat(),)).fetchone()
        return {"task": None} if task is None else _task_response(connection, task)


def task_by_id(path, task_id):
    with exam_transaction(path) as (connection, now):
        task = connection.execute("""
            SELECT t.*, a.id AS attempt_id
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id WHERE t.id = ?
        """, (task_id,)).fetchone()
        if task is None:
            raise StoreError(404, "task_not_found", "找不到该任务。")
        return _task_response(connection, task, now)


def set_visibility(path, task_id, hidden):
    with exam_transaction(path) as (connection, _):
        task = connection.execute("""
            SELECT t.kind, t.scheduled_date, a.id AS attempt_id
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id WHERE t.id = ?
        """, (task_id,)).fetchone()
        if not task:
            raise StoreError(404, "task_not_found", "找不到该任务。")
        if task["attempt_id"] or task["kind"] == "mock" or task["scheduled_date"] is not None:
            raise StoreError(409, "visibility_locked", "仅未交卷的自选练习和纸卷可以收起或恢复。")
        connection.execute("UPDATE tasks SET hidden = ? WHERE id = ?", (hidden, task_id))


def open_tasks(path, include_hidden=False):
    with exam_transaction(path) as (connection, _):
        rows = connection.execute("""
            WITH handwritten AS (
                SELECT DISTINCT p.task_id, r.value ->> 'question_id' AS question_id
                FROM paper_pages p, json_each(p.regions_json) r
            )
            SELECT t.id, t.title, t.kind, t.started_at, t.deadline, t.hidden, count(*) AS total,
                   sum(d.payload ->> 'selected' IS NOT NULL OR
                       (q.question_type = 'written' AND h.question_id IS NOT NULL)) AS answered
            FROM tasks t JOIN task_questions tq ON tq.task_id = t.id
            JOIN question_versions q ON q.id = tq.question_id
            LEFT JOIN handwritten h ON h.task_id = t.id AND h.question_id = tq.question_id
            LEFT JOIN task_decisions d ON d.task_id = t.id AND d.question_id = tq.question_id
            LEFT JOIN attempts a ON a.task_id = t.id
            WHERE a.id IS NULL AND t.scheduled_date IS NULL AND (? OR NOT t.hidden)
            GROUP BY t.id ORDER BY t.started_at DESC, t.rowid DESC
        """, (include_hidden,))
        return {"tasks": [dict(row) for row in rows]}


def image(path, question_id, image_id):
    with _transaction(path) as connection:
        row = connection.execute("""
            SELECT image_bytes, media_type FROM question_images WHERE question_id = ? AND id = ?
            UNION ALL
            SELECT a.image_bytes, a.media_type
            FROM bank_practice_images i JOIN bank_assets a ON i.asset_id = a.id
            WHERE i.question_id = ? AND a.id = ?
        """, (question_id, image_id, question_id, image_id)).fetchone()
        if row is None:
            raise StoreError(404, "image_not_found", "这道题下没有该图片。")
        return row["image_bytes"], row["media_type"]


def written_text(value):
    if value is None:
        return None
    if len(value) > 20000:
        raise StoreError(422, "answer_too_long", "每道主观题最多保存 20000 个字符。")
    return value if value.strip() else None


def _normalize_answers(questions, answers):
    by_id = {q["id"]: q for q in questions}
    normalized = {}
    for question_id, choice in answers.items():
        question = by_id.get(question_id)
        if question is None:
            raise StoreError(422, "invalid_question", "提交中包含不属于此任务的题目。")
        kind = question.get("question_type", "single")
        if kind == "written":
            if text := written_text(choice):
                normalized[question_id] = text
            continue
        if not choice and kind in objective.COMBINATIONS:
            continue
        try:
            normalized[question_id] = objective.normalize(kind, choice, {o["id"] for o in question["options"]})
        except ValueError as exc:
            raise StoreError(422, "invalid_option", str(exc)) from exc
    return normalized


def _check_annotation_task(connection, task_id, *, editing=False):
    task = connection.execute("""
        SELECT a.id AS attempt_id FROM tasks t
        LEFT JOIN attempts a ON a.task_id = t.id WHERE t.id = ?
    """, (task_id,)).fetchone()
    if task is None:
        raise StoreError(404, "task_not_found", "找不到该任务。")
    if editing and task["attempt_id"] is not None:
        raise StoreError(409, "annotations_locked", "此任务已交卷，批注已定稿。")


def _annotations(connection, task_id):
    rows = connection.execute("""
        SELECT id, question_id, target, option_id, start_offset AS start, end_offset AS "end",
               quote, note
        FROM annotations WHERE task_id = ? ORDER BY rowid
    """, (task_id,))
    return [dict(row) for row in rows]


def list_annotations(path, task_id):
    with _transaction(path) as connection:
        _check_annotation_task(connection, task_id)
        return {"annotations": _annotations(connection, task_id)}


def _annotation_source(connection, task_id, body):
    row = connection.execute("""
        SELECT q.stem, q.options_json
        FROM task_questions tq JOIN question_versions q ON q.id = tq.question_id
        WHERE tq.task_id = ? AND tq.question_id = ?
    """, (task_id, body["question_id"])).fetchone()
    if row is None:
        raise StoreError(422, "invalid_question", "批注的题目不属于此任务。")
    if body["target"] == "stem" and body["option_id"] is None:
        return row["stem"]
    if body["target"] == "option":
        for option in json.loads(row["options_json"]):
            if option["id"] == body["option_id"]:
                return option["text"]
    raise StoreError(422, "invalid_annotation_target", "请选择该题的题干或有效选项。")


def _validate_anchor(source, start, end, quote):
    from .bank_parser import IMAGE_MARKER

    if start is None and end is None and quote == "":
        return
    encoded = source.encode("utf-16-le")
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(encoded) // 2:
        raise StoreError(422, "invalid_anchor", "批注范围超出原文或未正确指定。")
    try:
        before = encoded[:2 * start].decode("utf-16-le")
        selected = encoded[2 * start:2 * end].decode("utf-16-le")
    except UnicodeDecodeError:
        raise StoreError(422, "invalid_anchor", "批注的起止位置必须位于完整字符之间。") from None
    if selected != quote:
        raise StoreError(422, "invalid_anchor", "所选文字与该题版本中的原文不一致。")
    # Match in Python character coordinates after validating the browser's UTF-16 offsets.
    left = len(before)
    right = left + len(selected)
    for marker in IMAGE_MARKER.finditer(source):
        if marker.start() < left < marker.end() or marker.start() < right < marker.end():
            raise StoreError(422, "invalid_anchor", "批注范围不能截断图片占位符。")


def record_contact(connection, task_id, question_id, *, assisted=False):
    connection.execute("""
        INSERT INTO question_contacts(question_key, task_id, question_id, assisted)
        SELECT question_key, ?, id, ? FROM question_versions WHERE id = ?
        ON CONFLICT(question_key) DO UPDATE SET assisted = 1
        WHERE excluded.assisted = 1 AND question_contacts.task_id = excluded.task_id
    """, (task_id, assisted, question_id))
    if assisted:
        connection.execute("""
            UPDATE question_contacts SET exposed_elsewhere = 1
            WHERE question_key = (SELECT question_key FROM question_versions WHERE id = ?)
              AND task_id <> ? AND NOT EXISTS (SELECT 1 FROM attempts WHERE task_id = question_contacts.task_id)
        """, (question_id, task_id))


def put_annotation(path, task_id, annotation_id, body):
    with exam_transaction(path) as (connection, _):
        _check_annotation_task(connection, task_id, editing=True)
        source = _annotation_source(connection, task_id, body)
        _validate_anchor(source, body["start"], body["end"], body["quote"])
        # The resource ID identifies one anchor for this task. Only its note is editable.
        written = connection.execute("""
            INSERT INTO annotations
                (task_id, id, question_id, target, option_id, start_offset, end_offset, quote, note)
            VALUES (:task, :id, :question_id, :target, :option_id, :start, :end, :quote, :note)
            ON CONFLICT (task_id, id) DO UPDATE SET note = excluded.note
            WHERE annotations.question_id = excluded.question_id AND annotations.target = excluded.target
              AND annotations.option_id IS excluded.option_id AND annotations.start_offset IS excluded.start_offset
              AND annotations.end_offset IS excluded.end_offset AND annotations.quote = excluded.quote
        """, {**body, "task": task_id, "id": annotation_id})
        if written.rowcount == 0:
            raise StoreError(409, "annotation_anchor_conflict", "这条批注已关联其他原文位置。")
        record_contact(connection, task_id, body["question_id"])
        return {"id": annotation_id, **body}


def delete_annotation(path, task_id, annotation_id):
    with exam_transaction(path) as (connection, _):
        _check_annotation_task(connection, task_id, editing=True)
        connection.execute("DELETE FROM annotations WHERE task_id = ? AND id = ?", (task_id, annotation_id))


def _outcome(question, answers):
    choice = answers.get(question["id"])
    if question.get("question_type") == "written":
        return "written" if choice or question.get("paper_page_ids") else "unanswered"
    if choice is None:
        return "unanswered"
    return "correct" if choice == question["correct_option_id"] else "wrong"


def submit(path, task_id, answers, decision_versions=None):
    with exam_transaction(path) as (connection, now):
        if not connection.execute("SELECT 1 FROM tasks WHERE id = ?", (task_id,)).fetchone():
            raise StoreError(404, "task_not_found", "找不到该任务。")
        saved = connection.execute("""
            SELECT id, answers_json, grading_snapshot_json FROM attempts WHERE task_id = ?
        """, (task_id,)).fetchone()
        if saved:
            answers = _normalize_answers(json.loads(saved["grading_snapshot_json"])["questions"], answers)
            if answers == json.loads(saved["answers_json"]):
                return {"attempt_id": saved["id"]}
            raise StoreError(409, "submission_conflict", "此任务已正式交卷，无法更改答案。")

        if decision_versions is not None:
            current = dict(connection.execute("""
                SELECT question_id, version FROM task_decisions WHERE task_id = ?
            """, (task_id,)))
            if decision_versions != current:
                raise StoreError(409, "stale_decision", "其他窗口已增改答题记录，请重新核对后交卷。")
        return _finalize(connection, task_id, answers, now.isoformat())


def _finalize(connection, task_id, answers, submitted_at):
    questions = _task_questions(connection, task_id)
    answers = _normalize_answers(questions, answers)
    objective_items = [q for q in questions if q["question_type"] != "written"]
    score = sum(q["points"] for q in objective_items if _outcome(q, answers) == "correct")
    max_score = sum(q["points"] for q in objective_items)
    rule = "single_choice_exact_match_v1"
    if len(objective_items) != len(questions):
        rule = "objective_exact_match_written_self_assessment_v1"
        pages = defaultdict(list)
        for page in connection.execute("SELECT id, regions_json FROM paper_pages WHERE task_id = ? ORDER BY rowid",
                                       (task_id,)):
            for qid in {region["question_id"] for region in json.loads(page["regions_json"])}:
                pages[qid].append(page["id"])
        for q in questions:
            if q["question_type"] == "written":
                q.update(paper_page_ids=pages[q["id"]], correct_option_id=None)
    elif any(q["question_type"] != "single" for q in questions):
        rule = "objective_exact_match_v1"
    grading_snapshot = {"rule": rule, "questions": questions}
    attempt_id = str(uuid4())
    connection.execute("""
        INSERT INTO attempts(id, task_id, answers_json, grading_snapshot_json, score, max_score, submitted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (attempt_id, task_id, json.dumps(answers, sort_keys=True, ensure_ascii=False),
          json.dumps(grading_snapshot, ensure_ascii=False), score, max_score, submitted_at))
    return {"attempt_id": attempt_id}


def _attempt_results(connection, attempt_id, questions, answers, assessments):
    # The snapshot's IDs identify the exact versions used for grading, in exam order.
    ids = json.dumps([q["id"] for q in questions])
    rows = connection.execute("""
        SELECT question_id, explanation, explanation_images_json FROM bank_versions
        WHERE question_id IN (SELECT value FROM json_each(?))
    """, (ids,))
    versions = {row["question_id"]: row for row in rows}
    results = []
    for question in questions:
        qid = question["id"]
        version = versions.get(qid)
        if version is None:
            text = question.get("explanation") or demo_explanation(question)
            images = []
        else:
            text = version["explanation"]
            images = json.loads(version["explanation_images_json"])
        base_url = f"/api/attempts/{quote(attempt_id, safe='')}/questions/{quote(qid, safe='')}/images"
        results.append({
            "question_id": qid,
            "question_type": question.get("question_type", "single"),
            "correct_option_id": question["correct_option_id"],
            "word_limit": question.get("word_limit"), "self_max_score": question.get("self_max_score"),
            "reference_answer": question.get("reference_answer"),
            "has_paper_answer": bool(question.get("paper_page_ids")),
            "paper_page_ids": question.get("paper_page_ids", []),
            "self_assessment": assessments.get(qid),
            "outcome": _outcome(question, answers),
            "explanation": text,
            "explanation_images": _image_links(images, base_url),
        })
    return results


def _utc(value):
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _duration(row):
    if "kind" not in row.keys() or row["kind"] != "mock" or not row["started_at"]:
        return None
    end = min(_utc(row["submitted_at"]), _utc(row["deadline"]))
    return max(1, int((end - _utc(row["started_at"])).total_seconds()))


def _registered_mock_overlap(connection, row):
    # Half-open intervals allow adjacent exams. The original session times stay
    # authoritative even if the user later corrects the credited seconds.
    return connection.execute("""
        SELECT 1 FROM mock_time_records r
        JOIN attempts a ON a.id = r.attempt_id JOIN tasks t ON t.id = a.task_id
        WHERE a.id <> :id AND julianday(t.started_at) < julianday(:end)
          AND julianday(a.submitted_at) > julianday(:start) LIMIT 1
    """, {"id": row["id"], "start": row["started_at"], "end": row["submitted_at"]}).fetchone() is not None


def _mock_time_flags(connection, row):
    if "kind" not in row.keys() or row["kind"] != "mock":
        return {"study_time_recorded": False, "study_time_overlap": False}
    recorded = connection.execute(
        "SELECT 1 FROM mock_time_records WHERE attempt_id = ?", (row["id"],)
    ).fetchone()
    overlap = connection.execute("""
        SELECT 1 FROM timer_intervals WHERE started_ns < ? AND (ended_ns IS NULL OR ended_ns > ?) LIMIT 1
    """, (int(_utc(row["submitted_at"]).timestamp() * 10**9),
          int(_utc(row["started_at"]).timestamp() * 10**9))).fetchone()
    return {"study_time_recorded": bool(recorded),
            "study_time_overlap": bool(overlap) or _registered_mock_overlap(connection, row)}


def record_mock_time(path, attempt_id):
    with exam_transaction(path) as (connection, _):
        row = connection.execute("""
            SELECT a.id, a.submitted_at, t.kind, t.started_at, t.deadline
            FROM attempts a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?
        """, (attempt_id,)).fetchone()
        if not row:
            raise StoreError(404, "attempt_not_found", "找不到该作答记录。")
        seconds = _duration(row)
        if seconds is None:
            raise StoreError(409, "not_mock", "只有限时模考可以登记模考用时。")
        if connection.execute("SELECT 1 FROM mock_time_records WHERE attempt_id = ?", (attempt_id,)).fetchone():
            return
        if _registered_mock_overlap(connection, row):
            raise StoreError(409, "mock_time_overlap", "该时段与已登记的模考用时重叠，请在备考时间中核对。")
        entry_id = str(uuid4())
        day = _utc(row["started_at"]).astimezone().date().isoformat()
        connection.execute("""
            INSERT INTO study_entries(id, day, activity, source, seconds) VALUES (?, ?, 'mock', 'timer', ?)
        """, (entry_id, day, seconds))
        connection.execute("INSERT INTO mock_time_records VALUES (?, ?)", (attempt_id, entry_id))


def _score_fields(row, questions, answers, assessed):
    written = [q for q in questions if q.get("question_type") == "written"]
    completed = {q["id"] for q in written if _outcome(q, answers) == "written"}
    only_written = bool(written) and len(written) == len(questions)
    return {
        "score": None if only_written else row["score"], "max_score": None if only_written else row["max_score"],
        "written_total": len(written), "written_count": len(completed), "written_pending": len(completed - assessed),
    }


def attempt(path, attempt_id):
    from . import review
    from .performance import evidence, result_fields
    from .written import assessments_for

    with exam_transaction(path) as (connection, _):
        row = connection.execute("""
            SELECT a.*, t.* FROM attempts a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?
        """, (attempt_id,)).fetchone()
        if row is None:
            raise StoreError(404, "attempt_not_found", "找不到该作答记录。")
        answers = json.loads(row["answers_json"])
        questions = json.loads(row["grading_snapshot_json"])["questions"]
        facts = evidence(connection, [attempt_id])
        assessments = assessments_for(connection, attempt_id) if any(
            q.get("question_type") == "written" for q in questions
        ) else {}
        results = _attempt_results(connection, row["id"], questions, answers, assessments)
        decisions = []
        for result in results:
            fact = facts.get((attempt_id, result["question_id"]), {})
            result.update(result_fields(fact))
            if fact.get("decision"):
                decisions.append(fact["decision"])
        return {
            "id": row["id"],
            "task_id": row["task_id"],
            "kind": row["kind"] if "kind" in row.keys() else "practice",
            "duration_seconds": _duration(row),
            **_mock_time_flags(connection, row),
            "answers": answers,
            "results": results,
            "decisions": decisions,
            "annotations": _annotations(connection, row["task_id"]),
            **_score_fields(row, questions, answers, assessments.keys()),
            **review.state(connection, attempt_id, facts, has_objective=row["max_score"] > 0),
        }


def list_attempts(path):
    with exam_transaction(path) as (connection, _):
        assessed = defaultdict(set)
        for aid, qid in connection.execute("SELECT attempt_id, question_id FROM written_assessments"):
            assessed[aid].add(qid)
        rows = connection.execute("""
            SELECT a.id, a.task_id, t.title, t.kind, t.started_at, t.deadline, a.score, a.max_score,
                   strftime('%Y-%m-%dT%H:%M:%fZ', a.submitted_at) AS submitted_at,
                   a.answers_json, a.grading_snapshot_json
            FROM attempts a JOIN tasks t ON t.id = a.task_id
            ORDER BY julianday(a.submitted_at) DESC, a.rowid DESC
        """)
        attempts = []
        for row in rows:
            summary = dict(row)
            summary["duration_seconds"] = _duration(row)
            del summary["started_at"], summary["deadline"]
            answers = json.loads(summary.pop("answers_json"))
            questions = json.loads(summary.pop("grading_snapshot_json"))["questions"]
            counts = Counter(_outcome(q, answers) for q in questions if q.get("question_type") != "written")
            attempts.append({
                **summary,
                **_score_fields(row, questions, answers, assessed[row["id"]]),
                "correct_count": counts["correct"],
                "wrong_count": counts["wrong"],
                "unanswered_count": counts["unanswered"],
            })
        return {"attempts": attempts}


def explanation_image(path, attempt_id, question_id, image_id):
    with _transaction(path) as connection:
        row = connection.execute("""
            SELECT asset.image_bytes, asset.media_type
            FROM attempts a, bank_versions b, bank_assets asset
            WHERE a.id = ? AND b.question_id = ? AND asset.id = ?
              AND EXISTS (
                  SELECT 1 FROM json_each(a.grading_snapshot_json, '$.questions') question
                  WHERE json_extract(question.value, '$.id') = b.question_id
              )
              AND EXISTS (
                  SELECT 1 FROM json_each(b.explanation_images_json) image
                  WHERE json_extract(image.value, '$.id') = asset.id
              )
        """, (attempt_id, question_id, image_id)).fetchone()
        if row is None:
            raise StoreError(404, "image_not_found", "本次作答的这道题没有该解析图片。")
        return row["image_bytes"], row["media_type"]
