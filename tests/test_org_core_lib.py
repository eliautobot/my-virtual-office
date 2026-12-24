"""Shared by the organization core's tests (no tests of its own): a company in a scratch folder with a made-up roster.
No provider, no server, no real agent or data folder is touched."""

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

from office_org import Space, model  # noqa: E402
from office_org.model import OrgError  # noqa: E402

START = 1_790_000_000.0


class Clock:
    def __init__(self, now=START):
        self.now = now

    def __call__(self):
        return self.now

    def ms(self):
        return int(self.now * 1000)


class Roster:
    """A made-up office: ``{agent: branch or None}``. Change it and the service sees it at once."""

    def __init__(self, homes=None):
        self.homes = dict(homes or {"ada": "eng", "ben": "eng", "cy": "eng", "dee": "art", "eve": "art", "fox": None})
        self.known = True
        self.interrupted = []

    def call(self, name, *args, default=None):
        if name == "roster_rows":
            return [{"key": key, "name": key.title(), "providerKind": "lab"} for key in self.homes] if self.known else None
        if name == "branches":
            return [{"id": branch, "name": branch.title()} for branch in sorted({b for b in self.homes.values() if b})]
        if name == "branch_of":
            return self.homes.get(args[0])
        if name == "interrupt":
            self.interrupted.append(args[0])
            return True
        return default


class Company:
    """A ready real company: every agent invited and through its orientation, except those named in ``strangers``."""

    def __init__(self, folder, roster=None, strangers=(), clock=None):
        self.clock = clock or Clock()
        self.roster = roster or Roster()
        self.life = []
        self.frames = []
        self.space = Space("real", folder, self.roster.call, life=self.life.append, clock=self.clock)
        self.space.service._roster_ttl = 0
        publish = self.space.bus.publish

        def keep(frame):
            self.frames.append(frame)
            publish(frame)
        self.space.service._publish_frame = keep
        assert self.space.open(), self.space.store.problem
        self.service, self.store = self.space.service, self.space.store
        self.me = model.person("test")
        for agent in self.roster.homes:
            if agent not in strangers and self.service.onboarding(agent)["state"] != "ready":
                self.hire(agent)

    def hire(self, agent):
        self.service.invite(self.me, [agent])
        self.service.set_onboarding(agent, "orienting")
        self.service.set_onboarding(agent, "ready")
        for row in self.service.pending(agent):
            with self.store.write() as tx:
                tx.update("delivery", row["id"], {"state": "cancelled"})

    def agent(self, key):
        return model.agent_actor(key, "test")

    def job(self, by="ada", **fields):
        actor = self.me if by == "person" else self.agent(by)
        fields.setdefault("title", "Paint the door")
        if "to_agent" not in fields:
            fields.setdefault("to_branch", "art")
        return self.service.request_job(actor, fields)

    def move(self, by, job, to, **options):
        actor = self.me if by == "person" else self.agent(by)
        return self.service.move_job(actor, job["id"], to, options)

    def working(self, owner="dee", by="ada"):
        job = self.job(by, to_agent=owner)
        self.move(owner, job, "accepted")
        return self.move(owner, job, "working")

    def wakes(self, agent=None, state="queued"):
        """``[(agent, reason)]`` of deliveries in a state."""
        with self.store.read() as tx:
            rows = tx.rows("delivery", "WHERE state = ? ORDER BY created, rowid", (state,))
        return [(row["agent"], row["reason"]) for row in rows if agent in (None, row["agent"])]

    def close(self):
        self.store.close()


class CompanyCase(unittest.TestCase):
    strangers = ()

    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mvo-org-core-", dir=os.environ.get("ORG_TEST_DIR"))
        self.addCleanup(temp.cleanup)
        self.folder = temp.name
        self.co = Company(self.folder, strangers=self.strangers)
        self.addCleanup(lambda: self.co.close())
        self.service, self.me = self.co.service, self.co.me

    def refused(self, code, call, *args, **kwargs):
        """The call must be refused with this code, in words somebody can act on."""
        with self.assertRaises(OrgError) as caught:
            call(*args, **kwargs)
        self.assertEqual(caught.exception.code, code, caught.exception.message)
        self.assertGreater(len(caught.exception.message), 10)
        return caught.exception


def together(count, call):
    """Run call(n) in ``count`` threads that start at the same moment; the results or the exceptions."""
    gate, out = threading.Barrier(count), [None] * count

    def run(n):
        gate.wait()
        try:
            out[n] = call(n)
        except Exception as exc:
            out[n] = exc
    threads = [threading.Thread(target=run, args=(n,)) for n in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)
    return out
