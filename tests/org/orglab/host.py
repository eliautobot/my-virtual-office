#!/usr/bin/env python3
"""The organization layer alone, in a small private office: the real app/office_org package of a checkout, booted exactly
as the contract says server.py does it (office_org.start(**fns), office_org.routes), with invented agents.

For what needs many agents, a fast clock or thousands of calls (tests/org/live_stress.py) and for working on the suites
before the integrated build exists. It is not that build: server.py's own wiring is only tested in the lab.

``host.py serve`` holds the scripted model, stands in for the providers and controls the office process over the same
control socket as the lab (parts: office, and one per provider kind: openclaw, hermes). ``host.py office`` is that process.
Nothing here can reach a real agent: the injected agent_turn only knows the scripted model of its own parent.
"""

import argparse
import http.client
import json
import os
import re
import signal
import socketserver
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import model as scripted  # noqa: E402

TEAM = (("main", "Main", "openclaw", "main"), ("ops", "Ops", "openclaw", "ops"),
        ("hermes-astra", "Astra", "hermes", "astra"), ("hermes-vega", "Vega", "hermes", "vega"), ("hermes-nova", "Nova", "hermes", "nova"),
        ("claude-code-clara", "Clara", "claude-code", "clara"))


def roster(count):
    """The lab's six workers, then invented ones up to ``count``."""
    rows = [{"key": key, "name": name, "providerKind": kind, "providerAgentId": script, "role": "", "emoji": "🙂",
             "caps": {}, "available": True} for key, name, kind, script in TEAM]
    for number in range(len(rows) + 1, count + 1):
        kind = ("openclaw", "hermes")[number % 2]
        rows.append({"key": f"{kind}-w{number:03d}", "name": f"Worker {number}", "providerKind": kind,
                     "providerAgentId": f"w{number:03d}", "role": "", "emoji": "🙂", "caps": {}, "available": True})
    return rows


# ── the parent: model, providers, control ──
class Providers:
    """Which provider kinds are up. A turn in progress ends without an answer when its provider goes down."""

    def __init__(self):
        self.down, self.runs, self.lock = set(), {}, threading.Lock()

    def alive(self, kind):
        with self.lock:
            return kind not in self.down


PROVIDERS = Providers()


class ParentHandler(scripted.Handler):
    """The scripted model, plus POST /provider/turn: what a provider does with one note."""

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/provider/turn":
            return self._turn(self._body())
        if path == "/provider/interrupt":
            run = PROVIDERS.runs.get(self._body().get("runId"))
            if run is not None:
                run.set()
            return self._json({"ok": run is not None})
        return super().do_POST()

    def _turn(self, body):
        kind, run_id = body["kind"], "run_" + uuid.uuid4().hex[:12]
        if not PROVIDERS.alive(kind):
            return self._json({"taken": False, "error": f"{kind} is not running"}, 503)
        step, first = scripted.WORKERS.step_for(body["worker"], body["text"])
        answer = scripted.answer_text(step, body["text"])
        scripted.WORKERS.record(worker=body["worker"], note=True, first=first, text=body["text"], answer=answer, call=None,
                                result=None, tools=[], stream=False, told=1 if first else 2)
        stop = PROVIDERS.runs[run_id] = threading.Event()
        try:
            deadline = time.monotonic() + (600 if step.get("hang") else int(step.get("delay_ms") or 0) / 1000)
            while time.monotonic() < deadline and not stop.is_set():
                if not PROVIDERS.alive(kind):
                    self.close_connection = True
                    return None   # (the caller sees the connection end without an answer)
                stop.wait(0.05)
        finally:
            PROVIDERS.runs.pop(run_id, None)
        if stop.is_set() or step.get("status"):
            return self._json({"taken": True, "ok": False, "runId": run_id, "error": "stopped" if stop.is_set() else "the model failed"})
        return self._json({"taken": True, "ok": True, "reply": answer, "runId": run_id})


class OfficeProcess:
    def __init__(self, options):
        self.options, self.child = options, None

    def pid(self):
        return self.child.pid if self.child is not None and self.child.poll() is None else None

    def start(self):
        if self.pid() is not None:
            return
        o = self.options
        # (an empty home and an empty PATH: whatever the office's code looks for, it finds no agent program of this machine)
        env = {"PATH": os.path.join(o.root, "bin"), "LANG": "C.UTF-8", "HOME": os.path.join(o.root, "home"), "PYTHONDONTWRITEBYTECODE": "1",
               "VO_STATUS_DIR": os.path.join(o.root, "data"), "VO_CONFIG": os.path.join(o.root, "data", "vo-config.json"),
               "VO_OPENCLAW_PATH": os.path.join(o.root, "home", ".openclaw")}
        os.makedirs(env["HOME"], exist_ok=True)
        os.makedirs(env["PATH"], exist_ok=True)
        with open(os.path.join(o.root, "office.log"), "ab") as log:
            self.child = subprocess.Popen(
                [sys.executable, "-u", os.path.abspath(__file__), "office", "--root", o.root, "--tree", o.tree, "--port", str(o.port),
                 "--model-port", str(o.model_port), "--agents", str(o.agents), "--branches", str(o.branches), "--speed", str(o.speed), "--passcode", o.passcode],
                env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        deadline = time.monotonic() + 60
        while not self._answers():
            if self.child.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the office did not start; see {o.root}/office.log")
            time.sleep(0.1)

    def _answers(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.options.port, timeout=2)
        try:
            connection.request("GET", "/health")
            return connection.getresponse().status == 200
        except OSError:
            return False
        finally:
            connection.close()

    def end(self, number):
        if self.pid() is not None:
            self.child.send_signal(number)
            try:
                self.child.wait(20)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()


def order(office, wanted):
    do, part = wanted.get("do"), wanted.get("part")
    kinds = ("openclaw", "hermes")
    if do == "status":
        return {"ok": True, "parts": {"office": office.pid(), **{k: 1 if PROVIDERS.alive(k) else None for k in kinds}}}
    if part == "office" and do in ("start", "stop", "kill", "restart"):
        if do != "start":
            office.end(signal.SIGKILL if do == "kill" else signal.SIGTERM)
        if do in ("start", "restart"):
            office.start()
        return {"ok": True, "part": part, "pid": office.pid()}
    kind = str(part or "").split("-")[0]
    if kind in kinds and do in ("start", "stop", "kill", "restart"):
        with PROVIDERS.lock:
            (PROVIDERS.down.add if do in ("stop", "kill") else PROVIDERS.down.discard)(kind)
        return {"ok": True, "part": part, "pid": None}
    return {"ok": False, "error": f"unknown order {do} {part}"}


def serve(options):
    os.makedirs(os.path.join(options.root, "run"), exist_ok=True)
    threading.Thread(target=scripted.Server(("127.0.0.1", options.model_port), ParentHandler).serve_forever, daemon=True).start()
    office = OfficeProcess(options)
    turn = threading.Lock()

    class Control(socketserver.StreamRequestHandler):
        def handle(self):
            line = self.rfile.readline()
            with turn:
                try:
                    answer = order(office, json.loads(line))
                except (OSError, RuntimeError, ValueError) as exc:
                    answer = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
            self.wfile.write(json.dumps(answer).encode() + b"\n")

    path = os.path.join(options.root, "run", "control.sock")
    if os.path.exists(path):
        os.remove(path)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        office.start()
        with socketserver.ThreadingUnixStreamServer(path, Control) as control:
            control.daemon_threads = True
            control.serve_forever()
    finally:
        office.end(signal.SIGTERM)


# ── the office process ──
class RequestError(Exception):
    def __init__(self, status, error, message):
        super().__init__(message)
        self.status, self.error, self.message = status, error, message


class Layout:
    """office-config.json: who sits in which branch (the office's own file, as in the real office)."""

    def __init__(self, folder, rows, branches):
        self.path, self.lock, self.cache = os.path.join(folder, "office-config.json"), threading.Lock(), (None, {})
        if not os.path.exists(self.path):
            extra = rows[len(TEAM):]
            self.save({"branches": [{"id": f"B{n:02d}", "name": f"Branch {n}", "emoji": "🏢", "color": "#427bff"}
                                    for n in range(1, branches + 1)], "furniture": [],
                       "agents": [{"id": row["key"], "name": row["name"], "branch": f"B{n % branches + 1:02d}"}
                                  for n, row in enumerate(extra)] if branches else []})

    def save(self, config):
        with self.lock:
            with open(self.path + ".new", "w", encoding="utf-8") as handle:
                json.dump(config, handle)
            os.replace(self.path + ".new", self.path)

    def read(self):
        stamp = os.stat(self.path).st_mtime_ns
        with self.lock:
            if self.cache[0] != stamp:
                with open(self.path, encoding="utf-8") as handle:
                    self.cache = (stamp, json.load(handle))
            return self.cache[1]

    def branches(self):
        return [{name: row.get(name, "") for name in ("id", "name", "emoji", "color")} for row in self.read()["branches"]]

    def branch_of(self, agent):
        known = {row["id"] for row in self.read()["branches"]}
        return next((row["branch"] for row in self.read()["agents"] if row["id"] == agent and row.get("branch") in known), None)


class Folder(str):
    """data_dir: the contract injects a callable, Office life takes a plain text; this is both."""

    def __call__(self):
        return str(self)


def turn_function(rows, model_port):
    known = {row["key"]: row for row in rows}

    def agent_turn(agent_key, text, timeout=600, label="", on_event=None):
        row = known.get(agent_key)
        if row is None:
            return {"ok": False, "error": f"{agent_key} is not an agent of this office", "uncertain": False}
        connection = http.client.HTTPConnection("127.0.0.1", model_port, timeout=timeout or 600)
        try:
            connection.connect()
        except OSError as exc:
            return {"ok": False, "error": str(exc), "uncertain": False}
        try:
            connection.request("POST", "/provider/turn", json.dumps(
                {"kind": row["providerKind"], "worker": row["providerAgentId"], "text": text, "label": label}).encode())
            answer = json.loads(connection.getresponse().read())
        except (OSError, http.client.HTTPException, ValueError) as exc:
            return {"ok": False, "error": f"the connection ended: {exc}", "uncertain": True}
        finally:
            connection.close()
        return {"ok": bool(answer.get("ok")), "reply": answer.get("reply", ""), "tools": [], "sessionId": "ses_" + agent_key,
                "runId": answer.get("runId"), "error": answer.get("error"), "uncertain": False}

    def interrupt(run_id):
        connection = http.client.HTTPConnection("127.0.0.1", model_port, timeout=10)
        try:
            connection.request("POST", "/provider/interrupt", json.dumps({"runId": run_id}).encode())
            return bool(json.loads(connection.getresponse().read()).get("ok"))
        finally:
            connection.close()

    return agent_turn, interrupt


def office_process(options):
    app = os.path.join(options.tree, "app")
    sys.path.insert(0, app)
    import vo_access
    import office_org
    import office_org.routes as routes

    data = os.path.join(options.root, "data")
    os.makedirs(data, exist_ok=True)
    rows = roster(options.agents)
    layout, access = Layout(data, rows, options.branches), vo_access.AccessStore(data)
    if options.passcode and not access.protected:
        access.set_passcode(options.passcode)
    agent_turn, interrupt = turn_function(rows, options.model_port)
    life, begun = [], (time.time(), time.monotonic())

    def now():
        return begun[0] + (time.monotonic() - begun[1]) * options.speed

    def publish_life(event):
        life.append(dict(event))
        del life[:-5000]

    class Handler(BaseHTTPRequestHandler):
        """The parts of server.py's handler that a routes module uses, with the same gate and the same errors."""
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):
            pass

        def _vo_access(self):
            return vo_access.evaluate(access, str(self.client_address[0]), self.headers, set())

        def _send_json(self, payload, status=200, headers=None):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def _content_length(self):
            try:
                return int(str(self.headers.get("Content-Length") or "0").strip())
            except ValueError:
                raise RequestError(400, "bad_content_length", "Content-Length is not a number.")

        def _read_json_body(self, length=None, max_bytes=None):
            length = self._content_length() if length is None else int(length or 0)
            if length < 0:
                raise RequestError(400, "bad_content_length", "Content-Length is negative.")
            if length > (max_bytes or 1 << 20):
                raise RequestError(413, "body_too_large", f"Request body is larger than {max_bytes} bytes.")
            try:
                return json.loads(self.rfile.read(length)) if length else {}
            except (ValueError, UnicodeDecodeError, RecursionError):
                raise RequestError(400, "invalid_json", "Request body is not valid JSON.")

        def _route(self):
            url = urllib.parse.urlsplit(self.path)
            query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
            if url.path == "/health":
                return self._send_json({"ok": True})
            if not vo_access.host_allowed(self.headers.get("Host"), (), protected=access.protected):
                raise RequestError(403, "host_not_allowed", "This office does not answer to that host name.")
            if not vo_access.same_origin_request(self.headers, self.command):
                raise RequestError(403, "cross_site_blocked", "Changes to the office must come from the office page itself.")
            if url.path == "/api/access/login" and self.command == "POST":
                if not access.check_passcode(self._read_json_body().get("passcode")):
                    raise RequestError(401, "bad_passcode", "That is not the office passcode.")
                cookie = vo_access.session_cookie_header(access.create_session())
                return self._send_json({"ok": True}, headers={"Set-Cookie": cookie})
            who = self._vo_access()
            if url.path == "/api/access/status":
                return self._send_json(who.status())
            if url.path == "/api/access/logout":
                access.drop_session(who.session_token)
                return self._send_json({"ok": True})
            # (an agent's own key is checked by the organization's routes: the gate lets POST through to exactly these)
            agent_door = self.command == "POST" and (url.path == "/api/org/mcp" or re.fullmatch(r"/api/org/agent/[a-z_]+", url.path))
            if not who.authenticated and not agent_door:
                raise RequestError(401, "auth_required", "Enter the office passcode to continue.")
            if url.path == "/agents-list":
                return self._send_json({"agents": rows})
            if url.path == "/api/access/agent-token":
                return self._send_json({"ok": True, "token": access.agent_token()})
            if url.path == "/api/office-life/journal":
                return self._send_json({"ok": True, "rows": life})
            if url.path == "/api/office-config":
                if self.command == "POST":
                    layout.save(self._read_json_body())
                return self._send_json(layout.read())
            if routes.handles(url.path) and routes.dispatch(self, self.command, url.path, query):
                return None
            raise RequestError(404, "not_found", "Not found.")

        def _answer(self):
            try:
                self._route()
            except RequestError as exc:
                self.close_connection = True   # (the body may be unread)
                self._send_json({"ok": False, "error": exc.error, "message": exc.message}, exc.status)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True
            except Exception as exc:
                traceback.print_exc()
                self.close_connection = True
                self._send_json({"ok": False, "error": "internal_error", "message": f"{type(exc).__name__}: {exc}"}, 500)

        do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = do_PATCH = _answer

    class Server(ThreadingHTTPServer):
        daemon_threads = True
        request_queue_size = 128

        def handle_error(self, request, client_address):
            if not isinstance(sys.exception(), ConnectionError):   # (a caller that hung up is no error of the office)
                super().handle_error(request, client_address)

    office_org.start(data_dir=Folder(data), roster_rows=lambda: [dict(row) for row in rows], branches=layout.branches,
                     branch_of=layout.branch_of, agent_turn=agent_turn, interrupt=interrupt,
                     presence=lambda: {row["key"]: {"state": "idle"} for row in rows}, publish_life=publish_life,
                     office_name=lambda: "QA office", now=now)
    server = Server(("127.0.0.1", options.port), Handler)

    def leave(*_):
        stopper = getattr(office_org, "shutdown", None)
        if callable(stopper):
            stopper()
        os._exit(0)

    signal.signal(signal.SIGTERM, leave)
    server.serve_forever()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("serve", "office"))
    parser.add_argument("--root", required=True)
    parser.add_argument("--tree", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--model-port", type=int, required=True)
    parser.add_argument("--agents", type=int, default=4)
    parser.add_argument("--branches", type=int, default=0)
    parser.add_argument("--speed", type=float, default=1.0, help="office time runs this many times faster")
    parser.add_argument("--passcode", default="")
    options = parser.parse_args()
    (serve if options.mode == "serve" else office_process)(options)


if __name__ == "__main__":
    main()
