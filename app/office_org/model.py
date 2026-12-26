"""Rules of the organization layer as pure functions (docs/dev/ORGANIZATION-CONTRACT.md sections 4 and 5).

Nothing here reads a clock, a database or an injected callable: every rule takes plain values and answers
plain values or raises OrgError. store.py keeps the record, service.py joins the two.

Rows are dicts with the column names of the contract (section 3), so the same names are used in the
database, in Python and in the JSON the page and the agents read.
"""

import re
from typing import NamedTuple

HUMAN, AGENT, SYSTEM = "human", "agent", "system"
ACTOR_KINDS = (HUMAN, AGENT, SYSTEM)
# The office has one passcode, not accounts: every signed-in person is the office owner.
OWNER_ID = "owner"

DAY_MS = 86400000
HOUR_MS = 3600000


class OrgError(Exception):
    """A refusal a person or an agent can act on: HTTP status, short code, plain sentence."""

    def __init__(self, status, code, message, **extra):
        super().__init__(message)
        self.status = int(status)
        self.code = str(code)
        self.message = str(message)
        self.extra = extra

    def payload(self):
        return {"ok": False, "error": self.code, "message": self.message, **self.extra}


class Actor(NamedTuple):
    """Who acts. Made by routes, mcp and delivery from a verified identity, never from a request body."""
    kind: str
    id: str
    via: str = ""

    @property
    def is_person(self):
        return self.kind == HUMAN

    @property
    def is_agent(self):
        return self.kind == AGENT


# An actor whose words are the answer to a turn the office gave (delivery.py). The office asked for them: they are never
# refused because the agent wrote much or was paused meanwhile, and their request ids are the office's own.
REPLY = "reply"


def person(via="page"):
    return Actor(HUMAN, OWNER_ID, via)


def agent_actor(key, via):
    return Actor(AGENT, str(key), via)


OFFICE = Actor(SYSTEM, "office", "office")


def check_actor(actor):
    """The actor itself, or 403 for anything that was not made by this package."""
    if not isinstance(actor, Actor) or actor.kind not in ACTOR_KINDS or not isinstance(actor.id, str) or not actor.id:
        raise OrgError(403, "bad_actor", "The office could not tell who is asking.")
    return actor


def require_person(actor, what):
    if not check_actor(actor).is_person:
        raise OrgError(403, "person_only", f"Only a person can {what}.")
    return actor


# ── text and values ──────────────────────────────────────────────────────
LIMITS_TEXT = {"title": 160, "goal": 20000, "done_when": 20000, "result": 20000, "message": 12000, "duty": 60,
               "memory": 2000, "reason": 2000, "note": 2000, "role": 160, "purpose": 2000, "name": 120,
               "detail": 12000, "query": 200, "file_name": 180}
DUTIES_MAX = 40
MENTIONS_MAX = 20
STEPS_MAX = 20
ACCEPT_LIST_MAX = 200
# Everything another program may read as the end of a line becomes one plain line break.
BREAKS = re.compile(r"\r\n?|[\x0b\x0c\x1c-\x1e\x85\u2028\u2029]")
# What a reader cannot see: control characters, broken halves of characters, marks that turn the direction of text around
# (a name or a request could look like another one) and invisible characters that can carry words nobody sees. Kept are the
# invisible ones that writing needs, only where it needs them: a joiner after a letter or an emoji (Persian, Hindi, families
# of emoji), one variation selector after what it varies, and the three flags that are spelled with tag characters.
_UNSEEN = ("\x00-\x08\x0e-\x1b\x1f\x7f-\x84\x86-\x9f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u202a-\u202e"
           "\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\ud800-\udfff\U0001d173-\U0001d17a")
_SELECTORS = "\ufe00-\ufe0f\U000e0100-\U000e01ef"
_BARE = f"\x00-\x7f\\s\u200c\u200d{_UNSEEN}"       # (nothing here takes a joiner)
_TAGGED = "|".join("".join(chr(0xE0000 + ord(char)) for char in region) for region in ("gbeng", "gbsct", "gbwls"))
HIDDEN = re.compile(
    f"(?P<flag>\U0001f3f4(?:{_TAGGED})\U000e007f)|[{_UNSEEN}\U000e0000-\U000e007f]"
    f"|(?<![^{_BARE}])[\u200c\u200d]|(?<![^{_BARE}{_SELECTORS}])(?<![0-9#*])[{_SELECTORS}]")


def visible(text):
    """``text`` with ``\\n`` as its only line break and nothing in it that a reader would not see. The one rule for what is
    saved (clean_text) and for what a note shows (turns.py)."""
    return HIDDEN.sub(lambda found: found["flag"] or "", BREAKS.sub("\n", text))


def clean_text(value, field, *, limit=None, lines=True, required=False):
    """``value`` with only what a reader sees (visible), or OrgError: not text, too long, or missing.

    Text is never cut silently: a person or an agent hears that it is too long. ``lines`` keeps line breaks
    and tabs; without it every run of white space becomes one space (titles, names, labels)."""
    limit = limit or LIMITS_TEXT[field]
    label = field.replace("_", " ")
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise OrgError(400, "invalid", f"The {label} must be text.", field=field)
    if len(value) > limit * 8:    # (before any work on it)
        raise OrgError(400, "too_long", f"The {label} is longer than {limit} characters.", field=field)
    text = visible(value)
    text = text.strip() if lines else " ".join(text.split())
    if len(text) > limit:
        raise OrgError(400, "too_long", f"The {label} is longer than {limit} characters.", field=field)
    if required and not text:
        raise OrgError(400, "missing", f"The {label} is missing.", field=field)
    return text


FILES_MAX = 10                  # files that go with one message, and with one turn


def clean_files(value):
    """Files of the office's Library that go with a message: [{id, name, mime, size}]. The office's provider layer looks at the
    file itself when it is sent on; here only what a reader sees of it is kept."""
    if value in (None, []):
        return []
    if not isinstance(value, list) or len(value) > FILES_MAX:
        raise OrgError(400, "invalid", f"files must be a list of at most {FILES_MAX}.", field="files")
    out = []
    for one in value:
        ident, size = (one.get("id"), one.get("size")) if isinstance(one, dict) else (None, None)
        if isinstance(ident, bool) or not isinstance(ident, int) or not 0 < ident < 2 ** 53:
            raise OrgError(400, "invalid", "Every file needs its id from the office's Library.", field="files")
        if ident not in {known["id"] for known in out}:
            out.append({"id": ident, "name": clean_text(one.get("name"), "name", limit=255, lines=False) or "file",
                        "mime": clean_text(one.get("mime"), "type", limit=120, lines=False) or "application/octet-stream",
                        "size": size if isinstance(size, int) and not isinstance(size, bool) and size >= 0 else 0})
    return out


def clean_choice(value, field, choices):
    if not isinstance(value, str) or value not in choices:
        raise OrgError(400, "invalid", f"{field} must be one of: {', '.join(choices)}.", field=field)
    return value


def clean_int(value, field, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise OrgError(400, "invalid", f"{field} must be a whole number from {low} to {high}.", field=field)
    return value


def clean_bool(value, field):
    if not isinstance(value, bool):
        raise OrgError(400, "invalid", f"{field} must be true or false.", field=field)
    return value


def clean_labels(value, field="duties", kind="duty", most=DUTIES_MAX):
    """A list of short labels a person wrote: cleaned, without repeats, in their order."""
    if not isinstance(value, (list, tuple)):
        raise OrgError(400, "invalid", f"{field} must be a list.", field=field)
    if len(value) > most:
        raise OrgError(400, "too_many", f"{field} can hold at most {most} entries.", field=field)
    out = []
    for item in value:
        label = clean_text(item, kind, lines=False, required=True)
        if label not in out:
            out.append(label)
    return out


def check_fields(body, allowed, what="this request"):
    """Unknown fields are refused by name: a typo must not look like it worked."""
    if not isinstance(body, dict):
        raise OrgError(400, "invalid", "The request must be a JSON object.")
    unknown = sorted(str(name)[:60] for name in body if name not in allowed)
    if unknown:
        raise OrgError(400, "unknown_field", f"Unknown field for {what}: {', '.join(unknown[:8])}.",
                       fields=unknown[:8])
    return body


# ── jobs ─────────────────────────────────────────────────────────────────
MOVES = {
    "requested": ("accepted", "declined", "cancelled"),
    "accepted": ("working", "waiting", "blocked", "declined", "cancelled"),
    "working": ("waiting", "review", "blocked", "done", "failed", "cancelled"),
    "waiting": ("working", "blocked", "failed", "cancelled"),
    "review": ("done", "working", "cancelled"),
    "blocked": ("working", "waiting", "failed", "cancelled"),
    "failed": ("working", "cancelled"),
    "done": (),
    "declined": (),
    "cancelled": (),
}
JOB_STATES = tuple(MOVES)
FINAL_STATES = tuple(state for state, moves in MOVES.items() if not moves)
OPEN_STATES = tuple(state for state in MOVES if state not in FINAL_STATES)
REOPENABLE = ("done", "declined")
HANDOFF_STATES = ("accepted", "working", "waiting", "blocked")
REASON_STATES = ("blocked", "declined", "failed")
WAIT_KINDS = ("agent", "branch", "human", "approval", "time")
PRIORITIES = ("low", "normal", "high", "urgent")
WAIT_MAX_MS = 366 * DAY_MS


def same_party(kind_a, id_a, kind_b, id_b):
    return bool(kind_a and id_a) and (kind_a, id_a) == (kind_b, id_b)


def owns(job, actor):
    return same_party(job.get("owner_kind"), job.get("owner"), actor.kind, actor.id)


def reviews(job, actor):
    return same_party(job.get("reviewer_kind"), job.get("reviewer"), actor.kind, actor.id)


def requested_by(job, actor):
    return same_party(job.get("from_kind"), job.get("from_id"), actor.kind, actor.id)


def can_move(state, to):
    return to in MOVES.get(state, ())


def moves_for(job, actor):
    """The moves ``actor`` may make now (the page's buttons and an agent's note show exactly these)."""
    state = job["state"]
    if actor.is_person:
        return MOVES[state] + (("requested",) if state in REOPENABLE else ())
    if actor.kind == SYSTEM:
        return MOVES[state]
    out = []
    for to in MOVES[state]:
        if to == "cancelled":
            allowed = requested_by(job, actor)
        elif state == "review":
            allowed = reviews(job, actor) and not owns(job, actor)
        else:
            allowed = owns(job, actor)
        if allowed:
            out.append(to)
    return tuple(out)


def _who_may(job, to):
    if to == "cancelled":
        return "Only whoever asked for this job, or a person, can cancel it."
    if job["state"] == "review":
        return "Only its reviewer or a person can finish or return a job in review, never its owner."
    return "Only the owner of this job, or a person, can move it."


def is_progress(job, to, actor):
    """The owner of a working job says that it is still on it: nothing moves, but somebody was heard."""
    return to == job["state"] == "working" and owns(job, actor)


def plan_move(job, to, actor, *, reason="", result="", waiting=None, review="none"):
    """The changed columns for a move, or OrgError. ``waiting`` is ``{kind, on, note}`` already checked with
    clean_waiting. ``review`` is the review rule of the job. The reviewer itself is chosen by pick_reviewer."""
    state = job["state"]
    if not isinstance(to, str) or to not in MOVES:
        raise OrgError(400, "invalid", f"A job can be: {', '.join(JOB_STATES)}.", field="to")
    reopen = to == "requested" and state in REOPENABLE
    still = is_progress(job, to, actor)
    if reopen and not actor.is_person:
        raise OrgError(403, "person_only", "Only a person can reopen a finished job.")
    if not reopen and not still and not can_move(state, to):
        choices = MOVES[state]
        hint = f"From here it can become: {', '.join(choices)}." if choices else "It is closed."
        raise OrgError(409, "bad_move", f"This job is {state}, so it cannot become {to}. {hint}",
                       state=state, allowed=list(choices))
    if not reopen and not still and to not in moves_for(job, actor):
        raise OrgError(403, "not_yours", _who_may(job, to))
    patch = {"state": to, "waiting_kind": None, "waiting_on": None, "waiting_note": "", "reason": "", "closed": None}
    if to in REASON_STATES:
        if not reason:
            raise OrgError(400, "reason_needed", f"Say why the job is {to}.", field="reason")
        patch["reason"] = reason
    elif reason:
        patch["reason"] = reason
    if to == "waiting":
        if not waiting:
            raise OrgError(400, "waiting_needed",
                           f"Say what the job waits on: waiting.kind is one of {', '.join(WAIT_KINDS)}.", field="waiting")
        patch.update(waiting_kind=waiting["kind"], waiting_on=waiting["on"], waiting_note=waiting["note"])
    elif waiting:
        raise OrgError(400, "invalid", "Only a waiting job says what it waits on.", field="waiting")
    if result:
        if to not in ("review", "done"):
            raise OrgError(400, "invalid", "A result belongs to a job in review or done.", field="result")
        patch["result"] = result
    if to == "done":
        if not (result or job.get("result")):
            raise OrgError(400, "result_needed", "Say what the result is before the job is done.", field="result")
        if state == "working" and review != "none" and not actor.is_person:
            raise OrgError(409, "review_first",
                           "This work is checked before it is done: move the job to review with its result.")
    if state in ("review", "done") and to in ("working", "requested"):
        patch.update(reviewer_kind=None, reviewer=None)
    if reopen:
        patch["result"] = ""
    return patch


def clean_waiting(waiting, now):
    """``{kind, on, note}`` with every value checked; whether the agent, branch or approval exists is the
    service's question."""
    check_fields(waiting, ("kind", "on", "note"), "waiting")
    kind = clean_choice(waiting.get("kind"), "waiting.kind", WAIT_KINDS)
    on = waiting.get("on")
    note = clean_text(waiting.get("note"), "note")
    if kind == "human":
        on = OWNER_ID
    elif kind == "time":
        on = str(clean_int(on, "waiting.on", now + 1, now + WAIT_MAX_MS))
    elif on is None and kind == "approval":
        on = ""                    # (the service fills in the question the owner just asked)
    elif not isinstance(on, str) or not on.strip() or len(on) > 200:
        raise OrgError(400, "waiting_needed", f"Say which {kind} the job waits on.", field="waiting.on")
    return {"kind": kind, "on": on.strip(), "note": note}


# ── quiet ────────────────────────────────────────────────────────────────
# Only an agent's job in one of these can be quiet. The others already say what they wait for.
QUIET_STATES = ("requested", "accepted", "working")


def quiet_since(last, now, minutes):
    """When a job nobody will move by itself was last heard of, once that is ``minutes`` ago; else None. ``last`` after
    ``now`` means that the clock was set back: then nobody knows how long it has been, and nothing is claimed."""
    return last if now - last >= minutes * 60000 else None


# ── branch policy ────────────────────────────────────────────────────────
ACCEPTS = ("anyone", "members", "listed")
AUTONOMY = ("ask", "limits", "free")
REVIEW = ("none", "other", "human")      # (from the loosest to the strictest)
DUTY_RULES = ("inform", "strict")
LIMIT_NAMES = ("wakesPerHour", "wakesPerDay", "turnsPerThread", "openJobs", "maxMinutesPerTurn")
LIMIT_RANGE = {"wakesPerHour": (1, 1000), "wakesPerDay": (1, 10000), "turnsPerThread": (1, 500),
               "openJobs": (1, 5000), "maxMinutesPerTurn": (1, 720)}
BRANCH_LIMITS = {"wakesPerHour": 20, "wakesPerDay": 120, "turnsPerThread": 12, "openJobs": 30, "maxMinutesPerTurn": 30}
OFFICE_LIMITS = {"wakesPerHour": 120, "wakesPerDay": 1000, "turnsPerThread": 40, "openJobs": 500,
                 "maxMinutesPerTurn": 120}
# Limits a person turned off: more than any office ever counts, so that everything that compares with a limit still can.
NO_LIMIT = 10 ** 9
UNLIMITED = {name: NO_LIMIT for name in LIMIT_NAMES}
COSTS_ACCEPTED = "costs-1"         # (what the person agreed to; a new text gets a new name)
FILE_BYTES_DEFAULT = 25 * 1024 * 1024
FILE_BYTES_RANGE = (1024, 1024 * 1024 * 1024)
TOTAL_BYTES_DEFAULT = 5 * 1024 * 1024 * 1024
TOTAL_BYTES_RANGE = (1024 * 1024, 1024 * 1024 * 1024 * 1024)
QUIET_MINUTES_RANGE = (1, 1440)
WRITES_PER_HOUR_RANGE = (30, 5000)
WRITES_PER_MINUTE = 60
OPEN_QUESTIONS_MAX = 20            # of one agent to people, requests and handovers that need an OK included
SETTINGS = {"company": {"paused": False}, "limits": dict(OFFICE_LIMITS), "turnsAtOnce": 4, "quietMinutes": 15, "writesPerHour": 300,
            "files": {"maxBytes": FILE_BYTES_DEFAULT, "totalBytes": TOTAL_BYTES_DEFAULT},
            # whose limits a person turned off: {"at", "by", "accepted"} for the whole office, and for branches by their id.
            # (beside the numbers, which stay as they were and count again when the limits are turned on)
            "limitsOff": {"office": None, "branches": {}}}


def default_branch(branch_id):
    return {"id": branch_id, "purpose": "", "duties": [], "lead": None, "accepts": "anyone", "accepts_list": [],
            "autonomy": "limits", "review": "none", "duty_rule": "inform", "limits": dict(BRANCH_LIMITS), "updated": 0}


def clean_limits(value, current):
    check_fields(value, LIMIT_NAMES, "limits")
    return {**current, **{name: clean_int(number, f"limits.{name}", *LIMIT_RANGE[name]) for name, number in value.items()}}


def clean_settings(patch, current):
    """The whole settings object after a person's partial change."""
    check_fields(patch, ("limits", "turnsAtOnce", "quietMinutes", "writesPerHour", "files"), "settings")
    out = {**current, "files": dict(current["files"]), "limits": dict(current["limits"])}
    if "limits" in patch:
        out["limits"] = clean_limits(patch["limits"], out["limits"])
    if "turnsAtOnce" in patch:
        out["turnsAtOnce"] = clean_int(patch["turnsAtOnce"], "turnsAtOnce", 1, 32)
    if "quietMinutes" in patch:
        out["quietMinutes"] = clean_int(patch["quietMinutes"], "quietMinutes", *QUIET_MINUTES_RANGE)
    if "writesPerHour" in patch:
        out["writesPerHour"] = clean_int(patch["writesPerHour"], "writesPerHour", *WRITES_PER_HOUR_RANGE)
    if "files" in patch:
        check_fields(patch["files"], ("maxBytes", "totalBytes"), "files")
        for name, bounds in (("maxBytes", FILE_BYTES_RANGE), ("totalBytes", TOTAL_BYTES_RANGE)):
            if name in patch["files"]:
                out["files"][name] = clean_int(patch["files"][name], f"files.{name}", *bounds)
    return out


def office_limits(settings):
    """The limits of the whole office, or none when a person turned them off."""
    return UNLIMITED if settings["limitsOff"]["office"] else settings["limits"]


def no_limits(settings, branch):
    """Did a person turn this branch's limits off? Then the office's do not count for it either."""
    return bool(branch) and branch in settings["limitsOff"]["branches"]


def effective_limits(policy, settings):
    """The limits a branch works under: its own and the office's. 'free' lifts its own. None when a person turned them off."""
    if no_limits(settings, policy["id"]):
        return dict(UNLIMITED)
    office = office_limits(settings)
    own = {} if policy["autonomy"] == "free" else policy["limits"]
    return {name: min(own.get(name, office[name]), office[name]) for name in LIMIT_NAMES}


def strictest(*rules):
    """The strictest of several review rules: work never loses a check by changing its branch."""
    return max(rules, key=REVIEW.index)


def may_reach(policy, agent, agent_branch):
    """May this agent ask the branch's members something, or send the branch work?"""
    if agent_branch is not None and agent_branch == policy["id"]:
        return True
    if policy["accepts"] == "anyone":
        return True
    return policy["accepts"] == "listed" and (agent in policy["accepts_list"] or
                                              (agent_branch is not None and agent_branch in policy["accepts_list"]))


def needs_ok(policy, actor, owner):
    """Must a person approve before the owner is woken for this job? (An agent's job for itself wakes nobody.)"""
    return policy["autonomy"] == "ask" and actor.is_agent and owner != actor.id


# ── routing ──────────────────────────────────────────────────────────────
class Route(NamedTuple):
    agent: str      # "" when a person must choose
    how: str        # named | duty | lead | person
    why: str


def _available(members):
    return [row for row in members if row["ready"] and not row.get("paused")]


def _least_loaded(rows):
    return min(rows, key=lambda row: (row.get("open_jobs", 0), row["agent"]))["agent"]


def route(members, lead, *, to_agent="", duty="", requester=""):
    """Who gets a job. ``members``: ``[{agent, duties, ready, paused, open_jobs}]`` of the receiving branch.

    The named agent; else the ready member whose duties hold exactly this duty (the least busy one, and
    whoever asked only when nobody else has it); else the branch lead; else a person decides. A paused agent
    gets a job only when it is named."""
    if to_agent:
        named = next((row for row in members if row["agent"] == to_agent and row["ready"]), None)
        if named:
            return Route(to_agent, "named", "That agent is paused: it starts when a person lets it go on."
                         if named.get("paused") else "")
        raise OrgError(409, "agent_not_ready", "That agent is not ready for work yet. A person can invite it in "
                                               "Teams.", agent=to_agent)
    ready = _available(members)
    if duty:
        matching = [row for row in ready if duty in row["duties"]]
        others = [row for row in matching if row["agent"] != requester]
        if matching:
            return Route(_least_loaded(others or matching), "duty", "")
    if lead and lead != requester and any(row["agent"] == lead for row in ready):
        return Route(lead, "lead", f"Nobody ready has the duty '{duty}'." if duty else "")
    return Route("", "person", "No ready member or lead can take this job, so a person has to choose.")


def pick_reviewer(review, members, lead, owner, before=()):
    """``(kind, id)`` of who checks the work: another ready member (the lead first, then the least busy), else a
    person. Never the owner, nor anybody in ``before``: those who had the job earlier."""
    if review != "human":
        ready = [row for row in _available(members) if row["agent"] != owner and row["agent"] not in before]
        if ready:
            named = [row for row in ready if row["agent"] == lead]
            return AGENT, _least_loaded(named or ready)
    return HUMAN, OWNER_ID


def duty_elsewhere(duty, taker, members):
    """Agents other than ``taker`` whose duty this is, when it is not also the taker's."""
    if not duty:
        return []
    holders = sorted(row["agent"] for row in members if row["ready"] and duty in row["duties"])
    return [] if taker in holders else holders


# ── members ──────────────────────────────────────────────────────────────
MEMBER_MOVES = {
    "not_invited": ("invited",),
    "invited": ("orienting", "needs_attention", "not_invited"),
    "orienting": ("ready", "needs_attention", "invited", "not_invited"),
    "ready": ("orienting", "invited", "needs_attention", "not_invited"),
    "needs_attention": ("invited", "orienting", "ready", "not_invited"),
}
MEMBER_STATES = tuple(MEMBER_MOVES)


def default_member(agent):
    return {"agent": agent, "role": "", "duties": [], "state": "not_invited", "invited_at": None, "ready_at": None,
            "orientation": {}, "last_seen_event": 0, "paused": False, "updated": 0}


def check_member_move(state, to):
    clean_choice(to, "state", MEMBER_STATES)
    if to != state and to not in MEMBER_MOVES[state]:
        raise OrgError(409, "bad_move", f"This agent is '{state}', so it cannot become '{to}'.", state=state,
                       allowed=list(MEMBER_MOVES[state]))


def is_ready(member):
    return bool(member) and member["state"] == "ready"


def needs_refresher(member, role, branch, lead):
    """What the agent confirmed (orientation.confirmed) is no longer how things are."""
    confirmed = (member.get("orientation") or {}).get("confirmed")
    if member["state"] != "ready" or not isinstance(confirmed, dict):
        return False
    return any((confirmed.get(name) or "") != (now or "") for name, now in
               (("role", role), ("branch", branch), ("lead", lead)))


# ── deliveries ───────────────────────────────────────────────────────────
WAKE_REASONS = ("orientation", "direct", "mention", "job_requested", "job_handed_over", "answer", "approval_answered",
                "review_wanted", "waiting_ended", "nudge", "group")
DELIVERY_MOVES = {
    "queued": ("sending", "cancelled"),
    "sending": ("delivered", "failed", "uncertain", "queued", "cancelled"),
    # A person settles these; the office never sends one again by itself.
    "uncertain": ("queued", "delivered", "cancelled"),
    "failed": ("queued", "cancelled"),
    "delivered": (),
    "cancelled": (),
}
DELIVERY_STATES = tuple(DELIVERY_MOVES)
HELD = {"not_ready": "The agent has not finished its orientation.",
        "needs_attention": "The agent did not confirm its place: a person has to look.",
        "agent_paused": "The agent is paused.",
        "one_chat": "Its provider keeps one single chat for it, so it cannot be in a group chat.",
        "gone": "The agent is no longer in the office.",
        "hour_limit": "The wake limit for this hour is reached.",
        "day_limit": "The wake limit for today is reached.",
        "hour_share": "This agent used its half of the team's wakes for this hour; the rest is for its colleagues.",
        "day_share": "This agent used its half of the team's wakes for today; the rest is for its colleagues.",
        "thread_limit": "The agents in this conversation reached their turn limit: a person decides if they go on.",
        "pair_limit": "These two agents reached their limit of waking each other: a person decides if they go on."}


def check_delivery_move(state, to):
    clean_choice(to, "state", DELIVERY_STATES)
    if to not in DELIVERY_MOVES[state]:
        raise OrgError(409, "bad_move", f"This delivery is '{state}', so it cannot become '{to}'.", state=state,
                       allowed=list(DELIVERY_MOVES[state]))


def wake_is_moot(delivery, job):
    """What this wake was for is over (the job ended or went to somebody else while it waited or was sent back).
    A message is always worth reading."""
    if job is None or delivery["message"] or delivery["reason"] in ("orientation", "answer", "approval_answered"):
        return False
    if job["state"] in FINAL_STATES:
        return True
    agent = delivery["agent"]
    if delivery["reason"] == "review_wanted":
        return job["state"] != "review" or not same_party(job["reviewer_kind"], job["reviewer"], AGENT, agent)
    if delivery["reason"] == "job_handed_over" and job["offer_to"] == agent:
        return False
    return not same_party(job["owner_kind"], job["owner"], AGENT, agent)


def wake_share(limit):
    """How many of its branch's wakes one agent may use: never more than half, but at least one."""
    return max(1, limit // 2)


def wake_hold(member, reasons, used):
    """Why this agent may not be woken now ('' when it may). ``used``: ``(turns used, limit, name in HELD)`` for each limit
    that applies to it."""
    if member["paused"]:
        return "agent_paused"
    if member["state"] == "not_invited" or (member["state"] != "ready" and "orientation" not in reasons):
        return "not_ready"
    return next((why for turns, limit, why in used if turns >= limit), "")


# ── health ───────────────────────────────────────────────────────────────
HEALTH_LEVELS = ("calm", "busy", "stuck", "needs")
HEALTH_COUNTS = ("requested", "accepted", "working", "waiting", "review", "blocked", "failed", "overdue", "quiet",
                 "approvals", "unassigned", "uncertain", "on_person", "done")


def branch_health(counts):
    """``{level, open, needs, ...counts}`` from real jobs, waits, questions and deliveries. Nothing is guessed:
    needs = a person has to decide something; stuck = blocked, failed, quiet or past its due time; busy = open work.
    "done" counts the last day's finished jobs, "needs" what waits for a person."""
    out = {name: int(counts.get(name) or 0) for name in HEALTH_COUNTS}
    out["open"] = sum(out[state] for state in OPEN_STATES)
    out["needs"] = out["approvals"] + out["unassigned"] + out["uncertain"] + out["on_person"]
    if out["needs"]:
        out["level"] = "needs"
    elif out["blocked"] or out["failed"] or out["overdue"] or out["quiet"]:
        out["level"] = "stuck"
    else:
        out["level"] = "busy" if out["open"] else "calm"
    return out


# ── mentions ─────────────────────────────────────────────────────────────
def find_mentions(text, names):
    """Agent keys written as @key or @Name in ``text``, longest first. ``names``: ``{key: name}``. A name two
    agents share means nobody (the key still works)."""
    if "@" not in text:
        return []
    labels, shared = {}, set()
    for key, name in names.items():
        label = str(name or "").strip().casefold()
        if label:
            if labels.get(label, key) != key:
                shared.add(label)
            labels[label] = key
    for label in shared:
        del labels[label]
    labels.update({key.casefold(): key for key in names})
    folded = text.casefold()
    order = sorted(labels, key=len, reverse=True)
    found = []
    for match in re.finditer(r"(?<![\w@./-])@", folded):
        rest = folded[match.end():]
        for label in order:
            if rest.startswith(label) and not re.match(r"[\w-]", rest[len(label):len(label) + 1]):
                if labels[label] not in found:
                    found.append(labels[label])
                break
        if len(found) >= MENTIONS_MAX:
            break
    return found
