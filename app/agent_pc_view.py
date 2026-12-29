"""The Agent PC's built-in reader: shows the files no browser can (docs/AGENT-PC-ARCHITECTURE.md).

Word, Excel, PowerPoint, OpenDocument, RTF, e-mails, archives, tables and notebooks become one plain HTML page: words,
tables and pictures, no scripts, nothing from the network. Python's standard library alone, so every office has it: nothing to
install, no other program, no other computer. A file is only read, and never trusted: what it unpacks to, how deep and how long
it is, all is bounded, and a document that names outside parts or defines its own entities is not read at all.
"""

from __future__ import annotations

import base64
import csv
import email
import email.policy
import html
import io
import json
import posixpath
import re
import tarfile
import zipfile
from datetime import datetime, timedelta
from xml.etree import ElementTree

PART_MAX = 24 * 1024 * 1024        # one part of a document, unpacked
TOTAL_MAX = 64 * 1024 * 1024       # all of it that is read
PAGE_MAX = 8 * 1024 * 1024         # the page made of it
PICTURE_MAX, PICTURES_MAX = 4 * 1024 * 1024, 16 * 1024 * 1024
BLOCKS_MAX, ROWS_MAX, COLUMNS_MAX, SHEETS_MAX, SLIDES_MAX, LIST_MAX = 12000, 1000, 80, 30, 300, 3000
CELL_MAX = 4000


class ViewError(Exception):
    """The file cannot be shown; the message says why, for the person."""


STYLE = """
:root{color-scheme:light}body{margin:0;background:#f3f4f7;color:#1d2230;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:36px 44px;background:#fff;min-height:100vh;box-sizing:border-box;overflow-wrap:anywhere}
main.wide{max-width:none;padding:18px 20px}h1,h2,h3,h4{line-height:1.25;margin:1.2em 0 .4em}h1{font-size:1.7em}h2{font-size:1.35em}h3{font-size:1.15em}
p{margin:.45em 0;min-height:1em}table{border-collapse:collapse;margin:.8em 0;font-size:13.5px}td,th{border:1px solid #cfd4de;padding:4px 8px;vertical-align:top;text-align:left;white-space:pre-wrap}
th{background:#eef1f6;font-weight:600}td.n{text-align:right;font-variant-numeric:tabular-nums}tr>th:first-child{color:#5b6478}img{max-width:100%;height:auto}
section{margin:0 0 22px;padding:18px 22px;border:1px solid #d8dce5;border-radius:8px;background:#fff}section>small,.note{color:#5b6478;font-size:12.5px}.note{margin:.6em 0}
ul,ol{margin:.4em 0;padding-left:1.7em}pre{background:#f6f7fa;border:1px solid #e1e4eb;border-radius:6px;padding:10px 12px;overflow:auto;font:13px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap}
dl{display:grid;grid-template-columns:auto 1fr;gap:2px 14px;margin:0 0 14px}dt{color:#5b6478}dd{margin:0}
"""


def esc(value):
    return html.escape(str(value if value is not None else ""), quote=True)


def page(body, *, wide=False):
    text = "".join(body) if isinstance(body, list) else body
    if len(text) > PAGE_MAX:
        text = text[:PAGE_MAX].rsplit("<", 1)[0] + note(REST)
    return f'<!doctype html><html><head><meta charset="utf-8"><style>{STYLE}</style></head><body><main class="{"wide" if wide else "page"}">{text}</main></body></html>'


def note(text):
    """A sentence of the office in the page (data-say: the browser says it in the person's language)."""
    return f'<p class="note" data-say>{esc(text)}</p>'


REST = "The rest of this file is not shown here. Download it to see all of it."
EMPTY = "This part is empty."
NO_PICTURE = "A picture here cannot be shown."


# ── packed documents ──
class Pack:
    """A zip file read within bounds: what its parts say they unpack to is counted, never believed."""

    def __init__(self, path):
        try:
            self.zip = zipfile.ZipFile(path)
        except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError):
            raise ViewError("This file is damaged.")
        self.left = TOTAL_MAX
        self.names = {info.filename.lstrip("/"): info for info in self.zip.infolist()[:20000]}

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.zip.close()

    def read(self, name, limit=PART_MAX):
        info = self.names.get(name.lstrip("/"))
        if info is None:
            return None
        if info.flag_bits & 1:
            raise ViewError("This file is protected with a password. Download it to open it.")
        limit = min(limit, self.left)
        try:
            with self.zip.open(info) as handle:
                data = handle.read(limit + 1)
        except (zipfile.BadZipFile, RuntimeError, OSError, EOFError, ValueError, NotImplementedError):
            raise ViewError("This file is damaged.")
        if len(data) > limit:
            raise ViewError("This file is too large to show here. Download it to open it.")
        self.left -= len(data)
        return data

    def xml(self, name):
        data = self.read(name)
        return None if data is None else parse(data)


def parse(data):
    """An XML part. One that brings its own entities or a document type is not read (no office program writes such a file)."""
    if re.search(rb"<!\s*(DOCTYPE|ENTITY)", data[:4096], re.I) or b"<!ENTITY" in data or data[:2] in (b"\xff\xfe", b"\xfe\xff") and b"<\x00!\x00" in data[:200]:
        raise ViewError("This file could not be read. Download it to open it.")
    try:
        return ElementTree.fromstring(data)
    except (ElementTree.ParseError, ValueError, LookupError, RecursionError):
        raise ViewError("This file is damaged.")


def tag(node):
    return node.tag.rsplit("}", 1)[-1] if isinstance(node.tag, str) else ""


def attr(node, name, default=""):
    for key, value in node.attrib.items():
        if key.rsplit("}", 1)[-1] == name:
            return value
    return default


def children(node, *names):
    return [child for child in node if tag(child) in names] if node is not None else []


def first(node, *path):
    for name in path:
        node = next((child for child in node if tag(child) == name), None) if node is not None else None
    return node


def relations(pack, part):
    """{relation id: (target, outside)} of a document's part."""
    root = pack.xml(posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels"))
    out = {}
    for rel in children(root, "Relationship") if root is not None else []:
        target, outside = rel.get("Target") or "", rel.get("TargetMode") == "External"
        out[rel.get("Id")] = (target if outside else posixpath.normpath(posixpath.join(posixpath.dirname(part), target)).lstrip("/") if not target.startswith("/") else target.lstrip("/"), outside)
    return out


class Pictures:
    """The pictures inside a document, as part of the page."""

    TYPES = {b"\x89PNG": "image/png", b"\xff\xd8\xff": "image/jpeg", b"GIF8": "image/gif", b"RIFF": "image/webp", b"BM": "image/bmp"}

    def __init__(self, pack):
        self.pack, self.left = pack, PICTURES_MAX

    def show(self, name, alt=""):
        info = self.pack.names.get(str(name or "").lstrip("/"))
        if info is None:
            return ""
        if info.file_size > min(PICTURE_MAX, self.left):
            return note(NO_PICTURE)
        data = self.pack.read(name, PICTURE_MAX)
        mime = next((kind for magic, kind in self.TYPES.items() if data.startswith(magic)), None)
        if not mime:
            return note(NO_PICTURE)
        self.left -= len(data)
        return f'<img alt="{esc(alt)}" src="data:{mime};base64,{base64.b64encode(data).decode()}">'


def web_link(url, inner):
    return f'<a href="{esc(url)}" rel="noreferrer">{inner}</a>' if re.match(r"(?i)^(https?://|mailto:)", url or "") else inner


# ── Word ──
def word(path):
    with Pack(path) as pack:
        root = pack.xml("word/document.xml")
        if root is None:
            raise ViewError("There is nothing in this file to show.")
        rels, pictures, state = relations(pack, "word/document.xml"), Pictures(pack), {"blocks": 0}
        names, lists = {}, {}
        styles = pack.xml("word/styles.xml")
        for style in children(styles, "style") if styles is not None else []:
            label = first(style, "name")
            names[attr(style, "styleId")] = attr(label, "val").lower() if label is not None else ""
        numbering = pack.xml("word/numbering.xml")
        if numbering is not None:
            shapes = {attr(item, "abstractNumId"): {attr(level, "ilvl"): attr(first(level, "numFmt"), "val") if first(level, "numFmt") is not None else "" for level in children(item, "lvl")}
                      for item in children(numbering, "abstractNum")}
            for num in children(numbering, "num"):
                ref = first(num, "abstractNumId")
                lists[attr(num, "numId")] = shapes.get(attr(ref, "val") if ref is not None else "", {})

        def run(node):
            out = []
            for child in node:
                kind = tag(child)
                if kind == "t":
                    out.append(esc(child.text or ""))
                elif kind == "tab":
                    out.append("&emsp;")
                elif kind in ("br", "cr"):
                    out.append("<br>")
                elif kind == "noBreakHyphen":
                    out.append("‑")
                elif kind in ("drawing", "pict", "object", "AlternateContent"):
                    if kind == "AlternateContent":
                        child = first(child, "Choice") if first(child, "Choice") is not None else child
                    for part in child.iter():
                        if tag(part) in ("blip", "imagedata"):
                            target = rels.get(attr(part, "embed") or attr(part, "id"))
                            if target and not target[1]:
                                out.append(pictures.show(target[0]))
                        elif tag(part) == "txbxContent":
                            out.append("".join(block(x) for x in part))
            text = "".join(out)
            look = first(node, "rPr")
            if look is not None and text:
                on = {tag(item) for item in look if attr(item, "val", "1") not in ("0", "false", "none")}
                for name, mark in (("b", "strong"), ("i", "em"), ("u", "u"), ("strike", "s")):
                    if name in on:
                        text = f"<{mark}>{text}</{mark}>"
                align = first(look, "vertAlign")
                if align is not None and attr(align, "val") in ("superscript", "subscript"):
                    mark = "sup" if attr(align, "val") == "superscript" else "sub"
                    text = f"<{mark}>{text}</{mark}>"
            return text

        def inline(node, depth=0):
            out = []
            for child in node:
                kind = tag(child)
                if kind == "r":
                    out.append(run(child))
                elif kind == "hyperlink":
                    target = rels.get(attr(child, "id"), ("", False))
                    out.append(web_link(target[0] if target[1] else "", inline(child, depth + 1)))
                elif kind in ("ins", "smartTag", "sdt", "sdtContent", "fldSimple", "moveTo", "dir", "bdo") and depth < 20:
                    out.append(inline(child, depth + 1))
                elif kind in ("oMath", "oMathPara"):
                    out.append("<em>" + esc("".join(x.text or "" for x in child.iter() if tag(x) == "t")) + "</em>")
            return "".join(out)

        def block(node, depth=0):
            state["blocks"] += 1
            if state["blocks"] > BLOCKS_MAX or depth > 12:
                return ""
            kind = tag(node)
            if kind == "p":
                look, text = first(node, "pPr"), inline(node)
                style = attr(first(look, "pStyle"), "val") if first(look, "pStyle") is not None else ""
                named = names.get(style, style.lower())
                heading = re.match(r"heading ?(\d)", named)
                if named == "title":
                    return f"<h1>{text}</h1>"
                if heading and text:
                    return f"<h{min(6, int(heading.group(1)))}>{text}</h{min(6, int(heading.group(1)))}>"
                number = first(look, "numPr")
                if number is not None and text:
                    level = attr(first(number, "ilvl"), "val") if first(number, "ilvl") is not None else "0"
                    ref = attr(first(number, "numId"), "val") if first(number, "numId") is not None else ""
                    ordered = lists.get(ref, {}).get(level, "bullet") not in ("bullet", "none", "")
                    return f'<!--li{level}{"o" if ordered else "u"}-->{text}<!--/li-->'
                align = first(look, "jc")
                where = {"center": "center", "right": "right", "end": "right", "both": "justify"}.get(attr(align, "val") if align is not None else "", "")
                return f'<p style="text-align:{where}">{text}</p>' if where else f"<p>{text}</p>"
            if kind == "tbl":
                rows = []
                for row in children(node, "tr")[:ROWS_MAX]:
                    cells = []
                    for cell in children(row, "tc")[:COLUMNS_MAX]:
                        look = first(cell, "tcPr")
                        merged = first(look, "vMerge")
                        if merged is not None and attr(merged, "val") != "restart":
                            cells.append("<td></td>")
                            continue
                        span = first(look, "gridSpan")
                        wide = attr(span, "val") if span is not None and attr(span, "val").isdigit() else ""
                        cells.append(f'<td{f" colspan={chr(34)}{wide}{chr(34)}" if wide else ""}>' + listed([block(x, depth + 1) for x in cell]) + "</td>")
                    rows.append("<tr>" + "".join(cells) + "</tr>")
                return "<table>" + "".join(rows) + "</table>"
            if kind in ("sdt", "sdtContent", "ins", "customXml", "txbxContent"):
                return listed([block(x, depth + 1) for x in node])
            return ""

        body = first(root, "body")
        out = [listed([block(node) for node in body] if body is not None else [])]
        for part, title in (("word/footnotes.xml", "Footnotes"), ("word/endnotes.xml", "Endnotes"), ("word/comments.xml", "Comments")):
            extra = pack.xml(part)
            texts = ["".join(block(x) for x in item) for item in (extra if extra is not None else []) if attr(item, "type") not in ("separator", "continuationSeparator")]
            texts = [text for text in texts if re.sub(r"<[^>]+>", "", text).strip()]
            if texts:
                out.append(f"<hr><h4 data-say>{title}</h4><ol>" + "".join(f"<li>{text}</li>" for text in texts[:500]) + "</ol>")
        if state["blocks"] > BLOCKS_MAX:
            out.append(note(REST))
        return page(out)


def listed(parts):
    """Paragraphs with their list items gathered into lists."""
    out, open_lists = [], []
    for part in parts:
        match = re.match(r"<!--li(\d+)([ou])-->(.*)<!--/li-->$", part, re.S)
        if not match:
            while open_lists:
                out.append(f"</li></{open_lists.pop()}>")
            out.append(part)
            continue
        level, kind = min(8, int(match.group(1))) + 1, "ol" if match.group(2) == "o" else "ul"
        while len(open_lists) > level:
            out.append(f"</li></{open_lists.pop()}>")
        if len(open_lists) == level:
            out.append("</li>")
        while len(open_lists) < level:
            open_lists.append(kind)
            out.append(f"<{kind}>" + ('<li style="list-style:none">' if len(open_lists) < level else ""))
        out.append("<li>" + match.group(3))
    while open_lists:
        out.append(f"</li></{open_lists.pop()}>")
    return "".join(out)


# ── Excel ──
_DATE_IDS = set(range(14, 23)) | set(range(27, 37)) | set(range(45, 48)) | set(range(50, 59))


def column_number(ref):
    number = 0
    for letter in re.match(r"[A-Z]*", ref or "").group(0):
        number = number * 26 + ord(letter) - 64
    return number


def column_name(number):
    name = ""
    while number:
        number, rest = divmod(number - 1, 26)
        name = chr(65 + rest) + name
    return name


def serial_date(value, epoch_1904):
    try:
        moment = (datetime(1904, 1, 1) if epoch_1904 else datetime(1899, 12, 30)) + timedelta(days=float(value))
    except (ValueError, OverflowError):
        return value
    if 0 <= float(value) < 1:
        return moment.strftime("%H:%M:%S").removesuffix(":00")
    return moment.strftime("%Y-%m-%d") if moment.time() == datetime.min.time() else (moment + timedelta(milliseconds=500)).strftime("%Y-%m-%d %H:%M")


def nice_number(text):
    try:
        number = float(text)
    except ValueError:
        return text
    return str(int(number)) if number.is_integer() and abs(number) < 1e15 else f"{number:.10g}"


def grid(rows, *, headed=False, letters=False):
    """A table of the page: rows of cells, each (text, is a number)."""
    width = max((len(row) for row in rows), default=0)
    out = ["<table>"]
    if letters and width:
        out.append("<tr><th></th>" + "".join(f"<th>{column_name(i + 1)}</th>" for i in range(width)) + "</tr>")
    for index, row in enumerate(rows):
        mark = "th" if headed and index == 0 else "td"
        out.append("<tr>" + (f"<th>{index + 1}</th>" if letters else "")
                   + "".join(f'<{mark}{" class=n" if number and mark == "td" else ""}>{esc(str(text)[:CELL_MAX])}</{mark}>' for text, number in row)
                   + ("<td></td>" * (width - len(row)) if width - len(row) < COLUMNS_MAX else "") + "</tr>")
    out.append("</table>")
    return "".join(out)


def sheet(path):
    with Pack(path) as pack:
        book = pack.xml("xl/workbook.xml")
        if book is None:
            raise ViewError("There is nothing in this file to show.")
        rels = relations(pack, "xl/workbook.xml")
        setting = first(book, "workbookPr")
        epoch_1904 = setting is not None and attr(setting, "date1904") in ("1", "true")
        shared = []
        strings = pack.xml("xl/sharedStrings.xml")
        for item in children(strings, "si") if strings is not None else []:
            shared.append("".join(x.text or "" for x in item.iter() if tag(x) == "t"))
        dates, styles = set(), pack.xml("xl/styles.xml")
        if styles is not None:
            custom = {attr(item, "numFmtId"): attr(item, "formatCode") for item in children(first(styles, "numFmts"), "numFmt")}
            for index, look in enumerate(children(first(styles, "cellXfs"), "xf")):
                form = attr(look, "numFmtId")
                code = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", custom.get(form, "")).lower()
                if (form.isdigit() and int(form) in _DATE_IDS) or re.search(r"[ymdhs]", code):
                    dates.add(str(index))
        out, sheets = [], children(first(book, "sheets"), "sheet")
        for item in sheets[:SHEETS_MAX]:
            target = rels.get(attr(item, "id"), ("", True))
            root = None if target[1] else pack.xml(target[0])
            data = first(root, "sheetData")
            out.append(f"<h3>{esc(attr(item, 'name'))}</h3>")
            if data is None:
                out.append(note(EMPTY))
                continue
            rows, more = [], False
            for row in children(data, "row"):
                number = int(attr(row, "r")) if attr(row, "r").isdigit() else len(rows) + 1
                if number > ROWS_MAX:
                    more = True
                    break
                while len(rows) < number - 1:
                    rows.append([])
                cells = []
                for cell in children(row, "c"):
                    at = column_number(attr(cell, "r")) or len(cells) + 1
                    if at > COLUMNS_MAX:
                        more = True
                        break
                    while len(cells) < at - 1:
                        cells.append(("", False))
                    kind, value = attr(cell, "t"), first(cell, "v")
                    text = value.text or "" if value is not None else ""
                    if kind == "s":
                        text = shared[int(text)] if text.isdigit() and int(text) < len(shared) else ""
                    elif kind == "inlineStr":
                        text = "".join(x.text or "" for x in cell.iter() if tag(x) == "t")
                    elif kind == "b":
                        text = "TRUE" if text == "1" else "FALSE"
                    elif kind not in ("str", "e") and text:
                        cells.append((serial_date(text, epoch_1904), False) if attr(cell, "s") in dates else (nice_number(text), True))
                        continue
                    cells.append((text, False))
                rows.append(cells)
            out.append(grid(rows, letters=True) if any(rows) else note(EMPTY))
            if more:
                out.append(note(REST))
        if len(sheets) > SHEETS_MAX:
            out.append(note(REST))
        return page(out, wide=True)


# ── PowerPoint ──
def slides(path):
    with Pack(path) as pack:
        show = pack.xml("ppt/presentation.xml")
        if show is None:
            raise ViewError("There is nothing in this file to show.")
        rels, pictures = relations(pack, "ppt/presentation.xml"), Pictures(pack)

        def texts(node):
            out = []
            for part in children(node, "p"):
                look = first(part, "pPr")
                level = attr(look, "lvl", "0") if look is not None else "0"
                words = "".join("<br>" if tag(x) == "br" else esc(x.text or "") for x in part.iter() if tag(x) in ("t", "br"))
                out.append(f'<p style="margin-left:{min(8, int(level) if level.isdigit() else 0) * 1.4}em">{words}</p>')
            return "".join(out)

        def shapes(node, links, depth=0):
            out = []
            for item in node if depth < 12 else []:
                kind = tag(item)
                if kind == "sp":
                    spot = next((x for x in item.iter() if tag(x) == "ph"), None)
                    text = texts(first(item, "txBody"))
                    if re.sub(r"<[^>]+>", "", text).strip():
                        title = spot is not None and attr(spot, "type") in ("title", "ctrTitle")
                        out.insert(0, f"<h2>{re.sub(r'</?p[^>]*>', ' ', text).strip()}</h2>") if title else out.append(text)
                elif kind == "pic":
                    blip = next((x for x in item.iter() if tag(x) == "blip"), None)
                    target = links.get(attr(blip, "embed")) if blip is not None else None
                    if target and not target[1]:
                        out.append(pictures.show(target[0]))
                elif kind == "graphicFrame":
                    for table in (x for x in item.iter() if tag(x) == "tbl"):
                        out.append("<table>" + "".join("<tr>" + "".join(f"<td>{texts(first(cell, 'txBody'))}</td>" for cell in children(row, "tc")[:COLUMNS_MAX]) + "</tr>" for row in children(table, "tr")[:ROWS_MAX]) + "</table>")
                elif kind == "grpSp":
                    out.append(shapes(item, links, depth + 1))
            return "".join(out)

        out, items = [], children(first(show, "sldIdLst"), "sldId")
        for index, item in enumerate(items[:SLIDES_MAX]):
            ref = next((value for key, value in item.attrib.items() if key.endswith("}id")), "")
            target = rels.get(ref, ("", True))
            root = None if target[1] else pack.xml(target[0])
            if root is None:
                continue
            links = relations(pack, target[0])
            inner = shapes(first(root, "cSld", "spTree") if first(root, "cSld", "spTree") is not None else [], links)
            notes = next((value[0] for value in links.values() if "notesSlide" in value[0] and not value[1]), None)
            spoken = pack.xml(notes) if notes else None
            if spoken is not None:
                said = "".join(texts(first(x, "txBody")) for x in spoken.iter() if tag(x) == "sp" and any(tag(y) == "ph" and attr(y, "type") == "body" for y in x.iter()))
                if re.sub(r"<[^>]+>", "", said).strip():
                    inner += f'<div class="note"><strong data-say>Notes</strong>{said}</div>'
            out.append(f"<section><small>{index + 1}</small>{inner or note(EMPTY)}</section>")
        if len(items) > SLIDES_MAX:
            out.append(note(REST))
        return page(out or note(EMPTY))


# ── OpenDocument ──
def opendocument(path):
    with Pack(path) as pack:
        root = pack.xml("content.xml")
        body = first(root, "body")
        if body is None:
            raise ViewError("There is nothing in this file to show.")
        pictures, state = Pictures(pack), {"blocks": 0}

        def inline(node, depth=0):
            out = [esc(node.text or "")]
            for child in node if depth < 30 else []:
                kind = tag(child)
                if kind == "s":
                    out.append(" " * min(100, int(attr(child, "c", "1")) if attr(child, "c", "1").isdigit() else 1))
                elif kind == "tab":
                    out.append("&emsp;")
                elif kind == "line-break":
                    out.append("<br>")
                elif kind == "a":
                    out.append(web_link(attr(child, "href"), inline(child, depth + 1)))
                elif kind in ("frame", "custom-shape", "text-box"):
                    out.append(block(child, depth + 1))
                elif kind not in ("annotation", "tracked-changes"):
                    out.append(inline(child, depth + 1))
                out.append(esc(child.tail or ""))
            return "".join(out)

        def table(node):
            rows, more = [], False
            for row in (x for x in node.iter() if tag(x) == "table-row"):
                again = min(int(attr(row, "number-rows-repeated", "1") or 1), ROWS_MAX)
                cells = []
                for cell in children(row, "table-cell", "covered-table-cell"):
                    times = int(attr(cell, "number-columns-repeated", "1") or 1)
                    text = "\n".join("".join(x.itertext()) for x in children(cell, "p", "h", "list"))
                    if not text and times > 1 and cell is children(row, "table-cell", "covered-table-cell")[-1]:
                        break
                    cells.extend([(text, attr(cell, "value-type") in ("float", "currency", "percentage"))] * min(times, COLUMNS_MAX - len(cells)))
                    if len(cells) >= COLUMNS_MAX:
                        more = True
                        break
                if not any(text for text, _number in cells):
                    again = min(again, 1) if again > 50 else again
                rows.extend([cells] * min(again, ROWS_MAX - len(rows)))
                if len(rows) >= ROWS_MAX:
                    more = True
                    break
            while rows and not any(text for text, _number in rows[-1]):
                rows.pop()
            return (grid(rows) if rows else note(EMPTY)) + (note(REST) if more else "")

        def block(node, depth=0):
            state["blocks"] += 1
            if state["blocks"] > BLOCKS_MAX or depth > 40:
                return ""
            kind = tag(node)
            if kind == "h":
                level = min(6, int(attr(node, "outline-level", "1")) if attr(node, "outline-level", "1").isdigit() else 1)
                return f"<h{level}>{inline(node)}</h{level}>"
            if kind == "p":
                return f"<p>{inline(node)}</p>"
            if kind == "list":
                return "<ul>" + "".join("<li>" + "".join(block(x, depth + 1) for x in item) + "</li>" for item in children(node, "list-item", "list-header")) + "</ul>"
            if kind == "table":
                title = attr(node, "name")
                return (f"<h3>{esc(title)}</h3>" if tag(body[0]) == "spreadsheet" and title else "") + table(node)
            if kind == "image":
                return pictures.show(attr(node, "href"))
            if kind == "page":
                return f"<section><small>{esc(attr(node, 'name'))}</small>" + "".join(block(x, depth + 1) for x in node) + "</section>"
            if kind in ("text", "spreadsheet", "presentation", "drawing", "section", "frame", "text-box", "custom-shape", "g", "index-body", "table-of-content", "note"):
                return "".join(block(x, depth + 1) for x in node)
            return ""
        return page("".join(block(x) for x in body), wide=tag(body[0]) == "spreadsheet" if len(body) else False)


# ── tables, notebooks, mails, archives, RTF ──
def decoded(data):
    for encoding in ("utf-8-sig", "utf-16") if data[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8-sig",):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("cp1252", "replace")


def read_text(path, limit=PART_MAX):
    with open(path, "rb") as handle:
        data = handle.read(limit + 1)
    return decoded(data[:limit]), len(data) > limit


def table_text(path, name):
    text, cut = read_text(path, 8 * 1024 * 1024)
    sample = text[:20000]
    if name.lower().endswith((".tsv", ".tab")):
        dialect = "excel-tab"
    else:
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = "excel"
    rows, more = [], cut
    try:
        for row in csv.reader(io.StringIO(text), dialect):
            if len(rows) > ROWS_MAX:
                more = True
                break
            rows.append([(cell, bool(re.fullmatch(r"\s*-?[\d.,]+%?\s*", cell)) and any(c.isdigit() for c in cell)) for cell in row[:COLUMNS_MAX]])
    except csv.Error:
        raise ViewError("This file is damaged.")
    if not rows:
        return page(note(EMPTY), wide=True)
    return page([grid(rows, headed=True), note(REST) if more else ""], wide=True)


def notebook(path):
    text, cut = read_text(path)
    try:
        cells = json.loads(text).get("cells") if not cut else None
    except (ValueError, AttributeError, RecursionError):
        cells = None
    if not isinstance(cells, list):
        raise ViewError("This file is damaged.")
    joined = lambda value: "".join(str(x) for x in value) if isinstance(value, list) else str(value or "")
    out, left = [], PICTURES_MAX
    for index, cell in enumerate(cells[:2000]):
        if not isinstance(cell, dict):
            continue
        source = joined(cell.get("source"))
        if cell.get("cell_type") == "code":
            count = cell.get("execution_count")
            parts = [f'<small>[{esc(count) if count else " "}]</small><pre>{esc(source)}</pre>']
            for shown in (cell.get("outputs") or [])[:50]:
                data = shown.get("data") if isinstance(shown, dict) and isinstance(shown.get("data"), dict) else {}
                picture = next((kind for kind in ("image/png", "image/jpeg", "image/gif") if data.get(kind)), None)
                if picture:
                    code = re.sub(r"\s", "", joined(data[picture]))
                    if re.fullmatch(r"[A-Za-z0-9+/=]*", code) and len(code) < min(left, PICTURE_MAX * 4 // 3):
                        left -= len(code)
                        parts.append(f'<img alt="" src="data:{picture};base64,{code}">')
                elif data.get("text/plain"):
                    parts.append(f"<pre>{esc(joined(data['text/plain'])[:20000])}</pre>")
                elif isinstance(shown, dict) and shown.get("text"):
                    parts.append(f"<pre>{esc(joined(shown['text'])[:20000])}</pre>")
                elif isinstance(shown, dict) and shown.get("output_type") == "error":
                    parts.append(f"<pre>{esc(str(shown.get('ename'))[:200])}: {esc(str(shown.get('evalue'))[:4000])}</pre>")
            out.append("<section>" + "".join(parts) + "</section>")
        else:
            out.append(simple_markdown(source))
    return page(out or note(EMPTY))


def simple_markdown(text):
    """The few marks a notebook's words use; anything else stays as it was written."""
    out, code = [], None
    mark = lambda s: re.sub(r"(?<!\*)\*([^*\s][^*]*)\*", r"<em>\1</em>", re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", re.sub(r"`([^`]+)`", r"<code>\1</code>", esc(s))))
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            if code is None:
                code = []
            else:
                out.append(f"<pre>{esc(chr(10).join(code))}</pre>")
                code = None
        elif code is not None:
            code.append(line)
        elif re.match(r"#{1,6} ", line):
            level = len(line) - len(line.lstrip("#"))
            out.append(f"<h{level}>{mark(line[level + 1:])}</h{level}>")
        elif re.match(r"\s*[-*+] ", line):
            out.append(f"<!--li0u-->{mark(line.strip()[2:])}<!--/li-->")
        elif line.strip():
            out.append(f"<p>{mark(line)}</p>")
    if code:
        out.append(f"<pre>{esc(chr(10).join(code))}</pre>")
    return listed(out)


def size_words(size):
    for unit in ("bytes", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size} {unit}" if unit == "bytes" else f"{size:.1f} {unit}"
        size /= 1024


def mail(path):
    with open(path, "rb") as handle:
        data = handle.read(PART_MAX + 1)
    if len(data) > PART_MAX:
        raise ViewError("This file is too large to show here. Download it to open it.")
    try:
        message = email.message_from_bytes(data, policy=email.policy.default)
        heads = [(name, str(message.get(name) or "")[:2000]) for name in ("From", "To", "Cc", "Date", "Subject")]
        body = message.get_body(preferencelist=("plain", "html"))
        text = str(body.get_content()) if body is not None else ""
        if body is not None and body.get_content_type() == "text/html":
            text = html.unescape(re.sub(r"\n{3,}", "\n\n", re.sub(r"<[^>]+>", "", re.sub(r"(?is)<(style|script|head)\b.*?</\1>", "", re.sub(r"(?i)<(br|/p|/div|/tr|/h\d)\b[^>]*>", "\n", text)))))
        files = [(part.get_filename() or part.get_content_type(), len(part.get_payload(decode=True) or b"")) for part in list(message.iter_attachments())[:200]]
    except Exception:   # (the mail parser raises many things over a broken message)
        raise ViewError("This file is damaged.")
    out = ["<dl>" + "".join(f"<dt>{name}</dt><dd>{esc(value)}</dd>" for name, value in heads if value) + "</dl>", f"<pre>{esc(text[:2000000].strip())}</pre>"]
    if files:
        out.append("<h4 data-say>Attachments</h4><ul>" + "".join(f"<li>{esc(name)} <small class=note>{size_words(size)}</small></li>" for name, size in files) + "</ul>")
    return page(out)


def contents(rows, more):
    rows = sorted(rows, key=lambda row: row[0])
    total = sum(size for _name, size, _when, folder in rows if not folder)
    return page([f'<p class="note">{sum(1 for row in rows if not row[3])}{"+" if more else ""} · {size_words(total)}</p>',
                 "<table><tr><th data-say>Name</th><th data-say>Size</th><th data-say>Modified</th></tr>" + "".join(f"<tr><td>{esc(name)}</td><td class=n>{'' if folder else size_words(size)}</td><td>{esc(when)}</td></tr>" for name, size, when, folder in rows) + "</table>",
                 note(REST) if more else ""], wide=True)


def archive(path):
    with Pack(path) as pack:
        names = pack.names
        if "word/document.xml" in names:
            return word(path)
        if "xl/workbook.xml" in names:
            return sheet(path)
        if "ppt/presentation.xml" in names:
            return slides(path)
        rows = [(name, info.file_size, "%04d-%02d-%02d" % info.date_time[:3], info.is_dir()) for name, info in list(names.items())[:LIST_MAX]]
        return contents(rows, len(names) > LIST_MAX)


def tape(path):
    rows, read = [], 0
    try:
        with tarfile.open(path, "r|*") as tar:
            for item in tar:
                read += max(0, item.size)
                rows.append((item.name, item.size, datetime.fromtimestamp(max(0, item.mtime)).strftime("%Y-%m-%d"), item.isdir()))
                if len(rows) >= LIST_MAX or read > 2 * 1024 * 1024 * 1024:
                    return contents(rows, True)
    except (tarfile.TarError, OSError, EOFError, ValueError, OverflowError) as exc:
        if not rows:
            raise ViewError("This file is damaged.") from exc
    except Exception as exc:   # (zlib.error, lzma.LZMAError: a damaged compressed stream)
        raise ViewError("This file is damaged.") from exc
    return contents(rows, False)


def rich_text(path):
    text, _cut = read_text(path, 8 * 1024 * 1024)
    out, stack, skip, at, unicode_skip = [], [], False, 0, 1
    hidden = {"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "generator", "themedata", "colorschememapping", "latentstyles", "datastore", "listtable", "listoverridetable", "rsidtbl", "xmlnstbl"}
    pattern = re.compile(r"\\([a-z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-z])|([{}])|[\r\n]+|(.)", re.S)
    for match in pattern.finditer(text):
        name, number, code, sign, brace, char = match.groups()
        if brace == "{":
            if len(stack) > 500:
                raise ViewError("This file is damaged.")
            stack.append((skip, unicode_skip))
        elif brace == "}":
            skip, unicode_skip = stack.pop() if stack else (False, 1)
        elif sign:
            if sign == "*":
                skip = True
            elif not skip and sign in "\\{}":
                out.append(sign)
            elif not skip and sign == "~":
                out.append(" ")
        elif name:
            if name in hidden:
                skip = True
            elif skip:
                continue
            elif name in ("par", "line", "row", "sect", "page"):
                out.append("\n")
            elif name in ("tab", "cell"):
                out.append("\t")
            elif name == "uc":
                unicode_skip = int(number or 1)
            elif name == "u" and number:
                out.append(chr(int(number) % 65536))
                at = unicode_skip
            elif name in ("emdash", "endash", "bullet", "lquote", "rquote", "ldblquote", "rdblquote"):
                out.append({"emdash": "—", "endash": "–", "bullet": "•", "lquote": "‘", "rquote": "’", "ldblquote": "“", "rdblquote": "”"}[name])
        elif not skip and (code or char):
            if at:
                at -= 1
                continue
            out.append(bytes([int(code, 16)]).decode("cp1252", "replace") if code else char)
    words = "".join(out).encode("utf-16", "surrogatepass").decode("utf-16", "replace").strip()
    return page("".join(f"<p>{esc(line)}</p>" for line in words.split("\n")[:BLOCKS_MAX]) or note(EMPTY))


def wide_text(path):
    text, cut = read_text(path, 4 * 1024 * 1024)
    return page([f"<pre>{esc(text)}</pre>", note(REST) if cut else ""], wide=True)


READERS = {"word": word, "sheet": sheet, "slides": slides, "odt": opendocument, "ods": opendocument, "odp": opendocument, "rtf": rich_text, "email": mail,
           "zip": archive, "tar": tape, "notebook": notebook, "utf16": wide_text}


def render(path, language, name=""):
    """The file at path as one HTML page. Raises ViewError with the reason where that cannot be done."""
    if language == "csv":
        return table_text(path, name)
    reader = READERS.get(language)
    if reader is None:
        raise ViewError("This kind of file has no preview. Download it to open it.")
    try:
        return reader(path)
    except ViewError:
        raise
    except RecursionError as exc:
        raise ViewError("This file could not be read. Download it to open it.") from exc
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, MemoryError) as exc:
        raise ViewError("This file could not be read. Download it to open it.") from exc
