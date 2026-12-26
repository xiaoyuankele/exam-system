"""Conservative draft splitting. Keep exam attribution distinct from handout numbering."""

import re
import unicodedata


LABELS = "ABCD"
_MARK = re.compile(r"(?<![a-zA-Z])([A-DＡ-Ｄ])\s*(?:[.．。:：)）]|、(?!\s*[A-DＡ-Ｄ])|(?=\s+[\d０-９]))\s*")
_EXAMPLE = re.compile(r"^[【\[]?(?:经典|课堂|随堂|典型)?(?:例题?|练习题?|真题)(?=[\s第\d】\].．、:：]|$)"
                      r"\s*[第:：]?\s*\d*[】\].．、:：]?\s*")
_INDEX = re.compile(r"^\s*(?:第\s*(\d{1,3})\s*题[.．、:：]?|(\d{1,3})[.．、](?!\d))\s*")
_ANSWER = re.compile(r"(?:【|\[)?(?:正确答案|参考答案|答案|解析|详解|解答)(?:】|\]|\s*[:：]|为[：:]?)")
_FIGURE = re.compile(r"图[形表中示]|[上如下附]图|[上如下附]表|表[格中]|<table|!\[|\[图|\\(?:d?frac|sqrt|begin)|\d\s*[/／]\s*\d|遮挡")
_NUMBER = re.compile(r"(?:第\s*([0-9]{1,4})\s*题|(?:原题号|题号)\s*[:：]?\s*([0-9]{1,4})(?!\d))")
_BRACKET = re.compile(r"[【（(\[]([^】）)\]\n]{1,70})[】）)\]]")
_REGION = (r"北京|天津|上海|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|"
           r"四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆|香港|澳门|深圳|广州")
_EXAM = re.compile(
    rf"(?<!\d)(?:(?:19|20)?\d{{2}}\s*年?\s*[·.\-]?\s*(?:{_REGION}|国考|联考|省考|国家公务员)|国考|省考|联考)"
    r"(?:省|市|选调生?|公务员|考试|国考|省考|联考|事业单位|[·\-]|地市级?|副省级?|行政执法|行测|[甲乙丙ABC]卷)*"
    r"(?=\s|$|第\s*\d|题号|[【】（）()\[\]，,。：:、])")
_AD = re.compile(r"[【\[][^】\]\n]*(?:扫码|关注|粉丝|进群|领取|免费领)[^】\]\n]*[】\]]")
_NOLABEL = "没有可靠的原卷题号，请勿把讲义序号当作考试题号。"
_NEEDS_FIGURE = "涉及图表、公式或遮挡，请对照讲义原页核对。"


# Limit compatibility mappings to radicals and fullwidth ASCII. In particular,
# folding the whole page with NFKC would turn exponents into ordinary digits.
_RADICALS = {i: unicodedata.normalize("NFKC", chr(i)) for i in range(0x2f00, 0x2fd6)}
_RADICALS.update(str.maketrans("⺠⺰⻅⻆⻈⻉⻋⻐⻓⻔⻘⻙⻚⻛⻜⻠⻢⻥⻦⻧⻨⻩⻬⻮⻰⻳", "民纟见角讠贝车钅长门青韦页风飞饣马鱼鸟卤麦黄齐齿龙龟"))
_WIDTH = {i: i - 0xfee0 for i in range(0xff01, 0xff5f)}


def display_text(text):
    return unicodedata.normalize("NFC", text).translate(_RADICALS)


def normalized(text):
    return "".join(display_text(text).translate(_WIDTH).split())


def _attribution(line):
    """Return the printed exam label, its explicit number, and the remaining stem."""
    match = _EXAM.search(line)
    if not match:
        return "", "", line
    bracket = next((b for b in _BRACKET.finditer(line) if b.start() <= match.start() < b.end()), None)
    tail = line[match.end():].lstrip()
    number = _NUMBER.match(tail)
    if bracket:
        after = line[bracket.end():].lstrip()
        adjacent = _NUMBER.match(after)
        number = number or adjacent
        rest = line[:bracket.start()] + (after[adjacent.end():] if adjacent else after)
    else:
        if match.start() and not re.search(r"[-—·:：#]\s*$", line[:match.start()]):
            return "", "", line
        if tail and not number:
            return "", "", line
        rest = tail[number.end():] if number else ""
    return match[0].strip("·- "), (number[1] or number[2]) if number else "", rest.lstrip(" ：:、.")


def complete(item):
    """Preserve empty labels and required warnings even when a model omitted them."""
    options = {o["id"]: o["text"].strip() for o in item["options"]}
    item["options"] = [{"id": key, "text": options.get(key, "")} for key in LABELS]
    missing = [key for key in LABELS if not options.get(key)]
    if missing:
        item["warnings"].append("缺少选项 " + "、".join(missing) + "，请按标号补录。")
    if not item["source_number"]:
        item["warnings"].append(_NOLABEL)
    if item["needs_figure"] or _FIGURE.search(item["evidence"]):
        item["needs_figure"] = True
        item["warnings"].append(_NEEDS_FIGURE)
    item["warnings"] = list(dict.fromkeys(item["warnings"]))
    return item


def parse(text, figure=False):
    text = display_text(text)
    questions = []
    lines, options, warnings, evidence = [], {}, [], []
    figure = figure or bool(_FIGURE.search(text))
    text = re.sub(r"<table\b[^>]*>.*?</table>", "\n", text, flags=re.S | re.I)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    header, label, number, example = "", "", "", False
    consecutive = None

    def finish():
        nonlocal example, label, number, header, consecutive
        stem = "\n".join(lines).strip()
        prompt = re.search(r"[？?]|多少|哪[一项个]|[（(]\s*[)）]", stem)
        consecutive = None
        if stem and (len(options) >= 2 or (example and (options or prompt or figure))):
            if (label or header) and number and not example:
                consecutive = (label or header, int(number) + 1)
            questions.append(complete({
                "stem": stem, "source_label": label or header, "source_number": number,
                "options": [{"id": key, "text": value} for key, value in options.items()],
                "evidence": "\n".join(filter(None, [header if not label else "", *evidence])),
                "needs_figure": figure or len(options) < 4, "warnings": warnings.copy(),
            }))
        lines.clear()
        options.clear()
        warnings.clear()
        evidence.clear()
        example, header, label, number = False, "", "", ""

    for raw in text.splitlines():
        raw = _AD.sub("", raw.strip().replace("**", "")).strip()
        if not raw:
            continue
        heading = raw.startswith("#")
        line = raw.lstrip("#").strip()
        if ((heading or re.fullmatch(r"(?:限时|专项|随堂|课堂)?(?:训练|练习|小结)[：:]?", line))
                and not _MARK.search(line) and not _INDEX.match(line) and not re.search(r"[?？]", line)):
            if lines or options:
                finish()
            consecutive = None
            printed, num, _ = _attribution(line)
            if printed:
                header, number = printed, num
            elif not line.endswith(("图", "表")):
                header, number = "", ""
            example = bool(_EXAMPLE.match(line))
            continue
        if re.fullmatch(r"(?:19|20)\d{2}年?.{0,60}(?:表|图|统计图表)", line):
            figure = True
            continue
        line = re.sub(r"\\(?:mathrm|text|mathbf)\{([A-D])\}", r"\1", line)
        boundary = _ANSWER.search(line)
        if boundary:
            line = line[:boundary.start()].strip()
        if not line:
            if options:
                finish()
            continue
        marks = list(_MARK.finditer(line))
        if not marks and re.fullmatch("[A-DＡ-Ｄ]", line):
            marks = [re.fullmatch("([A-DＡ-Ｄ])", line)]
        prefix = line[:marks[0].start()].strip() if marks else line
        if options and not marks and not options[next(reversed(options))] and not _EXAMPLE.match(prefix):
            options[next(reversed(options))] = line
            evidence.append(line)
            continue
        if options and (prefix or normalized(marks[0][1]) == "A"):
            finish()
        if prefix:
            if _EXAMPLE.match(prefix):
                if lines:
                    finish()
                header, number, consecutive = "", "", None
                example = True
                prefix = _EXAMPLE.sub("", prefix, count=1)
            printed, num, prefix = _attribution(prefix)
            if printed:
                if not prefix:
                    header, number = printed, num
                    continue
                label, number = printed, num
            index = _INDEX.match(prefix)
            if index and not lines:
                if not (label or header) and consecutive and int(index[1] or index[2]) == consecutive[1]:
                    header = consecutive[0]
                if (label or header) and not example:
                    number = number or index[1] or index[2]
                prefix = prefix[index.end():]
            consecutive = None
            if prefix:
                lines.append(prefix)
        evidence.append(line)
        for i, marker in enumerate(marks):
            key = normalized(marker[1])
            end = marks[i+1].start() if i+1 < len(marks) else len(line)
            if key in options:
                warnings.append("选项标号重复，请对照原页。")
            else:
                options[key] = line[marker.end():end].strip()
        if boundary:
            finish()
    finish()
    return questions


def _supported(item, excerpt):
    """Every transcribed field must refer to the same local question, not just this page."""
    if normalized(item["stem"]) != normalized(excerpt["stem"]):
        return False
    if normalized(item["evidence"]) not in normalized(excerpt["evidence"]):
        return False
    for field in ("source_label", "source_number"):
        if item[field] and excerpt[field] and normalized(item[field]) != normalized(excerpt[field]):
            return False
    known = {o["id"]: normalized(o["text"]) for o in excerpt["options"]}
    claimed = {o["id"]: normalized(o["text"]) for o in item["options"]}
    for key, value in known.items():
        if value and claimed.get(key) != value:
            return False
    return True


def checked_candidates(content, text, local, secret):
    """Reject a disputed batch rather than silently replacing a verified segment."""
    import json
    from .material_questions_api import Candidate

    if not isinstance(content, str) or len(content) > 100000:
        raise ValueError("invalid model message")
    obj = json.loads(content)
    if (not isinstance(obj, dict) or set(obj) != {"candidates"}
            or not isinstance(obj["candidates"], list) or len(obj["candidates"]) > 25
            or (local and len(local) != len(obj["candidates"]))):
        raise ValueError("invalid model schema or coverage")
    result, seen = {}, set()
    page = normalized(text)
    for raw in obj["candidates"]:
        item = Candidate.model_validate(raw).model_dump()
        fields = [item["stem"], item["source_label"], item["source_number"], item["evidence"],
                  *item["warnings"], *(o["text"] for o in item["options"])]
        if any((secret and secret in field) or _ANSWER.search(field) or re.search(
                r"(?i)authorization|bearer\s|sk-[a-z0-9_-]{6,}|DASHSCOPE_API_KEY|https?://|<script|\x00", field)
               for field in fields):
            raise ValueError("unexpected sensitive output")
        stem, evidence = normalized(item["stem"]), normalized(item["evidence"])
        if not stem or not evidence or len(stem) > 10000 or len(evidence) > 16000:
            raise ValueError("missing evidence")
        item["warnings"] = ["模型标记了不确定内容，请对照原页。"] if item["warnings"] else []
        label = number = ""
        if local:
            matches = [i for i, segment in enumerate(local) if _supported(item, segment)]
            if len(matches) != 1 or matches[0] in result:
                raise ValueError("ambiguous or repeated question")
            index = matches[0]
            original = local[index]
            label, number = original["source_label"], original["source_number"]
            item["needs_figure"] |= original["needs_figure"]
            if any(not o["text"] for o in original["options"]):
                item["warnings"].append("部分选项仅有图像转录，请逐项核对。")
        else:
            index = len(result)
            if (len(re.findall(r"[a-zA-Z0-9\u3400-\u9fff]", stem)) < 2
                    or stem not in evidence or (page and evidence not in page) or evidence in seen):
                raise ValueError("unverified or duplicated excerpt")
            seen.add(evidence)
            if not page:
                item["warnings"].append("仅有图像转录，文字须逐项核对。")
            if any(normalized(o["text"]) not in evidence for o in item["options"]):
                raise ValueError("unsupported option")
        if (item["source_label"] and normalized(item["source_label"]) != normalized(label)
                or item["source_number"] and item["source_number"] != number):
            item["warnings"].append("模型提供的题源信息未通过原文核对，仅保留可核实的出处。")
        item.update(source_label=label, source_number=number)
        result[index] = complete(item)
    return [result[i] for i in sorted(result)]
