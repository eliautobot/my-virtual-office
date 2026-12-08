"""Office life > Dancing to the radio (v0.16, the Radio Studio): radio.dancing = off | sometimes | party.

Saved with the other Office life settings (vo-config.json ``officeLife``): the default is "sometimes" (Now and then),
a bad value is refused on save and reads as the default when stored, and a saved value is kept (load after save).
The page reads it from VOLife.settings() (radio/radio-office.js); tests/radio/dance-sim.mjs measures each mode.
"""

import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import contextmanager
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

from office_life import settings  # noqa: E402


@contextmanager
def _lock(_path):
    with threading.Lock():
        yield


def _read(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None


def _write(path, data):
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(data, handle)


class DancingSettingTests(unittest.TestCase):
    def test_default_is_now_and_then(self):
        self.assertEqual(settings.defaults()["radio"], {"dancing": "sometimes"})
        self.assertEqual(settings.load({})["radio"]["dancing"], "sometimes")

    def test_values(self):
        for value in ("off", "sometimes", "party"):
            merged, errors = settings.validate({"radio": {"dancing": value}})
            self.assertEqual(errors, [], value)
            self.assertEqual(merged["radio"]["dancing"], value)
        for bad in ("rave", "", None, 3, True, ["party"]):
            merged, errors = settings.validate({"radio": {"dancing": bad}})
            self.assertEqual([e["field"] for e in errors], ["radio.dancing"], repr(bad))
            self.assertEqual(merged["radio"]["dancing"], "sometimes")
        self.assertEqual(settings.normalize({"radio": {"dancing": "nope"}})["radio"]["dancing"], "sometimes")
        # a partial save keeps the rest
        merged, errors = settings.validate({"radio": {"dancing": "off"}}, {"calm": True, "tournaments": {"frequency": "twice"}})
        self.assertEqual((merged["calm"], merged["tournaments"]["frequency"], merged["radio"]["dancing"]), (True, "twice", "off"))

    def test_saved_and_kept(self):
        with tempfile.TemporaryDirectory(prefix="vo-dance-setting-") as tmp:
            path = os.path.join(tmp, "vo-config.json")
            _write(path, {"other": {"keep": 1}})
            merged, errors = settings.validate({"radio": {"dancing": "party"}})
            self.assertEqual(errors, [])
            settings.save(path, merged, _lock, _read, _write)
            stored = _read(path)
            self.assertEqual(stored["other"], {"keep": 1})
            self.assertEqual(settings.load(stored)["radio"]["dancing"], "party")
            self.assertEqual(settings.public(settings.load(stored))["radio"], {"dancing": "party"})


if __name__ == "__main__":
    unittest.main()
