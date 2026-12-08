"""The office's own write paths under a connection's Chat only access (design 2.7, 3.6): OpenClaw's, each refused
with the 3.6 text before it writes anything or calls the gateway (under Full access the same paths get past the gate);
an older Hermes API-server connection under Chat only reads but never writes its files. And secrets never reach the
server log. (The connections themselves and their sub-menu writes are the provider layer's: tests/test_pl_*.)
"""
from __future__ import annotations

import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-oc-gates-")
(Path(_DATA.name) / "openclaw").mkdir()
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import agent_providers as ap  # noqa: E402
import provider_secrets  # noqa: E402
import server  # noqa: E402
import vo_access  # noqa: E402
from providers import builtin  # noqa: E402

OPENCLAW_AGENT = {"id": "ops", "statusKey": "ops", "providerKind": "openclaw", "providerAgentId": "ops",
                  "available": True, "capabilities": {"skills": True, "resourcesWrite": True}}
LEGACY_AGENT = {"id": "hermes-astra", "statusKey": "hermes-astra", "providerKind": "hermes",
                "providerConnectionId": "astra", "providerAgentId": "astra",
                "capabilities": {"skills": True, "resourcesWrite": True}}
AGENTS = {"ops": OPENCLAW_AGENT, "hermes-astra": LEGACY_AGENT}
SKILL_ROOT = {"id": "workspace", "path": "/nonexistent/skills", "writable": True}

# The census (design 2.7): (method, path, body, area). Every one is refused before it writes anything.
CENSUS = [
    ("POST", "/api/agent/create", {"name": "Scout", "providerKind": "openclaw"}, "settings"),
    ("DELETE", "/api/agent/delete", {"id": "ops"}, "settings"),
    ("POST", "/agent-bio-save/ops", {"filename": "SOUL.md", "content": "x"}, "files"),
    ("POST", "/set-model", {"agent": "ops", "model": "openai/gpt-x"}, "settings"),
    ("POST", "/api/native-models/openclaw/agent-model", {"agent": "ops", "model": "openai/gpt-x"}, "settings"),
    ("POST", "/api/gateway/configure", {"origin": "http://office.example:8095"}, "settings"),
    ("POST", "/api/agent/ops/skills/my-skill", {"content": "---\nname: my-skill\n---\n"}, "settings"),
    ("DELETE", "/api/agent/ops/skills/my-skill", None, "settings"),
    ("POST", "/api/skills-workshop/action", {"action": "apply", "proposalId": "p1", "agentId": "ops"}, "settings"),
]


class OpenClawChatOnly(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-oc-gates-case-")
        self.status = Path(self.temp.name)
        cfg_path = self.status / "vo-config.json"
        cfg = {"openclaw": {"gatewayUrl": "ws://127.0.0.1:9", "gatewayToken": "gw-token-secret-31f"},
               "hermes": {"connections": [{"id": "astra", "name": "Astra", "apiUrl": "http://127.0.0.1:8642",
                                           "apiKey": "legacy-key", "enabled": True}]}}
        cfg_path.write_text(json.dumps(cfg))
        vo_cfg = dict(server.VO_CONFIG, hermes=cfg["hermes"], openclaw=dict(server.VO_CONFIG["openclaw"], **cfg["openclaw"]))
        self.store = vo_access.AccessStore(str(self.status))
        self.gateway_calls = []
        self.patches = [
            mock.patch.object(server, "STATUS_DIR", str(self.status)),
            mock.patch.object(server, "ACCESS_STORE", self.store),
            mock.patch.object(server, "PROVIDER_LAYER", None),
            mock.patch.object(server, "VO_CONFIG", vo_cfg),
            mock.patch.dict(os.environ, {"VO_STATUS_DIR": str(self.status), "VO_CONFIG": str(cfg_path)}),
            mock.patch.object(server, "_office_agent_lookup", lambda key: dict(AGENTS[key]) if key in AGENTS else None),
            mock.patch.object(server, "_agent_skill_roots", lambda key: ([dict(SKILL_ROOT)], dict(AGENTS[key]))
                              if key in AGENTS else ([], None)),
            mock.patch.object(server, "refresh_agent_maps", lambda *a, **k: None),
            mock.patch.dict(server.AGENT_WORKSPACES, {"ops": "workspace-ops"}),
            mock.patch.object(server, "_gateway_rpc_call", self._no_gateway),
        ]
        for p in self.patches:
            p.start()
        server._hp_configure(str(self.status))
        ap.migrate(str(self.status), str(cfg_path))
        self.httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
        self.httpd.block_on_close = False
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        for p in reversed(self.patches):
            p.stop()
        server._hp_configure()
        self.temp.cleanup()

    def _no_gateway(self, method, params=None, **kwargs):
        self.gateway_calls.append(method)
        return {"ok": True, "result": {}}

    def access(self, level):
        ap._store().update(lambda d: d["openclaw"].update(access=level))

    def request(self, method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1], timeout=10)
        data = json.dumps(body).encode() if body is not None else None
        conn.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        try:
            return res.status, json.loads(raw.decode("utf-8"))
        except ValueError:
            return res.status, raw

    def test_every_listed_write_is_refused_under_chat_only_with_the_text(self):
        self.access("chat")
        before = sorted(os.listdir(self.status))
        for method, path, body, area in CENSUS:
            status, out = self.request(method, path, body)
            label = f"{method} {path}"
            self.assertEqual(status, 403, (label, out))
            self.assertEqual(out["error"], "chat_only", label)
            self.assertEqual(out["message"], ap.chat_only_reason("openclaw", area), label)
            self.assertEqual(out["fix"], ap.FIX_FULL_ACCESS, label)
        self.assertEqual(self.gateway_calls, [])
        self.assertEqual(sorted(os.listdir(self.status)), before)   # nothing written

    def test_legacy_hermes_chat_only_reads_but_never_writes_its_files(self):
        self.assertEqual(builtin._chat_only_resources("astra", "read-write"), "read-write")
        ap._store().update(lambda d: d["legacy"]["astra"].update(access="chat"))
        self.assertEqual(builtin._chat_only_resources("astra", "read-write"), "read-only")
        self.assertEqual(builtin._chat_only_resources("astra", "disabled"), "disabled")
        self.assertEqual(builtin._chat_only_resources("not-migrated-yet", "read-write"), "read-write")
        self.assertEqual(ap.agent_access("hermes", "astra"), "chat")
        for method, path in (("POST", "/api/agent/hermes-astra/skills/my-skill"),
                             ("DELETE", "/api/agent/hermes-astra/skills/my-skill")):
            status, out = self.request(method, path, {"content": "x"} if method == "POST" else None)
            self.assertEqual((status, out.get("error")), (403, "chat_only"), path)
            self.assertEqual(out["message"], ap.chat_only_reason("hermes", "settings"), path)
        ap._store().update(lambda d: d["legacy"]["astra"].update(access="full"))
        status, out = self.request("DELETE", "/api/agent/hermes-astra/skills/my-skill")
        self.assertNotEqual(out.get("error"), "chat_only", out)

    def test_secrets_never_reach_the_server_log(self):
        server._HP_LOG_SECRETS["at"] = 0.0
        buf = io.StringIO()
        stream = server._RedactingStream(buf)
        with mock.patch.object(sys, "stderr", stream):
            self.request("GET", "/api/agent-chat/media?t=abcdef0123456789.sig")
            self.request("GET", "/api/hermes/nope?token=gw-token-secret-31f&x=1")
            print("[hermes] failed with token gw-token-secret-31f and key legacy-key", file=sys.stderr)
            print("Authorization: Bearer sk-live-abcdefgh12345", file=sys.stderr)
        text = buf.getvalue()
        for secret in ("gw-token-secret-31f", "legacy-key", "abcdef0123456789", "sk-live-abcdefgh12345"):
            self.assertNotIn(secret, text)
        self.assertIn("/api/agent-chat/media?t=[redacted]", text)
        self.assertIn(provider_secrets.REDACTED, text)
        self.assertIn("x=1", text)   # other query values stay readable
        self.assertEqual(stream.encoding, buf.encoding)

    def test_full_access_lets_the_same_paths_through_the_gate(self):
        self.access("full")
        server._hp_require_full("openclaw")   # no raise
        server._hp_require_full_for_agent(OPENCLAW_AGENT)
        # a skill write gets past the gate to the provider's own check (here: the fake root is not on disk)
        status, out = self.request("DELETE", "/api/agent/ops/skills/my-skill")
        self.assertNotEqual(out.get("error"), "chat_only", out)
        self.assertNotEqual(status, 403, out)


if __name__ == "__main__":
    unittest.main()
