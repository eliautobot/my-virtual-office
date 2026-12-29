"""The files agents work on, in the Agent PC: opened, saved and followed on the agent's own computer (app/agent_pc.py,
agent_pc_files.py, agent_pc_live.py), with a provider that is a folder of this test. The providers' own side is tested in
tests/test_pl_pc_files.mjs and, against the real programs, tests/test_pl_pc_files_lab.mjs and tests/org/live_files.mjs."""
import hashlib
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))

import agent_pc_paths as paths  # noqa: E402
from agent_pc import AgentPCError, AgentPCStore  # noqa: E402
from agent_pc_files import AgentFiles, FilesError  # noqa: E402
from agent_pc_live import LiveFiles  # noqa: E402

FAR = "/srv/far/away"          # the agent's computer: paths that do not exist here


class Provider:
    """An agent's computer: FAR/... are files of a folder of this test, as its provider would hand them over."""

    def __init__(self, folder, copies):
        self.folder, self.copies, self.calls, self.save, self.down = Path(folder), Path(copies), [], True, None

    def can(self, agent_id):
        return {"open": True, "save": self.save, "list": True, "touched": False, "label": "Lab"} if agent_id == "far" else None

    def runs_here(self, agent_id):
        return agent_id == "here"

    def at(self, path):
        if paths.protected_path(path):
            raise FilesError("protected", "closed")
        if not path.startswith(FAR):
            raise FilesError("outside", "The Lab shows only its own folder.")
        return self.folder / path[len(FAR):].lstrip("/")

    def call(self, agent_id, op, path="", *, session="", timeout=None, **params):
        self.calls.append((op, path, session))
        if self.down:
            raise FilesError(self.down, "The Lab does not answer.")
        path = paths.join(params.get("cwd") or FAR, path) if path else FAR
        real = self.at(path)
        if op == "list":
            return {"path": path, "root": FAR, "entries": [{"name": x.name, "path": f"{path}/{x.name}", "dir": x.is_dir(), "size": x.stat().st_size, "modified": 1000} for x in real.iterdir()]}
        if not real.is_file():
            raise FilesError("not_found", "This file is no longer there.")
        if op == "save":
            if hashlib.sha256(real.read_bytes()).hexdigest() != params["version"]:
                raise FilesError("conflict", "changed")
            real.write_text(params["content"], encoding="utf-8")
        data = real.read_bytes()
        answer = {"path": path, "name": real.name, "size": len(data), "modified": int(real.stat().st_mtime * 1000)}
        if op == "stat":
            return answer
        copy = self.copies / hashlib.sha256(data + path.encode()).hexdigest()
        copy.write_bytes(data)
        return {**answer, "file": str(copy), "version": hashlib.sha256(data).hexdigest(), "writable": self.save, "provider": "Lab"}


class Work(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-pc-work-")
        root = Path(self.temp.name)
        self.far, self.home, copies = root / "far", root / "home", root / "copies"
        for folder in (self.far, self.home, copies):
            folder.mkdir()
        (self.far / "report.md").write_text("# Far\n", encoding="utf-8")
        (self.far / "sheet.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        (self.far / ".github").mkdir()
        (self.far / ".github" / "ci.yml").write_text("on: push\n", encoding="utf-8")
        (self.home / "notes.md").write_text("one\ntwo\n", encoding="utf-8")
        self.provider = Provider(self.far, copies)
        self.store = AgentPCStore(root / "data", files=self.provider)
        self.store.ensure_profile({"id": "far", "statusKey": "far", "name": "Far", "providerKind": "lab"})
        self.store.ensure_profile({"id": "near", "statusKey": "near", "name": "Near", "providerKind": "lab", "workspace": str(self.home)})

    def tearDown(self):
        self.temp.cleanup()

    def touch(self, agent, path, **more):
        return self.store.record_activity(agent, {"kind": "file", "path": path, "op": "read", "operation": "source", "verify": True, **more}, home_path=str(self.home) if agent == "near" else "")

    def refused(self, code, call, *args, **kwargs):
        with self.assertRaises(AgentPCError) as raised:
            call(*args, **kwargs)
        self.assertEqual(code, raised.exception.code)
        return raised.exception

    def test_a_file_anywhere_on_the_agents_computer_opens_once_the_agent_worked_on_it(self):
        self.refused("not_in_work", self.store.resolve_file, "far", "computer", "/srv/other/x.md")
        done = self.touch("far", f"{FAR}/report.md", sessionId="chat-7")
        self.assertEqual(("home", "report.md", True), (done["rootId"], done["path"], done["exists"]) if self.store._homes.get("far") else ("home", "report.md", True))
        full, told = self.store.resolve_file("far", done["rootId"], done["path"])
        self.assertEqual("# Far\n", Path(full).read_text(encoding="utf-8"))
        self.assertEqual(("markdown", "native", True, "Lab"), (told["kind"], told["view"], told["editable"], told["provider"]))
        self.assertIn(("open", f"{FAR}/report.md", "chat-7"), self.provider.calls)

    def test_a_folder_the_office_does_not_see_is_listed_by_its_provider(self):
        summary = self.store.summary("far")
        self.assertEqual(("home", "provider", True), tuple(summary["roots"][0][key] for key in ("id", "transport", "online")))
        self.assertTrue(summary["capabilities"]["computer"])
        self.assertEqual(["report.md", "sheet.csv"], [row["name"] for row in self.store.list_tree("far", "home")["entries"]])
        self.assertEqual("page", self.store.resolve_file("far", "home", "sheet.csv")[1]["view"])
        self.refused("sensitive_path", self.store.resolve_file, "far", "home", ".github/ci.yml")
        self.touch("far", f"{FAR}/.github/ci.yml")
        self.assertEqual("yaml", self.store.resolve_file("far", "home", ".github/ci.yml")[1]["language"])
        self.refused("invalid_path", self.store.list_tree, "far", "computer")
        self.refused("invalid_path", self.store.resolve_file, "far", "home", "../x")

    def test_only_real_files_are_the_agents_work(self):
        self.assertFalse(self.touch("far", "nowhere.txt", guess=True, cwd=FAR)["exists"])
        self.assertFalse(self.touch("far", "for all of it: read the file", guess=True)["exists"])
        self.assertFalse(self.touch("near", "missing.md")["exists"])
        self.refused("sensitive_path", self.touch, "far", f"{FAR}/.env")
        self.assertEqual([], self.store.list_activity("far") + self.store.list_activity("near"))
        self.provider.down = "timeout"
        self.assertEqual("", self.touch("far", "guess.txt", guess=True, cwd=FAR)["activityId"])
        kept = self.touch("far", f"{FAR}/report.md")
        self.provider.down = None
        row = self.store.list_activity("far")[0]
        self.assertEqual((kept["activityId"], "", True), (row["id"], row["rootId"], row["openable"]))
        self.assertEqual("report.md", paths.basename(self.store.find_activity("far", kept["activityId"])[1]))
        self.assertNotEqual("", self.store.list_activity("far")[0]["rootId"])

    def test_saving_goes_over_the_version_that_was_opened_only(self):
        for agent, path, real, home in (("far", f"{FAR}/report.md", self.far / "report.md", ""), ("near", "notes.md", self.home / "notes.md", str(self.home))):
            done = self.touch(agent, path)
            place = {"rootId": done["rootId"], "path": done["path"]}
            told = self.store.resolve_file(agent, **{"root_id": place["rootId"], "relative": place["path"]}, home_path=home)[1]
            saved = self.store.save_text(agent, {**place, "content": "mine\n", "revision": told["revision"]}, home_path=home)["preview"]
            self.assertEqual("mine\n", real.read_text(encoding="utf-8"))
            self.assertNotEqual(told["version"], saved["version"])
            real.write_text("the agent's\n", encoding="utf-8")
            self.refused("conflict", self.store.save_text, agent, {**place, "content": "mine again\n", "revision": saved["revision"]}, home_path=home)
            self.assertEqual("the agent's\n", real.read_text(encoding="utf-8"))
            self.refused("invalid_payload", self.store.save_text, agent, {**place, "content": "x"}, home_path=home)
        self.provider.save = False
        told = self.store.resolve_file("far", "home", "report.md", fresh=True)[1]
        self.assertFalse(told["editable"])
        self.refused("read_only", self.store.save_text, "far", {"rootId": "home", "path": "report.md", "content": "x", "revision": told["revision"]})

    def test_a_saved_text_keeps_its_line_ends_mark_mode_and_links(self):
        real = self.home / "win.txt"
        real.write_bytes(b"\xef\xbb\xbfa\r\nb\r\n")
        os.chmod(real, 0o600)
        (self.home / "link.txt").symlink_to(real)
        told = self.store.resolve_file("near", "home", "link.txt", home_path=str(self.home))[1]
        self.store.save_text("near", {"rootId": "home", "path": "link.txt", "content": "a\nc\n", "revision": told["revision"]}, home_path=str(self.home))
        self.assertEqual(b"\xef\xbb\xbfa\r\nc\r\n", real.read_bytes())
        self.assertEqual(0o600, real.stat().st_mode & 0o777)
        self.assertTrue((self.home / "link.txt").is_symlink())
        self.assertEqual([], [x.name for x in self.home.iterdir() if x.name.endswith(".tmp")])

    def test_rules_of_the_provider_and_kinds_that_are_no_text_are_not_edited(self):
        self.store.may_edit = lambda agent, path: "Its provider keeps this file." if path == "notes.md" else ""
        told = self.store.resolve_file("near", "home", "notes.md", home_path=str(self.home))[1]
        self.assertEqual((False, "Its provider keeps this file."), (told["editable"], told["why"]))
        (self.home / "x.bin").write_bytes(b"\x00\x01")
        self.assertEqual(("file", "none", False), tuple(self.store.resolve_file("near", "home", "x.bin", home_path=str(self.home))[1][key] for key in ("kind", "view", "editable")))
        (self.home / "long.log").write_bytes(b"line\n" * 600000)
        told = self.store.resolve_file("near", "home", "long.log", home_path=str(self.home))[1]
        self.assertEqual((True, False), (told["cut"], told["editable"]))
        (self.home / "key.txt").write_text("-----BEGIN RSA PRIVATE KEY-----\nx")
        self.refused("sensitive_path", self.store.resolve_file, "near", "home", "key.txt", home_path=str(self.home))

    def test_an_agent_whose_program_runs_here(self):
        private = Path(self.temp.name) / "private"
        private.mkdir()
        (private / "office.txt").write_text("x")
        files = AgentFiles(layer=lambda: None, layer_id=lambda agent: None, private=(str(private),), runs_here=lambda agent: True)
        outside = Path(self.temp.name) / "elsewhere.txt"
        outside.write_text("seen")
        self.assertEqual(str(outside), files.call("a", "open", str(outside))["file"])
        for path, code in ((private / "office.txt", "protected"), (private.parent / ".env", "protected"), (private.parent / "none.txt", "not_found"), (private.parent, "is_folder")):
            with self.assertRaises(FilesError) as raised:
                files.call("a", "open", str(path))
            self.assertEqual(code, raised.exception.code, path)
        (private.parent / "link.txt").symlink_to(private / "office.txt")
        with self.assertRaises(FilesError):
            files.call("a", "open", str(private.parent / "link.txt"))
        self.assertIsNone(files.can("a"))

    def test_rows_of_earlier_versions_are_cleaned_and_kept_openable(self):
        old = Path(self.temp.name) / "old"
        store = AgentPCStore(old)
        store.ensure_profile({"id": "near", "statusKey": "near", "name": "Near", "providerKind": "lab", "workspace": str(self.home)})
        for path in ("notes.md", "deleted.md", "the file to report.md, then \\n go on.md", "print(x => y).js"):
            store.record_activity("near", {"kind": "file", "path": path, "toolName": "exec"}, home_path=str(self.home))
        with sqlite3.connect(store.db_path) as db:   # (as 0.23.6 made it)
            db.execute("ALTER TABLE activity DROP COLUMN state")
            db.execute("ALTER TABLE activity DROP COLUMN workdir")
        store = AgentPCStore(old)
        rows = {row["title"]: row["state"] for row in store.summary("near", home_path=str(self.home))["recent"]}
        self.assertEqual({"notes.md": "", "deleted.md": "gone"}, rows)

    def test_an_agent_whose_provider_shares_no_files_keeps_a_history(self):
        self.store.ensure_profile({"id": "mute", "statusKey": "mute", "name": "Mute", "providerKind": "lab"})
        self.assertFalse(self.touch("mute", "/data/x.md", guess=True)["activityId"])
        self.assertFalse(self.touch("mute", "x.md")["activityId"])
        self.assertTrue(self.touch("mute", "/data/x.md")["activityId"])
        self.assertEqual([("x.md", False)], [(row["title"], row["openable"]) for row in self.store.list_activity("mute")])
        self.assertFalse(self.store.summary("mute")["capabilities"]["computer"])

    # ── the live view ──
    def live(self, **more):
        self.clock = 1000.0
        return LiveFiles(resolve=lambda event: "far" if event.get("connectionId") == "1" else "", now=lambda: self.clock, workers=1,
                         record=lambda agent, payload: self.quiet(agent, payload), **more)

    def quiet(self, agent, payload):
        try:
            return self.store.record_activity(agent, payload)
        except AgentPCError:
            return None

    def test_live_view_follows_the_steps_of_every_run(self):
        live = self.live()
        hear = lambda kind, **more: live.on_event({"type": kind, "kind": "lab", "connectionId": "1", "runId": "r1", "sessionKey": "chat-1", **more})  # noqa: E731
        hear("run.start")
        self.assertEqual([("far", True, 0)], [(row["agentId"], row["working"], len(row["files"])) for row in live.snapshot()["agents"]])
        hear("tool.start", toolId="t1", name="Read", files=[{"path": f"{FAR}/report.md", "op": "read"}])
        hear("tool.start", toolId="t2", name="Write", files=[{"path": "new.txt", "op": "write", "cwd": FAR}])      # (not written yet)
        self.assertTrue(live.wait_idle())
        self.assertEqual([("report.md", "read")], [(file["title"], file["op"]) for file in live.snapshot()["agents"][0]["files"]])
        (self.far / "new.txt").write_text("made")
        serial = live.snapshot()["serial"]
        hear("tool.end", toolId="t2", name="Write", ok=True)
        self.assertTrue(live.wait_idle())
        now = live.snapshot()
        self.assertGreater(now["serial"], serial)
        self.assertEqual([("new.txt", "write"), ("report.md", "read")], [(file["title"], file["op"]) for file in now["agents"][0]["files"]])
        self.assertEqual("chat-1", now["agents"][0]["files"][0]["sessionKey"])
        self.assertEqual({"new.txt": "output", "report.md": "source"}, {row["title"]: row["operation"] for row in self.store.list_activity("far")})
        self.clock += 5
        hear("tool.start", toolId="t3", name="Edit", files=[{"path": f"{FAR}/none.txt", "op": "write"}])
        hear("tool.end", toolId="t3", name="Edit", ok=False)
        (self.far / "new.txt").unlink()
        hear("tool.start", toolId="t4", name="Delete", files=[{"path": f"{FAR}/new.txt", "op": "delete"}])
        hear("tool.end", toolId="t4", name="Delete", ok=True)
        self.assertTrue(live.wait_idle())
        self.assertEqual(["report.md"], [file["title"] for file in live.snapshot()["agents"][0]["files"]])
        self.assertEqual({"new.txt": "gone", "report.md": ""}, {row["title"]: row["state"] for row in self.store.list_activity("far")})
        hear("run.end", status="ok")
        self.assertFalse(live.snapshot()["agents"][0]["working"])
        for late in ("run.status", "run.delta", "tool.update", "tool.end", "run.end"):
            hear(late, toolId="t9")
        live.step("far", name="read_file", arguments={}, phase="done", run_id="r1")
        self.assertFalse(live.snapshot()["agents"][0]["working"], "a word that comes after the end puts nobody back to work")
        hear("run.start")
        self.assertTrue(live.snapshot()["agents"][0]["working"])
        hear("run.end", status="ok")
        self.clock += 200
        self.assertEqual([], live.snapshot()["agents"])

    def test_live_view_asks_the_provider_where_steps_do_not_say_their_files(self):
        listed = [[{"path": f"{FAR}/report.md", "op": "read", "modified": 0}]]
        live = self.live(touched=lambda agent, session: listed[-1])
        hear = lambda kind, **more: live.on_event({"type": kind, "kind": "lab", "connectionId": "1", "runId": "r9", "sessionKey": "other", **more})  # noqa: E731
        hear("run.start", outside=True)
        self.assertTrue(live.wait_idle())
        self.assertEqual([], live.snapshot()["agents"][0]["files"], "what the chat had touched before is not work of now")
        listed.append(listed[-1] + [{"path": f"{FAR}/sheet.csv", "op": "write", "modified": 1002000}])
        self.clock += 10
        hear("tool.start", toolId="a", name="edit")
        hear("tool.end", toolId="a", name="edit", ok=True)
        self.assertTrue(live.wait_idle())
        self.assertEqual(["sheet.csv"], [file["title"] for file in live.snapshot()["agents"][0]["files"]])

    def test_live_view_is_bounded_and_hears_only_the_offices_agents(self):
        live = self.live()
        live.on_event({"type": "run.start", "connectionId": "2", "runId": "x"})
        live.on_event({"type": "run.start", "kind": "office", "connectionId": "1", "runId": "y"})
        live.on_event("nonsense")
        self.assertEqual([], live.snapshot()["agents"])
        for index in range(30):
            (self.far / f"f{index}.txt").write_text(str(index))
            live.step("far", name="write_file", arguments={"path": f"{FAR}/f{index}.txt"}, phase="done", run_id="z", session_id="s")
        self.assertTrue(live.wait_idle(20))
        files = live.snapshot()["agents"][0]["files"]
        self.assertEqual([f"f{index}.txt" for index in range(29, 21, -1)], [file["title"] for file in files])
        self.clock += 16 * 60
        self.assertFalse((live.snapshot()["agents"] or [{"working": False}])[0]["working"])


if __name__ == "__main__":
    unittest.main()
