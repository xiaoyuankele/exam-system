"""Import and edit exercises use only generated files and isolated SQLite databases."""

import io
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient
from pypdf import PdfWriter

from backend import materials
from backend.main import create_app
from backend.tests.test_materials import ROOT, wav


def pdf(pages=3):
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=640, height=720)
    data = io.BytesIO()
    writer.write(data)
    return data.getvalue()


class MaterialMetadataTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.db, seed_demo=False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()

    def upload(self, data, filename="讲义.pdf", **params):
        return self.ok(self.client.post(ROOT, content=data, params={"filename": filename, **params}))

    def library(self):
        return self.ok(self.client.get(ROOT))["materials"]

    def test_mixed_import_and_retry_preserve_original(self):
        data = pdf()
        original = self.upload(data, title="基础课", module="资料分析")
        self.assertEqual(original["import_status"], "created")
        self.assertEqual(original["metadata_revision"], 0)
        url = ROOT + "/" + original["id"]
        self.client.put(url + "/position", json={"position": 2}).raise_for_status()
        saved = self.ok(self.client.patch(url, json={"base_revision": 0, "title": "个人标题", "course": "提高班"}))
        other = self.upload(pdf(1))
        duplicate = self.upload(data, "改名.pdf", module="数量关系", title="错误信息")
        self.assertEqual(duplicate, {**saved, "import_status": "existing"})
        self.assertEqual(other["import_status"], "created")
        self.assertNotEqual(original["id"], other["id"])
        failed = self.client.post(ROOT, params={"filename": "坏文件.pdf"}, content=b"%PDF-broken")
        self.assertEqual(failed.status_code, 422)
        self.assertEqual(len(self.library()), 2)
        self.assertEqual(self.upload(pdf(2), "坏文件.pdf")["import_status"], "created")
        self.assertEqual(len(self.library()), 3)
        self.assertEqual(self.client.get(original["url"]).content, data)

    def test_patch_fields_and_batch_return_only_requested_materials(self):
        one, two, three = [self.upload(pdf(i)) for i in range(1, 4)]
        url = ROOT + "/" + one["id"]
        edit = {"base_revision": 0, "title": "  课名  ", "module": "   ", "course": " 基础班",
                "teacher": "王老师 ", "chapter": "第 1 节", "tags": [" 比重 ", "", "比重", " 高频", "　"]}
        saved = self.ok(self.client.patch(url, json=edit))
        self.assertEqual((saved["title"], saved["module"], saved["course"]), ("课名", "未分类", "基础班"))
        self.assertEqual((saved["teacher"], saved["chapter"], saved["tags"]), ("王老师", "第 1 节", ["比重", "高频"]))
        self.assertEqual(saved["metadata_revision"], 1)
        self.assertEqual(saved["updated_at"], one["updated_at"])
        self.assertNotIn("import_status", saved)
        self.assertEqual(self.ok(self.client.patch(url, json=edit)), saved)
        self.assertEqual(self.library()[-1], saved)
        batch = {"module": " 数量关系 ", "items": [{"id": two["id"], "base_revision": 0},
                                                  {"id": one["id"], "base_revision": 1}]}
        rows = self.ok(self.client.patch(ROOT, json=batch))["materials"]
        self.assertEqual([r["id"] for r in rows], [two["id"], one["id"]])
        self.assertEqual([r["metadata_revision"] for r in rows], [1, 2])
        self.assertTrue(all(r["module"] == "数量关系" for r in rows))
        self.assertEqual(self.ok(self.client.patch(ROOT, json=batch))["materials"], rows)
        self.assertEqual(self.library()[0]["id"], three["id"])
        cleared = self.ok(self.client.patch(url, json={"base_revision": 2, "course": "", "teacher": " ",
                                                      "chapter": "", "tags": []}))
        self.assertEqual((cleared["course"], cleared["teacher"], cleared["chapter"], cleared["tags"]), ("", "", "", []))
        self.assertEqual((cleared["title"], cleared["module"]), ("课名", "数量关系"))

    def test_bookmarks_and_search_update_but_historical_learning_and_captures_do_not(self):
        data = pdf(4)
        item = self.upload(data, filename="私人路径隐藏.pdf", title="旧版标题", module="资料分析")
        url = ROOT + "/" + item["id"]
        self.client.put(url + "/position", json={"position": 3}).raise_for_status()
        source = {"kind": "material", "material_id": item["id"], "position": 2}
        captures = "/api/learning/captures"
        body = {"day": "2026-10-03", "text": "为什么先找分母？", "context": source}
        capture_url = captures + "/" + str(uuid4())
        old = self.ok(self.client.put(capture_url, json=body))
        archived, = self.ok(self.client.post(captures + "/resolve", json={"items": [{
            "id": old["id"], "version": old["version"], "action": "file", "entries": [{
                "module": "资料分析", "concept": "比重", "kind": "question", "content": body["text"],
            }],
        }]}))["items"]
        cid, = archived["concept_ids"]
        bookmark_id = str(uuid4())
        mark = {"position": 2, "concept_id": cid, "note": "再看这页"}
        self.client.put(url + "/bookmarks/" + bookmark_id, json=mark).raise_for_status()
        concept, = self.ok(self.client.get("/api/learning"))["concepts"]
        stamp = self.library()[0]["updated_at"]
        edit = {"base_revision": 0, "title": "新显示标题", "module": "数量关系", "course": "精讲提升班",
                "teacher": "林老师", "chapter": "章节九", "tags": ["重点讲义", "AI%_专题"]}
        saved = self.ok(self.client.patch(url, json=edit))
        self.assertEqual((saved["updated_at"], saved["position"], saved["filename"]), (stamp, 3, item["filename"]))
        self.assertEqual(self.library(), [saved])
        with TestClient(create_app(self.db, False)) as other:
            def search(term):
                return self.ok(other.post("/api/search", json={"scope": "material", "query": term}))["groups"]

            for query in ("新显示标题", "数量关系", "精讲提升班", "林老师", "章节九", "重点讲义", "ai%_专题"):
                with self.subTest(query=query):
                    group, = search(query)
                    hit, = group["results"]
                    self.assertEqual((hit["title"], hit["url"]), ("新显示标题", f"/materials/{item['id']}?position=3"))
                    self.assertIn(query.casefold(), hit["snippet"].casefold())
            self.assertEqual(search("旧版标题"), [])
            self.assertEqual(search("私人路径隐藏"), [])
            self.assertEqual(search("再看这页")[0]["results"][0]["url"], f"/materials/{item['id']}?position=2")
            self.assertEqual(self.ok(other.get(capture_url)), archived)
            self.assertEqual(self.ok(other.put(capture_url, json=body)), archived)
            after, = self.ok(other.get("/api/learning"))["concepts"]
            self.assertEqual((after["id"], after["module"], after["records"]),
                             (cid, "资料分析", concept["records"]))
            linked, = after["material_bookmarks"]
            self.assertEqual((linked["title"], linked["material_id"], linked["position"]), ("新显示标题", item["id"], 2))
            current = self.ok(other.put(captures + "/" + str(uuid4()), json=body))
            self.assertEqual((current["context"]["title"], current["context"]["module"]), ("新显示标题", "数量关系"))
            detail = self.ok(other.get(url))
            self.assertEqual(detail["bookmarks"], [{**mark, "id": bookmark_id}])
            self.assertEqual(detail["material"]["tags"], edit["tags"])
            self.assertEqual(detail["material"]["position"], 3)
            self.assertEqual(other.get(saved["url"]).content, data)

    def test_atomic_batch_conflicts_keep_all_rows_and_allow_already_applied_retries(self):
        one, two, three = [self.upload(pdf(i)) for i in range(1, 4)]
        batch = {"items": [{"id": r["id"], "base_revision": 0} for r in [one, two, three]], "module": "资料分析"}
        self.ok(self.client.patch(ROOT + "/" + two["id"], json={"base_revision": 0, "title": "另一窗口"}))
        self.ok(self.client.patch(ROOT + "/" + three["id"], json={"base_revision": 0, "module": "资料分析"}))
        before = self.library()
        response = self.client.patch(ROOT, json=batch)
        self.assertEqual((response.status_code, response.json()["code"]), (409, "stale_metadata"))
        self.assertEqual(self.library(), before)
        batch["items"][1]["base_revision"] = 1
        missing = {"id": "不存在", "base_revision": 0}
        response = self.client.patch(ROOT, json={**batch, "items": [*batch["items"], missing]})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.library(), before)
        changed = self.ok(self.client.patch(ROOT, json=batch))["materials"]
        self.assertEqual([r["metadata_revision"] for r in changed], [1, 2, 1])
        self.assertEqual(changed[1]["title"], "另一窗口")
        self.assertEqual(self.ok(self.client.patch(ROOT, json=batch))["materials"], changed)
        self.assertEqual([r["updated_at"] for r in before], [r["updated_at"] for r in self.library()])

    def test_two_windows_and_transcript_and_reading_revisions_are_independent(self):
        item = self.upload(wav(), "音频.wav")
        url = ROOT + "/" + item["id"]
        self.client.put(url + "/position", json={"position": 1.5}).raise_for_status()
        first = self.ok(self.client.put(url + "/transcript", json={"text": "第一稿", "base_revision": 0}))
        self.assertEqual((first["metadata_revision"], first["transcript_revision"]), (0, 1))
        with TestClient(create_app(self.db, False)) as other:
            edit = {"base_revision": 0, "title": "修订标题"}
            saved = self.ok(self.client.patch(url, json=edit))
            self.assertEqual((saved["position"], saved["transcript_revision"]), (1.5, 1))
            self.assertEqual(other.patch(url, json={"base_revision": 0, "teacher": "旧窗口"}).status_code, 409)
            fresh = self.ok(other.put(url + "/transcript", json={"text": "第二稿", "base_revision": 1}))
            self.assertEqual((fresh["title"], fresh["metadata_revision"]), (edit["title"], 1))
            updated = self.ok(other.patch(url, json={"base_revision": 1, "teacher": "新窗口"}))
            self.assertEqual(self.ok(self.client.patch(url, json=edit)), updated)
            self.assertEqual(self.client.patch(url, json={"base_revision": 0, "title": "回退"}).status_code, 409)
            detail = self.ok(other.get(url))
            self.assertEqual((detail["material"]["metadata_revision"], detail["material"]["transcript_revision"]), (2, 2))
            self.assertEqual(detail["segments"][0]["text"], "第二稿")

    def test_invalid_metadata_and_batch_selection(self):
        item = self.upload(pdf())
        url = ROOT + "/" + item["id"]
        fields = {"base_revision": 0, "title": "要修改的标题"}
        for payload in ({"title": "未传版本"}, {"base_revision": 0}, {**fields, "base_revision": True},
                        {**fields, "base_revision": -1}, {**fields, "title": " 　\t"}, {**fields, "tags": "标签"},
                        {**fields, "tags": ["可用", None]}, {**fields, "module": None}, {**fields, "teacher": 3},
                        {**fields, "course": None}, {**fields, "chapter": False}):
            with self.subTest(payload=payload):
                self.assertEqual(self.client.patch(url, json=payload).status_code, 422)
        for field in ("filename", "kind", "id", "url", "position", "metadata_revision", "updated_at", "digest"):
            self.assertEqual(self.client.patch(url, json={**fields, field: "越界"}).status_code, 422)
        ref = {"id": item["id"], "base_revision": 0}
        for items in ([], [ref, ref], [ref, {**ref, "id": " " + ref["id"]}], [{"id": " "}],
                      [{"id": item["id"]}], [{**ref, "base_revision": "0"}], [{**ref, "course": "不允许"}]):
            self.assertEqual(self.client.patch(ROOT, json={"items": items, "module": "常识"}).status_code, 422)
        self.assertEqual(self.client.patch(ROOT, json={"items": [ref]}).status_code, 422)
        self.assertEqual(self.client.patch(ROOT, json={"items": [ref], "module": "常识", "teacher": "甲"}).status_code, 422)
        self.assertEqual(self.client.patch(ROOT + "/unknown", json=fields).status_code, 404)
        self.assertEqual(self.library()[0]["metadata_revision"], 0)

    def test_parallel_uploads_report_one_creation_then_repair_without_metadata_changes(self):
        data = pdf()
        with ThreadPoolExecutor(max_workers=6) as pool:
            rows = list(pool.map(lambda i: self.upload(data, f"课程{i}.pdf", title=f"标题{i}", module=f"科目{i}"),
                                 range(6)))
        self.assertEqual([row["import_status"] for row in rows].count("created"), 1)
        self.assertEqual([row["import_status"] for row in rows].count("existing"), 5)
        item, = self.library()
        self.assertTrue(all({k: v for k, v in row.items() if k != "import_status"} == item for row in rows))
        url = ROOT + "/" + item["id"]
        self.client.put(url + "/position", json={"position": 3}).raise_for_status()
        saved = self.ok(self.client.patch(url, json={
            "base_revision": 0, "module": "更正", "teacher": "何老师", "tags": ["重读"],
        }))
        path, _ = materials.original(self.db, item["id"])
        for damage in (data[:100], bytes(len(data)), None):
            if damage is None:
                path.unlink()
            else:
                path.write_bytes(damage)
            restored = self.upload(data, "恢复.pdf", title="勿覆盖", module="勿覆盖")
            self.assertEqual(restored, {**saved, "import_status": "existing"})
            self.assertEqual(self.client.get(saved["url"]).content, data)
        self.assertEqual(list(materials.directory(self.db).iterdir()), [path])

    def test_racing_single_and_batch_edits_never_partially_commit(self):
        one, two = [self.upload(pdf(n)) for n in (1, 2)]
        url = ROOT + "/" + two["id"]
        single = {"base_revision": 0, "title": "并发改名"}
        batch = {"items": [{"id": r["id"], "base_revision": 0} for r in (one, two)], "module": "资料分析"}
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(self.client.patch, ROOT, json=batch)
            b = pool.submit(self.client.patch, url, json=single)
            self.assertEqual(sorted([a.result().status_code, b.result().status_code]), [200, 409])
            winner = a.result().status_code == 200
        rows = self.library()
        self.assertEqual({r["module"] for r in rows}, {"资料分析" if winner else "未分类"})
        current = next(r for r in rows if r["id"] == two["id"])
        self.assertEqual(current["metadata_revision"], 1)
        self.assertEqual(current["title"], two["title"] if winner else single["title"])
        with ThreadPoolExecutor(max_workers=4) as pool:
            payload = {"base_revision": 1, "tags": ["同时更正", " 同时更正 "]}
            replies = list(pool.map(lambda _: self.ok(self.client.patch(url, json=payload)), range(4)))
        self.assertTrue(all(r == replies[0] for r in replies))
        self.assertEqual((replies[0]["metadata_revision"], replies[0]["tags"]), (2, ["同时更正"]))

    def test_upgrade_022_preserves_old_file_bookmark_and_transcript(self):
        import hashlib
        path = self.db.with_name("legacy.sqlite")
        data = wav()
        digest = hashlib.sha256(data).hexdigest()
        materials.directory(path).mkdir()
        (materials.directory(path) / (digest + ".wav")).write_bytes(data)
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        timestamp = "2026-12-15T03:00:00Z"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 23):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials(id, digest, title, module, filename, mime, kind, size,
                                      position, updated_at, revision, transcript_status, duration_seconds)
                VALUES ('old', ?, ?, '原科目', '讲义.wav', 'audio/wav', 'audio', ?, 1.25, ?, 2, 'ready', 3)
            """, (digest, "原讲义" * 180, len(data), timestamp))
            db.execute("INSERT INTO material_transcripts VALUES ('old', 2, 'manual', '原字幕', ?, 1)", (timestamp,))
            db.execute("INSERT INTO material_segments VALUES ('old', 2, 0, 0, '原字幕')")
            db.execute("INSERT INTO material_bookmarks VALUES ('old-bookmark', 'old', 1, '原笔记', NULL)")
        with TestClient(create_app(path, False)) as upgraded:
            old, = self.ok(upgraded.get(ROOT))["materials"]
            self.assertEqual((old["metadata_revision"], old["tags"], old["course"], old["teacher"], old["chapter"]),
                             (0, [], "", "", ""))
            self.assertEqual((old["title"], old["module"], old["updated_at"]), ("原讲义"*180, "原科目", timestamp))
            changed = self.ok(upgraded.patch(ROOT + "/old", json={"base_revision": 0, "tags": ["旧档"]}))
            self.assertEqual(changed, {**old, "tags": ["旧档"], "metadata_revision": 1})
        with TestClient(create_app(path, False)) as reopened:
            self.assertEqual(self.ok(reopened.get(ROOT))["materials"], [changed])
            detail = self.ok(reopened.get(ROOT + "/old"))
            self.assertEqual(detail["segments"][0]["text"], "原字幕")
            self.assertEqual(detail["bookmarks"][0]["note"], "原笔记")
            self.assertEqual((changed["transcript_revision"], changed["position"]), (2, 1.25))
            self.assertEqual(reopened.get(changed["url"]).content, data)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_conflict_reread_and_search_preserve_order_and_redact_new_fields(self):
        first = self.upload(pdf(1), "原件名不得检索.pdf")
        second = self.upload(pdf(2), "另一份.pdf")
        url = ROOT + "/" + first["id"]
        patch = {"base_revision": 0, "title": "主题讲义", "module": "新科目 /Users/Foo Bar/禁止匹配.pdf",
                 "course": "主题课程 C:\\备考 1.0 讲义\\隐藏文件.pdf", "teacher": "老师 /home/teacher/私密档案.txt",
                 "chapter": "章节 file:///Users/Foo/私有笔记.md", "tags": ["主题标签", "/Users/Foo/私有标签.pdf"]}
        saved = self.ok(self.client.patch(url, json=patch))
        self.assertEqual(self.client.patch(url, json={"base_revision": 0, "title": "滞后标题"}).status_code, 409)
        self.assertEqual([r["id"] for r in self.library()], [second["id"], first["id"]])
        self.assertEqual(self.library()[1], saved)
        for term in ("禁止匹配", "隐藏文件", "私密档案", "私有笔记", "私有标签", "原件名不得检索"):
            self.assertEqual(self.ok(self.client.post("/api/search", json={"query": term}))["groups"], [])
        for term in ("主题", "新科目", "老师", "章节"):
            group, = self.ok(self.client.post("/api/search", json={"query": term}))["groups"]
            self.assertEqual((group["total"], group["scope"]), (1, "material"))
            self.assertNotIn(".pdf", str(group))
            self.assertNotIn("/Users/", str(group))
            self.assertNotIn("/home/", str(group))
        self.assertEqual(self.library()[1]["updated_at"], first["updated_at"])
        clear = {"base_revision": 1, "module": "", "course": "", "teacher": "", "chapter": "", "tags": []}
        self.ok(self.client.patch(url, json=clear))
        for term in ("主题课程", "新科目", "老师", "章节", "主题标签"):
            self.assertEqual(self.ok(self.client.post("/api/search", json={"query": term}))["groups"], [])

    def test_duplicate_keeps_the_verified_original_format_even_with_a_changed_extension(self):
        data = pdf()
        saved = self.upload(data, "讲义.pdf")
        duplicate = self.upload(data, "误改后缀.mp3")
        self.assertEqual(duplicate, {**saved, "import_status": "existing"})
        self.assertEqual(self.client.get(saved["url"]).headers["content-type"], "application/pdf")
