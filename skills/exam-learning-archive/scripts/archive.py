"""Validate a study archive and save a matched pair of local JSON and Markdown files."""

import argparse
import hashlib
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from backend.learning_api import LearningArchive


def notes(archive: LearningArchive) -> str:
    lines = [f"# {archive.day} · {archive.source}", "", f"来源标识  {archive.source_id}"]
    for entry in archive.entries:
        lines.extend(["", f"## {entry.module} · {entry.concept}", "", f"记录标识  {entry.id}"])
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
                lines.extend(["", "### " + title, "", text])
        if entry.question_refs:
            lines.extend(["", "### 关联题目", ""])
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


def main() -> int:
    parser = argparse.ArgumentParser(description="校验 R-13 学习归档并生成导入文件和阅读笔记。")
    parser.add_argument("file", nargs="?", type=Path, help="UTF-8 JSON 文件，省略时读取标准输入")
    parser.add_argument("--output", type=Path, default=ROOT / ".local-data" / "learning")
    args = parser.parse_args()
    try:
        data = args.file.read_bytes() if args.file else sys.stdin.buffer.read()
        archive = LearningArchive.model_validate_json(data.decode("utf-8-sig"))
        if len({item.id for item in archive.entries}) != len(archive.entries):
            raise ValueError("同一份归档的条目 id 必须唯一。")
        content = archive.model_dump_json(indent=2) + "\n"
        digest = hashlib.sha256(content.encode("utf-8")).hexdigest()[:16]
        basename = f"{archive.day}-{digest}"
        markdown = args.output / "notes" / f"{basename}.md"
        inbox = args.output / "inbox" / f"{basename}.json"
        # Publish JSON last, so it can be picked up as soon as it appears.
        publish(markdown, notes(archive))
        publish(inbox, content)
    except (OSError, ValueError) as exc:
        print(f"归档失败。{exc}", file=sys.stderr)
        return 1
    print(f"{len(archive.entries)} 条学习记录\n导入文件  {inbox}\n阅读笔记  {markdown}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
