"""Which files a step of the office's own providers works on, for the Agent PC (docs/AGENT-PC-ARCHITECTURE.md).

The provider layer's adapters say it themselves (provider-layer/server/providers/step-files.js, which knows many more
tools); this is the same rule for the agents the office server runs without the layer: the arguments that name a file, and
the files a patch names. What a step says in words is never searched for file names.
"""

from __future__ import annotations

import re
import urllib.parse

import agent_pc_paths as paths

FILE_KEYS = ("file_path", "filePath", "path", "notebook_path", "notebookPath", "file", "filename", "TargetFile", "AbsolutePath", "target_file", "output_path",
             "outputPath", "output_file", "outputFile", "save_path", "savePath", "artifact_path", "artifactPath", "target_path", "targetPath")
WRITE_KEYS = frozenset({"output_path", "outputPath", "output_file", "outputFile", "save_path", "savePath", "artifact_path", "artifactPath"})
CWD_KEYS = ("cwd", "workdir", "work_dir", "working_directory", "workingDirectory")
URL_KEYS = ("url", "uri", "href", "target_url", "targetUrl")
_READS = frozenset({"read", "view", "open", "cat", "image", "pdf", "load"})
_WRITES = frozenset({"write", "edit", "multiedit", "notebookedit", "patch", "create", "replace", "save", "export", "insert", "append", "generate", "render"})
_NEITHER = frozenset({"grep", "glob", "search", "find", "list", "ls", "tree", "dir", "mkdir", "folder", "directory"})
_PATCHED = re.compile(r"^\*\*\* (Add|Update|Delete) File: *(.+)$", re.M)


def words(name):
    return [word for word in re.split(r"[^a-z0-9]+", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(name or "")).lower()) if word]


def clean(value):
    """A path as a tool wrote it; '' for an address, a pattern, a folder or a whole text."""
    path = value.strip() if isinstance(value, str) else ""
    if not path or len(path) > 4096 or re.search(r"[\0\r\n]", path):
        return ""
    if path.lower().startswith("file://"):
        path = urllib.parse.unquote(urllib.parse.urlsplit(path).path)
        path = path[1:] if re.match(r"^/[A-Za-z]:/", path) else path
    if re.match(r"^[A-Za-z][A-Za-z0-9+.-]+:", path) or path.endswith(("/", "\\")) or path in (".", "..", "~", "-"):
        return ""
    return "" if re.search(r"[*?]|\$\{?\w", path) and not paths.is_absolute(path) else path


def step_files(name, arguments, cwd=""):
    """[{"path", "op": read | write | delete, "cwd", "guess"?}] of one step, from its whole arguments."""
    args = arguments if isinstance(arguments, dict) else {}
    folder = next((args[key].strip() for key in CWD_KEYS if isinstance(args.get(key), str) and args[key].strip()), str(cwd or ""))
    found = {}

    def add(path, op, guess=False):
        path = clean(path)
        if path and len(found) < 20:
            found.setdefault(path, {"path": path, "op": op, "cwd": folder, **({"guess": True} if guess else {})})
    for key in ("patch", "patchText", "patch_text", "input", "diff", "value"):
        for kind, path in _PATCHED.findall(args[key]) if isinstance(args.get(key), str) else ():
            add(path, "delete" if kind == "Delete" else "write")
    said = set(words(name))
    if not found and not said & _NEITHER:
        op = "write" if said & _WRITES else "read"
        sure = bool(said & (_READS | _WRITES))
        for key in FILE_KEYS:
            if isinstance(args.get(key), str):
                add(args[key], "write" if key in WRITE_KEYS else op, guess=not sure)
    return list(found.values())


def step_url(name, arguments):
    """The web address a step opens, or ''. (A browser's own steps are its screen's, not an address in the list.)"""
    args = arguments if isinstance(arguments, dict) else {}
    for key in URL_KEYS:
        value = args.get(key)
        if isinstance(value, str) and re.match(r"(?i)^https?://[^\s/]+", value.strip()):
            return value.strip()[:8192]
    return ""


def is_browser(name):
    return bool(set(words(name)) & {"browser", "playwright", "puppeteer"})
