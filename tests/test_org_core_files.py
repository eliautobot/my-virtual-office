"""Organization layer, shared files and agent keys."""

import hashlib
import io
import os
import stat
import time
import unittest
from unittest import mock

from test_org_core_lib import CompanyCase
from office_org import files, identity


class FilesTest(CompanyCase):
    def setUp(self):
        super().setUp()
        self.job = self.co.working("dee")
        self.dee = self.co.agent("dee")
        self.box = self.co.space.files

    def share(self, data=b"hello", name="a.txt", mime="text/plain", size=None):
        return self.service.share_file(self.dee, self.job["id"], name, mime, io.BytesIO(data), size)

    def stored(self):
        return [os.path.join(folder, name) for folder, _dirs, names in os.walk(self.box.folder) for name in names]

    def test_there_and_back(self):
        data = os.urandom(700_000)
        row = self.share(data, "photo.png", "image/png", len(data))
        self.assertEqual((row["size"], row["sha256"], row["mime"], row["by"]), (len(data), hashlib.sha256(data).hexdigest(), "image/png", "dee"))
        self.assertNotIn("path", row)
        found, stream = self.service.open_file(self.co.agent("ada"), row["id"])
        with stream:
            self.assertEqual(stream.read(), data)
        self.assertEqual(found["name"], "photo.png")
        path = self.stored()[0]
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(self.box.folder).st_mode), 0o700)
        self.assertNotIn("photo", path)
        self.assertEqual([file["id"] for file in self.service.job(self.dee, self.job["id"])["files"]], [row["id"]])

    def test_names_cannot_leave_the_folder(self):
        for name, shown in (("../../etc/passwd", "passwd"), ("..\\..\\win.ini", "win.ini"), ("/abs/file", "file"), ("..", "file"), ("", "file"),
                            ("a\x00b\n.txt", "ab .txt"), ("CON.txt", "_CON.txt"), ('a"b<c>.txt', "a_b_c_.txt"), ("é\u202egpj.exe", "égpj.exe"),
                            ("x" * 400 + ".tar.gz", None), (".hidden", "hidden")):
            with self.subTest(name=name):
                row = self.share(name=name)
                self.assertLessEqual(len(row["name"]), 180)
                if shown:
                    self.assertEqual(row["name"], shown)
        root = os.path.realpath(self.box.folder)
        self.assertTrue(all(os.path.realpath(path).startswith(root + os.sep) for path in self.stored()))
        self.assertEqual(len(self.stored()), 11)
        for path in ("../org.db", "ab/../../org.db", "/etc/passwd", "ab/fil_" + "0" * 20, ""):
            self.refused("not_found", self.box.open, path, 1)

    def test_too_large_leaves_nothing(self):
        self.service.set_settings(self.me, {"files": {"maxBytes": 2000}})
        self.assertEqual(self.refused("too_large", self.share, b"x" * 2001).status, 413)              # found while it arrives
        self.assertEqual(self.refused("too_large", self.share, b"", size=2001).status, 413)            # said beforehand
        self.share(b"x" * 2000)
        self.assertEqual(len(self.stored()), 1)
        small = {**self.service.settings(self.me), "files": {"maxBytes": 5000, "totalBytes": 2500}}
        with mock.patch.object(type(self.service), "_settings", return_value=small):
            self.assertEqual(self.refused("no_space", self.share, b"x" * 501).status, 507)
        self.assertEqual(len(self.stored()), 1)

    def test_a_broken_upload_leaves_nothing(self):
        self.refused("incomplete", self.share, b"half", size=8)

        class Breaks:
            def read(self, _size):
                raise ConnectionResetError("gone")
        with self.assertRaises(ConnectionResetError):
            self.service.share_file(self.dee, self.job["id"], "a", None, Breaks(), 10)
        with mock.patch("os.fsync", side_effect=OSError(28, "No space left on device")):
            self.assertIn("No space left", self.refused("not_saved", self.share).message)
        self.assertEqual(self.stored(), [])

    def test_a_file_without_its_record_is_not_kept(self):
        """The job is closed off for the agent while the file arrives: no row, no file."""
        co = self.co

        class Slow(io.BytesIO):
            def read(self, size=-1):
                co.service.set_member(co.me, "dee", {"invited": False}) if self.tell() == 0 else None
                return super().read(size)
        self.refused("not_invited", self.service.share_file, self.dee, self.job["id"], "a", None, Slow(b"data"), 4)
        self.assertEqual(self.stored(), [])

    def test_what_a_crash_left_is_swept(self):
        kept = self.share()
        root, shard = self.box.folder, os.path.join(self.box.folder, "ab")
        os.makedirs(shard)
        old = time.time() - 7200
        leftovers = [os.path.join(root, ".fil_x.part"), os.path.join(shard, "fil_ab" + "0" * 18)]
        others = [os.path.join(root, "readme.txt"), os.path.join(shard, "mine.txt"), os.path.join(root, ".fil_new.part")]
        for path in leftovers + others:
            with open(path, "wb") as handle:
                handle.write(b"x")
            if "new" not in path:
                os.utime(path, (old, old))
        with self.co.store.read() as tx:
            known = {row["path"] for row in tx.query("SELECT path FROM file")}
        self.assertEqual(self.box.sweep(known.__contains__), 2)
        self.assertTrue(all(os.path.exists(path) for path in others) and not any(os.path.exists(path) for path in leftovers))
        self.service.open_file(self.dee, kept["id"])[1].close()

    def test_a_file_changed_outside_is_not_handed_out(self):
        row = self.share(b"12345")
        path = self.stored()[0]
        with open(path, "ab") as handle:
            handle.write(b"6")
        self.refused("gone", self.service.open_file, self.dee, row["id"])
        os.unlink(path)
        os.symlink("/etc/hostname", path)
        self.refused("gone", self.service.open_file, self.dee, row["id"])

    def test_a_given_type_is_only_a_label(self):
        self.assertEqual(files.safe_mime("text/html; charset=x", "a"), "text/html")
        self.assertEqual(files.safe_mime("text/html\r\nX-Evil: 1", "a.png"), "image/png")
        self.assertEqual(files.safe_mime(None, "a.unknownext"), "application/octet-stream")


class IdentityTest(CompanyCase):
    def test_a_key_is_shown_once_and_kept_as_a_hash(self):
        made = self.service.issue_key(self.me, "dee")
        key = made["key"]
        self.assertTrue(key.startswith("mvo_agent_") and len(key) > 50)
        self.assertEqual(self.co.space.identity.verify(key), "dee")
        self.co.close()
        for name in os.listdir(self.co.store.folder):
            path = os.path.join(self.co.store.folder, name)
            if os.path.isfile(path):
                with open(path, "rb") as handle:
                    self.assertNotIn(key.encode()[20:], handle.read(), name)
        self.assertNotIn(key, repr(self.co.frames))
        self.assertTrue(self.co.space.open())
        self.assertEqual(self.service.member(self.me, "dee")["key"]["prefix"], made["prefix"])

    def test_wrong_keys(self):
        key = self.service.issue_key(self.me, "dee")["key"]
        verify = self.co.space.identity.verify
        for wrong in (None, "", 5, "mvo_agent_", key[:-1], key + "x", key[:-1] + ("a" if key[-1] != "a" else "b"), key.upper(), "x" + key,
                      key[10:], "mvo_agent_" + "x" * 10000, "mvo_agent_\ud800"):
            self.assertIsNone(verify(wrong))
        self.assertEqual(verify(key), "dee")

    def test_the_whole_hash_is_compared_in_constant_time(self):
        key = self.service.issue_key(self.me, "dee")["key"]
        with mock.patch.object(identity.hmac, "compare_digest", return_value=False) as compare:
            self.assertIsNone(self.co.space.identity.verify(key))
        self.assertEqual([len(value) for value in compare.call_args.args], [64, 64])

    def test_rotate_and_revoke(self):
        first = self.service.issue_key(self.me, "dee")["key"]
        second = self.service.issue_key(self.me, "dee")["key"]
        verify = self.co.space.identity.verify
        self.assertEqual((verify(first), verify(second)), (None, "dee"))
        self.service.issue_key(self.me, "eve")
        self.service.revoke_key(self.me, "dee")
        self.assertIsNone(verify(second))
        self.refused("not_found", self.service.revoke_key, self.me, "dee")
        self.refused("unknown_agent", self.service.issue_key, self.me, "zed")

    def test_only_for_invited_agents(self):
        self.co.roster.homes["new"] = "art"
        self.refused("not_invited", self.service.issue_key, self.me, "new")

    def test_last_used(self):
        key = self.service.issue_key(self.me, "dee")["key"]
        used = lambda: self.service.member(self.me, "dee")["key"]["last_used"]  # noqa: E731
        self.assertIsNone(used())
        self.co.space.identity.verify(key)
        first = used()
        self.co.clock.now += 30
        self.co.space.identity.verify(key)
        self.assertEqual(used(), first)                       # (not a write for every call)
        self.co.clock.now += 31
        self.co.space.identity.verify(key)
        self.assertEqual(used(), self.co.clock.ms())


if __name__ == "__main__":
    unittest.main()
