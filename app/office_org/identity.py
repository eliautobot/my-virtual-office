"""Per-agent keys (docs/dev/ORGANIZATION-CONTRACT.md sections 3 and 7).

A key proves which agent is calling "/api/org/agent/<tool>" and "/api/org/mcp". It is 256 bits from the system's
random source, shown once when it is made and kept only as a SHA-256 hash (a random key needs no slow hash). An agent
has one key: a new one replaces it at once, and one that leaves the company loses it.
"""

import hashlib
import hmac
import secrets

from .model import OrgError

KEY_PREFIX = "mvo_agent_"
SHOWN = 6                         # characters of the random part a person may see again, to tell keys apart
KEY_MAX = 200
USED_EVERY_MS = 60000


def is_agent_key(token):
    return isinstance(token, str) and token.startswith(KEY_PREFIX)


def _hash(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def bearer(headers):
    """The token of an Authorization: Bearer header, or ''."""
    scheme, _, token = str(headers.get("Authorization") or "").strip().partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""


class Identity:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def issue(tx, agent):
        """A new key for the agent inside an open change, replacing the one it had. The only time the key is known."""
        if tx.value("SELECT state FROM member WHERE agent = ?", (agent,), "not_invited") == "not_invited":
            raise OrgError(409, "not_invited", "Invite this agent before giving it a key.")
        token = KEY_PREFIX + secrets.token_urlsafe(32)
        row = {"hash": _hash(token), "prefix": token[:len(KEY_PREFIX) + SHOWN], "created": tx.now, "last_used": None}
        tx.upsert("agent_key", agent, row, "agent")
        return {"agent": agent, "key": token, "prefix": row["prefix"], "created": tx.now}

    @staticmethod
    def revoke(tx, agent):
        """True when the agent had a key."""
        return bool(tx.run("DELETE FROM agent_key WHERE agent = ?", (agent,)))

    def verify(self, token):
        """The agent a key belongs to, or None. Every stored candidate is compared in constant time."""
        if not is_agent_key(token) or len(token) > KEY_MAX or not token.isascii():
            return None
        digest = _hash(token)
        found = None
        with self.store.read() as tx:
            now = tx.now
            for row in tx.query("SELECT agent, hash, last_used FROM agent_key WHERE prefix = ?", (token[:len(KEY_PREFIX) + SHOWN],)):
                if hmac.compare_digest(row["hash"], digest):
                    found = row
        if found is None:
            return None
        if now - (found["last_used"] or 0) >= USED_EVERY_MS:
            with self.store.write() as tx:
                tx.run("UPDATE agent_key SET last_used = ? WHERE agent = ? AND hash = ?", (now, found["agent"], digest))
        return found["agent"]
