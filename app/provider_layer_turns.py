"""Office features that give an OpenClaw or Hermes agent a turn go through the copied layer (v0.11).

Projects and workflows (``_wf_call_agent``) and ``/api/provider-chat`` callers (VO agents with the agent token, A2A)
reached these two kinds through VO's Python gateway client or Hermes link in 0.10. With the layer on, ``agent_turn``
opens a chat of the office account for the agent (one per label, reused: one chat per task keeps its context, as the
0.10 task session key did), starts a run there (``/api/providers/runs``) and reads its events to the end. The chat is
the layer's like any other, so the turn shows in the agent's chat list and in Office Life like an office run.
"""

import http.client
import json
import re
import socket
import threading
import time
import urllib.parse

import provider_layer_ids

POLL_S = 1.0


def layer_agent(office_id):
    """The layer agent id of an office agent, or None (not an OpenClaw/Hermes agent of the layer)."""
    ids = provider_layer_ids.ids()
    return ids.layer_id(office_id) if ids is not None and office_id else None


def chat_agent(office_id):
    """The layer agent that answers for any office agent: ``layer_agent``, or one of the office's own providers (Claude
    Code, Hermes API servers ...), whose runs the layer passes on to the office (office_chat_bridge.py)."""
    ids = provider_layer_ids.ids()
    return ids.chat_id(office_id) if ids is not None and office_id else None


class NotSent(Exception):
    """The layer was never reached: the message cannot have gone out."""


class Unknown(Exception):
    """The request went out and no usable answer came back: the message may or may not have arrived."""


def _request(layer, method, path, body=None, timeout=30.0):
    """One call that keeps apart what a caller must know before sending again: NotSent (no connection was made)
    and Unknown (the request may have been taken)."""
    conn = http.client.HTTPConnection("127.0.0.1", layer.port, timeout=timeout)
    data = json.dumps(body).encode() if body is not None else None
    headers = {"X-VO-Principal": layer.office_principal()}
    if data is not None:
        headers["Content-Type"] = "application/json"
    try:
        try:
            conn.connect()
        except OSError as exc:
            raise NotSent(f"The provider layer did not answer: {type(exc).__name__}") from exc
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
        except (OSError, http.client.HTTPException) as exc:
            reason = "it took too long" if isinstance(exc, (socket.timeout, TimeoutError)) else type(exc).__name__
            raise Unknown(f"The provider layer's answer was lost: {reason}") from exc
    finally:
        conn.close()
    try:
        out = json.loads(raw or b"null")
    except ValueError:
        out = {"error": raw[:200].decode("utf-8", "replace")}
    return resp.status, out if isinstance(out, dict) else {}


# What the layer answers before it hands a message to a provider: a refusal, a kind that cannot do it, or a helper that
# was not running (host.js: a submission already in flight is run_uncertain instead). Anything else that is not a success
# may have happened after the provider took the message, so it is never sent again without a person.
_REFUSED = frozenset({400, 401, 403, 404, 409, 413, 415, 429, 501})
_NOT_SENT_CODES = frozenset({"host_down", "provider_layer_unavailable", "not_sent"})
RECONNECT_S = 45.0      # a poll that fails this long means the run can no longer be followed
STOP_WAIT_S = 10.0      # after a stop: how long to wait for the provider to confirm the end
STOP_AGAIN_S = 2.0      # a stop the provider could not take just now is asked for again
# (its chat is gone, or the provider never confirmed that it began one: the turn begins a new one and tells the whole story)
_CHAT_LOST = frozenset({"context_unconfirmed", "chat_gone"})


def _outcome(ok=False, reply="", error="", code="", status=200, tools=None, session="", run="", sent=True, uncertain=False, **more):
    out = {"ok": bool(ok), "reply": reply, "tools": list(tools or []), "sessionId": str(session or ""), "runId": run,
           "sent": bool(sent), "uncertain": bool(uncertain), **more}
    if not ok:
        out.update({"error": error or "The agent did not finish", "code": code or "failed", "_status": status})
    return out


class _Stop:
    """Asking a run to end. Most providers do at once; some only when an open approval is answered first, and some not at all."""

    def __init__(self, layer, run):
        self._layer, self._run, self._next, self._asks = layer, run, 0.0, []
        self.taken = self.never = False

    def see(self, event):
        if event.get("type") == "approval.requested":
            self._asks.append(str(event.get("approvalId") or ""))
        elif event.get("type") == "approval.resolved" and str(event.get("approvalId") or "") in self._asks:
            self._asks.remove(str(event["approvalId"]))

    def ask(self, now):
        if self.taken or self.never or now < self._next:
            return
        self._next = now + STOP_AGAIN_S
        try:
            # (the chat is the office's own: whatever runs in it was started by the office)
            status, out = _request(self._layer, "POST", "/api/providers/interrupt", {"run": self._run, "confirmConversation": True}, timeout=40.0)
            self.taken, self.never = status == 200, status in (403, 501)
            if status == 409 and out.get("code") == "conflict":
                while self._asks:               # (whoever stops an agent does not allow what it just asked for)
                    _request(self._layer, "POST", "/api/providers/approvals", {"run": self._run, "approval": self._asks.pop(), "decision": "deny"}, timeout=40.0)
        except (NotSent, Unknown):
            pass                                # (how the run ends decides: confirmed, or unknown)


def _new_chat(layer, lid, label, group=False):
    status, out = _request(layer, "POST", "/api/chat-sessions/create", {"agent": lid, "label": label, **({"kind": "group"} if group else {})})
    if status != 200 or not isinstance(out.get("session"), dict) or out["session"].get("id") is None:
        return None, _outcome(error=out.get("error") or f"chat not created (HTTP {status})", code=out.get("code") or "no_chat",
                              status=status if status != 200 else 502, sent=False)
    return out["session"]["id"], None


_TITLED = set()                # (chats looked at once since the office started)


def _retitle(layer, lid, sid, label, title):
    """A chat from before its title changed gets the new one, unless a person gave it a name. Nothing depends on it: a chat that
    cannot be renamed now keeps the old title."""
    if label == title or (lid, sid) in _TITLED:
        return
    _TITLED.add((lid, sid))
    try:
        status, out = _request(layer, "GET", f"/api/chat-sessions?agent={int(lid)}")
        rows = out.get("sessions") if status == 200 else None
        if any(isinstance(row, dict) and str(row.get("id")) == str(sid) and row.get("label") == label for row in rows or ()):
            _request(layer, "POST", "/api/chat-sessions/rename", {"agent": lid, "session": sid, "label": title})
    except (NotSent, Unknown, ValueError):
        pass


# ── files that go with a message, and what comes back ──
# (the layer or the provider's connection looked at the files and refused before anything was sent)
_FILE_CODES = frozenset({"unsupported_file", "too_large", "attachment_gone", "bad_attachments", "attachment_refused", "bad_attachment", "drop_space"})
_STATUS_LINE = re.compile(r"[\w .-]{1,40} (completed|initialized)\.")
_KEEP_MAX = 10                 # pictures, sounds and files of one answer that are kept
_STEPS_MAX, _STEP_TEXT, _THINKING_MAX = 40, 1200, 6000


_PICTURES = ("image/png", "image/jpeg", "image/webp")
# (kinds of files a connection may take, the widest first: everything but video and sound, what a model reads itself, pictures)
_TAKES = (lambda mime: not mime.startswith(("video/", "audio/")),
          lambda mime: mime in (*_PICTURES, "image/gif", "application/pdf") or mime.startswith("text/"),
          lambda mime: mime in _PICTURES)


def _without_refused(layer, code, files):
    """What may still go out of ``files`` after they were refused with ``code``."""
    if code == "unsupported_file":
        kinds = ([one for one in files if takes(str(one.get("mime") or "").lower())] for takes in _TAKES)
        rest = next((some for some in kinds if len(some) < len(files)), [])
    elif code == "too_large":
        largest = max(files, key=lambda one: one.get("size") or 0)
        rest = [one for one in files if one is not largest]
    elif code == "attachment_gone":
        try:
            _status, out = _request(layer, "GET", "/api/chat/attachments")
        except (NotSent, Unknown):
            out = {}
        there = {one.get("id") for one in out.get("attachments") or []}
        rest = [one for one in files if one.get("id") in there]
    else:
        rest = []
    return rest if len(rest) < len(files) else []


def _lacking(missing):
    names = ", ".join(" ".join(str(one.get("name") or "a file").split())[:120] for one in missing)
    return (f"\n\nFrom the office: your connection does not take {'this file' if len(missing) == 1 else 'these files'}, so you do not have "
            f"{'it' if len(missing) == 1 else 'them'}: {names}. Say so if it matters for your answer.") if missing else ""


def _keep(layer, media):
    """(files, media): what the agent sent with its answer, in the office's Library from now on; what could not be kept
    there stays at its provider, at the address the layer signed."""
    files, rest = [], []
    for one in (media or [])[:_KEEP_MAX]:
        address = urllib.parse.urlsplit(str(one.get("src") or ""))
        if address.path != "/api/providers/media":
            continue
        asked = {name: values[0] for name, values in urllib.parse.parse_qs(address.query).items()}
        try:
            status, out = _request(layer, "POST", "/api/chat/attachments/keep", {**asked, "name": one.get("name")}, timeout=120.0)
        except (NotSent, Unknown):
            status, out = 0, {}
        kept = out.get("attachment") if status == 200 else None
        if isinstance(kept, dict) and kept.get("id"):
            files.append({name: kept.get(name) for name in ("id", "name", "mime", "size")})
        else:
            rest.append({name: one[name] for name in ("src", "kind", "name", "size", "w", "h") if one.get(name) is not None})
    return files, rest


class _Work:
    """What the agent did on the way to its answer, as a chat window shows it: its steps, its thoughts, what the answer took."""

    def __init__(self):
        self._steps, self._more = {}, {}

    def see(self, event):
        kind = event.get("type")
        if kind in ("tool.start", "tool.update", "tool.end"):
            ident = str(event.get("toolId") or event.get("name") or len(self._steps))
            if ident not in self._steps and len(self._steps) >= _STEPS_MAX:
                return
            step = self._steps.setdefault(ident, {"id": ident, "name": str(event.get("name") or "")[:120]})
            for name, of in (("title", "title"), ("kind", "toolKind"), ("input", "input")):
                if event.get(of):
                    step[name] = str(event[of])[:400]
            if event.get("text"):
                whole = kind == "tool.end" or event.get("replace")
                step["output"] = (str(event["text"]) if whole else step.get("output", "") + str(event["text"]))[-_STEP_TEXT:]
            if kind == "tool.end":
                step["ok"] = event.get("ok") is not False
                if isinstance(event.get("tab"), dict):         # (a page it opened in the agents' browser)
                    step["tab"] = {name: str(event["tab"].get(name) or "")[:500] for name in ("targetId", "url", "title")}
                step.update({name: event[name] for name in ("ms", "exitCode") if isinstance(event.get(name), (int, float))})
        elif kind == "run.end":
            self._more = {name: event[name] for name in ("model", "effort", "tokensIn", "tokensOut", "cost", "ms") if event.get(name) is not None}
            thoughts = str(event.get("thinking") or "").strip()
            # (some connections put the answer itself there, or a line such as "Claude Code completed.")
            if thoughts and thoughts != str(event.get("text") or "").strip() and not _STATUS_LINE.fullmatch(thoughts):
                self._more["thinking"] = thoughts[:_THINKING_MAX]

    def all(self):
        return {**self._more, **({"steps": list(self._steps.values())} if self._steps else {})}


def run_turn(layer, office_id, text, timeout=600.0, label="Office task", chats=None, on_event=None, stopped=None, first=None, slot=None,
             files=(), first_files=None, title=None):
    """One turn in the agent's chat for ``label``, which people see as ``title`` when one is given. ``slot``: the chat behind a group chat, by this name whatever its label; it is in
    no list of the agent's chats. ``first``: what is sent instead of ``text`` when the chat is new. ``files``: what goes with the text,
    [{id, name, mime, size}] of the office's Library (``first_files``: with ``first``). What the agent's connection does not take is left
    out and named to the agent; the answer lists it in "missing". What the agent sends back is in "files" (kept in the Library)
    or "media" (still at its provider), and "work" says how it got there: steps, thinking, model, tokens, time. "late" True: it was
    asked to stop, its provider cannot, and this is the answer it finished all the same.

    Returns {ok, reply, tools, sessionId, runId, sent, uncertain} plus {error, code, _status} when it is not ok.
    ``sent`` False: nothing reached the agent, sending again is safe. ``uncertain`` True: the message may have arrived
    and its outcome is unknown; it must not be sent again by itself.
    ``chats``: a mapping (agent, label) -> chat id with get / set / pop that outlives the process (default: in memory).
    ``on_event(event)``: every run event as it is read, after {"type": "run.accepted", "runId", "sessionId"}, and {"type": "run.delta"}
    whenever the answer has grown; an error in it never ends the turn. ``stopped()``: True asks for a stop at the next look."""
    chats = _MEMORY if chats is None else chats
    if layer is None or not layer.ready():
        return _outcome(error="The provider layer is not running", code="layer_down", status=503, sent=False)
    lid = chat_agent(office_id)
    if not lid:
        return _outcome(error=f"{office_id} cannot be reached: no provider of this office has it", code="unknown_agent", status=404, sent=False)
    label = str(label or "Office task")[:80]
    group, slot, new = slot is not None, (str(lid), str(slot or label)), False

    def tell(event):
        if on_event is not None:
            try:
                on_event(event)
            except Exception as exc:
                print(f"[turns] a turn's listener failed: {type(exc).__name__}: {exc}")

    def lose():
        """This chat is of no use any more. What is left of a group's own goes now, or with the group; a person's stays theirs."""
        if group:
            chats.aside(slot)
            _drop(layer, chats, slot[0], slot[1], sid)
        else:
            chats.pop(slot)

    def again():
        """The same turn in a new chat: what it was sent in is gone, and nothing of it was done."""
        lose()
        return run_turn(layer, office_id, text, timeout, label, chats, on_event, stopped, first, None if not group else slot[1], files, first_files, title)

    sid, run, began = chats.get(slot), None, False
    if sid is not None and title and not group:
        _retitle(layer, lid, sid, label, str(title)[:60])
    for attempt in (0, 1, 2):
        try:
            if sid is None:
                sid, failed = _new_chat(layer, lid, str(title or label)[:80], group)
                new = True
                if failed:
                    return failed
                chats.set(slot, sid)
                began = True
        except (NotSent, Unknown) as exc:      # (a chat with nothing in it: no message has gone out)
            return _outcome(error=str(exc), code="layer_down", status=503, sent=False)
        except OSError as exc:                 # (which chat this is could not be saved: it would be forgotten at a restart)
            return _outcome(error=f"The office could not save this chat: {exc.strerror or type(exc).__name__}", code="not_saved",
                            status=507, sent=False)
        send, missing = list(first_files if new and first_files is not None else files or ()), []
        try:
            while True:
                status, run = _request(layer, "POST", "/api/providers/runs", {
                    "agent": lid, "session": sid, "input": str(first if new and first else text) + _lacking(missing), "expect": not new,
                    **({"attachments": [one["id"] for one in send]} if send else {})}, timeout=170.0 if send else 60.0)
                if status == 200 or not send or run.get("code") not in _FILE_CODES:
                    break
                rest = _without_refused(layer, run["code"], send)
                missing, send = missing + [one for one in send if one not in rest], rest
        except NotSent as exc:
            return _outcome(error=str(exc), code="layer_down", status=503, session=sid, sent=False)
        except Unknown as exc:
            return _outcome(error=str(exc), code="run_uncertain", status=504, session=sid, uncertain=True)
        if status == 200 and run.get("runId"):
            break
        code = str(run.get("code") or "")
        refused = code != "run_uncertain" and (status in _REFUSED or code in _NOT_SENT_CODES)
        if refused and code == "not_begun" and not new:
            new = True                         # (the provider never had this chat, or keeps none: it hears everything)
            continue
        if refused and ((status == 404 and attempt == 0) or (not began and (status == 404 or code in _CHAT_LOST))):
            lose()                             # the chat was removed in the meantime: a new one, once
            sid = None
            continue
        return _outcome(error=run.get("error") or f"run not started (HTTP {status})", code=code or "refused", status=status if status != 200 else 502,
                        session=sid, sent=not refused, uncertain=not refused)
    rid = str(run["runId"])
    tell({"type": "run.accepted", "runId": rid, "sessionId": str(sid)})
    since, tools, work, stop, written = 0, [], _Work(), _Stop(layer, rid), 0
    lacks = {"missing": [str(one.get("name") or "a file") for one in missing]} if missing else {}
    end, lost_since, stop_at, why = time.monotonic() + float(timeout or 600), None, None, ""
    while True:
        now = time.monotonic()
        if stop_at is None and (now >= end or (stopped is not None and stopped())):
            why = "timeout" if now >= end else "stopped"
            stop_at = now + STOP_WAIT_S
        if stop_at is not None:
            stop.ask(now)
            if stop.never and why == "stopped" and now < end:
                stop_at = end                   # (it cannot be stopped: it finishes, and its answer is still worth having)
            elif now >= stop_at:
                return _outcome(error="The agent did not answer in time, and it cannot be stopped from here" if stop.never else
                                "The agent did not confirm that it stopped", code="stop_unconfirmed", status=504, tools=tools,
                                session=sid, run=rid, uncertain=True)
        try:
            status, ev = _request(layer, "GET", f"/api/providers/runs/events?run={rid}&since={since}")
            if status == 404:
                return _outcome(error="The office lost track of this turn", code="run_lost", status=502, tools=tools, session=sid,
                                run=rid, uncertain=True)
            if status != 200:
                raise Unknown(ev.get("error") or f"HTTP {status}")
            lost_since = None
        except (NotSent, Unknown) as exc:
            lost_since = lost_since if lost_since is not None else now
            if now - lost_since >= RECONNECT_S:
                return _outcome(error=f"The office lost contact during this turn: {exc}", code="run_lost", status=502, tools=tools,
                                session=sid, run=rid, uncertain=True)
            time.sleep(POLL_S)
            continue
        for item in ev.get("events") or []:
            since = max(since, int(item.get("seq") or 0))
            e = item.get("event") if isinstance(item.get("event"), dict) else item
            tell(e)
            work.see(e)
            stop.see(e)
            if e.get("type") == "tool.start" and e.get("name"):
                tools.append(str(e["name"]))
            elif e.get("type") == "run.end":
                reply = str(e.get("text") or "")
                if e.get("status") == "error" and e.get("code") in _CHAT_LOST and not new and not why:
                    return again()
                if e.get("status") == "ok":
                    if why == "stopped":
                        lacks = {**lacks, "late": True}
                    kept, media = _keep(layer, e.get("media")) if slot[1].startswith("group:") else ([], [])
                    return _outcome(True, reply, tools=tools, session=sid, run=rid, work=work.all(), files=kept, media=media, **lacks)
                # (a provider says 'interrupted' when contact was lost: what the agent did, and still does, is unknown)
                uncertain = bool(ev.get("uncertain")) or (e.get("status") == "interrupted" and not why)
                if uncertain:
                    why = "run_uncertain"
                elif e.get("status") == "stopped" and not why:
                    why = "stopped"             # (a person or the office stopped it from elsewhere)
                return _outcome(reply=reply, error=("The agent did not answer in time" if why == "timeout" else
                                                    str(e.get("error") or e.get("status") or "failed")),
                                code=why or "run_failed", status=504 if why == "timeout" else 502, tools=tools, session=sid, run=rid,
                                uncertain=uncertain)
        if ev.get("done"):                      # (over, and its last event is no longer kept)
            return _outcome(error="The end of this turn was not recorded", code="run_lost", status=502, tools=tools, session=sid,
                            run=rid, uncertain=True)
        length = len(str(ev.get("partial") or ""))
        if length > written:
            tell({"type": "run.delta"})
        written = length
        time.sleep(POLL_S)


class Chats:
    """Which chat a label has with an agent. ``load()`` / ``save(dict)`` keep it across restarts; without them, in memory."""

    LIMIT = 5000

    def __init__(self, load=None, save=None):
        self._load, self._save, self._lock, self._rows = load, save, threading.Lock(), None

    def _all(self):
        if self._rows is None:
            rows = self._load() if self._load else {}
            self._rows = dict(rows) if isinstance(rows, dict) else {}
        return self._rows

    @staticmethod
    def _key(slot):
        return json.dumps(list(slot), ensure_ascii=False)

    def get(self, slot):
        with self._lock:
            return self._all().get(self._key(slot))

    def _write(self, change):
        with self._lock:
            rows = dict(self._all())
            change(rows)
            while len(rows) > self.LIMIT:
                rows.pop(next(iter(rows)))
            if self._save:
                self._save(rows)
            self._rows = rows

    def set(self, slot, chat):
        def put(rows):
            rows.pop(self._key(slot), None)
            rows[self._key(slot)] = chat
        self._write(put)

    def pop(self, slot):
        self._write(lambda rows: rows.pop(self._key(slot), None))

    def aside(self, slot):
        """The chat of this slot is lost and a new one takes its place; it stays noted until it is deleted (_drop)."""
        def move(rows):
            chat = rows.pop(self._key(slot), None)
            if chat is not None:
                rows[self._key((*slot, chat))] = chat
        self._write(move)

    def drop(self, agent, name, chat):
        self._write(lambda rows: [rows.pop(key) for key, one in list(rows.items()) if one == chat and json.loads(key)[:2] == [agent, name]])

    def names(self):
        """Every label or slot name in use."""
        with self._lock:
            return sorted({json.loads(key)[1] for key in self._all()})

    def of(self, name):
        """[(agent, chat)] of this label or slot name."""
        with self._lock:
            return [(json.loads(key)[0], chat) for key, chat in self._all().items() if json.loads(key)[1] == name]


def _drop(layer, chats, agent, name, chat):
    """Delete one chat the office made for a group, here and at its provider, unless it cannot be done now."""
    try:
        status, _out = _request(layer, "POST", "/api/chat-sessions/delete", {"agent": int(agent), "session": chat, "group": True})
    except (NotSent, Unknown):
        return
    if status in (200, 403, 404):           # (403: the office may not delete there; it stays with the provider, in no list here)
        chats.drop(agent, name, chat)


def forget(layer, chats, name):
    """Delete the agents' chats of this name, here and at their providers. Whether none is left. One that cannot be deleted
    (its provider is away, or still writing) stays noted and is tried again later. Only chats the office made for a group are
    deleted this way: one that a person has with the agent never is."""
    if layer is None or not layer.ready():
        return not chats.of(name)
    for lid, sid in chats.of(name):
        _drop(layer, chats, lid, name, sid)
    return not chats.of(name)


_MEMORY = Chats()


def phase_of(event):
    """What a run event says about the answer: "write" while its words come, "think" when the agent does something else, else None."""
    kind = event.get("type") if isinstance(event, dict) else None
    return "write" if kind == "run.delta" else "think" if kind in ("tool.start", "thinking") else None


def agent_turn(layer, office_id, text, timeout=600.0, label="Office task", on_event=None):
    """One turn for projects, workflows and A2A: {"ok", "reply", "tools", "sessionId", "runId"} or {"ok": False, "error", "_status"}."""
    return run_turn(layer, office_id, text, timeout=timeout, label=label, on_event=on_event)
