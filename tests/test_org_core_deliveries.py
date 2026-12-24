"""Organization layer, the delivery table and who may be woken: claims, limits, loop guards, restarts, a person's settling."""

import unittest

from test_org_core_lib import CompanyCase, model, together
from test_org_core_store import check_record


class ClaimTest(CompanyCase):
    def ids(self, turn):
        return [row["id"] for row in turn["deliveries"]]

    def test_enqueue_is_once_per_reason(self):
        first = self.service.enqueue("dee", "nudge", dedupe="x")
        self.assertEqual(self.service.enqueue("dee", "nudge", dedupe="x"), first)
        self.assertNotEqual(self.service.enqueue("eve", "nudge", dedupe="x"), first)
        self.assertNotEqual(self.service.enqueue("dee", "nudge"), first)
        self.refused("invalid", self.service.enqueue, "dee", "boredom")
        self.refused("unknown_agent", self.service.enqueue, "zed", "nudge")
        self.assertEqual([row["id"] for row in self.service.pending("dee")][0], first)
        self.assertTrue(self.co.store.work.is_set())

    def test_several_reasons_are_one_turn_and_one_turn_at_a_time(self):
        for _ in range(3):
            self.service.enqueue("dee", "nudge")
        turns = self.service.claim(5)
        self.assertEqual([(turn["agent"], len(turn["deliveries"])) for turn in turns], [("dee", 3)])
        self.assertEqual({row["state"] for row in turns[0]["deliveries"]}, {"sending"})
        self.assertEqual(turns[0]["limits"]["maxMinutesPerTurn"], 30)
        self.service.enqueue("dee", "nudge")
        self.assertEqual(self.service.claim(5), [])                                   # dee is still busy
        self.service.mark(self.ids(turns[0]), "sending", run_id="r1")
        self.assertEqual({row["run_id"] for row in self.service.pending("dee")}, {"r1", None})
        self.service.mark(self.ids(turns[0]), "delivered")
        self.assertEqual(len(self.service.claim(5)), 1)

    def test_agents_take_turns_fairly(self):
        for agent in ("ada", "ben", "cy"):
            for _ in range(2):
                self.service.enqueue(agent, "nudge")
        order = []
        for _ in range(6):
            self.co.clock.now += 1
            turn = self.service.claim(1)[0]
            order.append(turn["agent"])
            self.service.mark(self.ids(turn), "delivered")
            self.service.enqueue(turn["agent"], "nudge")
        self.assertEqual(sorted(order[:3]), ["ada", "ben", "cy"])
        self.assertEqual(order[:3], order[3:])

    def test_many_workers_never_claim_the_same_thing(self):
        for agent in self.co.roster.homes:
            for _ in range(3):
                self.service.enqueue(agent, "nudge")
        turns = [turn for out in together(8, lambda n: self.service.claim(2)) for turn in out]
        taken = [ident for turn in turns for ident in self.ids(turn)]
        self.assertEqual((len(turns), len(taken), len(set(taken))), (6, 18, 18))

    def test_a_retry_waits_for_its_time(self):
        self.service.enqueue("dee", "nudge")
        turn = self.service.claim(1)[0]
        self.service.mark(self.ids(turn), "queued", error="connection refused", not_before=self.co.clock.ms() + 5000)
        self.assertEqual(self.service.claim(1), [])
        self.co.clock.now += 5
        again = self.service.claim(1)[0]["deliveries"][0]
        self.assertEqual((again["attempts"], again["id"]), (2, self.ids(turn)[0]))

    def test_a_wake_that_is_no_longer_needed_is_dropped(self):
        """Sent back for a retry, or resent by a person, after the job ended or moved on."""
        ended, moved = self.co.job("ada", to_agent="dee"), self.co.job("ada", to_agent="eve")
        turns = self.service.claim(5)
        self.co.move("person", ended, "cancelled")
        self.service.takeover(self.me, moved["id"], "ben")
        for turn in turns:
            self.service.mark(self.ids(turn), "queued", error="connection refused")
        self.assertEqual({turn["agent"] for turn in self.service.claim(5)}, {"ada", "ben"})
        self.assertEqual({row["state"] for row in self.service.deliveries(self.me, agent="dee")["deliveries"]}, {"cancelled"})
        self.assertEqual({row["state"] for row in self.service.deliveries(self.me, agent="eve")["deliveries"]}, {"cancelled"})

    def test_states_stay_honest(self):
        ident = self.service.enqueue("dee", "nudge")
        self.refused("bad_move", self.service.mark, ident, "delivered")                 # never sent
        turn = self.service.claim(1)[0]
        self.service.mark(self.ids(turn), "delivered")
        for state in ("queued", "failed", "uncertain", "cancelled"):
            self.refused("bad_move", self.service.mark, ident, state)
        self.refused("invalid", self.service.mark, ident, "lost")
        self.refused("not_found", self.service.mark, "dlv_x", "delivered")
        other = self.service.enqueue("dee", "nudge")
        self.service.claim(1)
        self.refused("not_found", self.service.mark, [other, "dlv_x"], "delivered")
        self.assertEqual(self.service.pending("dee")[0]["state"], "sending")            # all of them or none

    def test_pause_stops_wakes_at_once_and_loses_nothing(self):
        self.service.enqueue("dee", "nudge")
        self.service.enqueue("ada", "nudge")
        turn = self.service.claim(1)[0]
        self.service.mark(self.ids(turn), "sending", run_id="r1")
        paused = self.service.pause(self.me, True)
        self.assertEqual([row["run_id"] for row in paused["running"]], ["r1"])
        self.assertEqual(self.co.roster.interrupted, [])                                # only when the person wants it
        self.assertEqual(self.service.claim(5), [])
        self.co.job("person", to_agent="eve")
        self.assertTrue(self.service.pause(self.me, True, True)["running"][0]["stopped"])
        self.assertEqual(self.co.roster.interrupted, ["r1"])
        self.service.pause(self.me, False)
        self.assertEqual(len(self.service.claim(5)), 2)
        self.refused("invalid", self.service.pause, self.me, "yes")

    def test_a_paused_agent_keeps_its_mail(self):
        self.service.set_member(self.me, "dee", {"paused": True})
        self.co.job("ada", to_agent="dee")
        self.assertEqual(self.service.claim(5), [])
        self.assertEqual(self.service.deliveries(self.me, state="queued")["deliveries"][0]["held_why"], "The agent is paused.")
        self.service.set_member(self.me, "dee", {"paused": False})
        self.assertEqual([turn["agent"] for turn in self.service.claim(5)], ["dee"])

    def test_only_the_orientation_reaches_a_newcomer(self):
        self.co.roster.homes["new"] = "art"
        self.service.invite(self.me, ["new"])
        self.assertEqual(self.service.post(self.me, "agent:new", "Welcome!")["woke"], ["new"])
        turn = self.service.claim(5)[0]
        self.assertEqual([row["reason"] for row in turn["deliveries"]], ["orientation"])
        self.service.set_onboarding("new", "orienting")
        self.service.mark(self.ids(turn), "delivered")
        self.assertEqual(self.service.claim(5), [])
        self.service.set_onboarding("new", "ready")
        self.assertEqual([row["reason"] for row in self.service.claim(5)[0]["deliveries"]], ["direct"])

    def test_an_agent_that_left_is_not_woken(self):
        self.service.enqueue("dee", "nudge")
        del self.co.roster.homes["dee"]
        self.assertEqual(self.service.claim(5), [])
        self.assertEqual(self.service.deliveries(self.me, state="queued")["deliveries"][0]["held"], "gone")


class LimitTest(CompanyCase):
    def turn(self, agent="dee", reason="nudge", **more):
        self.service.enqueue(agent, reason, **more)
        turns = self.service.claim(1)
        if turns:
            self.service.mark([row["id"] for row in turns[0]["deliveries"]], "delivered")
        return bool(turns)

    def test_wakes_per_hour_and_day(self):
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 4, "wakesPerDay": 6}})
        self.assertEqual([self.turn("dee"), self.turn("dee"), self.turn("dee")], [True, True, False])     # half of them is hers
        self.assertEqual(self.held("dee"), "hour_share")
        self.assertEqual([self.turn("eve"), self.turn("eve"), self.turn("eve")], [True, True, False])     # the branch's, not each agent's
        self.assertEqual(self.held("eve"), "hour_limit")
        self.assertTrue(self.turn("ada"))                                                                 # another branch goes on
        self.co.clock.now += 3601
        self.assertEqual({turn["agent"] for turn in self.service.claim(5)}, {"dee", "eve"})
        self.service.recover(lambda row: "delivered")
        self.co.clock.now += 3601
        self.assertFalse(self.turn("eve"))
        self.assertEqual(self.held("eve"), "day_limit")
        self.co.clock.now += 86400
        self.assertEqual(len(self.service.claim(5)), 1)

    def held(self, agent):
        return self.service.deliveries(self.me, state="queued", agent=agent)["deliveries"][0]["held"]

    def test_a_clock_that_is_set_back_does_not_use_up_the_limits(self):
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 2, "wakesPerDay": 2}})
        self.assertEqual([self.turn("dee"), self.turn("eve"), self.turn("eve")], [True, True, False])
        self.co.clock.now -= 3 * 86400          # (the computer had a wrong time, and got the right one)
        self.assertTrue(self.turn("eve"))

    def test_a_persons_word_gets_its_turn_within_the_offices_limit(self):
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 2, "wakesPerDay": 2}})
        self.assertEqual([self.turn("dee"), self.turn("dee"), self.turn("eve"), self.turn("eve")], [True, False, True, False])
        self.service.post(self.me, "agent:dee", "Please call me.")
        turn = self.service.claim(5)
        self.assertEqual([(one["agent"], len(one["deliveries"])) for one in turn], [("dee", 2)])          # (what waited rides along)
        self.service.mark([row["id"] for row in turn[0]["deliveries"]], "delivered")
        self.service.post(self.co.agent("dee"), "agent:eve", "hi")
        self.assertEqual(self.service.claim(5), [])                                                       # only a person's
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 3}})
        self.service.post(self.me, "agent:eve", "And you?")
        self.assertEqual(self.service.claim(5), [])
        self.assertEqual(self.held("eve"), "hour_limit")

    def test_whom_a_person_waits_for_comes_first(self):
        for agent in ("ada", "ben", "cy"):
            self.service.enqueue(agent, "nudge")
        self.co.clock.now += 1
        self.service.post(self.me, "agent:eve", "Are you there?")
        self.assertEqual([turn["agent"] for turn in self.service.claim(2)], ["eve", "ada"])

    def test_what_a_person_started_does_not_count_against_the_agents_half(self):
        self.service.set_branch(self.me, "art", {"limits": {"wakesPerHour": 10}})
        for number in range(6):
            self.service.post(self.me, "agent:dee", f"Question {number}")
            self.service.mark([row["id"] for row in self.service.claim(1)[0]["deliveries"]], "delivered")
        self.assertTrue(self.turn("dee"))

    def test_the_office_ceiling_holds_for_a_free_branch(self):
        self.service.set_branch(self.me, "art", {"autonomy": "free", "limits": {"wakesPerHour": 1}})
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 2}})
        self.assertEqual([self.turn("dee"), self.turn("eve"), self.turn("dee"), self.turn("ada")], [True, True, False, False])

    def talk(self, rounds, start=0):
        """Two agents answer each other; how many turns that made before the office stopped it."""
        pair, made = ("ada", "dee"), 0
        for number in range(start, start + rounds):
            speaker, listener = pair[number % 2], pair[(number + 1) % 2]
            self.service.post(self.co.agent(speaker), f"agent:{listener}", f"Thought {number}")
            self.co.clock.now += 1
            turns = self.service.claim(1)
            if not turns:
                return made
            self.service.mark([row["id"] for row in turns[0]["deliveries"]], "delivered")
            made += 1
        return made

    def test_a_conversation_between_agents_ends_with_a_question_to_a_person(self):
        self.service.set_settings(self.me, {"limits": {"turnsPerThread": 5}})
        self.assertEqual(self.talk(20), 5)
        asked = self.service.approvals(self.me)["approvals"]
        self.assertEqual([row["kind"] for row in asked], ["thread"])
        self.assertTrue(self.service.threads(self.me)["threads"][0]["paused"])
        self.service.claim(5)
        self.assertEqual(len(self.service.approvals(self.me)["approvals"]), 1)                              # asked once
        self.service.answer_approval(self.me, asked[0]["id"], True)
        self.service.claim(5)                                                                              # the thread may go on, but these two ...
        self.assertEqual([row["kind"] for row in self.service.approvals(self.me)["approvals"]], ["pair"])  # ... reached their own limit
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], True)
        self.assertEqual(len(self.service.claim(5)), 1)

    def test_a_persons_word_starts_the_count_again(self):
        self.service.set_settings(self.me, {"limits": {"turnsPerThread": 4}})
        self.assertEqual(self.talk(20), 4)
        thread = self.service.threads(self.me)["threads"][0]["id"]
        self.co.clock.now += 1
        self.service.post(self.me, thread, "Go on, both of you.")
        self.assertEqual(self.service.approvals(self.me)["approvals"], [])
        self.assertFalse(self.service.threads(self.me)["threads"][0]["paused"])
        self.assertEqual({turn["agent"] for turn in self.service.claim(5)}, {"ada", "dee"})

    def test_a_no_ends_it(self):
        self.service.set_settings(self.me, {"limits": {"turnsPerThread": 3}})
        self.talk(20)
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], False)
        self.assertEqual(self.co.wakes(), [])
        self.assertEqual(self.talk(5, 50), 0)
        self.assertEqual(self.service.approvals(self.me)["approvals"], [])                                  # and it does not ask again

    def test_changing_the_thread_does_not_help_two_agents(self):
        """Every wake in a new job, so a new conversation: the pair's own limit ends it."""
        self.service.set_settings(self.me, {"limits": {"turnsPerThread": 4}})
        made = 0
        for number in range(20):
            one, two = (("ada", "dee"), ("dee", "ada"))[number % 2]
            self.co.job(one, to_agent=two, title=f"Job {number}")
            self.co.clock.now += 1
            turns = self.service.claim(1)
            if not turns:
                break
            self.service.mark([row["id"] for row in turns[0]["deliveries"]], "delivered")
            made += 1
        self.assertEqual(made, 4)
        self.assertEqual([row["kind"] for row in self.service.approvals(self.me)["approvals"]], ["pair"])
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], False)
        self.co.job("ada", to_agent="dee", title="Again")
        self.assertEqual(self.service.claim(5), [])
        self.assertEqual(self.service.approvals(self.me)["approvals"], [])
        self.co.clock.now += 1
        self.co.job("person", to_agent="dee", title="From me")
        self.assertEqual([turn["agent"] for turn in self.service.claim(5)], ["dee"])


class RestartTest(CompanyCase):
    def test_a_turn_under_way_is_uncertain_and_never_sent_again(self):
        self.co.job("ada", to_agent="dee")
        turn = self.service.claim(1)[0]
        self.co.close()
        self.co = type(self.co)(self.folder)                                               # the office starts again
        self.service = self.co.service
        self.assertEqual([row["state"] for row in self.service.recover()], ["uncertain"])
        self.assertEqual(self.service.recover(), [])
        self.assertEqual(self.service.claim(5), [])
        needs = self.service.overview(self.me)["needs"]
        self.assertEqual([(row["kind"], row["id"]) for row in needs], [("delivery", turn["deliveries"][0]["id"])])
        self.assertEqual(self.service.overview(self.me)["branches"][0]["health"]["level"], "needs")

    def test_the_provider_may_know(self):
        for agent in ("ada", "dee", "eve"):
            self.service.enqueue(agent, "nudge")
        self.service.claim(5)
        said = {"ada": "delivered", "dee": "failed", "eve": "no idea"}
        rows = self.service.recover(lambda row: said[row["agent"]])
        self.assertEqual({row["agent"]: row["state"] for row in rows}, {"ada": "delivered", "dee": "failed", "eve": "uncertain"})

    def test_a_person_settles_it(self):
        ids = {}
        for agent in ("ada", "dee", "eve"):
            ids[agent] = self.service.enqueue(agent, "nudge")
        self.service.claim(5)
        self.service.recover()
        self.assertEqual(self.service.resolve_delivery(self.me, ids["ada"], "delivered")["state"], "delivered")
        self.assertEqual(self.service.resolve_delivery(self.me, ids["dee"], "cancel")["state"], "cancelled")
        self.assertEqual(self.service.resolve_delivery(self.me, ids["eve"], "resend")["state"], "queued")
        self.assertEqual([turn["agent"] for turn in self.service.claim(5)], ["eve"])
        self.refused("bad_move", self.service.resolve_delivery, self.me, ids["ada"], "resend")
        self.refused("bad_move", self.service.resolve_delivery, self.me, ids["eve"], "resend")      # under way right now
        self.refused("invalid", self.service.resolve_delivery, self.me, ids["ada"], "forget")
        check_record(self, self.co)

    def test_wake_reasons_are_the_contracts(self):
        self.assertEqual(set(model.WAKE_REASONS), {"orientation", "direct", "mention", "job_requested", "job_handed_over", "answer",
                                                   "approval_answered", "review_wanted", "waiting_ended", "nudge", "group"})


if __name__ == "__main__":
    unittest.main()
