"""Organization layer: a person turns limits off, for one branch or for the whole office. Off means off (the office's limits
stop counting for that branch too), it needs the person's word that they carry the costs, no agent can do it, a pause still
stops everybody, and the other branches lose nothing by it."""

import json
import unittest

from test_org_core_guards import GuardCase as _GuardCase
from test_org_core_lib import model
import test_org_groups as _groups


class NoLimitsCase(_GuardCase):
    def off(self, branch="art", off=True, accepted=True):
        return self.service.turn_limits(self.me, branch, off, accepted)

    def ask(self, count, to="dee", by="ada"):
        """``count`` jobs from one agent to another, each one wake; the turns that start."""
        turns = 0
        for _ in range(count):
            self.co.job(by, to_agent=to)
            self.co.clock.now += 2
            turns += len(self.run_due())
        return turns

    def held(self):
        with self.co.store.read() as tx:
            return {row["held"] for row in tx.rows("delivery", "WHERE state = 'queued'")}


class TurningThemOffTest(NoLimitsCase):
    def test_it_needs_a_person_who_accepts_the_costs(self):
        self.refused("accept_costs", self.off, accepted=False)
        self.refused("accept_costs", self.off, None, True, False)
        self.refused("accept_costs", self.service.turn_limits, self.me, "art", True)
        self.refused("person_only", self.service.turn_limits, self.co.agent("dee"), "art", True, True)
        self.refused("unknown_branch", self.off, "nowhere")
        self.assertEqual(self.service.settings(self.me)["limitsOff"], {"office": None, "branches": {}})

    def test_the_word_and_the_day_are_kept_and_the_numbers_too(self):
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 14}})
        row = self.off()["limitsOff"]["branches"]["art"]
        self.assertEqual(row, {"at": self.co.clock.ms(), "by": self.me.id, "accepted": model.COSTS_ACCEPTED})
        self.co.clock.now += 60
        self.assertEqual(self.off()["limitsOff"]["branches"]["art"], row, "saying it again changes nothing")
        view = self.service.branch(self.me, "art")
        self.assertEqual((view["limits_off"], view["limits"]["wakesPerHour"]), (row, 14))
        events = [frame for frame in self.co.frames if frame.get("type") == "org.branch"]
        self.assertIn("limits_off", json.dumps(events[-1]))
        self.assertEqual(self.off(off=False, accepted=False)["limitsOff"]["branches"], {})
        self.assertEqual(self.ask(9), 7, "the old number counts again (one agent has half of it)")

    def test_an_older_office_reads_the_same_data(self):
        """0.23 knows nothing of it: the branch's row and the office's numbers look as they always did."""
        self.off(), self.off(None)
        with self.co.store.read() as tx:
            self.assertEqual({key for key in json.loads(tx.row("settings", "limitsOff", "key")["value"])}, {"office", "branches"})
            self.assertEqual([json.loads(row["value"]) for row in tx.rows("settings") if row["key"] == "limits"], [])
            self.assertEqual([row["limits"] for row in tx.rows("branch") if "off" in str(row["limits"])], [])


class OffMeansOffTest(NoLimitsCase):
    def test_a_branch_works_past_its_own_and_the_offices_numbers(self):
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 7, "wakesPerDay": 7, "openJobs": 9}, "writesPerHour": 30})
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 6, "openJobs": 9, "turnsPerThread": 9}})
        self.assertEqual(self.ask(4), 3)
        self.assertIn("hour_share", self.held())
        self.off()
        self.assertEqual(self.run_due(), ["dee"], "what a limit held goes at once")
        self.assertEqual(self.ask(25, by="eve"), 25)
        self.assertEqual(self.held(), set())
        self.assertEqual(self.questions(), [])

    def test_the_other_branches_keep_their_limits_and_their_share(self):
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 10, "openJobs": 12}})
        self.off()
        self.assertEqual(self.ask(30, to="dee", by="eve"), 30)
        self.assertEqual(self.ask(4, to="ada", by="ben"), 4, "art's 30 turns and jobs did not use up the office's 10 and 12")
        self.service.set_branch(self.me, "eng", {"limits": {"wakesPerHour": 2}})
        self.assertEqual(self.ask(3, to="ben", by="cy"), 0, "eng's own limit counts as before")

    def test_agents_go_on_without_asking_and_one_that_was_held_goes_on(self):
        self.service.set_branch(self.me, "art", {"limits": {"turnsPerThread": 2, "wakesPerHour": 500, "wakesPerDay": 500}})
        job = self.co.working("dee", "dee")

        def nap():
            self.co.move("dee", job, "waiting", waiting={"kind": "time", "on": self.co.clock.ms() + 1000})
            self.co.clock.now += 5
            return self.run_due()
        self.assertEqual([nap(), nap(), nap()], [["dee"], ["dee"], []])
        self.assertEqual(len(self.questions()), 1)
        self.off()
        self.assertEqual(self.questions(), [], "nobody is asked any more")
        self.assertEqual(self.run_due(), ["dee"])
        self.assertEqual([nap() for _ in range(20)], [["dee"]] * 20)

    def test_a_persons_no_stays_a_no(self):
        self.service.set_branch(self.me, "art", {"limits": {"turnsPerThread": 1}})
        job = self.co.working("dee", "dee")
        for _ in range(2):
            self.co.move("dee", job, "waiting", waiting={"kind": "time", "on": self.co.clock.ms() + 1000})
            self.co.clock.now += 5
            self.run_due()
        self.service.answer_approval(self.me, self.questions()[0]["id"], False)
        self.off()
        self.assertEqual(self.run_due(), [])

    def test_the_whole_office(self):
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 2, "wakesPerDay": 2, "openJobs": 3}, "writesPerHour": 30})
        self.service.set_branch(self.me, "art", {"autonomy": "free"})
        self.off(None)
        self.assertEqual(self.ask(12), 12)
        self.service.set_branch(self.me, "eng", {"limits": {"wakesPerHour": 6}})
        self.assertEqual(self.ask(5, to="ben", by="cy"), 3, "a branch that keeps its limits keeps them")

    def test_an_agent_may_change_as_much_as_it_likes_but_not_in_a_flood(self):
        self.service.set_settings(self.me, {"writesPerHour": 30})
        self.off()
        for _ in range(120):
            self.service.post(self.co.agent("dee"), "company", "x")
            self.co.clock.now += 3
        self.refused("slow_down", lambda: [self.service.post(self.co.agent("dee"), "company", "x") for _ in range(70)])

    def test_a_turn_is_never_cut(self):
        self.off()
        self.co.job("ada", to_agent="dee")
        seconds = self.service.claim(5)[0]["limits"]["maxMinutesPerTurn"] * 60
        self.assertGreater(seconds, 365 * 24 * 3600)
        json.dumps(seconds)

    def test_a_pause_stops_everybody_all_the_same(self):
        self.off(), self.off(None)
        self.service.pause(self.me, True)
        self.co.job("person", to_agent="dee")
        self.assertEqual(self.run_due(), [])
        self.service.pause(self.me, False)
        self.assertEqual(self.run_due(), ["dee"])

    def test_a_deleted_branch_leaves_nothing_for_the_next_one_with_its_id(self):
        self.off()
        homes = dict(self.co.roster.homes)
        self.co.roster.homes.update(dee=None, eve=None)
        self.service.delete_group(self.me, "branch:art")
        self.co.roster.homes.update(homes)
        self.assertIsNone(self.service.branch(self.me, "art")["limits_off"])


class GroupTalkTest(_groups.GroupCase):
    def test_a_group_talks_on_and_one_that_stood_still_goes_on(self):
        thread = self.session("branch:art")
        self.service.set_branch(self.me, "art", {"limits": {"turnsPerThread": 3}})
        self.work(lambda agent, note, number: f"{'@Dee' if agent == 'eve' else '@Eve'} and then? {number}" if number < 12 else "nothing to add")
        self.say(thread, "@Dee go")
        self.settle()
        self.assertTrue(self.service.group_session(self.me, thread)["paused"])
        self.service.turn_limits(self.me, "art", True, True)
        self.settle()
        self.assertFalse(self.service.group_session(self.me, thread)["paused"])
        self.assertGreater(len(self.talk(thread)), 20)


if __name__ == "__main__":
    unittest.main()
