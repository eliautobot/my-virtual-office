#!/usr/bin/env python3
"""The office's OpenClaw device identity (openclaw_device.py: the key and its pairing, used to sign the short connection
that checks the saved gateway address; the provider layer pairs on its own): the signed connect block matches
OpenClaw's payload v3 (both signers), the key file stays private, repair keeps the key and forget drops it.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import stat
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
for path in (os.path.join(HERE, "..", "app"), HERE):
    if path not in sys.path:
        sys.path.insert(0, path)

import ed25519_ref  # noqa: E402
import openclaw_device  # noqa: E402
from openclaw_device import OpenClawDevice, gateway_key, is_loopback_url, pairing_status  # noqa: E402

CLIENT = {"id": "gateway-client", "version": "0.10.1", "platform": "server", "mode": "backend"}
FULL = ["operator.read", "operator.write", "operator.approvals", "operator.questions", "operator.admin"]


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def v3_payload(block: dict, scopes: list[str], token: str) -> bytes:
    return "|".join(["v3", block["id"], CLIENT["id"], CLIENT["mode"], "operator", ",".join(scopes),
                     str(block["signedAt"]), token, block["nonce"], "server", ""]).encode()


class DeviceUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.path = os.path.join(self.dir, openclaw_device.FILE_NAME)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def check_block(self, device: OpenClawDevice) -> None:
        block = device.sign_connect({"nonce": "nonce-1", "ts": 1737264000000}, CLIENT, "operator", FULL, "tok")
        public = unb64(block["publicKey"])
        self.assertEqual(len(public), 32)
        self.assertNotIn("=", block["publicKey"] + block["signature"])
        self.assertEqual(block["id"], hashlib.sha256(public).hexdigest())
        self.assertEqual((block["nonce"], block["signedAt"]), ("nonce-1", 1737264000000))
        self.assertTrue(ed25519_ref.verify(public, v3_payload(block, FULL, "tok"), unb64(block["signature"])))
        self.assertFalse(ed25519_ref.verify(public, v3_payload(block, FULL, "other"), unb64(block["signature"])))

    def test_signed_block_matches_payload_v3(self) -> None:
        self.check_block(OpenClawDevice(self.dir))

    def test_builtin_signer_without_cryptography(self) -> None:
        saved = openclaw_device._CryptoKey
        openclaw_device._CryptoKey = None
        try:
            self.assertEqual(openclaw_device.signer_name(), "builtin")
            self.check_block(OpenClawDevice(self.dir))
        finally:
            openclaw_device._CryptoKey = saved
        if saved is not None:  # the same key signs the same bytes either way (Ed25519 is deterministic)
            seed = os.urandom(32)
            self.assertEqual(ed25519_ref.public_key(seed), openclaw_device._public_key(seed))
            self.assertEqual(ed25519_ref.sign(seed, b"x"), openclaw_device._sign(seed, b"x"))

    def test_rfc8032_vector(self) -> None:
        seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        self.assertEqual(ed25519_ref.public_key(seed).hex(),
                         "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        self.assertTrue(ed25519_ref.sign(seed, b"").hex().startswith("e5564300c360ac729086e2cc806e828a"))

    def test_no_block_without_a_usable_challenge(self) -> None:
        device = OpenClawDevice(self.dir)
        for challenge in (None, {}, {"nonce": "", "ts": 1}, {"nonce": "n"}, {"nonce": "n", "ts": True},
                          {"nonce": "n", "ts": -1}, {"nonce": "n", "ts": "1"}):
            self.assertIsNone(device.sign_connect(challenge, CLIENT, "operator", FULL, "tok"))

    def test_key_file_is_private_and_never_public(self) -> None:
        device = OpenClawDevice(self.dir)
        device.sign_connect({"nonce": "n", "ts": 1}, CLIENT, "operator", FULL, "tok")
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)
        record = json.load(open(self.path))
        device.note_hello("ws://gw.example:18789", {"deviceToken": "secret-device-token", "scopes": FULL})
        public = json.dumps(device.public("ws://gw.example:18789"))
        for secret in (record["privateKey"], "secret-device-token"):
            self.assertNotIn(secret, public)
        self.assertEqual(json.load(open(self.path))["deviceToken"], "secret-device-token")
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)
        self.assertEqual(device.public("ws://gw.example:18789")["state"], "paired")

    def test_repair_keeps_the_key_forget_drops_it(self) -> None:
        device = OpenClawDevice(self.dir)
        device.note_hello("ws://gw.example:1", {"deviceToken": "t", "scopes": FULL})
        first = device.public("ws://gw.example:1")["deviceId"]
        device.repair()
        self.assertEqual(device.public("ws://gw.example:1"), {"state": "unpaired", "signer": openclaw_device.signer_name(),
                                                            "gateway": "gw.example:1", "deviceId": first})
        self.assertNotIn("deviceToken", json.load(open(self.path)))
        device.forget()
        self.assertFalse(os.path.exists(self.path))
        device.sign_connect({"nonce": "n", "ts": 1}, CLIENT, "operator", FULL, "tok")
        self.assertNotEqual(OpenClawDevice(self.dir).public("ws://gw.example:1")["deviceId"], first)

    def test_unreadable_file_makes_a_new_identity(self) -> None:
        with open(self.path, "w") as handle:
            handle.write("{not json")
        block = OpenClawDevice(self.dir).sign_connect({"nonce": "n", "ts": 1}, CLIENT, "operator", FULL, "tok")
        self.assertTrue(block and len(block["id"]) == 64)

    def test_loopback_and_keys(self) -> None:
        for url in ("ws://127.0.0.1:18789", "ws://localhost:1", "ws://[::1]:2", "ws://127.0.0.2:3"):
            self.assertTrue(is_loopback_url(url), url)
        for url in ("ws://host.docker.internal:18789", "ws://172.17.0.1:18789", "wss://gw.example", "", "nonsense"):
            self.assertFalse(is_loopback_url(url), url)
        self.assertEqual(gateway_key("wss://GW.example/path"), "gw.example:443")
        self.assertEqual(OpenClawDevice(self.dir).public("ws://127.0.0.1:18789")["state"], "off")
        self.assertFalse(os.path.exists(self.path))  # asking costs nothing: no key is made

    def test_pairing_words(self) -> None:
        self.assertIsNone(pairing_status({"state": "paired"}))
        words = pairing_status({"state": "pending", "requestId": "req-1"})
        self.assertEqual((words["state"], words["requestId"]), ("pairing", "req-1"))
        self.assertIn("openclaw devices approve req-1", words["detail"])
        self.assertIn("Control UI", words["detail"])
        self.assertNotIn("—", words["detail"] + words["fix"] + words["lead"])


if __name__ == "__main__":
    unittest.main()
