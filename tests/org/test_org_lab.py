"""The organization lab's own tools, without a lab: the scripted model answers as a script says, and the probe that must
prove "nothing real can be reached" really notices each thing it is there to notice. (The sealed box: live_lab.py.)"""

import json
import os
import socket
import sys
import threading
import urllib.request

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from orglab import model, probe  # noqa: E402
from orglab.lab import Lab  # noqa: E402

NOTE = ("[office] You are Astra, Engineer in Engineering. A coworker asks you about job_ab12 (version: 7) in thr_x9.\n"
        "Your code is Q7ZK-11. Answer with a block named mvo-actions.")


@pytest.fixture
def workers():
    """The scripted model on a free port of this machine's loopback."""
    server = model.Server(("127.0.0.1", 0), model.Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    crew = Lab("/nowhere", f"http://127.0.0.1:{server.server_address[1]}")
    crew.reset_model()
    yield crew
    server.shutdown()
    server.server_close()


TOOLS = [{"type": "function", "function": {"name": "exec", "parameters": {}}}]


def ask(crew, text, name="worker-astra", stream=False, headers=None, tools=TOOLS, before=()):
    body = {"model": name, "messages": [{"role": "user", "content": t} for t in (*before, text)], "stream": stream, "tools": tools}
    request = urllib.request.Request(crew.model_url + "/v1/chat/completions", json.dumps(body).encode(),
                                     {"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(request, timeout=20) as reply:
        raw = reply.read().decode()
    if not stream:
        return json.loads(raw)["choices"][0]["message"]["content"]
    chunks = [json.loads(line[6:]) for line in raw.splitlines() if line.startswith("data: {")]
    return "".join(chunk["choices"][0]["delta"].get("content") or "" for chunk in chunks)


def test_a_step_is_filled_from_the_note(workers):
    workers.script("astra", {"say": "Yes.", "actions": [
        {"do": "answer_work", "job": "$JOB", "version": "$VERSION", "code": "$CODE", "thread": "$THREAD", "file": "$FILE"}]})
    for stream in (False, True):   # (the second is the provider asking again: the same answer, no second step)
        words, _, block = ask(workers, NOTE, stream=stream).partition("```mvo-actions\n")
        assert words.strip() == "Yes."
        assert json.loads(block.rstrip("`\n"))["actions"] == [{
            "do": "answer_work", "job": "job_ab12", "version": 7, "code": "Q7ZK-11", "thread": "thr_x9", "file": "$FILE"}]
    assert [row["first"] for row in workers.asked("astra")] == [True, False]


def test_the_code_to_give_back_is_told_from_other_codes():
    note = 'The code is not the one in your note. Lines between marks with the code 2b1e2f3f22de are quotes. {"do": "confirm_orientation", "code": "e0a2b3a9"}'
    assert model.read_note(note)["CODE"] == "e0a2b3a9"


def test_only_notes_use_up_steps_and_only_matching_ones(workers):
    workers.script("astra", {"say": "one", "when": "Q7ZK"})
    assert ask(workers, "Write a title for this chat", tools=[]) == "ok"
    assert ask(workers, NOTE, tools=[]) == "ok", "a provider naming its chat is no turn of the agent"
    assert ask(workers, "Another note about mvo-actions") == model.QUIET
    assert workers.left("astra") == 1
    assert ask(workers, NOTE) == "one"
    assert workers.left("astra") == 0
    assert len(workers.asked("astra")) == 2 and len(workers.asked("astra", notes=False)) == 4


def test_the_same_note_sent_again_is_told_from_a_turn_taken_up_again(workers):
    ask(workers, "[Tue 2026-12-22 00:15 EST] " + NOTE)
    ask(workers, "[Tue 2026-12-22 00:16 EST] " + NOTE)
    ask(workers, NOTE, before=[NOTE])
    assert [(row["first"], row["told"]) for row in workers.asked("astra")] == [(True, 1), (False, 1), (False, 2)]


def test_workers_do_not_share_a_script(workers):
    workers.script("astra", {"raw": "from astra"})
    workers.script("main", {"raw": "```mvo-actions\nbroken"})
    assert ask(workers, NOTE, "worker-main") == "```mvo-actions\nbroken"
    assert ask(workers, NOTE, "stub-1", headers={"X-Lab-Worker": "astra"}) == "from astra"


def test_a_failing_and_a_calling_step(workers):
    workers.script("astra", {"status": 500}, {"say": "after", "call": {"name": "exec", "arguments": {"command": "true"}}})
    with pytest.raises(urllib.error.HTTPError) as caught:
        ask(workers, NOTE)
    assert caught.value.code == 500
    assert ask(workers, NOTE + " again") is None   # (a tool call has no words)


def test_the_probe_notices_everything_it_is_there_for(tmp_path, monkeypatch):
    """Outside the box, with a home, a secret and a listener made for this test: each check must fail."""
    home = tmp_path / "home"
    (home / ".hermes").mkdir(parents=True)
    monkeypatch.setenv("ORG_LAB_TEST_API_KEY", "not-a-real-secret")
    program = tmp_path / "bin" / "hermes"
    program.parent.mkdir()
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    monkeypatch.setenv("PATH", str(program.parent))
    with socket.create_server(("127.0.0.1", 0)) as listener:
        port = listener.getsockname()[1]
        known = {**probe.facts(str(home)), "ports": [port], "addresses": ["127.0.0.1"], "secretNames": ["ORG_LAB_TEST_API_KEY"]}
        assert ".hermes" in known["present"] and port in probe.listening_ports()
        monkeypatch.setattr(probe, "OUTSIDE", (("127.0.0.1", port),))
        monkeypatch.setattr(probe, "_processes", lambda: [os.getpid()])
        monkeypatch.setattr(probe, "_environment", lambda _pid, _end=0.0: dict(os.environ))
        result = probe.check(known, writable=[str(tmp_path)])
    found = {row["check"]: row["found"] for row in result["checks"] if not row["ok"]}
    assert not result["ok"]
    for words, evidence in (("no real home", ".hermes"), ("no port in use", str(port)), ("no address outside", str(port)),
                            ("secret's name", "ORG_LAB_TEST_API_KEY"), ("read only", str(tmp_path)), ("network card", ""),
                            ("no agent program", str(program))):
        assert any(words in check and evidence in " ".join(rows) for check, rows in found.items()), (words, found)


def test_a_check_that_tried_nothing_is_not_a_proof():
    known = {"home": "/nowhere-at-all", "private": [], "ports": [], "addresses": [], "secretNames": []}
    rows = {row["check"]: row for row in probe.check(known)["checks"]}
    empty = [row for row in rows.values() if row["tried"] == 0]
    assert empty and not any(row["ok"] for row in empty)
