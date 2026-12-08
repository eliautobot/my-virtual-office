"""v0.14.1: one place for every provider's settings (the office's Agent Providers window).

The retired pages (providers.html, models.html) lead to the window at the same provider; the office's settings schema
marks the fields each connection owns (perConnection: edited on the connection's page, never in the office-wide fold);
no link in a schema points at a retired page; the model-editor routes only models.html used are gone.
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

_DATA = tempfile.mkdtemp(prefix="vo-unify-")
(Path(_DATA) / "openclaw").mkdir(exist_ok=True)
os.environ.setdefault("VO_STATUS_DIR", _DATA)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA) / "openclaw"))
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402
import vo_access  # noqa: E402


class RetiredPagesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-unify-http-")
        self.patches = [mock.patch.object(server, "ACCESS_STORE", vo_access.AccessStore(self.temp.name)),
                        mock.patch.object(server, "PROVIDER_LAYER", None)]
        for p in self.patches:
            p.start()
        self.httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.port = self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", path)
        res = conn.getresponse()
        res.read()
        conn.close()
        return res.status, res.getheader("Location")

    def test_old_addresses_open_the_window_at_the_provider(self):
        cases = {
            "/providers.html": "/?agent-providers=",
            "/providers": "/?agent-providers=",
            "/models.html": "/?agent-providers=",
            "/models": "/?agent-providers=",
            "/providers.html?provider=claude-code": "/?agent-providers=claude-code",
            "/providers.html?provider=hermes&hapi=1&connection=aster": "/?agent-providers=hermes&connection=aster",
            "/providers.html?provider=hermes&connection=12": "/?agent-providers=hermes&connection=12",
        }
        for path, location in cases.items():
            self.assertEqual((302, location), self.get(path), path)

    def test_odd_values_are_dropped_not_echoed(self):
        for path in ("/providers.html?provider=%3Cscript%3E", "/providers.html?provider=//evil.example",
                     "/providers.html?provider=a%0d%0aSet-Cookie:x=1", "/providers.html?connection=%22%3E"):
            status, location = self.get(path)
            self.assertEqual(302, status, path)
            self.assertEqual("/?agent-providers=", location, path)

    def test_retired_files_are_gone(self):
        for name in ("providers.html", "models.html", "provider-settings.js", "provider-settings.css",
                     "provider-menu-hermes.js", "provider-menu-openclaw.js"):
            self.assertFalse((APP_ROOT / name).exists(), name)


class SchemaTests(unittest.TestCase):
    def fields(self, provider_id):
        payload = server._provider_settings_payload(provider_id)
        rows = payload["providers"]
        self.assertEqual(1, len(rows), provider_id)
        return {f["key"]: f for s in rows[0]["settingsSchema"]["sections"] for f in s.get("fields", [])}

    def test_each_connection_owns_its_address_and_list(self):
        oc, hm = self.fields("openclaw"), self.fields("hermes")
        self.assertTrue(oc["gatewayUrl"].get("perConnection"))
        self.assertTrue(oc["gatewayToken"].get("perConnection"))
        self.assertTrue(hm["connections"].get("perConnection"))
        # the office-wide settings stay in the fold
        for key in ("homePath", "followActiveSession", "sessionSyncIntervalSec"):
            self.assertFalse(oc[key].get("perConnection"), key)
        for key in ("timeoutSec", "binary", "homePath"):
            self.assertFalse(hm[key].get("perConnection"), key)

    def test_no_schema_links_to_a_retired_page(self):
        payload = server._provider_settings_payload("")
        text = json.dumps(payload)
        self.assertNotIn("models.html", text)
        self.assertNotIn("providers.html", text)

    def test_codex_is_not_an_office_provider(self):
        self.assertEqual([], server._provider_settings_payload("codex")["providers"])

    def test_model_editor_routes_are_gone(self):
        source = (APP_ROOT / "server.py").read_text(encoding="utf-8")
        for route in ("/api/native-models/openclaw/auth/", "/api/native-models/openclaw/provider",
                      "/api/native-models/hermes/", "/config/providers"):
            self.assertNotIn('"' + route, source, route)
        # what the chat and the agent dialog use stays
        self.assertIn('"/api/native-models/openclaw/agent-model"', source)
        self.assertIn('request_path == "/api/native-models"', source)


if __name__ == "__main__":
    unittest.main()
