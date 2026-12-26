"""Organization layer, the rules alone: state machine, policy, routing, text (contract sections 4 and 5)."""

import itertools
import random
import unittest

from test_org_core_lib import OrgError, model

# The contract's table, written down again here so that a change of the code's table is noticed.
CONTRACT = {
    "requested": {"accepted", "declined", "cancelled"},
    "accepted": {"working", "waiting", "blocked", "declined", "cancelled"},
    "working": {"waiting", "review", "blocked", "done", "failed", "cancelled"},
    "waiting": {"working", "blocked", "failed", "cancelled"},
    "review": {"done", "working", "cancelled"},
    "blocked": {"working", "waiting", "failed", "cancelled"},
    "failed": {"working", "cancelled"},
    "done": set(), "declined": set(), "cancelled": set(),
}
PERSON = model.person("test")
WAIT = {"kind": "agent", "on": "zoe", "note": ""}


def job(state, **over):
    return {"state": state, "owner_kind": "agent", "owner": "own", "reviewer_kind": "agent", "reviewer": "rev",
            "from_kind": "agent", "from_id": "req", "result": "", **over}


def agent(key):
    return model.agent_actor(key, "test")


def plan(row, to, actor, **options):
    """plan_move with everything the target state needs."""
    options.setdefault("reason", "because" if to in model.REASON_STATES else "")
    options.setdefault("result", "the result" if to == "done" else "")
    options.setdefault("waiting", WAIT if to == "waiting" else None)
    return model.plan_move(row, to, actor, **options)


class StateMachineTest(unittest.TestCase):
    def test_the_table_is_the_contracts(self):
        self.assertEqual({state: set(moves) for state, moves in model.MOVES.items()}, CONTRACT)
        self.assertEqual(set(model.FINAL_STATES), {"done", "declined", "cancelled"})

    def test_every_pair_of_states_for_a_person(self):
        for old, new in itertools.product(CONTRACT, CONTRACT):
            allowed = new in CONTRACT[old] or (new == "requested" and old in ("done", "declined"))
            with self.subTest(old=old, new=new):
                if allowed:
                    self.assertEqual(plan(job(old), new, PERSON)["state"], new)
                else:
                    with self.assertRaises(OrgError) as caught:
                        plan(job(old), new, PERSON)
                    self.assertEqual((caught.exception.status, caught.exception.code), (409, "bad_move"))

    def test_who_may_move(self):
        """Agents: the owner does the work, the reviewer judges it, whoever asked may cancel. Nobody else anything."""
        for old, new in itertools.product(CONTRACT, CONTRACT):
            for who in ("own", "rev", "req", "other"):
                row = job(old)
                may = new in CONTRACT[old] and (
                    who == "req" if new == "cancelled" else who == "rev" if old == "review" else who == "own")
                with self.subTest(old=old, new=new, who=who):
                    self.assertEqual(new in model.moves_for(row, agent(who)), may)
                    if may or (old, new, who) == ("working", "working", "own"):     # (still on it: said, not moved)
                        plan(row, new, agent(who))
                    else:
                        with self.assertRaises(OrgError) as caught:
                            plan(row, new, agent(who))
                        self.assertIn(caught.exception.status, (403, 409))

    def test_same_name_of_another_kind_is_somebody_else(self):
        row = job("working", owner_kind="human", owner="owner")
        self.assertEqual(model.moves_for(row, agent("owner")), ())

    def test_owner_who_is_also_reviewer_never_finishes_its_review(self):
        row = job("review", reviewer="own")
        with self.assertRaises(OrgError) as caught:
            plan(row, "done", agent("own"))
        self.assertEqual(caught.exception.code, "not_yours")

    def test_what_states_need(self):
        for to, old, code in (("blocked", "working", "reason_needed"), ("declined", "requested", "reason_needed"),
                              ("failed", "working", "reason_needed"), ("done", "working", "result_needed"),
                              ("waiting", "working", "waiting_needed")):
            with self.subTest(to=to), self.assertRaises(OrgError) as caught:
                model.plan_move(job(old), to, agent("own"))
            self.assertEqual((caught.exception.status, caught.exception.code), (400, code))
        self.assertEqual(model.plan_move(job("review", result="r"), "done", agent("rev"))["state"], "done")

    def test_review_comes_first_where_the_branch_wants_it(self):
        for review in ("other", "human"):
            with self.assertRaises(OrgError) as caught:
                plan(job("working"), "done", agent("own"), review=review)
            self.assertEqual(caught.exception.code, "review_first")
            self.assertEqual(plan(job("working"), "done", PERSON, review=review)["state"], "done")

    def test_random_walks_keep_the_rules(self):
        rng = random.Random(20261222)
        for _walk in range(300):
            row = job("requested", reviewer_kind=None, reviewer=None, waiting_kind=None, waiting_on=None, reason="", closed=None)
            for _step in range(25):
                actor = rng.choice([PERSON, agent("own"), agent("rev"), agent("req"), agent("other")])
                to = rng.choice(list(CONTRACT) + ["nonsense"])
                before = dict(row)
                try:
                    patch = model.plan_move(row, to, actor, reason=rng.choice(["", "why"]), result=rng.choice(["", "res"]) if
                                            to in ("review", "done") else "", waiting=WAIT if to == "waiting" else None,
                                            review=rng.choice(model.REVIEW))
                except OrgError:
                    self.assertEqual(row, before)      # a refusal changes nothing
                    continue
                row.update(patch)
                if row["state"] == "review":
                    row.update(reviewer_kind="agent", reviewer="rev")
                self.assertTrue(to in CONTRACT[before["state"]] or (actor.is_person and to == "requested")
                                or (before["state"] == to == "working" and actor.id == "own"))
                self.assertEqual(row["waiting_kind"] is not None, row["state"] == "waiting")
                if row["state"] in model.REASON_STATES:
                    self.assertTrue(row["reason"])
                if row["state"] == "done":
                    self.assertTrue(row["result"])


class PolicyTest(unittest.TestCase):
    def member(self, agent_key, duties=(), ready=True, paused=False, load=0):
        return {"agent": agent_key, "duties": list(duties), "ready": ready, "paused": paused, "open_jobs": load}

    def test_routing_order(self):
        staff = [self.member("a", ["logos"], load=3), self.member("b", ["logos", "print"], load=1), self.member("c"),
                 self.member("d", ["film"], ready=False), self.member("e", ["film"], paused=True)]
        self.assertEqual(model.route(staff, "c", to_agent="a")[:2], ("a", "named"))
        self.assertEqual(model.route(staff, "c", duty="logos")[:2], ("b", "duty"))             # the least busy
        self.assertEqual(model.route(staff, "c", duty="logos", requester="b")[:2], ("a", "duty"))
        self.assertEqual(model.route(staff, "c", duty="print", requester="b")[:2], ("b", "duty"))   # its own duty after all
        self.assertEqual(model.route(staff, "c", duty="film")[:2], ("c", "lead"))
        self.assertEqual(model.route(staff, None, duty="film")[:2], ("", "person"))
        self.assertEqual(model.route(staff, "c", requester="c")[:2], ("", "person"))
        self.assertEqual(model.route(staff, "d")[:2], ("", "person"))
        self.assertTrue(model.route(staff, "c", to_agent="e").why)                             # named, but paused: says so
        with self.assertRaises(OrgError):
            model.route(staff, "c", to_agent="d")

    def test_duties_match_exactly(self):
        staff = [self.member("a", ["logo design"])]
        for near in ("logo", "design", "Logo design", "logo designs"):
            self.assertEqual(model.route(staff, None, duty=near).how, "person", near)

    def test_routing_and_reviews_never_pick_somebody_unready_or_the_owner(self):
        rng = random.Random(7)
        for _ in range(3000):
            staff = [self.member(key, rng.sample(["x", "y", "z"], rng.randint(0, 3)), rng.random() < .6, rng.random() < .3,
                                 rng.randint(0, 4)) for key in "abcde"[:rng.randint(0, 5)]]
            lead, asker = rng.choice(["a", "b", None]), rng.choice(["a", "c", ""])
            free = {row["agent"] for row in staff if row["ready"] and not row["paused"]}
            chosen = model.route(staff, lead, duty=rng.choice(["", "x", "q"]), requester=asker)
            self.assertTrue(chosen.agent in free if chosen.agent else chosen.how == "person")
            owner = rng.choice("abcde")
            kind, ident = model.pick_reviewer(rng.choice(model.REVIEW), staff, lead, owner)
            self.assertTrue((kind, ident) == ("human", "owner") or (kind == "agent" and ident in free - {owner}))

    def test_who_may_send_work(self):
        policy = {**model.default_branch("art"), "accepts": "listed", "accepts_list": ["ada", "ops"]}
        self.assertTrue(model.may_reach(policy, "ada", "eng"))
        self.assertTrue(model.may_reach(policy, "zed", "ops"))
        self.assertTrue(model.may_reach(policy, "dee", "art"))
        self.assertFalse(model.may_reach(policy, "ben", "eng"))
        self.assertFalse(model.may_reach(policy, "fox", None))
        self.assertFalse(model.may_reach({**policy, "accepts": "members"}, "ada", "eng"))

    def test_the_office_ceiling_always_holds(self):
        policy = {**model.default_branch("art"), "limits": {**model.BRANCH_LIMITS, "wakesPerHour": 900}}
        for autonomy in model.AUTONOMY:
            limits = model.effective_limits({**policy, "autonomy": autonomy}, model.SETTINGS)
            self.assertTrue(all(limits[name] <= model.OFFICE_LIMITS[name] for name in model.LIMIT_NAMES))
        self.assertEqual(model.effective_limits({**policy, "autonomy": "free"}, model.SETTINGS), model.OFFICE_LIMITS)

    def test_a_person_can_turn_limits_off(self):
        policy, row = model.default_branch("art"), {"at": 1, "by": "me", "accepted": model.COSTS_ACCEPTED}
        branch, office = ({**model.SETTINGS, "limitsOff": off} for off in ({"office": None, "branches": {"art": row}}, {"office": row, "branches": {}}))
        self.assertEqual(model.effective_limits(policy, branch), model.UNLIMITED)
        self.assertEqual(model.effective_limits({**policy, "id": "eng"}, branch), model.BRANCH_LIMITS)
        self.assertEqual(model.effective_limits(policy, office), model.BRANCH_LIMITS, "a branch keeps its own")
        self.assertEqual(model.effective_limits({**policy, "autonomy": "free"}, office), model.UNLIMITED)

    def test_health_says_the_most_urgent_true_thing(self):
        level = lambda **counts: model.branch_health(counts)["level"]  # noqa: E731
        self.assertEqual(level(), "calm")
        self.assertEqual(level(done=4), "calm")
        self.assertEqual(level(working=1), "busy")
        self.assertEqual(level(working=1, blocked=1), "stuck")
        self.assertEqual(level(working=1, overdue=1), "stuck")
        self.assertEqual(level(blocked=1, approvals=1), "needs")
        self.assertEqual(level(waiting=1, on_person=1), "needs")


class TextTest(unittest.TestCase):
    def test_control_characters_go_and_lines_stay(self):
        dirty = "a\x00b\x1b[31m\u202egnp.exe\ud800\r\nnext\tcell\x7f"
        self.assertEqual(model.clean_text(dirty, "message"), "ab[31mgnp.exe\nnext\tcell")
        self.assertEqual(model.clean_text("  two\n lines ", "title", lines=False), "two lines")

    def test_too_long_is_refused_not_cut(self):
        model.clean_text("x" * 160, "title")
        for text in ("x" * 161, "x" * 10_000_000):
            with self.assertRaises(OrgError) as caught:
                model.clean_text(text, "title")
            self.assertEqual(caught.exception.code, "too_long")

    def test_only_text_is_text(self):
        for value in (3, True, ["a"], {"a": 1}, 1.5):
            with self.assertRaises(OrgError):
                model.clean_text(value, "title")

    def test_mentions(self):
        names = {"ada": "Ada", "bob": "Bob", "bob-2": "Bob Two", "x1": "Sam", "x2": "Sam"}
        found = lambda text: model.find_mentions(text, names)  # noqa: E731
        self.assertEqual(found("Hi @Ada and @bob!"), ["ada", "bob"])
        self.assertEqual(found("@Bob Two, please"), ["bob-2"])
        self.assertEqual(found("@bobby or mail ada@bob.example or a/@ada"), [])
        self.assertEqual(found("@Sam?"), [])                     # two agents share the name: nobody is guessed
        self.assertEqual(found("@x2 then"), ["x2"])

    def test_actors_are_not_made_from_data(self):
        for forged in ({"kind": "human", "id": "owner"}, ("human", "owner", ""), None, model.Actor("boss", "owner", ""),
                       model.Actor("agent", "", "")):
            with self.assertRaises(OrgError) as caught:
                model.check_actor(forged)
            self.assertEqual(caught.exception.status, 403)


if __name__ == "__main__":
    unittest.main()
