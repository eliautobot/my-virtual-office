import os
import sys
import unittest


PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_ROOT = os.path.join(PROJECT_ROOT, "app")
if APP_ROOT not in sys.path:
    sys.path.insert(0, APP_ROOT)

from server import _provider_session_messages  # noqa: E402


class ProviderChatNormalizationTests(unittest.TestCase):
    def setUp(self):
        self.tool_part = {
            "type": "tool",
            "tool": "bash",
            "callID": "call-1",
            "state": {
                "status": "completed",
                "input": {"command": "pwd"},
                "output": "/data/work\n",
            },
        }

    def test_exported_session_preserves_tools_and_hides_reasoning(self):
        payload = {
            "session": {
                "messages": [
                    {
                        "info": {"role": "assistant", "time": {"created": 123}},
                        "parts": [
                            {"type": "reasoning", "text": "PRIVATE_PROVIDER_REASONING"},
                            self.tool_part,
                            {"type": "text", "text": "EXPORT_UI_OK"},
                        ],
                    }
                ]
            }
        }
        messages = _provider_session_messages(payload, "globex", "session-1", "Globex")
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0]["text"], "EXPORT_UI_OK")
        self.assertNotIn("PRIVATE_PROVIDER_REASONING", messages[0]["text"])
        self.assertEqual(messages[0]["tools"][0]["status"], "done")
        self.assertEqual(messages[0]["tools"][0]["arguments"], {"command": "pwd"})


if __name__ == "__main__":
    unittest.main()
