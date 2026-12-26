"""Literal, local search over current records and personal notes on submitted work."""

import re
from urllib.parse import quote, urlencode

from .bank_parser import IMAGE_MARKER
from .exam_store import _transaction, exam_transaction
from .learning_import import _key


# Each query returns the object id, a secondary locator, title, and matching text.
# Keep the list of searchable fields explicit, especially for answers and drafts.
SOURCES = {
    "knowledge": """
        WITH notes(id, text, check_id, sequence) AS (
            SELECT id, concept, NULL, 0 FROM learning_concepts
            UNION ALL SELECT id, reflection, NULL, 0 FROM learning_concepts
            UNION ALL SELECT concept_id, name, NULL, 0 FROM learning_names
            UNION ALL SELECT concept_id, answer, id, rowid FROM knowledge_checks
            UNION ALL
            SELECT r.concept_id, e.value, NULL, r.sequence FROM visible_records r, json_each(r.entry_json) e
            WHERE e.key IN ('question', 'explanation', 'self_explanation', 'example', 'unresolved', 'next_step')
        )
        SELECT c.id, n.check_id, c.module || ' · ' || c.concept, n.text
        FROM notes n JOIN visible_concepts c ON c.id = n.id
        WHERE matches(n.text, :term) ORDER BY c.rowid DESC, n.check_id IS NOT NULL, n.sequence DESC
    """,
    "material": """
        WITH content(id, position, text) AS (
            SELECT m.id, m.position, field.value
            FROM visible_materials m, json_each(json_array(m.title, m.module, m.course, m.teacher, m.chapter)) field
            UNION ALL
            SELECT m.id, m.position, tag.value FROM visible_materials m, json_each(m.tags_json) tag
            UNION ALL SELECT material_id, position, note FROM material_bookmarks
            UNION ALL
            SELECT s.material_id, s.position, s.text FROM material_segments s
            JOIN visible_materials m ON m.id = s.material_id AND m.revision = s.revision
        )
        SELECT m.id, c.position, m.title, c.text
        FROM content c JOIN visible_materials m ON m.id = c.id
        WHERE matches(c.text, :term) ORDER BY m.updated_at DESC, c.position
    """,
    "question": """
        SELECT question_id, NULL, paper || ' · 第 ' || number || ' 题 · ' || qid, stem
        FROM bank_current
        WHERE matches(stem, :term) OR matches(qid, :term) OR instr('第' || number || '题', :term)
        ORDER BY (qid = :term COLLATE NOCASE OR CAST(number AS TEXT) = :term) DESC, paper, number, qid
    """,
    "review": """
        WITH notes(task_id, question_id, text) AS (
            SELECT task_id, question_id, note FROM annotations
            UNION ALL SELECT task_id, question_id, payload ->> 'note' FROM task_decisions
            UNION ALL
            SELECT p.task_id, region.value ->> 'question_id', region.value ->> 'note'
            FROM paper_pages p, json_each(p.regions_json) region
            UNION ALL
            SELECT a.task_id, r.question_id, r.cause FROM review_items r JOIN attempts a ON a.id = r.attempt_id
            UNION ALL
            SELECT a.task_id, r.question_id, r.reflection FROM review_items r JOIN attempts a ON a.id = r.attempt_id
            UNION ALL
            SELECT a.task_id, w.question_id, w.reflection FROM written_assessments w JOIN attempts a ON a.id = w.attempt_id
        )
        SELECT n.task_id, n.question_id,
               t.title || ' · 第 ' || coalesce(b.number, tq.position + 1) || ' 题', n.text
        FROM notes n JOIN attempts a ON a.task_id = n.task_id
        JOIN tasks t ON t.id = n.task_id
        JOIN task_questions tq ON tq.task_id = n.task_id AND tq.question_id = n.question_id
        LEFT JOIN bank_versions b ON b.question_id = n.question_id
        WHERE matches(n.text, :term) ORDER BY julianday(a.submitted_at) DESC, a.rowid DESC, tq.position
    """,
    "plan": """
        SELECT id, day, title, criterion FROM plan_items
        WHERE matches(title, :term) OR matches(criterion, :term) ORDER BY day DESC, rowid DESC
    """,
}


def _url(scope, identifier, locator):
    if scope == "knowledge":
        if locator:
            return "/knowledge?" + urlencode({"concept": identifier, "check": locator})
        return "/learning?" + urlencode({"concept": identifier})
    if scope == "material":
        position = int(locator) if locator.is_integer() else locator
        return "/materials/" + quote(identifier, safe="") + "?" + urlencode({"position": position})
    if scope == "question":
        return "/bank?" + urlencode({"question": identifier})
    if scope == "review":
        return "/practice/" + quote(identifier, safe="") + "?" + urlencode({"question": locator})
    return "/plan?" + urlencode({"day": locator}) + "#item-" + quote(identifier, safe="")


# A space can belong to a directory or file name. Require a letter in the
# extension so a version like "1.0 讲义" cannot end the path at ".0".
PRIVATE_TEXT = re.compile(
    r"data:image/[^\s)\]\"']+|"
    r"(?:file:///?|~/|(?<![A-Z])[A-Z]:[\\/]|/(?:Users|home|private|tmp|var|mnt|Volumes|etc|opt|root)/|\.local-data/)"
    r"(?:[^\r\n\t\"<>，。！？；]{1,1024}?\.(?=[a-z0-9]{0,11}[a-z])[a-z0-9]{1,12}(?![a-z0-9_\\/]|\.[a-z0-9])"
    r"|(?:[^\r\n\t\"<>，。！？；/\\]{1,255}[/\\])*[^\s)\]\"']+)", re.I
)


def _plain(text):
    visible = IMAGE_MARKER.sub(" ", text or "")
    if "/" not in visible and "\\" not in visible:
        return visible
    return PRIVATE_TEXT.sub(" ", visible)


def _snippet(text, term):
    plain = " ".join(_plain(text).split())
    if len(plain) <= 150:
        return plain
    # Translate a whitespace-insensitive match back to its original surroundings.
    offset = _key(plain).find(term)
    start = 0
    if offset > 0:
        for i, letter in enumerate(plain):
            if offset <= 0:
                start = max(i - 32, 0)
                break
            offset -= len(_key(letter))
    return ("…" if start else "") + plain[start:start + 150] + ("…" if len(plain) > start + 150 else "")


def find(path, query, scope):
    term = _key(query)
    limit = 5 if scope == "all" else 30
    groups = []
    # Settle expired exams before looking up submitted notes. Release the writer
    # lock before scanning possibly large course transcripts and question banks.
    if scope in ("all", "review"):
        with exam_transaction(path):
            pass
    with _transaction(path) as db:
        db.create_function("matches", 2, lambda text, key: key in _key(_plain(text)), deterministic=True)
        for name, sql in SOURCES.items():
            if scope not in ("all", name):
                continue
            seen, results = set(), []
            for identifier, locator, title, text in db.execute(sql, {"term": term}):
                target = identifier if name == "knowledge" else (identifier, locator)
                if target in seen:
                    continue
                seen.add(target)
                if len(results) < limit:
                    results.append({"title": " ".join(_plain(title).split())[:160], "snippet": _snippet(text, term),
                                    "url": _url(name, identifier, locator)})
            if results:
                groups.append({"scope": name, "total": len(seen), "results": results})
    return {"groups": groups}
