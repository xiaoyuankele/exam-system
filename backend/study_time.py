"""Weekly study plans, completed entries and the single active study timer."""

from datetime import date, timedelta
from time import time_ns

from .exam_store import StoreError, _transaction


NS_PER_SECOND = 1_000_000_000


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def _elapsed_ns(timer, now_ns):
    elapsed = timer["elapsed_ns"]
    if timer["running_since_ns"] is not None:
        elapsed += max(0, now_ns - timer["running_since_ns"])
    return elapsed


def _active_timer(connection):
    return connection.execute("""
        SELECT id, day, activity, version, elapsed_ns, running_since_ns
        FROM study_entries WHERE seconds IS NULL
    """).fetchone()


def read_week(path, day):
    with _transaction(path) as connection:
        active = _active_timer(connection)
        now = time_ns()
        today = date.fromtimestamp(now // NS_PER_SECOND)
        monday = _monday(day or today)
        sunday = date.fromordinal(min(monday.toordinal() + 6, date.max.toordinal()))
        plan = connection.execute(
            "SELECT planned_minutes FROM study_plans WHERE week_start = ?", (monday.isoformat(),)
        ).fetchone()
        entries = connection.execute("""
            SELECT id, day, activity, seconds, source FROM study_entries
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


def save_entry(path, entry_id, day, activity, seconds):
    with _transaction(path, write=True) as connection:
        if day > date.fromtimestamp(time_ns() // NS_PER_SECOND):
            raise StoreError(422, "future_entry", "补记或更正的日期不能晚于今天。")
        saved = connection.execute("""
            INSERT INTO study_entries(id, day, activity, seconds, source) VALUES (?, ?, ?, ?, 'manual')
            ON CONFLICT(id) DO UPDATE SET
                day = excluded.day, activity = excluded.activity, seconds = excluded.seconds
            WHERE study_entries.seconds IS NOT NULL
        """, (entry_id, day.isoformat(), activity, seconds))
        if saved.rowcount == 0:
            raise StoreError(409, "timer_active", "请先结束计时，再更正这条记录。")


def update_timer(path, timer_id, action, version, activity):
    # BEGIN IMMEDIATE serializes the version check and state transition across workers.
    with _transaction(path, write=True) as connection:
        active = _active_timer(connection)
        now = time_ns()
        if action == "start":
            if active or connection.execute(
                "SELECT 1 FROM study_entries WHERE id = ?", (timer_id,)
            ).fetchone():
                raise StoreError(409, "timer_conflict", "已有计时或该记录已保存，请刷新后重试。")
            day = date.fromtimestamp(now // NS_PER_SECOND).isoformat()
            connection.execute("""
                INSERT INTO study_entries(id, day, activity, source, version, running_since_ns)
                VALUES (?, ?, ?, 'timer', 1, ?)
            """, (timer_id, day, activity, now))
            return

        if not active or active["id"] != timer_id or active["version"] != version:
            raise StoreError(409, "stale_timer", "计时已发生变化，请刷新后重试。")
        running = active["running_since_ns"] is not None
        if (action == "pause" and not running) or (action == "resume" and running):
            raise StoreError(409, "timer_conflict", "当前计时状态与请求不符，请刷新后重试。")

        # Carry fractions across pause/resume and round down only for display or final credit.
        elapsed = _elapsed_ns(active, now)
        seconds = max(1, elapsed // NS_PER_SECOND) if action == "finish" else None
        connection.execute("""
            UPDATE study_entries SET version = version + 1, elapsed_ns = ?, running_since_ns = ?,
                seconds = ? WHERE id = ?
        """, (elapsed, now if action == "resume" else None, seconds, timer_id))
