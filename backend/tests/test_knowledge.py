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

from backend.main import create_app
from backend.tests.test_bank import MARKDOWN, PAPER, archive
from backend.tests.test_learning import ARCHIVE, ENTRY
from backend.tests.test_performance import DECISION
from backend.tests.test_exam_sessions import picture


KEY = {"module": "资料分析", "topic": "增长率的比较基准"}
ROOT = "/api/knowledge"


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.path = Path(folder) / "knowledge.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:220])
        return response.json()

    def topics(self):
        return self.ok(self.client.get(ROOT))["topics"]

    def topic(self, key=KEY):
        matches = [row for row in self.topics() if row["module"] == key["module"] and row["topic"] == key["topic"]]
        self.assertEqual(len(matches), 1)
        return matches[0]

    def check(self, rating, key=KEY, uid=None, answer="分母取比较基期的量。"):
        return self.client.put(f"{ROOT}/checks/{uid or uuid4()}", json={**key, "rating": rating, "answer": answer})

    def learn(self, entry, source="lesson"):
        data = {**ARCHIVE, "source_id": source, "entries": [entry]}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json=data))
        self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))

    def bank(self, text=MARKDOWN):
        batch = self.ok(self.client.post("/api/bank/imports/preview", content=archive(text),
                                         headers={"Content-Type": "application/zip"}))
        self.ok(self.client.post(f"/api/bank/imports/{batch['id']}/commit"))
        return [q["id"] for q in self.ok(self.client.get("/api/bank/questions"))["questions"]]

    def test_browsing_and_unavailable_practice_do_not_create_learning_records(self):
        for _ in range(2):
            topics = self.topics()
            self.assertEqual(len(topics), 120)
            self.assertEqual(len({row["module"] for row in topics}), 7)
            self.assertTrue(all(row["builtin"] and row["question"] and row["reference"] for row in topics))
            self.assertTrue(all(not row["concept_ids"] and not row["history"] for row in topics))
        self.assertEqual(self.client.post(ROOT + "/practice", json=KEY).status_code, 409)
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"], [])
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM learning_concepts").fetchone()[0], 0)

    def test_same_day_reviews_are_idempotent_and_do_not_score(self):
        uid = str(uuid4())
        for _ in range(2):
            self.assertEqual(self.check("good", uid=uid).status_code, 204)
        self.assertEqual(self.check("easy", uid=uid).status_code, 409)
        first = self.topic()
        self.assertEqual((first["attempted"], first["correct"], len(first["history"])), (0, 0, 1))
        self.assertEqual(first["history"][0]["reference"], first["reference"])
        self.assertEqual(self.check("good").status_code, 204)
        again = self.topic()
        self.assertEqual((again["interval_days"], again["due_day"]), (first["interval_days"], first["due_day"]))
        self.assertEqual(self.ok(self.client.get("/api/performance"))["rows"], [])

    def test_classified_question_enters_learning_and_counts_only_confirmed_first_answer(self):
        first, _ = self.bank()
        self.client.put("/api/bank/classification", json={
            **KEY, "category": "增长", "question_ids": [first],
        }).raise_for_status()
        self.assertEqual(self.topic()["available"], 1)
        with ThreadPoolExecutor(max_workers=3) as pool:
            starts = list(pool.map(lambda _: self.ok(self.client.post(ROOT + "/practice", json=KEY)), range(3)))
        self.assertTrue(all(start == starts[0] for start in starts))
        task = starts[0]["task_id"]
        self.assertEqual(self.topic()["open_task_id"], task)
        self.assertEqual(self.topic()["available"], 0)
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {first: "A"}}))
        self.assertEqual(self.topic()["attempted"], 0)
        self.client.put(f"/api/learning/practices/{task}/mode", json={"mode": "independent"}).raise_for_status()
        row = self.topic()
        self.assertEqual((row["attempted"], row["correct"]), (1, 1))
        self.assertEqual(self.client.post(ROOT + "/practice", json=KEY).status_code, 409)

    def test_local_day_progression_and_late_replay(self):
        first_day = datetime(2026, 12, 14, 12, tzinfo=timezone.utc)
        uid = str(uuid4())
        for offset, rating, interval in [(0, "good", 1), (1, "good", 3), (4, "easy", 14),
                                         (18, "hard", 7), (25, "again", 0)]:
            now = first_day + timedelta(days=offset)
            with patch("backend.exam_store.utc_now", return_value=now):
                self.assertEqual(self.check(rating, uid=uid if offset == 0 else None).status_code, 204)
                topic = self.topic()
                self.assertEqual(topic["interval_days"], interval)
                self.assertEqual(topic["due_day"], (now.astimezone().date() + timedelta(days=interval)).isoformat())
                self.assertEqual(self.check("good", uid=uid).status_code, 204)
                self.assertEqual(self.topic()["last_rating"], rating)
        self.assertEqual([h["rating"] for h in self.topic()["history"]], ["again", "hard", "easy", "good", "good"])
        with TestClient(create_app(self.path, False)) as reopened:
            restored = self.ok(reopened.get(ROOT))["topics"]
            prior = next(row for row in restored if row["topic"] == KEY["topic"])
            self.assertEqual(prior["history"], self.topic()["history"])

    def test_aliases_are_scoped_and_a_later_archive_reuses_a_check_concept(self):
        self.assertEqual(self.check("hard").status_code, 204)
        anchor = self.topic()
        self.assertFalse(anchor["retold"])
        self.assertFalse(anchor["learned"])
        entry = {**ENTRY, "concept": "增长基准", "aliases": [KEY["topic"]], "self_explanation": "先找上期。",
                 "unresolved": "遇到负增长呢？"}
        self.learn(entry)
        attached = self.topic()
        self.assertEqual(attached["concept_ids"], anchor["concept_ids"])
        self.assertTrue(attached["retold"] and attached["learned"] and attached["unresolved"])
        self.assertTrue(any("疑问" in reason for reason in attached["reasons"]))
        other = {**entry, "module": "数量关系"}
        self.learn(other, source="second")
        private = self.topic({"module": "数量关系", "topic": other["concept"]})
        self.assertFalse(private["builtin"])
        self.assertFalse(private["history"])
        self.assertNotEqual(private["concept_ids"], attached["concept_ids"])
        self.assertEqual(sum(row["builtin"] for row in self.topics()), 120)

    def test_custom_check_snapshot_follows_rename_and_keeps_old_reference(self):
        entry = {**ENTRY, "concept": "分母选择", "example": "80 到 100"}
        self.learn(entry)
        old_key = {"module": entry["module"], "topic": entry["concept"]}
        old = self.topic(old_key)
        self.assertFalse(old["builtin"])
        self.assertIn(entry["example"], old["reference"])
        self.assertEqual(self.check("again", key=old_key).status_code, 204)
        self.learn({**entry, "concept": KEY["topic"], "explanation": "已修订的讲解"})
        updated = self.topic()
        self.assertEqual(updated["concept_ids"], old["concept_ids"])
        self.assertEqual(updated["history"][0]["reference"], old["reference"])
        self.assertEqual(updated["history"][0]["question"], old["question"])
        self.assertEqual(len(self.topics()), 120)

    def test_cross_linked_classification_deduplicates_and_seen_revision_stays_old(self):
        first, second = self.bank()
        self.learn({**ENTRY, "concept": KEY["topic"], "question_refs": [
            {"paper": PAPER, "qid": "90001", "seen": False}, {"paper": PAPER, "qid": "90002"},
        ]})
        concept_id, = self.topic()["concept_ids"]
        self.client.put(f"/api/learning/concepts/{concept_id}/links", json={"question_ids": [first]}).raise_for_status()
        self.client.put("/api/bank/classification", json={
            **KEY, "category": "增长", "question_ids": [first, second],
        }).raise_for_status()
        self.assertEqual(self.topic()["available"], 1)
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [first, second]}))["task_id"]
        for qid in (first, second):
            self.ok(self.client.put(f"/api/tasks/{task}/decisions/{qid}", json=DECISION))
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {first: "A", second: "D"}}))
        revised, _ = self.bank(MARKDOWN.replace("第一种图案", "另一个图案"))
        self.assertNotEqual(first, revised)
        topic = self.topic()
        self.assertEqual((topic["available"], topic["attempted"], topic["correct"]), (0, 1, 1))
        self.assertEqual(self.client.post(ROOT + "/practice", json=KEY).status_code, 409)

    def test_bookmark_and_non_independent_evidence_show_separately(self):
        ids = self.bank()
        self.learn({**ENTRY, "concept": KEY["topic"]})
        concept_id, = self.topic()["concept_ids"]
        material = self.ok(self.client.post("/api/materials?filename=notes.txt", content=b"course notes"))
        bookmark = {"position": 1, "note": "复习讲义第一段", "concept_id": concept_id}
        self.client.put(f"/api/materials/{material['id']}/bookmarks/{uuid4()}", json=bookmark).raise_for_status()
        self.client.put(f"/api/learning/concepts/{concept_id}/links", json={"question_ids": ids}).raise_for_status()
        for mode, qid in zip(("guess", "assisted"), ids):
            task = self.ok(self.client.post(ROOT + "/practice", json=KEY))["task_id"]
            self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: "A"}}))
            self.client.put(f"/api/learning/practices/{task}/mode", json={"mode": mode}).raise_for_status()
        topic = self.topic()
        self.assertEqual(topic["material_bookmarks"][0]["note"], bookmark["note"])
        self.assertEqual((topic["guess"], topic["assisted"], topic["wrong"]), (1, 1, 1))
        self.assertEqual((topic["attempted"], topic["correct"]), (0, 0))
        self.assertGreaterEqual(len(topic["reasons"]), 3)

    def test_a_second_builtin_alias_never_creates_coverage_by_browsing(self):
        other = {**KEY, "topic": "增长量"}
        self.learn({**ENTRY, "concept": KEY["topic"], "aliases": [other["topic"]]})
        self.assertEqual(sum(row["learned"] for row in self.topics()), 1)
        self.assertEqual(self.check("good", key=other).status_code, 204)
        self.assertEqual(len(self.topic(other)["history"]), 1)
        self.assertEqual(self.topic()["history"], [])

    def test_checks_keep_their_canonical_name_when_an_imported_alias_is_removed(self):
        self.assertEqual(self.check("good").status_code, 204)
        prior = self.topic()
        renamed = {**ENTRY, "concept": "增长基准"}
        self.learn({**renamed, "aliases": [KEY["topic"]]})
        self.learn(renamed)
        body = {**ARCHIVE, "source_id": "another", "entries": [{**ENTRY, "concept": KEY["topic"]}]}
        batch = self.ok(self.client.post("/api/learning/imports/preview", json=body))
        self.assertEqual(batch["items"][0]["matched_concept"], KEY["topic"])
        self.ok(self.client.post(f"/api/learning/imports/{batch['id']}/commit"))
        self.assertEqual(self.topic()["concept_ids"], prior["concept_ids"])
        self.assertEqual(self.topic()["history"], prior["history"])
        self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), 1)

    def test_ordinary_unsubmitted_work_prevents_duplicate_learning_practices(self):
        ids = self.bank()
        self.learn({**ENTRY, "concept": KEY["topic"]})
        concept, = self.topic()["concept_ids"]
        url = f"/api/learning/concepts/{concept}"
        self.client.put(url + "/links", json={"question_ids": ids}).raise_for_status()
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": ids}))["task_id"]
        self.assertEqual(self.topic()["available"], 2)
        self.ok(self.client.put(f"/api/tasks/{task}/decisions/{ids[0]}", json=DECISION))
        mark = {"question_id": ids[1], "target": "stem", "option_id": None, "start": None, "end": None,
                "quote": "", "note": "先确认条件"}
        self.ok(self.client.put(f"/api/tasks/{task}/annotations/note", json=mark))
        self.assertEqual(self.topic()["available"], 0)
        self.assertEqual(self.client.post(url + "/practice").status_code, 409)
        self.assertEqual(self.client.post(ROOT + "/practice", json=KEY).status_code, 409)
        topic, = self.ok(self.client.get("/api/learning"))["concepts"]
        self.assertTrue(all(link["seen"] for link in topic["links"]))

    def test_earlier_assisted_draft_beats_first_submission_of_newer_version(self):
        first, _ = self.bank()
        self.learn({**ENTRY, "concept": KEY["topic"], "question_refs": [
            {"paper": PAPER, "qid": "90001", "seen": False},
        ]})
        old = self.ok(self.client.post(ROOT + "/practice", json=KEY))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{old}/decisions/{first}", json={**DECISION, "confidence": "assisted"}))
        revised, _ = self.bank(MARKDOWN.replace("第一种图案", "修订图案"))
        new = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [revised]}))["task_id"]
        self.ok(self.client.put(f"/api/tasks/{new}/decisions/{revised}", json=DECISION))
        self.ok(self.client.put(f"/api/tasks/{new}/submission", json={"answers": {revised: "A"}}))
        self.assertEqual(self.topic()["attempted"], 0)
        self.ok(self.client.put(f"/api/tasks/{old}/submission", json={"answers": {first: "A"}}))
        self.client.put(f"/api/learning/practices/{old}/mode", json={"mode": "assisted"}).raise_for_status()
        topic = self.topic()
        self.assertEqual((topic["attempted"], topic["correct"], topic["assisted"]), (0, 0, 1))
        rows = self.ok(self.client.get("/api/performance"))["rows"]
        self.assertEqual({r["task_id"]: r["mode"] for r in rows}, {old: "assisted", new: "repeat"})

    def test_later_independent_new_answer_clears_only_previous_answer_reasons(self):
        first, second = self.bank()
        self.learn({**ENTRY, "concept": KEY["topic"], "unresolved": "如何选基期？"})
        self.client.put("/api/bank/classification", json={
            **KEY, "category": "增长", "question_ids": [first, second],
        }).raise_for_status()
        def answer(qid, option):
            task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
            self.ok(self.client.put(f"/api/tasks/{task}/decisions/{qid}", json=DECISION))
            self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: option}}))
        answer(first, "C")
        answer(first, "A")
        self.assertEqual(self.check("again").status_code, 204)
        self.assertTrue(any("答错" in s for s in self.topic()["reasons"]))
        answer(second, "D")
        cleared = self.topic()
        self.assertEqual((cleared["wrong"], cleared["attempted"], cleared["correct"]), (1, 2, 1))
        self.assertFalse(any("答错" in s for s in cleared["reasons"]))
        self.assertTrue(any("疑问" in s for s in cleared["reasons"]))
        self.assertTrue(any("复习" in s for s in cleared["reasons"]))
        answer(first, "B")
        self.assertTrue(any("答错 1 次" in s for s in self.topic()["reasons"]))

    def test_note_only_contact_cannot_claim_independent_after_foreign_hint_and_answer(self):
        first, second = self.bank()
        self.client.put("/api/bank/classification", json={
            **KEY, "category": "增长", "question_ids": [first, second],
        }).raise_for_status()
        def new_task(qid):
            return self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
        def mark(task, qid, mode):
            body = {**DECISION, "confidence": mode}
            self.ok(self.client.put(f"/api/tasks/{task}/decisions/{qid}", json=body))
        def finish(task, qid, choice):
            return self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {qid: choice}}))["attempt_id"]

        original, parallel = new_task(first), new_task(first)
        self.ok(self.client.put(f"/api/tasks/{original}/annotations/mark", json={
            "question_id": first, "target": "stem", "option_id": None, "start": None, "end": None,
            "quote": "", "note": "条件",
        }))
        mark(parallel, first, "assisted")
        finish(parallel, first, "A")
        mark(original, first, "independent")
        attempt_id = finish(original, first, "A")
        self.assertNotEqual(self.ok(self.client.get(f"/api/attempts/{attempt_id}"))["results"][0]["mode"], "independent")
        topic = self.topic()
        self.assertEqual((topic["attempted"], topic["correct"], topic["assisted"]), (0, 0, 1))

        earliest, later = new_task(second), new_task(second)
        mark(earliest, second, "independent")
        settled = finish(earliest, second, "D")
        mark(later, second, "assisted")
        finish(later, second, "D")
        self.assertEqual(self.ok(self.client.get(f"/api/attempts/{settled}"))["results"][0]["mode"], "independent")
        self.assertEqual((self.topic()["attempted"], self.topic()["correct"]), (1, 1))

    def test_unsubmitted_foreign_hint_or_earlier_answer_alone_blocks_first_credit(self):
        ids = self.bank()
        self.client.put("/api/bank/classification", json={
            **KEY, "category": "增长", "question_ids": ids,
        }).raise_for_status()
        for index, qid in enumerate(ids):
            tasks = [self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
                     for _ in range(2)]
            first, other = (f"/api/tasks/{task}" for task in tasks)
            self.ok(self.client.put(first + "/annotations/n", json={
                "question_id": qid, "target": "stem", "option_id": None,
                "start": None, "end": None, "quote": "", "note": "准备作答",
            }))
            if index == 0:
                self.ok(self.client.put(other + "/decisions/" + qid, json={**DECISION, "confidence": "assisted"}))
            else:
                self.ok(self.client.put(other + "/submission", json={"answers": {}}))
            self.ok(self.client.put(first + "/decisions/" + qid, json=DECISION))
            result = self.ok(self.client.put(first + "/submission", json={"answers": {qid: ("A", "D")[index]}}))
            detail = self.ok(self.client.get("/api/attempts/" + result["attempt_id"]))
            self.assertEqual(detail["results"][0]["mode"], "repeat")
        self.assertEqual((self.topic()["attempted"], self.topic()["correct"]), (0, 0))

    def test_migration_preserves_legacy_aliases_and_existing_paper_regions(self):
        path = self.path.with_name("v10.sqlite")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        page_id = str(uuid4())
        region = {"question_id": "q1", "x": 0, "y": 0, "width": 1, "height": 1, "note": "原记录"}
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 11):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("INSERT INTO tasks(id,title,kind) VALUES ('old','原卷','paper')")
            db.execute("INSERT INTO paper_pages VALUES (?, 'old', 'a.png', 'image/png', ?, ?)",
                       (page_id, picture(), json.dumps([region])))
            db.execute("INSERT INTO learning_concepts(id,module,concept) VALUES ('prior','资料分析','分母')")
            db.execute("INSERT INTO learning_names VALUES ('资料分析',?,?,'prior')", (KEY["topic"], KEY["topic"]))
            saved = {**ENTRY, "concept": "分母", "self_explanation": "我找的是基期。", "question_refs": [],
                     "aliases": [KEY["topic"]], "unresolved": "", "location": "", "question": "", "example": "",
                     "next_step": ""}
            db.execute("""
                INSERT INTO learning_records VALUES ('2026-11-01','old','a',1,'讲义','prior',?,'old')
            """, (json.dumps(saved),))
        revision = None
        for _ in range(2):
            with TestClient(create_app(path, False)) as client:
                topics = self.ok(client.get(ROOT))["topics"]
                attached, = [row for row in topics if row["topic"] == KEY["topic"]]
                self.assertTrue(attached["retold"])
                self.assertEqual(attached["concept_ids"], ["prior"])
                self.assertFalse(attached["history"])
                page, = self.ok(client.get("/api/tasks/old/pages"))["pages"]
                self.assertEqual(page["regions"], [region])
                self.assertTrue(page["revision"])
                if revision is None:
                    revision = page["revision"]
                self.assertEqual(page["revision"], revision)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
