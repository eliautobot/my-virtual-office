"""What an agent can do in the company, and the reply block that does it without any tool installed.

One table (``TOOLS``) describes every tool once. MCP publishes its schemas (mcp.py), the HTTP route and the reply
block check arguments against the same ones, and all three end in ``Toolbox.call``, so an action means the same and
fails the same whichever way it arrives. The caller is always an actor made from a verified identity (the agent's own
key, or the agent whose run wrote the reply); nothing in the arguments can name another one.

A reply may end with one fenced block whose info string is ``mvo-actions`` (contract 8). ``parse`` is strict: a block
that is not exactly right does nothing at all and comes back as one plain sentence saying what was wrong. A block that
is quoted, indented as code, or shown inside a longer fence is text, never an action: an agent can talk about a
coworker's block without carrying it out.
"""

import base64
import binascii
import collections
import hashlib
import io
import json
import re
import time

from . import model
from .model import OrgError

BLOCK = "mvo-actions"
ACTIONS_MAX = 12
BLOCK_CHARS_MAX = 256 * 1024
FILE_TEXT_MAX = 200000
MEMORY_KINDS = ("decision", "fact", "howto")
NOTHING_TO_ADD = "nothing to add"
# Agents read and write "team"; the record says "branch", as the office did until 0.23.2. What an agent learned then still works.
_OLD_NAMES = {"team": "branch", "to_team": "to_branch"}
_TOLD = {"branch": "team", "branches": "teams", "from_branch": "from_team", "to_branch": "to_team", "company": "office"}
_KINDS = {"kind", "waiting_kind"}    # (fields whose value can be a kind of conversation, or of what a job waits on)
WAITS = tuple("team" if kind == "branch" else kind for kind in model.WAIT_KINDS)
_QUOTED_INFO = "quoted-actions"      # a block's info string where another agent reads it (defang)
_LIMIT = model.LIMITS_TEXT
PREVIEW = 500                        # characters of a text in a list; the whole of it is one more look away
OFFICE_WAIT_SEC = (0.5, 2.0, 5.0)    # a reply's actions while the record is busy


# ── schemas ──
def _text(what, limit, **more):
    return {"type": "string", "minLength": 1, "maxLength": limit, "description": what, **more}


def _ref(what):
    return _text(what, 200)


def _enum(what, values):
    return {"type": "string", "enum": list(values), "description": what}


def _object(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


_JOB = _ref("The job's id, as shown in your note or by look_around.")
_VERSION = {"type": "integer", "minimum": 1,
            "description": "The job version you last saw. With it, the call is refused if somebody changed the job in "
                           "the meantime; leave it out to act on the job as it is now."}

Tool = collections.namedtuple("Tool", "name title description schema read_only destructive idempotent")


def _tool(name, title, description, properties, required=(), read_only=False, destructive=False, idempotent=False):
    return Tool(name, title, description, _object(properties, required), read_only, destructive, idempotent)


TOOLS = collections.OrderedDict((tool.name, tool) for tool in (
    _tool("look_around", "Look around",
          "See the teams from where you sit: who works here, which teams there are and your open jobs. Give one of team, "
          "job or search to look closer at that instead.",
          {"team": _ref("A team's id: its people, duties and jobs."),
           "job": _ref("A job id: the whole job, with its goal, files and what it waits on."),
           "search": _text("Words to find in the jobs, conversations and memory you can see.", _LIMIT["query"])},
          read_only=True, idempotent=True),
    _tool("read_thread", "Read a conversation",
          "Read a conversation you are part of, newest messages last.",
          {"thread": _ref("The conversation's id."),
           "before": {"type": "integer", "minimum": 1, "description": "The 'next' of the page you read last, for older messages."},
           "limit": {"type": "integer", "minimum": 1, "maximum": 100, "description": "How many messages (default 30)."}},
          ("thread",), read_only=True, idempotent=True),
    _tool("send_message", "Send a message",
          "Say something to a coworker, your team, the people who run the office, or in a conversation you are in. Give "
          "exactly one of to or thread. Writing to one coworker, or mentioning them, asks for their attention; ordinary "
          "team talk is read later.",
          {"text": _text("What you want to say.", _LIMIT["message"]),
           "to": _ref("A coworker's key or your team's id (from look_around), a job's id, everyone, or human for the people who "
                      "run this office."),
           "thread": _ref("The id of a conversation you are in."),
           "mentions": {"type": "array", "maxItems": model.MENTIONS_MAX, "items": _ref("A coworker's key."),
                        "description": "Coworkers who should notice this message."},
           "reply_to": _ref("The id of the message you are answering."),
           "job": _ref("The job this is about.")},
          ("text",)),
    _tool("request_work", "Ask for work",
          "Ask a team or a coworker to take on a job. It is theirs once they accept it. Give exactly one of "
          "to_team or to_agent, and say what finished looks like.",
          {"title": _text("A short name for the job.", _LIMIT["title"]),
           "goal": _text("What is needed and why, with everything the other side has to know.", _LIMIT["goal"]),
           "done_when": _text("How both of you will know it is finished.", _LIMIT["done_when"]),
           "to_team": _ref("The team that should do it."),
           "to_agent": _ref("The coworker who should do it."),
           "duty": _text("The duty it belongs to, exactly as the team lists it.", _LIMIT["duty"]),
           "priority": _enum("How urgent it is.", model.PRIORITIES),
           "due": {"type": "integer", "minimum": 0, "description": "When it is needed, in Unix milliseconds."},
           "parent": _ref("The job this is a part of.")},
          ("title", "goal")),
    _tool("answer_work", "Answer a request",
          "Answer a job somebody asked you or your team to do: accept it, decline it with a reason, or ask a "
          "question first. A question leaves the request open.",
          {"job": _JOB, "answer": _enum("Your answer.", ("accept", "decline", "ask")),
           "note": _text("Your reason for declining, your question, or anything worth adding.", _LIMIT["reason"]),
           "version": _VERSION},
          ("job", "answer")),
    _tool("update_work", "Update your job",
          "Say where your job stands. working: you are on it. waiting: something else has to happen first (give "
          "waiting_kind and waiting_on). blocked or failed: say why in note. review: it is ready to be checked. "
          "done: it is finished (give result).",
          {"job": _JOB,
           "state": _enum("Where the job stands now.", ("working", "waiting", "blocked", "review", "done", "failed")),
           "note": _text("The reason, or a short word on progress.", _LIMIT["reason"]),
           "result": _text("What came out of it, complete enough to use without asking you.", _LIMIT["result"]),
           "waiting_kind": _enum("What kind of thing it waits on.", WAITS),
           "waiting_on": _ref("Who or what it waits on: a coworker's key, a team's id, or a time in Unix milliseconds. "
                              "Not needed for human, or for approval after ask_person."),
           "version": _VERSION},
          ("job", "state")),
    _tool("hand_off", "Hand a job over",
          "Offer a job you own to a coworker. It stays yours until they accept.",
          {"job": _JOB, "to": _ref("The coworker's key."),
           "note": _text("What they need to know to carry on.", _LIMIT["note"]), "version": _VERSION},
          ("job", "to")),
    _tool("answer_handoff", "Answer a handover",
          "Accept or turn down a job a coworker wants to hand over to you.",
          {"job": _JOB, "accept": {"type": "boolean", "description": "true to take the job, false to leave it with them."},
           "note": _text("A word to your coworker.", _LIMIT["note"])},
          ("job", "accept")),
    _tool("ask_person", "Ask a person",
          "Ask the people who run this office for a decision or an OK that you or a coworker cannot give: money, "
          "messages to the outside, anything you are not sure you may do. If your job cannot go on without it, also set "
          "it to waiting on approval.",
          {"title": _text("The question in one line.", _LIMIT["title"]),
           "detail": _text("What they need to know to decide.", _LIMIT["detail"]),
           "job": _ref("The job it is about.")},
          ("title",)),
    _tool("share_file", "Share a file",
          "Put a file with a job so everybody on it can use it. Give exactly one of text or base64.",
          {"job": _JOB, "name": _text("The file name.", _LIMIT["file_name"]), "mime": _text("Its type, for example text/markdown.", 120),
           "text": _text("The content of a text file.", FILE_TEXT_MAX),
           "base64": _text("The content of any other file, in base64.", FILE_TEXT_MAX)},
          ("job", "name")),
    _tool("get_file", "Open a shared file",
          "Read a file that belongs to a job you can see.",
          {"file": _ref("The file's id.")}, ("file",), read_only=True, idempotent=True),
    _tool("remember", "Remember for the team",
          "Keep something the whole team should know later: a decision, a fact, or how something is done.",
          {"kind": _enum("What it is.", MEMORY_KINDS), "text": _text("What to remember.", _LIMIT["memory"]),
           "job": _ref("The job it came from.")},
          ("kind", "text")),
    _tool("recall", "Recall team memory",
          "Read what your team and everyone decided and learned.",
          {"search": _text("Words to look for.", _LIMIT["query"]), "kind": _enum("Only this kind.", MEMORY_KINDS)},
          read_only=True, idempotent=True),
    _tool("confirm_orientation", "Confirm your place",
          "Answer an orientation note: repeat its code, your role here and who leads your team.",
          {"code": _text("The code in the orientation note.", 40),
           "role": _text("Your role here as the note gives it, or none.", _LIMIT["role"]),
           "lead": _text("Who leads your team, or none.", _LIMIT["role"])},
          ("code", "role", "lead"), idempotent=True),
))


# ── arguments ──
def _bad(message):
    return OrgError(400, "bad_arguments", message)


def _value(name, value, spec):
    kind = spec["type"]
    if kind == "string":
        if not isinstance(value, str):
            raise _bad(f"{name} must be text.")
        if "enum" in spec:
            if value not in spec["enum"]:
                raise _bad(f"{name} must be one of: {', '.join(spec['enum'])}.")
            return value
        if not value.strip():
            raise _bad(f"{name} is empty.")
        if len(value) > spec["maxLength"]:
            raise _bad(f"{name} is too long: {len(value)} characters, at most {spec['maxLength']}.")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise _bad(f"{name} must be true or false.")
        return value
    if kind == "integer":
        low, high = spec.get("minimum"), spec.get("maximum")
        if isinstance(value, bool) or not isinstance(value, int) or (low is not None and value < low) \
                or (high is not None and value > high):
            span = f" from {low} to {high}" if high is not None else f", {low} or more"
            raise _bad(f"{name} must be a whole number{span}.")
        return value
    if not isinstance(value, list):
        raise _bad(f"{name} must be a list.")
    if len(value) > spec["maxItems"]:
        raise _bad(f"{name} has too many entries: {len(value)}, at most {spec['maxItems']}.")
    return [_value(f"{name}[{index}]", item, spec["items"]) for index, item in enumerate(value)]


def check(name, args):
    """The arguments of tool ``name``, checked against its schema; OrgError in words the caller can act on.

    An optional argument given as null counts as left out: many clients fill every optional field that way. The names an
    agent may still know from before ("branch") are taken too."""
    tool = TOOLS.get(name) if isinstance(name, str) else None
    if tool is None:
        raise OrgError(404, "unknown_tool", f"There is no tool called {str(name)[:60]!r}. The tools are: {', '.join(TOOLS)}.")
    if not isinstance(args, dict):
        raise _bad(f"The arguments of {name} must be a JSON object.")
    properties, required = tool.schema["properties"], tool.schema["required"]
    for new, old in _OLD_NAMES.items():
        if new in properties and args.get(old) is not None:
            if args.get(new) is not None:
                raise _bad(f"{name} takes {new} once; {old} is its old name.")
            args = {**{key: value for key, value in args.items() if key not in (old, new)}, new: args[old]}
        elif new in properties:
            args = {key: value for key, value in args.items() if key != old}
    if "waiting_kind" in properties and args.get("waiting_kind") == "branch":
        args = {**args, "waiting_kind": "team"}
    unknown = [str(key)[:60] for key in args if key not in properties]
    if unknown:
        raise _bad(f"{name} does not take {', '.join(repr(key) for key in unknown[:5])}. "
                   f"It takes: {', '.join(properties)}.")
    missing = [key for key in required if args.get(key) is None]
    if missing:
        raise _bad(f"{name} needs {' and '.join(missing)}.")
    return {key: _value(key, value, properties[key]) for key, value in args.items() if value is not None}


def _recorded(args):
    """Checked arguments in the words of the record."""
    out = {_OLD_NAMES.get(key, key): value for key, value in args.items()}
    if out.get("waiting_kind") == "team":
        out["waiting_kind"] = "branch"
    return out


def told(value):
    """What a tool answers, in the words an agent reads everywhere else."""
    if isinstance(value, dict):
        return {_TOLD.get(key, key): "team" if key in _KINDS and item == "branch" else "everyone" if key == "kind" and item == "company" else told(item)
                for key, item in value.items()}
    return [told(item) for item in value] if isinstance(value, (list, tuple)) else value


def _exactly_one(name, args, *keys, shown=None):
    given = [key for key in keys if key in args]
    if len(given) != 1:
        raise _bad(f"{name} takes exactly one of {' or '.join(shown or keys)}.")
    return given[0]


# ── the reply block ──
Reply = collections.namedtuple("Reply", "message actions problem")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_LINE_BREAKS = re.compile(r"\r\n?|[\x0b\x0c\x1c-\x1e\x85\u2028\u2029]")


def _fences(lines):
    """The outermost fenced blocks as (first line, last line or None when never closed, info string)."""
    found, start, mark, info = [], None, "", ""
    for index, line in enumerate(lines):
        hit = _FENCE.match(line)
        if start is None:
            if hit and not (hit[1][0] == "`" and "`" in hit[2]):     # (inline code, not a fence)
                start, mark, info = index, hit[1], hit[2].strip()
        elif hit and hit[1][0] == mark[0] and len(hit[1]) >= len(mark) and not hit[2].strip():
            found.append((start, index, info))
            start = None
    if start is not None:
        found.append((start, None, info))
    return found


def _is_block(info):
    return BLOCK in info.lower().replace("_", "-")


def _strict_pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError(f"the name {key[:60]!r} is there twice")
        out[key] = value
    return out


def _no_constant(name):
    raise ValueError(f"{name} is not JSON")


def _load(body):
    """(value, problem) of a block's JSON."""
    try:
        return json.loads(body, object_pairs_hook=_strict_pairs, parse_constant=_no_constant), ""
    except json.JSONDecodeError as exc:
        return None, f"The block is not valid JSON: {exc.msg} at line {exc.lineno}, column {exc.colno}."
    except RecursionError:
        return None, "The block is not valid JSON: it is nested too deeply."
    except ValueError as exc:
        return None, f"The block is not valid JSON: {exc}."


def _actions(value):
    """(actions, problem): the block's list as [(tool name, checked arguments)], or what is wrong with it."""
    if not isinstance(value, dict) or set(value) != {"actions"} or not isinstance(value["actions"], list):
        return [], 'The block must hold one JSON object with only an "actions" list: {"actions":[{"do":"..."}]}.'
    if len(value["actions"]) > ACTIONS_MAX:
        return [], f"The block has {len(value['actions'])} actions; at most {ACTIONS_MAX} fit in one reply."
    out = []
    for number, item in enumerate(value["actions"], 1):
        if not isinstance(item, dict) or not isinstance(item.get("do"), str):
            return [], f'Action {number} must be a JSON object that names its tool in "do".'
        try:
            out.append((item["do"], check(item["do"], {key: arg for key, arg in item.items() if key != "do"})))
        except OrgError as exc:
            return [], f"Action {number}: {exc.message}"
    return out, ""


def _unmarked(info, body):
    """Whether a last block is an action block in all but its name: worth telling the agent, never carried out."""
    if info.lower() not in ("", "json"):
        return False
    value, problem = _load(body)
    return not problem and isinstance(value, dict) and set(value) == {"actions"} and isinstance(value["actions"], list) \
        and bool(value["actions"]) and all(isinstance(item, dict) and item.get("do") in TOOLS for item in value["actions"])


def parse(reply):
    """A reply as Reply(message, actions, problem). ``actions`` is empty whenever ``problem`` is not."""
    lines = _LINE_BREAKS.sub("\n", str(reply or "")).split("\n")
    fences = _fences(lines)
    blocks = [fence for fence in fences if _is_block(fence[2])]
    problem, actions = "", []
    if not blocks:
        last = fences[-1] if fences else None
        if last and last[1] is not None and not "".join(lines[last[1] + 1:]).strip() \
                and _unmarked(last[2], "\n".join(lines[last[0] + 1:last[1]])):
            blocks, problem = [last], f"The block at the end must be marked {BLOCK} right after the three backticks."
    elif len(blocks) > 1:
        problem = f"There were {len(blocks)} {BLOCK} blocks; a reply can have one, with every action in it."
    elif blocks[0][2] != BLOCK:
        problem = f"The block must be marked with exactly {BLOCK} right after the three backticks."
    elif blocks[0][1] is None:
        problem = "The block was never closed: it needs a last line with three backticks."
    elif "".join(lines[blocks[0][1] + 1:]).strip():
        problem = "The block must be the last thing in the reply; there was text after it."
    else:
        body = "\n".join(lines[blocks[0][0] + 1:blocks[0][1]])
        if len(body) > BLOCK_CHARS_MAX:
            problem = f"The block is too long: {len(body)} characters, at most {BLOCK_CHARS_MAX}."
        else:
            value, problem = _load(body)
            if not problem:
                actions, problem = _actions(value)
    drop = set()
    for start, end, _info in blocks:
        drop.update(range(start, len(lines) if end is None else end + 1))
    message = "\n".join(line for index, line in enumerate(lines) if index not in drop).strip()
    if message.strip(" \t\n.!\"'*_()").lower() == NOTHING_TO_ADD:
        message = ""
    return Reply(message, actions, problem)


_LINE = re.compile(r"[^\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]+")
_NAMED = re.compile(r"mvo[-_]actions", re.I)


def _rename(hit):
    line = hit[0]
    return _NAMED.sub(_QUOTED_INFO, line) if "```" in line or "~~~" in line else line


def defang(value):
    """What an agent reads that others wrote, with every action block in it renamed, so that copying a coworker's
    words into a reply can never carry out what they contain. Works through lists and objects."""
    if isinstance(value, str):
        return _LINE.sub(_rename, value) if _NAMED.search(value) else value
    if isinstance(value, dict):
        return {key: defang(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [defang(item) for item in value]
    return value


def summary():
    """The tools in one line each, for the orientation note (turns.py)."""
    lines = []
    for tool in TOOLS.values():
        required = tool.schema["required"]
        optional = [key for key in tool.schema["properties"] if key not in required]
        fields = ", ".join(required) + (f"{'; ' if required else ''}optional: {', '.join(optional)}" if optional else "")
        lines.append(f"- {tool.name} ({fields})")
    return lines


# ── carrying them out ──
Applied = collections.namedtuple("Applied", "done problem left results")


def _pick(row, *names):
    return {name: row[name] for name in names if row.get(name) not in (None, "", [], False)}


def _short(text):
    text = str(text or "")
    return text if len(text) <= PREVIEW else text[:PREVIEW] + "…"


def _job_line(job):
    return _pick(job, "id", "number", "title", "state", "from_kind", "from_id", "from_branch", "to_branch", "owner_kind", "owner",
                 "reviewer_kind", "reviewer", "waiting_kind", "waiting_on", "waiting_note", "duty", "priority", "due", "version", "thread",
                 "offer", "needs_ok", "needs_person")


def _person_line(person):
    return {"key": person["agent"], **_pick(person, "name", "role", "branch", "duties", "is_lead", "state", "paused", "presence")}


def _message_line(message, name):
    return {**_pick(message, "id", "author_kind", "author", "text", "mentions", "reply_to", "job", "thread", "at"),
            **({"name": name(message["author"])} if message["author_kind"] == model.AGENT else {}),
            **({"files": [file["name"] for file in message["meta"]["files"]]} if message["meta"].get("files") else {})}


class Toolbox:
    """The tools, for whoever holds a verified agent identity. ``orientation`` is onboarding.Onboarding."""

    def __init__(self, service, orientation, sleep=time.sleep):
        self.service = service
        self.orientation = orientation
        self._sleep = sleep

    def call(self, actor, name, args, request_id=None):
        """One tool call; a dict, or OrgError. ``request_id``: the same one from the same agent is carried out once."""
        args = check(name, args)
        if not model.check_actor(actor).is_agent:
            raise OrgError(403, "agent_only", "These tools are for the agents who work here.")
        return defang(told(getattr(self, f"_{name}")(actor, _recorded(args), request_id)))

    def http(self, actor, name, body):
        """POST /api/org/agent/<tool>: the arguments, with an optional ``requestId`` of the agent's own."""
        args = dict(body)
        request = args.pop("requestId", None)
        if request is not None and not (isinstance(request, str) and 1 <= len(request) <= 100):
            raise _bad("requestId must be a text of at most 100 characters.")
        # (kept apart from the ids the office makes for reply blocks)
        return self.call(actor, name, args, None if request is None else f"http:{request}")

    def apply(self, actor, items, request):
        """The actions of one reply in their order, up to the first that fails: later ones may build on it. ``request``
        makes their request ids, so the same reply carried out again changes nothing."""
        done, results = [], []
        for number, (name, args) in enumerate(items, 1):
            try:
                results.append(self.patient(self.call, actor, name, args, f"{request}:{number}"))
            except OrgError as exc:
                if exc.status >= 500:
                    raise                    # (the office's own trouble: nothing the agent could correct)
                return Applied(done, f"Action {number} ({name}): {exc.message}", [item[0] for item in items[number - 1:]], results)
            done.append(name)
        return Applied(done, "", [], results)

    def patient(self, func, *args, **more):
        """``func(*args)``, again after a moment while the record is busy: an agent's answer is worth the wait."""
        for wait in OFFICE_WAIT_SEC:
            try:
                return func(*args, **more)
            except OrgError as exc:
                if exc.code not in ("busy", "not_saved"):
                    raise
            self._sleep(wait)
        return func(*args, **more)

    # ── looking ──
    def _look_around(self, actor, args, _request):
        if len(args) > 1:
            _exactly_one("look_around", args, "branch", "job", "search", shown=("team", "job", "search"))
        if "job" in args:
            job = self.service.job(actor, args["job"])
            view = {**_job_line(job), **_pick(job, "goal", "done_when", "result", "reason", "parent", "participants", "moves", "children")}
            view["files"] = [_pick(row, "id", "name", "mime", "size", "by") for row in job["files"]]
            view["questions"] = [_pick(row, "id", "title", "state", "answer") for row in job["approvals"] if row["kind"] == "question"]
            return {"job": view}
        if "branch" in args:
            branch = self.service.branch(actor, args["branch"])
            view = _pick(branch, "id", "name", "purpose", "duties", "lead", "accepts", "autonomy", "review", "you_may_ask", "thread", "health")
            view["people"] = [_person_line(person) for person in branch["members"]]
            if "jobs" in branch:
                view["jobs"] = [_job_line(job) for job in branch["jobs"]]
            return {"branch": view}
        if "search" in args:
            found, name = self.service.search(actor, args["search"]), self.service.office().name
            return {"jobs": [_job_line(job) for job in found["jobs"]],
                    "messages": [{**_message_line(row, name), "text": _short(row["text"])} for row in found["messages"]],
                    "memory": [_pick(row, "id", "kind", "text", "source_job", "created") for row in found["memory"]],
                    "files": found["files"], "people": [_person_line(person) for person in found["members"]]}
        seen, office = self.service.overview(actor), self.service.directory(actor)
        return {"company": seen["company"], "you": _person_line(seen["me"]), "jobs": [_job_line(job) for job in seen["jobs"][:100]],
                "branches": [_pick(branch, "id", "name", "purpose", "duties", "lead", "you_may_ask") for branch in office["branches"]],
                "people": [_person_line(person) for person in office["members"]]}

    def _read_thread(self, actor, args, _request):
        page = self.service.thread(actor, args["thread"], args.get("before"), args.get("limit", 30))
        name = self.service.office().name
        return {"thread": _pick(page["thread"], "id", "kind", "branch", "job", "parties", "paused"), "next": page["next"],
                "messages": [_message_line(row, name) for row in page["messages"]]}

    # ── talking ──
    def _send_message(self, actor, args, request):
        if not {"to", "thread"} & set(args) and "job" in args:
            to = args["job"]
        else:
            to = args[_exactly_one("send_message", args, "to", "thread")]
        sent = self.service.post(actor, to, args["text"], args.get("mentions"), args.get("reply_to"), args.get("job"), request)
        return _pick(sent, "id", "thread", "woke", "not_woken")

    def _ask_person(self, actor, args, request):
        return _pick(self.service.ask_human(actor, args.get("job"), args["title"], args.get("detail", ""), request), "id", "title", "state", "job")

    # ── jobs ──
    @staticmethod
    def _changed(job):
        return {"job": _job_line(job), **_pick(job, "notices", "route", "moves")}

    def _request_work(self, actor, args, request):
        _exactly_one("request_work", args, "to_branch", "to_agent", shown=("to_team", "to_agent"))
        return self._changed(self.service.request_job(actor, args, request))

    def _answer_work(self, actor, args, request):
        note = args.get("note", "")
        if args["answer"] == "ask":
            if not note:
                raise _bad("Put your question in note.")
            asked = self.service.ask_about(actor, args["job"], note, request)
            return {"asked": _pick(asked.get("message") or asked["approval"], "id", "thread", "woke", "not_woken", "state")}
        to = "accepted" if args["answer"] == "accept" else "declined"
        return self._changed(self.service.move_job(actor, args["job"], to, {"version": args.get("version"), "reason": note}, request))

    def _update_work(self, actor, args, request):
        state, note, options = args["state"], args.get("note", ""), {"version": args.get("version")}
        if state == "waiting":
            if "waiting_kind" not in args:
                raise _bad(f"Say what the job waits on: waiting_kind is one of {', '.join(WAITS)}.")
            on = args.get("waiting_on")
            if args["waiting_kind"] == "time":
                if not (on and on.isascii() and on.isdigit() and len(on) < 17):
                    raise _bad("For waiting_kind time, waiting_on is a time in Unix milliseconds.")
                on = int(on)
            options["waiting"] = {"kind": args["waiting_kind"], "on": on, "note": note}
        else:
            if "waiting_kind" in args or "waiting_on" in args:
                raise _bad("waiting_kind and waiting_on belong to the state waiting.")
            options["reason"] = note
        if "result" in args:
            options["result"] = args["result"]
        return self._changed(self.service.move_job(actor, args["job"], state, options, request))

    def _hand_off(self, actor, args, request):
        return self._changed(self.service.handoff(actor, args["job"], args["to"], args.get("note", ""), args.get("version"), request))

    def _answer_handoff(self, actor, args, request):
        return self._changed(self.service.answer_handoff(actor, args["job"], args["accept"], args.get("note", ""), request))

    # ── files and memory ──
    def _share_file(self, actor, args, request):
        if _exactly_one("share_file", args, "text", "base64") == "text":
            data = args["text"].encode("utf-8", "replace")
        else:
            try:
                data = base64.b64decode("".join(args["base64"].split()), validate=True)
            except (binascii.Error, ValueError):
                raise _bad("base64 is not valid base64.") from None
        mime = args.get("mime") or ("text/plain" if "text" in args else "application/octet-stream")
        # (the same file from the same agent is one file: a reply carried out again must not leave a second copy)
        mine = (actor.id, hashlib.sha256(data).hexdigest(), args["name"])
        file = next((row for row in self.service.job(actor, args["job"])["files"] if (row["by"], row["sha256"], row["name"]) == mine), None) \
            or self.service.share_file(actor, args["job"], args["name"], mime, io.BytesIO(data), len(data))
        return _pick(file, "id", "job", "name", "mime", "size")

    def _get_file(self, actor, args, _request):
        file, stream = self.service.open_file(actor, args["file"])
        with stream:
            if file["size"] > FILE_TEXT_MAX:
                raise OrgError(413, "too_large", f"This file has {file['size']} bytes, too many to hand over here (at most {FILE_TEXT_MAX}). "
                                                 "Ask whoever shared it for the part you need.")
            data = stream.read()
        out = _pick(file, "id", "job", "name", "mime", "size", "by")
        try:
            return {**out, "text": data.decode("utf-8")}
        except UnicodeDecodeError:
            return {**out, "base64": base64.b64encode(data).decode("ascii")}

    def _remember(self, actor, args, request):
        return _pick(self.service.remember(actor, args["text"], args["kind"], None, args.get("job"), request), "id", "kind", "branch")

    def _recall(self, actor, args, _request):
        rows = self.service.recall(actor, args.get("search", ""), None, args.get("kind"))["memory"]
        return {"memory": [_pick(row, "id", "kind", "text", "branch", "source_job", "by", "created") for row in rows]}

    # ── orientation ──
    def _confirm_orientation(self, actor, args, _request):
        return self.orientation.confirm(actor, args["code"], args["role"], args["lead"])
