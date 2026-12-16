import io
import json
import hashlib
import os
import sqlite3
import sys
import time
import unittest
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from pypdf import PdfWriter

from backend.main import create_app
from backend import materials
from backend.tests.test_learning import ARCHIVE, ENTRY


ROOT = "/api/materials"


def wav():
    data = io.BytesIO()
    with wave.open(data, "wb") as output:
        output.setparams((1, 2, 8000, 0, "NONE", ""))
        output.writeframes(bytes(48000))
    return data.getvalue()


class MaterialTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.path = Path(folder) / "study.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.path, seed_demo=False)))

    def ok(self, response):
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()

    def upload(self, filename, content, **params):
        return self.client.post(ROOT, params={"filename": filename, "module": "资料分析", **params}, content=content)

    def test_stream_duplicate_range_and_reopen(self):
        data = wav()
        material = self.ok(self.upload("录音.wav", iter([data[:5], data[5:]])))
        self.assertEqual((material["kind"], material["title"], material["size"]), ("audio", "录音", len(data)))
        url = f"{ROOT}/{material['id']}"
        self.assertEqual(self.client.put(url + "/position", json={"position": 1.25}).status_code, 204)
        duplicate = self.ok(self.upload("复制.wav", data))
        self.assertEqual((duplicate["id"], duplicate["position"]), (material["id"], 1.25))
        with TestClient(create_app(self.path, False)) as reopened:
            self.assertEqual(len(self.ok(reopened.get(ROOT))["materials"]), 1)
            self.assertEqual(self.ok(reopened.get(url))["material"]["position"], 1.25)
            part = reopened.get(material["url"], headers={"Range": "bytes=450-749"})
            self.assertEqual((part.status_code, part.content), (206, data[450:750]))
            self.assertEqual(part.headers["content-range"], f"bytes 450-749/{len(data)}")
            self.assertEqual(reopened.get(material["url"], headers={"Range": "bytes=90000-"}).status_code, 416)

    def test_pdf_blank_pages_retain_positions_and_bookmarks_are_scoped(self):
        writer = PdfWriter()
        for _ in range(3):
            writer.add_blank_page(width=800, height=600)
        raw = io.BytesIO()
        writer.write(raw)
        material = self.ok(self.upload("讲义.pdf", raw.getvalue()))
        url = f"{ROOT}/{material['id']}"
        detail = self.ok(self.client.get(url))
        self.assertEqual([p["position"] for p in detail["segments"]], [1, 2, 3])
        self.assertEqual(self.client.put(url + "/position", json={"position": 4}).status_code, 422)
        self.assertEqual(self.client.put(url + "/position", json={"position": 2.5}).status_code, 422)
        self.assertEqual(self.client.put(url + "/position", json={"position": 3}).status_code, 204)
        mark = {"position": 2, "note": "这里的基数是什么？", "concept_id": None}
        mark_url = url + "/bookmarks/" + str(uuid4())
        self.assertEqual(self.client.put(mark_url, json={**mark, "concept_id": str(uuid4())}).status_code, 404)
        for _ in range(2):
            self.assertEqual(self.client.put(mark_url, json=mark).status_code, 204)
        self.assertEqual(len(self.ok(self.client.get(url))["bookmarks"]), 1)
        self.assertEqual(self.client.delete(mark_url).status_code, 204)
        self.assertEqual(self.ok(self.client.get(url))["bookmarks"], [])

    def test_transcript_formats_versions_and_original(self):
        data = wav()
        material = self.ok(self.upload("讲解.wav", data))
        url = f"{ROOT}/{material['id']}"
        def put(text, base_revision):
            return self.client.put(url + "/transcript", json={"text": text, "base_revision": base_revision})
        srt = "1\r\n00:00:00,125 --> 00:00:01,000\r\n基期\r\n\r\n2\r\n00:00:01,500 --> 00:00:02,100\r\n现期"
        first = self.ok(put(srt, 0))
        self.assertEqual((first["transcript_source"], first["segment_count"]), ("manual", 2))
        self.assertEqual([r["position"] for r in self.ok(self.client.get(url))["segments"]], [.125, 1.5])
        vtt = "WEBVTT\n\n示例\n00:01.250 --> 00:02.900 align:center\n先看分母\n再看分子"
        self.ok(put(vtt, 1))
        self.assertEqual(self.ok(self.client.get(url))["segments"],
                         [{"position": 1.25, "text": "先看分母\n再看分子"}])
        self.assertEqual(put("00:03.000 --> 00:01.000\n无效", 2).status_code, 422)
        self.assertEqual(put("  ", 2).status_code, 422)
        self.ok(put("本人整理的笔记", 2))
        self.ok(put("本人整理的笔记", 2))
        self.assertEqual(self.client.get(material["url"]).content, data)
        with sqlite3.connect(self.path) as db:
            versions = db.execute("SELECT raw_text FROM material_transcripts ORDER BY revision").fetchall()
        self.assertEqual(versions, [(srt,), (vtt,), ("本人整理的笔记",)])

    def test_local_worker_failure_retry_concurrency_and_manual_protection(self):
        material = self.ok(self.upload("课程.wav", wav()))
        base = f"{ROOT}/{material['id']}"
        trigger = base + "/transcribe"
        folder = self.path.parent
        runtime = folder / "python"
        model = folder / "model"
        with patch.dict(os.environ, EXAM_AI_PYTHON=str(runtime), EXAM_WHISPER_MODEL=str(model)):
            missing = self.ok(self.client.post(trigger))
            self.assertEqual(missing["transcript_status"], "failed")
            self.assertTrue(missing["error"])
            model.mkdir()
            runtime.write_text(f"""#!{sys.executable}
import json, os, sys, time
from pathlib import Path
assert os.environ["HF_HUB_OFFLINE"] == "1"
with Path(__file__).with_name("calls").open("a") as out:
    out.write("x")
time.sleep(0.15)
print(json.dumps([{{"position": 0.25, "text": "课程开始"}}]))
""")
            runtime.chmod(0o700)
            with ThreadPoolExecutor(max_workers=3) as pool:
                values = list(pool.map(lambda _: self.ok(self.client.post(trigger)), range(3)))
            self.assertTrue(all(value["transcript_status"] in ("running", "ready") for value in values))
            for _ in range(150):
                detail = self.ok(self.client.get(base))
                if detail["material"]["transcript_status"] != "running":
                    break
                time.sleep(.02)
            self.assertEqual(detail["material"]["transcript_source"], "machine", detail)
            self.assertEqual(detail["segments"], [{"position": .25, "text": "课程开始"}])
            self.assertEqual(detail["material"]["transcript_revision"], 1)
            stale = self.client.put(base + "/transcript", json={"text": "旧草稿", "base_revision": 0})
            self.assertEqual(stale.status_code, 409)
            correction = self.ok(self.client.put(base + "/transcript", json={"text": "手动校正", "base_revision": 1}))
            self.assertEqual(correction["transcript_revision"], 2)
            self.assertEqual(self.ok(self.client.post(trigger))["transcript_source"], "manual")
            self.assertEqual((folder / "calls").read_text(), "x")

    def test_text_positions_bookmark_backlinks_and_cross_material_writes(self):
        text = self.ok(self.upload("笔记.md", "\ufeff第一段\n\n第二段".encode()))
        other = self.ok(self.upload("资料.txt", "另一份讲义".encode()))
        url = f"{ROOT}/{text['id']}"
        self.assertEqual(self.ok(self.client.get(url))["segments"], [
            {"position": 1, "text": "第一段"}, {"position": 2, "text": "第二段"},
        ])
        self.assertEqual(self.ok(self.client.get(ROOT))["materials"][0]["id"], text["id"])
        pre = self.ok(self.client.post("/api/learning/imports/preview", json={**ARCHIVE, "entries": [ENTRY]}))
        self.ok(self.client.post(f"/api/learning/imports/{pre['id']}/commit"))
        concept_id = self.ok(self.client.get("/api/learning"))["concepts"][0]["id"]
        key = str(uuid4())
        mark = {"position": 2, "note": "要用整体作分母", "concept_id": concept_id}
        self.assertEqual(self.client.put(url + "/bookmarks/" + key, json=mark).status_code, 204)
        self.assertEqual(self.ok(self.client.get(ROOT))["materials"][0]["id"], text["id"])
        wrong = f"{ROOT}/{other['id']}/bookmarks/{key}"
        self.assertEqual(self.client.put(wrong, json={**mark, "position": 1}).status_code, 409)
        self.client.delete(wrong).raise_for_status()
        self.assertEqual(self.ok(self.client.get(url))["bookmarks"], [{**mark, "id": key}])
        ref, = self.ok(self.client.get("/api/learning"))["concepts"][0]["material_bookmarks"]
        self.assertEqual((ref["material_id"], ref["position"], ref["note"]), (text["id"], 2, mark["note"]))
        self.client.delete(url + "/bookmarks/" + key).raise_for_status()
        self.assertFalse(self.ok(self.client.get("/api/learning"))["concepts"][0]["material_bookmarks"])

    def test_invalid_files_and_partial_writes_leave_the_library_intact(self):
        original = self.ok(self.upload("原件.md", b"original"))
        for name, data in [("missing.pdf", b"%PDF-"), ("invalid.wav", b"bad"), ("invalid.mp4", b"bad"),
                           ("binary.txt", b"\x80"), ("empty.md", b"   "), ("nothing.pdf", b"")]:
            with self.subTest(name=name):
                self.assertEqual(self.upload(name, data).status_code, 422)
        with patch("backend.materials.os.replace", side_effect=OSError("disk full")):
            self.assertEqual(self.upload("新文件.txt", b"new file").status_code, 507)
        self.assertEqual([r["id"] for r in self.ok(self.client.get(ROOT))["materials"]], [original["id"]])
        self.assertEqual(self.client.get(original["url"]).content, b"original")
        self.assertEqual(len(list(materials.directory(self.path).iterdir())), 1)

    def test_parallel_uploads_and_database_isolation(self):
        data = "中文内容".encode()
        with ThreadPoolExecutor(max_workers=4) as pool:
            items = list(pool.map(lambda i: self.ok(self.upload(f"文档{i}.txt", data)), range(4)))
        self.assertEqual(len({r["id"] for r in items}), 1)
        item = items[0]
        other_path = self.path.with_name("separate.sqlite3")
        with TestClient(create_app(other_path, False)) as other:
            self.assertEqual(other.get(item["url"]).status_code, 404)
            copied = self.ok(other.post(ROOT, params={"filename": "讲义.txt"}, content=data))
            self.assertNotEqual(item["id"], copied["id"])
            original, _ = materials.original(self.path, item["id"])
            original.unlink()
            self.assertEqual(self.client.get(item["url"]).status_code, 404)
            self.assertEqual(other.get(copied["url"]).content, data)
            restored = self.ok(self.upload("新名称.txt", data))
            self.assertEqual(restored["id"], item["id"])
            self.assertEqual(self.client.get(restored["url"]).content, data)

    def test_restart_recovers_interrupted_job_and_preserves_manual_edits(self):
        media = self.ok(self.upload("录音.wav", wav()))
        url = f"{ROOT}/{media['id']}"
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE materials SET transcript_status='running', worker_pid=NULL, job_id=NULL")
        with TestClient(create_app(self.path, False)) as reopened:
            stopped = self.ok(reopened.get(url))["material"]
            self.assertEqual(stopped["transcript_status"], "failed")
            self.assertIn("中断", stopped["error"])
            self.ok(reopened.put(url + "/transcript", json={"text": "自己核对后的原文", "base_revision": 0}))
        self.assertEqual(self.ok(self.client.get(url))["segments"][0]["text"], "自己核对后的原文")

    def test_slow_worker_cannot_replace_a_newer_manual_transcript(self):
        item = self.ok(self.upload("正在听.wav", wav()))
        base = ROOT + "/" + item["id"]
        runtime = self.path.parent / "slow"
        runtime.write_text(f"""#!{sys.executable}
import time
from pathlib import Path
Path(__file__).with_name("started").touch()
time.sleep(.3)
print('[{{"position":0,"text":"old automatic transcript"}}]')
""")
        runtime.chmod(0o700)
        with patch.dict(os.environ, EXAM_AI_PYTHON=str(runtime), EXAM_WHISPER_MODEL=str(self.path.parent)):
            self.assertEqual(self.ok(self.client.post(base + "/transcribe"))["transcript_status"], "running")
            for _ in range(100):
                if (self.path.parent / "started").exists():
                    break
                time.sleep(.02)
            self.assertTrue((self.path.parent / "started").exists())
            self.ok(self.client.put(base + "/transcript", json={"text": "本人听写", "base_revision": 0}))
            self.client.app.state.transcriber.pool.submit(lambda: None).result(timeout=5)
            result = self.ok(self.client.get(base))
            self.assertEqual(result["material"]["transcript_source"], "manual")
            self.assertEqual(result["segments"], [{"position": 0, "text": "本人听写"}])

    def test_stale_transcript_replay_cannot_overwrite_newer_correction(self):
        media = self.ok(self.upload("课程.wav", wav()))
        url = ROOT + "/" + media["id"] + "/transcript"
        with TestClient(create_app(self.path, False)) as second:
            first = {"text": "第一个窗口", "base_revision": 0}
            self.assertEqual(self.client.put(url, json=first).status_code, 200)
            conflict = second.put(url, json={"text": "第二个窗口", "base_revision": 0})
            self.assertEqual(conflict.status_code, 409)
            newer = {"text": "第二个窗口", "base_revision": 1}
            self.assertEqual(self.ok(second.put(url, json=newer))["transcript_revision"], 2)
            self.assertEqual(self.client.put(url, json=first).status_code, 409)
            self.assertEqual(self.ok(second.put(url, json=newer))["transcript_revision"], 2)
        self.assertEqual(self.client.put(url, json={"text": "未读取版本"}).status_code, 422)
        detail = self.ok(self.client.get(ROOT + "/" + media["id"]))
        self.assertEqual(detail["segments"][0]["text"], "第二个窗口")

    def test_truncated_wav_cannot_publish_first_decodable_chunk(self):
        stream = io.BytesIO()
        with wave.open(stream, "wb") as sound:
            sound.setparams((1, 2, 16000, 0, "NONE", ""))
            sound.writeframes(bytes(307422 - 44))
        truncated = stream.getvalue()[:61484]
        self.assertEqual(self.upload("截断.wav", truncated).status_code, 422)
        # The inner data chunk may still claim more bytes even when RIFF was patched.
        adjusted = truncated[:4] + (len(truncated) - 8).to_bytes(4, "little") + truncated[8:]
        self.assertEqual(self.upload("截断.wav", adjusted).status_code, 422)
        self.assertEqual(self.ok(self.client.get(ROOT))["materials"], [])

    def test_media_duration_limits_progress_bookmarks_and_cue_positions(self):
        media = self.ok(self.upload("讲义.wav", wav()))
        base = ROOT + "/" + media["id"]
        self.assertEqual(self.client.put(base + "/position", json={"position": 3600}).status_code, 422)
        self.assertAlmostEqual(media["duration_seconds"], 3)
        self.assertEqual(media["transcript_revision"], 0)
        self.assertEqual(self.client.put(base + "/position", json={"position": 3.0000000001}).status_code, 204)
        mark = base + "/bookmarks/" + str(uuid4())
        self.assertEqual(self.client.put(mark, json={"position": 3600, "note": "越界"}).status_code, 422)
        self.assertEqual(self.client.put(mark, json={"position": 2.9999, "note": "结束"}).status_code, 204)
        invalid = {"text": "01:00:00,000 --> 01:00:02,000\n越界", "base_revision": 0}
        self.assertEqual(self.client.put(base + "/transcript", json=invalid).status_code, 422)
        detail = self.ok(self.client.get(base))
        self.assertEqual(detail["material"]["position"], 3)
        self.assertEqual(detail["material"]["transcript_revision"], 0)

    def test_009_upgrade_backfills_duration_without_replacing_prior_captions(self):
        path = self.path.with_name("legacy.sqlite3")
        audio = wav()
        digest = hashlib.sha256(audio).hexdigest()
        materials.directory(path).mkdir()
        (materials.directory(path) / (digest + ".wav")).write_bytes(audio)
        migrations = Path(__file__).resolve().parents[1] / "migrations"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            for version in range(1, 10):
                db.executescript(next(migrations.glob(f"{version:03d}_*.sql")).read_text())
                db.execute("INSERT INTO schema_migrations VALUES (?)", (version,))
            db.execute("""
                INSERT INTO materials (id, digest, title, module, filename, mime, kind, size,
                    position, updated_at, revision, transcript_status)
                VALUES ('old', ?, '旧录音', '常识', '讲义.wav', 'audio/wav', 'audio', ?,
                        1.25, '2026-12-15T03:00:00Z', 1, 'ready')
            """, (digest, len(audio)))
            db.execute("""
                INSERT INTO material_transcripts VALUES
                    ('old', 1, 'manual', '旧字幕', '2026-12-15T03:00:00Z', 1)
            """)
            db.execute("INSERT INTO material_segments VALUES ('old', 1, 0, 0, '旧字幕')")
        for _ in range(2):
            with TestClient(create_app(path, False)) as reopened:
                detail = self.ok(reopened.get(ROOT + "/old"))
                item = detail["material"]
                self.assertEqual((item["duration_seconds"], item["position"], item["transcript_revision"]), (3, 1.25, 1))
                self.assertEqual(detail["segments"], [{"position": 0, "text": "旧字幕"}])
                self.assertEqual(reopened.put(ROOT + "/old/position", json={"position": 5}).status_code, 422)

    def test_offline_worker_uses_fixed_hint_only_for_analysis(self):
        runtime = self.path.parent / "worker"
        runtime.write_text(f"""#!{sys.executable}
import sys, json, runpy
from pathlib import Path
from types import SimpleNamespace
class FakeModel:
    def __init__(self, path, **kwargs):
        assert kwargs == {{"device":"cpu", "compute_type":"int8", "local_files_only":True}}
    def transcribe(self, original, **options):
        Path(__file__).with_name('options').write_text(json.dumps(options))
        return [SimpleNamespace(start=0.125, text="机器量")], None
sys.modules['faster_whisper'] = SimpleNamespace(WhisperModel=FakeModel)
sys.argv = sys.argv[2:]
runpy.run_path(sys.argv[0], run_name="__main__")
""")
        runtime.chmod(0o700)
        with patch.dict(os.environ, EXAM_AI_PYTHON=str(runtime), EXAM_WHISPER_MODEL=str(self.path.parent)):
            for module, data in [("资料分析", wav()), ("常识判断", wav()[:-2] + b"\x01\x00")]:
                media = self.ok(self.upload("资料分析任意文件名.wav", data, module=module))
                url = ROOT + "/" + media["id"]
                self.ok(self.client.post(url + "/transcribe"))
                self.client.app.state.transcriber.pool.submit(lambda: None).result(timeout=6)
                options = json.loads((self.path.parent / "options").read_text())
                expected = {"language": "zh", "beam_size": 3}
                if module == "资料分析":
                    expected["initial_prompt"] = "以下是公务员考试资料分析课，涉及基期量、现期量、增长量、增长率、比重、平均数、倍数。"
                self.assertEqual(options, expected)
                self.assertEqual(self.ok(self.client.get(url))["segments"][0]["text"], "机器量")
