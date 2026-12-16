"""Validate a study archive and save a matched pair of local JSON and Markdown files."""

import argparse
import hashlib
import json
import os
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from backend.learning_api import LearningArchive


def notes(archive: LearningArchive, *, daily: bool = False) -> str:
    level = "##" if daily else "#"
    lines = [f"{level} {archive.day} · {archive.source}", "", f"来源标识  {archive.source_id}"]
    for entry in archive.entries:
        lines.extend(["", f"{level}# {entry.module} · {entry.concept}", "", f"记录标识  {entry.id}"])
        if entry.aliases:
            lines.extend(["", "别名  " + "、".join(entry.aliases)])
        fields = [
            ("原资料位置", entry.location),
            ("我的原问题", entry.question),
            ("讲解与适用条件", entry.explanation),
            ("已讲例子", entry.example),
            ("我的复述", entry.self_explanation),
            ("仍有疑问", entry.unresolved),
            ("建议下一步", entry.next_step),
        ]
        for title, text in fields:
            if text:
                lines.extend(["", level + "## " + title, "", text])
        if entry.question_refs:
            lines.extend(["", level + "## 关联题目", ""])
            for ref in entry.question_refs:
                status = "已见" if ref.seen else "待独立练习"
                lines.append(f"- {ref.paper} · {ref.qid}（{status}）")
    return "\n".join(lines) + "\n"


def publish(path: Path, content: str) -> None:
    """Make complete files visible without overwriting an earlier manual edit."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        name = Path(temp.name)
        try:
            data = content.encode("utf-8")
            temp.write(data)
            temp.flush()
            os.link(name, path)
        except FileExistsError:
            if path.read_bytes() != data:
                raise ValueError(f"{path} 已有不同内容，请先保留或移走该文件。") from None
        finally:
            name.unlink(missing_ok=True)


def parse_archives(data: bytes) -> list[LearningArchive]:
    raw = json.loads(data.decode("utf-8-sig"))
    documents = raw if isinstance(raw, list) else [raw]
    if not documents:
        raise ValueError("请提供一份或多份学习归档。")
    archives = [LearningArchive.model_validate(doc) for doc in documents]
    seen = set()
    for archive in archives:
        for entry in archive.entries:
            key = (archive.day, archive.source_id, entry.id)
            if key in seen:
                raise ValueError(f"{archive.day} 同一来源的记录 {entry.id} 重复，请合并后重试。")
            seen.add(key)
    return archives


def filename(day, content: str) -> str:
    digest = hashlib.sha256(content.encode("utf-8")).hexdigest()[:16]
    return f"{day}-{digest}"


def save(archives: list[LearningArchive], output: Path) -> None:
    by_day = defaultdict(list)
    documents = []
    for archive in archives:
        by_day[archive.day].append(archive)
        content = archive.model_dump_json(indent=2) + "\n"
        name = filename(archive.day, content)
        markdown = output / "notes" / f"{name}.md"
        publish(markdown, notes(archive))
        documents.append((output / "inbox" / f"{name}.json", content, markdown, len(archive.entries)))

    if len(archives) > 1:
        for day, sources in sorted(by_day.items()):
            count = sum(len(source.entries) for source in sources)
            parts = [f"# {day} 学习汇总\n\n本批归档共 {count} 条记录。"]
            parts.extend(notes(source, daily=True) for source in sources)
            content = "\n\n".join(parts)
            summary = output / "daily" / f"{filename(day, content)}.md"
            publish(summary, content)
            print(f"分日汇总  {summary}")

    # The inbox only contains validated, complete single-source files.
    for inbox, content, markdown, count in documents:
        publish(inbox, content)
        print(f"{count} 条学习记录\n导入文件  {inbox}\n阅读笔记  {markdown}")


def main() -> int:
    parser = argparse.ArgumentParser(description="校验 R-13 学习归档并生成导入文件和阅读笔记。")
    parser.add_argument("file", nargs="?", type=Path, help="UTF-8 JSON 对象或归档数组，省略时读取标准输入")
    parser.add_argument("--output", type=Path, default=ROOT / ".local-data" / "learning")
    args = parser.parse_args()
    try:
        data = args.file.read_bytes() if args.file else sys.stdin.buffer.read()
        save(parse_archives(data), args.output)
    except (OSError, ValueError) as exc:
        print(f"归档失败。{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
