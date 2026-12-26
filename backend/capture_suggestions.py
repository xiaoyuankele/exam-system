"""Match only existing labels. Suggestions never write learning evidence."""

import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path

from .bank_store import outline
from .learning_import import _key


def catalog(db):
    # A confirmed personal name or alias takes precedence over a catalog label.
    labels = defaultdict(set)
    for row in db.execute("""
        SELECT c.module, c.concept, n.name FROM visible_concepts c
        LEFT JOIN learning_names n ON n.concept_id = c.id
    """):
        for name in (row["concept"], row["name"]):
            if name:
                labels[_key(row["module"]), _key(name)].add((row["module"], row["concept"]))
    for group in outline():
        for topic in group["topics"]:
            key = (_key(group["module"]), _key(topic))
            labels.setdefault(key, {(group["module"], topic)})
    return labels


def _kind(text):
    if re.search(r"[?？]|为什么|为何|怎么|如何|不懂|疑问|不明白|哪[一里个]|是否", text):
        return "question"
    if re.search(r"反思|我误|我把|我以为|我忽略|漏看|下次|容易错", text):
        return "reflection"
    if re.search(r"技巧|口诀|先看|先找|记住|注意|诀窍|窍门|速算", text):
        return "tip"
    return "note"


def _match(labels, text, context):
    module = context.get("module", "")
    if context.get("concept"):
        return module, context["concept"], "来自记录时的考点，请核对归属。"
    scope = _key(module)
    for raw, reason in ((text, "原文"), (context.get("quote", ""), "所选文字")):
        normalized = _key(raw)
        if not normalized:
            continue
        found = [(name, target) for (group, name), targets in labels.items()
                 if (not scope or group == scope) and name and name in normalized
                 for target in targets]
        # Ignore a shorter name contained in a more specific match.
        hits = {pair for name, pair in found if not any(name != other and name in other for other, _ in found)}
        if len(hits) == 1:
            return (*hits.pop(), f"{reason}与已有考点或别名相符。")
        if hits:
            return module, "", f"{reason}匹配多个考点，请选择或拆分。"
    return module, "", "暂时无法确定考点，请手动归类。"


def suggest(labels, context, text, extracted=""):
    items = []
    for source in (text, extracted):
        for piece in re.split(r"(?:\r?\n)+|(?<=[；;！？?。])\s*", source, maxsplit=7):
            content = piece.strip()
            if not content:
                continue
            module, concept, reason = _match(labels, content, context)
            items.append({"module": module, "concept": concept, "kind": _kind(content),
                          "content": content, "reason": reason, "origin": "rule"})
    return items


def _prompt(item):
    from .local_review import _excerpt

    text = _excerpt(item["content"], 600)
    if not text or any(v and (len(v) > 100 or not _excerpt(v, 100)) for v in (item["module"], item["concept"])):
        return None
    module = item["module"]
    topics = [topic for group in outline() if not module or group["module"] == module
              for topic in group["topics"]]
    # Give the small model a short local vocabulary. The final selection must
    # be either one of these labels or a verbatim phrase in this exact excerpt.
    overlap = set(text)
    topics.sort(key=lambda s: len(overlap.intersection(s)), reverse=True)
    names = [topic for topic in topics[:10] if overlap.intersection(topic)]
    if item["concept"]:
        names = [item["concept"]]
    modules = [module] if module else list(dict.fromkeys(group["module"] for group in outline()))
    return {"原话": text, "备选模块": modules, "候选考点": names}


def _validated(candidate, prompt, rule):
    if (not isinstance(candidate, dict) or set(candidate) != {"kind", "module", "concept"}
            or not all(isinstance(v, str) for v in candidate.values())):
        return None
    kind, module, concept = (candidate[k].strip() for k in ("kind", "module", "concept"))
    if kind not in {"question", "tip", "reflection", "note"}:
        return None
    if module and module not in prompt["备选模块"]:
        return None
    if (concept and concept not in prompt["候选考点"]
            and not (concept in prompt["原话"] and re.fullmatch(r"[\w·]{2,24}", concept))):
        return None
    if rule["concept"]:
        concept = rule["concept"]
    if not rule["module"] and concept in prompt["候选考点"]:
        module = next((g["module"] for g in outline() if concept in g["topics"]), module)
    return {**rule, "kind": kind, "module": rule["module"] or module, "concept": concept,
            "reason": "本机模型根据原话建议，请核对分类与考点。", "origin": "model"}


def refine(items):
    from . import local_review
    from .offline import offline_env

    if not items:
        return items, ""
    if not local_review.available():
        return items, "本机模型未就绪，已保留规则建议，可手动整理或稍后重试。"
    prompts = [(i, prompt) for i, item in enumerate(items[:8]) if (prompt := _prompt(item))]
    fallback = "部分内容未通过本机核对，已保留规则建议，可手动整理或重试。"
    if not prompts:
        return items, fallback
    python, model = local_review._runtime()
    worker = Path(__file__).with_name("review_worker.py")
    try:
        result = subprocess.run(
            [str(python), "-I", str(worker), str(model.resolve(strict=True)), "--capture"],
            input=json.dumps([p for _, p in prompts], ensure_ascii=False).encode(),
            env=offline_env(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120, check=True,
        )
        output = json.loads(result.stdout)
        if not isinstance(output, list) or len(output) != len(prompts):
            return items, fallback
    except (OSError, ValueError, subprocess.SubprocessError, RecursionError):
        return items, fallback
    updated = items.copy()
    for (index, prompt), candidate in zip(prompts, output):
        if suggestion := _validated(candidate, prompt, items[index]):
            updated[index] = suggestion
    return updated, "" if all(s["origin"] == "model" for s in updated) else fallback
