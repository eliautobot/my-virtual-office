"""Long single messages through the office bridge. Fixtures only; no providers or real histories."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

_boot = tempfile.TemporaryDirectory(prefix="mvo-long-replies-")
os.environ.setdefault("VO_STATUS_DIR", _boot.name)
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
import server
import office_chat_bridge as ob

TEXT = "abc💡\n" * 41000 + "\n\n|One|Two|\n|---|---|\n|First|Last|\n\nFinal sentence."


class FullReplies(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for p in (patch.object(server, "STATUS_DIR", tmp.name), patch.object(server, "get_roster", return_value=[])):
            p.start()
            self.addCleanup(p.stop)

    def test_native_and_extension_sessions_keep_the_entire_saved_answer(self):
        for kind in ("claude-code", "hermes", "opencode", "antigravity", "extension"):
            with self.subTest(kind=kind):
                ref = {"officeId": "test", "profile": "test", "provider": kind, "transport": "api"}
                rows = [{"role": "user", "text": "x" * 12345}, {"role": "assistant", "text": TEXT}]
                server._save_chat_session_mirror(kind, "test", "session", rows)
                bridge = ob.Bridge(ob.ServerOps(vars(server)), secret=lambda: "fixture")
                tail = bridge.history(ref, "session", {"limit": 1})
                self.assertTrue(tail["messages"][0]["text"] == TEXT)
                before = tail["historyPage"]["next"]
                older = bridge.history(ref, "session", {"limit": 1, "end": before["index"], "anchor": before["key"]})
                self.assertEqual(len(older["messages"][0]["text"]), 12345)
                self.assertIsNone(older["historyPage"]["next"])

    def test_native_exports_survive_import(self):
        items = [{"role": "assistant", "parts": [{"type": "text", "text": TEXT}]}]
        out = server._provider_session_messages({"items": items}, "opencode", "test")
        self.assertTrue(out[0]["text"] == TEXT)
        path = self.root / "synthetic.jsonl"
        path.write_text("".join(json.dumps({"message": {"role": role, "content": TEXT}}) + "\n"
                                for role in ("user", "assistant")), encoding="utf-8")
        rows = server._claude_code_jsonl_to_chat_messages(str(path), {"name": "test"})
        self.assertEqual([len(m["text"]) for m in rows], [len(TEXT), len(TEXT)])

    def test_snapshot_and_incremental_streams_keep_exact_words(self):
        for incremental in (True, False):
            tr = ob.Translator("test", "test")
            events = []
            for i in (0, 8000, 100000, 200000):
                end = {0: 8000, 8000: 100000, 100000: 200000, 200000: len(TEXT)}[i]
                events += tr.feed("message.delta", {"delta": TEXT[i:end]} if incremental else {"reply": TEXT[:end]})
            events += tr.feed("run.completed", {"ok": True})
            self.assertTrue("".join(e["text"] for e in events if e["type"] == "run.delta") == TEXT)
            self.assertTrue(events[-1]["text"] == TEXT)
            self.assertNotIn("historyPreview", events[-1])

    def test_budget_moves_a_page_boundary_instead_of_cutting_text(self):
        rows = [{"role": "assistant", "text": TEXT + str(i)} for i in range(28)]
        query = {"limit": 500}
        seen = []
        while query:
            page = ob.history_page(rows, query, ob.to_layer_message)
            self.assertLess(len(json.dumps(page, ensure_ascii=False).encode()), 8 * 1024 * 1024)
            self.assertTrue(page["messages"])
            seen = page["messages"] + seen
            before = page["historyPage"]["next"]
            query = {"limit": 500, "end": before["index"], "anchor": before["key"]} if before else None
        self.assertEqual([len(m["text"]) for m in seen], [len(m["text"]) for m in rows])
        self.assertTrue(all(a["text"] == b["text"] for a, b in zip(seen, rows)))

    def test_oversized_delta_is_never_spliced_with_a_later_tail(self):
        tr = ob.Translator("test", "test")
        tr.feed("message.delta", {"delta": "x" * (ob.LIVE_BYTES + 1)})
        tr.feed("message.delta", {"delta": "must not append after gap"})
        end = tr.feed("run.completed", {"ok": True})[-1]
        self.assertEqual(end["historyPreview"], "oversized")
        self.assertFalse(end["text"].endswith("gap"))

    def test_only_structured_stop_signals_are_labelled(self):
        for flags, expected in (({}, None), ({"stop_reason": "max_tokens"}, "limit"), ({"truncated": True}, "provider")):
            msg = {"role": "assistant", "text": "Literal ...(truncated)...", **flags}
            translated = ob.to_layer_message(msg)
            self.assertEqual(translated.get("meta", {}).get("historyPreview"), expected)
            self.assertEqual(translated["text"], msg["text"])


if __name__ == "__main__":
    unittest.main()
