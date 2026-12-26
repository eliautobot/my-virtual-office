"""The provider layer's finished answers (a chat's history, the events of a run) go to a browser compressed; streams, files,
parts of files and small answers go as they come. No layer and no agent is started."""
import gzip
import io
import json
import pathlib
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "app"))
import provider_layer_proxy as plp  # noqa: E402

BIG = json.dumps({"messages": [{"role": "assistant", "text": "an answer with many words " * 40} for _ in range(40)]}).encode()


class Layer(BaseHTTPRequestHandler):
    ROUTES = {"/api/history": ("application/json", BIG), "/api/small": ("application/json", b'{"ok":true}'), "/api/file": ("image/png", b"\x89PNG" + bytes(9000))}

    def do_GET(self):
        if self.path == "/api/stream":
            self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
            self.wfile.write(b"data: one\n\n" * 400); return
        kind, body = self.ROUTES[self.path]
        self.send_response(200); self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def log_message(self, *a):
        pass


class Page:
    """What proxy() needs of the office's request handler."""
    protocol_version, close_connection, command = "HTTP/1.1", False, "GET"

    def __init__(self, path, headers):
        self.path, self.headers, self.wfile, self.rfile = path, headers, io.BytesIO(), io.BytesIO()

    def version_string(self): return "test"
    def date_time_string(self): return "now"
    def log_request(self, code): self.code = code
    def _send_json(self, body, code): self.code = code


class PackedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Layer); threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown(); cls.server.server_close()

    def get(self, path, headers=None):
        layer = plp.ProviderLayer.__new__(plp.ProviderLayer)
        layer.port, layer.message = self.server.server_port, ""
        layer.ready = lambda: True
        layer.principal = lambda *a: "signed"
        page = Page(path, headers if headers is not None else {"Accept-Encoding": "gzip, br"})
        layer.proxy(page, None, None)
        head, body = page.wfile.getvalue().split(b"\r\n\r\n", 1)
        return {k.lower(): v for k, v in (x.split(": ", 1) for x in head.decode().split("\r\n")[1:])}, body

    def test_history_is_packed_whole(self):
        head, body = self.get("/api/history")
        self.assertEqual("gzip", head["content-encoding"]); self.assertEqual(str(len(body)), head["content-length"]); self.assertIn("Accept-Encoding", head["vary"])
        self.assertEqual(BIG, gzip.decompress(body)); self.assertLess(len(body), len(BIG) / 4)

    def test_not_asked_for(self):
        head, body = self.get("/api/history", {})
        self.assertNotIn("content-encoding", head); self.assertEqual(BIG, body)

    def test_the_rest_as_it_comes(self):
        for path in ("/api/small", "/api/file"):
            head, body = self.get(path)
            self.assertNotIn("content-encoding", head); self.assertEqual(Layer.ROUTES[path][1], body)
        head, body = self.get("/api/stream")
        self.assertNotIn("content-encoding", head); self.assertEqual(b"data: one\n\n" * 400, body)


if __name__ == "__main__":
    unittest.main()
