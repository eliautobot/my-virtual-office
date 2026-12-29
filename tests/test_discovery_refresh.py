"""Reading the office's agent list while it is searched for: whoever waits shares the next search instead of doing its own
(a start with a slow provider made the first list wait for one search after the other), and never gets one that began
before it asked. The Hermes command-line program is started once per profile for a search, not again for the health."""

import atexit
import os
import stat
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-discovery-")
atexit.register(_DATA.cleanup)
(Path(_DATA.name) / "openclaw").mkdir()
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CODEX_INCLUDE_NATIVE_AGENTS", "0")
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402
from providers.hermes import HermesProvider  # noqa: E402


class OneSearchForAllWhoWait(unittest.TestCase):
    def setUp(self):
        self.world, self.searches, self.fail = "one", 0, False
        self.begun, self.go = threading.Event(), threading.Event()
        for patch in (mock.patch.object(server, "_discover_roster", self.search), mock.patch.object(server, "_sync_provider_presence_health"),
                      mock.patch.object(server, "_rebuild_agent_maps"), mock.patch.object(server, "_discovered_roster", []),
                      mock.patch.object(server, "_discovered_at", 0), mock.patch.dict(server._DISCOVERY_LAST, {"began": float("-inf")})):
            patch.start()
            self.addCleanup(patch.stop)

    def search(self):
        self.searches += 1
        seen = self.world
        self.begun.set()
        self.go.wait(5)
        if self.fail:
            self.fail = False
            raise RuntimeError("the provider broke")
        return [{"id": seen}]

    def ask(self, answers):
        def run():
            server._discovered_at = 0
            try:
                answers.append(server.get_roster()[0]["id"])
            except RuntimeError as exc:
                answers.append(str(exc))
        thread = threading.Thread(target=run)
        thread.start()
        return thread

    def test_six_who_ask_at_once_cost_two_searches_and_see_the_change(self):
        first, later = [], []
        threads = [self.ask(first)]
        self.assertTrue(self.begun.wait(5))
        self.world = "two"          # an agent came while the first search was on its way
        threads += [self.ask(later) for _ in range(5)]
        time.sleep(0.2)
        self.go.set()
        for thread in threads:
            thread.join(10)
        self.assertEqual(2, self.searches)
        self.assertEqual((["two"] * 5), later, "nobody gets a search that began before they asked")
        self.assertEqual(1, len(first))

    def test_a_search_that_fails_is_not_shared(self):
        self.fail = True
        first, second = [], []
        one = self.ask(first)
        self.assertTrue(self.begun.wait(5))
        two = self.ask(second)
        time.sleep(0.1)
        self.go.set()
        one.join(10)
        two.join(10)
        self.assertEqual((["the provider broke"], ["one"], 2), (first, second, self.searches))

    def test_asking_again_later_searches_again(self):
        self.go.set()
        server._run_discovery_refresh()
        self.world = "two"
        server._run_discovery_refresh()
        self.assertEqual((2, "two"), (self.searches, server._discovered_roster[0]["id"]))


class HermesProgramIsStartedOnce(unittest.TestCase):
    def test_the_health_right_after_the_search_reuses_it(self):
        with tempfile.TemporaryDirectory() as folder:
            home, calls, program = Path(folder) / ".hermes", Path(folder) / "calls", Path(folder) / "hermes"
            home.mkdir()
            program.write_text(f'#!/bin/sh\necho "$@" >> {calls}\ncase "$*" in *list*) echo "default m1 -"; echo "nova m2 -";; *) echo "Path: {home}";; esac\n')
            program.chmod(program.stat().st_mode | stat.S_IXUSR)
            provider = HermesProvider(home_path=str(home), binary=str(program))
            started = lambda: len(calls.read_text().splitlines())  # noqa: E731
            self.assertEqual(["default", "nova"], [agent["profile"] for agent in provider.discover_agents()])
            self.assertEqual(3, started())
            health = provider.test()
            self.assertEqual((True, 2, 3), (health["ok"], len(health["agents"]), started()))
            health["agents"][0]["name"] = "changed by a reader"
            self.assertNotEqual("changed by a reader", provider.test()["agents"][0]["name"])
            with mock.patch.object(HermesProvider, "TEST_REUSES_SEC", -1):
                self.assertTrue(provider.test()["ok"])
            self.assertEqual(6, started(), "later on the program is asked again")
            program.unlink()
            self.assertFalse(provider.test()["ok"], "a program that is gone is told at once")


if __name__ == "__main__":
    unittest.main()
