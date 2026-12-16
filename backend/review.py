"""Evidence and personal corrections for one submitted attempt."""

import json
from collections import Counter, defaultdict
from functools import cache
from pathlib import Path
from uuid import uuid4

from . import bank_store, exam_store, knowledge, objective, performance
from .exam_store import StoreError, exam_transaction


REVIEW_ITEMS = """
    SELECT i.*, p.day AS plan_day, p.status AS plan_status
    FROM review_items i LEFT JOIN plan_items p ON p.id = i.plan_item_id
    WHERE i.attempt_id = ?
"""


@cache
def _methods():
    file = Path(__file__).resolve().parents[1] / "content" / "review-prompts.json"
    methods = json.loads(file.read_text(encoding="utf-8"))
    return {(group["module"], group["category"]): methods[group["category"]]
            for group in bank_store.outline() if group["category"] in methods}


def _public_item(row):
    return {
        "question_id": row["question_id"], "signals": json.loads(row["signals_json"]),
        "evidence": json.loads(row["evidence_json"]), "prompt": row["prompt"],
        "suggestion": row["suggestion"], "ai_prompt": row["ai_prompt"],
        "cause": row["cause"], "reflection": row["reflection"], "version": row["version"],
        "plan_item_id": row["plan_item_id"], "concept_id": row["concept_id"],
        "plan_day": row["plan_day"], "plan_status": row["plan_status"],
    }


def _item(db, attempt_id, question_id):
    row = db.execute(REVIEW_ITEMS + " AND i.question_id = ?",
                     (attempt_id, question_id)).fetchone()
    if not row:
        raise StoreError(404, "review_item_not_found", "找不到该次作答的复盘项，请先生成复盘。")
    return row


def state(db, attempt_id, facts, *, has_objective):
    from .local_review import available

    result = {"review": None, "review_status": "not_started", "review_error": None,
              "local_review_available": has_objective and available()}
    if not db.execute("SELECT 1 FROM schema_migrations WHERE version=14").fetchone():
        return result
    row = db.execute("SELECT * FROM attempt_reviews WHERE attempt_id = ?", (attempt_id,)).fetchone()
    if row:
        query = REVIEW_ITEMS + " ORDER BY i.priority"
        items = db.execute(query, (attempt_id,)).fetchall()
        # Also refresh reviews from an earlier release or an earlier exposure record.
        if any(i["rule_mode"] != facts[attempt_id, i["question_id"]]["mode"] for i in items):
            row = prepare(db, attempt_id, refresh=True)
            items = db.execute(query, (attempt_id,)).fetchall()
        result.update(review_status=row["status"], review_error=row["error"], review={
            "source": row["source"], "summary": row["summary"], "items": [_public_item(i) for i in items],
        })
    return result


def _notes(db, task_id):
    notes = defaultdict(list)
    for mark in exam_store._annotations(db, task_id):
        target = "题干" if mark["target"] == "stem" else f"选项 {mark['option_id']}"
        quote = f"「{mark['quote']}」" if mark["quote"] else ""
        note = f"（{mark['note']}）" if mark["note"] else ""
        notes[mark["question_id"]].append((f"标记了{target}{quote}{note}", mark["note"]))
    # Only the typed region notes cross this boundary. Photo bytes stay in paper_pages.
    pages = db.execute("SELECT regions_json FROM paper_pages WHERE task_id = ? ORDER BY rowid", (task_id,))
    for index, page in enumerate(pages, 1):
        for region in json.loads(page["regions_json"]):
            note = region.get("note", "")
            notes[region["question_id"]].append((f"纸卷第 {index} 页选区" + (f"（{note}）" if note else ""), note))
    return notes


def _linked_concepts(db, task_id):
    linked = defaultdict(set)
    rows = db.execute("""
        WITH links AS (
            SELECT concept_id, paper, qid FROM learning_links UNION
            SELECT l.concept_id, ref.value ->> 'paper', ref.value ->> 'qid'
            FROM learning_current l, json_each(l.entry_json, '$.question_refs') ref
        )
        SELECT tq.question_id, links.concept_id FROM task_questions tq
        JOIN bank_versions b ON b.question_id = tq.question_id
        JOIN links ON links.paper = b.paper AND links.qid = b.qid WHERE tq.task_id = ?
    """, (task_id,))
    for row in rows:
        linked[row["question_id"]].add(row["concept_id"])
    result = {qid: next(iter(ids)) for qid, ids in linked.items() if len(ids) == 1}
    result.update(db.execute("SELECT question_id, concept_id FROM learning_practices WHERE task_id = ?", (task_id,)))
    return result


def _rule(question, selected, fact, notes):
    decision = fact.get("decision") or {}
    correct = question["correct_option_id"]
    kind = question.get("question_type", "single")
    if kind == "written":
        if selected:
            record = f"已写正文，去除空白后共 {len(''.join(selected.split()))} 字。"
        elif question.get("paper_page_ids"):
            record = "仅有纸面作答，请回看原图中的关联区域。"
        else:
            record = "这道主观题未写。"
        evidence = [record, *(label for label, _ in notes)]
        if decision.get("note", "").strip():
            evidence.append(f"当时的思路「{decision['note']}」")
        done = bool(selected or question.get("paper_page_ids"))
        prompt = "哪些表述能从材料中找到依据，还有哪些要点需要补充？" if done else "下次落笔前，先列出哪几个要点？"
        source = "对照材料和参考答案" if question.get("reference_answer") else "回到题干和材料"
        return ["written" if done else "unanswered"], evidence, prompt, source + "，逐条核对要点，再写下自己的反思。"
    combination = kind in objective.COMBINATIONS
    expected = objective.display(kind, correct)
    choice = objective.display(kind, selected) if selected else None
    signals = []
    if selected is None:
        signals.append("unanswered")
        facts = [f"未作答，参考选项 {expected}。"]
    else:
        if selected != correct:
            signals.append("wrong")
        facts = [f"你选了 {choice}，参考选项 {expected}。"]
    if combination:
        facts.append("按全部选项完全一致计分，少选或错选不得分。")
        if selected:
            missing = sorted(set(correct) - set(selected))
            extra = sorted(set(selected) - set(correct))
            if missing:
                facts.append("漏选了 " + "、".join(missing) + "。")
            if extra:
                facts.append("多选了 " + "、".join(extra) + "。")
    mode = fact["mode"]
    if mode in ("guess", "assisted", "repeat"):
        signals.append(mode)
        facts.append({"guess": "记录为猜答。", "assisted": "记录为借助提示。", "repeat": "此前已接触过这道题。"}[mode])
    if "assisted" not in signals and fact.get("hint_used"):
        signals.append("assisted")
        facts.append("作答时标记了使用提示。")
    choices = objective.history(kind, decision, selected)
    if objective.changed(kind, choices):
        signals.append("changed")
        facts.append("选择经过 " + " → ".join(objective.display(kind, c) for c in choices) + "。")
    for field, label in (("excluded", "排除"), ("uncertain", "待定")):
        if decision.get(field):
            signals.append(field)
            facts.append(f"标记{label}的选项有 " + "、".join(decision[field]) + "。")
    if decision.get("seconds") is not None:
        facts.append(f"已记录停留 {decision['seconds']} 秒。")
    note = decision.get("note", "").strip()
    if note:
        facts.append(f"当时的思路「{note}」")
    facts.extend(label for label, _ in notes)
    if not note and not any(text.strip() for _, text in notes):
        prompt = "当时没有留下判断理由，你卡在哪一步？" if selected is None else f"当时没有留下判断理由，你依据什么选了 {choice}？"
    elif "unanswered" in signals:
        prompt = "对照当时的记录，哪一步让你暂时跳过了这道题？"
    elif combination:
        prompt = f"逐项核对 {expected}，每一项分别能从原文哪句话推出？"
    elif "changed" in signals and choices[0] != selected:
        prompt = f"从 {objective.display(kind, choices[0])} 改选后，哪条条件支持最终选择 {choice}？"
    elif "wrong" in signals:
        prompt = f"对照原判断，哪条条件能区分 {choice} 和参考选项 {expected}？"
    else:
        prompt = "合上解析，你还能说出判断依据和适用条件吗？"
    if "wrong" in signals or "unanswered" in signals:
        suggestion = "对照原题与解析，写出第一处分歧，再独立完成一道同考点新题。"
    elif "guess" in signals or "assisted" in signals:
        suggestion = "遮住提示，复述决定答案的条件，再用一道陌生题验证。"
    else:
        suggestion = "换一个条件，检查原来的判断是否仍然成立。"
    method = _methods().get((fact["module"], fact["category"]))
    if method:
        suggestion = f"{method} {suggestion}"
    return signals, facts, prompt, suggestion


def prepare(db, attempt_id, *, refresh=False):
    saved = db.execute("SELECT * FROM attempt_reviews WHERE attempt_id = ?", (attempt_id,)).fetchone()
    if (saved and not refresh) or (not saved and refresh):
        return saved
    row = db.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    if not row:
        raise StoreError(404, "attempt_not_found", "找不到该作答记录。")
    questions = json.loads(row["grading_snapshot_json"])["questions"]
    answers = json.loads(row["answers_json"])
    notes = _notes(db, row["task_id"])
    concepts = _linked_concepts(db, row["task_id"])
    facts = performance.evidence(db, [attempt_id])
    items, counts = [], Counter()
    written_total = written_count = 0
    order = ("wrong", "unanswered", "guess", "assisted", "changed", "uncertain")
    for q in questions:
        qid = q["id"]
        signals, evidence, prompt, suggestion = _rule(q, answers.get(qid), facts[attempt_id, qid], notes[qid])
        if q.get("question_type") == "written":
            written_total += 1
            written_count += "written" in signals
        else:
            counts.update(signals)
        rank = next((i for i, signal in enumerate(order) if signal in signals), len(order))
        items.append((rank, qid, signals, evidence, prompt, suggestion))
    summary = ""
    if len(items) > written_total:
        prefix = "客观题共" if written_total else "共"
        summary = (f"{prefix} {len(items) - written_total} 题，练习分 {row['score']}/{row['max_score']}。"
                   f"答错 {counts['wrong']} 题，未答 {counts['unanswered']} 题，猜答 {counts['guess']} 题。")
    if written_total:
        summary += f"主观题共 {written_total} 题，已写 {written_count} 题，未写 {written_total - written_count} 题，供本人自评。"
    if saved and saved["source"] == "local":
        count = db.execute("SELECT count(ai_prompt) FROM review_items WHERE attempt_id = ?", (attempt_id,)).fetchone()[0]
        summary += f"本机模型为其中 {count} 题选出了追问。"
    db.execute("""
        INSERT INTO attempt_reviews(attempt_id, status, summary) VALUES (?, 'ready', ?)
        ON CONFLICT(attempt_id) DO UPDATE SET summary = excluded.summary
    """, (attempt_id, summary))
    items.sort(key=lambda item: item[0])
    db.executemany("""
        INSERT INTO review_items(attempt_id, question_id, priority, signals_json, evidence_json,
                                 prompt, suggestion, concept_id, rule_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(attempt_id, question_id) DO UPDATE SET priority = excluded.priority,
            signals_json = excluded.signals_json, evidence_json = excluded.evidence_json,
            prompt = excluded.prompt, suggestion = excluded.suggestion, rule_mode = excluded.rule_mode
    """, ((attempt_id, qid, i, json.dumps(signals), json.dumps(evidence, ensure_ascii=False), prompt,
           suggestion, concepts.get(qid), facts[attempt_id, qid]["mode"])
          for i, (_, qid, signals, evidence, prompt, suggestion) in enumerate(items)))
    return db.execute("SELECT * FROM attempt_reviews WHERE attempt_id = ?", (attempt_id,)).fetchone()


def correct(path, attempt_id, question_id, cause, reflection, version):
    with exam_transaction(path) as (db, _):
        item = _item(db, attempt_id, question_id)
        if (item["cause"], item["reflection"]) == (cause, reflection):
            return _public_item(item)
        if item["version"] != version:
            raise StoreError(409, "stale_review", "订正已更新，请保留草稿并重新核对。")
        db.execute("""
            UPDATE review_items SET cause = ?, reflection = ?, version = version + 1
            WHERE attempt_id = ? AND question_id = ?
        """, (cause, reflection, attempt_id, question_id))
        return _public_item(_item(db, attempt_id, question_id))


def _adoption_concept(db, task_id, question_id):
    known = _linked_concepts(db, task_id).get(question_id)
    if known:
        return known
    row = db.execute("""
        SELECT c.module, c.topic FROM question_versions q
        JOIN question_classifications c ON c.question_key = q.question_key WHERE q.id = ?
    """, (question_id,)).fetchone()
    if not row or bank_store.UNCLASSIFIED in (row["module"], row["topic"]):
        return None
    topics, _, _, aliases = knowledge._catalog(db)
    key = knowledge._identity(row["module"], row["topic"])
    topic = topics.get(aliases.get(key, key))
    return knowledge._ensure_concept(db, topic or {**dict(row), "concept_ids": []})


def adopt(path, attempt_id, question_id, day, minutes, title):
    requested = json.dumps([day.isoformat(), minutes, title], ensure_ascii=False)
    with exam_transaction(path) as (db, _):
        item = _item(db, attempt_id, question_id)
        if item["plan_item_id"]:
            if item["adoption_json"] != requested:
                raise StoreError(409, "already_adopted", "这道题已采纳进计划，请到原任务调整安排。")
            return _public_item(item)
        task_id = db.execute("SELECT task_id FROM attempts WHERE id = ?", (attempt_id,)).fetchone()[0]
        concept_id = _adoption_concept(db, task_id, question_id)
        plan_id = str(uuid4())
        db.execute("""
            INSERT INTO plan_items(id, day, original_day, title, activity, minutes, criterion, concept_id, status)
            VALUES (?, ?, ?, ?, 'review', ?, ?, ?, 'todo')
        """, (plan_id, day.isoformat(), day.isoformat(), title, minutes, item["suggestion"], concept_id))
        db.execute("""
            UPDATE review_items SET plan_item_id = ?, concept_id = ?, adoption_json = ?
            WHERE attempt_id = ? AND question_id = ?
        """, (plan_id, concept_id, requested, attempt_id, question_id))
        return _public_item(_item(db, attempt_id, question_id))
