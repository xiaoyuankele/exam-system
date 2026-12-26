import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_learning import ARCHIVE, ENTRY


STRATEGY = "/api/learning/strategy"
SCHEDULE = "/api/knowledge/schedule"
TOMORROW = (date.today() + timedelta(days=1)).isoformat()


class StrategyTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "test.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))

    def ok(self, result):
        self.assertEqual(result.status_code, 200, result.text[:200])
        return result.json()

    def learn(self, names, unresolved=""):
        entries = [{**ENTRY, "id": str(i), "concept": name, "unresolved": unresolved} for i, name in enumerate(names)]
        body = {**ARCHIVE, "entries": entries}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json=body))
        return self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))["concept_ids"]

    def strategy(self, minutes=15):
        return self.ok(self.client.get(STRATEGY, params={"minutes": minutes}))

    @staticmethod
    def adoption(item):
        return {"module": item["module"], "topic": item["concept"], "concept_id": item["concept_id"],
                "day": TOMORROW, "action": item["action"], "minutes": item["minutes"]}

    def test_budget_deduplication_and_deferral(self):
        self.assertEqual(self.strategy()["items"], [])
        for budget in (-1, 1441, "2.5"):
            self.assertEqual(self.client.get(STRATEGY, params={"minutes": budget}).status_code, 422)
        ids = self.learn(["比重", "比重", "基期", "增长量", "平均数", "现期"], "为什么")
        self.assertEqual(self.strategy(0)["items"], [])
        for budget in (1, 10, 15, 1440):
            result = self.strategy(budget)
            self.assertEqual(result["day"], TOMORROW)
            self.assertLessEqual(result["used"], budget)
            self.assertEqual(result["used"], sum(i["minutes"] for i in result["items"]))
            self.assertLessEqual(len(result["items"]), 3)
            self.assertEqual(len(result["items"]), len({i["concept_id"] for i in result["items"]}))
        cid = self.strategy()["items"][0]["concept_id"]
        self.client.put(f"/api/learning/concepts/{cid}/progress", json={
            "reflection": "", "defer_until": (date.today()+timedelta(days=2)).isoformat(), "resolved": False,
        }).raise_for_status()
        self.assertNotIn(cid, {i["concept_id"] for i in self.strategy()["items"]})
        self.assertFalse(self.ok(self.client.get("/api/plan", params={"day": TOMORROW}))["items"])
        self.assertEqual(ids["0"], ids["1"])

    def test_atomic_adoption_legacy_and_manually_linked_plans(self):
        self.learn(["增长量"], "具体怎么做")
        item, = self.strategy()["items"]
        self.assertEqual(item["action"], "clarify")
        body = self.adoption(item)
        manual = {"title": "考点复习 · 资料分析 · 增长量", "day": TOMORROW, "activity": "review",
                  "minutes": 32, "focus_id": None, "concept_id": None, "criterion": "思考", "status": "todo"}
        self.client.put(f"/api/plan/items/{uuid4()}", json=manual).raise_for_status()
        with ThreadPoolExecutor(max_workers=4) as pool:
            scheduled = list(pool.map(lambda _: self.ok(self.client.post(SCHEDULE, json=body))["id"], range(4)))
        self.assertEqual(len(set(scheduled)), 1)
        legacy = {k: body[k] for k in ("module", "topic", "day")}
        self.assertEqual(self.ok(self.client.post(SCHEDULE, json=legacy))["id"], scheduled[0])
        self.assertEqual(self.strategy()["items"][0]["plan_item_id"], scheduled[0])
        plans = self.ok(self.client.get("/api/plan", params={"day": TOMORROW}))["items"]
        self.assertEqual(len(plans), 2)
        self.assertEqual(plans[-1]["minutes"], item["minutes"])
        self.assertIn("疑问", plans[-1]["title"])
        other = (date.today()+timedelta(days=2)).isoformat()
        linked = str(uuid4())
        self.client.put("/api/plan/items/" + linked, json={**manual, "concept_id": item["concept_id"], "day": other}).raise_for_status()
        for request in (body, legacy):
            self.assertEqual(self.ok(self.client.post(SCHEDULE, json={**request, "day": other}))["id"], linked)
        self.assertEqual(self.client.post(SCHEDULE, json={**body, "topic": "平均数"}).status_code, 409)

    def test_learning_mode_and_fresh_result_change_recommendation(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        cid = self.learn(["增长量"])["0"]
        practice = f"/api/learning/concepts/{cid}/practice"
        self.assertEqual(self.strategy()["items"][0]["action"], "practice")
        for mode in ("guess", "independent"):
            task = self.ok(self.client.post(practice))["task_id"]
            self.assertEqual(self.strategy()["items"][0]["action"], "continue")
            base = "/api/tasks/" + task
            q, = self.ok(self.client.get(base))["task"]["questions"]
            answer = next(r["answer"] for r in pre["questions"] if r["number"] == q["number"])
            self.ok(self.client.put(base + "/submission", json={"answers": {q["id"]: answer}}))
            self.assertEqual(self.strategy()["items"][0]["action"], "verify")
            self.client.put(f"/api/learning/practices/{task}/mode", json={"mode": mode}).raise_for_status()
            if mode == "guess":
                item, = self.strategy()["items"]
                self.assertEqual((item["action"], item["total"], item["correct"]), ("retest", 0, 0))
                self.assertIn("猜", item["reason"])
        self.assertEqual(self.strategy()["items"], [])
        self.client.put("/api/knowledge/checks/" + str(uuid4()),
                        json={"module": "资料分析", "topic": "增长量", "answer": "减", "rating": "again"}).raise_for_status()
        item, = self.strategy()["items"]
        self.assertEqual((item["total"], item["correct"]), (1, 1))
        self.assertIn("复习", item["reason"])

    def test_stale_action_after_resolution_or_deferral_cannot_be_adopted(self):
        cid = self.learn(["增长量"], "为什么")["0"]
        body = self.adoption(self.strategy()["items"][0])
        self.client.put(f"/api/learning/concepts/{cid}/progress", json={
            "reflection": "已理解", "resolved": True, "defer_until": None,
        }).raise_for_status()
        self.assertEqual(self.client.post(SCHEDULE, json=body).status_code, 409)
        body = self.adoption(self.strategy()["items"][0])
        self.client.put(f"/api/learning/concepts/{cid}/progress", json={
            "reflection": "已理解", "resolved": True, "defer_until": (date.today()+timedelta(days=5)).isoformat(),
        }).raise_for_status()
        self.assertEqual(self.client.post(SCHEDULE, json=body).status_code, 409)
        self.assertFalse(self.ok(self.client.get("/api/plan", params={"day": TOMORROW}))["items"])

    def test_reverse_adoption_protects_new_moved_and_restored_items_but_not_manual_titles(self):
        cid = self.learn(["增长量"], "为什么")["0"]
        selected = self.strategy()["items"][0]
        manual = {"title": "澄清疑问 · 资料分析 · 增长量", "day": TOMORROW, "activity": "review",
                  "minutes": 10, "focus_id": None, "concept_id": cid, "criterion": "核对", "status": "todo"}
        api = "/api/plan/items/"
        other = {**manual, "day": date.today().isoformat()}
        moved = api + str(uuid4())
        self.client.put(moved, json=other).raise_for_status()
        self.client.put(api + str(uuid4()), json=other).raise_for_status()
        restored = api + str(uuid4())
        self.client.put(restored, json={**manual, "status": "cancelled"}).raise_for_status()
        original = self.ok(self.client.post(SCHEDULE, json=self.adoption(selected)))["id"]
        for dest in (api + str(uuid4()), moved, restored):
            response = self.client.put(dest, json=manual)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json()["code"], "review_already_scheduled")
        self.client.put(api + str(uuid4()), json={**manual, "concept_id": None}).raise_for_status()
        items = self.ok(self.client.get("/api/plan", params={"day": TOMORROW}))["items"]
        self.assertEqual([i["id"] for i in items if i["day"] == TOMORROW and i["concept_id"] == cid
                          and i["status"] != "cancelled"], [original])

    def test_wrong_ordinary_question_without_concept_can_be_scheduled_without_creating_records(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        questions = self.ok(self.client.get("/api/bank/questions"))["questions"]
        self.assertEqual(self.strategy()["items"], [])
        qid = questions[0]["id"]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
        base = "/api/tasks/" + task
        self.ok(self.client.put(base + "/decisions/" + qid, json={
            "selected": "A", "choices": ["A"], "confidence": "independent", "seconds": 3,
            "excluded": [], "uncertain": [], "note": "",
        }))
        self.ok(self.client.put(base + "/submission", json={"answers": {qid: "A"}}))
        item, = self.strategy()["items"]
        self.assertIsNone(item["concept_id"])
        self.assertEqual((item["concept"], item["correct"], item["total"]), ("增长率的比较基准", 0, 1))
        body = self.adoption(item)
        del body["concept_id"]
        saved = self.ok(self.client.post(SCHEDULE, json=body))
        self.assertEqual(self.ok(self.client.post(SCHEDULE, json=body)), saved)
        self.assertEqual(self.strategy()["items"][0]["plan_item_id"], saved["id"])
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM learning_concepts").fetchone()[0], 0)

    def test_budget_only_charges_new_suggestions_and_omits_completed(self):
        self.learn(["增长量", "分母选择", "比重", "平均数"], "还有疑问")
        first = self.strategy()["items"][0]
        plan_id = self.ok(self.client.post(SCHEDULE, json=self.adoption(first)))["id"]
        task = {"title": "改成35分钟", "day": TOMORROW, "activity": "theory", "minutes": 35,
                "focus_id": None, "concept_id": first["concept_id"], "criterion": "核对", "status": "todo"}
        self.client.put("/api/plan/items/" + plan_id, json=task).raise_for_status()
        result = self.strategy(1)
        self.assertEqual(result["used"], 1)
        self.assertIsNone(result["items"][0]["plan_item_id"])
        self.assertEqual(result["items"][0]["minutes"], 1)
        self.assertEqual(result["items"][-1]["plan_item_id"], plan_id)
        self.assertEqual(result["items"][-1]["minutes"], 35)
        self.assertEqual(self.strategy(0)["items"], [])
        self.assertEqual(len(self.strategy(15)["items"]), 3)
        self.assertTrue(all(i["plan_item_id"] is None for i in self.strategy(15)["items"]))
        self.client.put("/api/plan/items/" + plan_id, json={**task, "status": "done"}).raise_for_status()
        result = self.strategy(1)
        self.assertEqual(result["used"], 1)
        self.assertNotIn(first["concept_id"], {i["concept_id"] for i in result["items"]})

    def test_strategy_get_is_read_only_even_for_expired_exam(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        first = self.ok(self.client.get("/api/bank/questions"))["questions"][0]
        task = self.ok(self.client.post("/api/bank/practices", json={"kind": "mock", "question_ids": [first["id"]]}))
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE tasks SET deadline='2025-10-10T00:00:00+00:00' WHERE id=?", (task["task_id"],))
        self.assertEqual(self.strategy()["items"], [])
        with sqlite3.connect(self.db) as db:
            for table in ("attempts", "learning_concepts", "plan_items"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
