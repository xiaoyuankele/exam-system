"""Rank current single-choice versions using only pre-submission fields."""

import json
import re
from collections import Counter
from difflib import SequenceMatcher
from heapq import nlargest
from html import unescape

from . import bank_store
from .bank_parser import IMAGE_MARKER
from .question_parser import normalized


_INVISIBLE = re.compile(r"[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff]")
_YEARS = re.compile(r"(?<!\d)((?:19|20)\d{2})(?=年|国考|省考|联考|年度)")
_VALUES = re.compile(r"[+-]?\d+(?:\.\d+)?%?|[⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉]+|不|未|非|最[大小高低]|至少|至多|[<>≤≥]")
_CURRENT = """
    SELECT q.id,q.stem,q.options_json,b.material_version_id,b.images_json
    FROM bank_current b JOIN question_versions q ON q.id=b.question_id
    WHERE q.question_type='single' ORDER BY b.paper,b.number,b.qid
"""


def decoded(value):
    # Inspect a normalized copy only. Keep the authored text and mathematical
    # distinctions in the actual question, including 2² versus 22.
    return _INVISIBLE.sub("", unescape(unescape(value)))


def visible(text):
    return normalized(decoded(text))


def _pairs(text):
    return set(zip(text, text[1:]))


def _options(options):
    return {o["id"]: value for o in options if (value := visible(o["text"]))}


def _candidate_rows(db, candidate):
    stem = visible(candidate["stem"])
    pairs = _pairs(stem)
    options = _options(candidate["options"])
    values = Counter(options.values())
    for row in db.execute(_CURRENT):
        other = visible(IMAGE_MARKER.sub("", row["stem"]))
        same_stem = stem == other
        if not same_stem:
            if len(other) < 2 or len(stem) < 2 or max(len(stem), len(other)) > 3 * min(len(stem), len(other)):
                continue
            grams = _pairs(other)
            overlap = 2 * len(grams & pairs) / (len(grams) + len(pairs))
            if overlap < 0.24:
                continue
        choices = json.loads(row["options_json"])
        target = _options(choices)
        denominator = max(len(choices), len(candidate["options"]), 1)
        positional = sum(target.get(k) == v for k, v in options.items()) / denominator
        common = sum((values & Counter(target.values())).values()) / denominator
        equal = positional == 1 and len(target) >= 2
        contextual = bool(row["material_version_id"] or row["images_json"] != "[]" or candidate["needs_figure"]
                          or any(o.get("images") for o in choices))
        exact = same_stem and equal and not contextual
        similarity = 0.65 * common + 0.35 * positional
        rank = (1 if same_stem else overlap) * 0.75 + similarity * 0.25
        yield (exact, rank), (row["id"], other, choices, same_stem, equal, common, similarity, contextual)


def matches(db, candidate):
    # Restrict quadratic alignment to a shortlist. Equality always uses the
    # complete normalized text, preserving digits, signs and mathematical powers.
    stem = visible(candidate["stem"])
    ranked = []
    for (exact, _), values in nlargest(48, _candidate_rows(db, candidate), key=lambda item: item[0]):
        uid, other, choices, same, equal, common, similarity, contextual = values
        ratio = 1.0 if same else SequenceMatcher(None, stem[:600], other[:600], autojunk=False).ratio()
        if not same and (ratio < 0.58 or (ratio < 0.74 and common < 0.5)):
            continue
        if not same and not common and ratio < 0.84:
            continue
        reasons = ["题干一致" if same else "题干相近，需核对条件"]
        if _VALUES.findall(stem) != _VALUES.findall(other):
            reasons.append("数值、符号或限定条件有变化")
        if equal:
            reasons.append("选项内容与顺序一致")
        elif common == 1:
            reasons.append("选项次序不同，需重新核对")
        else:
            reasons.append("选项不完整或内容有差异")
        if contextual:
            reasons.append("材料或图示需对照原件")
        score = 100 if exact else min(99, round(75 * ratio + 25 * similarity, 1))
        options = [{"id": o["id"], "text": IMAGE_MARKER.sub("〔题图〕", o["text"]) or "〔题图〕"}
                   for o in choices]
        ranked.append((uid, {"score": score, "relation": "exact" if exact else "similar",
                             "reasons": reasons, "options": options}))
    ranked.sort(key=lambda item: item[1]["score"], reverse=True)
    top = ranked[:5]
    if not top:
        return []
    questions = {q["id"]: q for q in bank_store.question_list(db, [uid for uid, _ in top])}
    result = []
    for uid, match in top:
        q = questions[uid]
        years = set(_YEARS.findall(q["paper"]))
        result.append({**match, "question": q, "year": int(years.pop()) if len(years) == 1 else None})
    return result


def _identity(question):
    # Compare the actual evidence, ignoring material IDs, image captions and
    # option letters. Image IDs are content digests, not owner/upload UUIDs.
    def part(item, text="text"):
        return (visible(IMAGE_MARKER.sub("", item.get(text, ""))),
                tuple(image["id"] for image in item.get("images", [])))

    return (part(question, "stem"), sorted(part(o) for o in question["options"]),
            part(question.get("material") or {}))


def duplicate(db, question):
    expected = _identity(question)
    for row in db.execute("""
        SELECT q.stem,q.options_json,b.images_json,m.document_json
        FROM question_versions q JOIN bank_versions b ON b.question_id=q.id
        LEFT JOIN bank_materials m ON m.version_id=b.material_version_id WHERE q.question_type='single'
    """):
        if visible(IMAGE_MARKER.sub("", row["stem"])) != expected[0][0]:
            continue
        other = {"stem": row["stem"], "options": json.loads(row["options_json"]),
                 "images": json.loads(row["images_json"]), "material": json.loads(row["document_json"] or "{}")}
        if _identity(other) == expected:
            return True
    return False
