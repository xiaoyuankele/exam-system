"""Two comparable local calendar weeks, recomputed from the original ledgers."""

from datetime import timedelta

from . import performance
from .exam_store import StoreError, exam_transaction
from .study_time import week_bounds


WEEK = timedelta(days=7)


def _period(start, through, budgets):
    days = []
    for offset in range((through - start).days + 1):
        days.append({
            "day": (start + timedelta(days=offset)).isoformat(),
            "seconds": 0, "by_activity": {"theory": 0, "practice": 0, "mock": 0, "review": 0},
            "planned_tasks": 0, "done_tasks": 0, "entries": 0, "retellings": 0, "checks": 0,
            "attempts": 0, "objective_total": 0, "objective_correct": 0,
            "independent_total": 0, "independent_correct": 0, "written": 0,
        })
    return {"start": start, "end": start + timedelta(days=6), "through": through,
            "planned_minutes": budgets.get(start.isoformat()), "days": days}


def week(path, day):
    with exam_transaction(path) as (db, now):
        today = now.astimezone().date()
        start, end = week_bounds(day or today)
        if start.toordinal() <= 7 or start > today:
            raise StoreError(422, "invalid_week", "请选择本周或此前可与上周对照的一周。")
        through = min(today, end)
        previous_start = start - WEEK
        budgets = dict(db.execute("SELECT week_start, planned_minutes FROM study_plans WHERE week_start IN (?, ?)",
                                  (start.isoformat(), previous_start.isoformat())))
        current = _period(start, through, budgets)
        previous = _period(previous_start, through - WEEK, budgets)
        days = {d["day"]: d for d in current["days"] + previous["days"]}
        window = (previous_start.isoformat(), through.isoformat())
        # The intervening tail of last week may fall outside the comparison.
        for day_key, activity, seconds in db.execute("""
            SELECT day, activity, sum(seconds) FROM study_entries
            WHERE day BETWEEN ? AND ? AND seconds IS NOT NULL GROUP BY day, activity
        """, window):
            if day_key in days:
                days[day_key]["by_activity"][activity] = seconds
                days[day_key]["seconds"] += seconds
        for day_key, total, done in db.execute("""
            SELECT day, count(*), sum(status = 'done') FROM plan_items
            WHERE day BETWEEN ? AND ? AND status <> 'cancelled' GROUP BY day
        """, window):
            if day_key in days:
                days[day_key].update(planned_tasks=total, done_tasks=done)
        for day_key, retelling in db.execute("""
            SELECT day, entry_json ->> 'self_explanation' FROM learning_current WHERE day BETWEEN ? AND ?
        """, window):
            if day_key in days:
                days[day_key]["entries"] += 1
                days[day_key]["retellings"] += bool((retelling or "").strip())
        for day_key, count in db.execute("""
            SELECT day, count(*) FROM knowledge_checks WHERE day BETWEEN ? AND ? GROUP BY day
        """, window):
            if day_key in days:
                days[day_key]["checks"] = count

        attempts = set()
        for row in performance.report_rows(db, previous_start, through):
            daily = days.get(row["day"])
            if not daily:
                continue
            if row["attempt_id"] not in attempts:
                daily["attempts"] += 1
                attempts.add(row["attempt_id"])
            if row["question_type"] == "written":
                daily["written"] += row["outcome"] == "written"
                continue
            correct = row["outcome"] == "correct"
            daily["objective_total"] += 1
            daily["objective_correct"] += correct
            if row["mode"] == "independent" and row["outcome"] != "unanswered":
                daily["independent_total"] += 1
                daily["independent_correct"] += correct
        return {"today": today, "current": current, "previous": previous}
