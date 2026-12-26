"""Exercise the upload-only HTTP handler without opening a LAN listener."""

import io
import os
import unittest
from itertools import count
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.tests.test_exam_sessions import picture
from backend.tests.test_scratch import META, ROOT, upload_input


class _Listener:
    ports = count(20000)

    def __init__(self, address, handler):
        self.server_port = next(self.ports)
        self.handler = handler

    def serve_forever(self, interval):
        pass

    def shutdown(self):
        pass

    def server_close(self):
        pass


class _Socket:
    def __init__(self, data):
        self.input = io.BytesIO(data)
        self.output = bytearray()

    def settimeout(self, seconds):
        self.timeout = seconds

    def makefile(self, *args, **kwargs):
        return self.input

    def sendall(self, data):
        self.output.extend(data)


def exchange(server, method="GET", data=b"", path=None, host=None, origin=None, length=None):
    url = path or server.secret_path
    header = (f"{method} {url} HTTP/1.1\r\nHost: {host or server.address}\r\nOrigin: {origin or server.origin}\r\n"
              f"Content-Length: {len(data) if length is None else length}\r\n\r\n").encode()
    channel = _Socket(header + data)
    server.handler(channel, ("127.0.0.1", 12345), server)
    response = bytes(channel.output)
    return int(response.split()[1]), response.split(b"\r\n\r\n", 1)[1].decode()


class ScratchTransferTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, EXAM_TRANSFER_HOST="127.0.0.1"))
        self.enterContext(patch("backend.transfer.ThreadingHTTPServer", _Listener))
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.client = self.enterContext(TestClient(create_app(folder / "test.sqlite", False)))
        self.manager = self.client.app.state.scratch_transfers
        self.transfer = ROOT + "/transfer"

    def start(self, **fields):
        result = self.client.post(self.transfer, json={**META, **fields})
        self.assertEqual(result.status_code, 200, result.text[:160])
        info = result.json()
        self.assertTrue(info["qr_url"].startswith("data:image/png;base64,"))
        self.assertNotIn(info["id"], info["url"])
        self.assertEqual(urlsplit(info["url"]).path, self.manager.active.secret_path)
        return info, self.manager.active

    def test_upload_only_multiple_files_replacement_and_old_delete(self):
        first, old = self.start()
        status, page = exchange(old)
        self.assertEqual(status, 200)
        self.assertIn("演草纸", page)
        self.assertIn("multiple", page)
        self.assertIn("capture", page)
        self.assertNotIn(META["topic"], page)
        self.assertEqual(exchange(old, "POST", picture())[0], 201)
        self.assertEqual(exchange(old, "POST", b"bad")[0], 422)
        self.assertEqual(exchange(old, "POST", picture("JPEG"))[0], 201)
        result = self.client.get(ROOT).json()
        self.assertEqual(result["total"], 2)
        for k, value in META.items():
            self.assertEqual(result["items"][0][k], value)
        for target in (ROOT, ROOT + "/export", result["items"][0]["image_url"], old.secret_path+"/image"):
            self.assertEqual(exchange(old, path=target)[0], 404)
        self.assertEqual(exchange(old, "POST", picture(), origin="http://example.invalid")[0], 404)
        self.assertEqual(exchange(old, "POST", picture(), host="other")[0], 404)
        self.assertEqual(exchange(old,"POST",length=15*1024**2+1)[0],413)
        self.assertEqual(exchange(old,"POST",picture(),length=800000)[0],400)
        self.assertTrue(self.client.post(ROOT,json=upload_input()).json()["existing"])
        second, new = self.start(day="2026-12-18")
        self.assertNotEqual(old.secret_path,new.secret_path)
        self.assertEqual(exchange(old, "POST", picture())[0], 404)
        self.assertEqual(exchange(new, "POST", picture(), path=old.secret_path)[0], 404)
        self.assertEqual(self.client.delete(self.transfer+"/"+first["id"]).status_code,204)
        self.manager._expire(old)
        self.assertEqual(exchange(new,"POST",picture())[0],201)
        self.assertEqual(self.client.get(ROOT).json()["total"],3)
        self.assertEqual(self.client.delete(self.transfer+"/"+second["id"]).status_code,204)
        self.assertEqual(exchange(new,"POST",picture())[0],404)

    def test_expired_or_revoked_in_flight_upload_never_commits(self):
        session, server = self.start()
        server.until = 0
        self.assertEqual(exchange(server,"POST",picture())[0],404)
        session, server = self.start()
        from backend import scratch
        preview = scratch._preview
        def switch(image):
            self.start(topic="下一批")
            return preview(image)
        with patch("backend.scratch._preview", side_effect=switch):
            self.assertEqual(exchange(server,"POST",picture())[0],410)
        self.assertEqual(self.client.get(ROOT).json()["total"],0)

    def test_scratch_and_paper_never_share_tokens_or_close_each_other(self):
        pre = self.client.post("/api/bank/imports/starter").json()
        self.client.post("/api/bank/imports/"+pre["id"]+"/commit").raise_for_status()
        q = self.client.get("/api/bank/questions").json()["questions"][0]
        task = self.client.post("/api/bank/practices", json={"question_ids":[q["id"]],"kind":"paper"}).json()["task_id"]
        base = "/api/tasks/"+task
        self.client.post(base+"/transfer").raise_for_status()
        paper = self.client.app.state.transfers.active
        info, first = self.start()
        self.assertEqual(exchange(first,"POST",picture(),path=paper.secret_path)[0],404)
        self.assertEqual(exchange(paper,"POST",picture(),path=first.secret_path)[0],404)
        self.assertEqual(exchange(first,"POST",picture())[0],201)
        self.assertEqual(self.client.get(base+"/pages").json()["pages"],[])
        self.client.delete(self.transfer+"/"+info["id"]).raise_for_status()
        self.assertEqual(exchange(paper,"POST",picture())[0],201)
        self.assertEqual(len(self.client.get(base+"/pages").json()["pages"]),1)
        _, second = self.start()
        self.client.put(base+"/submission",json={"answers":{}}).raise_for_status()
        self.assertEqual(exchange(second,"POST",picture("JPEG"))[0],201)
        self.assertEqual(self.client.get(ROOT).json()["total"],2)

    def test_no_lan_does_not_prevent_manual_import(self):
        with patch.dict(os.environ, EXAM_TRANSFER_HOST="0.0.0.0"):
            self.assertEqual(self.client.post(self.transfer,json=META).status_code,503)
        self.client.post(ROOT,json=upload_input()).raise_for_status()
