"""Save or verify a private, self-contained snapshot of the study workspace."""

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PERSONAL = ROOT / ".local-data"
DATABASE = ROOT / "backend" / "data" / "exam.sqlite3"
SNAPSHOT = "exam.sqlite3"


def readonly(file: Path):
    return closing(sqlite3.connect(file.resolve(strict=True).as_uri() + "?mode=ro", uri=True))


def digest(file: Path):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect(file: Path):
    with readonly(file) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute(
            "PRAGMA foreign_key_check"
        ).fetchone():
            raise ValueError("数据库完整性检查失败")
        version = db.execute("SELECT max(version) FROM schema_migrations").fetchone()[0]
        files = {}
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='materials'").fetchone():
            for checksum, name in db.execute("SELECT digest, filename FROM materials"):
                ext = Path(name).suffix.lower()
                if not re.fullmatch(r"[a-f0-9]{64}", checksum) or not re.fullmatch(r"\.[a-z0-9]+", ext):
                    raise ValueError("资料文件名异常")
                files[checksum + ext] = checksum
        return version, files


def verify(folder: Path):
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    files = {}
    for file in folder.rglob("*"):
        if file.is_symlink():
            raise ValueError(f"备份包含符号链接 {file.name}")
        if file.is_file() and file != folder / "manifest.json":
            files[file.relative_to(folder).as_posix()] = digest(file)
    if files != manifest["sha256"] or SNAPSHOT not in files:
        raise ValueError("备份缺少文件、内容被改动或含额外文件")
    version, originals = inspect(folder / SNAPSHOT)
    if version != manifest["schema"] or any(
        files.get(f"{SNAPSHOT}.materials/{name}") != checksum for name, checksum in originals.items()
    ):
        raise ValueError("数据库版本或课程原件校验失败")
    return len(files)


def backup(source: Path, output: Path, learning: Path | None, *, inbox: Path | None = None):
    source = source.resolve(strict=True)
    for directory in (inbox, learning):
        if directory is not None and (directory.is_symlink() or not directory.is_dir()):
            raise ValueError(f"找不到指定的归档目录或目录不是普通目录 {directory}")
    sources = {}
    if learning is not None:
        sources = {section: learning / section for section in ("inbox", "notes", "daily")}
    if inbox is not None:
        sources["inbox"] = inbox
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=output) as working:
        folder = Path(working) / "snapshot"
        folder.mkdir(mode=0o700)
        snapshot = folder / SNAPSHOT
        with readonly(source) as db, closing(sqlite3.connect(snapshot)) as target:
            db.backup(target)
            # Keep the copy standalone even when the live DB uses a write-ahead log.
            target.execute("PRAGMA journal_mode=DELETE")
        version, originals = inspect(snapshot)
        materials = source.with_name(source.name + ".materials")
        if materials.is_symlink():
            raise ValueError("原件目录不能是符号链接")
        for name in originals:
            original = materials / name
            if original.is_symlink() or not original.is_file():
                raise ValueError(f"原件缺失或非普通文件 {name}")
            dest = folder / (SNAPSHOT + ".materials") / name
            dest.parent.mkdir(exist_ok=True)
            shutil.copyfile(original, dest)
        for section, directory in sources.items():
            if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
                raise ValueError(f"归档目录异常 {directory}")
            if not directory.exists():
                continue
            suffix = ".json" if section == "inbox" else ".md"
            for doc in directory.iterdir():
                if doc.suffix != suffix:
                    continue
                if doc.is_symlink() or not doc.is_file():
                    raise ValueError(f"归档不是普通文件 {doc.name}")
                dest = folder / "learning" / section / doc.name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(doc, dest)
        hashes = {p.relative_to(folder).as_posix(): digest(p) for p in folder.rglob("*") if p.is_file()}
        manifest = {"schema": version, "sha256": hashes}
        (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        verify(folder)
        published = output / f"{stamp}-{Path(working).name.removeprefix('.pending-')}"
        folder.rename(published)
        return published


def workspace_root(root, runtime):
    """Resolve the one live library, failing closed on an incomplete relocation."""
    app = runtime / "app"
    private = runtime / "records"
    aux = runtime / "aux"
    learning = aux / "learning"
    marker = runtime / "checkout"
    data_link = root / "backend/data"
    notes_link = root / ".local-data/learning"

    def linked(path, target):
        return path.is_symlink() and path.readlink() == target and target.is_dir() and not target.is_symlink()

    def has_db(directory):
        file = directory / SNAPSHOT
        return not directory.is_symlink() and file.is_file() and not file.is_symlink()

    def conflict():
        raise ValueError("学习库或归档位置与安装记录不一致。请核对目录，避免创建另一份库。")

    if root != app and not data_link.is_symlink() and not notes_link.is_symlink():
        if (marker.is_symlink() or private.exists() or private.is_symlink()
                or learning.exists() or learning.is_symlink()):
            conflict()
        if marker.is_file() and marker.read_text() == str(root) and not has_db(data_link):
            conflict()
        return root
    if (runtime.is_symlink() or app.is_symlink() or marker.is_symlink() or not marker.is_file()
            or not linked(app / "backend/data", private) or not linked(app / ".local-data", aux)
            or not has_db(private) or not learning.is_dir() or learning.is_symlink()):
        conflict()
    # A login job runs from app and must not read the development checkout.
    if root != app and (marker.read_text() != str(root) or not linked(data_link, private)
                        or not linked(notes_link, learning)):
        conflict()
    return app


def main():
    parser = argparse.ArgumentParser(description="本机备考数据备份与校验，始终保留源数据。")
    parser.add_argument("--database", type=Path, default=Path(os.getenv("EXAM_DB_PATH") or DATABASE))
    parser.add_argument("--output", type=Path, default=PERSONAL / "backups")
    parser.add_argument("--learning", type=Path, help="含 inbox、notes 和 daily 的归档根目录")
    parser.add_argument("--verify", type=Path, help="只校验已保存的备份目录")
    args = parser.parse_args()
    try:
        if args.verify:
            print(f"校验通过，共 {verify(args.verify)} 个数据文件。")
        else:
            learning = args.learning
            inbox = None
            if learning is None and os.getenv("EXAM_LEARNING_INBOX"):
                inbox = Path(os.environ["EXAM_LEARNING_INBOX"])
                if inbox.name == "inbox":
                    learning = inbox.parent
            elif learning is None and args.database.resolve() == DATABASE.resolve():
                installed = Path.home() / "Library/Application Support/io.github.xiaoyuankele.exam-system/study"
                active = workspace_root(ROOT, installed)
                default = (installed / "aux" if active == installed / "app" else PERSONAL) / "learning"
                if default.exists() or default.is_symlink():
                    learning = default
            published = backup(args.database, args.output, learning, inbox=inbox)
            notes = sum(p.is_file() for p in (published / "learning").rglob("*"))
            print(f"已备份并校验，含 {notes} 份归档文件。", published)
    except (OSError, ValueError, sqlite3.Error, KeyError, TypeError) as error:
        parser.error(f"备份未通过校验。{error}")


if __name__ == "__main__":
    main()
