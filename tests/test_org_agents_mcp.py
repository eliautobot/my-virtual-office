"""The MCP endpoint (app/office_org/mcp.py): both generations of the protocol, and errors an agent can act on."""

import base64
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

from office_org import actions, mcp, model  # noqa: E402

MIRA = model.agent_actor("mira", "mcp")
NEW = mcp.CURRENT[0]
META = {"io.modelcontextprotocol/protocolVersion": NEW, "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"}}


class Desk:
    """Stands in for actions.Toolbox: checks arguments like it and records who called."""

    def __init__(self):
        self.calls = []
        self.fail = None

    def call(self, actor, name, args, request_id=None):
        args = actions.check(name, args)
        self.calls.append((actor, name, args))
        if self.fail:
            raise self.fail
        return {"ok": True, "did": name}


class McpCase(unittest.TestCase):
    def setUp(self):
        self.desk = Desk()

    def post(self, body, **headers):
        raw = body if isinstance(body, (str, bytes)) else json.dumps(body)
        return mcp.answer(self.desk, MIRA, raw, {key.replace("_", "-"): value for key, value in headers.items()}, version="9.9.9")

    def old(self, method, params=None, rid=1, version="2025-11-25"):
        headers = {"MCP_Protocol_Version": version} if version else {}
        return self.post({"jsonrpc": "2.0", "id": rid, "method": method, **({} if params is None else {"params": params})}, **headers)

    def new(self, method, params=None, meta=META, **headers):
        params = {**(params or {}), "_meta": meta}
        sent = {"MCP_Protocol_Version": NEW, "Mcp_Method": method, **({"Mcp_Name": params["name"]} if "name" in params else {}), **headers}
        return self.post({"jsonrpc": "2.0", "id": "a", "method": method, "params": params}, **{k: v for k, v in sent.items() if v is not None})


class HandshakeTest(McpCase):
    def test_both_sides_settle_on_a_version(self):
        for asked in mcp.WITH_HANDSHAKE:
            self.assertEqual(self.old("initialize", {"protocolVersion": asked, "capabilities": {}}, version=None).body["result"]["protocolVersion"], asked)
        for asked in ("1999-01-01", "2099-01-01", NEW):
            got = self.old("initialize", {"protocolVersion": asked}, version=None).body["result"]
            self.assertEqual(got["protocolVersion"], mcp.WITH_HANDSHAKE[0])
        self.assertEqual(got["serverInfo"]["version"], "9.9.9")
        self.assertIn("tools", got["capabilities"])
        self.assertEqual(self.old("initialize", {}, version=None).body["error"]["code"], -32602)

    def test_initialized_and_ping(self):
        got = self.post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        self.assertEqual((got.status, got.body), (202, None))
        self.assertEqual(self.old("ping").body, {"jsonrpc": "2.0", "id": 1, "result": {}})

    def test_tools_are_listed_with_their_schemas(self):
        tools = self.old("tools/list").body["result"]["tools"]
        self.assertEqual([tool["name"] for tool in tools], list(actions.TOOLS))
        self.assertEqual(len(tools), 14)
        for tool in tools:
            self.assertEqual(tool["inputSchema"], actions.TOOLS[tool["name"]].schema)
            self.assertTrue(tool["description"])
        self.assertEqual(self.old("tools/list", {"cursor": "x"}).body["error"]["code"], -32602)

    def test_a_call_is_made_by_the_keys_agent(self):
        got = self.old("tools/call", {"name": "send_message", "arguments": {"to": "theo", "text": "hi"}}).body["result"]
        self.assertFalse(got["isError"])
        self.assertEqual(json.loads(got["content"][0]["text"]), got["structuredContent"])
        self.assertEqual(self.desk.calls, [(MIRA, "send_message", {"to": "theo", "text": "hi"})])

    def test_nobody_can_say_they_are_somebody_else(self):
        for field in ("agent", "actor", "from", "as"):
            got = self.old("tools/call", {"name": "send_message", "arguments": {"to": "theo", "text": "hi", field: "owner"}}).body["result"]
            self.assertTrue(got["isError"])
            self.assertIn(repr(field), got["content"][0]["text"])
        self.assertEqual(self.desk.calls, [])

    def test_what_the_agent_can_fix_goes_to_the_agent(self):
        self.desk.fail = model.OrgError(409, "bad_move", "This job is done, so it cannot become working.")
        got = self.old("tools/call", {"name": "update_work", "arguments": {"job": "job_1", "state": "working"}}).body["result"]
        self.assertTrue(got["isError"])
        self.assertEqual(got["content"][0]["text"], "This job is done, so it cannot become working.")
        self.assertEqual(got["structuredContent"]["error"], "bad_move")
        got = self.old("tools/call", {"name": "update_work", "arguments": {"job": "job_1"}}).body["result"]
        self.assertEqual((got["isError"], got["content"][0]["text"]), (True, "update_work needs state."))
        self.assertTrue(self.old("tools/call", {"name": "look_around", "arguments": []}).body["result"]["isError"])

    def test_a_fault_of_the_office_is_logged_not_told(self):
        self.desk.fail = RuntimeError("/secret/path")
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            got = self.old("tools/call", {"name": "look_around"})
        self.assertEqual(got.body["error"]["code"], -32603)
        self.assertNotIn("secret", json.dumps(got.body))
        self.assertIn("/secret/path", log.getvalue())

    def test_unknown_things(self):
        self.assertEqual(self.old("tools/call", {"name": "approve"}).body["error"]["code"], -32602)
        self.assertEqual(self.old("tools/call", {"name": ["x"]}).body["error"]["code"], -32602)
        got = self.old("resources/list")
        self.assertEqual((got.status, got.body["error"]["code"]), (200, -32601))
        got = self.old("tools/list", version="2031-01-01")
        self.assertEqual((got.status, got.body["error"]["code"]), (400, -32022))
        self.assertEqual(got.body["error"]["data"], {"supported": list(mcp.SUPPORTED), "requested": "2031-01-01"})


class MalformedTest(McpCase):
    def test_not_json_rpc(self):
        for raw in ("", "{", "\xff", b"\xff\xfe", "[" * 200000):
            got = self.post(raw)
            self.assertEqual((got.status, got.body["error"]["code"]), (400, -32700))
            self.assertNotIn("id", got.body)
        for body in (3, None, '"x"', {}, {"jsonrpc": "1.0", "id": 1, "method": "ping"}, {"jsonrpc": "2.0", "id": 1},
                     {"jsonrpc": "2.0", "id": 1, "method": 4}, {"jsonrpc": "2.0", "id": None, "method": "ping"},
                     {"jsonrpc": "2.0", "id": True, "method": "ping"}, {"jsonrpc": "2.0", "id": 1.5, "method": "ping"}):
            got = self.post(body)
            self.assertEqual((got.status, got.body["error"]["code"]), (400, -32600), body)
        self.assertEqual(self.old("tools/list", params=[1]).body["error"]["code"], -32602)

    def test_answers_from_a_client_are_taken_and_dropped(self):
        self.assertEqual(self.post({"jsonrpc": "2.0", "id": 1, "result": {}}).status, 202)

    def test_batches_only_where_the_protocol_has_them(self):
        ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
        note = {"jsonrpc": "2.0", "method": "notifications/initialized"}
        got = self.post([ping, note, {**ping, "id": 2, "method": "nope"}, 5])
        self.assertEqual([body.get("id") for body in got.body], [1, 2, None])
        self.assertEqual(self.post([note]).status, 202)
        self.assertEqual(self.post([]).status, 400)
        self.assertEqual(self.post([ping] * (mcp.BATCH_MAX + 1)).status, 400)
        self.assertIn("error", self.post([{**ping, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}]).body[0])
        self.assertEqual(self.post([ping], MCP_Protocol_Version="2025-11-25").status, 400)

    def test_a_body_that_was_read_already(self):
        got = mcp.answer(self.desk, MIRA, {"jsonrpc": "2.0", "id": 7, "method": "ping"}, {})
        self.assertEqual((got.status, got.body["id"]), (200, 7))


class WithoutHandshakeTest(McpCase):
    def test_discover(self):
        result = self.new("server/discover").body["result"]
        self.assertEqual(result["resultType"], "complete")
        self.assertEqual(result["supportedVersions"][0], NEW)
        self.assertEqual(result["_meta"]["io.modelcontextprotocol/serverInfo"]["version"], "9.9.9")
        self.assertIn("cacheScope", result)

    def test_list_and_call(self):
        self.assertEqual(len(self.new("tools/list").body["result"]["tools"]), len(actions.TOOLS))
        got = self.new("tools/call", {"name": "look_around", "arguments": {}}).body
        self.assertEqual((got["id"], got["result"]["resultType"], got["result"]["isError"]), ("a", "complete", False))
        self.assertEqual(self.desk.calls[0][0], MIRA)

    def test_a_name_may_come_encoded(self):
        name = "=?base64?" + base64.b64encode(b"look_around").decode() + "?="
        self.assertIn("result", self.new("tools/call", {"name": "look_around"}, Mcp_Name=name).body)
        self.assertEqual(self.new("tools/call", {"name": "look_around"}, Mcp_Name="=?base64?%%?=").body["error"]["code"], -32020)

    def test_headers_have_to_match_the_body(self):
        call = {"name": "look_around"}
        for headers in ({"Mcp_Method": "tools/list"}, {"Mcp_Method": None}, {"Mcp_Name": "recall"}, {"Mcp_Name": None},
                        {"MCP_Protocol_Version": None}, {"MCP_Protocol_Version": "2025-11-25"}):
            got = self.new("tools/call", call, **headers)
            self.assertEqual((got.status, got.body["error"]["code"]), (400, -32020), headers)
        self.assertEqual(self.desk.calls, [])

    def test_what_every_request_must_carry(self):
        for meta in ({}, {"io.modelcontextprotocol/protocolVersion": NEW}, None):
            got = self.new("tools/list", meta=meta)
            self.assertEqual((got.status, got.body["error"]["code"]), (400, -32602), meta)

    def test_removed_and_unknown_methods(self):
        for method in ("ping", "initialize", "subscriptions/listen", "x"):
            got = self.new(method)
            self.assertEqual((got.status, got.body["error"]["code"]), (404, -32601), method)

    def test_unknown_version_names_the_known_ones(self):
        got = self.new("tools/list", meta={**META, "io.modelcontextprotocol/protocolVersion": "2030-01-01"}, MCP_Protocol_Version="2030-01-01")
        self.assertEqual((got.status, got.body["error"]["code"]), (400, -32022))
        self.assertIn(NEW, got.body["error"]["data"]["supported"])

    def test_an_earlier_version_in_meta_is_served_the_earlier_way(self):
        meta = {**META, "io.modelcontextprotocol/protocolVersion": "2025-11-25"}
        self.assertNotIn("resultType", self.new("tools/list", meta=meta, MCP_Protocol_Version="2025-11-25").body["result"])


if __name__ == "__main__":
    unittest.main()
