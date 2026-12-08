"""0.13.1: per-agent permissions for the agents the office launches itself (Claude Code).

The owner picks a mode per agent in the chat window (Permissions button); the office keeps it in
<data>/agent-permissions.json and applies it to the agent's next run: Claude Code's --permission-mode. Only the owner
changes a mode: never the agent API token. (Codex agents use Codex's own permission profiles, through Agent Providers:
tests/test_pl_codex_*.mjs.)
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-perms-")
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import agent_permissions as ap  # noqa: E402
import server  # noqa: E402

CC = "claude-code"


def _access(manage=True, token=False, session=False, protected=True):
    return SimpleNamespace(can_manage=manage, via_token=token, via_session=session,
                           as_agent=bool(protected and token and not session))


class ModesAndDefaults(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="vo-perms-unit-")
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def test_the_modes_offered(self):
        self.assertEqual(["read-only", "plan", "edits", "full"], [o["id"] for o in ap.describe(self.dir, CC, "a", {})["options"]])

    def test_defaults_follow_the_office_settings(self):
        self.assertEqual("edits", ap.default_mode(CC, {"permissionMode": "acceptEdits"}))
        self.assertEqual("full", ap.default_mode(CC, {"permissionMode": "bypassPermissions"}))
        self.assertEqual("plan", ap.default_mode(CC, {"permissionMode": "plan"}))
        self.assertEqual("read-only", ap.default_mode(CC, {"permissionMode": "default"}))

    def test_a_choice_is_kept_per_agent_and_private(self):
        ap.set_mode(self.dir, CC, "claude-a", "full")
        self.assertEqual(("full", True), ap.current(self.dir, CC, "claude-a", {"permissionMode": "acceptEdits"}))
        self.assertEqual(("edits", False), ap.current(self.dir, CC, "claude-b", {"permissionMode": "acceptEdits"}))
        path = Path(self.dir) / "agent-permissions.json"
        self.assertEqual({CC: {"claude-a": "full"}, "version": 1}, json.loads(path.read_text()))
        self.assertEqual(0o600, path.stat().st_mode & 0o777)

    def test_new_agents_start_at_edit_files(self):
        self.assertEqual("edits", ap.default_mode(CC, {}))
        self.assertEqual(("edits", False), ap.current(self.dir, CC, "new", {}))

    def test_a_saved_choice_survives_an_update(self):
        # the owner's choices, then an update that changes the office's defaults both ways
        ap.set_mode(self.dir, CC, "careful", "read-only")
        ap.set_mode(self.dir, CC, "planner", "plan")
        ap.set_mode(self.dir, CC, "trusted", "full")
        for cfg in ({"permissionMode": "bypassPermissions"}, {"permissionMode": "default"}, {}):
            self.assertEqual(("read-only", True), ap.current(self.dir, CC, "careful", cfg))
            self.assertEqual(("plan", True), ap.current(self.dir, CC, "planner", cfg))
            self.assertEqual(("full", True), ap.current(self.dir, CC, "trusted", cfg))
        # a restart (fresh module state) reads the same file
        import importlib
        fresh = importlib.reload(ap)
        self.assertEqual(("full", True), fresh.current(self.dir, CC, "trusted", {}))

    def test_saved_mode_ids_never_change(self):
        # (saved in agent-permissions.json: renaming one would drop every owner's choice at the next update)
        self.assertEqual(["read-only", "plan", "edits", "full"], list(ap.CLAUDE_MODES))

    def test_a_damaged_file_is_set_aside_not_lost(self):
        path = Path(self.dir) / "agent-permissions.json"
        path.write_text("{not json")
        self.assertEqual(("edits", False), ap.current(self.dir, CC, "a", {}))
        ap.set_mode(self.dir, CC, "a", "full")
        bad = list(Path(self.dir).glob("agent-permissions.json.bad-*"))
        self.assertEqual(1, len(bad))
        self.assertEqual("{not json", bad[0].read_text())
        self.assertEqual(("full", True), ap.current(self.dir, CC, "a", {}))

    @unittest.skipIf(hasattr(os, "geteuid") and os.geteuid() == 0, "root reads any file")
    def test_an_unreadable_file_is_never_overwritten(self):
        ap.set_mode(self.dir, CC, "a", "full")
        path = Path(self.dir) / "agent-permissions.json"
        os.chmod(path, 0)
        try:
            with self.assertRaises(OSError):
                ap.set_mode(self.dir, CC, "b", "plan")
        finally:
            os.chmod(path, 0o600)
        self.assertEqual({CC: {"a": "full"}, "version": 1}, json.loads(path.read_text()))

    def test_a_deleted_agent_is_forgotten(self):
        ap.set_mode(self.dir, CC, "gone", "full")
        ap.set_mode(self.dir, CC, "kept", "full")
        self.assertTrue(ap.forget(self.dir, CC, "gone"))
        self.assertFalse(ap.forget(self.dir, CC, "gone"))
        self.assertEqual(("edits", False), ap.current(self.dir, CC, "gone", {}))
        self.assertEqual(("full", True), ap.current(self.dir, CC, "kept", {}))

    def test_a_mode_or_kind_not_offered_is_refused(self):
        with self.assertRaises(ValueError):
            ap.set_mode(self.dir, CC, "a", "bypass")
        for kind in ("openclaw", "hermes", "codex"):   # their permissions stay in their own gateway / app server
            with self.assertRaises(ValueError):
                ap.set_mode(self.dir, kind, "a", "full")

    def test_the_cli_mode_of_each(self):
        self.assertEqual("default", ap.claude_permission_mode("read-only"))
        self.assertEqual("plan", ap.claude_permission_mode("plan"))
        self.assertEqual("acceptEdits", ap.claude_permission_mode("edits"))
        self.assertEqual("bypassPermissions", ap.claude_permission_mode("full"))


class ServerApplies(unittest.TestCase):
    def setUp(self):
        try:
            os.unlink(os.path.join(server.STATUS_DIR, "agent-permissions.json"))
        except FileNotFoundError:
            pass
        mock.patch.object(server, "_get_claude_code_agent", side_effect=lambda k: {"id": "claude-x"} if k == "claude-x" else None).start()

    def tearDown(self):
        mock.patch.stopall()

    def test_only_the_owner_changes_a_mode(self):
        body = {"kind": CC, "agent": "claude-x", "mode": "full"}
        self.assertEqual(403, server._agent_permissions_set(body, _access(manage=False))["_status"])
        # the agent API token (no signed-in person): refused, with a passcode or without one
        self.assertEqual(403, server._agent_permissions_set(body, _access(manage=False, token=True))["_status"])
        self.assertEqual(403, server._agent_permissions_set(body, _access(manage=True, token=True, protected=False))["_status"])
        out = server._agent_permissions_set(body, _access(manage=True, session=True))
        self.assertTrue(out["ok"]); self.assertEqual("full", out["mode"])

    def test_unknown_agents_kinds_and_modes(self):
        self.assertEqual(404, server._agent_permissions_set({"kind": CC, "agent": "nope", "mode": "plan"}, _access())["_status"])
        self.assertEqual(400, server._agent_permissions_set({"kind": CC, "agent": "claude-x", "mode": "bypass"}, _access())["_status"])
        self.assertEqual(404, server._agent_permissions_view(CC, "nope", _access())["_status"])
        self.assertEqual(404, server._agent_permissions_set({"kind": "codex", "agent": "claude-x", "mode": "full"}, _access())["_status"])

    def test_an_unsavable_choice_is_reported(self):
        with mock.patch.object(ap, "set_mode", side_effect=PermissionError("denied")):
            out = server._agent_permissions_set({"kind": CC, "agent": "claude-x", "mode": "full"}, _access())
        self.assertEqual(500, out["_status"])
        self.assertIn("Nothing was changed", out["error"])

    @unittest.skipIf("VO_CLAUDE_CODE_PERMISSION_MODE" in os.environ, "set by the environment")
    def test_the_office_default_is_edit_files(self):
        self.assertEqual("acceptEdits", server._build_vo_config({})["claudeCode"]["permissionMode"])

    def test_runs_other_agents_start_get_the_same_mode(self):
        # another agent or a meeting reaches a Claude Code agent through the provider registry
        from providers.builtin import NativeOfficeProvider
        server._agent_permissions_set({"kind": CC, "agent": "claude-x", "mode": "plan"}, _access())
        context = server._provider_registry_context()
        seen = []

        class Native:
            binary = "claude"
            permission_mode = "bypassPermissions"

            def send_chat_message(self, profile, message, session_id=None, timeout_sec=None, on_progress=None):
                seen.append(self.permission_mode)
                return {"ok": True}

        native = Native()
        wrapped = NativeOfficeProvider(native, SimpleNamespace(id=CC, provider_type="harness", name=CC), context)
        self.assertTrue(wrapped.send_chat_message("main", "hi", agent={"id": "claude-x"})["ok"])
        self.assertEqual(["plan"], seen)
        # the shared provider keeps its own setting; only this run got the agent's mode
        self.assertEqual("bypassPermissions", native.permission_mode)

    def test_the_view_says_who_may_change_it(self):
        self.assertTrue(server._agent_permissions_view(CC, "claude-x", _access())["canChange"])
        self.assertFalse(server._agent_permissions_view(CC, "claude-x", _access(manage=False, token=True))["canChange"])

    def test_claude_run_gets_the_mode_on_its_command_line(self):
        server._agent_permissions_set({"kind": CC, "agent": "claude-x", "mode": "read-only"}, _access())
        prov = SimpleNamespace(permission_mode="acceptEdits")
        server._apply_claude_code_permissions({"id": "claude-x"}, prov)
        self.assertEqual("default", prov.permission_mode)
        # the CLI really gets it: --permission-mode <mode> (bypass: --dangerously-skip-permissions)
        from providers import claude_code
        seen = []

        class FakeRun:
            def __init__(self, cmd, **kw):
                seen.append(list(cmd))
                raise RuntimeError("stop here")
        ws = tempfile.mkdtemp(prefix="vo-perms-ws-")
        real = claude_code.ClaudeCodeProvider(binary="/bin/true", workspace_root=ws, main_workspace=ws,
                                              permission_mode="default")
        with mock.patch.object(claude_code, "CliRun", FakeRun), \
                mock.patch.object(type(real), "is_available", return_value=True), \
                mock.patch.object(type(real), "_workspace_for_profile", return_value=ws):
            for mode in ("default", "bypassPermissions"):
                real.permission_mode = mode
                try:
                    real.send_chat_message("main", "hello")
                except Exception:
                    pass
        flat = [" ".join(c) for c in seen]
        self.assertTrue(any("--permission-mode default" in c for c in flat), flat)
        self.assertTrue(any("--dangerously-skip-permissions" in c for c in flat), flat)


class RunSettings(unittest.TestCase):
    """Model and thinking level picked in the chat window for a Claude Code agent."""

    MODELS = {"ok": True, "models": [
        {"id": "big", "label": "Big", "isDefault": True, "effort": [{"id": "low"}, {"id": "high"}, {"id": "ultra"}], "effortDefault": "low"},
        {"id": "small", "label": "Small", "isDefault": False, "effort": [{"id": "low"}, {"id": "high"}], "effortDefault": "low"},
    ]}

    def setUp(self):
        try:
            os.unlink(os.path.join(server.STATUS_DIR, "agent-permissions.json"))
        except FileNotFoundError:
            pass
        server._AGENT_MODELS_CACHE.clear()
        mock.patch.object(server, "_get_claude_code_agent", side_effect=lambda k: {"id": k, "model": "inherit"} if k in ("claude-x", "claude-y") else None).start()
        prov = SimpleNamespace(binary="claude-test", model="", list_models=lambda: self.MODELS)
        mock.patch.object(server, "_claude_code_provider", return_value=prov).start()

    def tearDown(self):
        mock.patch.stopall()
        server._AGENT_MODELS_CACHE.clear()

    def test_saved_per_agent_next_to_the_permissions(self):
        tmp = tempfile.mkdtemp(prefix="vo-run-")
        ap.set_mode(tmp, CC, "a", "full")
        self.assertEqual({"model": "big", "effort": "high"}, ap.set_run_settings(tmp, CC, "a", model="big", effort="high"))
        self.assertEqual({"model": "big", "effort": ""}, ap.set_run_settings(tmp, CC, "a", effort=""))
        self.assertEqual(("full", True), ap.current(tmp, CC, "a", {}))   # the mode is untouched
        self.assertEqual({"model": "", "effort": ""}, ap.run_settings(tmp, CC, "b"))
        with self.assertRaises(ValueError):
            ap.set_run_settings(tmp, CC, "a", model="bad model; rm -rf")
        self.assertTrue(ap.forget(tmp, CC, "a"))
        self.assertEqual({"model": "", "effort": ""}, ap.run_settings(tmp, CC, "a"))

    def test_only_the_owner_picks(self):
        body = {"kind": CC, "agent": "claude-x", "model": "small"}
        self.assertEqual(403, server._agent_run_options_set(body, _access(manage=False, token=True))["_status"])
        self.assertEqual(403, server._agent_run_options_set(body, _access(manage=True, token=True, protected=False))["_status"])
        out = server._agent_run_options_set(body, _access(session=True))
        self.assertEqual(("small", ""), (out["model"], out["effort"]))
        self.assertTrue(out["canChange"])
        self.assertEqual(["big", "small"], [m["id"] for m in out["models"]])

    def test_only_what_the_program_offers(self):
        self.assertEqual(400, server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "other"}, _access())["_status"])
        # "ultra" is the default model's level, not Small's
        server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "small"}, _access())
        self.assertEqual(400, server._agent_run_options_set({"kind": CC, "agent": "claude-x", "effort": "ultra"}, _access())["_status"])
        self.assertEqual("high", server._agent_run_options_set({"kind": CC, "agent": "claude-x", "effort": "high"}, _access())["effort"])

    def test_a_new_model_without_the_level_goes_back_to_its_own(self):
        server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "big", "effort": "ultra"}, _access())
        out = server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "small"}, _access())
        self.assertEqual(("small", ""), (out["model"], out["effort"]))

    def test_every_run_gets_it(self):
        server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "small", "effort": "high"}, _access())
        prov = SimpleNamespace(permission_mode="", model="config-model", effort="")
        server._apply_claude_code_permissions({"id": "claude-x"}, prov)      # the chat window, projects, other agents
        self.assertEqual(("small", "high"), (prov.model, prov.effort))
        other = SimpleNamespace(permission_mode="", model="config-model", effort="stale")
        server._apply_claude_code_permissions({"id": "claude-y"}, other)     # nothing picked: its own model, own level
        self.assertEqual(("config-model", ""), (other.model, other.effort))

    def test_claude_gets_model_and_effort_on_its_command_line(self):
        server._agent_run_options_set({"kind": CC, "agent": "claude-x", "model": "big", "effort": "high"}, _access())
        from providers import claude_code
        ws = tempfile.mkdtemp(prefix="vo-run-ws-")
        real = claude_code.ClaudeCodeProvider(binary="/bin/true", workspace_root=ws, main_workspace=ws)
        server._apply_claude_code_permissions({"id": "claude-x"}, real)
        seen = []

        class FakeRun:
            def __init__(self, cmd, **kw):
                seen.append(list(cmd))
                raise RuntimeError("stop here")
        with mock.patch.object(claude_code, "CliRun", FakeRun), \
                mock.patch.object(type(real), "is_available", return_value=True), \
                mock.patch.object(type(real), "supports_effort", return_value=True), \
                mock.patch.object(type(real), "_workspace_for_profile", return_value=ws):
            try:
                real.send_chat_message("main", "hello")
            except Exception:
                pass
        cmd = " ".join(seen[0])
        self.assertIn("--model big", cmd)
        self.assertIn("--effort high", cmd)


if __name__ == "__main__":
    unittest.main()
