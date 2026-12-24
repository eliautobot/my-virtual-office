"""How an agent finds its place in the company (contract 8).

    not_invited -> invited -> orienting -> ready | needs_attention

A person invites (``service.invite``); that queues the orientation note, the only thing an agent hears before it is ready.
The note says who it is here and asks it to repeat a code, its role and its lead. The code shows that the answer belongs
to this note, role and lead show that it was understood. One wrong or missing answer is corrected once; after that a person is
told what went wrong and nothing more is sent.

When a person changes an agent's branch, role or lead, the agent confirms its new place the same way before its next
job. What it confirmed last is kept with it (``orientation.confirmed``), so the change is found by comparing, whichever
screen or file it was made in. That short note is a delivery of its own (``ask_again``), so it is retried, limited and settled
like every other one. Nothing here edits a provider's own files.
"""

import hmac
import re
import secrets

from . import model, turns
from .model import OrgError

TRIES_MAX = 2            # wrong answers before a person is asked
ANSWERS_MAX = 6          # after that the code of this note is no longer taken at all
SAID_MAX = 500
_NONE = frozenset(("none", "nobody", "no one", "no", "nothing", "not set", "n a", "no lead", "no role", "none yet", "none has been set yet"))
_SELF = ("me", "myself", "i do", "i am", "i lead")


def _plain(text):
    return " ".join(re.sub(r"[\W_]+", " ", str(text or "")).casefold().split())


def _names(answer, *right):
    """Whether an answer says one of the right words: alone, or as whole words in a sentence."""
    said = f" {_plain(answer)} "
    return any(f" {_plain(words)} " in said for words in right if _plain(words))


class Onboarding:
    def __init__(self, service):
        self.service = service

    # ── who and where ──
    def place(self, agent, row=None):
        """The agent's place as turns.py writes it, from the roster and what a person set."""
        row = row or self.service.onboarding(agent)
        office = self.service.office()
        branch = office.branches.get(row["branch"]) or {}
        return {"office": self.service.call("office_name", default="") or "", "name": office.name(agent), "role": row["role"],
                "branch": branch.get("name") or row["branch"] or "", "duties": row["duties"],
                "lead": office.name(row["lead"]) if row["lead"] else "", "is_lead": bool(row["lead"]) and row["lead"] == agent}

    def _people(self, agent, home):
        """Everybody the agent can work with, its own branch first."""
        seen = self.service.directory(model.agent_actor(agent, "note"))
        names = {branch["id"]: branch["name"] for branch in seen["branches"]}
        people = [{"key": person["agent"], "name": person["name"], "kind": model.AGENT, "role": person["role"], "duties": person["duties"],
                   "branch": names.get(person["branch"], ""), "lead": person["is_lead"], "home": person["branch"] == home}
                  for person in seen["members"] if person["agent"] != agent and person["state"] != "not_invited"]
        return sorted(people, key=lambda person: (not person["home"], not person["lead"], person["branch"], person["name"]))

    # ── notes ──
    def begin(self, agent):
        """The note that asks an agent to confirm its place, which makes it 'orienting': the whole orientation after an
        invitation, only what changed for an agent that had confirmed an earlier place."""
        row = self.service.onboarding(agent)
        known = row["orientation"]
        code = known.get("code") or secrets.token_hex(4)
        self.service.set_onboarding(agent, "orienting", code=code, tries=0, reason=None, said=None)
        if known.get("confirmed"):
            return turns.refresher(self.place(agent, row), self._changes(agent, row), code)
        branch = self.service.branch(model.agent_actor(agent, "note"), row["branch"]) if row["branch"] else {}
        return turns.orientation(self.place(agent, row), self._people(agent, row["branch"]), code, branch.get("purpose") or "")

    def refresher_due(self, agent):
        row = self.service.onboarding(agent)
        return model.needs_refresher(row, row["role"], row["branch"], row["lead"])

    def ask_again(self, agent):
        """Queue the short note about what changed. Until it is confirmed the agent is 'orienting' and its jobs wait."""
        row = self.service.onboarding(agent)
        self.service.enqueue(agent, "orientation", dedupe=f"refresher:{row['updated']}")
        self.service.set_onboarding(agent, "orienting", code=None, reason=None)

    def _changes(self, agent, row):
        """[(what, before, now)] between the place the agent confirmed and the one it has."""
        office, before = self.service.office(), row["orientation"]["confirmed"]

        def shown(what, value):
            if what == "branch":
                return (office.branches.get(value) or {}).get("name") or value or ""
            return ("you" if value == agent else office.name(value)) if what == "lead" and value else value or ""
        return [(what, shown(what, before.get(what)), shown(what, row[what])) for what in ("branch", "role", "lead")
                if (before.get(what) or "") != (row[what] or "")]

    # ── the answer ──
    def confirm(self, actor, code, role, lead):
        """The tool confirm_orientation. 'ready' when it is right; OrgError with what was wrong when it is not."""
        agent = model.check_actor(actor).id
        row, office = self.service.onboarding(agent), self.service.office()
        known, state, tries = row["orientation"], row["state"], int(row["orientation"].get("tries") or 0)
        if state == "ready":
            return {"state": "ready", "message": "Your place was already confirmed."}
        if state == "not_invited" or state == "invited" or not known.get("code"):
            raise OrgError(409, "no_orientation", "There is no orientation note waiting for your answer.")
        if tries >= ANSWERS_MAX:
            raise OrgError(429, "too_many_tries", "There were too many wrong answers. A person has to send the orientation again.")
        wrong = []
        if not hmac.compare_digest(str(code).strip().casefold().encode(), str(known["code"]).casefold().encode()):
            wrong.append("The code is not the one in your note.")
        if not (_names(role, row["role"]) if row["role"] else _plain(role) in _NONE):
            wrong.append(f"Your role here is {turns.inline(row['role'], 160)!r}." if row["role"] else 'No role has been set for you yet; answer "none".')
        if row["lead"] == agent:
            # (it may know itself by another name than the office does: only somebody else's name, or nobody, is wrong)
            others = [name for key in office.agents if key != agent for name in (key, office.name(key))
                      if _plain(name) != _plain(office.name(agent))]
            itself = _names(lead, agent, office.name(agent), *_SELF) or _plain(lead) == "i"
            if not itself and (_plain(lead) in _NONE or not _plain(lead) or _names(lead, *others)):
                wrong.append('You lead your branch yourself; answer "me".')
        elif row["lead"]:
            if not _names(lead, row["lead"], office.name(row["lead"])):
                wrong.append(f"Your branch is led by {turns.inline(office.name(row['lead']))}.")
        elif _plain(lead) not in _NONE:
            wrong.append('Your branch has no lead yet; answer "none".')
        if not wrong:
            self.service.set_onboarding(agent, "ready", code=None, tries=None, reason=None)
            return {"state": "ready", "message": "Thank you, that is right. You are ready for work."}
        problem = " ".join(wrong)
        if tries + 1 >= TRIES_MAX:
            self.service.set_onboarding(agent, "needs_attention", tries=tries + 1, reason=f"It did not confirm its place correctly: {problem}")
        else:
            self.service.set_onboarding(agent, state, tries=tries + 1)
        raise OrgError(409, "wrong_answer", problem)

    # ── how it went ──
    def state(self, agent):
        return self.service.onboarding(agent)["state"]

    def heard(self, agent, text):
        """What the agent said to its note, for the person who invited it."""
        text = turns.clean(text).strip()
        if text:
            self.service.set_onboarding(agent, self.state(agent), said=text[:SAID_MAX])

    def give_up(self, agent, reason):
        """A person has to look: the reason is shown with the agent. Nothing more is sent until it is invited again."""
        row = self.service.onboarding(agent)
        if row["state"] in ("invited", "orienting"):
            self.service.set_onboarding(agent, "needs_attention", reason=reason)
