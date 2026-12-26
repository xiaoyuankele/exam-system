"""Confirmed lecture examples, personal publication and version-pinned exercises."""

import hashlib
import json
import re
from uuid import uuid4

from . import artworks, bank_parser, bank_store, course_match, material_questions, performance
from .bank_store import _fingerprint, _json
from .exam_store import StoreError, _transaction, exam_transaction


_PERSONAL = "个人讲义补录"
_DECORATION = re.compile(r"[\[\](){}<>*_#【】〔〕「」『』〖〗《》\-—·、.。]")
_ANSWER = re.compile(
    r"[✔✓☑]|(?:答案|解析|详解|讲解|解答)[:=]"
    r"|(?:答案|解析|详解|讲解|解答|正确选项|正确为|正确的是|(?:故|应|本题)选)"
    r"(?:为|是|应|应该)?(?:选|选择|择)?[:=]?[A-D](?![A-Za-z])", re.I)
_FIGURE = re.compile(
    r"(?:如|见|根据|依据|参照|下|上|该)(?:下|上)?(?:图(?!书)|表(?!述|达|现|示|明|演|面))"
    r"|图中|表中|图所示|图示|图形规律")
_PASSAGE = re.compile(r"(?:根据|依据|阅读|结合|参照|上述|下列|以上|以下|这段|给定|所给)(?:上述|下列|给定|所给|以下|以上|下文|上文|下述)?(?:文字|文段|资料|材料|短文)|文中|材料中|资料中")
_ORDER = {"unseen": 0, "unknown": 1, "known": 2, "taught": 3}


def _stale():
    return StoreError(409, "stale_example", "例题、关联或题库版本已变化，请刷新并重新核对。")


def _invalid(message):
    return StoreError(422, "invalid_example", message)


def _get(db, uid):
    row = db.execute("SELECT * FROM course_examples WHERE id=?", (uid,)).fetchone()
    if row is None:
        raise StoreError(404, "example_not_found", "找不到已收录的例题，请刷新清单。")
    return row


def matches(path, material_id, item_id):
    with _transaction(path) as db:
        row = material_questions._one(db, material_id, item_id)
        return {"revision": row["revision"], "items": course_match.matches(db, json.loads(row["candidate_json"]))}


def examples(path):
    with _transaction(path) as db:
        rows = db.execute("""
            SELECT e.*, b.paper FROM course_examples e
            LEFT JOIN bank_versions b ON b.question_id=e.question_id
            ORDER BY e.material_order,e.page,e.sequence
        """)
        fields = ("course", "teacher", "chapter", "module", "category", "topic",
                  "paper", "question_type", "number", "exposure")
        return {"items": [{"item": material_questions._public(row), **{k: row[k] for k in fields}} for row in rows]}


def _mark(db, uid, label, key, *, published=False):
    db.execute("""
        INSERT INTO course_labels VALUES (?,?,?)
        ON CONFLICT(example_id) DO UPDATE SET label=excluded.label,contacted=max(contacted,excluded.contacted)
    """, (uid, label, int(published or label == "taught")))
    material_questions.contact(db, uid, key)


def exposure(path, uid, revision, label):
    with exam_transaction(path) as (db, _):
        row = _get(db, uid)
        if row["exposure_label"] == label and revision <= row["revision"]:
            return material_questions._public(row)
        if row["revision"] != revision:
            raise _stale()
        _mark(db, uid, label, row["question_key"])
        db.execute("UPDATE material_questions SET revision=revision+1 WHERE id=?", (uid,))
        return material_questions._public(_get(db, uid))


def _checked_text(value):
    text = value.strip()
    decoded = course_match.decoded(text)
    readable = _DECORATION.sub("", course_match.visible(text))
    headings = (bank_parser.ANSWER_MARK, bank_parser.RESERVED_HEADING, bank_parser.PLAIN_HEADING,
                bank_parser.LABEL_LINE, bank_parser.IMAGE_MARKER)
    if (any(rule.search(decoded) for rule in headings) or _ANSWER.search(readable)
            or re.search(r"</?[a-zA-Z][^>]*>|!\[|(?:https?|file|data):", decoded, re.I)):
        raise _invalid("题干、选项和材料不得含答案标记、讲解或外部资源，请先清理例题。")
    return text if decoded.strip() else ""


def _content(candidate, body):
    stem = _checked_text(candidate["stem"])
    options = {opt["id"]: _checked_text(opt["text"]) for opt in candidate["options"]}
    if not stem or not all(options.get(i) for i in "ABCD") or body["answer"] not in options:
        raise _invalid("请先保存完整题干与 A 至 D 四项，再选择正确答案。")
    if not body["figure_id"] and len({course_match.visible(value) for value in options.values()}) != 4:
        raise _invalid("纯文字单选题中有相同的选项，请核对后再补录。")
    if not re.sub(r"</?[a-zA-Z][^>]*>", "", course_match.decoded(body["explanation"])).strip():
        raise _invalid("请补充本人核对过的解析。")
    passage = _checked_text(body["passage"] or "")
    if (candidate["needs_figure"] or _FIGURE.search(course_match.visible(stem))) and not body["figure_id"]:
        raise _invalid("本题依赖配图，请选择未批注且不含答案的原始截图。")
    if _PASSAGE.search(course_match.visible(stem)) and not (passage or body["figure_id"]):
        raise _invalid("请补齐本题依赖的材料文字或完整原图。")
    return stem, [{"id": key, "text": options[key]} for key in "ABCD"], passage


def _source(row):
    return {key: row[key] for key in ("id", "revision", "material_id", "material_title", "page",
                                     "course", "teacher", "chapter", "exposure")}


def publish(path, mid, uid, body):
    request_hash = _fingerprint(body)
    with exam_transaction(path) as (db, _):
        row = material_questions._one(db, mid, uid)
        previous = db.execute("SELECT * FROM course_publications WHERE example_id=?", (uid,)).fetchone()
        if previous:
            if (request_hash == previous["request_hash"] and row["question_id"] == previous["question_id"]
                    and row["revision"] == previous["base_revision"] + 1):
                return {"item": material_questions._public(row), "question_id": row["question_id"], "existing": True}
            raise StoreError(409, "already_published", "此例题已补录，请核对原题或重新关联。")
        if row["revision"] != body["base_revision"] or row["question_key"]:
            raise _stale()
        candidate = json.loads(row["candidate_json"])
        stem, options, passage = _content(candidate, body)
        images = []
        if body["figure_id"]:
            raw, mime = artworks.example_original(db, uid, body["figure_id"])
            asset_id = hashlib.sha256(raw).hexdigest()
            db.execute("INSERT OR IGNORE INTO bank_assets(id,media_type,image_bytes) VALUES (?,?,?)",
                       (asset_id, mime, raw))
            images = [{"id": asset_id, "alt": "题目配图"}]
            stem += "\n[[image:1]]"
        number = db.execute("SELECT coalesce(max(number),0)+1 FROM bank_versions WHERE paper=?", (_PERSONAL,)).fetchone()[0]
        qid = "lecture-" + uuid4().hex
        material = {"id": _fingerprint(passage), "text": passage, "images": []} if passage else None
        question = {"qid": qid, "number": number, "stem": stem, "options": options, "answer": body["answer"],
                    "images": images, "material": material, "explanation": body["explanation"].strip(),
                    "explanation_images": []}
        if course_match.duplicate(db, question):
            raise StoreError(409, "duplicate_question", "题库已有相同题干、选项及材料配图，请先核对已有题目。")
        qid_version = bank_store._save_version(db, _PERSONAL, question, _fingerprint(question), 1)
        key = bank_store._question_key(_PERSONAL, qid)
        labels = [body[k].strip() or bank_store.UNCLASSIFIED for k in ("module", "category", "topic")]
        db.execute("INSERT INTO question_classifications VALUES (?,?,?,?,1)", (key, *labels))
        db.execute("INSERT INTO course_publications VALUES (?,?,?,?,?)",
                   (uid, row["revision"], request_hash, qid_version, _json(_source(row))))
        db.execute("UPDATE material_questions SET question_key=?,revision=revision+1 WHERE id=?", (key, uid))
        _mark(db, uid, row["exposure_label"], key, published=True)
        return {"item": material_questions._public(_get(db, uid)), "question_id": qid_version, "existing": False}


def create(path, request_id, items):
    digest = _fingerprint(items)
    with exam_transaction(path) as (db, _):
        prior = db.execute("SELECT * FROM course_sets WHERE request_id=?", (request_id,)).fetchone()
        if prior:
            if prior["request_hash"] != digest:
                raise StoreError(409, "course_request_conflict", "该请求编号已用于其他练习。")
            return {k: prior[k] for k in ("task_id", "count", "duplicates")}
        ids = [i["example_id"] for i in items]
        if len(set(ids)) != len(ids):
            raise StoreError(409, "duplicate_example", "同一例题只能选一次。")
        rows = {r["id"]: r for r in db.execute("""
            SELECT * FROM course_examples WHERE id IN (SELECT value FROM json_each(?))
        """, (_json(ids),))}
        if len(rows) != len(items):
            raise StoreError(404, "example_not_found", "所选例题已不存在，请重新选择。")
        selected = {}
        for item in items:
            row = rows[item["example_id"]]
            if row["revision"] != item["revision"] or row["question_id"] != item["question_id"]:
                raise _stale()
            if row["question_type"] == "written":
                raise _invalid("讲义专项练习仅支持客观题。")
            key = row["question_key"]
            if key not in selected:
                selected[key] = (row["question_id"], [])
            selected[key][1].append(_source(row))
        task = bank_store.insert_practice(db, [v[0] for v in selected.values()], "讲义专项练习")
        count, duplicates = len(selected), len(items) - len(selected)
        db.execute("INSERT INTO course_sets VALUES (?,?,?,?,?)", (request_id, digest, task, count, duplicates))
        db.executemany("INSERT INTO course_set_items VALUES (?,?,?,?)", (
            (task, q, max((s["exposure"] for s in sources), key=_ORDER.get), _json(sources))
            for q, sources in selected.values()
        ))
        return {"task_id": task, "count": count, "duplicates": duplicates}


def stats(path, task_id):
    result = {k: {"total": 0, "correct": 0, "unanswered": 0} for k in ("taught", "independent", "other")}
    with exam_transaction(path) as (db, _):
        if task_id and not db.execute("SELECT 1 FROM tasks WHERE id=?", (task_id,)).fetchone():
            raise StoreError(404, "task_not_found", "找不到该次练习。")
        for row in performance.report_rows(db, task_id=task_id):
            if row["question_type"] == "written":
                continue
            group = "other"
            if row["course_exposure"] == "taught":
                group = "taught"
            elif row["mode"] == "independent" and not row["hint_used"] and row["outcome"] != "unanswered":
                group = "independent"
            result[group]["total"] += 1
            if row["outcome"] in ("unanswered", "correct"):
                result[group][row["outcome"]] += 1
    return result
