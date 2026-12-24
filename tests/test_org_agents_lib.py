"""Shared by the tests of the parts that reach agents (no tests of its own): the core's scratch company with a clock that
moves, and a provider that does what a script says. No real provider, agent, port or data folder is touched."""

import json
import re
import threading
import time
from unittest import mock

from test_org_core_lib import Clock, Company, CompanyCase, Roster  # noqa: F401  (also puts app/ on the path)

from office_org import delivery  # noqa: E402


class MovingClock(Clock):
    """Every look at it is a little later, as in real life: what happened first has the smaller time."""

    def __init__(self):
        super().__init__()
        self._lock = threading.Lock()

    def __call__(self):
        with self._lock:
            self.now += 0.001
            return self.now


def block(*items):
    return "```mvo-actions\n" + json.dumps({"actions": list(items)}) + "\n```"


def finish(job, result="It is done."):
    """What an agent says that takes a job and does it at once."""
    return "On it.\n" + block({"do": "answer_work", "job": job, "answer": "accept"}, {"do": "update_work", "job": job, "state": "working"},
                              {"do": "update_work", "job": job, "state": "done", "result": result})


def code_in(note):
    """The code an orientation or refresher asks to be repeated, or None for any other note."""
    found = re.findall(r'"do": "confirm_orientation", "code": "(\w+)"', note)
    return found[-1] if found else None


def is_question(note):
    """Whether this is the one question where jobs stand."""
    return "The office asks this only once." in note


def confirm(note, role="none", lead="none"):
    return "Thanks, glad to be here.\n" + block({"do": "confirm_orientation", "code": code_in(note), "role": role, "lead": lead})


class Provider:
    """agent_turn. ``script(agent, note, number)`` answers a reply text, a whole result, or an exception to raise; ``number`` counts
    this agent's turns from 1."""

    def __init__(self, script=lambda agent, note, number: "nothing to add"):
        self.script = script
        self.calls = []                 # (agent, note, label)
        self.timeouts = []
        self.busy, self.most, self.twice = set(), 0, []
        self.hold = None                # an Event every turn waits for after it was accepted
        self.accepted = threading.Semaphore(0)
        self.chats = {}                 # (agent, slot) of the private chats behind group chats -> what was sent there
        self.files = {}                 # (agent, slot) -> the ids of the files that went with each of those
        self.made = {}                  # agent -> what its answers bring besides words: files, media, missing, work
        self._lock = threading.Lock()

    def __call__(self, agent, text, timeout, label, on_event, slot=None, first=None, files=(), first_files=None):
        with self._lock:
            if slot is not None:        # (a chat that is new gets the whole story, like provider_layer_turns.run_turn)
                files = files if (agent, slot) in self.chats else first_files or ()
                self.files.setdefault((agent, slot), []).append([one["id"] for one in files])
                text = text if (agent, slot) in self.chats else first
                self.chats.setdefault((agent, slot), []).append(text)
            self.calls.append((agent, text, label))
            self.timeouts.append(timeout)
            number = sum(1 for call in self.calls if call[0] == agent)
            if agent in self.busy:
                self.twice.append(agent)
            self.busy.add(agent)
            self.most = max(self.most, len(self.busy))
        try:
            said = self.script(agent, text, number)
            if isinstance(said, BaseException):
                raise said
            run = f"run-{agent}-{number}"
            if not isinstance(said, dict) or said.get("runId"):
                on_event({"type": "run.accepted", "runId": run})
                self.accepted.release()
                if self.hold is not None:
                    self.hold.wait(20)
            if not isinstance(said, str):
                return said
            return {"ok": True, "reply": said, "tools": [], "sessionId": "s", "runId": run, "sent": True, "uncertain": False,
                    **self.made.get(agent, {})}
        finally:
            with self._lock:
                self.busy.discard(agent)

    def notes(self, agent=None):
        """What this agent (or everybody) was sent, without the questions where its jobs stand."""
        return [text for who, text, _label in list(self.calls) if agent in (None, who) and not is_question(text)]

    def questions(self, agent=None):
        return [text for who, text, _label in list(self.calls) if agent in (None, who) and is_question(text)]


class AgentsCase(CompanyCase):
    """A company, a provider and a worker that looks often."""

    def setUp(self):
        with mock.patch(f"{Company.__module__}.Clock", MovingClock):
            super().setUp()
        for name, value in (("TICK_SEC", 0.01), ("ERROR_WAIT_SEC", 0.02)):
            patcher = mock.patch.object(delivery, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.provider = Provider()
        self.worker = None
        self.addCleanup(self.close_worker)

    def work(self, script=None, **more):
        """Start the worker with this script."""
        if script is not None:
            self.provider.script = script
        self.worker = delivery.Worker(self.service, self.provider, **more)
        self.worker.start()
        return self.worker

    def close_worker(self):
        if self.worker is not None:
            if self.provider.hold is not None:
                self.provider.hold.set()
            self.worker.stop(wait=10)
            self.worker = None

    def until(self, what, seconds=15):
        end = time.monotonic() + seconds
        while not what():
            if time.monotonic() > end:
                self.fail(f"it did not come to that; deliveries: {self.states()}")
            time.sleep(0.005)

    def states(self, agent=None):
        """[(agent, reason, state, error)] of all deliveries that were not cancelled when the agents were hired."""
        with self.co.store.read() as tx:
            rows = tx.rows("delivery", "WHERE NOT (reason = 'orientation' AND state = 'cancelled') ORDER BY created, rowid")
        return [(row["agent"], row["reason"], row["state"], row["error"]) for row in rows if agent in (None, row["agent"])]

    def quiet(self):
        """Nothing is due and nothing is under way."""
        with self.co.store.read() as tx:
            due = tx.value("SELECT COUNT(*) FROM delivery WHERE state = 'sending' OR (state = 'queued' AND held = '' AND not_before <= ?)", (tx.now,))
        return not due and not self.worker.turns()

    def settle(self):
        """Wait until the worker has nothing left to do, and stays that way."""
        for _ in range(3):
            self.until(self.quiet)
            time.sleep(0.03)

    def words(self, thread):
        return [(row["author"], row["text"]) for row in self.service.thread(self.me, thread)["messages"] if row["author_kind"] != "system"]

    def state_of(self, job):
        return self.service.job(self.me, job["id"])["state"]

    def set_limit(self, **limits):
        self.service.set_settings(self.me, {"limits": limits})


def lost(error="The answer was lost."):
    return {"ok": False, "reply": "", "error": error, "sent": True, "uncertain": True, "runId": ""}


def down(error="The provider is not running."):
    return {"ok": False, "reply": "", "error": error, "sent": False, "uncertain": False, "runId": "", "code": "layer_down"}
