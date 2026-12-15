"""Preview and commit ERRRC imports; pin each practice to immutable question versions."""

import hashlib
import json
from uuid import uuid4

from .bank_parser import IMAGE_MARKER
from .exam_store import StoreError, _transaction, question_with_image_urls


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _fingerprint(value):
    return hashlib.sha256(_json(value).encode("utf-8")).hexdigest()


def _version_state(connection, paper, qid, fingerprint):
    current = connection.execute("""
        SELECT question_id, version FROM bank_current WHERE paper = ? AND qid = ?
    """, (paper, qid)).fetchone()
    if current is None:
        return None, 0, "new"
    known = connection.execute("""
        SELECT 1 FROM bank_versions WHERE paper = ? AND qid = ? AND fingerprint = ?
    """, (paper, qid, fingerprint)).fetchone()
    return current["question_id"], current["version"], "duplicate" if known else "revised"


def preview(path, paper, questions, issues, assets):
    with _transaction(path, write=True) as connection:
        staged = []
        for question in questions:
            fingerprint = _fingerprint(question)
            base_id, _, status = _version_state(connection, paper, question["qid"], fingerprint)
            staged.append({
                "question": question, "fingerprint": fingerprint, "base_id": base_id, "status": status,
            })

        import_id = _fingerprint([paper, staged, issues])
        inserted = connection.execute("""
            INSERT INTO bank_imports(id, paper, staged_json, issues_json) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING
        """, (import_id, paper, _json(staged), _json(issues)))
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
            "questions": [
                question_with_image_urls({**item["question"], "status": item["status"]}, prefix)
                for item in staged
            ],
        }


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
    key = "errrc:" + _fingerprint([paper, question["qid"]])
    connection.execute("""
        INSERT INTO question_versions
            (id, question_key, version, source, stem, options_json, correct_option_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (question_id, key, version, f"ERRRC/xingcezhenti · {paper}",
          question["stem"], _json(question["options"]), question["answer"]))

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
        for item in json.loads(preview_row["staged_json"]):
            question = item["question"]
            current_id, version, status = _version_state(
                connection, paper, question["qid"], item["fingerprint"]
            )
            if status == "duplicate":
                result["skipped"] += 1
                continue
            if current_id != item["base_id"]:
                raise StoreError(409, "stale_preview", "该题在预览后已有更新，请重新预览。")
            _save_version(connection, paper, question, item["fingerprint"], version + 1)
            result["added" if status == "new" else "revised"] += 1
        connection.execute(
            "UPDATE bank_imports SET result_json = ? WHERE id = ?", (_json(result), import_id)
        )
        return result


def list_questions(path):
    with _transaction(path) as connection:
        rows = connection.execute("""
            SELECT question_id AS id, qid, number, paper, stem FROM bank_current
            ORDER BY paper, number, qid
        """)
        questions = []
        for row in rows:
            # This list is text-only. Practice details keep the original inline markers.
            stem = IMAGE_MARKER.sub("〔题图〕", row["stem"]) or "〔题图〕"
            questions.append({**dict(row), "stem": stem})
        return {"questions": questions}


def create_practice(path, question_ids):
    if not question_ids or len(question_ids) != len(set(question_ids)):
        raise StoreError(422, "invalid_selection", "请选择至少一道题，每道题只能出现一次。")
    with _transaction(path, write=True) as connection:
        papers = set()
        for question_id in question_ids:
            row = connection.execute(
                "SELECT paper FROM bank_current WHERE question_id = ?", (question_id,)
            ).fetchone()
            if row is None:
                raise StoreError(422, "invalid_selection", "题目不在当前题库，请刷新后重新选择。")
            papers.add(row["paper"])
        title = papers.pop() if len(papers) == 1 else "题库练习"
        return {"task_id": insert_practice(connection, question_ids, title)}


def insert_practice(connection, question_ids, title):
    """Pin the selected versions in the caller's transaction."""
    task_id = str(uuid4())
    connection.execute("INSERT INTO tasks(id, title) VALUES (?, ?)", (task_id, title))
    connection.executemany("""
        INSERT INTO task_questions(task_id, question_id, position, points) VALUES (?, ?, ?, 1)
    """, ((task_id, qid, pos) for pos, qid in enumerate(question_ids)))
    return task_id
