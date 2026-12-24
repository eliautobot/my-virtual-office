"""The two branches every organization test works with, and the people in them.

Plumbing has Main (OpenClaw). Engineering has Astra and Vega (Hermes) and Ops (OpenClaw); Astra leads it and owns the
duty "plan check". Two more sit in Plumbing and are only hired by the test about them: Nova (a Hermes connected the other
way, by its API server) and Clara (the office's own Claude Code provider). Who they are is read from the office's own roster; nothing here knows how the office stores it.
"""

import dataclasses
import json

from .lab import Lab
from .office import KEY, Agent, ContractGap, Office, until, val

PLUMBING, ENGINEERING = "QA_PLUMBING", "QA_ENGINEERING"
DUTY = "plan check"
# (a suite does in minutes what a company does in days: the office-wide limits are raised as its owner may)
OFFICE_LIMITS = {"wakesPerHour": 1000, "wakesPerDay": 10000}
LIMITS = {"wakesPerHour": 500, "wakesPerDay": 5000, "turnsPerThread": 30, "openJobs": 200, "maxMinutesPerTurn": 5}


@dataclasses.dataclass
class Worker:
    key: str          # the office's roster key
    name: str
    provider: str     # openclaw | hermes
    script: str       # the worker's name in the scripted model
    branch: str = ""
    role: str = ""
    agent_key: str = ""
    door: Agent = None


CREW = {"main", "ops", "astra", "vega", "nova", "clara"}


def roster(office):
    """{the worker's name in the scripted model: its row of the office's roster}, for the agents that are there now. A Hermes
    backend calls its only agent "default"; which one it is, its connection's label says."""
    listed, saved = office.send("GET", "/agents-list"), office.send("GET", "/api/connections")
    labels = {f"pl-{row.get('id')}": str(row.get("label") or "").lower() for row in (saved.body or {}).get("connections") or []}
    rows = {}
    for row in (listed.body or {}).get("agents") or []:
        name = str(row.get("providerAgentId") or row["key"])
        if row.get("available"):
            rows[name if name in CREW else labels.get(row.get("providerConnectionId"), name)] = row
    return rows


class Team:
    """The office's workers. ``main``, ``astra``, ``vega``, ``ops``, ``nova`` and ``clara`` are Workers; ``all`` is
    everybody but the last two."""

    def __init__(self, office: Office, lab: Lab):
        self.office, self.lab = office, lab
        rows = until("the lab's agents in the roster", lambda: (lambda found: found if CREW <= set(found) else None)(roster(office)), timeout=90)
        for name in CREW:
            setattr(self, name, Worker(rows[name]["key"], name.capitalize(), rows[name]["providerKind"], name))
        self.all = [self.main, self.astra, self.vega, self.ops]
        self.others = [self.nova, self.clara]
        for worker in self.others:
            worker.branch, worker.role = PLUMBING, "Newcomer"
        self.main.branch, self.main.role = PLUMBING, "Plumber"
        self.astra.branch, self.astra.role = ENGINEERING, "Engineer"
        self.vega.branch, self.vega.role = ENGINEERING, "Checker"
        self.ops.branch, self.ops.role = ENGINEERING, "Draughtsman"
        self.lead = {PLUMBING: self.main, ENGINEERING: self.astra}

    def by_key(self, key):
        return next(worker for worker in self.all if worker.key == key)

    # ── the owner sets the company up ──
    def seat(self):
        """Branches and who sits in them: the office's own layout file is the owner of both."""
        reply = self.office.send("GET", "/api/office-config")
        config = reply.body
        assert reply.status == 200 and isinstance(config, dict), reply
        config["branches"] = [b for b in config.get("branches") or [] if b["id"] not in (PLUMBING, ENGINEERING)] + [
            {"id": PLUMBING, "name": "Plumbing", "emoji": "🔧", "color": "#2b7bff", "theme": "branch-blue"},
            {"id": ENGINEERING, "name": "Engineering", "emoji": "📐", "color": "#ff8a00", "theme": "branch-gold"}]
        everybody = [*self.all, *self.others]
        mine = {worker.key for worker in everybody}
        config["agents"] = [a for a in config.get("agents") or [] if a.get("id") not in mine] + [
            {"id": w.key, "statusKey": w.key, "name": w.name, "role": w.role, "emoji": "🙂", "color": "#888888",
             "gender": "M", "branch": w.branch} for w in everybody]
        revision = {k: v for k, v in reply.headers.items() if k.lower() == "x-vo-rev"}
        saved = self.office.send("POST", "/api/office-config", config, headers=revision)
        assert saved.status == 200, saved
        until("the organization to see both branches", lambda: self._sees_branches(), timeout=30)

    def _sees_branches(self):
        text = json.dumps(self.office.get("directory"))
        return PLUMBING in text and ENGINEERING in text

    def policy(self, **patch):
        """Branch rules under which the lab works (a test that needs others sets them and puts these back)."""
        for branch in (PLUMBING, ENGINEERING):
            reply = self.office.set_branch(branch, **{
                "purpose": f"{branch.lower()} work", "lead": self.lead[branch].key, "accepts": "anyone",
                "autonomy": "limits", "review": "other" if branch == ENGINEERING else "none", "limits": LIMITS, **patch})
            assert reply.status == 200, f"branch {branch} not saved: {reply}"
        for worker in [*self.all, *self.others]:
            duties = [DUTY] if worker is self.astra else []
            reply = self.office.set_member(worker.key, role=worker.role, duties=duties)
            assert reply.status == 200, f"member {worker.key} not saved: {reply}"

    def state(self, worker):
        return val(self.office.member(worker.key), "state")

    def confirmations(self, worker):
        """The two answers of a good newcomer: the lead by name, then (only if the office corrects it) by key.
        The contract does not say which of the two `lead` means."""
        lead = self.lead[worker.branch]
        return [{"say": "Thank you, I know where I am.", "when": "confirm_orientation",
                 "actions": [{"do": "confirm_orientation", "code": "$CODE", "role": worker.role, "lead": spelled}]}
                for spelled in (lead.name, lead.key)]

    def hire(self, worker):
        """Invite one worker and see it through its orientation."""
        self.lab.script(worker.script, *self.confirmations(worker), replace=True)
        before = self.lab.seq()
        reply = self.office.invite(worker.key)
        assert reply.status in (200, 201, 202), f"inviting {worker.key}: {reply}"
        self.lab.wait_note(worker.script, before)
        until(f"{worker.name} to be ready", lambda: self.state(worker) == "ready", timeout=120)
        self.lab.script(worker.script, replace=True)
        self.give_door(worker, reply)

    def give_door(self, worker, invited=None):
        worker.agent_key = self._key(worker, invited)
        worker.door = Agent(self.office.url, worker.agent_key, worker.name)

    def _key(self, worker, invited):
        """The worker's own key: the contract says there is one per agent, not where a person or the agent gets it."""
        places = [invited.raw.decode("utf-8", "replace") if invited else "", json.dumps(self.office.get("members/" + worker.key))]
        places += [row["text"] for row in self.lab.asked(worker.script)]
        for text in places:
            hit = KEY.search(text)
            if hit:
                return hit.group(0)
        route = f"members/{worker.key}/key"
        for body in ({"action": "issue"}, {}):
            reply = self.office.send("POST", "/api/org/" + route, body)
            hit = KEY.search(reply.raw.decode("utf-8", "replace"))
            if hit:
                return hit.group(0)
        raise ContractGap(f"{worker.name} is ready but neither the invitation's answer, its member record, its notes nor "
                          f"POST /api/org/{route} ({reply}) gives its mvo_agent_ key: MCP and HTTP cannot be used")

    def hire_all(self):
        self.seat()
        self.policy()
        raised = self.office.offer("limits", [("POST", "settings", {"limits": OFFICE_LIMITS})])
        assert raised.status == 200, f"the office-wide limits were not saved: {raised}"
        for worker in self.all:
            if self.state(worker) != "ready":
                self.hire(worker)
            elif worker.door is None:   # (hired by an earlier test)
                self.give_door(worker)
        return self
