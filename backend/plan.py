"""Stage goals, weekly focuses and daily study tasks."""

from datetime import date

from . import knowledge
from .exam_store import StoreError, _transaction
from .study_time import _monday, week_bounds


def read_week(path, day):
    today = date.today()
    start, end = week_bounds(day or today)
    first, last = start.isoformat(), end.isoformat()
    with _transaction(path) as connection:
        stages = connection.execute("SELECT * FROM plan_stages ORDER BY start_day, rowid")
        stages = [{**dict(row), "archived": bool(row["archived"])} for row in stages]
        focuses = connection.execute(
            "SELECT * FROM plan_focuses WHERE week_start = ? ORDER BY rowid", (first,)
        ).fetchall()
        # Time stays on the day it was spent, even after a task moves to another week.
        rows = connection.execute("""
            SELECT p.id, p.day, p.title, p.activity, p.minutes, p.criterion, p.focus_id,
                   p.concept_id, p.status, p.original_day, p.original_focus_id,
                   p.review_module, p.review_topic, p.review_concept_id,
                   r.attempt_id AS source_attempt_id, a.task_id AS source_task_id, r.question_id AS source_question_id,
                   COALESCE(SUM(e.seconds), 0) AS actual_seconds
            FROM plan_items p
            LEFT JOIN review_items r ON r.plan_item_id = p.id
            LEFT JOIN attempts a ON a.id = r.attempt_id
            LEFT JOIN study_entries e ON e.plan_item_id = p.id AND e.seconds IS NOT NULL
            WHERE p.day BETWEEN ? AND ? OR (p.day < ? AND p.status = 'todo')
            GROUP BY p.id ORDER BY p.day, p.rowid
        """, (first, last, today.isoformat())).fetchall()
        targets = knowledge.review_targets(connection, {r["review_concept_id"] for r in rows if r["review_concept_id"]})
        items, carryover = [], []
        for row in rows:
            target = items if first <= row["day"] <= last else carryover
            item = dict(row)
            origin = item.pop("review_concept_id")
            if origin in targets:
                item["review_module"], item["review_topic"] = targets[origin]
            target.append(item)
    return {
        "today": today, "week_start": start, "stages": stages,
        "focuses": [dict(row) for row in focuses], "items": items, "carryover": carryover,
    }


def save_stage(path, stage_id, stage):
    start = _monday(date.fromisoformat(stage["start_day"])).isoformat()
    with _transaction(path, write=True) as connection:
        invalid = connection.execute("""
            SELECT 1 FROM plan_focuses f
            WHERE f.stage_id = :id AND (
                f.week_start NOT BETWEEN :first_week AND :end_day
                OR EXISTS (
                    SELECT 1 FROM plan_items p WHERE p.original_focus_id = f.id
                        AND p.original_day NOT BETWEEN :start_day AND :end_day
                )
                OR EXISTS (
                    SELECT 1 FROM plan_items p WHERE p.focus_id = f.id
                        AND julianday(p.day) - julianday(f.week_start) BETWEEN 0 AND 6
                        AND p.day NOT BETWEEN :start_day AND :end_day
                )
            ) LIMIT 1
        """, {**stage, "id": stage_id, "first_week": start}).fetchone()
        if invalid:
            raise StoreError(409, "stage_in_use", "调整后的阶段日期未涵盖已有周重点或原任务日期。")
        connection.execute("""
            INSERT INTO plan_stages(id, title, start_day, end_day, goal, archived)
            VALUES (:id, :title, :start_day, :end_day, :goal, :archived)
            ON CONFLICT(id) DO UPDATE SET title = excluded.title, goal = excluded.goal,
                start_day = excluded.start_day, end_day = excluded.end_day, archived = excluded.archived
        """, {**stage, "id": stage_id})


def save_focus(path, focus_id, focus):
    with _transaction(path, write=True) as connection:
        old = connection.execute("""
            SELECT f.stage_id, f.week_start, f.title, s.archived
            FROM plan_focuses f JOIN plan_stages s ON s.id = f.stage_id WHERE f.id = ?
        """, (focus_id,)).fetchone()
        if old and all(old[key] == value for key, value in focus.items()):
            return
        if old and old["archived"]:
            raise StoreError(409, "stage_archived", "原阶段已归档，请先恢复原阶段再调整周重点。")
        stage = connection.execute(
            "SELECT * FROM plan_stages WHERE id = ?", (focus["stage_id"],)
        ).fetchone()
        if not stage:
            raise StoreError(404, "stage_not_found", "找不到关联阶段。")
        if stage["archived"]:
            raise StoreError(409, "stage_archived", "请先恢复阶段，再调整周重点。")
        week = focus["week_start"]
        first = _monday(date.fromisoformat(stage["start_day"])).isoformat()
        if not first <= week <= stage["end_day"]:
            raise StoreError(422, "invalid_focus_week", "周重点所在周应与阶段日期重叠。")
        if old and (old["stage_id"] != focus["stage_id"] or old["week_start"] != week):
            used = connection.execute("""
                SELECT 1 FROM plan_items WHERE focus_id = ? OR original_focus_id = ? LIMIT 1
            """, (focus_id, focus_id)).fetchone()
            if used:
                raise StoreError(409, "focus_in_use", "该重点已关联任务，请为其他周或阶段新建重点。")
        connection.execute("""
            INSERT INTO plan_focuses(id, stage_id, week_start, title)
            VALUES (:id, :stage_id, :week_start, :title)
            ON CONFLICT(id) DO UPDATE SET stage_id = excluded.stage_id,
                week_start = excluded.week_start, title = excluded.title
        """, {**focus, "id": focus_id})


def _validate_focus(connection, item, old):
    if item["focus_id"] is None:
        return
    focus = connection.execute("""
        SELECT f.week_start, s.start_day, s.end_day, s.archived
        FROM plan_focuses f JOIN plan_stages s ON s.id = f.stage_id WHERE f.id = ?
    """, (item["focus_id"],)).fetchone()
    if not focus:
        raise StoreError(404, "focus_not_found", "找不到关联周重点。")
    same_focus = old and old["focus_id"] == item["focus_id"]
    if focus["archived"] and not same_focus:
        raise StoreError(409, "stage_archived", "请先恢复阶段，再为该重点安排任务。")
    week = _monday(date.fromisoformat(item["day"])).isoformat()
    if week != focus["week_start"]:
        if same_focus:
            return  # A rescheduled task may retain the focus of its original week.
        raise StoreError(422, "invalid_item_week", "请选择任务所在周的重点。")
    if not focus["start_day"] <= item["day"] <= focus["end_day"]:
        raise StoreError(422, "invalid_item_day", "任务日期超出关联阶段的范围。")


def save_item(path, item_id, item):
    with _transaction(path, write=True) as connection:
        old = connection.execute("SELECT * FROM plan_items WHERE id = ?", (item_id,)).fetchone()
        if old and old["status"] == "todo" and item["status"] != "todo":
            running = connection.execute("""
                SELECT 1 FROM study_entries
                WHERE plan_item_id = ? AND seconds IS NULL AND running_since_ns IS NOT NULL
            """, (item_id,)).fetchone()
            if running:
                raise StoreError(409, "timer_running", "这项任务正在计时，请先暂停或结束计时再完成或取消任务。")
        if old and old["status"] == "done":
            if item["status"] == "cancelled" or any(
                old[key] != value for key, value in item.items() if key != "status"
            ):
                raise StoreError(409, "item_completed", "任务已完成，请先单独撤销完成，再调整计划。")
        _validate_focus(connection, item, old)
        if item["concept_id"] is not None:
            concept = connection.execute(
                "SELECT module, concept FROM visible_concepts WHERE id = ?", (item["concept_id"],)
            ).fetchone()
            if not concept:
                raise StoreError(404, "concept_not_found", "找不到关联的学习概念。")
        changed = not old or old["status"] == "cancelled" or old["day"] != item["day"]
        if item["status"] != "cancelled":
            duplicate = None
            if old and old["review_topic"] is not None:
                if changed:
                    duplicate = knowledge.scheduled_review(connection, item["day"], old["review_module"],
                                                           old["review_topic"], old["review_concept_id"], exclude=item_id)
            elif item["concept_id"] and (changed or old["concept_id"] != item["concept_id"]):
                duplicate = knowledge.scheduled_review(connection, item["day"], concept["module"], concept["concept"],
                                                       item["concept_id"], exclude=item_id, reviews_only=True)
            if duplicate:
                raise StoreError(409, "review_already_scheduled", "这一天已安排该考点的复习，请刷新计划核对已有任务。")
        connection.execute("""
            INSERT INTO plan_items(id, day, original_day, title, activity, minutes, criterion,
                                   focus_id, original_focus_id, concept_id, status)
            VALUES (:id, :day, :day, :title, :activity, :minutes, :criterion,
                    :focus_id, :focus_id, :concept_id, :status)
            ON CONFLICT(id) DO UPDATE SET day = excluded.day, title = excluded.title,
                activity = excluded.activity, minutes = excluded.minutes, criterion = excluded.criterion,
                focus_id = excluded.focus_id, concept_id = excluded.concept_id, status = excluded.status
        """, {**item, "id": item_id})
