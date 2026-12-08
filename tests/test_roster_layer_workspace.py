"""The provider layer lists OpenClaw agents without their folders; the office's own OpenClaw folder (openclaw.json, read
by the registry) still says where each of its agents works. _discover_roster carries that folder over to the layer's row
of the same agent, so workspace previews and files work (without it every preview answered 404). Only for an agent the
office knows under its own id: another gateway's agents (prov-<connection>-<id>) work on their own machine."""

import atexit
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-roster-ws-")
atexit.register(_DATA.cleanup)
(Path(_DATA.name) / "openclaw").mkdir()
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CODEX_INCLUDE_NATIVE_AGENTS", "0")
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402


def _layer_row(row_id, agent_id, **extra):
    row = {"id": row_id, "statusKey": row_id, "name": row_id, "providerKind": "openclaw", "providerAgentId": agent_id,
           "workspace": "", "available": True, "connectionState": "connected"}
    row.update(extra)
    return row


class LayerRowsGetTheOfficesFolders(unittest.TestCase):
    def _roster(self, local, layer):
        class Registry:
            @staticmethod
            def manifests(include_health=False, **_kw):
                return [{"id": "openclaw", "capabilities": {}, "health": {"ok": True}}]

            @staticmethod
            def discover_agents():
                return [dict(r) for r in local]

        with mock.patch.object(server, "_get_provider_registry", return_value=Registry()), \
                mock.patch.object(server, "_hermes_platform_roster_agent", return_value=None), \
                mock.patch.object(server.provider_layer_ids, "roster_rows", return_value=[dict(r) for r in layer]), \
                mock.patch.object(server, "_pl_hidden_hermes", return_value=set()), \
                mock.patch.object(server, "_load_discovery_cache", return_value=[]), \
                mock.patch.object(server, "_save_discovery_cache"):
            return {row["id"]: row for row in server._discover_roster()}

    def test_the_offices_own_agent_gets_its_folder(self):
        local = [{"id": "main", "statusKey": "main", "name": "Main", "providerKind": "openclaw",
                  "workspace": "/srv/agents/main", "home": "/srv/agents"}]
        rows = self._roster(local, [_layer_row("main", "main")])
        self.assertEqual(rows["main"]["workspace"], "/srv/agents/main")
        self.assertEqual(rows["main"]["home"], "/srv/agents")

    def test_another_gateways_agent_keeps_no_folder(self):
        local = [{"id": "main", "statusKey": "main", "name": "Main", "providerKind": "openclaw", "workspace": "/srv/agents/main"}]
        rows = self._roster(local, [_layer_row("main", "main"), _layer_row("prov-2-main", "main")])
        self.assertEqual(rows["prov-2-main"]["workspace"], "")

    def test_a_folder_the_layer_sends_is_kept(self):
        local = [{"id": "main", "statusKey": "main", "name": "Main", "providerKind": "openclaw", "workspace": "/srv/agents/main"}]
        rows = self._roster(local, [_layer_row("main", "main", workspace="/remote/main")])
        self.assertEqual(rows["main"]["workspace"], "/remote/main")


if __name__ == "__main__":
    unittest.main()
