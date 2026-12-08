"""Per-agent permissions for the agents the office launches itself (v0.13.1).

Claude Code agents are started by the office (``claude -p``), so the office chooses how much they may do on every
run. OpenClaw, Hermes and Codex agents are not here: their permissions stay in their own gateway or app server
(Codex's: its permission profiles, chosen per chat in the chat window through Agent Providers). The user picks a mode
per agent in the chat window (like the native apps' approval modes);
the choice is kept in ``<data>/agent-permissions.json`` and applied when the next message starts a run.

Claude Code modes (``--permission-mode``; the office runs it with ``-p``, where nobody can be asked):
  read-only  "default": it reads and answers; edits and commands are refused
  plan       "plan": it plans changes without making them
  edits      "acceptEdits": it edits files; commands that need permission are refused
  full       "bypassPermissions": everything, without asking

Only the office's owner (a signed-in browser or this machine; never the agent API token) changes a mode, so an
agent cannot give itself more access.

What the owner picks is kept: the file lives in the data folder, so it stays through updates, image rebuilds and
restarts, and a saved mode always wins over the office's settings (VO_CLAUDE_CODE_PERMISSION_MODE only gives the
starting mode of an agent nobody has set yet). The mode ids below are saved in that file: never rename one. A damaged file is set aside (agent-permissions.json.bad-<time>),
never silently replaced; a file the office cannot read is never overwritten. Deleting an agent forgets its mode, so
a new agent with the same name starts at the default, not at what the old one was allowed.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time

import private_files

KINDS = ("claude-code",)

CLAUDE_MODES = {
    "read-only": {"label": "Read only", "hint": "Reads files and answers. No edits or commands."},
    "plan": {"label": "Plan only", "hint": "Plans the changes without making them."},
    "edits": {"label": "Edit files", "hint": "Edits files. Commands that need permission are refused."},
    "full": {"label": "Full access", "hint": "Edits files and runs any command without asking.", "warn": True},
}
CLAUDE_PERMISSION_MODE = {"read-only": "default", "plan": "plan", "edits": "acceptEdits", "full": "bypassPermissions"}
FULL_WARNING = ("Full access lets this agent run any command and change any file the office can reach, "
                "without asking you first.")

FILE_VERSION = 1
RUN_KEY = "run"            # {"run": {kind: {agent: {"model": ..., "effort": ...}}}}: model and thinking level
_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,119}$")
_EFFORT_RE = re.compile(r"^[a-z][a-z0-9-]{0,23}$")

_LOCK = threading.Lock()


def _path(data_dir):
    return os.path.join(data_dir, "agent-permissions.json")


def _load(data_dir, for_write=False):
    """The saved modes. for_write (about to save): a file the office cannot read raises (it is never overwritten),
    a damaged one is set aside first; reading for a run just falls back to the defaults."""
    path = _path(data_dir)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return {}
    except ValueError:
        data = None
    except OSError:
        if for_write:
            raise
        return {}
    if isinstance(data, dict):
        return data
    if for_write:
        try:
            os.replace(path, f"{path}.bad-{int(time.time())}")
        except OSError:
            raise OSError("agent-permissions.json is damaged and could not be set aside")
    return {}


def _save(data_dir, data):
    data = {k: v for k, v in data.items() if k in KINDS + (RUN_KEY,) and isinstance(v, dict)}
    data["version"] = FILE_VERSION
    # private (0600), keeps its owner; a new file takes the data folder's owner (Docker runs as root)
    private_files.write_private(_path(data_dir), json.dumps(data, indent=1, sort_keys=True) + "\n")


def _kind_table(data, kind):
    table = data.get(kind) if isinstance(data, dict) else None
    return dict(table) if isinstance(table, dict) else {}


def _modes(kind):
    return list(CLAUDE_MODES.items())


def default_mode(kind, config):
    """The mode a new agent starts in: from the office's settings (VO_CLAUDE_CODE_PERMISSION_MODE)."""
    config = config if isinstance(config, dict) else {}
    mode = str(config.get("permissionMode") or "acceptEdits").strip()
    return {"bypassPermissions": "full", "acceptEdits": "edits", "plan": "plan"}.get(mode, "read-only")


def current(data_dir, kind, agent_id, config):
    """(mode, saved) for one agent; a saved mode the place no longer offers falls back to the default."""
    saved = _kind_table(_load(data_dir), kind).get(str(agent_id))
    saved = saved.strip() if isinstance(saved, str) else ""
    offered = {mid for mid, _m in _modes(kind)}
    if saved in offered:
        return saved, True
    return default_mode(kind, config), False


def describe(data_dir, kind, agent_id, config, can_change=False):
    mode, saved = current(data_dir, kind, agent_id, config)
    note = ""
    if kind == "claude-code":
        note = "The office starts Claude Code without a way to ask you, so a step it may not take is refused."
    return {"ok": True, "kind": kind, "agent": str(agent_id), "mode": mode, "saved": saved, "canChange": bool(can_change),
            "options": [{"id": mid, "label": m["label"], "hint": m["hint"], "warn": bool(m.get("warn"))}
                        for mid, m in _modes(kind)],
            "warning": FULL_WARNING, "note": note}


def set_mode(data_dir, kind, agent_id, mode):
    if kind not in KINDS:
        raise ValueError("unknown agent kind")
    if mode not in {mid for mid, _m in _modes(kind)}:
        raise ValueError("that permission mode is not offered here")
    agent_id = str(agent_id or "").strip()
    if not agent_id or len(agent_id) > 200:
        raise ValueError("agent is required")
    with _LOCK:
        data = _load(data_dir, for_write=True)
        data[kind] = {**_kind_table(data, kind), agent_id: mode}
        _save(data_dir, data)


def forget(data_dir, kind, agent_id):
    """An agent was deleted: drop its mode (a new agent with the same name starts at the default)."""
    agent_id = str(agent_id or "").strip()
    if kind not in KINDS or not agent_id:
        return False
    with _LOCK:
        data = _load(data_dir, for_write=True)
        table = _kind_table(data, kind)
        runs = _kind_table(data.get(RUN_KEY) if isinstance(data.get(RUN_KEY), dict) else {}, kind)
        if agent_id not in table and agent_id not in runs:
            return False
        table.pop(agent_id, None)
        runs.pop(agent_id, None)
        data[kind] = table
        data[RUN_KEY] = {**(data.get(RUN_KEY) if isinstance(data.get(RUN_KEY), dict) else {}), kind: runs}
        _save(data_dir, data)
    return True


# Model and thinking level (v0.13.1): picked per agent in the chat window, like the native apps' pickers, kept in the
# same file (so they too stay through updates) and used from the agent's next run. "" = the agent's own model / the
# model's own thinking level. Changing the model in the agent's settings (Agent Studio) clears the picked one.
def run_settings(data_dir, kind, agent_id):
    runs = _load(data_dir).get(RUN_KEY)
    row = _kind_table(runs if isinstance(runs, dict) else {}, kind).get(str(agent_id))
    row = row if isinstance(row, dict) else {}
    model = row.get("model") if isinstance(row.get("model"), str) else ""
    effort = row.get("effort") if isinstance(row.get("effort"), str) else ""
    return {"model": model if _MODEL_RE.match(model or "") else "", "effort": effort if _EFFORT_RE.match(effort or "") else ""}


def set_run_settings(data_dir, kind, agent_id, **changes):
    """changes: model= / effort= (None or "" clears). Raises ValueError for a malformed value."""
    if kind not in KINDS:
        raise ValueError("unknown agent kind")
    agent_id = str(agent_id or "").strip()
    if not agent_id or len(agent_id) > 200:
        raise ValueError("agent is required")
    clean = {}
    for key, pattern in (("model", _MODEL_RE), ("effort", _EFFORT_RE)):
        if key not in changes:
            continue
        value = str(changes.get(key) or "").strip()
        if value and not pattern.match(value):
            raise ValueError(f"that {key} is not valid")
        clean[key] = value
    with _LOCK:
        data = _load(data_dir, for_write=True)
        runs = data.get(RUN_KEY) if isinstance(data.get(RUN_KEY), dict) else {}
        table = _kind_table(runs, kind)
        row = table.get(agent_id) if isinstance(table.get(agent_id), dict) else {}
        row = {k: v for k, v in {**row, **clean}.items() if k in ("model", "effort") and v}
        if row:
            table[agent_id] = row
        else:
            table.pop(agent_id, None)
        data[RUN_KEY] = {**runs, kind: table}
        _save(data_dir, data)
    return run_settings(data_dir, kind, agent_id)


def claude_permission_mode(mode):
    return CLAUDE_PERMISSION_MODE.get(mode, "acceptEdits")
