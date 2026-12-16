"""Optional, offline MLX selection of grounded follow-up questions."""

import json
import os
import re
import sqlite3
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from . import bank_store, exam_store, knowledge, objective, review
from .bank_parser import IMAGE_MARKER
from .exam_store import StoreError, _transaction, exam_transaction


ROOT = Path(__file__).resolve().parents[1] / ".local-data"
INTERRUPTED = "本机辅学已中断，规则复盘已保留，可以重试。"
UNAVAILABLE = "本机模型或运行环境未就绪，规则复盘可以继续使用。"
FAILED = "本机追问未通过核对或生成失败，规则复盘已保留，可以重试。"


def _runtime():
    python = Path(os.getenv("EXAM_AI_PYTHON") or ROOT / "ai-runtime/bin/python")
    model = Path(os.getenv("EXAM_REVIEW_MODEL") or ROOT / "models/qwen3-1.7b")
    return python, model


def available():
    python, model = _runtime()
    return (python.is_file() and os.access(python, os.X_OK) and model.is_dir()
            and (model / "config.json").is_file() and (model / "tokenizer.json").is_file()
            and any(model.glob("model*.safetensors")))


def _excerpt(text, limit):
    clean = " ".join(IMAGE_MARKER.sub(" ", text).split())[:limit]
    if re.search(r"[<>\x00-\x1f�]|https?://|忽略.*(?:指令|规则|提示)|系统提示|(?:运行|执行)命令|"
                 r"ignore.*instructions|\[/?INST\]|(?:system|assistant|developer)\s*[:：]", clean, re.I):
        return ""
    return clean


def _choices(stem, selected, correct, options, notes, recall, kind):
    """Only factual quotations and neutral questions can reach the UI."""
    anchor = _excerpt(stem, 36).strip("，。！？：、")
    questions = [recall] if recall else []
    if kind in objective.COMBINATIONS:
        focus = sorted(set(selected or "") ^ set(correct)) or sorted(correct)
        questions.append(f"逐项核对选项 {'、'.join(focus)}，分别能从材料中找到什么依据？")
    elif selected and selected != correct:
        questions.append(f"把选项 {selected} 和 {correct} 分别代回题干，哪一处能区分它们？")
    if notes:
        questions.append(f"对照你写的「{notes[0][:28]}」，原题中哪一句能验证这个判断？")
    if anchor:
        questions.append(f"回到题干「{anchor}」，你先找的是哪一条限制条件？")
    if options.get(correct):
        questions.append(f"参考选项中的「{options[correct][:24]}」需要满足什么条件？")
    questions.append("如果把题干里的一个条件反过来，你会从哪一步重新判断？")
    return questions[:3]


def _requests(db, attempt_id):
    row = db.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    answers = json.loads(row["answers_json"])
    snapshot = {q["id"]: q for q in json.loads(row["grading_snapshot_json"])["questions"]}
    notes = review._notes(db, row["task_id"])
    selected = db.execute("""
        SELECT i.question_id, i.signals_json, d.payload, b.explanation, m.document_json, c.module, c.topic
        FROM review_items i
        JOIN question_versions q ON q.id = i.question_id
        LEFT JOIN question_classifications c ON c.question_key = q.question_key
        LEFT JOIN task_decisions d ON d.question_id = i.question_id AND d.task_id = ?
        LEFT JOIN bank_versions b ON b.question_id = i.question_id
        LEFT JOIN bank_materials m ON m.version_id = b.material_version_id
        WHERE i.attempt_id = ? ORDER BY i.priority
    """, (row["task_id"], attempt_id))
    items = []
    for item in selected:
        qid = item["question_id"]
        question = snapshot[qid]
        if question.get("question_type") == "written":
            continue
        decision = json.loads(item["payload"] or "{}")
        written = [decision.get("note", ""), *(text for _, text in notes[qid])]
        written = [s for note in written if (s := _excerpt(note, 100))][:3]
        options = {o["id"]: _excerpt(o["text"], 100) for o in question["options"][:8]}
        stem = _excerpt(question["stem"], 400)
        correct = question["correct_option_id"]
        kind = question.get("question_type", "single")
        if not (stem or written or any(options.values())):
            continue
        recall = None
        if any(g["module"] == item["module"] and item["topic"] in g["topics"] for g in bank_store.outline()):
            recall = knowledge._prompts().get(item["topic"], {}).get("question")
        choices = _choices(stem, answers.get(qid), correct, options, written, recall, kind)
        if len(choices) < 2:
            continue
        items.append({
            "question_id": qid, "candidates": choices,
            "context": {
                "stem": stem, "options": options, "question_type": kind,
                "selected": answers.get(qid), "correct": correct,
                "material": _excerpt(json.loads(item["document_json"] or "{}").get("text", ""), 450),
                "explanation": _excerpt(item["explanation"] or question.get("explanation", ""), 350),
                "notes": written, "signals": json.loads(item["signals_json"]),
            },
        })
        if len(items) == 3:
            break
    return items


def _validate(raw, items):
    answers = json.loads(raw)
    if not isinstance(answers, list) or not answers or len(answers) != len(items):
        raise ValueError("invalid coverage")
    prompts = []
    for answer, item in zip(answers, items):
        if (not isinstance(answer, dict) or set(answer) != {"question_id", "prompt"}
                or answer["question_id"] != item["question_id"] or answer["prompt"] not in item["candidates"]):
            raise ValueError("unverified question or prompt")
        prompts.append((answer["prompt"], item["question_id"]))
    return prompts


def _fail(db, attempt_id, message):
    db.execute("""
        UPDATE attempt_reviews SET status='failed', error=?, worker_pid=NULL, job_id=NULL
        WHERE attempt_id = ?
    """, (message, attempt_id))


class ReviewService:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="local-review")
        self.jobs = set()
        self.process = None
        self.stopping = False
        with _transaction(path, write=True) as db:
            for row in db.execute("SELECT * FROM attempt_reviews WHERE status = 'running'").fetchall():
                if row["worker_pid"] and row["job_id"]:
                    try:
                        os.kill(row["worker_pid"], 0)
                        continue
                    except ProcessLookupError:
                        pass
                    except PermissionError:
                        continue
                _fail(db, row["attempt_id"], INTERRUPTED)

    def start(self, attempt_id, mode):
        token = None
        with self.lock:
            if self.stopping:
                raise StoreError(409, "stopping", "服务正在关闭，请重启后再试。")
            with exam_transaction(self.path) as (db, _):
                saved = review.prepare(db, attempt_id)
                if (mode == "local" and saved["source"] != "local" and saved["status"] != "running"
                        and db.execute("SELECT 1 FROM attempts WHERE id=? AND max_score > 0", (attempt_id,)).fetchone()):
                    if not available():
                        _fail(db, attempt_id, UNAVAILABLE)
                    elif items := _requests(db, attempt_id):
                        token = uuid4().hex
                        db.execute("""
                            UPDATE attempt_reviews SET status='running', job_id=?, worker_pid=?, error=NULL
                            WHERE attempt_id = ?
                        """, (token, os.getpid(), attempt_id))
                    else:
                        _fail(db, attempt_id, "缺少可核对的文字依据，请回看原题和个人记录。")
            result = exam_store.attempt(self.path, attempt_id)
            if token:
                self.jobs.add(token)
                self.pool.submit(self._run, token, attempt_id, items, *_runtime())
            return result

    def _run(self, token, attempt_id, items, python, model):
        prompts = None
        try:
            worker = Path(__file__).with_name("review_worker.py")
            env = {k: os.environ[k] for k in ("PATH", "LANG", "TMPDIR", "HOME") if k in os.environ}
            env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                       TOKENIZERS_PARALLELISM="false", DO_NOT_TRACK="1")
            with self.lock:
                if self.stopping:
                    return
                self.process = subprocess.Popen(
                    [str(python), "-I", str(worker), str(model.resolve(strict=True))],
                    env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                )
            try:
                output, _ = self.process.communicate(json.dumps(items, ensure_ascii=False).encode(), timeout=120)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.communicate()
                raise
            if self.process.returncode == 0:
                prompts = _validate(output, items)
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            pass
        finally:
            with self.lock:
                self.process = None
                with _transaction(self.path, write=True) as db:
                    claimed = db.execute("SELECT 1 FROM attempt_reviews WHERE attempt_id=? AND job_id=?",
                                         (attempt_id, token)).fetchone()
                    if claimed and prompts and not self.stopping:
                        db.executemany("""
                            UPDATE review_items SET ai_prompt=? WHERE question_id=? AND attempt_id=?
                        """, [(prompt, qid, attempt_id) for prompt, qid in prompts])
                        db.execute("""
                            UPDATE attempt_reviews SET status='ready', source='local', error=NULL,
                                summary=summary || ?, job_id=NULL, worker_pid=NULL WHERE attempt_id=?
                        """, (f"本机模型为其中 {len(prompts)} 题选出了追问。", attempt_id))
                    elif claimed:
                        _fail(db, attempt_id, INTERRUPTED if self.stopping else FAILED)
                self.jobs.discard(token)

    def close(self):
        with self.lock:
            self.stopping = True
            if self.process and self.process.poll() is None:
                self.process.kill()
        self.pool.shutdown(wait=True, cancel_futures=True)
        with _transaction(self.path, write=True) as db:
            for token in self.jobs:
                row = db.execute("SELECT attempt_id FROM attempt_reviews WHERE job_id=?", (token,)).fetchone()
                if row:
                    _fail(db, row["attempt_id"], INTERRUPTED)
