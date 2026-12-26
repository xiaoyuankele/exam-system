"""Daily scratch sheets are independent of graded attempts and study time."""

import base64
import io
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend.main import create_app
from backend.tests.test_exam_sessions import picture


ROOT = "/api/scratch"
DAY = "2026-12-20"
META = {"day": DAY, "topic": "比较基准", "module": "资料分析", "tags": ["先看分母", "试算"]}


def upload_input(raw=None, **fields):
    data = picture() if raw is None else raw
    return {**META, "id": str(uuid4()), "data_base64": base64.b64encode(data).decode(), **fields}


class ScratchTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "scratch.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.db, seed_demo=False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:240])
        return response.json()

    def upload(self, raw=None, **fields):
        return self.ok(self.client.post(ROOT, json=upload_input(raw, **fields)))["item"]

    def edit(self, sheet, **fields):
        return self.ok(self.client.patch(ROOT + "/" + sheet["id"],
                                         json={"base_revision": sheet["revision"], **fields}))

    def test_create_reopen_original_and_export(self):
        self.assertEqual(self.ok(self.client.get(ROOT))["total"], 0)
        raw = picture("JPEG")
        result = self.ok(self.client.post(ROOT, json=upload_input(raw)))
        self.assertFalse(result["existing"])
        item = result["item"]
        self.assertEqual((item["ocr_status"], item["reviewed"], item["tags"]), ("pending", False, META["tags"]))
        self.assertIsNone(item["question_id"])
        with TestClient(create_app(self.db, False)) as other:
            self.assertEqual(self.ok(other.get(ROOT + "/" + item["id"])), item)
            original = other.get(item["image_url"])
            self.assertEqual(original.content, raw)
            self.assertEqual(original.headers["content-type"], "image/jpeg")
            self.assertIn("no-store", original.headers["cache-control"])
            thumb = other.get(item["thumbnail_url"])
            self.assertEqual(thumb.status_code, 200)
            with Image.open(io.BytesIO(thumb.content)) as image:
                self.assertLessEqual(max(image.size), 512)
            export = other.get(ROOT + "/export")
            self.assertEqual(self.ok(export), {"schema_version": 1, "items": [item], "total": 1})
            self.assertIn("attachment", export.headers["content-disposition"])
            self.assertNotIn(str(self.db), export.text)
            self.assertNotIn("data_base64", export.text)

    def test_all_upload_ids_follow_corrected_date_and_do_not_change_order(self):
        original = upload_input()
        duplicate = upload_input(topic="另一个标题", tags=[])
        first = self.ok(self.client.post(ROOT, json=original))["item"]
        second = self.upload(picture("JPEG"))
        self.assertEqual(self.ok(self.client.post(ROOT, json=duplicate)), {"item": first, "existing": True})
        self.assertEqual(self.ok(self.client.get(ROOT))["items"], [first,second])
        moved = self.edit(first, day="2026-12-18", note="已核对", topic="更正", reviewed=True)
        for request in (original, duplicate):
            self.assertEqual(self.ok(self.client.post(ROOT, json=request)), {"item": moved, "existing": True})
        self.assertEqual(self.client.post(ROOT,json={**original,"day":"2026-12-10"}).status_code,409)
        self.assertEqual(self.client.post(ROOT,json=upload_input(picture("JPEG"),id=original["id"])).status_code,409)
        another = self.upload()
        self.assertNotEqual(another["id"],first["id"])
        self.assertEqual(self.client.patch(ROOT+"/"+moved["id"],json={
            "base_revision":moved["revision"],"day":DAY,"note":"不该写入",
        }).status_code,409)
        self.assertEqual(self.ok(self.client.get(ROOT))["items"],[second,another,moved])

    def test_concurrent_upload_and_revision_guards(self):
        batch = [upload_input() for _ in range(6)]
        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda req:self.ok(self.client.post(ROOT,json=req)),batch))
        self.assertEqual(sum(not r["existing"] for r in results), 1)
        self.assertEqual(len({r["item"]["id"] for r in results}), 1)
        sheet = results[0]["item"]
        url = ROOT+"/"+sheet["id"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda v:self.client.patch(url, json={
                "base_revision":sheet["revision"], "corrected_text":v,
            }), ["甲","乙"]))
        self.assertEqual(sorted(r.status_code for r in responses), [200,409])
        updated = next(r.json() for r in responses if r.status_code==200)
        self.assertEqual(self.ok(self.client.get(url)),updated)
        self.assertEqual(self.edit(updated,note="")["revision"],updated["revision"])
        self.assertFalse(updated["reviewed"])

    def test_filter_options_counts_and_export_before_pagination(self):
        first=self.upload(topic="甲",tags=["易错"," 易错 ","", " Tab A "])
        self.assertEqual(first["tags"],["易错","Tab A"])
        second=self.upload(picture("JPEG"), topic="乙",module="数量")
        third=self.upload(day="2026-12-19",topic="甲")
        self.upload(day="2026-12-18", topic="丙",module="推理")
        first=self.edit(first,note="看错分子",reviewed=True,next_step="独立重做",corrected_text="总量 42")
        page=self.ok(self.client.get(ROOT,params={"limit":1,"offset":1,"start":"2026-12-19","end":DAY}))
        self.assertEqual((page["total"],page["reviewed_count"],page["items"]),(3,1,[second]))
        for term in ("看错","重做","总量42","tAbA","易错"):
            hits=self.ok(self.client.get(ROOT,params={"q":term}))
            self.assertEqual(hits["items"],[first])
        page=self.ok(self.client.get(ROOT,params={"reviewed":"false","topic":"甲"}))
        self.assertEqual(page["items"],[third])
        self.assertEqual(set(page["topics"]),{"甲","乙","丙"})
        self.assertEqual(set(page["modules"]),{"资料分析","数量","推理"})
        export=self.ok(self.client.get(ROOT+"/export",params={"topic":"甲","module":"资料分析","limit":1}))
        self.assertEqual(export["items"],[first,third])
        self.assertEqual(self.ok(self.client.get(ROOT,params={"topic":"甲乙"}))["total"],0)
        for params in ({"limit":0},{"limit":101},{"offset":-1},{"start":DAY,"end":"2026-11-11"},{"start":"2026-11-31"}):
            self.assertEqual(self.client.get(ROOT,params=params).status_code,422)

    def test_extract_fallback_preserves_success_and_concurrent_edits(self):
        sheet=self.upload()
        url=ROOT+"/"+sheet["id"]
        def extract(current):
            return self.client.post(url+"/extract",json={"base_revision":current["revision"]})
        with patch("backend.paper.recognize_text",side_effect=OSError("不可回传原始错误")):
            failed=self.ok(extract(sheet))
        self.assertEqual(failed["ocr_status"], "failed")
        self.assertNotIn("不可回传", failed["ocr_notice"])
        self.assertTrue(failed["ocr_notice"])
        manual=self.edit(failed,note="我的复盘",corrected_text="本人校对",next_step="换题")
        with patch("backend.paper.recognize_text",return_value="OCR 独有文本") as engine:
            self.assertEqual(extract(failed).status_code,409)
            engine.assert_not_called()
            ready=self.ok(extract(manual))
        self.assertEqual(ready["ocr_status"],"ready")
        self.assertFalse(ready["reviewed"])
        self.assertEqual(self.ok(self.client.get(ROOT,params={"q":"独有文本"}))["items"],[ready])
        with patch("backend.paper.recognize_text",return_value="  "):
            retry=self.ok(extract(ready))
        self.assertEqual(retry["ocr_status"],"failed")
        self.assertEqual((retry["corrected_text"],retry["ocr_text"],retry["note"],retry["next_step"]),
                         ("本人校对","OCR 独有文本","我的复盘","换题"))
        def edit_during_ocr(_):
            self.edit(retry,reviewed=True,note="新的复盘")
            return "过期结果"
        with patch("backend.paper.recognize_text",side_effect=edit_during_ocr):
            self.assertEqual(extract(retry).status_code,409)
        current=self.ok(self.client.get(url))
        self.assertEqual((current["note"],current["ocr_text"],current["reviewed"]),("新的复盘","OCR 独有文本",True))

    def test_math_sensitive_search_preserves_exponents_and_subscripts(self):
        first = self.edit(self.upload(), corrected_text="2² = 4", note="变量 Ｘ₁")
        second = self.edit(self.upload(picture("JPEG")), corrected_text="２２", note="变量 x1")
        for term, expected in (("2²", first), ("x₁", first), ("22", second), ("X １", second)):
            rows = self.ok(self.client.get(ROOT, params={"q": term}))["items"]
            self.assertEqual([r["id"] for r in rows], [expected["id"]])
            self.assertEqual(self.ok(self.client.get(ROOT + "/export", params={"q": term}))["items"], rows)

    def test_no_foreign_reads_and_invalid_or_oversized_input(self):
        item = self.upload()
        for link in (item["image_url"], item["thumbnail_url"], ROOT+"/export"):
            self.assertEqual(self.client.get(link,headers={"Origin":"http://example.invalid"}).status_code,403)
            self.assertEqual(self.client.get(link,headers={"Sec-Fetch-Site":"cross-site"}).status_code,403)
            response=self.client.get(link)
            self.assertIn("no-store",response.headers["cache-control"])
            self.assertEqual(response.headers["cross-origin-resource-policy"],"same-origin")
        with TestClient(create_app(self.db,False),client=("192.168.1.10",8080)) as remote:
            self.assertEqual(remote.get(item["image_url"]).status_code,403)
        valid=upload_input()
        for invalid in ({"day":"2026-02-30"},{"id":"broken"},{"tags":["有效",None]},
                        {"data_base64":"not_base64!"},{"data_base64":"data:image/png;base64,"+valid["data_base64"]},
                        {"reviewed":True},{"data_base64":base64.b64encode(picture()[:20]).decode()}):
            self.assertEqual(self.client.post(ROOT,json={**valid,**invalid}).status_code,422)
        for bad in ({"reviewed":"false"},{"topic":None},{"ocr_text":"伪造结果"},{"id":str(uuid4())},{"day":None},{}):
            self.assertEqual(self.client.patch(ROOT+"/"+item["id"],json={"base_revision":item["revision"],**bad}).status_code,422)
        self.assertEqual(self.client.post(ROOT,json=upload_input(bytes(15*1024**2+1))).status_code,413)
        response=self.client.post(ROOT,headers={"Content-Type":"application/json"},content=iter([b" "*1024**2]*22))
        self.assertEqual(response.status_code,413)
        with patch("backend.paper.MAX_PIXELS",10):
            self.assertEqual(self.client.post(ROOT,json=upload_input(picture("JPEG"))).status_code,413)
        self.assertEqual(self.ok(self.client.get(ROOT))["items"],[item])

    def test_attachments_and_links_never_grade_or_create_learning_events(self):
        from backend.tests.test_learning import ARCHIVE, ENTRY
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        bank = self.ok(self.client.get("/api/bank/questions"))
        qid = bank["questions"][0]["id"]
        pre = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [ENTRY]}))
        cid = self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))["concept_ids"]["a"]
        sources = ["/api/learning", "/api/knowledge", "/api/performance", "/api/attempts", "/api/study-time"]
        before = {url: self.ok(self.client.get(url)) for url in sources}
        sheet = self.upload()
        url = ROOT + "/" + sheet["id"]
        for field in ("question_id","concept_id"):
            body = {field: str(uuid4()), "base_revision": sheet["revision"], "reviewed":True}
            self.assertEqual(self.client.patch(url,json=body).status_code,404)
        linked = self.edit(sheet,question_id=qid,concept_id=cid,reviewed=True)
        exported, = self.ok(self.client.get(ROOT+"/export"))["items"]
        self.assertEqual((exported["question_id"], exported["concept_id"]), (qid, cid))
        self.assertEqual(self.ok(self.client.get("/api/bank/questions")),bank)
        self.assertEqual({url:self.ok(self.client.get(url)) for url in sources},before)
        cleared = self.edit(linked, question_id=None, concept_id=None, reviewed=False)
        self.assertIsNone(cleared["question_id"])
        self.assertIsNone(cleared["concept_id"])
        self.assertFalse(cleared["reviewed"])
        with sqlite3.connect(self.db) as db:
            for table in ("tasks","attempts","question_contacts","study_entries","learning_links","extraction_calls"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0],0)

    def test_upgrade_024_then_sqlite_backup_restores_raw_image_and_existing_records(self):
        from backend import exam_store
        from backend.bank_store import insert_practice
        path = self.db.with_name("old.sqlite")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        timer_id = str(uuid4())
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1,25):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)",(version,))
            db.execute("""
                INSERT INTO study_entries(id, day, activity, source, version, elapsed_ns)
                VALUES (?,?,'theory','timer',2,45000000000)
            """,(timer_id,DAY))
            exam_store._seed_today(db)
            old_task=insert_practice(db,["q1"],"原成绩")
        aid=exam_store.submit(path,old_task,{"q1":"a"})["attempt_id"]
        before=exam_store.attempt(path,aid)
        data=picture("WEBP")
        upload=upload_input(data)
        backup=path.with_name("backup.sqlite")
        with TestClient(create_app(path,False)) as upgraded:
            sheet=self.ok(upgraded.post(ROOT,json=upload))["item"]
            row=self.ok(upgraded.patch(ROOT+"/"+sheet["id"],json={
                "base_revision":sheet["revision"],"corrected_text":"校对原式","reviewed":True,
            }))
            self.assertEqual(upgraded.get(row["image_url"]).content,data)
            with sqlite3.connect(path) as db, sqlite3.connect(backup) as copy:
                db.backup(copy)
        with TestClient(create_app(backup,False)) as other:
            self.assertEqual(self.ok(other.post(ROOT,json=upload)),{"item":row,"existing":True})
            self.assertEqual(other.get(row["image_url"]).content,data)
            self.assertEqual(other.get(row["thumbnail_url"]).headers["content-type"],"image/jpeg")
            self.assertEqual(self.ok(other.get("/api/attempts/"+aid)),before)
            timer=self.ok(other.get("/api/study-time"))["timer"]
            self.assertEqual((timer["id"],timer["elapsed_seconds"],timer["state"],timer["version"]),
                             (timer_id,45,"paused",2))
            with sqlite3.connect(backup) as db:
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(),[])

    def test_exif_thumbnail_and_static_images_only(self):
        img=Image.new("RGB",(1100,550),"white")
        exif=Image.Exif()
        exif[274]=6
        exif[270]="private original metadata"
        stream=io.BytesIO()
        img.save(stream,format="JPEG",exif=exif)
        item=self.upload(stream.getvalue(),topic="",module="",tags=[])
        self.assertEqual(self.client.get(item["image_url"]).content,stream.getvalue())
        with Image.open(io.BytesIO(self.client.get(item["thumbnail_url"]).content)) as preview:
            self.assertEqual(preview.size,(240,480))
            self.assertFalse(preview.getexif())
        animated=io.BytesIO()
        img.save(animated,format="WEBP",save_all=True,append_images=[Image.new("RGB",img.size,"red")],duration=80)
        self.assertEqual(self.client.post(ROOT,json=upload_input(animated.getvalue())).status_code,422)
        self.assertEqual(self.client.post(ROOT,json=upload_input(picture("GIF"))).status_code,422)
        self.assertEqual(self.client.get(ROOT+"/"+str(uuid4())+"/thumbnail").status_code,404)

    def test_paginated_full_history_and_unicode_keyword(self):
        self.enterContext(patch("backend.paper.recognize_text",side_effect=AssertionError("只点提取时才识别")))
        from datetime import date,timedelta
        for i in range(34):
            self.upload(day=(date(2026,10,1)+timedelta(days=i)).isoformat(),topic="整除", tags=["易混"," 试 A "])
        listing=self.ok(self.client.get(ROOT))
        self.assertEqual((len(listing["items"]),listing["total"]), (30,34))
        rest=self.ok(self.client.get(ROOT,params={"offset":30}))["items"]
        exported=self.ok(self.client.get(ROOT+"/export",params={"q":"试Ａ"}))
        self.assertEqual(exported["items"],listing["items"]+rest)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM scratch_images").fetchone()[0],1)
