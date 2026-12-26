"""Local PDF clips and vector drawings on synthetic, isolated hosts."""

import base64
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_course_notes import FIELDS
from backend.tests.test_exam_sessions import picture
from backend.tests.test_material_metadata import pdf
from backend.tests.test_note_blocks import block, image_body


ROOT = "/api/artworks"
STROKE = {"tool": "pen", "color": "#a13225", "size": 2.5, "points": [0, 0, 12.5, 50]}
SCENE = {"version": 1, "width": 60, "height": 80, "strokes": [STROKE]}


def encoded(raw):
    return base64.b64encode(raw).decode()


def payload(owner, **changes):
    return {"owner": owner, "base_revision": 0, "scene": SCENE, "preview_base64": encoded(picture()), **changes}


class ArtworkTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "art.db"
        self.client = self.enterContext(TestClient(create_app(self.db, False)))
        material = self.ok(self.client.post("/api/materials", params={"filename": "讲义.pdf"}, content=pdf()))
        self.mid = material["id"]
        self.base = "/api/materials/" + self.mid
        self.note = {"kind": "note", "id": str(uuid4()), "material_id": self.mid}
        self.note_url = self.base + "/notes/" + self.note["id"]
        self.url = ROOT + "/" + str(uuid4())
        self.source = {"material_id": self.mid, "page": 2, "x": .1, "y": 0, "width": .9, "height": .6}

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:200])
        return response.json()

    def test_clip_before_first_save(self):
        body = payload(self.note, source=self.source, original_base64=encoded(picture("JPEG")))
        summary = self.ok(self.client.put(self.url, json=body))
        self.assertEqual(self.ok(self.client.get(self.url)), {**summary, "scene": SCENE})
        self.assertEqual(self.ok(self.client.get("/api/course-notes"))["total"], 0)
        note = {**FIELDS, "base_revision": 0, "refs": [], "blocks": [block("drawing", asset_id=summary["id"])]}
        saved = self.ok(self.client.put(self.note_url, json=note))
        self.assertEqual((saved["summary"], saved["blocks"]), ("", note["blocks"]))

    def capture(self, material=True):
        uid = str(uuid4())
        context = {"kind": "material", "material_id": self.mid, "position": 2} if material else {"kind": "manual"}
        body = {"text": "这张图的比较基准", "day": "2026-12-26", "context": context}
        self.ok(self.client.put("/api/learning/captures/" + uid, json=body))
        return {"kind": "capture", "id": uid}

    def example(self, page=2):
        from backend.tests.test_material_questions import CANDIDATE
        item = self.ok(self.client.post(self.base + "/questions", json={
            "page": page, "candidate": CANDIDATE, "question_id": None,
        }))["item"]
        return {"kind": "example", "id": item["id"]}

    def clip(self, owner, **changes):
        return {**payload(owner, original_base64=encoded(picture("JPEG")), source=self.source), **changes}

    def lifecycle(self, action, *items, apply=True):
        body = {"action": action, "items": [{"kind": i["kind"], "id": i["id"]} for i in items]}
        info = self.ok(self.client.post("/api/trash/preview", json=body))
        req = {**body, "token": info["token"], "confirm_permanent": action == "purge"}
        if not apply:
            return req, info
        self.assertTrue(info["allowed"], info)
        self.assertEqual(self.ok(self.client.post("/api/trash/apply", json=req)), {"count": len(items)})

    def test_editable_host_idempotent_update_preserves_original_and_guards_delete(self):
        for owner in (self.example(), self.capture()):
            url = ROOT + "/" + str(uuid4())
            payload1 = self.clip(owner)
            saved = self.ok(self.client.put(url, json=payload1))
            self.assertEqual(saved, {"id": url.split("/")[-1], "owner": owner, "revision": 1,
                                     "source": self.source, "source_url": "/materials/" + self.mid + "?position=2",
                                     "original_url": url + "/original", "preview_url": url + "/preview"})
            self.assertEqual(self.ok(self.client.put(url, json=payload1)), saved)
            changed = payload(owner, base_revision=1, scene={**SCENE, "strokes": []}, preview_base64=encoded(picture("WEBP")))
            after = self.ok(self.client.put(url, json=changed))
            self.assertEqual(after, {**saved, "revision": 2})
            self.assertEqual(self.ok(self.client.put(url, json=changed)), after)
            self.assertEqual(self.ok(self.client.get(ROOT, params=owner)), {"items": [after]})
            self.assertEqual(self.client.get(url + "/original").content, picture("JPEG"))
            self.assertEqual(self.client.get(url + "/preview").content, picture("WEBP"))
            for invalid in (payload1, {**changed, "base_revision": 2, "source": {**self.source, "x": 0}},
                            {**changed, "base_revision": 2, "original_base64": encoded(picture())},
                            {**changed, "base_revision": 2, "owner": self.capture()}):
                self.assertEqual(self.client.put(url, json=invalid).status_code, 409)
            self.assertEqual(self.client.delete(url).status_code, 422)
            self.assertEqual(self.client.delete(url, params={"base_revision": 1}).status_code, 409)
            self.assertEqual(self.client.delete(url, params={"base_revision": 2}).status_code, 204)
            self.assertEqual(self.client.get(url).status_code, 404)
            self.assertEqual(self.client.put(url, json=payload1).status_code, 409)
            self.assertEqual(self.ok(self.client.get(ROOT, params=owner)), {"items": []})

    def test_note_drawings_are_immutable_scoped_and_survive_history_and_backup(self):
        other = self.ok(self.client.post("/api/materials", params={"filename": "其他.pdf"}, content=pdf(4)))["id"]
        before = self.ok(self.client.get("/api/materials"))
        image = self.ok(self.client.put(self.url, json=self.clip(self.note)))
        draft = {**FIELDS, "base_revision": 0, "refs": [], "blocks": [block("drawing", "示意图", asset_id=image["id"])]}
        self.assertEqual(self.client.put(self.note_url.replace(self.mid, other), json={**draft, "blocks": []}).status_code, 409)
        self.assertEqual(self.client.post(self.note_url.replace(self.mid, other) + "/images", json=image_body(picture())).status_code, 409)
        self.assertEqual(self.client.put(self.base + "/notes/" + str(uuid4()), json=draft).status_code, 409)
        self.assertEqual(self.client.put(self.note_url, json={**draft, "blocks": [block("image", asset_id=image["id"])]}).status_code, 404)
        first = self.ok(self.client.put(self.note_url, json=draft))
        self.assertEqual(self.client.delete(self.url, params={"base_revision": 1}).status_code, 409)
        edited = self.clip(self.note, base_revision=1, scene={**SCENE, "strokes": []})
        self.assertEqual(self.client.put(self.url, json=edited).status_code, 409)
        url2 = ROOT + "/" + str(uuid4())
        new = self.ok(self.client.put(url2, json={**edited, "base_revision": 0}))
        second = self.ok(self.client.put(self.note_url, json={
            **draft, "base_revision": 1, "blocks": [{**draft["blocks"][0], "asset_id": new["id"]}]}))
        self.assertEqual((first["summary"], second["revision"]), (second["summary"], 2))
        self.assertEqual(self.ok(self.client.get("/api/course-notes", params={"q": "示意图"}))["items"], [second])
        self.assertEqual(self.ok(self.client.get("/api/materials")), before)
        backup = self.db.with_name("copy.db")
        with sqlite3.connect(self.db) as original, sqlite3.connect(backup) as clone:
            original.backup(clone)
        import shutil
        from backend import materials
        shutil.copytree(materials.directory(self.db), materials.directory(backup))
        with TestClient(create_app(backup, False)) as restored:
            self.assertEqual(self.ok(restored.get(self.note_url + "/history"))["items"], [second, first])
            self.assertEqual(self.ok(restored.get(self.url))["scene"], SCENE)
            self.assertEqual(self.ok(restored.get(url2))["scene"]["strokes"], [])
            self.assertEqual(restored.get(image["original_url"]).content, picture("JPEG"))
            recovered = self.ok(restored.put(self.note_url, json={**draft, "base_revision": 2}))
            self.assertEqual(recovered["blocks"], first["blocks"])

    def test_owner_and_page_must_match_existing_host(self):
        same = self.example()
        capture = self.capture()
        blank = self.capture(False)
        for owner in (self.note, same, capture):
            for source in ({**self.source, "material_id": "another"},):
                self.assertEqual(self.client.put(self.url, json=self.clip(owner, source=source)).status_code, 409)
            self.assertEqual(self.client.put(self.url, json=payload(owner, source=self.source)).status_code, 422)
        for owner in (self.example(1), blank, {**same, "material_id": "other"}, {**capture, "material_id": "other"}):
            self.assertEqual(self.client.put(self.url, json=self.clip(owner)).status_code, 409)
        for owner in ({"kind": "example", "id": "absent"}, {"kind": "capture", "id": str(uuid4())},
                      {"kind": "review", "id": "absent", "question_id": "q1"}):
            self.assertEqual(self.client.put(self.url, json=payload(owner)).status_code, 404)
            self.assertEqual(self.client.get(ROOT, params=owner).status_code, 404)
        for owner in ({"kind": "note", "id": str(uuid4())}, {**self.note, "id": "bad"},
                      {**same, "question_id": "x"}, {"kind": "review", "id": "x"}, {**self.note, "url": "file:///x"}):
            self.assertEqual(self.client.put(self.url, json=payload(owner)).status_code, 422)
        for change in ({"page": 0}, {"page": 4}, {"page": 1.5}, {"x": -.01}, {"height": 0}, {"x": .2},
                       {"width": True}, {"height": 1, "y": .01}, {"page": True}, {"url": "https://invalid"}):
            self.assertEqual(self.client.put(self.url, json=self.clip(self.note, source={**self.source, **change})).status_code, 422)
        self.assertEqual(self.client.get(ROOT, params={"kind": "review", "id": "test"}).status_code, 422)
        self.assertEqual(self.client.get(ROOT, params=self.note).status_code, 422)
        self.assertEqual(self.client.get(self.url).status_code, 404)

    def test_blank_canvas_and_vector_validation(self):
        from copy import deepcopy
        owner = self.capture(False)
        strokes = [{**STROKE, "tool": t} for t in ("pen", "highlight", "eraser", "line", "arrow", "rect", "ellipse")]
        strokes.append({**STROKE, "tool": "text", "text": "2² ＞ x₁", "points": [60, 80]})
        valid = payload(owner, scene={**SCENE, "strokes": strokes})
        saved = self.ok(self.client.put(self.url, json=valid))
        for k in ("original_url", "source_url", "source"):
            self.assertIsNone(saved[k])
        self.assertEqual(self.client.get(self.url + "/original").status_code, 404)
        self.assertEqual(self.ok(self.client.get(self.url))["scene"], valid["scene"])
        invalid = [
            {"version": True}, {"version": 1.0}, {"version": 2}, {"height": False}, {"width": 0},
            {"width": "60"}, {"width": 4.5}, {"background_url": "https://invalid"},
        ]
        for change in ({"tool": "image"}, {"tool": "svg"}, {"points": [0, 1, 2]}, {"points": [0, 81]},
                       {"points": [True, 0]}, {"points": [-.1, 0]}, {"tool": "ellipse", "points": [1, 1]},
                       {"tool": "text", "points": [0, 0]}, {"color": "red"}, {"color": "#ABC"},
                       {"size": True}, {"size": 0}, {"size": 257}, {"url": "file:///x"}):
            invalid.append({"strokes": [{**STROKE, **change}]})
        for change in invalid:
            with self.subTest(change=change):
                self.assertEqual(self.client.put(self.url, json=payload(owner, scene={**SCENE, **change})).status_code, 422)
        import json
        for special in (float("inf"), float("nan")):
            body = deepcopy(valid)
            body["scene"]["strokes"][0]["points"][0] = special
            self.assertEqual(self.client.put(self.url, headers={"content-type": "application/json"},
                                             content=json.dumps(body)).status_code, 422)
        for over in ({"width": 8193}, {"width": 5000, "height": 3201}, {"strokes": [STROKE]*2001},
                     {"strokes": [{**STROKE, "points": [1, 2] * 100001}]},
                     {"strokes": [{**strokes[-1], "text": "文" * 2001}]},
                     {"strokes": [{**strokes[-1], "text": "文" * 2000}] * 350}):
            self.assertEqual(self.client.put(self.url, json=payload(owner, scene={**SCENE, **over})).status_code, 413)
        self.assertEqual(self.ok(self.client.get(self.url)), {**saved, "scene": valid["scene"]})

    def test_recycle_hide_restore_and_purge_including_pending_note_and_independent_clip(self):
        material = {"kind": "material", "id": self.mid}
        capture = self.capture()
        example = self.example()
        pending = {**self.note, "id": str(uuid4())}
        stale, _ = self.lifecycle("trash", material, apply=False)
        hosts = (example, self.note, pending, capture)
        urls = [ROOT + "/" + str(uuid4()) for _ in hosts]
        for url, owner in zip(urls, hosts):
            self.ok(self.client.put(url, json=self.clip(owner)))
        self.assertEqual(self.client.post("/api/trash/apply", json=stale).status_code, 409)
        self.ok(self.client.put(self.note_url, json={
            **FIELDS, "base_revision": 0, "refs": [], "blocks": [block("drawing", asset_id=urls[1].split("/")[-1])],
        }))
        self.lifecycle("trash", material)
        for url, owner in zip(urls[:3], hosts[:3]):
            for suffix in ("", "/preview", "/original"):
                self.assertEqual(self.client.get(url + suffix).status_code, 404)
            self.assertEqual(self.client.put(url, json=self.clip(owner)).status_code, 404)
        self.assertEqual(self.client.get(ROOT, params=example).status_code, 404)
        self.assertIsNone(self.ok(self.client.get(urls[3]))["source_url"])
        self.assertEqual(self.client.get(urls[3] + "/original").content, picture("JPEG"))
        self.assertEqual(self.client.put(self.url, json=self.clip(capture)).status_code, 404)
        self.lifecycle("restore", material)
        for url in urls:
            self.assertEqual(self.ok(self.client.get(url))["source_url"], "/materials/" + self.mid + "?position=2")
        for owner, url in zip((example, self.note, capture), (urls[0], urls[1], urls[3])):
            self.lifecycle("trash", owner)
            self.assertEqual(self.client.get(url).status_code, 404)
            self.assertEqual(self.client.get(url + "/original").status_code, 404)
            self.assertNotEqual(self.client.delete(url, params={"base_revision": 1}).status_code, 204)
            self.lifecycle("restore", owner)
            self.assertEqual(self.ok(self.client.get(url))["scene"], SCENE)
        self.lifecycle("trash", material, self.note, example)
        self.lifecycle("purge", material, self.note, example)
        for url in urls[:3]:
            self.assertEqual(self.client.get(url).status_code, 404)
        current = self.ok(self.client.get(urls[3]))
        self.assertIsNone(current["source_url"])
        self.assertEqual(current["source"], self.source)
        after = self.ok(self.client.put(urls[3], json=payload(capture, base_revision=1, scene={**SCENE, "strokes": []})))
        self.assertIsNone(after["source_url"])
        self.assertEqual(self.client.get(after["original_url"]).content, picture("JPEG"))
        self.lifecycle("trash", capture)
        self.lifecycle("purge", capture)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM artworks").fetchone()[0], 0)
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_review_requires_actual_submitted_item_and_leaves_grades_unchanged(self):
        from backend import exam_store
        exam_store.initialize(self.db, seed=True)
        task = self.ok(self.client.get("/api/tasks/today"))["task"]["id"]
        task_url = "/api/tasks/" + task
        owner = {"kind": "review", "id": task, "question_id": "q1"}
        self.assertEqual(self.client.put(self.url, json=payload(owner)).status_code, 404)
        attempt = self.ok(self.client.put(task_url + "/submission", json={"answers": {"q1": "b"}}))["attempt_id"]
        owner["id"] = attempt
        self.assertEqual(self.client.put(self.url, json=payload(owner)).status_code, 404)
        url = "/api/attempts/" + attempt
        self.ok(self.client.post(url + "/review"))
        before = self.ok(self.client.get(url))
        self.assertEqual(self.client.put(self.url, json=payload({**owner, "question_id": "wrong"})).status_code, 404)
        self.assertEqual(self.client.put(self.url, json=self.clip(owner)).status_code, 409)
        saved = self.ok(self.client.put(self.url, json=payload(owner)))
        self.assertEqual(self.ok(self.client.get(ROOT, params=owner))["items"], [saved])
        self.assertEqual(self.ok(self.client.get(ROOT, params={**owner, "question_id": "q2"}))["items"], [])
        self.assertEqual(self.ok(self.client.get(url)), before)
        self.assertNotIn(saved["id"], self.client.get(task_url).text)
        self.assertEqual(self.client.delete(self.url, params={"base_revision": 1}).status_code, 204)
        self.assertEqual(self.ok(self.client.get(url)), before)

    def test_media_request_limits_original_types_and_local_only(self):
        import io
        from PIL import Image
        owner = self.capture(False)
        body = payload(owner)
        for raw in (b"<svg/>", b"<html></html>", b"data:image/png", picture("GIF"), picture()[:30]):
            for key in ("preview_base64", "original_base64"):
                self.assertEqual(self.client.put(self.url, json={**body, key: encoded(raw)}).status_code, 422)
        for key in ("original_base64", "preview_base64"):
            self.assertEqual(self.client.put(self.url, json={**body, key: "https://invalid"}).status_code, 422)
            self.assertEqual(self.client.put(self.url, json={**body, key: "A" * (20 * 1024**2 + 4)}).status_code, 413)
        header = {"content-type": "application/json"}
        self.assertEqual(self.client.put(self.url, headers=header, content=iter([b" " * 1024**2] * 45)).status_code, 413)
        out = io.BytesIO()
        Image.new("RGB", (800, 600)).save(out, "PNG", compress_level=0)
        raw = out.getvalue()
        self.assertGreater(len(raw), 1024**2)
        summary = self.ok(self.client.put(self.url, json=payload(
            owner, preview_base64=encoded(raw), original_base64=encoded(picture("WEBP")))))
        for k, expected, mime in (("preview_url", raw, "image/png"), ("original_url", picture("WEBP"), "image/webp")):
            response = self.client.get(summary[k])
            self.assertEqual(response.content, expected)
            self.assertEqual(response.headers["content-type"], mime)
            self.assertIn("no-store", response.headers["cache-control"])
            self.assertEqual(response.headers["cross-origin-resource-policy"], "same-origin")
            self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        for headers in ({"Origin": "https://example.invalid"}, {"Host": "external.invalid"}, {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual(self.client.put(self.url, json=body, headers=headers).status_code, 403)
            self.assertEqual(self.client.get(ROOT, params=owner, headers=headers).status_code, 403)
            self.assertEqual(self.client.get(self.url + "/preview", headers=headers).status_code, 403)
        with TestClient(create_app(self.db, False), client=("192.168.1.4", 5324)) as remote:
            self.assertEqual(remote.get(self.url).status_code, 403)
            self.assertEqual(remote.get(summary["original_url"]).status_code, 403)
            self.assertEqual(remote.delete(self.url, params={"base_revision": 1}).status_code, 403)

    def test_races_retry_immutable_source_and_deletion_during_decode(self):
        from concurrent.futures import ThreadPoolExecutor
        from unittest.mock import patch
        from backend import artworks
        owner = self.example()
        body = self.clip(owner)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.ok(self.client.put(self.url, json=body)), range(4)))
            self.assertEqual(len({r["revision"] for r in results}), 1)
            def change(i):
                return self.client.put(self.url, json=payload(owner, base_revision=1, scene={**SCENE, "height": 81+i}))
            edits = list(pool.map(change, range(4)))
            self.assertEqual(sorted(r.status_code for r in edits), [200, 409, 409, 409])
        stale, _ = self.lifecycle("trash", owner, apply=False)
        self.ok(self.client.put(self.url, json=payload(owner, base_revision=2)))
        self.assertEqual(self.client.post("/api/trash/apply", json=stale).status_code, 409)
        pixels = artworks._pixels
        def change_during_save(data):
            self.lifecycle("trash", owner)
            self.lifecycle("restore", owner)
            return pixels(data)
        with patch("backend.artworks._pixels", side_effect=change_during_save):
            response = self.client.put(self.url, json=payload(owner, base_revision=3, scene={**SCENE, "height": 77}))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.ok(self.client.get(self.url))["revision"], 3)

    def test_initial_retry_cannot_drop_source_or_original(self):
        from backend import artworks, exam_store
        owner = self.example()
        other = self.example(page=1)
        body = self.clip(owner)
        initial = self.ok(self.client.put(self.url, json=body))
        for omitted in ("source", "original_base64"):
            reduced = {k: v for k, v in body.items() if k != omitted}
            self.assertEqual(self.client.put(self.url, json=reduced).status_code, 409)
        self.assertEqual(self.ok(self.client.put(self.url, json=payload(owner, base_revision=1))), initial)
        with exam_store._transaction(self.db) as db:
            self.assertEqual(artworks.example_original(db, owner["id"], initial["id"]), (picture("JPEG"), "image/jpeg"))
            with self.assertRaises(exam_store.StoreError):
                artworks.example_original(db, other["id"], initial["id"])
        self.lifecycle("trash", owner)
        with exam_store._transaction(self.db) as db, self.assertRaises(exam_store.StoreError):
            artworks.example_original(db, owner["id"], initial["id"])

    def test_prepared_asset_cannot_be_used_as_wrong_block_kind_or_by_another_note(self):
        owner = self.example()
        nonnote = self.ok(self.client.put(self.url, json=self.clip(owner)))
        other_url = ROOT + "/" + str(uuid4())
        other = {**self.note, "id": str(uuid4())}
        art = self.ok(self.client.put(other_url, json=payload(other)))
        image = self.ok(self.client.post(self.note_url + "/images", json=image_body(picture())))
        for item, code in ((nonnote, 409), (art, 409), (image, 404)):
            body = {**FIELDS, "refs": [], "base_revision": 0, "blocks": [block("drawing", asset_id=item["id"])]}
            self.assertEqual(self.client.put(self.note_url, json=body).status_code, code)
        self.assertEqual(self.ok(self.client.get("/api/course-notes"))["items"], [])

    def test_upgrade_028_reopens_existing_image_and_note_versions(self):
        from backend.bank_store import _fingerprint, _json
        import hashlib
        legacy = self.db.with_name("legacy.db")
        scripts = Path(__file__).resolve().parents[1] / "migrations"
        raw = picture()
        digest = hashlib.sha256(raw).hexdigest()
        img_id = str(uuid4())
        fields = {**FIELDS, "position": 1.0, "summary": "老图", "blocks": [block("image", "老图", asset_id=img_id)]}
        stamp = "2026-12-23T12:34:00Z"
        with sqlite3.connect(legacy) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 29):
                db.executescript(next(scripts.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,updated_at,
                                      revision,transcript_status,metadata_revision)
                VALUES (?,'test','旧标题','资料分析','课程.pdf','application/pdf','pdf',100,1,?,1,'ready',2)
            """, (self.mid, stamp))
            db.execute("INSERT INTO material_transcripts VALUES (?,1,'original',NULL,?,1)", (self.mid, stamp))
            db.execute("INSERT INTO course_note_images VALUES (?,?,?,?,'image/png',?,60,80,?)",
                       (img_id, self.mid, self.note["id"], digest, len(raw), raw))
            db.execute("INSERT INTO course_note_uploads VALUES (?,?)", (img_id, img_id))
            db.execute("INSERT INTO course_note_versions VALUES (?,1,?,'旧标题',?,?,?,?)",
                       (self.note["id"], self.mid, _json(fields), _fingerprint([fields, []]), stamp, stamp))
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name<>'schema_migrations'")]
            before = {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables}
        with TestClient(create_app(legacy, False)) as upgraded:
            with sqlite3.connect(legacy) as db:
                self.assertEqual(before, {t: db.execute(f'SELECT * FROM "{t}"').fetchall() for t in tables})
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            old = self.ok(upgraded.get(self.note_url))
            asset = self.ok(upgraded.put(self.url, json=payload(self.note)))
            more = [*fields["blocks"], block("drawing", asset_id=asset["id"])]
            newer = self.ok(upgraded.put(self.note_url, json={**fields, "blocks": more, "refs": [], "base_revision": 1}))
        with TestClient(create_app(legacy, False)) as reopened:
            self.assertEqual(self.ok(reopened.get(self.note_url + "/history"))["items"], [newer, old])
            self.assertEqual(reopened.get(self.note_url + "/images/" + img_id).content, raw)
            self.assertEqual(reopened.get(asset["preview_url"]).content, raw)
