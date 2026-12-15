import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import exam_store
from backend.main import create_app


URL = "/api/study-time"
SECOND = 1_000_000_000
SUNDAY = "2026-12-13"
MONDAY = "2026-12-14"


class StudyTimeTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory) / "study.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))
        self.clock = self.enterContext(patch("backend.study_time.time_ns"))
        self.clock.return_value = int(datetime(2026, 12, 13, 23, 59, 55).timestamp()) * SECOND
        self.entry_id = str(uuid4())

    def week(self, day=None):
        response = self.client.get(URL, params={"day": day} if day else {})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def check_status(self, response, expected=204):
        self.assertEqual(response.status_code, expected, response.text)
        if expected == 204:
            self.assertEqual(response.content, b"")
        else:
            self.assertEqual(set(response.json()), {"code", "message"})

    def command(self, action, version, **extra):
        return self.client.post(f"{URL}/timer", json={
            "id": self.entry_id, "action": action, "version": version, **extra,
        })

    def entry(self, day, seconds, activity="practice"):
        return self.client.put(f"{URL}/entries/{self.entry_id}", json={
            "day": day, "activity": activity, "seconds": seconds,
        })

    def plan(self, day, minutes):
        return self.client.put(f"{URL}/plan", json={"day": day, "planned_minutes": minutes})

    def test_empty_week_and_plan(self):
        self.assertEqual(self.week(), {
            "today": SUNDAY, "week_start": "2026-12-07",
            "planned_minutes": None, "total_seconds": 0, "entries": [], "timer": None,
        })
        self.check_status(self.plan(SUNDAY, 1))
        self.check_status(self.plan(MONDAY, 10080))
        self.assertEqual(self.week("2026-12-07")["planned_minutes"], 1)
        self.assertEqual(self.week("2026-12-20")["planned_minutes"], 10080)
        self.check_status(self.plan("2026-12-08", None))
        self.assertIsNone(self.week()["planned_minutes"])
        self.assertEqual(self.week(MONDAY)["planned_minutes"], 10080)
        self.assertEqual(self.week("9999-12-31")["week_start"], "9999-12-27")

    def test_manual_retries_and_corrections_move_one_entry_between_weeks(self):
        for _ in range(2):
            self.check_status(self.entry(SUNDAY, 86400, "mock"))
        first = self.week()
        self.assertEqual(first["total_seconds"], 86400)
        self.assertEqual(first["entries"], [{
            "id": self.entry_id, "day": SUNDAY, "activity": "mock", "seconds": 86400, "source": "manual",
        }])
        self.check_status(self.entry("2026-12-06", 1, "theory"))
        self.assertEqual(self.week()["total_seconds"], 0)
        self.assertEqual(self.week("2026-12-06")["total_seconds"], 1)
        self.entry_id = str(uuid4())
        self.check_status(self.entry("2026-12-03", 42, "review"))
        self.assertEqual(self.week("2026-12-06")["total_seconds"], 43)

    def test_boundaries_and_bad_requests_do_not_change_state(self):
        for minutes in (0, 10081, 1.5, True, "1"):
            self.check_status(self.plan(SUNDAY, minutes), 422)
        for seconds in (0, 86401, 1.5, True, "1"):
            self.check_status(self.entry(SUNDAY, seconds), 422)
        self.check_status(self.entry(MONDAY, 100), 422)
        self.check_status(self.entry(SUNDAY, 100, "invalid"), 422)
        self.check_status(self.client.get(URL, params={"day": "2026-02-29"}), 422)
        self.check_status(self.command("start", 0), 422)
        self.check_status(self.command("start", 0, activity="invalid"), 422)
        self.check_status(self.command("start", 1, activity="mock"), 422)
        self.check_status(self.command("start", -1, activity="mock"), 422)
        self.check_status(self.command("start", True, activity="mock"), 422)
        self.check_status(self.command("stop", 1), 422)
        self.entry_id = "invalid-id"
        self.check_status(self.command("start", 0, activity="practice"), 422)
        self.check_status(self.entry(SUNDAY, 1), 422)
        week = self.week()
        self.assertEqual(week["entries"], [])
        self.assertIsNone(week["planned_minutes"])
        self.assertIsNone(week["timer"])

    def test_timer_survives_restart_excludes_pauses_and_belongs_to_start_day(self):
        self.check_status(self.command("start", 0, activity="mock"))
        self.clock.return_value += 3_600_000_000
        with TestClient(create_app(self.path, seed_demo=False)) as reopened:
            self.assertEqual(reopened.get(URL).json()["timer"], {
                "id": self.entry_id, "day": SUNDAY, "activity": "mock",
                "state": "running", "elapsed_seconds": 3, "version": 1,
            })
        self.check_status(self.command("pause", 1))
        self.clock.return_value += 60 * SECOND
        with TestClient(create_app(self.path, seed_demo=False)) as reopened:
            paused = reopened.get(URL).json()
            self.assertEqual(paused["today"], MONDAY)
            self.assertEqual(paused["timer"], {
                "id": self.entry_id, "day": SUNDAY, "activity": "mock",
                "state": "paused", "elapsed_seconds": 3, "version": 2,
            })
        self.assertEqual(self.week(SUNDAY)["timer"], paused["timer"])
        self.assertEqual(self.week(SUNDAY)["total_seconds"], 0)
        self.check_status(self.command("resume", 2))
        self.clock.return_value += 2_700_000_000
        self.assertEqual(self.week()["timer"]["elapsed_seconds"], 6)
        self.check_status(self.command("finish", 3))
        self.assertIsNone(self.week()["timer"])
        self.assertEqual(self.week()["total_seconds"], 0)
        self.assertEqual(self.week(SUNDAY)["entries"], [{
            "id": self.entry_id, "day": SUNDAY, "activity": "mock", "seconds": 6, "source": "timer",
        }])
        self.check_status(self.entry(MONDAY, 11, "review"))
        self.check_status(self.command("finish", 3), 409)
        self.assertEqual(self.week(SUNDAY)["total_seconds"], 0)
        self.assertEqual(self.week()["entries"], [{
            "id": self.entry_id, "day": MONDAY, "activity": "review", "seconds": 11, "source": "timer",
        }])

    def test_stale_actions_and_entry_id_collisions_preserve_timer(self):
        self.check_status(self.command("start", 0, activity="practice"))
        self.check_status(self.command("start", 0, activity="practice"), 409)
        self.check_status(self.entry(SUNDAY, 12), 409)
        self.check_status(self.command("pause", 1, id=str(uuid4())), 409)
        self.check_status(self.command("resume", 1), 409)
        self.check_status(self.command("pause", 1))
        self.check_status(self.command("pause", 1), 409)
        self.check_status(self.command("finish", 1), 409)
        self.check_status(self.command("pause", 2), 409)
        self.clock.return_value += 30 * SECOND
        self.check_status(self.command("finish", 2))
        self.check_status(self.command("start", 0, activity="theory"), 409)
        self.assertEqual(self.week(SUNDAY)["total_seconds"], 1)
        self.entry_id = str(uuid4())
        self.check_status(self.entry(SUNDAY, 12))
        self.check_status(self.command("start", 0, activity="mock"), 409)

    def test_concurrent_start_and_finish_have_one_winner(self):
        def race(action, version, ids, **extra):
            barrier = Barrier(len(ids))

            def post(timer_id):
                barrier.wait(timeout=5)
                return self.command(action, version, id=timer_id, **extra).status_code

            with ThreadPoolExecutor(max_workers=len(ids)) as pool:
                return list(pool.map(post, ids))

        ids = [str(uuid4()) for _ in range(3)]
        starts = race("start", 0, ids, activity="theory")
        self.assertCountEqual(starts, [204, 409, 409])
        winner = ids[starts.index(204)]
        self.assertEqual(self.week()["timer"]["id"], winner)
        self.clock.return_value += 3 * SECOND
        self.assertCountEqual(race("finish", 1, [winner] * 3), [204, 409, 409])
        week = self.week()
        self.assertEqual([row["id"] for row in week["entries"]], [winner])
        self.assertEqual(week["total_seconds"], 3)

    def test_upgrade_preserves_earlier_submission(self):
        path = self.path.with_name("old.sqlite3")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)")
            for version in (1, 2, 3):
                script = next(migrations.glob(f"{version:03d}_*.sql"))
                db.executescript(script.read_text(encoding="utf-8"))
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
        task_id = exam_store.today(path)["task"]["id"]
        attempt_id = exam_store.submit(path, task_id, {"q1": "a"})["attempt_id"]
        before = exam_store.attempt(path, attempt_id)
        with TestClient(create_app(path, seed_demo=False)) as upgraded:
            self.assertEqual(upgraded.get(f"/api/attempts/{attempt_id}").json(), before)
            self.assertEqual(upgraded.get(URL).json()["entries"], [])
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
