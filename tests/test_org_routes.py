"""Organization layer over HTTP: the real office handler and its access gate, with office_org's routes in front of the
office's own (server.py is wired by the integrator). Scratch data, a free port on this machine, no provider."""

import atexit
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

from test_org_core_lib import Clock, Company, Roster, model

_SERVER_DATA = tempfile.TemporaryDirectory(prefix="mvo-org-core-server-")
atexit.register(_SERVER_DATA.cleanup)
_SCRATCH = Path(_SERVER_DATA.name)
for _name in ("openclaw", "home", "bin"):
    (_SCRATCH / _name).mkdir()
# Importing the server looks for installed agent programs and runs them (hermes, claude ...). An empty home and an empty
# PATH while it is imported: this computer's real agents, their homes and their sign-ins are never touched.
_SEALED = {name: value for name, value in os.environ.items()
           if not name.startswith(("VO_", "HERMES", "OPENCLAW", "CLAUDE", "CODEX", "OPENCODE", "ANTHROPIC", "XDG_"))}
_SEALED.update(HOME=str(_SCRATCH / "home"), PATH=str(_SCRATCH / "bin"), HERMES_HOME=str(_SCRATCH / "home" / ".hermes"),
               VO_STATUS_DIR=str(_SCRATCH), VO_CONFIG=str(_SCRATCH / "vo-config.json"), VO_OPENCLAW_PATH=str(_SCRATCH / "openclaw"),
               VO_CODEX_INCLUDE_NATIVE_AGENTS="0", VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS="0")
with mock.patch.dict(os.environ, _SEALED, clear=True):
    import server  # noqa: E402
import vo_access  # noqa: E402
import office_org  # noqa: E402
from office_org import routes  # noqa: E402

PORTS = range(19810, 19820)


class Handler(server.OfficeHandler):
    """The office's handler with the organization layer's paths answered first, as the integrator wires them."""

    def _org(self, method, otherwise):
        url = urllib.parse.urlsplit(self.path)
        if not routes.dispatch(self, method, url.path, urllib.parse.parse_qs(url.query)):
            otherwise()

    def _route_GET(self):
        self._org("GET", super()._route_GET)

    def _route_POST(self):
        self._org("POST", super()._route_POST)

    def _route_DELETE(self):
        self._org("DELETE", super()._route_DELETE)

    def log_message(self, *args):
        pass


def listen():
    for port in PORTS:
        try:
            return server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", port), Handler)
        except OSError:
            continue
    raise RuntimeError("no free port in 19810-19819")


class RoutesCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mvo-org-core-")
        self.addCleanup(temp.cleanup)
        self.folder = temp.name
        self.access = vo_access.AccessStore(self.folder, env={})
        patch = mock.patch.object(server, "ACCESS_STORE", self.access)
        patch.start()
        self.addCleanup(patch.stop)
        self.roster = Roster()
        self.co = Company(self.folder, self.roster, clock=Clock(time.time()))
        self.ctx = office_org.Context()
        self.ctx.fns.update(data_dir=lambda: self.folder)
        self.ctx.started = True
        self.ctx._spaces["real"] = self.co.space
        patch = mock.patch.object(routes, "CTX", self.ctx)
        patch.start()
        self.addCleanup(patch.stop)
        self.addCleanup(self.ctx.close)
        self.httpd = listen()
        self.httpd.block_on_close = False
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def ask(self, method, path, body=None, headers=None, raw=None):
        """``(status, answer)``; the answer is JSON, or the bytes when it is not."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        data = raw if raw is not None else json.dumps(body).encode() if body is not None else None
        try:
            conn.request(method, "/api/org/" + path, body=data, headers=headers or {})
            res = conn.getresponse()
            self.headers = res.headers
            answer = res.read()
        finally:
            conn.close()
        try:
            return res.status, json.loads(answer)
        except ValueError:
            return res.status, answer

    def ok(self, method, path, body=None, **more):
        status, answer = self.ask(method, path, body, **more)
        self.assertEqual((status, answer.get("ok")), (200, True), answer)
        return answer

    def refused(self, status, code, method, path, body=None, **more):
        got, answer = self.ask(method, path, body, **more)
        self.assertEqual((got, answer.get("ok"), answer.get("error")), (status, False, code), answer)
        self.assertGreater(len(answer["message"]), 10)
        return answer


class HumanRoutesTest(RoutesCase):
    def test_a_job_through_the_page(self):
        job = self.ok("POST", "jobs", {"title": "Paint", "to_agent": "dee", "requestId": "a"})["job"]
        self.assertEqual(self.ok("POST", "jobs", {"title": "Paint", "to_agent": "dee", "requestId": "a"})["job"]["id"], job["id"])
        self.assertEqual((job["from_kind"], job["from_id"], job["state"]), ("human", "owner", "requested"))
        self.refused(400, "version_needed", "POST", f"jobs/{job['id']}/move", {"to": "accepted"})
        moved = self.ok("POST", f"jobs/{job['id']}/move", {"to": "accepted", "version": 1})["job"]
        self.refused(409, "stale", "POST", f"jobs/{job['id']}/move", {"to": "working", "version": 1})
        self.refused(409, "bad_move", "POST", f"jobs/{job['id']}/move", {"to": "done", "version": moved["version"], "result": "x"})
        self.ok("POST", "messages", {"to": job["id"], "text": "How is it going?"})
        self.ok("POST", f"jobs/{job['id']}/nudge", {})
        offered = self.ok("POST", f"jobs/{job['id']}/handoff", {"to": "eve", "version": 2})["job"]
        taken = self.ok("POST", f"jobs/{job['id']}/takeover", {"to": "ben", "version": offered["version"], "note": "Ben knows"})["job"]
        self.assertEqual((taken["owner"], taken["offer"]), ("ben", None))
        full = self.ok("GET", f"jobs/{job['id']}")["job"]
        self.assertEqual(full["owner"], "ben")
        self.assertIn("working", full["moves"])
        events = self.ok("GET", f"jobs/{job['id']}/events?after=0")["events"]
        self.assertIn("How is it going?", [row["message"]["text"] for row in events if row["type"] == "org.message"])
        self.assertEqual(self.ok("GET", "jobs?state=open&agent=ben")["jobs"][0]["id"], job["id"])

    def test_every_page_of_the_company_answers(self):
        job = self.co.working("dee")
        question = self.co.service.ask_human(self.co.agent("dee"), job["id"], "Gold?")
        thread = self.ok("GET", "threads")["threads"][0]["id"]
        for path in ("state", "directory", "overview", "branches/art", "members/dee", "threads", f"threads/{thread}?limit=5", "jobs", "approvals",
                     "approvals?state=all", "memory?q=x", "playbooks", "settings", "catchup", "catchup?since=1", "search?q=paint", "deliveries",
                     "practice", "jobs/1", "jobs/%231"):
            with self.subTest(path=path):
                self.ok("GET", path)
        self.assertEqual(self.ok("POST", f"approvals/{question['id']}", {"approved": True, "note": "Yes"})["approval"]["state"], "approved")
        self.assertEqual(self.ok("POST", "branches/art", {"purpose": "Pretty"})["branch"]["purpose"], "Pretty")
        self.assertEqual(self.ok("POST", "members/dee", {"duties": ["ink"]})["member"]["duties"], ["ink"])
        self.assertEqual(self.ok("POST", "settings", {"turnsAtOnce": 2})["settings"]["turnsAtOnce"], 2)
        self.assertTrue(self.ok("POST", "pause", {"paused": True})["paused"])
        note = self.ok("POST", "memory", {"text": "We like ink", "branch": "art"})["memory"]
        self.ok("POST", f"memory/{note['id']}/retire")
        book = self.ok("POST", "playbooks", {"name": "Two", "steps": [{"title": "One", "to_agent": "dee"}]})["playbook"]
        self.refused(400, "version_needed", "POST", f"playbooks/{book['id']}", {"name": "Three"})
        self.ok("POST", f"playbooks/{book['id']}", {"name": "Three", "version": 1})
        self.assertEqual(self.ok("POST", f"playbooks/{book['id']}/run", {})["job"]["title"], "One")
        self.ok("DELETE", f"playbooks/{book['id']}")

    def test_group_chats(self):
        made = self.ok("POST", "groups", {"name": "Party plan", "emoji": "🎉", "color": "#2e9e5b", "members": ["dee", "ada"], "requestId": "g"})["group"]
        self.assertEqual(self.ok("POST", "groups", {"name": "Party plan", "emoji": "🎉", "color": "#2e9e5b", "members": ["dee", "ada"], "requestId": "g"})["group"], made)
        room, branch = urllib.parse.quote(made["key"], safe=""), "branch%3Aart"
        self.assertLessEqual({made["key"], "branch:art"}, {row["key"] for row in self.ok("GET", "groups")["groups"]})
        for key in (room, branch):
            with self.subTest(key=key):
                one = self.ok("POST", f"groups/{key}/sessions", {"requestId": key})["session"]
                self.ok("POST", "messages", {"thread": one["id"], "text": "Who brings the cake?"})
                two = self.ok("POST", f"groups/{key}/sessions", {})["session"]
                self.assertNotEqual(one["id"], two["id"])
                self.assertEqual({row["id"] for row in self.ok("GET", f"groups/{key}/sessions")["sessions"]}, {one["id"], two["id"]})
                self.assertEqual([row["id"] for row in self.ok("GET", f"groups/{key}/sessions?q=cake")["sessions"]], [one["id"]])
                self.assertEqual(self.ok("POST", f"sessions/{two['id']}", {"title": "Music"})["session"]["title"], "Music")
                self.assertEqual(self.ok("GET", f"sessions/{one['id']}")["session"]["title"], "Who brings the cake?")
                self.ok("POST", f"sessions/{one['id']}/stop", {})
                self.ok("POST", f"sessions/{one['id']}/go-on", {})
                self.refused(400, "unknown_field", "POST", f"sessions/{one['id']}/stop", {"now": True})
                self.ok("DELETE", f"sessions/{one['id']}")
                self.ok("POST", f"sessions/{two['id']}/delete", {})
                self.assertEqual(self.ok("GET", f"groups/{key}/sessions")["sessions"], [])
                self.refused(404, "not_found", "GET", f"threads/{one['id']}")
        changed = self.ok("POST", f"groups/{made['id']}", {"members": ["dee"]})["group"]
        self.assertEqual(([row["agent"] for row in changed["members"]], changed["name"]), (["dee"], "Party plan"))
        status, told = self.ask("POST", f"groups/{branch}/delete", {})
        self.assertGreaterEqual(status, 400, "a branch is deleted in the office, not here")
        self.ok("POST", f"groups/{room}/delete", {})
        self.refused(404, "not_found", "GET", f"groups/{room}/sessions")

    def test_an_agent_has_no_say_over_group_chats(self):
        made = self.ok("POST", "groups", {"name": "Party plan", "members": ["dee"]})["group"]
        session = self.ok("POST", f"groups/{urllib.parse.quote(made['key'], safe='')}/sessions", {})["session"]["id"]
        for tool in ("groups", "sessions", f"sessions/{session}/delete"):
            with self.subTest(tool=tool):
                self.assertGreaterEqual(self.ask("POST", f"agent/{tool}", {})[0], 400)
        self.assertEqual(self.ok("GET", f"sessions/{session}")["session"]["id"], session)

    def test_invitations(self):
        self.roster.homes["new"] = "art"
        self.assertEqual(self.ok("POST", "invites", {"agents": ["new"]})["members"][0]["state"], "invited")
        self.refused(409, "already_invited", "POST", "invites", {"agents": ["new"]})
        self.ok("POST", "invites/new/resend", {})
        self.assertNotIn("code", json.dumps([row["orientation"] for row in self.ok("GET", "state")["members"]]))

    def test_an_agent_key_with_a_slash_in_its_name(self):
        self.roster.homes["lab/one two"] = "art"
        self.assertEqual(self.ok("GET", "members/lab%2Fone%20two")["member"]["agent"], "lab/one two")

    def test_unsettled_deliveries(self):
        self.co.job("ada", to_agent="dee")
        ident = self.co.service.claim(1)[0]["deliveries"][0]["id"]
        self.co.service.recover()
        self.assertEqual(self.ok("GET", "deliveries?state=uncertain")["deliveries"][0]["id"], ident)
        self.assertEqual(self.ok("POST", f"deliveries/{ident}/resolve", {"action": "cancel"})["delivery"]["state"], "cancelled")
        self.refused(409, "bad_move", "POST", f"deliveries/{ident}/resolve", {"action": "resend"})

    def test_malformed_requests(self):
        for raw, status, code in ((b"{", 400, "invalid_json"), (b"[]", 400, "invalid"), (b'"x"', 400, "invalid"), (b"\xff\xfe", 400, "invalid_json"),
                                  (b"[" * 200000, 400, "invalid_json"), (b'{"a":' * 40000, 400, "invalid_json"),
                                  (b'{"title": "x", "to_agent": "dee", "due": NaN}', 400, "invalid"),
                                  (b'{"title": "x", "to_agent": "dee", "due": 1e999}', 400, "invalid"),
                                  (b'{"title": "x", "to_agent": "\\ud800"}', 404, "unknown_agent"),
                                  (b'{"title": "x", "to_agent": "dee", "requestId": "\\ud800"}', 400, "invalid")):
            with self.subTest(raw=raw[:40]):
                self.refused(status, code, "POST", "jobs", raw=raw)
        told = self.refused(400, "unknown_field", "POST", "jobs", {"title": "x", "to_agent": "dee", "owner_kind": "human", "state": "done"})
        self.assertEqual(told["fields"], ["owner_kind", "state"])
        self.refused(400, "invalid", "POST", "messages", {"to": "company", "thread": "thr_x", "text": "x"})
        self.refused(400, "invalid", "GET", "jobs?limit=all")
        self.refused(400, "invalid", "GET", "jobs?limit=100000")
        self.refused(400, "invalid", "GET", "jobs?state=lost")
        self.refused(400, "unknown_field", "POST", "invites/dee/resend", {"force": True})
        self.assertEqual(self.ok("GET", "jobs")["jobs"], [])

    def test_a_body_that_is_too_large(self):
        for size in (256 * 1024 + 1, 3 * 1024 * 1024):
            self.refused(413, "body_too_large", "POST", "jobs", raw=b" " * size)
        self.ok("POST", "jobs", {"title": "x", "to_agent": "dee", "goal": "y" * 20000})
        self.refused(400, "too_long", "POST", "jobs", {"title": "x", "to_agent": "dee", "goal": "y" * 20001})

    def test_addresses_and_methods(self):
        for method, path, status in (("GET", "nope", 404), ("GET", "", 404), ("GET", "jobs/", 404), ("GET", "jobs/a/b/c", 404), ("POST", "state", 405),
                                     ("GET", "messages", 405), ("POST", "directory", 405), ("DELETE", "jobs/1", 405), ("GET", "invites", 405),
                                     ("POST", "stream", 405), ("GET", "files", 405), ("DELETE", "nope", 404)):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.ask(method, path, {} if method == "POST" else None)[0], status)


class AccessTest(RoutesCase):
    """Who may do what: no passcode, a passcode, the office-wide agent token, a per-agent key, another site."""

    REMOTE = {"X-Forwarded-For": "203.0.113.9"}        # (not this machine)

    def session(self):
        return {"Cookie": f"vo_session={self.access.create_session()}", **self.REMOTE}

    def test_with_a_passcode_only_a_signed_in_person_changes_things(self):
        self.access.set_passcode("open sesame")
        token = {"Authorization": f"Bearer {self.access.agent_token()}", **self.REMOTE}
        self.assertEqual(self.ask("GET", "state", headers=self.REMOTE)[0], 401)
        self.assertEqual(self.ask("POST", "pause", {"paused": True}, headers=self.REMOTE)[0], 401)
        reads = ("directory", "overview", "jobs", "threads", "approvals", "deliveries", "stream", "files/x", "search?q=a")
        for caller in ({}, token, {"Authorization": token["Authorization"]}):   # (this machine, the office-wide token, both)
            state = self.ok("GET", "state", headers=caller)
            self.assertEqual(state, {"ok": True, "available": True, "can_manage": False, "sign_in": True, "passcode": True})
            for path in reads:
                self.refused(403, "sign_in_needed", "GET", path, headers=caller)
            for path, body in (("pause", {"paused": True}), ("approvals/x", {"approved": True}), ("invites", {"agents": ["dee"]})):
                self.refused(403, "forbidden", "POST", path, body, headers=caller)
        for path, body in (("pause", {"paused": True}), ("jobs", {"title": "x", "to_agent": "dee"}), ("invites", {"agents": ["dee"]}),
                           ("approvals/x", {"approved": True}), ("members/dee/key", {"action": "issue"}), ("practice", {"action": "start"}),
                           ("files?job=1&name=a", {})):
            self.refused(403, "forbidden", "POST", path, body, headers=token)
        self.refused(403, "forbidden", "DELETE", "playbooks/x", headers=token)
        state = self.ok("GET", "state", headers=self.session())
        self.assertEqual((state["can_manage"], state["sign_in"], state["passcode"]), (True, False, True))
        self.ok("GET", "directory", headers=self.session())
        self.ok("GET", "directory", headers={**token, **self.session()})      # (a signed-in person whose browser also sends it)
        self.ok("POST", "pause", {"paused": True}, headers=self.session())

    def test_the_office_wide_token_changes_nothing_without_a_passcode_either(self):
        token = {"X-Virtual-Office-Token": self.access.agent_token()}
        state = self.ok("GET", "state")
        self.assertEqual((state["can_manage"], state["sign_in"], state["passcode"]), (True, False, False))
        self.assertFalse(self.ok("GET", "state", headers=token)["can_manage"])
        self.refused(403, "forbidden", "POST", "pause", {"paused": True}, headers=token)
        self.ok("POST", "pause", {"paused": True})                                         # (contract section 7, the limit of truth)

    def test_another_site_cannot_change_anything(self):
        self.refused(403, "cross_site_blocked", "POST", "pause", {"paused": True}, headers={"Origin": "https://evil.example"})
        self.assertFalse(self.ok("GET", "state")["company"]["paused"])

    def test_a_per_agent_key_is_refused_on_human_routes(self):
        key = self.ok("POST", "members/dee/key", {"action": "issue"})["key"]["key"]
        for headers in ({"Authorization": f"Bearer {key}"}, {"Authorization": f"bearer  {key}"}, {"X-Virtual-Office-Token": key},
                        {"X-My-Virtual-Office-Token": key}):
            for method, path, body in (("GET", "state", None), ("GET", "stream", None), ("GET", "files/x", None), ("POST", "pause", {"paused": True}),
                                       ("POST", "approvals/x", {"approved": True}), ("DELETE", "playbooks/x", None)):
                self.refused(403, "agent_key", method, path, body, headers=headers)

    def test_only_its_own_key_makes_a_caller_an_agent(self):
        calls = []
        self.ctx.actions["agent_tool"] = lambda actor, tool, body: calls.append((actor, tool, body)) or {"seen": actor.id}
        self.ctx.actions["mcp"] = lambda actor, message, headers: (200, {"jsonrpc": "2.0", "id": json.loads(message)["id"], "result": {}}, None)
        key = self.co.service.issue_key(self.co.me, "dee")["key"]
        self.access.set_passcode("open sesame")
        for headers in ({}, self.session(), {"Authorization": f"Bearer {self.access.agent_token()}"}, {"Authorization": "Bearer mvo_agent_" + "x" * 43},
                        {"X-Virtual-Office-Token": key}, {"Authorization": f"Basic {key}"}, {"Authorization": f"Bearer {key}x"}):
            headers = {name: value for name, value in headers.items() if name != "X-Forwarded-For"}      # (loopback passes the office's gate)
            for path in ("agent/look_around", "mcp"):
                self.refused(401, "agent_key_needed", "POST", path, {}, headers=headers)
        self.assertEqual(self.headers["WWW-Authenticate"], "Bearer")
        mine = {"Authorization": f"Bearer {key}"}
        self.assertEqual(self.ok("POST", "agent/look_around", {"agent": "ada", "actor": "owner"}, headers=mine)["seen"], "dee")
        self.assertEqual(calls, [(model.Actor("agent", "dee", "http"), "look_around", {"agent": "ada", "actor": "owner"})])
        self.assertEqual(self.ask("POST", "mcp", {"id": 7}, headers=mine), (200, {"jsonrpc": "2.0", "id": 7, "result": {}}))
        self.refused(404, "not_found", "POST", "agent/..%2Fstate", {}, headers=mine)
        self.refused(400, "invalid", "POST", "agent/look_around?space=practice", {}, headers=mine)
        self.refused(413, "body_too_large", "POST", "mcp", raw=b" " * 300000, headers=mine)
        self.assertEqual(self.ask("GET", "mcp", headers=mine)[0], 405)
        self.assertEqual(self.headers["Allow"], "POST")
        self.co.service.issue_key(self.co.me, "dee")
        self.refused(401, "agent_key_needed", "POST", "agent/look_around", {}, headers=mine)                 # replaced: it stopped working

    def test_tools_that_are_not_running_say_so(self):
        key = {"Authorization": "Bearer " + self.co.service.issue_key(self.co.me, "dee")["key"]}
        self.refused(503, "not_ready", "POST", "agent/look_around", {}, headers=key)
        self.refused(503, "not_ready", "POST", "mcp", {}, headers=key)
        self.ctx.actions["mcp"] = lambda actor, message, headers: (202, None, None)
        self.assertEqual(self.ask("POST", "mcp", {}, headers=key), (202, b""))


class FileRoutesTest(RoutesCase):
    def test_up_and_down(self):
        job = self.co.working("dee")
        data = os.urandom(3_000_000)
        name = 'Plan "é".pdf'
        saved = self.ok("POST", f"files?job={job['id']}&name={urllib.parse.quote(name)}", raw=data, headers={"Content-Type": "application/pdf"})["file"]
        self.assertEqual((saved["name"], saved["size"]), ("Plan _é_.pdf", len(data)))
        self.assertEqual(self.ask("GET", f"files/{saved['id']}"), (200, data))
        self.assertEqual((self.headers["Content-Type"], self.headers["X-Content-Type-Options"]), ("application/octet-stream", "nosniff"))
        self.assertTrue(self.headers["Content-Disposition"].startswith("attachment;"))
        self.assertIn("sandbox", self.headers["Content-Security-Policy"])
        self.ask("GET", f"files/{saved['id']}?inline=1")
        self.assertEqual(self.headers["Content-Type"], "application/pdf")
        self.assertTrue(self.headers["Content-Disposition"].startswith("inline;"))

    def test_a_page_is_never_shown_inside_the_office(self):
        job = self.co.working("dee")
        for mime in ("text/html", "image/svg+xml", "application/xhtml+xml"):
            saved = self.ok("POST", f"files?job={job['id']}&name=a", raw=b"<script>1</script>", headers={"Content-Type": mime})["file"]
            self.ask("GET", f"files/{saved['id']}?inline=1")
            self.assertEqual(self.headers["Content-Type"], "application/octet-stream")
            self.assertTrue(self.headers["Content-Disposition"].startswith("attachment;"))

    def test_refusals(self):
        job = self.co.working("dee")
        self.ok("POST", "settings", {"files": {"maxBytes": 5000}})
        for size in (5001, 2_000_000):
            self.refused(413, "too_large", "POST", f"files?job={job['id']}&name=a", raw=b"x" * size)
        self.refused(404, "not_found", "POST", "files?job=job_x&name=a", raw=b"x")
        self.refused(404, "not_found", "GET", "files/..%2F..%2Forg.db")
        self.refused(411, "length_needed", "POST", f"files?job={job['id']}&name=a", headers={"Transfer-Encoding": "chunked"}, raw=b"0\r\n\r\n")
        self.assertEqual(self.ok("GET", f"jobs/{job['id']}")["job"]["files"], [])

    def test_a_sender_that_hangs_up_leaves_nothing(self):
        job = self.co.working("dee")
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as sock:
            sock.sendall(f"POST /api/org/files?job={job['id']}&name=a HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100000\r\n\r\n".encode() + b"x" * 500)
            sock.shutdown(socket.SHUT_WR)
            self.assertIn(b'"incomplete"', sock.makefile("rb").read())
        self.assertEqual(self.ok("GET", f"jobs/{job['id']}")["job"]["files"], [])
        left = [name for _folder, _dirs, names in os.walk(self.co.space.files.folder) for name in names]
        self.assertEqual(left, [])


class StreamTest(RoutesCase):
    def open(self, path="stream", headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", "/api/org/" + path, headers=headers or {})
        res = conn.getresponse()
        self.assertEqual(res.status, 200)
        self.assertTrue(res.headers["Content-Type"].startswith("text/event-stream"))
        self.addCleanup(conn.close)
        return res

    @staticmethod
    def frames(res, count):
        out = []
        while len(out) < count:
            line = res.fp.readline()
            if line.startswith(b"data: "):
                out.append(json.loads(line[6:]))
        return out

    def test_the_stream_goes_on_where_the_state_ended(self):
        seq = self.ok("GET", "state")["seq"]
        self.co.job("person", to_agent="dee", title="Before the page listened")
        res = self.open(f"stream?since={seq}")
        self.co.service.post(self.co.me, "company", "Hello")
        frames = self.frames(res, 3)
        self.assertEqual([frame["seq"] for frame in frames], [seq + 1, seq + 2, seq + 3])
        self.assertEqual([frame["event"]["type"] for frame in frames], ["org.job", "org.delivery", "org.message"])
        self.assertEqual(frames[0]["event"]["job"]["title"], "Before the page listened")
        self.assertEqual(frames[2]["event"]["message"]["text"], "Hello")

    def test_a_page_from_before_reads_the_state_again(self):
        self.co.space.bus.start_at(self.co.space.bus.seq)                                    # (as after a restart of the office)
        self.assertEqual(self.frames(self.open("stream?since=0"), 1), [{"type": "resync", "reason": "history"}])
        self.assertEqual(self.frames(self.open(headers={"Last-Event-ID": "1"}), 1)[0]["type"], "resync")

    def test_an_unavailable_record_is_a_plain_answer(self):
        self.co.store.close()
        self.co.store.problem = "The organization's record is damaged."
        state = self.ok("GET", "state")
        self.assertEqual((state["available"], state["reason"]), (False, "The organization's record is damaged."))
        for method, path in (("GET", "stream"), ("GET", "jobs"), ("POST", "pause"), ("GET", "files/x")):
            self.refused(503, "unavailable", method, path, {"paused": True} if method == "POST" else None)
        self.refused(503, "unavailable", "POST", "agent/look_around", {}, headers={"Authorization": "Bearer mvo_agent_x"})


class PracticeRoutesTest(RoutesCase):
    def test_the_practice_company_is_chosen_by_name_and_only_so(self):
        self.assertEqual(self.ok("GET", "practice")["practice"], {"exists": False})
        self.refused(404, "no_practice", "GET", "state?space=practice")
        self.refused(400, "invalid", "GET", "state?space=Practice")
        self.assertTrue(self.ok("POST", "practice", {"action": "start"})["practice"]["exists"])
        real = self.ok("GET", "state")
        while not self.ok("POST", "practice", {"action": "next"})["practice"]["waiting_for"]:
            pass
        practice = self.ok("GET", "state?space=practice")
        self.assertEqual((practice["company"]["space"], len(practice["jobs"]), len(practice["approvals"])), ("practice", 1, 1))
        self.assertTrue(all(row["providerKind"] == "practice" for row in practice["members"]))
        after = self.ok("GET", "state")
        self.assertEqual({**after, "practice": 0}, {**real, "practice": 0})
        question = practice["approvals"][0]["id"]
        self.refused(404, "not_found", "POST", f"approvals/{question}", {"approved": True})             # the real company does not know it
        self.ok("POST", f"approvals/{question}?space=practice", {"approved": True})
        self.refused(404, "unknown_agent", "POST", "jobs?space=practice", {"title": "x", "to_agent": "dee"})
        self.refused(404, "unknown_agent", "POST", "jobs", {"title": "x", "to_agent": "practice-sage"})
        self.assertFalse(self.ok("POST", "practice", {"action": "remove"})["practice"]["exists"])
        self.refused(404, "no_practice", "POST", "messages?space=practice", {"to": "company", "text": "x"})
        self.assertEqual([name for name in os.listdir(self.co.store.folder) if name.startswith("practice")], [])


class StartTest(unittest.TestCase):
    def test_start_and_stop_with_the_offices_callables(self):
        """office_org.start() in a process of its own, as server.py calls it; a second start changes nothing."""
        code = """
import json, os, sys
sys.path.insert(0, sys.argv[1])
import office_org
from office_org import routes
rows = [{"key": "a", "name": "A"}]
fns = dict(data_dir=lambda: sys.argv[2], roster_rows=lambda: rows, branches=lambda: [{"id": "b", "name": "B"}], branch_of=lambda key: "b",
           office_name=lambda: "Lab", presence=lambda: {"a": {"state": "idle"}}, publish_life=lambda event: told.append(event["type"]))
told = []
ctx = office_org.start(**fns)
assert office_org.start(**fns) is ctx is routes.CTX
state = ctx.service.state(office_org.model.person("page"))
print(json.dumps([state["company"], [m["state"] for m in state["members"]], told]))
office_org.shutdown()
office_org.shutdown()
assert not os.path.exists(os.path.join(sys.argv[2], "organization", "org.db-wal"))
"""
        import subprocess
        with tempfile.TemporaryDirectory(prefix="mvo-org-core-") as folder:
            app = str(Path(server.__file__).parent)
            done = subprocess.run([sys.executable, "-c", code, app, folder], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.stderr, "")
        self.assertEqual(json.loads(done.stdout), [{"name": "Lab", "space": "real", "paused": False}, ["not_invited"], ["branch.health"]])


if __name__ == "__main__":
    unittest.main()
