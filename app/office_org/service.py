"""Every operation of the organization layer (docs/dev/ORGANIZATION-CONTRACT.md section 6).

Routes, MCP, reply actions and the delivery worker all act through this one class, so who may do what is decided
once. A method takes an Actor made from a verified identity, does its work in one short transaction and answers plain
dicts named like the contract's columns, or raises OrgError. The roster and the branches are read before the
transaction (they belong to office-config and the providers); nothing reaches the network inside it.

What a change causes is saved with it: its events, the deliveries that wake an agent, the questions for a person.
The page stream and office life hear of it after the commit.
"""

import contextlib
import hashlib
import json
import secrets
import threading
import time

from . import groups, model
from .groups import Groups
from .model import AGENT, HUMAN, OFFICE, Actor, OrgError, clean_text
from .store import Outbox, new_id

ROSTER_TTL_SEC = 1.0
REQUEST_KEEP_MS = 7 * model.DAY_MS
HUDDLE_MS = 10 * 60 * 1000          # coworkers of two branches who wrote on one job this recently are in a huddle
TICK_SEC = 30.0
PAGE = 50
PAGE_MAX = 200
NEEDS_MAX = 200
NEWS_JOBS = 100
NEWS_MESSAGES = 30
PREVIEW = 500
COMPANY = "company"

_JOB_SEEN = ("(job.from_branch = :branch OR job.to_branch = :branch OR EXISTS(SELECT 1 FROM participant "
             "WHERE participant.job = job.id AND participant.agent = :me))")
_THREAD_SEEN = ("(thread.kind = 'company' OR (thread.kind = 'branch' AND thread.branch = :branch) OR "
                "(thread.kind = 'direct' AND :party IN (thread.a, thread.b)) OR (thread.kind = 'group' AND EXISTS(SELECT 1 FROM room, "
                "json_each(room.members) AS one WHERE room.id = thread.room AND one.value = :me)) OR (thread.kind = 'job' AND "
                f"EXISTS(SELECT 1 FROM job WHERE job.id = thread.job AND {_JOB_SEEN})))")
_OPEN = "(" + ", ".join(f"'{state}'" for state in model.OPEN_STATES) + ")"

# Open jobs nobody will move by themselves, with the moment something about them last changed or was said, or a part of
# them last changed (contract section 4, "Quiet"). One query for any number of jobs; every subquery is a look into an index.
_STILL = f"""SELECT job.id, job.owner, job.to_branch, MAX((SELECT event.at FROM event WHERE event.job = job.id
        AND event.type <> 'org.delivery' ORDER BY event.seq DESC LIMIT 1),
        COALESCE((SELECT MAX(part.updated) FROM job AS part WHERE part.parent = job.id), 0)) AS last
    FROM job WHERE job.state IN ({', '.join(f"'{state}'" for state in model.QUIET_STATES)}) AND job.owner_kind = 'agent'
      AND job.offer_to IS NULL
      AND NOT EXISTS(SELECT 1 FROM delivery WHERE delivery.job = job.id AND delivery.agent = job.owner
        AND delivery.state IN ('queued', 'sending'))
      AND NOT EXISTS(SELECT 1 FROM approval WHERE approval.job = job.id AND approval.state = 'open')
      AND NOT EXISTS(SELECT 1 FROM job AS part WHERE part.parent = job.id AND (part.state IN {_OPEN}
        OR EXISTS(SELECT 1 FROM delivery WHERE delivery.job = part.id AND delivery.agent = job.owner
          AND delivery.state IN ('queued', 'sending'))))
      AND NOT EXISTS(SELECT 1 FROM delivery AS asked JOIN message AS question ON question.id = asked.message
        WHERE asked.job = job.id AND asked.state IN ('queued', 'sending') AND asked.agent <> job.owner
          AND question.author_kind = 'agent' AND question.author = job.owner AND json_extract(question.meta, '$.question')
          AND NOT EXISTS(SELECT 1 FROM event AS said JOIN message AS later ON later.id = json_extract(said.data, '$.message')
            WHERE said.job = job.id AND said.type = 'org.message' AND later.seq > question.seq AND later.author_kind = 'agent'
              AND (later.author = asked.agent OR (later.author = job.owner AND json_extract(later.meta, '$.question')))))"""

_GONE = "There is no such {0}, or you cannot see it."
_JOB_FIELDS = ("title", "goal", "done_when", "to_branch", "to_agent", "duty", "priority", "due", "parent")
_STEP_FIELDS = ("title", "goal", "done_when", "to_branch", "to_agent", "duty", "priority")


def _part(text, where):
    """The start of a long text for a question to a person, who is told that there is more and where."""
    if len(text) <= PREVIEW:
        return text
    return f"{text[:PREVIEW].rstrip()}…\n\n(These are the first {PREVIEW} of {len(text)} characters. All of it is in {where}.)"


def _worded(lead, title, text, where):
    """``(title, detail)`` of a question about a job. A title that does not fit is whole in the detail."""
    whole, limit = f"{lead} {title}", model.LIMITS_TEXT["title"]
    if len(whole) <= limit:
        return whole, _part(text, where)
    return whole[:limit - 1].rstrip() + "…", f"{title}\n\n{_part(text, where)}".rstrip()


def _fair(rows, most, who):
    """At most ``most`` rows in their order: first the oldest of everybody, then everybody's second, and so on."""
    turn, seen = [], {}
    for row in rows:
        seen[who(row)] = seen.get(who(row), 0) + 1
        turn.append(seen[who(row)])
    kept = sorted(sorted(range(len(rows)), key=lambda index: (turn[index], index))[:most])
    return [rows[index] for index in kept]


def party(kind, ident):
    """One side of a direct conversation, as kept in thread.a and thread.b."""
    return f"{kind}:{ident}"


class Office:
    """Who is in the office right now: the roster and the branches, as office-config and the providers have them."""

    def __init__(self, rows, branches, branch_of, known):
        self.agents = {row["key"]: row for row in rows}
        self.branches = {row["id"]: row for row in branches}
        self.home = {key: branch if branch in self.branches else None for key, branch in branch_of.items()}
        self.known = known

    def name(self, agent):
        row = self.agents.get(agent)
        return str((row or {}).get("name") or agent)

    def members(self, branch):
        return [key for key, home in self.home.items() if home == branch]


class Service(Groups):
    """``call(name, *args, default=None)`` reaches the injected callables; ``publish(frame)`` the page stream."""

    def __init__(self, store, call, publish=None, life=None, identity=None, files=None, roster_ttl=ROSTER_TTL_SEC):
        self.store = store
        self.call = call
        self.identity = identity
        self.files = files
        self._publish_frame = publish
        self._publish_life = None if store.is_practice else life     # (the practice company never shows in the office)
        self._roster_ttl = roster_ttl
        self._office = None
        self._office_at = 0.0
        self._office_lock = threading.Lock()
        self._live_lock = threading.Lock()
        self._health_told = {}
        self._huddles_told = {}
        self._ticked = 0.0
        self._here = set()                   # who could be reached when claim() last looked
        self.sweep = threading.Event()       # private chats of deleted group chats may be left (delivery.py removes them)

    # ── the office ───────────────────────────────────────────────────────
    def office(self):
        """The current Office; the last one known while the roster cannot be read."""
        with self._office_lock:
            if self._office is not None and self._office.known and \
                    time.monotonic() - self._office_at < self._roster_ttl:
                return self._office
            rows = self.call("roster_rows")
            if not isinstance(rows, list):
                if self._office is None:
                    return Office([], [], {}, False)
                self._office.known = False
                return self._office
            rows = [{**row, "key": str(row["key"])} for row in rows if isinstance(row, dict) and row.get("key")]
            branches = [{**row, "id": str(row["id"])} for row in self.call("branches", default=None) or []
                        if isinstance(row, dict) and row.get("id")]
            homes = {row["key"]: self.call("branch_of", row["key"]) for row in rows}
            self._office = Office(rows, branches, homes, True)
            self._office_at = time.monotonic()
            return self._office

    @contextlib.contextmanager
    def _change(self):
        office = self.office()
        with self.store.write() as tx:
            tx.frames, tx.life = [], []
            # (a job shown while it is being changed has just been heard of, before its event is even written)
            tx.quiet = lambda job=None, branch=None: {} if job else self._quiet(tx, office, branch)
            tx.request = None        # the request id this change is saved under (_begin)
            tx.rules = {}
            tx.guest = None          # an agent whose answer to a group chat is written down, invited or not (post)
            yield tx, office
            self._settle(tx, office)

    @contextlib.contextmanager
    def _view(self):
        office = self.office()
        with self.store.read() as tx:
            found = []

            def quiet(**_which):
                """Every quiet job, looked up once: a view never changes while it is read."""
                if not found:
                    found.append(self._quiet(tx, office))
                return found[0]
            tx.quiet = quiet
            tx.rules = {}
            tx.guest = None
            yield tx, office

    def _quiet(self, tx, office, branch=None):
        """``{job id: {since, branch}}`` of the quiet jobs, all or only this branch's. ``since`` is when a job was last
        heard of. Recorded practice workers are no agents of the office and nobody can wake them: they are never
        quiet, the recording just waits for the person."""
        if self.store.is_practice:
            return {}
        minutes = self._settings(tx)["quietMinutes"]
        where, args = ("", ()) if branch is None else (" AND job.to_branch = ?", (branch,))
        out = {}
        for row in tx.query(_STILL + where, args):
            since = model.quiet_since(row["last"], tx.now, minutes)
            if since is not None and row["owner"] in office.agents:
                out[row["id"]] = {"since": since, "branch": row["to_branch"]}
        return out

    def _settle(self, tx, office):
        """Last step of a change: what its branches look like now, then everything it tells the page and the office."""
        health = {branch: self._health(tx, office, branch) for branch in tx.touched if branch in office.branches}
        if tx.frames and health:
            tx.frames[-1]["health"] = health
        life = tx.life + self._live_news(tx, office, health)
        frames = tx.frames

        def tell():
            if self._publish_frame is not None:
                for frame in frames:
                    self._publish_frame(frame)
            self._tell_life(life)
        if frames or life:
            tx.after.append(tell)

    def _tell_life(self, events):
        if self._publish_life is not None:
            for event in events:
                self._publish_life(event)

    def _live_news(self, tx, office, health):
        """Office life events for branches whose health, and huddles whose people, are not as last told."""
        if self._publish_life is None:
            return []
        news = []
        huddles = self._huddles(tx, office)
        with self._live_lock:
            for branch, counts in health.items():
                shown = {name: counts[name] for name in ("level", "open", "waiting", "blocked", "needs", "done")}
                if self._health_told.get(branch) != shown:
                    self._health_told[branch] = shown
                    news.append({"type": "branch.health", "at": tx.now, "branch": branch, **shown})
            for job in [job for job in self._huddles_told if job not in huddles]:
                del self._huddles_told[job]
                news.append({"type": "huddle.end", "at": tx.now, "job": job})
            for job, row in huddles.items():
                if self._huddles_told.get(job) != row["agents"]:
                    self._huddles_told[job] = row["agents"]
                    news.append({"type": "huddle.start", "at": tx.now, **row})
        return news

    def announce(self):
        """Tell office life what stands open (at start, and whenever it may have forgotten)."""
        with self._live_lock:
            self._health_told.clear()
            self._huddles_told.clear()
        with self._view() as (tx, office):
            life = []
            for job in tx.rows("job", "WHERE state IN ('waiting', 'blocked', 'review') ORDER BY updated"):
                life.append(self._standing(job, tx.now))
            life += self._live_news(tx, office, {branch: self._health(tx, office, branch) for branch in office.branches})
        self._tell_life([event for event in life if event])

    @staticmethod
    def _standing(job, at):
        """The office life event for a job that waits, is blocked or is in review."""
        if job["owner_kind"] != AGENT:
            return None
        event = {"at": at, "agent": job["owner"], "job": job["id"], "number": job["number"], "branch": job["to_branch"]}
        if job["state"] == "waiting":
            return {**event, "type": "work.wait", "on": job["waiting_on"], "onKind": job["waiting_kind"]}
        if job["state"] == "blocked":
            return {**event, "type": "work.blocked"}
        return {**event, "type": "work.review", "to": job["reviewer"] if job["reviewer_kind"] == AGENT else None}

    # ── small readers ────────────────────────────────────────────────────
    def _enter(self, tx, office, actor, write=False):
        """The actor, when it may act here at all. An agent must be in the office and invited; to change something it
        must have finished its orientation."""
        model.check_actor(actor)
        if not actor.is_agent:
            return actor
        if actor.id not in office.agents:
            if not office.known:
                raise OrgError(503, "unavailable", "The office cannot read its agents right now. Try again in a moment.")
            raise OrgError(403, "unknown_agent", "This agent is not in the office.")
        if tx.guest == actor.id:
            return actor
        member = self._member(tx, actor.id)
        if member["state"] == "not_invited":
            raise OrgError(403, "not_invited", "A person has not invited this agent yet.")
        if write and not model.is_ready(member):
            raise OrgError(403, "not_ready", "Finish your orientation first (confirm_orientation), then you can do this.")
        return actor

    def _begin(self, tx, office, actor, op, request_id, *asked):
        """The start of every change somebody asks for: may they make it, and did they already? The saved result of a
        request that was carried out before, else None. ``asked`` is everything the request says."""
        self._enter(tx, office, actor, write=True)
        if request_id is not None:
            if not isinstance(request_id, str) or not 1 <= len(request_id) <= 120:
                raise OrgError(400, "invalid", "requestId must be a text of at most 120 characters.", field="requestId")
            digest = hashlib.sha256(json.dumps([op, *asked], sort_keys=True, default=str).encode()).hexdigest()
            known = tx.query("SELECT op, digest, result FROM request WHERE actor_kind = ? AND actor = ? AND id = ?",
                             (actor.kind, actor.id, request_id))
            if known:
                # (the ids of a reply are the office's own: after a restart it may address the same words a little differently)
                same = known[0]["digest"] in (None, digest) or actor.via == model.REPLY
                if known[0]["op"] != op or not same:
                    raise OrgError(409, "request_id_used", "This requestId was already used for a different request. "
                                                           "Nothing was changed; use a new one.")
                return json.loads(known[0]["result"])
            tx.request = (op, request_id, digest)
        if actor.is_agent and not self.store.is_practice:
            self._may_act(tx, office, actor)
            tx.run("DELETE FROM written WHERE agent = ? AND (at <= ? OR at > ?)", (actor.id, tx.now - model.HOUR_MS, tx.now))
            tx.insert("written", {"agent": actor.id, "at": tx.now})
        return None

    def _may_act(self, tx, office, actor):
        """An agent acts while it is not paused and within its budget of changes. The answer to a turn the office gave is
        counted (_begin) but never refused: the office asked for it."""
        if actor.via == model.REPLY:
            return
        settings = self._settings(tx)
        paused = "Everybody is" if settings["company"]["paused"] else "You are" if self._member(tx, actor.id)["paused"] else ""
        if paused and not tx.value("SELECT 1 FROM delivery WHERE agent = ? AND state = 'sending' LIMIT 1", (actor.id,)):
            raise OrgError(409, "paused", f"{paused} paused. You can look around, but you cannot change anything until a person "
                                          "lets the work go on.")
        windows = [(model.WRITES_PER_MINUTE, 60000, "a minute")]        # (a brake against a flood, never off)
        if not settings["limitsOff"]["office"] and not model.no_limits(settings, office.home.get(actor.id)):
            windows.append((settings["writesPerHour"], model.HOUR_MS, "an hour"))
        for most, period, every in windows:
            # (the change that has to leave the window before there is room for another)
            oldest = tx.value("SELECT at FROM written WHERE agent = ? AND at > ? AND at <= ? ORDER BY at DESC LIMIT 1 OFFSET ?",
                              (actor.id, tx.now - period, tx.now, most - 1), None)
            if oldest is not None:
                wait = -(-(oldest + period - tx.now) // 1000)
                raise OrgError(429, "slow_down", f"You changed {most} things within {every}, which is as much as one agent may. "
                                                 f"Go on in {wait} seconds.", retry_after=wait)

    @staticmethod
    def _scope(office, actor):
        """SQL condition values for what the actor may see: ``(job condition, thread condition, values)``."""
        if not actor.is_agent:
            return "1", "1", {}
        return _JOB_SEEN, _THREAD_SEEN, {"branch": office.home.get(actor.id), "me": actor.id,
                                         "party": party(AGENT, actor.id)}

    @staticmethod
    def _member(tx, agent):
        return tx.row("member", agent, "agent") or model.default_member(agent)

    @staticmethod
    def _policy(tx, branch):
        return tx.row("branch", branch) or model.default_branch(branch)

    @staticmethod
    def _settings(tx):
        saved = {row["key"]: json.loads(row["value"]) for row in tx.rows("settings")}
        out = {}
        for name, default in model.SETTINGS.items():
            value = saved.get(name, default)
            out[name] = {**default, **value} if isinstance(default, dict) and isinstance(value, dict) else value
        return out

    def _staff(self, tx, office, agents):
        """The rows model.route and model.pick_reviewer choose from."""
        out = []
        for agent in agents:
            member = self._member(tx, agent)
            load = tx.value(f"SELECT COUNT(*) FROM job WHERE owner_kind = 'agent' AND owner = ? AND state IN {_OPEN}", (agent,))
            out.append({"agent": agent, "duties": member["duties"], "ready": model.is_ready(member) and agent in office.agents,
                        "paused": member["paused"], "open_jobs": load})
        return out

    def _find_job(self, tx, office, actor, ref):
        """A job by id or number, when the actor may see it. Someone else's job and no job look the same."""
        ref = str(ref or "").strip()
        number = ref.lstrip("#")
        job = tx.row("job", int(number), "number") if number.isascii() and number.isdigit() and len(number) < 16 \
            else tx.row("job", ref)
        if job is None or not self._sees_job(tx, office, actor, job):
            raise OrgError(404, "not_found", _GONE.format("job"))
        return job

    def _sees_job(self, tx, office, actor, job):
        if not actor.is_agent:
            return True
        home = office.home.get(actor.id)
        return (home is not None and home in (job["from_branch"], job["to_branch"])) or self._takes_part(tx, job["id"], actor.id)

    sees_job = _sees_job        # (delivery.py asks before it puts a job into a note)

    @staticmethod
    def _takes_part(tx, job, agent):
        return bool(tx.value("SELECT 1 FROM participant WHERE job = ? AND agent = ?", (job, agent)))

    def _sees_thread(self, tx, office, actor, thread):
        if not actor.is_agent or thread["kind"] == COMPANY:
            return True
        if thread["kind"] == "branch":
            return office.home.get(actor.id) == thread["branch"]
        if thread["kind"] == "direct":
            return party(AGENT, actor.id) in (thread["a"], thread["b"])
        if thread["kind"] == groups.ROOM:
            return self._in_room(tx, actor.id, thread)
        return self._sees_job(tx, office, actor, tx.row("job", thread["job"]))

    @staticmethod
    def _agent(office, agent):
        """An agent key a request named, checked against the roster."""
        if not isinstance(agent, str) or agent not in office.agents:
            raise OrgError(404, "unknown_agent", f"There is no agent '{str(agent)[:80]}' in the office.")
        return agent

    @staticmethod
    def _branch(office, branch):
        if not isinstance(branch, str) or branch not in office.branches:
            raise OrgError(404, "unknown_branch", f"There is no team '{str(branch)[:80]}' in the office.")
        return branch

    # ── what others see ──────────────────────────────────────────────────
    def _review_rule(self, tx, job):
        """How the job's work is checked: the strictest rule of the branches that had it and of the one that has it."""
        branch = job["to_branch"]
        if branch not in tx.rules:
            tx.rules[branch] = self._policy(tx, branch)["review"] if branch else "none"
        return model.strictest(job["review"], tx.rules[branch])

    @staticmethod
    def _earlier_owners(tx, job):
        """Every agent that ever had the job, from the record."""
        return {row["agent"] for row in tx.query(
            "SELECT DISTINCT json_extract(data, '$.owner') AS agent FROM event WHERE job = ? AND type = 'org.job' "
            "AND json_extract(data, '$.owner_kind') = 'agent'", (job["id"],))}

    def _message_view(self, tx, office, actor, message):
        """A message as this reader may see it: a brief names parts and notes of branches an agent may not look into."""
        if actor.is_agent and message["meta"].get("work"):       # (how an agent got to its answer is for the people)
            message = {**message, "meta": {name: value for name, value in message["meta"].items() if name != "work"}}
        if not actor.is_agent or not message["meta"].get("brief"):
            return message
        return {**message, "meta": {**message["meta"], "brief": self._brief_view(tx, office, actor, message["meta"]["brief"])}}

    def _brief_view(self, tx, office, actor, brief):
        if not actor.is_agent:
            return brief
        home = office.home.get(actor.id)
        return {**brief, "finished": [row for row in brief["finished"] if self._sees_job(tx, office, actor, tx.row("job", row["id"]))],
                # (a noted decision from before its branch was kept with it is shown to nobody but a person)
                "decisions": [row for row in brief["decisions"] if row.get("branch") in (None, home)
                              and ("branch" in row or row["state"] != "decided")]}

    def _job_view(self, tx, job):
        view = {name: value for name, value in job.items() if not name.startswith("offer_")}
        view["offer"] = {"to": job["offer_to"], "by": job["offer_by"], "note": job["offer_note"], "at": job["offer_at"]} \
            if job["offer_to"] else None
        view["thread"] = tx.value("SELECT id FROM thread WHERE job = ?", (job["id"],), None)
        view["needs_ok"] = bool(tx.value(
            "SELECT 1 FROM approval WHERE job = ? AND kind IN ('start', 'handoff') AND state = 'open'", (job["id"],)))
        view["needs_person"] = job["state"] in model.OPEN_STATES and job["owner"] is None
        view["review"] = self._review_rule(tx, job)
        quiet = tx.quiet(job=job["id"]).get(job["id"])
        view["quiet"], view["quiet_since"] = quiet is not None, quiet["since"] if quiet else None
        return view

    def _job_line(self, tx, job):
        """A job in a long list: its long texts come when it is opened."""
        return {name: value for name, value in self._job_view(tx, job).items() if name not in ("goal", "done_when", "result")}

    @staticmethod
    def _thread_view(thread):
        view = {name: thread[name] for name in ("id", "kind", "branch", "job", "a", "b", "created", "last", "paused", "room", "title")}
        view["parties"] = [dict(zip(("kind", "id"), side.split(":", 1))) for side in (thread["a"], thread["b"]) if side]
        return view

    def _branch_view(self, tx, office, branch, actor=OFFICE):
        policy = self._policy(tx, branch)
        shown = office.branches.get(branch) or {}
        view = {"name": str(shown.get("name") or branch), "emoji": shown.get("emoji") or "", "color": shown.get("color") or "",
                "exists": branch in office.branches, **policy, "limits_off": self._settings(tx)["limitsOff"]["branches"].get(branch)}
        if actor.is_agent and office.home.get(actor.id) != branch:
            # (another branch's agent sees the directory entry, not how the branch is run)
            view = {name: view[name] for name in ("id", "name", "emoji", "color", "purpose", "duties", "lead")}
            view["you_may_ask"] = model.may_reach(policy, actor.id, office.home.get(actor.id))
        return view

    def _member_view(self, tx, office, agent, actor=OFFICE):
        member = self._member(tx, agent)
        row = office.agents.get(agent) or {}
        branch = office.home.get(agent)
        lead = self._policy(tx, branch)["lead"] if branch else None
        view = {"agent": agent, "name": office.name(agent), "emoji": row.get("emoji") or "",
                "providerKind": row.get("providerKind") or "", "branch": branch, "is_lead": bool(lead) and lead == agent,
                "role": member["role"] or str(row.get("role") or ""), "duties": member["duties"], "state": member["state"],
                "paused": member["paused"], "in_office": agent in office.agents}
        if not actor.is_agent:
            orientation = {name: value for name, value in member["orientation"].items() if name != "code"}
            view.update(orientation=orientation, invited_at=member["invited_at"], ready_at=member["ready_at"],
                        last_seen_event=member["last_seen_event"], updated=member["updated"], caps=row.get("caps"),
                        refresher=model.needs_refresher(member, view["role"], branch, lead))
        return view

    def _health(self, tx, office, branch):
        counts = {}
        for row in tx.query(f"""SELECT state, COUNT(*) AS n, SUM(due IS NOT NULL AND due < :now) AS late, SUM(owner IS NULL) AS free,
                SUM(COALESCE(waiting_kind, '') = 'human') AS person FROM job
                WHERE to_branch = :branch AND state IN {_OPEN} GROUP BY state""", {"now": tx.now, "branch": branch}):
            counts[row["state"]] = row["n"]
            for name, value in (("overdue", row["late"]), ("unassigned", row["free"]), ("on_person", row["person"])):
                counts[name] = counts.get(name, 0) + value
        counts["quiet"] = sum(1 for row in tx.quiet(branch=branch).values() if row["branch"] == branch)
        counts["approvals"] = tx.value("SELECT COUNT(*) FROM approval WHERE state = 'open' AND branch = ?", (branch,))
        members = office.members(branch)
        if members:
            marks = ", ".join("?" * len(members))
            counts["uncertain"] = tx.value(
                f"SELECT COUNT(*) FROM delivery WHERE state IN ('uncertain', 'failed') AND reason <> 'group' AND agent IN ({marks})", members)
        counts["done"] = tx.value("SELECT COUNT(*) FROM job WHERE to_branch = ? AND state = 'done' AND closed > ?",
                                  (branch, tx.now - model.DAY_MS))
        return model.branch_health(counts)

    @staticmethod
    def _huddles(tx, office):
        """``{job: {job, number, branch, agents}}``: open jobs between branches whose people are talking now."""
        found = {}
        for row in tx.query(f"""SELECT DISTINCT message.author AS agent, job.id AS job, job.number, job.to_branch AS branch
                FROM message JOIN thread ON thread.id = message.thread JOIN job ON job.id = thread.job
                WHERE message.at > ? AND message.author_kind = 'agent' AND job.state IN {_OPEN}
                  AND job.from_branch IS NOT NULL AND job.from_branch IS NOT job.to_branch
                ORDER BY message.author""", (tx.now - HUDDLE_MS,)):
            if row["agent"] in office.agents:
                found.setdefault(row["job"], {"job": row["job"], "number": row["number"], "branch": row["branch"],
                                              "agents": []})["agents"].append(row["agent"])
        return {job: row for job, row in found.items() if len({office.home.get(agent) for agent in row["agents"]}) > 1}

    # ── writing helpers ──────────────────────────────────────────────────
    @staticmethod
    def _event(tx, kind, actor, data=None, view=None, **refs):
        """Record one event and queue its page frame. ``view`` is what the page needs and the record already has: the
        subject of an org.<x> frame stands under <x> itself (job, branch, member ...); everywhere else those are ids."""
        row = tx.event(kind, actor, data=data, **refs)
        tx.frames.append({"type": kind, **{name: value for name, value in row.items() if name != "type"}, **(view or {})})
        return row["seq"]

    @staticmethod
    def _life(tx, kind, job, seq, agent=None, **fields):
        tx.life.append({"type": kind, "at": tx.now, "ref": str(seq), "agent": agent, "job": job["id"],
                        "number": job["number"], "branch": job["to_branch"], **fields})

    @staticmethod
    def _finish(tx, actor, result):
        """The result of a change, saved under its request id so that asking again answers the same (_begin)."""
        if tx.request is not None:
            op, request_id, digest = tx.request
            tx.insert("request", {"actor_kind": actor.kind, "actor": actor.id, "id": request_id, "op": op, "digest": digest,
                                  "result": json.dumps(result, ensure_ascii=False), "at": tx.now})
            tx.run("DELETE FROM request WHERE at < ?", (tx.now - REQUEST_KEEP_MS,))
        return result

    @staticmethod
    def _fresh(row, version, what="job"):
        """409 when the caller looked at an older version."""
        if version is None:
            return
        if isinstance(version, bool) or not isinstance(version, int):
            raise OrgError(400, "invalid", "version must be a whole number.", field="version")
        if version != row["version"]:
            raise OrgError(409, "stale", f"This {what} changed since you looked (version {row['version']} now). Read it again.",
                           version=row["version"])

    def _thread(self, tx, kind, branch=None, job=None, sides=()):
        a, b = sorted(sides) if sides else (None, None)
        # (a branch has several: the one used last)
        found = tx.rows("thread", "WHERE kind = ? AND branch IS ? AND job IS ? AND a IS ? AND b IS ? ORDER BY last DESC, rowid DESC LIMIT 1",
                        (kind, branch, job, a, b))
        if found:
            return found[0]
        return tx.insert("thread", {"id": new_id("thr"), "kind": kind, "branch": branch, "job": job, "a": a, "b": b,
                                    "created": tx.now, "last": tx.now, "paused": False, "counted_from": 0, "room": None, "title": ""})

    @staticmethod
    def _join(tx, job, *agents):
        for agent in agents:
            tx.run("INSERT OR IGNORE INTO participant(job, agent, added) VALUES(?, ?, ?)", (job, agent, tx.now))

    @staticmethod
    def _awaits_ok(tx, job, agent=None):
        """Whether a person still has to OK that this job starts, or that it goes to this agent."""
        return bool(tx.value("SELECT 1 FROM approval JOIN job ON job.id = approval.job WHERE approval.job = ? AND approval.state = 'open' "
                             "AND (approval.kind = 'start' OR (approval.kind = 'handoff' AND job.offer_to = ?)) LIMIT 1", (job, agent)))

    def _wake(self, tx, office, agent, reason, cause, thread=None, job=None, message=None, dedupe=None, own=False):
        """Queue a wake; '' or why not. Nobody is woken before an invitation, in the practice company, or about a job that
        waits for a person's OK (except by a person), nor by themselves unless they asked for it (``own``)."""
        if cause.is_agent and cause.id == agent and not own:
            return "self"
        if self.store.is_practice:
            return "practice"
        if agent not in office.agents:
            return "gone"
        if self._member(tx, agent)["state"] == "not_invited":
            return "not_invited"
        if job and not cause.is_person and self._awaits_ok(tx, job, agent):
            return "needs_ok"
        delivery, new = Outbox.enqueue(tx, agent, reason, thread, job, message, dedupe, 0, cause)
        if new:
            self._delivery_event(tx, office, tx.row("delivery", delivery), OFFICE)
        return ""

    def _delivery_event(self, tx, office, row, actor):
        branch = office.home.get(row["agent"])
        work = tx.value("SELECT to_branch FROM job WHERE id = ?", (row["job"],), None) if row["job"] else None
        # (a turn that ends can leave a job quiet, also one of another branch)
        tx.touched.update(name for name in (branch, work) if name)
        return self._event(tx, "org.delivery", actor, {"id": row["id"], "state": row["state"], "reason": row["reason"]},
                           {"delivery": self._delivery_view(row)}, job=row["job"], thread=row["thread"], branch=branch,
                           agent=row["agent"])

    @staticmethod
    def _delivery_view(row):
        view = {name: row[name] for name in ("id", "agent", "reason", "thread", "job", "message", "state", "attempts",
                                             "not_before", "run_id", "error", "created", "updated", "sent", "held")}
        view["held_why"] = model.HELD.get(row["held"], "")
        return view

    def _say(self, tx, thread, author, text, *, mentions=(), reply_to=None, job=None, meta=None):
        """Append a message to a conversation; the message as others see it."""
        message = {"id": new_id("msg"), "thread": thread["id"], "author_kind": author.kind, "author": author.id,
                   "text": text, "mentions": list(mentions), "reply_to": reply_to, "job": job, "at": tx.now, "meta": meta or {}}
        tx.insert("message", message)
        message["seq"] = tx.value("SELECT seq FROM message WHERE id = ?", (message["id"],))
        tx.update("thread", thread["id"], {"last": tx.now})
        self._event(tx, "org.message", author, {"message": message["id"]}, {"message": message}, thread=thread["id"],
                    job=job, branch=thread["branch"])
        return message

    def _save_job(self, tx, job, patch, actor, change, **data):
        """Write a job's new values with their event. Answers the new row and the event's number."""
        new = {**job, **patch, "version": job["version"] + 1, "updated": tx.now}
        new["closed"] = tx.now if new["state"] in model.FINAL_STATES else None
        tx.update("job", job["id"], {name: value for name, value in new.items() if value != job[name]})
        self._join(tx, job["id"], *(new[name] for name, kind in (("owner", "owner_kind"), ("reviewer", "reviewer_kind"))
                                    if new[kind] == AGENT))
        if new["offer_to"]:
            self._join(tx, job["id"], new["offer_to"])
        tx.touched.update(branch for branch in (job["to_branch"], new["to_branch"]) if branch)
        facts = {"change": change, "from": job["state"], "to": new["state"], "version": new["version"],
                 "owner_kind": new["owner_kind"], "owner": new["owner"],
                 **({"reviewer_kind": new["reviewer_kind"], "reviewer": new["reviewer"]} if new["state"] == "review" else {}),
                 **{k: v for k, v in data.items() if v not in (None, "")}}
        seq = self._event(tx, "org.job", actor, facts, {"job": self._job_view(tx, new)}, job=job["id"], branch=new["to_branch"],
                          agent=new["owner"] if new["owner_kind"] == AGENT else None)
        return new, seq

    # ── questions for a person ───────────────────────────────────────────
    def _ask(self, tx, kind, actor, title, detail="", *, job=None, thread=None, branch=None, data=None, capped=True):
        """Put a question into the people's inbox. One agent can only have so many open there; a review of finished work and
        the steps a person wrote (capped False) are not its own questions."""
        if capped and actor.is_agent and kind != "review" and tx.value(
                "SELECT COUNT(*) FROM approval WHERE asked_by = ? AND asked_by_kind = 'agent' AND state = 'open' AND kind <> 'review'",
                (actor.id,)) >= model.OPEN_QUESTIONS_MAX:
            raise OrgError(429, "too_many_questions", f"You already have {model.OPEN_QUESTIONS_MAX} open questions to people. "
                                                      "Wait until some of them are answered.")
        row = {"id": new_id("apr"), "kind": kind, "job": job, "thread": thread, "asked_by_kind": actor.kind,
               "asked_by": actor.id, "branch": branch, "title": title, "detail": detail, "data": data or {}, "state": "open",
               "answer": "", "answered_by": None, "created": tx.now, "answered": None}
        tx.insert("approval", row)
        self._approval_event(tx, row, actor)
        return row

    def _approval_event(self, tx, row, actor):
        if row["branch"]:
            tx.touched.add(row["branch"])
        self._event(tx, "org.approval", actor, {"id": row["id"], "kind": row["kind"], "state": row["state"],
                                                "answer": row["answer"]},
                    {"approval": row}, job=row["job"], thread=row["thread"], branch=row["branch"],
                    agent=row["asked_by"] if row["asked_by_kind"] == AGENT else None)

    def _withdraw(self, tx, actor, where, args):
        """Close open questions that no longer need an answer."""
        for row in tx.rows("approval", f"WHERE state = 'open' AND {where}", args):
            patch = {"state": "withdrawn", "answered": tx.now}
            tx.update("approval", row["id"], patch)
            self._approval_event(tx, {**row, **patch}, actor)

    # ── asking for work ──────────────────────────────────────────────────
    def request_job(self, actor, fields, request_id=None):
        """Ask a branch or an agent for a job. The job, with ``route`` (who got it and why) and ``notices``."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "request_job", request_id, fields)
            if done is not None:
                return done
            model.check_fields(fields, _JOB_FIELDS, "a job")
            return self._finish(tx, actor, self._create_job(tx, office, actor, fields))

    def _create_job(self, tx, office, actor, fields, playbook=None):
        """``playbook``: ``{playbook, run, step}`` for a step a person wrote; it skips the asker's own limits, and work
        nobody can take waits for a person instead of failing the step before it."""
        title = clean_text(fields.get("title"), "title", lines=False, required=True)
        goal = clean_text(fields.get("goal"), "goal")
        done_when = clean_text(fields.get("done_when"), "done_when")
        duty = clean_text(fields.get("duty"), "duty", lines=False)
        priority = model.clean_choice(fields.get("priority") or "normal", "priority", model.PRIORITIES)
        due = fields.get("due")
        if due is not None:
            due = model.clean_int(due, "due", 1, tx.now + 10 * model.WAIT_MAX_MS)
        parent = self._find_job(tx, office, actor, fields["parent"])["id"] if fields.get("parent") else None
        to_agent, to_branch = fields.get("to_agent") or "", fields.get("to_branch") or None
        if to_agent:
            home = office.home.get(self._agent(office, to_agent))
            if to_branch and to_branch != home:
                raise OrgError(400, "wrong_branch", f"{office.name(to_agent)} is not on that team.", field="to_agent")
            to_branch = home
        elif not to_branch:
            raise OrgError(400, "missing", "Say which team (to_team) or which agent (to_agent) the job is for.",
                           field="to_branch")
        if to_branch:
            self._branch(office, to_branch)
        policy = self._policy(tx, to_branch) if to_branch else model.default_branch(None)
        from_branch = office.home.get(actor.id) if actor.is_agent else None
        if actor.is_agent and playbook is None:
            self._check_request(tx, office, actor, from_branch, to_branch, to_agent, policy)
        staff = self._staff(tx, office, office.members(to_branch) if to_branch else [to_agent])
        try:
            chosen = model.route(staff, policy["lead"], to_agent=to_agent, duty=duty,
                                 requester=actor.id if actor.is_agent else "")
        except OrgError as exc:
            if playbook is None:
                raise
            chosen = model.Route("", "person", exc.message)
        notices = [chosen.why] if chosen.why else []
        if chosen.agent:
            notices += self._duty_notice(tx, office, duty, chosen.agent, policy, actor)
        job = {"id": new_id("job"), "number": tx.value("SELECT MAX(number) FROM job") + 1, "title": title, "goal": goal,
               "done_when": done_when, "from_kind": actor.kind, "from_id": actor.id, "from_branch": from_branch,
               "to_branch": to_branch, "owner_kind": AGENT if chosen.agent else None, "owner": chosen.agent or None,
               "reviewer_kind": None, "reviewer": None, "state": "requested", "waiting_kind": None, "waiting_on": None,
               "waiting_note": "", "reason": "", "duty": duty, "priority": priority, "due": due, "parent": parent,
               "playbook": None, "run": None, "step": None, **(playbook or {}), "result": "", "offer_to": None,
               "offer_by": None, "offer_note": "", "offer_at": None, "version": 1, "created": tx.now, "updated": tx.now,
               "closed": None, "review": policy["review"]}
        tx.insert("job", job)
        thread = self._thread(tx, "job", job=job["id"])
        self._join(tx, job["id"], *([actor.id] if actor.is_agent else []), *([chosen.agent] if chosen.agent else []))
        needs_ok = bool(chosen.agent) and model.needs_ok(policy, actor, chosen.agent)
        if needs_ok:
            self._ask(tx, "start", actor, *_worded(f"May {office.name(chosen.agent)} start this job?", title, goal, f"job #{job['number']}"),
                      job=job["id"], thread=thread["id"], branch=to_branch, capped=playbook is None)
            notices.append("This team asks a person before new work starts, so the job waits for their OK.")
        if to_branch:
            tx.touched.add(to_branch)
        view = self._job_view(tx, job)
        seq = self._event(tx, "org.job", actor, {"change": "requested", "from": None, "to": "requested", "version": 1,
                                                 "owner_kind": job["owner_kind"], "owner": job["owner"], "route": chosen.how},
                          {"job": view}, job=job["id"], thread=thread["id"], branch=to_branch, agent=job["owner"])
        # (until a person said yes, nobody has the work on their desk)
        self._life(tx, "work.request", job, seq, actor.id if actor.is_agent else None, to=None if needs_ok else job["owner"])
        if chosen.agent and not needs_ok:
            self._wake_owner(tx, office, job, "job_requested", actor)
        return {**view, "route": {"how": chosen.how, "agent": chosen.agent or None, "why": chosen.why}, "notices": notices}

    def _check_request(self, tx, office, actor, from_branch, to_branch, to_agent, policy):
        """An agent's request within the receiving branch's policy and limits."""
        if to_branch and to_agent != actor.id and not model.may_reach(policy, actor.id, from_branch):
            raise OrgError(403, "not_accepted", f"{self._branch_name(office, to_branch)} does not take work from you. "
                                                "Ask your lead or a person.")
        settings = self._settings(tx)
        if to_branch:
            limit = model.effective_limits(policy, settings)["openJobs"]
            if limit >= model.NO_LIMIT:
                return
            count = tx.value(f"SELECT COUNT(*) FROM job WHERE to_branch = ? AND state IN {_OPEN}", (to_branch,))
            if count >= limit:
                raise OrgError(429, "limit_reached", f"{self._branch_name(office, to_branch)} already has {count} open jobs, "
                                                     "which is its limit. Wait until one is finished, or ask a person.")
        # (the jobs of a branch without limits do not fill the company's list for the others)
        free = list(settings["limitsOff"]["branches"])
        if tx.value(f"SELECT COUNT(*) FROM job WHERE state IN {_OPEN} AND COALESCE(to_branch, '') NOT IN ({', '.join('?' * len(free))})",
                    free) >= model.office_limits(settings)["openJobs"]:
            raise OrgError(429, "limit_reached", "The office has reached its limit of open jobs. Ask a person.")

    @staticmethod
    def _branch_name(office, branch):
        return str((office.branches.get(branch) or {}).get("name") or branch)

    def _duty_notice(self, tx, office, duty, taker, policy, actor):
        """Says who else has this duty. A branch with strict duties refuses instead (a person may always decide)."""
        holders = model.duty_elsewhere(duty, taker, self._staff(tx, office, office.agents)) if duty else []
        if not holders:
            return []
        names = ", ".join(office.name(agent) for agent in holders)
        if policy["duty_rule"] == "strict" and actor.is_agent:
            raise OrgError(409, "duty_elsewhere", f"On this team only whoever has the duty '{duty}' may do this: {names}.",
                           agents=holders)
        return [f"The duty '{duty}' belongs to {names}. Check with them before you start."]

    def _wake_owner(self, tx, office, job, reason, cause, message=None, own=False):
        """Wake the agent who owns the job; '' or why not."""
        if job["owner_kind"] != AGENT:
            return "no_agent"
        thread = self._thread(tx, "job", job=job["id"])["id"]
        dedupe = f"message:{message}" if message else f"{reason}:{job['id']}:{job['version']}"
        return self._wake(tx, office, job["owner"], reason, cause, thread, job["id"], message, dedupe, own)

    def _wake_requester(self, tx, office, job, cause):
        """The agent who asked hears how its request ended."""
        if job["from_kind"] == AGENT and (job["from_kind"], job["from_id"]) != (job["owner_kind"], job["owner"]):
            thread = self._thread(tx, "job", job=job["id"])["id"]
            self._wake(tx, office, job["from_id"], "answer", cause, thread, job["id"], None,
                       f"{job['state']}:{job['id']}:{job['version']}")

    # ── moving jobs ──────────────────────────────────────────────────────
    def move_job(self, actor, ref, to, options=None, request_id=None):
        """Move a job to another state. ``options``: version, reason, result, waiting {kind, on, note}."""
        options = model.check_fields({} if options is None else options, ("version", "reason", "result", "waiting"), "a move")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "move_job", request_id, ref, to, options)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            self._fresh(job, options.get("version"))
            waiting = options.get("waiting")
            if waiting is not None:
                waiting = self._check_waiting(tx, office, job, waiting)
            job, notices = self._move(tx, office, job, to, actor, reason=clean_text(options.get("reason"), "reason"),
                                      result=clean_text(options.get("result"), "result"), waiting=waiting)
            return self._finish(tx, actor, {**self._job_view(tx, job), "notices": notices})

    def _check_waiting(self, tx, office, job, waiting):
        waiting = model.clean_waiting(waiting, tx.now)
        kind, on = waiting["kind"], waiting["on"]
        if kind == AGENT:
            self._agent(office, on)
            if (job["owner_kind"], job["owner"]) == (AGENT, on):
                raise OrgError(400, "invalid", "A job cannot wait on its own owner.", field="waiting.on")
        elif kind == "branch":
            self._branch(office, on)
        elif kind == "approval":
            found = tx.rows("approval", "WHERE job = ? AND state = 'open' AND kind = 'question' AND (id = ? OR ? = '') "
                                        "ORDER BY created DESC, rowid DESC LIMIT 1", (job["id"], on, on))
            if not found:
                raise OrgError(400, "invalid", "There is no open question to a person on this job. Ask one first (ask_person).",
                               field="waiting.on")
            waiting["on"] = found[0]["id"]
        return waiting

    def _move(self, tx, office, job, to, actor, *, reason="", result="", waiting=None):
        """Apply one move with everything it causes. Answers the new row and notices for whoever moved it."""
        policy = self._policy(tx, job["to_branch"]) if job["to_branch"] else model.default_branch(None)
        rule = self._review_rule(tx, job)
        patch = model.plan_move(job, to, actor, reason=reason, result=result, waiting=waiting, review=rule)
        if actor.is_agent and to not in ("declined", "cancelled") and self._awaits_ok(tx, job["id"]):
            raise OrgError(409, "needs_ok", "A person has to OK this job before the work on it starts.")
        if model.is_progress(job, to, actor):
            return self._save_job(tx, job, patch, actor, "progress", reason=reason)[0], []
        old, notices = job["state"], []
        if to == "accepted":
            if job["owner"] is None:
                raise OrgError(409, "no_owner", "Nobody has this job yet. Choose who does it first.")
            if actor.is_agent:
                notices = self._duty_notice(tx, office, job["duty"], actor.id, policy, actor)
        if to == "review":
            patch["reviewer_kind"], patch["reviewer"] = self._reviewer(tx, office, job, rule, policy)
        reopened = to == "requested"
        if reopened and job["owner_kind"] == AGENT and not (
                job["owner"] in office.agents and model.is_ready(self._member(tx, job["owner"]))):
            patch.update(owner_kind=None, owner=None)
        if to in model.FINAL_STATES or to in ("review", "failed"):
            patch.update(offer_to=None, offer_by=None, offer_note="", offer_at=None)
        new, seq = self._save_job(tx, job, patch, actor, "reopened" if reopened else "moved", reason=reason,
                                  result=patch.get("result"), waiting_kind=patch["waiting_kind"], waiting_on=patch["waiting_on"])
        if to == "waiting" and waiting["kind"] == AGENT and (actor.is_person or self._may_ask(tx, office, actor.id, waiting["on"])):
            self._join(tx, job["id"], waiting["on"])        # (naming somebody is no way to somebody who cannot be asked)
        self._after_move(tx, office, job, new, actor, seq, reopened, old)
        if to == "review" and new["reviewer_kind"] == HUMAN:
            notices.append("A person checks this job.")
        return new, notices

    def _reviewer(self, tx, office, job, rule, policy):
        """Who checks the work: never its owner nor any agent that had the job before. For work a person did, another ready
        member."""
        staff = self._staff(tx, office, office.members(job["to_branch"])) if job["to_branch"] else []
        owner, before = job["owner"] if job["owner_kind"] == AGENT else None, self._earlier_owners(tx, job)
        kind, ident = model.pick_reviewer(rule, staff, policy["lead"], owner, before)
        if (kind, ident) == (job["owner_kind"], job["owner"]):
            kind, ident = model.pick_reviewer("other", staff, policy["lead"], owner, before)
            if kind == HUMAN:
                raise OrgError(409, "no_reviewer", "Nobody else can check this work. A person can mark it done.")
        return kind, ident

    def _after_move(self, tx, office, old_job, job, actor, seq, reopened, old):
        """What a move causes: life events, wakes, questions opened or closed, and work that depended on it."""
        to, ref = job["state"], (job["id"],)
        owner = job["owner"] if job["owner_kind"] == AGENT else None
        asker = job["from_id"] if job["from_kind"] == AGENT else None
        by_owner = model.owns(job, actor)
        if old == "requested" or actor.is_person:     # (a person who moves it has said yes)
            self._withdraw(tx, actor, "job = ? AND kind = 'start'", ref)
        if old == "review":
            self._withdraw(tx, actor, "job = ? AND kind = 'review'", ref)
        if old_job["offer_to"] and not job["offer_to"]:
            self._offer_event(tx, office, old_job, "withdrawn", actor)
        standing = old in ("waiting", "blocked", "review")
        if standing and to not in ("waiting", "blocked", "review", "done") and owner:
            self._life(tx, "work.wait.end", job, seq, owner)
        if to == "accepted":
            if by_owner and owner:
                self._life(tx, "work.accept", job, seq, owner, to=asker)
            elif not by_owner:
                self._wake_owner(tx, office, job, "job_requested", actor)
        elif to in ("waiting", "blocked", "review"):
            self._still_standing(tx, job, seq)
            if to == "review":
                self._ask_review(tx, office, job, actor)
        elif to == "working" and not by_owner:
            self._wake_owner(tx, office, job, "nudge" if old == "failed" else "waiting_ended", actor)
        elif reopened:
            self._life(tx, "work.request", job, seq, asker, to=owner)
            self._wake_owner(tx, office, job, "job_requested", actor)
        if to in model.FINAL_STATES or to == "failed":
            self._end_job(tx, office, job, actor, seq, owner, asker, standing, by_owner)

    def _ask_review(self, tx, office, job, actor):
        if job["reviewer_kind"] == HUMAN:
            self._ask(tx, "review", actor, *_worded("Is this finished?", job["title"], job["result"], f"job #{job['number']}"),
                      job=job["id"], thread=self._thread(tx, "job", job=job["id"])["id"], branch=job["to_branch"])
        else:
            self._wake(tx, office, job["reviewer"], "review_wanted", actor, self._thread(tx, "job", job=job["id"])["id"],
                       job["id"], None, f"review:{job['id']}:{job['version']}")

    def _end_job(self, tx, office, job, actor, seq, owner, asker, standing, by_owner):
        """A job closed or failed: nobody is woken for it any more except whoever waits for the outcome."""
        to = job["state"]
        if owner and to == "done":
            self._life(tx, "work.done", job, seq, owner, to=asker)
        elif owner and to == "declined" and by_owner:
            self._life(tx, "work.decline", job, seq, owner, to=asker)
        elif owner and to in model.FINAL_STATES and not standing:
            self._life(tx, "work.wait.end", job, seq, owner)     # (somebody else ended it: only its folder goes)
        self._cancel_deliveries(tx, office, "job = ?", (job["id"],), "The job ended.")
        if to in model.FINAL_STATES:
            self._withdraw(tx, actor, "job = ?", (job["id"],))
        self._wake_requester(tx, office, job, actor)
        if to in model.FINAL_STATES and job["parent"]:
            self._release_parent(tx, office, job, actor)
        if to == "done" and job["run"]:
            self._next_step(tx, office, job)
        elif to in ("declined", "cancelled") and job["run"]:
            tx.update("playbook_run", job["run"], {"state": "stopped", "updated": tx.now})

    def _cancel_deliveries(self, tx, office, where, args, why):
        for row in tx.rows("delivery", f"WHERE state = 'queued' AND {where}", args):
            self._cancel_delivery(tx, office, row, why)

    def _cancel_delivery(self, tx, office, row, why):
        _before, after = Outbox.move(tx, row["id"], "cancelled", error=why)
        self._delivery_event(tx, office, after, OFFICE)

    def _release_parent(self, tx, office, job, actor):
        """The parent job waited on whoever did this one: its wait is over. Only a part that the parent's owner asked for
        counts; anybody who sees a job can call something a part of it."""
        parent = tx.row("job", job["parent"])
        if parent["state"] != "waiting":
            return
        asked = tx.value("SELECT MIN(seq) FROM event WHERE job = ? AND type = 'org.job'", (job["id"],))
        then = tx.rows("event", "WHERE job = ? AND type = 'org.job' AND seq < ? ORDER BY seq DESC LIMIT 1", (parent["id"], asked))
        if not then or (then[0]["data"]["owner_kind"], then[0]["data"]["owner"]) != (job["from_kind"], job["from_id"]):
            return
        waits = (parent["waiting_kind"], parent["waiting_on"])
        if waits in ((job["owner_kind"], job["owner"]), ("branch", job["to_branch"])):
            self._end_wait(tx, office, parent, f"Job #{job['number']} is {job['state']}.", actor)

    def _end_wait(self, tx, office, job, why, cause, reason="waiting_ended", message=None, own=False):
        """What a job waited on has happened: it is working again and its owner hears of it. ``why`` is said by the office:
        nobody else's words belong into it."""
        patch = model.plan_move(job, "working", OFFICE, reason=clean_text(why, "reason"))
        new, seq = self._save_job(tx, job, patch, OFFICE, "wait_ended", reason=patch["reason"],
                                  waiting_kind=job["waiting_kind"], waiting_on=job["waiting_on"])
        if new["owner_kind"] == AGENT:
            self._life(tx, "work.wait.end", new, seq, new["owner"])
        self._wake_owner(tx, office, new, reason, cause, message, own)
        return new

    # ── handing over ─────────────────────────────────────────────────────
    def handoff(self, actor, ref, to, note="", version=None, request_id=None):
        """Offer a job to another agent. The owner keeps it until the other accepts. ``to`` None takes an open offer
        back; a branch id offers it to the member the branch's routing chooses."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "handoff", request_id, ref, to, note, version)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            self._fresh(job, version)
            if not (actor.is_person or model.owns(job, actor)):
                raise OrgError(403, "not_yours", "Only the owner of this job, or a person, can hand it over.")
            note = clean_text(note, "note")
            if to is None:
                job = self._withdraw_offer(tx, office, job, actor)
            else:
                job = self._offer(tx, office, job, actor, to, note)
            return self._finish(tx, actor, self._job_view(tx, job))

    def _withdraw_offer(self, tx, office, job, actor):
        if not job["offer_to"]:
            raise OrgError(409, "no_offer", "This job is not offered to anybody.")
        new, _seq = self._save_job(tx, job, _NO_OFFER, actor, "offer_withdrawn", offer_to=job["offer_to"])
        self._offer_event(tx, office, job, "withdrawn", actor)
        return new

    def _offer(self, tx, office, job, actor, to, note):
        if job["state"] not in model.HANDOFF_STATES:
            raise OrgError(409, "bad_move", f"A job that is {job['state']} cannot be handed over.", state=job["state"],
                           allowed=list(model.HANDOFF_STATES))
        if actor.is_agent and self._awaits_ok(tx, job["id"]):
            raise OrgError(409, "needs_ok", "A person has to OK this job before it can go to somebody else.")
        if job["offer_to"]:
            raise OrgError(409, "offer_open", f"This job is already offered to {office.name(job['offer_to'])}. "
                                              "Wait for the answer or take the offer back.")
        owner = job["owner"] if job["owner_kind"] == AGENT else ""
        if not isinstance(to, str):
            raise OrgError(400, "invalid", "Name the agent or team that should take the job.", field="to")
        branch = office.home.get(to) if to in office.agents else self._branch(office, to)
        policy = self._policy(tx, branch) if branch else model.default_branch(None)
        if actor.is_agent and branch and not model.may_reach(policy, actor.id, office.home.get(actor.id)):
            raise OrgError(403, "not_accepted", f"{self._branch_name(office, branch)} does not take work from you.")
        if to in office.agents:
            agent = model.route(self._staff(tx, office, [to]), None, to_agent=to).agent
        else:
            staff = [row for row in self._staff(tx, office, office.members(branch)) if row["agent"] != owner]
            agent = model.route(staff, policy["lead"], duty=job["duty"], requester=owner).agent
            if not agent:
                raise OrgError(409, "agent_not_ready", f"Nobody in {self._branch_name(office, branch)} is ready to take this job.")
        if agent == owner:
            raise OrgError(400, "invalid", "The job already belongs to that agent.", field="to")
        new, _seq = self._save_job(tx, job, {"offer_to": agent, "offer_by": actor.id, "offer_note": note, "offer_at": tx.now},
                                  actor, "offered", offer_to=agent, note=note)
        self._offer_event(tx, office, new, "offered", actor)
        if model.needs_ok(policy, actor, agent):
            self._ask(tx, "handoff", actor, *_worded(f"May {office.name(agent)} take over this job?", job["title"], note,
                                                     f"the offer on job #{job['number']}"), job=job["id"], branch=branch)
        else:
            self._wake_offer(tx, office, new, actor)
        return new

    def _wake_offer(self, tx, office, job, cause):
        if job["owner_kind"] == AGENT:
            self._life(tx, "work.handoff", job, tx.last_seq(), job["owner"], to=job["offer_to"])
        self._wake(tx, office, job["offer_to"], "job_handed_over", cause, self._thread(tx, "job", job=job["id"])["id"],
                   job["id"], None, f"offer:{job['id']}:{job['offer_at']}:{job['offer_to']}")

    def _offer_event(self, tx, office, job, state, actor):
        self._event(tx, "org.handoff", actor, {"state": state, "to": job["offer_to"], "by": job["offer_by"]},
                    job=job["id"], branch=job["to_branch"], agent=job["offer_to"])
        if state != "offered":
            self._withdraw(tx, actor, "job = ? AND kind = 'handoff'", (job["id"],))
            self._cancel_deliveries(tx, office, "job = ? AND agent = ? AND reason = 'job_handed_over'",
                                    (job["id"], job["offer_to"]), "The offer ended.")

    def answer_handoff(self, actor, ref, accept, note="", request_id=None):
        """The agent a job was offered to takes it (and only then owns it) or declines."""
        model.clean_bool(accept, "accept")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "answer_handoff", request_id, ref, accept, note)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            if not actor.is_agent or job["offer_to"] != actor.id:
                raise OrgError(403 if job["offer_to"] else 409, "not_yours" if job["offer_to"] else "no_offer",
                               "Only the agent this job is offered to can answer." if job["offer_to"]
                               else "This job is not offered to anybody any more.")
            note = clean_text(note, "note")
            if accept:
                if tx.value("SELECT 1 FROM approval WHERE job = ? AND kind = 'handoff' AND state = 'open'", (job["id"],)):
                    raise OrgError(409, "needs_ok", "A person has to OK this handover first.")
                policy = self._policy(tx, office.home[actor.id]) if office.home.get(actor.id) else model.default_branch(None)
                notices = self._duty_notice(tx, office, job["duty"], actor.id, policy, actor)
                new = self._change_owner(tx, office, job, actor, AGENT, actor.id, "accepted_handoff", note)
                self._offer_event(tx, office, job, "accepted", actor)
            else:
                notices = []
                new = self._decline_offer(tx, office, job, actor, note)
            return self._finish(tx, actor, {**self._job_view(tx, new), "notices": notices})

    def _decline_offer(self, tx, office, job, actor, note, said=None):
        new, seq = self._save_job(tx, job, _NO_OFFER, actor, "declined_handoff", note=note, offer_to=job["offer_to"])
        self._offer_event(tx, office, job, "declined", actor)
        self._own_words(tx, new, actor, note if said is None else said)
        if actor.is_agent:
            self._life(tx, "work.decline", new, seq, actor.id, to=job["owner"] if job["owner_kind"] == AGENT else None)
            self._still_standing(tx, new, seq)
        self._wake_owner(tx, office, new, "answer", actor)
        return new

    def _own_words(self, tx, job, actor, note):
        """What somebody wrote while taking or refusing a job is a message of their own; the office never says it for them."""
        if note:
            thread = self._thread(tx, "job", job=job["id"])
            self._say(tx, thread, actor, note, job=job["id"])
            if actor.is_person:
                self._person_spoke(tx, thread)

    def _change_owner(self, tx, office, job, actor, kind, owner, change, note, waits_ok=False):
        """Give a job to its new owner: the old owner's wakes for it end, and the brief built from the record goes into
        the job's conversation, so the first note to the new owner carries it. ``waits_ok``: a person still has to agree."""
        if job["owner_kind"] == AGENT:
            self._cancel_deliveries(tx, office, "job = ? AND agent = ?", (job["id"], job["owner"]), "The job has a new owner.")
        patch = {**_NO_OFFER, "owner_kind": kind, "owner": owner}
        home = office.home.get(owner) if kind == AGENT else None
        patch["review"] = self._review_rule(tx, job)
        if home:
            patch["to_branch"] = home
            patch["review"] = self._review_rule(tx, {**job, **patch})      # (never looser than before)
        if (job["reviewer_kind"], job["reviewer"]) == (kind, owner):
            patch.update(reviewer_kind=None, reviewer=None)
        if job["state"] == "review":
            branch = home or job["to_branch"]
            patch["reviewer_kind"], patch["reviewer"] = self._reviewer(
                tx, office, {**job, **patch}, patch["review"], self._policy(tx, branch) if branch else model.default_branch(None))
        if job["state"] == "waiting" and (job["waiting_kind"], job["waiting_on"]) == (kind, owner):
            # (whoever it waited on now has it)
            patch.update(model.plan_move(job, "working", OFFICE))
        brief = self._brief(tx, job)
        new, seq = self._save_job(tx, job, patch, actor, change, note=note, old_owner=job["owner"], old_owner_kind=job["owner_kind"])
        thread = self._thread(tx, "job", job=job["id"])
        old = office.name(job["owner"]) if job["owner_kind"] == AGENT else "a person" if job["owner"] else "nobody"
        self._say(tx, thread, OFFICE, f"{office.name(owner) if kind == AGENT else 'A person'} now has this job; before it was "
                                      f"with {old}.",
                  job=job["id"], meta={"brief": brief, "for": owner if kind == AGENT else None})
        self._own_words(tx, job, actor, note)
        if job["state"] == "review" and (new["reviewer_kind"], new["reviewer"]) != (job["reviewer_kind"], job["reviewer"]):
            self._withdraw(tx, actor, "job = ? AND kind = 'review'", (job["id"],))
            self._ask_review(tx, office, new, OFFICE)
        before = job["owner"] if job["owner_kind"] == AGENT else None
        if kind != AGENT or waits_ok:            # (without the OK nobody has it on their desk yet)
            if before:
                self._life(tx, "work.wait.end", new, seq, before)
        elif change == "accepted_handoff":
            self._life(tx, "work.accept", new, seq, owner, to=before)
        else:
            self._life(tx, "work.handoff" if before else "work.request", new, seq, before, to=owner)
        self._still_standing(tx, new, seq)
        return new

    def _still_standing(self, tx, job, seq):
        """A job that waits, is blocked or in review keeps its mark after it changed hands."""
        event = self._standing(job, tx.now) if job["state"] in ("waiting", "blocked", "review") else None
        if event:
            tx.life.append({**event, "ref": str(seq)})

    def takeover(self, actor, ref, to=None, version=None, note="", request_id=None):
        """A person or the branch lead gives the job to somebody else at once (``to`` None: to themselves). The answer's
        ``running`` lists turns of the old owner that are still under way for this job alone; they are asked to stop."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "takeover", request_id, ref, to, version, note)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            self._fresh(job, version)
            branch = job["to_branch"]
            if actor.is_agent and not (branch and self._policy(tx, branch)["lead"] == actor.id):
                raise OrgError(403, "lead_only", "Only a person or the lead of this team can give a job to somebody else.")
            if job["state"] in model.FINAL_STATES:
                raise OrgError(409, "bad_move", f"This job is {job['state']}: reopen it first.", state=job["state"], allowed=[])
            kind = AGENT
            if to is None or (to == HUMAN and to not in office.agents):
                kind, to = actor.kind, actor.id
            if kind == AGENT:
                self._agent(office, to)
                if actor.is_agent and office.home.get(to) != branch:
                    raise OrgError(403, "lead_only", "A lead can give a job to the team's own members. "
                                                     "Use hand_off for somebody else.")
                model.route(self._staff(tx, office, [to]), None, to_agent=to)
            if (kind, to) == (job["owner_kind"], job["owner"]):
                raise OrgError(409, "same_owner", "The job already belongs to them.")
            running = [] if job["owner_kind"] != AGENT else tx.query(
                """SELECT id, run_id, batch FROM delivery WHERE state = 'sending' AND agent = ? AND job = ? AND run_id IS NOT NULL
                   AND NOT EXISTS(SELECT 1 FROM delivery AS other WHERE other.batch = delivery.batch AND other.job IS NOT ?)""",
                (job["owner"], job["id"], job["id"]))
            held = tx.rows("approval", "WHERE job = ? AND kind = 'start' AND state = 'open'", (job["id"],))
            note, waits_ok = clean_text(note, "note"), actor.is_agent and self._lead_needs_ok(tx, job, actor, to, held)
            self._withdraw(tx, actor, "job = ? AND kind IN ('start', 'handoff')", (job["id"],))
            if job["offer_to"]:
                self._offer_event(tx, office, job, "withdrawn", actor)
            if waits_ok:
                started = job["state"] != "requested"
                # (a no gives it back to whoever had it before the first question that nobody answered)
                before = (held[0]["data"].get("before") if held else None) or {"kind": job["owner_kind"], "owner": job["owner"]}
                self._ask(tx, "start", actor, *_worded(f"May {office.name(to)} {'go on with' if started else 'start'} this job?", job["title"],
                                                       job["goal"], f"job #{job['number']}"),
                          job=job["id"], thread=self._thread(tx, "job", job=job["id"])["id"], branch=branch,
                          data={"before": before} if started else None)
            new = self._change_owner(tx, office, job, actor, kind, to, "taken_over", note, waits_ok)
            if job["state"] == "requested":
                self._wake_owner(tx, office, new, "job_requested", actor)
            else:
                self._wake_owner(tx, office, new, "job_handed_over", actor)
            result = self._finish(tx, actor, {
                **self._job_view(tx, new), "running": [{"delivery": row["id"], "run_id": row["run_id"]} for row in running]})
        for run_id in sorted({row["run_id"] for row in running}):
            self.call("interrupt", run_id)
        return result

    def _lead_needs_ok(self, tx, job, actor, to, held):
        """Whether a person has to agree before the agent a lead gives this job to hears of it: an open question stays open,
        and in a branch that asks first nobody starts on work that no person ever wanted or allowed."""
        if held:
            before = held[0]["data"].get("before")
            return before is None or (before["kind"], before["owner"]) != (AGENT, to)      # (it may go back to where it was)
        if not model.needs_ok(self._policy(tx, job["to_branch"]), actor, to) or job["from_kind"] == HUMAN:
            return False
        return not tx.value("""SELECT EXISTS(SELECT 1 FROM approval WHERE job = :job AND kind IN ('start', 'handoff') AND state = 'approved')
            OR EXISTS(SELECT 1 FROM event WHERE job = :job AND type = 'org.job' AND actor_kind = 'human'
              AND json_extract(data, '$.change') IN ('taken_over', 'offered', 'reopened'))""", {"job": job["id"]})

    def nudge(self, actor, ref, note="", request_id=None):
        """A person reminds the owner of a job."""
        model.require_person(actor, "nudge an agent")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "nudge", request_id, ref, note)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            if job["state"] in model.FINAL_STATES or job["owner_kind"] != AGENT:
                raise OrgError(409, "nobody_to_nudge", "No agent is working on this job.")
            if self._awaits_ok(tx, job["id"]):
                raise OrgError(409, "needs_ok", "This job waits for your OK. Answer that question first.")
            thread = self._thread(tx, "job", job=job["id"])
            message = self._say(tx, thread, actor, clean_text(note, "message") or "Is there any news on this job?", job=job["id"],
                                meta={"nudge": True})
            self._person_spoke(tx, thread)
            why = self._wake_owner(tx, office, job, "nudge", actor, message["id"])
            if job["state"] == "waiting" and job["waiting_kind"] == HUMAN:
                self._end_wait(tx, office, job, "A person answered.", actor, message=message["id"])
            return self._finish(tx, actor,
                                {**message, "woke": [] if why else [job["owner"]],
                                 "not_woken": [{"agent": job["owner"], "why": why}] if why else []})

    @staticmethod
    def _brief(tx, job):
        """What the next owner has to know, from the record alone (no model writes it)."""
        history = tx.rows("event", "WHERE job = ? AND type = 'org.job' ORDER BY seq DESC LIMIT 30", (job["id"],))
        thread = tx.value("SELECT id FROM thread WHERE job = ?", (job["id"],), None)
        talk = tx.rows("message", "WHERE thread = ? AND author_kind <> 'system' ORDER BY seq DESC LIMIT 8", (thread,))
        return {
            "goal": job["goal"], "done_when": job["done_when"], "state": job["state"], "result": job["result"],
            "reason": job["reason"],
            "waited_on": {"kind": job["waiting_kind"], "on": job["waiting_on"], "note": job["waiting_note"]}
            if job["waiting_kind"] else None,
            # (what a person answered, and what somebody noted as decided: "by_kind" and "by" say whose words these are)
            "decisions": [{"title": row["title"], "state": row["state"], "answer": row["answer"], "by_kind": HUMAN, "by": row["answered_by"],
                           "asked_by_kind": row["asked_by_kind"], "asked_by": row["asked_by"], "branch": None} for row in tx.rows(
                "approval", "WHERE job = ? AND kind = 'question' AND state IN ('approved', 'declined') ORDER BY answered", (job["id"],))]
            + [{"title": row["text"], "state": "decided", "answer": "", "by_kind": row["by_kind"], "by": row["by"],
                "branch": row["branch"]} for row in tx.rows(
                "memory", "WHERE source_job = ? AND kind = 'decision' AND retired IS NULL ORDER BY created LIMIT 20", (job["id"],))],
            "files": tx.query("SELECT id, name, size FROM file WHERE job = ? ORDER BY created LIMIT 50", (job["id"],)),
            "finished": tx.query("SELECT id, number, title, SUBSTR(result, 1, 500) AS result FROM job "
                                 "WHERE parent = ? AND state = 'done' ORDER BY closed LIMIT 20", (job["id"],)),
            "history": [{"at": row["at"], "change": row["data"].get("change"), "to": row["data"].get("to"),
                         "reason": row["data"].get("reason", "")} for row in reversed(history)],
            "last_messages": [{"author_kind": row["author_kind"], "author": row["author"], "text": row["text"][:PREVIEW],
                               "at": row["at"]} for row in reversed(talk)]}

    def brief(self, actor, ref):
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            return self._brief_view(tx, office, actor, self._brief(tx, self._find_job(tx, office, actor, ref)))

    # ── reading jobs ─────────────────────────────────────────────────────
    def job(self, actor, ref):
        """One job with what belongs to it. ``moves`` is what this actor may do with it now."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            job = self._find_job(tx, office, actor, ref)
            owner_gone = job["owner_kind"] == AGENT and job["owner"] not in office.agents
            seen, _threads, values = self._scope(office, actor)
            return {**self._job_view(tx, job), "moves": list(model.moves_for(job, actor)), "owner_gone": owner_gone,
                    "participants": [row["agent"] for row in tx.query(
                        "SELECT agent FROM participant WHERE job = ? ORDER BY added, agent", (job["id"],))],
                    "files": tx.query("SELECT id, name, mime, size, sha256, by_kind, by, created FROM file WHERE job = ? "
                                      "ORDER BY created", (job["id"],)),
                    "approvals": tx.rows("approval", "WHERE job = ? ORDER BY created", (job["id"],)),
                    # (only the parts this reader may open)
                    "children": tx.query("SELECT id, number, title, state, owner_kind, owner, to_branch FROM job "
                                         f"WHERE parent = :parent AND {seen} ORDER BY number", {**values, "parent": job["id"]}),
                    "deliveries": [] if actor.is_agent else [self._delivery_view(row) for row in tx.rows(
                        "delivery", "WHERE job = ? ORDER BY created DESC, rowid DESC LIMIT 20", (job["id"],))]}

    def jobs(self, actor, *, state=None, branch=None, agent=None, before=None, limit=PAGE):
        """Jobs the actor may see, newest first. ``state``: a state, 'open' or 'closed'."""
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            seen, _threads, values = self._scope(office, actor)
            where = [seen]
            if state in ("open", "closed"):
                where.append(f"job.state {'IN' if state == 'open' else 'NOT IN'} {_OPEN}")
            elif state is not None:
                where.append("job.state = :state")
                values["state"] = model.clean_choice(state, "state", model.JOB_STATES)
            if branch is not None:
                where.append("job.to_branch = :to")
                values["to"] = branch
            if agent is not None:
                where.append("job.owner = :owner AND job.owner_kind = 'agent'")
                values["owner"] = agent
            if before is not None:
                where.append("job.number < :before")
                values["before"] = model.clean_int(before, "before", 1, 2 ** 53)
            rows = tx.rows("job", f"WHERE {' AND '.join(where)} ORDER BY job.number DESC LIMIT :limit",
                           {**values, "limit": limit + 1})
            return {"jobs": [self._job_view(tx, row) for row in rows[:limit]], "more": len(rows) > limit}

    def job_events(self, actor, ref, after=0, limit=PAGE_MAX):
        """The job's history in order, for the timeline and its replay."""
        after = model.clean_int(after, "after", 0, 2 ** 53)
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            job = self._find_job(tx, office, actor, ref)
            _jobs, seen, values = self._scope(office, actor)
            # (an agent does not see who was woken, nor what others wrote about the job in private)
            hidden = "AND type <> 'org.delivery' AND (type <> 'org.message' OR EXISTS(SELECT 1 FROM thread " \
                     f"WHERE thread.id = event.thread AND {seen}))" if actor.is_agent else ""
            rows = tx.rows("event", f"WHERE job = :job AND seq > :after {hidden} ORDER BY seq LIMIT :limit",
                           {**values, "job": job["id"], "after": after, "limit": limit + 1})
            for row in rows:
                if row["type"] == "org.message":
                    row["message"] = self._message_view(tx, office, actor, tx.row("message", row["data"].get("message")))
            return {"events": rows[:limit], "next": rows[limit - 1]["seq"] if len(rows) > limit else None}

    # ── conversations ────────────────────────────────────────────────────
    def _target(self, tx, office, actor, to):
        """The conversation a message goes to: a thread or job id, ``company`` (``everyone``), ``agent:<key>``, ``branch:<id>`` (``team:<id>``),
        ``human``, or a bare agent key or branch id."""
        if not isinstance(to, str) or not to.strip():
            raise OrgError(400, "missing", "Say where the message goes: a thread, a job, a team, everyone or an agent.", field="to")
        to = to.strip()
        if to.startswith("thr_"):
            thread = tx.row("thread", to)
            if thread is None or not self._sees_thread(tx, office, actor, thread):
                raise OrgError(404, "not_found", _GONE.format("conversation"))
            if thread["kind"] == "direct" and actor.is_agent and actor.via != model.REPLY:
                # (an old conversation is no way around the other branch's rules; a reply goes where the office asked)
                for kind, _, ident in (side.partition(":") for side in (thread["a"], thread["b"])):
                    if kind == AGENT and ident != actor.id:
                        self._check_ask(tx, office, actor, ident)
            return thread
        if to.startswith("job_"):
            return self._thread(tx, "job", job=self._find_job(tx, office, actor, to)["id"])
        kind, _, rest = to.partition(":")
        if kind == AGENT or to in office.agents:
            return self._direct(tx, office, actor, rest if to not in office.agents else to)
        if to in (HUMAN, model.OWNER_ID) and actor.is_agent:
            return self._thread(tx, "direct", sides=(party(AGENT, actor.id), party(HUMAN, model.OWNER_ID)))
        if to in (COMPANY, "everyone"):
            return self._thread(tx, COMPANY)
        branch = self._branch(office, rest if kind in ("branch", "team") and to not in office.branches else to)
        if actor.is_agent and office.home.get(actor.id) != branch:
            lead = self._policy(tx, branch)["lead"]
            raise OrgError(403, "not_your_branch", f"{self._branch_name(office, branch)}'s conversation is for its own members. "
                           + (f"Ask its lead {office.name(lead)} directly ({lead}), or request a job." if lead
                              else "Ask one of its members directly, or request a job."))
        return self._thread(tx, "branch", branch=branch)

    def _direct(self, tx, office, actor, agent):
        self._agent(office, agent)
        if actor.is_agent and agent == actor.id:
            raise OrgError(400, "invalid", "You cannot send a message to yourself.", field="to")
        if self._member(tx, agent)["state"] == "not_invited" and not self.store.is_practice:
            raise OrgError(409, "not_invited", f"{office.name(agent)} has not been invited yet. "
                                               "A person can invite it in Teams.")
        sides = (party(actor.kind, actor.id), party(AGENT, agent))
        if actor.is_agent:
            self._check_ask(tx, office, actor, agent)
        return self._thread(tx, "direct", sides=sides)

    def _check_ask(self, tx, office, actor, agent):
        if not self._may_ask(tx, office, actor.id, agent):
            raise OrgError(403, "not_accepted", f"{office.name(agent)}'s team does not take questions from you. "
                                                "Ask your lead or a person.")

    def _may_ask(self, tx, office, agent, other):
        """The other's branch allows it, the other wrote first, or both take part in an open job."""
        branch = office.home.get(other)
        if branch is None or model.may_reach(self._policy(tx, branch), agent, office.home.get(agent)):
            return True
        a, b = sorted((party(AGENT, agent), party(AGENT, other)))
        return bool(tx.value("SELECT 1 FROM thread JOIN message ON message.thread = thread.id WHERE thread.kind = 'direct' "
                             "AND thread.a = ? AND thread.b = ? AND message.author_kind = 'agent' AND message.author = ? LIMIT 1",
                             (a, b, other))
                    or tx.value("SELECT 1 FROM participant AS mine JOIN participant AS theirs ON theirs.job = mine.job "
                                f"JOIN job ON job.id = mine.job WHERE mine.agent = ? AND theirs.agent = ? AND job.state IN {_OPEN} "
                                "LIMIT 1", (agent, other)))

    def post(self, actor, to, text, mentions=None, reply_to=None, job=None, request_id=None, files=None, voice=False, made=None):
        """Say something. The message, with ``woke`` (agents this wakes) and ``not_woken`` ({agent, why}).
        A person who writes in a branch or a group is answered by everybody there, or by whom the message names (groups.py).
        Ordinary talk in the company, or by an agent, wakes nobody; it is in everybody's next note.
        In a group chat a person can send ``files`` along, and says with ``voice`` that they are talking aloud. ``made`` is for the
        answer to a turn the office gave (delivery.py): the files the agent sent and how it got there."""
        with self._change() as (tx, office):
            if actor.is_agent and actor.via == model.REPLY and isinstance(to, str) and to.startswith("thr_"):
                # (the office asked a member of a group: it answers there, whether or not it was invited to the company)
                asked = tx.row("thread", to)
                tx.guest = actor.id if asked and self._in_room(tx, actor.id, asked) else None
            files, more = model.clean_files(files), {}
            if actor.is_person:
                more = {**({"files": files} if files else {}), **({"voice": True} if model.clean_bool(voice, "voice") else {})}
            elif actor.via == model.REPLY and made:
                more = {name: value for name, value in made.items() if value}
            done = self._begin(tx, office, actor, "post", request_id, to, text, mentions, reply_to, job, *([more] if more else []))
            if done is not None:
                return done
            thread = self._target(tx, office, actor, to)
            return self._finish(tx, actor, self._post(tx, office, actor, thread, text, mentions, reply_to, job, more=more))

    def ask_about(self, actor, ref, text, request_id=None):
        """A question on a job, from its owner to whoever asked for it or the other way round. A question to a person
        becomes one in their inbox."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "ask_about", request_id, ref, text)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref)
            text = clean_text(text, "message", required=True)
            other = (job["owner_kind"], job["owner"]) if model.requested_by(job, actor) else (job["from_kind"], job["from_id"])
            if actor.is_agent and other[0] == AGENT and other[1] != actor.id and job["offer_to"] != actor.id \
                    and not (model.owns(job, actor) or model.requested_by(job, actor)):
                self._check_ask(tx, office, actor, other[1])       # (somebody who only looks on asks like anybody else)
            if other[0] == HUMAN and actor.is_agent:
                line, limit = " ".join(text.split()), model.LIMITS_TEXT["title"]
                row = self._question(tx, office, actor, job, line if len(line) <= limit else line[:limit - 1].rstrip() + "…", text)
                result = {"approval": row}
            else:
                thread = self._thread(tx, "job", job=job["id"])
                to_agent = [other[1]] if other[0] == AGENT and other[1] != actor.id else []
                result = {"message": self._post(tx, office, actor, thread, text, to_agent, None, None, question=True)}
                if to_agent and actor.is_agent:
                    self._life(tx, "work.question", job, tx.last_seq(), actor.id, to=to_agent[0])
            return self._finish(tx, actor, result)

    def _post(self, tx, office, actor, thread, text, mentions, reply_to, job, question=False, more=None):
        files = (more or {}).get("files") or (more or {}).get("media")
        if more and thread["kind"] not in groups.KINDS:
            if actor.is_person:
                raise OrgError(400, "invalid", "Files can be sent in a group chat. For a job, share them with the job.", field="files")
            more = None
        text = clean_text(text, "message", required=not files)
        original = None
        if reply_to is not None:
            original = tx.row("message", reply_to if isinstance(reply_to, str) else "")
            if original is None or original["thread"] != thread["id"]:
                raise OrgError(400, "invalid", "The message you answer is not in this conversation.", field="reply_to")
        about = thread["job"]
        if job is not None:
            about = self._find_job(tx, office, actor, job)["id"]
        group = self._group_of(tx, office, thread)
        named = self._mentions(office, actor, text, mentions, self._names(office, group["members"]) if group else None)
        repeated = actor.is_agent and not files and any(row["text"] == text for row in tx.query(
            "SELECT text FROM message WHERE thread = ? AND author_kind = 'agent' AND author = ? ORDER BY seq DESC LIMIT 2",
            (thread["id"], actor.id)))
        meta = {**{name: True for name, on in (("question", question), ("repeated", repeated)) if on}, **(more or {})}
        message = self._say(tx, thread, actor, text, mentions=named, reply_to=reply_to, job=about, meta=meta)
        if actor.is_person:
            self._person_spoke(tx, thread)
        if group:
            self._talk(tx, actor, message, chat=self._chat_of(group, thread))
            return {**message, **self._tell_group(tx, office, actor, group, thread, message, original, named, repeated)}
        woke, not_woken = [], []
        spoken_to = {*named, original["author"] if original and original["author_kind"] == AGENT else None}
        # (before a person said yes to a job, their words on it wake only whom they are addressed to)
        waits_ok = thread["kind"] == "job" and actor.is_person and self._awaits_ok(tx, thread["job"])
        for agent, reason in self._listeners(tx, actor, thread, original, named, question):
            self._talk(tx, actor, message, to=agent)
            why = self._may_hear(tx, office, actor, thread, agent, reason, original) or ("repeated" if repeated else "")
            why = why or ("needs_ok" if waits_ok and agent not in spoken_to else "")
            why = why or self._wake(tx, office, agent, reason, actor, thread["id"], about, message["id"],
                                    f"message:{message['id']}")
            if why:
                not_woken.append({"agent": agent, "why": why})
            else:
                woke.append(agent)
        if about:
            self._answers_wait(tx, office, actor, about, message["id"])
        return {**message, "woke": woke, "not_woken": not_woken}

    @staticmethod
    def _chat_of(group, thread):
        """The group chat of a talk event: which session, who is in it, and the branch when it is the branch's own, else the
        room (its id only: who may see it asks what it is called)."""
        return {"chat": thread["id"], "agents": group["members"], "branch" if group["kind"] == groups.BRANCH else "room": group["id"]}

    @staticmethod
    def _talk(tx, actor, message, to=None, chat=None):
        """Office life: an agent said something to a coworker or in a group chat, or a person in a group chat."""
        if (actor.is_agent and to != actor.id) or (actor.is_person and chat):
            tx.life.append({"type": "talk", "phase": "say", "at": tx.now, "ref": message["id"], **({"agent": actor.id} if actor.is_agent else {}), **(chat or {"to": to})})

    def talks(self, agent, rows, thread=None):
        """Whom an agent is answering with a turn, for talk events: its group chat (``thread``) or the coworkers behind these
        deliveries."""
        if thread is not None:
            with self._view() as (tx, office):
                row = tx.row("thread", thread)
                group = self._group_of(tx, office, row)
                return [self._chat_of(group, row)] if group else []
        return [{"to": other} for other in dict.fromkeys(row["cause"] for row in rows if row["cause_kind"] == AGENT and row["cause"] != agent)]

    def tell_talks(self, agent, talks, phase):
        """Tell office life that an agent is on its answer (think, write) or through with it (end)."""
        self._tell_life([{"type": "talk", "phase": phase, "agent": agent, **talk} for talk in talks])

    def _tell_group(self, tx, office, actor, group, thread, message, original, named, repeated):
        woke, not_woken = [], []
        if actor.is_person:
            self._new_round(tx, office, group, thread, message["text"], message["meta"].get("files") or ())
        for agent in self._group_listeners(group, actor, original, named):
            # (what an agent says after a person stopped the group wakes nobody)
            why = "repeated" if repeated else "stopped" if message["meta"].get("late") else self._wake_member(tx, office, group, agent, actor, thread, message["id"])
            if why:
                not_woken.append({"agent": agent, "why": why})
            else:
                woke.append(agent)
        return {"woke": woke, "not_woken": not_woken}

    @staticmethod
    def _mentions(office, actor, text, mentions, names=None):
        named = []
        if mentions is not None:
            if not isinstance(mentions, (list, tuple)) or len(mentions) > model.MENTIONS_MAX:
                raise OrgError(400, "invalid", f"mentions must be a list of at most {model.MENTIONS_MAX} agents.", field="mentions")
            for agent in mentions:
                named.append(Service._agent(office, agent))
        named += model.find_mentions(text, names or {key: office.name(key) for key in office.agents})
        return [agent for agent in dict.fromkeys(named) if not (actor.is_agent and agent == actor.id)][:model.MENTIONS_MAX]

    @staticmethod
    def _listeners(tx, actor, thread, original, named, question):
        """``[(agent, reason)]`` a message wakes, each once, in order of how direct it is."""
        out = {}
        if original is not None and original["author_kind"] == AGENT:
            out[original["author"]] = "answer"
        if thread["kind"] == "direct":
            for side in (thread["a"], thread["b"]):
                kind, _, ident = side.partition(":")
                if kind == AGENT:
                    out.setdefault(ident, "direct")
        elif thread["kind"] == "job":
            job = tx.row("job", thread["job"])
            # (whoever asked for the job, or a person, speaks to its owner; the owner's own notes wake nobody)
            if job["owner_kind"] == AGENT and job["state"] in model.OPEN_STATES and (
                    actor.is_person or model.requested_by(job, actor)):
                out.setdefault(job["owner"], "direct")
        for agent in named:
            out.setdefault(agent, "direct" if question else "mention")
        if actor.is_agent:
            out.pop(actor.id, None)
        return list(out.items())

    def _may_hear(self, tx, office, actor, thread, agent, reason, original):
        """Why an agent does not get this message ('' when it does). Naming somebody on a job brings them in, but an agent
        can only name whom it could have asked, and only answer words that were meant for it or asked something."""
        meant = reason == "answer" and (actor.id in original["mentions"] or bool(original["meta"].get("question")) or thread["kind"] == "direct")
        if actor.is_agent and reason in ("mention", "answer") and not meant and not self._may_ask(tx, office, actor.id, agent):
            return "not_accepted"
        if self._sees_thread(tx, office, model.agent_actor(agent, "check"), thread):
            return ""
        if thread["kind"] == "job" and (actor.is_person or self._may_ask(tx, office, actor.id, agent)):
            self._join(tx, thread["job"], agent)
            return ""
        return "cannot_see"

    def _person_spoke(self, tx, thread):
        """A person's word starts the turn count again and lets a paused conversation go on."""
        tx.update("thread", thread["id"], {"paused": False, "counted_from": tx.now})
        self._withdraw(tx, model.person("message"), "thread = ? AND kind = 'thread'", (thread["id"],))

    def _answers_wait(self, tx, office, actor, about, message):
        job = tx.row("job", about)
        if job["state"] != "waiting" or model.owns(job, actor):
            return
        kind, on = job["waiting_kind"], job["waiting_on"]
        if (kind == HUMAN and actor.is_person) or (kind == AGENT and actor.is_agent and on == actor.id) or (
                kind == "branch" and actor.is_agent and office.home.get(actor.id) == on):
            who = office.name(actor.id) if actor.is_agent else "A person"
            self._end_wait(tx, office, job, f"{who} answered.", actor, "answer", message)

    def threads(self, actor, kind=None, limit=PAGE_MAX):
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            _jobs, seen, values = self._scope(office, actor)
            if kind is not None:
                values["kind"] = model.clean_choice(kind, "kind", ("branch", "job", "direct", COMPANY, groups.ROOM))
                seen = f"{seen} AND thread.kind = :kind"
            else:
                seen = f"{seen} AND thread.kind <> 'group'"        # (people's own groups are no business of the company)
            out = []
            for row in tx.rows("thread", f"WHERE {seen} ORDER BY thread.last DESC, thread.id LIMIT :limit", {**values, "limit": limit}):
                last = tx.rows("message", "WHERE thread = ? ORDER BY seq DESC LIMIT 1", (row["id"],))
                view = self._thread_view(row)
                view["last_message"] = {**{name: last[0][name] for name in ("id", "author_kind", "author", "at")},
                                        "text": last[0]["text"][:200]} if last else None
                if row["job"]:
                    view["job_title"], view["job_number"] = tx.conn.execute(
                        "SELECT title, number FROM job WHERE id = ?", (row["job"],)).fetchone()
                out.append(view)
            return {"threads": out}

    def thread(self, actor, ident, before=None, limit=PAGE):
        """A page of one conversation, oldest first. ``before``: a message's seq (``next`` of the page after it)."""
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        before = 2 ** 53 if before is None else model.clean_int(before, "before", 1, 2 ** 53)
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            thread = tx.row("thread", str(ident or ""))
            if thread is None or not self._sees_thread(tx, office, actor, thread):
                raise OrgError(404, "not_found", _GONE.format("conversation"))
            rows = tx.rows("message", "WHERE thread = ? AND seq < ? ORDER BY seq DESC LIMIT ?", (thread["id"], before, limit + 1))
            page = rows[:limit]
            return {"thread": self._thread_view(thread), "messages": [self._message_view(tx, office, actor, row) for row in page[::-1]],
                    "next": page[-1]["seq"] if len(rows) > limit else None}

    # ── questions for a person ───────────────────────────────────────────
    def _question(self, tx, office, actor, job, title, detail):
        if job and job["state"] in model.FINAL_STATES:
            raise OrgError(409, "bad_move", f"This job is {job['state']}, so there is nothing to decide on it.")
        branch = (job or {}).get("to_branch") or (office.home.get(actor.id) if actor.is_agent else None)
        thread = self._thread(tx, "job", job=job["id"])["id"] if job else None
        return self._ask(tx, "question", actor, title, detail, job=job["id"] if job else None, thread=thread, branch=branch)

    def ask_human(self, actor, ref, title, detail="", request_id=None):
        """Ask a person to decide. The job keeps its state: move it to waiting on kind 'approval' when it has to wait."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "ask_human", request_id, ref, title, detail)
            if done is not None:
                return done
            job = self._find_job(tx, office, actor, ref) if ref else None
            row = self._question(tx, office, actor, job, clean_text(title, "title", lines=False, required=True),
                                 clean_text(detail, "detail"))
            return self._finish(tx, actor, row)

    def answer_approval(self, actor, ident, approved, note="", request_id=None):
        """A person's yes or no, with what follows from it. Agents and the office itself can never answer."""
        model.require_person(actor, "answer this")
        model.clean_bool(approved, "approved")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "answer_approval", request_id, ident, approved, note)
            if done is not None:
                return done
            row = tx.row("approval", str(ident or ""))
            if row is None:
                raise OrgError(404, "not_found", _GONE.format("question"))
            if row["state"] != "open":
                raise OrgError(409, "already_answered", f"This question is already {row['state']}.", state=row["state"])
            note = clean_text(note, "note")
            row.update(state="approved" if approved else "declined", answer=note, answered_by=actor.id, answered=tx.now)
            tx.update("approval", row["id"], {name: row[name] for name in ("state", "answer", "answered_by", "answered")})
            self._approval_event(tx, row, actor)
            job = tx.row("job", row["job"]) if row["job"] else None
            getattr(self, f"_answered_{row['kind']}")(tx, office, actor, row, job, approved, note)
            return self._finish(tx, actor, row)

    def _answered_question(self, tx, office, actor, row, job, approved, note):
        if job and job["state"] == "waiting" and (job["waiting_kind"], job["waiting_on"]) == ("approval", row["id"]):
            # (the question stands in the approval: its words are the agent's, not the office's or the person's)
            words = f"A person said {'yes' if approved else 'no'}" + (f": {note}" if note else ".")
            self._end_wait(tx, office, job, words[:model.LIMITS_TEXT["reason"]], actor, "approval_answered")
            return
        # (whoever asked hears the answer: the reviewer too. Only when an owner asked and the job changed hands meanwhile,
        # it is whoever has it now who needs it)
        agent = row["asked_by"] if row["asked_by_kind"] == AGENT else None
        if job and job["owner_kind"] == AGENT and job["state"] in model.OPEN_STATES \
                and (agent is None or agent in self._earlier_owners(tx, job)):
            agent = job["owner"]
        if agent:
            self._wake(tx, office, agent, "approval_answered", actor, row["thread"], row["job"], None, f"approval:{row['id']}")

    def _answered_start(self, tx, office, actor, row, job, approved, note):
        before = row["data"].get("before")        # (a job under way that a lead gave to somebody else)
        if approved:
            giver = before["owner"] if before and before["kind"] == AGENT else job["from_id"] if job["from_kind"] == AGENT and not before else None
            self._life(tx, "work.handoff" if before and giver else "work.request", job, tx.last_seq(), giver, to=job["owner"])
            self._still_standing(tx, job, tx.last_seq())
            if job["state"] == "review" and job["reviewer_kind"] == AGENT:
                self._ask_review(tx, office, job, actor)
            self._wake_owner(tx, office, job, "job_handed_over" if before else "job_requested", actor)
        elif before:
            back = self._change_owner(tx, office, job, actor, before["kind"], before["owner"], "taken_over", note)
            self._wake_owner(tx, office, back, "job_handed_over", actor)
        else:
            self._move(tx, office, job, "declined", actor, reason=note or "A person did not approve this job.")

    def _answered_handoff(self, tx, office, actor, row, job, approved, note):
        if not job["offer_to"]:
            return
        if approved:
            self._wake_offer(tx, office, job, actor)
        else:
            self._decline_offer(tx, office, job, actor, note or "A person did not approve this handover.", note)

    def _answered_review(self, tx, office, actor, row, job, approved, note):
        if job["state"] == "review":
            self._move(tx, office, job, "done" if approved else "working", actor, reason=note)

    def _answered_thread(self, tx, office, actor, row, job, approved, note):
        tx.update("thread", row["thread"], {"paused": not approved, "counted_from": tx.now})
        if not approved:
            self._cancel_deliveries(tx, office, "thread = ? AND cause_kind = 'agent'", (row["thread"],), "A person ended the conversation.")
        tx.queued = True

    def _answered_pair(self, tx, office, actor, row, job, approved, note):
        if not approved:
            one, two = row["data"]["agents"]
            self._cancel_deliveries(tx, office, "cause_kind = 'agent' AND ((agent = ? AND cause = ?) OR (agent = ? AND cause = ?))",
                                    (one, two, two, one), "A person ended this back and forth.")
        tx.queued = True

    @staticmethod
    def _open_approvals(tx, most):
        """``(rows, total)``: open questions, oldest first; when there are too many, the oldest of every asker."""
        asked = tx.query("SELECT id, asked_by_kind, asked_by FROM approval WHERE state = 'open' ORDER BY created, rowid")
        kept = [row["id"] for row in _fair(asked, most, lambda row: (row["asked_by_kind"], row["asked_by"]))]
        return tx.rows("approval", f"WHERE id IN ({', '.join('?' * len(kept))}) ORDER BY created, rowid", kept), len(asked)

    def approvals(self, actor, state="open", limit=PAGE_MAX):
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            if state == "open" and not actor.is_agent:
                rows, total = self._open_approvals(tx, limit)
                return {"approvals": rows[::-1], "total": total}
            where, values = "1", {"limit": limit}
            if state is not None:
                where, values["state"] = "state = :state", model.clean_choice(state, "state", ("open", "approved", "declined", "withdrawn"))
            if actor.is_agent:
                where += " AND asked_by_kind = 'agent' AND asked_by = :me"
                values["me"] = actor.id
            return {"approvals": tx.rows("approval", f"WHERE {where} ORDER BY created DESC, rowid DESC LIMIT :limit", values),
                    "total": tx.value(f"SELECT COUNT(*) FROM approval WHERE {where}", {name: value for name, value in values.items() if name != "limit"})}

    # ── deliveries (signatures: the package's docstring) ─────────────────
    def enqueue(self, agent, reason, thread=None, job=None, message=None, dedupe=None, not_before=0):
        if self.store.is_practice:
            raise OrgError(409, "practice", "The practice teams never contact an agent.")
        with self._change() as (tx, office):
            self._agent(office, agent)
            if self._member(tx, agent)["state"] == "not_invited":
                raise OrgError(409, "not_invited", "This agent has not been invited.")
            delivery, new = Outbox.enqueue(tx, agent, reason, thread, job, message, dedupe, not_before)
            if new:
                self._delivery_event(tx, office, tx.row("delivery", delivery), OFFICE)
            return delivery

    def claim(self, limit):
        """The turns to start now, already marked 'sending'. Also ends waits whose time has come."""
        model.clean_int(limit, "limit", 1, 1000)
        if self.store.is_practice:
            return []
        self._tick()
        self._welcome_back()
        with self.store.read() as tx:
            if not tx.value("SELECT 1 FROM delivery WHERE state = 'queued' AND not_before <= ? LIMIT 1", (tx.now,)) \
                    and not self._timed_out(tx):
                return []
        with self._change() as (tx, office):
            for job in self._timed_out(tx):
                self._end_wait(tx, office, job, "The time it waited for has come.", self._who_waits(tx, job), own=True)
            settings = self._settings(tx)
            if settings["company"]["paused"]:
                return []
            turns = []
            for agent in Outbox.due_agents(tx):
                if len(turns) >= limit:
                    break
                turn = self._start_turn(tx, office, agent, settings)
                if turn:
                    turns.append(turn)
            return turns

    def _welcome_back(self):
        """Who can be reached again gets what waits for it now, with all its tries: the waits after a failed one grow to half an
        hour, and are meant for a provider that stays away. (After a start of the office everybody is new here.)"""
        office = self.office()
        if not office.known:
            return
        here = {key for key, row in office.agents.items() if row.get("available", True)}
        back = here - self._here
        if back:
            with self.store.read() as tx:
                late = [row["id"] for row in tx.query("SELECT id, agent FROM delivery WHERE state = 'queued' AND attempts > 0 AND not_before > ?",
                                                      (tx.now,)) if row["agent"] in back]
                # (a try that began while it was still away may fail yet: this one is looked at again)
                here -= {row["agent"] for row in tx.query("SELECT DISTINCT agent FROM delivery WHERE state = 'sending'")} & back
            if late:
                with self._change() as (tx, _office):
                    for ident in late:
                        tx.update("delivery", ident, {"not_before": 0, "attempts": 0, "updated": tx.now})
        self._here = here

    @staticmethod
    def _timed_out(tx):
        return tx.rows("job", "WHERE state = 'waiting' AND waiting_kind = 'time' AND CAST(waiting_on AS INTEGER) <= ? LIMIT 50", (tx.now,))

    @staticmethod
    def _who_waits(tx, job):
        """Whose wake the end of a wait for a time is: the agent's that chose to wait, which the loop guards count like a wake
        by a coworker. A person's own wait is the office's."""
        chosen = tx.rows("event", "WHERE job = ? AND type = 'org.job' AND json_extract(data, '$.to') = 'waiting' "
                                  "AND json_extract(data, '$.change') = 'moved' ORDER BY seq DESC LIMIT 1", (job["id"],))
        return model.agent_actor(chosen[0]["actor"], "wait") if chosen and chosen[0]["actor_kind"] == AGENT else OFFICE

    def _start_turn(self, tx, office, agent, settings):
        """The turn this agent gets now, for its work or in one of its groups: first whatever a person waits for, then the oldest."""
        due = sorted(Outbox.due(tx, agent), key=lambda row: (row["cause_kind"] != HUMAN, row["created"]))
        chats = [row for row in due if row["reason"] == groups.REASON]
        for talk in dict.fromkeys(row["reason"] == groups.REASON for row in due):
            turn = self._group_turn(tx, office, agent, chats, settings) if talk else self._start_work(tx, office, agent, settings)
            if turn:
                return turn
        return None

    def _start_work(self, tx, office, agent, settings):
        rows = [row for row in Outbox.due(tx, agent) if row["reason"] != groups.REASON]
        if agent not in office.agents:
            if office.known:
                Outbox.hold(tx, rows, "gone")
            return None
        member = self._member(tx, agent)
        if member["state"] != "ready":
            # (only the orientation reaches an agent that has not finished it)
            waiting = [row for row in rows if row["reason"] != "orientation"]
            Outbox.hold(tx, waiting, "not_ready")
            rows = [row for row in rows if row["reason"] == "orientation"]
        moot = [row for row in rows if row["job"] and model.wake_is_moot(row, tx.row("job", row["job"]))]
        for row in moot:
            self._cancel_delivery(tx, office, row, "It is no longer needed.")
        rows = [row for row in rows if row not in moot]
        branch = office.home.get(agent)
        policy = self._policy(tx, branch) if branch else model.default_branch(None)
        limits = model.effective_limits(policy, settings)
        office_limits = model.UNLIMITED if model.no_limits(settings, branch) else model.office_limits(settings)
        free = [row for row in rows if not self._loop_guard(tx, office, row, limits["turnsPerThread"])]
        if not free:
            return None
        used = []
        for period, name, span in ((model.HOUR_MS, "wakesPerHour", "hour"), (model.DAY_MS, "wakesPerDay", "day")):
            since = tx.now - period
            used.append((self._turns(tx, since, without=self._without_limits(office, settings)), office_limits[name], f"{span}_limit"))
            if not any(row["cause_kind"] == HUMAN for row in free):
                # (what a person started always gets its turn within the office's own limit)
                used.append((self._turns(tx, since, office.members(branch) if branch else [agent]), limits[name], f"{span}_limit"))
                if branch:
                    used.append((self._turns(tx, since, [agent], by_person=False), model.wake_share(limits[name]), f"{span}_share"))
        why = model.wake_hold(member, [row["reason"] for row in free], used)
        if why:
            Outbox.hold(tx, free, why)
            return None
        batch = Outbox.start(tx, free)
        started = [tx.row("delivery", row["id"]) for row in free]
        for row in started:
            self._delivery_event(tx, office, row, OFFICE)
        return {"agent": agent, "batch": batch, "limits": limits, "deliveries": started}

    @staticmethod
    def _without_limits(office, settings):
        """The agents of the branches without limits: their turns do not use up what the office allows the others."""
        return [agent for branch in settings["limitsOff"]["branches"] for agent in office.members(branch)]

    @staticmethod
    def _turns(tx, since, agents=None, by_person=True, without=()):
        """Turns started since then, of these agents or of all; without those that a person started. What lies ahead of now
        does not count: after the clock was set back it would use up every limit until time has caught up."""
        # (a group chat a person writes in is no work the company started: like any chat with an agent it counts nowhere)
        where, args = " AND NOT (reason = 'group' AND cause_kind = 'human')", [since, tx.now]
        if agents is not None:
            where += f" AND agent IN ({', '.join('?' * len(agents))})"
            args += agents
        if without:
            where += f" AND agent NOT IN ({', '.join('?' * len(without))})"
            args += without
        if not by_person:
            where += " AND batch NOT IN (SELECT batch FROM delivery WHERE sent > ? AND sent <= ? AND cause_kind = 'human')"
            args += [since, tx.now]
        return tx.value(f"SELECT COUNT(DISTINCT batch) FROM delivery WHERE sent > ? AND sent <= ?{where}", args)

    def _loop_guard(self, tx, office, row, limit):
        """True when this delivery has to wait for a person: agents went on by themselves for too long."""
        if row["cause_kind"] != AGENT:
            return False
        thread = tx.row("thread", row["thread"]) if row["thread"] else None
        if thread:
            if not thread["paused"] and tx.value(
                    "SELECT COUNT(DISTINCT batch) FROM delivery WHERE thread = ? AND sent > ?",
                    (thread["id"], thread["counted_from"])) >= limit:
                tx.update("thread", thread["id"], {"paused": True})
                thread["paused"] = True
                self._ask(tx, "thread", OFFICE, "May the agents go on with this conversation?",
                          f"They took {limit} turns since a person last wrote here.", thread=thread["id"], job=thread["job"],
                          branch=thread["branch"] or office.home.get(row["agent"]))
            if thread["paused"]:
                Outbox.hold(tx, [row], "thread_limit")
                return True
        if self._pair_limit(tx, office, row, limit):
            Outbox.hold(tx, [row], "pair_limit")
            return True
        return False

    def _pair_limit(self, tx, office, row, limit):
        """Two agents woke each other, or one itself, ``limit`` times in a day without a person writing to them or allowing more."""
        one, two = sorted((row["agent"], row["cause"]))
        asked = [ask for ask in tx.rows("approval", "WHERE kind = 'pair' AND created > ? ORDER BY created DESC, rowid DESC",
                                        (tx.now - model.DAY_MS,)) if ask["data"]["agents"] == [one, two]]
        if asked and asked[0]["state"] == "open":
            return True
        person = tx.value("SELECT MAX(created) FROM delivery WHERE cause_kind = 'human' AND agent IN (?, ?)", (one, two))
        if asked and asked[0]["state"] == "declined" and asked[0]["answered"] >= person:
            return True
        since = max([tx.now - model.DAY_MS, person] + [ask["answered"] for ask in asked if ask["state"] == "approved"])
        used = tx.value("SELECT COUNT(DISTINCT batch) FROM delivery WHERE sent > ? AND sent <= ? AND cause_kind = 'agent' AND reason <> 'group' AND "
                        "((agent = ? AND cause = ?) OR (agent = ? AND cause = ?))", (since, tx.now, one, two, two, one))
        if used < limit:
            return False
        title, detail = (f"May {office.name(one)} go on by itself?", f"It woke itself {used} times in a day without a person.") if one == two \
            else (f"May {office.name(one)} and {office.name(two)} go on?", f"They woke each other {used} times in a day without a person.")
        self._ask(tx, "pair", OFFICE, title[:model.LIMITS_TEXT["title"]], detail, job=row["job"],
                  branch=office.home.get(row["agent"]), data={"agents": [one, two]})
        return True

    def mark(self, ids, state, run_id=None, error=None, not_before=None):
        """What became of deliveries that were claimed."""
        if isinstance(ids, str):
            ids = [ids]
        with self._change() as (tx, office):
            out = []
            for ident in ids:
                before, after = Outbox.move(tx, ident, state, run_id, error, not_before)
                if before["state"] != after["state"]:
                    self._delivery_event(tx, office, after, OFFICE)
                out.append(after)
            return out

    def pending(self, agent):
        with self.store.read() as tx:
            return Outbox.pending(tx, agent)

    def recover(self, confirm=None):
        """After a restart: nobody knows how a turn under way ended, unless the provider confirms it."""
        with self.store.read() as tx:
            rows = tx.rows("delivery", "WHERE state = 'sending' ORDER BY created, rowid")
        ended = {}
        for row in rows:      # (asking the provider is network: never inside the change)
            answer = confirm(row) if confirm is not None else None
            ended[row["id"]] = answer if answer in ("delivered", "failed") else "uncertain"
        out = []
        if ended:
            with self._change() as (tx, office):
                for ident, state in ended.items():
                    if tx.row("delivery", ident)["state"] == "sending":
                        _before, after = Outbox.move(tx, ident, state, error="" if state == "delivered" else
                                                     "The office restarted while this turn was under way.")
                        self._delivery_event(tx, office, after, OFFICE)
                        out.append(after)
        return out

    def deliveries(self, actor, state=None, agent=None, limit=PAGE):
        model.require_person(actor, "see the deliveries")
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        with self.store.read() as tx:
            where, args = ["1"], []
            if state is not None:
                where.append("state = ?")
                args.append(model.clean_choice(state, "state", model.DELIVERY_STATES))
            if agent is not None:
                where.append("agent = ?")
                args.append(agent)
            rows = tx.rows("delivery", f"WHERE {' AND '.join(where)} ORDER BY updated DESC, rowid DESC LIMIT ?", (*args, limit))
            return {"deliveries": [self._delivery_view(row) for row in rows]}

    def resolve_delivery(self, actor, ident, action):
        """A person settles a delivery the office may not touch again: resend, delivered or cancel."""
        model.require_person(actor, "settle a delivery")
        model.clean_choice(action, "action", ("resend", "delivered", "cancel"))
        with self._change() as (tx, office):
            row = tx.row("delivery", str(ident or ""))
            if row is None:
                raise OrgError(404, "not_found", _GONE.format("delivery"))
            allowed = {"uncertain": ("resend", "delivered", "cancel"), "failed": ("resend", "cancel"), "queued": ("cancel",)}
            if action not in allowed.get(row["state"], ()):
                raise OrgError(409, "bad_move", f"This delivery is '{row['state']}': there is nothing to settle that way.",
                               state=row["state"], allowed=list(allowed.get(row["state"], ())))
            to = {"resend": "queued", "delivered": "delivered", "cancel": "cancelled"}[action]
            _before, after = Outbox.move(tx, row["id"], to)
            self._delivery_event(tx, office, after, actor)
            return self._delivery_view(after)

    def _tick(self):
        """Now and then: branch health (a job became quiet or overdue) and huddles that changed because time passed."""
        with self._live_lock:
            if self._publish_life is None or time.monotonic() - self._ticked < TICK_SEC:
                return
            self._ticked = time.monotonic()
        with self._view() as (tx, office):
            life = self._live_news(tx, office, {branch: self._health(tx, office, branch) for branch in office.branches})
        self._tell_life(life)

    # ── people ───────────────────────────────────────────────────────────
    def directory(self, actor):
        """Everybody in the office by branch. Agents see it too: it is how they know whom to ask."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            presence = self.call("presence", default=None) or {}
            people = []
            for agent in office.agents:
                view = self._member_view(tx, office, agent, actor)
                seen = presence.get(agent)
                view["presence"] = str(seen.get("state") or "") if isinstance(seen, dict) else ""
                people.append(view)
            return {"branches": [self._branch_view(tx, office, branch, actor) for branch in office.branches], "members": people}

    def member(self, actor, agent):
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            if agent not in office.agents and tx.row("member", agent, "agent") is None:
                self._agent(office, agent)
            view = self._member_view(tx, office, agent, actor)
            seen, _threads, values = self._scope(office, actor)
            view["jobs"] = [self._job_view(tx, job) for job in tx.rows(
                "job", f"WHERE {seen} AND job.owner_kind = 'agent' AND job.owner = :owner AND job.state IN {_OPEN} "
                       "ORDER BY job.updated DESC LIMIT 100", {**values, "owner": agent})]
            if actor.is_person:
                view["deliveries"] = [self._delivery_view(row) for row in tx.rows(
                    "delivery", "WHERE agent = ? ORDER BY updated DESC, rowid DESC LIMIT 20", (agent,))]
                view["key"] = next(iter(tx.query("SELECT prefix, created, last_used FROM agent_key WHERE agent = ?", (agent,))), None)
            return view

    def set_member(self, actor, agent, patch):
        """A person's change to an agent's place: role, duties, paused, or invited false (it leaves the company)."""
        model.require_person(actor, "change an agent's role")
        model.check_fields(patch, ("role", "duties", "paused", "invited", "updated"), "an agent")
        with self._change() as (tx, office):
            if patch.get("invited") is not False or tx.row("member", agent, "agent") is None:
                self._agent(office, agent)     # (one that left the office can still be taken off the company)
            member = self._member(tx, agent)
            self._unchanged(member, patch, "agent")
            values = {}
            if "role" in patch:
                values["role"] = clean_text(patch["role"], "role", lines=False)
            if "duties" in patch:
                values["duties"] = model.clean_labels(patch["duties"])
            if "paused" in patch:
                values["paused"] = model.clean_bool(patch["paused"], "paused")
            if "invited" in patch:
                if model.clean_bool(patch["invited"], "invited"):
                    raise OrgError(400, "invalid", "Use the invitation to invite an agent.", field="invited")
                values.update(state="not_invited", orientation={}, ready_at=None, invited_at=None)
                self._cancel_deliveries(tx, office, "agent = ?", (agent,), "The agent does not take part any more.")
                if self.identity is not None:
                    self.identity.revoke(tx, agent)
            if values:
                self._save_member(tx, office, agent, member, values, actor)
                tx.queued = True
            return self._member_view(tx, office, agent)

    @staticmethod
    def _unchanged(row, patch, what):
        """409 when the person edited an older copy (``updated`` as the page read it; optional)."""
        if patch.get("updated") is not None and patch["updated"] != row["updated"]:
            raise OrgError(409, "stale", f"This {what} was changed since you opened it. Look at it again.", updated=row["updated"])

    def _save_member(self, tx, office, agent, member, values, actor):
        new = {**member, **values, "updated": max(tx.now, member["updated"] + 1)}
        tx.upsert("member", agent, {name: value for name, value in new.items() if name != "agent"}, "agent")
        branch = office.home.get(agent)
        if branch:
            tx.touched.add(branch)
        changed = sorted(name for name in values if name != "orientation" and values[name] != member[name])
        self._event(tx, "org.member", actor, {"changed": changed, "state": new["state"], "from": member["state"]},
                    {"member": self._member_view(tx, office, agent)}, branch=branch, agent=agent)
        return new

    def invite(self, actor, agents, resend=False):
        """Invite agents: the only thing that lets the office write to them. Each gets its orientation."""
        model.require_person(actor, "invite an agent")
        if not isinstance(agents, (list, tuple)) or not agents or len(agents) > 200:
            raise OrgError(400, "invalid", "Name the agents to invite (a list).", field="agents")
        with self._change() as (tx, office):
            out = []
            for agent in dict.fromkeys(self._agent(office, agent) for agent in agents):
                member = self._member(tx, agent)
                if member["state"] == "ready" and not resend:
                    raise OrgError(409, "already_ready", f"{office.name(agent)} already works here.", agent=agent)
                if member["state"] in ("invited", "orienting") and not resend:
                    raise OrgError(409, "already_invited", f"{office.name(agent)} is already invited.", agent=agent)
                model.check_member_move(member["state"], "invited")
                number = int(member["orientation"].get("round") or 0) + 1
                self._cancel_deliveries(tx, office, "agent = ? AND reason = 'orientation'", (agent,), "A new invitation was sent.")
                # (the code proves that the agent read this invitation; onboarding puts it into the note)
                self._save_member(tx, office, agent, member, {
                    "state": "invited", "invited_at": tx.now, "ready_at": None,
                    "orientation": {"round": number, "code": secrets.token_hex(4), "tries": 0}}, actor)
                self._wake(tx, office, agent, "orientation", actor, dedupe=f"orientation:{number}:{tx.now}")
                out.append(self._member_view(tx, office, agent))
            return {"members": out}

    def set_onboarding(self, agent, state, **orientation):
        """How an agent's orientation goes (onboarding.py). Keyword values are merged into ``orientation``; None removes
        one. On 'ready' the current branch, role and lead are kept as what the agent confirmed."""
        with self._change() as (tx, office):
            self._agent(office, agent)
            member = self._member(tx, agent)
            model.check_member_move(member["state"], state)
            merged = {name: value for name, value in {**member["orientation"], **orientation}.items() if value is not None}
            values = {"state": state, "orientation": merged}
            if state == "ready":
                merged["confirmed"] = self._place(tx, office, agent, member)
                values["ready_at"] = tx.now if member["state"] != "ready" else member["ready_at"]
                tx.queued = True
            new = self._save_member(tx, office, agent, member, values, OFFICE)
            return {**new, **self._place(tx, office, agent, new)}

    def _place(self, tx, office, agent, member):
        branch = office.home.get(agent)
        return {"role": member["role"] or str((office.agents.get(agent) or {}).get("role") or ""), "branch": branch,
                "lead": self._policy(tx, branch)["lead"] if branch else None}

    def onboarding(self, agent):
        """The member row with its orientation (code included) and its place: for the office's own note, never for a page."""
        with self._view() as (tx, office):
            member = self._member(tx, agent)
            return {**member, **self._place(tx, office, agent, member)}

    def issue_key(self, actor, agent):
        """A new key for an agent (the old one stops working), shown only in this answer. A person asks for it, or the
        office while it introduces the agent."""
        self._not_an_agent(actor)
        with self._change() as (tx, office):
            self._agent(office, agent)
            made = self.identity.issue(tx, agent)
            self._key_event(tx, office, agent, "issued", actor)
            return made

    def revoke_key(self, actor, agent):
        self._not_an_agent(actor)
        with self._change() as (tx, office):
            if not self.identity.revoke(tx, agent):
                raise OrgError(404, "not_found", "This agent has no key.")
            self._key_event(tx, office, agent, "revoked", actor)
            return {"agent": agent, "revoked": True}

    def _not_an_agent(self, actor):
        if model.check_actor(actor).is_agent:
            raise OrgError(403, "person_only", "Only a person can change an agent's key.")
        if self.identity is None:
            raise OrgError(503, "unavailable", "Agent keys are not available here.")

    def _key_event(self, tx, office, agent, change, actor):
        self._event(tx, "org.member", actor, {"changed": ["key"], "key": change}, {"member": self._member_view(tx, office, agent)},
                    branch=office.home.get(agent), agent=agent)

    def mark_seen(self, agent, seq):
        """The agent was told what happened up to this event."""
        with self.store.write() as tx:
            tx.run("UPDATE member SET last_seen_event = MAX(last_seen_event, ?) WHERE agent = ?", (int(seq), agent))

    # ── branches and settings ────────────────────────────────────────────
    def branch(self, actor, branch):
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            self._branch(office, branch)
            view = self._branch_view(tx, office, branch, actor)
            view["members"] = [self._member_view(tx, office, agent, actor) for agent in office.members(branch)]
            if actor.is_agent and office.home.get(actor.id) != branch:
                return view
            view["health"] = self._health(tx, office, branch)
            view["thread"] = tx.value("SELECT id FROM thread WHERE kind = 'branch' AND branch = ? ORDER BY last DESC, rowid DESC LIMIT 1", (branch,), None)
            view["jobs"] = [self._job_view(tx, job) for job in tx.rows(
                "job", f"WHERE (to_branch = ? OR from_branch = ?) AND state IN {_OPEN} ORDER BY updated DESC, rowid DESC LIMIT 200",
                (branch, branch))]
            view["memory"] = tx.rows("memory", "WHERE branch = ? AND retired IS NULL ORDER BY created DESC LIMIT 100", (branch,))
            view["playbooks"] = tx.rows("playbook", "WHERE branch = ? ORDER BY name, id", (branch,))
            return view

    def set_branch(self, actor, branch, patch):
        """A person's change to how a branch works. Its name, look and members stay with office-config."""
        model.require_person(actor, "change a team")
        model.check_fields(patch, ("purpose", "duties", "lead", "accepts", "accepts_list", "autonomy", "review", "duty_rule",
                                   "limits", "updated"), "a team")
        with self._change() as (tx, office):
            self._branch(office, branch)
            old = self._policy(tx, branch)
            self._unchanged(old, patch, "branch")
            new = dict(old)
            if "purpose" in patch:
                new["purpose"] = clean_text(patch["purpose"], "purpose")
            if "duties" in patch:
                new["duties"] = model.clean_labels(patch["duties"])
            if "lead" in patch:
                new["lead"] = patch["lead"] or None
                if new["lead"] and office.home.get(self._agent(office, new["lead"])) != branch:
                    raise OrgError(400, "wrong_branch", "The lead has to be a member of the team.", field="lead")
            for name, choices in (("accepts", model.ACCEPTS), ("autonomy", model.AUTONOMY), ("review", model.REVIEW),
                                  ("duty_rule", model.DUTY_RULES)):
                if name in patch:
                    new[name] = model.clean_choice(patch[name], name, choices)
            if "accepts_list" in patch:
                new["accepts_list"] = model.clean_labels(patch["accepts_list"], "accepts_list", "name", model.ACCEPT_LIST_MAX)
                unknown = [item for item in new["accepts_list"] if item not in office.agents and item not in office.branches]
                if unknown:
                    raise OrgError(400, "invalid", f"Not an agent or a team: {', '.join(unknown[:5])}.", field="accepts_list")
            if "limits" in patch:
                new["limits"] = model.clean_limits(patch["limits"], old["limits"])
            new["updated"] = max(tx.now, old["updated"] + 1)
            tx.upsert("branch", branch, {name: value for name, value in new.items() if name != "id"}, "id")
            tx.touched.add(branch)
            tx.queued = True         # (a higher limit may let a held delivery go)
            view = self._branch_view(tx, office, branch)
            self._event(tx, "org.branch", actor, {"changed": sorted(name for name in new if new[name] != old[name] and name != "updated")},
                        {"branch": view}, branch=branch)
            return view

    def settings(self, actor):
        with self.store.read() as tx:
            model.require_person(actor, "see the settings")
            return self._settings(tx)

    def set_settings(self, actor, patch):
        model.require_person(actor, "change the settings")
        with self._change() as (tx, office):
            old = self._settings(tx)
            new = model.clean_settings(patch, old)
            self._save_settings(tx, actor, old, new)
            if new["quietMinutes"] != old["quietMinutes"]:
                tx.touched.update(office.branches)
            return new

    def _save_settings(self, tx, actor, old, new):
        changed = sorted(name for name in new if new[name] != old[name])
        for name in changed:
            tx.upsert("settings", name, {"value": json.dumps(new[name])}, "key")
        if changed:
            self._event(tx, "org.settings", actor, {"changed": changed}, {"settings": new})
            tx.queued = True

    def turn_limits(self, actor, branch, off, accepted=False):
        """A person turns the limits off, of one branch or (branch None) of the whole office, or on again. Off means off: for a
        branch the office's limits stop counting too. It needs their word that they carry what the agents then use
        (``accepted``), which is kept with the day. The numbers stay as they are for when the limits count again."""
        model.require_person(actor, "turn limits on or off")
        model.clean_bool(off, "off")
        with self._change() as (tx, office):
            if branch is not None:
                self._branch(office, branch)
            old = self._settings(tx)
            state = {"office": old["limitsOff"]["office"],
                     "branches": {key: row for key, row in old["limitsOff"]["branches"].items() if key in office.branches or not office.known}}
            was = state["office"] if branch is None else state["branches"].get(branch)
            if off and accepted is not True:
                raise OrgError(400, "accept_costs", "Without limits agents can use a lot, and you carry all of it. Confirm that first.",
                               field="accepted")
            if off != bool(was):
                row = {"at": tx.now, "by": actor.id, "accepted": model.COSTS_ACCEPTED} if off else None
                if branch is None:
                    state["office"] = row
                elif off:
                    state["branches"][branch] = row
                else:
                    del state["branches"][branch]
            self._save_settings(tx, actor, old, {**old, "limitsOff": state})
            if off and not was and branch is not None:
                self._let_go_on(tx, office, actor, branch)
            if branch is not None and off != bool(was):
                tx.touched.add(branch)
                self._event(tx, "org.branch", actor, {"changed": ["limits_off"], "off": off, **({"accepted": model.COSTS_ACCEPTED} if off else {})},
                            {"branch": self._branch_view(tx, office, branch)}, branch=branch)
            tx.queued = True             # (what a limit held may go now)
            return self._settings(tx)

    def _let_go_on(self, tx, office, actor, branch):
        """What waits only because this branch reached a limit goes on: the person just lifted it. A conversation that a person
        ended stays ended."""
        for row in tx.rows("approval", "WHERE state = 'open' AND kind IN ('thread', 'pair')"):
            if row["branch"] == branch or (row["kind"] == "pair" and any(office.home.get(agent) == branch for agent in row["data"]["agents"])):
                row.update(state="approved", answer="", answered_by=actor.id, answered=tx.now)
                tx.update("approval", row["id"], {name: row[name] for name in ("state", "answer", "answered_by", "answered")})
                self._approval_event(tx, row, actor)
                getattr(self, f"_answered_{row['kind']}")(tx, office, actor, row, tx.row("job", row["job"]) if row["job"] else None, True, "")
        self._groups_go_on(tx, office, actor, branch)

    def pause(self, actor, paused, stop_running=False):
        """Stop every new wake at once, or go on. Queued deliveries stay queued. ``running`` lists the turns under way;
        with ``stop_running`` each is asked to stop and says whether its provider took that."""
        model.require_person(actor, "pause everyone")
        model.clean_bool(paused, "paused")
        model.clean_bool(stop_running, "stop_running")
        with self._change() as (tx, _office):
            old = self._settings(tx)
            self._save_settings(tx, actor, old, {**old, "company": {**old["company"], "paused": paused}})
            running = tx.query("SELECT agent, run_id, batch, MIN(sent) AS sent FROM delivery WHERE state = 'sending' "
                               "GROUP BY batch ORDER BY sent")
        if paused and stop_running:
            for row in running:
                row["stopped"] = bool(row["run_id"] and self.call("interrupt", row["run_id"], default=False))
        return {"paused": paused, "running": running}

    # ── shared memory ────────────────────────────────────────────────────
    def remember(self, actor, text, kind="fact", branch=None, job=None, request_id=None):
        """Keep a decision, fact or how-to for a branch (``branch`` None: an agent's own, or for a person the whole company)."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "remember", request_id, text, kind, branch, job)
            if done is not None:
                return done
            text = clean_text(text, "memory", required=True)
            model.clean_choice(kind, "kind", ("decision", "fact", "howto"))
            source = self._find_job(tx, office, actor, job)["id"] if job else None
            if actor.is_agent:
                home = office.home.get(actor.id)
                if home is None or branch not in (None, home):
                    raise OrgError(403, "not_your_branch", "You can only keep notes for your own team.")
                branch = home
            elif branch is not None:
                self._branch(office, branch)
            row = {"id": new_id("mem"), "branch": branch, "kind": kind, "text": text, "source_job": source,
                   "by_kind": actor.kind, "by": actor.id, "created": tx.now, "retired": None}
            tx.insert("memory", row)
            self._memory_event(tx, row, "added", actor)
            return self._finish(tx, actor, row)

    def _memory_event(self, tx, row, change, actor):
        self._event(tx, "org.memory", actor, {"id": row["id"], "change": change, "kind": row["kind"]}, {"memory": row},
                    job=row["source_job"], branch=row["branch"])

    def retire_memory(self, actor, ident):
        """Take a note out of use: a person, its author or the branch lead. It stays in the record."""
        with self._change() as (tx, office):
            self._begin(tx, office, actor, "retire_memory", None)
            row = tx.row("memory", str(ident or ""))
            home = office.home.get(actor.id) if actor.is_agent else None
            if row is None or (actor.is_agent and row["branch"] not in (None, home)):
                raise OrgError(404, "not_found", _GONE.format("note"))
            if actor.is_agent and (row["by_kind"], row["by"]) != (AGENT, actor.id) and not (
                    row["branch"] and self._policy(tx, row["branch"])["lead"] == actor.id):
                raise OrgError(403, "not_yours", "Only its author, the team lead or a person can retire this note.")
            if row["retired"] is None:
                row["retired"] = tx.now
                tx.update("memory", row["id"], {"retired": tx.now})
                self._memory_event(tx, row, "retired", actor)
            return row

    def recall(self, actor, query="", branch=None, kind=None, limit=PAGE):
        """Notes in use, newest first: an agent's own branch and the whole company's; a person sees every branch's."""
        limit = model.clean_int(limit, "limit", 1, PAGE_MAX)
        words = clean_text(query, "query", lines=False).casefold().split()
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            where, args = ["retired IS NULL"], []
            if actor.is_agent:
                where.append("(branch IS NULL OR branch IS ?)")
                args.append(office.home.get(actor.id))
            if branch is not None:
                where.append("branch IS ?")
                args.append(branch)
            if kind is not None:
                where.append("kind = ?")
                args.append(model.clean_choice(kind, "kind", ("decision", "fact", "howto")))
            for word in words:
                where.append("INSTR(fold(text), ?) > 0")
                args.append(word)
            return {"memory": tx.rows("memory", f"WHERE {' AND '.join(where)} ORDER BY created DESC, rowid DESC LIMIT ?", (*args, limit))}

    # ── files ────────────────────────────────────────────────────────────
    def share_file(self, actor, ref, name, mime, stream, size=None):
        """Attach a file to a job. ``stream`` is read in pieces; nothing is kept when it is too large or breaks off."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor, write=True)
            if actor.is_agent and not self.store.is_practice:
                self._may_act(tx, office, actor)
            job = self._find_job(tx, office, actor, ref)
            limits = self._settings(tx)["files"]
            room = limits["totalBytes"] - tx.value("SELECT SUM(size) FROM file")
        if self.files is None:
            raise OrgError(503, "unavailable", "Shared files are not available.")
        saved = self.files.save(name, mime, stream, size, limits["maxBytes"], room)
        try:
            with self._change() as (tx, office):
                # (looked at again: the job, the agent or the room left may have changed while the file arrived)
                self._begin(tx, office, actor, "share_file", None)
                job = self._find_job(tx, office, actor, job["id"])
                self.files.check_room(saved["size"], self._settings(tx)["files"]["totalBytes"] - tx.value("SELECT SUM(size) FROM file"))
                row = {**saved, "job": job["id"], "by_kind": actor.kind, "by": actor.id, "created": tx.now}
                tx.insert("file", row)
                view = {name: value for name, value in row.items() if name != "path"}
                self._event(tx, "org.file", actor, {"id": row["id"], "name": row["name"], "size": row["size"]}, {"file": view},
                            job=job["id"], branch=job["to_branch"])
                return view
        except BaseException:
            self.files.discard(saved["path"])
            raise

    def open_file(self, actor, ident):
        """``(file row, open binary stream)``; the caller closes the stream."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            row = tx.row("file", str(ident or ""))
            if row is None or not self._sees_job(tx, office, actor, tx.row("job", row["job"])):
                raise OrgError(404, "not_found", _GONE.format("file"))
        if self.files is None:
            raise OrgError(503, "unavailable", "Shared files are not available.")
        return {name: value for name, value in row.items() if name != "path"}, self.files.open(row["path"], row["size"])

    # ── playbooks ────────────────────────────────────────────────────────
    def playbooks(self, actor):
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            where, args = ("WHERE enabled = 1 AND (branch IS NULL OR branch IS ?)", (office.home.get(actor.id),)) \
                if actor.is_agent else ("", ())
            return {"playbooks": tx.rows("playbook", f"{where} ORDER BY name, id", args)}

    def _clean_steps(self, office, steps):
        if not isinstance(steps, (list, tuple)) or not 1 <= len(steps) <= model.STEPS_MAX:
            raise OrgError(400, "invalid", f"A playbook has 1 to {model.STEPS_MAX} steps.", field="steps")
        out = []
        for step in steps:
            model.check_fields(step, _STEP_FIELDS, "a step")
            row = {"title": clean_text(step.get("title"), "title", lines=False, required=True),
                   "goal": clean_text(step.get("goal"), "goal"), "done_when": clean_text(step.get("done_when"), "done_when"),
                   "duty": clean_text(step.get("duty"), "duty", lines=False),
                   "priority": model.clean_choice(step.get("priority") or "normal", "priority", model.PRIORITIES)}
            if step.get("to_agent"):
                row["to_agent"] = self._agent(office, step["to_agent"])
            elif step.get("to_branch"):
                row["to_branch"] = self._branch(office, step["to_branch"])
            else:
                raise OrgError(400, "missing", "Every step needs a team or an agent.", field="steps")
            out.append(row)
        return out

    def save_playbook(self, actor, patch, ident=None):
        """Write a new playbook, or change one (``version`` as it was read)."""
        model.require_person(actor, "write a playbook")
        model.check_fields(patch, ("branch", "name", "steps", "enabled", "version"), "a playbook")
        with self._change() as (tx, office):
            old = None
            if ident is not None:
                old = tx.row("playbook", str(ident))
                if old is None:
                    raise OrgError(404, "not_found", _GONE.format("playbook"))
                self._fresh(old, patch.get("version"), "playbook")
            row = dict(old or {"id": new_id("pbk"), "branch": None, "name": "", "steps": None, "enabled": True, "version": 0,
                               "created": tx.now})
            if "branch" in patch:
                row["branch"] = self._branch(office, patch["branch"]) if patch["branch"] is not None else None
            if "name" in patch or old is None:
                row["name"] = clean_text(patch.get("name"), "name", lines=False, required=True)
            if "steps" in patch or old is None:
                row["steps"] = self._clean_steps(office, patch.get("steps"))
            if "enabled" in patch:
                row["enabled"] = model.clean_bool(patch["enabled"], "enabled")
            row.update(version=row["version"] + 1, updated=tx.now)
            if old is None:
                tx.insert("playbook", row)
            else:
                tx.update("playbook", row["id"], row)
            self._playbook_event(tx, row, "added" if old is None else "changed", actor)
            return row

    def _playbook_event(self, tx, row, change, actor):
        self._event(tx, "org.playbook", actor, {"id": row["id"], "change": change, "name": row["name"]}, {"playbook": row},
                    branch=row["branch"])

    def delete_playbook(self, actor, ident):
        """Runs under way keep their own copy of the steps."""
        model.require_person(actor, "delete a playbook")
        with self._change() as (tx, _office):
            row = tx.row("playbook", str(ident or ""))
            if row is None:
                raise OrgError(404, "not_found", _GONE.format("playbook"))
            tx.run("DELETE FROM playbook WHERE id = ?", (row["id"],))
            self._playbook_event(tx, row, "deleted", actor)
            return {"id": row["id"]}

    def run_playbook(self, actor, ident, note="", request_id=None):
        """Start a playbook: its first step becomes a job, each next one when the step before is done."""
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "run_playbook", request_id, ident, note)
            if done is not None:
                return done
            book = tx.row("playbook", str(ident or ""))
            if book is None or (actor.is_agent and book["branch"] not in (None, office.home.get(actor.id))):
                raise OrgError(404, "not_found", _GONE.format("playbook"))
            if not book["enabled"]:
                raise OrgError(409, "switched_off", "This playbook is switched off.")
            if actor.is_agent:
                self._check_request(tx, office, actor, office.home.get(actor.id), None, "", None)
            run = {"id": new_id("run"), "playbook": book["id"], "name": book["name"], "steps": book["steps"],
                   "by_kind": actor.kind, "by": actor.id, "note": clean_text(note, "note"), "first_job": None,
                   "state": "running", "created": tx.now, "updated": tx.now}
            tx.insert("playbook_run", run)
            self._playbook_event(tx, book, "started", actor)
            job = self._create_step(tx, office, run, 0)
            tx.update("playbook_run", run["id"], {"first_job": job["id"]})
            return self._finish(tx, actor, {"run": run["id"], "job": job})

    @staticmethod
    def _step_goal(office, step, note, before):
        """What a step is for. The result of the step before is somebody else's words: named, and every line of it marked."""
        parts = [step["goal"], note and f"About this run: {note}"]
        if before:
            who = office.name(before["owner"]) if before["owner_kind"] == AGENT else "a person"
            parts.append(f"The step before was job #{before['number']}. {who} wrote as its result:\n"
                         + "\n".join(f"> {line}" for line in before["result"].split("\n")))
        goal = "\n\n".join(part for part in parts if part)
        if len(goal) > model.LIMITS_TEXT["goal"]:
            goal = goal[:model.LIMITS_TEXT["goal"] - 60].rstrip() + "…\n(Shortened. The job before has the whole result.)"
        return goal

    def _create_step(self, tx, office, run, index, before=None):
        """The job of one step. A step whose branch or agent is gone by now waits for a person to choose."""
        step = dict(run["steps"][index])
        step["goal"] = self._step_goal(office, step, run["note"], before)
        actor = Actor(run["by_kind"], run["by"], "playbook")
        place = {"playbook": run["playbook"], "run": run["id"], "step": index, "parent": run["first_job"]}
        if step.get("to_agent") and step["to_agent"] not in office.agents:
            step["to_agent"] = None
        if step.get("to_branch") and step["to_branch"] not in office.branches:
            step["to_branch"] = None
        if not step.get("to_agent") and not step.get("to_branch"):
            step["to_branch"] = next((branch for branch in (before and before["to_branch"], (tx.row("playbook", run["playbook"])
                                      or {}).get("branch"), *office.branches) if branch in office.branches), None)
            step["duty"] = ""
        return self._create_job(tx, office, actor, step, place)

    def _next_step(self, tx, office, job):
        run = tx.row("playbook_run", job["run"])
        index = job["step"] + 1
        if tx.value("SELECT 1 FROM job WHERE run = ? AND step = ?", (run["id"], index)):
            return       # (a reopened step that is done again: what follows it exists already)
        if index < len(run["steps"]):
            self._create_step(tx, office, run, index, job)
        tx.update("playbook_run", run["id"], {"state": "running" if index < len(run["steps"]) else "done", "updated": tx.now})

    # ── finding out ──────────────────────────────────────────────────────
    def catch_up(self, actor, since=None):
        """What happened since: an event number, or a time in ms. Without it an agent hears what is new since its last
        note, a person what happened in the last day. Bounded; ``more`` says that something was left out."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            last = tx.last_seq()
            if since is None:
                since = self._member(tx, actor.id)["last_seen_event"] if actor.is_agent else tx.now - model.DAY_MS
            since = model.clean_int(since, "since", 0, 2 ** 53)
            if since > 10 ** 11:
                since = tx.value("SELECT MAX(seq) FROM event WHERE at <= ?", (since,))
            seen_jobs, seen_threads, values = self._scope(office, actor)
            values = {**values, "since": since}
            jobs = tx.query(f"""SELECT job.id, job.number, job.title, job.state, job.owner_kind, job.owner, job.to_branch, job.reason,
                    job.waiting_kind, job.waiting_on, job.updated, MAX(event.seq) AS seq FROM event JOIN job ON job.id = event.job
                    WHERE event.seq > :since AND event.type = 'org.job' AND {seen_jobs} GROUP BY job.id ORDER BY seq DESC
                    LIMIT :limit""", {**values, "limit": NEWS_JOBS + 1})
            me = "AND thread.kind <> 'group' AND NOT (message.author_kind = 'agent' AND message.author = :me)" if actor.is_agent else ""
            messages = tx.query(f"""SELECT message.id, message.thread, message.author_kind, message.author,
                    SUBSTR(message.text, 1, {PREVIEW}) AS text, LENGTH(message.text) > {PREVIEW} AS cut, message.job, message.at,
                    thread.kind FROM event JOIN message ON message.id = json_extract(event.data, '$.message')
                    JOIN thread ON thread.id = message.thread
                    WHERE event.seq > :since AND event.type = 'org.message' AND message.author_kind <> 'system' {me}
                      AND {seen_threads} ORDER BY event.seq DESC LIMIT :limit""", {**values, "limit": NEWS_MESSAGES + 1})
            for row in messages:
                row["cut"] = bool(row["cut"])
            memory_scope = "AND (memory.branch IS NULL OR memory.branch IS :branch)" if actor.is_agent else ""
            decisions = tx.query(f"""SELECT memory.id, memory.branch, memory.kind, memory.text, memory.source_job, memory.created,
                    memory.by_kind, memory.by FROM event JOIN memory ON memory.id = json_extract(event.data, '$.id')
                    WHERE event.seq > :since AND event.type = 'org.memory' AND memory.retired IS NULL {memory_scope}
                    GROUP BY memory.id ORDER BY memory.created DESC LIMIT 30""", values)
            needs, total = ([], 0) if actor.is_agent else self._needs(tx, office)
            return {"since": since, "seq": last, "jobs": jobs[:NEWS_JOBS], "messages": messages[:NEWS_MESSAGES][::-1],
                    "memory": decisions, "needs": needs, "needs_total": total,
                    "more": len(jobs) > NEWS_JOBS or len(messages) > NEWS_MESSAGES}

    def search(self, actor, query, limit=20):
        """Jobs, messages, notes, files and people that hold every word."""
        limit = model.clean_int(limit, "limit", 1, 50)
        words = clean_text(query, "query", lines=False, required=True).casefold().split()[:8]
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            seen_jobs, seen_threads, values = self._scope(office, actor)
            values = {**values, "limit": limit, **{f"w{n}": word for n, word in enumerate(words)}}

            def holds(text):
                return " AND ".join(f"INSTR(fold({text}), :w{n}) > 0" for n in range(len(words)))
            memory = " AND (memory.branch IS NULL OR memory.branch IS :branch)" if actor.is_agent else ""
            people = [agent for agent in office.agents
                      if all(word in f"{agent} {office.name(agent)} {' '.join(self._member(tx, agent)['duties'])}".casefold()
                             for word in words)]
            job_text = "'#' || job.number || ' ' || job.title || ' ' || job.goal || ' ' || job.result"
            return {
                "query": " ".join(words),
                "jobs": [self._job_view(tx, row) for row in tx.rows(
                    "job", f"WHERE {seen_jobs} AND {holds(job_text)} ORDER BY job.updated DESC LIMIT :limit", values)],
                "messages": [self._message_view(tx, office, actor, row) for row in tx.rows(
                    "message", "JOIN thread ON thread.id = message.thread WHERE "
                               f"{seen_threads} AND {holds('message.text')} ORDER BY message.seq DESC LIMIT :limit", values)],
                "memory": tx.rows("memory", f"WHERE memory.retired IS NULL{memory} AND {holds('memory.text')} "
                                            "ORDER BY memory.created DESC LIMIT :limit", values),
                "files": tx.query("SELECT file.id, file.job, file.name, file.mime, file.size, file.created FROM file "
                                  f"JOIN job ON job.id = file.job WHERE {seen_jobs} AND {holds('file.name')} "
                                  "ORDER BY file.created DESC LIMIT :limit", values),
                "members": [self._member_view(tx, office, agent, actor) for agent in people[:limit]]}

    def _needs(self, tx, office):
        """``(rows, total)`` of everything only a person can settle, oldest first. When there is too much for one list, it
        holds the oldest of every agent, so that nobody's needs hide behind another's."""
        needs = []

        def add(kind, ident, title, since, whose=None, **more):
            needs.append(({"kind": kind, "id": ident, "title": title, "since": since, **more}, whose or more.get("agent")))
        # (what went wrong in a group chat stands in that chat)
        stopped = tx.rows("delivery", "WHERE state IN ('uncertain', 'failed') AND reason <> 'group' ORDER BY updated, rowid")
        told = {row["job"] for row in stopped}        # (why such a job is quiet is already in the list)
        for row in tx.rows("approval", "WHERE state = 'open' ORDER BY created, rowid"):
            add("approval", row["id"], row["title"], row["created"], job=row["job"], thread=row["thread"], branch=row["branch"],
                approval=row["kind"], detail=row["detail"], agent=row["asked_by"] if row["asked_by_kind"] == AGENT else None)
        for job in tx.rows("job", f"WHERE state IN {_OPEN} AND (owner IS NULL OR owner_kind = 'agent' OR waiting_kind = 'human') "
                                  "ORDER BY updated"):
            if job["owner"] is None:
                add("assign", job["id"], job["title"], job["updated"], job["from_id"] if job["from_kind"] == AGENT else None,
                    job=job["id"], branch=job["to_branch"])
            elif job["owner_kind"] == AGENT and office.known and job["owner"] not in office.agents:
                add("owner_gone", job["id"], job["title"], job["updated"], job=job["id"], branch=job["to_branch"], agent=job["owner"])
            elif job["waiting_kind"] == HUMAN:
                add("waiting", job["id"], job["title"], job["updated"], job=job["id"], branch=job["to_branch"],
                    agent=job["owner"] if job["owner_kind"] == AGENT else None, detail=job["waiting_note"])
            elif job["id"] in tx.quiet() and job["id"] not in told:
                add("quiet", job["id"], job["title"], tx.quiet()[job["id"]]["since"], job=job["id"], branch=job["to_branch"],
                    agent=job["owner"])
        for row in stopped:
            add("delivery", row["id"], row["error"], row["updated"], job=row["job"], thread=row["thread"], agent=row["agent"],
                branch=office.home.get(row["agent"]), delivery=row["state"])
        for member in tx.rows("member", "WHERE state = 'needs_attention' ORDER BY updated"):
            if member["agent"] in office.agents:
                add("onboarding", member["agent"], office.name(member["agent"]), member["updated"], agent=member["agent"],
                    branch=office.home.get(member["agent"]), detail=str(member["orientation"].get("reason") or ""))
        needs.sort(key=lambda row: row[0]["since"])
        return [row for row, _whose in _fair(needs, NEEDS_MAX, lambda row: row[1])], len(needs)

    def overview(self, actor):
        """The company at a glance: branches with their health, open work, and what needs a person. For an agent: its own
        branch and jobs."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            return self._overview(tx, office, actor)

    def _overview(self, tx, office, actor):
        shown = [office.home.get(actor.id)] if actor.is_agent else list(office.branches)
        branches = []
        for branch in shown:
            if branch is None:
                continue
            members = [self._member(tx, agent) for agent in office.members(branch)]
            branches.append({**self._branch_view(tx, office, branch, actor), "health": self._health(tx, office, branch),
                             "members": len(members), "ready": sum(1 for member in members if model.is_ready(member))})
        seen, _threads, values = self._scope(office, actor)
        jobs = tx.rows("job", f"WHERE {seen} AND job.state IN {_OPEN} ORDER BY job.updated DESC, job.number DESC LIMIT 500", values)
        out = {"company": self._company(tx), "branches": branches, "jobs": [self._job_line(tx, job) for job in jobs],
               "counts": {state: tx.value(f"SELECT COUNT(*) FROM job WHERE {seen} AND job.state = :state", {**values, "state": state})
                          for state in model.JOB_STATES}}
        if actor.is_agent:
            out["me"] = self._member_view(tx, office, actor.id, actor)
        else:
            out["needs"], out["needs_total"] = self._needs(tx, office)
            out["deliveries"] = {state: tx.value("SELECT COUNT(*) FROM delivery WHERE state = ?", (state,))
                                 for state in ("queued", "sending", "uncertain", "failed")}
        return out

    def _company(self, tx):
        return {"name": str(self.call("office_name", default="") or ""), "space": self.store.space,
                "paused": bool(self._settings(tx)["company"]["paused"])}

    def state(self, actor):
        """Everything a page needs when it opens, read in one view: ``seq`` is where its stream goes on."""
        with self._view() as (tx, office):
            self._enter(tx, office, actor)
            model.require_person(actor, "open Teams")
            asked, total = self._open_approvals(tx, NEEDS_MAX)
            return {**self._overview(tx, office, actor), "seq": tx.last_seq(), "settings": self._settings(tx),
                    "roster_known": office.known,
                    "members": [self._member_view(tx, office, agent) for agent in office.agents],
                    "approvals": asked, "approvals_total": total,
                    "huddles": list(self._huddles(tx, office).values())}


_NO_OFFER = {"offer_to": None, "offer_by": None, "offer_note": "", "offer_at": None}
