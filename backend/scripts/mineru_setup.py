"""Verify local MinerU artifacts. Only explicit --download fetches missing public files."""

import argparse
import hashlib
import json
import shutil
import tempfile
from pathlib import Path
from urllib.request import urlopen


BACKEND = Path(__file__).resolve().parents[1]
ORIGIN = "https://modelscope.cn/models/opendatalab/PDF-Extract-Kit-1.0/resolve/master/models/"


def verify(file, expected):
    with file.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise SystemExit(f"模型校验未通过，请核对文件：{file.name}")


def main():
    args = argparse.ArgumentParser(description="核对本地 MinerU 中文 OCR、版面和表格权重")
    args.add_argument("--root", default=BACKEND.parent / ".local-data/mineru-models", type=Path)
    args.add_argument("--download", action="store_true", help="仅下载缺失的公开模型并创建缺少的配置")
    options = args.parse_args()
    root = options.root.resolve()
    entries = json.loads((BACKEND / "mineru_files.json").read_text())
    for name, digest in entries.items():
        file = root / "models" / name
        if not file.exists():
            if not options.download:
                raise SystemExit(f"缺少模型文件：{name}")
            file.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=file.parent) as folder:
                temp = Path(folder) / "model.part"
                with urlopen(ORIGIN + name, timeout=120) as response, temp.open("wb") as stream:
                    shutil.copyfileobj(response, stream)
                verify(temp, digest)
                temp.replace(file)
        else:
            verify(file, digest)
    config = root / "mineru.json"
    if not config.exists() and options.download:
        config.write_text(json.dumps({"models-dir": {"pipeline": str(root)}, "config_version": "1.3.1"}))
    if not config.is_file() or json.loads(config.read_text()).get("models-dir", {}).get("pipeline") != str(root):
        raise SystemExit("请核对 mineru.json 的 models-dir.pipeline 绝对目录。")
    print(f"已核对 {len(entries)} 份模型文件与本地配置。")


if __name__ == "__main__":
    main()
