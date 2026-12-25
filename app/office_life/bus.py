"""The Office life event bus (design 1.1).

``LifeBus`` is a ``provider_hub.ChatHub`` with its own whitelist (``events.clean``) and one stream
key, so the page stream reuses ``provider_hub.serve_sse`` unchanged (ring of 2000 events / 30 min,
``since`` resume, ``resync``, heartbeat, per-client stream cap).

``publish(ev)``: clean -> enabled -> visible-roster filter -> dedupe (TTL map, bounded) and open
state (needs until close, interns/moods per agent compare, open stand-up and tournament, and of the
organization layer: waiting, blocked and in-review jobs, branch health and huddles; who is on an
answer to whom) -> journal append -> fan-out. ``run`` and ``state`` events are journal only (never
streamed); job events (the organization layer keeps its own record) and ``talk`` are stream only.
"""

import collections
import copy
import threading
import time

import provider_hub

from . import events

LIFE_KEY = ("life", provider_hub.STAR, provider_hub.STAR)
TTL_MAX = 5000
JOBS_MAX = 500          # waiting, blocked and in-review jobs remembered, each
BRANCHES_MAX = 200
HUDDLES_MAX = 100
TALKS_MAX = 200
TALK_MAX_MS = 2 * 3600 * 1000     # no turn of the office is longer: what is older lost its end
_HEALTH_FIELDS = ("level", "open", "waiting", "blocked", "needs", "done")


class LifeBus(provider_hub.ChatHub):
    def __init__(self, journal=None, roster=None, enabled=None, clock=time.time, ttl_max=TTL_MAX, **kwargs):
        super().__init__(clock=clock, **kwargs)
        self.journal = journal
        self._roster = roster            # () -> set of visible office ids, or None when unknown
        self._enabled = enabled          # () -> bool
        self.ttl_max = ttl_max
        self._ttl = collections.OrderedDict()   # dedupe key -> expiry (s)
        self._event_listeners = []
        self._init_open()

    def _init_open(self):
        self._needs = collections.OrderedDict()  # (agent, ref) -> needs.open event
        self._interns = {}
        self._moods = {}
        self._standup = None
        self._tournament = None
        # a job is in one state at a time: it stands in at most one of the first three
        self._waits = collections.OrderedDict()     # job -> work.wait event
        self._blocked = collections.OrderedDict()   # job -> work.blocked event
        self._reviews = collections.OrderedDict()   # job -> work.review event
        self._health = collections.OrderedDict()    # branch -> branch.health event
        self._huddles = collections.OrderedDict()   # job -> huddle.start event
        self._talks = collections.OrderedDict()     # (agent, coworker or group chat) -> its talk event while it is on an answer

    def configure(self, journal=None, roster=None, enabled=None):
        with self._lock:
            if journal is not None:
                self.journal = journal
            if roster is not None:
                self._roster = roster
            if enabled is not None:
                self._enabled = enabled

    # ── filters ──
    @staticmethod
    def clean(event, now_ms=None):
        return events.clean(event, now_ms)

    def enabled(self):
        try:
            return True if self._enabled is None else bool(self._enabled())
        except Exception:
            return True

    def visible(self):
        """The visible roster (set) or None when it cannot be read (then nothing is filtered)."""
        try:
            keys = self._roster() if self._roster is not None else None
        except Exception:
            keys = None
        return set(keys) if keys is not None else None

    def _roster_filter(self, ev, visible):
        if visible is None:
            return ev
        kind = ev["type"]
        if kind == "talk" and ev["phase"] == "end":
            return ev                    # (over is over, also for an agent that left meanwhile)
        if ev.get("agent") and ev["agent"] not in visible:
            return None
        if kind == "handoff" and ev.get("to") not in visible:
            return None
        if kind == "talk":
            if ev.get("to") and ev["to"] not in visible:
                return None
            if "agents" in ev:
                ev["agents"] = [key for key in ev["agents"] if key in visible]
                if len(ev["agents"]) < 2:
                    return None
        if kind in events.WORK:
            if ev.get("to") and ev["to"] not in visible:
                if kind in ("work.request", "work.handoff"):
                    return None
                del ev["to"]
            if kind == "work.wait" and ev["onKind"] == "agent" and ev.get("on") not in visible:
                ev.pop("on", None)
            if kind == "huddle.start":
                ev["agents"] = [key for key in ev["agents"] if key in visible]
                if len(ev["agents"]) < 2:
                    return None
        if kind == "project.done" and "agents" in ev:
            ev["agents"] = [key for key in ev["agents"] if key in visible]
        if kind == "standup.start":
            if "lines" in ev:
                ev["lines"] = [row for row in ev["lines"] if row["agent"] in visible]
            if "participants" in ev:
                ev["participants"] = [key for key in ev["participants"] if key in visible]
        return ev

    # ── dedupe + open state (caller holds the lock) ──
    def _seen(self, key, ttl, now):
        expiry = self._ttl.get(key)
        if expiry is not None and expiry > now:
            return True
        self._ttl[key] = now + ttl
        self._ttl.move_to_end(key)
        if len(self._ttl) > self.ttl_max:
            for old in [k for k, exp in self._ttl.items() if exp <= now]:
                del self._ttl[old]
            while len(self._ttl) > self.ttl_max:
                self._ttl.popitem(last=False)
        return False

    @staticmethod
    def _keep(table, key, ev, limit):
        table[key] = dict(ev)
        table.move_to_end(key)
        while len(table) > limit:
            table.popitem(last=False)

    def _job_moves(self, job):
        """The job left waiting, blocked or review; True when it stood in one of them."""
        held = [table.pop(job, None) for table in (self._waits, self._blocked, self._reviews)]
        return any(held)

    def _admit_work(self, ev, now):
        """The organization layer's events. The layer may tell the bus what stands open as often as it
        likes (at start, after a reconnect): only a change is news."""
        kind = ev["type"]
        job = ev.get("job")
        if kind == "branch.health":
            held = self._health.get(ev["branch"])
            if held and all(held.get(name) == ev.get(name) for name in _HEALTH_FIELDS):
                return False
            self._keep(self._health, ev["branch"], ev, BRANCHES_MAX)
            return True
        if kind == "huddle.start":
            held = self._huddles.get(job)
            if held and held["agents"] == ev["agents"]:
                return False
            self._keep(self._huddles, job, ev, HUDDLES_MAX)
            return True
        if kind == "huddle.end":
            return self._huddles.pop(job, None) is not None
        if kind == "work.wait.end":
            return self._job_moves(job)
        table, same = {"work.wait": (self._waits, ("agent", "on", "onKind")),
                       "work.blocked": (self._blocked, ("agent",)),
                       "work.review": (self._reviews, ("agent", "to"))}.get(kind, (None, ()))
        if table is not None:
            held = table.get(job)
            if held and all(held.get(name) == ev.get(name) for name in same):
                return False
            self._job_moves(job)
            self._keep(table, job, ev, JOBS_MAX)
            return True
        key, ttl = events.dedupe_key(ev)
        if self._seen(key, ttl, now):
            return False
        if kind in ("work.request", "work.accept", "work.decline", "work.done"):
            self._job_moves(job)
        if kind in ("work.decline", "work.done"):
            self._huddles.pop(job, None)
        return True

    def _admit(self, ev, now):
        """Apply dedupe and the open state; False when the event repeats what is already known."""
        kind = ev["type"]
        agent = ev.get("agent") or ""
        if kind in events.WORK:
            return self._admit_work(ev, now)
        if kind == "needs.open":
            slot = (agent, events.need_slot(ev))
            if slot in self._needs:
                return False
            self._needs[slot] = dict(ev)
            while len(self._needs) > 500:
                self._needs.popitem(last=False)
            return True
        if kind == "needs.close":
            slot = (agent, events.need_slot(ev))
            if slot not in self._needs and not ev.get("ref"):
                # a close without a ref means this agent's ref-less need (of that kind, oldest first)
                slot = next((key for key, held in self._needs.items() if key[0] == agent and not held.get("ref")
                             and (not ev.get("need") or held.get("need") == ev["need"])), slot)
            if slot not in self._needs:
                return False
            held = self._needs.pop(slot)
            if slot[1]:
                ev["ref"] = slot[1]           # the page and the journal close the same slot
            if held.get("need"):
                ev["need"] = held["need"]
            key, ttl = events.dedupe_key(ev)
            self._ttl[key] = now + ttl
            return True
        if kind == "interns.set":
            count = int(ev.get("count") or 0)
            if self._interns.get(agent, 0) == count:
                return False
            if count:
                self._interns[agent] = count
            else:
                self._interns.pop(agent, None)
            return True
        if kind == "mood":
            mood = ev.get("mood") or "clear"
            if self._moods.get(agent, "clear") == mood:
                return False
            if mood == "clear":
                self._moods.pop(agent, None)
            else:
                self._moods[agent] = mood
            return True
        if kind == "talk" and ev["phase"] != "say":
            slot = (agent, ev.get("chat") or ev.get("to"))
            if ev["phase"] == "end":
                return self._talks.pop(slot, None) is not None
            held = self._talks.get(slot)
            if held and held["phase"] == ev["phase"]:
                return False
            self._keep(self._talks, slot, ev, TALKS_MAX)
            return True
        if kind == "tournament.cheer":
            tour = self._tournament
            return bool(tour and tour["start"].get("id") == ev.get("id"))
        key, ttl = events.dedupe_key(ev, self.journal.day_of if self.journal is not None else None)
        if key and self._seen(key, ttl, now):
            return False
        if kind == "standup.start":
            self._standup = dict(ev) if ev.get("status") != "skipped" else None
        elif kind == "standup.end":
            if self._standup and (not ev.get("id") or ev.get("id") == self._standup.get("id")):
                self._standup = None
        elif kind == "tournament.start":
            self._tournament = {"start": dict(ev), "matches": {}, "cheers": {}}
        elif kind == "tournament.match" and self._tournament and \
                self._tournament["start"].get("id") == ev.get("id"):
            self._tournament["matches"][ev.get("match")] = dict(ev)
        elif kind == "tournament.end":
            if self._tournament and self._tournament["start"].get("id") == ev.get("id"):
                self._tournament = None
        return True

    # ── publishing ──
    def publish(self, event, *_legacy, **_ignored):
        """Admit one OfficeEvent. Returns the stream frame, ``{"event": ev}`` for a journal-only
        event, or None when it was dropped (invalid, disabled, not visible, duplicate)."""
        if isinstance(event, (tuple, list)) and _legacy and isinstance(_legacy[0], dict):
            event = _legacy[0]           # ChatHub-style publish(key, event)
        now = self._clock()
        ev = self.clean(event, int(now * 1000))
        if ev is None:
            return None
        enabled = ev["type"] == "settings" or self.enabled()
        if not enabled and ev["type"] not in events.WORK_STATE and ev["type"] != "talk":
            return None
        ev = self._roster_filter(ev, self.visible())
        if ev is None:
            return None
        if not enabled:
            # Office life is off: nothing is shown, but what stands open is known when it is switched on
            with self._lock:
                self._admit(ev, now)
            return None
        frame = None
        with self._lock:
            if not self._admit(ev, now):
                return None
            if self.journal is not None and ev["type"] != "settings" and ev["type"] not in events.STREAM_ONLY:
                self.journal.append(ev)
            if ev["type"] not in events.JOURNAL_ONLY:
                self._seq += 1
                frame = {"seq": self._seq, "ts": int(now * 1000), "scope": "connection", "session": "",
                         "event": ev}
                ring = self._rings.get(LIFE_KEY)
                if ring is None:
                    ring = self._rings[LIFE_KEY] = collections.deque()
                ring.append(frame)
                self._trim(LIFE_KEY, ring)
                targets = [s for s in self._subs if LIFE_KEY in s.keys]
            else:
                targets = []
            listeners = list(self._listeners) if frame is not None else []
            event_listeners = list(self._event_listeners)
        for sub in targets:
            sub.put(frame)
        for listener in listeners:
            try:
                listener(LIFE_KEY, frame)
            except Exception:
                pass
        for listener in event_listeners:
            try:
                listener(ev)
            except Exception:
                pass
        return frame if frame is not None else {"event": ev}

    def add_event_listener(self, callback):
        """``callback(ev)`` for every admitted event, journal-only ones included (scheduler, tests)."""
        with self._lock:
            self._event_listeners.append(callback)

        def remove():
            with self._lock:
                if callback in self._event_listeners:
                    self._event_listeners.remove(callback)
        return remove

    def count_cheer(self, tournament_id, match, agent):
        """Add one cheer server-side; the new count, or None when that match is not open."""
        with self._lock:
            tour = self._tournament
            if not tour or tour["start"].get("id") != tournament_id:
                return None
            row = tour["matches"].get(match)
            if not row or agent not in (row.get("p1"), row.get("p2")):
                return None
            key = (match, agent)
            tour["cheers"][key] = tour["cheers"].get(key, 0) + 1
            return tour["cheers"][key]

    # ── reading ──
    def open_needs(self, agent=None, provider=None):
        with self._lock:
            return [dict(ev) for (owner, _ref), ev in self._needs.items()
                    if (agent is None or owner == agent) and (provider is None or ev.get("provider") == provider)]

    def open_state(self):
        """What is open right now, for ``/state`` (visible agents only)."""
        visible = self.visible()

        def shown(agent):
            return visible is None or agent in visible

        with self._lock:
            needs = sorted((dict(ev) for (agent, _r), ev in self._needs.items() if shown(agent)),
                           key=lambda ev: ev.get("at") or 0)
            interns = {agent: count for agent, count in self._interns.items() if shown(agent)}
            moods = {agent: mood for agent, mood in self._moods.items() if shown(agent)}
            work = {name: [copy.deepcopy(ev) for ev in table.values() if shown(ev["agent"])]
                    for name, table in (("waits", self._waits), ("blocked", self._blocked), ("reviews", self._reviews))}
            work["health"] = {branch: copy.deepcopy(ev) for branch, ev in self._health.items()}
            work["huddles"] = [copy.deepcopy(ev) for ev in self._huddles.values()
                               if sum(1 for key in ev["agents"] if shown(key)) >= 2]
            since = int(self._clock() * 1000) - TALK_MAX_MS
            work["talks"] = [copy.deepcopy(ev) for ev in self._talks.values() if shown(ev["agent"]) and (ev.get("at") or 0) >= since
                             and (shown(ev["to"]) if ev.get("to") else sum(1 for key in ev["agents"] if shown(key)) >= 2)]
            standup = copy.deepcopy(self._standup)
            tournament = None
            if self._tournament:
                tour = self._tournament
                tournament = {"start": copy.deepcopy(tour["start"]),
                              "matches": [copy.deepcopy(tour["matches"][k]) for k in sorted(tour["matches"])],
                              "cheers": [{"match": m, "agent": a, "count": n}
                                         for (m, a), n in sorted(tour["cheers"].items())]}
        for ev in work["waits"]:
            if ev["onKind"] == "agent" and not shown(ev.get("on")):
                ev.pop("on", None)
        for ev in work["reviews"]:
            if not shown(ev.get("to")):
                ev.pop("to", None)
        for ev in work["huddles"] + work["talks"]:
            if "agents" in ev:
                ev["agents"] = [key for key in ev["agents"] if shown(key)]
        out = {"needs": needs, "interns": interns, "moods": moods}
        out.update({name: value for name, value in work.items() if value})
        if standup:
            out["standup"] = standup
        if tournament:
            out["tournament"] = tournament
        return out

    def reset(self):
        """Forget everything (tests)."""
        super().reset()
        with self._lock:
            self._ttl.clear()
            self._event_listeners.clear()
            self._init_open()


BUS = LifeBus()
