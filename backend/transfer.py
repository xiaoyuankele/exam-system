"""Temporary upload-only listener. The main FastAPI application stays on loopback."""

import base64
import ipaddress
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import qrcode

from . import paper, scratch
from .exam_store import StoreError, _transaction
from .offline import offline_env


LIFETIME = 300
PRIVATE_NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def _host():
    configured = os.getenv("EXAM_TRANSFER_HOST")
    addresses = [configured] if configured else []
    if not configured:
        if sys.platform == "darwin":
            for interface in ("en0", "en1"):
                try:
                    result = subprocess.run(["/usr/sbin/ipconfig", "getifaddr", interface],
                                            capture_output=True, text=True, timeout=2, env=offline_env())
                    addresses.append(result.stdout.strip())
                except (OSError, subprocess.TimeoutExpired):
                    continue
        try:
            addresses.extend(socket.gethostbyname_ex(socket.gethostname())[2])
        except OSError:
            pass
    for address in addresses:
        try:
            ip = ipaddress.IPv4Address(address)
        except ValueError:
            continue
        if (configured and ip.is_loopback) or any(ip in network for network in PRIVATE_NETWORKS):
            return str(ip)
    raise StoreError(503, "lan_unavailable", "没有可用的局域网地址，请在本机手动上传照片。")


class UploadHandler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        # Request paths contain the session token.
        pass

    def _reply(self, status, content, media_type="text/plain"):
        self.send_response(status)
        self.send_header("Content-Type", media_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                         "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(content)

    def _allowed(self):
        server = self.server
        if (not secrets.compare_digest(self.path.encode(), server.secret_path.encode())
                or self.headers.get("Host") != server.address
                or self.headers.get("Origin", server.origin) != server.origin
                or not self._session_valid()):
            self._reply(404, b"Not found")
            return False
        return True

    def _session_valid(self):
        return not self.server.revoked.is_set() and time.monotonic() < self.server.until

    def do_GET(self):
        if self._allowed():
            try:
                with _transaction(self.server.db_path) as connection:
                    paper.require_paper(connection, self.server.task_id, writable=True)
            except StoreError:
                self._reply(410, "本次传图已结束。".encode())
                return
            self._reply(200, Path(__file__).with_name("upload.html").read_bytes(), "text/html")

    def do_POST(self):
        if not self._allowed():
            return
        size = self.headers.get("Content-Length", "")
        if (not size.isascii() or not size.isdecimal() or len(size) > 10
                or len(self.headers.get_all("Content-Length")) != 1 or "Transfer-Encoding" in self.headers):
            self._reply(400, "请重新选择单张照片。".encode())
            return
        if not self.server.slots.acquire(blocking=False):
            self._reply(429, "正在接收其他照片，请稍后重试。".encode())
            return
        try:
            paper.check_size(int(size))
            raw = self.rfile.read(int(size))
            if len(raw) != int(size):
                self._reply(400, "照片传输不完整，请重试。".encode())
                return
            if not self._allowed():
                return
            self._save(raw)
            self._reply(201, "照片已传到电脑，请在电脑上核对。".encode())
        except StoreError as exc:
            self._reply(exc.status, exc.message.encode())
        except TimeoutError:
            self._reply(408, "传输超时，请重试。".encode())
        finally:
            self.server.slots.release()

    def _save(self, raw):
        paper.save_page(self.server.db_path, self.server.task_id, str(uuid4()), raw,
                        session_valid=self._session_valid)


class ScratchUploadHandler(UploadHandler):
    """No task links, metadata, archive reads, or per-sheet responses on this port."""

    def do_GET(self):
        if self._allowed():
            self._reply(200, Path(__file__).with_name("scratch_upload.html").read_bytes(), "text/html")

    def _save(self, raw):
        scratch.save(self.server.db_path, None, self.server.fields, raw,
                     session_valid=self._session_valid, session_id=self.server.transfer_id)


class TransferManager:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.active = None

    def start(self, task_id):
        return self._start(task_id=task_id)

    def start_scratch(self, fields):
        return self._start(fields=fields)

    def _start(self, *, task_id=None, fields=None):
        with self.lock:
            if fields is None:
                with _transaction(self.path) as connection:
                    paper.require_paper(connection, task_id, writable=True)
            host = _host()
            handler = ScratchUploadHandler if fields is not None else UploadHandler
            try:
                server = ThreadingHTTPServer((host, 0), handler)
            except OSError as exc:
                raise StoreError(503, "lan_unavailable", "无法开启手机传图，请在本机手动上传照片。") from exc
            self._close()
            server.db_path = self.path
            server.task_id = task_id
            server.fields = fields
            server.transfer_id = str(uuid4())
            server.slots = threading.BoundedSemaphore(2)
            server.address = f"{host}:{server.server_port}"
            server.origin = "http://" + server.address
            server.secret_path = "/" + secrets.token_urlsafe(32)
            server.revoked = threading.Event()
            server.until = time.monotonic() + LIFETIME
            url = server.origin + server.secret_path
            expires = datetime.now(timezone.utc) + timedelta(seconds=LIFETIME)
            png = BytesIO()
            qrcode.make(url).save(png, format="PNG")
            server.expiry = threading.Timer(LIFETIME, self._expire, args=(server,))
            server.expiry.daemon = True
            self.active = server
            threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True).start()
            server.expiry.start()
            result = {"url": url, "expires_at": expires,
                      "qr_url": "data:image/png;base64," + base64.b64encode(png.getvalue()).decode("ascii")}
            if fields is not None:
                result["id"] = server.transfer_id
            return result

    def _close(self):
        server = self.active
        if server:
            self.active = None
            server.revoked.set()
            server.expiry.cancel()
            server.shutdown()
            server.server_close()

    def _expire(self, server):
        with self.lock:
            if self.active is server:
                self._close()

    def stop(self, task_id=None, *, transfer_id=None):
        with self.lock:
            if (self.active and (task_id is None or self.active.task_id == task_id)
                    and (transfer_id is None or self.active.transfer_id == transfer_id)):
                self._close()
