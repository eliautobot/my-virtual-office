#!/usr/bin/env python3
"""Inside the box (sandbox.py): proves that nothing real can be reached, then starts and controls the lab's parts.

Parts: ``model`` (model.py), ``openclaw`` (tests/tools/lab-openclaw.sh: a real gateway), one ``hermes-<name>`` per worker (a real
``hermes serve`` backend, which the office reaches through its provider layer, or tests/tools/lab-hermes-api.sh: a real Hermes API
server, the other way an office connects a Hermes) and ``office`` (tests/tools/pl-office.sh). Nothing starts unless
every check of probe.py holds. Commands come as one JSON line each over <root>/run/control.sock and are answered with one:
{"do": "status"} | {"do": "start"|"stop"|"kill"|"restart"|"freeze"|"thaw", "part": name} | {"do": "probe"}
kill is SIGKILL to the part's whole process group (a crash), stop is the part's own orderly stop.
"""

import asyncio
import concurrent.futures
import json
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import probe  # noqa: E402
import sandbox  # noqa: E402

TOOLS = os.path.join(sandbox.BOX_TREE, "tests", "tools")
OFFICE = os.path.join(sandbox.BOX_OFFICE, "tests", "tools", "pl-office.sh")   # (the office's own tree starts it)
HERE = os.path.dirname(os.path.abspath(__file__))


def say(text):
    print(f"{time.strftime('%H:%M:%S')} {text}", flush=True)


class PartError(Exception):
    pass


def run(command, env=None, timeout=180):
    """Run one of the lab scripts; its output is the error when it fails."""
    done = subprocess.run(command, env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, timeout=timeout, text=True, errors="replace")
    say(f"{' '.join(os.path.basename(c) for c in command)} -> {done.returncode}: {done.stdout.strip()[-400:]}")
    if done.returncode:
        raise PartError(done.stdout.strip()[-1500:] or f"{command[0]} failed")
    return done.stdout


def answers(url, timeout=2.0):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as reply:
            return reply.status == 200
    except urllib.error.HTTPError:
        return True
    except OSError:
        return False


class Part:
    """One controllable part of the lab. ``pidfile`` holds the leader of its own process group."""

    def __init__(self, name, pidfile, start, stop):
        self.name, self.pidfile, self._start, self._stop = name, pidfile, start, stop

    def pid(self):
        try:
            with open(self.pidfile, encoding="ascii") as handle:
                pid = int(handle.read().strip() or 0)
            os.kill(pid, 0)
        except (FileNotFoundError, ProcessLookupError, ValueError):
            return None
        with open(f"/proc/{pid}/stat", encoding="utf-8", errors="replace") as handle:
            return None if handle.read().rsplit(")", 1)[1].split()[0] == "Z" else pid

    def start(self):
        if self.pid() is None:
            self._start()

    def stop(self):
        self.signal(signal.SIGCONT)
        self._stop()

    def signal(self, number):
        pid = self.pid()
        if pid is not None:
            os.killpg(pid, number)
        return pid

    def kill(self):
        pid = self.signal(signal.SIGKILL)
        deadline = time.monotonic() + 20
        # (gone, not only a zombie: the first process of a big one waits there until its last thread has ended)
        while pid is not None and os.path.exists(f"/proc/{pid}"):
            if time.monotonic() > deadline:
                raise PartError(f"{self.name} did not die")
            time.sleep(0.05)


class Lab:
    def __init__(self, config):
        self.config, self.root, self.ports = config, config["root"], config["ports"]
        self.parts = {}
        model = os.path.join(self.root, "model")
        os.makedirs(model, exist_ok=True)
        self._add("model", os.path.join(model, "pid"), self._start_model, lambda: self.parts["model"].kill())
        if config.get("openclaw"):
            self._add("openclaw", os.path.join(self.root, "oc", "gateway.pid"), self._start_openclaw,
                      lambda: run([os.path.join(TOOLS, "lab-openclaw.sh"), "stop"], self._openclaw_env()))
        for worker in config.get("hermes") or []:
            folder = os.path.join(self.root, "hermes-" + worker["name"])
            if worker["kind"] == "serve":
                self._add("hermes-" + worker["name"], os.path.join(folder, "serve.pid"), lambda worker=worker: self._start_serve(worker),
                          lambda worker=worker: self._stop_serve(worker))
            else:
                self._add("hermes-" + worker["name"], os.path.join(folder, "api.pid"), lambda worker=worker: self._start_hermes(worker),
                          lambda worker=worker: run([os.path.join(TOOLS, "lab-hermes-api.sh"), "stop"], self._hermes_env(worker)))
        self.more = config.get("providers") or {}
        for name, start in (("standins", self._start_standins), ("codex", self._start_codex), ("opencode", self._start_opencode), ("nanobot", self._start_nanobot), ("mausbot", self._start_mausbot)):
            if self.more.get(name):
                self._add(name, os.path.join(self.root, name, "pid"), start, lambda name=name: self._end(name))
        self._add("office", os.path.join(self.root, "office", "run", "server.pid"), self._start_office,
                  lambda: run([OFFICE, "stop"], self._office_env()))

    def _add(self, name, pidfile, start, stop):
        self.parts[name] = Part(name, pidfile, start, stop)

    # ── model ──
    def _start_model(self):
        self._spawn([sys.executable, os.path.join(HERE, "model.py"), "--port", str(self.ports["model"]),
                     "--log", os.path.join(self.root, "logs", "asked.jsonl")], dict(os.environ),
                    os.path.join(self.root, "logs", "model.log"), self.parts["model"].pidfile, self.root)
        self._wait(f"http://127.0.0.1:{self.ports['model']}/lab/health", 20, "the scripted model")

    @staticmethod
    def _wait(url, seconds, what):
        deadline = time.monotonic() + seconds
        while not answers(url):
            if time.monotonic() > deadline:
                raise PartError(f"{what} did not answer in {seconds} s ({url})")
            time.sleep(0.2)

    # ── OpenClaw ──
    def _openclaw_env(self):
        return {"LAB": os.path.join(self.root, "oc"), "LAB_OC_PORT": str(self.ports["openclaw"]),
                "LAB_OC_STUB": str(self.ports["openclawStub"]), "LAB_OC_KEEP_CONFIG": "1",
                "OPENCLAW_BIN": os.path.join(sandbox.BOX_OPENCLAW, "openclaw.mjs")}

    def _start_openclaw(self):
        path = os.path.join(self.root, "oc", "home", ".openclaw", "openclaw.json")
        script, env = os.path.join(TOOLS, "lab-openclaw.sh"), self._openclaw_env()
        if not os.path.exists(path):
            run([script, "config"], {**env, "LAB_OC_KEEP_CONFIG": "0"})
            self._point_at_model(path)
        run([script, "stop"], env)    # (after a crash its own stub is still there, and start wants both ports free)
        run([script, "start"], env)

    def _point_at_model(self, path):
        """The lab gateway's config with one model per agent (worker-<id>), all answered by model.py."""
        with open(path, encoding="utf-8") as handle:
            config = json.load(handle)
        provider = config["models"]["providers"]["stub"]
        provider["baseUrl"] = f"http://127.0.0.1:{self.ports['model']}/v1"
        agents = config["agents"]
        rows = agents["entries"].items() if "entries" in agents else [(row["id"], row) for row in agents["list"]]
        for agent_id, row in rows:
            row["model"] = {"primary": f"stub/worker-{agent_id}"}
            provider["models"].append({**provider["models"][0], "id": f"worker-{agent_id}", "name": f"Worker {agent_id}"})
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(config, handle, indent=2)

    # ── Hermes ──
    def _hermes_env(self, worker):
        return {"LAB": os.path.join(self.root, "hermes-" + worker["name"]), "LAB_HAPI_PORT": str(worker["port"]),
                "LAB_HAPI_STUB": str(worker["relayPort"]), "HERMES_BIN": self.config["hermesBin"],
                "HERMES_STUB": os.path.join(HERE, "relay.mjs")}

    def _worker_file(self, worker):
        """Who the relay speaks for (relay.mjs reads it from its HOME)."""
        home = os.path.join(self.root, "hermes-" + worker["name"], "fakehome")
        os.makedirs(home, exist_ok=True)
        with open(os.path.join(home, "worker.json"), "w", encoding="utf-8") as handle:
            json.dump({"worker": worker["name"], "upstreamPort": self.ports["model"]}, handle)
        return home

    def _spawn(self, command, env, log, pidfile, cwd):
        with open(log, "ab") as out:
            child = subprocess.Popen(command, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True)
        with open(pidfile, "w", encoding="ascii") as handle:
            handle.write(str(child.pid))
        # (this process is its parent: collect it when it ends, or a killed one would stay a zombie)
        threading.Thread(target=child.wait, daemon=True).start()

    def _start_serve(self, worker):
        """A Hermes backend as Hermes Desktop starts it: its own fresh home, sign-in by token, one profile."""
        folder, base = os.path.join(self.root, "hermes-" + worker["name"]), {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}
        home, fake, cwd = os.path.join(folder, "home"), self._worker_file(worker), os.path.join(folder, "cwd")
        for path in (home, cwd):
            os.makedirs(path, exist_ok=True)
        token = os.path.join(folder, "session-token")
        if not os.path.exists(token):
            with open(os.open(token, os.O_WRONLY | os.O_CREAT, 0o600), "w", encoding="ascii") as handle:
                handle.write(secrets.token_hex(24))
            with open(os.path.join(home, "config.yaml"), "w", encoding="utf-8") as handle:
                handle.write(f"model:\n  default: stub-1\n  provider: custom\n  base_url: http://127.0.0.1:{worker['relayPort']}/v1\n"
                             "  api_key: stub-key-not-secret\ntelemetry:\n  shared_metrics:\n    enabled: false\n    send: false\n"
                             "browser:\n  backend: \"off\"\nbot_desktop:\n  auto_start: false\n")
        self._stop_serve(worker)      # (after a crash its relay is still there)
        self._spawn(["/usr/bin/node", os.path.join(HERE, "relay.mjs"), "--port", str(worker["relayPort"])], {**base, "HOME": fake},
                    os.path.join(folder, "relay.log"), os.path.join(folder, "relay.pid"), cwd)
        with open(token, encoding="ascii") as handle:
            env = {**base, "HOME": fake, "HERMES_HOME": home, "HERMES_DASHBOARD_SESSION_TOKEN": handle.read()}
        self._spawn([self.config["hermesBin"], "serve", "--host", "127.0.0.1", "--port", str(worker["port"]), "--skip-build"], env,
                    os.path.join(folder, "serve.log"), os.path.join(folder, "serve.pid"), cwd)
        self._wait(f"http://127.0.0.1:{worker['port']}/api/status", 90, f"Hermes {worker['name']}")

    def _stop_serve(self, worker):
        for name in ("serve", "relay"):
            part = Part(name, os.path.join(self.root, "hermes-" + worker["name"], name + ".pid"), None, None)
            pid = part.signal(signal.SIGTERM)
            deadline = time.monotonic() + 10
            while pid is not None and part.pid() is not None and time.monotonic() < deadline:
                time.sleep(0.1)
            part.kill()

    def _start_hermes(self, worker):
        env = self._hermes_env(worker)
        self._worker_file(worker)
        script = os.path.join(TOOLS, "lab-hermes-api.sh")
        run([script, "stop"], env)   # (after a crash its relay is still there, and start wants both ports free)
        run([script, "start"], env)

    # ── every other provider (ORG_LAB_PROVIDERS=1) ──
    def _end(self, name):
        part = self.parts[name]
        part.signal(signal.SIGTERM)
        deadline = time.monotonic() + 8
        while part.pid() is not None and time.monotonic() < deadline:
            time.sleep(0.1)
        part.kill()

    def _folder(self, name, *more):
        for path in (os.path.join(self.root, name), *(os.path.join(self.root, name, one) for one in more)):
            os.makedirs(path, mode=0o700, exist_ok=True)
        return os.path.join(self.root, name)

    def _secret(self, name):
        path = os.path.join(self._folder(name), "secret")
        if not os.path.exists(path):
            with open(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600), "w", encoding="ascii") as handle:
                handle.write(secrets.token_hex(24))
        with open(path, encoding="ascii") as handle:
            return handle.read()

    def _launch(self, name, command, env, cwd, url, seconds):
        self._spawn(command, {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", **env}, os.path.join(self.root, "logs", name + ".log"), self.parts[name].pidfile, cwd)
        self._wait(url, seconds, name)

    def _start_standins(self):
        folder, ports = self._folder("standins"), self.ports
        self._launch("standins", ["/usr/bin/node", os.path.join(HERE, "standins.mjs"), "--model", f"http://127.0.0.1:{ports['model']}/v1", "--letta", str(ports["letta"]),
                                  "--zero", str(ports["zero"]), "--paper", str(ports["paper"]), "--key", self._secret("standins"),
                                  "--state", os.path.join(folder, "state.json")], {"HOME": folder}, folder, f"http://127.0.0.1:{ports['paper']}/", 20)

    def _start_codex(self):
        folder = self._folder("codex", "home", "work")
        with open(os.path.join(folder, "home", "config.toml"), "w", encoding="utf-8") as handle:
            handle.write(f'model = "worker-dex"\nmodel_provider = "lab"\napproval_policy = "on-request"\nsandbox_mode = "read-only"\n\n[model_providers.lab]\n'
                         f'name = "Lab"\nbase_url = "http://127.0.0.1:{self.ports["model"]}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\n'
                         f'stream_max_retries = 0\n\n[projects."{folder}/work"]\ntrust_level = "trusted"\n')
        self._secret("codex")
        self._launch("codex", [os.path.join(sandbox.BOX_CODEX, "codex"), "app-server", "--listen", f"ws://127.0.0.1:{self.ports['codex']}", "--ws-auth",
                               "capability-token", "--ws-token-file", os.path.join(folder, "secret")],
                     {"HOME": os.path.join(folder, "home"), "CODEX_HOME": os.path.join(folder, "home")}, os.path.join(folder, "work"),
                     f"http://127.0.0.1:{self.ports['codex']}/readyz", 40)

    def _start_opencode(self):
        """A real OpenCode 2 server: one agent to talk to, whose model is the scripted one. It takes pictures and PDFs."""
        folder = self._folder("opencode", "home", "work")
        settings = os.path.join(folder, "home", ".config", "opencode")
        os.makedirs(settings, exist_ok=True)
        model = {"name": "Opal", "attachment": True, "tool_call": True, "reasoning": True, "modalities": {"input": ["text", "image", "pdf"], "output": ["text"]},
                 "limit": {"context": 200000, "output": 8000}}
        with open(os.path.join(settings, "opencode.json"), "w", encoding="utf-8") as handle:
            json.dump({"autoupdate": False, "share": "disabled", "model": "lab/worker-opal", "small_model": "lab/small", "permission": {"bash": "ask"}, "agent": {"plan": {"disable": True}},
                       "provider": {"lab": {"npm": "@ai-sdk/openai-compatible", "name": "Lab", "models": {"worker-opal": model, "small": {**model, "name": "Small"}},
                                            "options": {"baseURL": f"http://127.0.0.1:{self.ports['model']}/v1", "apiKey": "lab-key-not-secret"}}}}, handle)
        self._launch("opencode", [sandbox.BOX_OPENCODE, "serve", "--port", str(self.ports["opencode"]), "--hostname", "127.0.0.1"],
                     {"HOME": os.path.join(folder, "home"), "OPENCODE_PASSWORD": self._secret("opencode"), "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1"},
                     os.path.join(folder, "work"), f"http://127.0.0.1:{self.ports['opencode']}/api/info", 60)

    def _antigravity(self):
        """The real Antigravity CLI as the office runs it: an empty home, and the scripted model where Google's service would be."""
        folder = self._folder("agy", "home", "work")
        path = os.path.join(folder, "agy")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(f"#!/bin/sh\nexport GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:{self.ports['model']}/gemini/gravity AGY_CLI_DISABLE_AUTO_UPDATE=1\n"
                         f'[ "$1" = acp ] && exec {sandbox.BOX_AGY} "$@" --disable-telemetry\nexec {sandbox.BOX_AGY} "$@"\n')
        os.chmod(path, 0o755)
        return {"mode": "local", "binary": path, "home": os.path.join(folder, "home"), "folder": os.path.join(folder, "work"), "access": "full", "agentName": "Gravity"}

    def _start_nanobot(self):
        folder = self._folder("nanobot", "nanobot-home")
        self._secret("nanobot")
        self._launch("nanobot", [self.more["nanobot"], "-I", "-B", "-u", os.path.join(HERE, "nanobot_gateway.py"), str(self.ports["nanobot"]), str(self.ports["model"]),
                                 os.path.join(folder, "secret")], {"HOME": os.path.join(folder, "nanobot-home"), "LOGURU_LEVEL": "INFO"},
                     os.path.join(folder, "nanobot-home"), f"http://127.0.0.1:{self.ports['nanobot']}/webui/bootstrap", 60)

    def _maus(self, path, body=None, method=None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.ports['mausbot']}{path}", None if body is None else json.dumps(body).encode(),
                                         {"Content-Type": "application/json"}, method=method)
        with urllib.request.urlopen(request, timeout=20) as reply:
            return json.load(reply)

    def _start_mausbot(self):
        """A real OpenMausBot server without a machine sign-in, telemetry or tunnels; its one bot thinks with the scripted model."""
        folder = self._folder("mausbot", "home")
        home = os.path.join(folder, "home")
        self._launch("mausbot", ["/usr/bin/node", os.path.join(sandbox.BOX_MAUSBOT, "openmausbot", "cli.js"), "serve", "--port", str(self.ports["mausbot"])],
                     {"HOME": home, "TMPDIR": "/tmp", "OMB_WEBHOOK_PORT": "0", "OMB_TELEMETRY": "0", "OMB_DAILY_CHECKIN": "0", "OMB_DISABLE_MODEL_MANIFEST_FETCH": "1",
                      "DO_NOT_TRACK": "1", "CI": "1"}, home, f"http://127.0.0.1:{self.ports['mausbot']}/api/bots?messages=0", 60)
        chosen = {"instanceId": "openaiCompat", "model": "worker-maus"}
        self._maus("/api/config", {"openaiCompat": {"url": f"http://127.0.0.1:{self.ports['model']}/v1", "model": "worker-maus", "key": "lab-key-not-secret"}}, "PUT")
        bots = self._maus("/api/bots?messages=0")["bots"] or [self._maus("/api/bots", {"name": "Maus", "useDefaults": False, "modelSelection": chosen})["bot"]]
        for bot in bots:
            self._maus("/api/bots/" + bot["id"], {"modelSelection": chosen, "requireAvailableModel": True}, "PATCH")

    def _connections(self):
        """[(label, connection)]: the other providers as the Agent Providers window saves them."""
        ports, key, home = self.ports, lambda name: self._secret(name), "http://127.0.0.1:"
        if self.more.get("standins"):
            with open(os.path.join(self.root, "standins", "state.json"), encoding="utf-8") as handle:
                company = json.load(handle)["paper"]["company"]
            yield "Letty", lambda: {"kind": "letta", "secrets": {"secret": key("standins")}, "config": {"url": home + str(ports["letta"]), "access": "full"}}
            yield "Zero", lambda: {"kind": "agent-zero", "secrets": {"secret": key("standins")}, "config": {"url": home + str(ports["zero"])}}
            yield "Paper", lambda: {"kind": "paperclip", "secrets": {"secret": key("standins")}, "config": {"url": home + str(ports["paper"]), "companyId": company, "access": "full"}}
        if self.more.get("codex"):
            yield "Dex", lambda: {"kind": "codex", "secrets": {"token": key("codex")},
                                  "config": {"mode": "websocket", "url": f"ws://127.0.0.1:{ports['codex']}", "access": "full", "agentName": "Dex",
                                             "folder": os.path.join(self.root, "codex", "work")}}
        if self.more.get("opencode"):
            yield "Opal", lambda: {"kind": "opencode", "secrets": {"secret": key("opencode")}, "config": {"url": home + str(ports["opencode"]), "access": "full", "agentName": "Opal"}}
        if self.more.get("agy"):
            yield "Gravity", lambda: {"kind": "antigravity", "secrets": {"apiKey": key("agy")}, "config": self._antigravity()}
        if self.more.get("nanobot"):
            yield "Nano", lambda: {"kind": "nanobot", "secrets": {"secret": key("nanobot")}, "config": {"url": home + str(ports["nanobot"]), "access": "full"}}
        if self.more.get("mausbot"):
            yield "Maus", lambda: {"kind": "mausbot", "config": {"url": home + str(ports["mausbot"]), "access": "full"},
                                   "secrets": {"pairCode": self._maus("/api/auth/pairing", {"label": "Lab office"})["code"]}}

    # ── office ──
    def _office_env(self):
        env = {"PL_ROOT": os.path.join(self.root, "office"), "PL_PORT": str(self.ports["office"]), "PL_LIFE_INJECT": "0"}
        if self.config.get("passcode"):
            env["PL_PASSCODE"] = self.config["passcode"]
        if self.config.get("openclaw"):
            with open(os.path.join(self.root, "oc", "token"), encoding="ascii") as handle:
                env.update(PL_GATEWAY_URL=f"ws://127.0.0.1:{self.ports['openclaw']}",
                           PL_GATEWAY_HTTP=f"http://127.0.0.1:{self.ports['openclaw']}", PL_GATEWAY_TOKEN=handle.read().strip())
        return env

    def _start_office(self):
        data = os.path.join(self.root, "office", "data")
        os.makedirs(data, exist_ok=True)
        if not os.path.exists(os.path.join(data, "vo-config.json")):
            self._seed_office(data)
        run([OFFICE, "start"], self._office_env())
        self._connect_serve()

    def _office_call(self, path, body=None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.ports['office']}{path}", None if body is None else json.dumps(body).encode(),
                                         {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60) as reply:
            return json.load(reply)

    def _connect_serve(self):
        """Save each `hermes serve` backend as a connection, once, the way the Agent Providers window does."""
        deadline = time.monotonic() + 60
        while True:         # (an office that has just started answers 503 here until its layer's helper is up)
            try:
                self._office_call("/api/connections")
                break
            except urllib.error.HTTPError as exc:
                if exc.code != 503 or time.monotonic() > deadline:
                    raise
                time.sleep(0.3)
        saved = {row.get("label") for row in self._office_call("/api/connections").get("connections") or []}
        for worker in self.config.get("hermes") or []:
            if worker["kind"] == "serve" and worker["title"] not in saved:
                with open(os.path.join(self.root, "hermes-" + worker["name"], "session-token"), encoding="ascii") as handle:
                    self._office_call("/api/connections", {
                        "kind": "hermes", "label": worker["title"], "scope": "installation", "secrets": {"token": handle.read()},
                        "config": {"url": f"http://127.0.0.1:{worker['port']}", "auth": "token", "access": "full"}})
        for label, connection in self._connections():
            if label not in saved:
                self._office_call("/api/connections", {"label": label, "scope": "installation", **connection()})

    def _program(self, cli, worker):
        """The stand-in the office runs instead of a provider's own program (scripted-cli), with what it needs to know."""
        path = os.path.join(self.root, "bin", "scripted-" + cli)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(f"#!/bin/sh\nexport ORG_LAB_CLI={cli} ORG_LAB_WORKER={worker} ORG_LAB_MODEL_PORT={self.ports['model']}\n"
                         f"exec /usr/bin/python3 {os.path.join(HERE, 'scripted-cli')} \"$@\"\n")
        os.chmod(path, 0o755)
        return path

    def _seed_office(self, data):
        connections = []
        for worker in [row for row in self.config.get("hermes") or [] if row["kind"] == "api"]:
            with open(os.path.join(self.root, "hermes-" + worker["name"], "api-key"), encoding="ascii") as handle:
                key = handle.read().strip()
            connections.append({"id": worker["name"], "name": worker["title"], "apiUrl": f"http://127.0.0.1:{worker['port']}",
                                "apiKey": key, "emoji": "⚕️", "role": "Hermes Agent", "resourcePath": "",
                                "resourceAccess": "inherit", "enabled": True, "endpointMode": "auto"})
        off = {"enabled": False}
        claude = {**off} if not self.config.get("claude") else {
            "enabled": True, "binary": self._program("fake-claude", self.config["claude"][0]), "homePath": os.path.join(self.root, "office", "home", ".claude"),
            "workspaceRoot": os.path.join(data, "claude-agents"), "includeMain": False, "includeNativeAgents": False, "registerNativeAgents": False}
        for name in self.config.get("claude") or []:     # (the office's own format for an agent made in the office)
            folder = os.path.join(data, "claude-agents", name)
            os.makedirs(folder, exist_ok=True)
            with open(os.path.join(folder, "office-agent.json"), "w", encoding="utf-8") as handle:
                json.dump({"profile": name, "name": name.capitalize(), "emoji": "✳️", "role": "Claude Code lab agent",
                           "prompt": "Answer briefly.", "creationMode": "virtual-office"}, handle)
        hermes = {"enabled": bool(self.config.get("hermes")), "preferApi": False, "timeoutSec": 600, "platformEnabled": False,
                  "platformAgentId": "hermes-gateway", "localProfilesEnabled": False, "connections": connections}
        files = {"vo-config.json": {"codex": off, "claudeCode": claude, "hermes": hermes,
                                    "officeLife": {"enabled": True}},
                 # (a demo office shows three agents: a scratch receipt as in office-labs.sh, never a real key)
                 "license.json": {"activated": True, "key": "ORG-LAB-SCRATCH", "instanceId": "org-lab", "tier": "FULL",
                                  "activatedAt": "2026-12-01T00:00:00Z"}}
        for name, content in files.items():
            path = os.path.join(data, name)
            with open(path + ".new", "w", encoding="utf-8") as handle:
                json.dump(content, handle, indent=1)
            os.replace(path + ".new", path)

    # ── commands ──
    def start_all(self):
        self.parts["model"].start()
        agents = [part for name, part in self.parts.items() if name not in ("model", "office")]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            for done in [pool.submit(part.start) for part in agents]:
                done.result()
        self.parts["office"].start()

    def probe(self):
        with open(os.path.join(self.root, "facts.json"), encoding="utf-8") as handle:
            known = json.load(handle)
        writable = [sandbox.BOX_TREE, sandbox.BOX_OFFICE, "/usr", "/etc", *(self.config.get("hermesPaths") or [])]
        if self.config.get("openclaw"):
            writable.append(sandbox.BOX_OPENCLAW)
        own = range(self.config["portRange"][0], self.config["portRange"][1] + 1)
        return probe.check(known, own, writable)

    def command(self, order):
        do, name = order.get("do"), order.get("part")
        if do == "status":
            return {"ok": True, "parts": {n: part.pid() for n, part in self.parts.items()}}
        if do == "probe":
            return self.probe()
        part = self.parts.get(name)
        if part is None or do not in ("start", "stop", "kill", "restart", "freeze", "thaw"):
            raise PartError(f"unknown order {do} {name}; parts: {', '.join(self.parts)}")
        if do == "restart":
            part.stop()
            part.start()
        elif do in ("freeze", "thaw"):
            part.signal(signal.SIGSTOP if do == "freeze" else signal.SIGCONT)
        else:
            getattr(part, do)()
        return {"ok": True, "part": name, "pid": part.pid()}


async def serve(lab):
    loop = asyncio.get_running_loop()
    turn = asyncio.Lock()

    async def control(reader, writer):
        try:
            async with turn:
                order = json.loads(await reader.readline())
                try:
                    answer = await loop.run_in_executor(None, lab.command, order)
                except (PartError, OSError, subprocess.SubprocessError) as exc:
                    answer = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
            writer.write(json.dumps(answer).encode() + b"\n")
            await writer.drain()
        finally:
            writer.close()

    for name, port in lab.config["open"].items():
        await asyncio.start_unix_server(sandbox.forwarder(lambda port=port: asyncio.open_connection("127.0.0.1", port)),
                                        sandbox.socket_path(lab.root, name), backlog=512)
    await asyncio.start_unix_server(control, sandbox.socket_path(lab.root, "control"))
    found = await loop.run_in_executor(None, lab.probe)
    state = os.path.join(lab.root, "run", "state.json")
    if found["ok"]:
        try:
            await loop.run_in_executor(None, lab.start_all)
            answer = {"ready": True}
        except (PartError, OSError, subprocess.SubprocessError) as exc:
            answer = {"ready": False, "error": f"{type(exc).__name__}: {exc}"}
    else:
        answer = {"ready": False, "error": "something real can be reached from the lab: nothing was started"}
    with open(state + ".new", "w", encoding="utf-8") as handle:
        json.dump({**answer, "probe": found}, handle, indent=1)
    os.replace(state + ".new", state)
    say(f"lab state: {answer}")
    await asyncio.Event().wait()


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as config_file:
        asyncio.run(serve(Lab(json.load(config_file))))
