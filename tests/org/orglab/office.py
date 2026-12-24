"""The organization routes as the contract describes them, for tests that know nothing of the implementation.

The contract fixes routes, rules, states and errors. It leaves some names open (a body's or a tool's exact argument
names, whether a job comes wrapped). This file is the only place that bends for them, and only this far:

* a request is offered in the few spellings the contract allows; the next spelling is tried only when the office answers
  that it does not know (or misses) a field, or not that method. The one that worked is remembered;
* a tool's arguments are named after its own inputSchema (MCP tools/list), as any real agent would do;
* a value is read under its contract name or that name in camelCase.

Rules never bend: a wrong status, state or missing answer fails. A gap no spelling closes raises ContractGap, a failure
that says what was tried.
"""

import http.client
import json
import queue
import re
import socket
import threading
import time
import urllib.parse

KEY = re.compile(r"\bmvo_agent_[A-Za-z0-9_-]{8,}")
STATES = ("requested", "accepted", "working", "waiting", "review", "blocked", "done", "declined", "failed", "cancelled")
MOVES = {
    "requested": {"accepted", "declined", "cancelled"},
    "accepted": {"working", "waiting", "blocked", "declined", "cancelled"},
    "working": {"waiting", "review", "blocked", "done", "failed", "cancelled"},
    "waiting": {"working", "blocked", "failed", "cancelled"},
    "review": {"done", "working", "cancelled"},
    "blocked": {"working", "waiting", "failed", "cancelled"},
    "failed": {"working", "cancelled"},
    "done": set(), "declined": set(), "cancelled": set(),
}
TOOLS = ("look_around", "read_thread", "send_message", "request_work", "answer_work", "update_work", "hand_off",
         "answer_handoff", "ask_person", "share_file", "get_file", "remember", "recall", "confirm_orientation")
BODY_MAX = 256 * 1024


JOB_FIELDS = ("number", "title", "goal", "done_when", "from_kind", "from_id", "from_branch", "to_branch", "owner", "reviewer", "state",
              "waiting_kind", "waiting_on", "waiting_note", "priority", "due", "parent", "step", "result", "version", "closed")


class ContractGap(AssertionError):
    """The office could not be used in any way the contract allows."""


def camel(name):
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def val(row, name, default=None):
    """``row[name]`` under its contract name, in camelCase, or for waiting_* inside a waiting object."""
    for spelled in (name, camel(name)):
        if isinstance(row, dict) and spelled in row:
            return row[spelled]
    if name.startswith("waiting_") and isinstance(row, dict) and isinstance(row.get("waiting"), dict):
        return row["waiting"].get(name[len("waiting_"):], default)
    return default


def one(body, name):
    """The object ``name`` of an answer: wrapped under its name, or the answer itself when it carries the id."""
    if isinstance(body, dict):
        if isinstance(body.get(name), dict):
            return body[name]
        if isinstance(body.get("result"), dict):
            return one(body["result"], name)
        if "id" in body:
            return body
    raise ContractGap(f"no {name} in the answer {json.dumps(body)[:400]}")


def many(body, name):
    """The list ``name`` of an answer."""
    if isinstance(body, list):
        return body
    for spelled in (name, camel(name), "items", "rows", "results"):
        if isinstance(body, dict) and isinstance(body.get(spelled), list):
            return body[spelled]
    raise ContractGap(f"no list of {name} in the answer {json.dumps(body)[:400]}")


class Reply:
    def __init__(self, status, headers, raw):
        self.status, self.headers, self.raw = status, headers, raw
        try:
            self.body = json.loads(raw) if raw else None
        except ValueError:
            self.body = None

    @property
    def code(self):
        """The error's code, wherever the answer puts it ({error: code} or {error: {code}})."""
        error = self.body.get("error") if isinstance(self.body, dict) else None
        return error.get("code") if isinstance(error, dict) else error

    @property
    def message(self):
        if not isinstance(self.body, dict):
            return self.raw.decode("utf-8", "replace")
        error = self.body.get("error")
        return str(self.body.get("message") or (error.get("message") if isinstance(error, dict) else error) or "")

    def __repr__(self):
        return f"<{self.status} {self.raw[:300]!r}>"


class Office:
    """One caller of the office: a person at this machine, or whoever the given headers make it."""

    def __init__(self, url, headers=None):
        self.url = url.rstrip("/")
        parts = urllib.parse.urlsplit(self.url)
        self.host, self.port = parts.hostname, parts.port
        self.headers = dict(headers or {})
        self._spelling = {}

    def send(self, method, path, body=None, headers=None, raw=None, timeout=60):
        """One request exactly as given. ``raw`` bytes go out untouched; ``body`` as JSON."""
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        connection = http.client.HTTPConnection(self.host, self.port, timeout=timeout)
        try:
            sent = {"Content-Type": "application/json"} if data is not None else {}
            connection.request(method, path, body=data, headers={**sent, **self.headers, **(headers or {})})
            reply = connection.getresponse()
            return Reply(reply.status, dict(reply.getheaders()), reply.read())
        finally:
            connection.close()

    def get(self, route, **query):
        tail = "?" + urllib.parse.urlencode(query) if query else ""
        reply = self.send("GET", "/api/org/" + route + tail)
        if reply.status != 200:
            raise ContractGap(f"GET /api/org/{route}{tail} answered {reply}")
        return reply.body

    def offer(self, name, variants):
        """The first variant (method, route, body) whose spelling the office knows. The answer may still be a refusal."""
        order = list(range(len(variants)))
        if name in self._spelling:
            order.insert(0, order.pop(self._spelling[name]))
        tried = []
        for index in order:
            method, route, body = variants[index]
            reply = self.send(method, "/api/org/" + route, body)
            if reply.status == 405 or (reply.status == 400 and _about_a_name(reply, body)):
                tried.append(f"{method} {route} {json.dumps(body)[:200]} -> {reply}")
                continue
            self._spelling[name] = index
            return reply
        raise ContractGap(f"{name}: no spelling was understood:\n  " + "\n  ".join(tried))

    # ── what a person does ──
    def set_branch(self, branch, **patch):
        route = "branches/" + urllib.parse.quote(branch, safe="")
        return self.offer("set_branch", [("POST", route, patch), ("PUT", route, patch)])

    def set_member(self, agent, **patch):
        route = "members/" + urllib.parse.quote(agent, safe="")
        return self.offer("set_member", [("POST", route, patch), ("PUT", route, patch)])

    def member(self, agent):
        return one(self.get("members/" + urllib.parse.quote(agent, safe="")), "member")

    def invite(self, agent):
        return self.offer("invite", [("POST", "invites", body) for body in ({"agent": agent}, {"agents": [agent]}, {"key": agent})])

    def request(self, request_id=None, **job):
        plain = {**job, **({"requestId": request_id} if request_id else {})}
        snake = {**job, **({"request_id": request_id} if request_id else {})}
        return self.offer("request_job", [("POST", "jobs", plain), ("POST", "jobs", {camel(k): v for k, v in plain.items()}),
                                          ("POST", "jobs", snake)])

    def job(self, job_id):
        return one(self.get("jobs/" + job_id), "job")

    def facts(self, job_id):
        """The job's own record (contract 3) and its moves: what a refused request must leave as it was. (Its deliveries
        move on by themselves meanwhile.)"""
        job = self.job(job_id)
        return {name: val(job, name) for name in JOB_FIELDS}, [e["seq"] for e in self.events(job_id) if e["type"] in ("org.job", "org.handoff")]

    def events(self, job_id, after=0):
        return many(self.get(f"jobs/{job_id}/events", after=after), "events")

    def move(self, job_id, to, version=None, reason=None, result=None, waiting=None, request_id=None):
        version = val(self.job(job_id), "version") if version is None else version
        base = {"to": to, "version": version}
        base.update({k: v for k, v in (("reason", reason), ("result", result), ("requestId", request_id)) if v is not None})
        route = f"jobs/{job_id}/move"
        if waiting is None:
            return self.offer("move", [("POST", route, base)])
        kind, target, note = waiting
        return self.offer("move_waiting", [
            ("POST", route, {**base, "waiting": {"kind": kind, "on": target, "note": note}}),
            ("POST", route, {**base, "waiting_kind": kind, "waiting_on": target, "waiting_note": note}),
            ("POST", route, {**base, "waitingKind": kind, "waitingOn": target, "waitingNote": note})])

    def handoff(self, job_id, to, note="", version=None):
        version = val(self.job(job_id), "version") if version is None else version
        return self.offer("handoff", [("POST", f"jobs/{job_id}/handoff", {"to": to, "note": note, "version": version})])

    def takeover(self, job_id, to, version=None):
        version = val(self.job(job_id), "version") if version is None else version
        return self.offer("takeover", [("POST", f"jobs/{job_id}/takeover", {"to": to, "version": version})])

    def say(self, text, to=None, thread=None, request_id=None, **more):
        body = {"text": text, **more, **({"requestId": request_id} if request_id else {})}
        if thread:
            return self.offer("say_thread", [("POST", "messages", {**body, "thread": thread})])
        return self.offer("say_to", [("POST", "messages", {**body, "to": target}) for target in (
            to, {"agent": to}, {"kind": "agent", "id": to})] + [("POST", "messages", {**body, "to_agent": to})])

    def answer(self, approval_id, approved, note=""):
        return self.offer("answer_approval", [("POST", f"approvals/{approval_id}", {"approved": approved, "note": note})])

    def pause(self, paused):
        return self.offer("pause", [("POST", "pause", {"paused": paused})])

    def resolve(self, delivery_id, choice):
        """``choice``: the words for the person's decision about an uncertain delivery, best first."""
        return self.offer("resolve_" + choice[0], [("POST", f"deliveries/{delivery_id}/resolve", {name: word})
                                                   for name in ("action", "resolution", "as", "state", "answer") for word in choice])

    def deliveries(self, agent=None):
        rows = many(self.get("deliveries"), "deliveries")
        return [row for row in rows if agent is None or row.get("agent") == agent]

    def files(self, job_id):
        """A job's files as a person sees them: on the job's own page, or in the list of files."""
        found = _find_list(self.get("jobs/" + job_id), "files")
        return many(self.get("files", job=job_id), "files") if found is None else found

    def file_bytes(self, file_id):
        reply = self.send("GET", "/api/org/files/" + file_id)
        assert reply.status == 200, reply
        return reply.raw

    def approvals(self, job_id=None):
        """Open questions for a person, from the state every page starts with (or the overview)."""
        for route in ("state", "overview"):
            found = _find_list(self.get(route), "approvals")
            if found is not None:
                return [row for row in found if job_id is None or row.get("job") == job_id]
        raise ContractGap("neither /api/org/state nor /api/org/overview lists the approvals a person has to answer")


def _about_a_name(reply, body):
    """Is this 400 about the spelling: does it call a field we sent unknown (contract 7: "refused with their name"), or
    tell which words a field takes? Any other refusal is the office's answer."""
    said = json.dumps(reply.body)
    names = set(re.findall(r"[A-Za-z_]+", said)) & set(body or {})
    return bool(names) and bool(re.search(r"unknown|must be one of", said, re.I))


def _find_list(value, name):
    if isinstance(value, dict):
        for spelled in (name, camel(name)):
            if isinstance(value.get(spelled), list):
                return value[spelled]
        for item in value.values():
            found = _find_list(item, name)
            if found is not None:
                return found
    return None


# ── an agent's own door ──
_NAMES = {
    "job": ("job", "job_id", "jobId", "id"), "thread": ("thread", "thread_id", "threadId", "id"),
    "answer": ("answer", "decision", "response", "action"), "state": ("state", "to", "status"),
    "reason": ("reason", "note", "message", "text", "question"), "note": ("note", "message", "text", "reason"),
    "result": ("result", "summary", "text"), "text": ("text", "message", "body"),
    "to": ("to", "agent", "to_agent", "toAgent"), "to_branch": ("to_branch", "toBranch", "branch", "to"),
    "to_agent": ("to_agent", "toAgent", "agent", "to"), "title": ("title",), "goal": ("goal",),
    "done_when": ("done_when", "doneWhen"), "duty": ("duty",), "detail": ("detail", "details", "text"),
    "name": ("name", "filename"), "content": ("content", "text", "data"), "file": ("file", "file_id", "fileId", "id"),
    "accept": ("accept", "accepted", "answer"), "kind": ("kind",), "query": ("q", "query", "search", "text"),
    "version": ("version",), "request_id": ("requestId", "request_id"), "code": ("code",), "role": ("role",), "lead": ("lead",),
}


class Agent:
    """An agent with its own key, over HTTP (default) or MCP. It is what a lab agent could do itself."""

    def __init__(self, url, key, name=""):
        self.office = Office(url, {"Authorization": "Bearer " + key})
        self.name, self._schemas, self._rpc = name, None, 0

    def rpc(self, method, params=None, notify=False):
        self._rpc += 1
        body = {"jsonrpc": "2.0", "method": method, "params": params or {}, **({} if notify else {"id": self._rpc})}
        return self.office.send("POST", "/api/org/mcp", body, headers={
            "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"})

    def rpc_result(self, method, params=None):
        """The JSON-RPC answer, sent as plain JSON or as one SSE message (Streamable HTTP allows both)."""
        reply = self.rpc(method, params)
        body = reply.body
        if body is None and reply.raw:
            lines = [line[5:] for line in reply.raw.decode().splitlines() if line.startswith("data:")]
            body = json.loads("".join(lines))
        if reply.status != 200 or not isinstance(body, dict) or ("result" not in body and "error" not in body):
            raise ContractGap(f"MCP {method} answered {reply}")
        return body

    def schemas(self):
        if self._schemas is None:
            body = self.rpc_result("tools/list")
            if "result" not in body:
                raise ContractGap(f"MCP tools/list answered {body}")
            self._schemas = {tool["name"]: tool.get("inputSchema") or {} for tool in body["result"]["tools"]}
        return self._schemas

    def named(self, tool, **meaning):
        """The arguments under the names the tool's own schema uses."""
        schema = self.schemas().get(tool)
        if schema is None:
            raise ContractGap(f"the office offers no tool {tool}; it offers {sorted(self.schemas())}")
        known, taken, out = schema.get("properties") or {}, set(), {}
        waiting = meaning.pop("waiting", None)
        if waiting:
            parts = dict(zip(("kind", "on", "note"), waiting))
            if "waiting" in known:
                out["waiting"] = parts
            else:
                for part, value in parts.items():
                    names = (f"waiting_{part}", camel(f"waiting_{part}"), *(("note", "reason") if part == "note" else ()))
                    spelled = next((n for n in names if n in known), None)
                    if spelled is None:
                        raise ContractGap(f"tool {tool} cannot say what a job waits on ({part}): it takes {sorted(known)}")
                    out[spelled] = value
            taken.update(out)
        for name, value in meaning.items():
            spelled = next((n for n in _NAMES[name] if n in known and n not in taken), None)
            if spelled is None:
                if name in ("version", "request_id"):   # (a tool may work out the version itself)
                    continue
                raise ContractGap(f"tool {tool} has no argument for {name}: it takes {sorted(known)}")
            taken.add(spelled)
            out[spelled] = value
        return out

    def action(self, tool, **meaning):
        """The same call as one entry of an mvo-actions block."""
        return {"do": tool, **self.named(tool, **meaning)}

    def http(self, tool, args):
        return self.office.send("POST", "/api/org/agent/" + tool, args)

    def do(self, tool, **meaning):
        return self.http(tool, self.named(tool, **meaning))

    def mcp(self, tool, args):
        """(refused, text or structured result) of a tools/call."""
        body = self.rpc_result("tools/call", {"name": tool, "arguments": args})
        if "error" in body:
            return True, body["error"]
        result = body["result"]
        if result.get("structuredContent") is not None:
            return bool(result.get("isError")), result["structuredContent"]
        text = "".join(part.get("text", "") for part in result.get("content") or [] if part.get("type") == "text")
        try:
            return bool(result.get("isError")), json.loads(text)
        except ValueError:
            return bool(result.get("isError")), text


def parties(thread):
    """Who a direct thread is between: the keys of its two sides (a side may be written as kind:key)."""
    return {str(thread.get(side) or "").split(":", 1)[-1] for side in ("a", "b")} - {""}


# ── the stream ──
def kind(frame):
    """A frame's event type: in the event of the office's usual envelope, or (a resync) on the frame itself."""
    return (frame.get("event") or frame).get("type")


class Stream:
    """One open page: /api/org/stream read on its own thread. ``frames`` holds what arrived, in order."""

    def __init__(self, office, page, since=None, path="/api/org/stream", start=True):
        self.office, self.page, self.path, self.since = office, page, path, since
        self.frames, self.status, self.headers = [], None, {}
        self.arrived, self.closed = queue.Queue(), threading.Event()
        self._socket = None
        if start:
            self.open()

    def open(self, timeout=15):
        query = {"client": self.page, **({"since": self.since} if self.since is not None else {})}
        self._socket = socket.create_connection((self.office.host, self.office.port), timeout=timeout)
        extra = "".join(f"{k}: {v}\r\n" for k, v in self.office.headers.items())
        self._socket.sendall((f"GET {self.path}?{urllib.parse.urlencode(query)} HTTP/1.1\r\nHost: {self.office.host}:"
                              f"{self.office.port}\r\nAccept: text/event-stream\r\n{extra}\r\n").encode())
        reader = self._socket.makefile("rb")
        self.status = int(reader.readline().split()[1])
        while (line := reader.readline().strip()):
            name, _, value = line.decode("latin-1").partition(":")
            self.headers[name.lower()] = value.strip()
        if self.status == 200:
            self._socket.settimeout(None)
            threading.Thread(target=self._read, args=(reader,), daemon=True).start()
        else:
            self.close()
        return self

    def _read(self, reader):
        try:
            for line in reader:
                if line.startswith(b"data:"):
                    frame = json.loads(line[5:])
                    self.frames.append(frame)
                    self.arrived.put((time.monotonic(), frame))
        except (OSError, ValueError):
            pass   # (the office or this test closed the stream: `closed` says so)
        finally:
            self.closed.set()

    def wait(self, want, timeout=30):
        """The first frame (already there or still to come) for which ``want(frame)`` holds."""
        deadline, seen = time.monotonic() + timeout, 0
        while True:
            for frame in self.frames[seen:]:
                seen += 1
                if want(frame):
                    return frame
            if time.monotonic() > deadline:
                raise AssertionError(f"no such frame in {timeout} s; types seen: {[kind(f) for f in self.frames][-30:]}")
            time.sleep(0.05)

    def close(self):
        if self._socket is not None:
            try:
                self._socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass   # (already closed by the office)
            self._socket.close()


def until(what, check, timeout=60, pause=0.3):
    """The first true answer of ``check()``; fails with ``what`` and the last answer when time is up."""
    deadline, last = time.monotonic() + timeout, None
    while time.monotonic() < deadline:
        last = check()
        if last:
            return last
        time.sleep(pause)
    raise AssertionError(f"{what} did not happen in {timeout} s (last answer: {last!r})")
