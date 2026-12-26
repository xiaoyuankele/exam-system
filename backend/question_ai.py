"""Local-first page extraction with one durable billing claim per request ID."""

import os
import time
from collections import OrderedDict
from decimal import Decimal, InvalidOperation
from threading import Lock

from . import exam_store, page_ocr, question_parser, question_provider as providers
from .exam_store import StoreError, _transaction
from .material_questions import require_pdf
from .trash_state import generation


def _config():
    spec = providers.TASKS[providers.TASK]
    key = os.getenv(spec.key_env, "").strip()
    value = os.getenv("EXAM_AI_BUDGET_CNY", "").strip()
    try:
        money = Decimal(value) if value else None
        if money is not None and (not money.is_finite() or not 0 <= money <= 10**9):
            raise ValueError
        limit = None if money is None else int(money * 1000000)
    except (ValueError, InvalidOperation, OverflowError):
        return spec, key, 0, "预算配置无效，云端提取已关闭。"
    if not key or not key.isascii() or not key.isprintable() or " " in key:
        return spec, "", limit, "未配置有效的百炼密钥，可继续使用本机提取。"
    if not spec.supports_images or not spec.supports_json or spec.adapter not in providers.ADAPTERS:
        return spec, key, limit, "当前模型不支持本任务所需的图像和结构化输出。"
    return spec, key, limit, ""


def _usage(db):
    return db.execute("""
        SELECT count(*) AS calls, coalesce(sum(input_tokens),0) AS inputs,
               coalesce(sum(output_tokens),0) AS outputs, coalesce(sum(cost_micros),0) AS cost,
               coalesce(sum(reserved_micros),0) AS held
        FROM extraction_calls WHERE dispatched=1
    """).fetchone()


def _budget(usage, limit, spec):
    if limit is not None and usage["cost"] + usage["held"] + spec.micros(providers.MAX_INPUT, providers.MAX_OUTPUT) > limit:
        return "剩余预算不足以预留本次费用，未调用云端。"
    return ""


def status(path):
    spec, key, limit, error = _config()
    with _transaction(path) as db:
        usage = _usage(db)
    error = error or _budget(usage, limit, spec)
    notice = error or "仅经确认发送选中单页图像和本页识别文字，调用按量计费。"
    if usage["held"]:
        notice += "有调用尚未确认用量，已暂留相应预算。"
    return {"provider": spec.provider, "model": spec.model, "configured": bool(key),
            "available": not error, "local_engine": page_ocr.engine(), "notice": notice,
            "usage": {"calls": usage["calls"], "input_tokens": usage["inputs"], "output_tokens": usage["outputs"],
                      "cost_cny": usage["cost"]/1000000, "limit_cny": None if limit is None else limit/1000000}}


def _charge(response, spec):
    usage = response["usage"]
    values = [usage["prompt_tokens"], usage["completion_tokens"]]
    if not all(type(v) is int and 0 <= v <= maximum for v, maximum in zip(values, (providers.MAX_INPUT, providers.MAX_OUTPUT))):
        raise ValueError("invalid token counts")
    return (*values, spec.micros(*values))


def _reserve(db, request_id, material_id, page, mode, spec, limit, ready):
    prior = db.execute("SELECT * FROM extraction_calls WHERE request_id=?", (request_id,)).fetchone()
    if prior:
        if (prior["material_id"], prior["page"], prior["mode"]) != (material_id, page, mode):
            raise StoreError(409, "request_conflict", "该请求编号已用于其他讲义、页码或模式。")
        return "replay", ""
    reason = _budget(_usage(db), limit, spec) if ready else ""
    dispatch = ready and not reason
    reserve = spec.micros(providers.MAX_INPUT, providers.MAX_OUTPUT) if dispatch else 0
    db.execute("""
        INSERT INTO extraction_calls(request_id, material_id, page, mode, task, provider, model,
                                     prompt_version, state, created_at, dispatched, reserved_micros)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    """, (request_id, material_id, page, mode, providers.TASK,
          spec.provider if mode == "cloud" else "local", spec.model if mode == "cloud" else "",
          providers.PROMPT_VERSION, "running" if dispatch else "local", exam_store.utc_now().isoformat(),
          int(dispatch), reserve))
    return ("send" if dispatch else "local"), reason


class Extractor:
    """Only metadata survives restart. Never re-dispatch to recreate a lost preview."""

    def __init__(self, path):
        self.path = path
        self.recent = OrderedDict()
        self.lock = Lock()

    def extract(self, material_id, page, mode, consent, request_id):
        start = time.monotonic()
        identity = (material_id, page, mode)
        with _transaction(self.path) as db:
            require_pdf(db, material_id, page)
            cycle = generation(db, "material", material_id)
        with self.lock:
            if request_id in self.recent:
                prior, result = self.recent[request_id]
                if prior != identity:
                    raise StoreError(409, "request_conflict", "请为不同的提取操作使用新请求编号。")
                return result
        original, text = page_ocr.source(self.path, material_id, page)
        candidates = question_parser.parse(text)
        engine, notices, image = "PDF 文本层", [], None
        if not candidates and (len(text) < 80 or "例题" in text):
            text, engine, figure, image, notices = page_ocr.recognize(original, page, text)
            candidates = question_parser.parse(text, figure)
        spec, key, limit, error = _config()
        if mode == "cloud":
            if not consent:
                raise StoreError(422, "consent_required", "请先确认发送范围和计费方式。")
            if not error and len(text.encode()) > 32768:
                error = "本页识别文字过长，未发送云端。"
            if not error and not image:
                try:
                    image = page_ocr.render(original, page)
                except page_ocr.FAILURES:
                    error = "单页图像生成失败，未发送云端。"
            if error:
                notices.append(error)
        with _transaction(self.path, write=True) as db:
            require_pdf(db, material_id, page)
            if generation(db, "material", material_id) != cycle:
                raise StoreError(409, "stale_material", "资料状态已变化，请重新打开后提取。")
            action, reason = _reserve(db, request_id, material_id, page, mode, spec, limit,
                                      mode == "cloud" and not error)
        if reason:
            notices.append(reason)
        state = "local"
        charge = None
        if action == "replay":
            if mode == "cloud":
                notices.append("已处理过该请求编号，未再次调用云端，显示本机结果。")
        elif action == "send":
            try:
                response = providers.ADAPTERS[spec.adapter](spec.model, key, image, text)
                charge = _charge(response, spec)
                choice, = response["choices"]
                if choice.get("finish_reason") != "stop":
                    raise ValueError("incomplete response")
                candidates = question_parser.checked_candidates(choice["message"]["content"], text, candidates, key)
                engine, state = spec.model, "verified"
            except Exception:
                # Never surface vendor exception details, credentials, or response bodies.
                state = "invalid" if charge else "unconfirmed"
                notices.append("云端提取未完成或未通过原文核对，保留本机结果。")
        if not candidates:
            notices.append("未发现明确例题，可对照原页手动补录。")
        result = {"page": page, "engine": engine, "notice": "".join(notices), "candidates": candidates}
        if action != "replay":
            with _transaction(self.path, write=True) as db:
                db.execute("""
                    UPDATE extraction_calls SET state=?, elapsed_ms=?, input_tokens=?, output_tokens=?, cost_micros=?,
                        reserved_micros=CASE WHEN ? THEN 0 ELSE reserved_micros END WHERE request_id=?
                """, (state, round((time.monotonic()-start)*1000), *(charge or (0,0,0)), charge is not None, request_id))
            with self.lock:
                self.recent[request_id] = identity, result
                if len(self.recent) > 32:
                    self.recent.popitem(last=False)
        with _transaction(self.path) as db:
            require_pdf(db, material_id, page)
            if generation(db, "material", material_id) != cycle:
                raise StoreError(409, "stale_material", "资料状态已变化，请重新打开后提取。")
        return result
