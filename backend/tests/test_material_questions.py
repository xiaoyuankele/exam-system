import json
import os
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_material_metadata import pdf


ROOT = "/api/materials"
CANDIDATE = {
    "stem": "甲乙共有多少本书？",
    "options": [{"id": label, "text": str(i)} for i, label in enumerate("ABCD", 1)],
    "source_label": "", "source_number": "", "evidence": "甲乙共有多少本书？",
    "needs_figure": False, "warnings": [],
}


class QuestionTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.folder / "lecture.db"
        self.enterContext(patch.dict(os.environ, DASHSCOPE_API_KEY="", EXAM_AI_BUDGET_CNY="",
                                     EXAM_MINERU_PYTHON=str(self.folder / "missing")))
        self.client = self.enterContext(TestClient(create_app(self.path, False)))
        self.material = self.upload(pdf(3))
        self.base = ROOT + "/" + self.material["id"]
        self.url = self.base + "/questions"

    def upload(self, data, name="自制讲义.pdf"):
        return self.ok(self.client.post(ROOT, params={"filename": name}, content=data))

    def ok(self, r):
        self.assertEqual(r.status_code, 200, r.text[:200])
        return r.json()

    def test_status_and_confirmation_without_practice(self):
        status = self.ok(self.client.get("/api/ai/status"))
        self.assertFalse(status["configured"])
        self.assertEqual(status["model"], "qwen3.7-plus")
        self.assertEqual(status["usage"]["calls"], 0)
        body = {"page": 1, "candidate": CANDIDATE, "question_id": None}
        first = self.ok(self.client.post(self.url, json=body))
        self.assertFalse(first["existing"])
        self.assertEqual(self.ok(self.client.post(self.url, json=body)), {**first, "existing": True})
        self.assertEqual(self.ok(self.client.get(self.url))["items"], [first["item"]])
        self.assertEqual(self.ok(self.client.get("/api/bank/questions"))["questions"], [])
        self.assertEqual(self.ok(self.client.get("/api/attempts"))["attempts"], [])

    def bank(self):
        batch = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post(f"/api/bank/imports/{batch['id']}/commit"))
        return self.ok(self.client.get("/api/bank/questions"))["questions"]

    def test_link_rename_revision_swap_unlink_and_reopen_do_not_move_reader(self):
        first, second, *_ = self.bank()
        self.assertEqual(first["sources"], [])
        self.client.put(self.base + "/position", json={"position": 3}).raise_for_status()
        order = self.ok(self.client.get(ROOT))
        payload = {"page": 1, "candidate": CANDIDATE, "question_id": first["id"]}
        item = self.ok(self.client.post(self.url, json=payload))["item"]
        origin = self.ok(self.client.post(self.url, json={**payload, "page": 2}))["item"]
        self.assertNotEqual(item["id"], origin["id"])
        self.assertEqual(self.ok(self.client.get(ROOT)), order)
        other = self.upload(pdf(4), "其他课.pdf")
        other_url = f"{ROOT}/{other['id']}/questions"
        self.ok(self.client.post(other_url, json=payload))
        self.ok(self.client.patch(self.base, json={"base_revision": 0, "title": "新标题"}))
        current = self.ok(self.client.get("/api/bank/questions"))["questions"]
        self.assertEqual(len(current[0]["sources"]), 3)
        self.assertEqual({s["material_title"] for s in current[0]["sources"]}, {"新标题", "其他课"})
        self.assertFalse({"answer", "explanation", "correct_option_id"} & current[0].keys())
        patch_body = {"base_revision": item["revision"], "candidate": {**CANDIDATE, "stem": "修订的题干"},
                      "question_id": second["id"]}
        self.assertEqual(self.client.patch(other_url + "/" + item["id"], json=patch_body).status_code, 404)
        dest = self.url + "/" + item["id"]
        edited = self.ok(self.client.patch(dest, json=patch_body))
        self.assertEqual(edited["material_title"], "新标题")
        self.assertEqual(self.client.patch(dest, json=patch_body).status_code, 409)
        with TestClient(create_app(self.path, False)) as other_client:
            rows = self.ok(other_client.get("/api/bank/questions"))["questions"]
            self.assertEqual([len(q["sources"]) for q in rows[:2]], [2, 1])
            detached = self.ok(other_client.patch(dest, json={**patch_body, "base_revision": edited["revision"],
                                                             "question_id": None}))
            self.assertIsNone(detached["question_id"])
            self.assertEqual(self.ok(other_client.get("/api/bank/questions"))["questions"][1]["sources"], [])
            self.assertEqual(len(self.ok(other_client.get(self.url))["items"]), 2)

    def test_concurrent_duplicate_and_link_conflicts(self):
        first, second, *_ = self.bank()
        body = {"candidate": CANDIDATE, "page": 1, "question_id": first["id"]}
        with ThreadPoolExecutor(max_workers=4) as pool:
            saved = list(pool.map(lambda _: self.ok(self.client.post(self.url, json=body)), range(4)))
        self.assertEqual(sum(not r["existing"] for r in saved), 1)
        self.assertEqual(len({r["item"]["id"] for r in saved}), 1)
        changed = {**body, "candidate": {**CANDIDATE, "stem": "另一题"}}
        self.assertEqual(self.client.post(self.url, json=changed).status_code, 409)
        self.assertEqual(self.client.post(self.url, json={**body, "question_id": second["id"]}).status_code, 409)
        two = self.ok(self.client.post(self.url, json={**changed, "question_id": second["id"]}))["item"]
        for edit in ({"question_id": first["id"]}, {"candidate": CANDIDATE}):
            response = self.client.patch(self.url + "/" + two["id"], json={
                "base_revision": two["revision"], "candidate": two["candidate"], "question_id": second["id"], **edit})
            self.assertEqual(response.status_code, 409)
        self.assertEqual(len(self.ok(self.client.get(self.url))["items"]), 2)

    def test_page_and_binding_validation(self):
        body = {"candidate": CANDIDATE, "page": 1, "question_id": None}
        for patch_fields in [{"page": 0}, {"page": 4}, {"page": True}, {"id": str(uuid4())},
                             {"candidate": {**CANDIDATE, "answer": "A"}},
                             {"candidate": {**CANDIDATE, "stem": "  "}},
                             {"candidate": {**CANDIDATE, "options": [{"id": "A", "text": "x"}]*2}}]:
            self.assertEqual(self.client.post(self.url, json={**body, **patch_fields}).status_code, 422)
        self.assertEqual(self.client.post(self.url, json={**body, "question_id": "unknown"}).status_code, 404)
        non_pdf = self.upload(b"hello", "abc.txt")
        self.assertEqual(self.client.post(f"{ROOT}/{non_pdf['id']}/questions", json=body).status_code, 422)
        self.assertEqual(self.client.get(ROOT + "/missing/questions").status_code, 404)

    def test_layout_text_multiple_questions_numbers_and_uncertainty(self):
        from backend.question_parser import parse
        text = """# 例题 3
有十二个苹果，又买八个，一共有几个苹果？ A.12 B.18 C.20 D.22
参考答案：C
解析：忽略这句
【2021年国考地市级 第13题】依据下表，下列哪项正确？
A．3:5 B、40% C.  12:30 D. 4.50
"""
        a,b = parse(text)
        self.assertEqual(a["source_number"], "")
        self.assertEqual(a["source_label"], "")
        self.assertEqual([opt["text"] for opt in a["options"]], ["12","18","20","22"])
        self.assertNotIn("参考答案", str(a))
        self.assertEqual(b["source_number"], "13")
        self.assertIn("国考", b["source_label"])
        self.assertTrue(b["needs_figure"])
        self.assertEqual([opt["text"] for opt in b["options"]], ["3:5","40%","12:30","4.50"])
        self.assertTrue(b["warnings"])
        self.assertEqual(parse("学习要点：先看基期，再算增长量。"), [])
        q, = parse("例题 8. 下图表示什么？\nＡ．甲\nC.丙\nD.丁")
        self.assertEqual(q["options"][1], {"id": "B", "text": ""})
        self.assertEqual(q["source_number"], "")
        self.assertTrue(q["needs_figure"])
        self.assertTrue(q["warnings"])

    def test_local_parser_dotted_choices_and_missing_source(self):
        from backend.question_parser import parse
        for text in ["例题3\n\n一共有多少？ A.12 B.18 C.20 D.22",
                     "3.一共有多少？\nA.12B.18C.20D.22",
                     "例 3：一共有多少？\nA . 12\nB． 18\nC。20\nD、22",
                     "一共有多少？\nA\n12\nB\n18\nC\n20\nD\n22"]:
            with self.subTest(text=text):
                item, = parse(text)
                self.assertEqual(item["source_number"], "")
                self.assertEqual([v["text"] for v in item["options"]], ["12", "18", "20", "22"])

    def request(self, page=1, mode="local", **extra):
        return {"page": page, "mode": mode, "consent": mode == "cloud", "request_id": str(uuid4()), **extra}

    def synthetic_text(self, text, page=1):
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE material_segments SET text=? WHERE material_id=? AND position=?",
                       (text, self.material["id"], page))

    def test_local_read_and_ocr_fallback_do_not_touch_recency_or_save(self):
        self.synthetic_text("例题2.甲乙共有多少本书？ A.1 B.2 C.3 D.4")
        before = self.ok(self.client.get(ROOT))
        endpoint = self.url + "/extract"
        with patch("backend.page_ocr.recognize", side_effect=AssertionError("unexpected OCR")):
            result = self.ok(self.client.post(endpoint, json=self.request()))
            self.assertEqual(result["candidates"][0]["options"], CANDIDATE["options"])
            self.assertFalse(result["candidates"][0]["source_number"])
        with patch("backend.page_ocr.runtime", return_value=("unused", "unused")), \
                patch("backend.page_ocr.mineru", side_effect=OSError), \
                patch("backend.page_ocr.fallback", return_value="Vision"), \
                patch("backend.paper.recognize_text", return_value="多少本书？A.1B.2C.3D.4") as ocr:
            result = self.ok(self.client.post(endpoint, json=self.request(page=2)))
            self.assertEqual(result["engine"], "Vision")
            self.assertTrue(ocr.call_args.args[0].startswith(b"\x89PNG"))
            self.assertIn("MinerU", result["notice"])
        self.assertEqual(self.ok(self.client.get(ROOT)), before)
        self.assertEqual(self.ok(self.client.get(self.url)), {"items": []})
        self.assertEqual(self.client.post(endpoint, json=self.request(page=4)).status_code, 422)
        self.assertEqual(self.client.post(endpoint, json=self.request(page=False)).status_code, 422)

    def test_cloud_requires_json_consent_and_browser_origin(self):
        endpoint = self.url + "/extract"
        with patch.dict(os.environ, DASHSCOPE_API_KEY="mock-token"), \
                patch("http.client.HTTPSConnection.request", side_effect=AssertionError("unauthorized")) as send:
            for body in [self.request(mode="cloud", consent=False), self.request(mode="cloud", consent="true"),
                         self.request(mode="cloud", model="other"), self.request(mode="cloud", endpoint="https://invalid")]:
                self.assertEqual(self.client.post(endpoint, json=body).status_code, 422)
            body = self.request(mode="cloud")
            for headers in [{"Origin": "https://example.invalid"}, {"Origin": "null"},
                            {"Sec-Fetch-Site": "cross-site"}, {"Host": "rebinding.invalid", "Origin": "http://rebinding.invalid"}]:
                response = self.client.post(endpoint, json=body, headers=headers)
                self.assertIn(response.status_code, [403, 422])
            self.assertIn(self.client.post(endpoint, content=json.dumps(body)).status_code, [403, 422])
            self.assertFalse(send.called)

    def test_short_exam_labels_not_table_years_or_handout_indexes(self):
        from backend.question_parser import parse
        labels = "# 提升班-25湖南选调【扫码关注免费领取资料】\n"
        body = "18.某市的公交线路共有几条？ A.11 B.13 C.14 D.16"
        q, = parse(labels + body)
        self.assertEqual((q["source_label"], q["source_number"]), ("25湖南选调", "18"))
        self.assertEqual(q["stem"], "某市的公交线路共有几条？")
        self.assertNotIn("扫码", str(q))
        q, = parse("## 限时训练\n" + body)
        self.assertEqual((q["source_label"], q["source_number"]), ("", ""))
        q, = parse("2020年全国公路货运量统计表\n<table><tr><td>9</td></tr></table>\n" + body)
        self.assertFalse(q["source_label"])
        self.assertTrue(q["needs_figure"])
        q, = parse("# 特训课-23山东\n2024年全省居民收入表\n<table>甲</table>\n甲地收入是多少？A.2 B.3 C.4 D.5")
        self.assertEqual((q["source_label"], q["source_number"]), ("23山东", ""))
        self.assertEqual(q["stem"], "甲地收入是多少？")

    def test_figures_and_alphabetic_places_never_become_false_choices(self):
        from backend.question_parser import parse
        text = "## 计算技巧\n## 经典例题\n某物流企业安排车辆，条件如下：\n如果A、B两地同时发车，会在哪里相遇？\nA.甲\nB.乙\nC.丙\nD.丁\n<table><tr><td>1</td></tr></table>"
        q, = parse(text)
        self.assertTrue(q["stem"].startswith("某物流"))
        self.assertIn("如果A、B两地", q["stem"])
        self.assertEqual([o["text"] for o in q["options"]], list("甲乙丙丁"))
        self.assertTrue(q["needs_figure"])
        for ending in ["哪一种关系成立？", "总长为（）米。", "两者相差多少倍"]:
            q, = parse("## 模型讲解\n## 经典例题\n![](diagram.jpg)\n某物体移动，" + ending + "\n![](formula.png)")
            self.assertEqual(q["stem"], "某物体移动，" + ending)
            self.assertTrue(q["needs_figure"])
            self.assertEqual([o["text"] for o in q["options"]], [""] * 4)
        self.assertFalse(parse("## 课堂小结\n## 理论精讲\n比例关系与概念。\n<table>例</table>"))

    def cloud_setup(self):
        self.enterContext(patch.dict(os.environ, DASHSCOPE_API_KEY="not-a-real-key", EXAM_AI_BUDGET_CNY="1"))
        self.synthetic_text("甲乙共有多少本书？ A.1 B.2 C.3 D.4")
        self.enterContext(patch("backend.page_ocr.render", return_value=b"\x89PNG\r\n\x1a\nsynthetic"))
        return self.url + "/extract"

    @staticmethod
    def reply(*items):
        return {"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({"candidates": items})}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 30}}

    def test_cloud_cannot_substitute_evidence_options_numbers_or_repeat_candidates(self):
        from backend.question_parser import parse
        endpoint = self.cloud_setup()
        for same in (False, True):
            stem = "红蓝共有多少个球？"
            other = stem if same else "甲乙共有几辆车？"
            text = f"【2020年省考】第18题 {stem} A.11 B.22 C.33 D.44\n【2025年国考】第31题 {other} A.55 B.66 C.77 D.88"
            self.synthetic_text(text)
            local = parse(text)
            a, b = local
            for items in (({**a, "evidence": b["evidence"]}, b), (a, a), ({**a, "options": b["options"]}, b),
                          ({**a, "source_number": b["source_number"]}, b), ({**a, "source_label": b["source_label"]}, b)):
                with patch.dict("backend.question_provider.ADAPTERS", bailian=lambda *args: self.reply(*items)):
                    result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                    self.assertEqual(result["engine"], "PDF 文本层")
                    self.assertEqual(result["candidates"], local)
                    self.assertIn("核对", result["notice"])
            with patch.dict("backend.question_provider.ADAPTERS", bailian=lambda *args: self.reply(a, b)):
                result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                self.assertEqual(result["engine"], "qwen3.7-plus")
                self.assertEqual([r["source_number"] for r in result["candidates"]], ["18","31"])

    def test_cloud_grounding_usage_replay_and_restart(self):
        endpoint = self.cloud_setup()
        request = self.request(mode="cloud")
        invented = {**CANDIDATE, "source_number": "77", "source_label": "虚构卷别"}
        from unittest.mock import Mock
        service = Mock(return_value=self.reply(invented))
        with patch.dict("backend.question_provider.ADAPTERS", bailian=service):
            result = self.ok(self.client.post(endpoint, json=request))
            self.assertEqual(result["engine"], "qwen3.7-plus")
            q, = result["candidates"]
            self.assertEqual((q["source_label"], q["source_number"]), ("", ""))
            self.assertTrue(q["warnings"])
            self.assertEqual(self.ok(self.client.post(endpoint, json=request)), result)
            self.assertEqual(self.client.post(endpoint, json={**request, "page": 2}).status_code, 409)
            self.assertEqual(self.client.post(endpoint, json={**request, "mode": "local"}).status_code, 409)
            with TestClient(create_app(self.path, False)) as other:
                self.ok(other.post(endpoint, json=request))
            self.assertEqual(service.call_count, 1)
        status = self.ok(self.client.get("/api/ai/status"))
        self.assertEqual(status["usage"], {"calls": 1, "input_tokens": 100, "output_tokens": 30,
                                           "cost_cny": .00044, "limit_cny": 1})
        self.assertNotIn("not-a-real-key", str(status))
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            row = dict(db.execute("SELECT * FROM extraction_calls").fetchone())
            self.assertNotIn("not-a-real-key", str(row))
            self.assertNotIn("甲乙", str(row))
            self.assertEqual(row["state"], "verified")

    def test_no_key_bad_config_low_budget_and_timeout_keep_original(self):
        self.synthetic_text("甲乙共有多少本书？ A.1 B.2 C.3 D.4")
        endpoint = self.url + "/extract"
        with patch("http.client.HTTPSConnection.request", side_effect=AssertionError) as send:
            for secret, limit in (("", ""), ("fake", "0"), ("fake", "NaN"), ("fake", "-1"), ("fake","0.00001")):
                with patch.dict(os.environ, DASHSCOPE_API_KEY=secret, EXAM_AI_BUDGET_CNY=limit):
                    result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                    self.assertTrue(result["notice"])
                    self.assertEqual(len(result["candidates"]), 1)
                    self.assertFalse(self.ok(self.client.get("/api/ai/status"))["available"])
            self.assertFalse(send.called)
        endpoint = self.cloud_setup()
        from unittest.mock import Mock
        service = Mock(side_effect=TimeoutError("not-a-real-key"))
        with patch.dict("backend.question_provider.ADAPTERS", bailian=service):
            body = self.request(mode="cloud")
            for _ in range(2):
                result = self.ok(self.client.post(endpoint, json=body))
                self.assertNotIn("not-a-real-key", str(result))
                self.assertIn("保留本机", result["notice"])
                self.assertEqual(result["engine"], "PDF 文本层")
            self.assertEqual(service.call_count, 1)

    def test_banner_and_inline_labels_with_graph_and_no_expanded_dates(self):
        from backend.question_parser import parse
        for title, label, index in (("2025年省考第16题 ", "2025年省考", "16"),
                                    ("练习资料-23陕西\n48.", "23陕西", "48"),
                                    ("# 复习-22重庆\n## 各城市产量表\n12.", "22重庆", "12")):
            result, = parse(title + "这次共有几人？\nA.1 B.2 C.3 D.4")
            self.assertEqual((result["source_label"], result["source_number"], result["stem"]),
                             (label, index, "这次共有几人？"))

    def test_cjk_compatibility_and_mathematical_identity(self):
        from backend.question_parser import parse, normalized, checked_candidates
        page = "⼈均同⽐增⻓率多少？ Ａ．2² Ｂ．x₁ Ｃ．½ Ｄ．3×4"
        q, = parse(page)
        self.assertEqual(q["stem"], "人均同比增长率多少？")
        self.assertEqual([o["text"] for o in q["options"]], ["2²","x₁","½","3×4"])
        self.assertNotEqual(normalized("2²"), normalized("22"))
        self.assertNotEqual(normalized("x₁"), normalized("x1"))
        self.assertEqual(normalized("Ａ９ａ"), "A9a")
        alternative = {**q, "options": [{"id":"A","text":"22"}, *q["options"][1:]]}
        with self.assertRaises(ValueError):
            checked_candidates(json.dumps({"candidates":[alternative]}), page, [q], "fake")
        for stem in ("2² 等于多少？", "22 等于多少？"):
            res = self.ok(self.client.post(self.url, json={"candidate": {**q, "stem":stem}, "page":1}))
            self.assertFalse(res["existing"])

    def test_one_physical_page_to_fixed_https_destination_only(self):
        import base64
        import io
        from PIL import Image
        pages = [Image.new("RGB", (250, 160), color) for color in ["red", "blue"]]
        data = io.BytesIO()
        pages[0].save(data, format="PDF", save_all=True, append_images=pages[1:], resolution=100)
        page = self.upload(data.getvalue(), "不应发送的文件名.pdf")
        with sqlite3.connect(self.path) as db:
            for n, text in enumerate(["第一页的保密文字", "甲乙共有多少本书？ A.1 B.2 C.3 D.4"], 1):
                db.execute("UPDATE material_segments SET text=? WHERE material_id=? AND position=?", (text,page["id"],n))
        endpoint = ROOT + "/" + page["id"] + "/questions/extract"
        with patch.dict(os.environ, DASHSCOPE_API_KEY="not-a-real-key", OPENAI_BASE_URL="https://other.invalid"), \
                patch("backend.question_provider.http.client.HTTPSConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps(self.reply(CANDIDATE)).encode()
            result = self.ok(self.client.post(endpoint, json=self.request(page=2,mode="cloud")))
            self.assertEqual(result["engine"], "qwen3.7-plus")
            connection.assert_called_once_with("dashscope.aliyuncs.com", timeout=45)
            req = connection.return_value.request.call_args
            self.assertEqual(req.args, ("POST", "/compatible-mode/v1/chat/completions"))
            payload = json.loads(req.kwargs["body"])
            self.assertEqual(payload["model"], result["engine"])
            self.assertFalse(payload["enable_thinking"])
            self.assertNotIn("保密文字", str(payload))
            self.assertNotIn("不应发送", str(payload))
            self.assertNotIn("not-a-real-key", str(payload))
            image, text = payload["messages"][1]["content"]
            self.assertTrue(image["image_url"]["url"].startswith("data:image/png;base64,"))
            raw = base64.b64decode(image["image_url"]["url"].split(",")[1])
            with Image.open(io.BytesIO(raw)) as rendered:
                r,g,b = rendered.getpixel((10,10))
                self.assertGreater(b, 230)
                self.assertLess(r, 20)
            self.assertIn("甲乙共有", text["text"])
            self.assertNotIn(b"%PDF", raw)

    def test_concurrent_replay_and_atomic_budget(self):
        from threading import Event
        from unittest.mock import Mock
        endpoint = self.cloud_setup()
        req = self.request(mode="cloud")
        entered, release = Event(), Event()
        def dispatch(*args):
            entered.set()
            release.wait(5)
            return self.reply(CANDIDATE)
        service = Mock(side_effect=dispatch)
        with patch.dict("backend.question_provider.ADAPTERS", bailian=service), \
                patch.dict(os.environ, EXAM_AI_BUDGET_CNY="0.17"), ThreadPoolExecutor(max_workers=3) as pool:
            first = pool.submit(self.client.post, endpoint, json=req)
            self.assertTrue(entered.wait(3))
            try:
                retry = self.ok(self.client.post(endpoint, json=req))
                self.assertIn("未再次调用", retry["notice"])
                new = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                self.assertIn("预算不足", new["notice"])
                self.assertFalse(self.ok(self.client.get("/api/ai/status"))["available"])
            finally:
                release.set()
            self.assertEqual(self.ok(first.result())["engine"], "qwen3.7-plus")
            self.assertTrue(self.ok(self.client.get("/api/ai/status"))["available"])
            self.assertEqual(service.call_count, 1)

    def test_response_echo_untrusted_payload_redirect_and_invalid_usage_are_never_exposed(self):
        endpoint = self.cloud_setup()
        for status, reply in [
            (302, {"location":"https://other.invalid", "key":"not-a-real-key"}),
            (403, {"message": "not-a-real-key"}),
            (200, self.reply({**CANDIDATE,"warnings":["not-a-real-key"]})),
            (200, self.reply({**CANDIDATE,"answer":"B"})),
            (200, self.reply({**CANDIDATE,"evidence":"invented"})),
            (200, self.reply({"stem":"missing"})),
            (200, {**self.reply(CANDIDATE), "usage":{"prompt_tokens":True,"completion_tokens":-1}}),
        ]:
            with patch("backend.question_provider.http.client.HTTPSConnection") as connection:
                response=connection.return_value.getresponse.return_value
                response.status = status
                response.read.return_value = json.dumps(reply).encode()
                result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                self.assertNotIn("not-a-real-key", str(result))
                self.assertNotIn("other.invalid", str(result))
                self.assertEqual(result["engine"], "PDF 文本层")
                self.assertEqual(result["candidates"][0]["stem"], CANDIDATE["stem"])
                self.assertEqual(connection.call_count,1)

    def test_local_subprocesses_cannot_inherit_secrets(self):
        import subprocess
        from backend import page_ocr, paper
        with patch.dict(os.environ, DASHSCOPE_API_KEY="not-a-real-key", OTHER_KEY="private-value"), \
                patch("subprocess.run", return_value=subprocess.CompletedProcess([],0,b'{"text":"test","figure":false}')) as run:
            page_ocr.mineru(self.path, 1, (self.path, self.path))
            with patch("backend.paper.sys.platform", "darwin"), patch("shutil.which",return_value="swift"):
                paper.recognize_text(b"synthetic")
            for call in run.call_args_list:
                self.assertNotIn("DASHSCOPE_API_KEY", call.kwargs["env"])
                self.assertNotIn("OTHER_KEY", call.kwargs["env"])

    def test_same_page_new_section_clears_exam_and_only_adjacent_printed_numbers_continue(self):
        from backend.question_parser import parse
        first = "## 题组-25山东\n13.选择正确结果？A.2 B.4 C.6 D.8\n"
        for boundary in ("## 其他内容\n## 经典例题\n", "例题1：", "限时训练\n", "5.", "## 课堂练习\n14."):
            with self.subTest(boundary=boundary):
                a,b = parse(first + boundary + "比较两组数量？A.1 B.2 C.3 D.4")
                self.assertEqual((a["source_label"], a["source_number"]), ("25山东", "13"))
                self.assertEqual((b["source_label"], b["source_number"]), ("",""))
        a,b = parse(first+"14.哪天？ A.周一 B.周二 C.周三 D.周四")
        self.assertEqual((b["source_label"],b["source_number"]), ("25山东","14"))

    def test_model_stem_cannot_drop_negation_expression_or_context(self):
        from backend.question_parser import parse, checked_candidates
        for full,cut in [("以下不正确的是？","正确的是？"), ("以下不正确的是？","？"), ("2²等于多少？","等于多少？")]:
            text = full+" A.1 B.2 C.3 D.4"
            local = parse(text)
            with self.assertRaises(ValueError):
                checked_candidates(json.dumps({"candidates":[{**local[0], "stem":cut}]}),text,local,"mock-token")
        for stem in ["？", "的", "吗？", "……"]:
            with self.assertRaises(ValueError):
                checked_candidates(json.dumps({"candidates":[{**CANDIDATE, "stem":stem, "evidence":stem+"A.1 B.2 C.3 D.4"}]}),
                                   "", [], "mock-token")

    def test_two_adapters_share_confirmation_and_unsupported_models_cannot_receive_pages(self):
        from dataclasses import replace
        from unittest.mock import Mock
        from backend import question_provider as providers
        endpoint = self.cloud_setup()
        alternative = replace(providers.BAILIAN, adapter="test_local_mock", provider="模拟渠道", model="mock")
        first = Mock(return_value=self.reply(CANDIDATE))
        next_service = Mock(return_value=self.reply(CANDIDATE))
        with patch.dict(providers.ADAPTERS, {"bailian":first, alternative.adapter:next_service}):
            result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
            initial, = result["candidates"]
            original = self.ok(self.client.post(self.url, json={"page":1, "candidate": initial}))
            with patch.dict(providers.TASKS, {providers.TASK:alternative}):
                result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                equivalent, = result["candidates"]
                duplicate = self.ok(self.client.post(self.url, json={"page":1, "candidate": equivalent}))
                self.assertEqual(duplicate, {**original, "existing":True})
            for unsupported in (replace(alternative, supports_images=False), replace(alternative,supports_json=False)):
                with patch.dict(providers.TASKS, {providers.TASK:unsupported}):
                    result = self.ok(self.client.post(endpoint, json=self.request(mode="cloud")))
                    self.assertIn("不支持", result["notice"])
                    self.assertEqual(result["engine"], "PDF 文本层")
            self.assertEqual((first.call_count, next_service.call_count), (1,1))

    def test_prior_grade_unaffected_and_current_version_keeps_source(self):
        first = self.bank()[0]
        qid = first["id"]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids":[qid]}))["task_id"]
        attempt = self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers":{qid:"C"}}))
        url = "/api/attempts/" + attempt["attempt_id"]
        old = self.ok(self.client.get(url))
        before = self.ok(self.client.get("/api/performance"))
        body = {"page":2, "candidate":CANDIDATE, "question_id":qid}
        saved = self.ok(self.client.post(self.url,json=body))["item"]
        self.assertEqual(self.ok(self.client.get(url)), old)
        self.assertEqual(self.ok(self.client.get("/api/performance")), before)
        data = self.client.get("/api/bank/mixed.md").text.replace(first["stem"], first["stem"]+"（修订）")
        pre = self.ok(self.client.post("/api/bank/imports/preview", content=data.encode(),
                                       headers={"Content-Type":"text/markdown"}))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        revised = self.ok(self.client.get("/api/bank/questions"))["questions"][0]
        self.assertNotEqual(revised["id"], qid)
        self.assertEqual(revised["sources"][0]["id"], saved["id"])
        self.assertEqual(self.ok(self.client.get(self.url))["items"][0]["question_id"], revised["id"])
        self.assertEqual(self.client.post(self.url,json={**body,"page":3}).status_code,409)
        self.assertEqual(self.ok(self.client.get(url)), old)

    def test_upgrade_023_keeps_material_and_legacy_grading(self):
        from backend import exam_store, materials
        from backend.bank_store import insert_practice
        from hashlib import sha256
        path = self.folder / "old.db"
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        original = pdf()
        digest = sha256(original).hexdigest()
        materials.directory(path).mkdir()
        (materials.directory(path) / (digest+".pdf")).write_bytes(original)
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1,24):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            task = insert_practice(db, ["q1"], "原练习")
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,
                                      updated_at,revision,transcript_status,metadata_revision)
                VALUES ('old',?,'资料','数量关系','课.pdf','application/pdf','pdf',?,2,'2026-12-01T09:30:00Z',1,'ready',4)
            """,(digest,len(original)))
            db.execute("INSERT INTO material_transcripts VALUES ('old',1,'original',NULL,'2026-12-01T09:30:00Z',3)")
            db.execute("INSERT INTO material_segments VALUES ('old',1,0,1,'甲乙共有多少本书？ A.1 B.2 C.3 D.4')")
            db.execute("INSERT INTO material_bookmarks VALUES ('mark','old',2,'原笔记',NULL)")
        attempt = exam_store.submit(path,task,{"q1":"a"})["attempt_id"]
        old = exam_store.attempt(path,attempt)
        with TestClient(create_app(path, False)) as upgraded:
            result = self.ok(upgraded.post(ROOT + "/old/questions/extract",json=self.request()))
            self.assertEqual(result["candidates"][0]["stem"],CANDIDATE["stem"])
            row, = self.ok(upgraded.get(ROOT))["materials"]
            self.assertEqual((row["metadata_revision"],row["position"],row["transcript_revision"]), (4,2,1))
            self.assertEqual(self.ok(upgraded.get(ROOT+"/old"))["bookmarks"][0]["note"],"原笔记")
            self.assertEqual(self.ok(upgraded.get("/api/attempts/"+attempt)),old)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(),[])
