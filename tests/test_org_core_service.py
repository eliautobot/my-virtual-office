"""Organization layer, every operation: ownership, visibility, versions, repeats, reviews, questions, playbooks, search."""

import io
import unittest

from test_org_core_lib import CompanyCase, model, together
from test_org_core_store import check_record


class JobTest(CompanyCase):
    def test_a_job_from_request_to_result(self):
        job = self.co.job("ada", to_agent="dee", goal="Blue.", done_when="Dry.", duty="paint")
        self.assertEqual((job["number"], job["state"], job["owner_kind"], job["owner"], job["to_branch"], job["from_branch"]),
                         (1, "requested", "agent", "dee", "art", "eng"))
        self.assertEqual(self.co.wakes(), [("dee", "job_requested")])
        self.co.move("dee", job, "accepted")
        self.co.move("dee", job, "working")
        done = self.co.move("dee", job, "done", result="It is blue.")
        self.assertEqual((done["state"], done["result"], done["closed"], done["version"]), ("done", "It is blue.", self.co.clock.ms(), 4))
        self.assertEqual(self.co.wakes(), [("ada", "answer")])              # the request to dee is over, ada hears the outcome
        self.assertEqual([event["type"] for event in self.co.life if event["type"].startswith("work.")],
                         ["work.request", "work.accept", "work.done"])
        check_record(self, self.co)

    def test_an_agent_only_moves_what_is_its_own(self):
        job = self.co.working("dee", "ada")
        for who in ("ada", "ben", "eve"):
            self.refused("not_yours", self.co.move, who, job, "done", result="x")
        self.refused("not_found", self.co.move, "fox", job, "done", result="x")       # fox cannot even see it
        self.assertEqual(self.co.move("ada", job, "cancelled")["state"], "cancelled")  # whoever asked may cancel
        self.refused("bad_move", self.co.move, "person", job, "working")

    def test_its_owner_can_say_that_it_is_still_on_it(self):
        job = self.co.working("dee")
        life, wakes = len(self.co.life), self.co.wakes()
        again = self.co.move("dee", job, "working", version=job["version"], reason="Half is done")
        self.assertEqual((again["state"], again["owner"], again["version"], again["reason"]), ("working", "dee", job["version"] + 1, "Half is done"))
        said = self.service.job_events(self.me, job["id"])["events"][-1]["data"]
        self.assertEqual((said["change"], said["from"], said["to"], said["reason"]), ("progress", "working", "working", "Half is done"))
        self.assertEqual(self.co.wakes(), wakes)                                      # (nobody is woken by it)
        self.assertEqual([event for event in self.co.life[life:] if event["type"].startswith("work.")], [])
        self.refused("stale", self.co.move, "dee", job, "working", version=job["version"])
        self.refused("invalid", self.co.move, "dee", job, "working", result="x")
        self.refused("invalid", self.co.move, "dee", job, "working", waiting={"kind": "human"})
        for who in ("person", "ada", "eve"):                                          # (only its owner knows)
            self.refused("bad_move", self.co.move, who, job, "working")
        self.co.move("dee", job, "waiting", waiting={"kind": "human"})
        self.assertEqual(self.co.move("dee", job, "working")["state"], "working")     # a move, as before
        self.assertEqual(self.service.job_events(self.me, job["id"])["events"][-1]["data"]["change"], "moved")
        self.refused("bad_move", self.co.move, "dee", self.co.job("ada", to_agent="dee"), "requested")

    def test_a_person_reopens_and_the_record_says_so(self):
        job = self.co.working()
        self.co.move("dee", job, "done", result="x")
        self.refused("person_only", self.co.move, "dee", job, "requested")
        again = self.co.move("person", job, "requested")
        self.assertEqual((again["state"], again["closed"], again["result"]), ("requested", None, ""))
        moves = [row for row in self.service.job_events(self.me, job["id"])["events"] if row["type"] == "org.job"]
        self.assertEqual((moves[-1]["data"]["change"], moves[-1]["actor_kind"]), ("reopened", "human"))
        self.assertIn(("dee", "job_requested"), self.co.wakes())
        self.co.move("dee", job, "accepted")
        self.co.move("dee", job, "working")
        self.refused("result_needed", self.co.move, "dee", job, "done")               # the old result does not count again

    def test_versions(self):
        job = self.co.job()
        job = self.service.takeover(self.me, job["id"], "dee", job["version"])
        self.co.move("dee", job, "accepted", version=job["version"])
        stale = self.refused("stale", self.co.move, "dee", job, "working", version=job["version"])
        self.assertEqual((stale.status, stale.extra["version"]), (409, job["version"] + 1))
        self.refused("invalid", self.co.move, "dee", job, "working", version="3")

    def test_the_same_request_id_answers_the_first_result(self):
        ada, ben = self.co.agent("ada"), self.co.agent("ben")
        first = self.service.request_job(ada, {"title": "One", "to_agent": "dee"}, "r1")
        self.assertEqual(self.service.request_job(ada, {"to_agent": "dee", "title": "One"}, "r1"), first)
        refused = self.refused("request_id_used", self.service.request_job, ada, {"title": "Other", "to_agent": "eve"}, "r1")
        self.assertEqual(refused.status, 409)
        self.assertNotEqual(self.service.request_job(ben, {"title": "One", "to_agent": "dee"}, "r1")["id"], first["id"])
        self.refused("request_id_used", self.service.post, ada, "agent:dee", "hi", request_id="r1")
        self.refused("invalid", self.service.post, ada, "agent:dee", "hi", request_id="x" * 121)
        moved = self.service.move_job(self.co.agent("dee"), first["id"], "accepted", {"version": 1}, "m1")
        self.assertEqual(self.service.move_job(self.co.agent("dee"), first["id"], "accepted", {"version": 1}, "m1"), moved)
        self.assertEqual(len(self.service.jobs(self.me)["jobs"]), 2)
        self.co.clock.now += 8 * 86400                                                 # kept for a week
        self.service.post(ada, "company", "later", request_id="r2")
        with self.co.store.read() as tx:
            self.assertEqual([row["id"] for row in tx.query("SELECT id FROM request")], ["r2"])

    def test_a_refused_request_can_be_sent_again(self):
        self.refused("missing", self.service.request_job, self.co.agent("ada"), {"to_agent": "dee"}, "r")
        self.assertEqual(self.service.request_job(self.co.agent("ada"), {"title": "Now", "to_agent": "dee"}, "r")["title"], "Now")

    def test_bad_requests(self):
        ada = self.co.agent("ada")
        for code, fields in (("unknown_field", {"title": "x", "to_agent": "dee", "owner": "ada"}), ("missing", {"title": "x"}),
                             ("too_long", {"title": "x" * 161, "to_agent": "dee"}), ("unknown_agent", {"title": "x", "to_agent": "zed"}),
                             ("unknown_agent", {"title": "x", "to_agent": ["dee"]}), ("unknown_branch", {"title": "x", "to_branch": "hr"}),
                             ("wrong_branch", {"title": "x", "to_agent": "dee", "to_branch": "eng"}),
                             ("invalid", {"title": "x", "to_agent": "dee", "priority": "now"}),
                             ("invalid", {"title": "x", "to_agent": "dee", "due": "tomorrow"}),
                             ("invalid", {"title": 5, "to_agent": "dee"}), ("not_found", {"title": "x", "to_agent": "dee", "parent": "job_x"}),
                             ("invalid", ["title"])):
            with self.subTest(fields=fields):
                self.refused(code, self.service.request_job, ada, fields)
        self.assertEqual(self.service.jobs(self.me)["jobs"], [])
        with self.co.store.read() as tx:
            self.assertEqual(tx.value("SELECT COUNT(*) FROM thread"), 0)              # nothing of a refused request stays

    def test_broken_characters_in_an_id_are_an_answer_not_a_crash(self):
        bad = "\ud800"
        ada = self.co.agent("ada")
        for call in (lambda: self.service.job(self.me, bad), lambda: self.service.thread(self.me, bad),
                     lambda: self.service.jobs(self.me, branch=bad), lambda: self.service.recall(self.me, branch=bad),
                     lambda: self.service.post(ada, "company", "x", reply_to=bad), lambda: self.service.post(ada, "company", "x", request_id=bad),
                     lambda: self.service.open_file(ada, bad), lambda: self.service.deliveries(self.me, agent=bad)):
            self.refused("invalid", call)
        self.refused("unknown_branch", self.service.post, ada, bad, "x")
        self.assertEqual(self.service.post(ada, "company", "a" + bad + "b")["text"], "ab")

    def test_a_job_by_number(self):
        job = self.co.job()
        for ref in ("1", "#1", job["id"]):
            self.assertEqual(self.service.job(self.me, ref)["id"], job["id"])
        for ref in ("#2", "", None, "job_", "9" * 40, "²", {"a": 1}):
            self.refused("not_found", self.service.job, self.me, ref)

    def test_who_works_when_nobody_is_named(self):
        self.service.set_member(self.me, "eve", {"duties": ["logos"]})
        self.service.set_branch(self.me, "art", {"lead": "dee"})
        self.assertEqual(self.co.job(duty="logos")["route"], {"how": "duty", "agent": "eve", "why": ""})
        self.assertEqual(self.co.job(duty="Logos")["owner"], "dee")
        self.service.set_member(self.me, "dee", {"paused": True})
        lost = self.co.job()
        self.assertEqual((lost["owner"], lost["needs_person"], lost["route"]["how"]), (None, True, "person"))
        self.assertIn(("assign", lost["id"]), [(row["kind"], row["id"]) for row in self.service.overview(self.me)["needs"]])
        self.refused("no_owner", self.co.move, "person", lost, "accepted")
        given = self.service.takeover(self.me, lost["id"], "eve")
        self.assertEqual((given["owner"], given["state"]), ("eve", "requested"))

    def test_nudge_towards_the_colleague_with_the_duty(self):
        self.service.set_member(self.me, "eve", {"duties": ["logos"]})
        job = self.co.job(to_agent="dee", duty="logos")
        self.assertIn("Eve", job["notices"][0])
        self.assertIn("Eve", self.co.move("dee", job, "accepted")["notices"][0])       # it informs, it does not block
        self.service.set_branch(self.me, "art", {"duty_rule": "strict"})
        self.refused("duty_elsewhere", self.co.job, to_agent="dee", duty="logos")
        self.assertEqual(self.co.job("person", to_agent="dee", duty="logos")["owner"], "dee")   # a person decides

    def test_only_one_of_many_wins(self):
        """Ten at once on the same version: one move happens."""
        job = self.co.working()
        out = together(10, lambda n: self.co.move("dee", job, "done", version=job["version"], result=f"by {n}"))
        won = [row for row in out if isinstance(row, dict)]
        self.assertEqual(len(won), 1)
        self.assertEqual({row.code for row in out if not isinstance(row, dict)}, {"stale"})
        self.assertEqual(self.service.job(self.me, job["id"])["result"], won[0]["result"])

    def test_the_same_request_from_many_threads_is_one_job(self):
        ada = self.co.agent("ada")
        out = together(10, lambda n: self.service.request_job(ada, {"title": "Once", "to_agent": "dee"}, "same"))
        self.assertEqual(len({row["id"] for row in out}), 1)
        self.assertEqual(self.co.wakes("dee"), [("dee", "job_requested")])

    def test_numbers_are_unique_under_many_writers(self):
        out = together(12, lambda n: self.co.job("person", title=f"Job {n}", to_agent="dee"))
        self.assertEqual(sorted(row["number"] for row in out), list(range(1, 13)))
        check_record(self, self.co)


class ReviewTest(CompanyCase):
    def test_another_member_reviews_never_the_owner(self):
        self.service.set_branch(self.me, "art", {"review": "other", "lead": "dee"})
        job = self.co.working("dee")
        self.refused("review_first", self.co.move, "dee", job, "done", result="x")
        job = self.co.move("dee", job, "review", result="x")
        self.assertEqual((job["reviewer_kind"], job["reviewer"]), ("agent", "eve"))    # not dee, although dee is the lead
        self.assertIn(("eve", "review_wanted"), self.co.wakes())
        for who in ("dee", "ada"):
            self.refused("not_yours", self.co.move, who, job, "done")
        job = self.co.move("eve", job, "working", reason="Too blue.")
        self.assertEqual((job["reviewer"], job["reason"]), (None, "Too blue."))
        self.assertIn(("dee", "waiting_ended"), self.co.wakes())
        self.co.move("dee", job, "review")
        self.assertEqual(self.co.move("eve", job, "done")["result"], "x")

    def test_a_persons_answer_goes_to_whoever_asked(self):
        """The reviewer may ask too: if its owner heard the answer instead, nobody would ever finish the review."""
        self.service.set_branch(self.me, "art", {"review": "other"})
        job = self.co.move("dee", self.co.working("dee"), "review", result="x")
        asked = self.service.ask_human(self.co.agent("eve"), job["id"], "Is blue all right?")
        self.co.wakes()
        self.service.answer_approval(self.me, asked["id"], True, "Yes, blue.")
        self.assertIn(("eve", "approval_answered"), self.co.wakes())
        self.assertNotIn(("dee", "approval_answered"), self.co.wakes())
        # (an owner asked, and the job is somebody else's by now: that one needs the answer)
        job = self.co.working("dee")
        asked = self.service.ask_human(self.co.agent("dee"), job["id"], "Which size?")
        self.service.takeover(self.me, job["id"], "eve")
        with self.co.store.write() as tx:
            tx.run("DELETE FROM delivery")
        self.service.answer_approval(self.me, asked["id"], True, "A2")
        self.assertEqual([wake for wake in self.co.wakes() if wake[1] == "approval_answered"], [("eve", "approval_answered")])

    def test_with_nobody_else_a_person_reviews(self):
        self.service.set_branch(self.me, "art", {"review": "other"})
        self.service.set_member(self.me, "eve", {"paused": True})
        job = self.co.move("dee", self.co.working("dee"), "review", result="x")
        self.assertEqual((job["reviewer_kind"], job["reviewer"]), ("human", "owner"))
        asked = self.service.approvals(self.me)["approvals"]
        self.assertEqual([row["kind"] for row in asked], ["review"])
        self.service.answer_approval(self.me, asked[0]["id"], False, "Not yet.")
        self.assertEqual(self.service.job(self.me, job["id"])["state"], "working")
        self.co.move("dee", job, "review")
        asked = self.service.approvals(self.me)["approvals"]
        self.co.move("person", job, "done")                                            # decided on the job itself
        self.assertEqual(self.service.approvals(self.me)["approvals"], [])
        self.refused("already_answered", self.service.answer_approval, self.me, asked[0]["id"], True)

    def test_a_person_never_reviews_their_own_work(self):
        self.service.set_branch(self.me, "art", {"review": "human"})
        job = self.service.takeover(self.me, self.co.working("dee")["id"])
        self.assertEqual((job["owner_kind"], job["owner"]), ("human", "owner"))
        job = self.co.move("person", job, "review", result="x")
        self.assertEqual(job["reviewer_kind"], "agent")

    def test_the_owner_of_a_reviewed_job_changes(self):
        self.service.set_branch(self.me, "art", {"review": "other"})
        job = self.co.move("dee", self.co.working("dee"), "review", result="x")
        job = self.service.takeover(self.me, job["id"], "eve")
        self.assertEqual((job["owner"], job["reviewer_kind"], job["state"]), ("eve", "human", "review"))      # dee did the work


class LongTextTest(CompanyCase):
    def test_long_texts_come_with_the_job_and_not_with_the_overview(self):
        job = self.co.job("ada", to_agent="dee", goal="g" * 5000, done_when="Dry")
        for view in (self.service.overview(self.me), self.service.state(self.me), self.service.overview(self.co.agent("dee"))):
            line = view["jobs"][0]
            self.assertEqual((line["id"], line["title"], line["state"]), (job["id"], job["title"], "requested"))
            self.assertFalse({"goal", "done_when", "result"} & set(line))
        self.assertEqual(self.service.job(self.me, job["id"])["goal"], "g" * 5000)

    def test_the_record_says_who_checks_a_job(self):
        self.service.set_branch(self.me, "art", {"review": "other"})
        job = self.co.working("dee")
        self.co.move("dee", job, "review", result="Blue")
        last = [row["data"] for row in self.service.job_events(self.me, job["id"])["events"] if row["type"] == "org.job"][-1]
        self.assertEqual((last["to"], last["reviewer_kind"], last["reviewer"]), ("review", "agent", "eve"))


class HandoffTest(CompanyCase):
    def test_the_owner_keeps_the_job_until_the_other_accepts(self):
        job = self.co.working("dee")
        dee, eve = self.co.agent("dee"), self.co.agent("eve")
        self.refused("not_yours", self.service.handoff, self.co.agent("ada"), job["id"], "eve")
        offered = self.service.handoff(dee, job["id"], "eve", "You know blue.", job["version"])
        self.assertEqual((offered["owner"], offered["offer"]["to"], offered["offer"]["note"]), ("dee", "eve", "You know blue."))
        self.refused("offer_open", self.service.handoff, dee, job["id"], "ada")
        self.refused("not_yours", self.co.move, "eve", job, "done", result="x")
        self.refused("not_yours", self.service.answer_handoff, dee, job["id"], True)
        self.refused("not_yours", self.service.answer_handoff, self.me, job["id"], True)
        self.assertEqual(self.service.answer_handoff(eve, job["id"], False, "No time.")["owner"], "dee")
        self.refused("no_offer", self.service.answer_handoff, eve, job["id"], True)
        self.assertIn(("dee", "answer"), self.co.wakes())
        self.co.clock.now += 1
        self.service.handoff(dee, job["id"], "eve")
        taken = self.service.answer_handoff(eve, job["id"], True)
        self.assertEqual((taken["owner"], taken["offer"], taken["state"]), ("eve", None, "working"))
        self.refused("not_yours", self.co.move, "dee", job, "done", result="x")
        check_record(self, self.co)

    def test_an_offer_can_be_taken_back(self):
        job = self.co.working("dee")
        self.service.handoff(self.co.agent("dee"), job["id"], "eve")
        self.assertIn(("eve", "job_handed_over"), self.co.wakes())
        self.assertIsNone(self.service.handoff(self.co.agent("dee"), job["id"], None)["offer"])
        self.assertNotIn(("eve", "job_handed_over"), self.co.wakes())
        self.refused("no_offer", self.service.answer_handoff, self.co.agent("eve"), job["id"], True)

    def test_a_branch_can_be_named(self):
        self.service.set_branch(self.me, "eng", {"lead": "ben"})
        job = self.co.working("dee", "person")
        self.assertEqual(self.service.handoff(self.co.agent("dee"), job["id"], "eng")["offer"]["to"], "ben")
        moved = self.service.answer_handoff(self.co.agent("ben"), job["id"], True)
        self.assertEqual((moved["owner"], moved["to_branch"]), ("ben", "eng"))

    def test_taking_over_gives_the_brief_and_ends_the_old_wakes(self):
        job = self.co.job("ada", to_agent="dee", goal="Blue door", done_when="Dry")
        self.co.move("dee", job, "accepted")
        self.co.move("dee", job, "working")
        question = self.service.ask_human(self.co.agent("dee"), job["id"], "Gloss?")
        self.service.answer_approval(self.me, question["id"], True, "Yes, gloss")
        child = self.service.request_job(self.co.agent("dee"), {"title": "Buy paint", "to_agent": "ben", "parent": job["id"]})
        self.co.move("ben", child, "accepted")
        self.co.move("ben", child, "working")
        self.co.move("ben", child, "done", result="2 cans")
        self.assertTrue([wake for wake in self.co.wakes("dee")])
        self.refused("lead_only", self.service.takeover, self.co.agent("eve"), job["id"], "eve")
        self.refused("same_owner", self.service.takeover, self.me, job["id"], "dee")
        self.service.takeover(self.me, job["id"], "eve", note="Dee is away")
        with self.co.store.read() as tx:
            left = tx.query("SELECT 1 FROM delivery WHERE agent = 'dee' AND state = 'queued' AND job = ?", (job["id"],))
        self.assertEqual(left, [])
        brief = self.service.brief(self.co.agent("eve"), job["id"])
        self.assertEqual((brief["goal"], brief["done_when"]), ("Blue door", "Dry"))
        self.assertEqual(brief["decisions"], [{"title": "Gloss?", "state": "approved", "answer": "Yes, gloss", "by_kind": "human",
                                               "by": "owner", "asked_by_kind": "agent", "asked_by": "dee", "branch": None}])
        self.assertEqual([row["result"] for row in brief["finished"]], ["2 cans"])
        last, note = self.service.thread(self.co.agent("eve"), job["thread"])["messages"][-2:]
        self.assertEqual((last["author_kind"], last["meta"]["for"], last["meta"]["brief"]["goal"]), ("system", "eve", "Blue door"))
        self.assertEqual((note["author_kind"], note["text"]), ("human", "Dee is away"))
        self.assertIn(("eve", "job_handed_over"), self.co.wakes())

    def test_a_turn_under_way_for_the_job_alone_is_asked_to_stop(self):
        job = self.co.job("ada", to_agent="dee")
        turn = self.service.claim(1)[0]
        self.service.mark([row["id"] for row in turn["deliveries"]], "sending", run_id="run-1")
        taken = self.service.takeover(self.me, job["id"], "eve")
        self.assertEqual([row["run_id"] for row in taken["running"]], ["run-1"])
        self.assertEqual(self.co.roster.interrupted, ["run-1"])

    def test_the_lead_gives_work_inside_the_branch_only(self):
        self.service.set_branch(self.me, "art", {"lead": "eve"})
        job = self.co.working("dee")
        self.refused("lead_only", self.service.takeover, self.co.agent("eve"), job["id"], "ben")
        self.assertEqual(self.service.takeover(self.co.agent("eve"), job["id"])["owner"], "eve")

    def test_many_answers_to_one_offer(self):
        job = self.co.working("dee")
        self.service.handoff(self.co.agent("dee"), job["id"], "eve")
        out = together(8, lambda n: self.service.answer_handoff(self.co.agent("eve"), job["id"], n % 2 == 0))
        self.assertEqual(len([row for row in out if isinstance(row, dict)]), 1)
        check_record(self, self.co)


class VisibilityTest(CompanyCase):
    def test_other_branches_work_is_as_if_it_did_not_exist(self):
        job = self.co.job("dee", to_agent="eve", title="Secret mural", goal="hidden words")
        self.service.post(self.co.agent("dee"), "branch:art", "hidden words in the branch")
        self.service.post(self.co.agent("dee"), "agent:eve", "hidden words between us")
        self.service.remember(self.co.agent("dee"), "hidden words to keep", "decision")
        saved = self.service.share_file(self.co.agent("dee"), job["id"], "hidden words.txt", None, io.BytesIO(b"data"))
        threads = [row["id"] for row in self.service.threads(self.me)["threads"]]
        self.assertEqual(len(threads), 3)
        for who in ("ada", "fox"):
            actor = self.co.agent(who)
            for ref in (job["id"], "1"):
                self.refused("not_found", self.service.job, actor, ref)
                self.refused("not_found", self.service.job_events, actor, ref)
                self.refused("not_found", self.service.brief, actor, ref)
                self.refused("not_found", self.service.move_job, actor, ref, "cancelled")
                self.refused("not_found", self.service.handoff, actor, ref, "ada")
                self.refused("not_found", self.service.post, actor, "company", "x", job=ref)
            for thread in threads:
                self.refused("not_found", self.service.thread, actor, thread)
                self.refused("not_found", self.service.post, actor, thread, "x")
            self.refused("not_found", self.service.post, actor, job["id"], "x")
            self.refused("not_found", self.service.open_file, actor, saved["id"])
            self.refused("not_found", self.service.ask_human, actor, job["id"], "x")
            self.refused("not_found", self.service.request_job, actor, {"title": "x", "to_agent": "ben", "parent": job["id"]})
            self.refused("not_your_branch", self.service.post, actor, "branch:art", "x")
            self.assertEqual(self.service.jobs(actor)["jobs"], [])
            self.assertEqual(self.service.threads(actor)["threads"], [])
            self.assertEqual(self.service.recall(actor)["memory"], [])
            told = repr([self.service.search(actor, "hidden words"), self.service.catch_up(actor, 0), self.service.overview(actor),
                         self.service.branch(actor, "art"), self.service.directory(actor), self.service.member(actor, "dee")])
            for word in ("Secret mural", "hidden words in", "hidden words between", "hidden words to", job["id"], saved["id"]):
                self.assertNotIn(word, told)
        self.assertEqual(self.service.job(self.co.agent("eve"), job["id"])["title"], "Secret mural")
        found = self.service.search(self.co.agent("eve"), "hidden words")
        self.assertEqual([len(found[name]) for name in ("jobs", "messages", "memory", "files")], [1, 2, 1, 1])

    def test_the_directory_is_for_everybody_but_policy_is_for_the_branch(self):
        self.service.set_branch(self.me, "art", {"accepts": "members", "purpose": "Pretty things", "lead": "dee"})
        view = {row["id"]: row for row in self.service.directory(self.co.agent("ada"))["branches"]}
        self.assertEqual((view["art"]["purpose"], view["art"]["you_may_ask"]), ("Pretty things", False))
        self.assertNotIn("limits", view["art"])
        self.assertIn("limits", view["eng"])
        self.assertNotIn("orientation", self.service.directory(self.co.agent("ada"))["members"][0])

    def test_naming_somebody_on_a_job_brings_them_in(self):
        job = self.co.working("dee", "person")
        self.refused("not_found", self.service.job, self.co.agent("ada"), job["id"])
        said = self.service.post(self.co.agent("dee"), job["id"], "@Ada, which screws?")
        self.assertEqual(said["woke"], ["ada"])
        self.assertEqual(self.service.job(self.co.agent("ada"), job["id"])["id"], job["id"])
        self.refused("not_yours", self.co.move, "ada", job, "done", result="x")           # seeing is not owning

    def test_forged_and_unwelcome_actors(self):
        for forged in (None, "owner", {"kind": "human", "id": "owner"}, ("human", "owner", "page")):
            self.refused("bad_actor", self.service.overview, forged)
            self.refused("bad_actor", self.service.request_job, forged, {"title": "x", "to_agent": "dee"})
            self.refused("bad_actor", self.service.set_branch, forged, "art", {})
        self.refused("unknown_agent", self.service.overview, self.co.agent("nobody"))
        self.co.roster.homes["new"] = "eng"
        self.refused("not_invited", self.service.overview, self.co.agent("new"))
        self.service.invite(self.me, ["new"])
        self.service.overview(self.co.agent("new"))                                       # it may look around
        self.refused("not_ready", self.service.post, self.co.agent("new"), "company", "hi")
        self.co.roster.known = False                                                      # the roster cannot be read just now
        self.assertTrue(self.service.overview(self.co.agent("ada")))                      # the last known one counts

    def test_what_only_a_person_may_do(self):
        ada = self.co.agent("ada")
        question = self.service.ask_human(ada, None, "May I?")
        for call in (lambda a: self.service.answer_approval(a, question["id"], True), lambda a: self.service.set_branch(a, "eng", {}),
                     lambda a: self.service.set_member(a, "ada", {"role": "Boss"}), lambda a: self.service.invite(a, ["ada"]),
                     lambda a: self.service.pause(a, True), lambda a: self.service.set_settings(a, {}), lambda a: self.service.settings(a),
                     lambda a: self.service.save_playbook(a, {}), lambda a: self.service.delete_playbook(a, "x"),
                     lambda a: self.service.deliveries(a), lambda a: self.service.resolve_delivery(a, "x", "resend"),
                     lambda a: self.service.issue_key(a, "ada"), lambda a: self.service.revoke_key(a, "ada"),
                     lambda a: self.service.nudge(a, "1"), lambda a: self.service.state(a)):
            self.refused("person_only", call, ada)
        self.refused("person_only", self.service.answer_approval, model.OFFICE, question["id"], True)
        self.assertEqual(self.service.approvals(self.me)["approvals"][0]["state"], "open")


class TalkTest(CompanyCase):
    def test_ordinary_talk_wakes_nobody(self):
        ada = self.co.agent("ada")
        for to in ("branch:eng", "eng", "company"):
            self.assertEqual(self.service.post(ada, to, f"Good morning {to}")["woke"], [])
        self.assertEqual(self.co.wakes(), [])
        news = self.service.catch_up(self.co.agent("ben"))
        self.assertEqual([row["text"] for row in news["messages"]], ["Good morning branch:eng", "Good morning eng", "Good morning company"])
        self.assertEqual([row["kind"] for row in self.service.threads(self.co.agent("dee"))["threads"]], ["company"])

    def test_who_is_woken_and_why(self):
        ada, dee = self.co.agent("ada"), self.co.agent("dee")
        first = self.service.post(ada, "agent:dee", "Hello @Dee")
        self.assertEqual((first["woke"], first["mentions"]), (["dee"], ["dee"]))
        self.assertEqual(self.co.wakes(), [("dee", "direct")])                              # one message, one wake
        self.service.post(dee, first["thread"], "Hello back", reply_to=first["id"])
        self.assertEqual(self.co.wakes("ada"), [("ada", "answer")])
        named = self.service.post(ada, "branch:eng", "Look, @Ben and @Dee")
        self.assertEqual((named["woke"], named["not_woken"]), (["ben"], [{"agent": "dee", "why": "cannot_see"}]))
        self.refused("invalid", self.service.post, dee, "company", "x", reply_to=first["id"])
        self.refused("unknown_agent", self.service.post, ada, "company", "x", ["zed"])
        self.refused("invalid", self.service.post, ada, "agent:ada", "me?")
        self.refused("missing", self.service.post, ada, "company", " \x00\n ")
        self.refused("too_long", self.service.post, ada, "company", "x" * 12001)

    def test_saying_the_same_again_wakes_nobody(self):
        ada = self.co.agent("ada")
        self.assertEqual(self.service.post(ada, "agent:dee", "Ready?")["woke"], ["dee"])
        again = self.service.post(ada, "agent:dee", "Ready?")
        self.assertEqual((again["woke"], again["not_woken"]), ([], [{"agent": "dee", "why": "repeated"}]))
        self.assertEqual(self.service.post(self.me, "agent:dee", "Ready?")["woke"], ["dee"])
        self.assertEqual(self.service.post(self.me, "agent:dee", "Ready?")["woke"], ["dee"])     # a person may insist

    def test_the_branch_decides_who_may_ask(self):
        self.service.set_branch(self.me, "art", {"accepts": "listed", "accepts_list": ["ben"]})
        self.refused("not_accepted", self.service.post, self.co.agent("ada"), "agent:dee", "hi")
        self.refused("not_accepted", self.co.job, "ada", to_agent="dee")
        self.assertEqual(self.service.post(self.co.agent("ben"), "agent:dee", "hi")["woke"], ["dee"])
        self.service.post(self.co.agent("dee"), "agent:ada", "I need you")
        self.assertEqual(self.service.post(self.co.agent("ada"), "agent:dee", "Here I am")["woke"], ["dee"])   # an answer is fine
        self.refused("invalid", self.service.set_branch, self.me, "art", {"accepts_list": ["nobody"]})

    def test_questions_about_a_job_go_to_whoever_asked_for_it(self):
        job = self.co.job("ada", to_agent="dee")
        asked = self.service.ask_about(self.co.agent("dee"), job["id"], "Which blue?")["message"]
        self.assertEqual((asked["woke"], asked["meta"]), (["ada"], {"question": True}))
        self.assertEqual(self.service.post(self.co.agent("ada"), job["id"], "Navy.")["woke"], ["dee"])
        mine = self.co.job("person", to_agent="dee")
        question = self.service.ask_about(self.co.agent("dee"), mine["id"], "Which\nblue?")["approval"]
        self.assertEqual((question["kind"], question["title"], question["detail"]), ("question", "Which blue?", "Which\nblue?"))
        self.assertEqual([event["to"] for event in self.co.life if event["type"] == "work.question"], ["ada"])
        self.co.move("person", mine, "cancelled")                                          # nobody could close such a question again
        self.refused("bad_move", self.service.ask_about, self.co.agent("dee"), mine["id"], "And now?")
        self.refused("bad_move", self.service.ask_human, self.co.agent("dee"), mine["id"], "And now?")
        self.assertEqual(self.service.approvals(self.me)["approvals"], [])

    def test_pages_of_a_conversation(self):
        for number in range(7):
            self.service.post(self.me, "company", f"Line {number}")
        thread = self.service.threads(self.me)["threads"][0]
        self.assertEqual(thread["last_message"]["text"], "Line 6")
        seen, before = [], None
        while True:
            page = self.service.thread(self.me, thread["id"], before, 3)
            seen = [row["text"] for row in page["messages"]] + seen
            before = page["next"]
            if before is None:
                break
        self.assertEqual(seen, [f"Line {number}" for number in range(7)])


class WaitTest(CompanyCase):
    def wait(self, kind, on=None):
        job = self.co.working("dee")
        waiting = {"kind": kind, "note": "until then"} | ({"on": on} if on is not None else {})
        return self.co.move("dee", job, "waiting", waiting=waiting)

    def test_each_wait_ends_by_what_it_waits_on(self):
        ways = {
            ("agent", "ben"): lambda job: self.service.post(self.co.agent("ben"), job["id"], "Here"),
            ("branch", "eng"): lambda job: self.service.post(self.co.agent("ada"), job["id"], "Here you are"),
            ("human", None): lambda job: self.service.post(self.me, job["id"], "Yes"),
        }
        for (kind, on), answer in ways.items():
            with self.subTest(kind=kind):
                job = self.wait(kind, on)
                self.service.post(self.co.agent("eve"), job["id"], f"Just a thought on {kind}")
                self.assertEqual(self.service.job(self.me, job["id"])["state"], "waiting")
                answer(job)
                now = self.service.job(self.me, job["id"])
                self.assertEqual((now["state"], now["waiting_kind"]), ("working", None))
                self.assertIn(self.co.wakes("dee")[-1][1], ("answer", "direct"))
                self.co.move("person", job, "cancelled")

    def test_time(self):
        self.refused("invalid", self.wait, "time", 5)
        self.service.jobs(self.me)
        job = self.co.move("dee", self.service.jobs(self.me)["jobs"][0], "waiting", waiting={"kind": "time", "on": self.co.clock.ms() + 60000})
        self.service.claim(5)
        self.assertEqual(self.service.job(self.me, job["id"])["state"], "waiting")
        self.co.clock.now += 61
        self.service.claim(5)
        self.assertEqual(self.service.job(self.me, job["id"])["state"], "working")

    def test_a_question_to_a_person(self):
        job = self.co.working("dee")
        self.refused("invalid", self.co.move, "dee", job, "waiting", waiting={"kind": "approval"})
        question = self.service.ask_human(self.co.agent("dee"), job["id"], "Gold ink?", "Costs more.")
        job = self.co.move("dee", job, "waiting", waiting={"kind": "approval"})
        self.assertEqual(job["waiting_on"], question["id"])
        self.assertEqual(self.service.overview(self.me)["branches"][0]["health"]["level"], "needs")
        self.service.answer_approval(self.me, question["id"], False, "Too dear.")
        now = self.service.job(self.me, job["id"])
        self.assertEqual(now["state"], "working")
        self.assertEqual(now["reason"], "A person said no: Too dear.")                    # (the agent's own question is not the office's word)
        self.assertEqual(self.co.wakes("dee")[-1], ("dee", "approval_answered"))

    def test_a_question_nobody_waits_on_wakes_the_present_owner(self):
        job = self.co.working("dee")
        question = self.service.ask_human(self.co.agent("dee"), job["id"], "Gold ink?")
        self.service.takeover(self.me, job["id"], "eve")
        self.service.answer_approval(self.me, question["id"], True)
        self.assertIn(("eve", "approval_answered"), self.co.wakes())
        self.assertNotIn(("dee", "approval_answered"), self.co.wakes())

    def test_a_finished_helper_job_ends_the_wait(self):
        job = self.co.working("dee")
        child = self.service.request_job(self.co.agent("dee"), {"title": "Buy paint", "to_agent": "ben", "parent": job["id"]})
        self.co.move("dee", job, "waiting", waiting={"kind": "agent", "on": "ben"})
        self.co.move("ben", child, "accepted")
        self.co.move("ben", child, "working")
        self.assertEqual(self.service.job(self.me, job["id"])["state"], "waiting")
        self.co.move("ben", child, "done", result="2 cans")
        self.assertEqual(self.service.job(self.me, job["id"])["state"], "working")

    def test_bad_waits(self):
        for code, waiting in (("invalid", {"kind": "agent", "on": "dee"}), ("unknown_agent", {"kind": "agent", "on": "zed"}),
                              ("unknown_branch", {"kind": "branch", "on": "hr"}), ("invalid", {"kind": "magic"}),
                              ("waiting_needed", {"kind": "agent"}), ("unknown_field", {"kind": "human", "who": "me"}),
                              ("invalid", {"kind": "time", "on": "soon"}), ("invalid", "ben")):
            with self.subTest(waiting=waiting):
                self.refused(code, self.co.move, "dee", self.co.working("dee"), "waiting", waiting=waiting)


class PolicyTest(CompanyCase):
    def test_a_branch_that_asks_first(self):
        self.service.set_branch(self.me, "art", {"autonomy": "ask"})
        job = self.co.job("ada", to_agent="dee")
        self.assertTrue(job["needs_ok"])
        self.assertEqual(self.co.wakes(), [])                                              # nobody is woken before the OK
        self.refused("needs_ok", self.co.move, "dee", job, "accepted")
        question = self.service.approvals(self.me)["approvals"][0]
        self.service.answer_approval(self.me, question["id"], True)
        self.assertEqual(self.co.wakes(), [("dee", "job_requested")])
        self.co.move("dee", job, "accepted")
        refused = self.co.job("ada", to_agent="dee")
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], False, "Not now")
        now = self.service.job(self.me, refused["id"])
        self.assertEqual((now["state"], now["reason"]), ("declined", "Not now"))
        self.assertIn(("ada", "answer"), self.co.wakes())
        self.assertFalse(self.co.job("person", to_agent="dee")["needs_ok"])                # a person's own request is its OK

    def test_a_handover_into_such_a_branch_asks_too(self):
        self.service.set_branch(self.me, "art", {"autonomy": "ask"})
        job = self.co.working("ben", "person")
        self.service.handoff(self.co.agent("ben"), job["id"], "dee")
        self.assertEqual(self.co.wakes("dee"), [])
        self.refused("needs_ok", self.service.answer_handoff, self.co.agent("dee"), job["id"], True)
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], True)
        self.assertEqual(self.co.wakes("dee"), [("dee", "job_handed_over")])
        self.assertEqual(self.service.answer_handoff(self.co.agent("dee"), job["id"], True)["owner"], "dee")

    def test_the_limit_of_open_jobs(self):
        self.service.set_branch(self.me, "art", {"limits": {"openJobs": 2}})
        self.co.job()
        self.co.job()
        self.assertEqual(self.refused("limit_reached", self.co.job).status, 429)
        self.co.job("person")
        self.service.set_branch(self.me, "art", {"autonomy": "free"})
        self.co.job()
        self.service.set_settings(self.me, {"limits": {"openJobs": 4}})                    # the office's ceiling still holds
        self.refused("limit_reached", self.co.job)

    def test_changes_are_checked(self):
        for code, patch in (("unknown_field", {"name": "Art!"}), ("invalid", {"autonomy": "wild"}), ("wrong_branch", {"lead": "ada"}),
                            ("unknown_agent", {"lead": "zed"}), ("unknown_field", {"limits": {"wakes": 1}}), ("invalid", {"limits": {"openJobs": 0}}),
                            ("invalid", {"limits": {"openJobs": True}}), ("invalid", {"duties": "logos"}), ("too_long", {"duties": ["x" * 61]})):
            with self.subTest(patch=patch):
                self.refused(code, self.service.set_branch, self.me, "art", patch)
        view = self.service.set_branch(self.me, "art", {"duties": [" logos ", "logos", "film"], "limits": {"openJobs": 5}})
        self.assertEqual((view["duties"], view["limits"]["openJobs"], view["limits"]["wakesPerHour"]), (["logos", "film"], 5, 20))
        self.service.set_branch(self.me, "art", {"purpose": "x"})
        self.refused("stale", self.service.set_branch, self.me, "art", {"purpose": "y", "updated": view["updated"]})

    def test_leaving_the_company(self):
        key = self.service.issue_key(self.me, "dee")["key"]
        self.co.job("ada", to_agent="dee")
        self.service.set_member(self.me, "dee", {"invited": False})
        self.assertEqual(self.co.wakes(), [])
        self.assertIsNone(self.co.space.identity.verify(key))
        self.refused("not_invited", self.service.overview, self.co.agent("dee"))

    def test_an_agent_that_left_the_office_shows_as_a_need(self):
        job = self.co.working("dee")
        del self.co.roster.homes["dee"]
        self.assertTrue(self.service.job(self.me, job["id"])["owner_gone"])
        self.assertIn(("owner_gone", job["id"]), [(row["kind"], row["id"]) for row in self.service.overview(self.me)["needs"]])
        self.service.takeover(self.me, job["id"], "eve")
        self.service.set_member(self.me, "dee", {"invited": False})

    def test_a_refresher_is_due_when_the_place_changed(self):
        due = lambda: self.service.member(self.me, "dee")["refresher"]  # noqa: E731
        self.assertFalse(due())
        self.service.set_branch(self.me, "art", {"lead": "eve"})
        self.assertTrue(due())
        self.service.set_onboarding("dee", "ready")
        self.assertFalse(due())
        self.co.roster.homes["dee"] = "eng"
        self.assertTrue(due())


class InviteTest(CompanyCase):
    strangers = ("dee", "eve", "fox")

    def test_invitation(self):
        self.assertEqual(self.co.wakes(), [])
        self.refused("not_invited", self.service.post, self.me, "agent:dee", "hi")
        self.refused("agent_not_ready", self.co.job, "ada", to_agent="dee")
        self.assertEqual(self.co.job("ada")["owner"], None)                                  # nobody in art is ready
        self.refused("invalid", self.service.invite, self.me, [])
        self.refused("invalid", self.service.invite, self.me, "dee")
        member = self.service.invite(self.me, ["dee", "dee"])["members"][0]
        self.assertEqual(member["state"], "invited")
        self.assertNotIn("code", repr(member["orientation"]))                               # pages never see the code
        self.assertEqual(self.co.wakes(), [("dee", "orientation")])
        code = self.service.onboarding("dee")["orientation"]["code"]
        self.refused("already_invited", self.service.invite, self.me, ["dee"])
        self.service.invite(self.me, ["dee"], resend=True)
        self.assertEqual(self.co.wakes(), [("dee", "orientation")])
        self.assertNotEqual(self.service.onboarding("dee")["orientation"]["code"], code)
        self.refused("bad_move", self.service.set_onboarding, "dee", "ready")
        self.service.set_onboarding("dee", "orienting", tries=1)
        self.service.set_onboarding("dee", "needs_attention", reason="Named the wrong lead.")
        needs = [row for row in self.service.overview(self.me)["needs"] if row["kind"] == "onboarding"]
        self.assertEqual((needs[0]["agent"], needs[0]["detail"]), ("dee", "Named the wrong lead."))
        self.refused("bad_move", self.service.set_onboarding, "eve", "ready")               # never without an invitation

    def test_the_frames_of_an_invitation_hold_no_code(self):
        self.service.invite(self.me, ["dee"])
        code = self.service.onboarding("dee")["orientation"]["code"]
        self.assertNotIn(code, repr(self.co.frames))
        with self.co.store.read() as tx:
            self.assertNotIn(code, repr(tx.rows("event")))


class PlaybookTest(CompanyCase):
    STEPS = [{"title": "Draw", "to_agent": "dee", "goal": "Draw it"}, {"title": "Build", "to_branch": "eng", "duty": "wood"},
             {"title": "Check", "to_agent": "eve"}]

    def finish(self, who, job, result):
        self.co.move(who, job, "accepted")
        self.co.move(who, job, "working")
        self.co.move(who, job, "done", result=result)

    def test_steps_follow_each_other(self):
        self.service.set_member(self.me, "cy", {"duties": ["wood"]})
        book = self.service.save_playbook(self.me, {"name": "Shelf", "steps": self.STEPS, "branch": "eng"})
        run = self.service.run_playbook(self.co.agent("ada"), book["id"], "for the hall", "go")
        self.assertEqual(self.service.run_playbook(self.co.agent("ada"), book["id"], "for the hall", "go"), run)
        self.assertEqual((run["job"]["owner"], run["job"]["step"], run["job"]["from_id"]), ("dee", 0, "ada"))
        self.service.save_playbook(self.me, {"steps": self.STEPS[:1], "version": 1}, book["id"])       # not for the run under way
        self.finish("dee", run["job"], "A drawing")
        second = self.service.jobs(self.me)["jobs"][0]
        self.assertEqual((second["title"], second["owner"], second["parent"], second["step"]), ("Build", "cy", run["job"]["id"], 1))
        self.assertIn("for the hall", second["goal"])
        self.assertIn("A drawing", second["goal"])
        self.service.set_member(self.me, "eve", {"invited": False})
        self.finish("cy", second, "A shelf")
        third = self.service.jobs(self.me)["jobs"][0]
        self.assertEqual((third["title"], third["owner"], third["needs_person"]), ("Check", None, True))
        self.service.takeover(self.me, third["id"], "ben")
        self.finish("ben", third, "Good")
        self.assertEqual(len(self.service.jobs(self.me)["jobs"]), 3)
        with self.co.store.read() as tx:
            self.assertEqual(tx.row("playbook_run", run["run"])["state"], "done")
        self.co.move("person", second, "requested")                                            # doing a step again starts nothing twice
        self.finish("cy", second, "A better shelf")
        self.assertEqual(len(self.service.jobs(self.me)["jobs"]), 3)

    def test_checks(self):
        for code, patch in (("missing", {"steps": self.STEPS}), ("invalid", {"name": "x", "steps": []}), ("invalid", {"name": "x"}),
                            ("missing", {"name": "x", "steps": [{"title": "y"}]}), ("unknown_field", {"name": "x", "steps": [{"title": "y", "run": "rm"}]}),
                            ("invalid", {"name": "x", "steps": self.STEPS * 7})):
            self.refused(code, self.service.save_playbook, self.me, patch)
        book = self.service.save_playbook(self.me, {"name": "x", "steps": self.STEPS, "enabled": False, "branch": "art"})
        self.refused("switched_off", self.service.run_playbook, self.me, book["id"])
        self.refused("not_found", self.service.run_playbook, self.co.agent("ada"), book["id"])
        self.refused("stale", self.service.save_playbook, self.me, {"name": "y", "version": 9}, book["id"])
        self.service.delete_playbook(self.me, book["id"])
        self.assertEqual(self.service.playbooks(self.me)["playbooks"], [])

    def test_a_huge_result_still_leaves_room_for_the_next_step(self):
        book = self.service.save_playbook(self.me, {"name": "x", "steps": self.STEPS})
        run = self.service.run_playbook(self.me, book["id"])
        self.finish("dee", run["job"], "r" * 20000)
        self.assertLessEqual(len(self.service.jobs(self.me)["jobs"][0]["goal"]), 20000)


class MemoryAndNewsTest(CompanyCase):
    def test_memory(self):
        note = self.service.remember(self.co.agent("dee"), "We use navy blue", "decision")
        self.service.remember(self.me, "Closed on Sundays")
        self.refused("not_your_branch", self.service.remember, self.co.agent("dee"), "x", "fact", "eng")
        self.refused("not_your_branch", self.service.remember, self.co.agent("fox"), "x")
        self.refused("invalid", self.service.remember, self.me, "x", "gossip")
        self.assertEqual([row["text"] for row in self.service.recall(self.co.agent("ada"))["memory"]], ["Closed on Sundays"])
        self.assertEqual([row["text"] for row in self.service.recall(self.co.agent("eve"), "NAVY blue")["memory"]], ["We use navy blue"])
        self.refused("not_found", self.service.retire_memory, self.co.agent("ada"), note["id"])
        self.refused("not_yours", self.service.retire_memory, self.co.agent("eve"), note["id"])
        self.service.retire_memory(self.co.agent("dee"), note["id"])
        self.assertEqual(self.service.recall(self.co.agent("eve"), "navy")["memory"], [])

    def test_catching_up(self):
        job = self.co.working("dee")
        seen = self.service.catch_up(self.co.agent("ada"))
        self.assertEqual([row["id"] for row in seen["jobs"]], [job["id"]])
        self.service.mark_seen("ada", seen["seq"])
        self.assertEqual(self.service.catch_up(self.co.agent("ada"))["jobs"], [])
        self.co.move("dee", job, "done", result="x")
        self.service.post(self.co.agent("ada"), "company", "mine")
        self.service.post(self.co.agent("ben"), "company", "y" * 900)
        news = self.service.catch_up(self.co.agent("ada"))
        self.assertEqual([row["state"] for row in news["jobs"]], ["done"])
        self.assertEqual([(row["author"], len(row["text"]), row["cut"]) for row in news["messages"]], [("ben", 500, True)])
        self.service.mark_seen("ada", 1)                                                         # never goes back
        self.assertEqual(self.service.member(self.me, "ada")["last_seen_event"], seen["seq"])
        self.co.clock.now += 100
        later = self.co.clock.ms()
        self.co.clock.now += 100
        self.service.post(self.me, "company", "after")
        self.assertEqual([row["text"] for row in self.service.catch_up(self.me, later)["messages"]], ["after"])

    def test_news_is_bounded(self):
        for number in range(40):
            self.service.post(self.me, "company", f"Line {number}")
        news = self.service.catch_up(self.me, 0)
        self.assertEqual((len(news["messages"]), news["messages"][-1]["text"], news["more"]), (30, "Line 39", True))

    def test_search_takes_words_as_words(self):
        self.co.job(title="100% cotton_shirt O'Neill", to_agent="dee")
        find = lambda text: len(self.service.search(self.me, text)["jobs"])  # noqa: E731
        self.assertEqual([find(text) for text in ("100%", "COTTON_ o'neill", "%", "cottonxshirt", "' OR 1=1 --", "#1")], [1, 1, 1, 0, 0, 1])
        self.co.job(title="ÜBERSICHT", to_agent="dee")
        self.assertEqual(find("übersicht"), 1)
        self.refused("missing", self.service.search, self.me, "  ")
        self.assertEqual([row["agent"] for row in self.service.search(self.me, "dee")["members"]], ["dee"])


class LiveTest(CompanyCase):
    def test_state_and_stream_fit_together(self):
        state = self.service.state(self.me)
        sub = self.co.space.bus.subscribe([("org", "*", "*")], since=state["seq"])
        job = self.co.job()
        frame = sub.get(timeout=1)
        self.assertEqual((frame["seq"], frame["event"]["type"]), (state["seq"] + 1, "org.job"))
        self.assertEqual((frame["event"]["job"]["id"], frame["event"]["from"], frame["event"]["to"]), (job["id"], None, "requested"))
        self.assertEqual(self.service.state(self.me)["seq"], self.co.space.bus.seq)
        with self.co.store.read() as tx:
            self.assertEqual([frame["seq"] for frame in self.co.frames], [row["seq"] for row in tx.rows("event", "ORDER BY seq")])

    def test_health_comes_from_real_work(self):
        health = lambda: {row["id"]: row["health"]["level"] for row in self.service.overview(self.me)["branches"]}  # noqa: E731
        self.assertEqual(health(), {"art": "calm", "eng": "calm"})
        job = self.co.working("dee")
        self.assertEqual(health()["art"], "busy")
        self.co.move("dee", job, "blocked", reason="No paint")
        self.assertEqual(health()["art"], "stuck")
        told = [event for event in self.co.life if event["type"] == "branch.health" and event["branch"] == "art"]
        self.assertEqual((told[-1]["level"], told[-1]["blocked"]), ("stuck", 1))
        self.co.move("dee", job, "waiting", waiting={"kind": "human"})
        self.assertEqual(health()["art"], "needs")
        self.co.move("person", job, "cancelled")
        self.assertEqual(health()["art"], "calm")
        self.co.job(to_agent="dee", due=self.co.clock.ms() + 1000)
        self.co.clock.now += 5
        self.assertEqual(health()["art"], "stuck")

    def test_life_never_carries_words(self):
        job = self.co.job("ada", to_agent="dee", title="Private title", goal="Private goal")
        self.co.move("dee", job, "accepted")
        self.service.post(self.co.agent("dee"), job["id"], "Private words")
        self.co.move("dee", job, "blocked", reason="Private reason")
        self.assertNotIn("Private", repr(self.co.life))
        self.assertTrue(all(event.get("job") or event["type"] == "branch.health" for event in self.co.life))

    def work(self):
        """What the office was shown since the last look: ``(type, agent, to)``."""
        seen = [(event["type"], event["agent"], event.get("to", event.get("on"))) for event in self.co.life if event["type"].startswith("work.")]
        self.co.life.clear()
        return seen

    def test_the_office_shows_only_what_happened(self):
        self.service.set_branch(self.me, "art", {"autonomy": "ask"})
        job = self.co.job("ada", to_agent="dee")
        self.assertEqual(self.work(), [("work.request", "ada", None)])                 # not on dee's desk before the OK
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], True)
        self.assertEqual(self.work(), [("work.request", "ada", "dee")])
        self.co.move("dee", job, "accepted")
        self.co.move("dee", job, "blocked", reason="No paint")
        self.work()
        self.service.handoff(self.co.agent("dee"), job["id"], "ben")
        self.service.answer_handoff(self.co.agent("ben"), job["id"], False)
        self.assertEqual(self.work(), [("work.handoff", "dee", "ben"), ("work.decline", "ben", "dee"), ("work.blocked", "dee", None)])
        self.co.clock.now += 1
        self.service.handoff(self.co.agent("dee"), job["id"], "ben")
        self.service.answer_handoff(self.co.agent("ben"), job["id"], True)
        self.assertEqual(self.work(), [("work.handoff", "dee", "ben"), ("work.accept", "ben", "dee"), ("work.blocked", "ben", None)])
        self.service.takeover(self.me, job["id"], "cy")
        self.assertEqual(self.work(), [("work.handoff", "ben", "cy"), ("work.blocked", "cy", None)])
        self.service.takeover(self.me, job["id"])
        self.assertEqual(self.work(), [("work.wait.end", "cy", None)])
        no = self.co.job("ada", to_agent="dee")
        self.work()
        self.service.answer_approval(self.me, self.service.approvals(self.me)["approvals"][0]["id"], False)
        self.assertEqual(self.work(), [("work.wait.end", "dee", None)])                # a person's no is not dee declining
        self.assertEqual(self.service.job(self.me, no["id"])["state"], "declined")
        self.co.move("person", self.co.job("person", to_agent="dee"), "accepted")
        self.assertEqual(self.work(), [("work.request", None, "dee")])                 # nor a person's yes dee accepting

    def test_huddles_are_people_really_talking(self):
        job = self.co.working("dee", "ada")
        live = lambda: [row["agents"] for row in self.service.state(self.me)["huddles"]]  # noqa: E731
        self.service.post(self.co.agent("dee"), job["id"], "One")
        self.assertEqual(live(), [])
        self.service.post(self.co.agent("ada"), job["id"], "Two")
        self.assertEqual(live(), [["ada", "dee"]])
        self.assertEqual([event["agents"] for event in self.co.life if event["type"] == "huddle.start"], [["ada", "dee"]])
        self.co.clock.now += 11 * 60
        self.service._ticked = -1e9
        self.service.claim(1)
        self.assertEqual(live(), [])
        self.assertEqual([event["job"] for event in self.co.life if event["type"] == "huddle.end"], [job["id"]])

    def test_after_a_restart_the_office_is_told_what_stands_open(self):
        job = self.co.working("dee")
        self.co.move("dee", job, "waiting", waiting={"kind": "agent", "on": "ben"})
        self.co.life.clear()
        self.service.announce()
        self.assertEqual([(event["type"], event.get("on")) for event in self.co.life if event["type"] != "branch.health"], [("work.wait", "ben")])
        self.assertEqual({event["branch"] for event in self.co.life if event["type"] == "branch.health"}, {"art", "eng"})


if __name__ == "__main__":
    unittest.main()
