"""Use a disposable package and real SQLite files to check the optional macOS layout."""

import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import study_backup, study_runtime, study_service


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root, self.runtime = folder / "source", folder / "private"
        self.session = study_service.Session(root=self.root, home=folder)
        self.data = self.root / "backend/data"
        self.notes = self.root / ".local-data/learning"
        self.app = self.runtime / "app"
        self.data.mkdir(parents=True)
        (self.notes / "notes").mkdir(parents=True)
        (self.notes / "notes/sample.md").write_text("合成记录")
        for name in ("backend/.venv/bin/python", "backend/study.py", "frontend/dist/index.html",
                     "scripts/study_service.py", "scripts/study_backup.py"):
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("example")
        db = sqlite3.connect(self.data / "exam.sqlite3")
        db.executescript("CREATE TABLE schema_migrations(version INTEGER);"
                         "INSERT INTO schema_migrations VALUES(29);")
        db.close()
        self.enterContext(patch.object(study_runtime, "require_stopped"))

    def deploy(self, action="deploy", move=False):
        return study_runtime.deploy(self.session, self.runtime, action, move_data=move)

    def current(self, root=None):
        return study_backup.workspace_root(root or self.root, self.runtime)

    def test_only_one_writable_database_even_after_refresh_and_return(self):
        inode = (self.data / "exam.sqlite3").stat().st_ino
        with self.assertRaises(ValueError):
            self.deploy()
        self.assertEqual(self.current(), self.root)
        self.assertEqual(study_backup.verify(self.deploy(move=True)), 2)
        self.assertEqual(self.current(), self.app)
        self.assertTrue((self.app / "backend/data/exam.sqlite3").samefile(self.data / "exam.sqlite3"))
        (self.app / "unexpected.md").write_text("preserve")
        self.deploy()
        previous = list(self.runtime.glob("previous-*/app/unexpected.md"))
        self.assertEqual([p.read_text() for p in previous], ["preserve"])
        self.assertEqual(self.current(self.app), self.app)
        self.deploy("return", move=True)
        self.assertEqual(self.current(), self.root)
        self.assertEqual((self.data / "exam.sqlite3").stat().st_ino, inode)
        self.assertEqual((self.notes / "notes/sample.md").read_text(), "合成记录")
        with self.assertRaises(ValueError):
            self.current(self.app)

    def test_missing_links_cannot_start_a_second_database(self):
        self.deploy(move=True)
        for link in (self.data, self.notes, self.app / "backend/data", self.app / ".local-data"):
            target = link.readlink()
            link.unlink()
            with self.assertRaises(ValueError):
                self.current()
            link.symlink_to(target, target_is_directory=True)
        library = self.runtime / "records"
        original = self.runtime / "moved"
        library.rename(original)
        library.symlink_to(original, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.current()
        library.unlink()
        original.rename(library)
        (library / "exam.sqlite3").unlink()
        for root in (self.app, self.root):
            with self.assertRaises(ValueError):
                self.current(root)

    def test_interleaved_application_change_keeps_both_directories(self):
        self.deploy(move=True)
        rename = Path.rename
        def with_race(src, target):
            if target == self.app:
                self.app.mkdir()
                (self.app / "unexpected.md").write_text("preserve")
            return rename(src, target)
        with patch.object(Path, "rename", with_race), self.assertRaises(OSError):
            self.deploy()
        self.assertEqual((self.app / "unexpected.md").read_text(), "preserve")
        self.assertEqual(len(list(self.runtime.glob("previous-*/app/backend/study.py"))), 1)
        self.assertTrue((self.data / "exam.sqlite3").is_file())

    def test_failed_install_does_not_lose_either_folder(self):
        real = Path.symlink_to
        def interrupt(src, target, **kwargs):
            if src == self.notes:
                raise OSError("模拟切换中断")
            return real(src, target, **kwargs)
        with patch.object(Path, "symlink_to", interrupt), self.assertRaises(OSError):
            self.deploy(move=True)
        self.assertEqual(self.current(), self.root)
        self.assertTrue((self.data / "exam.sqlite3").is_file())
        self.assertTrue((self.notes / "notes/sample.md").is_file())


if __name__ == "__main__":
    unittest.main()
