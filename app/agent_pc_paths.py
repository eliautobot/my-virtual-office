"""Paths and file kinds of the Agent PC (docs/AGENT-PC-ARCHITECTURE.md).

- which files are never opened: provider-layer/server/providers/protected-files.json, the one list the provider layer
  (pc-files.js) and this office server both go by;
- paths of another computer, as a provider writes them (POSIX, Windows, UNC), without asking this one's file system;
- what a file is: by its name where that is clear, else by its first bytes, so a text without a known ending is a text.
"""

from __future__ import annotations

import json
import ntpath
import os
import posixpath
import re

_RULES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "provider-layer", "server", "providers",
                           "protected-files.json")
with open(_RULES_FILE, encoding="utf-8") as _handle:
    _RULES = json.load(_handle)
_FOLDERS, _NAMES, _ALLOWED = (frozenset(_RULES[key]) for key in ("folders", "names", "allowed"))
_STARTS, _ENDS = tuple(_RULES["starts"]), tuple(_RULES["ends"])
_PRIVATE_KEY = re.compile(rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----")
_WINDOWS = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\)")


def protected_path(value):
    """Whether a path names a credential (the same answer as pc-files.js isProtected)."""
    parts = [part for part in str(value or "").replace("\\", "/").lower().split("/") if part]
    name = parts.pop() if parts else ""
    if any(part in _FOLDERS for part in parts):
        return True
    if name in _ALLOWED:
        return False
    return name in _NAMES or name in _FOLDERS or name.startswith(_STARTS) or name.endswith(_ENDS)


def holds_private_key(head):
    return bool(_PRIVATE_KEY.search(bytes(head[:4096])))


def is_windows(value):
    return bool(_WINDOWS.match(str(value or "")))


def is_absolute(value):
    text = str(value or "")
    return text.startswith("/") or is_windows(text) or text == "~" or text.startswith(("~/", "~\\"))


def join(folder, value):
    """A path as its own computer would read it: value, or value inside folder. No file system is asked."""
    folder, value = str(folder or "").strip(), str(value or "").strip()
    if not value or is_absolute(value) or not folder:
        path = value
    else:
        path = ntpath.join(folder, value) if is_windows(folder) else posixpath.join(folder, value)
    if is_windows(path):
        return ntpath.normpath(path)
    return posixpath.normpath(path) if path.startswith("/") else path


def basename(value):
    return re.split(r"[\\/]", str(value or "").rstrip("\\/"))[-1]


def same_or_inside(folder, value):
    """Whether value is folder or something in it, both as their own computer writes them."""
    if not folder or not is_absolute(folder) or not is_absolute(value) or is_windows(folder) != is_windows(value):
        return False
    module = ntpath if is_windows(folder) else posixpath
    a, b = (module.normcase(module.normpath(str(x))) for x in (folder, value))
    return a == b or b.startswith(a.rstrip("\\/") + module.sep)


def in_folder_here(folder, path):
    """Whether path (on this computer) lies in folder, however either is reached: the folder itself is looked for among
    its parents, so a second mount of the same folder counts too."""
    try:
        wanted = os.stat(folder)
    except OSError:
        return False
    current = os.path.realpath(path)
    while True:
        try:
            if os.path.samestat(os.stat(current), wanted):
                return True
        except OSError:
            pass
        parent = os.path.dirname(current)
        if parent == current:
            return False
        current = parent


# ── what a file is ──
# name ending -> (kind, MIME type, language). kind: html, markdown, text and code are shown as text (and can be edited);
# image, pdf, video, audio by the browser; document by the built-in reader (agent_pc_view.py), which also knows how to show
# some texts better (a table, a notebook: READ_TOO).
KINDS = {}


def _add(kind, mime, language, *endings):
    for ending in endings:
        KINDS["." + ending] = (kind, mime, language)


for _language, _endings in {
    "javascript": "js mjs cjs", "jsx": "jsx", "typescript": "ts mts cts", "tsx": "tsx", "python": "py pyi pyw", "go": "go", "rust": "rs", "java": "java",
    "kotlin": "kt kts", "swift": "swift", "scala": "scala sc", "c": "c h", "cpp": "cc cpp cxx hh hpp hxx ino", "csharp": "cs csx", "fsharp": "fs fsx",
    "ruby": "rb rake gemspec", "php": "php phtml", "perl": "pl pm", "lua": "lua", "r": "r rmd", "dart": "dart", "elixir": "ex exs", "erlang": "erl hrl",
    "haskell": "hs lhs", "clojure": "clj cljs edn", "ocaml": "ml mli", "zig": "zig", "nim": "nim", "julia": "jl", "solidity": "sol", "vue": "vue",
    "svelte": "svelte", "astro": "astro", "shell": "sh bash zsh fish ksh", "powershell": "ps1 psm1 psd1", "batch": "bat cmd", "sql": "sql",
    "css": "css", "scss": "scss sass less styl", "json": "json jsonc json5 geojson webmanifest map", "yaml": "yaml yml", "toml": "toml lock",
    "xml": "xml xsd xsl xslt rss atom plist resx csproj props targets", "ini": "ini cfg conf cnf properties editorconfig service timer desktop", "diff": "diff patch",
    "graphql": "graphql gql", "proto": "proto", "hcl": "tf tfvars hcl", "cmake": "cmake", "make": "mk mak", "gradle": "gradle groovy", "latex": "tex bib sty cls",
    "glsl": "glsl vert frag wgsl hlsl", "assembly": "asm s", "vb": "vb vbs bas", "objc": "m mm", "gcode": "gcode nc",
}.items():
    _add("code", "text/plain; charset=utf-8", _language, *_endings.split())
_add("html", "text/html; charset=utf-8", "html", "html", "htm", "xhtml")
_add("markdown", "text/markdown; charset=utf-8", "markdown", "md", "markdown", "mdx", "mdown")
_add("text", "text/plain; charset=utf-8", "text", "txt", "text", "log", "out", "err", "rst", "adoc", "org", "srt", "vtt", "ics", "vcf", "nfo", "me")
_add("text", "text/csv; charset=utf-8", "csv", "csv", "tsv", "tab")
_add("code", "application/x-ndjson; charset=utf-8", "json", "jsonl", "ndjson")
_add("code", "application/json; charset=utf-8", "notebook", "ipynb")
_add("image", "image/svg+xml", "svg", "svg")
for _ending, _mime in {"png": "image/png", "apng": "image/apng", "jpg": "image/jpeg", "jpeg": "image/jpeg", "jfif": "image/jpeg", "gif": "image/gif",
                       "webp": "image/webp", "avif": "image/avif", "bmp": "image/bmp", "ico": "image/x-icon"}.items():
    _add("image", _mime, "image", _ending)
_add("pdf", "application/pdf", "pdf", "pdf")
for _ending, _mime in {"mp4": "video/mp4", "m4v": "video/x-m4v", "webm": "video/webm", "mov": "video/quicktime", "ogv": "video/ogg"}.items():
    _add("video", _mime, "video", _ending)
for _ending, _mime in {"mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "m4a": "audio/mp4", "aac": "audio/aac",
                       "flac": "audio/flac", "weba": "audio/webm"}.items():
    _add("audio", _mime, "audio", _ending)
_OFFICE = "application/vnd.openxmlformats-officedocument."
_add("document", _OFFICE + "wordprocessingml.document", "word", "docx", "docm", "dotx")
_add("document", _OFFICE + "spreadsheetml.sheet", "sheet", "xlsx", "xlsm", "xltx")
_add("document", _OFFICE + "presentationml.presentation", "slides", "pptx", "pptm", "ppsx", "potx")
_add("document", "application/vnd.oasis.opendocument.text", "odt", "odt", "ott")
_add("document", "application/vnd.oasis.opendocument.spreadsheet", "ods", "ods", "ots")
_add("document", "application/vnd.oasis.opendocument.presentation", "odp", "odp", "otp")
_add("document", "application/rtf", "rtf", "rtf")
_add("document", "message/rfc822", "email", "eml")
_add("document", "application/zip", "zip", "zip", "jar", "war", "apk", "ipa", "whl", "xpi", "epub", "cbz", "vsix", "nupkg", "skill")
_add("document", "application/x-tar", "tar", "tar", "tgz", "tbz2", "txz")
NAMED = {"dockerfile": "dockerfile", "containerfile": "dockerfile", "makefile": "make", "gnumakefile": "make", "rakefile": "ruby", "gemfile": "ruby", "procfile": "text",
         "jenkinsfile": "gradle", "vagrantfile": "ruby", "license": "text", "readme": "text", "changelog": "text", "authors": "text", "notice": "text",
         ".gitignore": "text", ".gitattributes": "text", ".dockerignore": "text", ".editorconfig": "ini", ".bashrc": "shell", ".profile": "shell", ".zshrc": "shell"}
READ_TOO = frozenset({"csv", "notebook"})     # texts the built-in reader shows better than as they are
TEXTS = frozenset({"html", "markdown", "text", "code"})
BINARY = ("file", "application/octet-stream", "")


def by_name(name):
    """(kind, MIME type, language) by a file's name alone, or None where only its bytes can tell."""
    lowered = str(name or "").lower()
    if re.search(r"\.tar\.(gz|bz2|xz|zst)$", lowered):
        return ("document", "application/x-tar", "tar")
    known = KINDS.get(os.path.splitext(lowered)[1] or "")
    if known:
        return known
    if lowered in NAMED:
        return ("text" if NAMED[lowered] == "text" else "code", "text/plain; charset=utf-8", NAMED[lowered])
    return None


_MAGIC = (
    (b"\x89PNG\r\n\x1a\n", ("image", "image/png", "image")), (b"\xff\xd8\xff", ("image", "image/jpeg", "image")),
    (b"GIF87a", ("image", "image/gif", "image")), (b"GIF89a", ("image", "image/gif", "image")), (b"%PDF-", ("pdf", "application/pdf", "pdf")),
    (b"ID3", ("audio", "audio/mpeg", "audio")), (b"fLaC", ("audio", "audio/flac", "audio")), (b"OggS", ("audio", "audio/ogg", "audio")),
    (b"\x1aE\xdf\xa3", ("video", "video/webm", "video")), (b"{\\rtf", ("document", "application/rtf", "rtf")),
    (b"PK\x03\x04", ("document", "application/zip", "zip")), (b"PK\x05\x06", ("document", "application/zip", "zip")),
)


def is_text(head, whole=False):
    """Whether bytes begin like UTF-8 text (whole: they are all of it; else a character cut off at the end is fine)."""
    if b"\x00" in head:
        return False
    try:
        head.decode("utf-8")
    except UnicodeDecodeError as exc:
        if whole or exc.start < len(head) - 3 or exc.reason not in ("unexpected end of data",):
            return False
    controls = sum(1 for byte in head if byte < 32 and byte not in (9, 10, 12, 13, 27))
    return controls * 50 <= len(head)


def identify(name, head, size=None):
    """(kind, MIME type, language) of a file, by its name and its first bytes. A name that promises a text over bytes that
    are none is not believed."""
    head = bytes(head or b"")
    whole = size is not None and size <= len(head)
    known = by_name(name)
    if known and known[0] not in TEXTS:
        # (an empty or foreign file under such a name: what its bytes say, a text where they are one)
        if known[0] == "document" and known[2] not in ("email", "tar") and head and not head.startswith((b"PK", b"{\\rtf")):
            return ("text", "text/plain; charset=utf-8", "text") if is_text(head, whole) else BINARY
        return known
    if head and not is_text(head, whole):
        for magic, kind in _MAGIC:
            if head.startswith(magic):
                return kind
        if head[:4] == b"RIFF" and head[8:12] in (b"WEBP", b"WAVE"):
            return ("image", "image/webp", "image") if head[8:12] == b"WEBP" else ("audio", "audio/wav", "audio")
        if head[4:8] == b"ftyp":
            brand = head[8:12]
            return ("image", "image/avif", "image") if brand in (b"avif", b"avis") else ("audio", "audio/mp4", "audio") if brand == b"M4A " else ("video", "video/mp4", "video") if brand[:3] in (b"iso", b"mp4", b"avc", b"M4V") else BINARY
        if head[:2] in (b"\xff\xfe", b"\xfe\xff"):
            return ("document", "text/plain; charset=utf-16", "utf16")
        return BINARY
    return known or (("code", "text/plain; charset=utf-8", "shell") if head.startswith(b"#!") else ("text", "text/plain; charset=utf-8", "text"))
