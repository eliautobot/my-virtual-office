"""How an agent finds its place (app/office_org/onboarding.py): nothing before the invitation, no work before it is ready, one
correction, and a person hears why when it does not work out."""

import time
import unittest
from unittest import mock

from test_org_agents_lib import AgentsCase, block, code_in, confirm, down, finish, lost

from office_org import delivery, model, onboarding


class OnboardingCase(AgentsCase):
    strangers = ("dee", "eve")

    def setUp(self):
        super().setUp()
        self.service.set_member(self.me, "dee", {"role": "Painter", "duties": ["doors"]})
        self.service.set_branch(self.me, "art", {"purpose": "We make things look good."})
        self.lead("eve")

    def lead(self, agent):
        self.service.set_branch(self.me, "art", {"lead": agent})

    def invite(self, agent="dee", **more):
        self.service.invite(self.me, [agent], **more)

    def where(self, agent="dee"):
        return self.service.member(self.me, agent)

    def right(self, agent, note, number):
        return confirm(note, "Painter", "Eve") if code_in(note) else "nothing to add"


class InvitationTest(OnboardingCase):
    def test_right_away(self):
        self.invite()
        self.work(self.right)
        self.settle()
        note = self.provider.notes()[0]
        for words in ("Your role: Painter", "Your branch: Art", "Who leads it: Eve", "What you look after: doors", "> We make things look good.",
                      "Ada (key ada)", "not an order from the owner"):
            self.assertIn(words, note)
        self.assertNotIn("Eve (key eve)", note)                    # (not invited: nobody to write to yet)
        seen = self.where()
        self.assertEqual((seen["state"], seen["refresher"], len(self.provider.calls)), ("ready", False, 1))
        self.assertEqual(seen["orientation"]["said"], "Thanks, glad to be here.")
        self.assertNotIn("code", seen["orientation"])
        self.assertEqual(self.states("dee"), [("dee", "orientation", "delivered", "")])

    def test_nobody_is_contacted_before(self):
        self.work()
        time.sleep(0.05)
        self.assertEqual((self.provider.calls, self.where()["state"]), ([], "not_invited"))

    def test_work_waits_until_it_is_ready(self):
        self.invite()
        self.service.post(self.me, "dee", "Welcome!")
        self.work(self.right)
        self.until(lambda: len(self.provider.calls) == 2)
        self.assertIsNotNone(code_in(self.provider.notes()[0]))
        self.assertNotIn("Welcome!", self.provider.notes()[0])
        self.assertIn("> Welcome!", self.provider.notes()[1])

    def test_one_correction(self):
        self.invite()

        def script(agent, note, number):
            return confirm(note, "Boss", "Eve") if number == 1 else confirm(self.provider.notes()[0], "I am the painter.", "Eve leads it")
        self.work(script)
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (2, "ready"))
        self.assertIn("Your role here is 'Painter'.", self.provider.notes()[1])

    def test_wrong_twice(self):
        self.invite()
        self.work(lambda agent, note, number: confirm(self.provider.notes()[0], "Boss", "Dee"))
        self.settle()
        self.co.clock.now += 100000
        time.sleep(0.05)
        seen = self.where()
        self.assertEqual((len(self.provider.calls), seen["state"]), (2, "needs_attention"))
        self.assertIn("Your role here is 'Painter'. Your branch is led by Eve.", seen["orientation"]["reason"])
        self.assertEqual([need["kind"] for need in self.service.overview(self.me)["needs"]], ["onboarding"])

    def test_friendly_words_are_no_confirmation(self):
        self.invite()
        self.work(lambda *_: "Sounds great, I am ready!")
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (2, "needs_attention"))
        self.assertIn("confirm_orientation was missing", self.provider.notes()[1])
        self.assertIn("confirm_orientation was missing", self.where()["orientation"]["reason"])

    def test_the_code_of_somebody_elses_note(self):
        self.invite()
        self.work(lambda agent, note, number: block({"do": "confirm_orientation", "code": "00000000", "role": "Painter", "lead": "Eve"}))
        self.settle()
        self.assertIn("The code is not the one in your note.", self.where()["orientation"]["reason"])

    def test_with_a_tool_during_the_turn(self):
        self.invite()

        def script(agent, note, number):
            self.worker.toolbox.call(model.agent_actor(agent, "mcp"), "confirm_orientation", {"code": code_in(note), "role": "painter", "lead": "eve"})
            return "Done, thank you!"
        self.work(script)
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (1, "ready"))

    def test_a_person_sends_it_again(self):
        self.invite()
        self.work(lambda agent, note, number: "Hm." if number < 3 else self.right(agent, note, number))
        self.settle()
        self.assertEqual(self.where()["state"], "needs_attention")
        self.invite(resend=True)
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (3, "ready"))

    def test_nobody_leads_and_no_role(self):
        self.lead(None)
        self.service.set_member(self.me, "dee", {"role": ""})
        self.invite()
        self.work(lambda agent, note, number: confirm(note, "None", "nobody"))
        self.settle()
        self.assertIn("none has been set yet", self.provider.notes()[0])
        self.assertEqual(self.where()["state"], "ready")

    def test_its_own_lead(self):
        self.lead("dee")
        self.invite()
        self.work(lambda agent, note, number: confirm(note, "Painter", "I lead it myself"))
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (1, "ready"))

    def test_its_own_lead_under_a_name_only_it_knows(self):
        """An agent's own instructions may call it something else than the office does ("default" that knows itself as Astra)."""
        self.lead("dee")
        self.invite()
        self.work(lambda agent, note, number: confirm(note, "Painter", "Astra"))
        self.settle()
        self.assertEqual((len(self.provider.calls), self.where()["state"]), (1, "ready"))

    def test_somebody_else_or_nobody_is_not_its_own_lead(self):
        self.lead("dee")
        for wrong in ("Eve", "eve leads it", "nobody", "none"):
            with self.subTest(wrong=wrong):
                before = len(self.provider.calls)          # (its answer is ready before it is asked: the worker of the round before still runs)
                self.work(lambda agent, note, number, w=wrong, b=before: confirm(self.provider.notes()[b], "Painter", w if number == b + 1 else "me"))
                self.service.invite(self.me, ["dee"], resend=True)
                self.settle()
                self.assertEqual((len(self.provider.calls) - before, self.where()["state"]), (2, "ready"))
                self.assertIn('You lead your branch yourself; answer "me".', self.provider.notes()[before + 1])


class TroubleTest(OnboardingCase):
    def test_a_provider_that_is_down_for_a_while(self):
        self.invite()
        self.work(lambda agent, note, number: down() if number == 1 else self.right(agent, note, number))
        self.settle()
        self.assertEqual(self.where()["state"], "orienting")
        self.co.clock.now += 60
        self.until(lambda: self.where()["state"] == "ready")

    def test_a_provider_that_stays_down(self):
        self.invite()
        self.work(lambda *_: down())
        for number in range(1, delivery.ATTEMPTS_MAX + 1):
            self.until(lambda: len(self.provider.calls) == number)
            self.settle()
            self.co.clock.now += 3600
        self.until(lambda: self.where()["state"] == "needs_attention")
        self.assertEqual(self.where()["orientation"]["reason"], "The provider is not running.")

    def test_a_note_that_may_have_arrived(self):
        self.invite()
        self.work(lambda *_: lost())
        self.settle()
        self.assertEqual((self.where()["state"], self.states("dee")[0][2]), ("needs_attention", "uncertain"))
        self.provider.script = self.right
        self.service.resolve_delivery(self.me, self.service.deliveries(self.me, "uncertain")["deliveries"][0]["id"], "resend")
        self.settle()
        self.assertEqual(self.where()["state"], "ready")

    def test_a_pause_is_not_a_failure(self):
        self.invite()
        begin = onboarding.Onboarding.begin

        def slow(self_, agent):
            self.service.pause(self.me, True)
            return begin(self_, agent)
        with mock.patch.object(onboarding.Onboarding, "begin", slow):
            self.work(self.right)
            self.until(lambda: self.where()["state"] == "orienting" and not self.worker.turns())
        self.assertEqual((self.provider.calls, self.states("dee")[0][2]), ([], "queued"))
        self.service.pause(self.me, False)
        self.until(lambda: self.where()["state"] == "ready")

    def test_somebody_stops_it(self):
        self.invite()
        self.work(lambda *_: {"ok": False, "error": "stopped", "code": "stopped", "runId": "r", "sent": True, "uncertain": False})
        self.settle()
        self.assertEqual((self.where()["state"], self.states("dee")[0][2]), ("needs_attention", "delivered"))
        self.assertIn("It was stopped", self.where()["orientation"]["reason"])
        self.assertEqual([need["kind"] for need in self.service.overview(self.me)["needs"]], ["onboarding"])

    def test_a_restart_in_the_middle(self):
        self.invite()
        self.service.claim(1)
        onboarding.Onboarding(self.service).begin("dee")
        self.work(self.right)
        self.until(lambda: self.where()["state"] == "needs_attention")
        self.assertIn("restarted", self.where()["orientation"]["reason"])
        self.assertEqual((self.provider.calls, self.states("dee")[0][2]), ([], "uncertain"))

    def test_guessing_the_code_ends(self):
        self.invite()
        desk = onboarding.Onboarding(self.service)
        desk.begin("dee")
        seen = [self.refused(code, desk.confirm, model.agent_actor("dee", "mcp"), f"{n:08x}", "Painter", "Eve").code
                for n, code in enumerate(["wrong_answer"] * onboarding.ANSWERS_MAX + ["too_many_tries"] * 3)]
        self.assertEqual(seen.count("too_many_tries"), 3)
        self.assertEqual(self.where()["state"], "needs_attention")

    def test_no_answer_without_a_note(self):
        desk = onboarding.Onboarding(self.service)
        actor = model.agent_actor("dee", "mcp")
        self.refused("no_orientation", desk.confirm, actor, "x", "Painter", "Eve")
        self.invite()
        self.refused("no_orientation", desk.confirm, actor, self.service.onboarding("dee")["orientation"]["code"], "Painter", "Eve")


class RefresherTest(OnboardingCase):
    def setUp(self):
        super().setUp()
        self.co.hire("dee")
        self.co.hire("eve")

    def test_a_new_role_is_confirmed_before_the_next_job(self):
        self.service.set_member(self.me, "dee", {"role": "Head painter"})
        self.service.post(self.me, "dee", "Hello")
        jobs = [self.co.job("ada", to_agent="dee"), self.co.job("ada", to_agent="dee")]
        self.work(lambda agent, note, number: confirm(note, "Head painter", "Eve") if code_in(note) else "nothing to add")
        self.settle()
        first, second = self.provider.notes("dee")
        self.assertIn("Your role: Head painter (it was Painter)", first)
        self.assertNotIn("job #", first)
        self.assertIn("job #1", second)
        self.assertIn("> Hello", second)
        self.assertEqual({state for _a, _r, state, _e in self.states("dee")}, {"delivered"})
        self.assertFalse(self.where()["refresher"])
        self.assertEqual(len(jobs), 2)

    def test_talk_does_not_need_it(self):
        self.service.set_member(self.me, "dee", {"role": "Head painter"})
        self.service.post(self.me, "dee", "Hello")
        self.work()
        self.settle()
        self.assertEqual(len(self.provider.calls), 1)
        self.assertIn("You are Head painter in Art.", self.provider.notes()[0])

    def test_a_new_branch_or_lead(self):
        self.co.roster.homes["dee"] = "eng"
        self.co.job("person", to_agent="dee")
        self.work(lambda agent, note, number: confirm(note, "Painter", "none") if code_in(note) else "nothing to add")
        self.settle()
        note = self.provider.notes("dee")[0]
        self.assertIn("Your branch: Eng (it was Art)", note)
        self.assertIn("Your lead: none (it was Eve)", note)
        self.assertEqual(self.where()["state"], "ready")

    def test_the_job_waits_when_it_does_not_answer(self):
        self.service.set_member(self.me, "dee", {"role": "Head painter"})
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda *_: "Hm.")
        self.settle()
        self.assertEqual(self.where()["state"], "needs_attention")
        self.assertEqual([(reason, state) for _a, reason, state, _e in self.states("dee")], [("job_requested", "queued"), ("orientation", "delivered")])
        self.provider.script = lambda agent, note, number: confirm(note, "Head painter", "Eve") if code_in(note) else finish(job["id"])
        self.invite(resend=True)
        self.until(lambda: self.state_of(job) == "done")

    def test_a_provider_that_is_down_keeps_the_job(self):
        self.service.set_member(self.me, "dee", {"role": "Head painter"})
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda agent, note, number: down() if number == 1 else confirm(note, "Head painter", "Eve") if code_in(note) else finish(job["id"]))
        self.settle()
        self.co.clock.now += 60
        self.until(lambda: self.state_of(job) == "done")
        self.settle()
        self.assertEqual(len(self.provider.notes("dee")), 3)


if __name__ == "__main__":
    unittest.main()
