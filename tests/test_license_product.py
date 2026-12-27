"""A key unlocks the office only when it was bought for My Virtual Office."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))
import license as vo_license  # noqa: E402


def answer(store, product, name="My Virtual Office - Early Bird Full Build"):
    return {"activated": True, "error": None, "instance": {"id": "inst-1"},
            "meta": {"store_id": store, "product_id": product, "product_name": name, "variant_name": "Default"}}


class LicenseProductTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.file = Path(self.dir.name) / "license.json"
        self.calls = []
        for p in (mock.patch.object(vo_license, "_LICENSE_FILE", str(self.file)), mock.patch.object(vo_license, "_is_internal", lambda: False)):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.dir.cleanup)

    def activate(self, reply):
        def call(url, params):
            self.calls.append((url, params))
            return reply if url == vo_license._LS_ACTIVATE_URL else {"deactivated": True}
        with mock.patch.object(vo_license, "_call_lemonsqueezy", call):
            return vo_license.activate_license("  KEY-1  ")

    def test_keys_of_this_product_unlock_the_office(self):
        for product in (923145, "923145", 917289, 917304):
            with self.subTest(product=product):
                self.file.unlink(missing_ok=True)
                self.assertTrue(self.activate(answer(321733, product))["ok"])
                self.assertTrue(vo_license.get_license_status()["licensed"])
        self.assertTrue(all(url == vo_license._LS_ACTIVATE_URL for url, _ in self.calls))

    def test_any_other_key_is_refused_and_given_back(self):
        for reply in (answer(321733, 1140366, "My Virtual World"), answer(999, 923145), answer(999, 5), answer(None, None), {**answer(321733, 923145), "meta": None}):
            with self.subTest(meta=reply["meta"]):
                self.calls.clear()
                result = self.activate(reply)
                self.assertFalse(result["ok"])
                self.assertEqual("License key does not belong to this product", result["error"])
                self.assertFalse(self.file.exists())
                self.assertFalse(vo_license.get_license_status()["licensed"])
                self.assertEqual((vo_license._LS_DEACTIVATE_URL, {"license_key": "KEY-1", "instance_id": "inst-1"}), self.calls[-1])

    def test_an_office_that_was_unlocked_before_stays_unlocked(self):
        self.file.write_text(json.dumps({"activated": True, "key": "OLD", "instanceId": "i", "tier": "EARLY"}), encoding="utf-8")
        self.assertTrue(vo_license.get_license_status()["licensed"])

    def test_the_setup_page_names_no_price(self):
        page = (ROOT / "app" / "setup.html").read_text(encoding="utf-8")
        self.assertNotRegex(page, r"\$\d")


if __name__ == "__main__":
    unittest.main()
