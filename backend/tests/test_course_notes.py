"""Synthetic courses and local references only."""

import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_material_metadata import pdf
from backend.tests.test_materials import wav
from backend.tests.test_scratch import upload_input


MATERIALS = "/api/materials"
NOTES = "/api/course-notes"
DAY = "2026-12-23"
FIELDS = {"title": "第一讲", "day": DAY, "position": 1, "summary": "  我的总结\n第二行  ", "theory": "",
          "techniques": "", "pitfalls": "", "questions": "", "reflection": "", "next_step": ""}


def ref(kind, uid="", module="", topic=""):
    return {"kind": kind, "id": uid, "module": module, "topic": topic}


class CourseNoteTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.path, False)))
        self.course = self.upload("讲义.pdf", pdf())
        self.other = self.upload("同科另一份.pdf", pdf(4))
        self.base = MATERIALS + "/" + self.course["id"]
        self.url = self.base + "/notes/" + str(uuid4())

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:240])
        return response.json()

    def upload(self, filename, content):
        return self.ok(self.client.post(MATERIALS, params={"filename": filename, "module": "资料分析"}, content=content))

    def sources(self, kind, **params):
        return self.ok(self.client.get(self.base + "/note-sources", params={"kind": kind, **params}))

    def save(self, url=None, **changes):
        return self.client.put(url or self.url, json={**FIELDS, "base_revision": 0, "refs": [], **changes})

    def test_two_lessons_reopen_and_immutable_version_history(self):
        self.assertEqual(self.ok(self.client.get(NOTES)), {"items": [], "total": 0})
        before = self.ok(self.client.get(MATERIALS))
        first = self.ok(self.save())
        self.assertEqual(first["revision"], 1)
        self.assertEqual(first["summary"], FIELDS["summary"])
        self.assertEqual(self.ok(self.save()), first)
        other_url = self.base + "/notes/" + str(uuid4())
        second = self.ok(self.save(other_url, title="第二讲", position=2, summary="单独的方法"))
        self.assertEqual(self.ok(self.client.get(NOTES))["items"], [second, first])
        newer = self.ok(self.save(base_revision=1, reflection="自己的补充"))
        self.assertEqual(self.save(base_revision=1, summary="旧窗口").status_code, 409)
        self.assertEqual(self.ok(self.client.get(self.url)), newer)
        restored = self.ok(self.save(base_revision=2))
        self.assertEqual(restored["revision"], 3)
        self.assertEqual(restored["created_at"], first["created_at"])
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(self.url + "/history"))["items"], [restored, newer, first])
            self.assertEqual(self.ok(other.get(NOTES, params={"q": "自己的补充"}))["items"], [])
            self.assertEqual(self.ok(other.get(NOTES, params={"q": "单独"}))["items"], [second])
            self.assertEqual(self.ok(other.get(MATERIALS)), before)

    def test_no_new_empty_note_invalid_dates_positions_or_forged_links(self):
        bad = [
            {"summary": "  \n"}, {"day": "2026-02-30"}, {"title": "   "}, {"position": -1}, {"position": 4},
            {"position": 1.5}, {"position": True}, {"base_revision": -1}, {"base_revision": True},
            {"refs": [ref("knowledge", module="资料分析")]}, {"refs": [ref("capture","")]},
            {"refs": [ref("example","x","其他","考点")]}, {"refs": [{**ref("scratch","x"),"url":"https://invalid"}]},
            {"material_id": self.course["id"]},
        ]
        for change in bad:
            with self.subTest(change=change):
                self.assertEqual(self.save(**change).status_code,422)
        for value in ("NaN", "Infinity", "-Infinity"):
            raw = json.dumps({**FIELDS, "position":"here","base_revision":0, "refs":[]}).replace('"here"',value)
            r=self.client.put(self.url, content=raw, headers={"content-type":"application/json"})
            self.assertEqual(r.status_code,422)
        self.assertEqual(self.save(base_revision=1).status_code,409)
        self.assertEqual(self.save(refs=[ref("bookmark",str(uuid4()))]).status_code,404)
        self.assertEqual(self.save(refs=[ref("knowledge",module="错",topic="不存在")]).status_code,404)
        self.assertEqual(self.client.get(self.url).status_code,404)
        self.assertEqual(self.ok(self.client.get(NOTES))["total"],0)

    def test_concurrent_autosaves_and_cross_course_conflict(self):
        original=self.ok(self.save())
        with ThreadPoolExecutor(max_workers=4) as pool:
            results=list(pool.map(lambda i:self.save(base_revision=original["revision"], summary="稿"+str(i)),range(4)))
        self.assertEqual(sorted(r.status_code for r in results),[200,409,409,409])
        accepted=next(r.json() for r in results if r.status_code==200)
        self.assertEqual(self.ok(self.save(base_revision=1,summary=accepted["summary"])),accepted)
        other=self.url.replace(self.course["id"],self.other["id"])
        self.assertEqual(self.save(other,base_revision=2).status_code,409)
        self.assertEqual(self.client.get(other).status_code,404)
        self.assertEqual(self.client.get(other+"/history").status_code,404)
        self.assertEqual(self.ok(self.client.get(self.url+"/history"))["items"],[accepted,original])

    def test_audio_position_zero_subsecond_and_clamp(self):
        audio=self.upload("自制.wav",wav())
        url=MATERIALS+"/"+audio["id"]+"/notes/"+str(uuid4())
        self.assertEqual(self.ok(self.save(url,position=0))["position"],0)
        self.assertEqual(self.ok(self.save(url,base_revision=1,position=.875))["position"],.875)
        self.assertEqual(self.ok(self.save(url,base_revision=2,position=3.00000001))["position"],3)
        self.assertEqual(self.save(url,base_revision=3,position=3.1).status_code,422)
        text=self.upload("自制.txt","一\n二".encode())
        url=MATERIALS+"/"+text["id"]+"/notes/"+str(uuid4())
        self.assertEqual(self.ok(self.save(url,position=2))["position"],2)
        self.assertEqual(self.save(url,base_revision=1,position=0).status_code,422)

    def detail_bookmark(self, material, mark_id, text, day=DAY):
        entry={"id":mark_id,"module":"资料分析","concept":"比重","question":"先看什么","explanation":text,
               "self_explanation":"我的复述", "unresolved":"分母是哪一个"}
        archive={"version":1,"day":day,"source_id":"material-"+material["id"],"source":material["title"],"entries":[entry]}
        batch=self.ok(self.client.post("/api/learning/imports/preview",json=archive))
        result=self.ok(self.client.post(f"/api/learning/imports/{batch['id']}/commit"))
        return result["concept_ids"][mark_id]

    def test_detailed_bookmark_has_own_archive_only_and_does_not_guess_same_day_keys(self):
        mark_id=str(uuid4())
        cid=self.detail_bookmark(self.course,mark_id,"只属于这一节的讲解")
        self.detail_bookmark(self.other,mark_id,"另一资料的相同编号")
        self.detail_bookmark(self.course,str(uuid4()),"本资料其他课段的私密讲解")
        self.client.put(self.base+"/bookmarks/"+mark_id,json={
            "position":2,"note":"分母是哪一个","concept_id":cid,
        }).raise_for_status()
        source,=self.sources("bookmark",q="这一节的讲解")["items"]
        self.assertEqual((source["id"],source["position"],source["url"]),(mark_id,2,self.base[4:]+"?position=2"))
        self.assertIn("我的复述",source["excerpt"])
        self.assertNotIn("另一资料",str(source))
        self.assertNotIn("私密讲解",str(source))
        self.detail_bookmark(self.course,mark_id,"另一天的同一编号",day="2026-12-24")
        current,=self.sources("bookmark")["items"]
        self.assertIn("分母是哪一个",current["excerpt"])
        self.assertNotIn("同一编号",str(current))
        self.assertNotIn("这一节的讲解",str(current))

    def test_five_kinds_deduplicate_in_order_reverse_and_keep_sources_separate(self):
        bookmark_id=str(uuid4())
        self.client.put(self.base+"/bookmarks/"+bookmark_id,json={"position":2,"note":"书签疑问"}).raise_for_status()
        capture_id=str(uuid4())
        self.ok(self.client.put("/api/learning/captures/"+capture_id,json={
            "day":DAY,"text":"我的课段速记","context":{"kind":"material","material_id":self.course["id"],"position":3},
        }))
        from backend.tests.test_material_questions import CANDIDATE
        example=self.ok(self.client.post(self.base+"/questions",json={
            "page":2,"question_id":None,"candidate":{**CANDIDATE,"source_label":"练习册"},
        }))["item"]
        sheet=self.ok(self.client.post("/api/scratch",json=upload_input()))["item"]
        self.ok(self.client.patch("/api/scratch/"+sheet["id"],json={
            "base_revision":1, "corrected_text":"本人校对的算式","note":"卡在单位换算",
        }))
        refs=[ref("scratch",sheet["id"]),ref("bookmark",bookmark_id),ref("example",example["id"]),
              ref("knowledge",module="资料分析",topic="增长量"),ref("capture",capture_id)]
        before={url:self.ok(self.client.get(url)) for url in (MATERIALS,"/api/learning","/api/attempts","/api/performance","/api/plan")}
        self.assertEqual(self.sources("scratch",q=sheet["day"])["total"],1)
        self.assertEqual(self.sources("example",q="练习册")["total"],1)
        self.assertEqual(self.sources("capture",q="速记")["total"],1)
        result=self.ok(self.save(summary="",refs=[*refs,*refs]))
        picked=result["refs"]
        self.assertEqual([r["kind"] for r in picked],[r["kind"] for r in refs])
        self.assertEqual(self.ok(self.save(summary="",refs=refs)),result)
        self.assertTrue(all(not r["missing"] for r in picked))
        self.assertEqual(picked[0]["url"],"/learning?view=scratch&sheet="+sheet["id"])
        self.assertIn("本人校对",picked[0]["excerpt"])
        self.assertIn("卡在",picked[0]["excerpt"])
        self.assertEqual(picked[2]["url"],self.base[4:]+"?example="+example["id"]+"&position=2")
        self.assertEqual(parse_qs(urlsplit(picked[3]["url"]).query),{"module":["资料分析"],"topic":["增长量"]})
        self.assertEqual(picked[4]["url"],"/learning?view=captures&capture="+capture_id)
        self.assertEqual(picked[4]["position"],3)
        other=MATERIALS+"/"+self.other["id"]
        for link in refs:
            kind=link["kind"]
            params={"kind":kind,"ref_id":link["id"]} if link["id"] else {"kind":kind,"module":"资料分析","topic":"增长量"}
            self.assertEqual(self.ok(self.client.get(NOTES,params=params))["items"],[result])
            if kind in ("example","capture","bookmark"):
                self.assertFalse(self.ok(self.client.get(other+"/note-sources",params={"kind":kind}))["items"])
                self.assertEqual(self.save(other+"/notes/"+str(uuid4()),refs=[link]).status_code,409)
        self.assertEqual(before,{url:self.ok(self.client.get(url)) for url in before})
        after=self.ok(self.save(base_revision=1,refs=refs[1:]))
        self.assertEqual(self.ok(self.client.get(NOTES,params={"kind":"scratch","ref_id":sheet["id"]}))["items"],[])
        self.assertEqual(self.ok(self.client.get(self.url+"/history"))["items"],[after,result])

    def test_bookmark_deletion_reused_uuid_and_history_restore_never_retarget(self):
        uid = str(uuid4())
        marks = self.base + "/bookmarks/" + uid
        bookmark = {"position": 3, "note": "第一课的笔记"}
        self.client.put(marks, json=bookmark).raise_for_status()
        refs = [ref("bookmark", uid)]
        v1 = self.ok(self.save(refs=refs))
        self.client.put(marks, json={"position": 1, "note": "修订后的内容"}).raise_for_status()
        current = self.ok(self.client.get(self.url))
        self.assertEqual(current["refs"][0]["position"], 1)
        self.assertIn("修订后的内容", current["refs"][0]["excerpt"])
        self.assertEqual(self.ok(self.client.get(self.url + "/history"))["items"][0], v1)
        self.client.delete(marks).raise_for_status()
        self.client.put(marks.replace(self.course["id"], self.other["id"]),
                        json={"position": 4, "note": "另一资料秘密"}).raise_for_status()
        for saved in (self.ok(self.client.get(self.url)), self.ok(self.save(base_revision=1,refs=refs,summary="续写"))):
            source, = saved["refs"]
            self.assertTrue(source["missing"])
            self.assertEqual(source["url"], "")
            self.assertEqual(source["excerpt"], bookmark["note"])
            self.assertNotIn("另一资料秘密",str(saved))
        unlinked = self.ok(self.save(base_revision=2,refs=[]))
        self.assertEqual(unlinked["refs"], [])
        restored = self.ok(self.save(base_revision=3,refs=refs))
        self.assertTrue(restored["refs"][0]["missing"])
        self.assertEqual(self.ok(self.client.get(NOTES,params={"kind":"bookmark","ref_id":uid}))["total"],0)
        foreign_url = MATERIALS + "/" + self.other["id"] + "/notes/" + str(uuid4())
        self.assertEqual(self.ok(self.save(foreign_url,refs=refs))["refs"][0]["position"],4)
        reverse = self.ok(self.client.get(NOTES,params={"kind":"bookmark","ref_id":uid}))
        self.assertEqual([s["material_id"] for s in reverse["items"]], [self.other["id"]])
        self.client.delete(marks.replace(self.course["id"], self.other["id"])).raise_for_status()
        self.client.put(marks, json={"position": 2, "note": "同资料也不能乱绑"}).raise_for_status()
        self.assertTrue(self.ok(self.client.get(self.url))["refs"][0]["missing"])
        self.assertEqual(len(self.ok(self.client.get(self.url+"/history"))["items"]), 4)

    def test_sources_search_keeps_unconfirmed_and_filed_captures_and_marks_ocr(self):
        for text in ("课中速记甲", "课中速记乙"):
            uid = str(uuid4())
            item = self.ok(self.client.put(f"/api/learning/captures/{uid}", json={
                "day": DAY, "text": text, "context": {"kind":"material", "material_id":self.course["id"], "position":1},
            }))
        self.ok(self.client.post("/api/learning/captures/resolve",json={"items":[{
            "id":uid,"version":item["version"],"action":"file","entries":[{
                "module":"自定义模块","concept":"自定义知识点","kind":"question","content":"单独内容",
            }]
        }]}))
        self.ok(self.client.put("/api/learning/captures/"+str(uuid4()),json={"day":DAY,"text":"其他未关联内容"}))
        self.assertEqual(self.sources("capture",q="课中速记",limit=1,offset=1)["total"],2)
        self.assertEqual(self.sources("capture",q="其他未关联内容")["total"],0)
        knowledge, = self.sources("knowledge",q="自定义知识点")["items"]
        self.assertEqual((knowledge["id"],knowledge["module"],knowledge["topic"]), ("","自定义模块","自定义知识点"))
        self.assertNotIn("单独内容", str(knowledge))
        source = ref("knowledge", module="自定义模块", topic="自定义知识点")
        note = self.ok(self.save(refs=[source]))
        self.assertEqual(note["refs"][0], knowledge)
        sheet = self.ok(self.client.post("/api/scratch",json=upload_input()))["item"]
        with patch("backend.paper.recognize_text", return_value="识别出的公式：2²" + "长文" * 5000):
            self.ok(self.client.post(f"/api/scratch/{sheet['id']}/extract",json={"base_revision":1}))
        scratch, = self.sources("scratch",q="2²")["items"]
        self.assertIn("OCR",scratch["excerpt"])
        self.assertLessEqual(len(scratch["excerpt"]),180)
        self.assertEqual(self.sources("scratch",q="22")["total"],0)

    def test_note_filters_pagination_current_titles_and_no_duplicate_versions(self):
        urls = [self.base + "/notes/" + str(uuid4()) for _ in range(4)]
        fields = ["theory", "techniques", "pitfalls", "questions"]
        for index, url in enumerate(urls):
            self.ok(self.save(url, title="课程记录" + str(index), **{fields[index]:"资料分析 ＡＢ 2²"}))
        self.ok(self.save(MATERIALS+"/"+self.other["id"]+"/notes/"+str(uuid4()), title="别的课"))
        params = {"material_id":self.course["id"],"q":"ab 2²","limit":2,"offset":1}
        result = self.ok(self.client.get(NOTES,params=params))
        self.assertEqual(result["total"],4)
        self.assertEqual([n["title"] for n in result["items"]],["课程记录2","课程记录1"])
        self.assertEqual(self.ok(self.client.get(NOTES,params={**params,"q":"ab 22"}))["total"],0)
        self.ok(self.client.patch(self.base,json={"base_revision":0,"title":"新课程名称"}))
        result = self.ok(self.client.get(NOTES,params={"q":"新课程名称"}))
        self.assertEqual(result["total"],4)
        self.assertTrue(all(n["material_title"]=="新课程名称" for n in result["items"]))
        self.assertEqual(self.ok(self.client.get(urls[0]))["material_title"],"新课程名称")
        self.assertEqual(self.ok(self.client.get(urls[0]+"/history"))["items"][0]["material_title"],"讲义")
        for query in ({"offset":-1}, {"limit":101}, {"limit":0}, {"kind":"unknown"}, {"kind":"knowledge","topic":"A"},
                      {"kind":"bookmark","module":"A","topic":"B"}, {"ref_id":"orphan"}):
            self.assertEqual(self.client.get(NOTES,params=query).status_code,422)

    def test_reused_custom_topic_name_does_not_claim_old_note(self):
        old_name = "原来的考点"
        uid = str(uuid4())
        def import_topic(source, name):
            archive = {"version":1,"day":DAY,"source_id":source,"source":"课堂",
                       "entries":[{"id":"item","module":"自定义","concept":name,"explanation":"说明"}]}
            pre = self.ok(self.client.post("/api/learning/imports/preview",json=archive))
            self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))
        import_topic(uid,old_name)
        refs = [ref("knowledge",module="自定义",topic=old_name)]
        self.ok(self.save(refs=refs))
        import_topic(uid,"另一个名称")
        self.assertTrue(self.ok(self.client.get(self.url))["refs"][0]["missing"])
        import_topic(str(uuid4()),old_name)
        self.assertTrue(self.ok(self.client.get(self.url))["refs"][0]["missing"])
        query = {"kind":"knowledge", "module":"自定义", "topic":old_name, "limit":1}
        self.assertEqual(self.ok(self.client.get(NOTES,params=query)), {"items":[],"total":0})
        valid = [self.ok(self.save(self.base+"/notes/"+str(uuid4()),refs=refs)) for _ in range(2)]
        updated = self.ok(self.save(base_revision=1,summary="保留旧出处",refs=refs))
        self.assertTrue(updated["refs"][0]["missing"])
        for offset in range(3):
            page = self.ok(self.client.get(NOTES,params={**query,"offset":offset}))
            self.assertEqual(page["total"],2)
            self.assertEqual(page["items"],valid[::-1][offset:offset+1])

    def test_025_upgrade_backup_keeps_legacy_study_state_and_all_note_versions(self):
        import hashlib
        from backend import exam_store, materials
        from backend.bank_store import insert_practice
        path = self.path.with_name("legacy.db")
        scripts = Path(__file__).resolve().parents[1] / "migrations"
        raw = pdf(2)
        digest = hashlib.sha256(raw).hexdigest()
        materials.directory(path).mkdir()
        (materials.directory(path) / (digest + ".pdf")).write_bytes(raw)
        mark_id, timer_id, note_id = (str(uuid4()) for _ in range(3))
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 26):
                db.executescript(next(scripts.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            task = insert_practice(db, ["q1"], "成绩保留")
            db.execute("""
                INSERT INTO study_entries(id,day,activity,source,version,elapsed_ns)
                VALUES (?,?,'theory','timer',2,45000000000)
            """,(timer_id,DAY))
            db.execute("""
                INSERT INTO materials(id,digest,title,module,filename,mime,kind,size,position,
                                      updated_at,revision,transcript_status,metadata_revision)
                VALUES ('legacy',?,'旧课程','资料分析','旧课程.pdf','application/pdf','pdf',?,2,
                        '2026-12-01T09:30:00Z',1,'ready',4)
            """, (digest,len(raw)))
            db.execute("INSERT INTO material_transcripts VALUES ('legacy',1,'original',NULL,'2026-12-01T09:30:00Z',2)")
            db.execute("INSERT INTO material_segments VALUES ('legacy',1,0,1,'原课段')")
            db.execute("INSERT INTO material_bookmarks VALUES (?,'legacy',2,'原问题',NULL)",(mark_id,))
        attempt = exam_store.submit(path,task,{"q1":"a"})["attempt_id"]
        grade = exam_store.attempt(path,attempt)
        url = MATERIALS + "/legacy/notes/" + note_id
        backup = self.path.with_name("copy.db")
        with TestClient(create_app(path,False)) as upgraded:
            before = self.ok(upgraded.get(MATERIALS))
            self.assertEqual(self.ok(upgraded.get(NOTES))["total"],0)
            body = {**FIELDS,"base_revision":0,"refs":[ref("bookmark",mark_id)]}
            initial = self.ok(upgraded.put(url,json=body))
            later = self.ok(upgraded.put(url,json={**body,"base_revision":1,"summary":"续写"}))
            with sqlite3.connect(path) as source, sqlite3.connect(backup) as dest:
                source.backup(dest)
        with TestClient(create_app(backup, False)) as restored:
            self.assertEqual(self.ok(restored.get(url)),later)
            self.assertEqual(self.ok(restored.get(url+"/history"))["items"],[later,initial])
            self.assertEqual(self.ok(restored.get(MATERIALS)),before)
            self.assertEqual(self.ok(restored.get("/api/attempts/"+attempt)),grade)
            timer = self.ok(restored.get("/api/study-time"))["timer"]
            self.assertEqual((timer["id"],timer["version"],timer["elapsed_seconds"]),(timer_id,2,45))
            with sqlite3.connect(backup) as db:
                self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(),[])
                self.assertEqual(db.execute("SELECT count(*) FROM learning_records").fetchone()[0],0)

    def test_reading_and_writing_are_local_and_never_settle_an_exam(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        question = self.ok(self.client.get("/api/bank/questions"))["questions"][0]
        task = self.ok(self.client.post("/api/bank/practices",json={"kind":"mock","question_ids":[question["id"]]}))
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE tasks SET deadline='2020-01-01T00:00:00Z' WHERE id=?",(task["task_id"],))
        ref_item = ref("knowledge",module=question["module"],topic=question["topic"])
        for kind in ("bookmark", "example", "knowledge", "capture", "scratch"):
            self.sources(kind)
        self.ok(self.save(refs=[ref_item]))
        self.ok(self.client.get(NOTES))
        self.ok(self.client.get(self.url+"/history"))
        with sqlite3.connect(self.path) as db:
            for table in ("attempts", "learning_records", "learning_concepts", "study_entries", "plan_items",
                          "question_contacts", "knowledge_checks", "extraction_calls"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0],0,table)

    def test_no_spill_from_foreign_material_and_excerpt_is_bounded(self):
        old = self.ok(self.save())
        bookmark = str(uuid4())
        secret = "Authorization: Bearer fake-credential"
        self.client.put(self.base + "/bookmarks/" + bookmark, json={
            "note": f"可见疑问 /Users/Student/私人笔记.txt {secret} https://invalid.test/token " + "片段" * 200,
            "position":1,
        }).raise_for_status()
        single, = self.sources("bookmark")["items"]
        self.assertLessEqual(len(single["excerpt"]),180)
        self.assertIn("可见疑问",single["excerpt"])
        self.assertNotIn("/Users/",str(single))
        self.assertNotIn("invalid.test",str(single))
        self.assertNotIn("fake-credential",str(single))
        other_id=str(uuid4())
        self.client.put(MATERIALS + "/" + self.other["id"] + "/bookmarks/" + other_id,
                        json={"position":1,"note":"另一课"}).raise_for_status()
        conflict = self.save(base_revision=1,refs=[ref("bookmark",bookmark),ref("bookmark",other_id)])
        self.assertEqual(conflict.status_code,409)
        self.assertEqual(self.ok(self.client.get(self.url+"/history"))["items"],[old])

    def test_classification_only_topic_survives_first_check_practice_or_review_adoption(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        questions = self.ok(self.client.get("/api/bank/questions"))["questions"]
        for index, action in enumerate(("check", "practice", "adopt")):
            with self.subTest(action=action):
                key = {"module": "资料分析", "topic": "新分类" + str(index)}
                qid = questions[index]["id"]
                self.client.put("/api/bank/classification", json={
                    **key, "category":"自编", "question_ids":[qid],
                }).raise_for_status()
                note_url = self.base + "/notes/" + str(uuid4())
                payload = [ref("knowledge", **key)]
                note = self.ok(self.save(note_url, refs=payload))
                self.assertFalse(note["refs"][0]["missing"])
                self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), index)
                if action == "check":
                    self.client.put("/api/knowledge/checks/" + str(uuid4()), json={
                        **key, "rating":"good", "answer":"先确定统计范围",
                    }).raise_for_status()
                elif action == "practice":
                    self.ok(self.client.post("/api/knowledge/practice", json=key))
                else:
                    task = self.ok(self.client.post("/api/bank/practices", json={"question_ids":[qid]}))
                    attempt = self.ok(self.client.put("/api/tasks/"+task["task_id"]+"/submission",json={"answers":{}}))
                    review = "/api/attempts/" + attempt["attempt_id"] + "/review"
                    self.ok(self.client.post(review))
                    self.ok(self.client.post(review+"/"+qid+"/adopt", json={
                        "day":DAY,"title":"回顾原题","minutes":10,
                    }))
                self.assertEqual(len(self.ok(self.client.get("/api/learning"))["concepts"]), index+1)
                actual = self.ok(self.client.get(note_url))
                self.assertFalse(actual["refs"][0]["missing"])
                self.assertEqual(actual["revision"],1)
                self.assertEqual(self.ok(self.client.get(note_url+"/history"))["items"],[note])
                reverse = self.ok(self.client.get(NOTES,params={"kind":"knowledge",**key}))
                self.assertEqual(reverse,{"total":1,"items":[actual]})

    def test_removed_then_recreated_bank_only_topic_is_not_the_original_source(self):
        pre = self.ok(self.client.post("/api/bank/imports/starter"))
        self.ok(self.client.post(f"/api/bank/imports/{pre['id']}/commit"))
        questions = self.ok(self.client.get("/api/bank/questions"))["questions"]
        key = {"module":"资料分析","topic":"课外考点"}
        def classify(index, topic):
            self.client.put("/api/bank/classification",json={
                "question_ids":[questions[index]["id"]], "module":key["module"], "category":"自编", "topic":topic,
            }).raise_for_status()
        classify(0,key["topic"])
        self.ok(self.save(refs=[ref("knowledge",**key)]))
        classify(0,"另一个考点")
        self.assertTrue(self.ok(self.client.get(self.url))["refs"][0]["missing"])
        classify(1,key["topic"])
        self.assertTrue(self.ok(self.client.get(self.url))["refs"][0]["missing"])
        self.assertEqual(self.ok(self.client.get(NOTES,params={"kind":"knowledge",**key}))["total"],0)
