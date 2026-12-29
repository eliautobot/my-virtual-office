#!/usr/bin/env python3
"""One command for the organization layer's independent tests: starts what a suite needs, runs it, stops everything.

    tests/tools/org-lab.sh test [suite...] [pytest options]     (the same as: python3 tests/org/run.py ...)

Suites   lab      the lab itself: sealed, nothing real reachable; the scripted model        (any checkout)
         story    the end-to-end story and how coworkers behave                             (integrated build)
         faults   office restart, dying provider, takeover half way                         (integrated build)
         abuse    forged identities, stolen keys, injections, broken input, floods          (integrated build)
         passcode an office with a passcode: only a signed-in page is a person          (integrated build)
         browser  the story at the screen: real Chrome on the office's own page        (integrated build)
         groups   group chats at the screen: the chat window, the company window and its settings (integrated build)
         providers  one agent of every provider in one group and one company: chats of their own, files, Stop, deleting (integrated build)
         stress   60 agents, 40 branches, 5,000 jobs, 100,000 events, 20 pages, an hour's soak (app/office_org is enough)
         upgrade  v0.22.0 data into this build and back                                     (integrated build)
         all      every one of them, in this order

--host   run story, faults, abuse or passcode on orglab/host.py (app/office_org without server.py): quick, but no proof of the
         integrated build.
ORG_URL (with ORG_LAB_ROOT and ORG_LAB_MODEL) set: use that running lab and leave it running.
Other inputs: see tests/tools/org-lab.sh. Exit code 0 only when every asked suite ran and passed.
"""

import os
import secrets
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from orglab.hostlab import HostLab  # noqa: E402

SELF = os.path.dirname(os.path.dirname(HERE))
LAB = os.path.join(SELF, "tests", "tools", "org-lab.sh")
FILES = {"lab": ("test_org_lab.py", "live_lab.py"), "story": ("live_story.py",), "faults": ("live_faults.py",),
         "abuse": ("live_abuse.py",), "passcode": ("live_passcode.py",), "browser": ("live_browser.mjs",), "groups": ("live_groups.mjs",),
         "providers": ("live_providers.mjs",), "files": ("live_files.mjs",),
         "stress": ("live_stress.py",), "upgrade": ("live_upgrade.py",)}
OWN_LAB = ("lab", "stress", "upgrade")   # (these start and stop what they need themselves)


def tests(suite, options, env):
    if FILES[suite][0].endswith(".mjs"):
        return subprocess.run(["node", os.path.join(HERE, *FILES[suite])], env={**os.environ, **env}, cwd=SELF).returncode
    command = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", SELF,
               "--basetemp", os.path.join(os.environ["ORG_LAB_HOME"], "pytest"), *(os.path.join(HERE, name) for name in FILES[suite]), *options]
    return subprocess.run(command, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1", **env}, cwd=SELF).returncode


def run(suite, options, on_host, base, port, tree):
    if suite in OWN_LAB or os.environ.get("ORG_URL"):
        return tests(suite, options, {})
    # (a passcode made for this one run; every other suite uses an office without one, as a fresh install is)
    passcode = secrets.token_urlsafe(12) if suite == "passcode" else ""
    if on_host:
        with HostLab(base, port, tree, *(["--passcode", passcode] if passcode else [])) as host:
            return tests(suite, options, {**host.env(), "ORG_PASSCODE": passcode})
    try:
        started = subprocess.run([LAB, "start", "--fresh"], env={**os.environ, "ORG_LAB_PASSCODE": passcode, "ORG_LAB_PROVIDERS": "1" if suite in ("providers", "files") else "0"}).returncode
        if started:
            return started
        return tests(suite, options, {"ORG_PASSCODE": passcode, "ORG_URL": f"http://127.0.0.1:{port}", "ORG_LAB_ROOT": os.path.join(base, "lab"),
                                       "ORG_LAB_MODEL": f"http://127.0.0.1:{port + 10}"})
    finally:
        subprocess.run([LAB, "stop"], check=True)


def main():
    words = sys.argv[1:]
    on_host = "--host" in words
    words = [word for word in words if word != "--host"]
    suites = []
    while words and words[0] in (*FILES, "all"):
        suites += list(FILES) if words[0] == "all" else [words[0]]
        words.pop(0)
    if not suites:
        sys.exit(__doc__)
    base, port = os.environ.get("ORG_LAB_HOME", "/tmp/mvo-org-qa"), int(os.environ.get("ORG_LAB_PORT", "19860"))
    tree = os.path.abspath(os.environ.get("ORG_LAB_TREE", SELF))
    os.environ.update(ORG_LAB_HOME=base, ORG_LAB_PORT=str(port), ORG_LAB_TREE=tree)
    results = {}
    for suite in suites:
        print(f"== {suite}", flush=True)
        begun = time.monotonic()
        code = run(suite, words, on_host, base, port, tree)
        results[suite] = f"{'passed' if code == 0 else 'FAILED'} in {time.monotonic() - begun:.0f} s"
    print("\n".join(f"{suite:8} {result}" for suite, result in results.items()))
    return 0 if all(result.startswith("passed") for result in results.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
