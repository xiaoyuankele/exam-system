"""Personal assessments of submitted work, separate from immutable grading records."""

import json
from datetime import datetime

from .exam_store import StoreError, exam_transaction


def _assessment(row):
    return {"score": row["score"], "reflection": row["reflection"], "version": row["version"],
            "assessed_at": datetime.fromisoformat(row["assessed_at"])}


def assessments_for(db, attempt_id):
    rows = db.execute("SELECT * FROM written_assessments WHERE attempt_id = ?", (attempt_id,))
    return {row["question_id"]: _assessment(row) for row in rows}


def assess(path, attempt_id, question_id, score, reflection, version):
    with exam_transaction(path) as (db, now):
        row = db.execute("""
            SELECT q.value, a.answers_json FROM attempts a, json_each(a.grading_snapshot_json, '$.questions') q
            WHERE a.id = ? AND q.value ->> 'id' = ?
        """, (attempt_id, question_id)).fetchone()
        if not row:
            raise StoreError(404, "written_not_found", "本次作答中找不到这道题。")
        question = json.loads(row["value"])
        if question.get("question_type") != "written":
            raise StoreError(422, "not_written", "只有主观题可以提交自评。")
        maximum = question.get("self_max_score")
        if (score is not None and not question.get("paper_page_ids")
                and not json.loads(row["answers_json"]).get(question_id)):
            raise StoreError(422, "unwritten", "没有正文或纸面作答，本题只能填写反思。")
        if score is not None and maximum is None:
            raise StoreError(422, "no_self_score", "本题没有设置分值，可填写反思。")
        if score is not None and score > maximum:
            raise StoreError(422, "invalid_self_score", f"本题的自评分不能超过 {maximum} 分。")
        if score is None and not reflection.strip():
            raise StoreError(422, "empty_assessment", "请填写自评分或反思。")
        prior = db.execute("""
            SELECT * FROM written_assessments WHERE attempt_id = ? AND question_id = ?
        """, (attempt_id, question_id)).fetchone()
        if prior and prior["score"] == score and prior["reflection"] == reflection:
            return _assessment(prior)
        if version != (prior["version"] if prior else 0):
            raise StoreError(409, "stale_assessment", "其他窗口已更新本题自评，请刷新后核对。")
        saved = db.execute("""
            INSERT INTO written_assessments(attempt_id, question_id, score, reflection, version, assessed_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(attempt_id, question_id) DO UPDATE SET score = excluded.score,
                reflection = excluded.reflection, version = excluded.version, assessed_at = excluded.assessed_at
            RETURNING *
        """, (attempt_id, question_id, score, reflection, version + 1, now.isoformat())).fetchone()
        return _assessment(saved)
