"""Exercise the recycle bin only against isolated, synthetic data."""

import shutil
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import materials, trash_files
from backend.main import create_app
from backend.tests.test_captures import BODY, ENTRY as CAPTURE_ENTRY, ROOT as CAPTURES
from backend.tests.test_course_notes import FIELDS, ref
from backend.tests.test_exam_sessions import picture
from backend.tests.test_learning import ARCHIVE, ENTRY
from backend.tests.test_material_questions import CANDIDATE
from backend.tests.test_note_blocks import block, image_body
from backend.tests.test_scratch import upload_input
from backend.tests.test_material_metadata import pdf


TRASH = "/api/trash"


def target(kind, uid, **extra):
    return {"kind": kind, "id": uid, **extra}


class TrashTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:250])
        return response.json()

    def preview(self, action, *items):
        body = {"action": action, "items": list(items)}
        data = self.ok(self.client.post(TRASH + "/preview", json=body))
        self.assertEqual([i["target"] for i in data["items"]], list(items))
        return {**body, "token": data["token"]}, data

    def apply(self, action, *items):
        req, data = self.preview(action, *items)
        self.assertTrue(data["allowed"], data)
        self.assertEqual(self.ok(self.client.post(TRASH + "/apply", json={
            **req, "confirm_permanent": action == "purge",
        })), {"count": len(items)})

    def material(self):
        result = self.ok(self.client.post("/api/materials", params={"module": "资料分析", "filename": "讲义.pdf"}, content=pdf()))
        return target("material", result["id"])

    def test_material_cycle(self):
        item = self.material()
        self.assertEqual(self.ok(self.client.get(TRASH)), {"items": []})
        self.apply("trash", item)
        self.assertEqual(self.ok(self.client.get("/api/materials"))["materials"], [])
        self.apply("restore", item)
        self.assertEqual(self.ok(self.client.get("/api/materials"))["materials"][0]["id"], item["id"])

    def all_items(self):
        material = self.material()
        base = "/api/materials/" + material["id"]
        note = target("note", str(uuid4()))
        note_url = base + "/notes/" + note["id"]
        raw = picture()
        self.image = self.ok(self.client.post(note_url + "/images", json=image_body(raw)))
        self.qbody = {"page": 1, "candidate": CANDIDATE, "question_id": None}
        question = self.ok(self.client.post(base + "/questions", json=self.qbody))["item"]
        example = target("example", question["id"])
        self.sbody = upload_input(raw)
        sheet = self.ok(self.client.post("/api/scratch", json=self.sbody))["item"]
        scratch = target("scratch", sheet["id"])
        capture = target("capture", str(uuid4()))
        self.cbody = {**BODY, "context": {"kind": "material", "material_id": material["id"], "position": 1},
                      "attachment": {"kind": "image", "mime": "image/png", "data_base64": image_body(raw)["data_base64"]}}
        self.ok(self.client.put(CAPTURES + "/" + capture["id"], json=self.cbody))
        refs = [ref(t["kind"], t["id"]) for t in [scratch, capture, example]]
        self.note = {**FIELDS, "refs": refs, "base_revision": 0,
                     "blocks": [block("image", asset_id=self.image["id"]), block("reference", ref=refs[0])]}
        self.ok(self.client.put(note_url, json=self.note))
        record = self.add_record()
        self.base, self.note_url = base, note_url
        return material, note, example, scratch, capture, record

    def add_record(self, entry=ENTRY, **fields):
        self.archive = {**ARCHIVE, **fields, "entries": [entry]}
        pre = self.ok(self.client.post("/api/learning/imports/preview", json=self.archive))
        self.commit = "/api/learning/imports/" + pre["id"] + "/commit"
        self.ok(self.client.post(self.commit))
        return target("record", entry["id"], day=self.archive["day"], source_id=self.archive["source_id"])

    def listing(self):
        return self.ok(self.client.get(TRASH))["items"]

    def search(self, text):
        return self.ok(self.client.post("/api/search", json={"query": text}))["groups"]

    def test_all_six_hidden_retries_restore_backup_then_purge(self):
        items = self.all_items()
        material, note, example, scratch, capture, record = items
        hidden = [self.base, self.base + "/file", self.base + "/questions", self.note_url,
                  self.note_url + "/history", self.image["url"], "/api/scratch/" + scratch["id"],
                  "/api/scratch/" + scratch["id"] + "/image", "/api/scratch/" + scratch["id"] + "/thumbnail",
                  CAPTURES + "/" + capture["id"], CAPTURES + "/" + capture["id"] + "/attachment"]
        snapshots = [self.ok(self.client.get(url)) for url in (self.note_url + "/history", "/api/scratch/export",
                                                             "/api/learning", CAPTURES, self.base + "/questions")]
        self.assertTrue(self.search("讲义"))
        self.assertTrue(self.search("先找整体"))
        before = self.ok(self.client.get("/api/materials"))
        body, preview = self.preview("trash", *items)
        self.assertTrue(preview["allowed"])
        self.assertTrue(all(i["deleted_at"] is None and not i["blocked_reason"] for i in preview["items"]))
        self.assertEqual(self.ok(self.client.get("/api/materials")), before)
        self.assertEqual(self.listing(), [])
        self.assertEqual(self.ok(self.client.post(TRASH + "/apply", json=body)), {"count": 6})
        self.assertEqual(len(self.listing()), 6)
        for url in hidden:
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.head(self.base + "/file").status_code, 404)
        for url, key in (("/api/materials", "materials"), ("/api/course-notes", "items"), (CAPTURES, "items"),
                         ("/api/scratch", "items"), ("/api/scratch/export", "items"), ("/api/learning", "concepts")):
            self.assertEqual(self.ok(self.client.get(url))[key], [])
        for term in ("讲义", "先找整体", "比重"):
            self.assertEqual(self.search(term), [])
        for response in (
            self.client.post("/api/materials", params={"filename": "重传.pdf"}, content=pdf()),
            self.client.put(CAPTURES + "/" + capture["id"], json=self.cbody),
            self.client.post("/api/learning/imports/preview", json=self.archive), self.client.post(self.commit),
            self.client.post("/api/scratch", json=self.sbody), self.client.post("/api/scratch", json=upload_input()),
        ):
            self.assertEqual(response.status_code, 409, response.text[:200])
        backup = self.db.with_name("backup.db")
        with sqlite3.connect(self.db) as source, sqlite3.connect(backup) as copy:
            source.backup(copy)
        shutil.copytree(materials.directory(self.db), materials.directory(backup))
        with TestClient(create_app(backup, False)) as reopened:
            original, self.client = self.client, reopened
            self.apply("restore", *items)
            self.assertEqual(self.listing(), [])
            self.assertEqual([self.ok(reopened.get(url)) for url in (self.note_url + "/history", "/api/scratch/export",
                             "/api/learning", CAPTURES, self.base + "/questions")], snapshots)
            self.assertEqual(reopened.get(self.image["url"]).content, picture())
            self.assertEqual(reopened.get(self.base + "/file").content, pdf())
            self.client = original
        self.apply("purge", *items)
        self.assertEqual(self.listing(), [])
        self.assertEqual(list(materials.directory(self.db).iterdir()), [])
        self.assertEqual(self.client.post(self.commit).status_code, 404)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            for table in ("materials", "material_segments", "material_transcripts", "material_questions",
                          "course_note_versions", "course_note_refs", "course_note_images", "course_note_uploads",
                          "capture_media", "learning_captures", "scratch_sheets", "scratch_uploads", "scratch_images",
                          "learning_records", "learning_imports", "learning_names", "pending_unlinks"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0, table)

    def test_parent_preserves_explicit_child_status_and_independent_evidence(self):
        material, note, example, scratch, capture, record = self.all_items()
        self.apply("trash", note)
        self.apply("trash", material)
        self.assertEqual({row["target"]["kind"] for row in self.listing()}, {"note", "material"})
        self.assertTrue(self.ok(self.client.get(CAPTURES))["items"][0]["source_missing"])
        self.assertEqual(self.ok(self.client.get("/api/scratch"))["total"], 1)
        self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), 1)
        self.blocked("restore", note)
        self.blocked("purge", material, note)
        self.apply("restore", material)
        self.assertFalse(self.ok(self.client.get(CAPTURES))["items"][0]["source_missing"])
        self.assertEqual(self.client.get(self.note_url).status_code, 404)
        self.assertEqual(len(self.ok(self.client.get(self.base + "/questions"))["items"]), 1)
        self.assertEqual(self.client.put(self.note_url, json=self.note).status_code, 409)
        self.assertEqual(self.client.post(self.note_url + "/images", json=image_body(picture())).status_code, 409)
        self.apply("restore", note)
        self.assertFalse(self.ok(self.client.get(self.note_url))["refs"][2]["missing"])

    def blocked(self, action, *items):
        req, data = self.preview(action, *items)
        self.assertFalse(data["allowed"])
        self.assertTrue(any(r["blocked_reason"] for r in data["items"]))
        response = self.client.post(TRASH + "/apply", json={**req, "confirm_permanent": action == "purge"})
        self.assertEqual(response.status_code, 409, response.text)

    def test_missing_refs_while_hidden_survive_resave_then_reattach(self):
        _, _, example, scratch, capture, _ = self.all_items()
        items = (scratch, capture, example)
        self.apply("trash", *items)
        self.blocked("purge", *items)
        self.assertEqual(self.client.post(self.base + "/questions", json=self.qbody).status_code, 409)
        for target_item in items:
            params = {"kind": target_item["kind"], "ref_id": target_item["id"]}
            self.assertEqual(self.ok(self.client.get("/api/course-notes", params=params))["total"], 0)
            self.assertEqual(self.ok(self.client.get(self.base + "/note-sources", params={"kind": params["kind"]}))["total"], 0)
        changed = self.ok(self.client.put(self.note_url, json={**self.note, "base_revision": 1, "title": "保留原稿"}))
        self.assertTrue(all(r["missing"] and not r["url"] for r in changed["refs"]))
        self.apply("restore", *items)
        self.assertTrue(all(not r["missing"] and r["url"] for r in self.ok(self.client.get(self.note_url))["refs"]))
        self.ok(self.client.put(self.note_url, json={**FIELDS, "base_revision": 2, "refs": [], "blocks": []}))
        self.apply("trash", *items)
        self.apply("purge", *items)
        old = self.ok(self.client.get(self.note_url + "/history"))["items"][-1]
        self.assertTrue(all(r["missing"] for r in old["refs"]))
        self.assertEqual(self.client.post("/api/scratch", json=self.sbody).status_code, 409)
        self.assertEqual(self.client.put(CAPTURES + "/" + capture["id"], json=self.cbody).status_code, 409)

    def test_validation_remote_scope_confirmation_and_concurrent_replay(self):
        item = self.material()
        endpoint = TRASH + "/preview"
        for items in ([], [item, item], [target("record", "a")], [target("other", "id")],
                      [target("capture", "")], [{**item, "day": "2026-10-01"}],
                      [target("record", "a", day="2026-02-30", source_id="x")],
                      [target("material", str(i)) for i in range(101)]):
            res = self.client.post(endpoint, json={"action": "trash", "items": items})
            self.assertEqual(res.status_code, 422)
        self.assertEqual(self.client.post(endpoint, json={"action": "trash", "items": [target("note", "x")]}).status_code, 404)
        preview, _ = self.preview("trash", item)
        for header in ({"Origin": "https://invalid.example"}, {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual(self.client.post(TRASH + "/apply", json=preview, headers=header).status_code, 403)
        with TestClient(create_app(self.db, False), client=("192.168.0.8", 5323)) as remote:
            self.assertEqual(remote.get(TRASH).status_code, 403)
            self.assertEqual(remote.post(TRASH + "/apply", json=preview).status_code, 403)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.client.post(TRASH + "/apply", json=preview), range(4)))
        self.assertEqual(sorted(r.status_code for r in results), [200, 409, 409, 409])
        purge, _ = self.preview("purge", item)
        for update in ({}, {"confirm_permanent": False}, {"confirm_permanent": 1}, {"confirm_permanent": "true"}):
            self.assertEqual(self.client.post(TRASH + "/apply", json={**purge, **update}).status_code, 422)
        self.apply("restore", item)
        self.assertEqual(self.client.post(TRASH + "/apply", json=preview).status_code, 409)
        self.apply("trash", item)
        self.assertEqual(self.client.post(TRASH + "/apply", json={**purge, "confirm_permanent": True}).status_code, 409)
        self.assertEqual(len(self.listing()), 1)

    def test_changed_association_or_revision_stops_whole_batch(self):
        material, note, example, scratch, capture, record = self.all_items()
        req, _ = self.preview("trash", material, capture)
        second = self.base + "/notes/" + str(uuid4())
        self.ok(self.client.put(second, json={**FIELDS, "base_revision": 0, "refs": []}))
        self.assertEqual(self.client.post(TRASH + "/apply", json=req).status_code, 409)
        req, _ = self.preview("trash", scratch, example)
        self.ok(self.client.put(second, json={**FIELDS, "base_revision": 1, "refs": [ref("scratch", scratch["id"])]}))
        self.assertEqual(self.client.post(TRASH + "/apply", json=req).status_code, 409)
        req, _ = self.preview("trash", note, scratch, record)
        self.ok(self.client.patch("/api/scratch/" + scratch["id"], json={"base_revision": 1, "topic": "改名"}))
        self.assertEqual(self.client.post(TRASH + "/apply", json=req).status_code, 409)
        req, _ = self.preview("trash", note, scratch, record)
        for modified in ({"items": [record]}, {"action": "restore"}, {"token": "伪造"}):
            self.assertEqual(self.client.post(TRASH + "/apply", json={**req, **modified}).status_code, 409)
        self.assertEqual(self.listing(), [])

    def test_duplicate_sheets_share_image_until_last_purge_and_retire_aliases(self):
        raw = picture()
        first = upload_input(raw)
        alias = upload_input(raw)
        second = upload_input(raw, day="2026-11-01")
        for data in (first, alias, second):
            self.ok(self.client.post("/api/scratch", json=data))
        a, b = [target("scratch", data["id"]) for data in (first, second)]
        self.apply("trash", a)
        for data in (first, alias):
            self.assertEqual(self.client.post("/api/scratch", json=data).status_code, 409)
        self.apply("purge", a)
        self.assertEqual(self.client.get("/api/scratch/" + b["id"] + "/image").content, raw)
        self.assertEqual(self.client.post("/api/scratch", json=alias).status_code, 409)
        self.apply("trash", b)
        self.apply("purge", b)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM scratch_images").fetchone()[0], 0)

    def test_file_conflict_reverts_whole_batch_and_crash_recovery(self):
        first = self.material()
        second = target("material", self.ok(self.client.post("/api/materials", params={"filename": "第二.pdf"},
                                                            content=pdf(2)))["id"])
        originals = {item["id"]: materials.original(self.db, item["id"])[0] for item in (first, second)}
        self.apply("trash", first, second)
        req, _ = self.preview("purge", first, second)
        second_file = originals[second["id"]]
        real = trash_files.stage

        def stop_after_second_file(*args):
            real(*args)
            if len(args[-1]) == 2:
                raise OSError("模拟断开")

        with patch("backend.trash_files.stage", side_effect=stop_after_second_file):
            res = self.client.post(TRASH + "/apply", json={**req, "confirm_permanent": True})
        self.assertEqual(res.status_code, 409)
        self.assertEqual(len(self.listing()), 2)
        self.assertEqual(originals[first["id"]].read_bytes(), pdf())
        self.assertEqual(second_file.read_bytes(), pdf(2))
        staged = second_file.with_name("." + second_file.name + ".purging")
        second_file.rename(staged)
        with TestClient(create_app(self.db, False)):
            self.assertEqual(second_file.read_bytes(), pdf(2))
        elsewhere = self.db.with_name("elsewhere.pdf")
        second_file.rename(elsewhere)
        second_file.symlink_to(elsewhere)
        self.blocked("purge", first, second)
        self.assertEqual(elsewhere.read_bytes(), pdf(2))
        self.assertEqual(self.client.post(TRASH + "/apply", json={**req, "confirm_permanent": True}).status_code, 409)
        self.assertTrue(originals[first["id"]].is_file())

    def test_hidden_capture_filing_and_record_are_independent(self):
        item = target("capture", str(uuid4()))
        url = CAPTURES + "/" + item["id"]
        first = self.ok(self.client.put(url, json=BODY))
        duplicate_url = CAPTURES + "/" + str(uuid4())
        self.assertEqual(self.ok(self.client.put(duplicate_url, json=BODY))["duplicate_of"], item["id"])
        body = {"items": [{"id": item["id"], "version": first["version"], "action": "file", "entries": [CAPTURE_ENTRY]}]}
        self.apply("trash", item)
        self.assertIsNone(self.ok(self.client.get(duplicate_url))["duplicate_of"])
        self.assertEqual(self.client.post(CAPTURES + "/resolve", json=body).status_code, 404)
        self.apply("restore", item)
        self.ok(self.client.post(CAPTURES + "/resolve", json=body))
        self.apply("trash", item)
        self.apply("purge", item)
        self.assertIsNone(self.ok(self.client.get(duplicate_url))["duplicate_of"])
        record, = self.ok(self.client.get("/api/learning"))["concepts"][0]["records"]
        self.assertEqual(record["question"], BODY["text"])
        self.assertTrue(record["source_missing"])

    def test_record_identity_history_visibility_and_import_replay(self):
        first = self.add_record({**ENTRY, "aliases": ["分数中的份额"]})
        self.add_record({**ENTRY, "aliases": ["分数中的份额"], "explanation": "修改后的原话"})
        pending = self.ok(self.client.post("/api/learning/imports/preview", json={
            **self.archive, "entries": [{**ENTRY, "explanation": "旧窗口修改"}],
        }))
        other = self.add_record({**ENTRY, "explanation": "同名异源"}, source_id="其他来源")
        same_source = self.add_record({**ENTRY, "explanation": "另一天"}, day="2026-10-02")
        self.apply("trash", first)
        self.assertFalse(self.search("修改后的原话"))
        self.assertFalse(self.search("分数中的份额"))
        self.assertTrue(self.search("同名异源"))
        self.assertTrue(self.search("另一天"))
        self.apply("restore", first)
        self.assertTrue(self.search("修改后的原话"))
        self.assertTrue(self.search("分数中的份额"))
        stale = self.client.post("/api/learning/imports/" + pending["id"] + "/commit")
        self.assertEqual(stale.status_code, 409)
        self.apply("trash", first, same_source, other)
        self.apply("purge", first)
        self.apply("restore", same_source, other)
        self.assertFalse(self.search("修改后的原话"))
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM learning_records").fetchone()[0], 2)
            self.assertFalse(any("修改后的原话" in r[0] for r in db.execute("SELECT archive_json FROM learning_imports")))

    def test_bank_linked_question_exposure_attempt_and_ledger_survive_purge(self):
        from backend.tests.test_bank import archive, MARKDOWN, PAPER
        pre = self.ok(self.client.post("/api/bank/imports/preview", content=archive(MARKDOWN),
                                       headers={"content-type": "application/zip"}))
        self.ok(self.client.post("/api/bank/imports/" + pre["id"] + "/commit"))
        bank = "/api/bank/questions"
        before = self.ok(self.client.get(bank))
        first = before["questions"][0]
        material = self.material()
        base = "/api/materials/" + material["id"]
        body = {"page": 1, "candidate": CANDIDATE, "question_id": first["id"]}
        example = target("example", self.ok(self.client.post(base + "/questions", json=body))["item"]["id"])
        self.assertTrue(self.ok(self.client.get(bank))["questions"][0]["sources"])
        seen = {**ENTRY, "question_refs": [{"paper": PAPER, "qid": first["qid"], "seen": True}]}
        record = self.add_record(seen, day="2020-01-01")
        task_id = self.ok(self.client.post("/api/bank/practices", json={"question_ids": [first["id"]]}))["task_id"]
        submission = self.ok(self.client.put(f"/api/tasks/{task_id}/submission", json={"answers": {first["id"]: "A"}}))
        url = "/api/attempts/" + submission["attempt_id"]
        attempt = self.ok(self.client.get(url))
        self.assertEqual(attempt["results"][0]["mode"], "repeat")
        extraction = {"mode": "local", "consent": False, "page": 1, "request_id": str(uuid4())}
        with patch("backend.page_ocr.recognize", return_value=("", "test", False, None, [])):
            self.ok(self.client.post(base + "/questions/extract", json=extraction))
        self.apply("trash", example, material, record)
        self.assertEqual(self.ok(self.client.get(bank)), before)
        self.assertEqual(self.client.post(base + "/questions/extract", json=extraction).status_code, 404)
        self.assertEqual(self.ok(self.client.get(url)), attempt)
        self.apply("purge", material, example, record)
        self.assertEqual(self.ok(self.client.get(bank)), before)
        self.assertEqual(self.ok(self.client.get(url)), attempt)
        self.assertEqual(self.client.post(base + "/questions/extract", json=extraction).status_code, 404)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT request_id FROM extraction_calls").fetchone()[0], extraction["request_id"])
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_hidden_media_and_material_writes_cannot_leak_through_stale_editor(self):
        from backend.tests.test_materials import wav
        raw = wav()
        info = self.ok(self.client.post("/api/materials", params={"filename": "音频.wav"}, content=raw))
        item = target("material", info["id"])
        base = "/api/materials/" + info["id"]
        bookmark = base + "/bookmarks/" + str(uuid4())
        mark = {"position": 0.5, "note": "小数定位"}
        self.client.put(bookmark, json=mark).raise_for_status()
        transcript = {"base_revision": 0, "text": "术语原话"}
        self.ok(self.client.put(base + "/transcript", json=transcript))
        before = self.ok(self.client.get(base))
        self.apply("trash", item)
        self.assertFalse(self.search("小数定位"))
        self.assertFalse(self.search("术语原话"))
        for response in (
            self.client.patch(base, json={"base_revision": 0, "title": "覆盖"}),
            self.client.put(bookmark, json=mark), self.client.delete(bookmark),
            self.client.put(base + "/position", json={"position": 1}),
            self.client.put(base + "/transcript", json=transcript),
            self.client.get(base + "/file", headers={"Range": "bytes=0-7"}),
            self.client.put(base + "/notes/" + str(uuid4()), json={**FIELDS, "base_revision": 0, "refs": []}),
            self.client.put(CAPTURES + "/" + str(uuid4()), json={
                **BODY, "context": {"kind": "material", "material_id": item["id"]}}),
        ):
            self.assertEqual(response.status_code, 404, response.text[:120])
        self.apply("restore", item)
        self.assertEqual(self.client.get(base + "/file").content, raw)
        after = self.ok(self.client.get(base))
        for r in (before, after):
            del r["material"]["updated_at"]
        self.assertEqual(after, before)
        self.apply("trash", item)
        self.apply("purge", item)
        self.assertEqual(list(materials.directory(self.db).iterdir()), [])

    def test_real_027_upgrade_does_not_mutate_prior_records_or_ledger(self):
        path = self.db.with_name("legacy.db")
        scripts = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 28):
                db.executescript(next(scripts.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,updated_at,
                                      revision,transcript_status,metadata_revision)
                VALUES ('legacy',?,'原讲义','资料分析','原件.pdf','application/pdf','pdf',120,1,?,1,'ready',2)
            """, ("a" * 64, "2026-12-20T00:00:00Z"))
            db.execute("""
                INSERT INTO extraction_calls(request_id,material_id,page,mode,task,provider,model,prompt_version,state,
                                             created_at,dispatched,cost_micros)
                VALUES ('old','legacy',1,'cloud','q','mock','test','1','verified','2026-12-20T00:00:00Z',1,22500)
            """)
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name<>'schema_migrations'")]
            before = {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables}
        with TestClient(create_app(path, False)) as upgraded:
            self.assertEqual(self.ok(upgraded.get(TRASH)), {"items": []})
            with sqlite3.connect(path) as db:
                self.assertEqual(before, {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables})
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.client = upgraded
            item = target("material", "legacy")
            self.apply("trash", item)
            self.apply("purge", item)
        with TestClient(create_app(path, False)) as reopened:
            self.assertEqual(self.ok(reopened.get("/api/ai/status"))["usage"]["calls"], 1)
            self.assertEqual(self.ok(reopened.get("/api/materials"))["materials"], [])

    def test_one_hundred_and_multi_source_composite_keys(self):
        entries = [{**ENTRY, "id": str(i), "concept": f"合成条目{i}"} for i in range(100)]
        data = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": entries}))
        self.ok(self.client.post("/api/learning/imports/" + data["id"] + "/commit"))
        items = [target("record", e["id"], day=ARCHIVE["day"], source_id=ARCHIVE["source_id"]) for e in entries]
        self.apply("trash", *items)
        self.assertEqual(len(self.listing()), 100)
        self.apply("restore", *items)
        self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), 100)

    def test_reimport_after_purge_cannot_replay_prior_preview_or_commit(self):
        first = self.add_record()
        old_import = self.commit
        self.add_record(source_id="another")
        stale, _ = self.preview("trash", first)
        for _ in range(2):
            self.apply("trash", first)
            self.apply("purge", first)
            preview = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [ENTRY]}))
            self.assertNotIn(preview["id"], old_import)
            self.assertEqual(self.client.post(old_import).status_code, 404)
            old_import = "/api/learning/imports/" + preview["id"] + "/commit"
            self.ok(self.client.post(old_import))
            fresh, _ = self.preview("trash", first)
            self.assertNotEqual(fresh["token"], stale["token"])
            self.assertEqual(self.client.post(TRASH + "/apply", json=stale).status_code, 409)
            self.assertEqual(self.listing(), [])
            stale = fresh

    def test_stale_page_cannot_resurface_hidden_concept_or_change_purge_dependencies(self):
        from backend.tests.test_outlines import OUT, OPML
        primary = self.add_record()
        cid = self.ok(self.client.get("/api/learning"))["concepts"][0]["id"]
        plan = {"day": ARCHIVE["day"], "title": "复习", "criterion": "", "minutes": 10, "status": "todo",
                "activity": "review", "focus_id": None, "concept_id": cid}
        plan_url = "/api/plan/items/" + str(uuid4())
        preview = self.ok(self.client.post(OUT + "/preview", params={"filename": "notes.opml"}, content=OPML.encode()))
        doc = self.ok(self.client.post(f"{OUT}/previews/{preview['id']}/commit"))
        node = self.ok(self.client.get(OUT + "/" + doc["id"]))["nodes"][0]
        bind = f"{OUT}/{doc['id']}/nodes/{node['id']}/concept"
        link = {"version": doc["version"], "concept_id": cid}
        self.apply("trash", primary)
        self.assertEqual(self.client.put(plan_url, json=plan).status_code, 404)
        self.assertEqual(self.client.put(bind, json=link).status_code, 404)
        self.assertFalse(self.search(ENTRY["concept"]))
        # A second, visible record makes an explicit association legitimate.
        self.add_record(source_id="second")
        for url, payload in ((plan_url, plan), (bind, link)):
            stale, _ = self.preview("purge", primary)
            self.client.put(url, json=payload).raise_for_status()
            self.assertEqual(self.client.post(TRASH + "/apply", json={**stale, "confirm_permanent": True}).status_code, 409)
        self.apply("purge", primary)
        self.assertEqual(self.ok(self.client.get("/api/learning"))["concepts"][0]["id"], cid)

    def test_search_links_for_plan_sheet_resolved_or_deferred_reach_the_learning_center(self):
        for index, evidence in enumerate(("plan", "sheet", "resolved", "deferred")):
            name = "个人考点" + evidence
            record = self.add_record({**ENTRY, "concept": name, "id": str(index)})
            concepts = self.ok(self.client.get("/api/learning"))["concepts"]
            cid = next(c["id"] for c in concepts if c["concept"] == name)
            if evidence == "plan":
                plan = {"day": ARCHIVE["day"], "title": "复习", "criterion": "", "minutes": 10, "status": "todo",
                        "activity": "review", "focus_id": None, "concept_id": cid}
                self.client.put("/api/plan/items/" + str(uuid4()), json=plan).raise_for_status()
            elif evidence == "sheet":
                sheet = self.ok(self.client.post("/api/scratch", json=upload_input()))["item"]
                self.ok(self.client.patch("/api/scratch/" + sheet["id"], json={"base_revision": 1, "concept_id": cid}))
            else:
                self.client.put(f"/api/learning/concepts/{cid}/progress", json={
                    "reflection": "", "resolved": evidence == "resolved",
                    "defer_until": "2026-12-31" if evidence == "deferred" else None,
                }).raise_for_status()
            for action in ("trash", "purge"):
                self.apply(action, record)
                self.assertEqual(self.search(name)[0]["results"][0]["url"], "/learning?concept=" + cid)
                visible = self.ok(self.client.get("/api/learning"))["concepts"]
                self.assertIn(cid, {c["id"] for c in visible})
                self.assertEqual(next(c["records"] for c in visible if c["id"] == cid), [])

    def test_filed_capture_links_only_to_visible_concepts_and_retains_authored_entries(self):
        uid = str(uuid4())
        url = CAPTURES + "/" + uid
        self.ok(self.client.put(url, json=BODY))
        entries = [CAPTURE_ENTRY, {**CAPTURE_ENTRY, "concept": "我的第二个考点"}]
        self.ok(self.client.post(CAPTURES + "/resolve", json={"items": [
            {"id": uid, "action": "file", "version": 1, "entries": entries},
        ]}))
        saved = self.ok(self.client.get(url))
        self.assertEqual(len(saved["concept_ids"]), 2)
        record = target("record", uid + ":1", day=BODY["day"], source_id="capture:" + uid)
        for action in ("trash", "restore", "trash", "purge"):
            self.apply(action, record)
            item = self.ok(self.client.get(url))
            self.assertEqual(item["filed_entries"], entries)
            expected = saved["concept_ids"] if action == "restore" else saved["concept_ids"][1:]
            self.assertEqual(item["concept_ids"], expected)
            self.assertEqual(self.ok(self.client.get(CAPTURES))["items"][0], item)

    def test_changed_pending_file_is_not_published_or_unlinked_at_startup(self):
        for committed in (False, True):
            raw = pdf(1 if committed else 2)
            material = self.ok(self.client.post("/api/materials", params={"filename": "原图.pdf"}, content=raw))
            item = target("material", material["id"])
            file, _ = materials.original(self.db, material["id"])
            staged = file.with_name("." + file.name + ".purging")
            self.apply("trash", item)
            if committed:
                with patch("backend.trash_files.recover"):
                    self.apply("purge", item)
            else:
                file.rename(staged)
            changed = bytes(len(raw))
            staged.write_bytes(changed)
            with TestClient(create_app(self.db, False)):
                self.assertFalse(file.exists())
                self.assertEqual(staged.read_bytes(), changed)
            staged.write_bytes(raw)
            other = self.db.with_name("alias-" + material["id"])
            other.hardlink_to(staged)
            with TestClient(create_app(self.db, False)):
                self.assertTrue(staged.exists())
                self.assertFalse(file.exists())
            other.unlink()
            with TestClient(create_app(self.db, False)):
                self.assertFalse(staged.exists())
                self.assertEqual(file.exists(), not committed)

    def test_source_and_record_lifetimes_invalidate_each_others_previews(self):
        capture = target("capture", str(uuid4()))
        self.ok(self.client.put(CAPTURES + "/" + capture["id"], json=BODY))
        self.ok(self.client.post(CAPTURES + "/resolve", json={"items": [
            {"id": capture["id"], "version": 1, "action": "file", "entries": [CAPTURE_ENTRY]},
        ]}))
        first = target("record", capture["id"] + ":1", day=BODY["day"], source_id="capture:" + capture["id"])
        material = self.material()
        second = self.add_record(source_id="material-" + material["id"])
        for parent, child in ((capture, first), (material, second)):
            for one, other in ((parent, child), (child, parent)):
                self.apply("trash", one)
                stale, _ = self.preview("purge", one)
                self.apply("trash", other)
                for restore in (False, True):
                    if restore:
                        self.apply("restore", other)
                    res = self.client.post(TRASH + "/apply", json={**stale, "confirm_permanent": True})
                    self.assertEqual(res.status_code, 409, (parent, one, restore, res.text))
                self.apply("restore", one)
        self.apply("trash", material)
        self.apply("purge", material)
        req, result = self.preview("trash", second)
        self.assertIn("来源资料已失效", [i["label"] for i in result["items"][0]["impacts"]])

    def test_material_impacts_deduplicate_concepts_and_explain_missing_sources(self):
        material = self.material()
        base = "/api/materials/" + material["id"]
        self.add_record(source_id="material-" + material["id"])
        concept = self.ok(self.client.get("/api/learning"))["concepts"][0]
        for _ in range(2):
            self.client.put(base + "/bookmarks/" + str(uuid4()), json={
                "position": 1, "note": "课段", "concept_id": concept["id"],
            }).raise_for_status()
        note = target("note", str(uuid4()))
        self.ok(self.client.put(base + "/notes/" + note["id"], json={
            **FIELDS, "refs": [ref("knowledge", module="资料分析", topic="增长量")], "base_revision": 0,
        }))
        capture = target("capture", str(uuid4()))
        self.ok(self.client.put(CAPTURES + "/" + capture["id"], json={
            **BODY, "context": {"kind": "material", "material_id": material["id"], "position": 1}
        }))
        result = self.preview("trash", material)[1]
        impacts = {i["label"]: i["count"] for i in result["items"][0]["impacts"]}
        self.assertEqual(impacts["关联知识点"], 2)
        self.assertEqual(impacts["课段书签"], 2)
        self.apply("trash", note, material)
        self.apply("purge", material, note)
        labels = self.preview("trash", capture)[1]["items"][0]["impacts"]
        self.assertIn("来源资料已失效", [impact["label"] for impact in labels])
        self.assertTrue(self.ok(self.client.get(CAPTURES + "/" + capture["id"]))["source_missing"])

    def test_last_recycled_sheet_or_bookmark_releases_orphan_without_rebinding_notes(self):
        for dep_kind, keep in (("scratch", False), ("material", False), ("scratch", True), ("material", True)):
            with self.subTest(dep_kind=dep_kind, keep=keep):
                title = "自定义专题" + dep_kind + str(keep)
                entry = {**ENTRY, "module": "自定义", "id": title, "concept": title}
                record = self.add_record(entry)
                concepts = self.ok(self.client.get("/api/learning"))["concepts"]
                cid = next(c["id"] for c in concepts if c["concept"] == title)
                if keep:
                    self.client.put(f"/api/learning/concepts/{cid}/progress", json={
                        "reflection": "本人的独立复述", "resolved": False, "defer_until": None,
                    }).raise_for_status()
                root = self.material()
                url = "/api/materials/" + root["id"] + "/notes/" + str(uuid4())
                key = ref("knowledge", module="自定义", topic=title)
                self.ok(self.client.put(url, json={**FIELDS, "base_revision": 0, "refs": [key]}))
                if dep_kind == "scratch":
                    sheet = self.ok(self.client.post("/api/scratch", json=upload_input()))["item"]
                    self.ok(self.client.patch("/api/scratch/" + sheet["id"], json={"base_revision": 1, "concept_id": cid}))
                    dep = target("scratch", sheet["id"])
                else:
                    material = self.ok(self.client.post("/api/materials", params={"filename": "单独的课.pdf"}, content=pdf(5)))
                    self.client.put("/api/materials/" + material["id"] + "/bookmarks/" + str(uuid4()),
                                    json={"position": 1, "note": "另一课标注", "concept_id": cid}).raise_for_status()
                    dep = target("material", material["id"])
                self.apply("trash", record, dep)
                self.apply("purge", record)
                self.apply("purge", dep)
                self.assertEqual(self.ok(self.client.get(url))["refs"][0]["missing"], not keep)
                self.add_record(entry, source_id="another")
                concepts = self.ok(self.client.get("/api/learning"))["concepts"]
                current = next(c for c in concepts if c["concept"] == title)
                self.assertEqual(current["id"] == cid, keep)
                if keep:
                    self.assertEqual(current["reflection"], "本人的独立复述")
                self.assertEqual(self.ok(self.client.get(url))["refs"][0]["missing"], not keep)
                result = self.ok(self.client.get("/api/course-notes", params={"kind": "knowledge", "module": "自定义", "topic": title}))
                self.assertEqual(result["total"], int(keep))
