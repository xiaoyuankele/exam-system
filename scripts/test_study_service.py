"""Deployment checks never register jobs or access the user's study workspace."""

import hashlib
import plistlib
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import study_access as access
from scripts import study_service as service
from scripts.study_backup import verify


class LocalSessionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.session = service.Session(self.root, self.root)
        self.agents = self.session.agents
        self.agents.mkdir(parents=True)
        self.info = self.enterContext(patch.object(service, "service_info", return_value={}))
        self.launch = self.enterContext(patch.object(service, "launch"))
        self.stopped = self.enterContext(patch.object(service, "stop_job"))
        self.database = self.root / "backend/data/exam.sqlite3"
        self.database.parent.mkdir(parents=True)
        db = sqlite3.connect(self.database)
        try:
            db.executescript("""
                CREATE TABLE schema_migrations(version INTEGER);
                INSERT INTO schema_migrations VALUES (27);
                CREATE TABLE materials(filename TEXT,digest TEXT);
            """)
            self.photo = b"sample original"
            checksum = hashlib.sha256(self.photo).hexdigest()
            self.original = self.root / "backend/data/exam.sqlite3.materials" / (checksum + ".pdf")
            self.original.parent.mkdir()
            self.original.write_bytes(self.photo)
            db.execute("INSERT INTO materials VALUES('sample.pdf',?)", (checksum,))
            db.commit()
        finally:
            db.close()

    def test_only_verified_snapshots_are_reused(self):
        first, new = service.daily_backup(self.root)
        self.assertTrue(new)
        self.assertEqual(verify(first), 2)
        self.assertEqual(service.daily_backup(self.root), (first, False))
        (first / "exam.sqlite3").write_bytes(b"corrupted")
        next_copy, new = service.daily_backup(self.root)
        self.assertTrue(new)
        self.assertNotEqual(next_copy, first)
        self.assertTrue(first.exists())
        self.original.unlink()
        with self.assertRaises(ValueError):
            service.daily_backup(self.root)
        self.assertEqual(verify(next_copy), 2)
        self.assertEqual(len(list(next_copy.parent.glob("????????-??????-*"))), 2)

    def test_private_files_and_scheduled_jobs(self):
        study, backup = self.session.jobs().values()
        self.assertTrue(study["KeepAlive"])
        self.assertNotIn("KeepAlive", backup)
        self.assertEqual(backup["StartCalendarInterval"], {"Hour": 21, "Minute": 30})
        self.assertEqual(study["EnvironmentVariables"]["EXAM_DB_PATH"], str(self.database))
        self.assertEqual(study["EnvironmentVariables"]["EXAM_SEED_DEMO"], "0")
        self.assertNotIn("DASHSCOPE", str(study))
        file = self.agents / (service.LABEL + ".plist")
        self.assertTrue(service.register(service.LABEL, file, study))
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(plistlib.loads(file.read_bytes()), study)
        self.assertFalse(service.register(service.LABEL, file, study))

    def test_start_error_cannot_leave_a_new_login_file(self):
        name, job = next(iter(self.session.jobs().items()))
        path = self.agents / (name + ".plist")
        self.launch.side_effect = RuntimeError("mock")
        self.info.return_value = {"path": str(path)}
        with self.assertRaises(RuntimeError):
            service.register(name, path, job)
        self.assertFalse(path.exists())
        self.stopped.assert_called_once_with(name)
        service.write_private(path, plistlib.dumps(job))
        with self.assertRaises(RuntimeError):
            service.register(name, path, job)
        self.assertEqual(plistlib.loads(path.read_bytes()), job)

    def test_replaced_plist_is_never_removed_during_rollback(self):
        name, job = next(iter(self.session.jobs().items()))
        file = self.agents / (name + ".plist")
        def replace_then_fail(*_):
            service.write_private(file, plistlib.dumps({"Label": "other"}))
            raise RuntimeError("changed")
        self.launch.side_effect = replace_then_fail
        self.info.return_value = {"path": str(file)}
        with self.assertRaises(RuntimeError):
            service.register(name, file, job)
        self.stopped.assert_not_called()
        self.assertEqual(plistlib.loads(file.read_bytes()), {"Label": "other"})

    def test_unrelated_job_and_running_proxy_block_changes(self):
        self.info.return_value = {"path": str(self.root / "other"), "pid": "123"}
        with self.assertRaises(ValueError):
            self.session.healthy()
        self.info.side_effect = lambda label: {"state":"running"} if label == access.LABEL else {}
        with self.assertRaises(ValueError):
            self.session.uninstall()
        self.stopped.assert_not_called()
        self.launch.assert_not_called()

    def test_parses_only_top_level_state(self):
        self.launch.return_value = subprocess.CompletedProcess([], 0,
            "\tstate = running\n\tpid = 42\n\t\tstate = active\n")
        with patch("scripts.study_service.service_info", self.parse_info):
            self.assertEqual(self.parse_info(service.LABEL), {"state":"running","pid":"42"})

    parse_info = staticmethod(service.service_info)


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.plist = self.root / "app.plist"
        self.base = self.root / "access"
        self.base.mkdir(mode=0o700)
        for key, path in [("BASE", self.base), ("CONFIG", self.base / "Caddyfile"), ("AGENT", self.plist)]:
            self.enterContext(patch.object(access, key, path))
        self.info = self.enterContext(patch.object(service, "service_info", return_value={}))
        self.launch = self.enterContext(patch.object(service, "launch"))
        self.stopped = self.enterContext(patch.object(service, "stop_job"))

    def test_optional_local_tool_verified_before_and_after_copy(self):
        cached = self.root / "cached"
        cached.mkdir()
        (cached / "LICENSE").write_text("license")
        (cached / "caddy").write_bytes(b"test tool")
        expected = hashlib.sha256(b"test tool").hexdigest()
        with patch.multiple(access, CACHED=cached, CACHED_SHA256=expected), \
             patch.object(access.shutil, "which", return_value=None):
            self.assertEqual(access.binary_path(), cached / "caddy")
            installed = access.install_cached()
            self.assertEqual(installed.read_bytes(), b"test tool")
            self.assertEqual(installed.stat().st_mode & 0o777, 0o700)
            self.assertEqual((installed.parent / "LICENSE").read_text(), "license")
            installed.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                access.install_cached()
            (cached / "caddy").write_bytes(b"changed")
            with self.assertRaises(ValueError):
                access.binary_path()

    def test_scoped_addresses_and_identity(self):
        for invalid in ["0.0.0.0", "127.0.0.1", "203.0.113.3", "10.0.0.0/8", "10.0.0.1\nexample"]:
            with self.assertRaises(ValueError):
                access.address(invalid)
        self.assertEqual(access.address("192.168.1.2"), "192.168.1.2")
        with self.assertRaises(ValueError):
            access.tailnet("study.example.com", "owner@example.org")
        with self.assertRaises(ValueError):
            access.tailnet("study.team.ts.net", "*")
        with self.assertRaises(ValueError):
            access.configuration("192.168.1.2", [], "hash")
        host, login = access.tailnet("study.example.ts.net", "owner@example.org")
        contents = access.configuration(host, [], "hash", login=login)
        for protection in ("bind 127.0.0.1", "basic_auth argon2id", "header Tailscale-User-Login",
                           "admin off", "skip_install_trust", "header_up -Authorization"):
            self.assertIn(protection, contents)

    def test_stop_succeeds_after_binary_and_configuration_disappear(self):
        self.info.return_value = {"path": str(self.plist), "pid":"3"}
        service.write_private(self.plist, plistlib.dumps(access.agent(self.root / "missing")))
        access.change(False)
        self.assertFalse(self.plist.exists())
        self.stopped.assert_called_once_with(access.LABEL)

    def test_never_replaces_unknown_plist(self):
        service.write_private(self.plist, plistlib.dumps({"Label":"someone.else"}))
        with self.assertRaises(ValueError):
            access.change(False)
        self.assertTrue(self.plist.is_file())
        self.stopped.assert_not_called()

    def test_failed_proxy_health_check_removes_its_own_agent_only(self):
        binary = self.base / "caddy"
        binary.touch()
        service.write_private(access.CONFIG, b"test")
        service.write_private(self.base / "binary", str(binary).encode())
        self.info.side_effect = [{}, {"path":str(self.plist)}]
        with patch.object(service, "active_session") as host, \
             patch.object(access, "check_proxy", side_effect=RuntimeError("mock")):
            host.return_value.healthy.return_value = True
            with self.assertRaises(RuntimeError):
                access.change(True)
        self.assertFalse(self.plist.exists())
        self.stopped.assert_called_once_with(access.LABEL)


if __name__ == "__main__":
    unittest.main()
