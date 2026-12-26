"""Course note bodies and original images in isolated databases."""

import base64
import io
import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend.bank_store import _fingerprint, _json
from backend.main import create_app
from backend.tests.test_course_notes import FIELDS, MATERIALS, NOTES, ref
from backend.tests.test_exam_sessions import picture
from backend.tests.test_material_metadata import pdf
from backend.tests.test_scratch import upload_input


def block(kind, text="", **extra):
    return {"id": str(uuid4()), "kind": kind, "text": text, "asset_id": None, "ref": None, **extra}


def image_body(data, request_id=None):
    return {"id": request_id or str(uuid4()), "data_base64": base64.b64encode(data).decode()}


class NoteBlockTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "notes.db"
        self.client = self.enterContext(TestClient(create_app(self.path, False)))
        self.base = self.upload_material("讲义.pdf", pdf())
        self.url = self.base + "/notes/" + str(uuid4())

    def upload_material(self, name, data):
        result = self.client.post(MATERIALS, params={"filename": name, "module": "资料分析"}, content=data)
        return MATERIALS + "/" + self.ok(result)["id"]

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:240])
        return response.json()

    def save(self, base=0, url=None, **changes):
        return self.client.put(url or self.url, json={**FIELDS, "base_revision": base, "refs": [], **changes})

    def upload(self, data, url=None, request_id=None):
        return self.client.post((url or self.url) + "/images", json=image_body(data, request_id))

    def test_mixed_body_roundtrip_and_summary(self):
        blocks = [block("plain", "  2² x₁ "), block("markdown", "**比较**\n"), block("formula", r"\frac{x}{y}"),
                  block("table", "| 甲 | 乙 |\n|---|---|\n|1|2|"), block("flow", "甲 --> 乙")]
        saved = self.ok(self.save(blocks=blocks))
        self.assertEqual(saved["summary"], "\n\n".join(b["text"] for b in blocks))
        self.assertEqual(saved["blocks"], blocks)
        self.assertEqual(self.ok(self.client.get(self.url)), saved)

    def test_image_before_first_save_and_after_removal(self):
        raw = picture()
        image = self.ok(self.upload(raw))
        self.assertEqual(self.ok(self.client.get(NOTES))["total"], 0)
        blocks = [block("image", asset_id=image["id"])]
        first = self.ok(self.save(blocks=blocks, summary=""))
        self.assertEqual(first["summary"], "")
        self.ok(self.save(1, blocks=[]))
        self.assertEqual(self.ok(self.client.get(self.url + "/history"))["items"][1], first)
        self.assertEqual(self.client.get(image["url"]).content, raw)

    def test_identical_summary_different_blocks_and_legacy_recovery(self):
        plain = self.ok(self.save(summary="甲\n\n乙"))
        self.assertEqual(plain["blocks"], [])
        mixed = [block("plain", "甲"), block("markdown", "乙")]
        second = self.ok(self.save(1, blocks=mixed))
        self.assertEqual((second["summary"], second["revision"]), (plain["summary"], 2))
        self.assertEqual(self.ok(self.save(1, blocks=mixed, summary="忽略前端猜测")), second)
        for version in (1, 2):
            self.assertEqual(self.save(version, summary=plain["summary"]).status_code, 409)
        changed = [mixed[0], {**mixed[1], "kind": "formula"}]
        third = self.ok(self.save(2, blocks=changed))
        self.assertEqual((third["summary"], third["revision"]), (plain["summary"], 3))
        self.assertEqual(self.save(1, blocks=mixed).status_code, 409)
        fourth = self.ok(self.save(3, blocks=[], summary=plain["summary"]))
        self.assertEqual(fourth["blocks"], [])
        self.assertEqual(self.ok(self.save(3, summary=plain["summary"])), fourth)
        fifth = self.ok(self.save(4, blocks=mixed))
        self.assertEqual(self.ok(self.client.get(self.url + "/history"))["items"],
                         [fifth, fourth, third, second, plain])

    def test_block_constraints_and_fake_summary(self):
        plain, uid = block("plain", "甲"), str(uuid4())
        bad = [
            [plain, {**plain, "text": "重复"}], [{**plain, "id": "x"}], [block("html", "甲")],
            [block("image", "甲")], [block("image", "甲", asset_id="https://invalid/image.png")],
            [block("plain", "甲", asset_id=uid)], [block("markdown", "甲", url="file:///private/x")],
            [block("plain", "甲", ref=ref("scratch", uid))], [block("reference", "甲")],
            [block("reference", ref=ref("scratch", uid))], [block("plain", " \n ")],
            [block("table", 123)], [block("image", "说明", asset_id=uid, ref=ref("scratch", uid))],
            [{"kind": "plain", "id": uid, "text": "甲"}], None,
        ]
        for blocks in bad:
            with self.subTest(blocks=blocks):
                self.assertEqual(self.save(blocks=blocks).status_code, 422)
        raw = json.dumps({**FIELDS, "base_revision": 0, "blocks": [block("plain", "\ud800")], "refs": []})
        self.assertEqual(self.client.put(self.url, content=raw, headers={"content-type": "application/json"}).status_code, 422)
        self.assertEqual(self.save(blocks=[block("image", asset_id=uid)]).status_code, 404)
        self.assertEqual(self.ok(self.client.get(NOTES))["total"], 0)

    def test_search_matches_authored_text_not_ids_or_stale_summary(self):
        blocks = [block("formula", "2² ＋ X₁"), block("markdown", ""), block("plain", "  "),
                  block("image", "示意图说明", asset_id=self.ok(self.upload(picture()))["id"])]
        first = self.ok(self.save(blocks=blocks, summary="虚构摘要"))
        self.assertEqual(first["summary"], "2² ＋ X₁\n\n  \n\n示意图说明")
        for q in ("2²", "x₁", "２²＋", "示意图"):
            self.assertEqual(self.ok(self.client.get(NOTES, params={"q": q}))["items"], [first])
        for q in ("22", "x1", "虚构摘要", blocks[0]["id"], blocks[-1]["asset_id"], "formula"):
            self.assertEqual(self.ok(self.client.get(NOTES, params={"q": q}))["total"], 0)
        self.ok(self.save(1, blocks=[]))
        self.assertEqual(self.ok(self.client.get(NOTES, params={"q": "示意图"}))["total"], 0)

    def test_multi_picture_retries_and_different_images_same_caption(self):
        before = self.ok(self.client.get(MATERIALS))
        images = []
        for fmt in ("PNG", "JPEG", "WEBP"):
            raw, uid = picture(fmt), str(uuid4())
            image = self.ok(self.upload(raw, request_id=uid))
            self.assertEqual(image, {"id": uid, "url": self.url + "/images/" + uid, "existing": False,
                                     "size": len(raw), "width": 60, "height": 80, "mime": "image/" + fmt.lower()})
            alias = str(uuid4())
            for rid in (uid, alias, alias):
                self.assertEqual(self.ok(self.upload(raw, request_id=rid)), {**image, "existing": True})
                changed = picture("JPEG" if fmt == "PNG" else "PNG")
                self.assertEqual(self.upload(changed, request_id=rid).status_code, 409)
            self.assertEqual(self.client.get(self.url + "/images/" + alias).status_code, 404)
            response = self.client.get(image["url"])
            self.assertEqual(response.content, raw)
            self.assertEqual(response.headers["content-type"], image["mime"])
            self.assertIn("no-store", response.headers["cache-control"])
            self.assertEqual(response.headers["cross-origin-resource-policy"], "same-origin")
            self.assertEqual(response.headers["x-content-type-options"], "nosniff")
            images.append(block("image", asset_id=uid))
        one = self.ok(self.save(blocks=images))
        self.assertEqual(self.save(1, summary="").status_code, 409)
        two = self.ok(self.save(1, blocks=images[::-1]))
        self.assertEqual((one["summary"], two["summary"], two["revision"]), ("", "", 2))
        three = self.ok(self.save(2, blocks=[images[0], {**images[0], "id": str(uuid4())}]))
        self.assertEqual(three["revision"], 3)
        self.assertEqual(self.ok(self.client.get(MATERIALS)), before)
        self.assertEqual(self.ok(self.client.get("/api/scratch"))["total"], 0)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM course_note_images").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT count(*) FROM course_note_uploads").fetchone()[0], 6)

    def test_uncommitted_image_reserves_note_and_wrong_owner_cannot_read_or_attach(self):
        raw = picture()
        image = self.ok(self.upload(raw))
        blocks = [block("image", asset_id=image["id"])]
        other = self.upload_material("另一门.pdf", pdf(4))
        stolen = self.url.replace(self.base, other)
        sibling = self.base + "/notes/" + str(uuid4())
        another = other + "/notes/" + str(uuid4())
        self.assertEqual(self.save(url=stolen).status_code, 409)
        self.assertEqual(self.upload(raw, stolen).status_code, 409)
        for url in (stolen, sibling, another):
            self.assertEqual(self.client.get(url + "/images/" + image["id"]).status_code, 404)
            self.assertEqual(self.upload(raw, url, image["id"]).status_code, 409)
            self.assertEqual(self.save(url=url, blocks=blocks).status_code, 409)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual(self.ok(self.client.get(NOTES))["total"], 0)
        self.ok(self.save(blocks=blocks))
        self.ok(self.save(url=sibling))
        self.assertEqual(self.upload(raw, sibling.replace(self.base, other)).status_code, 409)
        distinct = self.ok(self.upload(raw, sibling))
        self.assertFalse(distinct["existing"])
        self.assertNotEqual(distinct["id"], image["id"])
        self.assertEqual(self.upload(raw, another.replace(other, MATERIALS + "/unknown")).status_code, 404)

    def test_references_need_top_level_source_and_keep_deleted_sheet_missing(self):
        raw = picture("JPEG")
        sheet = self.ok(self.client.post("/api/scratch", json=upload_input(raw)))["item"]
        key = ref("scratch", sheet["id"])
        topic = ref("knowledge", module="资料分析", topic="增长量")
        blocks = [block("reference", ref=item) for item in (key, topic, key)]
        first = self.ok(self.save(blocks=blocks, refs=[key, topic, key]))
        self.assertEqual((first["summary"], first["blocks"], len(first["refs"])), ("", blocks, 2))
        self.assertEqual(self.client.get("/api/scratch/" + key["id"] + "/image").content, raw)
        for params in ({"kind": "scratch", "ref_id": key["id"]},
                       {"kind": "knowledge", "module": topic["module"], "topic": topic["topic"]}):
            self.assertEqual(self.ok(self.client.get(NOTES, params=params))["items"], [first])
        for refs in ([topic], [key], [key, {**topic, "topic": "增长率的比较基准"}]):
            self.assertEqual(self.save(1, blocks=blocks, refs=refs).status_code, 422)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM course_note_images").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM learning_records").fetchone()[0], 0)
            db.execute("DELETE FROM scratch_uploads WHERE sheet_id=?", (key["id"],))
            db.execute("DELETE FROM scratch_sheets WHERE id=?", (key["id"],))
        self.ok(self.client.post("/api/scratch", json=upload_input(picture(), id=key["id"], topic="另一张纸")))
        missing = self.ok(self.client.get(self.url))
        self.assertTrue(missing["refs"][0]["missing"])
        self.assertEqual(missing["refs"][0]["url"], "")
        self.assertEqual(missing["refs"][0]["label"], first["refs"][0]["label"])
        self.ok(self.save(1, blocks=[]))
        restored = self.ok(self.save(2, blocks=blocks, refs=[key, topic]))
        self.assertEqual(restored["refs"], missing["refs"])
        self.assertEqual(restored["blocks"], blocks)
        self.assertEqual(self.ok(self.client.get(self.url + "/history"))["items"][-1], missing)
        self.assertEqual(self.ok(self.client.get(NOTES, params={"kind": "scratch", "ref_id": key["id"]}))["total"], 0)

    def test_parallel_upload_and_same_summary_concurrent_edits(self):
        raw = picture()
        ids = [str(uuid4()) for _ in range(4)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            images = list(pool.map(lambda uid: self.ok(self.upload(raw, request_id=uid)), ids))
            self.assertEqual(len({image["id"] for image in images}), 1)
            self.assertEqual(sum(not image["existing"] for image in images), 1)
            for uid in ids:
                self.assertEqual(self.upload(picture("JPEG"), request_id=uid).status_code, 409)
            asset = images[0]["id"]
            blocks = [block("image", "图", asset_id=asset) for _ in ids]
            first = self.ok(self.save(blocks=blocks))
            result = list(pool.map(lambda b: self.save(1, blocks=[b]), blocks))
            self.assertEqual(sorted(r.status_code for r in result), [200, 409, 409, 409])
        winner = next(r.json() for r in result if r.status_code == 200)
        self.assertEqual(self.ok(self.save(1, blocks=winner["blocks"])), winner)
        self.assertEqual(self.ok(self.client.get(self.url + "/history"))["items"], [winner, first])

    def test_first_upload_racing_another_courses_first_save(self):
        other = self.upload_material("其他.pdf", pdf(4))
        competing = self.url.replace(self.base, other)
        with ThreadPoolExecutor(max_workers=2) as pool:
            image = pool.submit(self.upload, picture())
            note = pool.submit(self.save, url=competing)
        self.assertEqual(sorted([image.result().status_code, note.result().status_code]), [200, 409])
        self.assertEqual(self.client.get(competing).status_code, 200 if note.result().is_success else 404)

    def test_local_only_and_image_validation(self):
        raw = picture()
        url = self.url + "/images"
        item = self.ok(self.upload(raw))
        for headers in ({"Origin": "https://example.invalid"}, {"Host": "untrusted.invalid"},
                        {"Sec-Fetch-Site": "cross-site"}, {"Origin": "null"}):
            self.assertEqual(self.client.get(item["url"], headers=headers).status_code, 403)
            self.assertEqual(self.client.post(url, headers=headers, json=image_body(raw)).status_code, 403)
        with TestClient(create_app(self.path, False), client=("192.168.1.10", 9000)) as remote:
            self.assertEqual(remote.get(item["url"]).status_code, 403)
            self.assertEqual(remote.post(url, json=image_body(raw)).status_code, 403)
        for invalid in ({"data_base64": "?"}, {"data_base64": "data:image/png;base64,AA=="},
                        {"id": "invalid"}, {"mime": "image/png"}, {"path": "/tmp/forged.png"}):
            self.assertEqual(self.client.post(url, json={**image_body(raw), **invalid}).status_code, 422)
        animated = io.BytesIO()
        Image.new("RGB", (3, 3)).save(animated, "PNG", save_all=True, append_images=[Image.new("RGB", (3, 3), "red")])
        for invalid in (raw[:30], picture("JPEG")[:-25], picture("GIF"), animated.getvalue(), b"<svg/>"):
            self.assertEqual(self.upload(invalid).status_code, 422)
        wide = io.BytesIO()
        Image.new("RGB", (12001, 1)).save(wide, "PNG")
        self.assertEqual(self.upload(wide.getvalue()).status_code, 413)

    def test_limit_accepts_over_one_mib_and_rejects_oversized_uploads(self):
        out = io.BytesIO()
        Image.new("RGB", (800, 600)).save(out, "PNG", compress_level=0)
        raw = out.getvalue()
        self.assertGreater(len(raw), 1024**2)
        item = self.ok(self.upload(raw))
        self.assertEqual(self.client.get(item["url"]).content, raw)
        self.assertEqual(self.upload(bytes(15 * 1024**2 + 1)).status_code, 413)
        response = self.client.post(self.url + "/images", headers={"content-type": "application/json"},
                                    content=iter([b" " * 1024**2] * 22))
        self.assertEqual(response.status_code, 413)
        self.assertEqual(self.ok(self.client.get(NOTES))["total"], 0)

    def test_upgrade_026_preserves_legacy_snapshots_and_backup_reopens_images(self):
        legacy = self.path.with_name("old.db")
        backup = self.path.with_name("backup.db")
        note, mark = str(uuid4()), str(uuid4())
        bookmark = ref("bookmark", mark)
        snapshot = {**bookmark, "label": "第 1 页", "excerpt": "最初的想法", "position": 1,
                    "url": "/materials/old?position=1", "missing": False}
        fields = {**FIELDS, "summary": "  **原样** a/b、x₁，2²\n$1$  ", "position": 1.0}
        fingerprint = _fingerprint([fields, [("bookmark", mark, "", "")]])
        stamp = "2026-12-23T12:34:00Z"
        scripts = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(legacy) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 27):
                db.executescript(next(scripts.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,updated_at,
                                      revision,transcript_status,metadata_revision)
                VALUES ('old','test','新标题','资料分析','课程.pdf','application/pdf','pdf',100,1,?,1,'ready',2)
            """, (stamp,))
            db.execute("INSERT INTO material_transcripts VALUES ('old',1,'original',NULL,?,1)", (stamp,))
            db.execute("INSERT INTO material_bookmarks VALUES (?,'old',1,'现在的想法',NULL)", (mark,))
            db.execute("INSERT INTO course_note_versions VALUES (?,1,'old','旧标题',?,?,?,?)",
                       (note, _json(fields), fingerprint, stamp, stamp))
            db.execute("INSERT INTO course_note_refs VALUES (?,1,0,'bookmark',?,'','','',?,0)",
                       (note, mark, _json(snapshot)))
            original = db.execute("SELECT * FROM course_note_versions").fetchone()
        url = MATERIALS + "/old/notes/" + note
        body = {**fields, "base_revision": 0, "refs": [bookmark]}
        raw = picture()
        with TestClient(create_app(legacy, False)) as upgraded:
            older = self.ok(upgraded.get(url + "/history"))["items"][0]
            self.assertEqual((older["blocks"], older["refs"], older["material_title"]), ([], [snapshot], "旧标题"))
            now = self.ok(upgraded.get(url))
            self.assertEqual((now["summary"], now["refs"][0]["excerpt"]), (fields["summary"], "现在的想法"))
            for same in (body, {**body, "blocks": []}):
                self.assertEqual(self.ok(upgraded.put(url, json=same)), now)
            image = self.ok(upgraded.post(url + "/images", json=image_body(raw)))
            mixed = [block("image", asset_id=image["id"]), block("plain", fields["summary"]),
                     block("reference", ref=bookmark)]
            second = self.ok(upgraded.put(url, json={**body, "base_revision": 1, "blocks": mixed}))
            third = self.ok(upgraded.put(url, json={**body, "base_revision": 2, "blocks": []}))
            with sqlite3.connect(legacy) as db, sqlite3.connect(backup) as copy:
                self.assertEqual(db.execute("SELECT version FROM schema_migrations WHERE version=27").fetchone()[0], 27)
                self.assertEqual(db.execute("SELECT * FROM course_note_versions WHERE revision=1").fetchone(), original)
                db.backup(copy)
        with TestClient(create_app(backup, False)) as restored:
            self.assertEqual(self.ok(restored.get(url + "/history"))["items"], [third, second, older])
            self.assertEqual(restored.get(image["url"]).content, raw)
            restored_note = self.ok(restored.put(url, json={**body, "base_revision": 3, "blocks": second["blocks"]}))
            self.assertEqual((restored_note["revision"], restored_note["blocks"]), (4, mixed))
            with sqlite3.connect(backup) as db:
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
                for table in ("attempts", "learning_records", "study_entries", "plan_items", "extraction_calls"):
                    self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0, table)
