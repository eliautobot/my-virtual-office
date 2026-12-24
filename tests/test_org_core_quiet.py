"""Organization layer, quiet jobs: open work nobody will move by itself (contract section 4). Worked out when read."""

import io
import time
import unittest
from unittest import mock

from test_org_core_lib import CompanyCase, model
from office_org import PracticeCompany

MINUTE = 60


class QuietCase(CompanyCase):
    def seen(self, job):
        """``(quiet, quiet_since)`` of a job, after checking that every view of it says the same."""
        one = self.service.job(self.me, job["id"])
        said = (one["quiet"], one["quiet_since"])
        overview = self.service.overview(self.me)
        for rows in (self.service.jobs(self.me)["jobs"], overview["jobs"], self.service.state(self.me)["jobs"],
                     self.service.branch(self.me, one["to_branch"])["jobs"], self.service.search(self.me, f"#{one['number']}")["jobs"]):
            for row in rows:
                if row["id"] == job["id"]:
                    self.assertEqual((row["quiet"], row["quiet_since"]), said)
        needs = [row for row in overview["needs"] if row["kind"] == "quiet" and row["id"] == job["id"]]
        stopped = any(row["kind"] == "delivery" and row["job"] == job["id"] for row in overview["needs"])     # (listed as the reason instead)
        self.assertEqual([row["since"] for row in needs], [said[1]] if said[0] and not stopped else [])
        health = {row["id"]: row["health"] for row in overview["branches"]}
        self.assertEqual(health[one["to_branch"]]["quiet"],
                         sum(row["quiet"] for row in overview["jobs"] if row["to_branch"] == one["to_branch"]))
        self.assertEqual(one["quiet_since"] is not None, one["quiet"])
        return said

    def later(self, minutes=15):
        self.co.clock.now += minutes * MINUTE

    def turns(self, state="delivered"):
        """Every turn that is due happens and ends without a word; how many there were."""
        turns = self.service.claim(20)
        for turn in turns:
            self.service.mark([row["id"] for row in turn["deliveries"]], state)
        return len(turns)

    def told(self, branch="art"):
        """What office life heard last about a branch."""
        return [event["level"] for event in self.co.life if event["type"] == "branch.health" and event["branch"] == branch][-1]


class QuietTest(QuietCase):
    def test_after_the_set_minutes_and_not_before(self):
        job = self.co.working("dee")
        self.turns()
        spoke = self.co.clock.ms()
        self.assertEqual(self.seen(job), (False, None))
        self.co.clock.now += 15 * MINUTE - 0.001
        self.assertEqual(self.seen(job), (False, None))
        self.co.clock.now += 0.001
        self.assertEqual(self.seen(job), (True, spoke))
        self.later(60)
        self.assertEqual(self.seen(job), (True, spoke))                    # still since the same moment

    def test_what_the_person_is_told(self):
        job = self.co.working("dee")
        self.turns()
        spoke = self.co.clock.ms()
        self.assertEqual(self.service.overview(self.me)["branches"][0]["health"]["level"], "busy")
        self.later()
        overview = self.service.overview(self.me)
        self.assertEqual(overview["needs"], [{"kind": "quiet", "id": job["id"], "title": "Paint the door", "since": spoke, "job": job["id"],
                                              "branch": "art", "agent": "dee"}])
        self.assertEqual(self.service.catch_up(self.me)["needs"], overview["needs"])
        health = overview["branches"][0]["health"]
        self.assertEqual((health["quiet"], health["level"], health["needs"]), (1, "stuck", 0))
        self.service.ask_human(self.co.agent("eve"), None, "May I?")        # now a person has to decide something: that is more urgent
        self.assertEqual(self.service.overview(self.me)["branches"][0]["health"]["level"], "needs")

    def test_requested_and_accepted_too(self):
        job = self.co.job("ada", to_agent="dee")
        self.turns()
        self.later()
        self.assertTrue(self.seen(job)[0])
        self.co.move("dee", job, "accepted")
        self.assertFalse(self.seen(job)[0])
        self.later()
        self.assertTrue(self.seen(job)[0])

    def test_whatever_happens_or_is_said_about_it_starts_the_time_again(self):
        job = self.co.working("dee")
        self.turns()
        dee = self.co.agent("dee")
        news = {
            "a move": lambda: self.co.move("person", self.co.move("dee", job, "blocked", reason="No paint"), "working"),
            "its owner's words": lambda: self.service.post(dee, job["id"], "Half is done"),
            "somebody else's words": lambda: self.service.post(self.co.agent("eve"), job["id"], "Looks good"),
            "words about it elsewhere": lambda: self.service.post(dee, "branch:art", "The door is blue now", job=job["id"]),
            "a file": lambda: self.service.share_file(dee, job["id"], "a.txt", None, io.BytesIO(b"data")),
            "a note kept from it": lambda: self.service.remember(dee, "Navy blue it is", "decision", job=job["id"]),
            "its owner is still on it": lambda: self.co.move("dee", job, "working", reason="The second coat is drying"),
            "a new owner": lambda: self.service.takeover(self.me, job["id"], "eve"),
        }
        for what, happens in news.items():
            with self.subTest(what=what):
                self.later()
                self.assertTrue(self.seen(job)[0])
                del self.co.frames[:]
                happens()
                shown = [frame["job"] for frame in self.co.frames if frame["type"] == "org.job"]
                self.assertFalse(any(row["quiet"] or row["quiet_since"] for row in shown))     # (nor in the page's stream)
                self.turns()
                at = self.co.clock.ms()
                self.later(14)
                self.assertEqual(self.seen(job), (False, None))
                self.later(1)
                self.assertEqual(self.seen(job), (True, at))

    def test_a_job_whose_part_is_under_way_is_not_quiet_but_the_part_can_be(self):
        job = self.co.working("dee")
        part = self.co.job("dee", to_agent="eve", title="Mix the paint", parent=job["id"])
        self.turns()
        self.later()
        self.assertFalse(self.seen(job)[0])
        self.assertTrue(self.seen(part)[0])                                 # (this is the one nobody moves)
        self.co.move("eve", self.co.move("eve", self.co.move("eve", part, "accepted"), "working"), "done", result="Navy blue")
        self.assertFalse(self.seen(job)[0])                                 # (its owner is about to hear of it)
        self.later()
        self.assertFalse(self.seen(job)[0])
        self.turns()
        self.assertTrue(self.seen(job)[0])                                  # (it did, and said nothing since)

    def test_a_job_that_stopped_with_its_delivery_is_listed_once(self):
        job = self.co.job("person", to_agent="dee")
        self.turns("uncertain")
        self.later()
        self.assertTrue(self.service.job(self.me, job["id"])["quiet"])
        needs = self.service.overview(self.me)["needs"]
        self.assertEqual([(row["kind"], row["job"]) for row in needs], [("delivery", job["id"])])
        self.service.resolve_delivery(self.me, needs[0]["id"], "delivered")
        self.assertEqual([(row["kind"], row["job"]) for row in self.service.overview(self.me)["needs"]], [("quiet", job["id"])])

    def test_talk_about_something_else_does_not_count(self):
        job = self.co.working("dee")
        self.turns()
        self.later()
        self.service.post(self.co.agent("dee"), "branch:art", "Good morning")
        self.service.post(self.me, "agent:dee", "Hello!")
        self.co.job("person", to_agent="dee", title="Another one")
        self.assertTrue(self.seen(job)[0])

    def test_never_quiet_while_somebody_is_to_be_woken_for_it(self):
        job = self.co.job("ada", to_agent="dee")
        self.later()
        self.assertFalse(self.seen(job)[0])                                 # queued
        turn = self.service.claim(1)[0]
        ids = [row["id"] for row in turn["deliveries"]]
        self.later(20)
        self.assertFalse(self.seen(job)[0])                                 # the turn is under way
        self.service.mark(ids, "queued", error="connection refused", not_before=self.co.clock.ms() + 3_600_000)
        self.later(20)
        self.assertFalse(self.seen(job)[0])                                 # it will be tried again
        self.later(60)
        self.service.claim(1)
        self.service.mark(ids, "delivered")
        self.assertTrue(self.seen(job)[0])                                  # that was the last thing that would have moved it

    def test_a_delivery_that_went_wrong_moves_nothing(self):
        for state in ("failed", "uncertain", "cancelled"):
            with self.subTest(state=state):
                job = self.co.job("ada", to_agent="dee", title=f"A {state} one")
                self.turns(state)
                self.later()
                self.assertTrue(self.seen(job)[0])

    def test_a_wake_for_somebody_else_does_not_count(self):
        job = self.co.working("dee")
        self.turns()
        self.service.post(self.me, job["id"], "@Eve, have a look")          # wakes dee and eve
        for turn in self.service.claim(5):
            if turn["agent"] == "dee":
                self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
        self.later()
        self.assertTrue(self.seen(job)[0])

    def test_never_quiet_while_a_person_is_asked(self):
        job = self.co.working("dee")
        self.turns()
        question = self.service.ask_human(self.co.agent("dee"), job["id"], "Gold ink?")
        self.later(600)
        self.assertFalse(self.seen(job)[0])
        self.service.answer_approval(self.me, question["id"], True)
        self.later()
        self.assertFalse(self.seen(job)[0])                                 # the answer is on its way
        self.turns()
        self.assertTrue(self.seen(job)[0])

    def test_never_quiet_while_the_start_needs_an_ok(self):
        self.service.set_branch(self.me, "art", {"autonomy": "ask"})
        job = self.co.job("ada", to_agent="dee")
        self.later(600)
        self.assertFalse(self.seen(job)[0])

    def test_never_quiet_while_it_is_offered(self):
        job = self.co.working("dee")
        self.service.handoff(self.co.agent("dee"), job["id"], "eve")
        self.turns()
        self.later(600)
        self.assertFalse(self.seen(job)[0])
        self.service.answer_handoff(self.co.agent("eve"), job["id"], False)
        self.turns()
        self.later()
        self.assertTrue(self.seen(job)[0])

    def test_states_that_say_what_they_wait_for(self):
        job = self.co.working("dee")
        self.turns()
        for to, options in (("waiting", {"waiting": {"kind": "agent", "on": "ben"}}), ("blocked", {"reason": "No paint"}),
                            ("working", {}), ("review", {"result": "Blue"})):
            self.co.move("dee", job, to, **options)
            self.turns()
            self.later(600)
            self.assertEqual(self.seen(job)[0], to == "working", to)
        self.co.move("eve", job, "done")
        self.turns()
        self.later(600)
        self.assertEqual(self.seen(job), (False, None))
        for end, options in (("failed", {"reason": "x"}), ("cancelled", {})):
            other = self.co.working("dee")
            self.co.move("person", other, end, **options)
            self.turns()
            self.later(600)
            self.assertFalse(self.seen(other)[0], end)

    def test_a_persons_own_job_is_never_quiet(self):
        self.co.roster.homes["owner"] = "art"                               # (an agent that is called like the person in the record)
        job = self.co.working("dee")
        self.service.takeover(self.me, job["id"])
        self.turns()
        self.later(6000)
        self.assertEqual(self.seen(job), (False, None))

    def test_nobody_has_it_or_its_owner_left_is_another_need(self):
        nobody = self.co.job("ada")
        left = self.co.working("dee")
        self.turns()
        del self.co.roster.homes["dee"]
        self.later(600)
        self.assertFalse(self.seen(nobody)[0])
        self.assertFalse(self.seen(left)[0])
        self.assertEqual({(row["kind"], row["id"]) for row in self.service.overview(self.me)["needs"]},
                         {("assign", nobody["id"]), ("owner_gone", left["id"])})

    def test_the_last_known_roster_counts_while_it_cannot_be_read(self):
        job = self.co.working("dee")
        self.turns()
        self.later()
        self.co.roster.known = False
        self.assertTrue(self.seen(job)[0])

    def test_a_nudge_gives_it_time(self):
        job = self.co.working("dee")
        self.turns()
        self.later()
        self.assertTrue(self.seen(job)[0])
        self.assertEqual(self.service.nudge(self.me, job["id"])["woke"], ["dee"])
        self.assertFalse(self.seen(job)[0])
        self.turns()
        self.assertFalse(self.seen(job)[0])
        self.later()
        self.assertTrue(self.seen(job)[0])

    def test_an_agent_sees_it_on_its_own_jobs(self):
        job = self.co.working("dee")
        self.turns()
        self.later()
        self.assertTrue(self.service.job(self.co.agent("ada"), job["id"])["quiet"])
        self.assertNotIn("needs", self.service.overview(self.co.agent("ada")))


class QuestionTest(QuietCase):
    """The owner asked another agent about the job: it is not quiet as long as the answer can still come."""

    def ask(self, owner="dee", by="ada", text="Which blue?"):
        job = self.co.working(owner, by)
        self.turns()
        self.asked = self.service.ask_about(self.co.agent(owner), job["id"], text)["message"]
        return job

    def test_while_the_question_is_on_its_way(self):
        job = self.ask()
        self.assertEqual(self.asked["woke"], ["ada"])
        self.later(60)
        self.assertFalse(self.seen(job)[0])                                 # ada has not been told yet
        turn = self.service.claim(1)[0]
        self.later(20)
        self.assertFalse(self.seen(job)[0])                                 # ada is reading it
        self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
        self.assertEqual(self.seen(job), (True, self.asked["at"]))          # her turn is over and she said nothing

    def test_a_question_that_did_not_arrive(self):
        for state in ("failed", "uncertain", "cancelled"):
            with self.subTest(state=state):
                job = self.ask(text=f"Is it {state}?")
                self.later()
                self.assertFalse(self.seen(job)[0])
                self.turns(state)
                self.assertTrue(self.seen(job)[0])

    def test_answered_while_the_other_agents_turn_goes_on(self):
        for where in ("the job", "a direct message"):
            with self.subTest(where=where):
                job = self.ask(text=f"Which blue for {where}?")
                turn = self.service.claim(1)[0]
                self.assertEqual(turn["agent"], "ada")
                if where == "the job":
                    self.service.post(self.co.agent("ada"), job["id"], "Navy")
                else:
                    self.service.post(self.co.agent("ada"), "agent:dee", "Navy", job=job["id"])
                self.later(20)
                self.assertFalse(self.seen(job)[0])                         # dee is still to hear the answer
                self.turns()
                self.assertEqual(self.wakes_of("ada"), ["sending"])
                self.assertTrue(self.seen(job)[0])                          # dee heard it and did nothing; ada's turn does not matter
                self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
                self.co.move("person", job, "cancelled")
                self.turns()

    def wakes_of(self, agent):
        return [row["state"] for row in self.service.pending(agent)]

    def test_only_the_last_question_counts(self):
        job = self.ask()
        self.service.claim(1)                                               # ada is reading the first question
        self.co.clock.now += 1
        with mock.patch.object(model, "requested_by", return_value=False):  # (whoever asked for the job is now ben)
            with self.co.store.write() as tx:
                tx.update("job", job["id"], {"from_id": "ben"})
            self.service.ask_about(self.co.agent("dee"), job["id"], "And the handle?")
        self.turns()
        self.later()
        self.assertEqual((self.wakes_of("ada"), self.wakes_of("ben")), (["sending"], []))
        self.assertTrue(self.seen(job)[0])

    def test_plain_words_to_a_coworker_are_no_question(self):
        """Nobody guesses from words: what counts is that the owner asked (contract: no keyword guessing)."""
        job = self.co.working("dee")
        self.turns()
        self.assertEqual(self.service.post(self.co.agent("dee"), job["id"], "@Eve, I started")["woke"], ["eve"])
        self.later()
        self.assertEqual(self.wakes_of("eve"), ["queued"])
        self.assertTrue(self.seen(job)[0])

    def test_a_question_of_somebody_else_does_not_count(self):
        job = self.ask()
        self.service.takeover(self.me, job["id"], "eve")                    # dee's question is still on its way to ada
        for turn in self.service.claim(5):
            if turn["agent"] == "eve":
                self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
        self.later()
        self.assertEqual(self.wakes_of("ada"), ["sending"])
        self.assertTrue(self.seen(job)[0])


class ClockTest(QuietCase):
    def test_a_clock_set_back_claims_nothing_and_recovers(self):
        job = self.co.working("dee")
        self.turns()
        self.later()
        self.assertTrue(self.seen(job)[0])
        self.later(-120)                                                    # an hour and three quarters before its last event
        self.assertEqual(self.seen(job), (False, None))
        self.service.post(self.co.agent("dee"), job["id"], "Going on")       # the newest word counts, not the latest time
        at = self.co.clock.ms()
        self.later()
        self.assertEqual(self.seen(job), (True, at))

    def test_the_rule_alone(self):
        for last, now, minutes, since in ((0, 60000, 1, 0), (1, 60000, 1, None), (60000, 0, 1, None), (5, 5, 1, None),
                                          (1000, 1000 + 1440 * 60000, 1440, 1000)):
            self.assertEqual(model.quiet_since(last, now, minutes), since)


class SettingTest(QuietCase):
    def test_the_minutes_are_the_persons(self):
        self.assertEqual(self.service.settings(self.me)["quietMinutes"], 15)
        job = self.co.working("dee")
        self.turns()
        self.later(5)
        self.assertFalse(self.seen(job)[0])
        self.assertEqual(self.service.set_settings(self.me, {"quietMinutes": 5})["quietMinutes"], 5)
        self.assertTrue(self.seen(job)[0])
        self.assertEqual(self.told(), "stuck")                              # the office hears at once what the change means
        self.assertEqual(self.co.frames[-1]["health"]["art"]["quiet"], 1)
        self.service.set_settings(self.me, {"quietMinutes": 1440})
        self.assertFalse(self.seen(job)[0])
        self.assertEqual(self.told(), "busy")
        self.assertEqual(self.service.set_settings(self.me, {"turnsAtOnce": 2})["quietMinutes"], 1440)
        for wrong in (0, 1441, -5, 2.5, "15", True, None):
            self.refused("invalid", self.service.set_settings, self.me, {"quietMinutes": wrong})

    def test_a_company_from_before_the_setting_uses_the_usual_minutes(self):
        self.service.set_settings(self.me, {"turnsAtOnce": 2})
        with self.co.store.read() as tx:
            self.assertEqual([row["key"] for row in tx.rows("settings")], ["turnsAtOnce"])
        self.assertEqual(self.service.state(self.me)["settings"]["quietMinutes"], 15)


class LiveTest(QuietCase):
    def tick(self):
        """The worker's next look, half a minute of real time later."""
        self.service._ticked = time.monotonic() - 31
        self.co.life.clear()
        self.assertEqual(self.service.claim(1), [])
        return [(event["branch"], event["level"]) for event in self.co.life if event["type"] == "branch.health"]

    def test_time_alone_is_told_to_the_office(self):
        self.co.working("dee")
        self.turns()
        self.assertEqual(self.tick(), [])
        with self.co.store.read() as tx:
            before = tx.last_seq()
        self.later()
        self.assertEqual(self.tick(), [("art", "stuck")])
        self.assertEqual(self.tick(), [])                                   # once
        with self.co.store.read() as tx:
            self.assertEqual(tx.last_seq(), before)                         # worked out, never recorded
        self.later(-60)
        self.assertEqual(self.tick(), [("art", "busy")])

    def test_also_while_the_company_is_paused(self):
        self.co.working("dee")
        self.turns()
        self.service.pause(self.me, True)
        self.later()
        self.assertEqual(self.tick(), [("art", "stuck")])

    def test_the_end_of_the_last_turn_is_told_at_once(self):
        """The turn, or the coworker's turn with the question, took longer than the quiet minutes and ended without a word."""
        self.co.job("ada", to_agent="dee")
        turn = self.service.claim(1)[0]
        self.later(20)
        self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
        self.assertEqual(self.told(), "stuck")
        self.assertEqual(self.co.frames[-1]["health"]["art"]["quiet"], 1)
        job = self.service.jobs(self.me)["jobs"][0]
        self.co.move("dee", job, "accepted")
        self.service.ask_about(self.co.agent("dee"), job["id"], "Which blue?")
        turn = self.service.claim(1)[0]
        self.later(20)
        self.assertEqual((turn["agent"], self.told()), ("ada", "busy"))
        self.service.mark([row["id"] for row in turn["deliveries"]], "delivered")
        self.assertEqual(self.told(), "stuck")                              # ada is in another branch: art hears it all the same

    def test_after_a_restart(self):
        self.co.working("dee")
        self.turns()
        self.later()
        self.co.life.clear()
        self.service.announce()
        self.assertEqual(self.told(), "stuck")

    def test_one_look_for_any_number_of_jobs(self):
        self.service.set_settings(self.me, {"limits": {"wakesPerHour": 1000}})
        for number in range(40):
            self.co.job("person", to_agent="dee" if number % 2 else "ada", title=f"Job {number}")
        self.turns()
        self.later()
        for look in (lambda: self.service.state(self.me), lambda: self.service.jobs(self.me, limit=200), lambda: self.service.branch(self.me, "art"),
                     lambda: self.service.overview(self.co.agent("dee")), lambda: self.service.search(self.me, "job")):
            with mock.patch.object(self.service, "_quiet", wraps=self.service._quiet) as looked:
                look()
            self.assertEqual(looked.call_count, 1)
        self.assertEqual(sum(job["quiet"] for job in self.service.state(self.me)["jobs"]), 40)


class PracticeTest(CompanyCase):
    def test_recorded_workers_are_never_quiet(self):
        """Nobody can wake them: the recording waits for the person, and a nudge would do nothing."""
        practice = PracticeCompany(self.folder, self.co.clock)
        self.addCleanup(practice.store.close)
        self.assertTrue(practice.open(), practice.store.problem)
        for _step in range(6):
            practice.play()
        self.co.clock.now += 86400
        state = practice.service.state(self.me)
        self.assertEqual([(job["state"], job["quiet"], job["quiet_since"]) for job in state["jobs"]], [("working", False, None)])
        self.assertEqual([row for row in state["needs"] if row["kind"] == "quiet"], [])
        self.assertEqual({row["id"]: row["health"]["quiet"] for row in state["branches"]},
                         {"practice-desk": 0, "practice-studio": 0, "practice-print": 0})


def quiet_by_hand(tx, job, now, minutes, agents):
    """The contract's sentence, read row by row without the service's query: the property tests compare the two."""
    if job["state"] not in ("requested", "accepted", "working") or job["owner_kind"] != "agent" or job["owner"] not in agents or job["offer_to"]:
        return None
    if tx.rows("approval", "WHERE job = ? AND state = 'open'", (job["id"],)):
        return None
    parts = tx.rows("job", "WHERE parent = ?", (job["id"],))
    if any(part["state"] in model.OPEN_STATES for part in parts):
        return None
    if any(row["agent"] == job["owner"] and row["state"] in ("queued", "sending")
           for part in parts for row in tx.rows("delivery", "WHERE job = ?", (part["id"],))):
        return None
    going = [row for row in tx.rows("delivery", "WHERE job = ?", (job["id"],)) if row["state"] in ("queued", "sending")]
    if any(row["agent"] == job["owner"] for row in going):
        return None
    talk = tx.rows("message", "WHERE job = ? ORDER BY seq", (job["id"],))
    asked = [row for row in talk if (row["author_kind"], row["author"]) == ("agent", job["owner"]) and row["meta"].get("question")]
    if asked:
        for row in going:
            if row["message"] == asked[-1]["id"] and not any(
                    later["seq"] > asked[-1]["seq"] and (later["author_kind"], later["author"]) == ("agent", row["agent"]) for later in talk):
                return None
    last = [row for row in tx.rows("event", "WHERE job = ? ORDER BY seq", (job["id"],)) if row["type"] != "org.delivery"][-1]["at"]
    last = max([last] + [part["updated"] for part in parts])
    return last if now - last >= minutes * 60000 else None


if __name__ == "__main__":
    unittest.main()
