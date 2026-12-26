"""Course exercises use synthetic, original material and temporary databases."""

import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_material_metadata import pdf
from backend.tests.test_material_questions import CANDIDATE


ROOT = "/api/course-practice"
PUBLISH = {"answer": "B", "explanation": "仅在交卷后展示的讲解", "module": "资料分析",
           "category": "增长", "topic": "增长量", "confirmed": True}


class CoursePracticeTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))
        mid = self.ok(self.client.post("/api/materials", params={"filename": "课程.pdf", "module": "资料分析"},
                                       content=pdf()))["id"]
        self.base = "/api/materials/" + mid + "/questions"

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:180])
        return response.json()

    def example(self, candidate=CANDIDATE, page=1, qid=None):
        return self.ok(self.client.post(self.base, json={
            "candidate": candidate, "page": page, "question_id": qid,
        }))["item"]

    def test_empty_and_unknown(self):
        self.assertEqual(self.ok(self.client.get(ROOT + "/examples")), {"items": []})
        one = self.example()
        self.assertEqual(one["exposure"], "unknown")
        self.assertEqual(self.ok(self.client.get(self.base + "/" + one["id"] + "/matches"))["items"], [])

    def test_only_course_set_members_expose_the_flag_after_refresh_and_reopen(self):
        question, = self.bank([CANDIDATE], paper="讲义专项练习")
        qid = question["id"]
        ordinary = self.normal(qid)
        course = self.practice(self.mark(self.example(qid=qid), "taught"))

        def check(client):
            regular = self.ok(client.get("/api/tasks/" + ordinary))["task"]
            special = self.ok(client.get("/api/tasks/" + course))["task"]
            self.assertNotIn("is_course_practice", regular)
            self.assertIs(special["is_course_practice"], True)
            self.assertEqual(set(special) - set(regular), {"is_course_practice"})
            self.assertEqual(regular["questions"], special["questions"])
            self.assertNotIn("exposure", str(special))
            self.assertNotIn("correct_option_id", str(special))
            self.assertNotIn("合成保密讲解", str(special))
            return regular["title"], special["title"]

        self.assertEqual(check(self.client), ("讲义专项练习", "讲义专项练习"))
        self.submit(course, {qid: "A"})
        check(self.client)
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE tasks SET title='换过标题' WHERE id=?", (course,))
        with TestClient(create_app(self.db, False)) as reopened:
            self.assertEqual(check(reopened), ("讲义专项练习", "换过标题"))

    def bank(self, candidates, paper="2026年合成练习", material=""):
        content = "# " + paper + "\n"
        if material:
            content += "## 材料 1\n" + material + "\n"
        for i, candidate in enumerate(candidates, 1):
            content += f"## 第 {i} 题 <sub>qid test.{i} · 增长量</sub>\n\n{candidate['stem']}\n\n"
            for opt in candidate["options"]:
                content += f"- **{opt['id']}**. {opt['text']}\n"
            content += "\n**答案**：A\n\n**官方解析**\n合成保密讲解\n\n"
        pre = self.ok(self.client.post("/api/bank/imports/preview", content=content.encode(), headers={"Content-Type": "text/markdown"}))
        self.assertFalse(pre["issues"])
        self.ok(self.client.post("/api/bank/imports/" + pre["id"] + "/commit"))
        return [q for q in self.ok(self.client.get("/api/bank/questions"))["questions"] if q["paper"] == paper]

    def mark(self, item, label):
        return self.ok(self.client.put(ROOT + "/exposures/" + item["id"], json={
            "exposure": label, "base_revision": item["revision"]}))

    def publish(self, item, **changes):
        return self.client.post(self.base + "/" + item["id"] + "/publish", json={
            **PUBLISH, "base_revision": item["revision"], **changes})

    def bind(self, item, qid):
        return self.client.patch(self.base + "/" + item["id"], json={
            "base_revision": item["revision"], "candidate": item["candidate"], "question_id": qid})

    def selection(self, *items):
        return {"items": [{"example_id": i["id"], "question_id": i["question_id"], "revision": i["revision"]} for i in items]}

    def practice(self, *items):
        return self.ok(self.client.put(ROOT + "/sets/" + str(uuid4()), json=self.selection(*items)))["task_id"]

    def submit(self, task, answers, confidence="independent"):
        if confidence:
            for qid, choice in answers.items():
                self.ok(self.client.put(f"/api/tasks/{task}/decisions/{qid}", json={
                    "selected": choice, "choices": [choice], "excluded": [], "uncertain": [],
                    "note": "", "confidence": confidence, "seconds": None,
                }))
        attempt = self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": answers}))["attempt_id"]
        return self.ok(self.client.get("/api/attempts/" + attempt))

    def stats(self, task=None):
        return self.ok(self.client.get(ROOT + "/stats", params={"task_id": task} if task else {}))

    def counts(self, task=None):
        result = self.stats(task)
        return [result[k]["total"] for k in ("taught", "independent", "other")]

    def test_chinese_matches_reorder_change_negation_and_no_answer_or_automatic_binding(self):
        stem = "2023年甲市消费支出比上年增长12%，下列判断正确的是？"
        base = {**CANDIDATE, "stem": stem}
        cases = [base, {**base, "stem": stem.replace("12%", "21%")}, {**base, "stem": stem.replace("正确", "不正确")},
                 {**base, "options": [{**opt, "text": str(4-i)} for i, opt in enumerate(base["options"])]},
                 {**base, "stem": "哪条河流最终注入大海？"}]
        self.bank(cases)
        item = self.example(base)
        result = self.ok(self.client.get(self.base + "/" + item["id"] + "/matches"))
        self.assertEqual(result["revision"], 1)
        hits = {r["question"]["number"]: r for r in result["items"]}
        self.assertEqual(set(hits), {1, 2, 3, 4})
        self.assertEqual(list(hits)[0], 1)
        self.assertEqual((hits[1]["score"], hits[1]["year"], hits[1]["relation"]), (100, 2026, "exact"))
        self.assertTrue(all(h["relation"] == "similar" and h["score"] < 100 for n, h in hits.items() if n != 1))
        self.assertIn("次序", str(hits[4]["reasons"]))
        self.assertNotIn("合成保密讲解", str(result))
        self.assertNotIn("correct_option_id", str(result))
        self.assertEqual(self.ok(self.client.get(self.base))["items"], [item])
        self.assertEqual(self.publish(item).status_code, 409)

    def test_match_material_and_math_require_manual_check_limit_and_latest_only(self):
        base = {**CANDIDATE, "stem": "甲乙按2²的比值分配，共有多少本书？"}
        choices = [base] + [{**base, "stem": base["stem"].replace("2²", str(22+i))} for i in range(9)]
        old = self.bank(choices, "自制题", "共四十本。")
        item = self.example(base)
        endpoint = self.base + "/" + item["id"] + "/matches"
        hits = self.ok(self.client.get(endpoint))["items"]
        self.assertEqual(len(hits), 5)
        self.assertTrue(all(r["relation"] == "similar" and r["year"] is None for r in hits))
        self.assertIn("材料", str(hits[0]["reasons"]))
        self.assertIn("数值", str(hits[1]["reasons"]))
        self.bank([{**base, "stem": "完全不同的法条题"}], "自制题", "共四十本。")
        self.assertNotIn(old[0]["id"], str(self.ok(self.client.get(endpoint))))

    def test_publish_and_replay_secret_then_submit(self):
        one = self.example()
        pub = self.ok(self.publish(one))
        self.assertFalse(pub["existing"])
        self.assertEqual(self.ok(self.publish(one)), {**pub, "existing": True})
        qid, item = pub["question_id"], pub["item"]
        self.assertEqual((item["question_id"], item["exposure"], item["revision"]), (qid, "known", 2))
        self.assertEqual(self.publish(one, answer="C").status_code, 409)
        self.assertEqual(self.publish(item).status_code, 409)
        self.assertEqual(self.publish(self.example(page=2)).status_code, 409)
        item = self.mark(item, "unseen")
        self.assertEqual(item["exposure"], "known")
        task = self.practice(item)
        view = self.ok(self.client.get("/api/tasks/" + task))
        self.assertNotIn(PUBLISH["explanation"], str(view))
        self.assertNotIn("correct_option_id", str(view))
        self.assertNotIn("已知", str(view))
        self.assertEqual(self.counts(task), [0, 0, 0])
        submitted = self.submit(task, {qid: "B"})
        self.assertEqual(submitted["score"], 1)
        self.assertIn(PUBLISH["explanation"], str(submitted))
        self.assertEqual(submitted["results"][0]["mode"], "repeat")
        self.assertEqual(self.counts(task), [0, 0, 1])
        self.assertEqual(self.counts(), [0, 0, 1])

    def test_taught_unknown_and_unseen_grouping_stable_order_and_task_retry(self):
        from concurrent.futures import ThreadPoolExecutor
        questions = self.bank([{**CANDIDATE, "stem": "第" + str(i) + "组共有几本书？"} for i in range(3)])
        first, second, third = [self.example(qid=q["id"], page=i+1) for i, q in enumerate(questions)]
        first = self.mark(first, "taught")
        second = self.mark(second, "unseen")
        fourth = self.example({**CANDIDATE, "stem": "同题的另一份课堂摘录"}, page=2, qid=first["question_id"])
        self.assertEqual(fourth["exposure"], "taught")
        url = ROOT + "/sets/" + str(uuid4())
        body = self.selection(third, first, second, fourth)
        with ThreadPoolExecutor(max_workers=4) as pool:
            runs = list(pool.map(lambda _: self.ok(self.client.put(url, json=body)), range(4)))
        result = runs[0]
        self.assertEqual(runs, [result]*4)
        self.assertEqual((result["count"], result["duplicates"]), (3, 1))
        self.assertEqual(self.client.put(url, json=self.selection(first)).status_code, 409)
        task = result["task_id"]
        expected = [third["question_id"], first["question_id"], second["question_id"]]
        delivered = self.ok(self.client.get("/api/tasks/" + task))["task"]["questions"]
        self.assertEqual([q["id"] for q in delivered], expected)
        before = self.submit(task, {qid: "A" for qid in expected})
        self.assertEqual([r["mode"] for r in before["results"]], ["unknown", "repeat", "independent"])
        self.assertEqual(self.counts(task), [1, 1, 1])
        self.mark(second, "taught")
        self.assertEqual(self.counts(task), [1, 1, 1])
        self.assertEqual(self.ok(self.client.put(url, json=body)), result)
        self.assertEqual(self.ok(self.client.get("/api/attempts/" + before["id"])), before)

    def test_required_confirmations_and_no_embedded_answers(self):
        item = self.example()
        for changes in ({"answer": "E"}, {"confirmed": False}, {"confirmed": 1}, {"explanation": " "},
                        {"passage": "解析：提前展示讲解"}, {"passage": "<b>答案</b>：B"}, {"stem": "伪造"}):
            self.assertEqual(self.publish(item, **changes).status_code, 422, changes)
        for n, change in enumerate(({"options": CANDIDATE["options"][:3]}, {"stem": "根据上述材料，正确的是？"},
                                   {"needs_figure": True}, {"stem": "答案为B，问题？"},
                                   {"options": [{**o, "text": o["text"] + "✅"} for o in CANDIDATE["options"]]})):
            bad = self.example({**CANDIDATE, "stem": f"合成待核题目{n}", **change})
            self.assertEqual(self.publish(bad).status_code, 422, change)
        self.assertEqual(self.ok(self.client.get("/api/bank/questions"))["questions"], [])

    def topic(self):
        rows = self.ok(self.client.get("/api/knowledge"))["topics"]
        return next(t for t in rows if t["module"] == "资料分析" and t["topic"] == "增长量")

    def remove(self, kind, uid):
        for action in ("trash", "purge"):
            body = {"action": action, "items": [{"kind": kind, "id": uid}]}
            preview = self.ok(self.client.post("/api/trash/preview", json=body))
            self.assertTrue(preview["allowed"])
            self.ok(self.client.post("/api/trash/apply", json={
                **body, "token": preview["token"], "confirm_permanent": action == "purge"}))

    def normal(self, qid):
        return self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]

    def test_contact_before_binding_then_unlink_revision_rebind_delete_no_washing(self):
        original, = self.bank([CANDIDATE])
        item = self.mark(self.example(), "taught")
        self.assertEqual(self.topic()["available"], 1)
        bound = self.ok(self.bind(item, original["id"]))
        self.assertEqual(self.topic()["available"], 0)
        revised, = self.bank([{**CANDIDATE, "stem": "本次修订共有多少本书？"}])
        self.assertNotEqual(revised["id"], original["id"])
        self.assertEqual(self.bind(bound, original["id"]).status_code, 409)
        self.assertEqual(self.client.put(ROOT + "/sets/" + str(uuid4()), json=self.selection(bound)).status_code, 409)
        current, = self.ok(self.client.get(self.base))["items"]
        self.assertEqual((current["question_id"], current["exposure"]), (revised["id"], "taught"))
        corrected = self.mark(current, "unseen")
        self.assertEqual((corrected["exposure_label"], corrected["exposure"]), ("unseen", "known"))
        self.assertEqual(self.client.put(ROOT + "/exposures/" + item["id"], json={
            "base_revision": current["revision"], "exposure": "unknown"}).status_code, 409)
        detached = self.ok(self.bind(corrected, None))
        self.assertEqual(self.topic()["available"], 0)
        self.remove("example", detached["id"])
        self.assertEqual(self.client.post("/api/knowledge/practice", json={"module": "资料分析", "topic": "增长量"}).status_code, 409)
        self.assertEqual(self.topic()["available"], 0)
        newest = self.example(qid=revised["id"])
        self.assertEqual(newest["exposure"], "known")
        result = self.submit(self.normal(revised["id"]), {revised["id"]: "A"})
        self.assertEqual(result["results"][0]["mode"], "repeat")
        self.assertEqual(self.topic()["attempted"], 0)
        self.assertEqual(self.counts(), [0, 0, 1])

    def test_before_or_after_submission_does_not_reclassify_completed_first_attempt(self):
        one, two = self.bank([CANDIDATE, {**CANDIDATE, "stem": "下一题共有多少本书？"}])
        a, b = self.example(qid=one["id"]), self.example(qid=two["id"], page=2)
        attempt = self.submit(self.normal(one["id"]), {one["id"]: "A"})
        self.assertEqual(attempt["results"][0]["mode"], "independent")
        self.mark(a, "taught")
        self.assertEqual(self.ok(self.client.get("/api/attempts/" + attempt["id"])), attempt)
        task = self.practice(self.mark(b, "unseen"))
        self.mark(self.ok(self.client.get(self.base))["items"][1], "taught")
        later = self.submit(task, {two["id"]: "A"})
        self.assertEqual(later["results"][0]["mode"], "repeat")
        self.assertEqual(self.counts(), [1, 1, 0])
        self.assertEqual((self.topic()["attempted"], self.topic()["correct"]), (1, 1))
        self.assertEqual([r["mode"] for r in self.ok(self.client.get("/api/performance"))["rows"]],
                         ["repeat", "independent"])

    def test_selected_but_unanswered_assisted_and_repeat_are_not_independent(self):
        a, b = self.bank([CANDIDATE, {**CANDIDATE, "stem": "第二小组共有多少本书？"}])
        first = self.mark(self.example(qid=a["id"]), "unseen")
        second = self.mark(self.example(page=2, qid=b["id"]), "taught")
        task = self.practice(first, second)
        self.submit(task, {a["id"]: "B"}, "assisted")
        self.assertEqual(self.counts(task), [1, 0, 1])
        self.assertEqual(self.stats(task)["taught"]["unanswered"], 1)
        self.submit(self.practice(first), {a["id"]: "A"})
        self.assertEqual(self.counts(), [1, 0, 2])
        self.assertEqual(self.stats()["other"]["correct"], 1)
        self.assertEqual(self.client.get(ROOT + "/stats", params={"task_id": "missing"}).status_code, 404)

    def test_learning_practice_and_reports_agree_with_later_course_contact(self):
        original, = self.bank([CANDIDATE])
        selected = self.ok(self.client.post("/api/knowledge/practice", json={"module": "资料分析", "topic": "增长量"}))
        task = selected["task_id"]
        self.mark(self.example(qid=original["id"]), "taught")
        self.submit(task, {original["id"]: "A"})
        self.client.put("/api/learning/practices/" + task + "/mode", json={"mode": "independent"}).raise_for_status()
        center = self.ok(self.client.get("/api/learning"))["concepts"][0]
        self.assertTrue(center["links"][0]["seen"])
        self.assertEqual(center["practices"][0]["mode"], "repeat")
        self.assertEqual(self.counts(task), [1, 0, 0])
        self.assertEqual(self.topic()["attempted"], 0)
        self.assertEqual(self.ok(self.client.get("/api/reports/week"))["current"]["days"][-1]["independent_correct"], 0)

    def test_screenshot_copied_as_original_and_reopen_without_lecture(self):
        from backend.tests.test_artworks import payload, encoded, SCENE
        from backend.tests.test_exam_sessions import picture
        owner = self.example({**CANDIDATE, "stem": "如图，甲队完成几次？", "needs_figure": True})
        mid = owner["material_id"]
        wrong = self.example(page=2)
        raw = picture("JPEG")
        def artwork(host, page):
            source = {"material_id": mid, "page": page, "x": 0, "y": 0, "width": .5, "height": .8}
            return self.ok(self.client.put("/api/artworks/" + str(uuid4()), json=payload(
                host, source=source, original_base64=encoded(raw), scene=SCENE)))
        bad = artwork({"kind": "example", "id": wrong["id"]}, 2)
        self.assertEqual(self.publish(owner, figure_id=bad["id"]).status_code, 409)
        art = artwork({"kind": "example", "id": owner["id"]}, 1)
        item = self.ok(self.publish(owner, figure_id=art["id"], passage="补充的材料"))["item"]
        task = self.practice(item)
        task_url = "/api/tasks/" + task
        view = self.ok(self.client.get(task_url))
        q = view["task"]["questions"][0]
        self.assertIn("[[image:1]]", q["stem"])
        self.assertEqual(q["material"]["text"], "补充的材料")
        link = q["images"][0]["url"]
        self.assertEqual(self.client.get(link).content, raw)
        self.assertNotEqual(self.client.get(art["preview_url"]).content, raw)
        self.remove("example", owner["id"])
        self.remove("example", wrong["id"])
        self.remove("material", mid)
        with TestClient(create_app(self.db, False)) as reopened:
            self.assertEqual(self.ok(reopened.get(task_url))["task"]["questions"], view["task"]["questions"])
            self.assertEqual(reopened.get(link).content, raw)
            self.assertEqual(reopened.get(art["original_url"]).status_code, 404)
            self.assertEqual(self.ok(reopened.get(ROOT + "/examples"))["items"], [])
        self.assertEqual(self.submit(task, {item["question_id"]: "B"})["score"], 1)
        self.assertEqual(self.counts(task), [0, 0, 1])

    def test_publish_different_source_same_page_clip_and_reject_drawing_only(self):
        from backend.tests.test_artworks import payload, encoded
        from backend.tests.test_exam_sessions import picture
        item = self.example({**CANDIDATE, "needs_figure": True})
        mid = item["material_id"]
        note = {"kind": "note", "id": str(uuid4()), "material_id": mid}
        source = {"material_id": mid, "page": 1, "x": .2, "y": 0, "width": .5, "height": .8}
        blank = self.ok(self.client.put("/api/artworks/" + str(uuid4()), json=payload(note)))
        self.assertEqual(self.publish(item, figure_id=blank["id"]).status_code, 409)
        art = self.ok(self.client.put("/api/artworks/" + str(uuid4()), json=payload(
            note, source=source, original_base64=encoded(picture("JPEG")))))
        self.assertTrue(self.ok(self.publish(item, figure_id=art["id"]))["question_id"])

    def test_concurrent_publish_and_set_validation_never_partially_commit(self):
        from concurrent.futures import ThreadPoolExecutor
        one, two = self.example(), self.example(page=2)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(self.publish, [one, two, one, two]))
        self.assertEqual(sorted(r.status_code for r in results), [200, 200, 409, 409])
        winner = next(r.json()["item"] for r in results if r.status_code == 200)
        self.assertEqual(len(self.ok(self.client.get("/api/bank/questions"))["questions"]), 1)
        endpoint = ROOT + "/sets/" + str(uuid4())
        self.assertEqual(self.client.put(endpoint, json={"items": []}).status_code, 422)
        self.assertEqual(self.client.put(endpoint, json=self.selection(winner, winner)).status_code, 409)
        self.assertEqual(self.client.put(endpoint, json=self.selection(winner, {**winner, "id": "absent"})).status_code, 404)
        self.assertEqual(self.client.put(endpoint, json=self.selection({**winner, "question_id": "old"})).status_code, 409)
        self.assertEqual(self.client.put(endpoint, json=self.selection({**winner, "revision": 1})).status_code, 409)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tasks").fetchone()[0], 0)
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_equal_wording_but_distinct_passages_or_original_images(self):
        from backend.tests.test_artworks import payload, encoded
        from backend.tests.test_exam_sessions import picture
        base = {**CANDIDATE, "stem": "依据上述资料，总量是多少？"}
        one, two, three = (self.example(base, page=i) for i in (1, 2, 3))
        self.ok(self.publish(one, passage="甲有1本，乙有1本。"))
        self.assertEqual(self.publish(three, passage="甲有1本，乙有1本。").status_code, 409)
        self.ok(self.publish(two, passage="甲有1本，乙有2本。", answer="C"))
        hits = self.ok(self.client.get(self.base + "/" + three["id"] + "/matches"))["items"]
        self.assertEqual(len(hits), 2)
        self.assertTrue(all(h["relation"] == "similar" and "材料" in str(h["reasons"]) for h in hits))
        question = {**CANDIDATE, "stem": "根据图示求总量", "needs_figure": True}
        for i, fmt in enumerate(("PNG", "JPEG", "PNG"), 1):
            item = self.example(question, page=i)
            source = {"material_id": item["material_id"], "page": i, "x": 0, "y": 0, "width": 1, "height": 1}
            body = payload({"kind": "example", "id": item["id"]}, source=source,
                           original_base64=encoded(picture(fmt)), preview_base64=encoded(picture("WEBP")))
            figure = self.ok(self.client.put("/api/artworks/" + str(uuid4()), json=body))
            response = self.publish(item, figure_id=figure["id"])
            self.assertEqual(response.status_code, 409 if i == 3 else 200, response.text[:100])
        self.assertEqual(len(self.ok(self.client.get("/api/bank/questions"))["questions"]), 4)

    def test_answer_markers_and_invisible_content_cannot_leak_to_new_tasks(self):
        cues = ["[答案]B", "[正确答案] B", "【答案】Ｂ", "详解：正确为B", "正确答案选B",
                "（参考答案）：Ｂ", "A&#x2705;", "答案&#xff1a;Ｂ", "正\u200b确答案选Ｂ", "〔详解〕B",
                "答案是：Ｂ", "正确答案应该选A", "选项 B 正确，故选择 B"]
        item = self.example()
        for i, cue in enumerate(cues):
            with self.subTest(cue=cue):
                tagged = self.example({**CANDIDATE, "stem": f"题目{i}？\n{cue}"})
                self.assertEqual(self.publish(tagged).status_code, 422)
                self.assertEqual(self.publish(item, passage="说明\n" + cue).status_code, 422)
                options = [{**o, "text": o["text"] + (cue if o["id"] == "B" else "")} for o in CANDIDATE["options"]]
                opt = self.example({**CANDIDATE, "stem": f"选项异常{i}", "options": options})
                self.assertEqual(self.publish(opt).status_code, 422)
        for i, text in enumerate(("\u200b", "&nbsp;", "\u3000\u200d\ufeff", "&#160;", "<p>&nbsp;</p>")):
            empty = self.example({**CANDIDATE, "stem": f"空选项{i}",
                                  "options": [{**CANDIDATE["options"][0], "text": text}, *CANDIDATE["options"][1:]]})
            self.assertEqual(self.publish(empty).status_code, 422)
            self.assertEqual(self.publish(item, explanation=text).status_code, 422)
        self.assertEqual(self.ok(self.client.get("/api/bank/questions"))["questions"], [])
        normal = self.example({**CANDIDATE, "stem": "在解析几何课中，老师要求选择正确选项。若 1<x<5，哪个答案符合题意？"})
        self.ok(self.publish(normal))
        self.ok(self.publish(self.example({**CANDIDATE, "stem": "关于整数，以下表述正确的是？"})))

    def large_bank(self, dense=False):
        import json
        stem = "2025年甲地植树1200棵，同比增长20%，问上年植树多少棵？"
        opts = json.dumps(CANDIDATE["options"])
        def other(i):
            if i == 5999:
                return stem
            if i >= 5996 or dense:
                return stem.replace("1200", str(20000+i))
            return f"模拟样本{i}，下列园林建筑中位于北方沿海地区的是哪一座？"
        with sqlite3.connect(self.db) as db:
            db.executemany("""
                INSERT INTO question_versions(id,question_key,version,source,stem,options_json,correct_option_id)
                VALUES (?,?,1,'合成',?,?,'A')
            """, ((str(i), str(i), other(i), opts) for i in range(6000)))
            db.executemany("""
                INSERT INTO bank_versions VALUES (?,'2025年合成示例',?,?,'fingerprint',NULL,'[]','隐藏讲解','[]')
            """, ((str(i), f"own-{i}", i+1) for i in range(6000)))
        return self.base + "/" + self.example({**CANDIDATE, "stem": stem})["id"] + "/matches"

    def test_large_shortlist_no_per_candidate_queries_and_no_low_confidence_fill(self):
        from unittest.mock import patch
        route = self.large_bank()
        connect = sqlite3.connect
        calls = []
        def trace(*args, **kwargs):
            db = connect(*args, **kwargs)
            db.set_trace_callback(calls.append)
            return db
        with patch("backend.exam_store.sqlite3.connect", side_effect=trace):
            hits = self.ok(self.client.get(route))["items"]
        self.assertLess(len(calls), 14)
        self.assertEqual(len(hits), 4)
        self.assertEqual(hits[0]["question"]["number"], 6000)
        self.assertEqual(hits[0]["relation"], "exact")
        self.assertNotIn("隐藏讲解", str(hits))

    def test_catalog_groups_visibility_pinned_order_and_snapshot_after_source_revisions(self):
        questions = self.bank([CANDIDATE])
        question = questions[0]
        lesson = self.base.removesuffix("/questions")
        self.ok(self.client.patch(lesson, json={"base_revision": 0, "course": "基础班", "teacher": "老师甲", "chapter": "第二课"}))
        third = self.example(page=3, qid=question["id"])
        first = self.example(page=1)
        self.example(page=2)
        rows = self.ok(self.client.get(ROOT + "/examples"))["items"]
        self.assertEqual([r["item"]["page"] for r in rows], [1, 2, 3])
        self.assertEqual((rows[0]["course"], rows[0]["teacher"], rows[0]["chapter"]), ("基础班", "老师甲", "第二课"))
        self.assertIsNone(rows[0]["number"])
        self.assertEqual((rows[2]["module"], rows[2]["topic"], rows[2]["number"]), ("资料分析", "增长量", 1))
        task = self.practice(third)
        updated = self.bank([{**CANDIDATE, "stem": "新版题目有多少本书？"}])[0]
        self.assertNotEqual(updated["id"], third["question_id"])
        self.assertEqual(self.client.put(ROOT+"/sets/"+str(uuid4()), json=self.selection(third)).status_code, 409)
        self.remove("example", first["id"])
        self.remove("example", third["id"])
        self.assertEqual(len(self.ok(self.client.get(ROOT + "/examples"))["items"]), 1)
        actual, = self.ok(self.client.get("/api/tasks/" + task))["task"]["questions"]
        self.assertEqual(actual["id"], question["id"])
        self.assertEqual(self.submit(task, {question["id"]: "A"})["score"], 1)
        self.assertEqual(self.counts(), [0, 0, 1])
        with sqlite3.connect(self.db) as db:
            snapshot = db.execute("SELECT sources_json FROM course_set_items WHERE task_id=?", (task,)).fetchone()[0]
            self.assertIn("基础班", snapshot)
            self.assertIn("老师甲", snapshot)
            self.assertIn(third["id"], snapshot)

    def test_catalog_supplies_paper_and_type_for_objective_written_and_unlinked_examples(self):
        pre = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post("/api/bank/imports/" + pre["id"] + "/commit"))
        bank = self.ok(self.client.get("/api/bank/questions"))["questions"]
        single = next(q for q in bank if q["question_type"] == "single")
        written = next(q for q in bank if q["question_type"] == "written")
        self.example(page=1, qid=single["id"])
        linked = self.example(page=2, qid=written["id"])
        self.example(page=3)

        def metadata():
            rows = self.ok(self.client.get(ROOT + "/examples"))["items"]
            return [(r["paper"], r["question_type"]) for r in rows]

        self.assertEqual(metadata(), [(single["paper"], "single"), (written["paper"], "written"), (None, None)])
        self.ok(self.bind(linked, None))
        self.assertEqual(metadata()[1], (None, None))

    def test_029_upgrade_and_backup_preserve_unknown_old_example_and_completed_grade(self):
        import json
        from backend import bank_store, exam_store
        original = self.db.with_name("old.db")
        backup = self.db.with_name("restored.db")
        scripts = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(original) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 30):
                db.executescript(next(scripts.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,updated_at,
                                      revision,transcript_status,metadata_revision)
                VALUES ('old',?,'原课','资料分析','原件.pdf','application/pdf','pdf',120,1,?,1,'ready',2)
            """, ("a" * 64, "2026-12-20T00:00:00Z"))
            db.execute("INSERT INTO material_transcripts VALUES ('old',1,'original',NULL,?,1)", ("2026-12-20T00:00:00Z",))
            def bank_entry(i):
                body = {"qid": str(i), "number": i, "material": None, "stem": CANDIDATE["stem"]+str(i),
                        "options": CANDIDATE["options"], "answer": "A", "explanation": "早期讲解",
                        "images": [], "explanation_images": []}
                return bank_store._save_version(db, "合成旧题", body, bank_store._fingerprint(body), 1)
            completed, fresh = bank_entry(1), bank_entry(2)
            task = bank_store.insert_practice(db, [completed], "讲义专项练习")
            db.execute("INSERT INTO material_questions VALUES ('old-example','old',1,?,'hash',?,1)",
                       (json.dumps(CANDIDATE), bank_store._question_key("合成旧题", "2")))
        attempt = exam_store.submit(original, task, {completed: "A"})["attempt_id"]
        self.assertNotIn("is_course_practice", exam_store.task_by_id(original, task)["task"])
        grade = exam_store.attempt(original, attempt)
        with sqlite3.connect(original) as db:
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name<>'schema_migrations'")]
            old = {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables}
        with TestClient(create_app(original, False)) as upgraded:
            with sqlite3.connect(original) as db:
                self.assertEqual(old, {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables})
            self.assertEqual(grade, exam_store.attempt(original, attempt))
            self.assertNotIn("is_course_practice", self.ok(upgraded.get("/api/tasks/" + task))["task"])
            row, = self.ok(upgraded.get(ROOT + "/examples"))["items"]
            self.assertEqual((row["item"]["question_id"], row["exposure"]), (fresh, "unknown"))
            self.assertEqual((row["paper"], row["question_type"]), ("合成旧题", "single"))
            uid = str(uuid4())
            selected = self.selection(row["item"])
            saved = self.ok(upgraded.put(ROOT + "/sets/" + uid, json=selected))
            with sqlite3.connect(original) as db, sqlite3.connect(backup) as dest:
                db.backup(dest)
        with TestClient(create_app(backup, False)) as restored:
            self.assertEqual(self.ok(restored.put(ROOT + "/sets/" + uid, json=selected)), saved)
            self.assertNotIn("is_course_practice", self.ok(restored.get("/api/tasks/" + task))["task"])
            self.assertIs(self.ok(restored.get("/api/tasks/" + saved["task_id"]))["task"]["is_course_practice"], True)
            self.assertEqual(grade, exam_store.attempt(backup, attempt))
            self.assertEqual(self.ok(restored.get(ROOT + "/examples"))["items"], [row])
            with sqlite3.connect(backup) as db:
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_concurrent_label_and_old_exercise_replay_have_single_owner(self):
        from concurrent.futures import ThreadPoolExecutor
        q, = self.bank([CANDIDATE])
        item = self.example(qid=q["id"])
        url = ROOT + "/exposures/" + item["id"]
        def label(name):
            return self.client.put(url, json={"base_revision": 1, "exposure": name})
        with ThreadPoolExecutor(max_workers=2) as pool:
            runs = list(pool.map(label, ["taught", "unseen"]))
        self.assertEqual(sorted(r.status_code for r in runs), [200, 409])
        winner = next(r.json() for r in runs if r.status_code == 200)
        self.assertEqual(self.ok(label(winner["exposure_label"])), winner)
        payload = self.selection(winner)
        request = ROOT + "/sets/" + str(uuid4())
        result = self.ok(self.client.put(request, json=payload))
        self.remove("example", winner["id"])
        self.assertEqual(self.ok(self.client.put(request, json=payload)), result)
        self.assertEqual(self.client.put(ROOT + "/sets/" + str(uuid4()), json=payload).status_code, 404)

    def test_only_current_single_choices_are_matched(self):
        pre = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post("/api/bank/imports/" + pre["id"] + "/commit"))
        rows = self.ok(self.client.get("/api/bank/questions"))["questions"]
        for q in rows[1:]:
            item = self.example({**CANDIDATE, "stem": q["stem"]})
            hits = self.ok(self.client.get(self.base + "/" + item["id"] + "/matches"))["items"]
            self.assertNotIn(q["id"], [h["question"]["id"] for h in hits])

    def test_option_image_digest_changes_duplicate_identity(self):
        from backend.course_match import _identity
        body = {"stem": "选择正确的图", "options": [
            {"id": "A", "text": "", "images": [{"id": "1", "alt": "示意图甲"}]},
            {"id": "B", "text": "无"}]}
        edited = {"id": "A", "text": "", "images": [{"id": "1", "alt": "改了图片名称"}]}
        self.assertEqual(_identity(body), _identity({**body, "options": [body["options"][1], edited]}))
        edited["images"][0]["id"] = "2"
        self.assertNotEqual(_identity(body), _identity({**body, "options": [edited, body["options"][1]]}))

    def test_layout_controls_ignored_in_stem_options_and_material_but_not_exponents(self):
        published = self.example()
        self.ok(self.publish(published))
        for i, control in enumerate(("\u200b", "\u200d", "\u00ad", "\ufeff", "&#x200B;")):
            noisy = {**CANDIDATE, "stem": CANDIDATE["stem"] + control,
                     "options": [{**o, "text": o["text"] + control} for o in CANDIDATE["options"]]}
            row = self.example(noisy, page=2)
            hits = self.ok(self.client.get(self.base + "/" + row["id"] + "/matches"))["items"]
            self.assertEqual(hits[0]["relation"], "exact", i)
            self.assertEqual(self.publish(row).status_code, 409)
        text = {**CANDIDATE, "stem": "根据上述材料，共有几本书？"}
        self.ok(self.publish(self.example(text), passage="甲有 2² 本书，乙有 3 本。"))
        self.assertEqual(self.publish(self.example(text, page=2), passage="甲有 2² 本书，乙有 3 本。\u00ad").status_code, 409)
        self.ok(self.publish(self.example(text, page=3), passage="甲有 22 本书，乙有 3 本。"))

    def test_text_only_options_must_have_distinct_visible_values(self):
        for i, value in enumerate(("2", "２", "2\u200b", "&#50;", " 2 ")):
            opts = [{**o, "text": value if o["id"] == "A" else o["text"]} for o in CANDIDATE["options"]]
            item = self.example({**CANDIDATE, "stem": f"抽样{i}：分母是哪个？", "options": opts})
            self.assertEqual(self.publish(item).status_code, 422)
        math = [{**o, "text": t} for o, t in zip(CANDIDATE["options"], ("2²", "22", "x₁", "x1"))]
        self.ok(self.publish(self.example({**CANDIDATE, "stem": "哪个式子是平方？", "options": math})))
