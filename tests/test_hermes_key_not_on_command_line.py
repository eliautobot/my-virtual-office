"""F5 (0.12.0): a Hermes API key is never put on a command line (the process list shows arguments)."""

import unittest
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1] / "app"


class HermesKeyTests(unittest.TestCase):
    def test_no_key_argument_anywhere_in_the_server(self):
        for name in ("server.py", "agent_providers.py"):
            source = (APP_ROOT / name).read_text(encoding="utf-8")
            self.assertNotIn('"--api-key"', source, name)


if __name__ == "__main__":
    unittest.main()
