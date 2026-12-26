import io
import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZipFile

from fastapi.testclient import TestClient

from backend import bank_parser, bank_store, exam_store, local_review
from backend.main import create_app
from backend.tests.test_learning import ARCHIVE, ENTRY
from backend.tests.test_bank import IMAGES
from backend.tests.test_exam_sessions import picture
from backend.tests.test_performance import DECISION


SAMPLE = (Path(__file__).resolve().parents[2] / "content/mixed-practice.md").read_text().split("## 材料 2")[0]
TYPES = ["single", "multiple", "judgment", "variable"]
KEY = {"module": "资料分析", "topic": "增长率的比较基准"}


class ObjectiveTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.db = Path(folder) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))

    def ok(self, result):
        self.assertEqual(result.status_code, 200, result.text[:160])
        return result.json()

    def legacy_db(self, version):
        path = self.db.with_name("legacy.sqlite")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for n in range(1, version + 1):
                db.executescript(next(migrations.glob(f"{n:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (n,))
        return path

    def preview(self, text=SAMPLE):
        return self.ok(self.client.post("/api/bank/imports/preview", content=text.encode(),
                                        headers={"Content-Type": "text/markdown"}))

    def upload(self, text=SAMPLE):
        preview = self.preview(text)
        self.assertFalse(preview["issues"])
        self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))
        return self.ok(self.client.get("/api/bank/questions"))["questions"]

    def practice(self, kind="practice"):
        rows = self.upload()
        ids = [row["id"] for row in rows]
        body = {"question_ids": ids, "kind": kind}
        task = self.ok(self.client.post("/api/bank/practices", json=body))
        return "/api/tasks/" + task["task_id"], ids

    def test_mixed_types_exact_grading_and_idempotent_reordered_sets(self):
        pre = self.preview()
        self.assertFalse(pre["issues"])
        self.assertEqual([q["question_type"] for q in pre["questions"]], TYPES)
        self.assertEqual(pre["questions"][2]["options"][0]["text"], "正确")
        base, ids = self.practice()
        task = self.ok(self.client.get(base))["task"]
        self.assertEqual([q["question_type"] for q in task["questions"]], TYPES)
        for q in task["questions"]:
            self.assertFalse({"answer", "correct_option_id", "answer_count"} & q.keys())
            self.assertNotIn("**题型**", q["stem"])
        answers = dict(zip(ids, ["C", "DBA", "B", "A"]))
        result = self.ok(self.client.put(base + "/submission", json={"answers": answers}))
        answers[ids[1]] = "ABD"
        self.assertEqual(self.ok(self.client.put(base + "/submission", json={"answers": answers})), result)
        detail = self.ok(self.client.get("/api/attempts/" + result["attempt_id"]))
        self.assertEqual((detail["score"], detail["answers"]), (4, answers))
        self.assertEqual([q["question_type"] for q in detail["results"]], TYPES)
        self.assertEqual([q["question_type"] for q in self.ok(self.client.get("/api/performance"))["rows"]], TYPES)

    def test_preview_validation_and_single_choice_fingerprint(self):
        for answer in ("D、B、A", "B,A,D", "D， A，B"):
            result = self.preview(SAMPLE.replace("：ABD", "：" + answer))
            self.assertEqual(result["issues"], [])
            self.assertEqual(result["questions"][1]["answer"], "ABD")
        for bad in ("A", "ABBA", "AA", "AZ", "A,,B", "A、", "aB", "A B"):
            with self.subTest(bad=bad):
                self.assertTrue(self.preview(SAMPLE.replace("：ABD", "：" + bad))["issues"])
        for text in (SAMPLE.replace("：多选", "：未知"), SAMPLE.replace("：判断", "：判断\n- **A**. 错误\n- **B**. 正确"),
                     SAMPLE.replace("：不定项", "：不定项\n**题型**：单选")):
            self.assertTrue(self.preview(text)["issues"])
        explicit = self.upload()
        implicit = self.preview(SAMPLE.replace("**题型**：单选\n", ""))
        self.assertEqual({q["status"] for q in implicit["questions"]}, {"duplicate"})
        revised = self.upload(SAMPLE.replace("：多选", "：不定项"))
        self.assertNotEqual(explicit[1]["id"], revised[1]["id"])
        self.assertEqual(explicit[0]["id"], revised[0]["id"])
        self.assertEqual(revised[1]["question_type"], "variable")

    def test_upgrade_015_preserves_single_choice_versions_and_old_grading_snapshot(self):
        path = self.legacy_db(15)
        synthetic = f"# {bank_store.VERIFIED_PAPER}\n" + "".join(
            f"## 第 {n} 题 <sub>qid sample-{n} · 未分类</sub>\n"
            f"例题 {n}\n- **A**. 甲\n- **B**. 乙\n**答案**：A\n" for n in range(1, 131)
        )
        starter = (Path(__file__).resolve().parents[2] / "content/analysis-starter.md").read_bytes()
        old_fields = ("qid", "number", "stem", "images", "options", "answer",
                      "explanation", "explanation_images", "material")
        with sqlite3.connect(path) as db:
            for source in (synthetic.encode(), starter):
                paper, questions, issues, _ = bank_parser.parse_markdown(source)
                self.assertEqual(issues, [])
                for q in questions:
                    key = bank_store._question_key(paper, q["qid"])
                    digest = bank_store._fingerprint({k: q[k] for k in old_fields})
                    material = q["material"]
                    mid = bank_store._fingerprint(material) if material else None
                    if mid:
                        db.execute("INSERT OR IGNORE INTO bank_materials VALUES (?, ?)", (mid, json.dumps(material)))
                    db.execute("INSERT INTO question_versions VALUES (?, ?, 1, ?, ?, ?, ?)",
                               (q["qid"], key, paper, q["stem"], json.dumps(q["options"]), q["answer"]))
                    db.execute("INSERT INTO bank_versions VALUES (?, ?, ?, ?, ?, ?, '[]', ?, '[]')",
                               (q["qid"], paper, q["qid"], q["number"], digest, mid, q["explanation"]))
            task = bank_store.insert_practice(db, ["sample-1", "foundation-01"], "旧练习")
        answers = {"sample-1": "A", "foundation-01": "B"}
        old = exam_store.submit(path, task, answers)
        with sqlite3.connect(path) as db:
            db.execute("""
                UPDATE attempts SET grading_snapshot_json = json_remove(grading_snapshot_json,
                    '$.questions[0].question_type', '$.questions[1].question_type')
            """)
        with TestClient(create_app(path, False)) as client:
            batch = self.ok(client.post("/api/bank/imports/preview", content=synthetic.encode(),
                                        headers={"Content-Type": "text/markdown"}))
            for preview, count in [(batch, 130), (self.ok(client.post("/api/bank/imports/starter")), 24)]:
                self.assertEqual({q["status"] for q in preview["questions"]}, {"duplicate"})
                self.assertEqual(self.ok(client.post(f"/api/bank/imports/{preview['id']}/commit")),
                                 {"added": 0, "revised": 0, "skipped": count})
            self.assertEqual(self.ok(client.put(f"/api/tasks/{task}/submission", json={"answers": answers})), old)
            result = self.ok(client.get("/api/attempts/" + old["attempt_id"]))
            self.assertEqual((result["score"], result["answers"]), (2, answers))
            self.assertEqual([q["question_type"] for q in result["results"]], ["single", "single"])
            self.assertEqual({q["question_type"] for q in self.ok(client.get("/api/bank/questions"))["questions"]},
                             {"single"})

    def test_decision_combinations_timeout_and_change_semantics(self):
        base, ids = self.practice("mock")
        task = self.ok(self.client.get(base))["task"]
        deadline = datetime.fromisoformat(task["deadline"])
        decision = {**DECISION, "excluded": ["C"], "uncertain": ["A"], "selected": "DBA",
                    "choices": ["D", "BD", "DBA"]}
        url = f"{base}/decisions/{ids[1]}"
        saved = self.ok(self.client.put(url, json=decision))
        self.assertEqual((saved["choices"], saved["selected"]), (["D", "BD", "ABD"], "ABD"))
        self.assertEqual(self.ok(self.client.put(url, json={**decision, "selected": "ABD"})), saved)
        for bad in ({"selected": "AA"}, {"choices": ["A", "ADZ"]}, {"selected": "AC"},
                    {"excluded": ["BD"]}, {"uncertain": ["AD"]}):
            self.assertEqual(self.client.put(url, json={**decision, **bad}).status_code, 422)
        replacement = {**decision, "choices": ["A", "AD", "D"], "selected": "D"}
        self.ok(self.client.put(f"{base}/decisions/{ids[3]}", json=replacement))
        with patch("backend.exam_store.utc_now", return_value=deadline + timedelta(seconds=1)):
            attempt = self.ok(self.client.get(base))["task"]["attempt_id"]
            result = self.ok(self.client.post(f"/api/attempts/{attempt}/review"))
        self.assertEqual(result["answers"], {ids[1]: "ABD", ids[3]: "D"})
        self.assertEqual(result["score"], 1)
        rows = self.ok(self.client.get("/api/performance"))["rows"]
        self.assertEqual([row["changed"] for row in rows], [False, False, False, True])
        items = {item["question_id"]: item for item in result["review"]["items"]}
        self.assertNotIn("changed", items[ids[1]]["signals"])
        self.assertIn("changed", items[ids[3]]["signals"])
        self.assertIn("漏选了 A", "".join(items[ids[3]]["evidence"]))
        self.assertIn("多选了 D", "".join(items[ids[3]]["evidence"]))
        self.assertIn("A、B、D", "".join(items[ids[1]]["evidence"]))
        with TestClient(create_app(self.db, False)) as other:
            self.assertEqual(self.ok(other.get(f"/api/attempts/{attempt}")), result)

    def test_invalid_submissions_partial_credit_and_retry_of_revised_item(self):
        base, ids = self.practice()
        for i, invalid in ((0, "AB"), (1, "ABA"), (1, "A，B"), (3, "Z"), (2, "C")):
            response = self.client.put(base + "/submission", json={"answers": {ids[i]: invalid}})
            self.assertEqual(response.status_code, 422)
        choices = {ids[1]: "AB", ids[3]: ""}
        result = self.ok(self.client.put(base + "/submission", json={"answers": choices}))
        url = "/api/attempts/" + result["attempt_id"]
        detail = self.ok(self.client.get(url))
        self.assertEqual(detail["score"], 0)
        self.assertEqual(detail["answers"], {ids[1]: "AB"})
        self.assertEqual([r["outcome"] for r in detail["results"]], ["unanswered", "wrong", "unanswered", "unanswered"])
        self.upload(SAMPLE.replace("：多选", "：不定项"))
        retry = self.ok(self.client.post(url + "/retry", json={"question_ids": [ids[1]]}))
        q, = self.ok(self.client.get("/api/tasks/" + retry["task_id"]))["task"]["questions"]
        self.assertEqual((q["id"], q["question_type"]), (ids[1], "multiple"))
        self.assertEqual(self.ok(self.client.get(url)), detail)

    def test_local_review_targets_difference_and_full_withdrawal_is_a_change(self):
        base, ids = self.practice()
        cleared = {**DECISION, "choices": ["A", "AC"], "selected": ""}
        self.ok(self.client.put(f"{base}/decisions/{ids[3]}", json=cleared))
        result = self.ok(self.client.put(base + "/submission", json={"answers": {ids[1]: "BCD"}}))
        attempt = result["attempt_id"]
        detail = self.ok(self.client.post(f"/api/attempts/{attempt}/review"))
        items = {q["question_id"]: q for q in detail["review"]["items"]}
        self.assertIn("changed", items[ids[3]]["signals"])
        self.assertIn("未选", "".join(items[ids[3]]["evidence"]))
        self.assertTrue(self.ok(self.client.get("/api/performance"))["rows"][3]["changed"])
        with exam_store._transaction(self.db) as db:
            requests = local_review._requests(db, attempt)
        request = next(r for r in requests if r["question_id"] == ids[1])
        self.assertEqual(request["context"]["question_type"], "multiple")
        self.assertIn("A、C", "".join(request["candidates"]))

    def test_paper_ocr_accepts_clear_sets_only(self):
        base, ids = self.practice("paper")
        page = base + "/pages/" + str(uuid4())
        self.ok(self.client.put(page, content=picture()))
        text = "1. C\n2. DAB\n3. B\n4. A"
        with patch("backend.paper.recognize_text", return_value=text) as ocr:
            result = self.ok(self.client.post(page + "/recognize"))
            self.assertEqual([r["option_id"] for r in result["candidates"]], ["C", "ABD", "B", "A"])
            ocr.return_value = "1. AB\n2. A\n3. BC\n4. A/A"
            self.assertEqual(self.ok(self.client.post(page + "/recognize"))["candidates"], [])
        self.assertEqual(self.ok(self.client.get(base + "/decisions"))["decisions"], [])

    def test_same_topic_schedule_creates_one_dedicated_task_without_coalescing_manual(self):
        day = (date.today() + timedelta(days=1)).isoformat()
        schedule = {**KEY, "day": day}
        manual_id = str(uuid4())
        manual = {"title": "考点复习 · 资料分析 · 增长率的比较基准", "activity": "review",
                  "day": day, "minutes": 10, "criterion": "复习", "status": "todo",
                  "focus_id": None, "concept_id": None}
        self.client.put("/api/plan/items/" + manual_id, json=manual).raise_for_status()
        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(lambda _: self.ok(self.client.post("/api/knowledge/schedule", json=schedule)), range(4)))
        self.assertEqual(len({row["id"] for row in rows}), 1)
        item_id = rows[0]["id"]
        self.assertNotEqual(item_id, manual_id)
        self.client.put("/api/plan/items/" + item_id, json={**manual, "title": "改成自己的标题"}).raise_for_status()
        self.assertEqual(self.ok(self.client.post("/api/knowledge/schedule", json=schedule))["id"], item_id)
        items = self.ok(self.client.get("/api/plan", params={"day": day}))["items"]
        self.assertEqual(len(items), 2)
        auto = next(item for item in items if item["id"] == item_id)
        self.assertEqual((auto["review_module"], auto["review_topic"]), (KEY["module"], KEY["topic"]))
        self.client.put("/api/plan/items/" + item_id, json={**manual, "status": "cancelled"}).raise_for_status()
        self.assertNotEqual(self.ok(self.client.post("/api/knowledge/schedule", json=schedule))["id"], item_id)
        self.assertEqual(self.client.put("/api/plan/items/" + item_id, json=manual).status_code, 409)
        for edit, code in [({"topic": "不存在的考点"}, 404), ({"day": "2026-02-29"}, 422)]:
            self.assertEqual(self.client.post("/api/knowledge/schedule", json={**schedule, **edit}).status_code, code)

    def test_self_check_links_seen_and_manual_question_before_automatic_pairing(self):
        self.client.put(f"/api/knowledge/checks/{uuid4()}", json={
            **KEY, "answer": "先找比较基准", "rating": "good",
        }).raise_for_status()
        questions = self.upload(SAMPLE.replace("综合判断", KEY["topic"]).replace("现期比重", KEY["topic"]))
        first, second, third, _ = questions
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        self.assertEqual([q["question_id"] for q in concept["links"]], [q["id"] for q in questions[:3]])
        entry = {**ENTRY, "concept": KEY["topic"], "question_refs": [
            {"paper": first["paper"], "qid": first["qid"], "seen": True}]}
        pre = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [entry]}))
        self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))
        url = "/api/learning/concepts/" + concept["id"]
        self.client.put(url + "/links", json={"question_ids": [first["id"], third["id"]]}).raise_for_status()
        links = self.ok(self.client.get("/api/learning"))["concepts"][0]["links"]
        self.assertTrue(links[0]["seen"])
        self.assertEqual([q["question_id"] for q in links], [first["id"], third["id"], second["id"]])
        task = self.ok(self.client.post("/api/knowledge/practice", json=KEY))["task_id"]
        self.assertEqual(self.ok(self.client.post(url + "/practice"))["task_id"], task)
        item, = self.ok(self.client.get("/api/tasks/" + task))["task"]["questions"]
        self.assertEqual(item["id"], third["id"])
        day = date.today().isoformat()
        self.ok(self.client.post("/api/knowledge/schedule", json={**KEY, "day": day}))
        plan, = self.ok(self.client.get("/api/plan", params={"day": day}))["items"]
        self.assertEqual((plan["concept_id"], plan["minutes"], plan["activity"]), (concept["id"], 10, "review"))

    def test_learning_alias_pairs_without_manual_links(self):
        starter = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{starter['id']}/commit"))
        entry = {**ENTRY, "concept": "增长基准", "aliases": [KEY["topic"]]}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [entry]}))
        self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        self.assertEqual(len(concept["links"]), 3)
        self.assertEqual(concept["suggestion"]["action"], "practice")
        for module, name in [("常识判断", KEY["topic"]), ("资料分析", "增长率的比较")]:
            different = {**ENTRY, "id": name, "module": module, "concept": name}
            batch = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [different]}))
            self.ok(self.client.post(f"/api/learning/imports/{batch['id']}/commit"))
        self.assertFalse(any(c["links"] for c in self.ok(self.client.get("/api/learning"))["concepts"][1:]))
        alias = {**ENTRY, "concept": KEY["topic"]}
        body = {**ARCHIVE, "source_id": "quick", "entries": [alias]}
        batch = self.ok(self.client.post("/api/learning/imports/preview", json=body))
        self.assertEqual(batch["items"][0]["matched_concept_id"], concept["id"])
        result = self.ok(self.client.post(f"/api/learning/imports/{batch['id']}/commit"))
        self.assertEqual(result["concept_ids"]["a"], concept["id"])
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE learning_imports SET result_json = json_remove(result_json, '$.concept_ids')")
        self.assertEqual(self.ok(self.client.post(f"/api/learning/imports/{batch['id']}/commit")), result)

    def test_qid_and_image_integrity_for_markdown_and_zip(self):
        source = SAMPLE.replace("reading-01", "lesson.01").replace("reading-02", "lesson.02")
        self.assertEqual([q["qid"] for q in self.upload(source)][:2], ["lesson.01", "lesson.02"])
        for invalid in ("lesson..01", "lesson.01/2", "lesson.01 ?", "lesson.01:extra", "lesson.01<extra>"):
            self.assertTrue(self.preview(source.replace("lesson.01", invalid))["issues"])
        referenced = source.replace("：单选\n", "：单选\n![图][图一]\n", 1) + "\n[图一]: figure.png\n"
        self.assertTrue(self.preview(referenced)["issues"])
        for image in (None, b"\x89PNG\r\n\x1a\n", IMAGES["题干.png"]):
            data = io.BytesIO()
            with ZipFile(data, "w") as bundle:
                bundle.writestr("paper.md", referenced)
                if image:
                    bundle.writestr("figure.png", image)
            preview = self.ok(self.client.post("/api/bank/imports/preview", content=data.getvalue(),
                                               headers={"Content-Type": "application/zip"}))
            if image is None or len(image) == 8:
                self.assertTrue(preview["issues"])
                self.assertEqual(self.client.post(f"/api/bank/imports/{preview['id']}/commit").status_code, 422)
            else:
                self.assertFalse(preview["issues"])
                self.assertEqual(len(preview["questions"][0]["images"]), 1)

    def test_html_marked_choices_hide_checks_and_block_disputed_or_extra_answers(self):
        marked = SAMPLE.replace("：ABD", "：C、A")
        lines = marked.splitlines()
        for n, line in enumerate(lines):
            if line.startswith("- **A**. 今年面向青少年的活动场次"):
                lines[n] = "- **A**. <p>一 ✅</p>  "
            if line.startswith("- **C**. 今年至少有 1200"):
                lines[n] = "- **C**. <span>三 <em>&#x2705;&#xfe0f;&nbsp;</em></span> "
        marked = "\n".join(lines)
        pre = self.preview(marked)
        self.assertEqual(pre["issues"], [])
        opts = pre["questions"][1]["options"]
        self.assertEqual([opts[i]["text"] for i in (0, 2)], ["一", "三"])
        questions = self.upload(marked)
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [questions[1]["id"]]}))
        self.assertNotIn("✅", self.client.get("/api/tasks/" + task["task_id"]).text)
        for bad in (marked.replace("：C、A", "：BC"), marked.replace("：C、A", "：C、A\n**答案**：BD"),
                    SAMPLE.replace("：ABD", "：ABD\n**答案**：ABD"),
                    SAMPLE.replace("：ABD", "：ABD\n  **答案**：CD")):
            pre = self.preview(bad)
            self.assertTrue(any("第 2 题" in reason for reason in pre["issues"]))
            self.assertEqual(self.client.post(f"/api/bank/imports/{pre['id']}/commit").status_code, 422)

    def test_schedule_tracks_concept_identity_after_renaming_and_restoring(self):
        day = date.today().isoformat()
        url = "/api/knowledge/schedule"

        def archive(name, aliases=()):
            entry = {**ENTRY, "concept": name, "aliases": list(aliases)}
            pre = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [entry]}))
            return self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))["concept_ids"]["a"]

        def schedule(name):
            return self.ok(self.client.post(url, json={**KEY, "topic": name, "day": day}))["id"]

        concept = archive("自定量")
        first = schedule("自定量")
        edit = {"title": "仍然按我的标题", "day": day, "minutes": 10, "activity": "review",
                "criterion": "回看", "concept_id": concept, "focus_id": None, "status": "todo"}
        self.client.put("/api/plan/items/" + first, json=edit).raise_for_status()
        manual_id = str(uuid4())
        # A manually linked duplicate is now protected by P2. Keep the unrelated
        # same-title task in this test of historical map identity.
        self.client.put("/api/plan/items/" + manual_id, json={**edit, "concept_id": None}).raise_for_status()
        self.assertEqual(archive("增长量"), concept)
        self.assertEqual(schedule("增长量"), first)
        self.assertEqual(archive("自定总量", [KEY["topic"]]), concept)
        self.assertEqual(schedule(KEY["topic"]), first)
        plans = self.ok(self.client.get("/api/plan", params={"day": day}))["items"]
        self.assertEqual(len(plans), 2)
        auto, manual = plans
        self.assertEqual((auto["review_module"], auto["review_topic"]), (KEY["module"], KEY["topic"]))
        self.assertEqual(auto["title"], edit["title"])
        self.assertIsNone(manual.get("review_topic"))
        self.client.put("/api/plan/items/" + first, json={**edit, "status": "cancelled"}).raise_for_status()
        second = schedule(KEY["topic"])
        self.assertNotIn(second, (first, manual_id))
        self.assertEqual(self.client.put("/api/plan/items/" + first, json=edit).status_code, 409)

    def test_upgrade_016_resolves_renamed_origin_even_if_plan_link_is_edited(self):
        path = self.legacy_db(16)
        day = date.today().isoformat()
        cid, item_id = str(uuid4()), str(uuid4())
        with sqlite3.connect(path) as db:
            db.execute("INSERT INTO learning_concepts(id, module, concept) VALUES (?, ?, ?)",
                       (cid, KEY["module"], KEY["topic"]))
            db.execute("""
                INSERT INTO knowledge_checks VALUES (?, ?, '资料分析', '改名前的考点', 0, ?, '题', '要点',
                                                     '回答', 'good', 1, ?)
            """, (str(uuid4()), cid, day, day))
            db.execute("""
                INSERT INTO plan_items(id, day, original_day, title, activity, minutes, criterion,
                                       concept_id, status, review_module, review_topic)
                VALUES (?, ?, ?, '原计划', 'review', 10, '标准', ?, 'todo', '资料分析', '改名前的考点')
            """, (item_id, day, day, cid))
        with TestClient(create_app(path, False)) as other:
            edit = {"title": "我的标题", "day": day, "minutes": 10, "activity": "review",
                    "criterion": "回看", "concept_id": None, "focus_id": None, "status": "todo"}
            other.put("/api/plan/items/" + item_id, json=edit).raise_for_status()
            scheduled = self.ok(other.post("/api/knowledge/schedule", json={**KEY, "day": day}))
            self.assertEqual(scheduled["id"], item_id)
            plan, = self.ok(other.get("/api/plan"))["items"]
            self.assertIsNone(plan["concept_id"])
            self.assertEqual(plan["review_topic"], KEY["topic"])

    def test_upgrade_016_uses_map_origin_instead_of_manually_changed_plan_link(self):
        path = self.legacy_db(16)
        day = date.today().isoformat()
        original, edited, item_id = (str(uuid4()) for _ in range(3))
        missing, ambiguous = str(uuid4()), str(uuid4())
        with sqlite3.connect(path) as db:
            for cid, name in [(original, "增长量"), (edited, "分母选择")]:
                db.execute("INSERT INTO learning_concepts(id, module, concept) VALUES (?, '资料分析', ?)", (cid, name))
                for prior in (name, "曾用名称"):
                    db.execute("""
                        INSERT INTO knowledge_checks VALUES (?, ?, '资料分析', ?, 0, ?, '题', '要点',
                                                             '回答', 'good', 1, ?)
                    """, (str(uuid4()), cid, prior, day, day))
            for pid, module, topic in [(item_id, "资料分析", "增长量"), (missing, "数量关系", "分母选择"),
                                       (ambiguous, "资料分析", "曾用名称")]:
                db.execute("""
                    INSERT INTO plan_items(id, day, original_day, title, activity, minutes, criterion,
                                           concept_id, status, review_module, review_topic)
                    VALUES (?, ?, ?, '用户编辑过的标题', 'review', 10, '标准', ?, 'todo', ?, ?)
                """, (pid, day, day, edited, module, topic))
        with TestClient(create_app(path, False)) as other:
            plans = {p["id"]: p for p in self.ok(other.get("/api/plan"))["items"]}
            self.assertEqual(plans[item_id]["concept_id"], edited)
            self.assertEqual(plans[item_id]["review_topic"], "增长量")
            self.assertEqual(plans[missing]["review_module"], "数量关系")
            self.assertEqual(plans[ambiguous]["review_topic"], "曾用名称")

            def schedule(topic):
                body = {"module": "资料分析", "topic": topic, "day": day}
                return self.ok(other.post("/api/knowledge/schedule", json=body))["id"]

            self.assertNotIn(schedule("分母选择"), plans)
            self.assertEqual(schedule("增长量"), item_id)
        with sqlite3.connect(path) as db:
            origins = dict(db.execute("SELECT id, review_concept_id FROM plan_items"))
            self.assertEqual(origins[item_id], original)
            self.assertIsNone(origins[missing])
            self.assertIsNone(origins[ambiguous])

    def test_review_shows_actual_plan_date_and_status_after_edit_and_restart(self):
        base, ids = self.practice()
        result = self.ok(self.client.put(base + "/submission", json={"answers": {}}))
        url = "/api/attempts/" + result["attempt_id"]
        review = self.ok(self.client.post(url + "/review"))["review"]
        self.assertTrue(all(row["plan_day"] is None and row["plan_status"] is None for row in review["items"]))
        endpoint = f"{url}/review/{ids[0]}/adopt"
        body = {"day": (date.today() + timedelta(days=1)).isoformat(), "title": "重新分析", "minutes": 10}
        adopted = self.ok(self.client.post(endpoint, json=body))
        self.assertEqual((adopted["plan_day"], adopted["plan_status"]), (body["day"], "todo"))
        day = (date.today() + timedelta(days=10)).isoformat()
        edit = {**body, "day": day, "activity": "review", "criterion": "核对",
                "concept_id": adopted["concept_id"], "focus_id": None}
        with TestClient(create_app(self.db, False)) as other:
            for status in ("todo", "done", "todo", "cancelled"):
                other.put("/api/plan/items/" + adopted["plan_item_id"], json={**edit, "status": status}).raise_for_status()
                current = self.ok(self.client.post(endpoint, json=body))
                self.assertEqual((current["plan_day"], current["plan_status"]), (day, status))
                items = self.ok(other.get(url))["review"]["items"]
                self.assertEqual(next(row for row in items if row["question_id"] == ids[0]), current)

    def test_repeated_preview_of_returning_label_reuses_pending_decision(self):
        other = SAMPLE.replace("增长率的比较基准", "增长量")
        self.upload()
        original = self.preview(other)
        self.ok(self.client.post(f"/api/bank/imports/{original['id']}/commit"))
        self.upload()
        data = io.BytesIO()
        with ZipFile(data, "w") as bundle:
            bundle.writestr("test.md", other)
        ids = []
        for raw, mime in [(data.getvalue(), "application/zip"), (other.encode(), "text/markdown"),
                          (data.getvalue(), "application/zip")]:
            request = self.client.post("/api/bank/imports/preview", content=raw, headers={"Content-Type": mime})
            ids.append(self.ok(request)["id"])
        self.assertEqual(len(set(ids)), 1)
        self.assertNotEqual(ids[0], original["id"])
        self.ok(self.client.post(f"/api/bank/imports/{original['id']}/commit"))
        self.assertEqual(self.ok(self.client.get("/api/bank/questions"))["questions"][0]["topic"], KEY["topic"])
