"""Build a private, offline comparison page for project screenshots."""

import argparse
from contextlib import ExitStack
from html import escape
import os
from pathlib import Path
import stat
import struct
from urllib.parse import quote
import zlib

ROOT = Path(__file__).resolve().parents[3]


def local_path(raw, output=False):
    path = Path(raw)
    folders = {"design"} if output else {"previews", "design"}
    suffix = ".html" if output else ".png"
    if (len(path.parts) < 3 or path.parts[0] != ".local-data" or path.parts[1] not in folders
            or ".." in path.parts or path.suffix.lower() != suffix):
        raise ValueError(f"请使用项目内允许的 {suffix} 相对路径（{raw}）")
    return path


def open_local(path, output=False):
    # Open each component relative to its parent, so links cannot redirect a read or write.
    with ExitStack() as stack:
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        parent = os.open(ROOT, flags)
        stack.callback(os.close, parent)
        for part in path.parts[:-1]:
            if output:
                try:
                    os.mkdir(part, mode=0o700, dir_fd=parent)
                except FileExistsError:
                    pass
            parent = os.open(part, flags, dir_fd=parent)
            stack.callback(os.close, parent)
        mode = (os.O_WRONLY | os.O_CREAT | os.O_EXCL) if output else (os.O_RDONLY | os.O_NONBLOCK)
        fd = os.open(path.name, mode | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        return os.fdopen(fd, "wb" if output else "rb")


def png_size(path):
    with open_local(path) as image:
        if not stat.S_ISREG(os.fstat(image.fileno()).st_mode):
            raise ValueError(f"截图须为普通文件（{path}）")
        head = image.read(33)
        if (len(head) == 33 and head[:16] == b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"
                and zlib.crc32(head[12:29]) == int.from_bytes(head[29:33], "big")):
            width, height = struct.unpack(">II", head[16:24])
            image.seek(-12, os.SEEK_END)
            if width and height and image.read(12) == b"\0\0\0\0IEND\xae\x42\x60\x82":
                return width, height
    raise ValueError(f"无法识别完整的 PNG 截图（{path}）")


STYLE = """
*{box-sizing:border-box}
body{max-width:1800px;margin:auto;padding:clamp(16px,4vw,60px);color:#282f36;background:#f8f5ef;
  font:15px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2{font-family:"Songti SC",serif;font-weight:600;line-height:1.35;margin:.35em 0}
h1{font-size:clamp(26px,3vw,44px);border-bottom:1px solid #cac1b1;padding-bottom:.6em}
h2{font-size:21px} small,figcaption{color:#525965} small{letter-spacing:.1em}
aside{background:#f3e5d9;color:#78351d;padding:10px 16px;border-left:3px solid #a94628}
main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:32px 24px;margin-top:24px}
figure{margin:0;min-width:0} figure:only-child{grid-column:1/-1}
a{color:#833b26;text-underline-offset:.22em} a:focus-visible{outline:3px solid #833b26}
.sheet{display:block;background:#ece8df;margin:12px 0 8px;border:1px solid #ded8cd}
img{display:block;margin:auto;width:auto;max-width:100%;height:auto;max-height:76vh}
@media(max-width:760px){main{grid-template-columns:minmax(0,1fr)}}
"""


def render(title, views, output):
    cards, sizes = [], set()
    for label, raw in views:
        path = local_path(raw)
        width, height = png_size(path)
        sizes.add((width, height))
        url = quote(os.path.relpath(path, output.parent))
        cards.append(f"""<figure>
<h2>{escape(label)}</h2>
<a class="sheet" href="{url}"><img src="{url}" width="{width}" height="{height}" alt="{escape(label)}"></a>
<figcaption>{width} × {height} px　<a href="{url}">{escape(path.name)}</a>
<br>来源　{escape(str(path.parent))}/</figcaption>
</figure>""")
    warning = ("<aside>截图尺寸不同。请先统一窗口尺寸和页面状态，再判断前后变化。</aside>"
               if len(sizes) > 1 else "")
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: 'self'; style-src 'unsafe-inline'">
<title>{escape(title)}</title><style>{STYLE}</style></head>
<body><small>本机视觉档案　·　{len(cards)} 张截图　·　点击查看原图</small>
<h1>{escape(title)}</h1>{warning}<main>{''.join(cards)}</main></body></html>
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--title", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--view", nargs=2, action="append", required=True, metavar=("页面与版本", "截图路径"))
    args = parser.parse_args()
    try:
        path = local_path(args.output, output=True)
        document = render(args.title, args.view, path).encode("utf-8")
        with open_local(path, output=True) as page:
            page.write(document)
    except FileExistsError:
        parser.error("输出文件已存在，请换一个文件名，原文件已保留。")
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(ROOT / path)


if __name__ == "__main__":
    main()
