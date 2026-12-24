"""Organization layer in Office life (docs/dev/ORGANIZATION-CONTRACT.md 9): the cleaned job events, and what the
bus remembers so a page opened later shows the same waits, blocked and reviewed jobs, branch health and huddles.
No model, no provider and no shared home is touched."""

import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

from office_life import bus as life_bus, events, journal  # noqa: E402


class Clock:
    def __init__(self, start=1_800_000_000.0):
        self.now = start

    def __call__(self):
        return self.now


class CleaningTest(unittest.TestCase):
    def test_no_text_of_a_job_or_a_message_gets_through(self):
        ev = events.make("work.request", "ada", to="bo", job="job_1", number=12, branch="ENG", title="Secret title",
                         goal="Secret goal", text="Secret message", note="Secret note", reason="Secret reason")
        self.assertEqual({k: v for k, v in ev.items() if k != "at"},
                         {"type": "work.request", "agent": "ada", "to": "bo", "job": "job_1", "number": 12, "branch": "ENG"})
        for kind in sorted(events.WORK):
            allowed = set(events.TYPES[kind]) | set(events.COMMON)
            self.assertFalse(allowed & {"title", "goal", "text", "note", "reason", "message", "result"}, kind)

    def test_every_job_event_needs_its_job_and_somebody(self):
        for kind in ("accept", "decline", "question", "wait", "wait.end", "review", "done", "blocked"):
            self.assertIsNotNone(events.make("work." + kind, "ada", job="job_1"), kind)
            self.assertIsNone(events.make("work." + kind, "ada"), kind + " without a job")
            self.assertIsNone(events.make("work." + kind, None, job="job_1"), kind + " without an agent")
        self.assertIsNotNone(events.make("work.request", None, to="bo", job="job_1"), "a person asks")
        self.assertIsNotNone(events.make("work.request", "ada", branch="ENG", job="job_1"), "asked of a branch")
        self.assertIsNone(events.make("work.request", None, job="job_1"))
        self.assertIsNone(events.make("work.handoff", "ada", job="job_1"), "handed to nobody")
        self.assertIsNone(events.make("work.unknown", "ada", job="job_1"))

    def test_nobody_reviews_or_hands_work_to_themselves(self):
        for kind in ("work.request", "work.handoff", "work.review"):
            self.assertIsNone(events.make(kind, "ada", to="ada", job="job_1"), kind)
        self.assertNotIn("to", events.make("work.accept", "ada", to="ada", job="job_1"))

    def test_a_wait_points_only_at_a_coworker_or_a_branch(self):
        self.assertEqual(events.make("work.wait", "ada", on="bo", job="job_1")["onKind"], "agent")
        self.assertEqual(events.make("work.wait", "ada", on="ENG", onKind="branch", job="job_1")["on"], "ENG")
        for kind in ("human", "approval", "time"):
            ev = events.make("work.wait", "ada", on="apr_private", onKind=kind, job="job_1")
            self.assertEqual(ev["onKind"], kind)
            self.assertNotIn("on", ev)
        self.assertNotIn("on", events.make("work.wait", "ada", on="ada", job="job_1"))
        self.assertEqual(events.make("work.wait", "ada", on="bo", onKind="nonsense", job="job_1")["onKind"], "agent")

    def test_health_and_huddles(self):
        ev = events.make("branch.health", branch="ENG", level="STUCK", open=4, waiting=-3, blocked=10 ** 9, done="7", x=1)
        self.assertEqual((ev["level"], ev["open"], ev["waiting"], ev["blocked"], ev["done"]), ("stuck", 4, 0, 9999, 7))
        self.assertNotIn("needs", ev, "a count nobody gave is not made up")
        self.assertIsNone(events.make("branch.health", branch="ENG", level="great"))
        self.assertIsNone(events.make("branch.health", level="calm"))
        self.assertIsNone(events.make("huddle.start", agents=["ada"], job="job_1"), "one person is no huddle")
        self.assertIsNone(events.make("huddle.start", agents=["ada", "ada"], job="job_1"))
        self.assertEqual(len(events.make("huddle.start", agents=[f"a{i}" for i in range(40)], job="j")["agents"]),
                         events.HUDDLE_MAX)

    def test_bad_values_are_dropped_and_long_ones_clipped(self):
        ev = events.make("work.request", "a" * 500, to="b\n\x00o", job="j" * 500, number="many", branch={"id": "x"})
        self.assertEqual((len(ev["agent"]), ev["to"], len(ev["job"])), (events.AGENT_MAX, "b o", events.JOB_MAX))
        self.assertNotIn("number", ev)
        self.assertNotIn("branch", ev)


class BusTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="org-visuals-")
        self.addCleanup(self.tmp.cleanup)
        self.clock = Clock()
        self.on = True
        self.roster = {"ada", "bo", "cy"}
        self.journal = journal.Journal(self.tmp.name, tz_name=lambda: "UTC", clock=self.clock)
        self.bus = life_bus.LifeBus(journal=self.journal, roster=lambda: self.roster, enabled=lambda: self.on,
                                    clock=self.clock)

    def pub(self, kind, agent=None, **data):
        ev = dict(data, type=kind)
        if agent:
            ev["agent"] = agent
        return self.bus.publish(ev)

    def open(self):
        return json.loads(json.dumps(self.bus.open_state()))

    def test_a_wait_stands_until_it_ends(self):
        self.assertIsNotNone(self.pub("work.wait", "ada", on="bo", job="job_1", number=3, branch="ENG"))
        self.assertIsNone(self.pub("work.wait", "ada", on="bo", job="job_1"), "told again: no news")
        self.assertEqual([(w["agent"], w["on"], w["job"], w["number"]) for w in self.open()["waits"]], [("ada", "bo", "job_1", 3)])
        self.assertIsNotNone(self.pub("work.wait", "ada", on="cy", job="job_1"), "now it waits on somebody else")
        self.assertEqual([w["on"] for w in self.open()["waits"]], ["cy"])
        self.assertIsNotNone(self.pub("work.wait.end", "ada", job="job_1"))
        self.assertIsNone(self.pub("work.wait.end", "ada", job="job_1"))
        self.assertNotIn("waits", self.open())

    def test_a_job_stands_in_one_place(self):
        self.pub("work.wait", "ada", on="bo", job="job_1")
        self.pub("work.blocked", "ada", job="job_1")
        state = self.open()
        self.assertNotIn("waits", state)
        self.assertEqual([b["job"] for b in state["blocked"]], ["job_1"])
        self.pub("work.review", "ada", to="bo", job="job_1")
        state = self.open()
        self.assertNotIn("blocked", state)
        self.assertEqual([(r["agent"], r["to"]) for r in state["reviews"]], [("ada", "bo")])
        self.pub("work.done", "ada", job="job_1")
        self.assertNotIn("reviews", self.open())

    def test_ends_for_blocked_and_review_too(self):
        for kind in ("work.blocked", "work.review"):
            self.pub(kind, "ada", job="job_1")
            self.assertIsNotNone(self.pub("work.wait.end", "ada", job="job_1"), kind)
        self.assertEqual(set(self.open()), {"needs", "interns", "moods"})

    def test_health_and_huddles_in_the_snapshot(self):
        self.pub("branch.health", branch="ENG", level="busy", open=4)
        self.assertIsNone(self.pub("branch.health", branch="ENG", level="busy", open=4))
        self.assertIsNotNone(self.pub("branch.health", branch="ENG", level="busy", open=5), "a new count is news")
        self.pub("branch.health", branch="OPS", level="needs")
        self.pub("huddle.start", agents=["ada", "bo"], job="job_1")
        self.assertIsNone(self.pub("huddle.start", agents=["ada", "bo"], job="job_1"))
        state = self.open()
        self.assertEqual({b: (h["level"], h.get("open")) for b, h in state["health"].items()}, {"ENG": ("busy", 5), "OPS": ("needs", None)})
        self.assertEqual([h["agents"] for h in state["huddles"]], [["ada", "bo"]])
        self.assertIsNotNone(self.pub("huddle.end", job="job_1"))
        self.assertIsNone(self.pub("huddle.end", job="job_1"))
        self.pub("huddle.start", agents=["ada", "bo"], job="job_2")
        self.pub("work.done", "ada", job="job_2")
        self.assertNotIn("huddles", self.open(), "a finished job has no huddle")

    def test_hidden_agents_never_show(self):
        self.assertIsNone(self.pub("work.request", "ada", to="ghost", job="job_1"))
        self.assertIsNone(self.pub("work.request", "ghost", to="ada", job="job_1"))
        self.assertIsNone(self.pub("work.handoff", "ada", to="ghost", job="job_1"))
        self.assertNotIn("to", self.pub("work.done", "ada", to="ghost", job="job_1")["event"])
        self.assertNotIn("on", self.pub("work.wait", "ada", on="ghost", job="job_2")["event"])
        self.assertIsNone(self.pub("huddle.start", agents=["ada", "ghost"], job="job_3"))
        self.pub("work.wait", "ada", on="bo", job="job_2")
        self.pub("work.review", "cy", to="bo", job="job_4")
        self.pub("huddle.start", agents=["ada", "bo", "cy"], job="job_5")
        self.roster = {"ada", "cy"}                  # bo is hidden later
        self.assertNotIn("bo", json.dumps(self.bus.open_state()))
        self.assertEqual([h["agents"] for h in self.open()["huddles"]], [["ada", "cy"]])
        self.roster = {"cy"}
        state = self.open()
        self.assertNotIn("waits", state)
        self.assertNotIn("huddles", state)

    def test_one_recorded_event_shows_once(self):
        at = int(self.clock.now * 1000)
        self.assertIsNotNone(self.pub("work.request", "ada", to="bo", job="job_1", at=at))
        self.assertIsNone(self.pub("work.request", "ada", to="bo", job="job_1", at=at))
        self.assertIsNotNone(self.pub("work.request", "ada", to="bo", job="job_1", at=at + 5000), "asked again (reopened)")
        self.assertIsNotNone(self.pub("work.accept", "bo", to="ada", job="job_1", ref="evt:7"))
        self.assertIsNone(self.pub("work.accept", "bo", to="ada", job="job_1", ref="evt:7", at=at + 9000))

    def test_office_life_off_shows_nothing_but_knows_the_state(self):
        self.on, before = False, self.bus.seq
        self.assertIsNone(self.pub("work.wait", "ada", on="bo", job="job_1"))
        self.assertIsNone(self.pub("branch.health", branch="ENG", level="stuck"))
        self.assertIsNone(self.pub("work.request", "ada", to="bo", job="job_2"))
        self.assertEqual(self.bus.seq, before, "nothing was streamed")
        self.on = True
        state = self.open()
        self.assertEqual([w["job"] for w in state["waits"]], ["job_1"])
        self.assertEqual(state["health"]["ENG"]["level"], "stuck")
        self.on = False
        self.pub("work.wait.end", "ada", job="job_1")
        self.on = True
        self.assertNotIn("waits", self.open())

    def test_job_events_are_streamed_and_not_journaled(self):
        frame = self.pub("work.request", "ada", to="bo", job="job_1")
        self.assertEqual(frame["event"]["type"], "work.request")
        self.pub("handoff", "ada", to="bo", via="a2a", ref="x")
        kinds = [row["k"] for row in self.journal.read(self.journal.today())[0]]
        self.assertEqual(kinds, ["handoff"])

    def test_the_state_stays_bounded(self):
        for i in range(life_bus.JOBS_MAX + 50):
            self.pub("work.wait", "ada", on="bo", job=f"job_{i}")
            self.pub("work.blocked", "bo", job=f"stuck_{i}")
        for i in range(life_bus.BRANCHES_MAX + 20):
            self.pub("branch.health", branch=f"B{i}", level="busy")
        for i in range(life_bus.HUDDLES_MAX + 20):
            self.pub("huddle.start", agents=["ada", "bo"], job=f"h_{i}")
        state = self.open()
        self.assertEqual([len(state[k]) for k in ("waits", "blocked", "health", "huddles")],
                         [life_bus.JOBS_MAX, life_bus.JOBS_MAX, life_bus.BRANCHES_MAX, life_bus.HUDDLES_MAX])
        self.assertEqual(state["waits"][-1]["job"], f"job_{life_bus.JOBS_MAX + 49}", "the newest are kept")

    def test_the_snapshot_is_a_copy(self):
        self.pub("huddle.start", agents=["ada", "bo"], job="job_1")
        self.bus.open_state()["huddles"][0]["agents"].append("zed")
        self.assertEqual(self.open()["huddles"][0]["agents"], ["ada", "bo"])

    def test_many_writers_leave_one_true_state(self):
        def work(n):
            for i in range(60):
                self.pub("work.wait", "ada", on="bo", job=f"job_{n}_{i}")
                self.pub("work.wait.end", "ada", job=f"job_{n}_{i}")
            self.pub("work.wait", "ada", on="cy", job=f"last_{n}")
        threads = [threading.Thread(target=work, args=(n,)) for n in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(w["job"] for w in self.open()["waits"]), [f"last_{n}" for n in range(6)])


if __name__ == "__main__":
    unittest.main()
