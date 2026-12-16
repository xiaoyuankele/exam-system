import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier

from fastapi.testclient import TestClient

from backend.bank_store import VERIFIED_PAPER
from backend.main import create_app
from backend.tests.test_bank import MARKDOWN, PAPER, archive
from backend.tests.test_learning import ARCHIVE, ENTRY


DECISION = {
    "note": "先找整体", "excluded": ["B"], "uncertain": ["C"],
    "confidence": "independent", "seconds": 12, "choices": ["C", "A"], "selected": "A",
}


class PerformanceTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.db = Path(folder) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.db)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def import_paper(self, text=MARKDOWN):
        preview = self.ok(self.client.post("/api/bank/imports/preview", content=archive(text),
                                           headers={"Content-Type": "application/zip"}))
        self.assertFalse(preview["issues"])
        return self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))

    def questions(self):
        return self.ok(self.client.get("/api/bank/questions"))["questions"]

    def practice(self, ids):
        return self.ok(self.client.post("/api/bank/practices", json={"question_ids": ids}))["task_id"]

    def submit(self, task_id, answers):
        return self.ok(self.client.put(f"/api/tasks/{task_id}/submission", json={"answers": answers}))["attempt_id"]

    def decide(self, task, question_id, **fields):
        return self.client.put(f"/api/tasks/{task}/decisions/{question_id}", json={**DECISION, **fields})

    def rows(self, **dates):
        return self.ok(self.client.get("/api/performance", params=dates))["rows"]

    def learn(self, qid, seen, day):
        entry = {**ENTRY, "question_refs": [{"paper": PAPER, "qid": qid, "seen": seen}]}
        data = {**ARCHIVE, "day": day, "source_id": qid, "entries": [entry]}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json=data))
        self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))
        return self.ok(self.client.get("/api/learning"))["concepts"][0]["id"]

    def test_decision_retries_conflicts_and_formal_score(self):
        self.import_paper()
        first, second = [q["id"] for q in self.questions()]
        task = self.practice([first, second])
        url = f"/api/tasks/{task}/decisions"
        self.assertEqual(self.ok(self.client.get(url)), {"decisions": []})
        saved = self.ok(self.client.put(f"{url}/{first}", json={**DECISION, "version": 0}))
        self.assertEqual(saved["version"], 1)
        self.assertEqual(self.ok(self.client.put(f"{url}/{first}", json=DECISION)), saved)
        stale = {**DECISION, "version": 0, "note": "过期草稿"}
        self.assertEqual(self.client.put(f"{url}/{first}", json=stale).status_code, 409)
        self.assertEqual(self.ok(self.client.get("/api/performance"))["rows"], [])
        attempt = self.submit(task, {first: "D"})
        self.assertEqual(self.client.put(f"{url}/{first}", json=DECISION).status_code, 409)
        detail = self.ok(self.client.get(f"/api/attempts/{attempt}"))
        self.assertEqual(detail["score"], 0)
        self.assertEqual(detail["decisions"], [saved])
        rows = self.ok(self.client.get("/api/performance"))["rows"]
        self.assertEqual([(r["outcome"], r["seconds"]) for r in rows], [("wrong", 12), ("unanswered", None)])
        self.assertTrue(rows[0]["changed"])
        self.assertEqual(self.client.get("/api/study-time").json()["total_seconds"], 0)

    def test_classification_backfill_does_not_revise_content(self):
        groups = self.ok(self.client.get("/api/outline"))["groups"]
        self.assertTrue(any(g["category"] == "比重" for g in groups))
        self.import_paper()
        first, second = self.questions()
        text = MARKDOWN.replace("读图", "比重").replace("读数", "增长").replace("### 第", "## 第")
        self.assertEqual(self.import_paper(text), {"added": 0, "revised": 0, "skipped": 2})
        updated = self.questions()
        self.assertEqual([q["id"] for q in updated], [first["id"], second["id"]])
        self.assertEqual([q["category"] for q in updated], ["比重", "增长"])

    def test_label_only_revisions_can_cycle_without_reusing_old_confirmations(self):
        def preview(tag):
            return self.ok(self.client.post("/api/bank/imports/preview",
                                            content=archive(MARKDOWN.replace("读图", tag)),
                                            headers={"Content-Type": "application/zip"}))

        def commit(batch):
            return self.client.post(f"/api/bank/imports/{batch['id']}/commit")

        self.ok(commit(preview("增长")))
        qid = self.questions()[0]["id"]
        first = preview("比重")
        self.assertEqual(first["questions"][0]["status"], "revised")
        saved = self.ok(commit(first))
        self.assertEqual(saved, {"added": 0, "skipped": 1, "revised": 1})
        self.assertEqual(self.questions()[0]["category"], "比重")
        self.ok(commit(preview("增长")))
        self.assertEqual(self.questions()[0]["category"], "增长")
        self.assertEqual(self.ok(commit(first)), saved)
        self.assertEqual(self.questions()[0]["category"], "增长")
        last = preview("比重")
        self.ok(commit(last))
        self.assertEqual(self.questions()[0]["category"], "比重")
        self.assertNotEqual(first["id"], last["id"])
        self.assertEqual(self.questions()[0]["id"], qid)
        pending = preview("增长")
        self.ok(commit(preview("综合")))
        self.assertEqual(commit(pending).status_code, 409)
        self.assertEqual(self.questions()[0]["category"], "综合")

    def test_reimport_keeps_more_specific_topic_and_manual_labels(self):
        self.import_paper(MARKDOWN.replace("读图", "增长量"))
        first = self.questions()[0]
        self.assertEqual(first["topic"], "增长量")
        for tag in ("增长", "未知标签", "比重"):
            self.import_paper(MARKDOWN.replace("读图", tag))
            self.assertEqual(self.questions()[0], first)
        labels = {"module": "资料分析", "category": "比重", "topic": "现期比重"}
        self.client.put("/api/bank/classification", json={**labels, "question_ids": [first["id"]]}).raise_for_status()
        self.import_paper(MARKDOWN.replace("读图", "增长量"))
        self.assertEqual({k: self.questions()[0][k] for k in labels}, labels)

    def test_classification_is_shared_across_versions_and_retry_keeps_original(self):
        self.import_paper()
        q1, q2 = [q["id"] for q in self.questions()]
        first = self.practice([q1])
        self.ok(self.decide(first, q1, confidence="assisted"))
        original = self.submit(first, {q1: "C"})
        labels = {"module": "资料分析", "category": "增长", "topic": "增长量"}
        url = "/api/bank/classification"
        self.assertEqual(self.client.put(url, json={**labels, "question_ids": [q1, "other"]}).status_code, 422)
        self.assertEqual(self.questions()[0]["category"], "未分类")
        self.assertEqual(self.client.put(url, json={**labels, "question_ids": [q1]}).status_code, 204)
        revised = MARKDOWN.replace("请选择第一种图案", "请选择更新后的图案").replace("读图", "比重")
        self.assertEqual(self.import_paper(revised)["revised"], 1)
        current = self.questions()[0]
        self.assertNotEqual(current["id"], q1)
        detail = self.ok(self.client.get(f"/api/attempts/{original}"))
        for question in (current, detail["results"][0], self.rows()[0]):
            self.assertEqual({k: question[k] for k in labels}, labels)
        self.assertEqual(detail["results"][0]["mode"], "assisted")
        retry = f"/api/attempts/{original}/retry"
        for invalid in ([q2], [current["id"]], [q1, q1], []):
            self.assertEqual(self.client.post(retry, json={"question_ids": invalid}).status_code, 422)
        task = self.ok(self.client.post(retry, json={"question_ids": [q1]}))["task_id"]
        old_question, = self.ok(self.client.get("/api/tasks/" + task))["task"]["questions"]
        self.assertIn("第一种图案", old_question["stem"])
        self.assertEqual(old_question["id"], q1)
        self.assertEqual(self.client.get(old_question["options"][0]["images"][0]["url"]).status_code, 200)
        self.assertEqual(self.ok(self.client.get(f"/api/tasks/{task}/decisions"))["decisions"], [])
        self.submit(task, {q1: "A"})
        self.assertEqual([row["mode"] for row in self.rows()], ["repeat", "assisted"])
        self.assertEqual(self.ok(self.client.get(f"/api/attempts/{original}")), detail)

    def test_non_letter_options_and_stale_writes(self):
        self.import_paper()
        q1, q2 = [q["id"] for q in self.questions()]
        with sqlite3.connect(self.db) as db:
            options = [{"id": name, "text": name} for name in ("是", "否", "暂不判断")]
            db.execute("UPDATE question_versions SET options_json=?, correct_option_id=? WHERE id=?",
                       (json.dumps(options), "是", q1))
        task = self.practice([q1])
        body = {"uncertain": ["暂不判断"], "excluded": ["否"], "choices": ["是"], "selected": "是"}
        first = self.ok(self.decide(task, q1, **body))
        for bad in ({"excluded": ["A"]}, {"excluded": ["是"]}, {"excluded": ["暂不判断"]},
                    {"selected": "A"}, {"choices": ["A"]}, {"seconds": -1}, {"seconds": True}):
            self.assertEqual(self.decide(task, q1, **{**body, **bad}).status_code, 422)
        self.assertEqual(self.decide(task, q2).status_code, 422)
        malformed = json.dumps({**DECISION, **body, "note": chr(0xd800)})
        invalid = self.client.put(f"/api/tasks/{task}/decisions/{q1}", content=malformed,
                                  headers={"Content-Type": "application/json"})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(self.decide(task, q1, **body, seconds=1).status_code, 409)
        self.assertEqual(self.decide(task, q1, **{**body, "choices": []}).status_code, 409)
        self.assertEqual(self.ok(self.client.get(f"/api/tasks/{task}/decisions"))["decisions"], [first])
        self.submit(task, {q1: "是"})
        self.assertEqual(self.rows()[0]["earned"], 1)

    def test_local_day_filter_uses_first_attempt_outside_range_and_snapshot_points(self):
        self.import_paper()
        q1 = self.questions()[0]["id"]
        older = self.practice([q1])
        self.ok(self.decide(older, q1, confidence="guess", seconds=0))
        original = self.submit(older, {q1: "A"})
        self.import_paper(MARKDOWN.replace("第一种图案", "新图案"))
        updated = self.questions()[0]["id"]
        later = self.practice([updated])
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE task_questions SET points=4 WHERE task_id=?", (later,))
        self.ok(self.decide(later, updated))
        second = self.submit(later, {updated: "A"})
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE attempts SET submitted_at=datetime('2026-12-01 23:59:59','utc') WHERE id=?", (original,))
            db.execute("UPDATE attempts SET submitted_at=datetime('2026-12-02 00:00:00','utc') WHERE id=?", (second,))
            db.execute("UPDATE task_questions SET points=1 WHERE task_id=?", (later,))
            db.execute("UPDATE question_versions SET correct_option_id='D' WHERE id=?", (updated,))
        row, = self.rows(start="2026-12-02", end="2026-12-02")
        self.assertEqual((row["mode"], row["points"], row["earned"]), ("repeat", 4, 4))
        first, = self.rows(end="2026-12-01")
        self.assertEqual((first["mode"], first["seconds"]), ("guess", 0))
        self.assertEqual(first["question_key"], row["question_key"])
        self.assertEqual(self.rows(start="2026-12-03"), [])
        self.assertEqual(self.client.get("/api/performance?start=2026-12-03&end=2026-12-02").status_code, 422)

    def test_earlier_and_same_day_examples_and_learning_confirmation(self):
        self.import_paper()
        q1, q2 = [q["id"] for q in self.questions()]
        self.learn("90001", True, date.today().isoformat())
        task = self.practice([q1])
        self.ok(self.decide(task, q1))
        self.submit(task, {q1: "A"})
        self.assertEqual(self.rows()[0]["mode"], "repeat")
        concept = self.learn("90002", False, "2025-01-01")
        special = self.ok(self.client.post(f"/api/learning/concepts/{concept}/practice"))["task_id"]
        self.ok(self.decide(special, q2))
        attempt = self.submit(special, {q2: "D"})
        self.assertEqual(self.rows()[0]["mode"], "unknown")
        self.assertEqual(self.ok(self.client.get(f"/api/attempts/{attempt}"))["results"][0]["mode"], "unknown")
        topic = self.ok(self.client.get("/api/learning"))["concepts"][0]
        self.assertEqual(topic["suggestion"]["action"], "verify")
        self.client.put(f"/api/learning/practices/{special}/mode", json={"mode": "assisted"}).raise_for_status()
        self.assertEqual(self.rows()[0]["mode"], "assisted")
        self.assertEqual(self.ok(self.client.get(f"/api/attempts/{attempt}"))["results"][0]["mode"], "assisted")
        self.learn("90002", True, date.today().isoformat())
        self.assertEqual(self.rows()[0]["mode"], "assisted")
        self.learn("90002", True, "2025-01-02")
        self.assertEqual(self.rows()[0]["mode"], "repeat")

    def test_parallel_writers_and_submission_freeze_one_decision(self):
        self.import_paper()
        qid = self.questions()[0]["id"]
        task = self.practice([qid])
        barrier = Barrier(2)

        def put(note):
            barrier.wait(timeout=5)
            return self.decide(task, qid, version=0, note=note)

        with ThreadPoolExecutor(max_workers=2) as pool:
            writes = list(pool.map(put, ("甲", "乙")))
        self.assertCountEqual([r.status_code for r in writes], [200, 409])
        winner = next(r.json() for r in writes if r.status_code == 200)
        attempt = self.submit(task, {})
        with TestClient(create_app(self.db)) as reopened:
            result = self.ok(reopened.get(f"/api/attempts/{attempt}"))
            self.assertEqual(result["decisions"], [winner])
            self.assertEqual(result["results"][0]["outcome"], "unanswered")

    def test_module_boundaries_only_apply_to_the_verified_complete_paper(self):
        def paper(name, count):
            return f"# {name}\n" + "".join(
                f"\n## 第 {number} 题 <sub>qid synthetic-{number} · 未知标签</sub>\n"
                f"自制例题 {number}\n- **A**. 一\n- **B**. 二\n**答案**：A\n"
                for number in range(1, count + 1)
            )

        self.import_paper(paper(VERIFIED_PAPER, 20))
        self.assertEqual({q["module"] for q in self.questions()}, {"未分类"})
        self.import_paper(paper(PAPER, 130))
        self.assertEqual({q["module"] for q in self.questions()}, {"未分类"})
        self.assertEqual(self.import_paper(paper(VERIFIED_PAPER, 130)), {"added": 110, "skipped": 20, "revised": 0})
        items = [q for q in self.questions() if q["paper"] == VERIFIED_PAPER]
        expected = (["政治理论"] * 20 + ["常识判断"] * 15 + ["言语理解与表达"] * 30
                    + ["数量关系"] * 10 + ["判断推理"] * 35 + ["资料分析"] * 20)
        self.assertEqual([q["module"] for q in items], expected)
        task = self.practice([q["id"] for q in items])
        attempt = self.submit(task, {q["id"]: "A" for q in items[:90]})
        rows = self.rows()
        self.assertEqual([r["module"] for r in rows], expected)
        self.assertEqual([r["position"] for r in rows], list(range(1, 131)))
        self.assertEqual(sum(r["earned"] for r in rows), 90)
        self.assertEqual(self.ok(self.client.get(f"/api/attempts/{attempt}"))["score"], 90)

    def test_007_backfills_only_complete_verified_current_paper(self):
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        for case in ("complete", "manual", "other", "partial", "duplicate", "gap"):
            path = self.db.with_name(case + ".sqlite")
            title = PAPER if case == "other" else VERIFIED_PAPER
            numbers = list(range(1, 131))
            if case == "partial":
                numbers.pop()
            if case == "duplicate":
                numbers[-1] = 129
            if case == "gap":
                numbers[-1] = 131
            with self.subTest(case=case), sqlite3.connect(path) as db:
                db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
                for version in range(1, 7):
                    db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                    db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
                for index, number in enumerate(numbers):
                    db.execute("""
                        INSERT INTO question_versions VALUES (?, ?, 1, '自制', '练习', '[]', 'A')
                    """, (str(index), f"key-{index}"))
                    db.execute("""
                        INSERT INTO bank_versions VALUES (?, ?, ?, ?, 'hash', NULL, '[]', '', '[]')
                    """, (str(index), title, f"qid-{index}", number))
                if case == "manual":
                    db.execute("""
                        CREATE TABLE question_classifications (
                            question_key TEXT PRIMARY KEY, module TEXT, category TEXT, topic TEXT, manual INTEGER
                        )
                    """)
                    db.execute("INSERT INTO question_classifications VALUES ('key-0', '资料分析', '增长', '增长量', 1)")
                db.commit()
                with TestClient(create_app(path, seed_demo=False)) as upgraded:
                    rows = self.ok(upgraded.get("/api/bank/questions"))["questions"]
                if case == "complete":
                    self.assertEqual([r["module"] for r in rows],
                                     ["政治理论"] * 20 + ["常识判断"] * 15 + ["言语理解与表达"] * 30
                                     + ["数量关系"] * 10 + ["判断推理"] * 35 + ["资料分析"] * 20)
                elif case == "manual":
                    self.assertEqual((rows[0]["module"], rows[0]["topic"]), ("资料分析", "增长量"))
                    self.assertEqual(rows[1]["module"], "政治理论")
                else:
                    self.assertEqual({r["module"] for r in rows}, {"未分类"})
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_simultaneous_submission_and_decision_never_lose_successful_saves(self):
        self.import_paper()
        qid = self.questions()[0]["id"]
        task = self.practice([qid])
        barrier = Barrier(2)

        def save():
            barrier.wait(timeout=5)
            return self.decide(task, qid)

        def finish():
            barrier.wait(timeout=5)
            return self.submit(task, {qid: "A"})

        with ThreadPoolExecutor(max_workers=2) as pool:
            write, submission = pool.submit(save), pool.submit(finish)
            response, attempt = write.result(), submission.result()
        self.assertIn(response.status_code, (200, 409))
        detail = self.ok(self.client.get(f"/api/attempts/{attempt}"))
        self.assertEqual(detail["decisions"], [response.json()] if response.status_code == 200 else [])
        self.assertEqual(detail["score"], 1)
        self.assertEqual(self.decide(task, qid).status_code, 409)
