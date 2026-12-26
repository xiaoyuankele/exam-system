"""Parse local exports into preorder rows. No resolvers, file references or link fetches."""

import re
from collections import Counter, defaultdict
from html.parser import HTMLParser
from io import StringIO
from pathlib import Path
from xml.etree import ElementTree as ET

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from markdown_it import MarkdownIt

from .exam_store import StoreError


MAX_DEPTH = 64
MAX_NODES = 5000
# HTMLParser accepts "<B 且 C>" as a start tag with two attributes. Only
# allow known formatting tags and attributes with explicit values through.
_NOT_TAG = re.compile(
    r"<(?!/?(?:richcontent|html|head|body|title|div|p|span|li|ol|ul|h[1-6]|b|strong|i|em|u|s|del|sub|sup|"
    r"blockquote|pre|code|font|a|br|hr|img|table|tbody|tr|td|th|style|script|iframe|object|svg|meta|link|"
    r"note|_note)(?:\s*/?>|\s+[a-z_:][\w:.-]*\s*=))", re.I
)


def _invalid():
    return StoreError(422, "invalid_outline", "请检查标题与层级，使用 UTF-8 编码的 FreeMind（.mm）、OPML 或 Markdown 文件。")


def _large():
    return StoreError(413, "outline_too_large", "大纲最多 5000 个节点、64 层，请拆分过长内容。")


class _Plain(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0
        self.inline = defaultdict(list)

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head", "object", "iframe", "svg"):
            self.hidden += 1
        if tag in ("br", "p", "div", "li", "tr"):
            self.parts.append("\n")
        if not self.hidden and tag in ("b", "i", "u", "s", "a", "em", "strong", "sub", "sup"):
            # Keep a possible inequality such as A<B>C until a matching end
            # tag proves it is formatting. A later <b>...</b> pairs first.
            self.inline[tag].append(len(self.parts))
            self.parts.append(self.get_starttag_text())

    def handle_endtag(self, tag):
        if not self.hidden and self.inline.get(tag):
            self.parts[self.inline[tag].pop()] = ""
        if tag in ("script", "style", "head", "object", "iframe", "svg"):
            self.hidden = max(0, self.hidden - 1)
        if tag in ("p", "div", "li", "tr"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def _plain(value):
    parser = _Plain()
    parser.feed(_NOT_TAG.sub("&lt;", value))
    parser.close()
    return "\n".join(s.strip() for s in "".join(parser.parts).splitlines() if s.strip())


class _Tree:
    def __init__(self):
        self.rows = []
        self.counts = Counter()
        self.length = 0

    def add(self, parent, title, note="", external=None):
        title = " ".join(title.split())
        if not title:
            raise _invalid()
        depth = 0 if parent is None else self.rows[parent]["depth"] + 1
        path = title if parent is None else self.rows[parent]["path"] + " / " + title
        self.length += len(path) + len(note)
        if depth >= MAX_DEPTH or len(self.rows) >= MAX_NODES or self.length > 5000000:
            raise _large()
        self.counts[parent] += 1
        self.rows.append({"parent": parent, "title": title, "note": note, "external": external or None,
                          "position": self.counts[parent], "path": path, "depth": depth})
        return len(self.rows) - 1


def _xml(tree, source, freemind):
    events = ElementTree.iterparse(StringIO(source), events=("start", "end"), forbid_dtd=True,
                                   forbid_entities=True, forbid_external=True)
    depth = elements = 0
    for event, node in events:
        if event == "start":
            depth += 1
            elements += 1
            if depth > MAX_DEPTH + 20 or elements > 50000:
                raise _large()
            node.tag = node.tag.rsplit("}", 1)[-1].lower()
        else:
            depth -= 1
    root = events.root
    if root.tag != ("map" if freemind else "opml"):
        raise _invalid()
    container = root if freemind else root.find("body")
    if container is None:
        raise _invalid()

    def visit(element, parent):
        for child in element.findall("node" if freemind else "outline"):
            attrs = {k.lower(): v for k, v in child.attrib.items()}
            title = _plain(attrs.get("text") or attrs.get("title", ""))
            note = _plain(attrs.get("_note") or attrs.get("note", ""))
            for part in child:
                if part.tag in ("richcontent", "note", "_note"):
                    # Some exporters wrap XHTML in CDATA instead of child elements.
                    text = _plain(ET.tostring(part, encoding="unicode") if len(part) else part.text or "")
                    if part.get("TYPE", "").upper() == "NODE":
                        title = text or title
                    else:
                        note = text or note
            external = (attrs.get("id") or attrs.get("_id") or attrs.get("{http://www.w3.org/xml/1998/namespace}id", "")).strip()
            visit(child, tree.add(parent, title, note, external))

    visit(container, None)
    return "" if freemind else _plain(root.findtext("head/title", ""))


def _markdown(tree, source):
    # Explicitly bound nesting before MarkdownIt can degrade nested list items to text.
    if any(len(line.expandtabs(4)) - len(line.expandtabs(4).lstrip()) >= 4 * MAX_DEPTH
           for line in source.splitlines()):
        raise _large()
    parser = MarkdownIt("commonmark", {"maxNesting": 2 * MAX_DEPTH + 8})
    headings, lists = [], []
    heading = None
    for token in parser.parse(source):
        if token.type == "heading_open":
            heading = int(token.tag[1:])
        elif token.type == "list_item_open":
            lists.append(None)
        elif token.type == "list_item_close":
            lists.pop()
        elif token.type in ("inline", "html_block", "code_block", "fence"):
            text = _plain(parser.renderer.renderInline(token.children, parser.options, {})) if token.children else _plain(token.content)
            if not text:
                continue
            if heading and not lists:
                while headings and headings[-1][0] >= heading:
                    headings.pop()
                headings.append((heading, tree.add(headings[-1][1] if headings else None, text)))
            elif lists and lists[-1] is None:
                parent = lists[-2] if len(lists) > 1 else headings[-1][1] if headings else None
                title, _, note = text.partition("\n")
                lists[-1] = tree.add(parent, title, note)
            elif lists or headings:
                row = tree.rows[lists[-1] if lists else headings[-1][1]]
                row["note"] = (row["note"] + "\n" + text).strip()
            else:
                tree.add(None, text)
            heading = None
    return ""


def parse(filename, raw):
    if re.search(r"[\\/:\x00-\x1f]", filename):
        raise _invalid()
    suffix = Path(filename).suffix.lower()
    try:
        source = raw.decode("utf-8-sig")
        if "\x00" in source:
            raise _invalid()
        tree = _Tree()
        if suffix in (".mm", ".opml"):
            title = _xml(tree, source, suffix == ".mm")
        elif suffix in (".md", ".markdown"):
            title = _markdown(tree, source)
        else:
            raise _invalid()
    except (DefusedXmlException, ET.ParseError, AssertionError, ValueError, UnicodeError, RecursionError) as exc:
        raise _invalid() from exc
    if not tree.rows:
        raise _invalid()
    fallback = tree.rows[0]["title"] if tree.counts[None] == 1 else ""
    return title or fallback, tree.rows
