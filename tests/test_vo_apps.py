"""Apps built into the office (vo_apps.py): Host-Caster's files, music folders, the relay and updates."""

import hashlib
import http.client
import http.server
import io
import json
import os
import sys
import tarfile
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

_DATA = tempfile.TemporaryDirectory(prefix="vo-apps-")
os.environ.setdefault("VO_STATUS_DIR", _DATA.name)
os.environ.setdefault("VO_CONFIG", str(Path(_DATA.name) / "vo-config.json"))
os.environ.setdefault("VO_OPENCLAW_PATH", str(Path(_DATA.name) / "openclaw"))
os.environ.setdefault("VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS", "0")

APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))

import server  # noqa: E402
import vo_apps  # noqa: E402


def _bundle(folder, version="0.1.26", extra=None):
    os.makedirs(os.path.join(folder, "assets"), exist_ok=True)
    Path(folder, "index.html").write_text("<!doctype html><script>var x=1</script><div id=root></div>")
    Path(folder, "assets", "index-ABCDEFGH.js").write_text("console.log(1)")
    Path(folder, "logo.svg").write_text("<svg/>")
    Path(folder, "office.json").write_text(json.dumps({"app": "hostcaster", "shell": "office", "version": version}))
    for name, body in (extra or {}).items():
        Path(folder, name).write_text(body)


def _tar(files):
    """{name: bytes | ('symlink', target)} -> tar.gz bytes"""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, body in files.items():
            info = tarfile.TarInfo(name)
            if isinstance(body, tuple):
                info.type = tarfile.SYMTYPE
                info.linkname = body[1]
                tar.addfile(info)
            else:
                info.size = len(body)
                tar.addfile(info, io.BytesIO(body))
    return buf.getvalue()


class _Files(http.server.BaseHTTPRequestHandler):
    routes = {}

    def log_message(self, *a):
        pass

    def do_GET(self):
        body = self.routes.get(self.path)
        if body is None:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(length)
        body = json.dumps({"got": len(data), "auth": self.headers.get("Authorization"), "cookie": self.headers.get("Cookie")}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class AppsCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-apps-case-")
        self.data = os.path.join(self.temp.name, "data")
        self.bundle = os.path.join(self.temp.name, "bundle")
        _bundle(self.bundle)
        self.patches = [
            mock.patch.object(vo_apps, "BUNDLE_DIR", self.bundle),
            mock.patch.dict(vo_apps._ctx, {"data_dir": self.data, "office_version": "9.9.9", "blocked_ports": lambda: (1,)}),
        ]
        for p in self.patches:
            p.start()
        self.music = os.path.join(self.temp.name, "Music")
        os.makedirs(os.path.join(self.music, "Jazz"))
        os.makedirs(os.path.join(self.music, ".hidden"))
        Path(self.music, "Jazz", "01 Blue.mp3").write_bytes(b"ID3" + bytes(range(256)) * 40)
        Path(self.music, "Jazz", "notes.txt").write_text("not music")
        Path(self.music, "old.wma").write_bytes(b"x")
        Path(self.music, ".hidden", "secret.mp3").write_bytes(b"x")

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()


class StaticAndBundleTests(AppsCase):
    def test_the_shipped_copy_is_the_version_the_notices_name(self):
        """The copy in the image, its README and the third-party notices name one Host-Caster version."""
        root = Path(vo_apps.__file__).resolve().parent
        shipped = json.loads((root / "apps/hostcaster/bundle/office.json").read_text(encoding="utf-8"))
        self.assertEqual(("hostcaster", "office"), (shipped["app"], shipped["shell"]))
        readme = (root / "apps/hostcaster/README.md").read_text(encoding="utf-8")
        self.assertIn(f"Host-Caster {shipped['version']} (https://github.com/eliautobot/host-caster", readme)
        notices = root.parent / "THIRD_PARTY_NOTICES.md"
        if notices.exists():
            self.assertIn(f"Its source is Host-Caster {shipped['version']} plus", notices.read_text(encoding="utf-8"))

    def test_bundled_copy_until_a_newer_one_is_installed(self):
        self.assertEqual(vo_apps.active_bundle()["version"], "0.1.26")
        newer = os.path.join(self.data, "apps", "hostcaster", "versions", "0.1.30")
        _bundle(newer, "0.1.30")
        Path(self.data, "apps", "hostcaster", "active.json").write_text(json.dumps({"version": "0.1.30"}))
        self.assertEqual(vo_apps.active_bundle()["version"], "0.1.30")
        # an office update that ships a newer copy than the downloaded one wins again
        _bundle(self.bundle, "0.2.0")
        self.assertEqual(vo_apps.active_bundle()["version"], "0.2.0")
        # a broken copy is never served
        Path(newer, "office.json").write_text("{}")
        Path(self.bundle, "office.json").write_text(json.dumps({"app": "other", "shell": "office", "version": "1.0.0"}))
        self.assertIsNone(vo_apps.active_bundle())

    def test_csp_allows_its_inline_script_and_only_the_office_frames_it(self):
        csp = vo_apps._csp(self.bundle)
        self.assertIn("frame-ancestors 'self'", csp)
        self.assertIn("'sha256-", csp)
        self.assertIn("object-src 'none'", csp)

    def test_version_codes(self):
        self.assertEqual(vo_apps.version_code("0.1.26"), 12600)
        self.assertEqual(vo_apps.version_code("1.2.3"), 1020300)
        self.assertEqual(vo_apps.version_code("1.2"), 0)
        self.assertEqual(vo_apps.version_code("x"), 0)


class MusicTests(AppsCase):
    def test_folders_add_rules(self):
        folder = vo_apps.add_folder(self.music)
        self.assertEqual(folder["path"], self.music)
        self.assertEqual(vo_apps.add_folder(self.music + "/")["id"], folder["id"], "the same folder once")
        for bad, code in ((os.path.join(self.music, "Jazz"), "overlaps"), ("/etc", "invalid_path"), ("/", "invalid_path"),
                          ("relative/path", "invalid_path"), (os.path.join(self.temp.name, "nope"), "not_found"), ("/proc/1", "invalid_path")):
            with self.assertRaises(vo_apps.AppError, msg=bad) as ctx:
                vo_apps.add_folder(bad)
            self.assertEqual(ctx.exception.code, code, bad)
        vo_apps.remove_folder(folder["id"])
        self.assertEqual(vo_apps.settings()["folders"], [])
        with self.assertRaises(vo_apps.AppError):
            vo_apps.remove_folder(folder["id"])

    def test_scan_finds_music_only_and_counts_what_does_not_play(self):
        f = vo_apps.add_folder(self.music)
        r = vo_apps.scan()
        self.assertEqual([x["rel"] for x in r["files"]], ["Jazz/01 Blue.mp3"])
        self.assertEqual(r["unsupported"], [{"folder": f["id"], "ext": ".wma", "count": 1}])
        self.assertEqual(r["problems"], [])
        # a folder that is gone is reported, not taken as empty
        os.rename(self.music, self.music + "-moved")
        self.assertEqual(vo_apps.scan()["problems"], [{"folder": f["id"], "rel": "", "code": "missing"}])

    def test_scan_never_follows_a_link_out_of_the_folder(self):
        vo_apps.add_folder(self.music)
        outside = os.path.join(self.temp.name, "outside.mp3")
        Path(outside).write_bytes(b"x")
        os.symlink(outside, os.path.join(self.music, "link.mp3"))
        os.symlink(self.temp.name, os.path.join(self.music, "loop"))
        rels = [x["rel"] for x in vo_apps.scan()["files"]]
        self.assertNotIn("link.mp3", rels)
        self.assertFalse(any(r.startswith("loop/") for r in rels))

    def test_browse_lists_folders_only(self):
        r = vo_apps.browse(self.music)
        self.assertEqual([d["name"] for d in r["dirs"]], ["Jazz"])
        self.assertEqual(r["parent"], self.temp.name)
        with self.assertRaises(vo_apps.AppError):
            vo_apps.browse("/proc")
        with self.assertRaises(vo_apps.AppError):
            vo_apps.browse("relative")


class RelayTargetTests(AppsCase):
    def test_home_network_only(self):
        for url in ("http://127.0.0.1:11434/v1/models", "http://localhost:1234/v1", "http://192.168.1.20:8880/v1"):
            vo_apps.relay_target(url)
        for url, code in (("https://8.8.8.8/x", "not_home_network"), ("http://169.254.169.254/latest", "not_home_network"),
                          ("file:///etc/passwd", "invalid_url"), ("http://user:pw@127.0.0.1/", "invalid_url"),
                          ("http://127.0.0.1:1/", "not_allowed")):
            with self.assertRaises(vo_apps.AppError, msg=url) as ctx:
                vo_apps.relay_target(url)
            self.assertEqual(ctx.exception.code, code, url)

    def test_a_name_that_points_outside_is_refused(self):
        with mock.patch.object(vo_apps.socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 80))]):
            with self.assertRaises(vo_apps.AppError) as ctx:
                vo_apps.relay_target("http://my-nas.local/x")
        self.assertEqual(ctx.exception.code, "not_home_network")


class UpdateTests(AppsCase):
    def setUp(self):
        super().setUp()
        _Files.routes = {}
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Files)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.url_patch = mock.patch.object(vo_apps, "UPDATE_URL", self.base + "/latest.json")
        self.url_patch.start()

    def tearDown(self):
        self.url_patch.stop()
        self.httpd.shutdown()
        self.httpd.server_close()
        super().tearDown()

    def publish(self, archive, version="0.1.27", sha=None, size=None):
        _Files.routes["/office.tar.gz"] = archive
        _Files.routes["/latest.json"] = json.dumps({
            "version": version, "versionCode": vo_apps.version_code(version), "notes": ["Better radio."],
            "files": {"office-web": {"url": self.base + "/office.tar.gz", "size": size or len(archive),
                                     "sha256": sha or hashlib.sha256(archive).hexdigest(), "name": "office.tar.gz"}},
        }).encode()

    def good_archive(self, version="0.1.27"):
        return _tar({
            "./index.html": b"<!doctype html><div id=root></div>",
            "./assets/index-ZZZZZZZZ.js": b"1",
            "./office.json": json.dumps({"app": "hostcaster", "shell": "office", "version": version}).encode(),
        })

    def test_no_manifest_yet(self):
        s = vo_apps.update_status(now=True)
        self.assertFalse(s["available"])
        self.assertIn("no office copy yet", s["error"])

    def test_install_checks_and_serves_the_new_copy(self):
        self.publish(self.good_archive())
        s = vo_apps.update_status(now=True)
        self.assertTrue(s["available"])
        self.assertEqual((s["current"], s["latest"], s["notes"]), ("0.1.26", "0.1.27", ["Better radio."]))
        self.assertEqual(vo_apps.install_update(), {"ok": True, "version": "0.1.27"})
        self.assertEqual(vo_apps.active_bundle()["version"], "0.1.27")
        self.assertFalse(vo_apps.update_status()["available"])
        with self.assertRaises(vo_apps.AppError) as ctx:
            vo_apps.install_update()
        self.assertEqual(ctx.exception.code, "no_update")

    def test_no_check_on_its_own_when_the_offices_update_check_is_off(self):
        self.publish(self.good_archive())
        with mock.patch.dict(vo_apps._ctx, {"update_check": lambda: False}):
            s = vo_apps.update_status()
            self.assertFalse(s["available"])
            self.assertFalse(s["autoCheck"])
            self.assertIsNone(s["checkedAt"], "nothing was fetched")
            s = vo_apps.update_status(now=True)          # Check now: asked by a person, so it looks
            self.assertTrue(s["available"])

    def _refused(self, code):
        vo_apps.update_status(now=True)
        with mock.patch.object(vo_apps, "CHECK_NOW_MIN_S", 0):
            with self.assertRaises(vo_apps.AppError) as ctx:
                vo_apps.install_update()
        self.assertEqual(ctx.exception.code, code)
        self.assertEqual(vo_apps.active_bundle()["version"], "0.1.26", "the old copy stays")

    def test_a_wrong_checksum_is_never_used(self):
        self.publish(self.good_archive(), sha="0" * 64)
        self._refused("bad_checksum")

    def test_an_archive_that_escapes_its_folder_is_refused(self):
        self.publish(_tar({"../evil.txt": b"x", "./office.json": b"{}"}))
        self._refused("bad_archive")

    def test_links_in_the_archive_are_refused(self):
        self.publish(_tar({"./index.html": b"x", "./passwd": ("symlink", "/etc/passwd")}))
        self._refused("bad_archive")

    def test_a_copy_that_is_not_the_version_it_says_is_refused(self):
        self.publish(self.good_archive(version="0.1.99"), version="0.1.27")
        self._refused("bad_archive")

    def test_manifest_is_read_strictly(self):
        ok = {"version": "0.1.27", "files": {"office-web": {"url": "https://h.example/a.tgz", "size": 10, "sha256": "a" * 64}}}
        self.assertIsNotNone(vo_apps.parse_manifest(ok))
        for bad in (
            {**ok, "version": "x"},
            {**ok, "files": {"office-web": {**ok["files"]["office-web"], "url": "http://h.example/a.tgz"}}},
            {**ok, "files": {"office-web": {**ok["files"]["office-web"], "url": "ftp://h.example/a.tgz"}}},
            {**ok, "files": {"office-web": {**ok["files"]["office-web"], "size": 10 ** 10}}},
            {**ok, "files": {"office-web": {**ok["files"]["office-web"], "sha256": "xyz"}}},
            {**ok, "files": {}},
            [],
        ):
            self.assertIsNone(vo_apps.parse_manifest(bad), bad)


class HttpTests(AppsCase):
    """Through the office's own server: routes, the gate, who may do what."""

    def setUp(self):
        super().setUp()
        import vo_access
        self.store_dir = tempfile.TemporaryDirectory(prefix="vo-apps-access-")
        self.store = vo_access.AccessStore(self.store_dir.name, env={})
        self.store_patch = mock.patch.object(server, "ACCESS_STORE", self.store)
        self.store_patch.start()
        self.httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", 0), server.OfficeHandler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.port = self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.store_patch.stop()
        self.store_dir.cleanup()
        super().tearDown()

    def call(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        data = json.dumps(body).encode() if body is not None else None
        h = {"Content-Type": "application/json"} if data else {}
        h.update(headers or {})
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        return res.status, dict(res.getheaders()), raw

    def test_apps_list_and_files(self):
        status, _, raw = self.call("GET", "/api/apps")
        self.assertEqual(status, 200)
        app = json.loads(raw)["apps"][0]
        self.assertEqual((app["id"], app["installed"], app["shown"], app["version"]), ("hostcaster", True, True, "0.1.26"))
        status, headers, raw = self.call("GET", "/apps/hostcaster/")
        self.assertEqual(status, 200)
        self.assertIn("frame-ancestors 'self'", headers.get("Content-Security-Policy", ""))
        self.assertEqual(headers.get("Cache-Control"), "no-cache")
        status, headers, _ = self.call("GET", "/apps/hostcaster/assets/index-ABCDEFGH.js")
        self.assertEqual(status, 200)
        self.assertIn("immutable", headers.get("Cache-Control", ""))
        for path in ("/apps/hostcaster/../server.py", "/apps/hostcaster/%2e%2e/server.py", "/apps/hostcaster/nope.js",
                     "/apps/hostcaster/assets/../../../etc/passwd"):
            self.assertEqual(self.call("GET", path)[0], 404, path)

    def test_music_through_the_server_with_ranges(self):
        status, _, raw = self.call("POST", "/api/apps/hostcaster/music/folders", {"path": self.music})
        self.assertEqual(status, 201, raw)
        fid = json.loads(raw)["folder"]["id"]
        status, headers, raw = self.call("GET", f"/api/apps/hostcaster/music/file/{fid}/Jazz/01%20Blue.mp3", headers={"Range": "bytes=10-19"})
        self.assertEqual(status, 206)
        self.assertEqual(headers.get("Content-Range"), f"bytes 10-19/{3 + 256 * 40}")
        self.assertEqual(len(raw), 10)
        self.assertEqual(headers.get("Content-Type"), "audio/mpeg")
        for rel in (".hidden/secret.mp3", "Jazz/notes.txt", "old.wma", "..%2F..%2Fetc%2Fpasswd", "Jazz/../../x.mp3"):
            self.assertEqual(self.call("GET", f"/api/apps/hostcaster/music/file/{fid}/{rel}")[0], 404, rel)
        self.assertEqual(self.call("GET", f"/api/apps/hostcaster/music/file/{fid}/Jazz/01%20Blue.mp3", headers={"Range": "bytes=999999-"})[0], 416)

    def test_full_access_rules(self):
        import vo_access
        self.store.set_passcode("open-sesame-123")
        remote = mock.patch.object(vo_access, "is_loopback_ip", return_value=False)
        cookie = {"Cookie": f"{vo_access.SESSION_COOKIE}={self.store.create_session()}"}
        bearer = {"Authorization": f"Bearer {self.store.agent_token()}"}
        with remote:
            # a browser that has not signed in gets nothing (the office's own gate)
            self.assertIn(self.call("GET", "/api/apps")[0], (401, 403))
            self.assertIn(self.call("GET", "/apps/hostcaster/")[0], (302, 401, 403))
            # a signed-in person: the app, and (a person's session is Full access) its settings
            status, _, raw = self.call("GET", "/api/apps", headers=cookie)
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(raw)["apps"][0]["manage"])
            self.assertEqual(self.call("POST", "/api/apps/hostcaster/music/folders", {"path": self.music}, headers=cookie)[0], 201)
            # an agent's token never uses the apps
            for method, path, body in (("GET", "/api/apps", None), ("GET", "/api/apps/hostcaster/music/scan", None),
                                       ("POST", "/api/apps/hostcaster/music/folders", {"path": self.music}),
                                       ("GET", "/api/apps/hostcaster/relay?url=http%3A%2F%2F127.0.0.1%3A9%2F", None),
                                       ("POST", "/api/apps/hostcaster/update/install", {})):
                self.assertEqual(self.call(method, path, body, headers=bearer)[0], 403, path)

    def test_management_needs_full_access(self):
        # without a passcode every browser may manage (the office is open); browse, relay and install answer 403
        # only for callers the office does not let manage: covered by the gate test above and _manage()
        self.assertTrue(vo_apps._manage(type("A", (), {"can_manage": True, "via_token": False})()))
        self.assertFalse(vo_apps._manage(type("A", (), {"can_manage": True, "via_token": True})()))
        self.assertFalse(vo_apps._manage(type("A", (), {"can_manage": False, "via_token": False})()))
        self.assertFalse(vo_apps._manage(None))

    def test_relay_through_the_server(self):
        target = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Files)
        threading.Thread(target=target.serve_forever, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{target.server_address[1]}/v1/chat"
            status, headers, raw = self.call("POST", "/api/apps/hostcaster/relay?url=" + __import__("urllib.parse").parse.quote(url, safe=""),
                                             {"hello": 1}, headers={"Authorization": "Bearer k", "Cookie": "vo_session=secret"})
            self.assertEqual(status, 200, raw)
            got = json.loads(raw)
            self.assertEqual(got["auth"], "Bearer k")
            self.assertIsNone(got["cookie"], "the office's own cookie never leaves")
            status, headers, raw = self.call("GET", "/api/apps/hostcaster/relay?url=" + __import__("urllib.parse").parse.quote("https://8.8.8.8/", safe=""))
            self.assertEqual(status, 403)
            self.assertEqual(headers.get("x-hc-proxy-error"), "1")
        finally:
            target.shutdown()
            target.server_close()

    def test_unknown_app_paths(self):
        self.assertEqual(self.call("GET", "/api/apps/hostcaster/nope")[0], 404)
        self.assertEqual(self.call("DELETE", "/api/apps/hostcaster/music/folders/nope")[0], 404)


if __name__ == "__main__":
    unittest.main()
