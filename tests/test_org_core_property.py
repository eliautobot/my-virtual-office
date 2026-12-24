"""Organization layer, random companies: long random sequences of real operations by the right and the wrong people, alone
and from many threads. After every step the record must keep the contract's rules, whatever was tried.

ORG_TEST_SEEDS=<n> runs more sequences, ORG_TEST_SEED=<n> repeats one."""

import os
import random
import tempfile
import unittest

from test_org_core_lib import Company, Roster, OrgError, model, together
from test_org_core_quiet import quiet_by_hand
from test_org_core_store import check_record

STEPS = 160
HOMES = {"ada": "eng", "ben": "eng", "dee": "art", "eve": "art", "gus": "ops", "fox": None}


class Player:
    """Makes one random move. An OrgError is a normal answer; any other exception is a bug."""

    def __init__(self, company, rng, alone=True):
        self.co, self.rng, self.service, self.alone = company, rng, company.service, alone

    def who(self):
        return self.co.me if self.rng.random() < .25 else self.co.agent(self.rng.choice(list(HOMES)))

    def owner_like(self, job):
        """Mostly somebody with a role on the job, so that sequences get far; sometimes anybody."""
        roles = [job[name] for name, kind in (("owner", "owner_kind"), ("reviewer", "reviewer_kind"), ("from_id", "from_kind"))
                 if job[kind] == "agent"] + ([job["offer"]["to"]] if job["offer"] else [])
        return self.co.agent(self.rng.choice(roles)) if roles and self.rng.random() < .8 else self.who()

    def job(self):
        jobs = self.service.jobs(self.co.me, limit=30)["jobs"]
        return self.rng.choice(jobs) if jobs else None

    def step(self):
        rng = self.rng
        move = rng.choice(["request"] * 3 + ["move"] * 12 + ["handoff", "handoff", "answer_handoff", "answer_handoff", "takeover", "post",
                           "post", "ask", "question", "question", "answer", "answer", "answer", "claim", "claim", "settle", "policy", "member", "time", "recover"])
        job = self.job()
        try:
            if job or move in ("request", "policy", "member", "time", "claim"):
                getattr(self, "_" + move)(job)
        except OrgError as exc:
            assert exc.status in (400, 403, 404, 409, 429), exc.payload()
            return exc.code
        self.co.clock.now += rng.choice([0, 0, 1, 40])
        return ""

    def _request(self, job):
        rng = self.rng
        target = {"to_agent": rng.choice(list(HOMES))} if rng.random() < .5 else {"to_branch": rng.choice(["eng", "art", "ops"])}
        parent = {"parent": job["id"]} if job and rng.random() < .4 else {}
        self.service.request_job(self.who(), {"title": f"Job {rng.random()}", "duty": rng.choice(["", "wood", "ink"]), **target, **parent})

    def _move(self, job):
        """Mostly a move somebody may make, so that jobs get far; otherwise anything by anybody."""
        rng, actor, to = self.rng, self.owner_like(job), self.rng.choice(model.JOB_STATES)
        people = [self.co.me] + [self.co.agent(agent) for agent in HOMES]
        legal = [(who, state) for who in people for state in model.moves_for(job, who)
                 if state not in ("cancelled", "declined") or rng.random() < .15]
        if legal and rng.random() < .8:
            actor, to = rng.choice(legal)
        options = {"version": job["version"] - (rng.random() < .1)}
        if to in model.REASON_STATES and rng.random() < .9:
            options["reason"] = "because"
        if to in ("done", "review") and rng.random() < .9:
            options["result"] = "result"
        if to == "waiting":
            kind = rng.choice(model.WAIT_KINDS)
            on = {"agent": rng.choice(list(HOMES)), "branch": rng.choice(["eng", "art"]), "human": None, "approval": None,
                  "time": self.co.clock.ms() + rng.choice([-1, 1000, 90000])}[kind]
            options["waiting"] = {"kind": kind, **({"on": on} if on is not None else {})}
        self.service.move_job(actor, job["id"], to, options)

    def _handoff(self, job):
        self.service.handoff(self.owner_like(job), job["id"], self.rng.choice([*HOMES, "eng", "art", None]))

    def _answer_handoff(self, job):
        self.service.answer_handoff(self.owner_like(job), job["id"], self.rng.random() < .6)

    def _takeover(self, job):
        self.service.takeover(self.who(), job["id"], self.rng.choice([*HOMES, None]))

    def _post(self, job):
        to = self.rng.choice([job["id"], job["id"], "company", "branch:eng", "agent:dee"])
        self.service.post(self.who(), to, f"Words {self.rng.randint(0, 9)} @{self.rng.choice(list(HOMES))}")

    def _ask(self, job):
        self.service.ask_human(self.owner_like(job), job["id"], "May I?")

    def _question(self, job):
        self.service.ask_about(self.owner_like(job), job["id"], f"Which one, {self.rng.randint(0, 5)}?")

    def _answer(self, _job):
        asked = self.service.approvals(self.co.me)["approvals"]
        if asked:
            self.service.answer_approval(self.who() if self.rng.random() < .1 else self.co.me, self.rng.choice(asked)["id"],
                                         self.rng.random() < .7, "note")

    def _claim(self, _job):
        for turn in self.service.claim(3):
            for row in turn["deliveries"] if self.alone else ():
                job = self.service.job(self.co.me, row["job"]) if row["job"] and not row["message"] else None
                if job and row["reason"] not in ("answer", "approval_answered"):       # nobody is woken for what is over
                    assert job["state"] not in model.FINAL_STATES, (row, job)
                    assert row["agent"] in (job["owner"], job["reviewer"], (job["offer"] or {}).get("to")), (row, job)
            self.service.mark([row["id"] for row in turn["deliveries"]],
                              self.rng.choice(["delivered"] * 5 + ["failed", "uncertain", "queued", "cancelled"]))

    def _settle(self, _job):
        rows = self.service.deliveries(self.co.me)["deliveries"]
        if rows:
            self.service.resolve_delivery(self.co.me, self.rng.choice(rows)["id"], self.rng.choice(["resend", "delivered", "cancel"]))

    def _recover(self, _job):
        self.service.recover()

    def _policy(self, _job):
        branch = self.rng.choice(["eng", "art", "ops"])
        members = [agent for agent, home in HOMES.items() if home == branch]
        self.service.set_branch(self.co.me, branch, {
            "autonomy": self.rng.choice(model.AUTONOMY), "review": self.rng.choice(model.REVIEW), "accepts": self.rng.choice(model.ACCEPTS),
            "lead": self.rng.choice([*members, None]), "duty_rule": self.rng.choice(model.DUTY_RULES)})

    def _member(self, _job):
        self.service.set_member(self.co.me, self.rng.choice(list(HOMES)), {
            "duties": self.rng.sample(["wood", "ink"], self.rng.randint(0, 2)), "paused": self.rng.random() < .2})

    def _time(self, _job):
        self.co.clock.now += self.rng.choice([30, 4000])


def check_quiet(test, company):
    """What the service calls quiet is what the contract's sentence says, job by job. How many there are."""
    state = company.service.state(company.me)
    shown = {job["id"]: job["quiet_since"] for job in state["jobs"] if job["quiet"]}
    with company.store.read() as tx:
        minutes = state["settings"]["quietMinutes"]
        true = {job["id"]: quiet_by_hand(tx, job, tx.now, minutes, company.roster.homes) for job in tx.rows("job")}
    test.assertEqual(shown, {ident: since for ident, since in true.items() if since is not None})
    stopped = {row["job"] for row in state["needs"] if row["kind"] == "delivery"}        # (those are listed with the reason)
    test.assertEqual({row["id"]: row["since"] for row in state["needs"] if row["kind"] == "quiet"},
                     {ident: since for ident, since in shown.items() if ident not in stopped})
    for branch in state["branches"]:
        test.assertEqual(branch["health"]["quiet"], sum(job["quiet"] for job in state["jobs"] if job["to_branch"] == branch["id"]))
        test.assertFalse(branch["health"]["quiet"] and branch["health"]["level"] not in ("stuck", "needs"), branch)
    return len(shown)


def check_rules(test, company):
    """The contract's rules on every job, question and delivery there is."""
    check_record(test, company)
    check_quiet(test, company)
    with company.store.read() as tx:
        for job in tx.rows("job"):
            state = job["state"]
            test.assertEqual(job["closed"] is not None, state in model.FINAL_STATES, job)
            test.assertEqual(job["waiting_kind"] is not None, state == "waiting", job)
            test.assertFalse(state == "waiting" and not job["waiting_on"], job)
            if state in model.REASON_STATES:
                test.assertTrue(job["reason"], job)
            if state == "done":
                test.assertTrue(job["result"], job)
            if state == "review":
                test.assertIsNotNone(job["reviewer"], job)
            if state not in ("requested", "declined", "cancelled"):
                test.assertIsNotNone(job["owner"], job)
            if job["reviewer"]:
                test.assertNotEqual((job["reviewer_kind"], job["reviewer"]), (job["owner_kind"], job["owner"]), job)
            if job["offer_to"]:
                test.assertIn(state, model.HANDOFF_STATES, job)
                test.assertNotEqual((job["owner_kind"], job["owner"]), ("agent", job["offer_to"]), job)
        owner, everybody, jobs = {}, {}, {job["id"]: job for job in tx.rows("job")}
        for row in tx.rows("event", "WHERE type = 'org.job' ORDER BY seq"):
            data, job = row["data"], row["job"]
            old, new = data["from"], data["to"]
            if old != new and old is not None:
                test.assertTrue(model.can_move(old, new) or (data["change"] == "reopened" and row["actor_kind"] == "human"
                                                             and old in model.REOPENABLE), row)
            now = (data["owner_kind"], data["owner"])
            if job in owner and now != owner[job]:
                test.assertIn(data["change"], ("accepted_handoff", "taken_over", "reopened"), row)
                if data["change"] == "accepted_handoff":
                    test.assertEqual(now, ("agent", row["actor"]))
            had = everybody.setdefault(job, set())
            if row["actor_kind"] == "agent" and data["change"] == "moved" and new == "done":
                if old == "review":
                    test.assertNotIn(row["actor"], had, row)                  # nobody who had it checks it
                if jobs[job]["version"] == data["version"]:                   # (its rule is still the one of that moment)
                    test.assertIn(jobs[job]["review"], ("none", "other") if old == "review" else ("none",), row)
                test.assertTrue(owner[job] == ("agent", row["actor"]) if old == "working" else owner[job] != ("agent", row["actor"]), row)
            owner[job] = now
            if now[0] == "agent":
                had.add(now[1])
        for row in tx.rows("delivery", "WHERE state = 'queued' AND job IS NOT NULL AND cause_kind <> 'human'"):
            for asked in tx.rows("approval", "WHERE job = ? AND kind = 'start' AND state = 'open'", (row["job"],)):
                test.assertLess(row["created"], asked["created"], (row, asked))   # nobody is woken about it before the OK
        for row in tx.rows("approval"):
            test.assertEqual(row["answered_by"], "owner" if row["state"] in ("approved", "declined") else None)
            if row["state"] == "open" and row["kind"] in ("start", "review", "handoff"):
                job = tx.row("job", row["job"])
                test.assertTrue({"start": job["state"] == "requested", "handoff": job["offer_to"] is not None,
                                 "review": job["state"] == "review" and job["reviewer_kind"] == "human"}[row["kind"]], (row, job))
        for row in tx.query("SELECT job, kind, COUNT(*) AS n FROM approval WHERE state = 'open' AND kind <> 'question' "
                            "AND job IS NOT NULL GROUP BY job, kind, thread, data HAVING n > 1"):
            test.fail(f"asked twice: {row}")
        for row in tx.query("SELECT agent, COUNT(DISTINCT batch) AS n FROM delivery WHERE state = 'sending' GROUP BY agent HAVING n > 1"):
            test.fail(f"two turns at once: {row}")


class RandomCompanyTest(unittest.TestCase):
    def play(self, seed):
        rng = random.Random(seed)
        with tempfile.TemporaryDirectory(prefix="mvo-org-core-") as folder:
            company = Company(folder, Roster(HOMES))
            try:
                player, refused = Player(company, rng), {}
                for number in range(STEPS):
                    code = player.step()
                    refused[code] = refused.get(code, 0) + 1
                    self.quiet += check_quiet(self, company)
                    if number % 8 == 7:
                        check_rules(self, company)
                check_rules(self, company)
                self.assertNotIn("unavailable", refused)
                with company.store.read() as tx:
                    return refused, {row["data"]["to"] for row in tx.rows("event", "WHERE type = 'org.job'")}
            finally:
                company.close()

    def test_random_sequences(self):
        one = os.environ.get("ORG_TEST_SEED")
        seeds = [int(one)] if one else range(int(os.environ.get("ORG_TEST_SEEDS", "14")))
        worked, reached, self.quiet = 0, set(), 0
        for seed in seeds:
            with self.subTest(seed=seed):
                refused, states = self.play(seed)
                worked += refused.get("", 0)
                reached |= states
        if not one:
            self.assertGreater(worked, len(seeds) * STEPS // 3)          # (the sequences really do things ...)
            self.assertEqual(reached, set(model.JOB_STATES))             # (... reach every state ...)
            self.assertGreater(self.quiet, 100)                          # (... and often leave a job quiet)

    def test_many_hands_at_once(self):
        """Six threads play in the same company: nothing breaks, nothing is lost, the rules hold."""
        with tempfile.TemporaryDirectory(prefix="mvo-org-core-") as folder:
            company = Company(folder, Roster(HOMES))
            try:
                def run(number):
                    player = Player(company, random.Random(1000 + number), alone=False)
                    return [player.step() for _ in range(60)]
                for result in together(6, run):
                    self.assertIsInstance(result, list, result)
                check_rules(self, company)
                with company.store.read() as tx:
                    self.assertEqual([frame["seq"] for frame in company.frames], [row["seq"] for row in tx.rows("event", "ORDER BY seq")])
            finally:
                company.close()


if __name__ == "__main__":
    unittest.main()
