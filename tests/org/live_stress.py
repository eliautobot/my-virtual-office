"""A big company for a long day (needs app/office_org of the integrated build; runs on orglab/host.py, not on server.py).

60 agents in 40 branches, 5,000 jobs from request to done, 100,000 events, 20 open pages, then an hour of ordinary office
time run 12 times as fast. Memory, threads, file handles, database size and latency are written to
$ORG_LAB_HOME/stress-report.json and held against LIMITS. Nothing here contacts a provider.

Run: tests/tools/org-lab.sh test stress        (about 12 minutes; ORG_SOAK_MINUTES=180 soaks for three office hours)
"""

import concurrent.futures
import http.client
import json
import os
import signal
import sqlite3
import statistics
import subprocess
import sys
import threading
import time

import pytest

from orglab.hostlab import HostLab
from orglab.lab import Lab
from orglab.office import Office, many, one, until, val

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get("ORG_LAB_HOME", "/tmp/mvo-org-qa")
PORT = int(os.environ.get("ORG_LAB_PORT", "19860"))
TREE = os.environ.get("ORG_LAB_TREE", os.path.dirname(os.path.dirname(HERE)))
REPORT = os.path.join(BASE, "stress-report.json")
AGENTS, BRANCHES, JOBS, EVENTS, PAGES = 60, 40, 5000, 100000, 20
SOAK_SPEED, SOAK_MINUTES = 12, int(os.environ.get("ORG_SOAK_MINUTES", "60"))     # office minutes, 12 to a real one
LIMITS = {
    "rssMb": 450,                # the office process with this whole history
    "rssGrowthMb": 25,           # last tenth of the soak against its second tenth: a leak shows here
    "threadsLeft": 5, "filesLeft": 8,      # above the idle office once every page and caller is gone
    "bytesPerEvent": 4096, "walMb": 96,
    "readP95Ms": 400, "writeP95Ms": 250, "streamP95Ms": 1500, "restartSec": 15,
}
# (as much work as the office lets a person allow: a limit it refuses is no limit of this test)
WORK = {"wakesPerHour": 1000, "wakesPerDay": 10000, "turnsPerThread": 500, "openJobs": 500, "maxMinutesPerTurn": 5}


class Meter:
    """The office process seen from outside, once a second."""

    def __init__(self, crew, data):
        self.crew, self.data, self.rows, self.stop = crew, data, [], threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def look(self):
        pid = self.crew.order("status")["parts"]["office"]
        with open(f"/proc/{pid}/status", encoding="ascii") as handle:
            facts = dict(line.split(":", 1) for line in handle.read().splitlines() if ":" in line)
        size = {name: os.path.getsize(os.path.join(self.data, name)) if os.path.exists(os.path.join(self.data, name)) else 0
                for name in ("org.db", "org.db-wal")}
        return {"at": time.monotonic(), "rssMb": int(facts["VmRSS"].split()[0]) / 1024, "threads": int(facts["Threads"]),
                "files": len(os.listdir(f"/proc/{pid}/fd")), "dbMb": size["org.db"] / 2 ** 20, "walMb": size["org.db-wal"] / 2 ** 20}

    def _run(self):
        while not self.stop.wait(1):
            self.rows.append(self.look())

    def __enter__(self):
        self.rows = [self.look()]
        self.thread.start()
        return self

    def __exit__(self, *_exc):
        self.stop.set()
        self.thread.join()


class Line:
    """One caller on one kept connection; every answer's time is kept."""

    def __init__(self, port):
        self.port, self.times, self.connection = port, {"read": [], "write": []}, None

    def call(self, method, path, body=None):
        if self.connection is None:
            self.connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        begun = time.monotonic()
        self.connection.request(method, path, None if body is None else json.dumps(body).encode(), {"Content-Type": "application/json"})
        reply = self.connection.getresponse()
        raw = reply.read()
        self.times["read" if method == "GET" else "write"].append((time.monotonic() - begun) * 1000)
        if reply.will_close:
            self.connection.close()
            self.connection = None
        assert reply.status in (200, 201), f"{method} {path} {json.dumps(body)[:200]}: {reply.status} {raw[:300]!r}"
        return json.loads(raw)


def p95(values):
    return round(statistics.quantiles(values, n=20)[18], 1) if len(values) > 1 else 0.0


def note(**facts):
    """Add to the report and show it: the numbers matter as much as pass or fail."""
    known = {}
    if os.path.exists(REPORT):
        with open(REPORT, encoding="utf-8") as handle:
            known = json.load(handle)
    known.update(facts)
    with open(REPORT, "w", encoding="utf-8") as handle:
        json.dump(known, handle, indent=1)
    print(json.dumps(facts), file=sys.stderr, flush=True)


@pytest.fixture(scope="module")
def host():
    if os.path.exists(REPORT):
        os.remove(REPORT)
    with HostLab(BASE, PORT, TREE, "--agents", str(AGENTS), "--branches", str(BRANCHES)) as running:
        yield running


@pytest.fixture(scope="module")
def big(host):
    """60 agents, all invited and ready, in 40 branches (two of them the lab's own)."""
    office, crew = Office(host.url), Lab(host.root, host.model)
    config = office.send("GET", "/api/office-config").body
    seats = {row["id"]: row["branch"] for row in config["agents"]}
    standing = [row["key"] for row in office.send("GET", "/agents-list").body["agents"] if row["key"] not in seats]
    for number, key in enumerate(standing):
        seats[key] = f"B{number + 1:02d}"
        config["agents"].append({"id": key, "name": key, "branch": seats[key]})
    assert office.send("POST", "/api/office-config", config).status == 200
    names = {row["key"]: row["name"] for row in office.send("GET", "/agents-list").body["agents"]}
    scripts = {row["key"]: row["providerAgentId"] for row in office.send("GET", "/agents-list").body["agents"]}
    leads = {}
    for key, branch in seats.items():
        leads.setdefault(branch, key)
    assert len(seats) == AGENTS and len(leads) == BRANCHES
    until("the organization to see everybody's seat", lambda: {row["agent"]: row["branch"] for row in many(office.get("directory"), "members")} == seats, timeout=30)
    for branch, lead in leads.items():
        assert office.set_branch(branch, purpose="work", lead=lead, accepts="anyone", autonomy="free", review="none", limits=WORK).status == 200
    allowed = office.offer("limits", [("POST", "settings", {"limits": WORK})])
    assert allowed.status == 200, allowed
    begun = time.monotonic()
    for key, branch in seats.items():
        assert office.set_member(key, role="Worker", duties=["duty " + key]).status == 200
        crew.script(scripts[key], *[{"when": "confirm_orientation", "say": "Hello.", "actions": [
            {"do": "confirm_orientation", "code": "$CODE", "role": "Worker", "lead": lead}]} for lead in (names[leads[branch]], leads[branch])])
        assert office.invite(key).status in (200, 201, 202)
    until("60 agents to be ready", lambda: json.dumps(office.get("directory")).count('"ready"') >= AGENTS, timeout=180)
    for key in seats:
        crew.script(scripts[key], replace=True)
    note(orientationOf60Sec=round(time.monotonic() - begun, 1))
    folder = next(where for where, _dirs, files in os.walk(host.root) if "org.db" in files)
    return {"office": office, "crew": crew, "seats": seats, "leads": leads, "data": folder}


def _events(data):
    with sqlite3.connect(f"file:{os.path.join(data, 'org.db')}?mode=ro", uri=True) as db:
        return db.execute("select count(*), max(seq) from event").fetchone()


def _pages(count, path):
    return subprocess.Popen([sys.executable, os.path.join(HERE, "orglab", "pages.py"), str(PORT + 20), str(count), path])


def _close_pages(process, path):
    process.send_signal(signal.SIGTERM)
    process.wait(60)
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def _one_job(line, agent, number):
    """From request to done: seven recorded steps by a person's hand."""
    job = one(line.call("POST", "/api/org/jobs", {"title": f"Job {number}", "goal": "Do the work " + "x" * 200, "done_when": "It is done",
                                                  "to_agent": agent, "requestId": f"stress-job-{number}"}), "job")
    for to, more in (("accepted", {}), ("working", {}), ("blocked", {"reason": "no paper"}), ("working", {}), ("done", {"result": "All done"})):
        job = one(line.call("POST", f"/api/org/jobs/{job['id']}/move", {"to": to, "version": val(job, "version"), **more}), "job")
    assert job["state"] == "done"
    return job["id"]


def test_1_load(host, big):
    """5,000 jobs and 100,000 events with 8 callers at once while 20 pages watch."""
    office, agents = big["office"], sorted(big["seats"])
    idle = Meter(big["crew"], big["data"]).look()
    path = os.path.join(BASE, "pages-load.json")
    pages, lines, sent = _pages(PAGES, path), [Line(PORT + 20) for _ in range(8)], {}
    threads = [row["id"] for row in many(office.get("threads"), "threads") if row.get("kind") == "branch"]
    if not threads:   # (a branch thread may only come to life with its first words)
        for branch in big["leads"]:
            office.offer("say_branch", [("POST", "messages", {"to": to, "text": "Good morning"}) for to in (branch, {"branch": branch}, {"kind": "branch", "id": branch})]
                         + [("POST", "messages", {"to_branch": branch, "text": "Good morning"})])
        threads = [row["id"] for row in many(office.get("threads"), "threads") if row.get("kind") == "branch"]
    assert len(threads) >= BRANCHES
    begun = time.monotonic()
    with Meter(big["crew"], big["data"]) as meter:
        def share(part):
            line = lines[part]
            for number in range(part, JOBS, len(lines)):
                _one_job(line, agents[number % AGENTS], number)
                if number % 40 == part:
                    for route in ("state", "overview", "jobs", "directory"):
                        line.call("GET", "/api/org/" + route)
            left = 1
            while left > 0:
                for number in range(50):
                    before = time.monotonic()      # (from the moment the writer sends: a page may hear of it before the writer's answer)
                    reply = line.call("POST", "/api/org/messages", {"thread": threads[(part * 7 + number) % len(threads)],
                                                                    "text": f"Ordinary talk {part}.{number} {time.monotonic_ns()}"})
                    if number == 0:
                        sent[one(reply, "message")["id"]] = before
                left = EVENTS - _events(big["data"])[0]
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(lines)) as pool:
            for done in [pool.submit(share, part) for part in range(len(lines))]:
                done.result()
        seconds = time.monotonic() - begun
        count, last = _events(big["data"])
        time.sleep(5)
    seen = _close_pages(pages, path)
    lag = [(seen["arrivals"][key] - at) * 1000 for key, at in sent.items() if key in seen["arrivals"]]
    top = {name: round(max(row[name] for row in meter.rows), 1) for name in ("rssMb", "threads", "files", "dbMb", "walMb")}
    times = {kind: [t for line in lines for t in line.times[kind]] for kind in ("read", "write")}
    facts = {"events": count, "jobs": JOBS, "seconds": round(seconds), "writesPerSec": round(len(times["write"]) / seconds), "top": top, "idle": idle,
             "readP95Ms": p95(times["read"]), "writeP95Ms": p95(times["write"]), "streamP95Ms": p95(lag), "bytesPerEvent": round(top["dbMb"] * 2 ** 20 / count),
             "pageResyncs": sum(page["resyncs"] for page in seen["pages"])}
    note(load=facts)
    assert count >= EVENTS and count == last, "numbers are missing in the record"
    assert len(lag) > 20 and all(page["disorder"] == 0 and page["frames"] for page in seen["pages"]), seen["pages"]
    assert all(page["last"] is None or page["last"] >= last - 5 for page in seen["pages"]), "a page stayed behind"
    for name, value in (("rssMb", top["rssMb"]), ("walMb", top["walMb"]), ("bytesPerEvent", facts["bytesPerEvent"]), ("readP95Ms", facts["readP95Ms"]),
                        ("writeP95Ms", facts["writeP95Ms"]), ("streamP95Ms", facts["streamP95Ms"])):
        assert value <= LIMITS[name], f"{name}: {value} is above {LIMITS[name]} ({facts})"


def test_2_everything_lets_go(big):
    """Pages and callers are gone: threads and file handles come back to those of the idle office."""
    with open(REPORT, encoding="utf-8") as handle:
        idle = json.load(handle)["load"]["idle"]
    meter = Meter(big["crew"], big["data"])
    until("threads and files to be let go", lambda: (lambda now: now if now["threads"] <= idle["threads"] + LIMITS["threadsLeft"]
                                                     and now["files"] <= idle["files"] + LIMITS["filesLeft"] else None)(meter.look()), timeout=90)


def test_3_restart_with_the_whole_history(big):
    count = _events(big["data"])
    begun = time.monotonic()
    big["crew"].order("restart", "office")
    assert big["office"].send("GET", "/api/org/state").status == 200
    seconds = round(time.monotonic() - begun, 1)
    note(restartSec=seconds)
    assert seconds <= LIMITS["restartSec"]
    assert _events(big["data"])[0] >= count[0]
    with sqlite3.connect(f"file:{os.path.join(big['data'], 'org.db')}?mode=ro", uri=True) as db:
        assert db.execute("pragma integrity_check").fetchone() == ("ok",) and not db.execute("pragma foreign_key_check").fetchall()
        assert db.execute("select count(*) from job where state = 'done'").fetchone()[0] >= JOBS


def test_4_the_record_cannot_be_rewritten(host, big, tmp_path):
    """The event table is append only by trigger (tried on a copy)."""
    copy = tmp_path / "org.db"
    with sqlite3.connect(f"file:{os.path.join(big['data'], 'org.db')}?mode=ro", uri=True) as db, sqlite3.connect(copy) as target:
        db.backup(target)
    with sqlite3.connect(copy) as db:
        for order in ("update event set type = 'x' where seq = 1", "delete from event where seq = 1"):
            with pytest.raises(sqlite3.DatabaseError):
                db.execute(order)


def test_5_an_hour_of_ordinary_office_life(host, big):
    """Pages come and go, people write, jobs run, agents are woken: nothing grows but the record."""
    crew, agents = big["crew"], sorted(big["seats"])
    host.__exit__()
    speedy = HostLab(BASE, PORT, TREE, "--agents", str(AGENTS), "--branches", str(BRANCHES), "--speed", str(SOAK_SPEED), keep=True)
    with speedy, Meter(crew, big["data"]) as meter:
        office, line, path = Office(speedy.url), Line(PORT + 20), os.path.join(BASE, "pages-soak.json")
        pages, mark, turns = _pages(PAGES, path), crew.seq(), 0
        started = time.monotonic()
        for minute in range(SOAK_MINUTES):
            due = started + (minute + 1) * 60 / SOAK_SPEED
            for number in range(4):
                agent = agents[(minute * 4 + number) % AGENTS]
                _one_job(line, agent, 10 ** 6 + minute * 10 + number)
                line.call("POST", "/api/org/messages", {"to": agent, "text": f"How is it going, minute {minute}, {number}?"})
            for route in ("state", "overview", "jobs", "threads", "directory", "deliveries", "catchup?since=0", "search?q=minute"):
                line.call("GET", "/api/org/" + route)
            if minute % 10 == 9:   # (everybody reloads)
                _close_pages(pages, path)
                pages = _pages(PAGES, path)
            time.sleep(max(0, due - time.monotonic()))
        turns = len(crew.asked(None, mark))
        seen = _close_pages(pages, path)
        time.sleep(5)
        rows = meter.rows
    tenth = len(rows) // 10
    growth = statistics.median(r["rssMb"] for r in rows[-tenth:]) - statistics.median(r["rssMb"] for r in rows[tenth:2 * tenth])
    # (the curve tells a leak from caches that fill after a start: one goes on, the other flattens)
    curve = [round(statistics.median(r["rssMb"] for r in rows[part * tenth:(part + 1) * tenth]), 1) for part in range(10)]
    facts = {"rssByTenthMb": curve, "officeMinutes": SOAK_MINUTES, "realSeconds": round(rows[-1]["at"] - rows[0]["at"]), "agentTurns": turns, "rssGrowthMb": round(growth, 1),
             "rssMb": round(rows[-1]["rssMb"], 1), "threadsMax": max(r["threads"] for r in rows), "filesMax": max(r["files"] for r in rows),
             "readP95Ms": p95(line.times["read"]), "writeP95Ms": p95(line.times["write"])}
    note(soak=facts)
    assert turns >= SOAK_MINUTES, "hardly any agent was woken: this was no ordinary hour"
    assert growth <= LIMITS["rssGrowthMb"], facts
    assert facts["rssMb"] <= LIMITS["rssMb"] and facts["readP95Ms"] <= LIMITS["readP95Ms"] and facts["writeP95Ms"] <= LIMITS["writeP95Ms"], facts
    assert all(page["disorder"] == 0 for page in seen["pages"])
