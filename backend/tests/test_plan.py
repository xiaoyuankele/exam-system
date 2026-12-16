import sqlite3
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import exam_store
from backend.main import create_app
from backend.tests.test_learning import ARCHIVE, ENTRY


class PlanTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.db = Path(folder) / "plan.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.db, seed_demo=False)))
        self.today = date.today()
        self.monday = self.today - timedelta(days=self.today.weekday())
        self.stage_id, self.focus_id, self.item_id = (str(uuid4()) for _ in range(3))
        self.stage = {
            "title": "基础阶段", "goal": "能说清增长率的比较基准", "archived": False,
            "start_day": self.monday.isoformat(), "end_day": (self.monday + timedelta(days=13)).isoformat(),
        }
        self.focus = {"title": "比较基准", "stage_id": self.stage_id, "week_start": self.monday.isoformat()}
        self.item = {
            "day": self.today.isoformat(), "title": "复习基期量", "activity": "theory", "minutes": 20,
            "criterion": "口述一次公式", "focus_id": self.focus_id, "concept_id": None, "status": "todo",
        }

    def plan(self, day=None, client=None):
        result = (client or self.client).get("/api/plan", params={"day": day.isoformat()} if day else {})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def put(self, kind, identifier, data, expected=204):
        response = self.client.put(f"/api/plan/{kind}/{identifier}", json=data)
        self.assertEqual(response.status_code, expected, response.text)
        if expected == 204:
            self.assertEqual(response.content, b"")
        else:
            self.assertEqual(set(response.json()), {"code", "message"})

    def seed(self):
        self.put("stages", self.stage_id, self.stage)
        self.put("focuses", self.focus_id, self.focus)
        self.put("items", self.item_id, self.item)

    def test_plan_retries_and_reschedule_keep_original_date_and_focus(self):
        self.assertEqual(self.plan(), {
            "today": self.today.isoformat(), "week_start": self.monday.isoformat(),
            "stages": [], "focuses": [], "items": [], "carryover": [],
        })
        self.seed()
        self.seed()
        week = self.plan()
        self.assertEqual(week["stages"], [{"id": self.stage_id, **self.stage}])
        self.assertEqual(week["focuses"], [{"id": self.focus_id, **self.focus}])
        self.assertEqual(week["items"], [{"id": self.item_id, **self.item,
                                         "original_day": self.item["day"], "actual_seconds": 0,
                                         "original_focus_id": self.focus_id}])
        later = self.monday + timedelta(days=7)
        moved = {**self.item, "day": later.isoformat()}
        for _ in range(2):
            self.put("items", self.item_id, moved)
        self.assertEqual(self.plan()["items"], [])
        with TestClient(create_app(self.db, seed_demo=False)) as reopened:
            item, = self.plan(later, reopened)["items"]
            self.assertEqual(item["original_day"], self.item["day"])
            self.assertEqual(item["focus_id"], self.focus_id)
            self.assertEqual(item["day"], later.isoformat())

    def test_cross_week_reassignment_exposes_first_focus_after_restart(self):
        self.seed()
        next_week = self.monday + timedelta(days=7)
        replacement = str(uuid4())
        self.put("focuses", replacement, {**self.focus, "week_start": next_week.isoformat()})
        moved = {**self.item, "day": next_week.isoformat(), "focus_id": replacement}
        self.put("items", self.item_id, moved)
        self.put("items", self.item_id, moved)
        with TestClient(create_app(self.db, seed_demo=False)) as restarted:
            item, = self.plan(next_week, restarted)["items"]
            self.assertEqual(item["focus_id"], replacement)
            self.assertEqual(item["original_focus_id"], self.focus_id)
        self.put("items", self.item_id, {**moved, "focus_id": None})
        self.assertEqual(self.plan(next_week)["items"][0]["original_focus_id"], self.focus_id)

    def test_unused_focus_cannot_leave_archived_stage(self):
        target = str(uuid4())
        self.put("stages", self.stage_id, self.stage)
        self.put("stages", target, {**self.stage, "title": "新阶段"})
        self.put("focuses", self.focus_id, self.focus)
        self.put("stages", self.stage_id, {**self.stage, "archived": True})
        self.put("focuses", self.focus_id, self.focus)
        moved = {**self.focus, "stage_id": target, "title": "新重点"}
        self.put("focuses", self.focus_id, moved, 409)
        self.assertEqual(self.plan()["focuses"], [{"id": self.focus_id, **self.focus}])
        self.put("stages", self.stage_id, self.stage)
        self.put("focuses", self.focus_id, moved)

    def test_running_timer_blocks_completion_or_cancellation_until_paused(self):
        self.seed()
        timer = {"id": str(uuid4()), "action": "start", "version": 0, "activity": "theory",
                 "plan_item_id": self.item_id}
        self.client.post("/api/study-time/timer", json=timer).raise_for_status()
        for status in ("done", "cancelled"):
            response = self.client.put(f"/api/plan/items/{self.item_id}", json={**self.item, "status": status})
            self.assertEqual(response.status_code, 409)
            self.assertIn("暂停或结束", response.json()["message"])
        self.assertEqual(self.plan()["items"][0]["status"], "todo")
        self.put("items", str(uuid4()), {**self.item, "status": "done"})

    def test_inactive_task_allows_finish_of_paused_time_but_blocks_resume(self):
        url = "/api/study-time/timer"
        self.seed()
        with patch("backend.study_time.time_ns") as clock:
            clock.return_value = int(datetime.combine(self.today, datetime.min.time()).timestamp()) * 10**9
            for status in ("done", "cancelled"):
                timer_id = str(uuid4())
                self.client.post(url, json={"id": timer_id, "action": "start", "version": 0,
                                            "activity": "theory", "plan_item_id": self.item_id}).raise_for_status()
                clock.return_value += 7 * 10**9
                self.client.post(url, json={"id": timer_id, "action": "pause", "version": 1}).raise_for_status()
                self.put("items", self.item_id, {**self.item, "status": status})
                resume = {"id": timer_id, "action": "resume", "version": 2}
                self.assertEqual(self.client.post(url, json=resume).status_code, 409)
                clock.return_value += 30 * 10**9
                paused = self.client.get("/api/study-time").json()["timer"]
                self.assertEqual((paused["state"], paused["elapsed_seconds"], paused["version"]), ("paused", 7, 2))
                self.client.post(url, json={**resume, "action": "finish"}).raise_for_status()
                self.put("items", self.item_id, self.item)
            self.assertEqual(self.plan()["items"][0]["actual_seconds"], 14)

    def test_timer_manual_retry_and_correction_share_one_ledger(self):
        self.seed()
        entry_id, timer_id = str(uuid4()), str(uuid4())
        url = f"/api/study-time/entries/{entry_id}"
        entry = {"day": self.item["day"], "activity": "theory", "seconds": 90}
        for _ in range(2):
            self.assertEqual(self.client.put(url, json={**entry, "plan_item_id": self.item_id}).status_code, 204)
        self.assertEqual(self.client.put(url, json={**entry, "seconds": 100}).status_code, 204)
        self.assertEqual(self.plan()["items"][0]["actual_seconds"], 100)
        with patch("backend.study_time.time_ns") as clock:
            clock.return_value = int(datetime.combine(self.today, datetime.min.time()).timestamp()) * 10**9
            command = {"id": timer_id, "action": "start", "version": 0, "activity": "theory",
                       "plan_item_id": self.item_id}
            self.assertEqual(self.client.post("/api/study-time/timer", json=command).status_code, 204)
            clock.return_value += 7 * 10**9
            self.assertEqual(self.client.get("/api/study-time").json()["timer"]["plan_item_id"], self.item_id)
            self.assertEqual(self.plan()["items"][0]["actual_seconds"], 100)
            finish = {"id": timer_id, "action": "finish", "version": 1}
            self.assertEqual(self.client.post("/api/study-time/timer", json=finish).status_code, 204)
            self.assertEqual(self.client.post("/api/study-time/timer", json=finish).status_code, 409)
        summary = self.client.get("/api/study-time").json()
        self.assertEqual(summary["total_seconds"], 107)
        self.assertEqual([e["plan_item_id"] for e in summary["entries"]], [self.item_id] * 2)
        self.assertEqual(self.plan()["items"][0]["actual_seconds"], 107)

    def test_linked_timer_keeps_start_week_when_task_moves_and_server_restarts(self):
        self.seed()
        sunday = self.monday + timedelta(days=6)
        monday = sunday + timedelta(days=1)
        timer_id = str(uuid4())
        url = "/api/study-time/timer"
        start = {"id": timer_id, "version": 0, "action": "start",
                 "activity": "theory", "plan_item_id": self.item_id}
        with patch("backend.study_time.time_ns") as clock:
            clock.return_value = int(datetime.combine(monday, datetime.min.time()).timestamp() - 10) * 10**9
            self.assertEqual(self.client.post(url, json=start).status_code, 204)
            clock.return_value += 5 * 10**9
            pause = {"id": timer_id, "version": 1, "action": "pause"}
            self.assertEqual(self.client.post(url, json=pause).status_code, 204)
            self.put("items", self.item_id, {**self.item, "day": monday.isoformat()})
            clock.return_value += 20 * 10**9
            with TestClient(create_app(self.db, seed_demo=False)) as restarted:
                timer = restarted.get("/api/study-time").json()["timer"]
                self.assertEqual((timer["plan_item_id"], timer["elapsed_seconds"]), (self.item_id, 5))
                resume = {"id": timer_id, "version": 2, "action": "resume"}
                self.assertEqual(restarted.post(url, json=resume).status_code, 204)
                clock.return_value += 3 * 10**9
                finish = {"id": timer_id, "version": 3, "action": "finish"}
                self.assertEqual(restarted.post(url, json=finish).status_code, 204)
                self.assertEqual(restarted.get("/api/study-time").json()["total_seconds"], 0)
                last_week = restarted.get("/api/study-time", params={"day": sunday.isoformat()}).json()
                self.assertEqual(last_week["total_seconds"], 8)
                self.assertEqual(self.plan(monday, restarted)["items"][0]["actual_seconds"], 8)

    def test_next_day_carryover_and_history_do_not_duplicate_rows(self):
        sunday = self.monday + timedelta(days=6)
        self.item.update(day=sunday.isoformat(), focus_id=None)
        self.put("items", self.item_id, self.item)
        with patch("backend.plan.date", wraps=date) as clock:
            clock.today.return_value = sunday + timedelta(days=1)
            with TestClient(create_app(self.db, seed_demo=False)) as client:
                new_week = self.plan(client=client)
                self.assertEqual(new_week["items"], [])
                self.assertEqual([row["id"] for row in new_week["carryover"]], [self.item_id])
                past_week = self.plan(sunday, client)
                self.assertEqual(past_week["carryover"], [])
                self.assertEqual(past_week["items"], new_week["carryover"])
            for status in ("cancelled", "todo", "done"):
                self.put("items", self.item_id, {**self.item, "status": status})
                self.assertEqual(len(self.plan()["carryover"]), int(status == "todo"))
                self.assertEqual(self.plan(sunday)["items"][0]["status"], status)

    def test_completed_task_requires_separate_reopen_and_keeps_history_on_archive(self):
        self.seed()
        done = {**self.item, "status": "done"}
        for _ in range(2):
            self.put("items", self.item_id, done)
        for edit in ({"minutes": 1}, {"status": "cancelled"}, {"focus_id": None},
                     {"day": (self.today + timedelta(days=1)).isoformat(), "status": "todo"}):
            self.put("items", self.item_id, {**done, **edit}, 409)
        self.put("stages", self.stage_id, {**self.stage, "archived": True})
        self.put("items", self.item_id, done)
        self.put("focuses", self.focus_id, self.focus)
        self.put("focuses", str(uuid4()), self.focus, 409)
        self.put("items", str(uuid4()), self.item, 409)
        self.assertTrue(self.plan()["stages"][0]["archived"])
        self.assertEqual(self.plan()["items"][0]["status"], "done")
        self.put("stages", self.stage_id, self.stage)
        self.put("items", self.item_id, self.item)
        self.put("items", self.item_id, {**self.item, "minutes": 30})
        self.assertEqual(self.plan()["items"][0]["minutes"], 30)

    def test_parent_and_date_validation_including_moved_task(self):
        self.put("focuses", self.focus_id, self.focus, 404)
        self.put("items", self.item_id, self.item, 404)
        self.put("stages", self.stage_id, {**self.stage, "end_day": "2000-01-01"}, 422)
        self.put("stages", self.stage_id, self.stage)
        for offset in (1, -7, 14):
            week = (self.monday + timedelta(days=offset)).isoformat()
            self.put("focuses", self.focus_id, {**self.focus, "week_start": week}, 422)
        self.put("focuses", self.focus_id, self.focus)
        for invalid in ({"minutes": -1}, {"minutes": True}, {"minutes": 0}, {"minutes": 1441},
                        {"day": "2026-02-30"}, {"day": (self.monday + timedelta(days=7)).isoformat()},
                        {"title": " "}, {"original_day": self.item["day"]}, {"actual_seconds": 5}):
            self.put("items", self.item_id, {**self.item, **invalid}, 422)
        self.assertFalse(self.plan()["items"])
        self.put("items", self.item_id, {**self.item, "day": self.monday.isoformat()})
        friday = (self.monday + timedelta(days=4)).isoformat()
        self.put("items", self.item_id, {**self.item, "day": friday})
        self.put("stages", self.stage_id, {**self.stage, "end_day": self.monday.isoformat()}, 409)
        next_week = (self.monday + timedelta(days=7)).isoformat()
        self.put("focuses", self.focus_id, {**self.focus, "week_start": next_week}, 409)
        self.assertEqual(self.plan()["stages"][0]["end_day"], self.stage["end_day"])

    def test_concept_reference_and_time_attribution_corrections(self):
        self.item["focus_id"] = None
        self.put("items", self.item_id, {**self.item, "concept_id": str(uuid4())}, 404)
        preview = self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [ENTRY]})
        self.client.post(f"/api/learning/imports/{preview.json()['id']}/commit").raise_for_status()
        concept = self.client.get("/api/learning").json()["concepts"][0]
        self.put("items", self.item_id, {**self.item, "concept_id": concept["id"]})
        other = str(uuid4())
        self.put("items", other, self.item)
        url = f"/api/study-time/entries/{uuid4()}"
        data = {"day": self.today.isoformat(), "activity": "theory", "seconds": 61}
        for link, totals in [(self.item_id, [61, 0]), (other, [0, 61]), (None, [0, 0])]:
            self.assertEqual(self.client.put(url, json={**data, "plan_item_id": link}).status_code, 204)
            items = self.plan()["items"]
            self.assertEqual(items[0]["concept_id"], concept["id"])
            self.assertEqual([item["actual_seconds"] for item in items], totals)
            self.assertEqual(self.client.get("/api/study-time").json()["total_seconds"], 61)
        missing = str(uuid4())
        self.assertEqual(self.client.put(url, json={**data, "plan_item_id": missing}).status_code, 404)
        start = {"id": str(uuid4()), "action": "start", "version": 0, "activity": "theory",
                 "plan_item_id": missing}
        self.assertEqual(self.client.post("/api/study-time/timer", json=start).status_code, 404)
        self.assertIsNone(self.client.get("/api/study-time").json()["timer"])

    def test_upgrade_preserves_week_and_paused_timer(self):
        db_path = self.db.with_name("v5.sqlite3")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        paused_id = str(uuid4())
        with sqlite3.connect(db_path) as db:
            db.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)")
            for version in range(1, 6):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            db.execute("INSERT INTO study_plans VALUES (?, 120)", (self.monday.isoformat(),))
            db.execute("""
                INSERT INTO study_entries(id, day, activity, source, seconds)
                VALUES (?, ?, 'practice', 'manual', 35)
            """, (str(uuid4()), self.today.isoformat()))
            db.execute("""
                INSERT INTO study_entries(id, day, activity, source, elapsed_ns, version)
                VALUES (?, ?, 'review', 'timer', 7000000000, 2)
            """, (paused_id, self.today.isoformat()))
        task_id = exam_store.today(db_path)["task"]["id"]
        attempt_id = exam_store.submit(db_path, task_id, {"q1": "a"})["attempt_id"]
        before = exam_store.attempt(db_path, attempt_id)
        for _ in range(2):
            with TestClient(create_app(db_path, seed_demo=False)) as client:
                self.assertEqual(client.get(f"/api/attempts/{attempt_id}").json(), before)
                week = client.get("/api/study-time").json()
                self.assertEqual((week["planned_minutes"], week["total_seconds"]), (120, 35))
                self.assertNotIn("plan_item_id", week["entries"][0])
                self.assertEqual(week["timer"], {
                    "id": paused_id, "day": self.today.isoformat(), "activity": "review",
                    "state": "paused", "elapsed_seconds": 7, "version": 2,
                })
        with sqlite3.connect(db_path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
