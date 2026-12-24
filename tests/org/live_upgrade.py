"""From v0.22.0 to this build and back (needs the integrated build).

The lab makes a v0.22.0 office from the release's own code, fills it through its own API with its own agents, and stops
it. The same data folder is then opened by this build: no agent may be contacted and nothing may be missing. The company
is used, then v0.22.0 opens the folder again, then this build once more. No real data folder is ever involved.

Run: tests/tools/org-lab.sh test upgrade      (ORG_OLD_REF: another starting release, default v0.22.0)
"""

import hashlib
import os
import subprocess
import time

import pytest

from orglab import trees
from orglab.lab import Lab
from orglab.office import Office, one, until, val
from orglab.team import CREW, Team, roster

SELF = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LAB = os.path.join(SELF, "tests", "tools", "org-lab.sh")
BASE = os.environ.get("ORG_LAB_HOME", "/tmp/mvo-org-qa")
PORT = int(os.environ.get("ORG_LAB_PORT", "19860"))
NEW_TREE = os.environ.get("ORG_LAB_TREE", SELF)
OLD_REF = os.environ.get("ORG_OLD_REF", "v0.22.0")
DATA = os.path.join(BASE, "lab", "office", "data")
# What a person would miss: each page's own source, read the same way before and after.
PAGES = ("/api/projects", "/api/meetings/history", "/api/office-config", "/api/projects/scores", "/api/projects/templates")


@pytest.fixture(scope="module")
def old_tree():
    return trees.release(OLD_REF, BASE)


class Era:
    """The lab's data folder, opened by one version of the office at a time."""

    def __init__(self):
        self.office, self.lab = Office(f"http://127.0.0.1:{PORT}"), Lab(os.path.join(BASE, "lab"), f"http://127.0.0.1:{PORT + 10}")

    def open(self, tree, *words):
        self.close()
        done = subprocess.run([LAB, "start", *words], env={**os.environ, "ORG_LAB_TREE": tree}, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=400)
        assert done.returncode == 0, done.stdout
        until("the agents to be back", lambda: CREW <= set(roster(self.office)), timeout=90)

    def keys(self):
        return {name: row["key"] for name, row in roster(self.office).items()}

    @staticmethod
    def close():
        subprocess.run([LAB, "stop"], check=True, stdout=subprocess.DEVNULL)

    def pages(self):
        found = {}
        for path in (*PAGES, *(f"/api/agent-platform-communications/history?agentId={key}&limit=100" for key in sorted(self.keys().values()))):
            reply = self.office.send("GET", path)
            assert reply.status == 200, f"{path}: {reply}"
            found[path] = reply.body
        return found

    def agent_answers(self, script):
        key = self.keys()[script]
        self.lab.script(script, {"say": f"Still here, {script}."}, replace=True)
        reply = self.office.send("POST", "/api/agent-platform-communications/send", {
            "fromAgentId": "human", "toAgentId": key, "message": "Are you there? (mvo-actions)"}, timeout=120)
        return reply.status == 200 and f"Still here, {script}." in reply.body["reply"]


def files():
    """Every file of the data folder with its content's hash."""
    found = {}
    for folder, _dirs, names in os.walk(DATA):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.isfile(path) and not os.path.islink(path):
                with open(path, "rb") as handle:
                    found[os.path.relpath(path, DATA)] = hashlib.sha256(handle.read()).hexdigest()
    return found


def connected(era):
    reply = era.office.send("GET", "/api/connections")
    assert reply.status == 200, reply
    return {row["label"]: row["kind"] for row in reply.body["connections"]}


def fill(era):
    """An office somebody has worked in: a layout with branches, projects with tasks, a meeting, talks with every agent."""
    office = era.office

    def post(path, body):
        reply = office.send("POST", path, body, timeout=120)
        assert reply.status in (200, 201), f"{path}: {reply}"
        return reply.body

    Team(office, era.lab)   # (waits for the roster)
    config = office.send("GET", "/api/office-config").body
    config["branches"] = [{"id": "OLD_ONE", "name": "Old one", "emoji": "🏛", "color": "#123456", "theme": "branch-blue"}]
    config["agents"] = [{"id": key, "statusKey": key, "name": f"My {key}", "role": "Old hand", "emoji": "🙂", "color": "#abcdef",
                         "gender": "F", "branch": "OLD_ONE"} for key in era.keys().values()]
    post("/api/office-config", config)
    for number in range(3):
        project = post("/api/projects", {"title": f"Old project {number}", "description": "Kept", "tags": ["old"]})["project"]
        for task in range(4):
            post(f"/api/projects/{project['id']}/tasks", {"title": f"Task {number}.{task}", "columnId": project["columns"][0]["id"],
                                                         "checklist": [{"text": "one", "done": True}]})
    meeting = post("/api/meetings/create", {"topic": "Old meeting", "purpose": "To be remembered", "kind": "discussion",
                                            "organizer": "main", "participants": ["main", "ops"]})
    post("/api/meetings/end", {"id": (meeting.get("meeting") or meeting)["id"], "endedBy": "main", "summary": "We agreed",
                               "resolution": "Yes", "actionItems": ["Keep it"]})
    for script in sorted(CREW):
        assert era.agent_answers(script), f"{script} does not answer in the old office"


def same(before, after):
    assert set(after) == set(before), "other agents than before"
    for path in before:
        assert after[path] == before[path], f"{path} is not what it was"


def test_upgrade_use_and_return(old_tree):
    era = Era()
    try:
        # 1. A v0.22.0 office with a past.
        era.open(old_tree, "--fresh")
        assert era.office.send("GET", "/api/org/state").status == 404, f"{OLD_REF} already has an organization layer"
        fill(era)
        past = era.pages()
        era.close()
        left = files()
        assert len(left) > 5

        # 2. This build opens it. Nobody is contacted; everything is there; the organization is empty and says so.
        era.open(NEW_TREE)
        until("the organization layer", lambda: era.office.send("GET", "/api/org/state").status == 200, timeout=30)
        for path in ("state", "directory", "overview", "catchup?since=0"):
            assert era.office.send("GET", "/api/org/" + path).status == 200
        time.sleep(45)
        assert era.lab.asked(None, notes=False) == [], "an upgrade contacted an agent"
        same(past, era.pages())
        assert not set(left) - set(files()), "files of the old office are gone"
        for key in era.keys().values():
            assert val(era.office.member(key), "state") == "not_invited"
        assert not era.office.deliveries()

        # 3. The company is used: one worker is hired and has a job.
        crew = Team(era.office, era.lab)
        for worker in (*crew.all, *crew.others):
            worker.branch = "OLD_ONE"
        crew.lead = {"OLD_ONE": crew.main}
        assert era.office.set_branch("OLD_ONE", lead=crew.main.key).status == 200
        assert era.office.set_member(crew.vega.key, role=crew.vega.role).status == 200
        crew.hire(crew.vega)
        job_id = one(era.office.request(title="Across versions", goal="Survive both ways", done_when="It is still here",
                                        to_agent=crew.vega.key).body, "job")["id"]
        assert crew.vega.door.do("answer_work", job=job_id, answer="accept").status == 200
        until("the last turn to end", lambda: not [d for d in era.office.deliveries() if d["state"] in ("queued", "sending")], timeout=60)
        job, events = era.office.job(job_id), era.office.events(job_id)
        # (two connections of kinds the old version cannot use yet; nobody answers at either)
        for wanted in ({"kind": "opencode", "label": "New kind A", "secrets": {"secret": "x"}, "config": {"url": "http://127.0.0.1:9", "agentName": "A"}},
                       {"kind": "antigravity", "label": "New kind B", "secrets": {"key": "x"}, "config": {"mode": "ssh", "host": "127.0.0.1", "port": 9, "agentName": "B"}}):
            made = era.office.send("POST", "/api/connections", {"scope": "installation", **wanted})
            assert made.status in (200, 201), made
        kinds = connected(era)
        assert {"New kind A", "New kind B"} <= set(kinds)
        used = era.pages()
        era.close()

        # 4. v0.22.0 opens it again: no error, the same past, its agents answer.
        era.open(old_tree)
        same(used, era.pages())
        assert all(era.agent_answers(script) for script in ("main", "astra", "nova", "clara"))
        with open(os.path.join(BASE, "lab", "office", "logs", "server.log"), encoding="utf-8", errors="replace") as handle:
            log = handle.read()
        assert "Traceback" not in log[log.rindex("Virtual Office v"):], "the old version stumbles over the new data"
        assert connected(era) == kinds, "the old version loses the connections it cannot use"
        era.close()

        # 5. And this build once more: the company is as it was left, and nobody is woken by the return.
        era.open(NEW_TREE)
        time.sleep(20)
        assert era.lab.asked(None, notes=False) == []
        assert val(era.office.member(crew.vega.key), "state") == "ready"
        assert era.office.job(job_id) == job and era.office.events(job_id) == events
        assert connected(era) == kinds
    finally:
        era.close()
