"""Test private access with isolated Caddy storage, two clients and a temporary DB."""

import argparse
import base64
import http.client
import io
import json
import os
import secrets
import socket
import ssl
import subprocess
import tempfile
import time
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from uuid import uuid4

from pypdf import PdfWriter

import study_access as gateway
from study_backup import ROOT


def local_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextmanager
def daemon(args, cwd, env, port):
    with subprocess.Popen(args, cwd=cwd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as proc:
        try:
            deadline = time.monotonic() + 25
            while True:
                if proc.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError("隔离进程未就绪。")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=.3):
                        owner = subprocess.run(
                            ["/usr/sbin/lsof", "-nP", "-a", "-p", str(proc.pid), f"-iTCP:{port}",
                             "-sTCP:LISTEN", "-Fp"], capture_output=True, text=True, timeout=4)
                        if f"p{proc.pid}" not in owner.stdout.splitlines():
                            raise RuntimeError("无法确认测试端口归属，已取消写入。")
                        break
                except OSError:
                    time.sleep(.15)
            yield
        finally:
            proc.terminate()
            try:
                _, errors = proc.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                _, errors = proc.communicate()
            if proc.returncode not in (0, -15):
                print(errors.decode(errors="replace")[-950:])


class Device:
    def __init__(self, port, origin, password, trust=None):
        self.port, self.origin = port, origin
        self.context = ssl.create_default_context(cafile=trust) if trust else None
        self.auth = "Basic " + base64.b64encode(("study:" + password).encode()).decode()

    def request(self, path, method="GET", data=None, expected=200, *, auth=True, origin=True, **headers):
        if auth:
            headers["Authorization"] = self.auth
        if origin and method != "GET":
            headers.setdefault("Origin", self.origin)
        if isinstance(data, dict):
            data = json.dumps(data).encode()
            headers["Content-Type"] = "application/json"
        if self.context:
            conn = http.client.HTTPSConnection("127.0.0.1", self.port, context=self.context, timeout=10)
        else:
            conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, data, headers)
            response = conn.getresponse()
            body = response.read()
            assert response.status == expected, (method, path, response.status, body[:280])
            if expected == 200:
                assert "no-store" in response.getheader("Cache-Control", "")
            if expected < 300 and "application/json" in response.getheader("Content-Type", ""):
                return json.loads(body)
            return body
        finally:
            conn.close()


def two_clients(desktop, phone):
    desktop.request("/", auth=False, expected=401)
    desktop.request("/api/materials", auth=False, expected=401)
    desktop.request("/api/materials", "POST", expected=403, origin=False)
    desktop.request("/api/materials", "POST", expected=403, Origin="https://example.invalid")
    desktop.request("/api/materials", expected=403, **{"Sec-Fetch-Site": "cross-site"})
    desktop.request("/api/scratch/transfer", "POST", expected=403)
    desktop.request("/api/materials/test/questions/extract", "POST", expected=403)
    assert b"<html" in phone.request("/learning", Accept="text/html")
    pdf = PdfWriter()
    pdf.add_blank_page(width=230, height=100)
    raw = io.BytesIO()
    pdf.write(raw)
    material = desktop.request("/api/materials?filename=lesson.pdf", "POST", raw.getvalue(),
                               **{"Content-Type": "application/octet-stream"})
    course = "/api/materials/" + material["id"]
    assert phone.request(course + "/file") == raw.getvalue()
    assert phone.request(course + "/file", expected=206, Range="bytes=0-3") == b"%PDF"
    path = course + "/notes/" + str(uuid4())
    fields = dict(base_revision=0, title="跨设备核对", position=1, day=date.today().isoformat(),
                  summary="先找分母", theory="", techniques="", pitfalls="", questions="",
                  reflection="", next_step="", refs=[])
    first = desktop.request(path, "PUT", fields)
    assert phone.request(path)["summary"] == first["summary"]
    edit = dict(fields, base_revision=first["revision"], summary="先确定比较的基准")
    phone.request(path, "PUT", edit)
    desktop.request(path, "PUT", dict(edit, summary="过时的修改"), expected=409)
    assert desktop.request(path)["summary"] == edit["summary"]
    assert phone.request("/api/scratch")["items"] == []
    assert desktop.request("/api/course-practice/examples")["items"] == []
    phone.request("/api/trash", auth=False, expected=401)
    phone.request("/api/course-practice/examples", auth=False, expected=401)
    # The built-in demo image only, never a personal note or worksheet.
    note = phone.request(path)
    asset = str(uuid4())
    original = (ROOT / "backend/fixtures/dot-groups.png").read_bytes()
    width, height = (int.from_bytes(original[n:n+4], "big") for n in (16, 20))
    image = base64.b64encode(original).decode()
    artwork = desktop.request("/api/artworks/" + asset, "PUT", {
        "owner": {"kind":"note", "id":note["id"], "material_id":material["id"]},
        "base_revision":0, "original_base64":image, "preview_base64":image,
        "scene": {"version":1, "width":width, "height":height, "strokes":[]},
    })
    phone.request(artwork["original_url"], auth=False, expected=401)
    assert phone.request(artwork["original_url"]) == original
    block = {"kind":"drawing", "id":str(uuid4()), "text":"点阵", "asset_id":asset, "ref":None}
    desktop.request(path, "PUT", dict(edit, base_revision=note["revision"], blocks=[block]))
    assert phone.request(path)["blocks"] == [block]
    for action in ("trash", "restore"):
        data = {"action": action, "items":[{"kind":"note", "id":note["id"]}]}
        preview = phone.request("/api/trash/preview", "POST", data)
        assert preview["allowed"]
        result = phone.request("/api/trash/apply", "POST", dict(data, token=preview["token"]))
        assert result["count"] == 1
        if action == "trash":
            desktop.request(artwork["preview_url"], expected=404)
            assert len(desktop.request("/api/trash")["items"]) == 1
    assert desktop.request(artwork["preview_url"]) == original
    assert desktop.request(path)["blocks"] == [block]
    timer = "/api/study-time/timer"
    clock_id = str(uuid4())
    desktop.request(timer, "POST", {"id": clock_id, "action": "start", "version": 0,
                                    "activity": "theory"}, 204)
    running = phone.request("/api/study-time")["timer"]
    assert running["id"] == clock_id and running["state"] == "running"
    time.sleep(1.2)
    phone.request(timer, "POST", {"id": clock_id, "action": "pause", "version": running["version"]}, 204)
    desktop.request(timer, "POST", {"id": clock_id, "action": "finish", "version": running["version"]}, 409)
    paused = phone.request("/api/study-time")["timer"]
    assert paused["state"] == "paused"
    phone.request(timer, "POST", {"id": clock_id, "action": "finish", "version": paused["version"]}, 204)
    summary = desktop.request("/api/study-time")
    assert not summary["timer"] and len(summary["entries"]) == 1 and summary["total_seconds"] > 0
    task = phone.request("/api/tasks/today")["task"]
    saved = phone.request("/api/tasks/" + task["id"] + "/submission", "PUT", {"answers": {"q2": "b"}})
    result = desktop.request("/api/attempts/" + saved["attempt_id"])
    assert result["score"] == 1 and result["max_score"] == 2
    counts = phone.request("/api/course-practice/stats")
    assert sum(group["total"] for group in counts.values()) == 2
    print("两个 HTTPS 客户端已验证认证、同源、PDF、笔记冲突、画稿、回收恢复、计时、交卷和统计。")


def verify(folder, binary, source, dist):
    backend = local_port()
    password = secrets.token_urlsafe(28)
    hashed = gateway.hash_password(binary, password)
    env = {"HOME": str(folder), "PATH": "/usr/bin:/bin", "EXAM_WEB_DIST": str(dist.resolve()),
           "EXAM_DB_PATH": str(folder / "temporary.db"), "EXAM_SEED_DEMO": "1",
           "EXAM_LEARNING_INBOX": str(folder / "inbox"), "EXAM_AI_PYTHON": str(folder / "absent"),
           "EXAM_MINERU_PYTHON": str(folder / "absent"), "EXAM_TRANSFER_HOST": "127.0.0.1"}
    server = [ROOT / "backend/.venv/bin/python", "-B", "-m", "backend.study", "--port", str(backend)]
    with daemon(server, source, env, backend):
        cert = folder / "data/caddy/pki/authorities/local/root.crt"
        config = folder / "Caddyfile"
        run = [binary, "run", "--config", config]
        port = local_port()
        settings = gateway.configuration("127.0.0.1", ["127.0.0.1"], hashed, port=port, upstream=backend)
        gateway.service.write_private(config, settings.encode())
        with daemon(run, folder, gateway.environment(folder), port):
            time.sleep(.5)
            origin = f"https://127.0.0.1:{port}"
            first = Device(port, origin, password, cert)
            second = Device(port, origin, password, cert)
            wrong = Device(port, origin, secrets.token_hex(24), cert)
            wrong.request("/api/materials", expected=401)
            two_clients(first, second)
        # Simulate only the local identity handoff. Never call Tailscale or share a device.
        proxy = local_port()
        host, user = gateway.tailnet("study.test.ts.net", "owner@example.org")
        ts = gateway.configuration(host, [], hashed, login=user, proxy=proxy, upstream=backend)
        gateway.service.write_private(config, ts.encode())
        with daemon(run, folder, gateway.environment(folder), proxy):
            client = Device(proxy, "https://" + host + ":9443", password)
            headers = {"Host": host + ":9443"}
            client.request("/", expected=403, **headers)
            client.request("/", expected=403, **headers, **{"Tailscale-User-Login": "other@example.org"})
            headers["Tailscale-User-Login"] = user
            client.request("/", expected=401, auth=False, **headers)
            assert len(client.request("/api/materials", **headers)["materials"]) == 1
            print("模拟私网身份交接通过，缺少身份、其他用户或未提供口令的请求均被拒绝。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="回环 HTTPS 联调，不开放局域网，不安装系统信任。")
    parser.add_argument("--caddy", type=Path)
    parser.add_argument("--dist", type=Path, default=ROOT / "frontend/dist")
    parser.add_argument("--source", type=Path, default=ROOT)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="exam-https-") as temporary:
        verify(Path(temporary), gateway.binary_path(args.caddy), args.source.resolve(), args.dist)
