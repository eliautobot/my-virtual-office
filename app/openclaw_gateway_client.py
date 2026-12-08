"""The office's own OpenClaw gateway calls (they go through the provider layer: provider_layer_gateway.py): their
errors, and the words a connection short of gateway scopes shows.
"""

from __future__ import annotations

from typing import Any

# What the chat cannot work without: chat, sessions and the agent list need read + write (Full access also needs
# operator.admin: settings writes, the agents' browser, admin reads).
_NEEDED_CHAT = ("operator.read", "operator.write")

SCOPE_MISSING_FIX = ("OpenClaw gives no permission to a token-only connection that does not come from its own "
                     "computer (for example a Docker bridge network or another machine). Run the office on the "
                     "OpenClaw computer (or with Docker host networking), or pair the office with OpenClaw as a device.")
SCOPE_LIMITED_FIX = "Approve the office with full access in OpenClaw, or set this connection to Chat only."


def scope_problem(missing: Any, fix: str | None = None) -> dict[str, Any] | None:
    """Provider status words for a connection that is up but short of scopes; None when nothing is missing.
    Without read/write nothing works ("error"); without only operator.admin chat still works ("connected",
    code scope_limited). Never a plain "Connected"."""
    missing = [str(scope) for scope in (missing or []) if scope]
    if not missing:
        return None
    names = ", ".join(missing)
    if set(missing) & set(_NEEDED_CHAT):
        return {"state": "error", "code": "scope_missing", "missingScopes": missing,
                "detail": f"Connected, but OpenClaw did not give this office permission (missing {names}), "
                          "so its agents cannot chat or be listed.",
                "fix": fix or SCOPE_MISSING_FIX}
    return {"state": "connected", "code": "scope_limited", "missingScopes": missing,
            "detail": f"Connected, but OpenClaw did not give this office full access (missing {names}): chat "
                      "works, settings and the agents' browser do not.",
            "fix": SCOPE_LIMITED_FIX}


class GatewayClientError(RuntimeError):
    """A gateway call that did not get an answer."""


class GatewayUnavailableError(GatewayClientError):
    """No ready gateway connection in time."""


class GatewayDisconnectedError(GatewayClientError):
    """The gateway connection changed after a request may have been sent."""
