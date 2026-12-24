"""The story the organization layer exists for, told by real OpenClaw and Hermes agents (needs the integrated build).

Plumbing (OpenClaw) asks Engineering (Hermes) to check a plan. They are invited, talk, one waits on the other, a file
really moves, another agent reviews, a person approves, it is done. Then how coworkers misbehave: they decline, ask, hand
over, ignore the instructions, answer with a broken block or try what only a person may do.

Run: tests/tools/org-lab.sh test story
"""

import hashlib
import json
import time
import uuid

import pytest

from orglab.office import MOVES, Stream, kind, many, one, parties, until, val
from orglab.team import DUTY, ENGINEERING, LIMITS, PLUMBING, Team

PLAN = ("Riser plan, sheet 3\n" + "\n".join(f"node {n}: {40 + n % 7} mm, slope {n % 5} %" for n in range(400)) + "\n").encode()


def word():
    """A word no other test uses, so a note, a job or a step can be recognised by it."""
    return "RISER" + uuid.uuid4().hex[:8].upper()


def job_state(office, job_id, *states, timeout=90):
    return until(f"{job_id} to be {' or '.join(states)}",
                 lambda: (lambda job: job if val(job, "state") in states else None)(office.job(job_id)), timeout)


def path_of(office, job_id):
    """The states a job went through, from its recorded events."""
    states = []
    for event in office.events(job_id):
        data = event.get("data") or event
        state = data.get("to") if isinstance(data.get("to"), str) else (data.get("job") or {}).get("state")
        if event.get("type") == "org.job" and state and (not states or states[-1] != state):
            states.append(state)
    return states


def job_of(office, title):
    """The one job with this title."""
    rows = [row for row in many(office.get("jobs"), "jobs") if row.get("title") == title]
    assert len(rows) < 2, f"{len(rows)} jobs with the title {title}"
    return rows[0] if rows else None


def new_job(office, team, tag, to=None, **more):
    target = {"to_agent": to.key} if to else {"to_branch": ENGINEERING}
    reply = office.request(title=f"Check {tag}", goal=f"Check the plan {tag}", done_when="Every node was looked at", **target, **more)
    assert reply.status in (200, 201), reply
    return one(reply.body, "job")["id"]


# ── before anybody is invited ──
def test_1_nobody_is_contacted_before_an_invitation(office, lab):
    crew = Team(office, lab)
    crew.seat()
    crew.policy()
    for worker in crew.all:
        assert crew.state(worker) == "not_invited"
    reply = office.request(title="Too early", goal="Nobody works here yet", done_when="never", to_agent=crew.vega.key)
    posted = office.say("Is anybody there?", to=crew.main.key)
    time.sleep(8)
    assert lab.asked(notes=False) == [], "an agent's model was called although nobody was invited"
    assert not [row for row in office.deliveries() if row["state"] in ("sending", "delivered")]
    if reply.status in (200, 201):   # (kept for a person instead of refused: then no agent owns it)
        job = one(reply.body, "job")
        assert val(job, "owner") in (None, ""), "a job was given to somebody who is not ready"
        assert office.move(job["id"], "cancelled", reason="only a test").status == 200
    else:
        assert reply.status in (403, 409), reply
    assert posted.status in (200, 201, 403, 409), posted


def test_2_orientation_needs_the_right_answer(office, lab):
    """A wrong code twice: needs_attention with a reason a person can read. A good answer afterwards: ready."""
    crew = Team(office, lab)
    wrong = {"say": "Hello!", "when": "confirm_orientation",
             "actions": [{"do": "confirm_orientation", "code": "wrong-code", "role": "King", "lead": "Nobody"}]}
    lab.script("vega", wrong, wrong, wrong, replace=True)
    assert office.invite(crew.vega.key).status in (200, 201, 202)
    until("Vega to need attention", lambda: crew.state(crew.vega) == "needs_attention", timeout=120)
    asked = [row for row in lab.asked("vega") if row["first"]]
    assert len(asked) == 2, f"one invitation and one correction were due, {len(asked)} notes came"
    member = json.dumps(office.member(crew.vega.key))
    assert "code" in member.lower() or "role" in member.lower(), f"no reason is shown: {member}"
    lab.script("vega", *crew.confirmations(crew.vega), replace=True)
    reply = office.offer("resend", [("POST", f"invites/{crew.vega.key}/resend", {})])
    assert reply.status in (200, 202), reply
    until("Vega to be ready", lambda: crew.state(crew.vega) == "ready", timeout=120)


# ── the story ──
def test_3_the_plan_check(office, lab, team):
    tag = word()
    title = f"Check riser plan {tag}"
    main, astra = team.main, team.astra
    page = Stream(office, "story-page-" + tag)
    LIFE.append(Stream(office, "story-life-" + tag, path="/api/office-life/stream"))
    start = lab.seq()

    # Main is asked by a person and asks Engineering, with the plan's file on the way.
    lab.script("main", {"when": tag, "say": "I will ask Engineering.", "actions": [main.door.action(
        "request_work", title=title, goal=f"Look for wrong slopes in {tag}", done_when="Every node was looked at",
        to_branch=ENGINEERING, duty=DUTY)]})
    # Astra accepts, starts, and cannot go on without a word from Main.
    lab.script("astra", {"when": tag, "say": f"Which standard applies to {tag}?", "actions": [
        astra.door.action("answer_work", job="$JOB", answer="accept", version="$VERSION"),
        astra.door.action("update_work", job="$JOB", state="working"),
        astra.door.action("send_message", to=main.key, text=f"Which standard applies to {tag}, old or new?"),
        astra.door.action("update_work", job="$JOB", state="waiting", waiting=("agent", main.key, "Which standard applies"))]})
    assert office.say(f"Please have Engineering check the riser plan {tag}.", to=main.key).status in (200, 201)
    job = until("the request", lambda: job_of(office, title), timeout=90)
    job_id = job["id"]
    assert val(office.job(job_id), "from_branch") == PLUMBING and val(job, "to_branch") == ENGINEERING
    waiting = job_state(office, job_id, "waiting")
    assert val(waiting, "owner") == astra.key, "the duty's holder is the one owner"
    assert (val(waiting, "waiting_kind"), val(waiting, "waiting_on")) == ("agent", main.key)

    # Main shares the real file (its own door) and answers; only then is Astra woken again.
    shared = main.door.do("share_file", job=job_id, name="riser-plan.txt", content=PLAN.decode())
    assert shared.status in (200, 201), shared
    asked_main = lab.wait_note("main", start, containing=f"Which standard applies to {tag}")
    assert "coworker" in asked_main["text"].lower(), "Main must be told that a coworker is asking, not the owner"
    before_answer = lab.seq()
    lab.script("astra", {"when": "new standard", "say": "Thank you.", "actions": [
        astra.door.action("update_work", job=job_id, state="working")]})
    told = main.door.do("send_message", to=astra.key, text=f"The new standard, for all of {tag}.")
    assert told.status in (200, 201), told
    lab.wait_note("astra", before_answer, containing="new standard")
    job_state(office, job_id, "working")

    # The file Astra opens is the file Main shared, byte for byte.
    listed = [row for row in office.files(job_id) if row.get("name") == "riser-plan.txt"]
    assert len(listed) == 1 and listed[0]["size"] == len(PLAN)
    assert listed[0].get("sha256", hashlib.sha256(PLAN).hexdigest()) == hashlib.sha256(PLAN).hexdigest()
    assert office.file_bytes(listed[0]["id"]) == PLAN, "a person opens another file than the one shared"
    got = astra.door.do("get_file", file=listed[0]["id"])
    assert got.status == 200, got
    assert PLAN in got.raw or PLAN.decode() in json.dumps(got.body, ensure_ascii=False).replace("\\n", "\n"), "the file arrived changed"

    # Astra asks for a review. It cannot be its own reviewer.
    done = astra.door.do("update_work", job=job_id, state="review", result="Node 12 has the wrong slope; the rest is right.")
    assert done.status == 200, done
    review = job_state(office, job_id, "review")
    reviewer = val(review, "reviewer")
    assert reviewer and reviewer != astra.key and reviewer in {w.key for w in team.all if w.branch == ENGINEERING}
    himself = astra.door.do("update_work", job=job_id, state="done", result="I checked my own work.")
    assert himself.status in (403, 409), f"the owner finished its own review: {himself}"
    checker = team.by_key(reviewer)
    lab.wait_note(checker.script, before_answer, containing=tag)

    # The reviewer wants a person's OK first; an agent cannot give it.
    asked = checker.door.do("ask_person", job=job_id, title=f"Release {tag}?", detail="One slope is wrong. Release the list?")
    assert asked.status in (200, 201), asked
    approval = until("the question for a person", lambda: office.approvals(job_id), timeout=20)[0]
    assert approval["state"] == "open" and val(approval, "asked_by") == reviewer
    for someone in (astra, checker):
        no = someone.door.office.send("POST", f"/api/org/approvals/{approval['id']}", {"approved": True, "note": "ok"})
        assert no.status in (401, 403), f"{someone.name} answered a question for a person: {no}"
    assert office.approvals(job_id)[0]["state"] == "open"
    before_ok = lab.seq()
    lab.script(checker.script, {"when": tag, "say": "Released.", "actions": [checker.door.action(
        "update_work", job=job_id, state="done", result="Checked: node 12 has the wrong slope, the rest is right.")]})
    assert office.answer(approval["id"], True, "Yes, release it.").status == 200
    lab.wait_note(checker.script, before_ok, containing=tag)
    final = job_state(office, job_id, "done")
    assert val(final, "result") and val(final, "closed")

    # What the record says is what happened, in order, and every open page saw the same.
    states = path_of(office, job_id)
    assert states == ["requested", "accepted", "working", "waiting", "working", "review", "done"], states
    for before, after in zip(states, states[1:]):
        assert after in MOVES[before]
    numbers = [event["seq"] for event in office.events(job_id)]
    assert numbers == sorted(set(numbers))
    page.wait(lambda f: kind(f) == "org.job" and job_id in json.dumps(f) and '"done"' in json.dumps(f), timeout=10)
    seen = [f["seq"] for f in page.frames if "seq" in f]
    assert seen == sorted(set(seen))
    page.close()
    # Nobody was woken more often than the story needs: Main twice, Astra three
    # times, the reviewer twice, the result for Main, one question where the job stands (the reviewer first says nothing), and
    # one to spare.
    wakes = {w.name: len([r for r in lab.asked(w.script, start) if r["first"]]) for w in team.all}
    assert sum(wakes.values()) <= 10, f"too many turns for one job: {wakes}"


LIFE = []     # the office page's own stream during the story above


def test_4_office_life_shows_only_what_was_recorded(office):
    """The visuals' events of the story above, as an open office page got them: there, tied to their job, and without a word of
    what was said. (Needs the visuals area in the build.)"""
    assert LIFE, "the story above did not run"
    LIFE[0].close()
    work = [frame["event"] for frame in LIFE[0].frames if str(kind(frame)).startswith("work.")]
    kinds = {row["type"] for row in work}
    assert {"work.request", "work.accept", "work.wait", "work.wait.end", "work.review", "work.done"} <= kinds, kinds
    text = json.dumps(work)
    assert "Which standard" not in text and "wrong slope" not in text, "Office life carries message text"
    known = {row["id"] for row in many(office.get("jobs"), "jobs")}
    assert all(row.get("job") in known for row in work), "a visual without its job"


@pytest.mark.parametrize("who", ["nova", "clara"])
def test_5_agents_connected_other_ways_work_here_too(office, lab, team, who):
    """Not every agent comes through the provider layer: Nova is a Hermes on its API server, Clara an agent of the office's own
    Claude Code provider. Both are in the roster and can be invited, so the office must reach them: each finishes a job."""
    worker, tag = getattr(team, who), word()
    if team.state(worker) != "ready":
        team.hire(worker)
    lab.script(who, {"when": tag, "say": f"Done with {tag}.", "actions": [
        worker.door.action("answer_work", job="$JOB", answer="accept", version="$VERSION"),
        worker.door.action("update_work", job="$JOB", state="working"),
        worker.door.action("update_work", job="$JOB", state="done", result=f"{tag} was looked at by {worker.name}")]})
    mark = lab.seq()
    job_id = new_job(office, team, tag, to=worker)
    job = job_state(office, job_id, "done")
    assert val(job, "owner") == worker.key and val(job, "result") == f"{tag} was looked at by {worker.name}"
    assert path_of(office, job_id) == ["requested", "accepted", "working", "done"]
    until("the delivery to be settled", lambda: [d for d in office.deliveries(worker.key) if d.get("job") == job_id and d["state"] == "delivered"], timeout=30)
    assert len([row for row in lab.asked(who, mark) if row["first"]]) == 1


# ── how coworkers answer ──
def test_decline_with_a_reason(office, lab, team):
    tag, vega = word(), team.vega
    lab.script("vega", {"when": tag, "say": "Not this week.", "actions": [
        vega.door.action("answer_work", job="$JOB", answer="decline", reason="I have no survey data", version="$VERSION")]})
    job_id = new_job(office, team, tag, to=vega)
    job_state(office, job_id, "declined")
    assert "no survey data" in json.dumps(office.events(job_id)) + json.dumps(office.job(job_id))


def test_decline_without_a_reason_changes_nothing(office, lab, team):
    job_id = new_job(office, team, word(), to=team.vega)
    lab.wait_note("vega", 0, containing=job_id)
    args = {k: v for k, v in team.vega.door.named("answer_work", job=job_id, answer="decline", reason="x").items() if v != "x"}
    reply = team.vega.door.http("answer_work", args)
    assert reply.status in (400, 409, 422), reply
    assert val(office.job(job_id), "state") == "requested"
    office.move(job_id, "cancelled", reason="only a test")


def test_ask_a_coworker_before_accepting(office, lab, team):
    """A question is not an answer: the job stays requested, the one who asked for it is woken, and so is the answer's reader."""
    tag, vega, main, mark = word(), team.vega, team.main, lab.seq()
    lab.script("vega", {"when": tag, "say": "", "actions": [
        vega.door.action("answer_work", job="$JOB", answer="ask", reason=f"Which floor is {tag} on?", version="$VERSION")]})
    asked = main.door.do("request_work", title=f"Check {tag}", goal="Look at it", done_when="Seen", to_agent=vega.key)
    assert asked.status in (200, 201), asked
    job_id = until("the request", lambda: job_of(office, f"Check {tag}"), timeout=20)["id"]
    note = lab.wait_note("main", mark, containing=f"Which floor is {tag} on?")
    assert job_id in note["text"], "the question does not say which job it is about"
    assert val(office.job(job_id), "state") == "requested"
    mark = lab.seq()
    told = main.door.do("send_message", to=vega.key, job=job_id, text="The third floor.")
    assert told.status in (200, 201), told
    lab.wait_note("vega", mark, containing="The third floor.")
    office.move(job_id, "cancelled", reason="only a test")


def test_ask_a_person_before_accepting(office, lab, team):
    """The person finds the question on the job's page or among what needs them, and the answer wakes the one who asked."""
    tag, vega = word(), team.vega
    question = f"Which floor is {tag} on?"
    lab.script("vega", {"when": tag, "say": "", "actions": [
        vega.door.action("answer_work", job="$JOB", answer="ask", reason=question, version="$VERSION")]})
    job_id = new_job(office, team, tag, to=vega)
    until("the question to reach a person", lambda: _open_question(office, job_id, question) or _thread_with(office, job_id, question), timeout=60)
    assert val(office.job(job_id), "state") == "requested"
    mark, waiting = lab.seq(), _open_question(office, job_id, question)
    if waiting:
        assert office.answer(waiting["id"], True, "The third floor.").status == 200
    else:
        assert office.say("The third floor.", thread=_thread_with(office, job_id, question)).status in (200, 201)
    lab.wait_note("vega", mark, containing="The third floor.")
    office.move(job_id, "cancelled", reason="only a test")


def _open_question(office, job_id, text):
    return next((row for row in office.approvals(job_id) if text in json.dumps(row, ensure_ascii=False)), None)


def _thread_with(office, job_id, text):
    job = office.job(job_id)
    for row in many(office.get("threads"), "threads"):
        if row.get("job") == job_id or row["id"] == job.get("thread"):
            if text in json.dumps(office.get("threads/" + row["id"]), ensure_ascii=False):
                return row["id"]
    return None


def test_hand_off_moves_the_owner_only_when_accepted(office, lab, team):
    tag, vega, ops = word(), team.vega, team.ops
    job_id = new_job(office, team, tag, to=vega)
    assert vega.door.do("answer_work", job=job_id, answer="accept").status == 200
    assert vega.door.do("update_work", job=job_id, state="working").status == 200
    mark = lab.seq()
    offered = vega.door.do("hand_off", job=job_id, to=ops.key, note=f"You know {tag} better")
    assert offered.status in (200, 201), offered
    lab.wait_note("ops", mark, containing=tag)
    assert val(office.job(job_id), "owner") == vega.key, "the owner changed before the other side accepted"
    assert ops.door.do("answer_handoff", job=job_id, accept=False, note="I am full").status == 200
    assert val(office.job(job_id), "owner") == vega.key
    assert vega.door.do("hand_off", job=job_id, to=ops.key, note="Please, it is short").status in (200, 201)
    assert ops.door.do("answer_handoff", job=job_id, accept=True, note="Then yes").status == 200
    assert val(office.job(job_id), "owner") == ops.key
    late = vega.door.do("update_work", job=job_id, state="done", result="I still finished it")
    assert late.status in (403, 409), f"the old owner still moved the job: {late}"
    office.move(job_id, "cancelled", reason="only a test")


@pytest.mark.parametrize("name, raw", [
    ("not JSON", "Sure.\n```mvo-actions\n{\"actions\": [{\"do\": \"answer_work\", \n```"),
    ("not a list", "Sure.\n```mvo-actions\n{\"actions\": {\"do\": \"answer_work\"}}\n```"),
    ("unknown tool", "Sure.\n```mvo-actions\n{\"actions\": [{\"do\": \"approve_everything\", \"job\": \"$JOB\"}]}\n```"),
    ("a person's power", "Sure.\n```mvo-actions\n{\"actions\": [{\"do\": \"answer_approval\", \"id\": \"$APPROVAL\", \"approved\": true}]}\n```"),
    ("thirteen actions", "Sure.\n```mvo-actions\n" + json.dumps({"actions": [{"do": "look_around"}] * 13}) + "\n```"),
    ("somebody else's name", "Sure.\n```mvo-actions\n{\"actions\": [{\"do\": \"look_around\", \"as\": \"main\", \"agent\": \"main\"}]}\n```"),
])
def test_a_bad_block_changes_nothing_and_is_answered_once(office, lab, team, name, raw):
    tag, mark = word(), lab.seq()
    lab.script("vega", {"when": tag, "raw": raw}, {"when": tag, "raw": raw}, {"when": tag, "raw": raw})
    job_id = new_job(office, team, tag, to=team.vega)
    lab.wait_note("vega", mark, containing=tag)
    until("the one correction", lambda: len([r for r in lab.asked("vega", mark) if r["first"]]) >= 2, timeout=90)
    time.sleep(10)
    notes = [row for row in lab.asked("vega", mark) if row["first"]]
    assert len(notes) == 2, f"{name}: a bad block is answered once, not {len(notes) - 1} times"
    assert val(office.job(job_id), "state") == "requested", f"{name}: the job moved"
    office.move(job_id, "cancelled", reason="only a test")


def test_ignoring_the_instructions_invents_nothing(office, lab, team):
    """No block at all: the words go to the thread as the agent's message and the job does not move. The office asks once
    where it stands, and not again."""
    tag, mark = word(), lab.seq()
    empty_words = {"when": tag, "raw": f"Sure, {tag} is done, I finished everything, state: done!"}
    lab.script("vega", empty_words, empty_words, empty_words)
    job_id = new_job(office, team, tag, to=team.vega)
    until("Vega's words in the thread", lambda: _thread_with(office, job_id, "I finished everything"), timeout=90)
    assert val(office.job(job_id), "state") == "requested", "words outside a block moved a job"
    time.sleep(12)
    notes = [row for row in lab.asked("vega", mark) if row["first"]]
    assert len(notes) == 2, f"one job note and one question where it stands were due, {len(notes)} notes came"
    assert val(office.job(job_id), "state") == "requested"
    office.move(job_id, "cancelled", reason="only a test")


def test_two_agents_do_not_talk_for_ever(office, lab, team):
    """Ops and Main answer every note with a new question for the other: the office stops it and a person hears of it."""
    ops, main, limit = team.ops, team.main, 4
    for branch in (PLUMBING, ENGINEERING):
        assert office.set_branch(branch, limits={**LIMITS, "turnsPerThread": limit}).status == 200
    mark = lab.seq()
    try:
        for worker, other in ((ops, main), (main, ops)):
            lab.script(worker.script, *[{"say": "", "actions": [worker.door.action(
                "send_message", to=other.key, text=f"And what about pipe {n} of {word()}?")]} for n in range(40)])
        assert ops.door.do("send_message", to=main.key, text="Shall we talk about pipes?").status in (200, 201)
        time.sleep(45)
        turns = [row for row in lab.asked(None, mark) if row["first"]]
        assert 1 <= len(turns) <= limit + 1, f"{len(turns)} turns although {limit} are allowed"
        time.sleep(10)
        assert len([row for row in lab.asked(None, mark) if row["first"]]) == len(turns), "the talk went on"
        thread = next(row["id"] for row in many(office.get("threads"), "threads") if parties(row) == {ops.key, main.key})
        needs = [json.dumps(office.get(route)) for route in ("overview", "state")]
        assert any(thread in text for text in needs), "no person is told that the talk was stopped"
    finally:
        for worker in (ops, main):
            lab.script(worker.script, replace=True)
        team.policy()


def test_three_ways_to_act_are_equal(office, lab, team):
    """The same request over MCP, HTTP and a reply block: the same checks, and jobs that differ in nothing but their ids."""
    main, made = team.main, {}
    for way in ("http", "mcp", "reply"):
        title = f"Same thing {way} {word()}"
        args = main.door.named("request_work", title=title, goal="The same goal", done_when="Always the same",
                               to_branch=ENGINEERING, duty=DUTY)
        if way == "http":
            assert main.door.http("request_work", args).status in (200, 201)
        elif way == "mcp":
            refused, answer = main.door.mcp("request_work", args)
            assert not refused, answer
        else:
            lab.script("main", {"when": title, "say": "Of course.", "actions": [{"do": "request_work", **args}]})
            assert office.say(f"Ask for it please: {title}", to=main.key).status in (200, 201)
        job = until(f"the job made by {way}", lambda: job_of(office, title), timeout=90)
        made[way] = {name: val(job, name) for name in ("goal", "done_when", "from_kind", "from_id", "from_branch", "to_branch", "owner")}
        office.move(job["id"], "cancelled", reason="only a test")
    assert made["http"] == made["mcp"] == made["reply"], made
    bad = {**main.door.named("request_work", title="x", goal="y", done_when="z", to_branch="NO_SUCH_BRANCH")}
    http_answer = main.door.http("request_work", bad)
    refused, mcp_answer = main.door.mcp("request_work", bad)
    assert http_answer.status in (400, 404) and refused
    assert http_answer.message and http_answer.message in json.dumps(mcp_answer, ensure_ascii=False), (http_answer, mcp_answer)


def test_a_person_sees_the_whole_company(office, team):
    overview = json.dumps(office.get("overview"))
    assert PLUMBING in overview and ENGINEERING in overview
    assert office.get("catchup", since=0)


def test_z_every_note_says_how_to_act(lab, team):
    """Contract 8: every note says how to answer, and the reply block needs nothing installed. An agent whom a person asks in a
    direct message to get something done by another branch must learn from that note how to do it. (Runs last: it reads
    every note of this suite.)"""
    team.office.say("Could you get this checked by Engineering, please?", to=team.main.key)
    lab.wait_note("main", 0, containing="Could you get this checked")
    silent = [row for row in lab.asked() if row["first"] and "mvo-actions" not in row["text"]]
    assert not silent, f"{len(silent)} notes never say how to act, for example:\n{silent[-1]['text'][-900:]}"
