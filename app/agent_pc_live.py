"""What agents are working on right now, for the Agent PC's live view (docs/AGENT-PC-ARCHITECTURE.md).

Every provider's steps say which files they work on (the provider layer's bus, field "files"; the office's own providers
through agent_pc_steps). Each is looked up where the agent works, so only real files are shown, put into the agent's work
(agent_pc.record_activity) and kept here for the pages: which agents are at work, on which files, the newest first. No chat
has to be open for it. Nothing here is stored: after a restart it fills again with the next step.
"""

from __future__ import annotations

import collections
import json
import queue
import threading
import time

import agent_pc_steps as steps

KEEP_SEC = 90            # how long an agent's files stay in the live view after its last run ended (its bubble goes sooner: BUBBLE_QUIET_MS)
STALE_SEC = 15 * 60      # a run nobody hears of any more is over
FILES_MAX = 8            # files shown per agent
AGENTS_MAX = 60
QUEUE_MAX = 800
AGAIN_SEC = 1.5          # the same file, touched the same way again within this time, is one touch
TOUCHED_SEC = 6          # how often a chat's own list of files is asked for while it runs


class LiveFiles:
    """resolve: bus event -> office agent id or ''; record: (agent id, activity) -> what record_activity answers, or None;
    touched: (agent id, session) -> the files the provider says a chat worked on, or None where it does not say."""

    def __init__(self, *, resolve, record, touched=lambda agent_id, session: None, workers=2, now=time.time):
        self.resolve, self.record, self.touched, self.now = resolve, record, touched, now
        self.lock = threading.Lock()
        self.serial = 0
        self.agents = {}                                   # agent id -> {"runs": {run: last heard}, "files": OrderedDict, "at", "ended"}
        self.runs = collections.OrderedDict()              # run id -> {"agent", "session", "named", "steps": {tool id: files}, "asked", "known"}
        self.recent = collections.OrderedDict()            # (agent, path, op) -> when it was last taken
        self.jobs = queue.Queue(QUEUE_MAX)
        self.dropped = 0
        self.workers = [threading.Thread(target=self._work, name=f"agent-pc-live-{i}", daemon=True) for i in range(workers)]
        for worker in self.workers:
            worker.start()

    # ── what is heard ──
    def on_event(self, event):
        """One event of the provider layer's bus."""
        kind = event.get("type") if isinstance(event, dict) else None
        if kind not in ("run.start", "tool.start", "tool.update", "tool.end", "run.end", "run.delta", "run.status") or event.get("kind") == "office":
            return
        run_id = str(event.get("runId") or "")
        if not run_id:
            return
        run = self.runs.get(run_id)
        if run is not None and run.get("over"):
            if kind != "run.start":   # (a word that comes after the end does not put the agent back to work; a file still counts)
                if kind == "tool.end":
                    self._step(run_id, run, kind, event)
                return
            run = None
        if kind in ("run.delta", "run.status") and run is not None:
            self._heard(run["agent"], run_id)
            return
        if run is None:
            agent = self.resolve(event)
            if not agent:
                return
            run = self._run(agent, run_id, str(event.get("sessionKey") or ""), outside=bool(event.get("outside")))
        self._heard(run["agent"], run_id)
        if kind.startswith("tool."):
            self._step(run_id, run, kind, event)
        elif kind == "run.end":
            for item in event.get("files") or []:
                self._put(run["agent"], item, run_id, run, "answer", done=True)
            self._end(run_id, run)

    def step(self, agent_id, *, name, arguments=None, phase="", run_id="", session_id="", ok=True):
        """One step of an agent the office server runs without the layer (gateway_presence's observer)."""
        own = not run_id   # (no run of its own named: the chat stands for it, and it can work again)
        run_id = str(run_id or f"{agent_id}:{session_id}")
        run = self.runs.get(run_id)
        if run is None or (own and run.get("over")):
            run = self._run(str(agent_id), run_id, str(session_id or ""))
        if not run.get("over"):
            self._heard(run["agent"], run_id)
        done = str(phase or "").lower() in ("result", "done", "complete", "completed", "end")
        for item in steps.step_files(name, arguments) if ok else []:
            self._put(run["agent"], item, run_id, run, name, done=done)

    def finished(self, run_id):
        run = self.runs.get(str(run_id or ""))
        if run is not None:
            self._end(str(run_id), run)

    def _run(self, agent, run_id, session, outside=False):
        with self.lock:
            run = self.runs[run_id] = {"agent": agent, "session": session, "steps": {}, "named": False, "outside": outside, "asked": 0.0, "known": None, "at": self.now()}
            while len(self.runs) > 400:
                self.runs.popitem(last=False)
        if outside:
            self._ask_touched(run_id, run, first=True)
        return run

    def _heard(self, agent, run_id):
        with self.lock:
            row = self.agents.setdefault(agent, {"runs": {}, "files": collections.OrderedDict(), "at": 0.0, "ended": 0.0})
            if run_id not in row["runs"]:
                self.serial += 1
            row["runs"][run_id] = self.now()

    def _step(self, run_id, run, kind, event):
        tool, files = str(event.get("toolId") or ""), event.get("files") or None
        name = str(event.get("name") or run["steps"].get(tool, ("", None))[0])
        if kind != "tool.end":
            was = run["steps"].get(tool, ("", None))
            run["steps"][tool] = (name, files or was[1])
            if len(run["steps"]) > 200:
                run["steps"].pop(next(iter(run["steps"])))
            for item in files or []:
                self._put(run["agent"], item, run_id, run, name, done=False)
            self._address(run, run_id, name, event.get("raw"))
        else:
            _name, begun = run["steps"].pop(tool, ("", None))
            for item in files or begun or []:
                # (a step that failed made nothing, but what it read it did read)
                if event.get("ok") is not False or item.get("op") == "read":
                    self._put(run["agent"], item, run_id, run, name, done=True)
        if files:
            run["named"] = True
        elif kind == "tool.end" and not run["named"]:
            self._ask_touched(run_id, run)

    def _address(self, run, run_id, name, raw):
        """A web page a step opens belongs to the agent's sources."""
        if not raw:
            return
        try:
            url = "" if steps.is_browser(name) else steps.step_url(name, json.loads(raw))
        except ValueError:
            return
        if url:
            self._job(("record", run["agent"], {"kind": "url", "url": url, "operation": "source", "toolName": name, "source": "live", "runId": run_id, "sessionId": run["session"]}))

    def _put(self, agent, item, run_id, run, name, *, done):
        path, op = str(item.get("path") or ""), str(item.get("op") or "read")
        if not path:
            return
        now, key = self.now(), (agent, item.get("cwd") or "", path, op, done)
        with self.lock:
            if now - self.recent.get(key, 0) < AGAIN_SEC:
                return
            self.recent[key] = now
            self.recent.move_to_end(key)
            while len(self.recent) > 2000:
                self.recent.popitem(last=False)
        self._job(("file", agent, {"kind": "file", "path": path, "cwd": item.get("cwd") or "", "op": op, "guess": bool(item.get("guess")), "done": done,
                                   "operation": "source" if op == "read" else "output", "toolName": name, "source": "live", "runId": run_id,
                                   "sessionId": run["session"], "verify": True}))

    def _ask_touched(self, run_id, run, first=False):
        """A run of another channel is followed without its steps' arguments: its provider is asked which files it touched."""
        now = self.now()
        if not first and now - run["asked"] < TOUCHED_SEC:
            return
        run["asked"] = now
        self._job(("touched", run["agent"], {"runId": run_id, "first": first}))

    def _end(self, run_id, run):
        run["over"] = True
        if not run["named"] and run["steps"] is not None and run["outside"]:
            run["asked"] = 0.0
            self._ask_touched(run_id, run)
        with self.lock:
            row = self.agents.get(run["agent"])
            if row and row["runs"].pop(run_id, None) is not None:
                row["ended"] = self.now()
                self.serial += 1

    def _job(self, job):
        try:
            self.jobs.put_nowait(job)
        except queue.Full:
            self.dropped += 1

    # ── what is done about it ──
    def _work(self):
        while True:
            job = self.jobs.get()
            try:
                self._do(job)
            except Exception as exc:   # (one file never stops the rest)
                print(f"[AGENT PC] live view: {type(exc).__name__}: {exc}")
            finally:
                self.jobs.task_done()

    def _do(self, job):
        kind, agent, data = job
        if kind == "touched":
            self._take_touched(agent, data)
            return
        done = self.record(agent, data)
        if kind == "file" and isinstance(done, dict):
            self._show(agent, data, done)

    def _take_touched(self, agent, data):
        run = self.runs.get(data["runId"])
        if run is None:
            return
        files = self.touched(agent, run["session"])
        if files is None:
            return
        before = run["known"]
        run["known"] = {(item["path"], item["op"]): item.get("modified") or 0 for item in files}
        for item in files:
            changed = (item.get("modified") or 0) / 1000 >= run["at"] - 2
            new = before is not None and (item["path"], item["op"]) not in before
            if (changed and item["op"] == "write") or new:
                self._put(agent, item, data["runId"], run, "", done=True)

    def _show(self, agent, data, done):
        """A file that was found is in the live view; one that was deleted leaves it."""
        root, path = done.get("rootId") or "", done.get("path") or ""
        if not root or not path:
            return
        key = root + "\n" + path
        with self.lock:
            row = self.agents.setdefault(agent, {"runs": {}, "files": collections.OrderedDict(), "at": 0.0, "ended": self.now()})
            if not done.get("exists") and not done.get("missing"):
                return   # (it could not be asked for just now: what is shown stays)
            was = row["files"].pop(key, None)
            self.serial += 1
            row["at"] = self.now()
            if not done.get("exists"):
                return
            row["files"][key] = {"rootId": root, "path": path, "title": done.get("title") or path, "op": "read" if data["op"] == "read" and (was or {}).get("op") != "write" else "write",
                                 "at": int(self.now() * 1000), "touch": self.serial, "runId": data["runId"], "sessionKey": data["sessionId"], "activityId": done.get("activityId") or ""}
            while len(row["files"]) > FILES_MAX:
                row["files"].popitem(last=False)

    # ── what the pages see ──
    def snapshot(self):
        """{"serial", "agents": [{"agentId", "working", "quietMs", "files": [newest first]}]}: agents at work, and those just done
        (quietMs: how long ago)."""
        now, out = self.now(), []
        with self.lock:
            for agent, row in list(self.agents.items()):
                for run_id, heard in list(row["runs"].items()):
                    if now - heard > STALE_SEC:
                        del row["runs"][run_id]
                        row["ended"] = now
                working = bool(row["runs"])
                if not working and now - max(row["ended"], row["at"]) > KEEP_SEC:
                    del self.agents[agent]
                    self.serial += 1
                    continue
                if row["files"] or working:
                    out.append({"agentId": agent, "working": working, "quietMs": 0 if working else int((now - max(row["ended"], row["at"])) * 1000), "files": [dict(item) for item in reversed(row["files"].values())]})
            out.sort(key=lambda row: -max([item["at"] for item in row["files"]] or [0]))
            return {"serial": self.serial, "agents": out[:AGENTS_MAX]}

    def wait_idle(self, timeout=10.0):
        """Until everything heard so far is dealt with (tests)."""
        end = time.time() + timeout
        while self.jobs.unfinished_tasks and time.time() < end:
            time.sleep(0.01)
        return not self.jobs.unfinished_tasks
