"""Group chats (contract section 12): several agents and the people of the office in one conversation.

A group is a branch (its people, as the layout has them) or a room: any agents a person put together, invited to the
company or not. A group has sessions. Each is a conversation of its own (a row of "thread") with a private chat per agent
behind it, so that what was said in one never leaks into another, and one can be opened again where it stopped.

What a person writes goes to everybody in the group, who answer one after another in the group's order, each having read
the ones before. A message that names somebody (@Name) goes to them only. What an agent writes reaches the others with their
next turn; whoever it names gets one. Agents who go on among themselves stop after a while until a person writes again.

This is a part of service.Service: every rule about who may do what is decided there and here, in one transaction.
"""

import json
import threading
import time

from . import model
from .model import AGENT, HUMAN, OFFICE, OrgError, clean_text
from .store import Outbox, new_id

BRANCH, ROOM = "branch", "group"        # thread.kind of a group's sessions
KINDS = (BRANCH, ROOM)
REASON = "group"                        # why a member is woken: something was said in its group
MEMBERS_MAX = 20
SESSIONS_MAX = 200
TITLE_MAX = 60
CONTEXT_MAX = 40                        # messages an agent is shown when its private chat is new
STOP_WAIT_SEC = 6.0                     # for a turn that has no run yet when a person stops it
_COLOR = "#6b7a99"
_GONE = "There is no such {0}."


def slot(thread):
    """The name of the private chats behind a session (provider_layer_turns keeps which chat that is for each agent)."""
    return f"group:{thread}"


def _one_chat(office, agent):
    """Its provider keeps one single chat for it, the one a person has with it: what a group says must not get in there."""
    return bool(((office.agents.get(agent) or {}).get("caps") or {}).get("oneChat"))


def title_of(text, files=()):
    """A session's title from the first thing said in it, or the first file sent."""
    text = text if str(text).strip() else (files[0]["name"] if files else "")
    line = " ".join(next((line for line in str(text).split("\n") if line.strip()), "").split())
    return line if len(line) <= TITLE_MAX else line[:TITLE_MAX - 1].rstrip() + "…"


class Groups:
    """Mixed into service.Service."""

    # ── what a group is ──────────────────────────────────────────────────
    def _group(self, tx, office, key):
        """{"key", "kind", "id", "name", "emoji", "color", "lead", "members"}; the members in the order in which they answer."""
        kind, _, ident = str(key or "").partition(":")
        if kind == BRANCH and ident in office.branches:
            shown, lead = office.branches[ident], self._policy(tx, ident)["lead"]
            members = sorted(office.members(ident), key=lambda agent: (agent != lead, office.name(agent).casefold(), agent))
            return {"key": f"{BRANCH}:{ident}", "kind": BRANCH, "id": ident, "name": str(shown.get("name") or ident),
                    "emoji": shown.get("emoji") or "", "color": shown.get("color") or "", "lead": lead if lead in members else None,
                    "members": members}
        row = tx.row("room", ident) if kind == ROOM else None
        if row is None:
            raise OrgError(404, "not_found", _GONE.format("group"))
        return {"key": f"{ROOM}:{ident}", "kind": ROOM, "id": ident, "name": row["name"], "emoji": row["emoji"], "color": row["color"],
                "lead": None, "members": row["members"]}

    def _group_of(self, tx, office, thread):
        """The group a session belongs to. None: it is no group's, or the group is gone."""
        if thread is None or thread["kind"] not in KINDS:
            return None
        try:
            return self._group(tx, office, f"{thread['kind']}:{thread['branch'] if thread['kind'] == BRANCH else thread['room']}")
        except OrgError:
            return None

    def _in_room(self, tx, agent, thread):
        room = tx.row("room", thread["room"]) if thread["kind"] == ROOM else None
        return room is not None and agent in room["members"]

    def _reach(self, tx, office, group, agent):
        """Why a member does not get messages now ('' when it does)."""
        if agent not in office.agents:
            return "gone"
        if _one_chat(office, agent):
            return "one_chat"
        member = self._member(tx, agent)
        if group["kind"] == BRANCH and member["state"] != "ready":
            return member["state"] if member["state"] in ("not_invited", "needs_attention") else "not_ready"
        return "agent_paused" if member["paused"] else ""

    # ── what a page sees ─────────────────────────────────────────────────
    @staticmethod
    def _where(kind, ident):
        return ("kind = 'branch' AND branch = ?" if kind == BRANCH else "kind = 'group' AND room = ?"), (ident,)

    @staticmethod
    def _last(tx, thread):
        """What was said last, and how much there is."""
        rows = tx.rows("message", "WHERE thread = ? AND author_kind <> 'system' ORDER BY seq DESC LIMIT 1", (thread,))
        last = {**{name: rows[0][name] for name in ("id", "author_kind", "author", "at")}, "text": rows[0]["text"][:200],
                "files": len(rows[0]["meta"].get("files") or rows[0]["meta"].get("media") or [])} if rows else None
        return last, tx.value("SELECT COUNT(*) FROM message WHERE thread = ? AND author_kind <> 'system'", (thread,)) if rows else 0

    def _session_view(self, tx, thread, group):
        last, count = self._last(tx, thread["id"])
        return {"id": thread["id"], "group": group["key"], "title": thread["title"], "created": thread["created"], "last": thread["last"],
                "messages": count, "last_message": last, "paused": thread["paused"], "pinned": thread["id"] in self._pins(tx),
                "turns": self._turns_of(tx, thread)}

    @staticmethod
    def _pins(tx):
        """The sessions a person pinned to the top of their group's list."""
        saved = tx.row("settings", "pinned", "key")
        return json.loads(saved["value"]) if saved else []

    def _pin(self, tx, ident, on):
        pins = self._pins(tx)
        if (ident in pins) != on:
            tx.upsert("settings", "pinned", {"value": json.dumps([*pins, ident] if on else [one for one in pins if one != ident])}, "key")

    @staticmethod
    def _turns_of(tx, thread):
        """Who is writing, who comes next and what became of the others, since a person last wrote."""
        since = tx.value("SELECT MAX(at) FROM message WHERE thread = ? AND author_kind = 'human'", (thread["id"],))
        out = []
        for row in tx.rows("delivery", "WHERE thread = ? AND reason = ? AND (state IN ('queued', 'sending', 'failed', 'uncertain') "
                                       "OR (state = 'delivered' AND created >= ?)) ORDER BY created, rowid", (thread["id"], REASON, since)):
            quiet = row["state"] == "delivered" and not tx.value(
                "SELECT 1 FROM message WHERE thread = ? AND author_kind = 'agent' AND author = ? AND at >= ? LIMIT 1",
                (thread["id"], row["agent"], row["sent"] or row["created"]))
            if row["state"] != "delivered" or quiet:
                out.append({**{name: row[name] for name in ("id", "agent", "state", "error", "held", "sent", "not_before", "run_id")},
                            "held_why": model.HELD.get(row["held"], ""), "quiet": quiet})
        return out

    def _group_view(self, tx, office, group):
        where, args = self._where(group["kind"], group["id"])
        rows = tx.rows("thread", f"WHERE {where} ORDER BY last DESC, rowid DESC LIMIT 1", args)
        members = []
        for agent in group["members"]:
            row = office.agents.get(agent) or {}
            members.append({"agent": agent, "name": office.name(agent), "emoji": row.get("emoji") or "", "providerKind": row.get("providerKind") or "",
                            "role": self._member(tx, agent)["role"] or str(row.get("role") or ""), "lead": agent == group["lead"],
                            "why": self._reach(tx, office, group, agent), "can": row.get("caps")})
        return {**group, "members": members, "sessions": tx.value(f"SELECT COUNT(*) FROM thread WHERE {where}", args),
                "session": rows[0]["id"] if rows else None, "last": rows[0]["last"] if rows else 0,
                "last_message": self._last(tx, rows[0]["id"])[0] if rows else None,
                "working": [row["agent"] for row in tx.query("SELECT DISTINCT agent FROM delivery WHERE state = 'sending' AND reason = 'group' "
                                                             f"AND thread IN (SELECT id FROM thread WHERE {where})", args)]}

    def groups(self, actor):
        """Every branch and every room."""
        model.require_person(actor, "see the group chats")
        with self._view() as (tx, office):
            keys = [f"{BRANCH}:{branch}" for branch in office.branches] + [f"{ROOM}:{row['id']}" for row in tx.rows("room", "ORDER BY created, id")]
            return {"groups": [self._group_view(tx, office, self._group(tx, office, key)) for key in keys],
                    "paused": bool(self._settings(tx)["company"]["paused"]),
                    # (who can be in no group chat at all, for the window that makes one)
                    "unable": {agent: "one_chat" for agent in office.agents if _one_chat(office, agent)}}

    def group_sessions(self, actor, key, query=None):
        """A group with its sessions, the one used last first; with a query only those that hold its words."""
        model.require_person(actor, "see the group chats")
        with self._view() as (tx, office):
            group = self._group(tx, office, key)
            where, args = self._where(group["kind"], group["id"])
            for word in clean_text(query, "query", lines=False).casefold().split()[:8] if query else ():
                where += (" AND (INSTR(fold(title), ?) > 0 OR EXISTS(SELECT 1 FROM message WHERE message.thread = thread.id "
                          "AND INSTR(fold(message.text), ?) > 0))")
                args += (word, word)
            rows = tx.rows("thread", f"WHERE {where} ORDER BY last DESC, rowid DESC LIMIT {SESSIONS_MAX}", args)
            if len(rows) == SESSIONS_MAX:           # (a pinned one is in the list however old it is)
                here = {row["id"] for row in rows}
                rows += [row for ident in self._pins(tx) if ident not in here for row in tx.rows("thread", f"WHERE id = ? AND {where}", (ident, *args))]
            return {"group": self._group_view(tx, office, group), "sessions": [self._session_view(tx, row, group) for row in rows]}

    def _session(self, tx, office, ident):
        """(thread, group) of a session a person names."""
        thread = tx.row("thread", str(ident or ""))
        group = self._group_of(tx, office, thread)
        if group is None:
            raise OrgError(404, "not_found", _GONE.format("group chat"))
        return thread, group

    def group_session(self, actor, ident):
        model.require_person(actor, "see the group chats")
        with self._view() as (tx, office):
            return self._session_view(tx, *self._session(tx, office, ident))

    # ── what a person changes ────────────────────────────────────────────
    def _group_event(self, tx, office, actor, change, key):
        try:
            view = self._group_view(tx, office, self._group(tx, office, key))
        except OrgError:
            view = None
        self._event(tx, "org.group", actor, {"change": change, "group": key}, {"group": view})

    def _session_event(self, tx, actor, change, thread, group=None):
        """A session began, was renamed, stopped ... Without its group it is gone."""
        self._event(tx, "org.session", actor, {"change": change, "session": thread["id"], "group": group["key"] if group else None},
                    {"session": self._session_view(tx, thread, group) if group else None}, thread=thread["id"])

    def _group_fields(self, office, fields, old):
        model.check_fields(fields, ("name", "emoji", "color", "members"))
        asked = lambda name: old is None or name in fields
        out = {}
        if asked("name"):
            out["name"] = clean_text(fields.get("name"), "name", limit=60, lines=False, required=True)
        if asked("emoji"):
            out["emoji"] = clean_text(fields.get("emoji"), "emoji", limit=16, lines=False)
        if asked("color"):
            color = str(fields.get("color") or _COLOR).lower()
            if len(color) != 7 or color[0] != "#" or color.strip("#0123456789abcdef"):
                raise OrgError(400, "invalid", "The colour must look like #1f6feb.", field="color")
            out["color"] = color
        if asked("members"):
            members = fields.get("members")
            if not isinstance(members, (list, tuple)) or not members:
                raise OrgError(400, "missing", "Choose at least one agent.", field="members")
            members = list(dict.fromkeys(str(agent) for agent in members))
            if len(members) > MEMBERS_MAX:
                raise OrgError(400, "too_many", f"A group can have at most {MEMBERS_MAX} agents.", field="members")
            for agent in members:
                if _one_chat(office, agent) and not (old and agent in old["members"]):
                    raise OrgError(409, "one_chat", f"{office.name(agent)} keeps one single chat, so it cannot be in a group chat.", field="members")
            # (somebody who is away stays in a group it was in)
            out["members"] = [agent if old and agent in old["members"] else self._agent(office, agent) for agent in members]
        return out

    def save_group(self, actor, fields, ident=None, request_id=None):
        """Make a room, or change one. A branch is changed in the office."""
        model.require_person(actor, "make a group")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "save_group", request_id, ident, fields)
            if done is not None:
                return done
            old = tx.row("room", ident) if ident is not None else None
            if ident is not None and old is None:
                raise OrgError(404, "not_found", _GONE.format("group"))
            values = self._group_fields(office, fields, old)
            if old is None:
                ident = new_id("grp")
                tx.insert("room", {"id": ident, **values, "created": tx.now, "updated": tx.now})
            else:
                tx.update("room", ident, {**values, "updated": tx.now})
                for agent in old["members"]:
                    if agent not in values.get("members", old["members"]):
                        self._cancel_deliveries(tx, office, "agent = ? AND reason = 'group' AND thread IN (SELECT id FROM thread WHERE room = ?)",
                                                (agent, ident), "It is no longer in this group.")
            key = f"{ROOM}:{ident}"
            self._group_event(tx, office, actor, "changed" if old else "created", key)
            return self._finish(tx, actor, self._group_view(tx, office, self._group(tx, office, key)))

    def delete_group(self, actor, key):
        """A room with all its sessions, or what is left of a branch that no longer exists. A branch itself is deleted in the office."""
        model.require_person(actor, "delete a group")
        kind, _, ident = str(key or "").partition(":")
        with self._change() as (tx, office):
            if kind == BRANCH and ident in office.branches:
                raise OrgError(409, "is_branch", "This group is a team. Delete the team in the Teams settings.")
            if kind not in KINDS or (kind == ROOM and tx.row("room", ident) is None):
                raise OrgError(404, "not_found", _GONE.format("group"))
            where, args = self._where(kind, ident)
            rows = tx.rows("thread", f"WHERE {where}", args)
            running = [run for thread in rows for run in self._remove_session(tx, office, actor, thread)]
            if kind == ROOM:
                tx.run("DELETE FROM room WHERE id = ?", (ident,))
            else:
                # (its id may be given to another branch one day, which starts with limits)
                settings = self._settings(tx)
                if model.no_limits(settings, ident):
                    kept = {key: row for key, row in settings["limitsOff"]["branches"].items() if key != ident}
                    self._save_settings(tx, actor, settings, {**settings, "limitsOff": {**settings["limitsOff"], "branches": kept}})
            self._group_event(tx, office, actor, "deleted", key)
        self._after_removal(running)
        return {"deleted": key, "sessions": len(rows)}

    def new_session(self, actor, key, request_id=None):
        """An empty session; one that nobody wrote in yet is used again."""
        model.require_person(actor, "start a group chat")
        with self._change() as (tx, office):
            done = self._begin(tx, office, actor, "new_session", request_id, key)
            if done is not None:
                return done
            group = self._group(tx, office, key)
            where, args = self._where(group["kind"], group["id"])
            rows = tx.rows("thread", f"WHERE {where} AND NOT EXISTS(SELECT 1 FROM message WHERE message.thread = thread.id) LIMIT 1", args)
            if rows:
                thread = {**rows[0], "last": tx.now}
                tx.update("thread", thread["id"], {"last": tx.now})
            else:
                room = group["kind"] == ROOM
                thread = tx.insert("thread", {"id": new_id("thr"), "kind": group["kind"], "branch": None if room else group["id"], "job": None,
                                              "a": None, "b": None, "created": tx.now, "last": tx.now, "paused": False, "counted_from": 0,
                                              "room": group["id"] if room else None, "title": ""})
            self._session_event(tx, actor, "created", thread, group)
            return self._finish(tx, actor, self._session_view(tx, thread, group))

    def rename_session(self, actor, ident, title):
        model.require_person(actor, "rename a group chat")
        title = clean_text(title, "title", limit=TITLE_MAX, lines=False, required=True)
        with self._change() as (tx, office):
            thread, group = self._session(tx, office, ident)
            tx.update("thread", thread["id"], {"title": title})
            thread["title"] = title
            self._session_event(tx, actor, "renamed", thread, group)
            return self._session_view(tx, thread, group)

    def pin_session(self, actor, ident, pinned):
        model.require_person(actor, "pin a group chat")
        model.clean_bool(pinned, "pinned")
        with self._change() as (tx, office):
            thread, group = self._session(tx, office, ident)
            self._pin(tx, thread["id"], pinned)
            self._session_event(tx, actor, "pinned" if pinned else "unpinned", thread, group)
            return self._session_view(tx, thread, group)

    def delete_session(self, actor, ident):
        """The conversation is gone for everybody, also from the agents' private chats behind it. What they did stays."""
        model.require_person(actor, "delete a group chat")
        with self._change() as (tx, office):
            thread, group = self._session(tx, office, ident)
            running = self._remove_session(tx, office, actor, thread)
            self._group_event(tx, office, actor, "changed", group["key"])
        self._after_removal(running)
        return {"deleted": thread["id"], "group": group["key"]}

    def _remove_session(self, tx, office, actor, thread):
        """Everything of a session but its bare events. The delivery ids of turns under way, to be stopped after the commit."""
        ident = thread["id"]
        self._pin(tx, ident, False)
        self._withdraw(tx, actor, "thread = ?", (ident,))
        self._cancel_deliveries(tx, office, "thread = ?", (ident,), "The group chat was deleted.")
        for row in tx.rows("delivery", "WHERE thread = ? AND state IN ('failed', 'uncertain')", (ident,)):
            Outbox.move(tx, row["id"], "cancelled")
        # (the answers kept for a repeated request hold its words)
        tx.run("DELETE FROM request WHERE INSTR(result, ?) > 0", (ident,))
        tx.run("DELETE FROM heard WHERE thread = ?", (ident,))
        tx.run("DELETE FROM message WHERE thread = ?", (ident,))
        tx.run("DELETE FROM thread WHERE id = ?", (ident,))
        self._session_event(tx, actor, "deleted", thread)
        return [row["id"] for row in tx.rows("delivery", "WHERE thread = ? AND state = 'sending'", (ident,))]

    def _after_removal(self, running):
        self._stop_turns(running)
        self.sweep.set()                   # (the worker removes the private chats: delivery.py)
        self.store.work.set()

    def stop_session(self, actor, ident):
        """Nobody else answers now, and whoever is writing is asked to stop."""
        model.require_person(actor, "stop a group chat")
        with self._change() as (tx, office):
            thread, group = self._session(tx, office, ident)
            self._cancel_deliveries(tx, office, "thread = ? AND reason = 'group'", (thread["id"],), "A person stopped it.")
            running = [row["id"] for row in tx.rows("delivery", "WHERE thread = ? AND state = 'sending' AND reason = 'group'", (thread["id"],))]
            self._session_event(tx, actor, "stopped", thread, group)
            view = self._session_view(tx, thread, group)
        self._stop_turns(running)
        return view

    def _stop_turns(self, ids):
        """Interrupt these turns. One that has only just begun has no run yet: it gets a few seconds to have one."""
        if not ids:
            return

        def stop():
            left, end = set(ids), time.monotonic() + STOP_WAIT_SEC
            while left and time.monotonic() < end:
                try:
                    with self.store.read() as tx:
                        rows = [tx.row("delivery", ident) for ident in left]
                except OrgError:
                    return
                for row in rows:
                    if row["state"] != "sending" or (row["run_id"] and self.call("interrupt", row["run_id"], default=False)):
                        left.discard(row["id"])
                if left:
                    time.sleep(0.2)
        threading.Thread(target=stop, name="org-group-stop", daemon=True).start()

    def go_on(self, actor, ident):
        """A person lets agents who reached their limit talk on."""
        model.require_person(actor, "let the agents go on")
        with self._change() as (tx, office):
            thread, group = self._session(tx, office, ident)
            patch = {"paused": False, "counted_from": tx.now}
            tx.update("thread", thread["id"], patch)
            tx.queued = True
            thread.update(patch)
            self._session_event(tx, actor, "goes_on", thread, group)
            return self._session_view(tx, thread, group)

    def _groups_go_on(self, tx, office, actor, branch):
        """The sessions of a branch's group that stand at a limit go on."""
        group = self._group(tx, office, f"{BRANCH}:{branch}")
        where, args = self._where(BRANCH, branch)
        for thread in tx.rows("thread", f"WHERE {where} AND paused = 1", args):
            patch = {"paused": False, "counted_from": tx.now}
            tx.update("thread", thread["id"], patch)
            thread.update(patch)
            self._session_event(tx, actor, "goes_on", thread, group)

    # ── who hears a message ──────────────────────────────────────────────
    @staticmethod
    def _names(office, members):
        """Whom @Name can mean in a group: its members first, so that a name somebody elsewhere has too means the one here."""
        names = {agent: office.name(agent) for agent in members}
        taken = {name.casefold() for name in names.values()}
        names.update({agent: office.name(agent) for agent in office.agents if agent not in names and office.name(agent).casefold() not in taken})
        return names

    @staticmethod
    def _group_listeners(group, actor, original, named):
        """Whom a message in a group wakes, in the order in which they answer."""
        if original is not None and original["author_kind"] == AGENT and not named:
            named = [original["author"]]
        if named or actor.is_agent:
            here = [agent for agent in group["members"] if agent in named]
            return here + [agent for agent in named if agent not in here]       # (somebody who is not here is told as such)
        return list(group["members"])

    def _wake_member(self, tx, office, group, agent, cause, thread, message):
        """Queue a member's turn; '' or why not. Whoever has one coming already reads this message then."""
        if cause.is_agent and cause.id == agent:
            return "self"
        if self.store.is_practice:
            return "practice"
        if agent not in group["members"]:
            return "cannot_see"
        if agent not in office.agents:
            return "gone"
        if _one_chat(office, agent):
            return "one_chat"
        if group["kind"] == BRANCH and self._member(tx, agent)["state"] == "not_invited":
            return "not_invited"
        waiting = tx.rows("delivery", "WHERE agent = ? AND thread = ? AND reason = ? AND state = 'queued'", (agent, thread["id"], REASON))
        if waiting:
            if cause.is_person:
                # (it waits for a person now, and one that could not be reached is tried again at once)
                tx.update("delivery", waiting[0]["id"], {"cause_kind": HUMAN, "cause": cause.id, "message": message, "not_before": 0, "held": "",
                                                         "updated": tx.now})
                tx.queued = True
            return ""
        delivery, new = Outbox.enqueue(tx, agent, REASON, thread["id"], None, message, f"message:{message}", 0, cause)
        if new:
            self._delivery_event(tx, office, tx.row("delivery", delivery), OFFICE)
        return ""

    def _new_round(self, tx, office, group, thread, text, files=()):
        """A person wrote: what went wrong before is over, and a session without a title gets one."""
        for row in tx.rows("delivery", "WHERE thread = ? AND reason = ? AND state IN ('failed', 'uncertain')", (thread["id"], REASON)):
            _before, after = Outbox.move(tx, row["id"], "cancelled")
            self._delivery_event(tx, office, after, OFFICE)
        if not thread["title"]:
            thread["title"] = title_of(text, files)
            tx.update("thread", thread["id"], {"title": thread["title"]})
            self._session_event(tx, OFFICE, "renamed", thread, group)

    # ── whose turn it is ─────────────────────────────────────────────────
    def _group_turn(self, tx, office, agent, rows, settings):
        """Start this agent's turn in one of the groups that wait for it, or None. In a session one agent writes at a time."""
        for ident in dict.fromkeys(row["thread"] for row in rows):
            mine = [row for row in rows if row["thread"] == ident]
            thread = tx.row("thread", ident)
            group = self._group_of(tx, office, thread)
            if group is None or agent not in group["members"]:
                for row in mine:
                    self._cancel_delivery(tx, office, row, "It is no longer in this group.")
                continue
            branch = office.home.get(agent)
            limits = model.effective_limits(self._policy(tx, branch) if branch else model.default_branch(None), settings)
            why = self._group_hold(tx, office, agent, group, thread, mine, settings, limits)
            if why:
                if any(row["held"] != why for row in mine):
                    Outbox.hold(tx, mine, why)
                    self._session_event(tx, OFFICE, "held", tx.row("thread", ident), group)
                    tx.queued = True            # (the next one's turn has come)
                continue
            if not self._is_next(tx, ident, mine[0]):
                continue
            batch = Outbox.start(tx, mine)
            started = [tx.row("delivery", row["id"]) for row in mine]
            for row in started:
                self._delivery_event(tx, office, row, OFFICE)
            return {"agent": agent, "batch": batch, "limits": limits, "deliveries": started}
        return None

    def _group_hold(self, tx, office, agent, group, thread, rows, settings, limits):
        why = self._reach(tx, office, group, agent)
        if why or any(row["cause_kind"] == HUMAN for row in rows):
            return why
        if model.no_limits(settings, office.home.get(agent)):
            return ""
        # (agents among themselves: this conversation's own limit, then the office's)
        used = tx.value("SELECT COUNT(DISTINCT batch) FROM delivery WHERE thread = ? AND sent > ? AND cause_kind = 'agent'",
                        (thread["id"], thread["counted_from"]))
        if thread["paused"] or used >= limits["turnsPerThread"]:
            if not thread["paused"]:
                tx.update("thread", thread["id"], {"paused": True})
            return "thread_limit"
        for period, name, span in ((model.HOUR_MS, "wakesPerHour", "hour"), (model.DAY_MS, "wakesPerDay", "day")):
            if self._turns(tx, tx.now - period, without=self._without_limits(office, settings)) >= model.office_limits(settings)[name]:
                return f"{span}_limit"
        return ""

    @staticmethod
    def _is_next(tx, thread, row):
        """Nobody writes in this session, and nobody who could start now comes before."""
        if tx.value("SELECT 1 FROM delivery WHERE thread = ? AND state = 'sending' LIMIT 1", (thread,)):
            return False
        place = tx.value("SELECT rowid FROM delivery WHERE id = ?", (row["id"],))
        return not tx.value(
            "SELECT 1 FROM delivery AS other WHERE other.thread = ? AND other.reason = 'group' AND other.state = 'queued' AND other.held = '' "
            "AND other.not_before <= ? AND other.agent <> ? AND (other.created < ? OR (other.created = ? AND other.rowid < ?)) "
            "AND NOT EXISTS(SELECT 1 FROM delivery AS busy WHERE busy.agent = other.agent AND busy.state = 'sending') LIMIT 1",
            (thread, tx.now, row["agent"], row["created"], row["created"], place))

    # ── what an agent is told (delivery.py) ──────────────────────────────
    def group_brief(self, agent, thread, rows):
        """What the note for one turn needs, or None when the group chat is gone. "news": what the agent has not read; "said":
        the last things said, for a private chat that starts empty; "seen": up to where this goes."""
        with self._view() as (tx, office):
            row = tx.row("thread", thread)
            group = self._group_of(tx, office, row)
            if group is None or agent not in group["members"]:
                return None
            heard = tx.value("SELECT seq FROM heard WHERE thread = ? AND agent = ?", (thread, agent))
            said = tx.rows("message", "WHERE thread = ? ORDER BY seq DESC LIMIT ?", (thread, CONTEXT_MAX))[::-1]
            asked = {one["message"] for one in rows}

            def view(one):
                mine = (one["author_kind"], one["author"]) == (AGENT, agent)
                return {"kind": one["author_kind"], "agent": one["author"], "text": one["text"], "mine": mine,
                        "name": office.name(one["author"]) if one["author_kind"] == AGENT else "", "files": one["meta"].get("files") or [],
                        "voice": bool(one["meta"].get("voice")),
                        "to_you": one["id"] in asked and agent in one["mentions"]}
            people = [{"name": office.name(other), "lead": other == group["lead"], "you": other == agent,
                       "role": self._member(tx, other)["role"] or str((office.agents.get(other) or {}).get("role") or "")}
                      for other in group["members"] if other == agent or not self._reach(tx, office, group, other)]
            people_said = [one for one in said if one["author_kind"] == HUMAN]

            def files(rows):
                """The newest files of these messages, each once."""
                found = {file["id"]: file for one in rows for file in one["meta"].get("files") or []}
                return list(found.values())[-model.FILES_MAX:]
            first = said[0]["seq"] if said else 0
            unread = tx.value("SELECT COUNT(*) FROM message WHERE thread = ? AND seq < ? AND seq > ?", (thread, first, heard))
            return {"office": str(self.call("office_name", default="") or ""), "group": group, "title": row["title"], "people": people,
                    "news": [view(one) for one in said if one["seq"] > heard and (one["author_kind"], one["author"]) != (AGENT, agent)],
                    "said": [view(one) for one in said], "unread": unread, "voice": bool(people_said and people_said[-1]["meta"].get("voice")),
                    "files": files([one for one in said if one["seq"] > heard and (one["author_kind"], one["author"]) != (AGENT, agent)]),
                    "all_files": files(said),
                    "before": tx.value("SELECT COUNT(*) FROM message WHERE thread = ? AND seq < ?", (thread, first)),
                    "seen": said[-1]["seq"] if said else 0}

    def group_heard(self, agent, thread, seq):
        """The agent has read this group chat up to here."""
        with self._change() as (tx, _office):
            if tx.row("thread", thread) is not None and not tx.run(
                    "UPDATE heard SET seq = MAX(seq, ?) WHERE thread = ? AND agent = ?", (seq, thread, agent)):
                tx.insert("heard", {"thread": thread, "agent": agent, "seq": seq})

    def lost_chats(self, names):
        """Of these names of private chats (slot), those whose session is gone."""
        with self.store.read() as tx:
            return [name for name in names if name.startswith("group:")
                    and not tx.value("SELECT 1 FROM thread WHERE id = ?", (name.partition(":")[2],))]
