"""Reaching agents: the worker that turns queued wake reasons into turns (contract 8).

Every change of the record queues its own wake reasons in the same transaction (service.py), and ``service.claim`` decides
who may be woken now: pause, readiness, limits, loop guards and fairness are applied there, on the record. This module
does the rest, one thread per turn, at most ``turnsAtOnce`` of them and never two for one agent:

    claim -> write the note -> agent_turn -> read the reply -> post it and carry out its block -> mark

A reply that leaves a job the note was about just where it was is followed by one question in the same turn and chat: where
does it stand? (``_ask_where``). By then the note itself was answered. That is written on the delivery before the question
goes out, so whatever becomes of the question, also when the office dies meanwhile, the delivery is ``delivered``.

What happened to a message is never guessed:
- nothing reached the provider: back in the queue, later each time, and ``failed`` after ``ATTEMPTS_MAX`` tries;
- the provider took it and said how it ended: ``delivered`` or ``failed``. A turn somebody stopped is ``cancelled`` when its
  reason went with it (the job was taken over), and otherwise ``failed``: its job is still there, so a person decides;
- anything else (a lost answer, an exception, the office closing in the middle): ``uncertain``. The office never sends
  that again by itself; a person settles it.

A reply is carried out under request ids made from its turn, so carrying it out twice changes nothing. A block that cannot
be used is answered once (turns.correction). When the second try is no better, or an answer cannot be saved, the
delivery is ``failed`` with the reason, which puts it in front of a person.
"""

import collections
import json
import threading
import time
import traceback

from . import actions, groups, mcp, model, turns
from .actions import Toolbox
from .model import AGENT, HUMAN, OrgError
from .onboarding import Onboarding

TICK_SEC = 5.0                 # how long the worker sleeps with nothing queued (retries and time waits come due)
ERROR_WAIT_SEC = 15.0          # after the record itself could not be used
ATTEMPTS_MAX = 6
RETRY_SEC = (5, 30, 120, 600, 1800)
# Closing has to fit into the 10 seconds docker gives the office, together with the provider layer (up to 5 of its own).
# Turns take minutes, so a longer wait would save hardly any of them.
STOP_WAIT_SEC = 2.0
ASK_MIN_SEC = 60               # with less of its time left a turn gets no question
PARTS_MAX = 10                 # messages one long reply may become
SWEEP_SEC = 600.0              # how often to look for private chats of group chats that were deleted (a failed try: sooner)
SWEEP_AGAIN_SEC = 60.0
GENERAL_CHAT = "Company"       # the agent's chat for everything that is not about one job. The name it is found by, so that
                               # agents keep their chats; what people read is shown_chat()


def shown_chat(name):
    """The title people see of one of these chats."""
    return "Teams" + name[len(GENERAL_CHAT):] if name == GENERAL_CHAT or name.startswith(GENERAL_CHAT + " job #") else name

UNSETTLED = ("requested", "accepted", "working")     # an owner has the next step here
JOB_REASONS = frozenset(("job_requested", "job_handed_over", "review_wanted"))
MESSAGE_REASONS = frozenset(("direct", "mention", "answer"))
OFFICE_CLOSED = "The office closed while the agent was working on this, so nobody saw how it ended."
ASKING = "The agent answered. The office is asking it where its jobs stand."     # (on a delivery that is still 'sending')
ASKED_AND_CLOSED = "The agent answered. The office closed while it was asking where its jobs stand."

Note = collections.namedtuple("Note", "text chat target reply_to seen later stale jobs")
Ending = collections.namedtuple("Ending", "state error")
ANSWERED = Ending("delivered", "")
STOPPED = Ending("stopped", "It was stopped while the agent was working on it.")


# ── what a note is about ──
def in_order(deliveries):
    """A person's reasons first, then the oldest (what came in the same moment stays in the record's order). The reply goes
    to the conversation of the first one."""
    return sorted(deliveries, key=lambda row: (row["cause_kind"] != HUMAN, row["created"]))


class Briefing:
    """Gathers from the record what the note for one turn says (turns.py puts it into words)."""

    def __init__(self, service, onboarding):
        self.service = service
        self.onboarding = onboarding

    def write(self, agent, deliveries):
        """The Note for these deliveries. ``stale``: ids whose reason is gone (the job moved on); ``later``: ids that do not
        fit into this turn. Without any reason left its text is ''."""
        office, me = self.service.office(), model.agent_actor(agent, "note")
        news = self.service.catch_up(me)
        items, stale = self.gather(agent, deliveries)
        chosen, rest = items[:turns.ITEMS_MAX], items[turns.ITEMS_MAX:]
        later = [ident for item in rest for ident in item["ids"]]
        if not chosen:
            return Note("", "", None, None, news["seq"], later, stale, [])
        for item in chosen:
            if item["job"]:
                item["job"] = self._job(me, office, item["job"])
        first = chosen[0]
        text = turns.compose(self.onboarding.place(agent), chosen, self._news(office, agent, news, chosen))
        chat = f"{GENERAL_CHAT} job #{first['job']['number']}" if first["job"] else GENERAL_CHAT
        jobs = list(dict.fromkeys(job["id"] for item in chosen for job in (item["job"], item.get("part_of")) if job))
        return Note(text, chat, first["target"], first["reply_to"], news["seq"], later, stale, jobs)

    def gather(self, agent, deliveries):
        """(items, stale): what still stands of these deliveries, several messages of one person in one item, and the ids of
        those whose reason is gone."""
        office, items, stale = self.service.office(), collections.OrderedDict(), []
        for row in in_order(deliveries):
            with self.service.store.read() as tx:
                item = getattr(self, "_message" if row["message"] and row["reason"] in MESSAGE_REASONS else f"_{row['reason']}")(
                    tx, office, agent, row)
            if item is None:
                stale.append(row["id"])
                continue
            item["ids"] = [row["id"]]
            known = items.get(item["group"])
            if known is None:
                items[item["group"]] = item
            else:
                known["ids"] += item["ids"]
                if item["messages"]:
                    known.update(text=f"{known['text']}\n\n{item['text']}", messages=known["messages"] + item["messages"],
                                 reply_to=item["reply_to"])
        return list(items.values()), stale

    # ── one reason each: an item, or None when the record has moved on ──
    def _item(self, tx, office, row, who, job=None, text="", thread=None, messages=(), reply_to=None, group=None, **more):
        thread = thread or row["thread"]
        found = tx.row("thread", thread) if thread else None
        return {"reason": row["reason"], "who": who, "text": text, "job": job, "messages": list(messages), "reply_to": reply_to,
                "thread": {"id": thread, "label": self._label(tx, office, found, row["agent"])} if found else
                {"id": "", "label": "the people who run this office"},
                "target": thread if found else HUMAN, "group": group or (row["reason"], job["id"] if job else row["id"]), **more}

    @staticmethod
    def _person(tx, office, kind, ident):
        if kind != AGENT:
            return {"kind": kind, "name": ""}
        member, home = tx.row("member", ident, "agent") or {}, office.home.get(ident)
        return {"kind": AGENT, "name": office.name(ident), "role": member.get("role") or (office.agents.get(ident) or {}).get("role"),
                "branch": (office.branches.get(home) or {}).get("name") or home}

    @staticmethod
    def _label(tx, office, thread, agent):
        if thread["kind"] == "job":
            return f"the conversation of job #{tx.value('SELECT number FROM job WHERE id = ?', (thread['job'],))}"
        if thread["kind"] == "branch":
            return f"the {(office.branches.get(thread['branch']) or {}).get('name') or thread['branch']} conversation"
        if thread["kind"] == "company":
            return "the conversation with everyone"
        other = next((side for side in (thread["a"], thread["b"]) if side != f"{AGENT}:{agent}"), "")
        kind, _, ident = other.partition(":")
        return f"your conversation with {office.name(ident) if kind == AGENT else 'the people who run this office'}"

    def _message(self, tx, office, agent, row):
        message = tx.row("message", row["message"])
        if message is None:
            return None
        about = message["job"] or row["job"]
        job = tx.row("job", about) if about else None
        if job and not self.service.sees_job(tx, office, model.agent_actor(agent, "note"), job):
            job = about = None         # (somebody wrote to it about a job it cannot see: the words arrive, the job stays hidden)
        if job and row["reason"] != "answer" and (job["owner_kind"], job["owner"]) == (AGENT, agent):
            ended = self._last_change(tx, job, "wait_ended")
            if ended and ended["at"] == message["at"]:     # (saved in one change: these words are what the job waited for)
                row = {**row, "reason": "answer"}
        # (answering an answer does not tie the two together again: that is how a conversation gets to end)
        return self._item(tx, office, row, self._person(tx, office, message["author_kind"], message["author"]), job, message["text"],
                          message["thread"], [message["id"]], None if row["reason"] == "answer" else message["id"],
                          group=("message", message["thread"], message["author_kind"], message["author"], about, row["reason"] == "answer"))

    @staticmethod
    def _checked(tx, job):
        """Whether finished work on the job is looked over by somebody else: the rule it brought along, or its branch's."""
        policy = tx.row("branch", job["to_branch"]) if job["to_branch"] else None
        return model.strictest(job["review"], policy["review"] if policy else "none") != "none"

    @staticmethod
    def _has(job, agent, states):
        return bool(job) and (job["owner_kind"], job["owner"]) == (AGENT, agent) and job["state"] in states

    def _owned(self, tx, agent, row, states):
        job = tx.row("job", row["job"])
        return job if self._has(job, agent, states) else None

    def _answer(self, tx, office, agent, row):
        """An answer without words of its own: how a job it asked for ended, or an offer that was turned down."""
        job = tx.row("job", row["job"])
        if job and (job["from_kind"], job["from_id"]) == (AGENT, agent) and job["state"] in model.FINAL_STATES + ("failed",):
            whole = tx.row("job", job["parent"]) if job["parent"] else None
            return self._item(tx, office, row, self._person(tx, office, row["cause_kind"], row["cause"]), job,
                              job["result"] if job["state"] == "done" else job["reason"], about="ended",
                              part_of={**whole, "checked": self._checked(tx, whole)} if self._has(whole, agent, UNSETTLED) else None)
        if job and (job["owner_kind"], job["owner"]) == (AGENT, agent) and job["state"] in model.OPEN_STATES and not job["offer_to"]:
            said = self._last_change(tx, job, "declined_handoff")
            return self._item(tx, office, row, self._person(tx, office, row["cause_kind"], row["cause"]), job,
                              said["data"].get("note", "") if said else "", about="offer_declined")
        return None

    @staticmethod
    def _last_change(tx, job, *changes):
        marks = ", ".join("?" * len(changes))
        found = tx.rows("event", "WHERE job = ? AND type = 'org.job' AND json_extract(data, '$.change') IN "
                                 f"({marks}) ORDER BY seq DESC LIMIT 1", (job["id"], *changes))
        return found[0] if found else None

    def _direct(self, tx, office, agent, row):
        return None                    # (its message is gone)

    _mention = _direct

    def _job_requested(self, tx, office, agent, row):
        job = self._owned(tx, agent, row, ("requested", "accepted"))
        return job and self._item(tx, office, row, self._person(tx, office, job["from_kind"], job["from_id"]), job)

    def _job_handed_over(self, tx, office, agent, row):
        job = tx.row("job", row["job"])
        if job and job["offer_to"] == agent:
            who = self._person(tx, office, AGENT if job["offer_by"] in office.agents else HUMAN, job["offer_by"])
            return self._item(tx, office, row, who, job, job["offer_note"], offer=True)
        job = self._owned(tx, agent, row, model.OPEN_STATES + ("failed",))
        if not job:
            return None
        event = self._last_change(tx, job, "taken_over", "accepted_handoff")
        data = event["data"] if event else {}
        before = self._person(tx, office, data["old_owner_kind"], data["old_owner"]) if data.get("old_owner_kind") == AGENT else None
        return self._item(tx, office, row, self._person(tx, office, row["cause_kind"], row["cause"]), job, data.get("note", ""), before=before)

    def _review_wanted(self, tx, office, agent, row):
        job = tx.row("job", row["job"])
        if not job or job["state"] != "review" or (job["reviewer_kind"], job["reviewer"]) != (AGENT, agent):
            return None
        return self._item(tx, office, row, self._person(tx, office, job["owner_kind"], job["owner"]), job)

    def _waiting_ended(self, tx, office, agent, row):
        job = self._owned(tx, agent, row, model.OPEN_STATES)
        if not job:
            return None
        event = self._last_change(tx, job, "moved", "wait_ended")
        return self._item(tx, office, row, self._person(tx, office, row["cause_kind"], row["cause"]), job, job["reason"],
                          before_state=event["data"].get("from") if event else "")

    def _approval_answered(self, tx, office, agent, row):
        ident = row["dedupe"].partition("approval:")[2]
        found = tx.rows("approval", "WHERE id = ? AND answered IS NOT NULL", (ident,)) if ident else tx.rows(
            "approval", "WHERE job = ? AND kind = 'question' AND state IN ('approved', 'declined') ORDER BY answered DESC LIMIT 1",
            (row["job"],))
        if not found:
            return None
        asked, job = found[0], tx.row("job", row["job"]) if row["job"] else None
        return self._item(tx, office, row, self._person(tx, office, HUMAN, asked["answered_by"]), job, asked["answer"],
                          group=("approval", asked["id"]), question="\n\n".join(part for part in (asked["title"], asked["detail"]) if part),
                          approved=asked["state"] == "approved")

    def _nudge(self, tx, office, agent, row):
        job = tx.row("job", row["job"]) if row["job"] else None
        if job and not self._owned(tx, agent, row, model.OPEN_STATES + ("failed",)):
            return None
        message = tx.row("message", row["message"]) if row["message"] else None
        return self._item(tx, office, row, self._person(tx, office, row["cause_kind"], row["cause"]), job, message["text"] if message else "",
                          messages=[message["id"]] if message else ())

    # ── after the answer ──
    def left_open(self, agent, jobs, since):
        """Those of ``jobs`` the agent still has to take or finish and did nothing about since event ``since``, whichever way it
        acts: every way ends in the same events. The words of a reply are none (they say nothing the record could show).
        A job that is offered to somebody, or has a question to a person open, has its next step elsewhere."""
        marks = ", ".join("?" * len(jobs))
        if not jobs:
            return []
        with self.service.store.read() as tx:
            acted = {row["job"] for row in tx.query(
                f"""SELECT DISTINCT event.job FROM event LEFT JOIN message ON message.id = json_extract(event.data, '$.message')
                    WHERE event.seq > ? AND event.actor_kind = 'agent' AND event.actor = ? AND event.job IN ({marks})
                      AND (event.type = 'org.job' OR (event.type = 'org.approval' AND json_extract(event.data, '$.kind') = 'question')
                           OR (event.type = 'org.message' AND json_extract(message.meta, '$.question')))""", (since, agent, *jobs))}
            found = []
            for ident in jobs:
                job = tx.row("job", ident)
                if ident not in acted and self._has(job, agent, UNSETTLED) and not job["offer_to"] \
                        and not tx.value("SELECT 1 FROM approval WHERE job = ? AND state = 'open'", (ident,)):
                    found.append({**job, "checked": self._checked(tx, job)})
            return found

    # ── around it ──
    def _job(self, me, office, job):
        """The job as the note shows it, with what the record says was decided, finished and waited on."""
        brief = self.service.brief(me, job["id"])
        with self.service.store.read() as tx:
            checked = self._checked(tx, job)
        waited = brief["waited_on"]
        on = "" if not waited else office.name(waited["on"]) if waited["kind"] == AGENT else \
            {HUMAN: "a person", "approval": "a person's answer", "time": "a time"}.get(waited["kind"]) or \
            (office.branches.get(waited["on"]) or {}).get("name") or waited["on"]
        def by(kind, ident):
            return f"coworker {turns.inline(office.name(ident))}" if kind == AGENT else "a person"
        said = {"approved": "yes", "declined": "no"}
        return {**job, "checked": checked, "files": brief["files"],
                # (the person's part comes first and is the office's own words; what an agent asked or noted ends the line)
                "answers": [f"A person said {said[row['state']]}{' (' + json.dumps(row['answer'], ensure_ascii=False) + ')' if row['answer'] else ''}"
                            f" to what {by(row['asked_by_kind'], row['asked_by'])} asked: {row['title']}"
                            for row in brief["decisions"] if row["state"] in said],
                "notes": [f"Noted by {by(row['by_kind'], row['by'])}: {row['title']}" for row in brief["decisions"] if row["state"] not in said],
                "finished": [f"#{row['number']} {row['title']}{': ' + row['result'] if row['result'] else ''}" for row in brief["finished"]],
                "waited": [f"{on}{': ' + waited['note'] if waited['note'] else ''}"] if waited else []}

    @staticmethod
    def _news(office, agent, news, items):
        """What happened around the agent that this note does not already say, oldest first."""
        told_jobs = {item["job"]["id"] for item in items if item["job"]}
        told_messages = {ident for item in items for ident in item["messages"]}
        lines = []
        for job in news["jobs"]:
            if job["id"] not in told_jobs and (job["owner_kind"], job["owner"]) != (AGENT, agent):
                owner = f", with coworker {turns.inline(office.name(job['owner']))}" if job["owner_kind"] == AGENT else ""
                lines.append((job["updated"], f"Job #{job['number']} is {job['state']}{owner}: {job['title']}"))
        places = {"branch": " to the team", "company": " to everybody", "job": " about a job", "direct": " to you"}
        for row in news["messages"]:
            if row["id"] not in told_messages:
                # (what somebody is comes before what they are called: a name can be anything)
                who = f"Coworker {turns.inline(office.name(row['author']))}" if row["author_kind"] == AGENT else "A person who runs this office"
                lines.append((row["at"], f"{who} said{places.get(row['kind'], '')}: {row['text']}"))
        lines += [(row["created"], f"Noted for the team by "
                   f"{'coworker ' + turns.inline(office.name(row['by'])) if row['by_kind'] == AGENT else 'a person'} ({row['kind']}): {row['text']}")
                  for row in news["memory"]]
        return [line for _at, line in sorted(lines, key=lambda line: line[0])]


# ── turns ──
class _Over(Exception):
    """The provider answered a turn that was already written down as uncertain: its answer is not used any more."""


class Turn:
    """One turn under way. ``settle`` is true for exactly one caller: the one who writes down how it ended."""

    def __init__(self, entry):
        self.agent = entry["agent"]
        self.batch = entry["batch"]
        self.ids = [row["id"] for row in entry["deliveries"]]
        self.attempts = max(row["attempts"] for row in entry["deliveries"])
        self.run = ""                  # the provider's run, as soon as it has one
        self.sent = False              # the note went out and it is not certain that it did not arrive
        self.answered = False          # the provider said how the run ended
        self.corrected = False         # the one second try is used up
        self.asking = False            # the note was answered; only the question about its jobs is open
        self.talks = []                # whom it answers with this turn, for the office's picture (service.talks)
        self.phase = ""                # think or write, as last told
        self._lock = threading.Lock()
        self._settled = False

    def settle(self):
        with self._lock:
            first, self._settled = not self._settled, True
            return first

    @property
    def settled(self):
        with self._lock:
            return self._settled


def provider_phase(event):
    """write: the words of its answer are coming; think: it does something else for it; None: the event says neither."""
    kind = event.get("type") if isinstance(event, dict) else None
    return "write" if kind == "run.delta" else "think" if kind in ("tool.start", "thinking") else None


def split(text, limit=model.LIMITS_TEXT["message"], most=PARTS_MAX):
    """A long reply as messages the record takes, cut between paragraphs or lines where it can be."""
    parts, rest = [], text.strip()
    while len(rest) > limit and len(parts) < most - 1:
        cut = max(rest.rfind("\n\n", 0, limit), 0) or max(rest.rfind("\n", 0, limit), 0) or max(rest.rfind(" ", 0, limit), 0) or limit
        parts.append(rest[:cut].rstrip())
        rest = rest[cut:].lstrip()
    if len(rest) > limit:
        ending = f"\n(The last {len(rest)} characters did not fit here; all of it is in the agent's own chat.)"
        rest = rest[:limit - len(ending)].rstrip() + ending
    return parts + ([rest] if rest else [])


class Worker:
    """See the module text. ``turn(agent, text, timeout, label, on_event)`` is the injected agent_turn; in a group chat it also gets
    ``slot`` (the name of the private chat behind it) and ``first`` (the text when that chat is new). ``find_run(run)`` is optional:
    what became of a run of an earlier process, told like agent_turn tells it, or None when nobody knows.

    Stopping a turn is the service's doing (pause, takeover): it interrupts the run, and agent_turn then answers with the
    code 'stopped'."""

    def __init__(self, service, turn=None, find_run=None):
        self.service = service
        self.store = service.store
        self.onboarding = Onboarding(service)
        self.toolbox = Toolbox(service, self.onboarding)
        self.briefing = Briefing(service, self.onboarding)
        self._turn = turn
        self._find_run = find_run
        self._lock = threading.Lock()
        self._active = {}              # batch -> Turn
        self._stop = threading.Event()
        self._thread = None
        self._sweeper, self._sweep_at = None, 0.0
        self._told = ""                # the failure of the record that was logged last (each one once)

    # ── life ──
    def start(self):
        """Settle what an earlier process left behind, then begin. Without agent_turn nothing is claimed: what is queued
        waits, and nothing pretends to have been sent."""
        with self._lock:
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name="org-delivery", daemon=True)
                self._thread.start()

    def stop(self, wait=STOP_WAIT_SEC):
        """No new turns. Those under way get ``wait`` seconds to finish; the rest are written down as uncertain, or as delivered
        when only the question about their jobs was still open."""
        self._stop.set()
        self.store.work.set()
        end = time.monotonic() + wait
        if self._thread is not None:
            self._thread.join(wait)
        while self.turns() and time.monotonic() < end:
            time.sleep(0.02)
        for turn in self.turns():
            if turn.settle():
                state, error = ("delivered", ASKED_AND_CLOSED) if turn.asking else ("uncertain", OFFICE_CLOSED)
                try:
                    self.service.mark(turn.ids, state, error=error)
                except OrgError as exc:    # (still 'sending' in the record, which the next start settles the same way)
                    print(f"[organization] a turn of {turn.agent} could not be written down at the end: {exc.message}")

    def turns(self):
        """The turns under way in this process."""
        with self._lock:
            return list(self._active.values())

    # ── the loop ──
    def _run(self):
        recovered = False
        while not self._stop.is_set():
            self.store.work.clear()    # (before looking: what is queued from here on wakes the loop again)
            try:
                if not recovered:
                    self.recover()
                    recovered = True
                self._start_due()
                self._sweep()
                self._told = ""
                self.store.work.wait(TICK_SEC)
            except Exception as exc:   # (the record is busy, full or damaged: say it once, try again in a while)
                text = exc.message if isinstance(exc, OrgError) else traceback.format_exc()
                if text != self._told:
                    self._told = text
                    print(f"[organization] agents cannot be reached right now, trying again: {text}")
                self._stop.wait(ERROR_WAIT_SEC)

    def _setting(self, name):
        with self.store.read() as tx:
            row = tx.row("settings", name, "key")
        default = model.SETTINGS[name]
        value = json.loads(row["value"]) if row else default
        return {**default, **value} if isinstance(default, dict) else value

    def _held(self, agent):
        """Paused since this turn was claimed: a pause counts at once."""
        with self.store.read() as tx:
            member = tx.row("member", agent, "agent")
        return self._setting("company")["paused"] or bool(member and member["paused"])

    def _start_due(self):
        # (no limits for the office: as many as the outbox hands out at once)
        free = (1000 if self._setting("limitsOff")["office"] else self._setting("turnsAtOnce")) - len(self.turns())
        if self._turn is None or free < 1:
            return
        for entry in self.service.claim(free):
            turn = Turn(entry)
            with self._lock:
                self._active[turn.batch] = turn
            try:
                threading.Thread(target=self._one, args=(turn, entry), name=f"org-turn-{turn.batch}", daemon=True).start()
            except RuntimeError as exc:    # (no thread to be had: nothing was sent)
                self._later(turn, f"The office could not start this turn: {exc}")
                self._forget(turn)

    def _sweep(self):
        """Now and then, and when a group chat was deleted: its agents' private chats go too, in a thread of their own (network)."""
        if (self._sweeper is not None and self._sweeper.is_alive()) or not (self.service.sweep.is_set() or time.monotonic() >= self._sweep_at):
            return
        self.service.sweep.clear()
        self._sweep_at = time.monotonic() + SWEEP_SEC

        def sweep():
            try:
                lost = self.service.lost_chats(self.service.call("private_chats", default=None) or [])
                if any([not self.service.call("forget_chats", name, default=False) for name in lost]):
                    self._sweep_at = time.monotonic() + SWEEP_AGAIN_SEC
            except OrgError as exc:
                print(f"[organization] private chats of deleted group chats were not looked for: {exc.message}")
        self._sweeper = threading.Thread(target=sweep, name="org-sweep", daemon=True)
        self._sweeper.start()

    def _forget(self, turn):
        with self._lock:
            self._active.pop(turn.batch, None)
        self.store.work.set()          # (a place is free)

    # ── writing down how it ended ──
    def _mark(self, ids, state, **more):
        """Tried until the record takes it: a turn that is over must not look as if it were still under way. When the
        office closes first, the next start finds it 'sending' and calls it uncertain."""
        told = False
        while ids:
            try:
                self.service.mark(ids, state, **more)
                return
            except OrgError as exc:
                if exc.status < 500:   # (settled some other way meanwhile: that stands)
                    if len(ids) == 1:
                        return
                    for ident in ids:
                        self._mark([ident], state, **more)
                    return
                if not told:
                    print(f"[organization] a delivery could not be marked {state}, trying until it is: {exc.message}")
                told = True
            if self._stop.wait(ERROR_WAIT_SEC):
                return

    def _end(self, turn, state, error="", **more):
        if turn.settle():
            self._mark(turn.ids, state, error=error, **more)

    def _talking(self, turn, phase):
        """The office's picture of who answers whom. What goes wrong here never touches the turn."""
        if turn.talks and phase and phase != turn.phase:
            turn.phase = phase
            try:
                self.service.tell_talks(turn.agent, turn.talks, phase)
            except Exception as exc:
                print(f"[organization] who {turn.agent} talks to could not be shown: {type(exc).__name__}: {exc}")

    def _later(self, turn, error):
        """Nothing reached the agent: again in a while, a few times."""
        if turn.attempts >= ATTEMPTS_MAX:
            self._end(turn, "failed", f"{error} (tried {turn.attempts} times)")
        else:
            wait = RETRY_SEC[min(turn.attempts, len(RETRY_SEC)) - 1]
            self._end(turn, "queued", error, not_before=self.store.now() + wait * 1000)

    # ── one turn ──
    def _one(self, turn, entry):
        try:
            self._deliver(turn, entry)
        except _Over:
            pass                       # (a person settles it; using the answer too could do the work twice)
        except Exception as exc:
            reason = exc.message if isinstance(exc, OrgError) else type(exc).__name__
            print(f"[organization] a turn of {turn.agent} failed in the office:\n{traceback.format_exc()}")
            if turn.answered:
                self._end(turn, "failed", f"The agent answered, but the office could not use its answer: {reason}")
            elif turn.sent:
                self._end(turn, "uncertain", f"The office lost this turn after the note went out: {reason}")
            else:
                self._later(turn, f"The office could not write this note: {reason}")
        finally:
            self._talking(turn, "end")
            self._forget(turn)

    def _deliver(self, turn, entry):
        seconds = entry["limits"]["maxMinutesPerTurn"] * 60
        reasons = {row["reason"] for row in entry["deliveries"]}
        if groups.REASON in reasons:
            self._chat(turn, entry, seconds)
            return
        if "orientation" in reasons:
            # (anything else waits until the agent has found its place)
            self._set_aside(turn, [row["id"] for row in entry["deliveries"] if row["reason"] != "orientation"], "queued")
            self._close(turn, self._orient(turn, self.onboarding.begin(turn.agent), seconds), entry)
            return
        if reasons & JOB_REASONS and self.onboarding.refresher_due(turn.agent):
            self.onboarding.ask_again(turn.agent)
            self._end(turn, "queued")
            return
        note = self.briefing.write(turn.agent, entry["deliveries"])
        self._set_aside(turn, note.stale, "cancelled", error="It was settled before the agent could be told.")
        self._set_aside(turn, note.later, "queued")
        if not turn.ids:
            turn.settle()
            return
        turn.talks = self.service.talks(turn.agent, [row for row in entry["deliveries"] if row["id"] in turn.ids])
        began = time.monotonic()
        ending = self._converse(turn, note.text, seconds, note.chat, "note", target=note.target, reply_to=note.reply_to)
        answered = turn.answered
        if ending is ANSWERED and not turn.corrected:
            ending = Ending("delivered", self._ask_where(turn, note, seconds, began))
        self._close(turn, ending, entry)
        if answered:
            self.service.mark_seen(turn.agent, note.seen)

    def _chat(self, turn, entry, seconds):
        """A turn in a group chat. The agent's private chat for this session keeps what it has read, so it hears only what is
        new; one that starts empty (or was deleted) hears who is here and what was said."""
        thread = entry["deliveries"][0]["thread"]
        brief = self.service.group_brief(turn.agent, thread, entry["deliveries"])
        if brief is None or not (brief["news"] or brief["said"]):
            self._end(turn, "cancelled", "The group chat was deleted.")
            return
        turn.talks = self.service.talks(turn.agent, (), thread)
        # (somebody in a group who was not invited to the company talks there; it cannot give or take work)
        invited = brief["group"]["kind"] == groups.BRANCH or self.onboarding.state(turn.agent) == "ready"
        note = turns.group_note({**brief, "news": brief["news"] or brief["said"][-1:]}, False)
        ending = self._converse(turn, note, seconds, f"Group chat: {turns.inline(brief['group']['name'], 50) or 'Group'}", "group", target=thread,
                                acts=invited, slot=groups.slot(thread), first=turns.group_note(brief, True, invited),
                                files=brief["files"], first_files=brief["all_files"])
        if turn.answered:
            self.service.group_heard(turn.agent, thread, brief["seen"])
        if ending.state == "retry":
            self._later(turn, ending.error)
        else:
            self._end(turn, "cancelled" if ending is STOPPED else ending.state, ending.error)

    def _set_aside(self, turn, ids, state, **more):
        """Deliveries of this turn that its note does not mention."""
        if ids:
            turn.ids = [ident for ident in turn.ids if ident not in ids]
            self._mark(ids, state, **more)

    def _close(self, turn, ending, entry):
        if ending.state == "retry":
            self._later(turn, ending.error)
            return
        if ending is STOPPED:
            _items, gone = self.briefing.gather(turn.agent, [row for row in entry["deliveries"] if row["id"] in turn.ids])
            self._set_aside(turn, gone, "cancelled", error=ending.error)
            ending = Ending("failed", ending.error)
        self._end(turn, ending.state, ending.error)

    def _orient(self, turn, text, seconds):
        """An orientation or refresher: over when the agent has confirmed its place, or a person has to look."""
        ending = self._converse(turn, text, seconds, GENERAL_CHAT, "orientation", orienting=True)
        if ending.state == "queued" or (ending.state == "retry" and turn.attempts < ATTEMPTS_MAX):
            return ending              # (it has not heard anything yet)
        if self.onboarding.state(turn.agent) != "ready":
            self.onboarding.give_up(turn.agent, ending.error or "It answered, but did not confirm its role and lead.")
        return ANSWERED if turn.answered else ending      # (what went wrong stands with the agent, not twice)

    def _converse(self, turn, text, seconds, chat, step, target=None, reply_to=None, orienting=False, acts=True, **private):
        """One note, the reply to it, and one correction when the reply's block could not be used. How it ended. ``acts`` False:
        only the words of the reply count. ``private``: which chat of the agent this is (a group chat's: see Worker)."""
        result = self._send(turn, text, seconds, chat, **private)
        ending = self._ending(turn, result)
        if ending is not ANSWERED:
            return ending
        actor, reply = model.agent_actor(turn.agent, "reply"), actions.parse(result.get("reply"))
        # (in a group chat also what the agent sent with its words, and how it got there)
        made = {"files": result.get("files"), "media": result.get("media"), "missing": result.get("missing"), "work": result.get("work"),
                "late": result.get("late")} if private else None
        said, lost = self._say(turn, actor, reply.message, f"{turn.batch}:{step}", target, reply_to, orienting, made)
        if not acts or result.get("late"):        # (after a person stopped it, its words still count, its orders do not)
            return Ending("failed", lost) if lost else ANSWERED
        applied = self.toolbox.apply(actor, reply.actions, f"{turn.batch}:{step}")
        problem = reply.problem or applied.problem or (self._unconfirmed(turn) if orienting else "")
        if not problem or (orienting and self.onboarding.state(turn.agent) in ("ready", "needs_attention")):
            return Ending("failed", lost) if lost else ANSWERED
        note = turns.correction(self.onboarding.place(turn.agent), problem, applied.done, applied.left, said)
        turn.run, turn.corrected = "", True
        result = self._send(turn, note, seconds, chat, **({**private, "first": note, "files": (), "first_files": ()} if private else {}))
        ending = self._ending(turn, result)
        if ending is not ANSWERED:
            return Ending("failed", f"{problem} The office could not get a corrected answer: {ending.error}")
        turn.answered = True
        reply = actions.parse(result.get("reply"))
        applied = self.toolbox.apply(actor, reply.actions, f"{turn.batch}:{step}:again")
        problem = reply.problem or applied.problem or (self._unconfirmed(turn) if orienting else "")
        if problem:
            return Ending("failed", f"The agent's answer could not be used, also not after one correction. {problem}")
        return Ending("failed", lost) if lost else ANSWERED

    def _ask_where(self, turn, note, seconds, began):
        """Ask once where the jobs stand that the note was about and the agent left as they were. '' or what became of the
        question: the note itself was answered, and nothing that happens here changes that."""
        about = "its jobs stand"
        try:
            jobs = self.briefing.left_open(turn.agent, note.jobs, note.seen)
            left = seconds - (time.monotonic() - began)
            if not jobs or left < min(ASK_MIN_SEC, seconds / 2) or self._stop.is_set() or self._held(turn.agent):
                return ""
            about = f"{turns.job_names(jobs)} {'stands' if len(jobs) == 1 else 'stand'}"
            text = turns.standing(self.onboarding.place(turn.agent), jobs)
            turn.asking = True
            self._talking(turn, "end")     # (from here on it answers the office, not a coworker)
            turn.talks = []
            self.toolbox.patient(self.service.mark, turn.ids, "sending", None, ASKING)
            turn.run = ""
            result = self._send(turn, text, left, note.chat)
            if result.get("waits"):
                return ""              # (paused at the last moment: it was not asked)
            ending = self._ending(turn, result)
            if ending is not ANSWERED:
                return f"The agent answered, but not the question where {about}: {ending.error}"
            actor, reply, request = model.agent_actor(turn.agent, "reply"), actions.parse(result.get("reply")), f"{turn.batch}:standing"
            _said, lost = self._say(turn, actor, reply.message, request, jobs[0]["id"], None, False)
            problem = reply.problem or self.toolbox.apply(actor, reply.actions, request).problem or lost
            return f"The agent was asked where {about}, but its answer could not be used. {problem}" if problem else ""
        except _Over:
            raise
        except Exception as exc:
            print(f"[organization] asking {turn.agent} where {about} failed:\n{traceback.format_exc()}")
            reason = exc.message if isinstance(exc, OrgError) else type(exc).__name__
            return f"The agent answered, but the question where {about} did not work out: {reason}"

    def _unconfirmed(self, turn):
        return "" if self.onboarding.state(turn.agent) == "ready" else "Your place was not confirmed: confirm_orientation was missing."

    def _say(self, turn, actor, text, request, target, reply_to, orienting, made=None):
        """Post the words around the block: (whether they arrived, why they did not)."""
        if orienting:
            self.onboarding.heard(turn.agent, text)
            return False, ""
        made = made or {}
        parts = split(text) or ([""] if made.get("files") or made.get("media") else [])     # (a picture needs no words)
        try:
            for number, part in enumerate(parts, 1):
                # (how it got there stands with the first message of a long answer, what it sent with the last)
                more = {name: made.get(name) for name, here in (("work", number == 1), ("missing", number == 1), ("files", number == len(parts)),
                                                                ("media", number == len(parts)), ("late", True)) if here and made.get(name)}
                self.toolbox.patient(self.service.post, actor, target, part, None, reply_to if number == 1 else None, None,
                                     f"{request}:text:{number}", **({"made": more} if more else {}))
        except OrgError as exc:
            if exc.status >= 500:
                raise
            return False, f"The agent's message could not be posted: {exc.message}"    # (what its block asks for still counts)
        return bool(parts), ""

    def _send(self, turn, text, seconds, chat, **private):
        """agent_turn, with the run id written down the moment there is one."""
        def on_event(event):
            self._talking(turn, provider_phase(event))
            run = event.get("runId") if isinstance(event, dict) else None
            # (a turn that had to begin again in a new chat has another run now)
            if run and (not turn.run or (event.get("type") == "run.accepted" and turn.run != str(run))):
                turn.run = str(run)
                try:
                    self.service.mark(turn.ids, "sending", run_id=turn.run)
                except OrgError as exc:    # (the turn itself goes on; only a restart would have used this)
                    print(f"[organization] the run of {turn.agent} could not be noted: {exc.message}")
        if self._stop.is_set() or self._held(turn.agent):
            return {"ok": False, "sent": False, "waits": True, "error": "Everybody or this agent is paused."}
        turn.sent = True
        self._talking(turn, "think")
        result = self._turn(turn.agent, text, seconds, chat, on_event, **private)
        if turn.settled:
            raise _Over
        if not isinstance(result, dict):
            raise TypeError(f"agent_turn answered {type(result).__name__}")
        on_event({"runId": result.get("runId")})
        return result

    def _ending(self, turn, result):
        """ANSWERED, or how a turn ended that brought no answer."""
        error = str(result.get("error") or "The agent did not finish.")
        if result.get("ok"):
            turn.answered = True
            return ANSWERED
        if result.get("uncertain"):
            return Ending("uncertain", error)
        if result.get("waits"):
            turn.sent = False
            return Ending("queued", error)
        # (an answer that does not say 'sent' counts as sent as soon as there was a run)
        if not result.get("sent", bool(turn.run)):
            turn.sent = False
            return Ending("retry", error)
        turn.answered = True
        if result.get("code") == "stopped":
            return STOPPED
        return Ending("failed", error)

    # ── after a restart ──
    def recover(self):
        """What was under way when the office last stopped: uncertain, unless the provider can say how the run ended.
        An answer found that way is carried out like any other (its request ids are the turn's own). Where only the question
        about the agent's jobs was open, the note had been answered: delivered, and the question is not asked again."""
        with self.store.read() as tx:
            asked = [row["id"] for row in tx.rows("delivery", "WHERE state = 'sending' AND error = ?", (ASKING,))]
        if asked:
            self.service.mark(asked, "delivered", error=ASKED_AND_CLOSED)
        found = {}

        def confirm(row):
            if row["run_id"] and row["batch"] not in found:
                found[row["batch"]] = self._found(row)
            return found.get(row["batch"])
        self.service.recover(confirm if self._find_run is not None else None)
        with self.store.read() as tx:
            lost = [row["agent"] for row in tx.rows("member", "WHERE state = 'orienting' AND NOT EXISTS(SELECT 1 FROM delivery "
                    "WHERE delivery.agent = member.agent AND delivery.reason = 'orientation' AND delivery.state = 'queued')")]
        present = self.service.office().agents
        for agent in lost:
            if agent in present:
                self.onboarding.give_up(agent, "The office restarted before this agent had confirmed its place. Send its orientation again.")

    def _found(self, row):
        """'delivered' or 'failed' when the provider knows how this run ended and its answer is carried out, else None."""
        try:
            result = self._find_run(row["run_id"])
            if not isinstance(result, dict) or result.get("uncertain"):
                return None
            if not result.get("ok"):
                return "failed"
            with self.store.read() as tx:
                rows = tx.rows("delivery", "WHERE batch = ? AND state = 'sending' ORDER BY created, rowid", (row["batch"],))
            if any(one["reason"] == "orientation" for one in rows):
                return None            # (its note has to be answered while the office listens)
            chat = any(one["reason"] == groups.REASON for one in rows)
            reply, actor = actions.parse(result.get("reply")), model.agent_actor(row["agent"], "reply")
            turn, request = Turn({"agent": row["agent"], "batch": row["batch"], "deliveries": rows}), f"{row['batch']}:{'group' if chat else 'note'}"
            first = in_order(rows)[0]
            _said, lost = self._say(turn, actor, reply.message, request, first["thread"] or HUMAN,
                                    first["message"] if first["reason"] in ("direct", "mention") else None, False)
            if chat and self.onboarding.state(row["agent"]) != "ready":
                return "failed" if lost else "delivered"
            applied = self.toolbox.apply(actor, reply.actions, request)
            return "failed" if lost or reply.problem or applied.problem else "delivered"
        except Exception:
            print(f"[organization] what became of a turn of {row['agent']} could not be found out:\n{traceback.format_exc()}")
            return None


# ── the office's one worker ──
_WORKER = None


def start(ctx):
    """Begin reaching agents for the real company of ``ctx`` (office_org.CTX), and open the tools its routes offer them."""
    global _WORKER
    if _WORKER is not None:
        return _WORKER
    _WORKER = worker = Worker(ctx.service, ctx.fn("agent_turn"), ctx.fn("find_run"))
    ctx.actions["agent_tool"] = worker.toolbox.http
    ctx.actions["mcp"] = lambda actor, message, headers: mcp.answer(worker.toolbox, actor, message, headers,
                                                                     str(ctx.call("office_version", default="") or ""))
    worker.start()
    return worker


def stop():
    global _WORKER
    worker, _WORKER = _WORKER, None
    if worker is not None:
        worker.stop()
