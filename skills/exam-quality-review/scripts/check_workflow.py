"""Check the local skill catalog, skill links and shared ledger without editing them."""

import re
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
SKILL_NAME = r"exam-[a-z0-9-]+"
LINK = re.compile(r"\[[^]]*\]\(([^)]+)\)")


def check_index(label, entries, skills):
    errors = []
    counts = Counter(entries)
    for name in sorted(skills | counts.keys()):
        if name not in skills:
            errors.append(f"{label} 引用了不存在的技能 {name}")
        elif counts[name] != 1:
            errors.append(f"{label} 的 {name} 登记了 {counts[name]} 次，应为 1 次")
    return errors


def ledger_ids(ledger):
    # Only tables headed 编号 define entries. Other tables may cite an ID many times.
    in_index = False
    for line in ledger.splitlines():
        if not line.startswith("|"):
            in_index = False
        elif re.match(r"^\|\s*编号\s*\|", line):
            in_index = True
        elif in_index:
            match = re.match(r"^\|\s*([PRTQ]-\d+)\s*\|", line)
            if match:
                yield match[1]


def main():
    errors = []
    files = sorted((ROOT / "skills").glob("*/SKILL.md"))
    names = {path.parent.name for path in files}
    if not names:
        errors.append("skills/ 中没有找到项目技能")
    for path in files:
        content = path.read_text(encoding="utf-8")
        name = re.search(r"^name:\s*(\S+)", content, re.MULTILINE)
        if not name or name[1] != path.parent.name:
            errors.append(f"{path.relative_to(ROOT)} 的名称与目录不一致")
        for target in LINK.findall(content):
            local = target.split("#")[0]
            if local and "://" not in local and not (path.parent / local).exists():
                errors.append(f"{path.relative_to(ROOT)} 的引用失效 {target}")

    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    links = re.findall(rf"\[({SKILL_NAME})\]\(([^)]+)\)", agents)
    errors.extend(check_index("AGENTS.md", [name for name, _ in links], names))
    for name, target in links:
        if target != f"skills/{name}/SKILL.md":
            errors.append(f"AGENTS.md 中 {name} 的路径错误 {target}")

    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    diagrams = re.findall(r"```mermaid\n(.*?)```", readme, re.DOTALL)
    diagram_names = re.findall(rf"\b{SKILL_NAME}\b", "\n".join(diagrams))
    errors.extend(check_index("README.md 架构图", diagram_names, names))

    ledger = (ROOT / "REQUIREMENTS.md").read_text(encoding="utf-8")
    ids = Counter(ledger_ids(ledger))
    if not ids:
        errors.append("REQUIREMENTS.md 中未找到编号表")
    for key, count in ids.items():
        if count > 1:
            errors.append(f"REQUIREMENTS.md 编号 {key} 重复 {count} 次")

    if errors:
        print("\n".join(errors))
        return 1
    print(f"已核对 {len(files)} 个技能、项目入口、架构图、技能链接与 {len(ids)} 个台账编号。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
