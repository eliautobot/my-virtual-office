"""The delivery worker (app/office_org/delivery.py) against the real record: one turn per agent, nothing sent twice, nothing
guessed, nothing lost."""

import contextlib
import io
import re
import threading
import time
import unittest
from unittest import mock

from test_org_agents_lib import AgentsCase, block, code_in, confirm, down, finish, is_question, lost
from test_org_core_lib import Roster

from office_org import delivery, mcp, model
from office_org.model import OrgError


class FlowTest(AgentsCase):
    def test_a_job_goes_there_and_back(self):
        job = self.co.job("ada", to_agent="dee", title="Paint the door", goal="Green, please.")
        self.work(lambda agent, note, number: finish(job["id"], "It is green now.") if agent == "dee" else "nothing to add")
        self.settle()
        self.assertEqual(self.state_of(job), "done")
        asked, told = self.provider.notes("dee")[0], self.provider.notes("ada")[0]
        self.assertIn("Ada (a coworker, in Eng) is asking for your help", asked)
        self.assertIn("> Green, please.", asked)
        self.assertIn("Dee (a coworker, in Art) finished job #1, which you had asked for.", told)
        self.assertIn("> It is green now.", told)
        self.assertEqual(self.words(job["thread"]), [("dee", "On it.")])
        self.assertEqual([state for _agent, _reason, state, _error in self.states()], ["delivered", "delivered"])
        self.assertEqual([label for _agent, _note, label in self.provider.calls], ["Company job #1"] * 2)

    def test_a_person_writes_and_is_answered(self):
        sent = self.service.post(self.me, "dee", "How are you?")
        self.work(lambda *_: "Fine, thanks.")
        self.settle()
        self.assertEqual(self.words(sent["thread"]), [("owner", "How are you?"), ("dee", "Fine, thanks.")])
        self.assertIn("A person who runs this office wrote to you.", self.provider.notes()[0])
        self.assertEqual(len(self.provider.calls), 1)

    def test_nothing_to_add_is_not_posted(self):
        sent = self.service.post(self.me, "dee", "FYI")
        self.work(lambda *_: "Nothing to add.")
        self.settle()
        self.assertEqual(len(self.words(sent["thread"])), 1)

    def test_several_reasons_are_one_turn(self):
        self.co.job("ada", to_agent="dee")
        for text in ("one", "two", "three"):
            self.service.post(self.co.agent("ada"), "dee", text)
        self.service.post(self.me, "dee", "and me")
        self.work()
        self.settle()
        self.assertEqual(len(self.provider.notes()), 1)
        note = self.provider.notes()[0]
        for words in ("3 things came in", "> one", "> two", "> three", "> and me", "job #1"):
            self.assertIn(words, note)
        self.assertLess(note.index("> and me"), note.index("> one"))        # (the person first)
        self.assertEqual({state for _a, _r, state, _e in self.states()}, {"delivered"})

    def test_words_of_the_same_moment_stay_in_order(self):
        with mock.patch.object(self.co.store, "_clock", lambda: self.co.clock.now):
            for number in range(12):
                self.service.post(self.me, "dee", f"line {number:02d}")
        self.work()
        self.settle()
        found = [line for line in self.provider.notes()[0].split("\n") if line.startswith("> line")]
        self.assertEqual(found, [f"> line {number:02d}" for number in range(12)])

    def test_what_comes_in_during_a_turn_is_the_next_one(self):
        self.provider.hold = threading.Event()
        self.service.post(self.me, "dee", "first")
        self.work()
        self.provider.accepted.acquire(timeout=10)
        for number in range(5):
            self.service.post(self.me, "dee", f"later {number}")
        time.sleep(0.1)
        self.assertEqual(len(self.provider.calls), 1)
        self.provider.hold.set()
        self.settle()
        self.assertEqual((len(self.provider.calls), self.provider.twice), (2, []))
        self.assertIn("> later 4", self.provider.notes()[1])

    def test_more_reasons_than_fit_come_in_the_next_note(self):
        jobs = [self.co.job("person", to_agent="dee", title=f"Job {n}") for n in range(14)]
        self.work()
        self.settle()
        self.assertEqual(len(self.provider.notes()), 2)
        self.assertEqual(sum(note.count("Title: Job ") for note in self.provider.notes()), len(jobs))
        self.assertEqual({state for _a, _r, state, _e in self.states()}, {"delivered"})

    def test_news_is_told_once(self):
        self.service.post(self.co.agent("eve"), "art", "The kiln is broken.")
        self.service.post(self.me, "dee", "Hi")
        self.work()
        self.settle()
        self.service.post(self.me, "dee", "Hi again")
        self.settle()
        first, second = self.provider.notes("dee")
        self.assertIn("Eve said to the branch: The kiln is broken.", first)
        self.assertNotIn("kiln", second)
        self.assertEqual(self.provider.notes("eve"), [])                    # (ordinary branch talk wakes nobody)

    def test_a_reason_that_is_gone_wakes_nobody(self):
        job = self.co.job("ada", to_agent="dee")
        with mock.patch.object(self.service, "claim", side_effect=self.service.claim) as claim:
            entry = claim(1)[0]
        self.co.move("dee", job, "declined", reason="No time.")
        self.work(lambda *_: "nothing to add")
        turn = delivery.Turn(entry)
        self.worker._one(turn, entry)
        self.settle()
        self.assertEqual(self.provider.notes("dee"), [])
        self.assertEqual(self.states("dee")[0][2], "cancelled")

    def test_a_long_reply_arrives_whole(self):
        text = "\n\n".join(f"Paragraph {n} " + "word " * 300 for n in range(20))
        sent = self.service.post(self.me, "dee", "Tell me everything")
        self.work(lambda *_: text)
        self.settle()
        parts = [said for who, said in self.words(sent["thread"]) if who == "dee"]
        self.assertGreater(len(parts), 1)
        self.assertEqual("".join("\n\n".join(parts).split()), "".join(text.split()))
        huge = delivery.split("x" * 500000)
        self.assertEqual(len(huge), delivery.PARTS_MAX)
        self.assertIn("did not fit here", huge[-1])
        self.assertTrue(all(len(part) <= 12000 for part in huge))

    def test_every_other_reason(self):
        """Handover, takeover, question, approval, review, returned work, a wait that ends, a nudge: each reaches the right one."""
        service, ada, dee, eve = self.service, self.co.agent("ada"), self.co.agent("dee"), self.co.agent("eve")
        service.set_branch(self.me, "art", {"review": "other", "lead": "dee"})
        self.work(lambda agent, note, number: confirm(note, lead="Dee") if code_in(note) else "nothing to add")
        for agent in ("dee", "eve"):       # (both hear first that Dee leads the branch now)
            job = self.co.job("person", to_agent=agent)
            self.settle()
            self.co.move("person", job, "cancelled")

        def told(agent, *words):
            self.settle()
            note = self.provider.notes(agent)[-1]
            for text in words:
                self.assertIn(text.replace("#1", f"#{job['number']}"), note)
        job = self.co.working("dee")
        service.ask_about(dee, job["id"], "Which green?")
        told("ada", "Dee (a coworker, in Art) wrote to you.", "> Which green?", "Job #1")
        service.handoff(dee, job["id"], "eve", "You know paint.")
        told("eve", "would like to hand job #1 over to you", "> You know paint.", '"do": "answer_handoff"')
        service.answer_handoff(eve, job["id"], False, "Not today.")
        told("dee", "did not take over job #1, so it is still yours", "> Not today.")
        service.takeover(self.me, job["id"], "eve", note="Please finish it.")
        told("eve", "Job #1 is yours now. A person who runs this office moved it to you from Dee.", "> Please finish it.")
        asked = service.ask_human(eve, job["id"], "May I buy paint?", "20 euros")
        self.co.move("eve", job, "waiting", waiting={"kind": "approval", "on": asked["id"]})
        service.answer_approval(self.me, asked["id"], True, "Up to 30.")
        told("eve", "said yes to what you asked about job #1", "> May I buy paint?", "> Up to 30.", "nothing beyond it")
        service.nudge(self.me, job["id"], "How is it going?")
        told("eve", "would like to know how job #1 is going", "> How is it going?", '"state": "review"')
        job = self.co.working("eve")      # (dee had the other one before, so she does not check it)
        self.co.move("eve", job, "review", result="Green.")
        told("dee", "Eve (a coworker, in Art) finished job #1 and would like you to look it over", "> Green.")
        self.co.move("dee", job, "working", reason="The edges are missing.")
        told("eve", "looked at job #1 and gave it back to you", "> The edges are missing.")
        self.co.move("eve", job, "waiting", waiting={"kind": "agent", "on": "ada", "note": "The key to the shed"})
        service.post(ada, job["id"], "It is under the mat.")
        told("eve", "answered you about job #1", "> It is under the mat.")
        self.co.move("eve", job, "failed", reason="It rained.")
        told("ada", "could not finish job #1, which you had asked for", "> It rained.")
        self.assertNotIn("uncertain", [state for _a, _r, state, _e in self.states()])


class ReplyTest(AgentsCase):
    def test_a_bad_block_changes_nothing_and_is_answered_once(self):
        job = self.co.job("ada", to_agent="dee")
        bad = "Yes!\n```mvo-actions\n{\"actions\":[{\"do\":\"answer_work\",\"job\":\"%s\",\"answer\":\"accept\"}\n```" % job["id"]
        self.work(lambda agent, note, number: bad if number == 1 else block({"do": "answer_work", "job": job["id"], "answer": "accept"}))
        self.settle()
        self.assertEqual(self.state_of(job), "accepted")
        self.assertEqual(len(self.provider.calls), 2)
        self.assertIn("not valid JSON", self.provider.notes()[1])
        self.assertIn("Your message itself arrived.", self.provider.notes()[1])
        self.assertEqual(self.words(job["thread"]), [("dee", "Yes!")])
        self.assertEqual(self.states(), [("dee", "job_requested", "delivered", "")])

    def test_the_second_bad_block_goes_to_a_person(self):
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda *_: "Yes!\n```mvo-actions\nnope\n```")
        self.settle()
        self.assertEqual((len(self.provider.calls), self.state_of(job)), (2, "requested"))
        _agent, _reason, state, error = self.states()[0]
        self.assertEqual(state, "failed")
        self.assertIn("not valid JSON", error)
        self.assertEqual([need["kind"] for need in self.service.overview(self.me)["needs"]], ["delivery"])
        self.assertEqual(self.words(job["thread"]), [("dee", "Yes!")])     # (words around a correction are not posted again)

    def test_changing_its_mind_is_fine(self):
        self.co.job("ada", to_agent="dee")
        self.work(lambda agent, note, number: "```mvo-actions\nnope\n```" if number == 1 else "nothing to add")
        self.settle()
        self.assertEqual(self.states()[0][2:], ("delivered", ""))

    def test_what_worked_is_not_repeated(self):
        job = self.co.job("ada", to_agent="dee")
        first = block({"do": "answer_work", "job": job["id"], "answer": "accept"}, {"do": "update_work", "job": job["id"], "state": "done", "result": "x"},
                      {"do": "send_message", "to": "ada", "text": "Done!"})
        self.work(lambda agent, note, number: first if (agent, number) == ("dee", 1) else "nothing to add")
        self.settle()
        note = self.provider.notes("dee")[1]
        self.assertIn("Action 2 (update_work): This job is accepted, so it cannot become done.", note)
        self.assertIn("Already done, please do not repeat: answer_work.", note)
        self.assertIn("Not done: update_work, send_message.", note)
        self.assertEqual(self.state_of(job), "accepted")
        self.assertEqual(self.provider.notes("ada"), [])

    def test_a_correction_that_does_not_arrive_goes_to_a_person(self):
        self.co.job("ada", to_agent="dee")
        self.work(lambda agent, note, number: "```mvo-actions\nnope\n```" if number == 1 else down())
        self.settle()
        self.assertEqual(self.states()[0][2], "failed")
        self.assertIn("not running", self.states()[0][3])

    def test_a_message_that_cannot_be_posted_does_not_stop_the_block(self):
        job = self.co.job("ada", to_agent="dee")
        with mock.patch.object(self.service, "post", side_effect=OrgError(404, "not_found", "There is no such conversation.")):
            self.work(lambda *_: finish(job["id"]))
            self.until(lambda: self.state_of(job) == "done" and self.states("dee")[0][2] != "sending")
        self.assertEqual(self.states("dee")[0][2], "failed")
        self.assertIn("could not be posted", self.states("dee")[0][3])

    def test_a_busy_record_is_waited_for(self):
        job = self.co.job("ada", to_agent="dee")
        move, tries = self.service.move_job, []

        def busy(*args, **kwargs):
            tries.append(1)
            if len(tries) < 3:
                raise OrgError(503, "busy", "The organization's record is busy.")
            return move(*args, **kwargs)
        with mock.patch.object(self.service, "move_job", side_effect=busy), mock.patch("office_org.actions.OFFICE_WAIT_SEC", (0.01, 0.01, 0.01)):
            self.work(lambda agent, *_: finish(job["id"]) if agent == "dee" else "nothing to add")
            self.settle()
        self.assertEqual((self.state_of(job), self.states("dee")[0][2]), ("done", "delivered"))


class StandingTest(AgentsCase):
    """A turn that leaves its job where it was is followed by one question, and by nothing else."""

    def assertAsked(self, times, agent="dee"):
        self.settle()
        self.co.clock.now += 100000
        time.sleep(0.03)
        self.settle()
        self.assertEqual((len(self.provider.notes(agent)), len(self.provider.questions(agent))), (1, times))
        self.assertEqual(self.provider.twice, [])

    def only(self, agent="dee"):
        """(state, error) of the agent's one turn."""
        rows = {row[2:] for row in self.states(agent) if row[2] != "cancelled"}
        self.assertEqual(len(rows), 1, rows)
        return rows.pop()

    def test_a_silent_job_is_asked_about_once_and_can_be_settled(self):
        job = self.co.job("ada", to_agent="dee", title="Paint the door")
        self.work(lambda agent, note, number: finish(job["id"], "Green.") if is_question(note) else "Sure, I will!" if agent == "dee" else "nothing to add")
        self.assertAsked(1)
        question = self.provider.questions()[0]
        for words in ("where job #1 stands. It is yours", "> Job #1: Paint the door", f'"job": "{job["id"]}", "answer": "accept"',
                      "the conversation of job #1"):
            self.assertIn(words, question)
        self.assertEqual((self.only(), self.state_of(job)), (("delivered", ""), "done"))
        self.assertEqual(self.words(job["thread"]), [("dee", "Sure, I will!"), ("dee", "On it.")])
        self.assertEqual({label for agent, _note, label in self.provider.calls if agent == "dee"}, {"Company job #1"})

    def test_the_example_itself_would_work(self):
        """An agent that did the work and only said so in words can answer with the very block it was shown."""
        jobs = [self.co.job("ada", to_agent="dee"), self.co.job("ada", to_agent="dee")]
        self.co.move("dee", jobs[1], "accepted")
        self.work(lambda agent, note, number: re.search(r"```mvo-actions\n.*?\n```", note, re.S)[0] if is_question(note) else "Here it is: green.")
        self.assertAsked(1)
        self.assertEqual(([self.state_of(job) for job in jobs], self.only()), (["done", "done"], ("delivered", "")))

    def test_silent_again_is_the_end_of_it(self):
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda *_: "nothing to add")
        self.assertAsked(1)
        self.assertEqual((self.only(), self.state_of(job)), (("delivered", ""), "requested"))

    def test_two_silent_jobs_are_one_question(self):
        jobs = [self.co.job("ada", to_agent="dee", title=title) for title in ("Paint the door", "Oil the hinge", "Sweep")]

        def script(agent, note, number):
            if is_question(note):
                return block({"do": "answer_work", "job": jobs[0]["id"], "answer": "accept"},
                             {"do": "answer_work", "job": jobs[2]["id"], "answer": "decline", "note": "No broom."})
            return block({"do": "answer_work", "job": jobs[1]["id"], "answer": "accept"}) if agent == "dee" else "nothing to add"
        self.work(script)
        self.assertAsked(1)
        question = self.provider.questions()[0]
        for words in ("where jobs #1 and #3 stand. They are yours", "> Job #1: Paint the door", "> Job #3: Sweep"):
            self.assertIn(words, question)
        self.assertNotIn("#2", question)
        self.assertEqual([self.state_of(job) for job in jobs], ["accepted", "accepted", "declined"])

    def test_whatever_it_did_about_the_job_by_any_way_is_enough(self):
        """Moved, asked back, asked a person, offered: by HTTP or MCP during the turn, or in the block at its end."""
        acts = {"accept": ("answer_work", {"answer": "accept"}), "ask back": ("answer_work", {"answer": "ask", "note": "Which green?"}),
                "ask a person": ("ask_person", {"title": "May I buy paint?"}), "decline": ("answer_work", {"answer": "decline", "note": "No time."})}
        self.work()
        for way in ("http", "mcp", "block"):
            for what, (tool, args) in acts.items():
                with self.subTest(way=way, what=what):
                    job = self.co.job("ada", to_agent="dee", title=f"{way} {what}")
                    self.provider.calls.clear()
                    call = {**args, "job": job["id"]}

                    def script(agent, note, number):
                        if agent != "dee":
                            return "nothing to add"
                        if way == "block":
                            return "Hm.\n" + block({"do": tool, **call})
                        actor = model.agent_actor("dee", way)
                        if way == "http":
                            self.worker.toolbox.http(actor, tool, call)
                        else:
                            mcp.answer(self.worker.toolbox, actor, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                                                     "params": {"name": tool, "arguments": call}}, {})
                        return "Hm."
                    self.provider.script = script
                    self.until(lambda: self.provider.notes("dee"))
                    self.assertAsked(0)

    def test_a_handover_is_enough(self):
        job = self.co.working("dee")
        self.service.nudge(self.me, job["id"], "How is it going?")
        self.work(lambda agent, note, number: block({"do": "hand_off", "job": job["id"], "to": "eve"}) if agent == "dee" else "nothing to add")
        self.assertAsked(0)

    def test_words_alone_are_not(self):
        """Not in the reply, and not from somebody else."""
        job = self.co.job("ada", to_agent="dee")

        def script(agent, note, number):
            if not is_question(note) and agent == "dee":
                self.service.post(self.co.agent("ada"), job["id"], "Are you there?")
                self.service.post(self.me, job["id"], "Hello?")
            return "I am looking into it."
        self.work(script)
        self.until(lambda: self.provider.questions("dee"))
        self.settle()

    def test_still_working_is_an_answer(self):
        job = self.co.working("dee")
        self.service.nudge(self.me, job["id"], "How is it going?")
        still = {"do": "update_work", "job": f"#{job['number']}", "state": "working", "note": "The second coat is drying."}
        self.work(lambda agent, note, number: block(still) if is_question(note) else "Fine!")
        self.assertAsked(1)
        self.assertIn('"state": "done"', self.provider.questions()[0])
        self.assertEqual((self.only(), self.state_of(job)), (("delivered", ""), "working"))
        self.assertEqual(self.words(job["thread"])[1:], [("dee", "Fine!")])
        said = [row["data"] for row in self.service.job_events(self.me, job["id"])["events"] if row["type"] == "org.job"][-1]
        self.assertEqual((said["change"], said["from"], said["to"], said["reason"]), ("progress", "working", "working", "The second coat is drying."))

    def test_saying_so_at_once_needs_no_question(self):
        job = self.co.working("dee")
        self.service.nudge(self.me, job["id"], "How is it going?")
        self.work(lambda *_: "Fine!\n" + block({"do": "update_work", "job": job["id"], "state": "working"}))
        self.assertAsked(0)
        self.assertEqual(self.only(), ("delivered", ""))

    def test_working_again_after_another_move_is_a_move(self):
        job = self.co.working("dee")
        self.service.nudge(self.me, job["id"], "How is it going?")
        self.work(lambda *_: block({"do": "update_work", "job": job["id"], "state": "waiting", "waiting_kind": "human"},
                                   {"do": "update_work", "job": job["id"], "state": "working"}))
        self.assertAsked(0)
        moves = [row["data"]["to"] for row in self.service.job_events(self.me, job["id"])["events"] if row["type"] == "org.job"]
        self.assertEqual(moves[-2:], ["waiting", "working"])

    def test_words_of_the_answer_go_to_the_job_and_wake_nobody(self):
        job = self.co.job("ada", to_agent="dee")
        direct = self.service.post(self.me, "dee", "Hello")
        self.work(lambda agent, note, number: "I start tomorrow." if is_question(note) else "Hi!")
        self.assertAsked(1)
        self.assertEqual(self.words(job["thread"]), [("dee", "I start tomorrow.")])
        self.assertEqual(self.words(direct["thread"])[-1], ("dee", "Hi!"))
        self.assertEqual(self.provider.notes("ada"), [])

    def part(self, whole, title="Buy paint", to="eve"):
        return self.service.request_job(self.co.agent("dee"), {"title": title, "goal": "g", "to_agent": to, "parent": whole["id"]})

    def finish_part(self, part, state="done"):
        self.co.move("eve", part, "accepted")
        self.co.move("eve", part, "working")
        self.co.move("eve", part, state, **({"result": "Bought."} if state == "done" else {"reason": "The shop is closed."}))

    def clear_wakes(self):
        with self.co.store.write() as tx:
            tx.run("UPDATE delivery SET state = 'cancelled' WHERE state = 'queued'")

    def test_the_end_of_a_part_is_about_the_whole_job(self):
        for state, words in (("done", "finished job"), ("failed", "could not finish job")):
            with self.subTest(state=state):
                self.provider.calls.clear()
                whole = self.co.working("dee")
                parts = [self.part(whole), self.part(whole, "Buy brushes")]
                self.clear_wakes()
                for part in parts:
                    self.finish_part(part, state)
                self.work(lambda agent, note, number: "Good to know." if agent == "dee" else "nothing to add")
                self.assertAsked(1)
                note, question = self.provider.notes("dee")[0], self.provider.questions("dee")[0]
                self.assertIn(words, note)
                self.assertIn(f"It was a part of job #{whole['number']}, which is yours", note)
                self.assertIn(f"say where job #{whole['number']} stands now", note)
                self.assertIn(f"where job #{whole['number']} stands. It is yours", question)       # (one job, however many parts)
                self.assertNotIn(f"#{parts[0]['number']}:", question)
                self.close_worker()

    def test_a_part_whose_whole_job_moved_or_is_not_its_own_to_move(self):
        def settled(whole):
            self.co.move("dee", whole, "waiting", waiting={"kind": "human"})

        def taken(whole):
            self.service.takeover(self.me, whole["id"], "cy")
        for change in (settled, taken, None):
            with self.subTest(change=change and change.__name__):
                self.provider.calls.clear()
                whole = self.co.working("dee")
                part = self.part(whole)
                if change:
                    change(whole)
                self.clear_wakes()
                self.finish_part(part)
                self.work(lambda agent, note, number: "Good to know." if change else
                          block({"do": "update_work", "job": whole["id"], "state": "done", "result": "All done."}))
                self.assertAsked(0)
                self.assertEqual("It was a part of" in self.provider.notes("dee")[0], change is None)
                self.close_worker()

    def test_never_together_with_a_correction(self):
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda agent, note, number: "```mvo-actions\nnope\n```" if number == 1 else "nothing to add")
        self.settle()
        self.assertEqual((len(self.provider.calls), self.provider.questions(), self.state_of(job)), (2, [], "requested"))

    def test_not_after_a_stop(self):
        self.co.job("ada", to_agent="dee")
        self.work(lambda *_: {"ok": False, "error": "stopped", "code": "stopped", "runId": "r", "sent": True, "uncertain": False})
        self.settle()
        self.assertEqual((len(self.provider.calls), self.only()[0]), (1, "failed"))

    def test_not_when_paused_meanwhile(self):
        for pause, go_on in ((lambda: self.service.pause(self.me, True), lambda: self.service.pause(self.me, False)),
                             (lambda: self.service.set_member(self.me, "dee", {"paused": True}),
                              lambda: self.service.set_member(self.me, "dee", {"paused": False}))):
            with self.subTest():
                self.provider.calls.clear()
                self.co.job("person", to_agent="dee")
                self.work(lambda *_: (pause(), "Sure!")[1])
                self.until(lambda: self.states("dee")[-1][2] == "delivered")
                go_on()
                self.assertAsked(0)
                self.assertEqual(self.states("dee")[-1][3], "")
                self.close_worker()

    def test_not_when_the_next_step_is_somebody_elses(self):
        offered, asked = self.co.working("dee"), self.co.working("dee")
        self.service.handoff(self.co.agent("dee"), offered["id"], "cy")
        self.service.ask_human(self.co.agent("dee"), asked["id"], "May I?")
        for job in (offered, asked):
            self.service.nudge(self.me, job["id"], "How is it going?")
        self.work()
        self.assertAsked(0)

    def test_not_about_somebody_elses_job(self):
        job = self.co.working("ada", by="person")
        self.service.post(self.me, job["thread"], "What do you think, @dee?")
        self.work()
        self.assertAsked(0)

    def test_nothing_that_happens_to_the_question_changes_the_delivery(self):
        cases = {"The provider is not running.": down(), "The answer was lost.": lost(), "RuntimeError": RuntimeError("boom"),
                 "The model refused.": {"ok": False, "error": "The model refused.", "runId": "r", "sent": True, "uncertain": False},
                 "It was stopped": {"ok": False, "error": "x", "code": "stopped", "runId": "r", "sent": True, "uncertain": False},
                 "TypeError": ["not a dict"], "not valid JSON": "```mvo-actions\nnope\n```",
                 "cannot become done": block({"do": "update_work", "job": "1", "state": "done", "result": "x"})}
        for words, answer in cases.items():
            with self.subTest(words=words):
                self.provider.calls.clear()
                job = self.co.job("person", to_agent="dee")
                if isinstance(answer, str):
                    answer = answer.replace('"1"', f'"{job["id"]}"')
                self.work(lambda agent, note, number: answer if is_question(note) else "Sure!")
                self.assertAsked(1)
                _agent, _reason, state, error = self.states("dee")[-1]
                self.assertEqual(state, "delivered")
                self.assertIn(words, error)
                self.assertIn(f"job #{job['number']} stands", error)
                self.assertEqual(self.service.deliveries(self.me, "uncertain")["deliveries"] + self.service.deliveries(self.me, "failed")["deliveries"], [])
                self.close_worker()

    def test_a_record_that_cannot_note_the_question_gets_none(self):
        self.co.job("ada", to_agent="dee")
        mark = self.service.mark

        def full(ids, state, run_id=None, error=None, not_before=None):
            if error == delivery.ASKING:
                raise OrgError(503, "not_saved", "The office could not save this: disk full.")
            return mark(ids, state, run_id, error, not_before)
        with mock.patch.object(self.service, "mark", side_effect=full), mock.patch("office_org.actions.OFFICE_WAIT_SEC", ()):
            self.work()
            self.assertAsked(0)
        self.assertEqual(self.only()[0], "delivered")
        self.assertIn("disk full", self.only()[1])

    def test_the_answers_of_note_and_question_do_not_mix(self):
        """Both blocks have an action 1: neither is taken for a repetition of the other."""
        job = self.co.job("ada", to_agent="dee")
        self.work(lambda agent, note, number: block({"do": "answer_work", "job": job["id"], "answer": "accept"}) if is_question(note) else
                  "Same words.\n" + block({"do": "remember", "kind": "fact", "text": "Doors are green."}))
        self.assertAsked(1)
        self.assertEqual((self.state_of(job), len(self.service.recall(self.me)["memory"])), ("accepted", 1))

    def test_it_is_part_of_the_turn(self):
        """It is no wake of its own: an hour with room for two turns takes two notes, each with its question."""
        self.set_limit(wakesPerHour=2)
        for title in ("one", "two", "three"):
            self.co.job("person", to_agent="dee", title=title)
            if self.worker is None:
                self.work()
            self.settle()
        self.assertEqual((len(self.provider.notes("dee")), len(self.provider.questions("dee"))), (2, 2))
        with self.co.store.read() as tx:
            self.assertEqual([row["held"] for row in tx.rows("delivery", "WHERE agent = 'dee' AND state = 'queued'")], ["hour_limit"])

    def test_what_comes_in_while_it_is_open_waits(self):
        self.co.job("ada", to_agent="dee")
        gate, asked = threading.Event(), threading.Event()

        def script(agent, note, number):
            if is_question(note):
                asked.set()
                gate.wait(10)
            return "nothing to add"
        self.work(script)
        self.assertTrue(asked.wait(10))
        row = self.service.pending("dee")[0]
        self.assertEqual((row["state"], row["error"], row["run_id"]), ("sending", delivery.ASKING, "run-dee-1"))
        self.service.post(self.me, "dee", "Hello")
        time.sleep(0.05)
        self.assertEqual(len(self.provider.calls), 2)
        gate.set()
        self.settle()
        self.assertEqual((len(self.provider.notes("dee")), self.provider.twice), (2, []))

    def test_both_together_keep_the_time_limit(self):
        self.co.job("ada", to_agent="dee")
        ask = delivery.Worker._ask_where
        with mock.patch.object(delivery.Worker, "_ask_where", lambda self_, turn, note, seconds, began: ask(self_, turn, note, seconds, began - 600)):
            self.work()
            self.assertAsked(1)
        whole, rest = self.provider.timeouts[:2]
        self.assertLessEqual(rest, whole - 600)
        self.close_worker()
        self.provider.calls.clear()
        self.co.job("person", to_agent="dee")
        with mock.patch.object(delivery.Worker, "_ask_where", lambda self_, turn, note, seconds, began: ask(self_, turn, note, seconds, began - seconds + 5)):
            self.work()
            self.assertAsked(0)

    def test_closing_while_it_is_open(self):
        job = self.co.job("ada", to_agent="dee")
        gate, asked = threading.Event(), threading.Event()

        def script(agent, note, number):
            if is_question(note):
                asked.set()
                gate.wait(10)
                return finish(job["id"])
            return "Sure!"
        self.work(script)
        self.assertTrue(asked.wait(10))
        self.worker.stop(wait=0.05)
        self.assertEqual(self.only(), ("delivered", delivery.ASKED_AND_CLOSED))
        gate.set()
        self.until(lambda: not self.worker.turns())
        self.assertEqual((self.only()[0], self.state_of(job)), ("delivered", "requested"))


class HonestyTest(AgentsCase):
    def test_a_provider_that_is_down_is_tried_again_later(self):
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda agent, note, number: down() if number < 3 else "Hi!")
        self.settle()
        self.assertEqual(self.states(), [("dee", "direct", "queued", "The provider is not running.")])
        self.assertEqual(len(self.provider.calls), 1)
        self.co.clock.now += delivery.RETRY_SEC[0] + 1
        self.until(lambda: len(self.provider.calls) == 2)
        self.settle()
        self.co.clock.now += delivery.RETRY_SEC[0] + 1        # (the second wait is longer)
        time.sleep(0.05)
        self.assertEqual(len(self.provider.calls), 2)
        self.co.clock.now += delivery.RETRY_SEC[1]
        self.until(lambda: len(self.provider.calls) == 3)
        self.settle()
        self.assertEqual(self.states()[0][2], "delivered")

    def test_what_waits_goes_out_as_soon_as_the_agent_is_back(self):
        """The waits between tries grow to half an hour. They are for a provider that stays away, not for one that is back."""
        away = True
        rows = self.co.roster.call
        self.co.space.service.call = lambda name, *args, **more: [
            {**row, "available": not (away and row["key"] == "dee")} for row in rows(name, *args, **more)] if name == "roster_rows" else rows(name, *args, **more)
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda agent, note, number: down() if away else "Hi!")
        for number, wait in enumerate(delivery.RETRY_SEC[:4], 1):
            self.until(lambda number=number: len(self.provider.calls) == number)
            self.settle()
            if number < 4:
                self.co.clock.now += wait + 1
        time.sleep(0.05)
        self.assertEqual((len(self.provider.calls), self.states()[0][2]), (4, "queued"))      # (ten minutes from now)
        away = False
        self.until(lambda: self.states()[0][2] == "delivered")
        self.assertEqual(len(self.provider.calls), 5)

    def test_it_gives_up_and_says_so(self):
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda *_: down())
        for number in range(1, delivery.ATTEMPTS_MAX + 1):
            self.until(lambda: len(self.provider.calls) == number)
            self.settle()
            self.co.clock.now += 3600
        time.sleep(0.05)
        self.assertEqual(len(self.provider.calls), delivery.ATTEMPTS_MAX)
        self.assertEqual(self.states()[0][2], "failed")
        self.assertIn("tried 6 times", self.states()[0][3])

    def test_what_may_have_arrived_is_never_sent_again(self):
        for case in (lost(), {**lost(), "runId": "run-x"}, RuntimeError("boom"), {"ok": False, "uncertain": True}, ["not a dict"]):
            with self.subTest(case=case):
                self.provider.calls.clear()
                message = self.service.post(self.me, "dee", f"Hello {case!r}"[:200])
                self.work(lambda *_: case)
                self.until(lambda: self.states()[-1][2] not in ("queued", "sending"))
                self.co.clock.now += 100000
                time.sleep(0.05)
                self.assertEqual(self.states()[-1][2], "uncertain")
                self.assertLessEqual(len(self.provider.calls), 1)
                self.close_worker()
                self.work(lambda *_: "nothing to add")          # (a restart does not send it either)
                time.sleep(0.05)
                self.assertLessEqual(len(self.provider.calls), 1)
                self.assertEqual(self.states()[-1][2], "uncertain")
                self.close_worker()
                self.assertTrue(message["id"])

    def test_a_person_settles_it(self):
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda agent, note, number: lost() if number == 1 else "Hi!")
        self.settle()
        ident = self.service.deliveries(self.me, "uncertain")["deliveries"][0]["id"]
        self.service.resolve_delivery(self.me, ident, "resend")
        self.settle()
        self.assertEqual((len(self.provider.calls), self.states()[0][2]), (2, "delivered"))

    def test_a_run_that_failed_is_a_failure(self):
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda *_: {"ok": False, "error": "The model refused.", "runId": "run-1", "sent": True, "uncertain": False})
        self.settle()
        self.assertEqual(self.states(), [("dee", "direct", "failed", "The model refused.")])

    def test_without_a_provider_nothing_is_claimed(self):
        self.service.post(self.me, "dee", "Hello")
        self.provider = None
        self.worker = delivery.Worker(self.service, None)
        self.worker.start()
        time.sleep(0.05)
        self.worker.stop()
        self.worker = None
        self.assertEqual(self.states(), [("dee", "direct", "queued", "")])

    def test_the_run_is_noted_while_it_is_under_way(self):
        self.provider.hold = threading.Event()
        self.service.post(self.me, "dee", "Hello")
        self.work()
        self.provider.accepted.acquire(timeout=10)
        row = self.service.pending("dee")[0]
        self.assertEqual((row["state"], row["run_id"]), ("sending", "run-dee-1"))
        self.assertEqual(self.worker.turns()[0].run, "run-dee-1")

    def test_an_end_that_cannot_be_written_down_is_tried_again(self):
        mark, tries = self.service.mark, []

        def full(ids, state, **more):
            if state == "delivered" and len(tries) < 3:
                tries.append(state)
                raise OrgError(503, "not_saved", "The office could not save this: disk full.")
            return mark(ids, state, **more)
        self.service.post(self.me, "dee", "Hello")
        with mock.patch.object(self.service, "mark", side_effect=full):
            self.work()
            self.until(lambda: self.states()[0][2] == "delivered")
        self.assertEqual((len(tries), len(self.provider.calls)), (3, 1))


class CrowdTest(AgentsCase):
    def setUp(self):
        homes = {f"agent-{n:02d}": f"team-{n % 5}" for n in range(50)}
        with mock.patch("test_org_core_lib.Roster", lambda: Roster(homes)):
            super().setUp()
        self.agents = list(homes)
        self.set_limit(wakesPerHour=1000, wakesPerDay=10000)
        for team in range(5):
            self.service.set_branch(self.me, f"team-{team}", {"limits": {"wakesPerHour": 1000, "wakesPerDay": 10000}})

    def test_fifty_agents_at_once(self):
        self.service.set_settings(self.me, {"turnsAtOnce": 8})
        jobs = {agent: self.co.job("person", to_agent=agent) for agent in self.agents}

        def script(agent, note, number):
            time.sleep(0.005)
            return finish(jobs[agent]["id"], f"by {agent}")
        self.work(script)
        self.settle()
        self.assertEqual(sorted(call[0] for call in self.provider.calls), self.agents)      # (each exactly once)
        self.assertEqual(self.provider.twice, [])
        self.assertLessEqual(self.provider.most, 8)
        self.assertGreater(self.provider.most, 1)
        for agent, job in jobs.items():
            seen = self.service.job(self.me, job["id"])
            self.assertEqual((seen["state"], seen["owner"], seen["result"]), ("done", agent, f"by {agent}"))

    def test_nobody_waits_behind_a_busy_one(self):
        self.service.set_settings(self.me, {"turnsAtOnce": 1})
        for number in range(30):
            self.service.post(self.me, "agent-00", f"hey {number}")
        for agent in self.agents[1:10]:
            self.service.post(self.me, agent, "hello")

        def script(agent, note, number):
            if agent == "agent-00":
                self.service.post(self.me, "agent-00", f"more {number}")
            return "nothing to add"
        self.work(script)
        self.until(lambda: len({call[0] for call in self.provider.calls}) == 10)
        order = [call[0] for call in self.provider.calls]
        self.assertLessEqual(order[:max(order.index(agent) for agent in self.agents[1:10]) + 1].count("agent-00"), 2)


class GuardTest(AgentsCase):
    def test_two_agents_do_not_go_on_forever(self):
        self.set_limit(turnsPerThread=6)
        first = self.service.post(self.co.agent("ada"), "dee", "Hi Dee")
        self.work(lambda agent, note, number: f"Interesting! {agent} {number}")
        self.settle()
        self.assertEqual(len(self.provider.calls), 6)
        self.assertEqual([row["kind"] for row in self.service.approvals(self.me)["approvals"]], ["thread"])
        self.co.clock.now += 3600
        time.sleep(0.05)
        self.assertEqual(len(self.provider.calls), 6)
        self.service.post(self.me, first["thread"], "Go on, but come to a decision.")      # (a person's word starts the count again)
        self.settle()
        self.assertGreater(len(self.provider.calls), 6)
        self.assertLessEqual(len(self.provider.calls), 13)

    def test_not_by_changing_the_conversation_either(self):
        self.set_limit(turnsPerThread=5)
        jobs = [self.co.working("dee", by="ada") for _ in range(4)]
        self.settle_wakes()

        def script(agent, note, number):
            other = "ada" if agent == "dee" else "dee"
            return block({"do": "send_message", "thread": jobs[number % 4]["thread"], "text": f"Ping {agent} {number}", "mentions": [other]})
        self.service.post(self.co.agent("ada"), "dee", "Start")
        self.work(script)
        self.settle()
        self.assertLessEqual(len(self.provider.notes()), 5)
        self.assertIn("pair", [row["kind"] for row in self.service.approvals(self.me)["approvals"]])

    def settle_wakes(self):
        with self.co.store.write() as tx:
            tx.run("UPDATE delivery SET state = 'cancelled' WHERE state = 'queued'")

    def test_the_same_words_again_wake_nobody(self):
        self.service.post(self.co.agent("ada"), "dee", "Hi")
        self.work(lambda *_: "OK!")
        self.settle()
        self.assertLessEqual(len(self.provider.calls), 4)

    def test_only_invited_agents_are_ever_reached(self):
        self.service.set_member(self.me, "eve", {"invited": False})
        self.service.post(self.me, "art", "Hello @eve and @dee")
        self.work()
        self.settle()
        self.assertEqual({agent for agent, _note, _label in self.provider.calls}, {"dee"})


class PauseTest(AgentsCase):
    def test_pause_in_the_middle_loses_nothing(self):
        self.provider.hold = threading.Event()
        self.service.set_settings(self.me, {"turnsAtOnce": 2})
        agents = ("ada", "ben", "cy", "dee", "eve")
        for agent in agents:
            self.service.post(self.me, agent, f"Hello {agent}")
        self.work(lambda agent, *_: f"Hi from {agent}")
        self.provider.accepted.acquire(timeout=10)
        self.provider.accepted.acquire(timeout=10)
        self.service.pause(self.me, True)
        self.provider.hold.set()
        self.until(lambda: not self.worker.turns())
        time.sleep(0.05)
        self.assertEqual(len(self.provider.calls), 2)
        self.assertEqual(sorted(state for _a, _r, state, _e in self.states()), ["delivered"] * 2 + ["queued"] * 3)
        self.service.pause(self.me, False)
        self.settle()
        self.assertEqual(sorted(agent for agent, _note, _label in self.provider.calls), sorted(agents))
        self.assertEqual({state for _a, _r, state, _e in self.states()}, {"delivered"})

    def test_pause_between_claim_and_note(self):
        self.service.post(self.me, "dee", "Hello")
        write = delivery.Briefing.write

        def slow(briefing, agent, rows):
            self.service.pause(self.me, True)
            return write(briefing, agent, rows)
        with mock.patch.object(delivery.Briefing, "write", slow):
            self.work()
            self.until(lambda: self.service.settings(self.me)["company"]["paused"] and not self.worker.turns())
        self.assertEqual((self.provider.calls, self.states()[0][2]), ([], "queued"))
        self.service.pause(self.me, False)
        self.settle()
        self.assertEqual((len(self.provider.calls), self.states()[0][2]), (1, "delivered"))

    def test_one_paused_agent(self):
        self.service.set_member(self.me, "dee", {"paused": True})
        self.service.post(self.me, "dee", "Hello")
        self.service.post(self.me, "eve", "Hello")
        self.work()
        self.until(lambda: self.states("eve")[0][2] == "delivered")
        self.assertEqual(self.states("dee")[0][2], "queued")
        self.service.set_member(self.me, "dee", {"paused": False})
        self.settle()
        self.assertEqual(self.states("dee")[0][2], "delivered")

    def test_stopping_turns_under_way(self):
        self.provider.hold = threading.Event()
        self.service.post(self.me, "dee", "Hello")
        stopped = {"ok": False, "error": "stopped", "code": "stopped", "runId": "run-dee-1", "sent": True, "uncertain": False}
        self.work(lambda *_: stopped)
        self.provider.accepted.acquire(timeout=10)
        self.assertEqual([row["stopped"] for row in self.service.pause(self.me, True, stop_running=True)["running"]], [True])
        self.assertEqual(self.co.roster.interrupted, ["run-dee-1"])
        self.provider.hold.set()
        self.settle()
        self.assertEqual(self.states()[0][2:], ("failed", "It was stopped while the agent was working on it."))
        self.provider.script = lambda *_: "Hi!"
        self.service.pause(self.me, False)
        self.service.resolve_delivery(self.me, self.service.overview(self.me)["needs"][0]["id"], "resend")
        self.settle()
        self.assertEqual(self.states()[0][2], "delivered")

    def test_a_job_taken_over_while_somebody_works_on_it(self):
        self.provider.hold = threading.Event()
        job = self.co.job("ada", to_agent="dee")
        stopped = {"ok": False, "error": "stopped", "code": "stopped", "runId": "run-dee-1", "sent": True, "uncertain": False}
        self.work(lambda agent, *_: stopped if agent == "dee" else finish(job["id"]) if agent == "eve" else "nothing to add")
        self.provider.accepted.acquire(timeout=10)
        self.service.takeover(self.me, job["id"], "eve")
        self.assertEqual(self.co.roster.interrupted, ["run-dee-1"])
        self.provider.hold.set()
        self.settle()
        self.assertEqual((self.states("dee")[0][2], self.state_of(job)), ("cancelled", "done"))
        self.assertEqual(self.service.overview(self.me)["needs"], [])
        self.assertIn("is asking for your help with job #1", self.provider.notes("eve")[0])

    def test_a_stop_nobody_confirms_is_uncertain(self):
        self.provider.hold = threading.Event()
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda *_: {**lost("The agent did not confirm that it stopped"), "runId": "run-dee-1"})
        self.provider.accepted.acquire(timeout=10)
        self.service.pause(self.me, True, stop_running=True)
        self.assertEqual(self.co.roster.interrupted, ["run-dee-1"])
        self.provider.hold.set()
        self.settle()
        self.assertEqual(self.states()[0][2], "uncertain")


class ClosingTest(AgentsCase):
    def test_a_turn_that_ends_in_time_is_kept(self):
        self.provider.hold = threading.Event()
        sent = self.service.post(self.me, "dee", "Hello")
        self.work(lambda *_: "Hi!")
        self.provider.accepted.acquire(timeout=10)
        threading.Timer(0.1, self.provider.hold.set).start()
        self.worker.stop(wait=5)
        self.assertEqual(self.states()[0][2], "delivered")
        self.assertEqual(len(self.words(sent["thread"])), 2)

    def test_one_that_does_not_is_uncertain_whatever_comes_later(self):
        self.provider.hold = threading.Event()
        self.service.post(self.me, "dee", "Hello")
        self.work(lambda *_: "Hi!")
        self.provider.accepted.acquire(timeout=10)
        started = time.monotonic()
        self.worker.stop(wait=0.1)
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(self.states()[0][2:], ("uncertain", delivery.OFFICE_CLOSED))
        self.provider.hold.set()
        self.until(lambda: not self.worker.turns())
        self.assertEqual(self.states()[0][2], "uncertain")

    def test_an_answer_after_closing_is_not_used(self):
        """It is written down as uncertain by then: using it as well would do the work twice when a person sends it again."""
        self.provider.hold = threading.Event()
        job, log = self.co.job("ada", to_agent="dee"), io.StringIO()
        self.work(lambda *_: finish(job["id"]))
        self.provider.accepted.acquire(timeout=10)
        self.worker.stop(wait=0.05)
        with contextlib.redirect_stdout(log):
            self.provider.hold.set()
            self.until(lambda: not self.worker.turns())
        self.assertEqual((self.states()[0][2], self.state_of(job), self.words(job["thread"])), ("uncertain", "requested", []))
        self.assertEqual(log.getvalue(), "")

    def test_closing_while_an_answer_is_carried_out(self):
        """What was written down at the end stands: the turn does not write a second ending over it."""
        self.service.post(self.me, "dee", "Hello")
        post, inside, gate = self.service.post, threading.Event(), threading.Event()

        def slow(*args, **kwargs):
            inside.set()
            gate.wait(10)
            return post(*args, **kwargs)
        self.work(lambda *_: "Hi!")
        with mock.patch.object(self.service, "post", side_effect=slow):
            self.assertTrue(inside.wait(10))
            self.worker.stop(wait=0.05)
            gate.set()
            self.until(lambda: not self.worker.turns())
        self.assertEqual(self.states()[0][2:], ("uncertain", delivery.OFFICE_CLOSED))

    def test_nothing_starts_after_closing(self):
        self.work()
        self.worker.stop()
        self.service.post(self.me, "dee", "Hello")
        time.sleep(0.05)
        self.assertEqual((self.provider.calls, self.states()[0][2]), ([], "queued"))


class RestartTest(AgentsCase):
    def under_way(self, run="run-dee-1"):
        """A turn the last process never finished."""
        self.job = self.co.job("ada", to_agent="dee")
        entry = self.service.claim(1)[0]
        ids = [row["id"] for row in entry["deliveries"]]
        if run:
            self.service.mark(ids, "sending", run_id=run)

    def test_uncertain_without_word_from_the_provider(self):
        self.under_way()
        self.work()
        self.settle()
        self.assertEqual((self.states("dee")[0][2], self.provider.calls), ("uncertain", []))

    def test_an_answer_the_provider_still_has_is_used_once(self):
        self.under_way()
        answer = {"ok": True, "reply": finish(self.job["id"], "Green."), "runId": "run-dee-1", "uncertain": False}
        self.work(find_run=lambda run: answer if run == "run-dee-1" else None)
        self.until(lambda: self.states("dee")[0][2] == "delivered")
        self.assertEqual((self.state_of(self.job), self.provider.notes("dee")), ("done", []))
        self.assertEqual(self.words(self.job["thread"]), [("dee", "On it.")])

    def test_what_the_provider_cannot_say_stays_uncertain(self):
        for answer in (None, {"ok": False, "uncertain": True}, RuntimeError("down")):
            with self.subTest(answer=answer):
                self.under_way()

                def find(run):
                    if isinstance(answer, Exception):
                        raise answer
                    return answer
                self.work(find_run=find)
                self.until(lambda: self.states("dee")[-1][2] == "uncertain")
                self.close_worker()

    def test_no_run_no_question(self):
        self.under_way(run=None)
        asked = []
        self.work(find_run=asked.append)
        self.until(lambda: self.states("dee")[0][2] == "uncertain")
        self.assertEqual(asked, [])


class StartTest(AgentsCase):
    def test_the_package_starts_and_stops_it(self):
        class Ctx:
            service = self.service
            actions = {}
            fn = staticmethod({"agent_turn": self.provider}.get)
            call = staticmethod(lambda name, default=None: "1.2.3" if name == "office_version" else default)
        self.service.post(self.me, "dee", "Hello")
        worker = delivery.start(Ctx)
        try:
            self.assertIs(delivery.start(Ctx), worker)
            self.until(lambda: self.states()[0][2] == "delivered")
            self.assertEqual(Ctx.actions["agent_tool"](model.agent_actor("dee", "http"), "look_around", {})["you"]["key"], "dee")
            status, body, _headers = Ctx.actions["mcp"](model.agent_actor("dee", "mcp"), {"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                                        "params": {"protocolVersion": "2025-11-25"}}, {})
            self.assertEqual((status, body["result"]["serverInfo"]["version"]), (200, "1.2.3"))
        finally:
            delivery.stop()
        self.assertIsNone(delivery._WORKER)


if __name__ == "__main__":
    unittest.main()
