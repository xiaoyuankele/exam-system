import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient

from backend.main import create_app


ROOT = "/api/learning"
OUT = ROOT + "/outlines"
NETWORK = ROOT + "/network"
STRATEGY = ROOT + "/strategy"
OPML = """<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0"><head><title>资料笔记</title></head><body>
<outline id="top" text="资料分析">
  <outline id="rate" text="&lt;b&gt;增长量&lt;/b&gt;" _note="&lt;p&gt;先找基期&lt;/p&gt;">
    <outline id="ratio" text="现期比重"/>
  </outline>
  <outline id="mean" text="平均数"/>
</outline></body></opml>"""


class OutlineTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "test.sqlite"
        self.client = self.enterContext(TestClient(create_app(self.path, False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()

    def preview(self, text=OPML, filename="导出.opml", target=None):
        params = {"filename": filename}
        if target:
            params["document_id"] = target
        return self.ok(self.client.post(OUT + "/preview", params=params, content=text.encode()))

    def commit(self, preview):
        return self.client.post(f"{OUT}/previews/{preview['id']}/commit")

    def detail(self, doc, version=None):
        params = {} if version is None else {"version": version}
        return self.ok(self.client.get(OUT + "/" + doc["id"], params=params))

    def test_preview_commit_replay_and_reopen(self):
        pre = self.preview()
        self.assertEqual(pre["status"], "new")
        self.assertEqual(len(pre["changes"]), 4)
        self.assertEqual(self.ok(self.client.get(OUT))["items"], [])
        doc = self.ok(self.commit(pre))
        self.assertEqual(self.ok(self.commit(pre)), doc)
        self.assertEqual((doc["title"], doc["node_count"], doc["version"]), ("资料笔记", 4, 1))
        detail = self.detail(doc)
        root, rate, ratio, mean = detail["nodes"]
        self.assertEqual(rate["note"], "先找基期")
        self.assertEqual(rate["title"], "增长量")
        self.assertEqual([r["depth"] for r in detail["nodes"]], [0, 1, 2, 1])
        self.assertEqual(ratio["parent_id"], rate["id"])
        self.assertEqual(mean["parent_id"], root["id"])
        again = self.preview()
        self.assertEqual(again["status"], "duplicate")
        self.assertEqual(self.ok(self.commit(again)), doc)
        with TestClient(create_app(self.path, False)) as other:
            self.assertEqual(self.ok(other.get(OUT + "/" + doc["id"])), detail)
        self.assertEqual(self.ok(self.client.get(ROOT))["concepts"], [])
        self.assertEqual(self.ok(self.client.get(NETWORK)), {"nodes": [], "edges": [], "sources": []})
        self.assertEqual(self.ok(self.client.get(STRATEGY))["items"], [])

    def test_freemind_and_markdown_nested_text_only(self):
        mm = """<map version="1.0.1"><node ID="n1" TEXT="总纲">
        <node ID="n2"><richcontent TYPE="NODE"><html><body><p>读<b>题</b></p></body></html></richcontent>
        <richcontent TYPE="NOTE"><html><body><p>先看条件</p><script>丢弃</script>
        <p>再算</p><img src="file:///tmp/secret"/></body></html></richcontent></node></node></map>"""
        doc = self.ok(self.commit(self.preview(mm, "导图.mm")))
        root, leaf = self.detail(doc)["nodes"]
        self.assertEqual((root["title"], leaf["title"], leaf["note"]), ("总纲", "读题", "先看条件\n再算"))
        md = "# 我的笔记\n## **资料分析**\n- [增长量](https://example.org/)\n  - 基期\n    已知条件\n  - 现期\n## 申论\n1. 概括"
        result = self.preview(md, "提纲.markdown")
        self.assertNotIn("example.org", str(result))
        doc = self.ok(self.commit(result))
        nodes = self.detail(doc)["nodes"]
        self.assertEqual([n["title"] for n in nodes], ["我的笔记", "资料分析", "增长量", "基期", "现期", "申论", "概括"])
        self.assertEqual([n["depth"] for n in nodes], [0, 1, 2, 3, 3, 1, 2])
        self.assertEqual(nodes[3]["note"], "已知条件")

    def test_reject_dtd_external_entities_bad_files_and_excessive_depth(self):
        def post(name, raw):
            return self.client.post(OUT + "/preview", params={"filename": name}, content=raw)
        for data in (b'<opml', b'<map/>', b'<opml/>', b'<!DOCTYPE opml SYSTEM "http://example.invalid"><opml/>',
                     b'<!DOCTYPE opml [<!ENTITY x SYSTEM "file:///bogus">]><opml><body><outline text="&x;"/></body></opml>'):
            self.assertEqual(post("a.opml", data).status_code, 422)
        for name in ("a.pdf", "../a.md", "/tmp/a.mm", "a.txt"):
            self.assertEqual(post(name, b"# hi").status_code, 422)
        deep = b"<map>" + b'<node TEXT="a">'*100 + b"</node>"*100 + b"</map>"
        self.assertEqual(post("a.mm", deep).status_code, 413)
        self.assertEqual(post("a.md", b'x'*(5*1024*1024+1)).status_code, 413)
        self.assertEqual(post("a.md", b'\xff\x00').status_code, 422)
        self.assertEqual(self.ok(self.client.get(OUT))["items"], [])

    def link(self, doc, node, **fields):
        url = f"{OUT}/{doc['id']}/nodes/{node['id']}/concept"
        return self.client.put(url, json={"version": doc["version"], **fields})

    def test_revisions_protect_links_and_history_with_stale_previews(self):
        doc = self.ok(self.commit(self.preview()))
        root, rate, ratio, mean = self.detail(doc)["nodes"]
        change = OPML.replace('id="rate"', 'id="empty" text="新增"/><outline id="rate"').replace(
            "增长量", "增长率").replace('<outline id="ratio" text="现期比重"/>', '').replace(
            '<outline id="mean" text="平均数"/>', '<outline id="ratio" text="现期比重"/>')
        choose = self.preview(change)
        self.assertEqual(choose["status"], "choose")
        self.assertEqual(self.commit(choose).status_code, 409)
        update = self.preview(change, target=doc["id"])
        competing = self.preview(OPML.replace("现期比重", "修订"), target=doc["id"])
        self.assertEqual({c["kind"] for c in update["changes"]}, {"added", "modified", "moved", "deleted", "unchanged"})
        self.assertEqual(self.detail(doc)["document"]["version"], 1)
        for node in (rate, ratio, mean):
            self.ok(self.link(doc, node, module="资料分析", concept=node["title"]))
        old = self.detail(doc)
        doc2 = self.ok(self.commit(update))
        self.assertEqual(doc2["version"], 2)
        self.assertEqual(self.commit(competing).status_code, 409)
        self.assertEqual(self.link(doc, mean).status_code, 409)
        current = self.detail(doc2)
        self.assertEqual(current["versions"], [2, 1])
        self.assertEqual(self.detail(doc2, 1)["nodes"], old["nodes"])
        for index in (2, 3):
            self.assertEqual(current["nodes"][index]["concept_id"], old["nodes"][index-1]["concept_id"])
        historical = self.preview()
        self.assertEqual(historical["status"], "historical")
        self.assertEqual(self.commit(historical).status_code, 409)
        self.assertEqual(self.ok(self.commit(self.preview(OPML.replace("现期比重", "别的文档"), target="new")))["version"], 1)
        self.assertEqual(len(self.ok(self.client.get(OUT))["items"]), 2)
        self.assertEqual(len(self.ok(self.client.get(ROOT))["concepts"]), 3)

    def test_ambiguous_siblings_do_not_inherit_each_others_links(self):
        md = "# 重复\n- 相同\n- 相同"
        doc = self.ok(self.commit(self.preview(md, "x.md")))
        before = self.detail(doc)["nodes"]
        linked = self.ok(self.link(doc, before[1], module="资料分析", concept="增长量"))
        update = self.preview(md + "\n- 不同", "x.md", doc["id"])
        self.assertTrue(update["issues"])
        result = self.ok(self.commit(update))
        self.assertFalse(any(n["concept_id"] for n in self.detail(result)["nodes"]))
        self.assertEqual(self.detail(result, 1)["nodes"][1]["concept_id"], linked["concept_id"])

    def test_network_sources_manual_and_archived_nodes(self):
        doc = self.ok(self.commit(self.preview()))
        root, rate, ratio, mean = self.detail(doc)["nodes"]
        cids = []
        for node in (root, ratio, mean):
            body = {"module": "资料分析", "concept": node["title"]}
            linked = self.ok(self.link(doc, node, **body))
            cids.append(linked["concept_id"])
            self.assertEqual(self.ok(self.link(doc, node, **body)), linked)
        self.assertEqual(self.link(doc, rate, concept_id="other").status_code, 404)
        self.assertEqual(self.link(doc, rate, concept="无模块").status_code, 422)
        center = self.ok(self.client.get(ROOT))["concepts"]
        self.assertEqual({c["id"] for c in center}, set(cids))
        self.assertFalse(any(c["records"] or c["reflection"] for c in center))
        before = self.ok(self.client.get(NETWORK))
        self.assertEqual(len(before["sources"]), 3)
        self.assertEqual({(e["from_id"], e["to_id"]) for e in before["edges"]}, {(cids[0], cids[1]), (cids[0], cids[2])})
        links = NETWORK + "/links"
        self.assertEqual(self.client.delete(links + "/" + before["edges"][0]["id"]).status_code, 409)
        body = {"from_id": cids[1], "to_id": cids[2], "reason": "分母都需要核对"}
        self.assertEqual(self.client.post(links, json={**body, "from_id": cids[2]}).status_code, 422)
        with ThreadPoolExecutor(max_workers=3) as pool:
            replies = list(pool.map(lambda _: self.client.post(links, json=body), range(3)))
        self.assertEqual(sorted(r.status_code for r in replies), [200, 409, 409])
        edge = next(r.json() for r in replies if r.status_code == 200)
        self.assertEqual(self.client.post(links, json={**body, "from_id": cids[2], "to_id": cids[1]}).status_code, 409)
        self.client.put(f"{ROOT}/concepts/{cids[2]}/progress", json={
            "reflection": "自己的理解", "resolved": True, "defer_until": None,
        }).raise_for_status()
        self.ok(self.commit(self.preview(OPML.replace('<outline id="mean" text="平均数"/>', ''), target=doc["id"])))
        after = self.ok(self.client.get(NETWORK))
        self.assertEqual({e["kind"] for e in after["edges"]}, {"manual", "outline"})
        removed, = [s for s in after["sources"] if s["archived"]]
        self.assertEqual((removed["node_id"], removed["version"]), (mean["id"], 1))
        self.assertEqual(self.client.delete(links + "/" + edge["id"]).status_code, 204)
        self.assertEqual(len(self.ok(self.client.get(NETWORK))["edges"]), 1)
        center = self.ok(self.client.get(ROOT))["concepts"]
        self.assertEqual(next(c for c in center if c["id"] == cids[2])["reflection"], "自己的理解")

    def test_existing_alias_capture_evidence_and_unlink(self):
        from uuid import uuid4
        from backend.tests.test_learning import ARCHIVE, ENTRY
        body = {**ARCHIVE, "entries": [{**ENTRY, "aliases": ["占比"]}]}
        batch = self.ok(self.client.post(ROOT + "/imports/preview", json=body))
        original = self.ok(self.client.post(f"{ROOT}/imports/{batch['id']}/commit"))["concept_ids"]["a"]
        doc = self.ok(self.commit(self.preview()))
        node = self.detail(doc)["nodes"][1]
        linked = self.ok(self.link(doc, node, module="资料分析", concept="占比"))
        self.assertEqual(linked["concept_id"], original)
        self.assertIsNone(self.ok(self.link(doc, node))["concept_id"])
        cid = str(uuid4())
        capture = self.ok(self.client.put(f"{ROOT}/captures/{cid}", json={"day": ARCHIVE["day"], "text": "两条笔记"}))
        entries = [{"kind": "note", "module": "资料分析", "concept": concept, "content": "自己确认的笔记"}
                   for concept in ["比重", "增长量"]]
        self.ok(self.client.post(ROOT + "/captures/resolve", json={"items": [
            {"id": cid, "version": capture["version"], "action": "file", "entries": entries},
        ]}))
        network = self.ok(self.client.get(NETWORK))
        self.assertEqual(len(network["nodes"]), 2)
        self.assertEqual(network["sources"], [])
        edge, = network["edges"]
        self.assertEqual(edge["kind"], "evidence")
        self.assertIn("速记", edge["reason"])

    def test_no_identity_solely_from_title_and_filename_never_enters_content_digest(self):
        md = "- 第一章\n  - 旧笔记\n- 第二章\n  - 附录"
        doc = self.ok(self.commit(self.preview(md, "初稿.md")))
        duplicate = self.preview(md, "改过文件名.md")
        self.assertEqual(duplicate["status"], "duplicate")
        self.assertEqual(self.ok(self.commit(duplicate)), doc)
        for index, note in enumerate(("备注A", "")):
            title = f"笔记{index}"
            text = f'<opml><head><title>{title}</title></head><body><outline text="资料分析"><outline text="增长率" _note="{note}"/></outline></body></opml>'
            doc = self.ok(self.commit(self.preview(text, title + ".opml", "new")))
            old = self.detail(doc)["nodes"][1]
            self.ok(self.link(doc, old, module="资料分析", concept="增长率的比较基准"))
            updated = self.preview(text.replace("资料分析", "数量关系").replace("备注A", "备注B"), target=doc["id"])
            self.assertTrue(updated["issues"])
            self.ok(self.commit(updated))
            new = self.detail(doc)["nodes"][1]
            self.assertNotEqual(old["id"], new["id"])
            self.assertIsNone(new["concept_id"])
            self.assertIsNotNone(self.detail(doc, 1)["nodes"][1]["concept_id"])

    def test_xml_comparison_signs_and_bold_markup_coexist(self):
        heading = "A&lt;B 且 C&gt;D"
        node = "x&lt;y&lt;z &lt;b&gt;区间&lt;/b&gt;"
        note = "1&lt;b&lt;9"
        opml = f'<opml><head><title>{heading}</title></head><body><outline text="{node}" _note="{note}"/></body></opml>'
        pre = self.preview(opml)
        self.assertEqual(pre["title"], "A<B 且 C>D")
        item, = pre["changes"]
        self.assertEqual((item["title"], item["note"]), ("x<y<z 区间", "1<b<9"))
        mm = f'<map><node TEXT="{heading}"><node TEXT="{node}" _note="{note}"/></node></map>'
        source = self.preview(mm, "例题.mm")
        self.assertEqual(source["title"], "A<B 且 C>D")
        self.assertEqual(source["changes"][1]["title"], "x<y<z 区间")
        self.assertEqual(source["changes"][1]["note"], "1<b<9")

    def test_same_version_link_compare_and_set_including_null_and_unlink(self):
        doc = self.ok(self.commit(self.preview()))
        node = self.detail(doc)["nodes"][1]
        def bind(concept):
            return self.link(doc, node, expected_concept_id=None, module="资料分析", concept=concept)
        with ThreadPoolExecutor(max_workers=2) as pool:
            attempts = list(pool.map(bind, ["增长量", "平均数"]))
        self.assertEqual(sorted(r.status_code for r in attempts), [200, 409])
        winner = next(r.json()["concept_id"] for r in attempts if r.status_code == 200)
        self.assertEqual(len(self.ok(self.client.get(ROOT))["concepts"]), 1)
        self.assertEqual(self.link(doc, node, expected_concept_id=None).status_code, 409)
        replacement = self.ok(self.link(doc, node, expected_concept_id=winner, module="申论", concept="归纳概括"))
        self.assertEqual(self.link(doc, node, expected_concept_id=winner).status_code, 409)
        self.assertEqual(self.detail(doc)["nodes"][1]["concept_id"], replacement["concept_id"])
        self.assertIsNone(self.ok(self.link(doc, node, expected_concept_id=replacement["concept_id"]))["concept_id"])
        self.assertEqual(self.ok(self.link(doc, node, concept_id=winner))["concept_id"], winner)

    def test_unpaired_single_letter_comparisons_use_literal_text(self):
        for name, body in (("x.mm", '<map><node TEXT="{}"/></map>'),
                           ("x.opml", '<opml><body><outline text="{}"/></body></opml>')):
            expr = "A&lt;B&gt;C，&lt;b&gt;先比&lt;/b&gt;，x&lt;i&gt;y"
            self.assertEqual(self.preview(body.format(expr), name)["changes"][0]["title"], "A<B>C，先比，x<i>y")

    def test_upgrade_021_preserves_prior_grade_capture_and_personal_evidence(self):
        from backend import exam_store
        from backend.bank_store import insert_practice
        from uuid import uuid4
        path = self.path.with_name("legacy.db")
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        cid, raw_id = str(uuid4()), str(uuid4())
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 22):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            exam_store._seed_today(db)
            task = insert_practice(db, ["q1"], "原卷")
            db.execute("""
                INSERT INTO learning_concepts(id,module,concept,reflection) VALUES (?, '资料分析','增长量','原复述')
            """, (cid,))
            db.execute("""
                INSERT INTO learning_captures(id, day, text, context_json, created_at, fingerprint, duplicate_key, suggestions_json)
                VALUES (?, '2026-10-10', '原话', '{"kind":"manual"}', '2026-10-10T12:00:00Z', 'saved', 'key', '[]')
            """, (raw_id,))
            db.execute("INSERT INTO capture_media VALUES (?, 'image', 'image/png', ?)", (raw_id, b'original'))
        attempt = exam_store.submit(path, task, {"q1": "a"})["attempt_id"]
        before = exam_store.attempt(path, attempt)
        with TestClient(create_app(path, False)) as other:
            pre = self.ok(other.post(OUT + "/preview", params={"filename": "测试.opml"}, content=OPML.encode()))
            doc = self.ok(other.post(f"{OUT}/previews/{pre['id']}/commit"))
            node = self.ok(other.get(OUT + "/" + doc["id"]))["nodes"][1]
            self.ok(other.put(f"{OUT}/{doc['id']}/nodes/{node['id']}/concept", json={"version": 1, "concept_id": cid}))
            self.assertEqual(self.ok(other.get("/api/attempts/" + attempt)), before)
            self.assertEqual(self.ok(other.get(ROOT))["concepts"][0]["reflection"], "原复述")
            self.assertEqual(other.get(ROOT + "/captures/" + raw_id + "/attachment").content, b"original")
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(db.execute("SELECT count(*) FROM learning_records").fetchone()[0], 0)

    def test_concurrent_import_and_order_only_update(self):
        p = self.preview()
        with ThreadPoolExecutor(max_workers=3) as pool:
            docs = list(pool.map(lambda _: self.ok(self.commit(p)), range(3)))
        self.assertEqual(len({doc["id"] for doc in docs}), 1)
        doc = docs[0]
        md = "# 标题\n- 节点甲\n- 节点乙"
        second = self.ok(self.commit(self.preview(md, "x.md")))
        before = self.detail(second)["nodes"]
        reordered = self.preview("# 标题\n- 节点乙\n- 节点甲", "x.md", second["id"])
        self.assertEqual([c["kind"] for c in reordered["changes"]], ["unchanged", "moved", "moved"])
        self.ok(self.commit(reordered))
        self.assertEqual([n["id"] for n in self.detail(second)["nodes"]], [before[i]["id"] for i in (0, 2, 1)])
        self.assertEqual(self.detail(doc)["versions"], [1])

    def test_mubu_freemind_roundtrip_move_and_regenerated_ids_keep_provenance(self):
        text = """<map version="1.0.1"><node TEXT="公考" ID="ID_root">
          <node ID="ID_1" TEXT="资料分析"><node ID="ID_2" TEXT="基期量">
            <richcontent TYPE="NOTE"><html><head/><body><p>注意单位</p><p>先读<b>基期</b></p></body></html></richcontent>
          </node></node><node ID="ID_3" TEXT="基础课"/></node></map>"""
        doc = self.ok(self.commit(self.preview(text, "幕布导出.mm")))
        self.assertEqual(self.preview(text, "备份.mm")["status"], "duplicate")
        initial = self.detail(doc)["nodes"]
        self.assertEqual([n["title"] for n in initial], ["公考", "资料分析", "基期量", "基础课"])
        self.assertEqual(initial[2]["note"], "注意单位\n先读基期")
        linked = self.ok(self.link(doc, initial[2], module="资料分析", concept="基期量与现期量"))
        moved = """<map><node ID="ID_root" TEXT="公考"><node ID="ID_1" TEXT="资料分析"/>
          <node ID="ID_3" TEXT="基础课"><node ID="ID_2" TEXT="基期量与现期量">
          <richcontent TYPE="NOTE"><![CDATA[<p>留心<b>时间</b>单位</p>]]></richcontent>
          </node></node></node></map>"""
        v2 = self.ok(self.commit(self.preview(moved, "幕布导出.mm", doc["id"])))
        current = self.detail(v2)["nodes"][-1]
        self.assertEqual(current["note"], "留心时间单位")
        self.assertEqual((current["id"], current["concept_id"]), (linked["id"], linked["concept_id"]))
        self.assertEqual(current["parent_id"], initial[3]["id"])
        regenerated = self.preview(moved.replace("ID_", "MUBU_"), "导出.mm", doc["id"])
        self.assertTrue(regenerated["issues"])
        v3 = self.ok(self.commit(regenerated))
        self.assertIsNone(self.detail(v3)["nodes"][-1]["concept_id"])
        self.assertEqual(self.detail(v3, 2)["nodes"][-1], current)
        self.assertEqual(self.detail(v3, 1)["nodes"][2]["title"], "基期量")
        source, = self.ok(self.client.get(NETWORK))["sources"]
        self.assertEqual((source["archived"], source["version"]), (True, 2))

    def test_freemind_without_ids_repeated_or_reassigned_numbers_are_not_guessed(self):
        old = '<map><node TEXT="课程"><node TEXT="增长率" ID="1"/><node TEXT="比重" ID="2"/></node></map>'
        doc = self.ok(self.commit(self.preview(old, "课程.mm")))
        node = self.detail(doc)["nodes"][1]
        self.ok(self.link(doc, node, module="资料分析", concept="增长率"))
        for changed in (old.replace('ID="2"', 'ID="1"'), old.replace('ID="1"', ''),
                        old.replace('增长率','临时').replace('比重','增长率').replace('临时','比重')):
            pre = self.preview(changed, "课程.mm", doc["id"])
            self.assertTrue(pre["issues"])
            self.assertFalse(any(c["node_id"] == node["id"] and c["kind"] != "deleted" for c in pre["changes"]))
