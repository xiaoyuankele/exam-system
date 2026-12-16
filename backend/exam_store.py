"""SQLite storage for the local practice app. Each operation owns its connection."""

import json
import sqlite3
from collections import Counter
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from .demo import demo_explanation, demo_task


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


def _task_questions(connection, task_id):
    rows = connection.execute("""
        SELECT q.id, q.question_key, q.version, q.source, q.stem, q.options_json,
               q.correct_option_id, tq.points
        FROM task_questions AS tq
        JOIN question_versions AS q ON q.id = tq.question_id
        WHERE tq.task_id = ? ORDER BY tq.position
    """, (task_id,))
    questions = []
    for row in rows:
        question = dict(row)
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


def _task_response(connection, task):
    questions = {}
    rows = connection.execute("""
        SELECT q.id, q.stem, q.options_json, b.number, b.images_json, m.document_json
        FROM task_questions tq JOIN question_versions q ON q.id = tq.question_id
        LEFT JOIN bank_versions b ON b.question_id = q.id
        LEFT JOIN bank_materials m ON m.version_id = b.material_version_id
        WHERE tq.task_id = ? ORDER BY tq.position
    """, (task["id"],))
    for row in rows:
        question = {
            "id": row["id"], "stem": row["stem"], "options": json.loads(row["options_json"]),
            "images": json.loads(row["images_json"]) if row["images_json"] else [],
        }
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
    return {"task": {**dict(task), "questions": [
        question_with_image_urls(question, f"/api/questions/{quote(qid, safe='')}/images")
        for qid, question in questions.items()
    ]}}


def today(path):
    with _transaction(path) as connection:
        task = connection.execute("""
            SELECT t.id, t.title, a.id AS attempt_id
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id
            WHERE t.scheduled_date = ?
        """, (date.today().isoformat(),)).fetchone()
        return {"task": None} if task is None else _task_response(connection, task)


def task_by_id(path, task_id):
    with _transaction(path) as connection:
        task = connection.execute("""
            SELECT t.id, t.title, a.id AS attempt_id
            FROM tasks t LEFT JOIN attempts a ON a.task_id = t.id WHERE t.id = ?
        """, (task_id,)).fetchone()
        if task is None:
            raise StoreError(404, "task_not_found", "找不到该任务。")
        return _task_response(connection, task)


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


def _validate_answers(questions, answers):
    options_by_question = {q["id"]: {item["id"] for item in q["options"]} for q in questions}
    for question_id, choice in answers.items():
        if question_id not in options_by_question:
            raise StoreError(422, "invalid_question", "提交中包含不属于此任务的题目。")
        if choice not in options_by_question[question_id]:
            raise StoreError(422, "invalid_option", "提交的选项不属于对应题目。")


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


def put_annotation(path, task_id, annotation_id, body):
    with _transaction(path, write=True) as connection:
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
        return {"id": annotation_id, **body}


def delete_annotation(path, task_id, annotation_id):
    with _transaction(path, write=True) as connection:
        _check_annotation_task(connection, task_id, editing=True)
        connection.execute("DELETE FROM annotations WHERE task_id = ? AND id = ?", (task_id, annotation_id))


def _outcome(question, answers):
    choice = answers.get(question["id"])
    if choice is None:
        return "unanswered"
    return "correct" if choice == question["correct_option_id"] else "wrong"


def submit(path, task_id, answers):
    with _transaction(path, write=True) as connection:
        if not connection.execute("SELECT 1 FROM tasks WHERE id = ?", (task_id,)).fetchone():
            raise StoreError(404, "task_not_found", "找不到该任务。")
        saved = connection.execute("""
            SELECT id, answers_json, grading_snapshot_json FROM attempts WHERE task_id = ?
        """, (task_id,)).fetchone()
        if saved:
            if answers == json.loads(saved["answers_json"]):
                return {"attempt_id": saved["id"]}
            _validate_answers(json.loads(saved["grading_snapshot_json"])["questions"], answers)
            raise StoreError(409, "submission_conflict", "此任务已正式交卷，无法更改答案。")

        questions = _task_questions(connection, task_id)
        _validate_answers(questions, answers)
        score = sum(q["points"] for q in questions if _outcome(q, answers) == "correct")
        max_score = sum(q["points"] for q in questions)
        grading_snapshot = {"rule": "single_choice_exact_match_v1", "questions": questions}
        attempt_id = str(uuid4())
        connection.execute("""
            INSERT INTO attempts(id, task_id, answers_json, grading_snapshot_json, score, max_score)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (attempt_id, task_id, json.dumps(answers, sort_keys=True, ensure_ascii=False),
              json.dumps(grading_snapshot, ensure_ascii=False), score, max_score))
        return {"attempt_id": attempt_id}


def _attempt_results(connection, attempt_id, questions, answers):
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
            "correct_option_id": question["correct_option_id"],
            "outcome": _outcome(question, answers),
            "explanation": text,
            "explanation_images": _image_links(images, base_url),
        })
    return results


def attempt(path, attempt_id):
    from .performance import evidence, result_fields

    with _transaction(path) as connection:
        row = connection.execute("""
            SELECT id, task_id, answers_json, grading_snapshot_json, score, max_score
            FROM attempts WHERE id = ?
        """, (attempt_id,)).fetchone()
        if row is None:
            raise StoreError(404, "attempt_not_found", "找不到该作答记录。")
        answers = json.loads(row["answers_json"])
        questions = json.loads(row["grading_snapshot_json"])["questions"]
        facts = evidence(connection, [attempt_id])
        results = _attempt_results(connection, row["id"], questions, answers)
        decisions = []
        for result in results:
            fact = facts.get((attempt_id, result["question_id"]), {})
            result.update(result_fields(fact))
            if fact.get("decision"):
                decisions.append(fact["decision"])
        return {
            "id": row["id"],
            "task_id": row["task_id"],
            "answers": answers,
            "results": results,
            "decisions": decisions,
            "annotations": _annotations(connection, row["task_id"]),
            "score": row["score"],
            "max_score": row["max_score"],
            "review_status": "not_started",
            "review": None,
        }


def list_attempts(path):
    with _transaction(path) as connection:
        rows = connection.execute("""
            SELECT a.id, a.task_id, t.title, a.score, a.max_score,
                   strftime('%Y-%m-%dT%H:%M:%fZ', a.submitted_at) AS submitted_at,
                   a.answers_json, a.grading_snapshot_json
            FROM attempts a JOIN tasks t ON t.id = a.task_id
            ORDER BY julianday(a.submitted_at) DESC, a.rowid DESC
        """)
        attempts = []
        for row in rows:
            summary = dict(row)
            answers = json.loads(summary.pop("answers_json"))
            questions = json.loads(summary.pop("grading_snapshot_json"))["questions"]
            counts = Counter(_outcome(q, answers) for q in questions)
            attempts.append({
                **summary,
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
