import hashlib
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from scripts.study_backup import SNAPSHOT, backup, readonly, verify


class StudyBackupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "practice.db"
        self.output = self.root / "backups"
        self.db = sqlite3.connect(self.source)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE schema_migrations(version INTEGER);
            INSERT INTO schema_migrations VALUES (5);
        """)

    def prepare_course(self):
        raw = "我的课程".encode()
        checksum = hashlib.sha256(raw).hexdigest()
        with self.db:
            self.db.execute("CREATE TABLE materials(digest TEXT, filename TEXT)")
            self.db.execute("INSERT INTO materials VALUES (?,?)", (checksum, "第一讲.MD"))
            self.db.execute("INSERT INTO schema_migrations VALUES (9)")
        original = self.root / "practice.db.materials" / (checksum + ".md")
        original.parent.mkdir()
        original.write_bytes(raw)
        return original

    def test_prior_db_live_wal_and_repeat(self):
        before = backup(self.source, self.output, None)
        original = self.prepare_course()
        after = backup(self.source, self.output, None)
        self.assertNotEqual(before, after)
        for _ in range(2):
            self.assertEqual(verify(before), 1)
            self.assertEqual(verify(after), 2)
        with readonly(after / SNAPSHOT) as snapshot:
            self.assertEqual(snapshot.execute("SELECT max(version) FROM schema_migrations").fetchone()[0], 9)
        self.assertEqual(self.db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
        (after / (SNAPSHOT + ".materials") / original.name).write_bytes(b"altered")
        with self.assertRaises(ValueError):
            verify(after)
        self.assertEqual(original.read_text(), "我的课程")

    def test_unusable_original_never_publishes(self):
        original = self.prepare_course()
        original.write_bytes(b"damaged")
        with self.assertRaises(ValueError):
            backup(self.source, self.output, None)
        original.unlink()
        with self.assertRaises(ValueError):
            backup(self.source, self.output, None)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_explicit_learning_paths_and_invalid_directory(self):
        for name in ["inbox/记录.json", "notes/笔记.md", "daily/汇总.md"]:
            path = self.root / "learning" / name
            path.parent.mkdir(parents=True)
            path.write_text("test", encoding="utf-8")
        inbox = self.root / "learning" / "inbox"
        cmd = [sys.executable, str(Path(__file__).with_name("study_backup.py")), "--output", str(self.output)]
        env = dict(os.environ, EXAM_DB_PATH=str(self.source), EXAM_LEARNING_INBOX=str(inbox))
        run = subprocess.run(cmd, env=env, capture_output=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        folder, = self.output.iterdir()
        self.assertEqual(verify(folder), 4)
        missing = subprocess.run(cmd + ["--learning", str(self.root / "missing")], env=env, capture_output=True)
        self.assertNotEqual(missing.returncode, 0)
        self.assertEqual(list(self.output.iterdir()), [folder])


if __name__ == "__main__":
    unittest.main()
