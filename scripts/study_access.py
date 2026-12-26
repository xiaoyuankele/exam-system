"""Configure a closed-by-default, authenticated Caddy entry point for one user."""

import argparse
import getpass
import hashlib
import ipaddress
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

if __package__:
    from . import study_service as service
else:
    import study_service as service

LABEL = service.LABEL + ".access"
BASE = Path.home() / "Library/Application Support" / service.LABEL / "access"
CONFIG = BASE / "Caddyfile"
AGENT = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
CACHED = Path(__file__).resolve().parents[1] / ".local-data/tools/caddy-2.11.9-macos-arm64"
CACHED_SHA256 = "151fe2febcc0e7baf8a88d2e206953b813975aca3b0e35dd5573d826972caecd"
LAN_PORT = 9443
SERVE_PORT = 9583
NETWORKS = [ipaddress.ip_network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]


def address(value):
    ip = ipaddress.IPv4Address(value)
    if not any(ip in network for network in NETWORKS):
        raise ValueError("请填写可信网络中的具体 IPv4 地址，不支持公网、通配地址或网段。")
    return str(ip)


def tailnet(host, login):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}\.ts\.net", host):
        raise ValueError("请使用本机 Tailscale 完整 DNS 名称。")
    if not re.fullmatch(r"[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+", login):
        raise ValueError("请填写本人在 Tailscale 使用的登录邮箱。")
    return host, login


def hash_password(binary, password):
    if len(password) < 16 or password.strip() != password or not password.isascii() or not password.isprintable():
        raise ValueError("请使用密码管理器生成至少 16 位的独立 ASCII 访问口令，首尾不要有空格。")
    result = subprocess.run([str(binary), "hash-password", "--algorithm", "argon2id"],
                            input=password + "\n", capture_output=True, text=True, timeout=20, check=True)
    hashed = result.stdout.strip()
    if not re.fullmatch(r"\$argon2id\$[A-Za-z0-9$/=,+.]+", hashed):
        raise ValueError("请使用支持 Argon2id 的 Caddy 正式版本。")
    return hashed


def configuration(host, clients, hashed, *, login=None, port=LAN_PORT, proxy=SERVE_PORT,
                  upstream=service.PORT):
    """Call only with host/client values checked by address() or tailnet()."""
    origin = f"https://{host}:{port}"
    remote = "127.0.0.1" if login else host
    site = f"http://:{proxy}" if login else f"https://{host}:{port}"
    identity = (f'@outsider not header Tailscale-User-Login "{login}"\n'
                '        respond @outsider 403') if login else ""
    if login:
        clients = ["127.0.0.1"]
    if not clients:
        raise ValueError("至少指定一台允许访问的设备。")
    # Caddy is the sole trusted reverse proxy. Verify the original Origin first;
    # only forward authorized same-site traffic to the single loopback service.
    return f"""# Private study workspace. Generated file, keep it private.
{{
    admin off
    persist_config off
    auto_https disable_redirects
    skip_install_trust
    servers {{
        protocols h1 h2
    }}
    log {{
        level ERROR
    }}
}}
{site} {{
    bind {remote}
    {'' if login else 'tls internal'}
    route {{
        @wrongHost not host {host}
        respond @wrongHost 403
        @foreign not remote_ip {' '.join(clients)}
        respond @foreign 403
        {identity}
        @outside header_regexp Sec-Fetch-Site ^(cross-site|same-site)$
        respond @outside 403
        @badOrigin {{
            header Origin *
            not header Origin {origin}
        }}
        respond @badOrigin 403
        @unsafe {{
            not method GET HEAD
            not header Origin {origin}
        }}
        respond @unsafe 403
        basic_auth argon2id {{
            study {hashed}
        }}
        @private path /docs /docs/* /redoc /openapi.json /api/*/transfer /api/*/transfer/* /api/materials/*/questions/extract
        respond @private "请在主机上使用此功能。" 403
        header {{
            X-Content-Type-Options nosniff
            X-Frame-Options SAMEORIGIN
            Referrer-Policy same-origin
            -Server
        }}
        reverse_proxy 127.0.0.1:{upstream} {{
            header_up Host 127.0.0.1:{upstream}
            header_up Origin http://127.0.0.1:{upstream}
            header_up -X-Forwarded-For
            header_up -X-Forwarded-Host
            header_up -X-Forwarded-Proto
            header_up -Forwarded
            header_up -Authorization
            header_up -Tailscale-*
            header_down Cache-Control "private, no-store"
            header_down Location "^http://127[.]0[.]0[.]1:{upstream}/" "{origin}/"
        }}
    }}
}}
"""


def environment(base):
    return {"HOME": str(base), "XDG_CONFIG_HOME": str(base / "config"),
            "XDG_DATA_HOME": str(base / "data"), "PATH": "/usr/bin:/bin"}


def checked_caddy(folder):
    file = folder / "caddy"
    if folder.is_symlink() or file.is_symlink() or not file.is_file():
        raise ValueError("请核对本机 Caddy 程序来源。")
    with file.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != CACHED_SHA256:
            raise ValueError("本机离线 Caddy 校验失败，请改用官方版本。")
    return file


def install_cached():
    # Only called by explicit setup. The login service should not need Documents.
    target = BASE / CACHED.name
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=BASE) as tmp:
            staging = Path(tmp) / "install"
            staging.mkdir(mode=0o700)
            shutil.copyfile(checked_caddy(CACHED), staging / "caddy")
            shutil.copyfile(CACHED / "LICENSE", staging / "LICENSE")
            checked_caddy(staging).chmod(0o700)
            staging.rename(target)
    return checked_caddy(target)


def binary_path(path=None):
    installed = BASE / "caddy"
    location = path or (installed if installed.exists() else shutil.which("caddy"))
    if not location and CACHED.is_dir():
        return checked_caddy(CACHED)
    if not location:
        raise ValueError("未找到 Caddy。请安装官方版本，或提供 --caddy 路径。")
    return Path(location).resolve(strict=True)


def setup(args):
    binary = binary_path(args.caddy)
    if args.action == "lan":
        host, login = address(args.host), None
        clients = sorted(set(address(client) for client in args.client))
    else:
        host, login = tailnet(args.host, args.login)
        clients = []
    if service.service_info(LABEL) or AGENT.exists():
        raise ValueError("请先执行 stop 停用原入口，再修改设置。")
    if not sys.stdin.isatty():
        raise ValueError("请在本机终端输入口令。")
    password = getpass.getpass("设置专用口令（至少 16 位） ")
    if password != getpass.getpass("再输入一次 "):
        raise ValueError("口令不一致。")
    config = configuration(host, clients, hash_password(binary, password), login=login)
    service.secure_dir(BASE)
    with tempfile.TemporaryDirectory(dir=BASE) as temp:
        candidate = Path(temp) / "Caddyfile"
        service.write_private(candidate, config.encode())
        subprocess.run([str(binary), "validate", "--config", str(candidate)],
                       check=True, env=environment(BASE), timeout=25, capture_output=True)
    if binary == CACHED / "caddy":
        binary = install_cached()
    service.write_private(CONFIG, config.encode())
    service.write_private(BASE / "binary", str(binary).encode())
    print("已保存访问设置，入口保持关闭。请运行 start。")
    print(f"授权设备访问 https://{host}:{LAN_PORT}/ ，用户名 study。")
    if login:
        print(f"先查看 tailscale serve status 确认端口空闲。启动后运行 tailscale serve --https={LAN_PORT} http://127.0.0.1:{SERVE_PORT}")
    else:
        print("请只向授权设备传递此根证书，勿传其他文件。", BASE / "data/caddy/pki/authorities/local/root.crt")


def agent(binary):
    return {
        "Label": LABEL, "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 20,
        "ProgramArguments": [str(binary), "run", "--config", str(CONFIG)],
        "EnvironmentVariables": environment(BASE),
        "WorkingDirectory": str(BASE), "Umask": 0o077,
        "StandardErrorPath": str(BASE / "access.log"),
    }


def check_proxy():
    port = SERVE_PORT if f"http://:{SERVE_PORT} " in CONFIG.read_text() else LAN_PORT
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        info = service.service_info(LABEL)
        pid = info.get("pid", "")
        if info.get("path") != str(AGENT):
            break
        if pid.isdecimal():
            listener = subprocess.run(
                ["/usr/sbin/lsof", "-nP", "-a", "-p", pid, f"-iTCP:{port}", "-sTCP:LISTEN", "-Fp"],
                capture_output=True, text=True, timeout=5)
            if "p" + pid in listener.stdout.splitlines():
                return
        time.sleep(.3)
    raise RuntimeError(f"未确认私有入口已监听指定端口，请查看 {BASE}/access.log。")


def change(start):
    info = service.service_info(LABEL)
    if AGENT.is_symlink() or (info and (info.get("path") != str(AGENT) or not AGENT.exists())):
        raise ValueError("同名服务配置不同，未操作。")
    if not start and not info and not AGENT.exists():
        print("私有入口已停用。")
        return
    if AGENT.exists():
        job = plistlib.loads(AGENT.read_bytes())
        argv = job.get("ProgramArguments", [])
        if (AGENT.stat().st_uid != os.getuid() or not argv or not Path(argv[0]).is_absolute()
                or job != agent(argv[0])):
            raise ValueError("已有登录项不属于本项目，未操作。")
    if not start:
        # Removal must still work after a package manager updates Caddy's path.
        if (info or AGENT.exists()) and not service.remove_job(LABEL, AGENT, job, forget=True):
            raise ValueError("登录项已变化，保留现有配置。")
        print("入口已停用，保留私有设置和证书。")
        return
    service.secure_dir(BASE)
    if not service.active_session().healthy():
        raise ValueError("请先启动本机常驻学习服务。")
    if CONFIG.is_symlink() or CONFIG.stat().st_mode & 0o077:
        raise ValueError("请先在本机重新设置私有访问。")
    job = agent(binary_path((BASE / "binary").read_text()))
    if AGENT.exists() and plistlib.loads(AGENT.read_bytes()) != job:
        raise ValueError("程序路径已变化，请先执行 stop 再重新配置。")
    if info:
        check_proxy()
    else:
        AGENT.parent.mkdir(parents=True, exist_ok=True)
        created = service.register(LABEL, AGENT, job)
        try:
            check_proxy()
        except BaseException:
            service.remove_job(LABEL, AGENT, job, forget=created)
            raise
    print("私有入口已监听，请从授权设备核对访问结果。")


def main():
    parser = argparse.ArgumentParser(description="管理备考系统私有 HTTPS 入口。默认关闭，不使用公网隧道。")
    actions = parser.add_subparsers(dest="action", required=True)
    for name in ("start", "stop", "status"):
        actions.add_parser(name)
    lan = actions.add_parser("lan")
    lan.add_argument("host", help="本机的固定私网 IPv4 地址")
    lan.add_argument("--client", action="append", required=True, help="允许的设备 IP，可重复")
    ts = actions.add_parser("tailnet")
    ts.add_argument("host", help="本人 Mac 的完整 ts.net 域名")
    ts.add_argument("--login", required=True, help="本人登录邮箱")
    for cmd in (lan, ts):
        cmd.add_argument("--caddy", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.action == "status":
            info = service.service_info(LABEL)
            print("已配置" if CONFIG.exists() else "未配置", info.get("state", "未载入"))
            if info:
                print("最近退出状态", info.get("last exit code"), "本机日志", BASE / "access.log")
        elif args.action in ("start", "stop"):
            change(args.action == "start")
        else:
            setup(args)
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError,
            plistlib.InvalidFileException) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
