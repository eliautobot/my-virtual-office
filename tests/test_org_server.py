"""The organization layer inside the real server.py: its routes, the passcode gate in front of them, and what the office
tells it about branches, agents and turns. Scratch data, free ports of this machine, no provider and no agent program."""

import atexit
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
_SERVER_DATA = tempfile.TemporaryDirectory(prefix="mvo-org-server-")
atexit.register(_SERVER_DATA.cleanup)
_SCRATCH = Path(_SERVER_DATA.name)
for _name in ("openclaw", "home", "bin"):
    (_SCRATCH / _name).mkdir()
# (importing the server looks for installed agent programs and runs them: an empty home and an empty PATH meanwhile)
_SEALED = {name: value for name, value in os.environ.items()
           if not name.startswith(("VO_", "HERMES", "OPENCLAW", "CLAUDE", "CODEX", "OPENCODE", "ANTHROPIC", "XDG_"))}
_SEALED.update(HOME=str(_SCRATCH / "home"), PATH=str(_SCRATCH / "bin"), HERMES_HOME=str(_SCRATCH / "home" / ".hermes"),
               VO_STATUS_DIR=str(_SCRATCH), VO_CONFIG=str(_SCRATCH / "vo-config.json"), VO_OPENCLAW_PATH=str(_SCRATCH / "openclaw"),
               VO_CODEX_INCLUDE_NATIVE_AGENTS="0", VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS="0")
with mock.patch.dict(os.environ, _SEALED, clear=True):
    import server  # noqa: E402
import office_org  # noqa: E402
import vo_access  # noqa: E402
from office_org import routes  # noqa: E402

LAYOUT = {
    "branches": [{"id": "sales", "name": "Sales", "emoji": "🛒", "color": "#f00"}, {"id": "bare"}, {"id": "UNASSIGNED", "name": "x"}, "junk"],
    "agents": [{"id": "a1", "statusKey": "ann", "branch": "sales", "role": "Seller", "emoji": "🙂"},
               {"id": "bob", "branch": "UNASSIGNED"}, {"id": "cy", "branch": "gone"}, None],
}


class ServerCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mvo-org-server-case-")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.access = vo_access.AccessStore(str(self.folder), env={})
        self.ctx = office_org.Context()
        self.patch(server, STATUS_DIR=str(self.folder), ACCESS_STORE=self.access,
                   _ORG_PLACES={"key": None, "branches": [], "home": {}}, _ORG_CHATS=None)
        self.patch(routes, CTX=self.ctx)
        self.patch(office_org, CTX=self.ctx)
        self.addCleanup(self.ctx.close)
        self.addCleanup(office_org.shutdown)        # (its worker too: there is one for each office)

    def patch(self, target, **values):
        for name, value in values.items():
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def layout(self, data):
        path = self.folder / "office-config.json"
        new = self.folder / "new"
        new.write_text(json.dumps(data), encoding="utf-8")
        os.replace(new, path)

    def listen(self):
        httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
        httpd.block_on_close = False
        threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        self.port = httpd.server_address[1]

    def ask(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=None if body is None else json.dumps(body), headers=headers or {})
            res = conn.getresponse()
            self.answer_headers = res.headers
            raw = res.read()
        finally:
            conn.close()
        return res.status, json.loads(raw) if raw else None


class PlacesTest(ServerCase):
    def test_branches_and_members_come_from_the_saved_layout(self):
        self.layout(LAYOUT)
        branches, home = server._org_places()
        self.assertEqual(branches, [{"id": "sales", "name": "Sales", "emoji": "🛒", "color": "#f00"},
                                    {"id": "bare", "name": "bare", "emoji": "", "color": ""}])
        self.assertEqual(home, {"ann": "sales", "a1": "sales"})     # (unassigned, or in a branch that is gone: no branch)

    def test_a_saved_change_counts_at_once_and_an_unchanged_layout_is_not_read_again(self):
        self.layout(LAYOUT)
        first = server._org_places()
        self.assertIs(server._org_places()[0], first[0])
        self.layout({**LAYOUT, "agents": [{"id": "bob", "branch": "sales"}]})
        self.assertEqual(server._org_places()[1], {"bob": "sales"})

    def test_without_a_saved_layout_it_is_the_bundled_one(self):
        bundled = json.loads((Path(server.APP_DIR) / "default-office-config.json").read_text(encoding="utf-8"))
        self.assertEqual([row["id"] for row in server._org_places()[0]],
                         [row["id"] for row in bundled["branches"] if row["id"] != "UNASSIGNED"])

    def test_the_roster_carries_role_and_emoji_and_the_layout_wins(self):
        self.layout(LAYOUT)
        self.patch(server, get_roster=lambda: [{"id": "a1", "statusKey": "ann", "name": "Ann", "role": "Agent", "emoji": "🤖"},
                                               {"id": "bob", "name": "Bob", "role": "Cook", "emoji": "🍳"}, {"id": "cy", "name": "Cy"}],
                   _life_roster_cache={"rows": None, "at": 0.0})
        rows = {row["key"]: (row["role"], row["emoji"]) for row in server._life_roster_rows()}
        self.assertEqual(rows, {"ann": ("Seller", "🙂"), "bob": ("Cook", "🍳"), "cy": ("", "")})


class TurnTest(ServerCase):
    def test_a_turn_goes_to_the_agent_behind_the_key_in_a_chat_that_is_remembered(self):
        seen = []

        def run_turn(layer, office_id, text, **options):
            seen.append((office_id, text, options["label"], options["timeout"]))
            options["chats"].set((office_id, options["label"]), 7)
            return {"ok": True}
        self.layout(LAYOUT)
        self.patch(server, _life_roster_rows=lambda: [{"key": "ann", "agentId": "a1"}], PROVIDER_LAYER=None)
        self.patch(server.provider_layer_turns, run_turn=run_turn)
        server._org_start()
        self.assertEqual(self.ctx.call("agent_turn", "ann", "hello", timeout=5, label="Company"), {"ok": True})
        self.assertEqual(seen, [("a1", "hello", "Company", 5)])
        path = self.folder / "organization" / "turn-chats.json"
        self.assertEqual(list(json.loads(path.read_text()).values()), [7])
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_a_turn_can_be_asked_to_stop_while_it_runs(self):
        heard, begun = [], threading.Event()

        def run_turn(layer, office_id, text, **options):
            options["on_event"]({"type": "run.accepted", "runId": "r1", "sessionId": "1"})
            begun.set()
            for _ in range(500):
                if options["stopped"]():
                    return {"ok": False, "code": "stopped"}
                threading.Event().wait(0.01)
            return {"ok": True}
        self.patch(server, _life_roster_rows=lambda: [], PROVIDER_LAYER=None, _ORG_RUNS={})
        self.patch(server.provider_layer_turns, run_turn=run_turn)
        self.assertIs(server._org_interrupt("r1"), False)              # (no such turn)
        out = []
        worker = threading.Thread(target=lambda: out.append(server._org_agent_turn("ann", "hello", on_event=heard.append)))
        worker.start()
        self.assertTrue(begun.wait(5))
        self.assertIs(server._org_interrupt("another"), False)
        self.assertIs(server._org_interrupt("r1"), True)
        worker.join(10)
        self.assertEqual((out, [event["runId"] for event in heard]), ([{"ok": False, "code": "stopped"}], ["r1"]))
        self.assertIs(server._org_interrupt("r1"), False)              # (over)

    def test_a_layer_that_cannot_start_never_stops_the_office(self):
        self.patch(office_org, start=mock.Mock(side_effect=RuntimeError("broken")))
        server._org_start()


class GateTest(ServerCase):
    AWAY = {"X-Forwarded-For": "203.0.113.9"}       # (another computer)

    def setUp(self):
        super().setUp()
        self.layout(LAYOUT)
        self.patch(server, _life_roster_rows=lambda: [{"key": "ann", "agentId": "a1", "name": "Ann", "providerKind": "openclaw"}],
                   PROVIDER_LAYER=None)
        server._org_start()
        self.listen()

    def test_every_method_reaches_the_layer(self):
        status, state = self.ask("GET", "/api/org/state")
        self.assertEqual((status, state["ok"], state["can_manage"]), (200, True, True))
        status, made = self.ask("POST", "/api/org/jobs", {"title": "Sweep", "to_branch": "sales"})
        self.assertEqual((status, made["job"]["title"]), (200, "Sweep"))
        self.assertEqual(self.ask("DELETE", "/api/org/playbooks/none")[1]["error"], "not_found")
        self.assertEqual(self.ask("GET", "/api/org/nothing")[0], 404)

    def test_with_a_passcode_an_agent_elsewhere_needs_its_own_key_and_only_that(self):
        self.access.set_passcode("open sesame")
        for path in ("/api/org/agent/whoami", "/api/org/mcp"):
            with self.subTest(path=path):
                status, answer = self.ask("POST", path, {}, self.AWAY)
                self.assertEqual((status, self.answer_headers.get("WWW-Authenticate")), (401, "Bearer"))
                self.assertNotEqual(answer["error"], "auth_required")       # (the layer asked for the key, not the gate)

    def test_mcp_gets_a_body_as_it_came(self):
        self.ctx.service.invite(office_org.model.person("me"), ["ann"])
        key = self.ctx.service.issue_key(office_org.model.person("me"), "ann")["key"]
        auth = {"Authorization": f"Bearer {key['key'] if isinstance(key, dict) else key}"}
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        self.addCleanup(conn.close)
        for raw, status, code in ((b"{nonsense", 400, -32700), (b"", 400, -32700), (b'[{"jsonrpc":"2.0","id":1,"method":"ping"}]', 200, None)):
            with self.subTest(raw=raw):
                conn.request("POST", "/api/org/mcp", body=raw, headers=auth)
                res = conn.getresponse()
                answer = json.loads(res.read())
                self.assertEqual(res.status, status)
                self.assertEqual(answer["error"]["code"] if code else answer, code or [{"jsonrpc": "2.0", "id": 1, "result": {}}])

    def test_who_is_in_which_branch_is_a_persons_to_change_once_agents_are_invited(self):
        """With a passcode. Looks, furniture and new agents without a branch stay everybody's to save."""
        layout = json.loads((self.folder / "office-config.json").read_text(encoding="utf-8"))
        moved = {**layout, "agents": [{"id": "a1", "statusKey": "ann", "branch": "bare"}]}
        looks = {**layout, "furniture": [{"type": "desk"}], "agents": [*layout["agents"], {"id": "new", "branch": "UNASSIGNED"}]}
        looks["agents"][0] = {**looks["agents"][0], "color": "#123456"}

        def save(body, headers=None):
            return self.ask("POST", "/api/office-config", body, headers)[0]
        token = {"X-Virtual-Office-Token": self.access.agent_token()}
        me = office_org.model.person("me")
        self.access.set_passcode("open sesame")
        self.assertEqual(save(moved), 200)                                  # (nobody was invited: as before)
        self.assertEqual(save(layout), 200)
        self.ctx.service.pause(me, True)
        self.ctx.service.invite(me, ["ann"])
        signed_in = {"Cookie": f"vo_session={self.access.create_session()}"}
        for caller in ({}, token, {**token, **self.AWAY}):
            for body in (moved, {"furniture": []}, {**layout, "branches": []}, {**layout, "agents": []}, {"reset": True}):
                self.assertEqual(save(body, caller), 403, (caller, body))
            self.assertEqual(save(looks, caller), 200)
        for body, status in (({"action": "updateSettings", "branch": "bare"}, 403), ({"action": "updateSettings", "branch": ""}, 403),
                             ({"action": "updateSettings", "branch": "sales"}, 200)):
            with mock.patch.object(server, "_find_agent_record", lambda key: {"id": "a1", "statusKey": "ann"}), \
                    mock.patch.object(server, "_handle_agent_workspace_update", lambda key, body: {"ok": True}):
                self.assertEqual(self.ask("POST", "/api/agent-workspace/ann", body)[0], status, body)
        self.assertEqual(server._org_places()[1], {"ann": "sales", "a1": "sales"})
        self.assertEqual(save(moved, signed_in), 200)
        self.assertEqual(server._org_places()[1], {"ann": "bare", "a1": "bare"})
        self.access.set_passcode("")
        self.assertEqual(save(layout), 200)                                 # (without a passcode nobody can be told apart)

    def test_nothing_else_slips_through_the_gate(self):
        self.access.set_passcode("open sesame")
        for method, path in (("GET", "/api/org/state"), ("POST", "/api/org/pause"), ("GET", "/api/org/agents"), ("GET", "/api/org/mcp/x"),
                             ("PUT", "/api/org/agent/whoami"), ("PATCH", "/api/org/mcp"), ("GET", "/api/org"),
                             ("GET", "/api/org/state?x=/api/org/agent/whoami"), ("GET", "/api/org/../org/agent/whoami")):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.ask(method, path, {} if method != "GET" else None, self.AWAY)[1]["error"], "auth_required")
        self.assertEqual(self.ask("HEAD", "/api/org/agent/whoami", headers=self.AWAY)[0], 401)


if __name__ == "__main__":
    unittest.main()
