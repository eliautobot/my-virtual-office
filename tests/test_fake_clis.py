"""The fake provider CLIs (tests/tools/fake-*) against the office's OWN provider classes (app/providers/*.py).

Proves each fake speaks what the office runs and parses: a reply, thinking where the CLI has it, a tool step, stop of a
slow reply, chat lists/history/delete. (Codex is not an office CLI: tests/test_pl_codex_*.mjs.) Scratch HOME per test (the
fakes keep state under it), no real CLI, no account, no network.
Run: python3 tests/test_fake_clis.py
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
TREE = os.path.dirname(HERE)
TOOLS = os.path.join(HERE, "tools")
sys.path.insert(0, os.path.join(TREE, "app"))


class _Scratch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vo-fake-cli-")
        self._env = dict(os.environ)
        os.environ["HOME"] = self.tmp
        os.environ["VO_STATUS_DIR"] = os.path.join(self.tmp, "data")
        os.environ["FAKE_STEP_DELAY"] = "0.01"
        os.environ["FAKE_SLOW_STEP"] = "0.2"
        os.environ["FAKE_SLOW_WORDS"] = "40"
        os.makedirs(os.environ["VO_STATUS_DIR"], exist_ok=True)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self._env)
        import shutil
        shutil.rmtree(self.tmp, ignore_errors=True)


def _stop_while_slow(test, send, interrupt, prefix):
    result = {}
    th = threading.Thread(target=lambda: result.update(send()), daemon=True)
    th.start()
    time.sleep(1.5)
    stop = interrupt()
    test.assertTrue(stop.get("ok"), stop)
    th.join(15)
    test.assertFalse(th.is_alive(), "the run ended after stop")
    test.assertFalse(result.get("ok"), result)
    test.assertNotIn("w40", result.get("reply", ""))
    return result


class ClaudeCode(_Scratch):
    def provider(self):
        from providers.claude_code import ClaudeCodeProvider
        return ClaudeCodeProvider(home_path=os.path.join(self.tmp, ".claude"), binary=os.path.join(TOOLS, "fake-claude"),
                                  workspace_root=os.path.join(self.tmp, "claude-agents"), include_native_agents=False,
                                  register_native_agents=False)

    def test_health_reply_tool_resume_and_session_file(self):
        p = self.provider()
        t = p.test()
        self.assertTrue(t.get("ok"), t)
        self.assertIn("main", [a.get("profile") for a in t.get("agents") or []])
        snaps = []
        out = p.send_chat_message("main", "hi claude [[tool]]", on_progress=snaps.append)
        self.assertTrue(out.get("ok"), out)
        self.assertEqual(out.get("reply"), "Fake Claude reply 1: hi claude")
        tools = out.get("tools") or []
        self.assertEqual([x.get("name") for x in tools], ["Bash"], tools)
        self.assertEqual(tools[0].get("arguments", {}).get("command"), "echo fake-tool-ok")
        self.assertIn("fake-tool-ok", str(tools[0].get("result") or ""))
        self.assertTrue(any(0 < len(x.get("reply") or "") < len(out["reply"]) for x in snaps), "partial text streamed")
        sid = out.get("sessionId")
        again = p.send_chat_message("main", "and again", session_id=sid)
        self.assertEqual(again.get("reply"), "Fake Claude reply 2: and again")
        self.assertEqual(again.get("sessionId"), sid)
        import glob
        files = glob.glob(os.path.join(self.tmp, ".claude", "projects", "*", sid + ".jsonl"))
        self.assertEqual(len(files), 1, files)
        bad = p.send_chat_message("main", "x", session_id="00000000-dead-4000-8000-000000000000")
        self.assertFalse(bad.get("ok"), bad)

    def test_stop_slow(self):
        p = self.provider()
        _stop_while_slow(self, lambda: p.send_chat_message("main", "long [[slow]]"), lambda: p.interrupt("main"), "Fake Claude")

    def test_error(self):
        out = self.provider().send_chat_message("main", "x [[error]]")
        self.assertFalse(out.get("ok"), out)


class OpenCode(_Scratch):
    def provider(self):
        from providers.opencode import OpenCodeProvider
        return OpenCodeProvider(home_path=os.path.join(self.tmp, ".config", "opencode"), binary=os.path.join(TOOLS, "fake-opencode"),
                                workspace_root=os.path.join(self.tmp, "opencode-agents"), enabled=True)

    def test_reply_tool_sessions_export_delete(self):
        p = self.provider()
        self.assertTrue(p.test().get("ok"))
        self.assertIn("main", [a.get("profile") for a in p.discover_agents()])
        att = os.path.join(self.tmp, "note.txt")
        open(att, "w").write("x")
        out = p.send_chat_message("main", "hey open [[tool]]")
        self.assertTrue(out.get("ok"), out)
        self.assertEqual(out.get("reply"), "Fake OpenCode reply 1: hey open")
        self.assertEqual([x.get("name") for x in out.get("tools") or []], ["bash"])
        self.assertEqual((out.get("tools") or [{}])[0].get("status"), "done")
        sid = out.get("sessionId")
        self.assertTrue(sid.startswith("ses_fake"), sid)
        again = p.send_chat_message("main", "two", session_id=sid)
        self.assertEqual(again.get("reply"), "Fake OpenCode reply 2: two")
        lst = p.list_sessions("main")
        self.assertEqual([r.get("id") for r in lst.get("sessions") or []], [sid], lst)
        ex = p.export_session("main", sid)
        self.assertEqual(len(ex["session"]["messages"]), 4, ex)
        self.assertTrue(p.delete_session("main", sid).get("deleted"))
        self.assertEqual(p.list_sessions("main").get("sessions"), [])

    def test_stop_slow(self):
        p = self.provider()
        _stop_while_slow(self, lambda: p.send_chat_message("main", "long [[slow]]"), lambda: p.interrupt("main"), "Fake OpenCode")


class Antigravity(_Scratch):
    def provider(self):
        from providers.antigravity import AntigravityProvider
        return AntigravityProvider(home_path=os.path.join(self.tmp, ".gemini", "config"), binary=os.path.join(TOOLS, "fake-agy"),
                                   workspace_root=os.path.join(self.tmp, "antigravity-agents"), enabled=True)

    def test_health_agents_reply_conversation(self):
        p = self.provider()
        t = p.test()
        self.assertTrue(t.get("ok"), t)
        self.assertEqual([a.get("profile") for a in p.discover_agents()], ["gravity"])
        out = p.send_chat_message("gravity", "hello agy")
        self.assertTrue(out.get("ok"), out)
        self.assertEqual(out.get("reply"), "Fake Antigravity reply 1: hello agy")
        cid = out.get("sessionId")
        self.assertTrue(cid.startswith("conv-fake-"), out)
        again = p.send_chat_message("gravity", "again", session_id=cid)
        self.assertEqual(again.get("reply"), "Fake Antigravity reply 2: again")

    def test_stop_slow(self):
        p = self.provider()
        _stop_while_slow(self, lambda: p.send_chat_message("gravity", "long [[slow]]"), lambda: p.interrupt("gravity"), "Fake Antigravity")


if __name__ == "__main__":
    unittest.main(verbosity=1)
