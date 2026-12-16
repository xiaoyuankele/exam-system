"""Weekly study plans, completed entries and the single active study timer."""

from datetime import date, timedelta
from time import time_ns

from .exam_store import StoreError, _transaction


NS_PER_SECOND = 1_000_000_000
_KEEP_LINK = object()


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def week_bounds(day: date) -> tuple[date, date]:
    monday = _monday(day)
    sunday = date.fromordinal(min(monday.toordinal() + 6, date.max.toordinal()))
    return monday, sunday


def _elapsed_ns(timer, now_ns):
    elapsed = timer["elapsed_ns"]
    if timer["running_since_ns"] is not None:
        elapsed += max(0, now_ns - timer["running_since_ns"])
    return elapsed


def _active_timer(connection):
    return connection.execute("""
        SELECT id, day, activity, version, elapsed_ns, running_since_ns, plan_item_id
        FROM study_entries WHERE seconds IS NULL
    """).fetchone()


def read_week(path, day):
    with _transaction(path) as connection:
        active = _active_timer(connection)
        now = time_ns()
        today = date.fromtimestamp(now // NS_PER_SECOND)
        monday, sunday = week_bounds(day or today)
        plan = connection.execute(
            "SELECT planned_minutes FROM study_plans WHERE week_start = ?", (monday.isoformat(),)
        ).fetchone()
        entries = connection.execute("""
            SELECT id, day, activity, seconds, source, plan_item_id FROM study_entries
            WHERE seconds IS NOT NULL AND day BETWEEN ? AND ? ORDER BY day DESC, rowid DESC
        """, (monday.isoformat(), sunday.isoformat())).fetchall()

    timer = None
    if active:
        timer = {
            "id": active["id"],
            "day": active["day"],
            "activity": active["activity"],
            "state": "running" if active["running_since_ns"] is not None else "paused",
            "elapsed_seconds": _elapsed_ns(active, now) // NS_PER_SECOND,
            "version": active["version"],
            "plan_item_id": active["plan_item_id"],
        }
    return {
        "today": today,
        "week_start": monday,
        "planned_minutes": plan["planned_minutes"] if plan else None,
        "total_seconds": sum(entry["seconds"] for entry in entries),
        "entries": [dict(entry) for entry in entries],
        "timer": timer,
    }


def set_plan(path, day, planned_minutes):
    week = _monday(day).isoformat()
    with _transaction(path, write=True) as connection:
        if planned_minutes is None:
            connection.execute("DELETE FROM study_plans WHERE week_start = ?", (week,))
        else:
            connection.execute("""
                INSERT INTO study_plans(week_start, planned_minutes) VALUES (?, ?)
                ON CONFLICT(week_start) DO UPDATE SET planned_minutes = excluded.planned_minutes
            """, (week, planned_minutes))


def _check_plan_item(connection, plan_item_id, *, for_timer=False):
    row = connection.execute("SELECT status FROM plan_items WHERE id = ?", (plan_item_id,)).fetchone()
    if row is None:
        raise StoreError(404, "plan_item_not_found", "找不到关联的计划任务。")
    if for_timer and row["status"] != "todo":
        raise StoreError(409, "plan_item_inactive", "任务已完成或已取消，请先恢复任务再继续计时。")
    if row["status"] == "cancelled":
        raise StoreError(409, "plan_item_inactive", "请先恢复该计划任务。")


def save_entry(path, entry_id, day, activity, seconds, plan_item_id=_KEEP_LINK):
    with _transaction(path, write=True) as connection:
        if day > date.fromtimestamp(time_ns() // NS_PER_SECOND):
            raise StoreError(422, "future_entry", "补记或更正的日期不能晚于今天。")
        previous = connection.execute(
            "SELECT plan_item_id FROM study_entries WHERE id = ?", (entry_id,)
        ).fetchone()
        old_link = previous["plan_item_id"] if previous else None
        if plan_item_id is _KEEP_LINK:
            plan_item_id = old_link
        elif plan_item_id is not None and plan_item_id != old_link:
            _check_plan_item(connection, plan_item_id)
        saved = connection.execute("""
            INSERT INTO study_entries(id, day, activity, seconds, source, plan_item_id)
            VALUES (?, ?, ?, ?, 'manual', ?)
            ON CONFLICT(id) DO UPDATE SET
                day = excluded.day, activity = excluded.activity, seconds = excluded.seconds,
                plan_item_id = excluded.plan_item_id
            WHERE study_entries.seconds IS NOT NULL
        """, (entry_id, day.isoformat(), activity, seconds, plan_item_id))
        if saved.rowcount == 0:
            raise StoreError(409, "timer_active", "请先结束计时，再更正这条记录。")


def update_timer(path, timer_id, action, version, activity, plan_item_id=None):
    # BEGIN IMMEDIATE serializes the version check and state transition across workers.
    with _transaction(path, write=True) as connection:
        active = _active_timer(connection)
        now = time_ns()
        if action == "start":
            if plan_item_id is not None:
                _check_plan_item(connection, plan_item_id, for_timer=True)
            if active or connection.execute(
                "SELECT 1 FROM study_entries WHERE id = ?", (timer_id,)
            ).fetchone():
                raise StoreError(409, "timer_conflict", "已有计时或该记录已保存，请刷新后重试。")
            day = date.fromtimestamp(now // NS_PER_SECOND).isoformat()
            connection.execute("""
                INSERT INTO study_entries(id, day, activity, source, version, running_since_ns, plan_item_id)
                VALUES (?, ?, ?, 'timer', 1, ?, ?)
            """, (timer_id, day, activity, now, plan_item_id))
            connection.execute("INSERT INTO timer_intervals(entry_id, started_ns) VALUES (?, ?)", (timer_id, now))
            return

        if not active or active["id"] != timer_id or active["version"] != version:
            raise StoreError(409, "stale_timer", "计时已发生变化，请刷新后重试。")
        running = active["running_since_ns"] is not None
        if (action == "pause" and not running) or (action == "resume" and running):
            raise StoreError(409, "timer_conflict", "当前计时状态与请求不符，请刷新后重试。")
        if action == "resume" and active["plan_item_id"]:
            _check_plan_item(connection, active["plan_item_id"], for_timer=True)

        if action == "resume":
            connection.execute("INSERT INTO timer_intervals(entry_id, started_ns) VALUES (?, ?)", (timer_id, now))
        elif running:
            connection.execute("""
                UPDATE timer_intervals SET ended_ns = ? WHERE entry_id = ? AND ended_ns IS NULL
            """, (now, timer_id))

        # Carry fractions across pause/resume and round down only for display or final credit.
        elapsed = _elapsed_ns(active, now)
        seconds = max(1, elapsed // NS_PER_SECOND) if action == "finish" else None
        connection.execute("""
            UPDATE study_entries SET version = version + 1, elapsed_ns = ?, running_since_ns = ?,
                seconds = ? WHERE id = ?
        """, (elapsed, now if action == "resume" else None, seconds, timer_id))
