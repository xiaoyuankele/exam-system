"""Exercise macOS login jobs using a disposable label, port and zero-data workspace."""

import argparse
import secrets
import shutil
import socket
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import study_access as gateway

from study_backup import ROOT, verify
from study_service import DOMAIN, LABEL, Session, launch, service_info


def stage(folder, dist, source):
    for part in ("scripts", "backend", "frontend/dist"):
        (folder / part).mkdir(parents=True)
    for name in ("study_service.py", "study_backup.py"):
        shutil.copyfile(ROOT / "scripts" / name, folder / "scripts" / name)
    # Copy application files only. Never symlink the source's data or .local-data.
    for pattern in ("*.py", "*.html", "*.swift", "mineru_files.json", "migrations/*.sql"):
        for item in source.glob(pattern):
            target = folder / "backend" / item.relative_to(source)
            target.parent.mkdir(exist_ok=True)
            shutil.copyfile(item, target)
    shutil.copytree(ROOT / "backend/.venv", folder / "backend/.venv", symlinks=True,
                    ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copyfile(dist / "index.html", folder / "frontend/dist/index.html")


def exercise_access(session, caddy):
    """Use temporary labels and a loopback-only gateway. No installed CA or LAN socket."""
    if session.home == Path.home() or not session.label.startswith(LABEL + ".check."):
        raise RuntimeError("需要隔离服务。")
    base = session.home / "access"
    base.mkdir(mode=0o700)
    label = session.label + ".access"
    config = base / "Caddyfile"
    agent = session.agents / (label + ".plist")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    digest = gateway.hash_password(caddy, secrets.token_urlsafe(30))
    gateway.service.write_private(base / "binary", str(caddy).encode())
    settings = gateway.configuration("127.0.0.1", ["127.0.0.1"], digest, port=port, upstream=session.port)
    gateway.service.write_private(config, settings.encode())
    with patch.multiple(gateway, LABEL=label, BASE=base, CONFIG=config, AGENT=agent, LAN_PORT=port), \
         patch.object(gateway.service, "Session", return_value=session):
        try:
            gateway.change(True)
            try:
                session.uninstall()
            except ValueError as error:
                if "study_access.py stop" not in str(error):
                    raise
            else:
                raise AssertionError("私有入口仍在运行时不应卸载主服务。")
            config.rename(base / "offline")
        except BaseException:
            if (base / "access.log").exists():
                print((base / "access.log").read_text()[-500:], file=sys.stderr)
            raise
        finally:
            gateway.change(False)
        if service_info(label) or agent.exists() or not session.healthy():
            raise RuntimeError("隔离入口未按预期撤销。")
        print("本机独立代理登录项验证通过，已阻止错误卸载并在配置缺失时安全停用。")


def exercise(folder, dist, source, caddy=None):
    stage(folder, dist, source)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    session = Session(folder, folder, LABEL + ".check." + uuid4().hex, port)
    names = list(session.jobs())
    try:
        session.install()
        session.install()
        print("隔离服务和登录备份已注册，重复安装成功。", flush=True)
        info = session.paths()
        pid = info[session.label][1]["pid"]
        deadline = time.monotonic() + 20
        while service_info(names[1]).get("last exit code") != "0":
            if time.monotonic() > deadline:
                raise RuntimeError("临时备份未完成。")
            time.sleep(.2)
        snapshots = list((folder / ".local-data/backups/daily").glob("????????-??????-*"))
        assert len(snapshots) == 1 and verify(snapshots[0]) >= 1
        if (not session.label.startswith(LABEL + ".check.") or not session.healthy()
                or session.paths()[session.label][1]["pid"] != pid):
            raise RuntimeError("未能确认临时登录项归属，取消异常退出演练。")
        launch("kill", "SIGKILL", f"{DOMAIN}/{session.label}")
        time.sleep(.4)
        session.wait(50)
        assert pid != session.paths()[session.label][1]["pid"]
        print("校验了临时数据库副本，故障重启后端口和 API 可用。", flush=True)
        if caddy is not None:
            exercise_access(session, caddy.resolve(strict=True))
    except BaseException:
        for log in session.logs.glob("*.log"):
            print(log.name, log.read_text()[-900:], file=sys.stderr)
        raise
    finally:
        session.uninstall()
    assert not any(service_info(name) for name in names)
    print("已撤销隔离登录项。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="在 macOS 独立端口和临时账号目录中验证登录服务。")
    parser.add_argument("--dist", type=Path, default=ROOT / "frontend/dist")
    parser.add_argument("--source", type=Path, default=ROOT / "backend")
    parser.add_argument("--caddy", type=Path, help="一并验证回环代理登录项和安全停用")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="exam-session-check-") as work:
        exercise(Path(work).resolve(), args.dist, args.source, args.caddy)
