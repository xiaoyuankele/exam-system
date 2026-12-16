import sqlite3
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_exam_sessions import picture
from backend.tests.test_learning import ARCHIVE, ENTRY
from backend.tests.test_materials import wav
from backend.tests.test_written import DRAFT, TEXT


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "workspace.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:200])
        return response.json()

    def task(self, kind="practice"):
        pre = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        ids = [q["id"] for q in self.ok(self.client.get("/api/bank/questions"))["questions"]]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": ids, "kind": kind}))
        return "/api/tasks/" + task["task_id"], ids

    def test_current_and_previous_week_include_zero_days_and_same_span(self):
        clock = datetime(2026, 12, 16, 12, tzinfo=timezone.utc)
        with patch("backend.exam_store.utc_now", return_value=clock):
            report = self.ok(self.client.get("/api/reports/week"))
            self.assertEqual(report["today"], "2026-12-16")
            for week, start, end, through in [
                (report["current"], "2026-12-14", "2026-12-20", "2026-12-16"),
                (report["previous"], "2026-12-07", "2026-12-13", "2026-12-09"),
            ]:
                self.assertEqual((week["start"], week["end"], week["through"]), (start, end, through))
                self.assertIsNone(week["planned_minutes"])
                self.assertEqual(len(week["days"]), 3)
                self.assertEqual(sum(d["seconds"] + d["attempts"] for d in week["days"]), 0)
            previous = self.ok(self.client.get("/api/reports/week?day=2026-12-13"))
            self.assertEqual([len(previous[k]["days"]) for k in ("current", "previous")], [7, 7])
            for day in ("2026-12-21", "0001-01-01", "2026-02-30", "9999-12-31", "123"):
                self.assertEqual(self.client.get("/api/reports/week", params={"day": day}).status_code, 422)

    def learn(self, entry, day):
        pre = self.ok(self.client.post("/api/learning/imports/preview",
                                       json={**ARCHIVE, "day": day, "entries": [entry]}))
        return self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))["concept_ids"][entry["id"]]

    def test_week_counts_corrected_time_real_task_day_and_current_learning_entries(self):
        monday, old = "2026-10-05", "2026-10-04"
        report = "/api/reports/week?day=" + monday
        self.client.put("/api/study-time/plan", json={"day": monday, "planned_minutes": 120}).raise_for_status()
        entry = "/api/study-time/entries/" + str(uuid4())
        self.client.put(entry, json={"day": old, "activity": "practice", "seconds": 350}).raise_for_status()
        task = "/api/plan/items/" + str(uuid4())
        plan = {"day": old, "title": "复习变化率", "criterion": "独立计算", "status": "todo",
                "activity": "theory", "minutes": 20, "concept_id": None, "focus_id": None}
        self.client.put(task, json=plan).raise_for_status()
        self.learn(ENTRY, monday)
        before = self.ok(self.client.get(report))
        self.assertEqual(before["current"]["planned_minutes"], 120)
        self.assertEqual(before["previous"]["days"][-1]["seconds"], 350)
        self.assertEqual(before["previous"]["days"][-1]["planned_tasks"], 1)
        self.assertEqual(before["current"]["days"][0]["retellings"], 0)
        self.client.put(task, json={**plan, "day": monday, "status": "done"}).raise_for_status()
        self.client.put("/api/plan/items/" + str(uuid4()),
                        json={**plan, "day": monday, "status": "cancelled"}).raise_for_status()
        self.learn({**ENTRY, "self_explanation": "分母先找整体"}, monday)
        self.client.put(entry, json={"day": monday, "activity": "review", "seconds": 80}).raise_for_status()
        with TestClient(create_app(self.db, False)) as other:
            after = self.ok(other.get(report))
        prev, current = after["previous"]["days"][-1], after["current"]["days"][0]
        self.assertEqual((prev["seconds"], prev["planned_tasks"]), (0, 0))
        self.assertEqual((current["seconds"], current["by_activity"]["review"]), (80, 80))
        self.assertEqual((current["planned_tasks"], current["done_tasks"]), (1, 1))
        self.assertEqual((current["entries"], current["retellings"]), (1, 1))

    def test_week_reuses_grading_evidence_and_never_adds_dwell_or_uncredited_mock_time(self):
        start = datetime(2026, 10, 6, 9).astimezone(timezone.utc)
        self.enterContext(patch("backend.exam_store.utc_now", return_value=start))
        base, ids = self.task("mock")
        for qid, selected in zip(ids[:3], ["C", "ABD", "A"]):
            self.ok(self.client.put(base + "/decisions/" + qid, json={
                **DRAFT, "selected": selected, "confidence": "independent", "seconds": 75,
            }))
        self.ok(self.client.put(base + "/decisions/" + ids[4], json=DRAFT))
        self.client.put("/api/knowledge/checks/" + str(uuid4()), json={
            "module": "资料分析", "topic": "增长量", "answer": "相减", "rating": "good",
        }).raise_for_status()
        deadline = datetime.fromisoformat(self.ok(self.client.get(base))["task"]["deadline"])
        with patch("backend.exam_store.utc_now", return_value=deadline + timedelta(seconds=1)):
            row = self.ok(self.client.get("/api/reports/week"))["current"]["days"][-1]
            self.assertEqual((row["attempts"], row["seconds"], row["written"]), (1, 0, 1))
            self.assertEqual(row["checks"], 1)
            self.assertEqual((row["objective_total"], row["objective_correct"]), (4, 2))
            self.assertEqual((row["independent_total"], row["independent_correct"]), (3, 2))
            attempt = self.ok(self.client.get(base))["task"]["attempt_id"]
            for _ in range(2):
                self.client.put(f"/api/attempts/{attempt}/study-time").raise_for_status()
            current = self.ok(self.client.get("/api/reports/week"))["current"]["days"][-1]
            self.assertEqual(current["seconds"], 7200)
            self.assertEqual(current["by_activity"]["mock"], 7200)

    def test_visibility_keeps_paper_and_protects_mocks_and_finished_tasks(self):
        base, ids = self.task("paper")
        page = base + "/pages/" + str(uuid4())
        self.ok(self.client.put(page, content=picture()))
        self.ok(self.client.put(base + "/decisions/" + ids[4], json=DRAFT))
        for _ in range(2):
            self.assertEqual(self.client.put(base + "/visibility", json={"hidden": True}).status_code, 204)
        self.assertEqual(self.ok(self.client.get("/api/tasks/open"))["tasks"], [])
        with TestClient(create_app(self.db, False)) as other:
            item, = self.ok(other.get("/api/tasks/open?include_hidden=true"))["tasks"]
            self.assertTrue(item["hidden"])
            self.assertEqual(self.ok(other.get(base + "/decisions"))["decisions"][0]["selected"], TEXT)
            self.assertEqual(other.get(page).content, picture())
            other.put(base + "/visibility", json={"hidden": False}).raise_for_status()
        self.assertFalse(self.ok(self.client.get("/api/tasks/open"))["tasks"][0]["hidden"])
        self.ok(self.client.put(base + "/submission", json={"answers": {}}))
        mock, _ = self.task("mock")
        for url, status in ((base, 409), (mock, 409), ("/api/tasks/missing", 404)):
            self.assertEqual(self.client.put(url + "/visibility", json={"hidden": True}).status_code, status)
        self.assertEqual(self.client.put(mock + "/visibility", json={"hidden": 1}).status_code, 422)

    def test_hidden_learning_practice_preserves_contacts_and_week_rechecks_mode(self):
        self.task()
        clock = datetime(2026, 10, 6, 9).astimezone(timezone.utc)
        self.enterContext(patch("backend.exam_store.utc_now", return_value=clock))
        cid = self.learn({**ENTRY, "concept": "增长率的比较基准"}, "2026-10-05")
        endpoint = f"/api/learning/concepts/{cid}/practice"
        task = self.ok(self.client.post(endpoint))["task_id"]
        base = "/api/tasks/" + task
        question, = self.ok(self.client.get(base))["task"]["questions"]
        self.ok(self.client.put(base + "/decisions/" + question["id"], json={**DRAFT, "selected": "C"}))
        self.assertEqual(self.ok(self.client.get("/api/tasks/today"))["learning"]["concept_id"], cid)
        self.client.put(base + "/visibility", json={"hidden": True}).raise_for_status()
        self.assertIsNone(self.ok(self.client.get("/api/tasks/today")).get("learning"))
        self.assertTrue(self.ok(self.client.get("/api/learning"))["concepts"][0]["links"][0]["seen"])
        self.client.put(base + "/visibility", json={"hidden": False}).raise_for_status()
        self.assertEqual(self.ok(self.client.post(endpoint))["task_id"], task)
        self.ok(self.client.put(base + "/submission", json={"answers": {question["id"]: "C"}}))
        for mode, verified in [("guess", 0), ("independent", 1), ("assisted", 0)]:
            self.client.put(f"/api/learning/practices/{task}/mode", json={"mode": mode}).raise_for_status()
            row = self.ok(self.client.get("/api/reports/week"))["current"]["days"][-1]
            self.assertEqual((row["attempts"], row["objective_correct"]), (1, 1))
            self.assertEqual((row["independent_total"], row["independent_correct"]), (verified, verified))

    def test_only_explicit_continue_restores_hidden_learning_task_from_either_entry(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        starts = []
        for index, name in enumerate(("增长量", "增长率的比较基准")):
            cid = self.learn({**ENTRY, "concept": name, "id": str(index)}, "2026-10-01")
            task = self.ok(self.client.post(f"/api/learning/concepts/{cid}/practice"))["task_id"]
            starts.append((cid, task))
        (first, task), (second, active) = starts
        base = "/api/tasks/" + task
        for practice, body in [(f"/api/learning/concepts/{first}/practice", None),
                               ("/api/knowledge/practice", {"module": "资料分析", "topic": "增长量"})]:
            self.client.put(base + "/visibility", json={"hidden": True}).raise_for_status()
            self.assertEqual(self.ok(self.client.get("/api/tasks/today"))["learning"]["concept_id"], second)
            for url in (base, "/api/learning", "/api/knowledge"):
                self.ok(self.client.get(url))
            self.assertEqual([t["id"] for t in self.ok(self.client.get("/api/tasks/open"))["tasks"]], [active])
            self.assertEqual(self.ok(self.client.post(practice, json=body))["task_id"], task)
            self.assertEqual({t["id"] for t in self.ok(self.client.get("/api/tasks/open"))["tasks"]}, {task, active})

    def search(self, query, scope="all"):
        return self.ok(self.client.post("/api/search", json={"query": query, "scope": scope}))["groups"]

    def test_search_validation_literal_symbols_and_no_answer_or_drafts(self):
        base, ids = self.task()
        for query in (" ", "　\n ", "字" * 81, 20):
            self.assertEqual(self.client.post("/api/search", json={"query": query}).status_code, 422)
        self.assertEqual(self.client.post("/api/search", json={"query": "字", "scope": "all'"}).status_code, 422)
        self.assertEqual(self.ok(self.client.post("/api/search", json={"query": " " + "字"*80 + " "})), {"groups": []})
        self.assertEqual(self.search("不存在"), [])
        group, = self.search(" REA ding-0 1 ")
        self.assertEqual((group["scope"], group["total"]), ("question", 1))
        self.assertEqual(group["results"][0]["url"], "/bank?question=" + ids[0])
        self.assertEqual(self.search("空闲时段错位"), [])
        self.assertEqual(self.search("近义表述"), [])
        self.ok(self.client.put(base + "/decisions/" + ids[0], json={**DRAFT, "note": "草稿%_引号'", "selected": "C"}))
        self.assertEqual(self.search("%_"), [])
        self.ok(self.client.put(base + "/submission", json={"answers": {ids[0]: "C"}}))
        group, = self.search("%_引号'")
        self.assertEqual(group["scope"], "review")
        self.assertEqual(group["results"][0]["url"], base[4:].replace("/tasks/", "/practice/") + "?question=" + ids[0])

    def test_search_current_concept_reflections_plan_and_material_positions(self):
        day = "2026-10-06"
        lesson = {**ENTRY, "aliases": ["部分比例"], "self_explanation": "分子为部分量", "question": "如何判断分母"}
        cid = self.learn(lesson, day)
        self.client.put(f"/api/learning/concepts/{cid}/progress", json={
            "reflection": "补充复述全文", "resolved": False, "defer_until": None,
        }).raise_for_status()
        for query in ("比重", "部分比例", "分子为部分量", "判断分母", "补充复述", "先找整体"):
            group, = self.search(query)
            self.assertEqual((group["scope"], group["total"]), ("knowledge", 1))
            self.assertEqual(group["results"][0]["url"], "/learning?concept=" + cid)
        self.learn({**lesson, "aliases": [], "question": "改写后的问题"}, day)
        self.assertEqual(self.search("判断分母"), [])
        self.assertEqual(self.search("部分比例"), [])
        plan = str(uuid4())
        self.client.put("/api/plan/items/" + plan, json={
            "day": day, "title": "疑难整理", "criterion": "分母核验两次", "status": "todo",
            "activity": "theory", "minutes": 10, "concept_id": cid, "focus_id": None,
        }).raise_for_status()
        group, = self.search("分母核验", "plan")
        self.assertEqual(group["results"][0]["url"], f"/plan?day={day}#item-{plan}")
        material = self.ok(self.client.post("/api/materials", params={
            "filename": "/Users/private/绝密名称.wav", "title": "音频讲义",
        }, content=wav()))
        mid = material["id"]
        url = "/api/materials/" + mid
        for i, body in enumerate(["旧版文稿", "00:01.250 --> 00:02.900\n" + "长文" * 100 + "CaSe 对照"]):
            self.ok(self.client.put(url + "/transcript", json={"base_revision": i, "text": body}))
        self.client.put(url + "/bookmarks/" + str(uuid4()), json={
            "position": .5, "note": "停下来再听", "concept_id": cid,
        }).raise_for_status()
        self.assertEqual(self.search("旧版文稿"), [])
        self.assertEqual(self.search("绝密名称"), [])
        for query, position in [("case对照", "1.25"), ("停下来", "0.5")]:
            group, = self.search(query)
            self.assertEqual(group["scope"], "material")
            self.assertEqual(group["results"][0]["url"], f"/materials/{mid}?position={position}")
            self.assertIn(query, group["results"][0]["snippet"].lower().replace(" ", ""))
            self.assertNotIn("/Users/", str(group))
        self.assertEqual(self.search("音频讲义")[0]["total"], 1)

    def test_search_text_material_suppresses_embedded_local_paths_and_image_data(self):
        body = "前言\n定位短语 /Users/reader/路径隐私.pdf  旁注 ![图](data:image/png;base64,secretbytes)\n尾页"
        material = self.ok(self.client.post("/api/materials", params={
            "filename": "书本.md", "title": "讲义段落",
        }, content=body.encode()))
        result, = self.search("定位短语", "material")[0]["results"]
        self.assertEqual(result["url"], f"/materials/{material['id']}?position=2")
        self.assertNotIn("/Users/", result["snippet"])
        self.assertNotIn("secretbytes", result["snippet"])
        self.assertEqual(self.search("路径隐私"), [])
        self.assertEqual(self.search("secretbytes"), [])

    def test_search_omits_path_suffixes_with_spaces_and_keeps_adjacent_words(self):
        for index, path in enumerate(("/Users/Foo Bar/私人材料.pdf", r"C:\Users\Foo Bar\私人材料.pdf",
                                      r"D:\资料 文件夹\私人材料 (1).pdf", "file:///Users/Foo/私人材料 笔记.pdf",
                                      "/Users/Foo Bar/私人材料.2026.pdf", r"C:\Users\Foo Bar\私人材料")):
            title = f"讲义 {index} {path} 结尾标题"
            text = f"普通原文 {index} {path} 结尾正文，比较 A/B 与 C/D。"
            self.ok(self.client.post("/api/materials", params={"filename": f"课件{index}.md", "title": title},
                                     content=text.encode()))
        for term in ("私人材料", "Foo", "Bar", "文件夹", ".pdf"):
            self.assertEqual(self.search(term), [], term)
        for term in ("讲义", "结尾标题", "普通原文", "结尾正文", "A/B", "C/D"):
            group, = self.search(term)
            self.assertEqual(group["total"], 6)
            self.assertNotIn("私人材料", str(group))

    def test_version_in_local_directory_does_not_expose_path_tail(self):
        paths = ("/Users/Foo/备考 1.0 讲义/敏感资料.pdf", r"C:\备考 1.0 讲义\敏感资料.pdf",
                 "/Users/Foo/备考 1.2.3 讲义/敏感资料 终稿.pdf", r"D:\备考 2.0 讲义\敏感资料")
        for index, path in enumerate(paths):
            params = {"filename": f"笔记{index}.md", "title": f"标题前文 {path} 标题后文"}
            body = f"段落前文 {index} {path} 段落后文，增长率 1.0%。"
            self.ok(self.client.post("/api/materials", params=params, content=body.encode()))
        for term in ("敏感资料", "讲义", "终稿", ".pdf"):
            self.assertEqual(self.search(term), [], term)
        for term in ("标题前文", "标题后文", "段落前文", "段落后文", "1.0%"):
            group, = self.search(term)
            self.assertEqual(group["total"], len(paths))
            self.assertNotIn("敏感资料", str(group))
            self.assertNotIn("讲义", str(group))

    def test_matching_check_opens_exact_history_and_deduplicates_by_concept(self):
        key = {"module": "资料分析", "topic": "增长量"}
        cid = self.learn({**ENTRY, "concept": "增长量"}, "2026-10-01")
        checks = []
        for text in ("增长量，自检甲", "增长量，自检乙"):
            check = str(uuid4())
            checks.append(check)
            self.client.put("/api/knowledge/checks/" + check,
                            json={**key, "answer": text, "rating": "good"}).raise_for_status()
        for term, index in (("自检甲", 0), ("自检乙", 1), ("自检", 1)):
            group, = self.search(term, "knowledge")
            self.assertEqual(group["total"], 1)
            hit, = group["results"]
            self.assertIn(term, hit["snippet"])
            self.assertEqual(hit["url"], f"/knowledge?concept={cid}&check={checks[index]}")
        group, = self.search("增长量")
        self.assertEqual(group["total"], 1)
        self.assertEqual(group["results"][0]["url"], "/learning?concept=" + cid)

    def test_review_search_only_personal_notes_after_submission(self):
        base, ids = self.task("paper")
        self.client.put(base + "/annotations/" + str(uuid4()), json={
            "target": "stem", "question_id": ids[0], "option_id": None, "start": None, "end": None,
            "quote": "", "note": "独有括注",
        }).raise_for_status()
        page = base + "/pages/" + str(uuid4())
        uploaded = self.ok(self.client.put(page, content=picture()))
        region = {"question_id": ids[4], "x": 0, "y": 0, "width": 1, "height": 1, "note": "纸面批注"}
        self.client.put(page + "/regions", json={"regions": [region], "base_revision": uploaded["revision"]}).raise_for_status()
        self.assertEqual(self.search("独有括注"), [])
        self.assertEqual(self.search("纸面批注"), [])
        attempt = self.ok(self.client.put(base + "/submission", json={"answers": {}}))["attempt_id"]
        url = "/api/attempts/" + attempt
        self.ok(self.client.post(url + "/review"))
        self.ok(self.client.put(url + "/review/" + ids[0], json={
            "cause": "粗心漏看条件", "reflection": "事后复盘", "version": 0,
        }))
        self.ok(self.client.put(url + "/written/" + ids[4], json={"score": None, "reflection": "书面反思", "version": 0}))
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE review_items SET ai_prompt='模型追问不检索'")
        self.assertEqual(self.search("模型追问"), [])
        for query, index in [("独有括注", 0), ("漏看条件", 0), ("事后复盘", 0), ("纸面批注", 4), ("书面反思", 4)]:
            group, = self.search(query, "review")
            self.assertEqual(group["results"][0]["url"], f"/practice/{base.split('/')[-1]}?question={ids[index]}")

    def test_search_limit_counts_all_matches_with_one_query_per_scope(self):
        with sqlite3.connect(self.db) as db:
            db.executemany("""
                INSERT INTO question_versions(id, question_key, version, source, stem, options_json, correct_option_id)
                VALUES (?, ?, 1, '测试', '同一字段', '[]', 'A')
            """, ((str(i), str(i)) for i in range(6000)))
            db.executemany("""
                INSERT INTO bank_versions VALUES (?, '测试', ?, ?, 'hash', NULL, '[]', '不可见解析', '[]')
            """, ((str(i), f"big-{i}", i) for i in range(6000)))
        calls = []
        connect = sqlite3.connect

        def traced(*args, **kwargs):
            db = connect(*args, **kwargs)
            db.set_trace_callback(calls.append)
            return db

        with patch("backend.exam_store.sqlite3.connect", side_effect=traced):
            group, = self.search("同一字段", "question")
        self.assertLess(len(calls), 15)
        self.assertEqual((group["total"], len(group["results"])), (6000, 30))
        self.assertEqual(len(self.search("同一字段")[0]["results"]), 5)
        self.assertEqual(self.search("不可见解析"), [])
