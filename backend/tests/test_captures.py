import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app


ROOT = "/api/learning/captures"
DAY = "2026-10-06"
TEXT = "为什么这里要除以上一期？"
BODY = {"day": DAY, "text": TEXT}
ENTRY = {"module": "资料分析", "concept": "增长率的比较基准", "kind": "question", "content": TEXT}


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "capture.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.path, False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:250])
        return response.json()

    def put(self, **fields):
        return self.ok(self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, **fields}))

    def resolve(self, *items):
        return self.client.post(ROOT + "/resolve", json={"items": list(items)})

    def test_pending_reopen_lookup_and_retry(self):
        url = f"{ROOT}/{uuid4()}"
        item = self.ok(self.client.put(url, json=BODY))
        self.assertEqual((item["status"], item["context"]["kind"], item["text"]), ("pending", "manual", TEXT))
        self.assertTrue(item["created_at"])
        self.assertIsNone(item["duplicate_of"])
        self.assertEqual(self.ok(self.client.put(url, json=BODY)), item)
        self.assertEqual(self.client.put(url, json={**BODY, "text": "改写"}).status_code, 409)
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(url)), item)
            params = {"status": "pending", "q": "除以", "day": DAY}
            self.assertEqual(self.ok(other.get(ROOT, params=params))["items"], [item])
            self.assertEqual(self.ok(other.get(ROOT, params={"status": "filed"}))["items"], [])
        duplicate = self.put(day="2026-10-07")
        self.assertEqual(duplicate["duplicate_of"], item["id"])
        self.assertEqual([x["id"] for x in self.ok(self.client.get(ROOT))["items"]], [duplicate["id"], item["id"]])
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"], [])

    def test_validation(self):
        for body in ({"text": "  "}, {"text": "字" * 10001}, {"day": "2026-02-30"},
                     {"context": {"kind": "unknown"}}, {"context": {"kind": "manual", "answer": "A"}}):
            self.assertEqual(self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, **body}).status_code, 422)
        self.assertEqual(self.client.get(f"{ROOT}/{uuid4()}").status_code, 404)

    def test_material_knowledge_and_plan_sources(self):
        material = self.ok(self.client.post("/api/materials", params={"filename": "讲义.txt", "module": "资料分析"},
                                            content="第一段\n第二段".encode()))
        context = {"kind": "material", "material_id": material["id"], "position": 2, "quote": "第二段"}
        saved = self.put(context={**context, "title": "伪造的课程"})
        self.assertEqual(saved["context"], {**context, "title": "讲义", "module": "资料分析"})
        for edit, code in [({"position": 3}, 422), ({"material_id": str(uuid4())}, 404), ({"task_id": "other"}, 422)]:
            bad = self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, "context": {**context, **edit}})
            self.assertEqual(bad.status_code, code)
        topic = {"kind": "knowledge", "module": "资料分析", "concept": "增长量"}
        self.assertEqual(self.put(context=topic)["suggestions"][0]["concept"], "增长量")
        plan = self.ok(self.client.post("/api/knowledge/schedule", json={"module": "资料分析", "topic": "增长量", "day": DAY}))
        linked = self.put(context={"kind": "plan", "plan_item_id": plan["id"]})
        self.assertIn("增长量", linked["context"]["title"])
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"], [])

    def test_source_plan_day_tracks_rescheduling_without_changing_capture_day(self):
        plan_id = str(uuid4())
        plan_url = "/api/plan/items/" + plan_id
        plan = {"day": "2026-12-20", "title": "复习增长量", "criterion": "核对",
                "status": "todo", "minutes": 10, "activity": "review", "focus_id": None, "concept_id": None}
        self.client.put(plan_url, json=plan).raise_for_status()
        body = {**BODY, "day": "2026-12-08", "context": {"kind": "plan", "plan_item_id": plan_id}}
        url = f"{ROOT}/{uuid4()}"
        saved = self.ok(self.client.put(url, json=body))
        self.assertEqual((saved["day"], saved["source_plan_day"]), ("2026-12-08", "2026-12-20"))
        self.assertEqual(self.client.put(url, json={**body, "source_plan_day": DAY}).status_code, 422)
        filed, = self.ok(self.resolve(self.action(saved)))["items"]
        self.assertEqual(filed["source_plan_day"], plan["day"])
        moved = "2026-12-23"
        self.client.put(plan_url, json={**plan, "day": moved}).raise_for_status()
        with TestClient(create_app(self.path, False)) as other:
            expected = {**filed, "source_plan_day": moved}
            self.assertEqual(self.ok(other.get(url)), expected)
            self.assertEqual(self.ok(other.put(url, json=body)), expected)
            self.assertEqual(self.ok(other.get(ROOT, params={"day": body["day"]}))["items"], [expected])
            self.assertEqual(self.ok(other.get(ROOT, params={"day": moved}))["items"], [])
            record, = self.ok(other.get("/api/learning"))["concepts"][0]["records"]
            self.assertEqual(record["day"], body["day"])
        self.assertIsNone(self.put()["source_plan_day"])

    def test_task_source_authority_and_no_disclosure(self):
        p = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post(f"/api/bank/imports/{p['id']}/commit"))
        rows = self.ok(self.client.get("/api/bank/questions"))["questions"]
        qid = rows[4]["id"]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
        source = {"kind": "practice", "task_id": task, "question_id": qid}
        original = self.put(context=source)
        self.assertNotIn("空闲时段错位", str(original))
        self.assertNotIn("可按四方面自评", str(original))
        for edit, code in [({"question_id": rows[0]["id"]}, 422), ({"kind": "review"}, 409)]:
            response = self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, "context": {**source, **edit}})
            self.assertEqual(response.status_code, code)
        self.assertEqual(self.ok(self.client.get("/api/performance"))["rows"], [])
        self.ok(self.client.put(f"/api/tasks/{task}/submission", json={"answers": {}}))
        self.assertEqual(self.put(context={**source, "kind": "review"})["context"]["question_id"], qid)

    @staticmethod
    def action(item, action="file", entries=None):
        body = {"id": item["id"], "version": item["version"], "action": action}
        if action == "file":
            body["entries"] = entries if entries is not None else [ENTRY]
        return body

    def test_split_resolve_is_atomic_and_never_claims_retelling(self):
        one = self.put(text="为什么要看基期？\n技巧：先找分母。")
        two = self.put(text="我漏看了增长率的比较基准")
        self.assertEqual([s["kind"] for s in one["suggestions"]], ["question", "tip"])
        self.assertEqual(two["suggestions"][0]["concept"], ENTRY["concept"])
        batch = self.action(one, entries=[ENTRY, {**ENTRY, "kind": "tip", "content": "先找分母。"}])
        self.assertEqual(self.resolve(batch, batch).status_code, 422)
        self.assertEqual(self.resolve(batch, {**self.action(two), "id": str(uuid4())}).status_code, 404)
        self.assertEqual(self.resolve(batch, {**self.action(two), "version": 2}).status_code, 409)
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"], [])
        self.assertEqual(self.resolve(self.action(one, entries=[])).status_code, 422)
        self.assertEqual(self.resolve(self.action(two, "restore")).status_code, 409)
        first, skipped = self.ok(self.resolve(batch, self.action(two, "skip")))["items"]
        self.assertEqual([first["status"], skipped["status"]], ["filed", "skipped"])
        self.assertEqual(len(first["concept_ids"]), 1)
        self.assertEqual(self.resolve(batch).status_code, 409)
        self.assertEqual(self.resolve(self.action(first)).status_code, 409)
        self.assertEqual(self.resolve(self.action(first, "restore")).status_code, 409)
        self.assertEqual(self.resolve(self.action(two, "restore")).status_code, 409)
        restored, = self.ok(self.resolve(self.action(skipped, "restore")))["items"]
        self.assertEqual(restored["status"], "pending")
        self.ok(self.resolve(self.action(restored, entries=[{**ENTRY, "kind": "reflection", "content": two["text"]}])))
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        self.assertEqual(concept["id"], first["concept_ids"][0])
        self.assertEqual(len(concept["records"]), 3)
        self.assertTrue(all(not r["self_explanation"] for r in concept["records"]))
        self.assertIn("capture:" + one["id"], {r["source_id"] for r in concept["records"]})
        self.assertEqual(concept["suggestion"]["action"], "clarify")
        week = self.ok(self.client.get("/api/reports/week", params={"day": DAY}))
        today = next(d for d in week["current"]["days"] if d["day"] == DAY)
        self.assertEqual((today["entries"], today["retellings"]), (3, 0))
        self.assertEqual(self.ok(self.client.put(ROOT + "/" + one["id"], json={**BODY, "text": one["text"]})), first)

    def test_alias_match_ambiguity_and_concurrent_filing(self):
        archive = {"version": 1, "day": DAY, "source_id": "lesson", "source": "教材", "entries": [
            {"id": "a", "module": module, "concept": name, "aliases": ["分母选择"], "explanation": "例子"}
            for module, name in [("资料分析", "比重"), ("数量关系", "分数比较")]
        ]}
        archive["entries"][1]["id"] = "b"
        p = self.ok(self.client.post("/api/learning/imports/preview", json=archive))
        result = self.ok(self.client.post(f"/api/learning/imports/{p['id']}/commit"))
        ambiguous = self.put(text="分母选择怎么做？")
        self.assertFalse(ambiguous["suggestions"][0]["concept"])
        item = self.put(text=ambiguous["text"], context={"kind": "manual", "module": "资料分析"})
        self.assertEqual(item["suggestions"][0]["concept"], "比重")
        request = self.action(item, entries=[{**ENTRY, "concept": "分母选择"}])
        with ThreadPoolExecutor(max_workers=3) as pool:
            replies = list(pool.map(lambda _: self.resolve(request), range(3)))
        self.assertEqual(sorted(r.status_code for r in replies), [200, 409, 409])
        self.assertEqual(self.ok(self.client.get(ROOT + "/" + item["id"]))["concept_ids"], [result["concept_ids"]["a"]])
        self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), 2)

    def test_media_type_limits_and_original_backup(self):
        import base64
        from backend.tests.test_exam_sessions import picture
        from backend.tests.test_materials import wav

        def upload(data, kind="image", mime="image/png"):
            return {"kind": kind, "mime": mime, "data_base64": base64.b64encode(data).decode()}

        image = picture()
        audio = wav()
        saved = self.put(text="", attachment=upload(image))
        sound = self.put(text="", attachment=upload(audio, "audio", "audio/wav"))
        self.assertNotIn("data_base64", str(self.ok(self.client.get(ROOT))))
        self.assertEqual(saved["attachment_kind"], "image")
        self.assertIsNone(sound["duplicate_of"])
        backup = self.path.with_name("backup.db")
        with sqlite3.connect(self.path) as old, sqlite3.connect(backup) as new:
            old.backup(new)
        with TestClient(create_app(backup, False)) as other:
            for item, data, mime in ((saved, image, "image/png"), (sound, audio, "audio/wav")):
                response = other.get(f"{ROOT}/{item['id']}/attachment")
                self.assertEqual((response.content, response.headers["content-type"]), (data, mime))
        for bad in [upload(image[:20]), upload(image, mime="image/jpeg"), upload(image, "audio", "audio/wav"),
                    upload(audio[:-4096], "audio", "audio/wav"), upload(audio, "audio", "audio/mp4"),
                    upload(audio, "audio", "audio/mpeg"), upload(b"bad"), {**upload(image), "data_base64": "+"}]:
            invalid = self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, "attachment": bad})
            self.assertEqual(invalid.status_code, 422)
        large = self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, "attachment": upload(bytes(10*1024**2+1))})
        self.assertEqual(large.status_code, 413)
        over = self.client.put(f"{ROOT}/{uuid4()}", content=iter([b" " * (1024**2)]*16),
                               headers={"content-type": "application/json"})
        self.assertEqual(over.status_code, 413)
        self.assertEqual(len(self.ok(self.client.get(ROOT))["items"]), 2)

    def test_analyze_preserves_extraction_manual_path_and_rejects_stale_completion(self):
        import base64
        from backend.tests.test_exam_sessions import picture
        item = self.put(text="", attachment={"kind": "image", "mime": "image/png",
                                             "data_base64": base64.b64encode(picture()).decode()})
        url = ROOT + "/" + item["id"] + "/analyze"
        with patch("backend.paper.recognize_text", side_effect=OSError), patch("backend.local_review.available", return_value=False):
            failed = self.ok(self.client.post(url, json={"version": item["version"]}))
        self.assertTrue(failed["notice"])
        self.assertEqual(failed["status"], "pending")
        with patch("backend.paper.recognize_text", return_value="增长量怎么计算？"), patch("backend.local_review.available", return_value=False):
            partial = self.ok(self.client.post(url, json={"version": failed["version"]}))
        self.assertEqual(partial["extracted_text"], "增长量怎么计算？")
        self.assertTrue(partial["notice"])
        self.assertEqual(partial["suggestions"][0]["concept"], "增长量")
        self.assertEqual(self.ok(self.client.get(ROOT, params={"q": "怎么计算"}))["items"], [partial])
        self.assertEqual(self.client.post(url, json={"version": failed["version"]}).status_code, 409)
        def late(*args):
            self.ok(self.resolve(self.action(partial)))
            return partial["suggestions"], ""
        with patch("backend.capture_suggestions.refine", side_effect=late):
            self.assertEqual(self.client.post(url, json={"version": partial["version"]}).status_code, 409)
        self.assertEqual(self.ok(self.client.get(ROOT + "/" + item["id"]))["status"], "filed")

    def test_long_verified_sources_remain_readable_after_reopen(self):
        title, module, topic = "讲义" * 260, "专题" * 105, "概念" * 270
        plan_id = str(uuid4())
        plan = {"day": DAY, "title": title, "criterion": "复述", "status": "todo", "minutes": 10,
                "activity": "theory", "focus_id": None, "concept_id": None}
        self.client.put("/api/plan/items/" + plan_id, json=plan).raise_for_status()
        material = self.ok(self.client.post("/api/materials", params={
            "filename": "课程.txt", "module": module, "title": title,
        }, content="一段话".encode()))
        archive = {"version": 1, "day": DAY, "source_id": "long", "source": "长标题",
                   "entries": [{"id": "a", "module": module, "concept": topic, "question": "问题"}]}
        preview = self.ok(self.client.post("/api/learning/imports/preview", json=archive))
        cid = self.ok(self.client.post(f"/api/learning/imports/{preview['id']}/commit"))["concept_ids"]["a"]
        saved = self.put(context={"kind": "plan", "plan_item_id": plan_id})
        self.assertEqual(saved["context"]["title"], title)
        lesson = self.put(context={"kind": "material", "material_id": material["id"]})
        self.assertEqual(lesson["context"]["module"], module)
        note = self.put(context={"kind": "knowledge", "concept_id": cid})
        self.assertEqual(note["context"]["concept"], topic)
        filed = self.action(note, entries=[{**ENTRY, "concept": topic, "module": module}])
        self.assertEqual(self.ok(self.resolve(filed))["items"][0]["concept_ids"], [cid])
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(ROOT + "/" + saved["id"])), saved)
            self.assertEqual(len(self.ok(other.get(ROOT))["items"]), 3)

    def test_json_cannot_replace_filed_capture_including_preexisting_preview(self):
        cid = str(uuid4())
        archive = {"version": 1, "day": DAY, "source_id": "capture:" + cid, "source": "同名文件",
                   "entries": [{"id": cid + ":1", "module": "申论", "concept": "乱入", "question": "伪造"}]}
        def preview():
            return self.ok(self.client.post("/api/learning/imports/preview", json=archive))
        before = preview()
        original = self.ok(self.client.put(ROOT + "/" + cid, json=BODY))
        self.ok(self.resolve(self.action(original)))
        self.assertIn(self.client.post(f"/api/learning/imports/{before['id']}/commit").status_code, [409, 422])
        after = preview()
        self.assertTrue(after["issues"])
        self.assertEqual(self.client.post(f"/api/learning/imports/{after['id']}/commit").status_code, 422)
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        self.assertEqual(concept["concept"], ENTRY["concept"])
        self.assertEqual(concept["records"][0]["question"], TEXT)

    def test_keep_final_entries_in_order_and_original_suggestion(self):
        item = self.put(text="先看分母，再比较。")
        self.assertEqual(item["filed_entries"], [])
        self.assertEqual(item["suggestions"][0]["kind"], "tip")
        final = [{**ENTRY, "kind": "reflection", "content": "先核对分母。"},
                 {**ENTRY, "concept": "比重", "kind": "note", "content": "再比较。"}]
        filed, = self.ok(self.resolve(self.action(item, entries=final)))["items"]
        self.assertEqual(filed["suggestions"], item["suggestions"])
        self.assertEqual(filed["filed_entries"], final)
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(ROOT + "/" + item["id"])), filed)
            self.assertEqual(self.ok(other.get(ROOT))["items"][0], filed)

    def test_existing_external_source_never_overwritten(self):
        cid = str(uuid4())
        archive = {"version": 1, "day": DAY, "source_id": "capture:" + cid, "source": "老归档",
                   "entries": [{"id": cid + ":1", "module": "申论", "concept": "老概念", "question": "老问题"}]}
        pre = self.ok(self.client.post("/api/learning/imports/preview", json=archive))
        self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))
        self.assertEqual(self.client.put(ROOT + "/" + cid, json=BODY).status_code, 409)
        self.assertEqual(self.ok(self.client.get(ROOT))["items"], [])
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"][0]["concept"], "老概念")

    def test_upgrade_019_keeps_learning_and_grades_then_upgrade_020_raw_capture(self):
        from backend import exam_store
        from backend.bank_store import insert_practice

        path = self.path.with_name("old.db")
        migrations = Path(__file__).parents[1] / "migrations"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 20):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            task = insert_practice(db, ["q1"], "原始练习")
            db.execute("INSERT INTO learning_concepts(id,module,concept,reflection) VALUES ('c','资料分析','基期','复述')")
        attempt = exam_store.submit(path, task, {"q1": "a"})["attempt_id"]
        before = exam_store.attempt(path, attempt)
        old_id = str(uuid4())
        with sqlite3.connect(path) as db:
            db.executescript(next(migrations.glob("020_*.sql")).read_text())
            db.execute("INSERT INTO schema_migrations VALUES (20)")
            db.execute("""
                INSERT INTO learning_captures(id,day,text,context_json,created_at,fingerprint,duplicate_key,suggestions_json)
                VALUES (?, ?, ?, json_object('kind','manual','title',?), '2026-10-06T00:00:00Z','old','duplicate','[]')
            """, (old_id, DAY, TEXT, "长标题" * 200))
        with TestClient(create_app(path, False)) as other:
            self.assertEqual(self.ok(other.get("/api/attempts/" + attempt)), before)
            item, = self.ok(other.get(ROOT))["items"]
            self.assertEqual(item["filed_entries"], [])
            self.assertEqual(item["context"]["title"], "长标题" * 200)
            self.ok(other.put(f"{ROOT}/{uuid4()}", json=BODY))
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(db.execute("SELECT reflection FROM learning_concepts WHERE id='c'").fetchone(), ("复述",))

    def test_file_from_active_practice_preserves_first_answer_and_original_contact(self):
        preview = self.ok(self.client.post("/api/bank/imports/mixed"))
        self.ok(self.client.post(f"/api/bank/imports/{preview['id']}/commit"))
        qid = self.ok(self.client.get("/api/bank/questions"))["questions"][0]["id"]
        task = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [qid]}))["task_id"]
        context = {"kind": "practice", "task_id": task, "question_id": qid}
        capture = self.put(context=context)
        self.ok(self.resolve(self.action(capture)))
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM question_contacts").fetchone()[0], 0)
        base = "/api/tasks/" + task
        self.ok(self.client.put(base + "/decisions/" + qid, json={
            "selected": "C", "note": "", "excluded": [], "uncertain": [], "confidence": "independent",
            "seconds": None, "choices": ["C"],
        }))
        attempt = self.ok(self.client.put(base + "/submission", json={"answers": {qid: "C"}}))
        url = "/api/attempts/" + attempt["attempt_id"]
        detail = self.ok(self.client.get(url))
        self.assertEqual((detail["results"][0]["mode"], detail["score"]), ("independent", 1))
        review = self.put(context={**context, "kind": "review"})
        self.ok(self.resolve(self.action(review)))
        self.assertEqual(self.ok(self.client.get(url)), detail)

    def test_model_must_use_original_text_allowed_labels_and_offline_runtime(self):
        import subprocess
        import json

        item = self.put(text="现期比重如何算？\n我的反思：忽略了单位。")
        url = ROOT + "/" + item["id"] + "/analyze"
        data = [{"module": "资料分析", "concept": "现期比重", "kind": "question"},
                {"module": "资料分析", "concept": "瞎猜的", "kind": "note", "self_explanation": "掌握了"}]
        with patch("backend.local_review.available", return_value=True), \
                patch("backend.local_review._runtime", return_value=(Path("python"), self.path.parent)), \
                patch("backend.capture_suggestions.subprocess.run",
                      return_value=subprocess.CompletedProcess([], 0, json.dumps(data).encode())) as worker:
            saved = self.ok(self.client.post(url, json={"version": 1}))
            self.assertEqual([s["origin"] for s in saved["suggestions"]], ["model", "rule"])
            self.assertEqual(saved["suggestions"][0]["content"], "现期比重如何算？")
            self.assertNotIn("瞎猜的", str(saved))
            self.assertEqual(worker.call_args.kwargs["env"]["HF_HUB_OFFLINE"], "1")
            self.assertIn("-I", worker.call_args.args[0])
            worker.side_effect = subprocess.TimeoutExpired("worker", 120)
            retry = self.ok(self.client.post(url, json={"version": 2}))
            self.assertTrue(retry["notice"])
            self.assertEqual(retry["text"], item["text"])
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"], [])

    def test_late_collision_rolls_back_all_actions(self):
        one, two = self.put(), self.put(text="我容易看错分母。")
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO learning_concepts(id,module,concept) VALUES ('legacy','资料分析','已有概念')")
            db.execute("""
                INSERT INTO learning_records VALUES (?,?,?,1,'旧来源','legacy','{}','existing')
            """, (DAY, "capture:" + two["id"], two["id"] + ":1"))
        self.assertEqual(self.resolve(self.action(one, "skip"), self.action(two)).status_code, 409)
        self.assertEqual([i["status"] for i in self.ok(self.client.get(ROOT))["items"]], ["pending", "pending"])

    def test_on_device_error_keeps_previous_validated_candidates(self):
        item = self.put(text="如何判断增长率？")
        url = f"{ROOT}/{item['id']}/analyze"
        suggestion = {**item["suggestions"][0], "origin": "model", "module": "资料分析",
                      "concept": "增长率的比较基准", "reason": "本机核对"}
        with patch("backend.capture_suggestions.refine", return_value=([suggestion], "")):
            self.ok(self.client.post(url, json={"version": 1}))
        with patch("backend.local_review.available", return_value=False):
            result = self.ok(self.client.post(url, json={"version": 2}))
        self.assertTrue(result["notice"])
        self.assertEqual(result["suggestions"], [suggestion])

    def test_audio_duration_checked_using_decoded_samples_and_browser_webm(self):
        import av
        import base64
        import io
        import wave
        long = io.BytesIO()
        with wave.open(long, "wb") as f:
            f.setparams((1, 1, 8000, 0, "NONE", ""))
            f.writeframes(bytes(301 * 8000))
        media = {"kind": "audio", "mime": "audio/wav", "data_base64": base64.b64encode(long.getvalue()).decode()}
        response = self.client.put(f"{ROOT}/{uuid4()}", json={**BODY, "attachment": media})
        self.assertEqual(response.status_code, 413)
        voice = io.BytesIO()
        with av.open(voice, "w", format="webm") as container:
            stream = container.add_stream("libopus", rate=48000)
            stream.codec_context.layout = "mono"
            frame = av.AudioFrame("s16", "mono", 960)
            frame.sample_rate = 48000
            frame.planes[0].update(bytes(frame.planes[0].buffer_size))
            container.mux(stream.encode(frame))
            container.mux(stream.encode(None))
        recording = {"kind": "audio", "mime": "audio/webm;codecs=opus",
                     "data_base64": base64.b64encode(voice.getvalue()).decode()}
        item = self.put(text="", attachment=recording)
        with patch.dict("os.environ", EXAM_WHISPER_MODEL=str(self.path.with_name("missing"))):
            result = self.ok(self.client.post(ROOT + "/" + item["id"] + "/analyze", json={"version": 1}))
        self.assertTrue(result["notice"])
        self.assertEqual(self.client.get(ROOT + "/" + item["id"] + "/attachment").content, voice.getvalue())

    def test_overlong_ocr_warning_survives_cached_reanalysis(self):
        import base64
        from backend.tests.test_exam_sessions import picture
        item = self.put(text="", attachment={"kind": "image", "mime": "image/png",
                                            "data_base64": base64.b64encode(picture()).decode()})
        url = ROOT + "/" + item["id"] + "/analyze"
        with patch("backend.paper.recognize_text", return_value="识" * 10006) as ocr, \
                patch("backend.local_review.available", return_value=False):
            for version in (1, 2, 3):
                saved = self.ok(self.client.post(url, json={"version": version}))
                self.assertEqual(len(saved["extracted_text"]), 10000)
                self.assertIn("仅展示前 10000 字", saved["notice"])
                self.assertIn("模型", saved["notice"])
            ocr.assert_called_once()
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(ROOT + "/" + item["id"])), saved)
