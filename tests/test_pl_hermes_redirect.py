"""Native Hermes redirect acceptance through a disposable Office+provider layer, never a live account.

VO_HERMES_TEST_LAYER_DIR may select a sibling's own layer and packages for parity verification.
"""
import os
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path

import test_pl_host as base
import provider_layer_proxy as plp
from helpers.fake_hermes import FakeHermes


class RedirectHermes(FakeHermes):
    def __init__(self, *, prefix="", redirect_to=None, **kw):
        super().__init__(**kw)
        self.prefix, self.redirect_to, self.raw_calls = prefix, redirect_to, []

    async def _route(self, method, p, q, headers, body):
        self.raw_calls.append(f"{method} {p}")
        prefixed = bool(self.prefix and p.startswith(self.prefix + "/"))
        if p == "/auth/native/authorize" and not prefixed and (self.prefix or self.redirect_to):
            target = self.redirect_to or self.url + self.prefix
            return 302, {}, {"Location": target + "/auth/native/authorize?" + urllib.parse.urlencode(q)}
        route = p[len(self.prefix):] if prefixed else p
        code, payload, extra = await super()._route(method, route, q, headers, body)
        if prefixed and route == "/auth/native/authorize" and "Set-Cookie" in extra:
            extra = {**extra, "Location": self.prefix + "/login",
                     "Set-Cookie": extra["Set-Cookie"].replace("Path=/;", "Path=" + self.prefix + ";")}
        return code, payload, extra


@unittest.skipUnless(base.HAVE_LAYER, "Node.js and the layer's own packages are required")
class HermesRedirectTests(base.LayerThroughOfficeTests):
    # Reuse real HTTP/CSRF/principal helpers, not the parent's unrelated mock-provider cases.
    for _name in [n for n in dir(base.LayerThroughOfficeTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    @classmethod
    def setUpClass(cls):
        import server
        cls.server = server
        cls.data = tempfile.TemporaryDirectory(prefix="vo-hermes-redirect-")
        layer_dir = os.environ.get("VO_HERMES_TEST_LAYER_DIR", plp.LAYER_DIR)
        # A real Office address or gateway in the operator's environment is not part of this fixture.
        env = {k: v for k, v in os.environ.items()
               if k not in {"VO_PL_OFFICE_URL", "VO_GATEWAY_URL", "VO_PL_FIND", "VO_WHISPER_URL"}}
        env["VO_PL_TEST"] = "1"
        cls.layer = plp.ProviderLayer(str(Path(cls.data.name) / "provider-layer"),
                                      env=env,
                                      layer_dir=str(layer_dir), log=lambda *_: None)
        server.PROVIDER_LAYER = cls.layer
        try:
            assert cls.layer.start(), cls.layer.message
            cls.httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
            cls.port = cls.httpd.server_address[1]
            threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
            assert cls.layer.wait_ready(30), "disposable provider layer did not answer"
            cls.wait_helper()
        except Exception:
            cls.layer.stop()
            raise

    def fake(self, **kw):
        h = RedirectHermes(**kw).start()
        self.addCleanup(h.stop)
        return h

    def add_connection(self, h, **config):
        values = {"url": h.url, "auth": h.mode, "username": h.username, "access": "full", **config}
        secret = {"password": h.password} if h.mode == "password" else {"token": h.token}
        s, out, _ = self.request("POST", "/api/connections", {"kind": "hermes", "label": "Test Hermes",
                                                              "scope": "installation", "config": values, "secrets": secret})
        self.assertEqual(s, 200, out)
        self.addCleanup(lambda: self.request("POST", "/api/connections/remove", {"id": out["id"]}))
        return out["id"]

    def until(self, cid, state):
        end, last = time.time() + 25, None
        while time.time() < end:
            s, out, _ = self.request("GET", "/api/agent-providers")
            self.assertEqual(s, 200, out)
            p = next((p for p in out["providers"] if p["id"] == cid), None)
            last = p and p.get("status")
            if last and last.get("state") == state and (state != "connected" or p.get("agents")):
                return p
            time.sleep(0.1)
        self.fail(f"{cid} did not reach {state}: {last}")

    def test_token_connection_unchanged(self):
        h = self.fake(mode="token")
        self.assertTrue(self.until(self.add_connection(h), "connected")["agents"])
        self.assertEqual(h.logins, 0)

    def test_non_redirected_password_connection_unchanged(self):
        h = self.fake(mode="password")
        cid = self.add_connection(h)
        self.until(cid, "connected")
        s, out, _ = self.request("GET", "/api/connections")
        self.assertEqual(s, 200, out)
        self.assertFalse(next(c for c in out["connections"] if c["id"] == cid)["secrets"]["password"])

    def test_proxy_prefix_reconnect_renewal_and_chat(self):
        h = self.fake(mode="password", prefix="/canonical", access_ttl=2, version="0.23.6")
        cid = self.add_connection(h)
        self.until(cid, "connected")
        self.assertIn("POST /canonical/auth/password-login", h.raw_calls)
        s, out, _ = self.request("POST", "/api/agent-providers/reconnect", {"id": cid})
        self.assertEqual(s, 200, out)
        p = self.until(cid, "connected")
        self.assertGreaterEqual(h.refreshed, 1)
        agent = p["agents"][0]["id"]
        session = self.new_session(agent)
        s, out, _ = self.request("POST", "/api/providers/runs", {"agent": agent, "session": session,
                                                                "input": "hello through redirected sign-in"})
        self.assertEqual(s, 200, out)
        events = self.wait_run(out["runId"])
        self.assertEqual([e for e in events if e["type"] == "run.end"][-1]["status"], "ok")

    def test_other_origin_refused_until_explicitly_trusted(self):
        login = self.fake(mode="password", prefix="/gateway")
        transport = self.fake(mode="password", redirect_to=login.url + "/gateway")
        transport.tokens = login.tokens
        cid = self.add_connection(transport)
        p = self.until(cid, "error")
        self.assertEqual(p["status"]["code"], "signin_redirect_untrusted")
        self.assertEqual(login.raw_calls, [])
        self.assertEqual(transport.logins, 0)
        s, out, _ = self.request("POST", "/api/connections/update", {"id": cid, "config": {"loginUrl": login.url + "/gateway"}})
        self.assertEqual(s, 200, out)
        p = self.until(cid, "connected")
        self.assertEqual(p["config"]["url"].rstrip("/"), transport.url)
        self.assertIn("POST /gateway/auth/password-login", login.raw_calls)


if __name__ == "__main__":
    unittest.main()
