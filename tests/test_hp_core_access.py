"""hp-core A1: gates M/R, /api/access/confirm, the OpenClaw status line. (/api/agent-providers/* is the provider
layer's: its tests are under app/provider-layer.)"""

import atexit
import http.client
import json
import os
import stat
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_SERVER_DATA = tempfile.TemporaryDirectory(prefix="vo-hp-core-")
atexit.register(_SERVER_DATA.cleanup)
(Path(_SERVER_DATA.name) / "openclaw").mkdir()
os.environ.setdefault("VO_STATUS_DIR", _SERVER_DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_SERVER_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_SERVER_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CODEX_INCLUDE_NATIVE_AGENTS", "0")
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402
import agent_providers as ap  # noqa: E402
import vo_access  # noqa: E402

SECRET_TOKEN = "hp-secret-token-7f3a91"
SECRET_PASSWORD = "hp-secret-password-55b2"
LEGACY_KEY = "hp-legacy-apikey-c0ffee"
GATEWAY_TOKEN = "hp-gateway-token-d00d"
ALL_SECRETS = (SECRET_TOKEN, SECRET_PASSWORD, LEGACY_KEY, GATEWAY_TOKEN)


class Access:
    """A stand-in for vo_access.RequestAccess in unit checks."""

    def __init__(self, protected=True, loopback=False, token=False, session=False, session_token=""):
        self.protected, self.via_loopback, self.via_token = protected, loopback, token
        self.via_session, self.session_token = session, session_token

    @property
    def can_manage(self):
        return (not self.protected) or self.via_loopback or self.via_session


class GateUnitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-hp-gate-")
        self.store = vo_access.AccessStore(self.temp.name)
        ap.configure(self.temp.name, access_store=self.store)

    def tearDown(self):
        server._hp_configure()
        self.temp.cleanup()

    def test_manage_refuses_agent_token(self):
        ap.require_manage(Access(loopback=True))
        ap.require_manage(Access(session=True))
        ap.require_manage(Access(protected=False))
        for access in (Access(token=True), Access(loopback=True, token=True), Access(protected=False, token=True),
                       Access(), None):
            with self.assertRaises(ap.ProviderError) as ctx:
                ap.require_manage(access)
            self.assertEqual((ctx.exception.status, ctx.exception.code), (403, "forbidden"))

    def test_recent_window(self):
        self.store.set_passcode("open-sesame")
        session = self.store.create_session()
        ap.require_recent(Access(loopback=True))           # this machine: no passcode asked
        ap.require_recent(Access(protected=False))          # no office passcode
        browser = Access(session=True, session_token=session)
        with self.assertRaises(ap.ProviderError) as ctx:
            ap.require_recent(browser)
        self.assertEqual(ctx.exception.code, "reauth_required")
        self.assertEqual(self.store.confirm(session, "wrong"), 0)
        until = self.store.confirm(session, "open-sesame")
        self.assertGreater(until, time.time() + 590)
        ap.require_recent(browser)
        with mock.patch.object(vo_access, "_now", return_value=time.time() + 601):
            with self.assertRaises(ap.ProviderError):
                ap.require_recent(browser)
        with self.assertRaises(ap.ProviderError):  # another session never inherits it
            ap.require_recent(Access(session=True, session_token=self.store.create_session()))
        self.assertEqual(self.store.confirm("not-a-session", "open-sesame"), 0)


class OpenClawStatusTests(unittest.TestCase):
    def info(self, client_status, token="t"):
        client = mock.Mock()
        client.status.return_value = client_status
        roster = [{"id": "main", "providerKind": "openclaw", "name": "Main"}, {"id": "x", "providerKind": "codex"}]
        with mock.patch.object(server, "_get_openclaw_gateway_client", return_value=client), \
                mock.patch.object(server, "_get_gateway_token", return_value=token), \
                mock.patch.object(server, "get_roster", return_value=roster):
            return server._hp_openclaw_info()

    def test_states(self):
        out = self.info({"connected": True, "generation": 1, "version": "2026.10.1"})
        self.assertEqual((out["status"]["state"], out["status"]["detail"]), ("connected", "Connected to OpenClaw 2026.10.1."))
        self.assertEqual([a["id"] for a in out["agents"]], ["main"])
        self.assertTrue(out["tokenSet"])
        self.assertEqual(self.info({"connected": False, "generation": 0, "lastError": ""})["status"]["code"], "idle")
        self.assertEqual(self.info({"connected": False, "generation": 2, "lastError": "connect refused"})["status"]["code"],
                         "unreachable")
        self.assertEqual(self.info({"connected": False, "generation": 1, "lastError": "unauthorized: token mismatch"})
                         ["status"]["code"], "auth_rejected")
        self.assertEqual(self.info({"connected": False}, token="")["status"]["code"], "not_configured")


if __name__ == "__main__":
    unittest.main()
