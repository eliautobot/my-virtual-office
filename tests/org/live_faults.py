"""What must survive when things break in the middle (needs the integrated build).

The office crashes or restarts, a provider dies before or during a turn, a person gives the work to somebody else half way.
The rule under test is contract 1.6: a delivery whose outcome is unknown is 'uncertain' and waits for a person; nothing is
ever sent twice, nothing is lost.

Run: tests/tools/org-lab.sh test faults
"""

import json
import time
import uuid

import pytest

from orglab.office import many, one, until, val
from orglab.team import DUTY, ENGINEERING

SLOW = 12000   # ms: long enough to break something while the agent is still thinking


def word():
    return "FAULT" + uuid.uuid4().hex[:8].upper()


@pytest.fixture(autouse=True)
def everything_runs(office, lab, team):
    """Each test starts and ends with every part of the lab up and the company not paused."""
    yield
    for part in lab.order("status")["parts"]:
        lab.order("start", part)
    until("the office to answer", lambda: _state(office), timeout=90)
    for worker in team.all:
        until(f"{worker.name}'s provider to be connected again", lambda worker=worker: linked(office, worker) is not False, timeout=120)
    assert office.pause(False).status == 200
    team.policy()


def linked(office, worker):
    """Does the office itself say that this worker's provider is connected? None: it has no such list (orglab/host.py)."""
    saved = office.send("GET", "/api/connections")
    if saved.status != 200:
        return None
    rows = [row for row in saved.body["connections"] if worker.script in str(row.get("label")).lower() or row.get("kind") == worker.provider == "openclaw"]
    assert len(rows) == 1, f"{worker.name}'s connection was not found: {saved.body}"
    return (rows[0].get("status") or {}).get("state") == "connected"


def _state(office):
    try:
        return office.send("GET", "/api/org/state").status == 200
    except OSError:
        return False


def restart(office, lab, how="kill"):
    """The office goes away (a crash, or an orderly stop) and comes back on the same data."""
    lab.order(how, "office")
    lab.order("start", "office")
    until("the office to come back", lambda: _state(office), timeout=90)


def asked(lab, worker, mark, tag):
    """The notes about ``tag`` the office sent to the worker: each different note once, and once more when its conversation
    holds it twice. (A provider going on by itself with a turn it had taken is no second note.)"""
    notes = [row for row in lab.asked(worker.script, mark) if tag in row["text"]]
    return [row for row in notes if row["first"] or row["told"] > 1]


def request(office, tag, to):
    reply = office.request(title=f"Fault job {tag}", goal=f"Survive {tag}", done_when=f"{tag} is written down",
                           to_agent=to.key)
    assert reply.status in (200, 201), reply
    return one(reply.body, "job")["id"]


def accepting(worker, tag, **more):
    """The step of a worker who takes the job at once. (One who answers a job note without doing anything is asked once where
    the job stands: a second note that these tests would have to tell from the first sent twice.)"""
    return {"when": tag, "say": "I take it.", "actions": [
        worker.door.action("answer_work", job="$JOB", answer="accept", version="$VERSION")], **more}


def record(office, job_id):
    """Everything the office holds about a job, for a comparison across a restart."""
    job = office.job(job_id)
    return {"job": job,
            "events": [(e["seq"], e["type"], json.dumps(e.get("data"), sort_keys=True)) for e in office.events(job_id)]}


@pytest.mark.parametrize("which", ["astra", "main"])
def test_office_crash_in_the_middle_of_a_turn(office, lab, team, which):
    """SIGKILL while a Hermes / an OpenClaw agent is answering: the delivery is uncertain, never sent again by itself."""
    tag, worker, mark = word(), getattr(team, which), lab.seq()
    lab.script(which, accepting(worker, tag, delay_ms=SLOW), accepting(worker, tag))
    job_id = request(office, tag, worker)
    lab.wait_note(which, mark, containing=tag)
    before = record(office, job_id)
    restart(office, lab)
    rows = until("the delivery to be settled", lambda: [
        d for d in office.deliveries(worker.key) if d.get("job") == job_id and d["state"] not in ("queued", "sending")], timeout=60)
    after = record(office, job_id)
    assert after["events"][:len(before["events"])] == before["events"], "recorded events changed or disappeared"
    assert rows[0]["state"] in ("uncertain", "delivered"), rows
    if rows[0]["state"] == "delivered":   # (allowed only when the provider confirmed the run: then its answer counts)
        until("the confirmed answer to be used", lambda: val(office.job(job_id), "state") == "accepted", timeout=60)
    time.sleep(SLOW / 1000 + 8)
    calls = asked(lab, worker, mark, tag)
    assert len(calls) == 1, f"sent {len(calls)} times after a crash"
    if rows[0]["state"] == "uncertain":
        assert val(office.job(job_id), "state") == "requested"
        assert "uncertain" in json.dumps(office.get("overview")) or "uncertain" in json.dumps(office.get("state")), \
            "nobody is told that a delivery waits for a person"
        reply = office.resolve(rows[0]["id"], ("retry", "resend", "send_again"))
        assert reply.status == 200, reply
        until("the second try a person asked for", lambda: val(office.job(job_id), "state") == "accepted", timeout=60)
        assert len(asked(lab, worker, mark, tag)) == 2
    office.move(job_id, "cancelled", reason="only a test")


def test_orderly_restart_keeps_what_is_queued(office, lab, team):
    """Paused company, three notes waiting, restart, go on: each agent is woken once and nothing is missing."""
    mark, tags = lab.seq(), [word() for _ in range(3)]
    for tag, worker in zip(tags, (team.main, team.astra, team.vega)):
        lab.script(worker.script, accepting(worker, tag))
    assert office.pause(True).status == 200
    jobs = [request(office, tag, worker) for tag, worker in zip(tags, (team.main, team.astra, team.vega))]
    time.sleep(4)
    assert lab.asked(None, mark) == [], "a paused company woke somebody"
    restart(office, lab, "stop")
    time.sleep(4)
    assert lab.asked(None, mark) == [], "a restart ended the pause"
    waiting = {d.get("job") for d in office.deliveries() if d["state"] == "queued"}
    assert set(jobs) <= waiting, "a queued delivery was lost by the restart"
    assert office.pause(False).status == 200
    for tag, worker in zip(tags, (team.main, team.astra, team.vega)):
        lab.wait_note(worker.script, mark, containing=tag)
    time.sleep(6)
    for tag, worker in zip(tags, (team.main, team.astra, team.vega)):
        assert len(asked(lab, worker, mark, tag)) == 1
    for job_id in jobs:
        office.move(job_id, "cancelled", reason="only a test")


@pytest.mark.parametrize("which, part", [("astra", "hermes-astra"), ("main", "openclaw")])
def test_provider_is_down_before_the_note(office, lab, team, which, part):
    """The office itself says the provider is not connected, so the note cannot have been taken: it is kept, tried again
    later without a person, and delivered exactly once as soon as the provider is back: not at the end of the wait between two
    tries, which has grown to minutes by then."""
    tag, worker, mark = word(), getattr(team, which), lab.seq()
    lab.script(which, accepting(worker, tag))
    lab.order("kill", part)
    until("the office to see that the provider is gone", lambda: linked(office, worker) is not True, timeout=60)
    job_id = request(office, tag, worker)
    time.sleep(45)      # (tried at once, after 5 and after 35 seconds: the next time would be two minutes later)
    rows = [d for d in office.deliveries(worker.key) if d.get("job") == job_id]
    assert rows and rows[0]["state"] in ("queued", "sending"), f"nothing was sent, yet the note is {rows[0]['state']}: {rows[0].get('error')}"
    assert val(office.job(job_id), "state") == "requested"
    lab.order("start", part)
    until("the office to see that the provider is back", lambda: linked(office, worker) is True, timeout=120)
    lab.wait_note(which, mark, containing=tag, timeout=60)
    time.sleep(8)
    assert len(asked(lab, worker, mark, tag)) == 1
    office.move(job_id, "cancelled", reason="only a test")


@pytest.mark.parametrize("which, part", [("astra", "hermes-astra"), ("main", "openclaw")])
def test_provider_dies_during_the_turn(office, lab, team, which, part):
    """It took the note and then died: nobody knows what it did, so nobody may repeat it."""
    tag, worker, mark = word(), getattr(team, which), lab.seq()
    lab.script(which, {"when": tag, "hang": True})
    job_id = request(office, tag, worker)
    lab.wait_note(which, mark, containing=tag)
    lab.order("kill", part)
    settled = until("the delivery to be settled", lambda: [d for d in office.deliveries(worker.key)
                                                           if d.get("job") == job_id and d["state"] not in ("queued", "sending")], timeout=240)[0]
    assert settled["state"] == "uncertain", f"nobody knows what the agent did, yet the delivery is {settled['state']}: {settled.get('error')}"
    lab.order("start", part)
    time.sleep(25)
    assert len(asked(lab, worker, mark, tag)) == 1, "the office sent the note again although its outcome is unknown"
    job = office.job(job_id)
    assert val(job, "state") == "requested"
    office.move(job_id, "cancelled", reason="only a test")


def test_somebody_else_takes_over_half_way(office, lab, team):
    """Astra (Hermes) is half way and busy; a person gives the job to Ops (OpenClaw), who gets the record, not a summary."""
    tag, astra, ops, mark = word(), team.astra, team.ops, lab.seq()
    lab.script("astra", {"when": tag, "say": "Mine.", "actions": [
        astra.door.action("answer_work", job="$JOB", answer="accept", version="$VERSION"),
        astra.door.action("update_work", job="$JOB", state="working")]})
    job_id = request(office, tag, astra)
    until("Astra to work", lambda: val(office.job(job_id), "state") == "working", timeout=90)
    for tool, args in (("share_file", {"job": job_id, "name": f"half-{tag}.txt", "content": "half of the work\n"}),
                       ("remember", {"kind": "decision", "text": f"Decision for {tag}: use copper", "job": job_id})):
        reply = astra.door.do(tool, **args)
        assert reply.status in (200, 201), reply
    # Astra is in the middle of another turn about this job when the person decides.
    lab.script("astra", {"when": tag, "delay_ms": SLOW, "say": "Finished after all.", "actions": [
        astra.door.action("update_work", job=job_id, state="done", result="Late result nobody waits for")]})
    busy = lab.seq()
    thread = val(office.job(job_id), "thread") or next(
        row["id"] for row in many(office.get("threads"), "threads") if row.get("job") == job_id)
    assert office.say(f"@{astra.name} how far is {tag}?", thread=thread, mentions=[astra.key]).status in (200, 201)
    lab.wait_note("astra", busy, containing=tag)
    lab.script("ops", {"when": tag, "say": "I go on from here.", "actions": [ops.door.action("update_work", job=job_id, state="working")]})
    before = lab.seq()
    taken = office.takeover(job_id, ops.key)
    assert taken.status == 200, taken
    assert val(office.job(job_id), "owner") == ops.key
    note = lab.wait_note("ops", busy, containing=tag)["text"]
    for piece in (f"Survive {tag}", f"{tag} is written down", f"half-{tag}.txt", "use copper"):
        assert piece in note, f"the brief lacks {piece!r}"
    # (turns of agents; Ops' provider may have its model name the new chat, which is no business of the office)
    assert not [row["worker"] for row in lab.asked(None, before) if row["worker"] != "ops"], "somebody was asked to write the brief"
    until("the old owner's turn to be closed", lambda: not [d for d in office.deliveries(astra.key) if d.get("job") == job_id
                                                          and d["state"] in ("queued", "sending")], timeout=8)
    time.sleep(SLOW / 1000 + 6)
    job = office.job(job_id)
    assert val(job, "owner") == ops.key and val(job, "state") != "done", "the old owner's late answer still counted"
    late = astra.door.do("update_work", job=job_id, state="done", result="And again")
    assert late.status in (403, 409), late
    assert len(asked(lab, astra, mark, tag)) == 2
    office.move(job_id, "cancelled", reason="only a test")


def test_story_goes_on_after_a_crash(office, lab, team):
    """One job, a crash after every step: it still ends done, with one owner and one unbroken record."""
    tag, vega = word(), team.vega
    reply = office.request(title=f"Fault job {tag}", goal=f"Survive {tag}", done_when="It is done",
                           to_branch=ENGINEERING, duty=DUTY)
    job_id = one(reply.body, "job")["id"]
    owner = team.by_key(val(until("an owner", lambda: (lambda j: j if val(j, "owner") else None)(office.job(job_id))), "owner"))
    lab.wait_note(owner.script, 0, containing=job_id)
    assert owner.key == team.astra.key, "exact duty matching"

    def step(who, tool, **meaning):
        answer = who.door.do(tool, job=job_id, **meaning)
        assert answer.status == 200, answer
        before = (office.facts(job_id), record(office, job_id)["events"])
        restart(office, lab)
        after = (office.facts(job_id), record(office, job_id)["events"])
        # (a delivery under way at the crash is settled by the restart: that is news, at the end of the record)
        assert after[0] == before[0] and after[1][:len(before[1])] == before[1], f"{tool} {meaning} did not survive the crash"

    step(owner, "answer_work", answer="accept")
    step(owner, "update_work", state="working")
    step(owner, "update_work", state="waiting", waiting=("agent", vega.key, "the survey"))
    step(owner, "update_work", state="working")
    step(owner, "update_work", state="review", result="All looked at")
    reviewer = team.by_key(val(office.job(job_id), "reviewer"))
    step(reviewer, "update_work", state="done", result="All looked at and checked")
    seqs = [event["seq"] for event in office.events(job_id)]
    assert val(office.job(job_id), "state") == "done" and seqs == sorted(set(seqs))
