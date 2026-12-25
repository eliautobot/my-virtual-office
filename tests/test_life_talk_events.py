"""Who talks to whom ("talk" events, the lines of office-life/talk.js): what each source tells, in which order, that nothing
stays open, and that no word of a conversation is in it. No provider is contacted."""

import json
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for extra in (os.path.join(ROOT, "app"), os.path.join(ROOT, "tests")):
    if extra not in sys.path:
        sys.path.insert(0, extra)

import office_life  # noqa: E402
import provider_layer_turns as layer_turns  # noqa: E402
from office_life import bus as life_bus, events, hooks, sources as S  # noqa: E402
from office_org import delivery  # noqa: E402
from test_org_agents_lib import AgentsCase, finish  # noqa: E402
from test_pl_life import OFFICE, Clock, make_ctx, oc  # noqa: E402


def told(seen):
    """[(phase, who, to whom or which chat)] of the talk events, in order."""
    return [(ev["phase"], ev.get("agent", ""), ev.get("to") or ev.get("chat")) for ev in seen if ev["type"] == "talk"]


class EventTest(unittest.TestCase):
    def setUp(self):
        self.clock, self.roster = Clock(), {"a", "b", "c"}
        self.bus = life_bus.LifeBus(roster=lambda: self.roster, clock=self.clock)

    def put(self, phase, agent=None, **more):
        return self.bus.publish({"type": "talk", "phase": phase, **({"agent": agent} if agent else {}), **more})

    def test_what_is_a_conversation(self):
        good = [dict(agent="a", to="b"), dict(agent="a", chat="t", agents=["a", "b"]), dict(chat="t", agents=["a", "b"], branch="ENG")]
        bad = [dict(agent="a", to="a"), dict(agent="a"), dict(to="b"), dict(agent="a", chat="t", agents=["a"]), dict(agent="c", chat="t", agents=["a", "b"]), dict(chat="t")]
        for fields in good:
            self.assertIsNotNone(events.clean({"type": "talk", "phase": "say", **fields}), fields)
        for fields in bad:
            self.assertIsNone(events.clean({"type": "talk", "phase": "say", **fields}), fields)
        self.assertIsNone(events.clean({"type": "talk", "agent": "a", "to": "b"}), "without a phase")
        self.assertIsNone(events.clean({"type": "talk", "phase": "sing", "agent": "a", "to": "b"}))
        self.assertIsNone(events.clean({"type": "talk", "phase": "write", "chat": "t", "agents": ["a", "b"]}), "a person is not shown writing")
        self.assertNotIn("text", events.clean({"type": "talk", "phase": "say", "agent": "a", "to": "b", "text": "secret"}))

    def test_an_answer_is_open_until_it_ends(self):
        self.assertIsNotNone(self.put("think", "a", to="b"))
        self.assertIsNone(self.put("think", "a", to="b"), "nothing new")
        self.assertIsNotNone(self.put("write", "a", to="b"))
        self.put("think", "c", chat="t", agents=["a", "c"], branch="ENG")
        talks = self.bus.open_state()["talks"]
        self.assertEqual([(ev["agent"], ev["phase"], ev.get("to"), ev.get("agents")) for ev in talks], [("a", "write", "b", None), ("c", "think", None, ["a", "c"])])
        self.assertIsNotNone(self.put("end", "a", to="b"))
        self.assertIsNone(self.put("end", "a", to="b"), "it was over")
        self.put("end", "c", chat="t", agents=["a", "c"])
        self.assertNotIn("talks", self.bus.open_state())

    def test_an_answer_that_lost_its_end_is_not_shown_for_ever(self):
        self.put("write", "a", to="b")
        self.clock.advance(life_bus.TALK_MAX_MS / 1000 + 1)
        self.assertNotIn("talks", self.bus.open_state())

    def test_one_message_is_told_once(self):
        self.assertIsNotNone(self.put("say", "a", to="b", ref="m1"))
        self.assertIsNone(self.put("say", "a", to="b", ref="m1"))
        self.assertIsNotNone(self.put("say", "a", to="b", ref="m2"))
        self.assertIsNotNone(self.put("say", "b", to="a", ref="m1"))

    def test_only_who_is_in_the_office(self):
        self.assertIsNone(self.put("say", "a", to="gone"))
        self.assertIsNone(self.put("say", "gone", to="a"))
        frame = self.put("say", "a", chat="t", agents=["a", "gone", "b"])
        self.assertEqual(frame["event"]["agents"], ["a", "b"])
        self.assertIsNone(self.put("say", "a", chat="t", agents=["a", "gone"]))
        self.put("write", "a", to="b")
        self.roster = {"b", "c"}
        self.assertIsNotNone(self.put("end", "a", to="b"), "somebody who left has stopped too")
        self.roster = {"a", "b", "c"}
        self.assertNotIn("talks", self.bus.open_state())

    def test_nothing_is_written_down(self):
        journal = mock.Mock()
        self.bus.configure(journal=journal)
        for phase in ("say", "think", "write", "end"):
            self.put(phase, "a", to="b")
        journal.append.assert_not_called()

    def test_switched_off_it_still_knows_what_ended(self):
        on = [True]
        self.bus.configure(enabled=lambda: on[0])
        self.put("write", "a", to="b")
        on[0] = False
        self.assertIsNone(self.put("end", "a", to="b"))
        on[0] = True
        self.assertNotIn("talks", self.bus.open_state())


class CompanyTalkTest(AgentsCase):
    def setUp(self):
        super().setUp()
        self.bus, self.seen = life_bus.LifeBus(), []
        self.bus.add_event_listener(lambda ev: self.seen.append(dict(ev)))
        self.co.life.clear()

    def heard(self):
        """What the bus makes of what the company told it."""
        for event in self.co.life:
            self.bus.publish(event)
        self.co.life.clear()
        return told(self.seen)

    def streaming(self, *kinds):
        """The provider also tells these events of its run."""
        real = self.provider

        def turn(agent, text, timeout, label, on_event, **private):
            for kind in kinds:
                on_event({"type": kind, "text": "secret"})
            return real(agent, text, timeout, label, on_event, **private)
        return turn

    def start(self, script, *kinds):
        self.provider.script = script
        self.worker = delivery.Worker(self.service, self.streaming(*kinds))
        self.worker.start()

    def test_one_asks_and_is_answered(self):
        self.service.post(self.co.agent("ada"), "dee", "What is the secret colour?")
        self.start(lambda agent, note, number: "Green." if agent == "dee" else "nothing to add", "thinking", "run.delta", "run.delta", "tool.start", "run.delta")
        self.settle()
        heard = self.heard()
        self.assertEqual(heard[0], ("say", "ada", "dee"))
        # (what she makes of the answer is a turn of its own, and may begin before his is written down as over)
        self.assertEqual([one for one in heard if one[1] == "dee"], [("think", "dee", "ada"), ("write", "dee", "ada"), ("think", "dee", "ada"),
                                                                     ("write", "dee", "ada"), ("say", "dee", "ada"), ("end", "dee", "ada")])
        self.assertNotIn("talks", self.bus.open_state(), "nobody is left writing")
        self.assertNotIn("secret", json.dumps(self.seen).lower())

    def test_a_person_and_an_agent_are_no_line(self):
        self.service.post(self.me, "dee", "How are you?")
        self.start(lambda *_: "Fine.", "run.delta")
        self.settle()
        self.assertEqual(self.heard(), [])

    def test_a_group_chat(self):
        thread = self.service.new_session(self.me, "branch:art")["id"]
        members = next(row for row in self.service.groups(self.me)["groups"] if row["key"] == "branch:art")["members"]
        keys = [row["agent"] for row in members]
        self.assertGreater(len(keys), 1)
        self.service.post(self.me, thread, "Hi team")
        self.start(lambda agent, note, number: f"This is {agent}." if agent == keys[0] else "nothing to add", "run.delta")
        self.settle()
        heard = self.heard()
        self.assertEqual(heard[0], ("say", "", thread))
        self.assertEqual(heard[1:5], [("think", keys[0], thread), ("write", keys[0], thread), ("say", keys[0], thread), ("end", keys[0], thread)])
        self.assertEqual([one for one in heard if one[0] == "say"], [("say", "", thread), ("say", keys[0], thread)], "nothing to add is nothing said")
        talk = [ev for ev in self.seen if ev["type"] == "talk"]
        self.assertTrue(all(ev["agents"] == keys and ev["branch"] == "art" for ev in talk))
        self.assertNotIn("talks", self.bus.open_state())

    def test_a_group_of_different_branches_has_no_branch(self):
        room = self.service.save_group(self.me, {"name": "Party", "emoji": "", "color": "#2e9e5b", "members": ["ada", "dee"]})
        thread = self.service.new_session(self.me, room["key"])["id"]
        self.service.post(self.me, thread, "Hi both")
        self.heard()
        self.assertNotIn("branch", self.seen[0])
        self.assertTrue(self.seen[0]["room"], "which group it is, not what it is called")
        self.assertNotIn("name", self.seen[0])
        self.assertEqual(sorted(self.seen[0]["agents"]), ["ada", "dee"])

    def test_the_offices_own_question_is_no_talk(self):
        job = self.co.job("ada", to_agent="dee", title="Paint the door")
        self.start(lambda agent, note, number: "I will look at it." if number == 1 and agent == "dee" else finish(job["id"]) if agent == "dee"
                   else "nothing to add", "run.delta")
        self.settle()
        self.assertTrue(self.provider.questions("dee"), "the office asked where the job stands")
        mine = [one for one in self.heard() if one[1] == "dee" and one[0] != "say"]
        self.assertEqual(mine[:3], [("think", "dee", "ada"), ("write", "dee", "ada"), ("end", "dee", "ada")])
        self.assertEqual(sum(1 for one in mine if one[0] == "write"), 1)
        self.assertNotIn("talks", self.bus.open_state())

    def test_a_turn_that_fails_ends_too(self):
        self.service.post(self.co.agent("ada"), "dee", "Hello?")
        self.start(lambda *_: RuntimeError("lost"), "run.delta")
        self.settle()
        self.assertEqual(self.heard()[-1][0], "end")
        self.assertNotIn("talks", self.bus.open_state())

    def test_trouble_with_the_picture_never_touches_a_turn(self):
        sent = self.service.post(self.co.agent("ada"), "dee", "Hello?")
        with mock.patch.object(self.service, "tell_talks", side_effect=RuntimeError("no picture")):
            self.start(lambda agent, *_: "Hi." if agent == "dee" else "nothing to add", "run.delta")
            self.settle()
        self.assertEqual(self.words(sent["thread"]), [("ada", "Hello?"), ("dee", "Hi.")])


class ToolTalkTest(unittest.TestCase):
    """OpenClaw's sessions_send, as the provider layer tells it."""

    def setUp(self):
        self.clock = Clock()
        self.ctx, self.seen = make_ctx(self.clock)
        self.src = S.Sources(self.ctx, clock=self.clock)
        self.src._layer_office = lambda cid, native: OFFICE.get((cid, native))

    def tell(self, kind, **more):
        self.src.on_layer(oc(kind, agentKey="main", sessionKey="agent:main:main", runId="r1", **more))
        self.src.drain()

    def send(self, tool="t1"):
        self.tell("tool.start", name="sessions_send", toolId=tool, raw=json.dumps({"sessionKey": "agent:ops:main", "message": "secret"}))

    def wait(self):
        self.clock.advance(S.SEND_HOLD_S)
        self.src._flush_sends()

    def test_refused_is_not_sent(self):
        self.tell("run.start")
        self.send()
        self.tell("tool.end", name="sessions_send", toolId="t1", ok=False, text="Tool sessions_send is deferred and not directly callable.")
        self.wait()
        self.assertEqual(told(self.seen), [])

    def test_a_quick_answer_is_shown_whole(self):
        self.tell("run.start")
        self.send()
        self.tell("tool.end", name="sessions_send", toolId="t1", ok=True, text='{"status": "ok", "reply": "Yes."}')
        self.assertEqual(told(self.seen), [("say", "main", "ops"), ("think", "ops", "main"), ("end", "ops", "main"), ("say", "ops", "main")])

    def test_it_waits_for_the_answer(self):
        self.tell("run.start")
        self.send()
        self.assertEqual(told(self.seen), [], "it may still be refused")
        self.wait()
        self.assertEqual(told(self.seen), [("say", "main", "ops"), ("think", "ops", "main")])
        self.clock.advance(9)
        self.tell("tool.end", name="sessions_send", toolId="t1", ok=True, text='{"runId": "x", "status": "ok", "reply": "secret answer"}')
        self.assertEqual(told(self.seen)[2:], [("end", "ops", "main"), ("say", "ops", "main")])
        self.assertNotIn("secret", json.dumps(self.seen))
        self.assertNotIn("talks", self.ctx.bus.open_state())

    def test_no_answer_is_no_answer(self):
        self.tell("run.start")
        self.send()
        self.wait()
        self.tell("tool.end", name="sessions_send", toolId="t1", ok=True, text='{"runId": "x", "status": "accepted", "reply": ""}')
        self.assertEqual(told(self.seen)[2:], [("end", "ops", "main")])

    def test_a_run_that_ends_takes_it_along(self):
        self.tell("run.start")
        self.send()
        self.wait()
        self.tell("run.end", status="stopped")
        self.assertEqual(told(self.seen)[2:], [("end", "ops", "main")])
        self.assertEqual(len(self.src.waits), 0)

    def test_other_tools_say_nothing(self):
        self.tell("run.start")
        self.tell("tool.start", name="exec", toolId="t2", raw='{"command": "ls"}')
        self.tell("tool.end", name="exec", toolId="t2", ok=True, text='{"reply": "x"}')
        self.assertEqual(told(self.seen), [])

    def test_without_handoffs_the_lines_stay(self):
        with mock.patch.object(type(self.ctx), "feature", lambda _ctx, name: name != "handoffs"):
            self.tell("run.start")
            self.send()
            self.wait()
        self.assertEqual([ev for ev in self.seen if ev["type"] == "handoff"], [])
        self.assertEqual(told(self.seen)[0], ("say", "main", "ops"))


class HookTest(unittest.TestCase):
    def test_the_hook(self):
        ctx, seen = make_ctx(Clock())
        with mock.patch.object(office_life, "CTX", ctx):
            hooks.talk(phase="say", agent="main", to="ops", ref=7)
            hooks.talk(phase="say", agent="user", to="ops")
            hooks.talk(phase="say", agent="ops", to="ops")
        self.assertEqual(told(seen), [("say", "main", "ops")])

    def test_what_a_run_event_means(self):
        for event, phase in (({"type": "run.delta"}, "write"), ({"type": "tool.start"}, "think"), ({"type": "thinking"}, "think"), ({"type": "run.end"}, None), (None, None)):
            self.assertEqual(layer_turns.phase_of(event), phase)
            self.assertEqual(delivery.provider_phase(event), phase, "the company reads them the same way")


if __name__ == "__main__":
    unittest.main()
