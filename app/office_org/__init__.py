"""The organization layer: people and agents of any provider share branches, conversations and jobs.

Build contract: docs/dev/ORGANIZATION-CONTRACT.md. The package never imports server.py; server.py calls
"start(**fns)" once at boot and routes "/api/org/*" to "routes.dispatch" (the pattern of office_life).

Modules: "model" (rules as pure functions), "store" (the SQLite record), "service" (every operation), "identity"
(per-agent keys), "files" (shared files), "stream" (page stream), "routes" (HTTP). Optional siblings "delivery" and
"onboarding" are started with "start(CTX)" and ended with "stop()" when they exist.

Two companies never mix: the real one, and the practice company in a database and files of its own, with recorded
workers, no provider and no agent. Code gets the practice company only by naming it: CTX.space('practice').

What the parts that reach agents use:

"CTX.service"
    enqueue(agent, reason, thread=None, job=None, message=None, dedupe=None, not_before=0) -> delivery id
        reason is one of model.WAKE_REASONS. The same agent and dedupe is one delivery. Every service change already
        queues the wake reasons of contract section 8 in its own transaction: call this only for something new.
    claim(limit) -> [{"agent", "batch", "limits", "deliveries": [delivery row, ...]}]
        At most "limit" turns. Each entry is one turn for one agent with all its due reasons, already 'sending'.
        Applies pause, readiness, wake limits, the thread and pair loop guards and fairness, and ends time waits.
    mark(id or [ids], state, run_id=None, error=None, not_before=None) -> [delivery row, ...]
        delivered | failed | uncertain | cancelled, or queued with not_before for a retry of something the provider
        certainly never took. mark(ids, "sending", run_id=...) records the run while it is under way.
    pending(agent) -> [delivery row, ...]        queued or sending
    recover(confirm=None) -> [delivery row, ...] after a restart: 'sending' becomes 'uncertain', unless
        confirm(row) answers "delivered" or "failed" (called outside any transaction)
    onboarding(agent), set_onboarding(agent, state, **orientation), issue_key(model.OFFICE, agent),
    catch_up(actor), brief(actor, job), mark_seen(agent, seq)
"CTX.store.work"      threading.Event, set whenever a delivery was queued or may have become due
"CTX.actions"         what this package's routes call: actions["agent_tool"](actor, tool, body) -> dict and
                      actions["mcp"](actor, message, headers) -> (status, body or None, headers)
"model.agent_actor(key, via)" makes the actor of a verified agent; every refusal is a model.OrgError
"""

import atexit
import importlib
import importlib.util
import json
import os
import threading
import time

from . import files, identity, model, service, store, stream
from .model import OrgError
from .store import PRACTICE, REAL

FILES_DIR = {REAL: "files", PRACTICE: "practice-files"}
_LOG_AGAIN_SEC = 60.0


class Space:
    """One company: its record, its operations, its page stream and its files."""

    def __init__(self, name, data_dir, call, life=None, clock=time.time):
        self.name = name
        self.store = store.Store(data_dir, name, clock)
        self.bus = stream.OrgBus(clock=clock)
        self.identity = identity.Identity(self.store) if name == REAL else None   # (practice workers have no key)
        self.files = files.Files(os.path.join(self.store.folder, FILES_DIR[name]))
        self.service = service.Service(self.store, call, publish=self.bus.publish, life=life, identity=self.identity,
                                       files=self.files)

    def open(self):
        if not self.store.open():
            return False
        with self.store.read() as tx:
            self.bus.start_at(tx.last_seq())
            known = {row["path"] for row in tx.query("SELECT path FROM file")}
        try:
            self.files.sweep(known.__contains__)
        except OSError as exc:       # (leftovers cost space, nothing else)
            print(f"[organization] unfinished files were not cleaned up: {exc}")
        return True


class Context:
    """The injected callables plus the package's live objects (one per process)."""

    def __init__(self):
        self.fns = {}
        self.actions = {}            # name -> callable, registered by the parts that reach agents
        self.started = False
        self.problem = "The organization layer has not started."
        self._spaces = {}
        self._lock = threading.RLock()
        self._logged = {}

    # ── injected callables ──
    def fn(self, name):
        value = self.fns.get(name)
        return value if callable(value) else None

    def call(self, name, *args, default=None, **kwargs):
        """Call an injected callable. A missing one is a feature this office does not have; a failing one is logged."""
        func = self.fn(name)
        if func is None:
            return default
        try:
            return func(*args, **kwargs)
        except Exception as exc:
            text = f"{type(exc).__name__}: {exc}"
            last, at = self._logged.get(name, ("", 0.0))
            if text != last or time.monotonic() - at > _LOG_AGAIN_SEC:
                self._logged[name] = (text, time.monotonic())
                print(f"[organization] {name} failed: {text}")
            return default

    def data_dir(self):
        value = self.fns.get("data_dir")
        return str((self.call("data_dir") if callable(value) else value) or "")

    def now(self):
        value = self.call("now")
        return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else time.time()

    # ── companies ──
    def space(self, name=REAL):
        """The named company, or OrgError. Never the other one instead."""
        if name not in store.SPACES:
            raise OrgError(400, "invalid", "space must be 'real' or 'practice'.", field="space")
        found = self._spaces.get(name)
        if found is None:
            if name == PRACTICE and self.started:
                raise OrgError(404, "no_practice", "There is no practice company yet.")
            raise OrgError(503, "unavailable", self.problem)
        return found

    @property
    def store(self):
        return self.space().store

    @property
    def service(self):
        return self.space().service

    @property
    def bus(self):
        return self.space().bus

    @property
    def identity(self):
        return self.space().identity

    @property
    def files(self):
        return self.space().files

    def open_spaces(self):
        folder = self.data_dir()
        if not folder:
            self.problem = "The office did not say where its data is, so the organization layer is off."
            print(f"[organization] {self.problem}")
            return
        real = Space(REAL, folder, self.call, life=lambda event: self.call("publish_life", event), clock=self.now)
        self._spaces[REAL] = real
        if real.open():
            real.service.announce()
        practice = PracticeCompany(folder, self.now)
        if practice.store.exists() and practice.open():
            self._spaces[PRACTICE] = practice

    def start_practice(self):
        """Make the practice company (or answer the one there is)."""
        with self._lock:
            if PRACTICE not in self._spaces:
                practice = PracticeCompany(self.data_dir(), self.now)
                if not practice.open():
                    raise OrgError(503, "unavailable", practice.store.problem)
                self._spaces[PRACTICE] = practice
            return self._spaces[PRACTICE]

    def remove_practice(self):
        """Delete the practice company whole: its record and its files. The real one is a different file."""
        with self._lock:
            practice = self.space(PRACTICE)
            del self._spaces[PRACTICE]
            practice.bus.end()
            practice.store.remove()
            practice.files.remove_all()

    def close(self):
        with self._lock:
            for found in self._spaces.values():
                found.store.close()
            self._spaces.clear()


CTX = Context()


# ── the practice company ─────────────────────────────────────────────────
# A recording, played one step at a time through the same service as real work: what the page shows really happens in the
# practice record. "by" is a practice worker or the person; "$name" is the id an earlier step saved under "save"; a step that
# "goes_on" is played together with the next one, so that the person cannot act in between.
PRACTICE_BRANCHES = (
    {"id": "practice-desk", "name": "Front Desk", "emoji": "🛎️", "color": "#4f8cff"},
    {"id": "practice-studio", "name": "Studio", "emoji": "🎨", "color": "#c774e8"},
    {"id": "practice-print", "name": "Print Shop", "emoji": "🖨️", "color": "#3fb58b"},
)
PRACTICE_WORKERS = (
    {"key": "practice-robin", "name": "Robin", "emoji": "🧑‍💼", "role": "Front desk lead", "branch": "practice-desk",
     "duties": ("orders",), "lead": True},
    {"key": "practice-sage", "name": "Sage", "emoji": "🧑‍🎨", "role": "Designer", "branch": "practice-studio",
     "duties": ("posters", "logos"), "lead": True},
    {"key": "practice-wren", "name": "Wren", "emoji": "🧐", "role": "Proofreader", "branch": "practice-studio",
     "duties": ("proofreading",)},
    {"key": "practice-ash", "name": "Ash", "emoji": "🧑‍🏭", "role": "Printer", "branch": "practice-print",
     "duties": ("printing",), "lead": True},
)
PRACTICE_POLICY = {"practice-desk": {"purpose": "Takes orders and keeps customers posted."},
                   "practice-studio": {"purpose": "Designs everything we print.", "review": "other"},
                   "practice-print": {"purpose": "Prints and packs."}}
PRACTICE_STEPS = (
    {"by": "practice-robin", "do": "post", "to": "branch:practice-desk", "text": "Good morning! The bakery ordered a poster for its opening."},
    {"by": "practice-robin", "do": "request_job", "save": "poster", "fields": {
        "title": "Design the bakery's opening poster", "to_branch": "practice-studio", "duty": "posters",
        "goal": "An A2 poster for the opening on Saturday: name, date, address and something that smells of fresh bread.",
        "done_when": "The poster is proofread and ready to print."}},
    {"by": "practice-sage", "do": "move_job", "job": "$poster", "to": "accepted"},
    {"by": "practice-sage", "do": "ask_about", "job": "$poster", "text": "Do they want a photo or an illustration?"},
    {"by": "practice-robin", "do": "post", "to": "$poster", "text": "An illustration, warm colours. They sent their logo."},
    {"by": "practice-sage", "do": "move_job", "job": "$poster", "to": "working"},
    {"by": "practice-sage", "do": "ask_human", "job": "$poster", "save": "budget", "title": "May we use gold ink on the poster?",
     "detail": "It looks great and costs a little more. The poster works without it too.", "goes_on": True},
    {"by": "practice-sage", "do": "move_job", "job": "$poster", "to": "waiting", "options": {
        "waiting": {"kind": "approval", "on": "$budget", "note": "Gold ink, yes or no."}}},
    {"by": "practice-sage", "do": "move_job", "after": "$budget", "job": "$poster", "to": "review", "options": {
        "result": "The poster is ready: a loaf as the rising sun, in the colours we agreed."}},
    {"by": "practice-wren", "do": "move_job", "job": "$poster", "to": "working", "options": {
        "reason": "The street number is missing under the address."}},
    {"by": "practice-sage", "do": "move_job", "job": "$poster", "to": "review", "options": {
        "result": "The poster is ready, now with the street number."}},
    {"by": "practice-wren", "do": "move_job", "job": "$poster", "to": "done"},
    {"by": "practice-robin", "do": "request_job", "save": "print", "fields": {
        "title": "Print 40 bakery posters", "to_branch": "practice-print", "duty": "printing", "parent": "$poster",
        "goal": "40 pieces, A2, matte paper.", "done_when": "They are packed for pick-up on Friday."}},
    {"by": "practice-ash", "do": "move_job", "job": "$print", "to": "accepted"},
    {"by": "practice-ash", "do": "move_job", "job": "$print", "to": "working"},
    {"by": "practice-ash", "do": "move_job", "job": "$print", "to": "blocked", "options": {
        "reason": "The matte paper is used up. New paper comes this afternoon."}},
    {"by": "practice-ash", "do": "post", "to": "$print", "text": "The paper is here, I am going on."},
    {"by": "practice-ash", "do": "move_job", "job": "$print", "to": "working"},
    {"by": "practice-ash", "do": "move_job", "job": "$print", "to": "done", "options": {"result": "40 posters, packed at the counter."}},
    {"by": "practice-robin", "do": "remember", "kind": "fact", "text": "The bakery likes warm colours and collects its orders itself."},
)
PRACTICE_KEY = "practice"


class PracticeCompany(Space):
    """Recorded workers in a record of their own. It knows no provider, no agent of the office and no model."""

    def __init__(self, data_dir, clock=time.time):
        super().__init__(PRACTICE, data_dir, self._call, clock=clock)
        self._playing = threading.Lock()

    @staticmethod
    def _call(name, *args, default=None):
        if name == "roster_rows":
            return [{"key": row["key"], "name": row["name"], "emoji": row["emoji"], "role": row["role"], "providerKind": PRACTICE}
                    for row in PRACTICE_WORKERS]
        if name == "branches":
            return [dict(row) for row in PRACTICE_BRANCHES]
        if name == "branch_of":
            return next((row["branch"] for row in PRACTICE_WORKERS if row["key"] == args[0]), None)
        return default

    def open(self):
        if not super().open():
            return False
        if self._place() is None:
            self._furnish()
        return True

    def _place(self):
        """How far the recording is: ``{step, ids, ended}``, or None before the company is set up."""
        with self.store.read() as tx:
            row = tx.row("settings", PRACTICE_KEY, "key")
        return None if row is None else json.loads(row["value"])

    def _keep(self, place):
        with self.store.write() as tx:
            tx.upsert("settings", PRACTICE_KEY, {"value": store.dumps(place)}, "key")

    def _furnish(self):
        person = model.person("practice")
        for row in PRACTICE_WORKERS:
            if self.service.onboarding(row["key"])["state"] != "ready":     # (a start that broke off goes on here)
                self.service.invite(person, [row["key"]], resend=True)
                self.service.set_onboarding(row["key"], "orienting")
                self.service.set_onboarding(row["key"], "ready")
            self.service.set_member(person, row["key"], {"duties": list(row["duties"])})
        for branch, policy in PRACTICE_POLICY.items():
            lead = next(row["key"] for row in PRACTICE_WORKERS if row["branch"] == branch and row.get("lead"))
            self.service.set_branch(person, branch, {**policy, "lead": lead})
        self._keep({"step": 0, "ids": {}, "ended": ""})

    def progress(self):
        place = self._place()
        step = place["step"]
        waiting = None
        if step < len(PRACTICE_STEPS) and not place["ended"]:
            question = self._fill(PRACTICE_STEPS[step].get("after"), place["ids"])
            if question and self._question_open(question):
                waiting = question
        return {"step": step, "steps": len(PRACTICE_STEPS), "waiting_for": waiting, "ended": place["ended"],
                "finished": bool(place["ended"]) or step >= len(PRACTICE_STEPS)}

    def _question_open(self, ident):
        with self.store.read() as tx:
            return tx.value("SELECT state FROM approval WHERE id = ?", (ident,), "") == "open"

    @classmethod
    def _fill(cls, value, ids):
        if isinstance(value, str) and value.startswith("$"):
            return ids[value[1:]]
        if isinstance(value, dict):
            return {name: cls._fill(item, ids) for name, item in value.items()}
        return value

    def play(self):
        """The next recorded step. It waits while a question to the person is open, and ends when the person changed the
        story so that the recording no longer fits."""
        with self._playing:
            while True:
                now = self.progress()
                if now["finished"] or now["waiting_for"]:
                    return now
                if not self._play_one(now):
                    return self.progress()

    def _play_one(self, now):
        """Play step ``now["step"]``; whether the next one belongs to it."""
        place = self._place()
        step = self._fill(PRACTICE_STEPS[now["step"]], place["ids"])
        actor = model.agent_actor(step["by"], "practice")
        args = {"post": ("to", "text"), "request_job": ("fields",), "move_job": ("job", "to", "options"),
                "ask_about": ("job", "text"), "ask_human": ("job", "title", "detail"), "remember": ("text", "kind")}[step["do"]]
        try:
            # (the request id makes a step that was cut off by a restart happen once)
            made = getattr(self.service, step["do"])(actor, *(step.get(name) for name in args),
                                                     request_id=f"practice:{now['step']}")
        except OrgError as exc:
            place["ended"] = f"The recording stops here because you changed the story. {exc.message}"
        else:
            place["step"] += 1
            if step.get("save"):
                place["ids"][step["save"]] = made["id"]
        self._keep(place)
        return bool(step.get("goes_on")) and not place["ended"]


# ── start and stop ───────────────────────────────────────────────────────
def _optional(name):
    """An optional sibling module, or None when this office does not have it. One that is there but broken is an error."""
    if importlib.util.find_spec(f"{__name__}.{name}") is None:
        return None
    return importlib.import_module(f"{__name__}.{name}")


def start(**fns):
    """Boot the organization layer once. Safe to call again (updates the injected callables only)."""
    with CTX._lock:
        CTX.fns.update({name: value for name, value in fns.items() if value is not None})
        if CTX.started:
            return CTX
        CTX.started = True
    CTX.open_spaces()
    atexit.register(shutdown)
    for name in ("onboarding", "delivery"):
        try:
            starter = getattr(_optional(name), "start", None)
            if callable(starter):
                starter(CTX)
        except Exception as exc:      # (a part that does not start never stops the office)
            print(f"[organization] {name} did not start: {type(exc).__name__}: {exc}")
    return CTX


def in_use():
    """Whether a person ever invited an agent. A record that cannot be read counts as one that is used."""
    real = CTX._spaces.get(REAL)
    if real is None:
        return False
    if not real.store.available:
        return True
    try:
        with real.store.read() as tx:
            return bool(tx.value("SELECT 1 FROM member WHERE state <> 'not_invited' LIMIT 1"))
    except OrgError:
        return True


def shutdown():
    if not CTX.started:
        return
    for name in ("delivery", "onboarding"):
        try:
            stopper = getattr(_optional(name), "stop", None)
            if callable(stopper):
                stopper()
        except Exception as exc:
            print(f"[organization] {name} did not stop: {type(exc).__name__}: {exc}")
    CTX.close()
    CTX.started = False
    CTX.problem = "The organization layer has stopped."


__all__ = ["CTX", "Context", "OrgError", "PracticeCompany", "Space", "shutdown", "start"]
