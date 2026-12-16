import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier

from fastapi.testclient import TestClient

from backend.main import create_app


class AttemptApiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db_path = Path(directory) / "exam.sqlite3"
        self.client = self.enterContext(self.open_client())
        self.task = self.client.get("/api/tasks/today").json()["task"]
        self.submission_url = f"/api/tasks/{self.task['id']}/submission"

    def open_client(self):
        return TestClient(create_app(db_path=self.db_path, seed_demo=True))

    def submit(self, answers):
        return self.client.put(self.submission_url, json={"answers": answers})

    def detail(self, attempt_id):
        response = self.client.get(f"/api/attempts/{attempt_id}")
        self.assertEqual(response.status_code, 200)
        return response.json()

    def assert_error(self, response, status):
        self.assertEqual(response.status_code, status, response.text)
        body = response.json()
        self.assertEqual(set(body), {"code", "message"})
        for value in body.values():
            self.assertIsInstance(value, str)
            self.assertTrue(value.strip())

    def test_openapi_export_matches_running_app(self):
        export = Path(__file__).resolve().parents[1] / "openapi.json"
        self.assertEqual(
            json.loads(export.read_text(encoding="utf-8")),
            self.client.get("/openapi.json").json(),
        )

    def test_unseeded_today_is_empty(self):
        db_path = self.db_path.with_name("empty.sqlite3")
        with TestClient(create_app(db_path=db_path, seed_demo=False)) as client:
            response = client.get("/api/tasks/today")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"task": None})

    def test_task_and_image_visibility(self):
        self.assertIsNone(self.task.get("attempt_id"))
        self.assertTrue(self.task["title"])
        text_question, illustrated = self.task["questions"]
        for question in (text_question, illustrated):
            self.assertTrue({"id", "stem", "options", "images"} <= question.keys())
            self.assertNotIn("correct_option_id", question)
            for option in question["options"]:
                self.assertTrue({"id", "text"} <= option.keys())
                self.assertNotIn("is_correct", option)
        self.assertEqual(text_question["images"], [])
        (image,) = illustrated["images"]
        self.assertTrue(image["alt"])
        response = self.client.get(image["url"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "image/png")
        fixture = Path(__file__).resolve().parents[1] / "fixtures" / "dot-groups.png"
        self.assertEqual(response.content, fixture.read_bytes())
        self.assert_error(self.client.get(
            f"/api/questions/{text_question['id']}/images/{image['id']}"
        ), 404)
        self.assert_error(self.client.get(
            f"/api/questions/{illustrated['id']}/images/missing"
        ), 404)

    def test_omitted_answer_is_zero_and_result_survives_restart(self):
        response = self.submit({"q2": "b"})
        self.assertEqual(response.status_code, 200)
        attempt_id = response.json()["attempt_id"]
        self.assertIsInstance(attempt_id, str)
        saved = self.detail(attempt_id)
        self.assertIsInstance(saved["local_review_available"], bool)
        self.assertEqual({key: value for key, value in saved.items() if key not in ("results", "local_review_available")}, {
            "id": attempt_id,
            "task_id": self.task["id"],
            "answers": {"q2": "b"},
            "score": 1,
            "max_score": 2,
            "written_total": 0,
            "written_count": 0,
            "written_pending": 0,
            "review": None,
            "review_status": "not_started",
            "review_error": None,
            "annotations": [],
            "decisions": [],
            "kind": "practice",
            "duration_seconds": None,
            "study_time_recorded": False,
            "study_time_overlap": False,
        })
        first, second = saved["results"]
        self.assertEqual(
            [(r["question_id"], r["correct_option_id"], r["outcome"]) for r in (first, second)],
            [("q1", "a", "unanswered"), ("q2", "b", "correct")],
        )
        self.assertIn("25", first["explanation"])
        self.assertIn("10", second["explanation"])
        self.assertEqual((first["explanation_images"], second["explanation_images"]), ([], []))
        # Old demo submissions saved the same version and answers without an explanation field.
        with sqlite3.connect(self.db_path) as db:
            row = db.execute("SELECT grading_snapshot_json FROM attempts WHERE id=?", (attempt_id,)).fetchone()
            snapshot = json.loads(row[0])
            for question in snapshot["questions"]:
                del question["explanation"]
            db.execute("UPDATE attempts SET grading_snapshot_json=? WHERE id=?", (json.dumps(snapshot), attempt_id))
        with self.open_client() as restarted:
            today = restarted.get("/api/tasks/today").json()["task"]
            self.assertEqual(today["id"], self.task["id"])
            self.assertEqual(today["attempt_id"], attempt_id)
            self.assertEqual(today["questions"], self.task["questions"])
            self.assertEqual(restarted.get(f"/api/attempts/{attempt_id}").json(), saved)
            retry = restarted.put(self.submission_url, json={"answers": saved["answers"]})
            self.assertEqual(retry.json(), {"attempt_id": attempt_id})

    def test_empty_submission_scores_zero(self):
        response = self.submit({})
        self.assertEqual(response.status_code, 200)
        result = self.detail(response.json()["attempt_id"])
        self.assertEqual((result["answers"], result["score"], result["max_score"]), ({}, 0, 2))

    def test_wrong_answer_scores_zero(self):
        result = self.submit({"q1": "c", "q2": "d"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(self.detail(result.json()["attempt_id"])["score"], 0)

    def test_answer_order_does_not_change_submission_identity(self):
        first = self.submit({"q1": "a", "q2": "b"})
        retry = self.submit({"q2": "b", "q1": "a"})
        self.assertEqual((first.status_code, retry.status_code), (200, 200))
        self.assertEqual(first.json(), retry.json())
        attempt_id = first.json()["attempt_id"]
        self.assertEqual(self.detail(attempt_id)["score"], 2)
        self.assert_error(self.submit({"q1": "a"}), 409)
        self.assertEqual(self.detail(attempt_id)["answers"], {"q1": "a", "q2": "b"})

    def test_invalid_submission_does_not_consume_task(self):
        bodies = [
            {},
            {"answers": None},
            {"answers": []},
            {"answers": {"missing": "a"}},
            {"answers": {"q1": "missing"}},
            {"answers": {"q1": 1}},
            {"answers": {"q1": None}},
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.assert_error(self.client.put(self.submission_url, json=body), 422)
        malformed = self.client.put(
            self.submission_url, content=b"{", headers={"Content-Type": "application/json"}
        )
        self.assert_error(malformed, 422)
        self.assertIsNone(self.client.get("/api/tasks/today").json()["task"].get("attempt_id"))
        self.assertEqual(self.submit({"q1": "a"}).status_code, 200)

    def test_unknown_task_and_attempt_use_error_envelope(self):
        response = self.client.put("/api/tasks/missing/submission", json={"answers": {}})
        self.assert_error(response, 404)
        self.assert_error(self.client.get("/api/attempts/missing"), 404)

    def race(self, payloads):
        barrier = Barrier(len(payloads))

        def put(answers):
            barrier.wait(timeout=10)
            return self.submit(answers)

        with ThreadPoolExecutor(max_workers=len(payloads)) as pool:
            return list(pool.map(put, payloads))

    def test_concurrent_identical_submissions_return_one_id(self):
        responses = self.race([{"q1": "a"}] * 5)
        for response in responses:
            self.assertEqual(response.status_code, 200)
        ids = {response.json()["attempt_id"] for response in responses}
        self.assertEqual(len(ids), 1)
        self.assertEqual(self.client.get("/api/tasks/today").json()["task"]["attempt_id"], ids.pop())

    def test_concurrent_different_submissions_preserve_winner(self):
        payloads = [{"q1": "a"}, {"q2": "d"}]
        responses = self.race(payloads)
        statuses = [response.status_code for response in responses]
        self.assertCountEqual(statuses, [200, 409])
        winner = statuses.index(200)
        self.assert_error(responses[1 - winner], 409)
        saved = self.detail(responses[winner].json()["attempt_id"])
        self.assertEqual(saved["answers"], payloads[winner])
        self.assertEqual(saved["score"], 1 if winner == 0 else 0)
