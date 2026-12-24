"""What the live organization suites need: a running office (ORG_URL) with its lab (ORG_LAB_ROOT, ORG_LAB_MODEL).

tests/org/run.py (or tests/tools/org-lab.sh test) starts one, sets these and runs a suite. Without them a live suite
fails and says so; it is never skipped, so a green run always means the office was really tested.
"""

import os
import sys
import urllib.parse

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from orglab.lab import Lab  # noqa: E402
from orglab.office import Office  # noqa: E402
from orglab.team import CREW, Team  # noqa: E402

REAL_PORTS = {8085, 8088, 8090, *range(8095, 8100), 18085, 18095, 18789}


def setting(name):
    value = os.environ.get(name)
    if not value:
        pytest.fail(f"{name} is not set: run this suite with tests/tools/org-lab.sh test <suite> (see tests/org/README.md)")
    return value


@pytest.fixture(scope="session")
def office():
    url = setting("ORG_URL")
    parts = urllib.parse.urlsplit(url)
    if parts.hostname not in ("127.0.0.1", "localhost") or (parts.port or 80) in REAL_PORTS:
        pytest.fail(f"refusing {url}: these suites change and break the office they test; only a lab on this machine")
    person = Office(url)
    reply = person.send("GET", "/api/org/state")
    if reply.status == 404:
        pytest.fail("this office has no organization layer (GET /api/org/state is 404): needs the integrated build")
    assert reply.status == 200, reply
    return person


@pytest.fixture(scope="session")
def lab():
    return Lab(setting("ORG_LAB_ROOT"), setting("ORG_LAB_MODEL"))


@pytest.fixture(scope="session")
def team(office, lab):
    """The whole team, invited and ready."""
    return Team(office, lab).hire_all()


@pytest.fixture(autouse=True)
def _own_script(request):
    """Every live test starts with workers that have nothing left to say from the test before."""
    if "lab" in request.fixturenames or "team" in request.fixturenames:
        crew = request.getfixturevalue("lab")
        for name in CREW:
            crew.script(name, replace=True)
            crew.fallback(name, None)
    yield
