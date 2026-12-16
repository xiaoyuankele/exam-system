"""Claim one local transcription job per material and publish the result atomically."""

import json
import math
import os
import sqlite3
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from . import materials
from .exam_store import StoreError, _transaction


LOCAL = Path(__file__).resolve().parents[1] / ".local-data"
INTERRUPTED = "上次本地转写已中断，可重新转写或导入字幕。"


def _fail(db, token, message):
    db.execute("""
        UPDATE materials SET transcript_status = 'failed', error = ?, worker_pid = NULL,
            job_id = NULL, updated_at = ? WHERE job_id IS ? AND transcript_status = 'running'
    """, (message, materials._now(), token))


def _segments(raw):
    items = json.loads(raw)
    if not isinstance(items, list) or not items:
        raise ValueError("no speech")
    segments = []
    for item in items:
        start, text = item["position"], item["text"]
        if (type(start) not in (int, float) or not math.isfinite(start) or start < 0
                or not isinstance(text, str) or not text.strip()):
            raise ValueError("invalid segment")
        segments.append((start, text.strip()))
    return sorted(segments, key=lambda segment: segment[0])


class Transcriber:
    def __init__(self, path):
        self.path = path
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="local-transcription")
        self.lock = threading.Lock()
        self.process = None
        self.stopping = False
        self.jobs = set()
        with _transaction(path, write=True) as db:
            rows = db.execute("SELECT job_id, worker_pid FROM materials WHERE transcript_status='running'").fetchall()
            for row in rows:
                if row["job_id"] and row["worker_pid"]:
                    try:
                        os.kill(row["worker_pid"], 0)
                        continue
                    except ProcessLookupError:
                        pass
                    except PermissionError:
                        continue
                _fail(db, row["job_id"], INTERRUPTED)

    def start(self, material_id):
        python = Path(os.getenv("EXAM_AI_PYTHON") or LOCAL / "ai-runtime/bin/python")
        model = Path(os.getenv("EXAM_WHISPER_MODEL") or LOCAL / "models/whisper-small")
        with self.lock:
            if self.stopping:
                raise StoreError(409, "stopping", "服务正在关闭，请重启后重试。")
            with _transaction(self.path, write=True) as db:
                row = materials.info(db, material_id)
                materials.require_media(row)
                if row["transcript_status"] in ("running", "ready"):
                    return row
                token = uuid4().hex
                db.execute("""
                    UPDATE materials SET transcript_status = 'running', error = NULL, job_id = ?,
                        worker_pid = ?, updated_at = ? WHERE id = ?
                """, (token, os.getpid(), materials._now(), material_id))
                if not python.is_file() or not os.access(python, os.X_OK) or not model.is_dir():
                    _fail(db, token, "本地转写环境或模型未就绪，请稍后重试，也可手动录入或导入字幕。")
                    return materials.info(db, material_id)
                result = materials.info(db, material_id)
            self.jobs.add(token)
            self.pool.submit(self._run, token, material_id, python, model)
            return result

    def _run(self, token, material_id, python, model):
        try:
            original, row = materials.original(self.path, material_id)
            if row["job_id"] != token:
                return
            worker = Path(__file__).with_name("transcribe_worker.py")
            with self.lock:
                if self.stopping:
                    return
                self.process = subprocess.Popen(
                    [str(python), "-I", str(worker), str(model), str(original),
                     *(["--analysis"] if row["module"] == "资料分析" else [])],
                    env={**os.environ, "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1"},
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                )
            output, _ = self.process.communicate()
            if self.process.returncode != 0:
                raise OSError("worker stopped")
            segments = _segments(output)
            with _transaction(self.path, write=True) as db:
                latest = materials.info(db, material_id)
                # A manual transcript saved while the model ran has precedence.
                if latest["job_id"] == token:
                    materials.write_revision(db, latest, "machine", segments)
        except (OSError, ValueError, TypeError, KeyError, OverflowError, StoreError, sqlite3.Error):
            with _transaction(self.path, write=True) as db:
                _fail(db, token, INTERRUPTED if self.stopping else
                      "本地转写未完成，请检查原件、声音和模型后重试，或手动导入字幕。")
        finally:
            with self.lock:
                self.process = None
                if not self.stopping:
                    self.jobs.discard(token)

    def close(self):
        with self.lock:
            self.stopping = True
            if self.process and self.process.poll() is None:
                self.process.kill()
        self.pool.shutdown(wait=True, cancel_futures=True)
        if self.jobs:
            with _transaction(self.path, write=True) as db:
                for token in self.jobs:
                    _fail(db, token, INTERRUPTED)
