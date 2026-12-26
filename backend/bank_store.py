"""Preview and commit ERRRC imports; pin each practice to immutable question versions."""

import hashlib
import json
from collections import defaultdict
from datetime import timedelta
from functools import cache
from pathlib import Path
from uuid import uuid4

from .bank_parser import IMAGE_MARKER
from . import exam_store
from .exam_store import StoreError, _transaction, question_with_image_urls


UNCLASSIFIED = "未分类"
VERIFIED_PAPER = "2026年国家公务员录用考试《行测》题（地市级网友回忆版）"
MODULE_ENDS = (
    (20, "政治理论"), (35, "常识判断"), (65, "言语理解与表达"),
    (75, "数量关系"), (110, "判断推理"), (130, "资料分析"),
)


@cache
def outline():
    path = Path(__file__).resolve().parents[1] / "content" / "outline.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _classification(module, tag, number, verified):
    for group in outline():
        if tag == group["category"]:
            return group["module"], tag, UNCLASSIFIED
        if tag in group["topics"]:
            return group["module"], group["category"], tag
    if verified:
        module = next(name for end, name in MODULE_ENDS if number <= end)
    elif not any(group["module"] == module for group in outline()):
        module = UNCLASSIFIED
    return module, UNCLASSIFIED, UNCLASSIFIED


def _question_key(paper, qid):
    return "errrc:" + _fingerprint([paper, qid])


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _fingerprint(value):
    return hashlib.sha256(_json(value).encode("utf-8")).hexdigest()


def _paper_versions(connection, paper):
    current, known = {}, set()
    for row in connection.execute("""
        SELECT b.qid, b.question_id, b.fingerprint, q.version, q.question_key,
               c.module, c.category, c.topic, c.manual
        FROM bank_versions b JOIN question_versions q ON q.id = b.question_id
        LEFT JOIN question_classifications c ON c.question_key = q.question_key
        WHERE b.paper = ? ORDER BY q.version
    """, (paper,)):
        current[row["qid"]] = row
        known.add((row["qid"], row["fingerprint"]))
    return current, known


def _current_labels(prior):
    if prior and prior["module"]:
        return [prior["module"], prior["category"], prior["topic"]]
    return [UNCLASSIFIED] * 3


def _label_update(prior, proposed):
    """Fill missing levels. An explicit new source tag may also correct an earlier tag."""
    if not proposed or proposed[0] == UNCLASSIFIED or (prior and prior["manual"]):
        return None
    previous = _current_labels(prior)
    if proposed[1] == UNCLASSIFIED and previous[0] != UNCLASSIFIED:
        return None
    if previous[2] != UNCLASSIFIED and proposed[2] == UNCLASSIFIED:
        return None
    return list(proposed) if list(proposed) != previous else None


def preview(path, paper, questions, issues, assets):
    verified = (paper == VERIFIED_PAPER and len(questions) == 130
                and {q["number"] for q in questions} == set(range(1, 131))
                and len({q["qid"] for q in questions}) == 130)
    with _transaction(path, write=True) as connection:
        staged = []
        current, known = _paper_versions(connection, paper)
        for source in questions:
            # Keep source labels outside the legacy content fingerprint.
            question = dict(source)
            classification = _classification(
                question.pop("source_module", ""), question.pop("source_tag", ""), question["number"], verified
            )
            fingerprint = _fingerprint(question)
            prior = current.get(question["qid"])
            base_id = prior["question_id"] if prior else None
            status = "revised" if prior else "new"
            duplicate = (question["qid"], fingerprint) in known
            labels = _label_update(prior, classification)
            base_labels = _current_labels(prior)
            if duplicate:
                status = "duplicate"
                if prior["fingerprint"] != fingerprint:
                    labels = None  # A superseded paper cannot replace the current labels.
                elif labels and any(a != b and a != UNCLASSIFIED for a, b in zip(base_labels, labels)):
                    status = "revised"
            staged.append({
                "question": question, "fingerprint": fingerprint, "base_id": base_id, "status": status,
                "classification": labels, "base_classification": base_labels,
            })

        import_id = _fingerprint([paper, staged, issues])
        staged_json, issues_json = _json(staged), _json(issues)
        # A→B→A can have identical content, version IDs and previous labels.
        # Keep the old commit replayable, but give a new correction its own confirmation.
        if any(item["classification"] for item in staged) and connection.execute(
            "SELECT 1 FROM bank_imports WHERE id = ? AND result_json IS NOT NULL", (import_id,)
        ).fetchone():
            pending = connection.execute("""
                SELECT id FROM bank_imports WHERE paper = ? AND result_json IS NULL
                  AND staged_json = ? AND issues_json = ? ORDER BY rowid DESC LIMIT 1
            """, (paper, staged_json, issues_json)).fetchone()
            import_id = pending["id"] if pending else uuid4().hex
        inserted = connection.execute("""
            INSERT INTO bank_imports(id, paper, staged_json, issues_json) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING
        """, (import_id, paper, staged_json, issues_json))
        if inserted.rowcount:
            connection.executemany("""
                INSERT INTO bank_assets(id, media_type, image_bytes) VALUES (?, ?, ?)
                ON CONFLICT(id) DO NOTHING
            """, ((asset_id, mime, data) for asset_id, (data, mime) in assets.items()))
            connection.executemany("""
                INSERT INTO bank_import_assets(import_id, asset_id) VALUES (?, ?)
            """, ((import_id, asset_id) for asset_id in assets))
        prefix = f"/api/bank/imports/{import_id}/images"
        return {
            "id": import_id, "paper": paper, "issues": issues,
            "questions": [_preview_question(item, prefix) for item in staged],
        }


def _preview_question(item, prefix):
    module, category, topic = item["classification"] or item["base_classification"]
    return question_with_image_urls({
        **item["question"], "status": item["status"],
        "module": module, "category": category, "topic": topic,
    }, prefix)


def preview_image(path, import_id, image_id):
    with _transaction(path) as connection:
        row = connection.execute("""
            SELECT a.image_bytes, a.media_type
            FROM bank_import_assets i JOIN bank_assets a ON a.id = i.asset_id
            WHERE i.import_id = ? AND a.id = ?
        """, (import_id, image_id)).fetchone()
        if row is None:
            raise StoreError(404, "image_not_found", "该次预览中没有这张图片。")
        return row["image_bytes"], row["media_type"]


def _save_version(connection, paper, question, fingerprint, version):
    question_id = str(uuid4())
    key = _question_key(paper, question["qid"])
    source = f"ERRRC/xingcezhenti · {paper}" if "网友回忆版" in paper else paper
    connection.execute("""
        INSERT INTO question_versions
            (id, question_key, version, source, stem, options_json, correct_option_id, question_type,
             word_limit, self_max_score, reference_answer)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (question_id, key, version, source,
          question["stem"], _json(question["options"]), question["answer"], question.get("question_type", "single"),
          question.get("word_limit"), question.get("self_max_score"), question.get("reference_answer")))

    material = question["material"]
    material_version_id = None
    if material is not None:
        material_version_id = _fingerprint(material)
        connection.execute("""
            INSERT INTO bank_materials(version_id, document_json) VALUES (?, ?)
            ON CONFLICT(version_id) DO NOTHING
        """, (material_version_id, _json(material)))
    connection.execute("""
        INSERT INTO bank_versions
            (question_id, paper, qid, number, fingerprint, material_version_id,
             images_json, explanation, explanation_images_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (question_id, paper, question["qid"], question["number"], fingerprint,
          material_version_id, _json(question["images"]), question["explanation"],
          _json(question["explanation_images"])))

    images = list(question["images"])
    if material:
        images.extend(material["images"])
    for option in question["options"]:
        images.extend(option.get("images", []))
    connection.executemany("""
        INSERT INTO bank_practice_images(question_id, asset_id) VALUES (?, ?)
    """, ((question_id, asset_id) for asset_id in {image["id"] for image in images}))
    return question_id


def commit(path, import_id):
    with _transaction(path, write=True) as connection:
        preview_row = connection.execute(
            "SELECT * FROM bank_imports WHERE id = ?", (import_id,)
        ).fetchone()
        if preview_row is None:
            raise StoreError(404, "import_not_found", "找不到该次预览。")
        if preview_row["result_json"] is not None:
            return json.loads(preview_row["result_json"])
        if json.loads(preview_row["issues_json"]):
            raise StoreError(422, "import_issues", "请修正预览中的问题后重新导入。")

        paper = preview_row["paper"]
        result = {"added": 0, "revised": 0, "skipped": 0}
        current, known = _paper_versions(connection, paper)
        updates = []
        for item in json.loads(preview_row["staged_json"]):
            question = item["question"]
            qid = question["qid"]
            prior = current.get(qid)
            duplicate = (qid, item["fingerprint"]) in known
            labels = _label_update(prior, item.get("classification"))
            if labels and (not duplicate or prior["fingerprint"] == item["fingerprint"]):
                if _current_labels(prior) != item.get("base_classification"):
                    raise StoreError(409, "stale_preview", "预览后题目分类已变化，请重新预览。")
                key = prior["question_key"] if prior else _question_key(paper, qid)
                updates.append((key, *labels))
            if duplicate:
                corrected = labels and item["status"] == "revised" and prior["question_id"] == item["base_id"]
                result["revised" if corrected else "skipped"] += 1
                continue
            current_id = prior["question_id"] if prior else None
            if current_id != item["base_id"]:
                raise StoreError(409, "stale_preview", "该题在预览后已有更新，请重新预览。")
            version = prior["version"] + 1 if prior else 1
            _save_version(connection, paper, question, item["fingerprint"], version)
            result["revised" if prior else "added"] += 1
        connection.executemany("""
            INSERT INTO question_classifications(question_key, module, category, topic, manual)
            VALUES (?, ?, ?, ?, 0)
            ON CONFLICT(question_key) DO UPDATE SET module = excluded.module,
                category = excluded.category, topic = excluded.topic
            WHERE manual = 0
        """, updates)
        connection.execute(
            "UPDATE bank_imports SET result_json = ? WHERE id = ?", (_json(result), import_id)
        )
        return result


def list_questions(path):
    with _transaction(path) as connection:
        return {"questions": question_list(connection)}


def question_list(connection, ids=None):
    sources = defaultdict(list)
    for source in connection.execute("""
        SELECT s.question_key, s.id, s.material_id, m.title AS material_title, s.page
        FROM visible_examples s JOIN visible_materials m ON m.id=s.material_id
        WHERE s.question_key IS NOT NULL ORDER BY m.title, s.material_id, s.page
    """):
        record = dict(source)
        sources[record.pop("question_key")].append(record)
    subset = "WHERE b.question_id IN (SELECT value FROM json_each(?))" if ids is not None else ""
    rows = connection.execute(f"""
        SELECT b.question_id AS id, b.qid, b.number, b.paper, b.stem, q.question_type, q.word_limit, q.self_max_score,
               q.question_key,
               COALESCE(c.module, '未分类') AS module, COALESCE(c.category, '未分类') AS category,
               COALESCE(c.topic, '未分类') AS topic
        FROM bank_current b JOIN question_versions q ON q.id = b.question_id
        LEFT JOIN question_classifications c ON c.question_key = q.question_key
        {subset} ORDER BY b.paper, b.number, b.qid
    """, (_json(ids),) if ids is not None else ())
    questions = []
    for row in rows:
        # This list is text-only. Practice details keep the original inline markers.
        stem = IMAGE_MARKER.sub("〔题图〕", row["stem"]) or "〔题图〕"
        item = dict(row)
        item.update(stem=stem, sources=sources.get(item.pop("question_key"), []))
        questions.append(item)
    return questions


def classify(path, question_ids, module, category, topic):
    labels = [label.strip() or UNCLASSIFIED for label in (module, category, topic)]
    with _transaction(path, write=True) as connection:
        keys = connection.execute("""
            SELECT q.question_key FROM question_versions q JOIN bank_current b ON b.question_id = q.id
            WHERE q.id IN (SELECT value FROM json_each(?))
        """, (_json(question_ids),)).fetchall()
        if len(keys) != len(set(question_ids)):
            raise StoreError(422, "invalid_selection", "部分题目不在当前题库，请重新选择。")
        connection.executemany("""
            INSERT INTO question_classifications(question_key, module, category, topic, manual)
            VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(question_key) DO UPDATE SET module = excluded.module, category = excluded.category,
                topic = excluded.topic, manual = 1
        """, [(row["question_key"], *labels) for row in keys])


def create_practice(path, question_ids, kind=None, duration_minutes=None):
    if not question_ids or len(question_ids) != len(set(question_ids)):
        raise StoreError(422, "invalid_selection", "请选择至少一道题，每道题只能出现一次。")
    with _transaction(path, write=True) as connection:
        rows = connection.execute("""
            SELECT question_id, paper FROM bank_current
            WHERE question_id IN (SELECT value FROM json_each(?)) ORDER BY number, qid
        """, (_json(question_ids),)).fetchall()
        if len(rows) != len(question_ids):
            raise StoreError(422, "invalid_selection", "题目不在当前题库，请刷新后重新选择。")
        papers = {row["paper"] for row in rows}
        title = next(iter(papers)) if len(papers) == 1 else "题库练习"
        # Legacy callers explicitly arrange their selections. A newly requested
        # whole paper uses its published order, even if selection order differs.
        if kind and len(papers) == 1:
            total = connection.execute("SELECT count(*) FROM bank_current WHERE paper = ?", (title,)).fetchone()[0]
            if total == len(rows):
                question_ids = [row["question_id"] for row in rows]
        return {"task_id": insert_practice(connection, question_ids, title, kind=kind or "practice",
                                            duration_minutes=duration_minutes)}


def insert_practice(connection, question_ids, title, points=None, *, kind="practice", duration_minutes=None):
    """Pin the selected versions in the caller's transaction."""
    task_id = str(uuid4())
    started = exam_store.utc_now()
    deadline = started + timedelta(minutes=duration_minutes or 120) if kind == "mock" else None
    connection.execute("""
        INSERT INTO tasks(id, title, kind, started_at, deadline) VALUES (?, ?, ?, ?, ?)
    """, (task_id, title, kind, started.isoformat(), deadline.isoformat() if deadline else None))
    connection.executemany("""
        INSERT INTO task_questions(task_id, question_id, position, points) VALUES (?, ?, ?, ?)
    """, ((task_id, qid, pos, points[qid] if points else 1) for pos, qid in enumerate(question_ids)))
    return task_id
