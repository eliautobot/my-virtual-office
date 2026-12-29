"""The files of the computer an agent works on, for the Agent PC (docs/AGENT-PC-ARCHITECTURE.md).

Every provider opens, lists and saves them its own way, behind one call of the provider layer (provider-layer/server/
providers/pc-files.js). This is the office server's side of it: which provider an agent's files are asked from, where the
office may see the same file itself (told along, used only once the provider shows it is the same one), and an agent whose
program the office runs itself, right here: its files are this computer's.
"""

from __future__ import annotations

import errno
import os
import stat
import threading
import time

import agent_pc_paths as paths

CAN_SEC = 15
STATUS = {"not_found": 404, "forbidden": 403, "protected": 403, "read_only": 403, "outside": 403, "conflict": 409, "changed": 409, "busy": 409,
          "too_large": 413, "unsupported": 415, "is_folder": 400, "bad_request": 400, "timeout": 504, "no_files": 404}


class FilesError(Exception):
    """A file call that did not work: a code for the program, a sentence for the person."""

    def __init__(self, code, message, status=None):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status or STATUS.get(code, 503)


class AgentFiles:
    """layer: () -> the running provider layer or None; layer_id: office agent id -> the layer's; places: path -> where
    this computer may see it; private: folders of the office's own that are never opened; runs_here: agent id -> whether
    the office runs that agent's program itself."""

    def __init__(self, *, layer, layer_id, places=lambda path: [path], private=(), runs_here=lambda agent_id: False):
        self.layer, self.layer_id, self.places = layer, layer_id, places
        self.private, self.runs_here = tuple(private), runs_here
        self._can, self._lock = {}, threading.Lock()

    # ── which way an agent's files go ──
    def can(self, agent_id):
        """{open, save, list, touched, label, kind} for an agent whose provider shares its files; None for any other."""
        now = time.monotonic()
        with self._lock:
            known = self._can.get(agent_id)
        if known and now - known[0] < CAN_SEC:
            return known[1]
        try:
            answer = self._ask(agent_id, {"op": "can"}, 8)
            result = answer.get("can") or None
        except FilesError as exc:
            # (the layer is starting, or gone for a moment: what was known stays true until it says otherwise)
            result = None if exc.code == "no_files" else (known[1] if known else None)
        with self._lock:
            self._can[agent_id] = (now, result)
        return result

    def forget(self):
        with self._lock:
            self._can.clear()

    def _ask(self, agent_id, body, timeout):
        layer, ref = self.layer(), None
        if layer is not None and layer.ready():
            ref = self.layer_id(agent_id)
        if ref is None:
            raise FilesError("no_files", "This provider does not share files with the office.")
        try:
            _status, answer = layer.call(layer.internal_principal(), "POST", "/api/pl/internal/agent-files",
                                         {"agent": ref, "by": "office", **body}, timeout)
        except TimeoutError:
            raise FilesError("timeout", "The agent's provider cannot be reached right now.") from None
        except OSError:
            raise FilesError("unavailable", "The agent's provider cannot be reached right now.") from None
        if not isinstance(answer, dict) or answer.get("ok") is not True:
            error = answer.get("error") if isinstance(answer, dict) and isinstance(answer.get("error"), dict) else {}
            raise FilesError(str(error.get("code") or "unavailable"), str(error.get("message") or "The agent's provider cannot be reached right now."))
        return answer

    def call(self, agent_id, op, path="", *, session="", timeout=None, **params):
        """One file call: stat, open, list, save or touched. An opened file comes back with "file", the office's own copy."""
        if self.runs_here(agent_id):
            return self._here(op, path, params)
        body = {"op": op, "session": str(session or ""), "params": {"path": str(path or ""), **params}}
        if op in ("open", "stat", "save"):
            body["params"].update({"here": [place for place in self.places(str(path or "")) if self._open_to_office(place)],
                                   "deny": list(self.private)})
        elif op == "list":
            body["params"]["deny"] = list(self.private)
        answer = self._ask(agent_id, body, timeout or {"open": 340, "save": 340}.get(op, 50))
        if op in ("open", "save"):
            copy = answer.get("file")
            if not isinstance(copy, str) or not os.path.isfile(copy) or not self._own_copy(copy):
                raise FilesError("unavailable", "This file cannot be opened right now.")
        return answer

    def _own_copy(self, path):
        layer = self.layer()
        folder = getattr(layer, "data_dir", None)
        return bool(folder and paths.in_folder_here(folder, path))

    def _open_to_office(self, place):
        return bool(place) and os.path.isabs(place) and not paths.protected_path(place) and not any(paths.in_folder_here(folder, place) for folder in self.private)

    # ── an agent whose program runs right here ──
    def _here(self, op, path, params):
        path = paths.join(params.get("cwd") or "", path)
        if op == "touched":
            return {"files": []}
        if not os.path.isabs(path):
            raise FilesError("bad_request", "This file is no longer there.")
        real = os.path.realpath(os.path.expanduser(path))
        if paths.protected_path(real) or paths.protected_path(path):
            raise FilesError("protected", "This file can hold passwords or keys. The office never opens it.")
        if any(paths.in_folder_here(folder, real) for folder in self.private):
            raise FilesError("protected", "This is the office's own data.")
        if op == "save":
            raise FilesError("read_only", "Files outside this agent's own folder are not changed from here.")
        try:
            handle = os.open(real, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            try:
                info = os.fstat(handle)
            finally:
                os.close(handle)
        except OSError as exc:
            missing = exc.errno in (errno.ENOENT, errno.ENOTDIR)
            raise FilesError("not_found" if missing else "forbidden", "This file is no longer there." if missing else "The office may not read this file.") from None
        if not stat.S_ISREG(info.st_mode):
            raise FilesError("is_folder", "That is a folder.")
        return {"path": real, "name": os.path.basename(real), "size": info.st_size, "modified": int(info.st_mtime * 1000), "file": real,
                "version": f"{info.st_mtime_ns}:{info.st_size}", "writable": False, "why": "Files outside this agent's own folder are not changed from here.", "via": "office"}
