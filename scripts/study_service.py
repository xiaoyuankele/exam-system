"""Install the local study session and its verified backups as macOS user agents."""

import argparse
import fcntl
import http.client
import os
import plistlib
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

if __package__:
    from . import study_backup
else:
    import study_backup

LABEL = "io.github.xiaoyuankele.exam-system"
PORT = 5173
RUNTIME = Path.home() / "Library/Application Support" / LABEL / "study"
BACKUP_TIME = {"Hour": 21, "Minute": 30}
DOMAIN = f"gui/{os.getuid()}"


def secure_dir(path):
    if path.is_symlink():
        raise ValueError("拒绝将运行数据写入符号链接。")
    path.mkdir(exist_ok=True, mode=0o700, parents=True)
    if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise ValueError(f"运行目录必须由本人独占。请检查 {path} 的权限。")
    return path


def write_private(path, data):
    if path.is_symlink():
        raise ValueError(f"无法更新符号链接 {path}")
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        new = Path(tmp) / "new"
        new.touch(mode=0o600)
        new.write_bytes(data)
        new.replace(path)


def daily_backup(root):
    """Publish only verified, changed snapshots. Never prune previous snapshots."""
    private = root / ".local-data"
    output = secure_dir(private / "backups" / "daily")
    database = root / "backend" / "data" / study_backup.SNAPSHOT
    learning = private / "learning"
    with (output / ".backup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        versions = sorted(p for p in output.glob("????????-??????-*")
                          if p.is_dir() and not p.is_symlink())
        # Leave room for the active database, even when several courses are videos.
        originals = database.with_name(database.name + ".materials")
        estimate = database.stat().st_size + sum(
            p.stat().st_size for folder in (originals, learning)
            for p in folder.rglob("*") if p.is_file() and not p.is_symlink()
        )
        if shutil.disk_usage(output).free < estimate + 2 * 1024**3:
            raise ValueError("备份空间不足，已保留旧备份。请释放空间后重试。")
        with tempfile.TemporaryDirectory(dir=output, prefix=".checking-") as staging:
            copy = study_backup.backup(database, Path(staging), learning if learning.exists() else None)
            if versions:
                prev = versions[-1]
                try:
                    if (prev / "manifest.json").read_bytes() == (copy / "manifest.json").read_bytes():
                        study_backup.verify(prev)
                        return prev, False
                except (ValueError, KeyError, TypeError, OSError, sqlite3.Error):
                    pass  # Do not let a damaged previous backup prevent a new one.
            target = output / copy.name
            copy.rename(target)
            return target, True


def launch(*args, check=True):
    if sys.platform != "darwin":
        raise ValueError("登录自启需要 macOS。")
    result = subprocess.run(["/bin/launchctl", *args], capture_output=True, text=True, timeout=30)
    if check and result.returncode:
        raise RuntimeError(result.stderr.strip() or f"launchctl {args[0]} 失败")
    return result


def service_info(label):
    result = launch("print", f"{DOMAIN}/{label}", check=False)
    if result.returncode:
        if "Could not find service" not in result.stderr:
            raise RuntimeError(result.stderr.strip() or "无法读取登录服务，请检查用户登录状态。")
        return {}
    return dict(re.findall(r"^\t(path|pid|last exit code|state) = (.+)$", result.stdout, re.M))


def ready(port, pid):
    if not pid or not pid.isdecimal():
        return False
    listener = subprocess.run(
        ["/usr/sbin/lsof", "-nP", "-a", "-p", pid, f"-iTCP@127.0.0.1:{port}",
         "-sTCP:LISTEN", "-Fp"], capture_output=True, timeout=6, text=True)
    if "p" + pid not in listener.stdout.splitlines():
        return False
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        conn.request("GET", "/")
        home = conn.getresponse()
        if home.status != 200 or b"<html" not in home.read().lower():
            return False
        conn.request("GET", "/api/materials")
        api = conn.getresponse()
        return api.status == 200 and api.getheader("Content-Type", "").startswith("application/json")
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def owned(path, job):
    try:
        return (not path.is_symlink() and path.stat().st_uid == os.getuid()
                and plistlib.loads(path.read_bytes()) == job)
    except (OSError, ValueError, plistlib.InvalidFileException):
        return False


def remove_job(name, path, job, *, forget):
    """Re-check ownership on rollback as well as on normal removal."""
    info = service_info(name)
    if not owned(path, job) or (info and info.get("path") != str(path)):
        return False
    if info:
        stop_job(name)
    if forget:
        if not owned(path, job):
            return False
        path.unlink()
    return True


def register(name, path, job):
    """Never replace a competing file, or leave a new login job on partial failure."""
    created = False
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=path.parent) as temp:
            new = Path(temp) / "config.plist"
            new.touch(mode=0o600)
            new.write_bytes(plistlib.dumps(job))
            os.link(new, path)
        created = True
    if not owned(path, job):
        raise ValueError(f"同名配置已变化，未覆盖 {path}")
    try:
        launch("bootstrap", DOMAIN, str(path))
    except BaseException:
        if created:
            remove_job(name, path, job, forget=True)
        raise
    return created


def stop_job(name):
    launch("bootout", f"{DOMAIN}/{name}")
    deadline = time.monotonic() + 20
    while service_info(name):
        if time.monotonic() >= deadline:
            raise RuntimeError(f"仍在等待登录项停止，已保留配置。{name}")
        time.sleep(0.15)


@dataclass(frozen=True)
class Session:
    root: Path = study_backup.ROOT
    home: Path = Path.home()
    label: str = LABEL
    port: int = PORT

    @property
    def agents(self):
        return self.home / "Library" / "LaunchAgents"

    @property
    def logs(self):
        return self.home / "Library" / "Logs" / self.label

    @property
    def python(self):
        return self.root / "backend" / ".venv" / "bin" / "python"

    def jobs(self):
        configs = {}
        for job in ("study", "backup"):
            name = self.label if job == "study" else self.label + ".backup"
            args = [str(self.root / "scripts" / "study_service.py"), "serve" if job == "study" else "backup"]
            if job == "study":
                args.extend(["--port", str(self.port)])
            configs[name] = {
                "Label": name,
                "ProgramArguments": [str(self.python), "-B", *args],
                "WorkingDirectory": str(self.root),
                "EnvironmentVariables": {
                    "HOME": str(self.home),
                    "EXAM_SEED_DEMO": "0",
                    "EXAM_DB_PATH": str(self.root / "backend" / "data" / study_backup.SNAPSHOT),
                    "EXAM_WEB_DIST": str(self.root / "frontend" / "dist"),
                    "EXAM_LEARNING_INBOX": str(self.root / ".local-data" / "learning" / "inbox"),
                },
                "RunAtLoad": True, "Umask": 0o077,
                "StandardErrorPath": str(self.logs / (job + ".log")),
                **({"KeepAlive": True, "ThrottleInterval": 15} if job == "study" else {
                    "StartCalendarInterval": BACKUP_TIME, "ProcessType": "Background",
                    "StandardOutPath": str(self.logs / "backup.log"),
                }),
            }
        return configs

    def paths(self):
        """Only manage labels and files that belong to this exact checkout."""
        result = {}
        for name, job in self.jobs().items():
            path = self.agents / (name + ".plist")
            info = service_info(name)
            if (path.is_symlink() or
                    (path.exists() and (path.stat().st_uid != os.getuid()
                     or plistlib.loads(path.read_bytes()) != job)) or
                    (info and (not path.exists() or info.get("path") != str(path)))):
                raise ValueError(f"发现同名或不同配置的登录项，未覆盖 {path}")
            result[name] = (path, info)
        return result

    def healthy(self):
        return ready(self.port, self.paths()[self.label][1].get("pid"))

    def wait(self, timeout=35):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.healthy():
                return
            time.sleep(0.4)
        raise RuntimeError(f"未能确认服务已就绪，请查看 {self.logs}/study.log 和 macOS 文件访问权限。")

    def install(self):
        jobs = self.jobs()
        paths = self.paths()
        for required in (self.python, self.root / "frontend/dist/index.html",
                         self.root / "scripts/study_service.py"):
            if not required.is_file():
                raise ValueError(f"缺少 {required}，请先完成本地安装和构建。")
        if not paths[self.label][1]:
            with socket.socket() as sock:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    sock.bind(("127.0.0.1", self.port))
                except OSError as error:
                    raise RuntimeError(f"本机端口 {self.port} 不可用，请先停止手动启动的实例。") from error
        secure_dir(self.logs)
        self.agents.mkdir(parents=True, exist_ok=True)
        created, loaded = [], []
        try:
            for name, (path, info) in paths.items():
                if not info:
                    if register(name, path, jobs[name]):
                        created.append(path)
                    loaded.append(name)
                if name == self.label:
                    self.wait()
        except BaseException:
            for name in reversed(loaded):
                path = paths[name][0]
                remove_job(name, path, jobs[name], forget=path in created)
            raise

    def uninstall(self):
        access = self.label + ".access"
        if service_info(access) or (self.agents / (access + ".plist")).exists():
            raise ValueError("请先停用 Tailscale Serve 对应转发并运行 study_access.py stop，再卸载主服务。")
        jobs = self.jobs()
        for name, (path, info) in reversed(self.paths().items()):
            if (path.exists() or info) and not remove_job(name, path, jobs[name], forget=True):
                raise ValueError(f"登录项已变化，保留 {path}。")

    def status(self):
        jobs = self.paths()
        for name, (path, info) in jobs.items():
            status = info.get("state", "未载入" if path.exists() else "未安装")
            extra = " · 上次退出 " + info["last exit code"] if "last exit code" in info else ""
            print(f"{name}  {status}{extra}")
        print(f"常驻服务{'可用' if self.healthy() else '尚未就绪'}  http://127.0.0.1:{self.port}/")
        output = self.root / ".local-data" / "backups" / "daily"
        snapshots = sorted(output.glob("????????-??????-*"))
        print("最近的定期备份", snapshots[-1] if snapshots else "暂无")
        print("本机日志", self.logs)


def active_session():
    return Session(root=study_backup.workspace_root(study_backup.ROOT, RUNTIME))


def main():
    parser = argparse.ArgumentParser(description="管理当前用户的本机学习服务、登录启动及每日备份。")
    parser.add_argument("action", choices=["install", "status", "restart", "backup", "uninstall", "serve"])
    parser.add_argument("--port", type=int, default=PORT, help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.action == "uninstall":
            # Do not require a working DB just to stop an owned job.
            app = RUNTIME / "app"
            marker = RUNTIME / "checkout"
            owner = (marker.is_file() and not marker.is_symlink()
                     and marker.read_text() == str(study_backup.ROOT))
            registered = service_info(LABEL)
            bundle = Session(root=app)
            file = bundle.agents / (LABEL + ".plist")
            session = (bundle if owner and (registered or file.exists())
                       and owned(file, bundle.jobs()[LABEL]) else Session())
            session.uninstall()
            print("已停用本项目的登录服务和备份，原数据保持不变。")
            return
        session = active_session()
        if args.action == "serve":
            if session.root != study_backup.ROOT:
                raise ValueError("请通过已部署的应用目录启动服务。")
            os.chdir(session.root)
            os.execv(session.python, [str(session.python), "-B", "-m", "backend.study", "--port", str(args.port)])
        if args.action == "backup":
            path, created = daily_backup(session.root)
            print(time.strftime("%Y-%m-%d %H:%M"), "备份并校验通过" if created else "与已校验备份一致", path.name)
            return
        if args.action == "install":
            session.install()
        elif args.action == "restart":
            if not session.paths()[session.label][1]:
                raise ValueError("请先安装常驻服务。")
            launch("kickstart", "-k", f"{DOMAIN}/{session.label}")
            session.wait()
        session.status()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, sqlite3.Error,
            plistlib.InvalidFileException, KeyError, TypeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
