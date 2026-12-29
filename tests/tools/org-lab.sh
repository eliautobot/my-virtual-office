#!/usr/bin/env bash
# The organization layer's private lab: an office from this tree with REAL OpenClaw and Hermes agents on a scripted model
# (tests/org/orglab/model.py), all of it inside a sealed box (bubblewrap: own network, own processes, no home folder).
# Before anything starts, tests/org/orglab/probe.py proves inside the box that no real home, credential or port can be
# reached; when one check fails nothing starts.
#
#   tests/tools/org-lab.sh hermes            install a scratch Hermes release under $ORG_LAB_HOME (once; needs the network)
#   tests/tools/org-lab.sh providers         install a scratch nanobot, MausBot and OpenCode there (once; needs the network): for the suites
#                                            "providers" and "files", and ORG_LAB_PROVIDERS=1
#   tests/tools/org-lab.sh start [--fresh]   start the lab (--fresh: throw the last lab's data away first)
#   tests/tools/org-lab.sh stop | status | proof | env
#   tests/tools/org-lab.sh ctl <start|stop|kill|restart|freeze|thaw> <office|openclaw|hermes-astra|hermes-vega|hermes-nova|model>
#                                            (with ORG_LAB_PROVIDERS=1 also standins, codex, opencode, nanobot, mausbot)
#   tests/tools/org-lab.sh test [lab|story|faults|abuse|passcode|browser|groups|providers|files|stress|upgrade|all] [pytest options]
#                                            one command: starts what the suite needs, runs it, stops everything
#
# Who works there: OpenClaw agents "Main" and "Ops" (one lab gateway), Hermes agents "Astra" and "Vega" (a `hermes serve` each)
# and "Nova" (a Hermes API server: the other way an office connects a Hermes), and "Clara", an agent of the office's own Claude
# Code provider whose program is a scripted stand-in (tests/org/orglab/scripted-cli), never a real CLI.
# With ORG_LAB_PROVIDERS=1 one agent of every other provider too: "Dex" (a real Codex app server), "Nano" (a real nanobot gateway),
# "Maus" (a real MausBot server), "Opal" (a real OpenCode 2 server), "Gravity" (a real Antigravity CLI, whose model service is the
# scripted model), "Letty", "Zero" and "Paper" (stand-ins for Letta, Agent Zero and Paperclip: tests/org/orglab/standins.mjs).
# Built on tests/tools/lab-openclaw.sh, lab-hermes-api.sh and pl-office.sh, which it runs unchanged.
# Inputs (environment, all optional):
#   ORG_LAB_HOME       scratch folder (default /tmp/mvo-org-qa); everything the lab writes is below it
#   ORG_LAB_PORT       first port of the lab's block of 30 (default 19860): office +0 (websocket +1), scripted model +10.
#                      Only those two are opened on 127.0.0.1; the others exist inside the box alone
#   ORG_LAB_TREE       run the office of another checkout (default: this one; the lab's own files always come from this one)
#   ORG_LAB_AGENTS=0   an office without agents or providers
#   ORG_LAB_PASSCODE   give the office that passcode (with --fresh; default: none)
#   OPENCLAW_BIN       the OpenClaw launcher (default: the first on PATH whose program lies outside ~/.openclaw)
#   HERMES_BIN         a Hermes launcher outside ~/.hermes (default: the one `hermes` above installs)
#   ORG_LAB_PROVIDERS=1  one agent of every provider (see above)
#   CODEX_BIN          a Codex program (default: codex on PATH); NANOBOT_PYTHON, OMB_CLI: the Python of an environment with
#                      nanobot-ai 0.5.1, the cli.js of an installed openmausbot (default: what `providers` above installs)
#   OPENCODE_BIN       an OpenCode 2 program itself, not its npm launcher (default: what `providers` installs); AGY_BIN: an Antigravity
#                      CLI (default: agy on PATH)
#   ORG_LAB_HERMES_TAG the release `hermes` installs (default: see below)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SELF="$(cd "$HERE/../.." && pwd -P)"
TREE="$(cd "${ORG_LAB_TREE:-$SELF}" && pwd -P)"
BASE="${ORG_LAB_HOME:-/tmp/mvo-org-qa}"
ROOT="$BASE/lab"
PORT="${ORG_LAB_PORT:-19860}"
LAST="$((PORT + 29))"
LIB="$SELF/tests/org/orglab"
HERMES_TAG="${ORG_LAB_HERMES_TAG:-v2026.9.24}"
FORBIDDEN="8085 8088 8090 8095 8096 8097 8098 8099 9128 8642 8954 8977 18085 18095 18789"

die() { echo "org-lab: $*" >&2; exit 1; }
case "$BASE" in /tmp/?*) ;; *) die "ORG_LAB_HOME must be below /tmp (the lab wipes it)" ;; esac
case "$PORT" in ''|*[!0-9]*) die "ORG_LAB_PORT must be a number" ;; esac
for p in $FORBIDDEN; do [ "$p" -lt "$PORT" ] || [ "$p" -gt "$LAST" ] || die "ports $PORT-$LAST include $p, a real service"; done

inside() { case "$1/" in "$2"/*) return 0 ;; *) return 1 ;; esac; }
daemon_alive() { [ -f "$ROOT/run/box.pid" ] && kill -0 "$(cat "$ROOT/run/box.pid")" 2>/dev/null; }

openclaw_package() {
  # The folder of the OpenClaw program (never one below ~/.openclaw, e.g. an agent's own launcher there).
  local found real
  while read -r found; do
    [ -n "$found" ] || continue
    real="$(readlink -f "$found")"
    inside "$real" "$HOME/.openclaw" && continue
    [ -f "$(dirname "$real")/openclaw.mjs" ] && { dirname "$real"; return 0; }
  done < <(if [ -n "${OPENCLAW_BIN:-}" ]; then echo "$OPENCLAW_BIN"; else type -ap openclaw; fi)
  die "no OpenClaw program outside ~/.openclaw was found (set OPENCLAW_BIN)"
}

hermes_launcher() {
  local real="${HERMES_BIN:-$BASE/hermes-venv/bin/hermes}"
  [ -x "$real" ] || die "no Hermes for the lab: run '$0 hermes' once, or set HERMES_BIN"
  real="$(readlink -f "$real")"
  # (a launcher script can point back into the real home: look at what it runs, not only at where it lies)
  if inside "$real" "$HOME/.hermes" || head -c 4096 "$real" | grep -aqF "$HOME/.hermes/"; then die "refusing $real: it runs from ~/.hermes"; fi
  echo "$real"
}

install_hermes() {
  local uv; uv="$(command -v uv)" || die "uv is needed to install the scratch Hermes"
  mkdir -p "$BASE/hermes-src" "$BASE/uv-home"; chmod 700 "$BASE"
  curl -fsSL "https://github.com/NousResearch/hermes-agent/archive/refs/tags/$HERMES_TAG.tar.gz" | tar -xz --strip-components=1 -C "$BASE/hermes-src"
  # (its own cache, Python and home: nothing of this user's is read or written)
  local clean=(env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$BASE/uv-home" UV_NO_CONFIG=1 UV_CACHE_DIR="$BASE/uv-cache" UV_PYTHON_INSTALL_DIR="$BASE/python")
  [ -x "$BASE/hermes-venv/bin/python" ] || "${clean[@]}" "$uv" venv --python 3.13 --managed-python "$BASE/hermes-venv"
  "${clean[@]}" "$uv" pip install --python "$BASE/hermes-venv/bin/python" -e "$BASE/hermes-src" aiohttp
  echo "org-lab: Hermes $HERMES_TAG in $BASE/hermes-venv"
}

install_providers() {
  local uv; uv="$(command -v uv)" || die "uv is needed to install the scratch nanobot"
  mkdir -p "$BASE/uv-home" "$BASE/mausbot"; chmod 700 "$BASE"
  local clean=(env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$BASE/uv-home" UV_NO_CONFIG=1 UV_CACHE_DIR="$BASE/uv-cache" UV_PYTHON_INSTALL_DIR="$BASE/python")
  [ -x "$BASE/nanobot-venv/bin/python" ] || "${clean[@]}" "$uv" venv --python 3.13 --managed-python "$BASE/nanobot-venv"
  "${clean[@]}" "$uv" pip install --python "$BASE/nanobot-venv/bin/python" nanobot-ai==0.5.1
  "${clean[@]}" npm install --prefix "$BASE/mausbot" --ignore-scripts --no-audit --no-fund openmausbot@0.1.207
  mkdir -p "$BASE/opencode"; "${clean[@]}" npm install --prefix "$BASE/opencode" --ignore-scripts --no-audit --no-fund @opencode/cli@2.6.7
  echo "org-lab: nanobot in $BASE/nanobot-venv, MausBot in $BASE/mausbot, OpenCode in $BASE/opencode"
}

every_provider() {
  # Where the programs of the other providers are (empty: the stand-ins alone would be a poor test, so a missing one is an error).
  CODEX="$(readlink -f "${CODEX_BIN:-$(command -v codex || true)}")"; [ -x "$CODEX" ] || die "no Codex program (set CODEX_BIN)"
  NANOBOT="${NANOBOT_PYTHON:-$BASE/nanobot-venv/bin/python}"; [ -x "$NANOBOT" ] || die "no nanobot for the lab: run '$0 providers' once, or set NANOBOT_PYTHON"
  MAUSBOT="$(readlink -f "${OMB_CLI:-$BASE/mausbot/node_modules/openmausbot/cli.js}")"; [ -f "$MAUSBOT" ] || die "no MausBot for the lab: run '$0 providers' once, or set OMB_CLI"
  local arch; case "$(uname -m)" in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
  OPENCODE="$(readlink -f "${OPENCODE_BIN:-$BASE/opencode/node_modules/@opencode/cli-linux-$arch/bin/opencode}")"; [ -x "$OPENCODE" ] || die "no OpenCode 2 for the lab: run '$0 providers' once, or set OPENCODE_BIN"
  AGY="$(readlink -f "${AGY_BIN:-$(command -v agy || true)}")"; [ -x "$AGY" ] || die "no Antigravity CLI (set AGY_BIN)"
}

write_lab() {
  # lab.json: what sandbox.py mounts and opens and what supervisor.py starts.
  # (the office installs its provider layer's packages beside its code on a first start; inside the box that is read only)
  [ -d "$TREE/app/provider-layer/node_modules" ] ||
    die "$TREE/app/provider-layer has no node_modules: run 'npm ci --omit=dev' there first (tests/org/orglab/trees.py does it for a release)"
  local openclaw="" hermes=""
  if [ "${ORG_LAB_AGENTS:-1}" != 0 ]; then openclaw="$(openclaw_package)"; hermes="$(hermes_launcher)"; fi
  local CODEX="" NANOBOT="" MAUSBOT="" OPENCODE="" AGY=""
  if [ "${ORG_LAB_PROVIDERS:-0}" = 1 ]; then every_provider; fi
  mkdir -p "$ROOT/run" "$ROOT/logs" "$ROOT/etc" "$ROOT/home"
  chmod 700 "$BASE" "$ROOT"
  echo "lab:x:$(id -u):$(id -g):lab:$ROOT/home:/bin/bash" > "$ROOT/etc/passwd"
  echo "lab:x:$(id -g):" > "$ROOT/etc/group"
  echo "127.0.0.1 localhost org-lab" > "$ROOT/etc/hosts"
  # shellcheck disable=SC2086  (a list of ports)
  python3 "$LIB/probe.py" facts $FORBIDDEN > "$ROOT/facts.json"
  ROOT="$ROOT" TREE="$TREE" SELF="$SELF" BASE="$BASE" PORT="$PORT" OPENCLAW="$openclaw" HERMES="$hermes" \
    CODEX="$CODEX" NANOBOT="$NANOBOT" MAUSBOT="$MAUSBOT" OPENCODE="$OPENCODE" AGY="$AGY" python3 - <<'PY'
import glob, json, os, websockets
env = os.environ
port, root = int(env["PORT"]), env["ROOT"]
site = os.path.dirname(os.path.dirname(os.path.realpath(websockets.__file__)))
lab = {"root": root, "tree": env["TREE"], "self": env["SELF"], "portRange": [port, port + 29],
       "ports": {"office": port, "openclaw": port + 4, "openclawStub": port + 9, "model": port + 10},
       "open": {"office": port, "model": port + 10},
       "site": sorted(glob.glob(os.path.join(site, "websockets")) + glob.glob(os.path.join(site, "websockets-*.dist-info"))),
       "passcode": env.get("ORG_LAB_PASSCODE", ""),
       "openclaw": env["OPENCLAW"], "hermes": [], "hermesBin": env["HERMES"], "hermesPaths": [],
       "claude": ["clara"] if env["HERMES"] else []}
if env["HERMES"]:
    lab["hermes"] = [{"name": "astra", "title": "Astra", "kind": "serve", "port": port + 12, "relayPort": port + 13},
                     {"name": "vega", "title": "Vega", "kind": "serve", "port": port + 14, "relayPort": port + 15},
                     {"name": "nova", "title": "Nova", "kind": "api", "port": port + 16, "relayPort": port + 17}]
    # what the launcher needs: its virtual environment, that one's Python and the source it points at
    venv = os.path.dirname(os.path.dirname(env["HERMES"]))
    base_python = os.path.realpath(os.path.join(venv, "bin", "python"))
    paths = {venv, os.path.join(env["BASE"], "hermes-src")}
    if not base_python.startswith("/usr/"):
        paths.add(os.path.dirname(os.path.dirname(base_python)))
        paths.add(os.path.join(env["BASE"], "python"))
    lab["hermesPaths"] = sorted(p for p in paths if os.path.isdir(p))
if env["CODEX"]:
    venv = os.path.dirname(os.path.dirname(env["NANOBOT"]))
    python = os.path.dirname(os.path.dirname(os.path.realpath(env["NANOBOT"])))
    paths = {venv} if python.startswith("/usr") else {venv, python, os.path.dirname(python)}
    lab["providers"] = {"standins": True, "codex": os.path.dirname(env["CODEX"]), "nanobot": env["NANOBOT"], "nanobotPaths": sorted(paths),
                        "mausbot": os.path.dirname(os.path.dirname(env["MAUSBOT"])), "opencode": env["OPENCODE"], "agy": env["AGY"]}
    lab["ports"].update(codex=port + 18, nanobot=port + 19, mausbot=port + 20, letta=port + 21, zero=port + 22, paper=port + 23, opencode=port + 24)
path = os.path.join(root, "lab.json")
with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
    json.dump(lab, handle, indent=1)
PY
}

start() {
  daemon_alive && { echo "org-lab: already running on http://127.0.0.1:$PORT"; return 0; }
  command -v bwrap >/dev/null || die "bubblewrap (bwrap) is needed: the lab never runs outside its box"
  if [ "${1:-}" = --fresh ]; then rm -rf "$ROOT"; fi
  write_lab
  rm -f "$ROOT/run/"*.sock "$ROOT/run/state.json"
  find "$ROOT" -maxdepth 4 -name '*.pid' -delete
  setsid nohup env -i PATH=/usr/bin:/bin LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 \
    python3 "$LIB/sandbox.py" serve "$ROOT/lab.json" >> "$ROOT/logs/daemon.log" 2>&1 < /dev/null &
  echo $! > "$ROOT/run/box.pid"
  local i
  for i in $(seq 1 600); do
    if [ -f "$ROOT/run/state.json" ]; then
      python3 - "$ROOT/run/state.json" <<'PY' && { echo "org-lab: office http://127.0.0.1:$PORT (logs: $ROOT/logs, $ROOT/office/logs)"; return 0; }
import json, sys
state = json.load(open(sys.argv[1], encoding="utf-8"))
if not state["ready"]:
    print("org-lab:", state["error"], file=sys.stderr)
    for row in state["probe"]["checks"]:
        if not row["ok"]:
            print("  reachable:", row["check"], row["found"], file=sys.stderr)
    sys.exit(1)
PY
      stop; die "the lab did not start (see $ROOT/logs)"
    fi
    daemon_alive || die "the box ended; see $ROOT/logs/daemon.log and $ROOT/logs/box.log"
    sleep 0.5
  done
  stop; die "the lab was not ready in 5 minutes (see $ROOT/logs)"
}

stop() {
  if daemon_alive; then
    local pid part; pid="$(cat "$ROOT/run/box.pid")"
    # (these two give their databases back first: cut off with the box, the next OpenClaw takes its own trace for one that still runs)
    for part in office openclaw; do timeout 45 python3 "$LIB/lab.py" ctl "$ROOT" stop "$part" >/dev/null 2>&1 || true; done
    kill -TERM "$pid"
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$ROOT/run/box.pid"
  echo "org-lab: stopped"
}

ctl() { python3 "$LIB/lab.py" ctl "$ROOT" "$@"; }

case "${1:-}" in
  hermes) install_hermes ;;
  providers) install_providers ;;
  start) start "${2:-}" ;;
  stop) stop ;;
  status) if daemon_alive; then ctl status; else echo "org-lab: stopped"; fi ;;
  proof) daemon_alive || die "start the lab first"; ctl probe ;;
  ctl) shift; daemon_alive || die "start the lab first"; ctl "$@" ;;
  env) printf 'ORG_URL=http://127.0.0.1:%s\nORG_LAB_ROOT=%s\nORG_LAB_MODEL=http://127.0.0.1:%s\n' "$PORT" "$ROOT" "$((PORT + 10))" ;;
  test) shift; ORG_LAB_HOME="$BASE" ORG_LAB_PORT="$PORT" ORG_LAB_TREE="$TREE" exec python3 "$SELF/tests/org/run.py" "$@" ;;
  *) die "usage: $0 hermes|providers|start [--fresh]|stop|status|proof|env|ctl <order> <part>|test [suite...]" ;;
esac
