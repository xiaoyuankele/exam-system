import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_bank import archive
from backend.tests.test_exam_sessions import picture
from backend.tests.test_performance import DECISION


class PaperToolTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.path = Path(folder) / "test.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))
        batch = self.client.post("/api/bank/imports/preview", content=archive(),
                                 headers={"Content-Type": "application/zip"}).json()
        self.client.post(f"/api/bank/imports/{batch['id']}/commit").raise_for_status()
        self.ids = [q["id"] for q in self.client.get("/api/bank/questions").json()["questions"]]
        self.base = self.create("paper")
        self.page = self.base + "/pages/" + str(uuid4())
        self.initial = self.client.put(self.page, content=picture()).json()["revision"]

    def create(self, kind):
        response = self.client.post("/api/bank/practices", json={"question_ids": self.ids, "kind": kind})
        return "/api/tasks/" + response.json()["task_id"]

    def test_ocr_ignores_ambiguous_duplicate_foreign_and_existing_choices(self):
        url = self.page + "/recognize"
        text = "第 1 题：B\n2. A\n2. D\n3. C\n4 A/B"
        with patch("backend.paper.recognize_text", return_value=text) as ocr:
            result = self.client.post(url)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json(), {"text": text, "candidates": [
                {"question_id": self.ids[0], "option_id": "B"},
            ]})
            self.assertEqual(self.client.get(self.base + "/decisions").json(), {"decisions": []})
            saved = self.client.put(self.base + "/decisions/" + self.ids[0], json=DECISION).json()
            ocr.return_value = "1. B\n2. C"
            self.assertEqual(self.client.post(url).json()["candidates"], [
                {"question_id": self.ids[1], "option_id": "C"},
            ])
            self.assertEqual(self.client.get(self.base + "/decisions").json(), {"decisions": [saved]})
            for raw in ("2. A/B", "2. C\n2. ?", "2. B 备注", "2. Z", "10. C"):
                ocr.return_value = raw
                self.assertEqual(self.client.post(url).json(), {"text": raw, "candidates": []})

    def test_ocr_missing_runtime_and_page_ownership(self):
        other = self.create("paper")
        with patch("backend.paper.recognize_text", side_effect=OSError("unavailable")) as ocr:
            response = self.client.post(self.page.replace(self.base, other) + "/recognize")
            self.assertEqual(response.status_code, 404)
            ocr.assert_not_called()
            unavailable = self.client.post(self.page + "/recognize")
            self.assertEqual(unavailable.status_code, 503)
            self.assertIn("手动", unavailable.json()["message"])

    def test_replacement_during_recognition_invalidates_old_candidates(self):
        def replace_page(raw):
            self.client.delete(self.page, params={"base_revision": self.initial}).raise_for_status()
            self.client.put(self.page, content=picture("JPEG")).raise_for_status()
            return "1. B"

        with patch("backend.paper.recognize_text", side_effect=replace_page):
            response = self.client.post(self.page + "/recognize")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["code"], "page_changed")
        self.assertEqual(self.client.get(self.base + "/decisions").json(), {"decisions": []})

    def test_transfer_is_off_by_default_and_unavailable_without_lan(self):
        with patch.dict(os.environ, EXAM_TRANSFER_HOST="0.0.0.0"):
            response = self.client.post(self.base + "/transfer")
            self.assertEqual(response.status_code, 503)
            self.assertIn("手动", response.json()["message"])
        self.assertEqual(self.client.post(self.create("practice") + "/transfer").status_code, 409)
        self.client.put(self.base + "/submission", json={"answers": {}}).raise_for_status()
        self.assertEqual(self.client.post(self.base + "/transfer").status_code, 409)

    def test_regions_reject_stale_edit_and_delete_but_allow_identical_retry(self):
        def read_page():
            return self.client.get(self.base + "/pages").json()["pages"][0]

        url = self.page + "/regions"
        mark = {"question_id": self.ids[0], "x": 0, "y": 0, "width": 1, "height": 1, "note": "第一处"}
        initial = {"regions": [mark], "base_revision": self.initial}
        first = self.client.put(url, json=initial).json()
        stale = self.client.put(url, json={"regions": [], "base_revision": self.initial})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.client.delete(self.page, params={"base_revision": self.initial}).status_code, 409)
        self.assertEqual(self.client.put(url, json=initial).json(), first)
        second = {"base_revision": first["revision"], "regions": [{**mark, "note": "新批注"}]}
        updated = self.client.put(url, json=second).json()
        self.assertNotEqual(first["revision"], updated["revision"])
        self.assertEqual(self.client.put(url, json=second).json(), updated)
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(other.put(url, json={**second, "regions": [mark]}).status_code, 409)
            self.assertEqual(other.delete(self.page, params={"base_revision": first["revision"]}).status_code, 409)
        self.assertEqual(read_page(), updated)
        self.assertEqual(self.client.delete(self.page, params={"base_revision": updated["revision"]}).status_code, 204)

    def test_simultaneous_edits_from_the_same_page_have_one_winner(self):
        mark = {"question_id": self.ids[0], "x": .5, "y": 0, "width": .5, "height": 1}
        def write(note):
            return self.client.put(self.page + "/regions", json={
                "base_revision": self.initial, "regions": [{**mark, "note": note}],
            })

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(write, ["甲", "乙"]))
        self.assertCountEqual([r.status_code for r in responses], [200, 409])
        saved = next(r.json() for r in responses if r.status_code == 200)
        self.assertEqual(self.client.get(self.base + "/pages").json()["pages"], [saved])
        self.client.put(self.base + "/submission", json={"answers": {}}).raise_for_status()
        body = {"regions": saved["regions"], "base_revision": saved["revision"]}
        self.assertEqual(self.client.put(self.page + "/regions", json=body).status_code, 409)
        self.assertEqual(self.client.delete(self.page, params={"base_revision": saved["revision"]}).status_code, 409)

    def test_clear_and_recreate_never_reuse_an_old_page_revision(self):
        url = self.page + "/regions"
        mark = {"question_id": self.ids[0], "x": 0, "y": 0, "width": 1, "height": 1}
        first = {"regions": [mark], "base_revision": self.initial}
        self.assertEqual(self.client.put(url, json={"regions": [mark]}).status_code, 422)
        self.assertEqual(self.client.delete(self.page).status_code, 422)
        marked = self.client.put(url, json=first).json()
        clear = {"regions": [], "base_revision": marked["revision"]}
        cleared = self.client.put(url, json=clear).json()
        self.assertNotEqual(cleared["revision"], self.initial)
        self.assertEqual(self.client.put(url, json=first).status_code, 409)
        self.assertEqual(self.client.put(url, json=clear).json(), cleared)
        old = {"base_revision": cleared["revision"]}
        self.assertEqual(self.client.delete(self.page, params=old).status_code, 204)
        new = self.client.put(self.page, content=picture("JPEG")).json()
        self.assertNotIn(new["revision"], (self.initial, marked["revision"], cleared["revision"]))
        self.assertEqual(self.client.delete(self.page, params=old).status_code, 409)
        self.assertEqual(self.client.get(self.page).content, picture("JPEG"))
