"""Topic evidence, recall checks and new-question practice."""

import json
from collections import Counter, defaultdict
from datetime import timedelta
from functools import cache
from pathlib import Path
from uuid import uuid4

from . import bank_store, learning, performance
from .exam_store import StoreError, exam_transaction
from .learning_import import _key


INTERVALS = (0, 1, 3, 7, 14, 30)


def _identity(module, topic):
    return _key(module), _key(topic)


@cache
def _builtin_names():
    return {_identity(g["module"], topic): (g["module"], topic)
            for g in bank_store.outline() for topic in g["topics"]}


def _canonical(names):
    return next((key for key in names if key in _builtin_names()), names[0])


@cache
def _prompts():
    file = Path(__file__).resolve().parents[1] / "content" / "recall.json"
    return json.loads(file.read_text(encoding="utf-8"))


def _topic(module, category, topic, *, builtin=False):
    prompt = _prompts().get(topic, {}) if builtin else {}
    question = prompt.get("question") if builtin else f"请用自己的话解释「{topic}」适用的条件，并举一个不适用的例子。"
    return {
        "module": module, "category": category, "topic": topic, "builtin": builtin,
        "question": question, "reference": prompt.get("reference"),
        "concept_ids": [], "learned": False, "retold": False, "unresolved": False,
        "material_bookmarks": [], "open_task_id": None, "open_concept_id": None,
        "available": 0, "attempted": 0, "correct": 0, "wrong": 0, "unanswered": 0,
        "guess": 0, "assisted": 0, "reasons": [], "history": [],
        "due_day": None, "interval_days": 0, "last_rating": None,
    }


def _attach_concept(topic, concept):
    topic["concept_ids"].append(concept["id"])
    records = concept["records"]
    bookmarks = concept.get("material_bookmarks", [])
    topic["material_bookmarks"].extend(bookmarks)
    topic["learned"] |= bool(records or bookmarks or concept["reflection"])
    topic["retold"] |= bool(concept["reflection"].strip() or any(r["self_explanation"].strip() for r in records))
    topic["unresolved"] |= not concept["resolved"] and any(r["unresolved"] for r in records)
    for practice in concept["practices"]:
        if not practice["attempt_id"]:
            topic["open_task_id"] = practice["task_id"]
            topic["open_concept_id"] = concept["id"]
            break
    if not topic["builtin"]:
        for record in records:
            reference = "\n".join(filter(None, (record["explanation"], record["example"])))
            if reference:
                topic["reference"] = reference
                break


def _catalog(connection):
    topics = {}
    for group in bank_store.outline():
        for title in group["topics"]:
            key = _identity(group["module"], title)
            topics[key] = _topic(group["module"], group["category"], title, builtin=True)
    concepts = learning.concepts_with_bookmarks(connection)
    by_concept, aliases = {}, {}
    for concept_id, concept in concepts.items():
        names = [_identity(concept["module"], name) for name in [concept["concept"], *concept["aliases"]]]
        # The canonical name takes precedence. One set of aliases must not inflate coverage.
        key = _canonical(names)
        if key not in topics:
            topics[key] = _topic(concept["module"], "自定义", concept["concept"])
        _attach_concept(topics[key], concept)
        by_concept[concept_id] = key
        for name in names:
            if name not in topics:
                aliases[name] = key
    return topics, concepts, by_concept, aliases


def _question_evidence(connection, topics, concepts, by_concept, aliases):
    # One stable key can arrive both by a manual link and by primary classification.
    # Resolve the current version for practice, then count historical evidence once per topic.
    linked = defaultdict(set)
    excluded_ids = set()
    for concept_id, concept in concepts.items():
        for link in concept["links"]:
            if link["question_id"]:
                linked[link["question_id"]].add(by_concept[concept_id])
                if link["seen"]:
                    excluded_ids.add(link["question_id"])

    unavailable = {row[0] for row in connection.execute("""
        SELECT question_key FROM question_contacts
        UNION SELECT question_key FROM course_known
        UNION SELECT q.question_key FROM all_seen_examples x JOIN bank_versions b USING(paper,qid)
              JOIN question_versions q ON q.id=b.question_id
        UNION SELECT q.question_key FROM learning_practices p
              JOIN question_versions q ON q.id = p.question_id
    """)}
    assignments = defaultdict(set)
    available = defaultdict(list)
    rows = connection.execute("""
        SELECT b.question_id, b.paper, b.qid, q.question_key, q.question_type, c.module, c.category, c.topic
        FROM bank_current b JOIN question_versions q ON q.id = b.question_id
        LEFT JOIN question_classifications c ON c.question_key = q.question_key
        ORDER BY b.paper, b.number, b.qid
    """)
    for row in rows:
        stable = row["question_key"]
        keys = assignments[stable]
        keys.update(linked[row["question_id"]])
        if row["topic"] and bank_store.UNCLASSIFIED not in (row["module"], row["topic"]):
            name = _identity(row["module"], row["topic"])
            key = aliases.get(name, name)
            if key not in topics:
                topics[key] = _topic(row["module"], row["category"], row["topic"])
            keys.add(key)
        if row["question_type"] != "written" and stable not in unavailable and row["question_id"] not in excluded_ids:
            for key in keys:
                available[key].append(row)

    # Rows are newest first. Keep lifetime counts, but retire reminders only
    # for attempts strictly before a later independent success on a fresh question.
    verified = {}
    current = defaultdict(Counter)
    for row in performance.report_rows(connection):
        if row["question_type"] == "written":
            continue
        for key in assignments.get(row["question_key"], ()):
            topic = topics[key]
            if row["mode"] == "independent" and row["outcome"] in ("correct", "wrong"):
                topic["attempted"] += 1
                topic["correct"] += int(row["outcome"] == "correct")
                if row["outcome"] == "correct":
                    verified.setdefault(key, row["attempt_id"])
            signals = []
            if row["outcome"] in ("wrong", "unanswered"):
                signals.append(row["outcome"])
            if row["mode"] == "assisted" or row["hint_used"]:
                signals.append("assisted")
            elif row["mode"] == "guess":
                signals.append("guess")
            for signal in signals:
                topic[signal] += 1
            if key not in verified or verified[key] == row["attempt_id"]:
                current[key].update(signals)
    for key, topic in topics.items():
        topic["active_signals"] = current[key]
    for key, candidates in available.items():
        topics[key]["available"] = len(candidates)
    return available


def _history(connection, topics, by_concept):
    for row in connection.execute("SELECT * FROM knowledge_checks ORDER BY day DESC, rowid DESC"):
        saved_key = _identity(row["module"], row["topic"])
        # Custom checks follow a renamed concept. Built-in prompts keep their original identity.
        key = saved_key if row["builtin"] and saved_key in topics else by_concept[row["concept_id"]]
        item = topics[key]
        item["history"].append(dict(row))
        if item["last_rating"] is None:
            item.update(last_rating=row["rating"], interval_days=row["interval_days"], due_day=row["due_day"])


def _reasons(topic, today):
    reasons = []
    if topic["unresolved"]:
        reasons.append("仍有未解决的疑问")
    for field, label in (("wrong", "答错"), ("unanswered", "漏答"), ("guess", "猜答"), ("assisted", "借助提示")):
        if topic["active_signals"][field]:
            reasons.append(f"{label} {topic['active_signals'][field]} 次")
    if topic["last_rating"] in ("again", "hard"):
        reasons.append("上次自检需要重学" if topic["last_rating"] == "again" else "上次自检较难")
    if topic["due_day"] and topic["due_day"] <= today.isoformat():
        reasons.append("已到复习日期")
    return reasons


def overview(path):
    with exam_transaction(path) as (connection, now):
        today = now.astimezone().date()
        topics, concepts, by_concept, aliases = _catalog(connection)
        _question_evidence(connection, topics, concepts, by_concept, aliases)
        _history(connection, topics, by_concept)
        for item in topics.values():
            item["reasons"] = _reasons(item, today)
        return {"today": today, "topics": list(topics.values())}


def _ensure_concept(connection, item):
    if item["concept_ids"]:
        return item["concept_ids"][0]
    # No archive entry exists yet. Only actual learning records own aliases;
    # learning_import also matches these new concepts directly by canonical name.
    concept_id = str(uuid4())
    connection.execute("INSERT INTO learning_concepts(id,module,concept) VALUES (?, ?, ?)",
                       (concept_id, item["module"], item["topic"]))
    return concept_id


def _interval(history, day, rating):
    # Multiple checks today use the same baseline from the previous study day.
    previous = next((h["interval_days"] for h in history if h["day"] < day), 0)
    if rating == "again":
        return 0
    change = {"hard": -1, "good": 1, "easy": 2}[rating]
    index = min(len(INTERVALS) - 1, max(1, INTERVALS.index(previous) + change))
    return INTERVALS[index]


def check(path, check_id, module, topic, answer, rating):
    with exam_transaction(path) as (connection, now):
        old = connection.execute("SELECT * FROM knowledge_checks WHERE id = ?", (check_id,)).fetchone()
        key = _identity(module, topic)
        if old:
            if (_identity(old["module"], old["topic"]) == key
                    and old["answer"] == answer and old["rating"] == rating):
                return
            raise StoreError(409, "check_conflict", "本次自检已保存，请刷新后核对。")
        topics, concepts, by_concept, aliases = _catalog(connection)
        if key not in topics:
            _question_evidence(connection, topics, concepts, by_concept, aliases)
        if key not in topics:
            raise StoreError(404, "topic_not_found", "找不到该模块下的考点。")
        _history(connection, topics, by_concept)
        item = topics[key]
        concept_id = _ensure_concept(connection, item)
        today = now.astimezone().date()
        interval = _interval(item["history"], today.isoformat(), rating)
        connection.execute("""
            INSERT INTO knowledge_checks(id, concept_id, module, topic, builtin, day, question, reference,
                                         answer, rating, interval_days, due_day)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (check_id, concept_id, item["module"], item["topic"], item["builtin"], today.isoformat(),
              item["question"], item["reference"], answer, rating, interval,
              (today + timedelta(days=interval)).isoformat()))


def practice(path, module, topic):
    with exam_transaction(path) as (connection, _):
        topics, concepts, by_concept, aliases = _catalog(connection)
        candidates = _question_evidence(connection, topics, concepts, by_concept, aliases)
        key = _identity(module, topic)
        item = topics.get(key)
        if item is None:
            raise StoreError(404, "topic_not_found", "找不到该模块下的考点。")
        if item["open_task_id"]:
            learning.resume_practice(connection, item["open_task_id"])
            return {"task_id": item["open_task_id"], "concept_id": item["open_concept_id"]}
        if not candidates[key]:
            raise StoreError(409, "no_new_question", "该考点还缺未见过的新题，请先关联或导入题目。")
        concept_id = _ensure_concept(connection, item)
        available = {row["question_id"] for row in candidates[key]}
        links = concepts[concept_id]["links"] if concept_id in concepts else []
        question_id = next((link["question_id"] for link in links if link["question_id"] in available),
                           candidates[key][0]["question_id"])
        task_id = learning.insert_learning_practice(connection, concept_id, question_id, item["topic"])
        return {"task_id": task_id, "concept_id": concept_id}


def review_targets(connection, concept_ids):
    """Resolve the same names as the map, without loading practice history for the calendar."""
    if not concept_ids:
        return {}
    labels, names = {}, defaultdict(list)
    for row in connection.execute("""
        SELECT c.id, c.module, c.concept, n.name FROM learning_concepts c
        LEFT JOIN learning_names n ON n.concept_id = c.id
        WHERE c.id IN (SELECT value FROM json_each(?)) ORDER BY n.rowid
    """, (json.dumps(list(concept_ids)),)):
        cid = row["id"]
        if cid not in labels:
            labels[cid] = (row["module"], row["concept"])
            names[cid].append(_identity(*labels[cid]))
        if row["name"]:
            names[cid].append(_identity(row["module"], row["name"]))
    return {cid: _builtin_names().get(_canonical(keys), labels[cid]) for cid, keys in names.items()}


def scheduled_targets(connection, day, *, exclude=None, reviews_only=False):
    # A map task owns an immutable origin. Older manually linked tasks only
    # carry concept_id, and a matching title alone carries no identity.
    rows = connection.execute("""
        SELECT id, status, minutes, review_module, review_topic,
               CASE WHEN review_topic IS NULL THEN concept_id ELSE review_concept_id END AS origin
        FROM plan_items WHERE day = ? AND status <> 'cancelled' AND id IS NOT ?
          AND (review_topic IS NOT NULL OR (NOT ? AND concept_id IS NOT NULL))
        ORDER BY status = 'done' DESC, rowid
    """, (day, exclude, reviews_only)).fetchall()
    targets = review_targets(connection, {row["origin"] for row in rows if row["origin"]})
    by_id, by_name = {}, {}
    for row in rows:
        source = row["origin"]
        other = targets.get(source, (row["review_module"], row["review_topic"]))
        if source:
            by_id.setdefault(source, row)
        by_name.setdefault(_identity(*other), row)
    return by_id, by_name


def scheduled_review(connection, day, module, topic, concept_id, *, exclude=None, reviews_only=False):
    by_id, by_name = scheduled_targets(connection, day, exclude=exclude, reviews_only=reviews_only)
    if concept_id in by_id:
        return by_id[concept_id]["id"]
    if concept_id and by_name:
        module, topic = review_targets(connection, {concept_id}).get(concept_id, (module, topic))
    prior = by_name.get(_identity(module, topic))
    return prior["id"] if prior else None


_TASKS = {
    None: ("考点复习", "review", "独立回答一道辨析题，对照参考要点完成自评。"),
    "clarify": ("澄清疑问", "theory", "回看原问题和讲解，写下疑点是否解决。"),
    "continue": ("继续练习", "practice", "接着完成未交练习，交卷后确认作答方式。"),
    "verify": ("确认作答方式", "review", "核对原题，确认独立、猜答或提示情况。"),
    "link": ("关联新题", "review", "复习考点并为它关联一道未见过的新题。"),
    "practice": ("独立练习", "practice", "独立完成一道该考点的新题，确认作答方式。"),
    "retest": ("新题复测", "practice", "回看原先的判断依据，换一道新题独立验证。"),
}


def schedule(path, module, topic, day, concept_id=None, action=None, minutes=None):
    if action not in _TASKS:
        raise StoreError(422, "invalid_action", "请选择可执行的学习动作。")
    with exam_transaction(path) as (connection, now):
        topics, concepts, by_concept, aliases = _catalog(connection)
        key = _identity(module, topic)
        key = aliases.get(key, key)
        if concept_id:
            if concept_id not in by_concept:
                raise StoreError(404, "concept_not_found", "找不到该学习概念。")
            if by_concept[concept_id] != key:
                raise StoreError(409, "concept_changed", "考点归属已变化，请重新核对建议。")
        if key not in topics or action:
            _question_evidence(connection, topics, concepts, by_concept, aliases)
        item = topics.get(key)
        if not item:
            raise StoreError(404, "topic_not_found", "找不到该模块下的考点。")
        module, topic = item["module"], item["topic"]
        date_text = day.isoformat()
        concept_id = concept_id or next(iter(item["concept_ids"]), None)
        prior = scheduled_review(connection, date_text, module, topic, concept_id)
        if prior:
            return {"id": prior}
        if action:
            from .strategy import priority

            _history(connection, topics, by_concept)
            hidden = {r[0] for r in connection.execute("SELECT id FROM tasks WHERE hidden")}
            choice = priority(concepts.get(concept_id), item, day, hidden)
            if not choice or choice[1] != action or day != now.astimezone().date() + timedelta(days=1):
                raise StoreError(409, "stale_strategy", "学习状态或执行日期已变化，请重新查看建议。")
        item_id = str(uuid4())
        label, activity, criterion = _TASKS[action]
        connection.execute("""
            INSERT INTO plan_items(id, day, original_day, title, activity, minutes, criterion,
                                   concept_id, status, review_module, review_topic, review_concept_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)
        """, (item_id, date_text, date_text, f"{label} · {module} · {topic}", activity, minutes or 10,
              criterion, concept_id, module, topic, concept_id))
        return {"id": item_id}
