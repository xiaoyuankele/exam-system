"""The local archive skill and the learning inbox should agree on identity and authorship."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import create_app


SKILL = Path(__file__).resolve().parents[1] / "skills" / "exam-learning-archive"


class ArchiveFlowTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict("os.environ", {"EXAM_LEARNING_INBOX": str(self.root / "inbox")}))
        self.client = self.enterContext(TestClient(create_app(self.root / "notes.sqlite3", seed_demo=False)))
        self.am = json.loads((SKILL / "assets/example.json").read_text())
        self.am["entries"] = [self.am["entries"][0]]
        followup = dict(self.am["entries"][0], self_explanation="", question="为什么两个方向的增长率不同？")
        self.pm = dict(self.am, source_id="lesson-02", source="晚间追问", entries=[followup])

    def archive(self, docs, ok=True):
        result = subprocess.run(
            [sys.executable, str(SKILL / "scripts/archive.py"), "--output", str(self.root)],
            input=json.dumps(docs, ensure_ascii=False).encode("utf-8"), capture_output=True,
        )
        self.assertEqual(result.returncode, 0 if ok else 1, result.stderr.decode())

    def inbox(self):
        response = self.client.get("/api/learning/inbox")
        response.raise_for_status()
        return response.json()["files"]

    def test_selected_sources_reuse_one_concept_with_distinct_authorship(self):
        bundle = [self.am, self.pm, dict(self.am, day="2026-12-14")]
        self.archive(bundle)
        self.archive(bundle)
        self.assertEqual(len(list((self.root / "daily").glob("*.md"))), 2)
        self.assertEqual(len(list((self.root / "notes").glob("*.md"))), 3)
        self.assertEqual(self.client.get("/api/learning").json()["concepts"], [])
        files = self.inbox()
        self.assertEqual(len(files), 3)
        for item in files:
            preview = self.client.post("/api/learning/imports/preview", json=item["archive"]).json()
            self.assertFalse(preview["issues"])
            result = self.client.post(f"/api/learning/imports/{preview['id']}/commit")
            self.assertEqual(result.json()["added"], 1)
        self.archive(bundle)
        self.assertEqual(self.inbox(), [])
        concept, = self.client.get("/api/learning").json()["concepts"]
        self.assertEqual(len(concept["records"]), 3)
        evening, = [r for r in concept["records"] if r["source"] == "晚间追问"]
        self.assertEqual(evening["self_explanation"], "")
        self.assertTrue(evening["explanation"])

    def test_invalid_or_conflicting_bundle_publishes_no_files(self):
        for invalid in [[], [self.am, self.am], [self.am, dict(self.pm, entries=[])]]:
            self.archive(invalid, ok=False)
            self.assertEqual(self.inbox(), [])
            self.assertFalse((self.root / "notes").exists())


if __name__ == "__main__":
    unittest.main()
