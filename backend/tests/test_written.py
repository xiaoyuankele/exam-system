import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import exam_store, local_review
from backend.main import create_app
from backend.tests.test_exam_sessions import picture


SAMPLE = (Path(__file__).resolve().parents[2] / "content/mixed-practice.md").read_text()
TEXT = "  一、开放时间单一。\n二、预约不便。\n"
DRAFT = {"note": "", "excluded": [], "uncertain": [], "confidence": "unknown",
         "seconds": None, "choices": [], "selected": TEXT, "version": 0}
FREE = "# 自主练笔\n## 第 1 题 <sub>qid essay.01 · 增长量</sub>\n**题型**：主观题\n概括增长量。"


class WrittenTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "written.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))

    def ok(self, result):
        self.assertEqual(result.status_code, 200, result.text[:200])
        return result.json()

    def preview(self, text=SAMPLE):
        return self.ok(self.client.post("/api/bank/imports/preview", content=text.encode(),
                                        headers={"Content-Type": "text/markdown"}))

    def task(self, kind="practice", *, text=SAMPLE, mixed=False):
        preview = self.preview(text)
        self.assertFalse(preview["issues"])
        self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))
        questions = self.ok(self.client.get("/api/bank/questions"))["questions"]
        ids = [q["id"] for q in questions if mixed or q["question_type"] == "written"]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": ids, "kind": kind}))
        return "/api/tasks/" + task["task_id"], ids

    def submit(self, base, answers):
        attempt = self.ok(self.client.put(base + "/submission", json={"answers": answers}))
        return "/api/attempts/" + attempt["attempt_id"]

    def test_builtin_mixed_template_and_blind_task(self):
        self.assertEqual(self.client.get("/api/bank/mixed.md").content, SAMPLE.encode())
        preview = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.assertEqual(preview, self.preview())
        self.assertEqual(preview["issues"], [])
        q = preview["questions"][4]
        self.assertEqual((q["question_type"], q["word_limit"], q["self_max_score"]), ("written", 100, 10))
        self.assertIn("空闲时段错位", q["reference_answer"])
        base, ids = self.task(mixed=True)
        result = self.ok(self.client.get(base))["task"]["questions"]
        self.assertEqual([q["id"] for q in result], ids)
        self.assertEqual(result[4]["material"], result[5]["material"])
        self.assertEqual((result[4]["word_limit"], result[4]["self_max_score"], result[4]["options"]), (100, 10, []))
        self.assertNotIn("reference_answer", result[4])
        self.assertNotIn("空闲时段错位", str(result))
        self.assertNotIn("可按四方面自评", str(result))
        for endpoint in ("/api/bank/mixed.md?path=other", "/api/bank/imports/mixed?path=other"):
            method = "POST" if "imports" in endpoint else "GET"
            self.assertEqual(self.client.request(method, endpoint).status_code, 422)
        self.assertEqual(self.client.post("/api/bank/imports/mixed", content=b"anything").status_code, 422)

    def test_invalid_written_headers_are_blocking(self):
        for header in ("**字数**：0", "**分值**：-1", "**分值**：10.5", "**字数**：100\n**字数**：101",
                       "**分值**：15\n**分值**：20", "**字数**：一百", "**字数**：", "**答案**：A",
                       "**参考答案**\n一\n**参考答案**\n二"):
            pre = self.preview(FREE.replace("概括", header + "\n概括"))
            self.assertTrue(pre["issues"], header)
            self.assertEqual(self.client.post(f"/api/bank/imports/{pre['id']}/commit").status_code, 422)

    def test_common_reference_and_explanation_forms_never_leak_into_task(self):
        for header in ("\n　**参考答案**：", "\n**参考答案：**", " **参考答案**", "\n**参考答案:**"):
            text = FREE + header + "统一开放时段\n  **解析**\n按点自评"
            p = self.preview(text)
            self.assertFalse(p["issues"])
            question, = p["questions"]
            self.assertEqual((question["reference_answer"], question["explanation"]), ("统一开放时段", "按点自评"))
            base, _ = self.task(text=text)
            result = self.client.get(base).text
            self.assertNotIn("统一开放时段", result)
            self.assertNotIn("按点自评", result)
        no_key = FREE + "\n  **解析**：按点自评"
        base, _ = self.task(text=no_key)
        self.assertNotIn("按点自评", self.client.get(base).text)
        old = self.preview(SAMPLE)
        alternate = SAMPLE.replace("**答案**：", "　**答案：**").replace("**解析**", "  **解析：**")
        self.assertEqual(self.preview(alternate), old)

    def test_ambiguous_reference_in_stem_or_shared_material_blocks_import(self):
        for text in (FREE + "\n**参考答案：遗漏结束标记",
                     SAMPLE.replace("## 材料 2", "## 材料 2\n **解析**：勿下发"),
                     SAMPLE.replace("## 材料 1", "## 材料 1\n **答案：**C")):
            pre = self.preview(text)
            self.assertTrue(pre["issues"])
            self.assertEqual(self.client.post(f"/api/bank/imports/{pre['id']}/commit").status_code, 422)

    def test_html_and_plain_reference_labels_cannot_enter_visible_fields(self):
        for label in ("<strong>参考答案：</strong>", "<b><span>参考</span>答案</b>：",
                      "<div><strong>解<em>析</em>&#xff1a;</strong></div>", "<p>官方解析：</p>",
                      "　参考答案：", "   解析:", "答案：", "<strong>解析</strong><br>",
                      "<strong>参考答案</strong>", "<b>解析</b>", "【参考答案】"):
            marker = label + "统一开放时段"
            for text in (FREE + "\n" + marker, SAMPLE.replace("## 材料 2", "## 材料 2\n" + marker),
                         SAMPLE.replace("今年阅读活动总场次", marker + "\n今年阅读活动总场次")):
                with self.subTest(marker=label):
                    pre = self.preview(text)
                    self.assertTrue(any("题" in message for message in pre["issues"]))
                    self.assertEqual(self.client.post(f"/api/bank/imports/{pre['id']}/commit").status_code, 422)
        self.assertTrue(self.preview(FREE + "<strong>参考答案：</strong>统一开放时段")["issues"])
        prose = "请解析以下句子，解释“参考答案”的含义。<strong>答案</strong>是否充分？"
        self.assertFalse(self.preview(FREE + "\n" + prose)["issues"])
        self.assertFalse(self.preview(SAMPLE.replace("## 材料 1", "## 材料 1\n" + prose))["issues"])

    def test_unwritten_can_reflect_but_cannot_self_score(self):
        base, (_, qid) = self.task()
        url = self.submit(base, {qid: "　\n "})
        endpoint = f"{url}/written/{qid}"
        body = {"reflection": "没来得及写。", "version": 0, "score": None}
        for score in (0, 12):
            self.assertEqual(self.client.put(endpoint, json={**body, "score": score}).status_code, 422)
        self.assertIsNone(self.ok(self.client.put(endpoint, json=body))["score"])
        detail = self.ok(self.client.get(url))
        self.assertEqual((detail["written_count"], detail["written_pending"]), (0, 0))

    def test_mixed_submission_keeps_objective_denominators_and_written_text(self):
        base, ids = self.task(mixed=True)
        answers = dict(zip(ids, ["C", "DBA", "A", "A", TEXT, " \n "]))
        url = self.submit(base, answers)
        detail = self.ok(self.client.get(url))
        self.assertEqual((detail["score"], detail["max_score"]), (3, 4))
        self.assertEqual(detail["answers"][ids[4]], TEXT)
        self.assertNotIn(ids[5], detail["answers"])
        first, second = detail["results"][-2:]
        self.assertEqual((first["outcome"], second["outcome"]), ("written", "unanswered"))
        self.assertIsNone(first["correct_option_id"])
        self.assertIn("空闲时段错位", first["reference_answer"])
        summary, = self.ok(self.client.get("/api/attempts"))["attempts"]
        self.assertEqual((summary["correct_count"], summary["wrong_count"], summary["unanswered_count"]), (3, 1, 0))
        for item in (summary, detail):
            self.assertEqual((item["written_total"], item["written_count"], item["written_pending"]), (2, 1, 1))
        reviewed = self.ok(self.client.post(url + "/review"))["review"]
        self.assertIn("3/4", reviewed["summary"])
        self.assertNotIn("未答 1 题", reviewed["summary"])
        self.assertNotIn(TEXT, str(reviewed))
        with exam_store._transaction(self.db) as db:
            requests = local_review._requests(db, detail["id"])
        self.assertTrue(all(r["question_id"] in ids[:4] for r in requests))
        self.assertEqual(self.client.put(url + "/written/" + ids[0],
                                         json={"score": 1, "reflection": "", "version": 0}).status_code, 422)

    def test_text_draft_deadline_and_no_fake_changes(self):
        base, (qid, _) = self.task("mock")
        deadline = datetime.fromisoformat(self.ok(self.client.get(base))["task"]["deadline"])
        endpoint = f"{base}/decisions/{qid}"
        first = self.ok(self.client.put(endpoint, json=DRAFT))
        long_text = TEXT * 15
        last = {**DRAFT, "selected": long_text, "version": first["version"]}
        saved = self.ok(self.client.put(endpoint, json=last))
        self.assertEqual(self.client.put(endpoint, json=DRAFT).status_code, 409)
        with TestClient(create_app(self.db, False)) as other:
            self.assertEqual(self.ok(other.get(base + "/decisions"))["decisions"], [saved])
            with patch("backend.exam_store.utc_now", return_value=deadline + timedelta(seconds=1)):
                self.assertEqual(other.put(endpoint, json={**DRAFT, "version": saved["version"]}).status_code, 409)
                task = self.ok(other.get(base))["task"]
        url = "/api/attempts/" + task["attempt_id"]
        detail = self.ok(self.client.post(url + "/review"))
        self.assertEqual(detail["answers"], {qid: long_text})
        self.assertIsNone(detail["score"])
        self.assertIsNone(detail["max_score"])
        self.assertNotIn("0/0", detail["review"]["summary"])
        rows = self.ok(self.client.get("/api/performance"))["rows"]
        self.assertEqual([r["outcome"] for r in rows], ["written", "unanswered"])
        for row in rows:
            self.assertEqual((row["points"], row["earned"], row["changed"]), (None, None, False))
        self.assertEqual(self.submit(base, {qid: long_text}), url)

    def test_concurrent_assessments_are_versioned_and_isolated(self):
        base, (qid, second) = self.task()
        url = self.submit(base, {qid: TEXT, second: "练笔"})
        endpoint = f"{url}/written/{qid}"
        body = {"score": 8.5, "reflection": "少写一点。", "version": 0}
        for invalid in ({"score": 11}, {"score": -1}, {"score": True}, {"score": None, "reflection": "　"}):
            self.assertEqual(self.client.put(endpoint, json={**body, **invalid}).status_code, 422)
        with ThreadPoolExecutor(max_workers=3) as pool:
            attempts = list(pool.map(lambda n: self.client.put(endpoint, json={**body, "score": n}), [7, 8, 9]))
        self.assertEqual(sorted(r.status_code for r in attempts), [200, 409, 409])
        first = next(r.json() for r in attempts if r.status_code == 200)
        self.assertEqual(first["version"], 1)
        self.assertEqual(self.ok(self.client.put(endpoint, json={**body, "score": first["score"]})), first)
        confirmed = self.ok(self.client.put(endpoint, json={**body, "version": 1}))
        self.assertEqual((confirmed["score"], confirmed["version"]), (8.5, 2))
        self.assertTrue(confirmed["assessed_at"])
        with TestClient(create_app(self.db, False)) as other:
            result = self.ok(other.get(url))
            self.assertEqual(result["results"][0]["self_assessment"], confirmed)
            self.assertIsNone(result["results"][1]["self_assessment"])
            self.assertEqual(result["answers"][qid], TEXT)
            self.assertEqual(result["written_pending"], 1)
            history, = self.ok(other.get("/api/attempts"))["attempts"]
            self.assertEqual((history["score"], history["max_score"], history["written_pending"]), (None, None, 1))
        base2, _ = self.task()
        retry = self.submit(base2, {qid: "另一次练习"})
        self.assertIsNone(self.ok(self.client.get(retry))["results"][0]["self_assessment"])
        self.assertEqual(self.client.put(url + "/written/other", json=body).status_code, 404)

    def test_free_writing_without_score_or_key_and_validation(self):
        base, (qid,) = self.task(text=FREE)
        for invalid in ({"choices": ["全文"]}, {"excluded": ["A"]}, {"selected": "字" * 20001}):
            bad = self.client.put(f"{base}/decisions/{qid}", json={**DRAFT, **invalid})
            self.assertEqual(bad.status_code, 422)
        self.assertEqual(self.client.put(base + "/submission", json={"answers": {qid: "字"*20001}}).status_code, 422)
        url = self.submit(base, {qid: TEXT})
        result, = self.ok(self.client.get(url))["results"]
        self.assertIsNone(result["reference_answer"])
        endpoint = f"{url}/written/{qid}"
        body = {"score": None, "reflection": "下次先列提纲。", "version": 0}
        self.assertEqual(self.client.put(endpoint, json={**body, "score": 1}).status_code, 422)
        self.assertEqual(self.ok(self.client.put(endpoint, json=body))["reflection"], body["reflection"])
        self.assertEqual(self.ok(self.client.get(url))["written_pending"], 0)
        reviewed = self.ok(self.client.post(url + "/review"))
        self.assertNotIn("参考选项", str(reviewed["review"]))
        with exam_store._transaction(self.db) as db:
            self.assertEqual(local_review._requests(db, reviewed["id"]), [])
        with patch("backend.local_review.available", return_value=True):
            result = self.ok(self.client.post(url + "/review", json={"mode": "local"}))
        self.assertFalse(result["local_review_available"])
        self.assertEqual((result["review_status"], result["review_error"]), ("ready", None))

    def test_paper_region_is_frozen_as_written_without_fabricating_text(self):
        base, (first, second) = self.task("paper")
        page_ids = []
        for _ in range(2):
            page_id = str(uuid4())
            page_ids.append(page_id)
            page = base + "/pages/" + page_id
            uploaded = self.ok(self.client.put(page, content=picture()))
            region = {"question_id": first, "x": 0, "y": 0, "width": 1, "height": 1}
            self.client.put(page + "/regions", json={"regions": [region, region],
                                                     "base_revision": uploaded["revision"]}).raise_for_status()
        task, = self.ok(self.client.get("/api/tasks/open"))["tasks"]
        self.assertEqual(task["answered"], 1)
        url = self.submit(base, {second: " "})
        detail = self.ok(self.client.post(url + "/review"))
        self.assertEqual(detail["answers"], {})
        self.assertEqual(detail["written_count"], 1)
        one, two = detail["results"]
        self.assertEqual((one["outcome"], one["has_paper_answer"], one["paper_page_ids"]), ("written", True, page_ids))
        self.assertEqual((two["outcome"], two["has_paper_answer"]), ("unanswered", False))
        self.assertIn("纸面", str(detail["review"]))
        self.ok(self.client.put(url + "/written/" + first, json={"score": 5, "reflection": "", "version": 0}))
        self.assertEqual(self.ok(self.client.get(url))["written_pending"], 0)

    def test_writing_and_paper_evidence_coexist_without_double_counting(self):
        base, ids = self.task("paper", mixed=True)
        page = base + "/pages/" + str(uuid4())
        uploaded = self.ok(self.client.put(page, content=picture()))
        region = {"question_id": ids[4], "x": 0, "y": 0, "width": 1, "height": 1}
        self.client.put(page + "/regions", json={"regions": [region, {**region, "question_id": ids[0]}],
                                                "base_revision": uploaded["revision"]}).raise_for_status()
        self.ok(self.client.put(base + "/decisions/" + ids[4], json=DRAFT))
        with patch("backend.paper.recognize_text", return_value="5. A\n6. B"):
            self.assertEqual(self.ok(self.client.post(page + "/recognize"))["candidates"], [])
        task, = self.ok(self.client.get("/api/tasks/open"))["tasks"]
        self.assertEqual(task["answered"], 1)
        url = self.submit(base, {ids[4]: TEXT})
        detail = self.ok(self.client.get(url))
        self.assertEqual((detail["written_count"], detail["answers"][ids[4]]), (1, TEXT))
        self.assertTrue(detail["results"][4]["has_paper_answer"])
        self.assertEqual(detail["results"][0]["outcome"], "unanswered")
        self.assertEqual(self.client.delete(page, params={"base_revision": uploaded["revision"]}).status_code, 409)

    def test_written_does_not_validate_new_objective_questions(self):
        base, (qid,) = self.task(text=FREE)
        key = {"module": "资料分析", "topic": "增长量"}
        self.client.put("/api/knowledge/checks/" + str(uuid4()), json={
            **key, "answer": "现期减基期", "rating": "good",
        }).raise_for_status()
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        endpoint = "/api/learning/concepts/" + concept["id"]
        self.client.put(endpoint + "/links", json={"question_ids": [qid]}).raise_for_status()
        self.assertEqual(self.client.post(endpoint + "/practice").status_code, 409)
        self.assertEqual(self.client.post("/api/knowledge/practice", json=key).status_code, 409)
        self.ok(self.client.put(base + "/decisions/" + qid, json={**DRAFT, "confidence": "independent"}))
        self.submit(base, {qid: TEXT})
        second, _ = self.task(text=FREE)
        self.submit(second, {})
        topic = next(r for r in self.ok(self.client.get("/api/knowledge"))["topics"] if r["topic"] == "增长量")
        for field in ("attempted", "correct", "wrong", "unanswered", "available", "guess", "assisted"):
            self.assertEqual(topic[field], 0, field)
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"][0]["suggestion"]["action"], "link")

    def test_reference_revision_and_retry_remain_pinned_to_submitted_version(self):
        base, (qid, _) = self.task()
        url = self.submit(base, {qid: TEXT})
        old = self.ok(self.client.get(url))
        revised = SAMPLE.replace("空闲时段错位", "休息时间不符").replace("**分值**：10", "**分值**：5")
        _, (new_qid, _) = self.task(text=revised)
        self.assertNotEqual(qid, new_qid)
        self.assertEqual(self.ok(self.client.get(url)), old)
        self.ok(self.client.put(url + "/written/" + qid, json={"score": 9, "reflection": "", "version": 0}))
        task = self.ok(self.client.post(url + "/retry", json={"question_ids": [qid]}))
        retry, = self.ok(self.client.get("/api/tasks/" + task["task_id"]))["task"]["questions"]
        self.assertEqual((retry["id"], retry["self_max_score"]), (qid, 10))
        self.assertNotIn("reference_answer", retry)
