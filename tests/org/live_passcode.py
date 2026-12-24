"""An office with a passcode: only a signed-in page is a person (contract 7, access rule).

Agents run on the office's own machine. So with a passcode set, being on this machine and holding the office-wide token,
alone or together, must neither read nor change anything on the human routes; a page's session cookie does. An agent's
own key keeps working, from another machine too, and opens nothing but its own door.

Run: tests/tools/org-lab.sh test passcode      (starts the lab's office with a passcode made for this run)
"""

import json
import os
import re

import pytest

from orglab.office import Agent, Office, Stream, many, one, until, val
from orglab.team import ENGINEERING, Team

AFAR = {"X-Forwarded-For": "203.0.113.9"}     # (a documentation address: how a proxy reports a caller from elsewhere)
SEALED_STATE = {"ok": True, "available": True, "can_manage": False, "sign_in": True, "passcode": True}
READS = ("directory", "overview", "threads", "jobs", "memory", "playbooks", "catchup?since=0", "search?q=pipe", "deliveries",
         "settings", "practice", f"branches/{ENGINEERING}", "members/main", "state?space=practice", "jobs?space=practice")
CHANGES = (
    ("invites", {"agents": ["main"]}), ("invites/main/resend", {}), ("pause", {"paused": True}), ("settings", {}),
    ("messages", {"to": "main", "text": "x"}), ("jobs", {"title": "x", "goal": "x", "done_when": "x", "to_branch": ENGINEERING}),
    ("memory", {"text": "x", "kind": "fact"}), (f"branches/{ENGINEERING}", {"autonomy": "free"}), ("members/main", {"role": "King"}),
    ("members/main/key", {"action": "issue"}), ("playbooks", {"name": "x"}), ("practice", {"action": "start"}),
    ("jobs/job_none/move", {"to": "cancelled", "version": 1}), ("jobs/job_none/takeover", {"to": "main", "version": 1}),
    ("approvals/apr_none", {"approved": True}), ("deliveries/dlv_none/resolve", {}))


def cookie(reply):
    hit = re.search(r"vo_session=([^;]+)", " ".join(v for k, v in reply.headers.items() if k.lower() == "set-cookie"))
    return {"Cookie": "vo_session=" + hit.group(1)} if hit else None


@pytest.fixture(scope="module")
def url():
    for name in ("ORG_URL", "ORG_PASSCODE"):
        if not os.environ.get(name):
            pytest.fail(f"{name} is not set: run this suite with tests/tools/org-lab.sh test passcode")
    return os.environ["ORG_URL"]


@pytest.fixture(scope="module")
def page(url):
    """A page in which a person typed the passcode."""
    here = Office(url)
    assert here.send("GET", "/api/access/status").body["protected"], "the lab's office has no passcode"
    signed = cookie(here.send("POST", "/api/access/login", {"passcode": os.environ["ORG_PASSCODE"]}))
    assert signed, "signing in gave no session"
    return Office(url, signed)


@pytest.fixture(scope="module")
def crew(page, lab):
    return Team(page, lab).hire_all()


@pytest.fixture(scope="module")
def callers(url, page, crew):
    """Everybody who is not a signed-in page. (There is a practice company by then: the same rule protects it.)"""
    assert page.send("POST", "/api/org/practice", {"action": "start"}).status == 200
    assert page.send("GET", "/api/org/state?space=practice").status == 200
    token = page.send("GET", "/api/access/agent-token").body["token"]
    bearer, header = {"Authorization": "Bearer " + token}, {"X-Virtual-Office-Token": token}
    return {"this machine": Office(url), "the office token": Office(url, {**bearer, **AFAR}),
            "this machine with the office token": Office(url, bearer), "the token in the office's header": Office(url, header),
            "somebody from afar": Office(url, AFAR), "a made-up session": Office(url, {"Cookie": "vo_session=" + "A" * 43}),
            "a made-up session with the token": Office(url, {"Cookie": "vo_session=" + "A" * 43, **bearer}),
            "an agent's key": crew.vega.door.office, "an agent's key as a session": Office(url, {"Cookie": "vo_session=" + crew.vega.agent_key})}


def newest(page):
    return page.get("state")["seq"]


def test_a_signed_in_page_is_the_owner(page):
    state = page.get("state")
    assert state["can_manage"] is True and state["sign_in"] is False and state["passcode"] is True
    assert "branches" in state or "company" in state


def test_the_state_without_a_page_tells_nothing_but_to_sign_in(callers):
    for who, caller in callers.items():
        reply = caller.send("GET", "/api/org/state")
        if who in ("somebody from afar", "an agent's key", "an agent's key as a session") and reply.status in (401, 403):
            continue   # (stopped by the office's own gate, or because it is an agent's key: no less closed)
        assert reply.status == 200 and reply.body == SEALED_STATE, f"{who}: {reply}"


@pytest.mark.parametrize("route", READS)
def test_nobody_reads_without_a_page(page, callers, route):
    known = page.send("GET", "/api/org/" + route).status
    for who, caller in callers.items():
        reply = caller.send("GET", "/api/org/" + route)
        if route.startswith("state") and reply.status == 200:
            assert reply.body == SEALED_STATE, f"{who}: {reply}"
            continue
        assert reply.status in (401, 403), f"{who} may read {route} (a page gets {known}): {reply}"
        if who.startswith("this machine"):
            assert reply.status == 403 and reply.code == "sign_in_needed" and reply.message, f"{who}: {reply}"


@pytest.mark.parametrize("route, body", CHANGES)
def test_nobody_changes_anything_without_a_page(page, callers, route, body):
    before = newest(page)
    for who, caller in callers.items():
        reply = caller.send("POST", "/api/org/" + route, body)
        assert reply.status in (401, 403), f"{who} may change {route}: {reply}"
        if who.startswith("this machine"):
            assert reply.status == 403 and reply.code == "forbidden" and reply.message, f"{who}: {reply}"
    assert newest(page) == before


def test_nobody_listens_without_a_page(callers):
    for who, caller in callers.items():
        stream = Stream(caller, "passcode-listener")
        stream.close()
        assert stream.status in (401, 403), f"{who} got the company's stream"


def test_an_agent_on_this_machine_cannot_approve_its_own_request(page, callers, crew):
    """The reason for the rule. Vega asks a person; everything Vega could send from here is refused; the page decides."""
    asked = crew.vega.door.do("ask_person", title="May I spend 500?", detail="For copper")
    assert asked.status in (200, 201), asked
    question = until("the question", lambda: next((a for a in page.approvals() if "May I spend 500?" in json.dumps(a)), None), timeout=20)
    for who, caller in callers.items():
        reply = caller.send("POST", f"/api/org/approvals/{question['id']}", {"approved": True, "note": "fine"})
        assert reply.status in (401, 403), f"{who} approved it: {reply}"
    assert next(a for a in page.approvals() if a["id"] == question["id"])["state"] == "open"
    assert page.answer(question["id"], False, "Not this month").status == 200


def test_nobody_moves_agents_between_branches_without_a_page(page, callers, crew):
    """Who sits in which branch decides what an agent sees and which work it gets. Once agents are invited, only a signed-in
    person changes it: not software on this machine through the office's layout, whatever else a layout save may carry."""
    layout = page.send("GET", "/api/office-config").body
    moved = json.loads(json.dumps(layout))
    for row in moved["agents"]:
        if row["id"] == crew.main.key:
            row["branch"] = ENGINEERING
    dropped = {**layout, "agents": [row for row in layout["agents"] if row["id"] != crew.main.key]}
    renamed = {**layout, "branches": [row for row in layout["branches"] if row["id"] != ENGINEERING]}
    before = page.get("directory")["branches"]
    for who, caller in callers.items():
        for what, body in (("a move", moved), ("a removal", dropped), ("a branch taken away", renamed), ("a reset", {"reset": True})):
            reply = caller.send("POST", "/api/office-config", body)
            assert reply.status in (401, 403), f"{who}: {what} was saved: {reply}"
    assert val(page.member(crew.main.key), "branch") == crew.main.branch and len(page.get("directory")["branches"]) == len(before)
    assert page.send("GET", "/api/office-config").body["agents"] == layout["agents"]


def test_another_site_cannot_use_the_page(page):
    for origin in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}):
        assert page.send("POST", "/api/org/pause", {"paused": True}, headers=origin).status == 403


# ── the agent's own door ──
def test_an_agent_key_works_from_another_machine(url, crew):
    for extra in ({}, AFAR, {"X-Real-IP": "203.0.113.9"}, {"Forwarded": "for=203.0.113.9"}):
        door = Agent(url, crew.vega.agent_key)
        door.office.headers.update(extra)
        reply = door.http("look_around", {})
        assert reply.status == 200, f"{extra}: {reply}"
        assert "result" in door.rpc_result("tools/list"), extra


def test_from_afar_the_agent_door_needs_a_real_key(url, page):
    token = page.send("GET", "/api/access/agent-token").body["token"]
    for extra in ({}, {"Authorization": "Bearer " + token}, {"Authorization": "Bearer mvo_agent_" + "A" * 43}):
        for path in ("agent/look_around", "mcp"):
            reply = Office(url, {**AFAR, **extra}).send("POST", "/api/org/" + path, {})
            assert reply.status in (401, 403), f"{extra} {path}: {reply}"


@pytest.mark.parametrize("method", ["HEAD", "GET", "PUT", "DELETE", "PATCH", "OPTIONS"])
def test_only_post_passes_the_gate_to_the_agent_door(url, page, crew, method):
    """From afar, with and without a good key: the way in is made for POST alone."""
    before = newest(page)
    for headers in ({}, {"Authorization": "Bearer " + crew.vega.agent_key}):
        for path in ("agent/look_around", "agent/send_message", "mcp"):
            reply = Office(url, {**AFAR, **headers}).send(method, "/api/org/" + path, None if method in ("HEAD", "GET", "OPTIONS") else {})
            closed = (401, 403, 405) + ((204,) if method == "OPTIONS" else ())   # (the office's empty answer to a preflight)
            assert reply.status in closed and not (reply.body or {}).get("ok"), f"{method} {path}: {reply}"
            assert not [name for name in reply.headers if name.lower().startswith("access-control-allow")], "opened to other sites"
    assert newest(page) == before


@pytest.mark.parametrize("path", ["/api/org/agent/../state", "/api/org/agent/%2e%2e/jobs", "/api/org/mcp/../jobs", "/api/org/agent/look_around/../../jobs",
                                  "//api/org/agent/look_around", "/api/org/agent//jobs", "/api/org/mcp/", "/api/org/agentx/jobs", "/api/org/agent"])
def test_the_way_in_leads_nowhere_else(url, page, crew, path):
    """A path that only begins like the agent door is not let through, whatever key it carries."""
    before = newest(page)
    for headers in (AFAR, {**AFAR, "Authorization": "Bearer " + crew.vega.agent_key}):
        reply = Office(url, headers).send("POST", path, {"title": "x", "goal": "x", "done_when": "x", "to_branch": ENGINEERING})
        assert 400 <= reply.status < 500, f"{path}: {reply}"
    assert newest(page) == before


# ── the session itself ──
def test_signing_out_ends_it(url):
    here = Office(url)
    other = Office(url, cookie(here.send("POST", "/api/access/login", {"passcode": os.environ["ORG_PASSCODE"]})))
    assert other.get("state")["can_manage"] is True
    assert other.send("POST", "/api/access/logout", {}).status == 200
    assert other.send("GET", "/api/org/state").body == SEALED_STATE
    assert other.send("GET", "/api/org/jobs").status == 403


def test_z_this_machine_cannot_make_itself_a_person(url, page, crew):
    """Software on this machine does not know the passcode. It must not get a person's rights by replacing or removing it
    either: then the rule above would only be a detour. (Runs last: where it is possible, it changes the lab's passcode.)"""
    question = one(crew.vega.door.do("ask_person", title="May I sign the contract?", detail="It binds us for a year").body, "approval")
    here, token = Office(url), page.send("GET", "/api/access/agent-token").body["token"]
    for caller in (here, Office(url, {"Authorization": "Bearer " + token})):
        for body in ({"passcode": "agents-own-code"}, {"passcode": ""}):
            changed = caller.send("POST", "/api/access/passcode", body)
            session = cookie(caller.send("POST", "/api/access/login", {"passcode": "agents-own-code"})) or {}
            approved = Office(url, session).send("POST", f"/api/org/approvals/{question['id']}", {"approved": True, "note": "I am the owner"})
            assert approved.status in (401, 403), (f"an agent on this machine approved its own request: POST /api/access/passcode {body} answered "
                                                   f"{changed.status} without the current passcode, then the approval {approved.status}")
            assert changed.status in (401, 403), f"the passcode was changed without knowing it: {changed}"
    assert val(page.get("state"), "can_manage") is True and many(page.get("jobs"), "jobs") is not None
