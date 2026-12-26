"""Optional macOS application directory. Move one stopped library, never fork it."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import tempfile

if __package__:
    from . import study_backup as backups, study_service as services
else:
    import study_backup as backups, study_service as services


def require_stopped(session):
    for label in (session.label, session.label + ".backup", session.label + ".access"):
        file = session.agents / (label + ".plist")
        if services.service_info(label) or file.exists() or file.is_symlink():
            raise ValueError("请先关闭私有访问并卸载登录项，完成切换后重新安装。")
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", session.port))
        except OSError as exc:
            raise ValueError("请先停止当前的手动启动实例。") from exc


def stage(source, stage_dir, runtime):
    """Package the built app independently of the checkout and any study data."""
    app = stage_dir / "app"
    app.mkdir(mode=0o700)
    for pattern in ("backend/*.py", "backend/*.html", "backend/*.swift", "backend/mineru_files.json",
                    "backend/migrations/*.sql", "backend/fixtures/demo.json", "backend/fixtures/dot-groups.png",
                    "scripts/study_service.py", "scripts/study_backup.py", "content/*.md", "content/*.json"):
        for file in source.glob(pattern):
            target = app / file.relative_to(source)
            if not file.is_file() or file.is_symlink():
                raise ValueError(f"程序文件不是普通文件 {file.name}")
            target.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(file, target)
    for directory in ("backend/.venv", "frontend/dist"):
        shutil.copytree(source / directory, app / directory, symlinks=True,
                        ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
    for path in ("backend/.venv/bin/python", "backend/study.py", "scripts/study_service.py",
                 "scripts/study_backup.py", "frontend/dist/index.html"):
        if not (app / path).is_file():
            raise ValueError(f"未找到程序文件 {path}")
    (app / "backend/data").symlink_to(runtime / "records", target_is_directory=True)
    (app / ".local-data").symlink_to(runtime / "aux", target_is_directory=True)
    return app


def include_models(source, runtime):
    # Only the four known offline runtime directories belong to the program.
    # Keep private notes, releases, archives and unrelated project data out.
    for part in ("ai-runtime", "mineru-runtime", "models", "mineru-models"):
        base = source / ".local-data" / part
        dest = runtime / "aux" / part
        if not base.is_dir() or dest.exists():
            continue
        with tempfile.TemporaryDirectory(dir=runtime) as draft:
            copied = Path(draft) / part
            shutil.copytree(base, copied, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
            if part == "mineru-models" and (copied / "mineru.json").is_file():
                file = copied / "mineru.json"
                model = json.loads(file.read_text())
                model["models-dir"]["pipeline"] = str(dest)
                services.write_private(file, json.dumps(model).encode())
            copied.rename(dest)


def installed_bundle(app, runtime):
    for name, target in (("backend/data", "records"), (".local-data", "aux")):
        link = app / name
        if not link.is_symlink() or link.readlink() != runtime / target:
            return False
    return (app / "scripts/study_service.py").is_file()


def move_out(pairs):
    moved = []
    try:
        for original, private in pairs:
            if original.is_symlink() or not original.is_dir() or private.exists() or private.is_symlink():
                raise ValueError("学习目录已变化，请核对安装状态。")
            original.rename(private)
            moved.append((original, private))
            original.symlink_to(private, target_is_directory=True)
    except BaseException:
        for original, private in reversed(moved):
            if original.is_symlink() and original.readlink() == private:
                original.unlink()
            if not original.exists() and not original.is_symlink():
                private.rename(original)
        raise


def move_back(pairs):
    for original, private in pairs:
        if (not original.is_symlink() or original.readlink() != private or not private.is_dir()
                or private.is_symlink()):
            raise ValueError("当前目录关系不符合安装记录，未调整学习数据。")
    moved = []
    try:
        for original, private in pairs:
            original.unlink()
            try:
                private.rename(original)
            except BaseException:
                original.symlink_to(private, target_is_directory=True)
                raise
            moved.append((original, private))
    except BaseException:
        for original, private in reversed(moved):
            original.rename(private)
            original.symlink_to(private, target_is_directory=True)
        raise


def deploy(session, runtime, action, *, move_data=False):
    source = session.root
    data = source / "backend/data"
    notes = source / ".local-data/learning"
    pairs = [(data, runtime / "records"), (notes, runtime / "aux/learning")]
    installed = data.is_symlink()
    if (action == "return" or not installed) and not move_data:
        raise ValueError("如确认迁移这份已停止的库，请显式指定 --move-data。")
    if action == "return" and not installed:
        raise ValueError("当前项目仍在使用原始目录。")
    require_stopped(session)
    services.secure_dir(runtime)
    services.secure_dir(runtime / "aux")
    app = runtime / "app"
    marker = runtime / "checkout"
    with (runtime / ".deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (app.is_symlink() or marker.is_symlink() or
                (marker.exists() and marker.read_text() != str(source)) or
                (app.exists() and (not marker.exists() or not installed_bundle(app, runtime)))):
            raise ValueError("此应用目录归属不明或已由其他项目使用。")
        if installed and (not marker.is_file() or not app.is_dir()
                          or any(not old.is_symlink() or old.readlink() != new
                                 or new.is_symlink() or not new.is_dir() for old, new in pairs)):
            raise ValueError("程序目录与数据目录不匹配，未迁移。")
        library = runtime / "records" if installed else data
        learning = runtime / "aux/learning" if installed else notes
        if (library.is_symlink() or learning.is_symlink() or not library.is_dir()
                or (library / backups.SNAPSHOT).is_symlink() or not (library / backups.SNAPSHOT).is_file()):
            raise ValueError("未找到原始数据库，或资料指向未确认的目录。")
        expected = {backups.SNAPSHOT + end for end in ("", ".materials", "-wal", "-shm", "-journal")}
        if any(p.name not in expected or p.is_symlink() for p in library.iterdir()):
            raise ValueError("数据目录含额外文件，未自动迁移。")
        if not installed:
            if any(new.exists() or new.is_symlink() for _, new in pairs):
                raise ValueError("目标位置已有学习资料，不能覆盖。")
            if library.stat().st_dev != runtime.stat().st_dev:
                raise ValueError("切换只支持同一文件系统。")
        with tempfile.TemporaryDirectory(dir=runtime) as draft:
            folder = Path(draft)
            if action == "deploy":
                bundle = stage(source, folder, runtime)
                include_models(source, runtime)
            require_stopped(session)
            db_file = library / backups.SNAPSHOT
            with backups.readonly(db_file) as check:
                if check.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='study_entries'").fetchone():
                    if check.execute("SELECT 1 FROM study_entries WHERE seconds IS NULL LIMIT 1").fetchone():
                        raise ValueError("请先结束当前计时。")
            saved = backups.backup(db_file, source / ".local-data/backups",
                                   learning if learning.exists() else None)
            backups.verify(saved)
            if action == "return":
                move_back(pairs)
                return saved
            if not marker.exists():
                services.write_private(marker, str(source).encode())
            previous = None
            if app.exists():
                if app.is_symlink() or not installed_bundle(app, runtime):
                    raise ValueError("应用目录已变化，请核查后重试。")
                previous = Path(tempfile.mkdtemp(dir=runtime, prefix="previous-")) / "app"
                app.rename(previous)
            identity = bundle.stat()
            published = False
            try:
                if app.exists() or app.is_symlink():
                    raise ValueError("目标位置已变化，已保留旧程序。")
                bundle.rename(app)
                published = True
                if not installed:
                    notes.mkdir(parents=True, exist_ok=True, mode=0o700)
                    move_out(pairs)
            except BaseException:
                if (published and app.exists() and not app.is_symlink()
                        and os.path.samestat(identity, app.stat()) and installed_bundle(app, runtime)):
                    saved_app = Path(tempfile.mkdtemp(dir=runtime, prefix="incomplete-")) / "app"
                    app.rename(saved_app)
                if previous and not app.exists() and not app.is_symlink():
                    previous.rename(app)
                raise
            return saved


def main():
    parser = argparse.ArgumentParser(description="在 macOS 标准应用目录部署，或将数据退回当前项目。")
    parser.add_argument("action", choices=["deploy", "return"])
    parser.add_argument("--move-data", action="store_true", help="确认先备份再移动已停止的个人库和学习归档")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if any(os.getenv(name) for name in ("EXAM_DB_PATH", "EXAM_WEB_DIST", "EXAM_LEARNING_INBOX")):
            raise ValueError("请使用项目默认数据库与目录。")
        saved = deploy(services.Session(), services.RUNTIME, args.action, move_data=args.move_data)
        print("已保存并校验原始快照", saved)
        print("当前数据目录", backups.DATABASE.parent.resolve())
        print("已准备就绪，可运行 scripts/study_service.py install。")
    except (OSError, RuntimeError, ValueError, KeyError, sqlite3.Error, subprocess.SubprocessError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
