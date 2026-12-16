"""Exercise the local design review tool without reading personal screenshots."""

import base64
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import unquote


ROOT = Path(__file__).resolve().parents[1]
PREVIEW = Path("skills/exam-visual-design/scripts/preview.py")
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class DesignRecords(unittest.TestCase):
    def test_local_links_in_design_records(self):
        for doc in (ROOT / "design").rglob("*.md"):
            for link in re.findall(r"\[[^]]*\]\(([^)]+)\)", doc.read_text(encoding="utf-8")):
                path = link.split("#")[0]
                if path and "://" not in path:
                    self.assertTrue((doc.parent / unquote(path)).exists(), (doc.name, link))


@unittest.skipUnless(os.name == "posix", "The local viewer uses POSIX directory descriptors.")
class PrivatePreview(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.root / PREVIEW.parent).mkdir(parents=True)
        shutil.copyfile(ROOT / PREVIEW, self.root / PREVIEW)
        self.source = Path(".local-data/previews/首页 #1.png")
        self.output = Path(".local-data/design/V1/回看.html")
        (self.root / self.source.parent).mkdir(parents=True)
        (self.root / self.source).write_bytes(PNG)

    def generate(self, source, output):
        return subprocess.run(
            [sys.executable, PREVIEW, "--title", "首页", "--view", "<script>测试</script>",
             source, "--output", output],
            cwd=self.root, capture_output=True,
        )

    def test_relative_link_and_no_overwrite(self):
        run = self.generate(self.source, self.output)
        self.assertEqual(run.returncode, 0, run.stderr)
        dest = self.root / self.output
        html = dest.read_text(encoding="utf-8")
        self.assertNotIn("<script>", html)
        self.assertNotIn(str(self.root), html)
        url, = re.findall(r'<img src="([^"]+)"', html)
        self.assertNotIn("#", url)
        self.assertTrue((dest.parent / unquote(url)).samefile(self.root / self.source))
        self.assertNotEqual(self.generate(self.source, self.output).returncode, 0)
        self.assertEqual(dest.read_text(encoding="utf-8"), html)
        self.assertEqual((self.root / self.source).read_bytes(), PNG)

    def test_invalid_or_redirected_paths_do_not_publish(self):
        (self.root / ".local-data/design").symlink_to(self.root, target_is_directory=True)
        self.assertNotEqual(self.generate(self.source, self.output).returncode, 0)
        self.assertFalse((self.root / "V1").exists())
        (self.root / ".local-data/design").unlink()
        alias = self.source.with_name("alias.png")
        (self.root / alias).symlink_to(self.root / self.source)
        for src in [alias, ".local-data/previews/../previews/首页 #1.png", self.root / self.source]:
            self.assertNotEqual(self.generate(src, self.output).returncode, 0)
        self.assertFalse((self.root / self.output).exists())
        self.assertNotEqual(self.generate(self.source, "design/share.html").returncode, 0)
        self.assertFalse((self.root / "design").exists())
