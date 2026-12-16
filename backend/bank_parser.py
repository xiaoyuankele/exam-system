"""Read one Markdown exam module, optionally bundled with local images in a ZIP."""

import hashlib
import json
import posixpath
import re
import stat
import unicodedata
import zipfile
import zlib
from html.parser import HTMLParser
from io import BytesIO
from urllib.parse import unquote

from PIL import Image

from .exam_store import StoreError
from . import objective


MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
MAX_EXPANDED_BYTES = 64 * 1024 * 1024
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_MEMBERS = 1024
MAX_SECTIONS = 1000
MAX_FIGURES = 4096
MAX_PREVIEW_BYTES = 8 * 1024 * 1024

SECTION = re.compile(r"^(?:##[ \t]+材料[ \t]*(?P<material>\d+)|#{2,3}[ \t]+第\s*(?P<number>\d+)\s*题(?P<label>[^\n]*))[ \t]*$", re.M)
TYPE_LINE = re.compile(r"^\*\*题型\*\*[ \t]*[：:][ \t]*([^\n]*)$", re.M)
OPTION = re.compile(r"^[-*][ \t]+\*\*([A-Z])\*\*[.．、][ \t]*(.*)$", re.M)
ANSWER = re.compile(r"^[ \t]*\*\*答案\*\*[ \t]*[：:][ \t]*(.*)$", re.M)
ANSWER_MARK = re.compile(r"✅[\ufe0e\ufe0f]?")
EXPLANATION = re.compile(r"^\*\*(?:官方)?解析\*\*[ \t]*[：:]?[ \t]*", re.M)
MARKDOWN_IMAGE = re.compile(r"!\[([^\]\n]*)\](?:\(([^()\n]+)\)|\[([^\]\n]*)\])")
IMAGE_DEFINITION = re.compile(r'^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]+>|\S+)(?:[ \t]+[^\n]*)?$', re.M)
IMAGE_MARKER = re.compile(r"\[\[image:\d+\]\]")


def invalid(message):
    return StoreError(422, "invalid_archive", message)


def _files(archive):
    infos = archive.infolist()
    if len(infos) > MAX_MEMBERS or sum(i.file_size for i in infos) > MAX_EXPANDED_BYTES:
        raise StoreError(413, "archive_too_large", "压缩包内文件过多或解压后超过 64 MiB。")
    files = {}
    for info in infos:
        name = unicodedata.normalize("NFC", info.filename.rstrip("/"))
        if (not name or any(part in ("", ".", "..") for part in name.split("/"))
                or re.search(r"[\\:\x00-\x1f]", name) or stat.S_ISLNK(info.external_attr >> 16)):
            raise invalid("压缩包内含无效文件路径或链接。")
        if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise invalid("请选择存储或 Deflate 压缩的 ZIP。")
        if info.flag_bits & 1:
            raise invalid("无法读取加密的 ZIP。")
        if info.file_size > MAX_FILE_BYTES:
            raise StoreError(413, "archive_too_large", "压缩包中单个文件超过 8 MiB。")
        if info.is_dir() or name.startswith("__MACOSX/") or posixpath.basename(name).startswith("."):
            continue
        if name in files:
            raise invalid("压缩包内有重名文件。")
        files[name] = info
    return files


def _media_type(data):
    formats = ("PNG", "JPEG", "GIF", "WEBP")
    try:
        with Image.open(BytesIO(data), formats=formats) as image:
            media = Image.MIME[image.format]
            if image.width * image.height > 50_000_000:
                return None
            image.verify()
        with Image.open(BytesIO(data), formats=formats) as image:
            image.load()
        return media
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError, OverflowError):
        return None


class _Figures:
    def __init__(self, archive, files, markdown_name):
        self.archive = archive
        self.files = files
        self.base = posixpath.dirname(markdown_name)
        self.assets = {}
        self.identifiers = {}
        self.issues = []
        self.references = {}
        self.figure_count = 0

    def read(self, ref, alt):
        self.figure_count += 1
        if self.figure_count > MAX_FIGURES:
            raise StoreError(413, "archive_too_large", "试卷图片引用超过 4096 次。")
        ref = unicodedata.normalize("NFC", unquote(ref.strip()))
        if self.archive is None:
            self.issues.append(f"单个 Markdown 文件缺少配图：{ref[:200]}。请将题目与图片按相对目录打包为 ZIP。")
            return None
        name = posixpath.normpath(posixpath.join(self.base, ref))
        if not ref or ref.startswith("/") or re.search(r"[\\:\x00-\x1f]", ref) or name not in self.files:
            self.issues.append(f"找不到压缩包内的相对路径图片：{ref[:200]}")
            return None
        if name not in self.identifiers:
            data = self.archive.read(self.files[name])
            media = _media_type(data)
            if not media:
                self.issues.append(f"图片损坏、格式不支持或像素过多：{ref[:200]}")
                self.identifiers[name] = None
            else:
                identifier = hashlib.sha256(data).hexdigest()
                self.identifiers[name] = identifier
                self.assets[identifier] = (data, media)
        if self.identifiers[name] is None:
            return None
        return {"id": self.identifiers[name], "alt": alt}


class _PlainText(HTMLParser):
    """Keep text and local raster image references in reading order."""

    def __init__(self, figures, fallback):
        super().__init__(convert_charrefs=True)
        self.figures = figures
        self.fallback = fallback
        self.fragments = []
        self.images = []
        self.hidden = 0

    def append_image(self, src, alt):
        item = self.figures.read(src, alt or self.fallback)
        if item:
            self.images.append(item)
            self.fragments.append(f"[[image:{len(self.images)}]]")

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "iframe", "object", "svg"):
            self.hidden += 1
        if self.hidden:
            return
        if tag in ("br", "p", "div", "li", "tr"):
            self.fragments.append("\n")
        elif tag == "img":
            attrs = dict(attrs)
            self.append_image(attrs.get("src") or "", attrs.get("alt"))

    def handle_endtag(self, tag):
        if tag in ("script", "style", "iframe", "object", "svg"):
            self.hidden = max(self.hidden - 1, 0)
        elif not self.hidden and tag in ("p", "div", "li", "tr"):
            self.fragments.append("\n")

    def handle_data(self, data):
        if self.hidden:
            return
        pos = 0
        for match in MARKDOWN_IMAGE.finditer(data):
            self.fragments.append(data[pos:match.start()])
            if match[2] is not None:
                self.append_image(match[2].strip("<>"), match[1])
            else:
                key = (match[3] or match[1]).strip().casefold()
                if key not in self.figures.references:
                    self.figures.issues.append(f"缺少配图引用定义：{key[:200]}")
                else:
                    self.append_image(self.figures.references[key], match[1])
            pos = match.end()
        self.fragments.append(data[pos:])


def _content(raw, figures, fallback, *, keep_markers=False):
    parser = _PlainText(figures, fallback)
    try:
        parser.feed(raw)
        parser.close()
    except (ValueError, AssertionError) as exc:
        raise invalid("Markdown 内的 HTML 标记无效。") from exc
    text = "\n".join(line.strip() for line in "".join(parser.fragments).splitlines() if line.strip())
    if re.search(r"!\[[^\]\n]*\](?:\(|\[)", text):
        figures.issues.append("无法解析配图，请核对 Markdown 图片引用与相对路径。")
    if parser.images and not keep_markers and not IMAGE_MARKER.sub("", text).strip():
        text = ""
    return text, parser.images


def _question(block, qid, number, figures):
    prefix = f"第 {number} 题"
    kind = "single"
    type_line = TYPE_LINE.match(block)
    if type_line:
        label = type_line[1].strip()
        if label not in objective.TYPES:
            figures.issues.append(f"{prefix}的题型「{label[:40]}」无效。")
        kind = objective.TYPES.get(label, "single")
        block = block[type_line.end():].strip()
    if re.search(r"^\*\*题型\*\*", block, re.M):
        figures.issues.append(prefix + "的题型格式或位置无效，请在题号后的独立行声明一次。")
    explanation_heading = EXPLANATION.search(block)
    body = block[:explanation_heading.start()] if explanation_heading else block
    explanation, explanation_images = _content(
        block[explanation_heading.end():] if explanation_heading else "", figures,
        prefix + "解析图", keep_markers=True,
    )
    answer_line = ANSWER.search(body)
    if answer_line and ANSWER.search(body, answer_line.end()):
        figures.issues.append(prefix + "重复声明了参考答案，请只保留一行。")
    answer = answer_line[1].strip() if answer_line else ""
    body = body[:answer_line.start()] if answer_line else body
    rows = list(OPTION.finditer(body))
    if len(rows) != len(re.findall(r"^[-*][ \t]+\*\*[^*\n]+\*\*[.．、]", body, re.M)):
        figures.issues.append(prefix + "的选项编号必须为单个大写字母。")
    stem, images = _content(body[:rows[0].start()] if rows else body, figures, prefix + "题图")
    options = []
    marks = []
    for i, row in enumerate(rows):
        key = row[1]
        raw = body[row.start(2):rows[i + 1].start() if i + 1 < len(rows) else len(body)].strip()
        fallback = prefix + f"选项 {key} 配图"
        text, option_images = _content(raw, figures, fallback)
        # Recognize source marks only after HTML and character references have been decoded.
        if ANSWER_MARK.search(text) or any(ANSWER_MARK.search(img["alt"]) for img in option_images):
            marks.append(key)
            text = ANSWER_MARK.sub("", text).strip()
            if option_images and not IMAGE_MARKER.sub("", text).strip():
                text = ""
            for img in option_images:
                img["alt"] = ANSWER_MARK.sub("", img["alt"]).strip() or fallback
        option = {"id": key, "text": text}
        if option_images:
            option["images"] = option_images
        if not text and not option_images:
            figures.issues.append(prefix + f"选项 {key} 缺少内容。")
        options.append(option)
    if kind == "judgment":
        expected = [{"id": "A", "text": "正确"}, {"id": "B", "text": "错误"}]
        if not options:
            options = expected
        elif options != expected:
            figures.issues.append(prefix + "的判断选项应为 A 正确、B 错误。")
    keys = [option["id"] for option in options]
    if not stem and not images:
        figures.issues.append(prefix + "缺少题干。")
    if len(keys) < 2 or len(set(keys)) != len(keys):
        figures.issues.append(prefix + "选项缺失或编号重复。")
    try:
        answer = objective.reference(kind, answer, set(keys))
        if marks and "".join(sorted(marks)) != answer:
            figures.issues.append(prefix + "参考答案与选项勾选不一致。")
    except ValueError as exc:
        figures.issues.append(f"{prefix}参考答案无效，{exc}。")
    question = {"qid": qid, "number": number, "stem": stem, "images": images, "options": options,
                "answer": answer, "explanation": explanation, "explanation_images": explanation_images}
    # Omission and explicit single choice hash exactly like pre-J1 question packages.
    if kind != "single":
        question["question_type"] = kind
    return question


def _parse_document(source, figures):
    paper_line = re.search(r'^试卷:[ \t]*(.+)$', source, re.M) or re.search(r'^#\s+(.+)$', source, re.M)
    if not paper_line:
        raise invalid("Markdown 缺少试卷名。")
    paper = paper_line[1].strip().strip('"\'')
    module_line = re.search(r'^模块:[ \t]*(.+)$', source, re.M)
    module = module_line[1].strip().strip('"\'') if module_line else ""
    if not paper:
        raise invalid("试卷名为空。")
    if IMAGE_MARKER.search(source):
        raise invalid("源文件占用了导入器的图片定位标记。")
    questions = []
    material = None
    material_size = 0
    preview_size = 0
    sections = []
    for section in SECTION.finditer(source):
        if len(sections) >= MAX_SECTIONS:
            raise StoreError(413, "archive_too_large", "材料和题目总数超过 1000。")
        sections.append(section)
    for i, section in enumerate(sections):
        end = sections[i + 1].start() if i + 1 < len(sections) else len(source)
        block = re.sub(r"(?:\n[ \t]*---[ \t]*)+\s*$", "", source[section.end():end]).strip()
        if section["material"]:
            label = "材料 " + section["material"]
            text, images = _content(block, figures, label + "配图")
            mid = hashlib.sha256(f"{paper}\0{label}".encode()).hexdigest()
            material = {"id": mid, "text": text, "images": images}
            material_size = len(json.dumps(material, ensure_ascii=False).encode())
            continue
        if len(section["number"]) > 9:
            raise invalid("题目编号超过 9 位。")
        number = int(section["number"])
        match = re.search(r"\bqid\s+(.*?)(?=·|</sub\s*>|$)", section["label"], re.I)
        qid = match[1].strip() if match else ""
        if not qid:
            figures.issues.append(f"第 {number} 题缺少 qid。")
        elif not re.fullmatch(r"[\w-]+(?:\.[\w-]+)*", qid):
            figures.issues.append(f"第 {number} 题 qid 格式无效，请检查完整编号。")
        question = _question(block, qid, number, figures)
        tag = re.search(r"·\s*([^<·]+)", section["label"])
        question["source_tag"] = tag[1].strip() if tag else ""
        question["source_module"] = module
        preview_size += len(json.dumps(question, ensure_ascii=False).encode()) + material_size
        if preview_size > MAX_PREVIEW_BYTES:
            raise StoreError(413, "archive_too_large", "含共享材料的预览内容超过 8 MiB。")
        question["material"] = material
        questions.append(question)
    if not questions:
        figures.issues.append("未找到题目标题。")
    for field, label in (("qid", "qid"), ("number", "题号")):
        if len({q[field] for q in questions}) != len(questions):
            figures.issues.append(label + " 重复。")
    declared = re.search(r'^题数:\s*["\']?(\d+)', source, re.M)
    if declared and (len(declared[1]) > 9 or int(declared[1]) != len(questions)):
        figures.issues.append("解析题目数量与试卷声明的题数不符。")
    return paper, questions


def _read_document(raw, figures):
    if len(raw) > MAX_FILE_BYTES:
        raise StoreError(413, "markdown_too_large", "Markdown 题包超过 8 MiB。")
    try:
        source = raw.decode("utf-8-sig").replace("\r\n", "\n")
    except UnicodeDecodeError as exc:
        raise invalid("Markdown 文件须使用 UTF-8 编码。") from exc
    if "\x00" in source:
        raise invalid("请使用 UTF-8 Markdown 文本。")
    referenced = {(m[3] or m[1]).strip().casefold() for m in MARKDOWN_IMAGE.finditer(source) if m[3] is not None}
    if referenced:
        def collect(match):
            key = match[1].strip().casefold()
            if key not in referenced:
                return match[0]
            if key in figures.references:
                figures.issues.append(f"配图引用定义重复：{key[:200]}")
            figures.references[key] = match[2].strip("<>")
            return ""

        source = IMAGE_DEFINITION.sub(collect, source)
    paper, questions = _parse_document(source, figures)
    return paper, questions, list(dict.fromkeys(figures.issues)), figures.assets


def parse_markdown(raw: bytes):
    return _read_document(raw, _Figures(None, {}, ""))


def parse_archive(raw: bytes):
    if len(raw) > MAX_ARCHIVE_BYTES:
        raise StoreError(413, "archive_too_large", "ZIP 超过 32 MiB。")
    try:
        with zipfile.ZipFile(BytesIO(raw)) as archive:
            files = _files(archive)
            documents = [name for name in files if name.lower().endswith(".md")]
            if len(documents) != 1:
                raise invalid("请选择只含一份试卷 Markdown 和相对路径配图的 ZIP。")
            name = documents[0]
            return _read_document(archive.read(files[name]), _Figures(archive, files, name))
    except (zipfile.BadZipFile, UnicodeError, NotImplementedError, EOFError, zlib.error) as exc:
        raise invalid("无法读取 ZIP 或 UTF-8 Markdown 文件。") from exc
