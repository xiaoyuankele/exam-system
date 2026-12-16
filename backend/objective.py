"""Option identity and answer history shared by import, practice and review."""

import re


TYPES = {"单选": "single", "多选": "multiple", "不定项": "variable", "判断": "judgment", "主观题": "written"}
COMBINATIONS = {"multiple", "variable"}


def normalize(kind, value, option_ids):
    """Single-choice IDs are opaque. Combinations are sets of uppercase option letters."""
    if kind not in COMBINATIONS:
        if value not in option_ids:
            raise ValueError("选项不属于该题")
        return value
    if not re.fullmatch("[A-Z]+", value) or not set(value) <= option_ids:
        raise ValueError("组合中只能包含本题的大写选项字母")
    if len(value) != len(set(value)):
        raise ValueError("组合中有重复选项")
    return "".join(sorted(value))


def reference(kind, value, option_ids):
    if kind in COMBINATIONS:
        if re.fullmatch(r"[A-Z](?:\s*[,，、]\s*[A-Z])+", value):
            value = re.sub(r"[\s,，、]", "", value)
        if kind == "multiple" and len(value) < 2:
            raise ValueError("多选题的参考答案至少需要两项")
    return normalize(kind, value, option_ids)


def history(kind, decision, final):
    choices = list(decision.get("choices", []))
    for selected in (decision.get("selected"), final):
        if selected and (not choices or selected != choices[-1]):
            choices.append(selected)
    if kind in COMBINATIONS and not final and choices and choices[-1]:
        choices.append("")
    return choices


def changed(kind, choices):
    if kind in COMBINATIONS:
        return any(not set(previous) <= set(current) for previous, current in zip(choices, choices[1:]))
    return len(set(choices)) > 1


def display(kind, value):
    if kind in COMBINATIONS:
        return "、".join(value) or "未选"
    if kind == "judgment":
        return "A（正确）" if value == "A" else "B（错误）"
    return value
