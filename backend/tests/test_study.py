import io
import os
import sqlite3
import unittest
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from fastapi.testclient import TestClient

from backend.main import create_app


class StarterTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.path = Path(folder) / "test.db"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))

    def preview(self, data, mime="text/markdown; charset=utf-8"):
        return self.client.post("/api/bank/imports/preview", content=data, headers={"Content-Type": mime})

    def commit(self, preview):
        return self.client.post(f"/api/bank/imports/{preview['id']}/commit")

    def test_starter_download_markdown_and_zip_share_the_same_preview(self):
        download = self.client.get("/api/bank/starter.md")
        self.assertEqual(download.status_code, 200)
        self.assertTrue(download.headers["content-type"].startswith("text/markdown"))
        self.assertIn("attachment", download.headers["content-disposition"])
        expected = (Path(__file__).resolve().parents[2] / "content/analysis-starter.md").read_bytes()
        self.assertEqual(download.content, expected)
        starter = self.client.post("/api/bank/imports/starter").json()
        self.assertEqual(starter["issues"], [])
        self.assertEqual(self.preview(expected).json(), starter)
        bundle = io.BytesIO()
        with ZipFile(bundle, "w") as zipped:
            zipped.writestr("自编/专项.md", expected)
        self.assertEqual(self.preview(bundle.getvalue(), "application/zip").json(), starter)
        self.assertEqual(self.client.get("/api/bank/questions").json(), {"questions": []})
        rows = starter["questions"]
        self.assertEqual([q["number"] for q in rows], list(range(1, 25)))
        self.assertEqual(len({q["material"]["id"] for q in rows}), 6)
        self.assertEqual({q["module"] for q in rows}, {"资料分析"})
        self.assertEqual(list(Counter(q["topic"] for q in rows).values()), [3] * 8)
        self.assertEqual(self.commit(starter).json(), {"added": 24, "skipped": 0, "revised": 0})
        again = self.preview(expected).json()
        self.assertEqual([q["topic"] for q in again["questions"]], [q["topic"] for q in rows])
        self.assertEqual(self.commit(again).json(), {"added": 0, "skipped": 24, "revised": 0})
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM question_versions").fetchone()[0], 24)
            self.assertNotIn("ERRRC", db.execute("SELECT source FROM question_versions LIMIT 1").fetchone()[0])

    def test_invalid_single_file_or_server_path_cannot_import_or_read_files(self):
        original = self.path.with_name("only-local.md")
        original.write_text("只在本地可见的内容")
        for method, url in [("GET", "/api/bank/starter.md"), ("POST", "/api/bank/imports/starter")]:
            response = self.client.request(method, url, params={"path": str(original)})
            self.assertNotIn(original.read_text(), response.text)
        self.assertEqual(self.preview(b"bad", "application/json").status_code, 415)
        self.assertEqual(self.preview(b"\xff").status_code, 422)
        self.assertEqual(self.preview(b"x" * (8 * 1024**2 + 1)).status_code, 413)
        self.assertEqual(self.preview(str(original).encode()).status_code, 422)
        for uri in (str(original), "file://" + str(original), "../figure.png", "https://example.com/a.png"):
            md = f"# 自编卷\n## 第 1 题 <sub>qid demo</sub>\n题图 ![图]({uri})\n- **A**. 甲\n- **B**. 乙\n**答案**：A"
            response = self.preview(md.encode())
            self.assertNotIn(original.read_text(), response.text)
            self.assertTrue(response.json()["issues"])
            self.assertEqual(self.commit(response.json()).status_code, 422)
        self.assertEqual(self.client.get("/api/bank/questions").json(), {"questions": []})

    def test_missing_or_linked_starter_and_unresolved_markdown_images(self):
        link = self.path.with_name("starter.md")
        with patch("backend.bank_api.STARTER_FILE", link):
            for _ in range(2):
                self.assertEqual(self.client.get("/api/bank/starter.md").status_code, 404)
                self.assertEqual(self.client.post("/api/bank/imports/starter").status_code, 404)
                if not link.is_symlink():
                    link.symlink_to(self.path)
        for image in ("![图][图一]\n[图一]: /tmp/1.png", "![图](<file:///tmp/1.png>)", "![图](图(一).png)"):
            text = f"# 练习\n## 第 1 题 <sub>qid 1</sub>\n看图 {image}\n- **A**. 甲\n- **B**. 乙\n**答案**：A"
            result = self.preview(text.encode()).json()
            self.assertTrue(result["issues"])
            self.assertEqual(self.commit(result).status_code, 422)

    def test_starter_drives_three_new_questions_with_distinct_modes(self):
        starter = self.client.post("/api/bank/imports/starter").json()
        self.commit(starter).raise_for_status()
        key = {"module": "资料分析", "topic": "增长率的比较基准"}
        bank = self.client.get("/api/bank/questions").json()["questions"]
        correct = {q["qid"]: q["answer"] for q in starter["questions"]}
        answers = {q["id"]: correct[q["qid"]] for q in bank}
        seen = set()
        for mode in ("independent", "assisted", "independent"):
            activity = self.client.post("/api/knowledge/practice", json=key).json()
            task = activity["task_id"]
            question, = self.client.get(f"/api/tasks/{task}").json()["task"]["questions"]
            self.assertNotIn("answer", question)
            self.assertNotIn(question["id"], seen)
            seen.add(question["id"])
            self.client.put(f"/api/tasks/{task}/submission",
                            json={"answers": {question["id"]: answers[question["id"]]}}).raise_for_status()
            self.client.put(f"/api/learning/practices/{task}/mode", json={"mode": mode}).raise_for_status()
        topics = self.client.get("/api/knowledge").json()["topics"]
        row, = [item for item in topics if item["module"] == key["module"] and item["topic"] == key["topic"]]
        self.assertEqual((row["available"], row["attempted"], row["correct"], row["assisted"]), (0, 2, 2, 1))
        self.assertEqual(self.client.post("/api/knowledge/practice", json=key).status_code, 409)


class StudyAppTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.root = Path(folder)
        self.dist = self.root / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("<html>学习工作台</html>")
        self.enterContext(patch.dict(os.environ, EXAM_WEB_DIST=str(self.dist),
                                     EXAM_DB_PATH=str(self.root / "study.sqlite3"), EXAM_SEED_DEMO="0"))

    def test_html_deep_links_and_api_statuses(self):
        from backend.study import create_study_app
        with TestClient(create_study_app()) as client:
            html = {"Accept": "text/html,application/xhtml+xml"}
            for url in ("/", "/practice/abc?question=q1", "/plan", "/knowledge", "/materials/m1", "/learning/"):
                result = client.get(url, headers=html)
                self.assertEqual(result.status_code, 200, url)
                self.assertIn("学习工作台", result.text)
            self.assertEqual(client.get("/api/tasks/today").json(), {"task": None})
            self.assertEqual(client.get("/api/missing", headers=html).json()["code"], "http_404")
            self.assertEqual(client.post("/api/tasks/today").status_code, 405)
            self.assertEqual(client.get("/practice/abc", headers={"Accept": "application/json"}).status_code, 404)
            self.assertEqual(client.get("/assets/missing.js", headers=html).status_code, 404)

    def test_assets_stay_in_dist_with_browser_mime_types(self):
        from backend.study import create_study_app
        private = self.root / "personal.txt"
        private.write_text("private")
        (self.dist / "escaped.js").symlink_to(private)
        with TestClient(create_study_app()) as client:
            for asset, mime in (("assets/worker.mjs", "text/javascript"), ("pdfjs/wasm/codec.wasm", "application/wasm"),
                                ("pdfjs/standard_fonts/f.ttf", "font/ttf"), ("pdfjs/cmaps/test.bcmap", "application/octet-stream")):
                file = self.dist / asset
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(b"asset")
                result = client.get("/" + asset)
                self.assertEqual(result.content, b"asset")
                self.assertEqual(result.headers["content-type"].split(";")[0], mime)
            for path in ("/escaped.js", "/%2e%2e/personal.txt", "/backend/main.py", "/.local-data/a",
                         "/.git/config", "/study.sqlite3", "/assets/%2e%2e/%2e%2e/personal.txt"):
                result = client.get(path, headers={"Accept": "text/html"})
                self.assertEqual(result.status_code, 404, path)
                self.assertNotIn("private", result.text)

    def test_missing_build_has_actionable_message(self):
        from backend.study import create_study_app
        with patch.dict(os.environ, EXAM_WEB_DIST=str(self.root / "missing")):
            with self.assertRaisesRegex(RuntimeError, "npm .*build"):
                create_study_app()

    def test_manual_start_checks_relocated_library_before_opening_a_default_database(self):
        from backend import study
        home = self.root / "home"
        runtime = home / "Library/Application Support/io.github.xiaoyuankele.exam-system/study"
        with patch.object(study, "ROOT", self.root), patch.object(Path, "home", return_value=home):
            with patch.dict(os.environ, EXAM_DB_PATH=""), patch.object(study, "create_app") as build:
                study.create_study_app()
                build.assert_called_once()
                (runtime / "records").mkdir(parents=True)
                with self.assertRaisesRegex(RuntimeError, "学习库位置校验失败"):
                    study.create_study_app()
                build.assert_called_once()
                self.assertFalse((self.root / "backend/data").exists())
            with TestClient(study.create_study_app()) as isolated:
                self.assertEqual(isolated.get("/api/tasks/today").json(), {"task": None})
