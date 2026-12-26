"""Tomorrow's bounded recommendations, calculated from confirmed evidence."""

from datetime import timedelta

from . import exam_store, knowledge


def priority(concept, topic, day, hidden):
    if concept is None and not topic["active_signals"]:
        return None
    if concept and (concept["defer_until"] or "") > day.isoformat():
        return None
    action = concept["suggestion"]["action"] if concept else None
    latest = concept["practices"][0] if concept and concept["practices"] else None
    if action == "clarify":
        return 0, action, 5, "还有本人标记的疑问，先核对原问题与讲解。"
    if action == "continue":
        if latest["task_id"] in hidden:
            return None
        return 1, action, 10, "上次学习练习还没交卷，可以从原题继续。"
    if action == "verify":
        return 2, action, 3, "上次已交卷，尚未确认作答方式，先核对这次是否独立。"

    due = topic["due_day"] and topic["due_day"] <= day.isoformat()
    signals = topic["active_signals"]
    reasons = knowledge._reasons(topic, day)
    if due:
        reasons = [f"{topic['due_day']} 到期复习", *(s for s in reasons if s != "已到复习日期")]
    if not due and not signals and (action == "done" or topic["correct"]):
        return None
    if not due and not signals and topic["due_day"] and not latest and concept and not concept["records"]:
        return None
    if not topic["available"]:
        action = "link"
    elif signals or topic["attempted"] or latest:
        action = "retest"
    else:
        action = "practice"
    if topic["attempted"]:
        reasons.append(f"独立新题答对 {topic['correct']}/{topic['attempted']} 题")
    if action == "link":
        reasons.append("还缺可用于验证的陌生题，复习后关联新题")
    elif action == "retest":
        reasons.append("换一道陌生题独立复测")
    else:
        reasons.append("已有可练的陌生题，先独立尝试")
    rank = 3 if due else 4 if signals["wrong"] else 5 if signals else 6 if action == "practice" else 7
    return rank, action, 5 if action == "link" else 10, "；".join(reasons) + "。"


def read(path, minutes):
    day = exam_store.utc_now().astimezone().date() + timedelta(days=1)
    result = {"day": day, "budget": minutes, "used": 0, "items": []}
    if not minutes:
        return result
    # This route only reads committed evidence. It does not settle overdue
    # mocks, materialize catalog topics, or create tomorrow's tasks.
    with exam_store._transaction(path) as db:
        topics, concepts, by_concept, aliases = knowledge._catalog(db)
        knowledge._question_evidence(db, topics, concepts, by_concept, aliases)
        knowledge._history(db, topics, by_concept)
        by_id, by_topic = knowledge.scheduled_targets(db, day.isoformat())
        hidden = {r[0] for r in db.execute("SELECT id FROM tasks WHERE hidden")}

    candidates = []
    for key, topic in topics.items():
        for cid in topic["concept_ids"] or [None]:
            concept = concepts.get(cid)
            choice = priority(concept, topic, day, hidden)
            if not choice:
                continue
            rank, action, duration, reason = choice
            plan = by_id.get(cid) or by_topic.get(key)
            if plan and plan["status"] == "done":
                continue
            item = {"concept_id": cid, "module": concept["module"] if concept else topic["module"],
                    "concept": concept["concept"] if concept else topic["topic"],
                    "action": action, "reason": reason, "minutes": plan["minutes"] if plan else duration,
                    "correct": topic["correct"], "total": topic["attempted"],
                    "plan_item_id": plan["id"] if plan else None}
            candidates.append((bool(plan), rank, key, item))

    selected = set()
    for scheduled, _, key, item in sorted(candidates, key=lambda c: c[:3]):
        if key in selected or (not scheduled and result["used"] >= minutes):
            continue
        selected.add(key)
        if not scheduled:
            item["minutes"] = min(item["minutes"], minutes - result["used"])
            result["used"] += item["minutes"]
        result["items"].append(item)
        if len(selected) == 3:
            break
    return result
