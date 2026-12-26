"""Resolve explicitly selected references without creating learning evidence."""

import json
import re
from collections import defaultdict
from dataclasses import dataclass
from urllib.parse import quote, urlencode

from . import knowledge
from .bank_store import _json
from .question_parser import normalized
from .search import _plain


@dataclass
class Source:
    data: dict
    owner: str | None = None
    origin: str = ""
    search: str = ""


def identity(ref):
    return ref["kind"], ref["id"], ref["module"], ref["topic"]


def keyword(value):
    return normalized(value or "").casefold()


_PRIVATE = re.compile(
    r"https?://\S+|\bsk-[a-z0-9_-]{6,}|(?<![a-z0-9_])(?:[a-z0-9_]{0,32}api[_-]?key|authorization)"
    r"\s*[:=]\s*(?:(?:bearer|basic)\s+)?\S+",
    re.I,
)


def _clean(value):
    return _PRIVATE.sub(" ", _plain(value))


def _short(value, size=180):
    plain = " ".join(_clean(value).split())
    return plain if len(plain) <= size else plain[:size-1] + "…"


def _item(kind, uid, label, excerpt, url, *, position=None, owner=None, module="", topic="", origin="", search=""):
    return Source({
        "kind": kind, "id": uid, "module": module, "topic": topic, "label": _short(label, 90),
        "excerpt": _short(excerpt), "url": url, "position": position, "missing": False,
    }, owner, origin, _clean(search or excerpt))


def _location(kind, position):
    if position is None:
        return ""
    if kind == "pdf":
        return f"第 {int(position)} 页"
    if kind == "text":
        return f"第 {int(position)} 段"
    return f"{position} 秒"


def _reader(material_id, position, **extra):
    point = int(position) if float(position).is_integer() else position
    return "/materials/" + quote(material_id, safe="") + "?" + urlencode({**extra, "position": point})


def _captures(db, where, params):
    rows = db.execute("""
        SELECT c.id, c.day, c.text, c.extracted_text, c.context_json, m.id AS owner, m.kind
        FROM visible_captures c JOIN visible_materials m ON m.id = (c.context_json ->> 'material_id')
        WHERE (c.context_json ->> 'kind')='material'
    """ + where + " ORDER BY c.day DESC, c.rowid DESC", params)
    for r in rows:
        ctx = json.loads(r["context_json"])
        pos = ctx.get("position")
        label = f"{r['day']} 课段速记 · {_location(r['kind'],pos)}"
        excerpt = r["text"].strip() or ("识别稿 · " + r["extracted_text"] if r["extracted_text"] else "附件速记")
        yield _item("capture", r["id"], label, excerpt,
                    "/learning?" + urlencode({"view":"captures","capture":r["id"]}),
                    position=pos, owner=r["owner"], search=r["text"] + "\n" + r["extracted_text"])


def _bookmarks(db, where, params):
    # Detailed course entry and bookmark share a UUID. A concept alone can be
    # common to many courses, and an archive ID can recur on different days.
    marks = db.execute("""
        SELECT b.*, m.kind FROM material_bookmarks b JOIN visible_materials m ON m.id=b.material_id WHERE 1
    """ + where + " ORDER BY b.position, b.rowid", params).fetchall()
    details = defaultdict(list)
    if marks:
        rows = db.execute("""
            SELECT l.entry_id, l.entry_json, l.concept_id, l.day
            FROM visible_records l JOIN material_bookmarks b ON b.id=l.entry_id
            WHERE l.source_id='material-' || b.material_id AND b.id IN (SELECT value FROM json_each(?))
        """, (_json([r["id"] for r in marks]),))
        for row in rows:
            details[row["entry_id"]].append(row)
    for row in marks:
        position = row["position"]
        label = _location(row["kind"], position)
        parts = [row["note"]]
        records = details[row["id"]]
        if len(records) == 1 and records[0]["concept_id"] == row["concept_id"]:
            record = records[0]
            entry = json.loads(record["entry_json"])
            label += f" · {entry['concept']} · {record['day']}"
            parts.extend(entry.get(k) for k in ("question", "self_explanation", "explanation", "unresolved",
                                                "example", "next_step"))
        else:
            label += " · 课段书签"
        yield _item("bookmark", row["id"], label, " · ".join(dict.fromkeys(filter(None, parts))),
                    _reader(row["material_id"], position), position=position, owner=row["material_id"])


def _examples(db, where, params):
    rows = db.execute("""
        SELECT e.id, e.material_id, e.page, e.candidate_json FROM visible_examples e
        JOIN materials m ON m.id=e.material_id WHERE 1
    """ + where + " ORDER BY e.page, e.rowid", params)
    for r in rows:
        example = json.loads(r["candidate_json"])
        label = f"第 {r['page']} 页 · 例题"
        if example["source_label"]:
            label += " · " + example["source_label"]
        yield _item("example", r["id"], label, example["stem"],
                    _reader(r["material_id"], r["page"], example=r["id"]),
                    position=r["page"], owner=r["material_id"])


def _sheets(db, where, params):
    rows = db.execute("""
        SELECT s.id, s.day, s.topic, s.module, s.tags_json, s.corrected_text, s.note, s.next_step, s.ocr_text
        FROM visible_sheets s WHERE 1
    """ + where + " ORDER BY s.day DESC, s.rowid", params)
    for r in rows:
        label = " · ".join(filter(None, [r["day"], r["module"], r["topic"] or "演草纸"]))
        manual = [r[k] for k in ("corrected_text", "note", "next_step") if r[k].strip()]
        excerpt = " · ".join(_short(v, 80) for v in manual)
        if not excerpt and r["ocr_text"]:
            excerpt = "OCR 识别稿（待核对） · " + r["ocr_text"]
        search = "\n".join([*json.loads(r["tags_json"]), *manual, r["ocr_text"]])
        yield _item("scratch", r["id"], label, excerpt, "/learning?" + urlencode({"view":"scratch","sheet":r["id"]}),
                    search=search)


def _topics(db):
    topics, _, _, aliases = knowledge._catalog(db)
    # Include manually classified topics without loading grades or settling an exam.
    for r in db.execute("""
        SELECT DISTINCT c.module,c.category,c.topic FROM question_classifications c
        JOIN question_versions q ON q.question_key=c.question_key
        JOIN bank_current b ON b.question_id=q.id
        WHERE c.module <> '未分类' AND c.topic <> '未分类' AND c.topic <> ''
    """):
        name = knowledge._identity(r["module"], r["topic"])
        if name not in topics and name not in aliases:
            topics[name] = knowledge._topic(r["module"], r["category"], r["topic"])
    for row in topics.values():
        module, topic = row["module"], row["topic"]
        # A renamed custom concept must not bind to a different concept that
        # later reuses its name. Catalog topics have a stable module/name pair.
        origin = "" if row["builtin"] else _json(sorted(row["concept_ids"]))
        yield _item("knowledge", "", f"{module} · {topic}", row["category"],
                    "/knowledge?" + urlencode({"module":module, "topic":topic}),
                    module=module, topic=topic, origin=origin)


_READERS = {"capture": (_captures, "c"), "bookmark": (_bookmarks, "b"),
            "example": (_examples, "e"), "scratch": (_sheets, "s")}


def load(db, kind, material_id=None, ids=None):
    if kind == "knowledge":
        return _topics(db)
    read, alias = _READERS[kind]
    if material_id is not None and kind != "scratch":
        return read(db, " AND m.id=?", (material_id,))
    if ids is not None:
        return read(db, f" AND {alias}.id IN (SELECT value FROM json_each(?))", (_json(ids),))
    return read(db, "", ())


def selected(db, keys):
    groups = defaultdict(set)
    for kind, uid, module, topic in keys:
        groups[kind].add(uid)
    return {identity(source.data): source for kind, ids in groups.items()
            for source in load(db, kind, ids=sorted(ids)) if identity(source.data) in keys}
