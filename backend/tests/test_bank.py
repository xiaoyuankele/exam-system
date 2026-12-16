"""Bank API examples use only original test questions and generated 1×1 PNGs."""

import io
import sqlite3
import struct
import unittest
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from zipfile import ZipFile

from fastapi.testclient import TestClient

from backend import exam_store
from backend.main import create_app


PAPER = "自制资料分析样卷"
QUESTION_DIR = "06-资料分析"
IMAGE_DIR = "90-图片"
MARKDOWN = f"""---
类型: "模拟题"
试卷: "{PAPER}"
地区: "自制"
年份: "2026"
模块: "资料分析"
题数: "2"
来源: "原创测试"
---

# {PAPER}

> 资料分析 · 2 题 · 自制 2026

## 材料 1

<p>工作室周一装配了四盒彩笔。</p>
<p><img src="../90-图片/材料.png" /></p>

### 第 1 题　<sub>qid 90001 · 读图</sub>

<p>请选择第一种图案。</p>
<p><img src="../90-图片/题干.png" /></p>

- **A**. <p><img src="../90-图片/选项甲.png" /></p>　✅
- **B**. <p><img src="../90-图片/选项乙.png" /></p>
- **C**. 红点
- **D**. 白点

**答案**：A

**官方解析**

<p>先看<img flag="tex" src="../90-图片/算式甲.png" />，再看<img flag="tex" src="../90-图片/算式乙.png" />，可以确定。</p>

---

### 第 2 题　<sub>qid 90002 · 读数</sub>

工作室周一装配了几盒彩笔？

- **A**. 一盒
- **B**. 两盒
- **C**. 三盒
- **D**. 四盒　✅

**答案**：D

**官方解析**

<p>材料首句给出了数量。</p>

---
"""


def grayscale_png(shade):
    def chunk(tag, payload):
        crc = zlib.crc32(tag + payload)
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(bytes([0, shade]))) + chunk(b"IEND", b""))


IMAGES = {name: grayscale_png(i * 40) for i, name in enumerate(
    ["材料.png", "题干.png", "选项甲.png", "选项乙.png", "算式甲.png", "算式乙.png"]
)}


def archive(markdown=MARKDOWN, images=None):
    output = io.BytesIO()
    with ZipFile(output, "w") as zipped:
        zipped.writestr(f"{QUESTION_DIR}/{PAPER}.md", markdown)
        for name, data in (IMAGES if images is None else images).items():
            zipped.writestr(f"{IMAGE_DIR}/{name}", data)
    return output.getvalue()


class BankApiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.db_path = Path(directory) / "bank.sqlite3"
        self.client = self.enterContext(TestClient(create_app(db_path=self.db_path, seed_demo=True)))

    def ok(self, response):
        self.assertTrue(response.is_success, response.text)
        return response.json()

    def assert_error(self, response):
        self.assertTrue(400 <= response.status_code < 500, response.text)
        self.assertEqual(set(response.json()), {"code", "message"})
        for value in response.json().values():
            self.assertIsInstance(value, str)
            self.assertTrue(value.strip())

    def upload(self, raw, media_type="application/zip"):
        return self.client.post("/api/bank/imports/preview", content=raw,
                                headers={"Content-Type": media_type})

    def preview(self, raw):
        result = self.ok(self.upload(raw))
        self.assertEqual(result["issues"], [])
        return result

    def commit(self, preview):
        return self.client.post(f"/api/bank/imports/{preview['id']}/commit")

    def questions(self):
        return self.ok(self.client.get("/api/bank/questions"))["questions"]

    def task(self, task_id):
        return self.ok(self.client.get(f"/api/tasks/{task_id}"))["task"]

    def practice(self, ids):
        response = self.client.post("/api/bank/practices", json={"question_ids": ids})
        return self.task(self.ok(response)["task_id"])

    def submit(self, task_id, answers):
        url = f"/api/tasks/{task_id}/submission"
        return self.ok(self.client.put(url, json={"answers": answers}))["attempt_id"]

    def check_image(self, image, name):
        self.assertTrue(image["url"].startswith("/api/"), image)
        response = self.client.get(image["url"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "image/png")
        self.assertEqual(response.content, IMAGES[name])

    def test_preview_keeps_image_context_and_plain_text(self):
        preview = self.preview(archive())
        self.assertEqual(self.questions(), [])
        self.assertEqual(preview["paper"], PAPER)
        first, second = preview["questions"]
        self.assertEqual([(q["qid"], q["number"], q["status"]) for q in (first, second)],
                         [("90001", 1, "new"), ("90002", 2, "new")])
        self.assertEqual(first["material"], second["material"])
        self.assertIn("四盒彩笔", first["material"]["text"])
        self.check_image(first["material"]["images"][0], "材料.png")
        self.check_image(first["images"][0], "题干.png")
        for option, name in zip(first["options"][:2], ["选项甲.png", "选项乙.png"]):
            self.check_image(option["images"][0], name)
            self.assertNotIn("✅", option["text"])
            self.assertNotIn("<img", option["text"])
        self.assertEqual(first["answer"], first["options"][0]["id"])
        self.assertIn("先看[[image:1]]，再看[[image:2]]，可以确定。", first["explanation"])
        self.assertNotIn("<", first["explanation"])
        images = first["explanation_images"]
        self.assertEqual(len(images), 2)
        self.check_image(images[0], "算式甲.png")
        self.check_image(images[1], "算式乙.png")
        foreign = self.client.get(f"/api/bank/imports/missing/images/{images[0]['id']}")
        self.assertEqual(foreign.status_code, 404)

    def test_reimport_and_commit_retry_skip_existing_questions(self):
        raw = archive()
        first = self.preview(raw)
        self.assertEqual(self.ok(self.commit(first)), {"added": 2, "revised": 0, "skipped": 0})
        ids = [q["id"] for q in self.questions()]
        self.ok(self.commit(first))
        duplicate = self.preview(raw)
        self.assertEqual([q["status"] for q in duplicate["questions"]], ["duplicate"] * 2)
        self.assertEqual(self.ok(self.commit(duplicate)), {"added": 0, "revised": 0, "skipped": 2})
        self.assertEqual([q["id"] for q in self.questions()], ids)

    def test_practice_uses_stable_versions_and_preserves_today_and_scores(self):
        today = self.task("today")
        first = self.preview(archive())
        self.ok(self.commit(first))
        bank = {q["qid"]: q for q in self.questions()}
        self.assertEqual(bank["90001"]["number"], 1)
        self.assertEqual(bank["90002"]["paper"], PAPER)
        selected = [bank[q]["id"] for q in ("90002", "90001")]
        practice = self.practice(selected)
        task_id = practice["id"]
        self.assertNotEqual(task_id, today["id"])
        self.assertEqual([q["id"] for q in practice["questions"]], selected)
        text, illustrated = practice["questions"]
        self.assertEqual([text["number"], illustrated["number"]], [2, 1])
        self.assertEqual(text["material"]["id"], illustrated["material"]["id"])
        self.check_image(illustrated["material"]["images"][0], "材料.png")
        self.check_image(illustrated["images"][0], "题干.png")
        self.check_image(illustrated["options"][0]["images"][0], "选项甲.png")
        formula_id = first["questions"][0]["explanation_images"][0]["id"]
        formula = self.client.get(f"/api/questions/{illustrated['id']}/images/{formula_id}")
        self.assertEqual(formula.status_code, 404)
        for q in practice["questions"]:
            self.assertFalse({"answer", "explanation", "explanation_images", "correct_option_id"} & q.keys())
            for option in q["options"]:
                self.assertNotIn("✅", option["text"])

        answers = {illustrated["id"]: illustrated["options"][0]["id"]}
        submit_url = f"/api/tasks/{task_id}/submission"
        recorded = self.ok(self.client.put(submit_url, json={"answers": answers}))["attempt_id"]
        detail_url = f"/api/attempts/{recorded}"
        detail = self.ok(self.client.get(detail_url))
        self.assertEqual((detail["score"], detail["max_score"]), (1, 2))

        revised_text = MARKDOWN.replace("第一种图案", "第二种图案")
        revised_text = revised_text.replace("选项甲.png\" /></p>　✅", "选项甲.png\" /></p>")
        revised_text = revised_text.replace("选项乙.png\" /></p>", "选项乙.png\" /></p>　✅")
        revised_text = revised_text.replace("**答案**：A", "**答案**：B")
        revision = self.preview(archive(revised_text))
        self.assertEqual([q["status"] for q in revision["questions"]], ["revised", "duplicate"])
        self.assertEqual(self.ok(self.commit(revision)), {"added": 0, "revised": 1, "skipped": 1})
        current = {q["qid"]: q for q in self.questions()}
        self.assertNotEqual(current["90001"]["id"], bank["90001"]["id"])
        self.assertEqual(current["90002"]["id"], bank["90002"]["id"])
        new_practice = self.practice([current["90001"]["id"]])
        self.assertNotEqual(task_id, new_practice["id"])
        self.assertIn("第二种图案", new_practice["questions"][0]["stem"])

        with TestClient(create_app(db_path=self.db_path, seed_demo=True)) as restarted:
            old = self.ok(restarted.get(f"/api/tasks/{task_id}"))["task"]
            self.assertEqual(old["questions"], practice["questions"])
            self.assertEqual(old["attempt_id"], recorded)
            self.assertEqual(self.ok(restarted.get(detail_url)), detail)
            self.assertEqual(self.ok(restarted.put(submit_url, json={"answers": answers})),
                             {"attempt_id": recorded})
            self.assertEqual(self.ok(restarted.get("/api/tasks/today"))["task"], today)

    def test_racing_confirmations_create_each_question_once(self):
        previews = [self.preview(archive()) for _ in range(2)]
        barrier = Barrier(len(previews))

        def confirm(preview):
            barrier.wait(timeout=5)
            return self.commit(preview)

        with ThreadPoolExecutor(max_workers=len(previews)) as pool:
            results = list(pool.map(confirm, previews))
        for response in results:
            self.ok(response)
        self.assertCountEqual([q["qid"] for q in self.questions()], ["90001", "90002"])

    def test_history_orders_submissions_and_counts_questions_from_the_grading_snapshot(self):
        self.ok(self.commit(self.preview(archive())))
        q1, q2 = [q["id"] for q in self.questions()]
        first = self.practice([q1, q2])
        second = self.practice([q2])
        self.assertEqual(self.ok(self.client.get("/api/attempts")), {"attempts": []})
        with sqlite3.connect(self.db_path) as db:
            db.execute("UPDATE task_questions SET points=4 WHERE task_id=? AND question_id=?",
                       (first["id"], q1))
        newer = self.submit(second["id"], {})
        older = self.submit(first["id"], {q1: "A", q2: "A"})
        # Simulate old SQLite UTC timestamps and a changed answer key after submission.
        with sqlite3.connect(self.db_path) as db:
            db.execute("UPDATE attempts SET submitted_at='2026-12-13 15:44:10' WHERE id=?", (newer,))
            db.execute("UPDATE attempts SET submitted_at='2026-12-12 23:07:08' WHERE id=?", (older,))
            db.execute("UPDATE question_versions SET correct_option_id='C' WHERE id=?", (q1,))
        history = self.ok(self.client.get("/api/attempts"))["attempts"]
        self.assertEqual([row["id"] for row in history], [newer, older])
        for row, task, stats, when in [
            (history[0], second, (0, 1, 0, 0, 1), datetime(2026, 12, 13, 15, 44, 10, tzinfo=timezone.utc)),
            (history[1], first, (4, 5, 1, 1, 0), datetime(2026, 12, 12, 23, 7, 8, tzinfo=timezone.utc)),
        ]:
            self.assertEqual((row["task_id"], row["title"]), (task["id"], task["title"]))
            self.assertEqual(datetime.fromisoformat(row["submitted_at"]), when)
            self.assertEqual(tuple(row[k] for k in (
                "score", "max_score", "correct_count", "wrong_count", "unanswered_count"
            )), stats)
        detail = self.ok(self.client.get(f"/api/attempts/{older}"))
        self.assertEqual([(r["question_id"], r["correct_option_id"], r["outcome"])
                          for r in detail["results"]], [(q1, "A", "correct"), (q2, "D", "wrong")])

    def test_historical_formula_access_requires_attempt_question_and_explanation_match(self):
        markdown = MARKDOWN.replace("再看", '复查<img src="../90-图片/算式甲.png" />，再看')
        preview = self.preview(archive(markdown))
        self.ok(self.commit(preview))
        q1, q2 = [q["id"] for q in self.questions()]
        task = self.practice([q2, q1])
        self.assertNotIn("results", task)
        for question in task["questions"]:
            self.assertFalse({"explanation", "explanation_images", "correct_option_id"} & question.keys())
        key = preview["questions"][0]["explanation_images"][0]["id"]
        self.assertEqual(self.client.get(f"/api/questions/{q1}/images/{key}").status_code, 404)
        old_id = self.submit(task["id"], {q1: "B"})
        detail_url = f"/api/attempts/{old_id}"
        original = self.ok(self.client.get(detail_url))
        text, illustrated = original["results"]
        self.assertEqual((text["question_id"], text["outcome"]), (q2, "unanswered"))
        self.assertEqual((illustrated["question_id"], illustrated["correct_option_id"],
                          illustrated["outcome"]), (q1, "A", "wrong"))
        self.assertEqual(illustrated["explanation"], preview["questions"][0]["explanation"])
        images = illustrated["explanation_images"]
        self.assertEqual(len(images), 3)
        self.assertEqual(images[0], images[1])
        for image, filename in zip(images, ["算式甲.png", "算式甲.png", "算式乙.png"]):
            self.assertEqual(image["url"], f"{detail_url}/questions/{q1}/images/{image['id']}")
            self.check_image(image, filename)

        other_id = self.submit(self.practice([q2])["id"], {})
        stem_image = preview["questions"][0]["images"][0]["id"]
        for attempt_id, question_id, image_id in [
            ("missing", q1, key), (old_id, q2, key), (other_id, q1, key),
            (old_id, q1, stem_image), (old_id, q1, "missing"),
        ]:
            with self.subTest(attempt=attempt_id, question=question_id, image=image_id):
                url = f"/api/attempts/{attempt_id}/questions/{question_id}/images/{image_id}"
                self.assertEqual(self.client.get(url).status_code, 404)

        updated = markdown.replace("可以确定。", "与新图核对后即可确定。")
        updated = updated.replace('选项甲.png" /></p>　✅', '选项甲.png" /></p>')
        updated = updated.replace('- **C**. 红点', '- **C**. 红点　✅')
        updated = updated.replace("**答案**：A", "**答案**：C")
        preview = self.preview(archive(updated, images={**IMAGES, "算式甲.png": grayscale_png(243)}))
        self.assertEqual(self.ok(self.commit(preview))["revised"], 1)
        revised_id = self.questions()[0]["id"]
        current_id = self.submit(self.practice([revised_id])["id"], {revised_id: "C"})
        current, = self.ok(self.client.get(f"/api/attempts/{current_id}"))["results"]
        self.assertEqual((current["correct_option_id"], current["outcome"]), ("C", "correct"))
        self.assertIn("与新图核对", current["explanation"])
        self.assertNotEqual(current["explanation_images"][0]["id"], key)
        self.assertEqual(self.ok(self.client.get(detail_url)), original)
        self.check_image(images[0], "算式甲.png")

    def test_stale_preview_rolls_back_all_changes(self):
        self.ok(self.commit(self.preview(archive())))
        initial = self.questions()
        current = self.preview(archive(MARKDOWN.replace("装配了几盒", "共装配了几盒")))
        different_images = {**IMAGES, "算式乙.png": grayscale_png(231)}
        competing = self.preview(archive(MARKDOWN.replace("装配了几盒", "一共装配几盒"),
                                         images=different_images))
        self.assertEqual([q["status"] for q in competing["questions"]], ["revised", "revised"])
        self.ok(self.commit(current))
        winner = self.questions()
        self.assertEqual(initial[0]["id"], winner[0]["id"])
        self.assertNotEqual(initial[1]["id"], winner[1]["id"])
        conflict = self.commit(competing)
        self.assertEqual(conflict.status_code, 409)
        self.assert_error(conflict)
        self.assertEqual(self.questions(), winner)

    def test_invalid_zip_and_practice_requests(self):
        self.assert_error(self.upload(b"not a zip"))
        self.assert_error(self.upload(archive(), "text/html"))
        for ids in ([], ["unknown"]):
            with self.subTest(ids=ids):
                self.assert_error(self.client.post("/api/bank/practices", json={"question_ids": ids}))
        self.assert_error(self.client.get("/api/tasks/missing"))

    def test_missing_referenced_image_blocks_the_whole_import(self):
        images = {name: data for name, data in IMAGES.items() if name != "算式乙.png"}
        preview = self.ok(self.upload(archive(images=images)))
        self.assertTrue(preview["issues"])
        self.assert_error(self.commit(preview))
        self.assertEqual(self.questions(), [])

    def test_upgrade_database_with_existing_practice(self):
        legacy_path = self.db_path.with_name("legacy.sqlite3")
        migration = Path(__file__).resolve().parents[1] / "migrations" / "001_practice.sql"
        with sqlite3.connect(legacy_path) as conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.executescript(migration.read_text())
            conn.executescript("""
                CREATE TABLE schema_migrations (
                    version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO schema_migrations(version) VALUES (1);
                INSERT INTO tasks VALUES ('old-task', date('now', 'localtime'), '旧练习');
                INSERT INTO question_versions VALUES (
                    'old-question', 'old-key', 1, '原创', '哪种颜色？',
                    '[{"id":"a","text":"红色"},{"id":"b","text":"蓝色"}]', 'a'
                );
                INSERT INTO task_questions VALUES ('old-task', 'old-question', 0, 1);
            """)
        original = exam_store.submit(legacy_path, "old-task", {"old-question": "a"})
        attempt_id = original["attempt_id"]
        with sqlite3.connect(legacy_path) as conn:
            before = conn.execute("SELECT * FROM attempts").fetchall()
        with TestClient(create_app(db_path=legacy_path, seed_demo=False)) as upgraded:
            task = self.ok(upgraded.get("/api/tasks/old-task"))["task"]
            self.assertEqual(task["attempt_id"], attempt_id)
            self.assertEqual(task["questions"][0]["stem"], "哪种颜色？")
            saved = self.ok(upgraded.get(f"/api/attempts/{attempt_id}"))
            self.assertEqual(saved["answers"], {"old-question": "a"})
            self.assertEqual(saved["annotations"], [])
            self.assertEqual(saved["decisions"], [])
            self.assertEqual(saved["results"], [{
                "question_id": "old-question", "correct_option_id": "a", "outcome": "correct",
                "question_type": "single",
                "word_limit": None, "self_max_score": None, "reference_answer": None,
                "has_paper_answer": False, "paper_page_ids": [], "self_assessment": None,
                "explanation": "", "explanation_images": [],
                "module": "未分类", "category": "未分类", "topic": "未分类", "mode": "unknown",
            }])
            self.assertEqual((saved["score"], saved["max_score"]), (1, 1))
            self.assertEqual(self.ok(upgraded.get("/api/tasks/today")), {"task": task})
            replay = upgraded.put("/api/tasks/old-task/submission",
                                  json={"answers": {"old-question": "a"}})
            self.assertEqual(self.ok(replay), original)
            self.assertEqual(self.ok(upgraded.get("/api/bank/questions")), {"questions": []})
        with sqlite3.connect(legacy_path) as conn:
            self.assertEqual(conn.execute("SELECT * FROM attempts").fetchall(), before)
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
