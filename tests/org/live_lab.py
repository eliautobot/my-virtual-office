"""The sealed lab itself, with its real OpenClaw and Hermes agents. Works on any checkout: it needs no organization layer.

Run: tests/tools/org-lab.sh test lab
"""

import json
import os
import signal
import subprocess
import sys
import time

import pytest

from orglab import probe, sandbox
from orglab.lab import Lab
from orglab.office import Office, until
from orglab.team import CREW, roster

SELF = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LAB = os.path.join(SELF, "tests", "tools", "org-lab.sh")
BASE = os.environ.get("ORG_LAB_HOME", "/tmp/mvo-org-qa")
PORT = int(os.environ.get("ORG_LAB_PORT", "19860"))
ROOT = os.path.join(BASE, "lab")
PARTS = {"model", "openclaw", "hermes-astra", "hermes-vega", "hermes-nova", "office"}


def tool(*words, **env):
    done = subprocess.run([LAB, *words], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=400,
                          stdin=subprocess.DEVNULL, env={**os.environ, **env})
    return done.returncode, done.stdout


@pytest.fixture(scope="module")
def running():
    code, said = tool("start", "--fresh")
    assert code == 0, said
    yield Lab(ROOT, f"http://127.0.0.1:{PORT + 10}")
    assert tool("stop")[0] == 0


def lab_processes():
    """Processes of this lab, as this machine sees them: anything whose command line names the lab's folder or its box."""
    found = []
    for pid in probe._processes():
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as handle:
                words = handle.read().decode("utf-8", "replace")
        except (FileNotFoundError, ProcessLookupError):
            continue
        if pid != os.getpid() and (ROOT + "/" in words or sandbox.BOX_TREE + "/" in words or sandbox.BOX_OPENCLAW + "/" in words):
            found.append((pid, words.replace("\0", " ")[:160]))
    return found


def test_nothing_real_can_be_reached(running):
    """Before the first agent started, and again now from between the running agents."""
    with open(os.path.join(ROOT, "facts.json"), encoding="utf-8") as handle:
        facts = json.load(handle)
    assert facts["home"] == os.path.realpath(os.path.expanduser("~")) and facts["present"], "the probe knew no real home to look for"
    assert {8085, 8095, 18789} <= set(facts["ports"])
    with open(os.path.join(ROOT, "run", "state.json"), encoding="utf-8") as handle:
        first = json.load(handle)["probe"]
    now = running.order("probe")
    for result in (first, now):
        assert len(result["checks"]) == 10 and all(row["ok"] and row["tried"] for row in result["checks"]), result
    processes = next(row for row in now["checks"] if "real secret" in row["check"])
    assert processes["tried"] > 8, "the second look did not see the running agents"


def test_the_probe_would_have_stopped_the_lab(running):
    """The same box with a fact that is not true there (a home that does exist inside): the check fails."""
    with open(os.path.join(ROOT, "facts.json"), encoding="utf-8") as handle:
        facts = json.load(handle)
    facts["private"].append(os.path.join(ROOT, "home"))
    path = os.path.join(ROOT, "run", "poisoned.json")
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(facts, handle)
    with open(os.path.join(ROOT, "lab.json"), encoding="utf-8") as handle:
        command = sandbox.bwrap_command(json.load(handle))
    inside = command[:-2] + [os.path.join(sandbox.BOX_TREE, "tests/org/orglab/probe.py"), "check", path]
    done = subprocess.run(inside, stdout=subprocess.PIPE, text=True, timeout=60)
    assert done.returncode == 1 and os.path.join(ROOT, "home") in done.stdout


def test_only_the_office_and_the_model_are_open_outside(running):
    mine = [port for port in probe.listening_ports() if PORT <= port < PORT + 30]
    assert mine == [PORT, PORT + 10]
    assert not probe.reachable("172.17.0.1", PORT) or "172.17.0.1" not in probe.machine_addresses(), "open beyond loopback"
    assert set(running.order("status")["parts"]) == PARTS


@pytest.mark.parametrize("worker", sorted(CREW))
def test_every_agent_really_answers_from_its_own_script(running, worker):
    office = Office(f"http://127.0.0.1:{PORT}")
    key = until(f"{worker} in the roster", lambda: roster(office).get(worker), timeout=60)["key"]
    mark = running.seq()
    running.script(worker, {"say": f"This is {worker}.", "actions": [{"do": "look_around", "job": "$JOB"}]}, replace=True)
    reply = office.send("POST", "/api/agent-platform-communications/send", {
        "fromAgentId": "human", "toAgentId": key, "message": f"For {key}: job_lab{worker}. Answer with mvo-actions."}, timeout=120)
    assert reply.status == 200 and f"This is {worker}." in reply.body["reply"] and f"job_lab{worker}" in reply.body["reply"], reply
    assert len(running.asked(None, mark)) == 1


@pytest.mark.parametrize("part", ["hermes-astra", "hermes-nova", "openclaw", "office"])
def test_a_part_can_die_and_come_back(running, part):
    others = {name: pid for name, pid in running.order("status")["parts"].items() if name != part}
    running.order("kill", part)
    parts = running.order("status")["parts"]
    assert parts.pop(part) is None and parts == others, "another part went down as well"
    assert running.order("start", part)["pid"]
    if part != "office":
        test_every_agent_really_answers_from_its_own_script(running, "main" if part == "openclaw" else part.removeprefix("hermes-"))


@pytest.mark.parametrize("env, said", [
    ({"ORG_LAB_PORT": "8070"}, "a real service"), ({"ORG_LAB_PORT": "18780"}, "a real service"),
    ({"ORG_LAB_HOME": os.path.expanduser("~")}, "below /tmp"), ({"ORG_LAB_HOME": "/tmp/"}, "below /tmp")])
def test_it_refuses_real_places(env, said):
    code, text = tool("start", **env)
    assert code != 0 and said in text


def test_it_refuses_a_hermes_that_runs_from_the_real_home(tmp_path):
    launcher = tmp_path / "hermes"
    launcher.write_text(f"#!/bin/sh\nexec {os.path.expanduser('~')}/.hermes/hermes-agent/bin/hermes \"$@\"\n")
    launcher.chmod(0o755)
    code, text = tool("start", HERMES_BIN=str(launcher), ORG_LAB_HOME=os.path.join(BASE, "refused"))
    assert code != 0 and "refusing" in text


def test_z_nothing_survives_the_lab(running):
    """The process outside is killed the hard way: every lab process ends with it and the ports are free. (Runs last.)"""
    assert len(lab_processes()) > 8
    with open(os.path.join(ROOT, "run", "box.pid"), encoding="ascii") as handle:
        os.kill(int(handle.read()), signal.SIGKILL)
    deadline = time.monotonic() + 15
    while lab_processes() and time.monotonic() < deadline:
        time.sleep(0.2)
    assert lab_processes() == []
    assert not [port for port in probe.listening_ports() if PORT <= port < PORT + 30]


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
