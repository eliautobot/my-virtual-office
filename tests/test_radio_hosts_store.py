"""The radio hosts' looks in the office (v0.16, vo_apps.py): /api/apps/hostcaster/hosts.

Host-Caster's hosts appear in the office in the browser where that person's Host-Caster runs (radio/radio-office.js);
their look is made from the host's colour, and a look changed in Agent Studio is kept here by host id: checked
(short keys, plain values, the dance personality), capped, and changed under exactly the rule of an agent's look (Agent
Studio saves that into the layout, POST /api/office-config): whoever may save the layout may save a host's look.
"""

import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-radio-hosts-")
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402
import vo_apps  # noqa: E402


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="vo-radio-store-")
        self.ctx = mock.patch.dict(vo_apps._ctx, {"data_dir": self.tmp.name})
        self.ctx.start()

    def tearDown(self):
        self.ctx.stop()
        self.tmp.cleanup()

    def test_save_read_reset(self):
        self.assertEqual(vo_apps.hosts_looks(), {})
        rec = vo_apps.save_host_look("host-ana", {"appearance": {"hairStyle": "bob", "hairColor": "#112233", "shirtStyle": "hoodie"},
                                                  "gender": "F", "dance": {"personality": "party", "favorite": "moonwalk"}})
        self.assertEqual(rec["appearance"]["hairStyle"], "bob")
        self.assertEqual(rec["gender"], "F")
        self.assertEqual(rec["dance"], {"personality": "party", "favorite": "moonwalk"})
        self.assertIn("host-ana", vo_apps.hosts_looks())
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "apps", "hostcaster", "hosts.json")))
        self.assertTrue(vo_apps.reset_host_look("host-ana"))
        self.assertFalse(vo_apps.reset_host_look("host-ana"))
        self.assertEqual(vo_apps.hosts_looks(), {})

    def test_a_look_is_checked(self):
        rec = vo_apps.save_host_look("h1", {"appearance": {
            "hairStyle": "x" * 500, "ok": True, "n": 3, "none": None, "nested": {"a": 1}, "list": [1, 2],
            "bad key!": "x", "__proto__": "x", "dance": {"personality": "nonsense", "favorite": "../../etc"}}, "gender": "?"})
        look = rec["appearance"]
        self.assertEqual(len(look["hairStyle"]), 64)
        self.assertEqual((look["ok"], look["n"], look["none"]), (True, 3, None))
        for gone in ("nested", "list", "bad key!", "__proto__"):
            self.assertNotIn(gone, look)
        self.assertEqual(look["dance"], {"personality": "auto", "favorite": "auto"})
        self.assertEqual(rec["gender"], "M")
        many = {"k%d" % i: "v" for i in range(200)}
        self.assertLessEqual(len(vo_apps.save_host_look("h2", {"appearance": many})["appearance"]), vo_apps.LOOK_KEYS_MAX)

    def test_host_ids(self):
        for bad in ("", " ", "../x", "a/b", "x" * 81, None, 7, "-lead"):
            with self.assertRaises(vo_apps.AppError):
                vo_apps.save_host_look(bad, {"appearance": {}})
        for good in ("h", "host-1", "st:abc.def_9", "a@b"):
            vo_apps.save_host_look(good, {"appearance": {}})

    def test_capped(self):
        with mock.patch.object(vo_apps, "HOSTS_MAX", 3):
            for i in range(5):
                vo_apps.save_host_look("h%d" % i, {"appearance": {}})
            self.assertEqual(sorted(vo_apps.hosts_looks()), ["h2", "h3", "h4"])  # the oldest changes went

    def test_a_broken_file_reads_as_empty(self):
        path = os.path.join(self.tmp.name, "apps", "hostcaster", "hosts.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Path(path).write_text("{not json")
        self.assertEqual(vo_apps.hosts_looks(), {})
        Path(path).write_text(json.dumps({"hosts": {"ok": {"appearance": {}}, "bad id/": {}, "x": "not a dict"}}))
        self.assertEqual(list(vo_apps.hosts_looks()), ["ok"])


class HttpTests(unittest.TestCase):
    """Through the office's server: the routes, the body cap, people only."""

    def setUp(self):
        import vo_access
        self.tmp = tempfile.TemporaryDirectory(prefix="vo-radio-http-")
        self.ctx = mock.patch.dict(vo_apps._ctx, {"data_dir": self.tmp.name})
        self.ctx.start()
        self.store = vo_access.AccessStore(self.tmp.name, env={})
        self.store_patch = mock.patch.object(server, "ACCESS_STORE", self.store)
        self.store_patch.start()
        self.httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.port = self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.store_patch.stop()
        self.ctx.stop()
        self.tmp.cleanup()

    def call(self, method, path, body=None, headers=None, raw_body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        data = raw_body if raw_body is not None else (json.dumps(body).encode() if body is not None else None)
        h = {"Content-Type": "application/json"} if data else {}
        h.update(headers or {})
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        return res.status, raw

    def test_routes(self):
        status, raw = self.call("GET", "/api/apps/hostcaster/hosts")
        self.assertEqual((status, json.loads(raw)), (200, {"hosts": {}}))
        status, raw = self.call("PUT", "/api/apps/hostcaster/hosts/host-ana", {"appearance": {"hairStyle": "bob"}, "gender": "F"})
        self.assertEqual(status, 200, raw)
        self.assertEqual(json.loads(raw)["host"]["appearance"], {"hairStyle": "bob"})
        status, raw = self.call("GET", "/api/apps/hostcaster/hosts")
        self.assertEqual(json.loads(raw)["hosts"]["host-ana"]["gender"], "F")
        self.assertEqual(self.call("PUT", "/api/apps/hostcaster/hosts/bad%2Fid", {"appearance": {}})[0], 400)
        self.assertEqual(self.call("PUT", "/api/apps/hostcaster/hosts/h", raw_body=b"[1,2]")[0], 400)
        self.assertEqual(self.call("PUT", "/api/apps/hostcaster/hosts/h", raw_body=json.dumps({"appearance": {"a": "x" * 40000}}).encode())[0], 413)
        self.assertEqual(self.call("DELETE", "/api/apps/hostcaster/hosts/host-ana")[0], 200)
        self.assertEqual(self.call("DELETE", "/api/apps/hostcaster/hosts/host-ana")[0], 404)

    def test_same_rule_as_an_agent_look(self):
        """A host's look is read and written by exactly the callers that may read and save an agent's look (the layout)."""
        import vo_access
        layout = {"canvasWidth": 800, "canvasHeight": 600, "furniture": [], "agents": [{"id": "a1", "appearance": {"hairStyle": "bob"}}]}
        open_office = {"agent look": self.call("POST", "/api/office-config", layout)[0],
                       "host look": self.call("PUT", "/api/apps/hostcaster/hosts/h", {"appearance": {"hairStyle": "bob"}})[0]}
        self.assertEqual(open_office, {"agent look": 200, "host look": 200}, "an office without a passcode")
        self.store.set_passcode("open-sesame-123")
        callers = {
            "nobody": {},
            "a person signed in": {"Cookie": f"{vo_access.SESSION_COOKIE}={self.store.create_session()}"},
            "an agent's API token": {"Authorization": f"Bearer {self.store.agent_token()}"},
            "a wrong token": {"Authorization": "Bearer not-the-token"},
        }
        seen = {}
        with mock.patch.object(vo_access, "is_loopback_ip", return_value=False):
            for who, headers in callers.items():
                agent_read = self.call("GET", "/api/office-config", headers=headers)[0]
                agent_write = self.call("POST", "/api/office-config", layout, headers=headers)[0]
                host_read = self.call("GET", "/api/apps/hostcaster/hosts", headers=headers)[0]
                host_write = self.call("PUT", "/api/apps/hostcaster/hosts/h", {"appearance": {"hairStyle": "pixie"}}, headers=headers)[0]
                host_reset = self.call("DELETE", "/api/apps/hostcaster/hosts/h", headers=headers)[0]
                seen[who] = (agent_read, agent_write, host_read, host_write, host_reset)
                self.assertEqual(host_read, agent_read, f"{who}: reading a host's look = reading an agent's look")
                self.assertEqual(host_write, agent_write, f"{who}: saving a host's look = saving an agent's look")
                if agent_write == 200:
                    self.assertEqual(host_reset, 200, who)
                    self.call("PUT", "/api/apps/hostcaster/hosts/h", {"appearance": {}}, headers=headers)
                else:
                    self.assertEqual(host_reset, agent_write, who)
        self.assertEqual(seen["nobody"][1], 401, seen)
        self.assertEqual(seen["a person signed in"][1], 200, seen)
        self.assertEqual(seen["an agent's API token"][1], 200, seen)
        # the rest of the app's routes stay people only
        with mock.patch.object(vo_access, "is_loopback_ip", return_value=False):
            self.assertEqual(self.call("GET", "/api/apps/hostcaster/config", headers=callers["an agent's API token"])[0], 403)

if __name__ == "__main__":
    unittest.main()
