import json
import os
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_bank import MARKDOWN, PAPER, archive


ENTRY = {"id": "a", "module": "资料分析", "concept": "比重", "explanation": "先找整体。"}
ARCHIVE = {"version": 1, "day": "2026-10-01", "source": "第一课", "source_id": "lesson"}
ROOT = "/api/learning"


class LearningTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory) / "learning.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def preview(self, entries, **fields):
        body = {**ARCHIVE, **fields, "entries": entries}
        return self.ok(self.client.post(f"{ROOT}/imports/preview", json=body))

    def commit(self, preview):
        return self.client.post(f"{ROOT}/imports/{preview['id']}/commit")

    def concepts(self):
        return self.ok(self.client.get(ROOT))["concepts"]

    def import_bank(self, markdown=MARKDOWN):
        preview = self.ok(self.client.post("/api/bank/imports/preview", content=archive(markdown),
                                          headers={"Content-Type": "application/zip"}))
        self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))
        return [q["id"] for q in self.ok(self.client.get("/api/bank/questions"))["questions"]]

    def test_import_revision_and_cross_source_aliases(self):
        entry = {**ENTRY, "aliases": ["占比"]}
        first = self.preview([entry])
        self.assertEqual(first["items"][0]["status"], "new")
        self.assertEqual(self.concepts(), [])
        self.assertEqual(self.ok(self.commit(first))["added"], 1)
        self.ok(self.commit(first))
        duplicate = self.preview([entry])
        self.assertEqual(self.ok(self.commit(duplicate))["skipped"], 1)
        self.ok(self.commit(self.preview([{**ENTRY, "concept": "占 比"}], source_id="chat")))
        edit = self.preview([{**entry, "question": "先找什么？"}])
        stale = self.preview([{**entry, "question": "旧修改"}])
        self.assertEqual(self.ok(self.commit(edit))["revised"], 1)
        self.assertEqual(self.commit(stale).status_code, 409)
        self.assertEqual(self.ok(self.commit(self.preview([entry])))["skipped"], 1)
        concept, = self.concepts()
        self.assertEqual(len(concept["records"]), 2)
        by_source = {r["source_id"]: r for r in concept["records"]}
        self.assertEqual(by_source["lesson"]["revision"], 2)
        self.assertEqual(by_source["lesson"]["question"], "先找什么？")
        self.assertEqual(by_source["chat"]["self_explanation"], "")

    def test_preview_shows_existing_concept_and_rejects_a_new_alias_target(self):
        alias = {**ENTRY, "concept": "占 比"}
        stale = self.preview([alias], source_id="chat")
        self.assertIsNone(stale["items"][0].get("matched_concept"))
        lesson = {**ENTRY, "aliases": ["占比"]}
        initial = self.preview([lesson])
        committed = self.ok(self.commit(initial))
        conflict = self.commit(stale)
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["code"], "stale_preview")
        self.assertEqual(len(self.concepts()[0]["records"]), 1)

        refreshed = self.preview([alias], source_id="chat")
        self.assertNotEqual(refreshed["id"], stale["id"])
        self.assertEqual(refreshed["items"][0]["matched_concept"], "比重")
        self.assertEqual(self.ok(self.commit(refreshed))["added"], 1)
        duplicate = self.preview([alias], source_id="chat")
        self.assertEqual(duplicate["items"][0]["matched_concept"], "比重")
        self.assertEqual(self.ok(self.commit(initial)), committed)
        self.assertEqual(len(self.concepts()[0]["records"]), 2)

    def test_renamed_target_invalidates_preview_but_unrelated_import_does_not(self):
        lesson = {**ENTRY, "aliases": ["占比"]}
        self.ok(self.commit(self.preview([lesson])))
        alias = {**ENTRY, "concept": "占比"}
        old = self.preview([alias], source_id="chat")
        self.ok(self.commit(self.preview([{**lesson, "concept": "整体中的比重"}])))
        self.assertEqual(self.commit(old).status_code, 409)
        fresh = self.preview([alias], source_id="chat")
        self.assertEqual(fresh["items"][0]["matched_concept"], "整体中的比重")
        self.ok(self.commit(self.preview([{**ENTRY, "concept": "平均数"}], source_id="other")))
        self.assertEqual(self.ok(self.commit(fresh))["added"], 1)

    def test_revision_renames_concept_without_losing_personal_progress(self):
        self.ok(self.commit(self.preview([ENTRY])))
        concept, = self.concepts()
        progress = {"reflection": "我先圈出整体。", "resolved": True, "defer_until": None}
        url = f"{ROOT}/concepts/{concept['id']}/progress"
        self.assertEqual(self.client.put(url, json=progress).status_code, 204)
        updated = {**ENTRY, "concept": "比重的分母"}
        self.ok(self.commit(self.preview([updated])))
        renamed, = self.concepts()
        self.assertEqual(renamed["concept"], updated["concept"])
        self.assertEqual(renamed["id"], concept["id"])
        self.assertEqual(renamed["reflection"], progress["reflection"])
        self.assertEqual(renamed["records"][0]["revision"], 2)

    def test_read_only_inbox_filters_processed_and_invalid_files(self):
        folder = self.path.parent / "inbox"
        folder.mkdir()
        raw = json.dumps({**ARCHIVE, "entries": [ENTRY]})
        source = folder / "2026-10-01-0123456789abcdef.json"
        source.write_text(raw)
        (folder / "other.json").write_text(raw)
        (folder / "2026-10-01-aaaaaaaaaaaaaaaa.json").symlink_to(source)
        (folder / "2026-10-01-bbbbbbbbbbbbbbbb.json").write_text("{")
        url = f"{ROOT}/inbox"
        with patch.dict(os.environ, {"EXAM_LEARNING_INBOX": ""}):
            with TestClient(create_app(self.path, seed_demo=False)) as isolated:
                self.assertEqual(self.ok(isolated.get(url)), {"files": [], "issues": []})
        with patch.dict(os.environ, {"EXAM_LEARNING_INBOX": str(folder)}):
            with TestClient(create_app(self.path, seed_demo=False)) as reader:
                data = self.ok(reader.get(url))
                self.assertEqual([item["name"] for item in data["files"]], [source.name])
                self.assertEqual(len(data["issues"]), 1)
                with sqlite3.connect(self.path) as db:
                    self.assertEqual(db.execute("SELECT count(*) FROM learning_imports").fetchone()[0], 0)
                self.ok(self.commit(self.preview([ENTRY])))
                self.assertEqual(self.ok(reader.get(url))["files"], [])
                for i in range(24):
                    path = folder / f"2026-10-01-{i:016x}.json"
                    path.write_text(json.dumps({**ARCHIVE, "source_id": str(i), "entries": [ENTRY]}))
                    os.utime(path, (1000 + i, 1000 + i))
                files = self.ok(reader.get(url))["files"]
                self.assertEqual([f["archive"]["source_id"] for f in files], [str(i) for i in range(23, 3, -1)])

    def test_inbox_latest_entry_shadows_older_draft_even_when_already_imported(self):
        folder = self.path.parent / "inbox"
        folder.mkdir()
        old = folder / "2026-10-01-1111111111111111.json"
        new = folder / "2026-10-01-2222222222222222.json"
        independent = {**ENTRY, "id": "b", "concept": "增长率"}
        draft = json.dumps({**ARCHIVE, "entries": [ENTRY, independent]})
        latest = {**ENTRY, "explanation": "修订后的讲解"}
        old.write_text(draft, encoding="utf-8")
        new.write_text(json.dumps({**ARCHIVE, "entries": [latest]}), encoding="utf-8")
        os.utime(old, (1, 1))
        os.utime(new, (2, 2))
        with patch.dict(os.environ, EXAM_LEARNING_INBOX=str(folder)):
            with TestClient(create_app(self.path, seed_demo=False)) as reader:
                def pending():
                    files = self.ok(reader.get(f"{ROOT}/inbox"))["files"]
                    return [[entry["id"] for entry in item["archive"]["entries"]] for item in files]

                self.assertEqual(pending(), [["a"], ["b"]])
                self.ok(self.commit(self.preview([latest])))
                self.assertEqual(pending(), [["b"]])
                self.ok(self.commit(self.preview([independent])))
                self.assertEqual(pending(), [])
        self.assertEqual(old.read_text(encoding="utf-8"), draft)
        self.assertEqual(self.concepts()[0]["records"][0]["explanation"], latest["explanation"])

    def test_pending_ref_single_practice_and_live_outcome(self):
        ref = {"paper": PAPER, "qid": "90002", "seen": False}
        preview = self.preview([{**ENTRY, "question_refs": [ref]}])
        self.assertFalse(preview["issues"])
        self.assertTrue(preview["items"][0]["issues"])
        self.ok(self.commit(preview))
        concept, = self.concepts()
        self.assertIsNone(concept["links"][0]["question_id"])
        self.assertEqual(concept["suggestion"]["action"], "link")
        url = f"{ROOT}/concepts/{concept['id']}/practice"
        self.assertEqual(self.client.post(url).status_code, 409)
        _, qid = self.import_bank()
        self.assertEqual(self.concepts()[0]["suggestion"]["action"], "practice")
        with ThreadPoolExecutor(max_workers=4) as pool:
            tasks = list(pool.map(lambda _: self.ok(self.client.post(url))["task_id"], range(4)))
        self.assertEqual(len(set(tasks)), 1)
        task = tasks[0]
        concept, = self.concepts()
        self.assertEqual(concept["suggestion"]["action"], "continue")
        self.assertIsNone(concept["practices"][0]["outcome"])
        mode_url = f"{ROOT}/practices/{task}/mode"
        self.assertEqual(self.client.put(mode_url, json={"mode": "independent"}).status_code, 409)
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: "D"}}))
        concept, = self.concepts()
        self.assertEqual(concept["practices"][0]["outcome"], "correct")
        self.assertEqual(concept["suggestion"]["action"], "verify")
        self.assertEqual(self.client.put(mode_url, json={"mode": "independent"}).status_code, 204)
        self.assertEqual(self.concepts()[0]["suggestion"]["action"], "done")
        self.assertEqual(self.client.post(url).status_code, 409)

    def test_validation_conflicts_and_missing_import(self):
        for fields in ({"day": "2025-02-29"}, {"version": True}, {"source": " "}, {"entries": []},
                       {"entries": [{**ENTRY, "explanation": "  "}]},
                       {"entries": [{**ENTRY, "self_explanation": False}]},
                       {"entries": [{**ENTRY, "question_refs": [{"paper": PAPER, "qid": 1}]}]}):
            with self.subTest(fields=fields):
                body = {**ARCHIVE, "entries": [ENTRY], **fields}
                self.assertEqual(self.client.post(f"{ROOT}/imports/preview", json=body).status_code, 422)
        bad = self.preview([ENTRY, ENTRY])
        self.assertTrue(bad["issues"])
        self.assertEqual(self.commit(bad).status_code, 422)
        self.assertEqual(self.commit({"id": "missing"}).status_code, 404)
        self.assertEqual(self.concepts(), [])
        self.ok(self.commit(self.preview([ENTRY, {**ENTRY, "id": "b", "concept": "增长率"}])))
        conflict = self.preview([{**ENTRY, "id": "c", "aliases": ["增长率"]}])
        self.assertTrue(conflict["issues"])
        self.assertIsNone(conflict["items"][0].get("matched_concept"))
        self.assertEqual(self.commit(conflict).status_code, 422)
        self.assertEqual(len(self.concepts()), 2)

    def test_home_deferral_and_reopened_doubt(self):
        entry = {**ENTRY, "unresolved": "分母是哪一期？"}
        self.ok(self.commit(self.preview([entry])))
        concept, = self.concepts()
        self.assertEqual(concept["suggestion"]["action"], "clarify")
        url = f"{ROOT}/concepts/{concept['id']}/progress"
        today = "/api/tasks/today"
        self.assertEqual(self.ok(self.client.get(today))["learning"]["concept_id"], concept["id"])
        progress = {"reflection": "先找整体", "resolved": True,
                    "defer_until": (date.today() + timedelta(days=1)).isoformat()}
        self.assertEqual(self.client.put(url, json=progress).status_code, 204)
        self.assertEqual(self.ok(self.client.get(today)), {"task": None})
        self.assertEqual(self.client.put(url, json={**progress, "defer_until": date.today().isoformat()}).status_code, 204)
        self.assertIn("learning", self.ok(self.client.get(today)))
        self.ok(self.commit(self.preview([entry])))
        self.assertTrue(self.concepts()[0]["resolved"])
        self.ok(self.commit(self.preview([{**entry, "unresolved": "新疑问"}], day="2026-10-02")))
        concept, = self.concepts()
        self.assertEqual(concept["reflection"], "先找整体")
        self.assertFalse(concept["resolved"])
        self.assertEqual(concept["suggestion"]["action"], "clarify")
        self.assertEqual([r["day"] for r in concept["records"]], ["2026-10-02", ARCHIVE["day"]])

    def test_prior_bank_attempt_and_seen_example_excluded_across_versions(self):
        q1, q2 = self.import_bank()
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [q1]}))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {q1: "B"}}))
        revised, _ = self.import_bank(MARKDOWN.replace("第一种图案", "最早的图案"))
        self.assertNotEqual(q1, revised)
        self.ok(self.commit(self.preview([{**ENTRY, "question_refs": [{"paper": PAPER, "qid": "90002"}]}])))
        concept, = self.concepts()
        base = f"{ROOT}/concepts/{concept['id']}"
        for _ in range(2):
            response = self.client.put(base + "/links", json={"question_ids": [revised, q2]})
            self.assertEqual(response.status_code, 204)
        self.assertEqual(len(self.concepts()[0]["links"]), 2)
        self.assertEqual(self.client.post(base + "/practice").status_code, 409)
        self.assertEqual(self.client.put(f"{ROOT}/practices/{task}/mode",
                                         json={"mode": "independent"}).status_code, 404)

    def test_cross_concept_ownership_during_submission_and_repeat_mode(self):
        q1, q2 = self.import_bank()
        self.ok(self.commit(self.preview([ENTRY, {**ENTRY, "id": "b", "concept": "基期"}])))
        a, b = self.concepts()
        bases = [f"{ROOT}/concepts/{item['id']}" for item in (a, b)]
        for base, ids in zip(bases, [[q1, q2], [q1]]):
            self.assertEqual(self.client.put(base + "/links", json={"question_ids": ids}).status_code, 204)
        practice = bases[0] + "/practice"
        first = self.ok(self.client.post(practice))["task_id"]
        self.assertEqual(self.client.post(bases[1] + "/practice").status_code, 409)
        ordinary = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [q1]}))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{ordinary}/submission", json={"answers": {q1: "A"}}))
        barrier = Barrier(2)

        def submit():
            barrier.wait(timeout=5)
            return self.ok(self.client.put(f"/api/tasks/{first}/submission", json={"answers": {q1: "A"}}))

        def start():
            barrier.wait(timeout=5)
            return self.ok(self.client.post(practice))["task_id"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            submission, creation = pool.submit(submit), pool.submit(start)
            attempt_id = submission.result()["attempt_id"]
            concurrent_task = creation.result()
        next_task = self.ok(self.client.post(practice))["task_id"]
        self.assertIn(concurrent_task, (first, next_task))
        self.assertNotEqual(next_task, first)
        mode = f"{ROOT}/practices/{first}/mode"
        self.assertEqual(self.client.put(mode, json={"mode": "independent"}).status_code, 204)
        a, b = self.concepts()
        self.assertEqual(b["practices"], [])
        pending, completed = a["practices"]
        self.assertEqual((pending["task_id"], pending["question_id"]), (next_task, q2))
        self.assertEqual((completed["mode"], completed["attempt_id"]), ("repeat", attempt_id))
        self.assertEqual(self.client.post(bases[1] + "/practice").status_code, 409)

    def test_retest_after_guess_and_restore_unanswered_result(self):
        ids = self.import_bank()
        self.ok(self.commit(self.preview([ENTRY])))
        concept, = self.concepts()
        url = f"{ROOT}/concepts/{concept['id']}"
        self.assertEqual(self.client.put(url + "/links", json={"question_ids": ids}).status_code, 204)
        task = self.ok(self.client.post(url + "/practice"))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {ids[0]: "B"}}))
        for mode in ("assisted", "guess", "independent"):
            self.assertEqual(self.client.put(f"{ROOT}/practices/{task}/mode", json={"mode": mode}).status_code, 204)
            current, = self.concepts()
            self.assertEqual(current["practices"][0]["mode"], mode)
            self.assertEqual(current["suggestion"]["action"], "retest")
        retry = self.ok(self.client.post(url + "/practice"))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{retry}/submission", json={"answers": {}}))
        with TestClient(create_app(self.path, seed_demo=False)) as restarted:
            topic, = self.ok(restarted.get(ROOT))["concepts"]
            self.assertEqual([item["outcome"] for item in topic["practices"]], ["unanswered", "wrong"])
            self.assertEqual(topic["suggestion"]["action"], "link")

    def test_late_example_only_marks_repeat_if_learned_before_submission_day(self):
        qid, _ = self.import_bank()
        self.ok(self.commit(self.preview([ENTRY])))
        concept, = self.concepts()
        url = f"{ROOT}/concepts/{concept['id']}"
        self.assertEqual(self.client.put(url + "/links", json={"question_ids": [qid]}).status_code, 204)
        task = self.ok(self.client.post(url + "/practice"))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: "A"}}))
        mode_url = f"{ROOT}/practices/{task}/mode"
        self.assertEqual(self.client.put(mode_url, json={"mode": "independent"}).status_code, 204)
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE attempts SET submitted_at = datetime('2026-10-05 00:05:00', 'utc')")
        ref = {"paper": PAPER, "qid": "90001", "seen": True}
        for day, mode in [("2026-10-06", "independent"), ("2026-10-05", "independent"),
                          ("2026-10-04", "repeat")]:
            self.ok(self.commit(self.preview([{**ENTRY, "question_refs": [ref]}], day=day)))
            current, = self.concepts()
            self.assertEqual(current["practices"][0]["mode"], mode)
            self.assertEqual(current["suggestion"]["action"], "done" if mode == "independent" else "link")

    def test_removed_alias_no_longer_merges_new_sources(self):
        self.ok(self.commit(self.preview([{**ENTRY, "aliases": ["增长率", "占比"]}])))
        self.ok(self.commit(self.preview([{**ENTRY, "aliases": ["占比"]}])))
        initial, = self.concepts()
        self.assertEqual(initial["aliases"], ["占比"])
        self.ok(self.commit(self.preview([{**ENTRY, "concept": "增长率"}], source_id="other")))
        self.ok(self.commit(self.preview([{**ENTRY, "concept": "占比"}], source_id="alias")))
        by_name = {c["concept"]: c for c in self.concepts()}
        self.assertEqual(set(by_name), {"比重", "增长率"})
        self.assertEqual(len(by_name["比重"]["records"]), 2)

    def test_removing_an_alias_warns_about_other_sources_already_merged(self):
        self.ok(self.commit(self.preview([{**ENTRY, "aliases": ["增长率", "占比"]}])))
        self.ok(self.commit(self.preview([{**ENTRY, "concept": "增长率"}], source_id="other")))
        revision = self.preview([{**ENTRY, "aliases": ["占比"]}])
        self.assertFalse(revision["issues"])
        item, = revision["items"]
        self.assertEqual(item["matched_concept"], "比重")
        self.assertIn("增长率", "".join(item["issues"]))
        self.assertIn("保留", "".join(item["issues"]))
        self.assertEqual(self.ok(self.commit(revision))["revised"], 1)
        concept, = self.concepts()
        self.assertEqual(len(concept["records"]), 2)

    def test_seen_before_same_day_submission_cannot_be_confirmed_as_independent(self):
        qid, _ = self.import_bank()
        self.ok(self.commit(self.preview([ENTRY])))
        concept, = self.concepts()
        url = f"{ROOT}/concepts/{concept['id']}"
        self.assertEqual(self.client.put(url + "/links", json={"question_ids": [qid]}).status_code, 204)
        task = self.ok(self.client.post(url + "/practice"))["task_id"]
        example = {**ENTRY, "question_refs": [{"paper": PAPER, "qid": "90001", "seen": True}]}
        self.ok(self.commit(self.preview([example], source_id="notes", day=date.today().isoformat())))
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: "A"}}))
        mode_url = f"{ROOT}/practices/{task}/mode"
        self.assertEqual(self.client.put(mode_url, json={"mode": "independent"}).status_code, 204)
        topic, = self.concepts()
        self.assertEqual(topic["practices"][0]["mode"], "repeat")
        self.assertNotEqual(topic["suggestion"]["action"], "done")

    def test_module_correction_keeps_progress_and_links_and_blocks_collision(self):
        qid, _ = self.import_bank()
        self.ok(self.commit(self.preview([{**ENTRY, "module": "数量关系"}])))
        old, = self.concepts()
        url = f"{ROOT}/concepts/{old['id']}"
        progress = {"reflection": "找分母", "resolved": True, "defer_until": "2026-10-20"}
        self.assertEqual(self.client.put(url + "/progress", json=progress).status_code, 204)
        self.assertEqual(self.client.put(url + "/links", json={"question_ids": [qid]}).status_code, 204)
        self.ok(self.commit(self.preview([ENTRY])))
        new, = self.concepts()
        self.assertEqual((new["id"], new["module"]), (old["id"], ENTRY["module"]))
        self.assertEqual({k: new[k] for k in progress}, progress)
        self.assertEqual(new["links"][0]["question_id"], qid)
        self.ok(self.commit(self.preview([{**ENTRY, "module": "数量关系"}], source_id="other")))
        self.assertEqual(len(self.concepts()), 2)
        collision = self.preview([{**ENTRY, "module": "数量关系", "question": "修订后的内容"}])
        self.assertTrue(collision["issues"])
        self.assertEqual(self.commit(collision).status_code, 422)
        self.assertEqual(self.concepts()[0]["reflection"], progress["reflection"])
