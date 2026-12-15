import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_bank import MARKDOWN, archive


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory) / "practice.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.path)))
        paper = MARKDOWN.replace(
            '<p>请选择第一种图案。</p>\n<p><img src="../90-图片/题干.png" /></p>',
            '<p>甲😀<img src="../90-图片/题干.png" />乙方</p>',
        )
        preview = self.client.post("/api/bank/imports/preview", content=archive(paper),
                                   headers={"Content-Type": "application/zip"})
        self.assertEqual(preview.json()["issues"], [])
        self.client.post(f"/api/bank/imports/{preview.json()['id']}/commit").raise_for_status()
        questions = self.client.get("/api/bank/questions").json()["questions"]
        self.qid = questions[0]["id"]
        self.other_qid = questions[1]["id"]
        self.task_id = self.new_practice()
        self.url = f"/api/tasks/{self.task_id}/annotations"
        self.mark = {"question_id": self.qid, "target": "stem", "option_id": None,
                     "start": 14, "end": 16, "quote": "乙方", "note": ""}

    def new_practice(self):
        response = self.client.post("/api/bank/practices", json={"question_ids": [self.qid]})
        response.raise_for_status()
        return response.json()["task_id"]

    def put(self, mark_id, payload):
        return self.client.put(f"{self.url}/{mark_id}", json=payload)

    def save(self, mark_id, payload):
        response = self.put(mark_id, payload)
        self.assertEqual(response.status_code, 200, response.text)
        saved = {"id": mark_id, **payload}
        self.assertEqual(response.json(), saved)
        return saved

    def assert_error(self, response, status):
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(set(response.json()), {"code", "message"})

    def submit(self):
        response = self.client.put(f"/api/tasks/{self.task_id}/submission",
                                   json={"answers": {self.qid: "A"}})
        response.raise_for_status()
        return response.json()["attempt_id"]

    def test_utf16_offsets_include_full_image_marker(self):
        task = self.client.get(f"/api/tasks/{self.task_id}").json()["task"]
        self.assertEqual(task["questions"][0]["stem"], "甲😀[[image:1]]乙方")
        after_image = self.save("tail", self.mark)
        self.assertEqual(self.save("tail", self.mark), after_image)
        emoji = self.save("emoji", {**self.mark, "start": 1, "end": 3, "quote": "😀"})
        across = self.save("across", {**self.mark, "start": 1, "end": 15,
                                     "quote": "😀[[image:1]]乙", "note": "对照图表"})
        self.assertCountEqual(self.client.get(self.url).json()["annotations"], [emoji, across, after_image])

    def test_bad_ranges_targets_and_foreign_questions_are_rejected(self):
        invalid = [
            {"question_id": self.other_qid},
            {"start": 1, "end": 2, "quote": "😀"},
            {"start": 2, "end": 3, "quote": "😀"},
            {"start": 4, "end": 5, "quote": "["},
            {"start": 0, "end": 4, "quote": "甲😀["},
            {"start": 16, "end": 20, "quote": ""},
            {"start": 14, "end": 14, "quote": ""},
            {"start": 15, "end": 14, "quote": ""},
            {"start": True, "end": 3, "quote": "😀"},
            {"start": None},
            {"start": None, "end": None},
            {"quote": "甲方"},
            {"option_id": "A"},
            {"target": "option", "option_id": "missing"},
            {"target": "option", "option_id": None},
            {"target": "material"},
        ]
        for fields in invalid:
            with self.subTest(fields=fields):
                self.assert_error(self.put("invalid", {**self.mark, **fields}), 422)
        malformed = json.dumps({**self.mark, "note": chr(0xd800)})
        response = self.client.put(f"{self.url}/invalid", content=malformed,
                                   headers={"Content-Type": "application/json"})
        self.assert_error(response, 422)
        self.assertEqual(self.client.get(self.url).json(), {"annotations": []})
        self.assert_error(self.client.get("/api/tasks/missing/annotations"), 404)

    def test_image_option_note_edits_then_locks_and_survives_restart(self):
        image = {**self.mark, "target": "option", "option_id": "B",
                 "start": None, "end": None, "quote": ""}
        self.save("image", image)
        note = {**image, "note": "排除这个图，选择 A。"}
        expected = self.save("image", note)
        self.save("image", note)
        self.assert_error(self.put("image", {**image, "option_id": "A"}), 409)
        with TestClient(create_app(self.path)) as reopened:
            self.assertEqual(reopened.get(self.url).json(), {"annotations": [expected]})
        attempt_id = self.submit()
        self.assertEqual(self.submit(), attempt_id)
        self.assert_error(self.put("image", note), 409)
        self.assert_error(self.put("late", self.mark), 409)
        self.assert_error(self.client.delete(self.url + "/image"), 409)
        with TestClient(create_app(self.path)) as reopened:
            saved = reopened.get(f"/api/attempts/{attempt_id}").json()
            self.assertEqual(saved["annotations"], [expected])
            self.assertEqual(saved["answers"], {self.qid: "A"})
            self.assertEqual((saved["score"], saved["max_score"]), (1, 1))

    def test_two_practices_of_same_question_keep_separate_notes_and_deletes(self):
        option = {**self.mark, "target": "option", "option_id": "C",
                  "start": 0, "end": 1, "quote": "红", "note": "待定"}
        self.save("same", option)
        other_url = f"/api/tasks/{self.new_practice()}/annotations"
        self.assertEqual(self.client.get(other_url).json(), {"annotations": []})
        second = self.client.put(f"{other_url}/same", json={**option, "note": "这次排除"})
        self.assertEqual(second.status_code, 200)
        for _ in range(2):
            response = self.client.delete(f"{self.url}/same")
            self.assertEqual((response.status_code, response.content), (204, b""))
        self.assertEqual(self.client.get(self.url).json(), {"annotations": []})
        self.assertEqual(self.client.get(other_url).json(), {"annotations": [second.json()]})

    def test_simultaneous_save_and_submit_freeze_the_committed_state(self):
        barrier = Barrier(2)

        def save():
            barrier.wait(timeout=5)
            return self.put("last", self.mark)

        def finish():
            barrier.wait(timeout=5)
            return self.submit()

        with ThreadPoolExecutor(max_workers=2) as pool:
            write = pool.submit(save)
            submission = pool.submit(finish)
            response = write.result()
            attempt_id = submission.result()
        self.assertIn(response.status_code, (200, 409), response.text)
        expected = [response.json()] if response.status_code == 200 else []
        saved = self.client.get(f"/api/attempts/{attempt_id}").json()
        self.assertEqual(saved["annotations"], expected)
        self.assertEqual(self.client.get(self.url).json(), {"annotations": expected})
        self.assert_error(self.put("after", self.mark), 409)
