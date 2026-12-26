"""HTTP routes of the organization layer (docs/dev/ORGANIZATION-CONTRACT.md section 7). server.py's access gate runs first
(host check, same-origin for changes, passcode).

- Human routes are for a person. With an office passcode that is a signed-in page: being on this machine or holding the
  office-wide agent token is not enough, because agents run here too and could answer their own questions. Without a
  passcode the office cannot tell who calls; only the office-wide token is refused for changes. "state" says which it is.
  A per-agent key is refused here.
- Agent routes ("agent/<tool>" and "mcp"): only a per-agent key counts. The office-wide token, loopback and a browser
  session are no agent identity.
- The practice company is chosen with "?space=practice" on any human route, never by a fallback.

Every answer is {"ok": true, ...} or {"ok": false, "error", "message"}. Changes answer the changed object under its own name.
"""

import re
import urllib.parse

import provider_hub

from . import CTX, identity, model
from .model import OrgError
from .store import UNUSABLE
from .stream import ORG_KEY

PREFIX = "/api/org/"
BODY_MAX = 256 * 1024
DRAIN_MAX = 4 * 1024 * 1024
CHUNK = 256 * 1024
FORBIDDEN = "Only the office owner can change the teams (sign in on the office page)."
SIGN_IN = "Sign in on the office page to see the teams."
_TOOL = re.compile(r"^[a-z_]{1,40}$")
_NUMBER = re.compile(r"^\d{1,16}$")
_KEY_HEADERS = ("X-Virtual-Office-Token", "X-My-Virtual-Office-Token")
# Shown in the page when asked; everything else is always a download.
_INLINE = ("image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "audio/", "video/")


def handles(path):
    return path == PREFIX.rstrip("/") or path.startswith(PREFIX)


# ── reading a request ────────────────────────────────────────────────────
def _q(query, name, default=None):
    values = (query or {}).get(name)
    return str(values[0]) if values else default


def _q_int(query, name, default=None):
    text = _q(query, name)
    if text is None or text == "":
        return default
    if not _NUMBER.match(text):
        raise OrgError(400, "invalid", f"{name} must be a whole number.", field=name)
    return int(text)


def _length(handler):
    text = str(handler.headers.get("Content-Length") or "").strip()
    if handler.headers.get("Transfer-Encoding") or not text:
        return None
    if not _NUMBER.match(text):
        raise OrgError(400, "bad_content_length", "Content-Length is not a number.")
    return int(text)


def _drain(handler, length):
    """Read what a refused request still sends (bounded), so that the sender gets the answer and not a broken connection."""
    left = min(length or 0, DRAIN_MAX)
    while left > 0:
        piece = handler.rfile.read(min(CHUNK, left))
        if not piece:
            return
        left -= len(piece)


def _sized(handler):
    """The length of a request that is not too large."""
    length = _length(handler)
    if length is not None and length > BODY_MAX:
        _drain(handler, length)
        raise OrgError(413, "body_too_large", f"The request is larger than {BODY_MAX // 1024} KiB.")
    return length


def _body(handler, allowed=None):
    """The JSON object of a request. ``allowed``: its field names; None when the callee checks them."""
    _sized(handler)
    try:
        body = handler._read_json_body(max_bytes=BODY_MAX)
    except RecursionError:
        raise OrgError(400, "invalid_json", "The request is nested too deeply.") from None
    if not isinstance(body, dict):
        raise OrgError(400, "invalid", "The request must be a JSON object.")
    return body if allowed is None else model.check_fields(body, allowed)


def _take(body, name):
    """One field out of a body whose other fields go on to the service."""
    return body.pop(name, None)


def _version(body):
    """A page changes what it has read: it says which version that was."""
    if body.get("version") is None:
        raise OrgError(400, "version_needed", "Say which version you changed (version).", field="version")
    return body["version"]


def _sent_key(handler):
    """A per-agent key anywhere in the request's credentials."""
    return any(identity.is_agent_key(value) for value in (
        identity.bearer(handler.headers), *(str(handler.headers.get(name) or "").strip() for name in _KEY_HEADERS)))


def agent_path(path):
    """Paths where only a per-agent key counts, checked here: the office's passcode gate lets them pass."""
    return _is_agent_route(_parts(path))


def _is_agent_route(parts):
    return parts[:1] == ["agent"] or parts == ["mcp"]


def _standing(handler):
    """What the page needs to know about its own access: may it change things, must it sign in, is there a passcode."""
    access = handler._vo_access()
    if access.protected:
        return {"can_manage": bool(access.via_session), "sign_in": not access.via_session, "passcode": True}
    return {"can_manage": not access.via_token, "sign_in": False, "passcode": False}


def _parts(path):
    return [urllib.parse.unquote(part) for part in path[len(PREFIX):].split("/")] if path.startswith(PREFIX) else []


# ── human routes: reading ────────────────────────────────────────────────
def _state(space, actor, handler):
    standing = _standing(handler)
    if not space.store.available:
        # (the reason names files of this computer: for the person in charge only)
        return {"available": False, "reason": space.store.problem if standing["can_manage"] else UNUSABLE, **standing}
    if standing["sign_in"]:
        return {"available": True, **standing}
    out = {"available": True, **standing, **space.service.state(actor)}
    out["practice"] = _practice_view()
    return out


def _practice_view():
    try:
        return {"exists": True, **CTX.space("practice").progress()}
    except OrgError as exc:
        # (a practice company that cannot be read never keeps the real one from being shown)
        return {"exists": False} if exc.code == "no_practice" else {"exists": True, "problem": exc.message}


_GETS = {
    ("directory",): lambda space, actor, query: space.service.directory(actor),
    ("overview",): lambda space, actor, query: space.service.overview(actor),
    ("branches", "*"): lambda space, actor, query, branch: {"branch": space.service.branch(actor, branch)},
    ("members", "*"): lambda space, actor, query, agent: {"member": space.service.member(actor, agent)},
    ("threads",): lambda space, actor, query: space.service.threads(actor, _q(query, "kind"), _q_int(query, "limit", 200)),
    ("threads", "*"): lambda space, actor, query, ident: space.service.thread(
        actor, ident, _q_int(query, "before"), _q_int(query, "limit", 50)),
    ("jobs",): lambda space, actor, query: space.service.jobs(
        actor, state=_q(query, "state"), branch=_q(query, "branch"), agent=_q(query, "agent"),
        before=_q_int(query, "before"), limit=_q_int(query, "limit", 50)),
    ("jobs", "*"): lambda space, actor, query, ident: {"job": space.service.job(actor, ident)},
    ("jobs", "*", "events"): lambda space, actor, query, ident: space.service.job_events(
        actor, ident, _q_int(query, "after", 0), _q_int(query, "limit", 200)),
    ("approvals",): lambda space, actor, query: space.service.approvals(
        actor, None if _q(query, "state") == "all" else _q(query, "state", "open"), _q_int(query, "limit", 200)),
    ("memory",): lambda space, actor, query: space.service.recall(
        actor, _q(query, "q", ""), _q(query, "branch"), _q(query, "kind"), _q_int(query, "limit", 50)),
    ("playbooks",): lambda space, actor, query: space.service.playbooks(actor),
    ("settings",): lambda space, actor, query: {"settings": space.service.settings(actor)},
    ("catchup",): lambda space, actor, query: space.service.catch_up(actor, _q_int(query, "since")),
    ("search",): lambda space, actor, query: space.service.search(actor, _q(query, "q", ""), _q_int(query, "limit", 20)),
    ("deliveries",): lambda space, actor, query: space.service.deliveries(
        actor, _q(query, "state"), _q(query, "agent"), _q_int(query, "limit", 50)),
    ("practice",): lambda space, actor, query: {"practice": _practice_view()},
    ("groups",): lambda space, actor, query: space.service.groups(actor),
    ("groups", "*", "sessions"): lambda space, actor, query, key: space.service.group_sessions(actor, key, _q(query, "q")),
    ("sessions", "*"): lambda space, actor, query, ident: {"session": space.service.group_session(actor, ident)},
}


# ── human routes: changing ───────────────────────────────────────────────
def _message(space, actor, handler):
    body = _body(handler, ("to", "thread", "text", "mentions", "reply_to", "job", "requestId", "files", "voice"))
    if body.get("to") and body.get("thread"):
        raise OrgError(400, "invalid", "Give either thread or to, not both.", field="to")
    return {"message": space.service.post(actor, body.get("thread") or body.get("to"), body.get("text"), body.get("mentions"),
                                          body.get("reply_to"), body.get("job"), body.get("requestId"), body.get("files"),
                                          body.get("voice", False))}


def _new_job(space, actor, handler):
    body = _body(handler)
    request_id = _take(body, "requestId")
    return {"job": space.service.request_job(actor, body, request_id)}


def _move(space, actor, handler, ident):
    body = _body(handler, ("to", "version", "reason", "result", "waiting", "requestId"))
    _version(body)
    request_id, to = _take(body, "requestId"), _take(body, "to")
    return {"job": space.service.move_job(actor, ident, to, body, request_id)}


def _handoff(space, actor, handler, ident):
    body = _body(handler, ("to", "note", "version", "requestId"))
    if "to" not in body:
        raise OrgError(400, "missing", "Say who should take the job (to), or null to take an offer back.", field="to")
    return {"job": space.service.handoff(actor, ident, body["to"], body.get("note"), _version(body), body.get("requestId"))}


def _takeover(space, actor, handler, ident):
    body = _body(handler, ("to", "note", "version", "requestId"))
    return {"job": space.service.takeover(actor, ident, body.get("to"), _version(body), body.get("note"), body.get("requestId"))}


def _nudge(space, actor, handler, ident):
    body = _body(handler, ("note", "requestId"))
    return {"message": space.service.nudge(actor, ident, body.get("note"), body.get("requestId"))}


def _approval(space, actor, handler, ident):
    body = _body(handler, ("approved", "note", "requestId"))
    return {"approval": space.service.answer_approval(actor, ident, body.get("approved"), body.get("note"), body.get("requestId"))}


def _upload(space, actor, handler, query):
    """The file is the request's body as it is; its job and name are in the address, its type in Content-Type."""
    length = _length(handler)
    if length is None:
        raise OrgError(411, "length_needed", "Say how large the file is (Content-Length).")
    counted = _Counted(handler.rfile)
    try:
        return {"file": space.service.share_file(actor, _q(query, "job"), _q(query, "name", ""),
                                                 handler.headers.get("Content-Type"), counted, length)}
    except OrgError:
        _drain(handler, length - counted.count)
        raise


class _Counted:
    def __init__(self, stream):
        self.stream, self.count = stream, 0

    def read(self, size):
        data = self.stream.read(size)
        self.count += len(data)
        return data


def _remember(space, actor, handler):
    body = _body(handler, ("text", "kind", "branch", "job", "requestId"))
    return {"memory": space.service.remember(actor, body.get("text"), body.get("kind") or "fact", body.get("branch"),
                                             body.get("job"), body.get("requestId"))}


def _run_playbook(space, actor, handler, ident):
    body = _body(handler, ("note", "requestId"))
    return space.service.run_playbook(actor, ident, body.get("note"), body.get("requestId"))


def _key(space, actor, handler, agent):
    action = model.clean_choice(_body(handler, ("action",)).get("action"), "action", ("issue", "revoke"))
    return {"key": space.service.issue_key(actor, agent) if action == "issue" else space.service.revoke_key(actor, agent)}


def _pause(space, actor, handler):
    body = _body(handler, ("paused", "stop_running"))
    return space.service.pause(actor, body.get("paused"), body.get("stop_running", False))


def _limits(space, actor, handler):
    body = _body(handler, ("branch", "off", "accepted"))
    return {"settings": space.service.turn_limits(actor, body.get("branch"), body.get("off"), body.get("accepted", False))}


def _resend(space, actor, handler, agent):
    _body(handler, ())
    return space.service.invite(actor, [agent], resend=True)


def _practice(space, actor, handler):
    action = model.clean_choice(_body(handler, ("action",)).get("action"), "action", ("start", "next", "remove"))
    if action == "start":
        CTX.start_practice()
    elif action == "next":
        CTX.space("practice").play()
    else:
        CTX.remove_practice()
    return {"practice": _practice_view()}


def _group(space, actor, handler, ident=None):
    body = _body(handler, ("name", "emoji", "color", "members", "requestId"))
    request_id = _take(body, "requestId")
    return {"group": space.service.save_group(actor, body, ident, request_id)}


def _new_session(space, actor, handler, key):
    return {"session": space.service.new_session(actor, key, _body(handler, ("requestId",)).get("requestId"))}


def _set_session(space, actor, handler, ident):
    body = _body(handler, ("title", "pinned"))
    if "pinned" in body:
        view = space.service.pin_session(actor, ident, body["pinned"])
        if "title" not in body:
            return {"session": view}
    return {"session": space.service.rename_session(actor, ident, body.get("title"))}


def _empty(call):
    """A change whose address says it all: its body, when there is one, has no fields."""
    def change(space, actor, handler, ident):
        _body(handler, ())
        return call(space, actor, ident)
    return change


_retire = _empty(lambda space, actor, ident: {"memory": space.service.retire_memory(actor, ident)})
_delete_playbook = _empty(lambda space, actor, ident: {"playbook": space.service.delete_playbook(actor, ident)})
_delete_group = _empty(lambda space, actor, key: space.service.delete_group(actor, key))
_delete_session = _empty(lambda space, actor, ident: space.service.delete_session(actor, ident))
_POSTS = {
    ("groups",): _group,
    ("groups", "*"): _group,
    ("groups", "*", "delete"): _delete_group,
    ("groups", "*", "sessions"): _new_session,
    ("sessions", "*"): _set_session,
    ("sessions", "*", "delete"): _delete_session,
    ("sessions", "*", "stop"): _empty(lambda space, actor, ident: {"session": space.service.stop_session(actor, ident)}),
    ("sessions", "*", "go-on"): _empty(lambda space, actor, ident: {"session": space.service.go_on(actor, ident)}),
    ("branches", "*"): lambda space, actor, handler, branch: {"branch": space.service.set_branch(actor, branch, _body(handler))},
    ("members", "*"): lambda space, actor, handler, agent: {"member": space.service.set_member(actor, agent, _body(handler))},
    ("members", "*", "key"): _key,
    ("messages",): _message,
    ("jobs",): _new_job,
    ("jobs", "*", "move"): _move,
    ("jobs", "*", "handoff"): _handoff,
    ("jobs", "*", "takeover"): _takeover,
    ("jobs", "*", "nudge"): _nudge,
    ("approvals", "*"): _approval,
    ("memory",): _remember,
    ("memory", "*", "retire"): _retire,
    ("playbooks",): lambda space, actor, handler: {"playbook": space.service.save_playbook(actor, _body(handler))},
    ("playbooks", "*"): lambda space, actor, handler, ident: {"playbook": space.service.save_playbook(
        actor, _with_version(_body(handler)), ident)},
    ("playbooks", "*", "run"): _run_playbook,
    ("playbooks", "*", "delete"): _delete_playbook,
    ("invites",): lambda space, actor, handler: space.service.invite(actor, _body(handler, ("agents",)).get("agents")),
    ("invites", "*", "resend"): _resend,
    ("pause",): _pause,
    ("settings",): lambda space, actor, handler: {"settings": space.service.set_settings(actor, _body(handler))},
    ("limits",): _limits,
    ("deliveries", "*", "resolve"): lambda space, actor, handler, ident: {"delivery": space.service.resolve_delivery(
        actor, ident, _body(handler, ("action",)).get("action"))},
    ("practice",): _practice,
}
_DELETES = {("playbooks", "*"): _delete_playbook, ("memory", "*"): _retire, ("groups", "*"): _delete_group, ("sessions", "*"): _delete_session}
_SPECIAL = {("state",), ("stream",), ("files",), ("files", "*")}


def _with_version(body):
    _version(body)
    return body


def _match(table, parts):
    """``(callee, the address's own values)`` of a route, or (None, ())."""
    for pattern, callee in table.items():
        if len(pattern) == len(parts) and all(want in ("*", part) and part for want, part in zip(pattern, parts)):
            return callee, [part for want, part in zip(pattern, parts) if want == "*"]
    return None, ()


# ── files out ────────────────────────────────────────────────────────────
def _download(space, actor, handler, ident, query):
    row, stream = space.service.open_file(actor, ident)
    with stream:
        inline = _q(query, "inline") == "1" and row["mime"].startswith(_INLINE)
        plain = re.sub(r'[^A-Za-z0-9._ -]', "_", row["name"])
        handler.send_response(200)
        handler.send_header("Content-Type", row["mime"] if inline else "application/octet-stream")
        handler.send_header("Content-Length", str(row["size"]))
        handler.send_header("Content-Disposition", f'{"inline" if inline else "attachment"}; filename="{plain}"; '
                                                   f"filename*=UTF-8''{urllib.parse.quote(row['name'], safe='')}")
        handler.send_header("Content-Security-Policy", "sandbox; default-src 'none'")
        handler.send_header("X-Content-Type-Options", "nosniff")
        handler.send_header("Cache-Control", "private, no-store")
        handler.end_headers()
        while piece := stream.read(CHUNK):
            handler.wfile.write(piece)


# ── agent routes ─────────────────────────────────────────────────────────
def _agent_actor(handler):
    """The agent a request's own key belongs to. Nothing else makes a request an agent's."""
    space = CTX.space()
    agent = space.identity.verify(identity.bearer(handler.headers))
    if agent is None:
        raise OrgError(401, "agent_key_needed", "Send your own agent key: Authorization: Bearer mvo_agent_...")
    return agent


def _agent_route(handler, method, parts, query):
    if method != "POST":
        handler._send_json(OrgError(405, "method_not_allowed", "Use POST.").payload(), 405, headers={"Allow": "POST"})
        return
    if _q(query, "space") not in (None, "real"):
        raise OrgError(400, "invalid", "Agents work in the real teams only.", field="space")
    is_mcp = parts == ["mcp"]
    actor = model.agent_actor(_agent_actor(handler), "mcp" if is_mcp else "http")
    if not is_mcp and (len(parts) != 2 or not _TOOL.match(parts[1])):
        raise OrgError(404, "not_found", "There is no such tool.")
    call = CTX.actions.get("mcp" if is_mcp else "agent_tool")
    if call is None:
        raise OrgError(503, "not_ready", "The office's tools for agents are not running.")
    if not is_mcp:
        handler._send_json({"ok": True, **call(actor, parts[1], _body(handler))})
        return
    # (as it came: the protocol has its own answers for a body that is no JSON, and its older versions send lists)
    status, answer, headers = call(actor, handler.rfile.read(_sized(handler) or 0), handler.headers)
    if answer is None:
        handler.send_response(status)
        for name, value in {"Content-Length": "0", **(headers or {})}.items():
            handler.send_header(name, value)
        handler.end_headers()
    else:
        handler._send_json(answer, status, headers=headers)


# ── dispatch ─────────────────────────────────────────────────────────────
def _human_route(handler, method, parts, query):
    if _sent_key(handler):
        raise OrgError(403, "agent_key", "An agent's key works on /api/org/agent/<tool> and /api/org/mcp only.")
    actor = model.person("page")
    table = {"GET": _GETS, "POST": _POSTS, "DELETE": _DELETES}.get(method, {})
    callee, values = _match(table, parts)
    special = tuple(parts) if len(parts) == 1 else (parts[0], "*") if len(parts) == 2 and parts[1] else ()
    reads = method == "GET"
    if callee is None and special not in ({("state",), ("stream",), ("files", "*")} if reads else {("files",)} if method == "POST" else ()):
        known = special in _SPECIAL or any(_match(other, parts)[0] for other in (_GETS, _POSTS, _DELETES))
        raise OrgError(405, "method_not_allowed", "This address does not take that method.") if known else \
            OrgError(404, "not_found", "There is no such address in Teams.")
    standing = _standing(handler)
    if not reads and not standing["can_manage"]:
        raise OrgError(403, "forbidden", FORBIDDEN)
    if standing["sign_in"] and parts != ["state"]:
        raise OrgError(403, "sign_in_needed", SIGN_IN)
    wanted = _q(query, "space") or "real"
    space = CTX.space("real" if parts == ["practice"] else wanted)
    if standing["can_manage"] and not space.store.available and parts != ["state"]:
        raise OrgError(503, "unavailable", space.store.problem)
    if callee is not None:
        handler._send_json({"ok": True, **(callee(space, actor, query, *values) if reads else callee(space, actor, handler, *values))})
    elif parts == ["state"]:
        handler._send_json({"ok": True, **_state(space, actor, handler)})
    elif parts == ["files"]:
        handler._send_json({"ok": True, **_upload(space, actor, handler, query)})
    elif parts == ["stream"]:
        space.store.require()
        header = handler.headers.get("Last-Event-ID")
        provider_hub.serve_sse(handler, [ORG_KEY], provider_hub.parse_since(header if header else _q(query, "since", "")),
                               hub=space.bus, client=provider_hub.stream_client(handler, query), slot=f"org-{space.name}",
                               browser=provider_hub.stream_browser(handler), share=("org", 1), glance=True)
    else:
        _download(space, actor, handler, parts[1], query)


def dispatch(handler, method, path, query=None):
    """Answer "/api/org/*". True when answered."""
    if not handles(path):
        return False
    parts = _parts(path)
    try:
        if _is_agent_route(parts):
            _agent_route(handler, method, parts, query)
        else:
            _human_route(handler, method, parts, query)
    except OrgError as exc:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else \
            {"Retry-After": str(exc.extra["retry_after"])} if "retry_after" in exc.extra else None
        handler._send_json(exc.payload(), exc.status, headers=headers)
    return True
