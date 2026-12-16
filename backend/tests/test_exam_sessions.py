import io
import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend import exam_store
from backend.main import create_app
from backend.tests.test_bank import PAPER, archive
from backend.tests.test_learning import ARCHIVE, ENTRY
from backend.tests.test_performance import DECISION


def picture(fmt="PNG"):
    data = io.BytesIO()
    Image.new("RGB", (60, 80), "white").save(data, format=fmt)
    return data.getvalue()


class ExamSessionTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.path = Path(folder) / "exam.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))
        preview = self.ok(self.client.post("/api/bank/imports/preview", content=archive(),
                                           headers={"Content-Type": "application/zip"}))
        self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))
        self.ids = [q["id"] for q in self.ok(self.client.get("/api/bank/questions"))["questions"]]

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def task(self, kind):
        body = {"question_ids": self.ids, "kind": kind}
        if kind == "mock":
            body["duration_minutes"] = 1
        task_id = self.ok(self.client.post("/api/bank/practices", json=body))["task_id"]
        return f"/api/tasks/{task_id}"

    def test_first_submission_checks_all_versions_then_replays_by_answers(self):
        base = self.task("practice")
        q1, q2 = self.ids
        self.ok(self.client.put(f"{base}/decisions/{q1}", json=DECISION))
        first = {"answers": {q1: "A"}, "decision_versions": {q1: 1}}
        with TestClient(create_app(self.path, seed_demo=False)) as second:
            self.ok(second.put(f"{base}/decisions/{q1}", json={**DECISION, "note": "另一窗口", "version": 1}))
            stale = self.client.put(base + "/submission", json=first)
            self.assertEqual((stale.status_code, stale.json()["code"]), (409, "stale_decision"))
            self.ok(second.put(f"{base}/decisions/{q2}", json={**DECISION, "version": 0}))
            changed = self.client.put(base + "/submission", json={**first, "decision_versions": {q1: 2}})
            self.assertEqual((changed.status_code, changed.json()["code"]), (409, "stale_decision"))
        self.assertIsNone(self.ok(self.client.get(base))["task"]["attempt_id"])
        for invalid in (0, -1, 1.1, True, "1"):
            body = {**first, "decision_versions": {q1: invalid}}
            self.assertEqual(self.client.put(base + "/submission", json=body).status_code, 422)
        latest = {**first, "decision_versions": {q1: 2, q2: 1}}
        saved = self.ok(self.client.put(base + "/submission", json=latest))
        self.assertEqual(self.ok(self.client.put(base + "/submission", json=first)), saved)
        self.assertEqual(self.ok(self.client.put(base + "/submission", json={"answers": {q1: "A"}})), saved)
        self.assertEqual(self.client.get("/api/attempts").json()["attempts"][0]["score"], 1)

    def test_expired_mock_freezes_saved_selection_before_late_submit(self):
        base = self.task("mock")
        start = self.ok(self.client.get(base))["task"]
        qid = self.ids[0]
        self.ok(self.client.put(f"{base}/decisions/{qid}", json=DECISION))
        self.assertEqual(self.ok(self.client.get("/api/tasks/open"))["tasks"][0]["answered"], 1)
        deadline = datetime.fromisoformat(start["deadline"])
        with patch("backend.exam_store.utc_now", return_value=deadline + timedelta(days=1)):
            self.assertEqual(self.client.put(f"{base}/decisions/{qid}", json=DECISION).status_code, 409)
            self.assertEqual(self.ok(self.client.get("/api/tasks/open"))["tasks"], [])
            attempt_id = self.ok(self.client.get(base))["task"]["attempt_id"]
            detail = self.ok(self.client.get(f"/api/attempts/{attempt_id}"))
            self.assertEqual((detail["answers"], detail["score"], detail["duration_seconds"]), ({qid: "A"}, 1, 60))
            self.assertEqual(self.client.put(base + "/submission", json={"answers": {qid: "B"}}).status_code, 409)
            retry = self.client.put(base + "/submission", json={"answers": {qid: "A"}, "decision_versions": {}})
            self.assertEqual(self.ok(retry)["attempt_id"], attempt_id)
            history, = self.ok(self.client.get("/api/attempts"))["attempts"]
            self.assertEqual(datetime.fromisoformat(history["submitted_at"]), deadline)

    def test_expiration_after_closing_app_uses_the_original_deadline_and_only_saved_answers(self):
        start = datetime(2026, 12, 1, 15, 59, 45, tzinfo=timezone.utc)
        with patch("backend.exam_store.utc_now", return_value=start):
            base = self.task("mock")
            qid = self.ids[0]
            self.ok(self.client.put(base + "/decisions/" + qid, json=DECISION))
            note = {"question_id": qid, "target": "stem", "option_id": None,
                    "start": None, "end": None, "quote": "", "note": "保留"}
            self.ok(self.client.put(base + "/annotations/a", json=note))
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(days=2)):
            with TestClient(create_app(self.path, seed_demo=False)) as other:
                rows = self.ok(other.get("/api/performance"))["rows"]
                self.assertEqual([r["kind"] for r in rows], ["mock", "mock"])
                self.assertEqual([r["outcome"] for r in rows], ["correct", "unanswered"])
                self.assertEqual(other.delete(base + "/annotations/a").status_code, 409)
                detail = self.ok(other.get("/api/attempts/" + rows[0]["attempt_id"]))
                self.assertEqual(detail["annotations"][0]["note"], "保留")
                self.assertEqual(detail["duration_seconds"], 60)
                self.assertEqual(self.ok(other.get("/api/tasks/open"))["tasks"], [])

    def test_concurrent_deadline_writes_and_readers_create_one_result(self):
        base = self.task("mock")
        qid = self.ids[0]
        self.ok(self.client.put(base + "/decisions/" + qid, json=DECISION))
        deadline = datetime.fromisoformat(self.ok(self.client.get(base))["task"]["deadline"])
        late = {**DECISION, "choices": ["C", "A", "D"], "selected": "D", "version": 1}
        calls = [
            lambda: self.client.put(base + "/decisions/" + qid, json=late),
            lambda: self.client.put(base + "/submission", json={"answers": {qid: "D"}}),
            lambda: self.client.put(base + "/submission", json={"answers": {qid: "A"}}),
            lambda: self.client.get("/api/attempts"),
            lambda: self.client.get("/api/performance"),
            lambda: self.client.get(base),
        ]
        with patch("backend.exam_store.utc_now", return_value=deadline), ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda call: call(), calls))
        self.assertEqual([r.status_code for r in results], [409, 409, 200, 200, 200, 200])
        attempt_id = results[2].json()["attempt_id"]
        self.assertEqual(results[5].json()["task"]["attempt_id"], attempt_id)
        self.assertEqual([a["id"] for a in results[3].json()["attempts"]], [attempt_id])
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM attempts").fetchone()[0], 1)

    def test_early_mock_records_only_on_request_and_preserves_corrected_time(self):
        start = datetime.now(timezone.utc) - timedelta(minutes=3)
        timer = str(uuid4())
        with patch("backend.study_time.time_ns", return_value=int(start.timestamp() * 10**9)):
            self.client.post("/api/study-time/timer", json={
                "id": timer, "action": "start", "version": 0, "activity": "mock",
            }).raise_for_status()
        with patch("backend.exam_store.utc_now", return_value=start):
            base = self.task("mock")
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(seconds=23)):
            attempt_id = self.ok(self.client.put(base + "/submission", json={"answers": {}}))["attempt_id"]
        url = f"/api/attempts/{attempt_id}"
        detail = self.ok(self.client.get(url))
        self.assertEqual(detail["duration_seconds"], 23)
        self.assertTrue(detail["study_time_overlap"])
        self.assertFalse(detail["study_time_recorded"])
        day = start.astimezone().date().isoformat()
        ledger = f"/api/study-time?day={day}"
        self.assertEqual(self.ok(self.client.get(ledger))["entries"], [])
        with ThreadPoolExecutor(max_workers=4) as pool:
            statuses = list(pool.map(lambda _: self.client.put(url + "/study-time").status_code, range(4)))
        self.assertEqual(statuses, [204] * 4)
        entry, = self.ok(self.client.get(ledger))["entries"]
        self.assertEqual((entry["seconds"], entry["activity"]), (23, "mock"))
        self.assertTrue(self.ok(self.client.get(url))["study_time_recorded"])
        self.client.put(f"/api/study-time/entries/{entry['id']}",
                        json={"day": day, "activity": "mock", "seconds": 19}).raise_for_status()
        self.client.put(url + "/study-time").raise_for_status()
        self.assertEqual(self.ok(self.client.get(ledger))["total_seconds"], 19)

    def test_expired_mock_settles_before_same_day_seen_archive(self):
        start = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)
        with patch("backend.exam_store.utc_now", return_value=start):
            base = self.task("mock")
            self.ok(self.client.put(f"{base}/decisions/{self.ids[0]}", json=DECISION))
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(seconds=70)):
            entry = {**ENTRY, "question_refs": [{"paper": PAPER, "qid": "90001", "seen": True}]}
            body = {**ARCHIVE, "day": start.astimezone().date().isoformat(), "entries": [entry]}
            preview = self.ok(self.client.post("/api/learning/imports/preview", json=body))
            self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))
            first = self.ok(self.client.get("/api/performance"))["rows"][0]
            self.assertEqual((first["mode"], first["outcome"]), ("independent", "correct"))

    def test_learning_selection_cannot_reuse_a_question_after_deadline(self):
        entry = {**ENTRY, "question_refs": [{"paper": PAPER, "qid": "90001", "seen": False}]}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [entry]}))
        self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        base = self.task("mock")
        deadline = datetime.fromisoformat(self.ok(self.client.get(base))["task"]["deadline"])
        with patch("backend.exam_store.utc_now", return_value=deadline):
            self.assertEqual(self.client.post(f"/api/learning/concepts/{concept['id']}/practice").status_code, 409)
            self.assertIn("未见过", self.ok(self.client.get("/api/tasks/today"))["learning"]["reason"])
            concept, = self.ok(self.client.get("/api/learning"))["concepts"]
            self.assertEqual((concept["suggestion"]["action"], concept["practices"]), ("link", []))
            self.assertEqual(len(self.ok(self.client.get("/api/attempts"))["attempts"]), 1)

    def test_registration_of_overlapping_mock_intervals_is_atomic(self):
        start = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)
        bases = []
        for offset in (0, 15):
            with patch("backend.exam_store.utc_now", return_value=start + timedelta(seconds=offset)):
                bases.append(self.task("mock"))
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(seconds=90)):
            ids = [self.ok(self.client.get(base))["task"]["attempt_id"] for base in bases]
        urls = [f"/api/attempts/{attempt_id}" for attempt_id in ids]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda url: self.client.put(url + "/study-time"), urls))
        self.assertCountEqual([r.status_code for r in results], [204, 409])
        winner = next(i for i, response in enumerate(results) if response.status_code == 204)
        self.assertEqual(self.client.put(urls[winner] + "/study-time").status_code, 204)
        self.assertTrue(self.ok(self.client.get(urls[1 - winner]))["study_time_overlap"])
        day = start.astimezone().date().isoformat()
        self.assertEqual(self.ok(self.client.get(f"/api/study-time?day={day}"))["total_seconds"], 60)
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(seconds=60 + winner * 15)):
            subsequent = self.task("mock")
        with patch("backend.exam_store.utc_now", return_value=start + timedelta(minutes=5)):
            third = self.ok(self.client.get(subsequent))["task"]["attempt_id"]
        self.assertEqual(self.client.put(f"/api/attempts/{third}/study-time").status_code, 204)

    def test_durations_limits_and_ordinary_tasks(self):
        for kind, minutes in [("mock", 0), ("mock", 301), ("mock", True), ("paper", 90), ("practice", 10)]:
            r = self.client.post("/api/bank/practices", json={
                "question_ids": self.ids, "kind": kind, "duration_minutes": minutes,
            })
            self.assertEqual(r.status_code, 422)
        base = self.task("practice")
        task = self.ok(self.client.get(base))["task"]
        self.assertIsNone(task["deadline"])
        self.assertTrue(all("correct_option_id" not in q for q in task["questions"]))
        self.assertEqual(self.client.put(base + "/pages/" + str(uuid4()), content=picture()).status_code, 409)
        attempt = self.ok(self.client.put(base + "/submission", json={"answers": {}}))["attempt_id"]
        self.assertEqual(self.client.put(f"/api/attempts/{attempt}/study-time").status_code, 409)

    def test_new_full_papers_use_original_order_and_open_list_tracks_drafts(self):
        for kind in ("practice", "mock", "paper"):
            response = self.ok(self.client.post("/api/bank/practices", json={
                "question_ids": self.ids[::-1], "kind": kind,
            }))
            base = "/api/tasks/" + response["task_id"]
            task = self.ok(self.client.get(base))["task"]
            self.assertEqual([q["number"] for q in task["questions"]], [1, 2])
            self.assertIsNotNone(datetime.fromisoformat(task["server_now"]).tzinfo)
            self.ok(self.client.put(base + "/decisions/" + self.ids[0], json=DECISION))
            pending, = self.ok(self.client.get("/api/tasks/open"))["tasks"]
            self.assertEqual((pending["kind"], pending["answered"], pending["total"]), (kind, 1, 2))
            self.ok(self.client.put(base + "/submission", json={"answers": {}}))
            self.assertEqual(self.ok(self.client.get("/api/tasks/open"))["tasks"], [])
            self.assertEqual(self.ok(self.client.get("/api/attempts"))["attempts"][0]["kind"], kind)
            self.assertEqual(self.ok(self.client.get("/api/performance"))["rows"][0]["kind"], kind)

    def test_upgrade_007_and_reopen_keep_old_grade_decision_and_active_timer(self):
        path = self.path.with_name("legacy.sqlite")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        timer_id = str(uuid4())
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 8):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            db.execute("INSERT INTO tasks(id, title) VALUES ('old', '旧练习')")
            db.execute("INSERT INTO task_questions VALUES ('old', 'q1', 0, 1)")
            draft = {**DECISION, "excluded": [], "uncertain": [], "choices": ["a"], "selected": "a"}
            db.execute("INSERT INTO task_decisions VALUES ('old', 'q1', ?, 1)", (json.dumps(draft),))
            db.execute("""
                INSERT INTO study_entries(id, day, activity, source, running_since_ns, version)
                VALUES (?, date('now','localtime'), 'practice', 'timer', ?, 1)
            """, (timer_id, int(datetime.now().timestamp() * 10**9)))
        task = exam_store.today(path)["task"]["id"]
        attempt = exam_store.submit(path, task, {"q1": "a"})["attempt_id"]
        old = exam_store.attempt(path, attempt)
        for _ in range(2):
            with TestClient(create_app(path, seed_demo=False)) as client:
                self.assertEqual(self.ok(client.get(f"/api/attempts/{attempt}")), old)
                pending, = self.ok(client.get("/api/tasks/open"))["tasks"]
                self.assertEqual((pending["kind"], pending["answered"], pending["deadline"]), ("practice", 1, None))
                self.assertEqual(self.ok(client.get("/api/tasks/old/decisions"))["decisions"][0]["selected"], "a")
                self.assertEqual(self.ok(client.get("/api/study-time"))["timer"]["id"], timer_id)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(db.execute("SELECT count(*) FROM timer_intervals").fetchone()[0], 1)

    def test_paper_page_retries_regions_and_freeze(self):
        base = self.task("paper")
        url = f"{base}/pages/{uuid4()}"
        raw = picture()
        page = self.ok(self.client.put(url, content=raw, params={"filename": "答卷.png"}))
        self.assertEqual(self.client.get(page["url"]).content, raw)
        regions = [{"question_id": qid, "x": 0, "y": 0, "width": 1, "height": 1, "note": "原稿"}
                   for qid in self.ids]
        updated = self.ok(self.client.put(url + "/regions", json={"regions": regions, "base_revision": page["revision"]}))
        self.assertEqual(updated["regions"], regions)
        self.assertEqual(self.ok(self.client.put(url, content=raw)), updated)
        self.ok(self.client.put(base + "/submission", json={"answers": {}}))
        version = {"base_revision": updated["revision"]}
        self.assertEqual(self.client.delete(url, params=version).status_code, 409)
        self.assertEqual(self.client.put(url + "/regions", json={"regions": [], **version}).status_code, 409)
        with TestClient(create_app(self.path, seed_demo=False)) as restarted:
            self.assertEqual(self.ok(restarted.get(base + "/pages"))["pages"], [updated])

    def test_photo_formats_limits_ownership_and_region_validation(self):
        target, other = self.task("paper"), self.task("paper")
        for fmt, mime in (("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")):
            page_id = str(uuid4())
            url = f"{target}/pages/{page_id}"
            other_url = f"{other}/pages/{page_id}"
            raw = picture(fmt)
            version = {"base_revision": self.ok(self.client.put(url, content=raw))["revision"]}
            result = self.client.get(url)
            self.assertEqual((result.headers["content-type"], result.content), (mime, raw))
            self.assertEqual(self.client.get(other_url).status_code, 404)
            self.assertEqual(self.client.delete(other_url, params=version).status_code, 404)
            self.assertEqual(self.client.put(other_url + "/regions", json={"regions": [], **version}).status_code, 404)
            self.assertEqual(self.client.put(url, content=picture("PNG" if fmt != "PNG" else "JPEG")).status_code, 409)
            self.assertEqual(self.client.delete(url, params=version).status_code, 204)
        invalid = target + "/pages/" + str(uuid4())
        for raw in (b"not an image", picture("JPEG")[:50], picture("GIF")):
            self.assertEqual(self.client.put(invalid, content=raw).status_code, 422)
        self.assertEqual(self.client.put(invalid, content=b"x" * (15 * 1024**2 + 1)).status_code, 413)
        with patch("backend.paper.MAX_PIXELS", 100):
            self.assertEqual(self.client.put(invalid, content=picture()).status_code, 413)
        initial = self.ok(self.client.put(invalid, content=picture()))
        region = {"question_id": self.ids[0], "x": 0, "y": 0, "width": .5, "height": .5, "note": ""}
        valid = {"regions": [region, {**region, "y": .5}], "base_revision": initial["revision"]}
        saved = self.ok(self.client.put(invalid + "/regions", json=valid))
        for edit in ({"x": .6}, {"y": -.1}, {"width": 0}, {"height": 1.1}, {"question_id": "other"}):
            body = {"regions": [{**region, **edit}], "base_revision": saved["revision"]}
            self.assertEqual(self.client.put(invalid + "/regions", json=body).status_code, 422)
        self.assertEqual(self.ok(self.client.get(target + "/pages"))["pages"][0]["regions"], valid["regions"])
