"""Agent Providers, the office's own records: access levels, the older Hermes API-server connections and the
migration of 0.10's records (design .work/hermes-port/design.md 2.1, 2.2, 2.7). The connections themselves (OpenClaw,
`hermes serve`, Codex) and their routes ``/api/agent-providers/*`` are the provider layer's.

Records live in ``<data>/agent-providers.json`` (0600, written only here):

    {"version": 1,
     "connections": [],   # (0.10's `hermes serve` rows: moved into the provider layer by its migration)
     "legacy":   {"<legacy hermes connection id>": {"access": "full", "profile": "", "replacedBy": ""}},
     "openclaw": {"access": "full"}}

Secrets live in ``provider_secrets`` and never reach a page. The older Hermes API-server rows and OpenClaw's gateway
address and token stay in ``vo-config.json`` (other code reads them there); this module reads and writes them through
hooks that ``server.py`` installs with ``configure()``. ``/api/office/hermes-api`` (legacy_dispatch) edits those rows.
"""

import copy
import json
import os
import shutil
import threading
import urllib.parse

import private_files
import provider_hub
import provider_secrets

FILE_NAME = "agent-providers.json"
SECRETS_FILE = provider_secrets.FILE_NAME
BACKUP_SUFFIX = ".pre-hp"
VERSION = 1
BODY_MAX_BYTES = 64 * 1024
RUN_BODY_MAX_BYTES = 512 * 1024
ACCESS_LEVELS = ("full", "chat")
PLATFORM_NAMES = {"hermes": "Hermes", "openclaw": "OpenClaw"}


def _owner(platform):
    return platform + ("'" if platform.endswith("s") else "'s")

# ── texts (design 3.6) ───────────────────────────────────────────────────
FIX_FULL_ACCESS = "Open Agent Providers, Edit the connection and choose Full access."
CHAT_ONLY_TEXTS = {
    "settings": "This connection has Chat only access: {owner} settings are not changed from here.",
    "files": "This connection has Chat only access: files on {owner} computer are not changed from here.",
    "screen": ("This connection is set up for chat only: the agent's screen needs Full access "
               "(Agent Providers, then its connection)."),
    "browser": ("This connection is set up for chat only: the agents' browser needs Full access "
                "(Agent Providers, then its connection)."),
    "admin": "This connection has Chat only access: edit the connection to see and change this.",
}
FORBIDDEN_TEXT = "Agents cannot do this through the office API."
REAUTH_TEXT = "Changing the agent platform needs your office passcode: confirm it to continue."


class ProviderError(Exception):
    """An error answered to the page as ``{ok: false, error, message, fix?, field?}``."""

    def __init__(self, code, message, status=400, fix=None, field=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.fix = fix
        self.field = field

    def payload(self):
        out = {"ok": False, "error": self.code, "message": self.message}
        if self.fix:
            out["fix"] = self.fix
        if self.field:
            out["field"] = self.field
        return out


class StoreError(ProviderError):
    def __init__(self, message):
        super().__init__("store_unreadable", message, status=409,
                         fix="Fix or remove the file named in the message, then try again.")


# ── manifests (design 3.3, 3.4, 2.7; MVW S§1.1-1.3) ──────────────────────
def _access_field(platform, what):
    return {
        "key": "access", "label": "Access", "type": "select", "default": "full",
        "options": ["full", "chat"],
        "labels": {"full": "Full access: chat and settings", "chat": "Chat only"},
        "hint": (f"Full access lets {what} be changed from the office (each change is shown to you first). "
                 "Chat only never " + ("changes them" if platform == "hermes" else "asks for that")
                 + "; chat, approvals and questions work the same."),
    }


HERMES_MENU_WRITE = [
    "profiles.create", "model.default", "toolsets.set", "skills.set", "mcp.set", "cron.pause",
    "cron.resume", "cron.run", "cron.remove", "sessions.delete", "config.patch", "env.set",
]
OPENCLAW_MENU_WRITE = [
    "agents.create", "agents.update", "agents.delete", "skills.update", "plugins.setEnabled",
    "cron.update", "cron.run", "cron.remove", "exec.approvals.set", "exec.approval.grants.revoke",
    "sessions.delete", "config.patch",
]

MANIFESTS = {
    "hermes": {
        "id": "hermes", "kind": "hermes", "transport": "serve", "label": "Hermes",
        "description": ("Hermes: connects to `hermes serve`. Every profile becomes an agent, with settings, "
                        "approvals, questions, files and the Bot Desktop."),
        "single": False,
        "detect": ["http://127.0.0.1:9119", "http://host.docker.internal:9119"],
        "fields": [
            {"key": "name", "label": "Name", "type": "text", "default": "Hermes", "placeholder": "Hermes",
             "required": True, "maxLength": 60,
             "error": "Give the connection a name of up to 60 characters."},
            {"key": "url", "label": "Hermes address", "type": "url", "default": "http://127.0.0.1:9119",
             "required": True, "schemes": ["http", "https"], "button": "find",
             "hint": ("The address `hermes serve` (or `hermes dashboard`) listens on: http://127.0.0.1:9119 by "
                      "default. From another machine use its address (https:// through a secure proxy)."),
             "error": "The address starts with http:// or https://."},
            {"key": "auth", "label": "Sign in with", "type": "select", "default": "token",
             "options": ["token", "password"],
             "labels": {"token": "Session token", "password": "Username and password"},
             "hint": ("A Hermes bound to its own machine takes a session token; one listening beyond it asks "
                      "for its username and password.")},
            {"key": "token", "label": "Session token", "type": "secret", "showIf": {"auth": "token"},
             "requiredIf": {"auth": "token"},
             "hint": ("Hermes makes a new one every time it starts, unless it is started with a token of your "
                      "own: HERMES_DASHBOARD_SESSION_TOKEN=<token> hermes serve. Enter the same token here."),
             "error": "Enter the session token."},
            {"key": "username", "label": "Username", "type": "text", "showIf": {"auth": "password"},
             "requiredIf": {"auth": "password"}, "maxLength": 128,
             "error": "Enter the username of Hermes' sign-in."},
            {"key": "password", "label": "Password", "type": "secret", "showIf": {"auth": "password"},
             "requiredIf": {"auth": "password"}, "unlessSet": "tokens", "handoff": True,
             "hint": ("Hermes' own sign-in (HERMES_DASHBOARD_BASIC_AUTH_USERNAME and _PASSWORD). It is used "
                      "once, to sign in; the office then keeps the sign-in Hermes issues and forgets the "
                      "password."),
             "handoffPlaceholder": "Not needed: signed in. Type it only to sign in again.",
             "error": "Enter the password."},
            _access_field("hermes", "Hermes' settings, the agent's files and its Bot Desktop"),
            {"key": "tokens", "label": "Sign-in tokens", "type": "secret", "system": True, "perAddress": True},
        ],
        "caps": ["chat", "sessions", "models", "effort", "attachments", "approvals", "stop", "presence",
                 "agents", "tools", "context", "questions", "plan", "observe", "settings", "media", "queue",
                 "tasks", "files", "titles", "computer", "screen", "accessLevel"],
        "computer": {"where": "machine", "ops": ["list", "read", "write", "mkdir", "remove"],
                     "writes": ["write", "mkdir", "remove"]},
        "menuWrite": HERMES_MENU_WRITE,
    },
    "hermes-api": {
        "id": "hermes-api", "kind": "hermes", "transport": "api", "label": "Hermes (legacy API server)",
        "legacy": True,
        "description": "Older API server (legacy): one profile per API server (/v1/runs), chat and approvals only.",
        "single": False,
        "fields": [
            {"key": "name", "label": "Name", "type": "text", "required": True, "maxLength": 60,
             "error": "Give the connection a name of up to 60 characters."},
            {"key": "apiUrl", "label": "API URL", "type": "url", "required": True, "schemes": ["http", "https"],
             "error": "The address starts with http:// or https://."},
            {"key": "apiKey", "label": "API key", "type": "secret"},
            _access_field("hermes", "Hermes' settings, the agent's files and its Bot Desktop"),
            {"key": "profile", "label": "Hermes profile", "type": "text", "maxLength": 128,
             "hint": "Which Hermes profile this API server runs. Used to avoid showing the same agent twice."},
        ],
        "caps": ["chat", "sessions", "approvals", "stop", "attachments", "accessLevel"],
        "menuWrite": [],
    },
    "openclaw": {
        "id": "openclaw", "kind": "openclaw", "transport": "gateway", "label": "OpenClaw",
        "description": "OpenClaw's gateway: its agents, their chats, approvals, automations and browser.",
        "single": True,
        "fields": [
            {"key": "url", "label": "Gateway address", "type": "url", "default": "ws://127.0.0.1:18789",
             "required": True, "schemes": ["ws", "wss"],
             "hint": ("OpenClaw's gateway listens on ws://127.0.0.1:18789 by default. From another machine use "
                      "its address (wss:// through a secure proxy)."),
             "error": "The address starts with ws:// or wss://."},
            {"key": "token", "label": "Gateway token", "type": "secret",
             "hint": ("On the gateway's machine: openclaw config get gateway.auth.token. The office keeps it on "
                      "its server and never shows it to the browser."),
             "fromOpenClawPlaceholder": "Read from OpenClaw's own settings"},
            _access_field("openclaw", "OpenClaw's settings, agents, automations and the agents' browser"),
        ],
        "caps": ["chat", "sessions", "models", "effort", "attachments", "approvals", "stop", "taskProgress",
                 "presence", "agents", "tools", "context", "questions", "plan", "observe", "settings", "media",
                 "queue", "tasks", "browser", "files", "computer", "progressCard", "accessLevel"],
        "computer": {"where": "workspace", "docs": True, "ops": ["list", "read", "docs", "doc", "docSet"],
                     "writes": ["docSet"]},
        "menuWrite": OPENCLAW_MENU_WRITE,
    },
}


def public_manifests():
    return copy.deepcopy(MANIFESTS)


# ── small helpers ────────────────────────────────────────────────────────
def _atomic_write_json(path, data):
    # private, keeps the owner (Docker runs as root; v0.10.1 upgrade fix)
    private_files.write_private(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def chmod_private(path):
    """Make a file private: 0600, or 0640 when it was group-readable; its owner and group stay
    (private_files.tighten). True when it is private now."""
    return private_files.tighten(path)


def normalize_url(value, schemes):
    text = str(value or "").strip()
    try:
        parts = urllib.parse.urlsplit(text)
    except ValueError:
        return ""
    if parts.scheme.lower() not in schemes or not parts.hostname or parts.username or parts.password:
        return ""
    if any(ch.isspace() for ch in text):
        return ""
    path = parts.path.rstrip("/")
    return urllib.parse.urlunsplit((parts.scheme.lower(), parts.netloc, path, parts.query, ""))


# ── the store ────────────────────────────────────────────────────────────
def _empty():
    return {"version": VERSION, "connections": [], "legacy": {}, "openclaw": {}}


class ConnectionStore:
    def __init__(self, path):
        self.path = path
        self.lock = threading.RLock()

    def load(self):
        with self.lock:
            try:
                with open(self.path, "r", encoding="utf-8") as handle:
                    raw = handle.read()
            except FileNotFoundError:
                return _empty()
            except OSError as exc:
                raise StoreError(f"{FILE_NAME} cannot be read: {exc}")
            try:
                data = json.loads(raw)
            except ValueError:
                data = None
            if not isinstance(data, dict):
                raise StoreError(f"{FILE_NAME} is damaged; it was left as it is.")
            data.setdefault("version", VERSION)
            if not isinstance(data.get("connections"), list):
                data["connections"] = []
            if not isinstance(data.get("legacy"), dict):
                data["legacy"] = {}
            if not isinstance(data.get("openclaw"), dict):
                data["openclaw"] = {}
            data["connections"] = [c for c in data["connections"] if isinstance(c, dict) and c.get("id")]
            return data

    def save(self, data):
        with self.lock:
            _atomic_write_json(self.path, data)

    def update(self, fn):
        """Read, let ``fn(data)`` change it and return a result, write it back (one lock)."""
        with self.lock:
            data = self.load()
            before = json.dumps(data, sort_keys=True)
            result = fn(data)
            if json.dumps(data, sort_keys=True) != before:
                self.save(data)
            return result


# ── module state ─────────────────────────────────────────────────────────
class _State:
    data_dir = None
    store = None
    secrets = None
    access_store = None
    hooks = {}


STATE = _State()


def configure(data_dir, access_store=None, **hooks):
    """Point the module at the office's data folder and install the server hooks:

    ``read_vo_config()`` -> dict (fresh read of vo-config.json),
    ``update_vo_config(fn)`` -> result (locked read-modify-write; ``fn(root)`` changes ``root``),
    ``after_vo_config_change()`` (reload the runtime), ``legacy_status(row)`` -> status,
    ``openclaw_info()`` -> ``{url, tokenSet, tokenSource, status, agents}``,
    ``legacy_agents()`` -> ``{legacyConnectionId: [agent rows]}``,
    ``legacy_model_ids(rows)`` -> ``{legacyConnectionId: first /v1/models id}`` (cached, never blocks).
    """
    STATE.data_dir = data_dir
    STATE.store = ConnectionStore(os.path.join(data_dir, FILE_NAME))
    STATE.secrets = provider_secrets.SecretStore(os.path.join(data_dir, SECRETS_FILE))
    STATE.access_store = access_store
    STATE.hooks = dict(hooks)
    return STATE


def _store():
    if STATE.store is None:
        raise ProviderError("not_configured", "Agent Providers is not set up on this server.", status=503)
    return STATE.store


def _hook(name, *args, default=None):
    fn = STATE.hooks.get(name)
    if not callable(fn):
        return copy.deepcopy(default)
    return fn(*args)


def load():
    return _store().load()


def _read_vo_config():
    root = _hook("read_vo_config", default={})
    return root if isinstance(root, dict) else {}


def _legacy_rows(vo_config=None):
    root = vo_config if isinstance(vo_config, dict) else _read_vo_config()
    hermes = root.get("hermes") if isinstance(root.get("hermes"), dict) else {}
    rows = hermes.get("connections") if isinstance(hermes.get("connections"), list) else []
    return [row for row in rows if isinstance(row, dict) and str(row.get("id") or "").strip()]


# ── migration (design 2.2) ───────────────────────────────────────────────
def migrate(data_dir, vo_config_path):
    """Boot migration. Idempotent and never deletes anything:
    back up vo-config.json once to ``vo-config.json.pre-hp`` (private, same owner), add
    ``legacy[<id>] = {access: "full"}`` for each API-server Hermes row, set ``openclaw.access``
    to "full" if missing, make vo-config.json (and its .bak) private: 0600, or 0640 when its group
    could read it; the owner stays (private_files). Returns a short report."""
    report = {"backup": "", "legacyAdded": [], "openclawAccess": "", "chmod": [], "errors": []}
    store = ConnectionStore(os.path.join(data_dir, FILE_NAME))
    vo_root = {}
    if vo_config_path and os.path.isfile(vo_config_path):
        backup = vo_config_path + BACKUP_SUFFIX
        if not os.path.exists(backup):
            try:
                tmp = backup + f".tmp-{os.getpid()}"
                os.close(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600))  # private before the copy
                shutil.copyfile(vo_config_path, tmp)
                private_files.keep_owner(vo_config_path, tmp)
                os.chmod(tmp, private_files.private_mode(vo_config_path))
                os.replace(tmp, backup)
                report["backup"] = backup
            except OSError as exc:
                report["errors"].append(f"backup: {exc}")
        try:
            with open(vo_config_path, "r", encoding="utf-8") as handle:
                vo_root = json.load(handle)
        except (OSError, ValueError) as exc:
            report["errors"].append(f"read vo-config.json: {exc}")
            vo_root = {}
    rows = _legacy_rows(vo_root if isinstance(vo_root, dict) else {})

    def _apply(data):
        for row in rows:
            cid = str(row.get("id")).strip()
            entry = data["legacy"].get(cid)
            if not isinstance(entry, dict):
                data["legacy"][cid] = {"access": "full"}
                report["legacyAdded"].append(cid)
            elif entry.get("access") not in ACCESS_LEVELS:
                entry["access"] = "full"
        if data["openclaw"].get("access") not in ACCESS_LEVELS:
            data["openclaw"]["access"] = "full"
            report["openclawAccess"] = "full"
        data["version"] = VERSION

    try:
        if os.path.isdir(data_dir):
            store.update(_apply)
    except ProviderError as exc:
        report["errors"].append(exc.message)
    except OSError as exc:
        report["errors"].append(f"{FILE_NAME}: {exc}")
    for path in (vo_config_path, (vo_config_path or "") + ".bak", (vo_config_path or "") + BACKUP_SUFFIX,
                 store.path, os.path.join(data_dir, SECRETS_FILE)):
        if path and os.path.isfile(path) and chmod_private(path):
            report["chmod"].append(os.path.basename(path))
    return report


# ── adapters ─────────────────────────────────────────────────────────────
class StubAdapter:
    """Stands in until the real adapter of a kind registers: offline, no agents."""

    def __init__(self, kind):
        self.kind = kind

    def status(self, cid):
        name = PLATFORM_NAMES.get(self.kind, self.kind)
        return {"state": "offline", "code": "not_started",
                "detail": f"The {name} connection is not running yet.",
                "fix": "It starts by itself once the office has the connection code for it.", "version": ""}

    def agents(self, cid):
        return []

    def close(self, cid, reason=""):
        return None


_ADAPTERS = {}
_ADAPTERS_LOCK = threading.Lock()


def adapter(kind):
    with _ADAPTERS_LOCK:
        return _ADAPTERS.get(str(kind)) or StubAdapter(str(kind))


def find_connection(cid, data=None):
    data = data if data is not None else load()
    for conn in data["connections"]:
        if conn.get("id") == cid:
            return conn
    return None


# ── access level and gates (design 2.6 M/F/R, 2.7) ───────────────────────
def connection_access(kind, cid=None):
    """'full' or 'chat'. Unknown connections count as 'chat' (fail closed), except
    OpenClaw and legacy rows from before the migration, which were always full."""
    if STATE.store is None:
        return "full"
    data = load()
    if kind == "openclaw":
        value = data["openclaw"].get("access")
        return value if value in ACCESS_LEVELS else "full"
    conn = find_connection(cid, data) if cid else None
    if conn:
        return conn.get("access") if conn.get("access") in ACCESS_LEVELS else "chat"
    entry = data["legacy"].get(str(cid or ""))
    if isinstance(entry, dict):
        return entry.get("access") if entry.get("access") in ACCESS_LEVELS else "full"
    return "chat"


def require_manage(access):
    """M: a browser session or this machine; an agent token never."""
    if access is None:
        raise ProviderError("forbidden", FORBIDDEN_TEXT, status=403)
    if getattr(access, "via_token", False) or not getattr(access, "can_manage", False):
        raise ProviderError("forbidden", FORBIDDEN_TEXT, status=403)
    return True


def chat_only_reason(kind, area):
    platform = PLATFORM_NAMES.get(kind, str(kind))
    return CHAT_ONLY_TEXTS.get(area, CHAT_ONLY_TEXTS["settings"]).format(owner=_owner(platform))


def is_serve_row(row):
    """True for a Hermes row that belongs to Agent Providers (a `hermes serve` connection): the old
    settings writers (vo-config ``hermes.connections``) must never take one in (design 5.2 C3)."""
    if not isinstance(row, dict):
        return False
    marks = {str(row.get(k) or "").strip().lower() for k in ("transport", "mode", "connectionMode", "manifest")}
    if marks & {"serve", "hermes-serve", "hermes"}:
        return True
    if not row.get("apiUrl") and row.get("url") and (row.get("auth") or row.get("profileAgents")):
        return True
    if STATE.store is None:
        return False
    rid = str(row.get("id") or "").strip()
    try:
        return bool(rid) and any(str(conn.get("id")) == rid for conn in load()["connections"])
    except ProviderError:
        return False


def legacy_access(cid):
    """A legacy (API server) Hermes row's level: 'chat' only when its entry says so; a row the
    migration has not seen yet keeps working as before the port (full)."""
    if STATE.store is None or not cid:
        return "full"
    try:
        entry = load()["legacy"].get(str(cid))
    except ProviderError:
        return "full"
    return "chat" if isinstance(entry, dict) and entry.get("access") == "chat" else "full"


def agent_access(kind, cid):
    """The level of the connection an office agent lives on (serve, legacy or OpenClaw)."""
    if kind == "openclaw":
        return connection_access("openclaw")
    if STATE.store is None or not cid:
        return "full"
    try:
        if find_connection(cid):
            return connection_access(kind, cid)
    except ProviderError:
        return "full"
    return legacy_access(cid)


def require_recent(access, access_store=None):
    """R: when the office passcode is on and the caller is not this machine, the
    passcode must have been confirmed in this browser session in the last 10 minutes."""
    store = access_store or STATE.access_store
    if access is None or not getattr(access, "protected", False) or getattr(access, "via_loopback", False):
        return True
    token = getattr(access, "session_token", "") or ""
    if store is not None and getattr(access, "via_session", False) and store.recently_confirmed(token):
        return True
    raise ProviderError("reauth_required", REAUTH_TEXT, status=403)


# ── listing ──────────────────────────────────────────────────────────────
def _legacy_row(row, data, legacy_agents):
    cid = str(row.get("id")).strip()
    entry = data["legacy"].get(cid) if isinstance(data["legacy"].get(cid), dict) else {}
    access = entry.get("access") if entry.get("access") in ACCESS_LEVELS else "full"
    enabled = row.get("enabled") is not False
    if not enabled:
        status = {"state": "offline", "code": "switched_off", "detail": "Switched off.",
                  "fix": "Switch it on to connect.", "version": ""}
    else:
        status = _hook("legacy_status", row, default=None) or {
            "state": "connecting", "code": "checking", "detail": "Checking the API server...", "fix": "",
            "version": ""}
    model = str(status.get("modelId") or "") or _seen_legacy_model(row, entry)
    status = {k: v for k, v in status.items() if k != "modelId"}
    agents = []
    for item in (legacy_agents or {}).get(cid) or [{"id": f"hermes-{cid}", "name": row.get("name") or cid,
                                                     "emoji": row.get("emoji") or ""}]:
        agents.append({"id": item.get("id"), "name": item.get("name") or "", "emoji": item.get("emoji") or "",
                       "nativeId": entry.get("profile") or "",
                       "hidden": bool(entry.get("replacedBy")),
                       "reason": "Switched to the full Hermes connection." if entry.get("replacedBy") else ""})
    return {
        "id": cid, "kind": "hermes", "transport": "api", "manifest": "hermes-api",
        "name": row.get("name") or cid, "enabled": enabled, "access": access, "status": status,
        "signsIn": False,
        "fields": {"name": row.get("name") or "", "apiUrl": row.get("apiUrl") or row.get("url") or "",
                   "access": access, "profile": entry.get("profile") or ""},
        "secrets": {"apiKey": True} if str(row.get("apiKey") or "").strip() else {},
        "agents": agents,
        "legacy": {"profile": entry.get("profile") or "", "replacedBy": entry.get("replacedBy") or "",
                   "guess": "default" if model == "hermes-agent" else model},
    }


# ── save / enable / remove ───────────────────────────────────────────────
def _invalid(field, message):
    return ProviderError("invalid", message, status=400, field=field)


def _field(manifest, key):
    for item in manifest["fields"]:
        if item["key"] == key:
            return item
    return {}


def _text(values, key, manifest, existing=""):
    if key not in values:
        return existing
    value = values.get(key)
    if value is None:
        return ""
    if not isinstance(value, str):
        raise _invalid(key, _field(manifest, key).get("error") or f"{key} must be text.")
    value = value.strip()
    limit = _field(manifest, key).get("maxLength")
    if limit and len(value) > limit:
        raise _invalid(key, _field(manifest, key).get("error") or f"{key} is too long.")
    return value


def _secret_value(values, key):
    """A typed secret, or None to keep what is stored (blank = keep)."""
    value = values.get(key)
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise _invalid(key, f"{key} must be text.")
    value = value.strip()
    if not value or len(value) > 8192 or any(ch in value for ch in "\r\n\x00"):
        raise _invalid(key, f"{key} is not a valid value.")
    return value


def _save_legacy(cid, values):
    manifest = MANIFESTS["hermes-api"]
    if not cid:
        raise ProviderError("unsupported", "New connections use the full Hermes connection.", status=400,
                            fix="Choose Hermes as the connection type.")
    updates = {}

    def _apply_vo(root):
        hermes = root.setdefault("hermes", {}) if isinstance(root.get("hermes"), dict) else None
        if hermes is None:
            root["hermes"] = hermes = {}
        rows = hermes.get("connections") if isinstance(hermes.get("connections"), list) else []
        row = next((r for r in rows if isinstance(r, dict) and str(r.get("id") or "").strip() == cid), None)
        if row is None:
            raise ProviderError("not_found", "That connection does not exist any more.", status=404)
        if "name" in values:
            name = _text(values, "name", manifest)
            if not name:
                raise _invalid("name", _field(manifest, "name")["error"])
            row["name"] = name
        if "apiUrl" in values:
            url = normalize_url(values.get("apiUrl"), ("http", "https"))
            if not url:
                raise _invalid("apiUrl", _field(manifest, "apiUrl")["error"])
            if url != normalize_url(row.get("apiUrl") or row.get("url"), ("http", "https")) \
                    and _secret_value(values, "apiKey") is None:
                # The key is bound to its address: a new address needs the key typed again.
                if str(row.get("apiKey") or "").strip():
                    raise _invalid("apiKey", "Enter the API key again for the new address.")
            row["apiUrl"] = url
        key = _secret_value(values, "apiKey")
        if key is not None:
            row["apiKey"] = key
        updates["changed"] = True
        return True

    access = values.get("access")
    if access is not None and access not in ACCESS_LEVELS:
        raise _invalid("access", "Choose Full access or Chat only.")
    profile = _text(values, "profile", manifest, None) if "profile" in values else None
    if any(k in values for k in ("name", "apiUrl", "apiKey")):
        if not callable(STATE.hooks.get("update_vo_config")):
            raise ProviderError("not_configured", "Saving is not available on this server.", status=503)
        STATE.hooks["update_vo_config"](_apply_vo)
    elif not any(str(r.get("id")).strip() == cid for r in _legacy_rows()):
        raise ProviderError("not_found", "That connection does not exist any more.", status=404)

    def _apply(data):
        entry = data["legacy"].setdefault(cid, {"access": "full"})
        if access is not None:
            entry["access"] = access
        if profile is not None:
            entry["profile"] = profile
    _store().update(_apply)
    if updates.get("changed"):
        _hook("after_vo_config_change")
    return cid


def _norm_session(kind, native, session):
    """A chat's key as its provider writes it: OpenClaw's ``agent:<id>:<rest>`` in lower case (a bare key placed under
    the agent), the others as they are."""
    session = str(session or "").strip()[:400]
    if kind == "openclaw" and session:
        text, agent = session.lower(), str(native or "").strip().lower()
        return f"agent:{agent}:{text}" if not text.startswith("agent:") and agent else text
    return session


def office_id_for(cid, native):
    """The office agent id of a provider agent (serve: profileAgents; OpenClaw: its own id)."""
    if cid == "openclaw" or STATE.store is None:
        return str(native or "")
    conn = find_connection(cid)
    return str(((conn or {}).get("profileAgents") or {}).get(str(native or "")) or "")


def _seen_legacy_model(row, entry):
    """The last /v1/models id this API-server row answered at its current address (kept in its legacy entry)."""
    url = str(row.get("apiUrl") or row.get("url") or "")
    return str(entry.get("modelId") or "") if entry.get("modelUrl") == url else ""


def remember_legacy_model(lid, url, model_id):
    """Keep the first /v1/models id an API-server row answered (design 2.10's guess), so the profile it
    reaches stays hidden while that server is down or the office restarts. True when it changed."""
    lid, url, model_id = str(lid or "").strip(), str(url or ""), str(model_id or "").strip()[:128]
    if STATE.store is None or not lid or not model_id:
        return False
    entry = load()["legacy"].get(lid)
    if isinstance(entry, dict) and entry.get("modelId") == model_id and entry.get("modelUrl") == url:
        return False

    def _apply(data):
        data["legacy"].setdefault(lid, {"access": "full"}).update({"modelId": model_id, "modelUrl": url})
    _store().update(_apply)
    return True


def serve_connections_enabled():
    return STATE.store is not None and any(
        (c.get("kind") or "hermes") == "hermes" and c.get("enabled") is not False for c in load()["connections"])


def _legacy_model_ids(conn, legacy_rows, legacy_map):
    """{legacy id: first /v1/models id} of the enabled, not switched API-server rows on this connection's
    machine: live from the server's status probe (``legacy_model_ids(rows)`` hook, never blocks), else the
    last id seen at the row's address."""
    import discovery
    rows = [row for row in legacy_rows
            if row.get("enabled") is not False
            and not ((legacy_map.get(str(row.get("id")).strip()) or {}).get("replacedBy"))
            and discovery.same_machine(conn.get("url"), row.get("apiUrl") or row.get("url"))]
    if not rows:
        return {}
    live = _hook("legacy_model_ids", rows, default={}) or {}
    out = {}
    for row in rows:
        lid = str(row.get("id")).strip()
        entry = legacy_map.get(lid) if isinstance(legacy_map.get(lid), dict) else {}
        model = str(live.get(lid) or "") or _seen_legacy_model(row, entry)
        if model:
            out[lid] = model
    return out


# ── the switch (design 2.10) ─────────────────────────────────────────────
# ── agents of the chat routes (design 2.6, 4.1) ──────────────────────────
NOT_HERE_TEXT = "This agent's chat does not use the Agent Providers routes."
GONE_TEXT = "This agent is not in the office any more."
_ERROR_STATUS = {"unsupported": 400, "bad_request": 400, "invalid": 400, "chat_only": 403, "forbidden": 403,
                 "reauth_required": 403, "not_found": 404, "gone": 404, "not_pending": 409, "conflict": 409,
                 "busy": 409, "too_large": 413, "offline": 503, "unreachable": 503, "signin_needed": 503,
                 "auth_rejected": 503, "not_started": 503, "timeout": 504}


class AgentRef(str):
    """An agent as adapters see it: the string is the provider's own id (Hermes profile,
    OpenClaw agent id); ``office_id``, ``cid``, ``kind`` and ``transport`` say where it lives."""

    def __new__(cls, native, office_id="", cid="", kind="", transport=""):
        obj = super().__new__(cls, str(native or ""))
        obj.native = str(native or "")
        obj.profile = obj.native
        obj.office_id = str(office_id or native or "")
        obj.cid = str(cid or "")
        obj.kind = str(kind or "")
        obj.transport = str(transport or "")
        return obj


class Target:
    def __init__(self, kind, transport, cid, native, office_id, adapter_obj=None, conn=None, row=None):
        self.kind, self.transport, self.cid, self.native = kind, transport, cid, native
        self.office_id, self.adapter, self.conn, self.row = office_id, adapter_obj, conn, row
        self.ref = AgentRef(native, office_id, cid, kind, transport)

    def key(self, session):
        return provider_hub.chat_key(self.cid, self.native, _norm_session(self.kind, self.native, session))


TRANSPORT_NAMES = {"claude-code": "claude-code", "claudecode": "claude-code", "claude": "claude-code",
                   "opencode": "opencode", "antigravity": "antigravity", "builtin": "builtin"}


def resolve_agent(office_id):
    office_id = str(office_id or "").strip()[:200]
    if not office_id:
        raise _invalid("agent", "Which agent?")
    if STATE.store is not None:
        for conn in load()["connections"]:
            for profile, mapped in (conn.get("profileAgents") or {}).items():
                if mapped == office_id:
                    kind = conn.get("kind") or "hermes"
                    return Target(kind, "hermes-serve", conn["id"], profile, office_id, adapter(kind), conn)
    row = _hook("roster_agent", office_id, default=None)
    if not isinstance(row, dict):
        raise ProviderError("gone", GONE_TEXT, status=404, fix="Reload the office page.")
    kind = str(row.get("providerKind") or row.get("providerId") or "openclaw")
    if kind == "openclaw":
        native = str(row.get("providerAgentId") or row.get("id") or office_id)
        return Target("openclaw", "openclaw", "openclaw", native, office_id, adapter("openclaw"), None, row)
    transport = "hermes-api" if kind == "hermes" else TRANSPORT_NAMES.get(kind, kind)
    return Target(kind, transport, str(row.get("providerConnectionId") or row.get("connectionId") or ""),
                  str(row.get("providerAgentId") or office_id), office_id, None, None, row)


def _adapter_error(exc):
    code = getattr(exc, "code", None)
    if not isinstance(code, str) or not code:
        return None
    message = getattr(exc, "message", None) or getattr(exc, "detail", None) or str(exc)
    status = getattr(exc, "status", None)
    if not isinstance(status, int) or status < 400:
        status = _ERROR_STATUS.get(code, 502)
    return ProviderError(code, str(message)[:500], status=status, fix=getattr(exc, "fix", None) or None)


def invoke(target, name, *args, **kwargs):
    """Call an adapter method for a chat route; adapter errors become ProviderErrors."""
    if target.adapter is None:
        raise ProviderError("unsupported", NOT_HERE_TEXT, status=400)
    if target.transport == "hermes-serve" and (target.conn or {}).get("enabled") is False:
        raise ProviderError("offline", "This Hermes connection is switched off.", status=503,
                            fix="Open Agent Providers and switch it on.")
    fn = getattr(target.adapter, name, None)
    if not callable(fn):
        raise ProviderError("unsupported", "This agent platform does not offer that.", status=400)
    if target.kind == "openclaw":
        _hook("openclaw_start")
    try:
        return fn(*args, **kwargs)
    except ProviderError:
        raise
    except Exception as exc:
        err = _adapter_error(exc)
        if err is None:
            raise ProviderError("adapter_error", "The agent platform answered with an error: " + str(exc)[:200],
                                status=502)
        raise err


def _can_manage(access):
    return access is not None and not getattr(access, "via_token", False) and bool(getattr(access, "can_manage", False))


# ── /api/agent-providers extras: test, detect, reconnect, sync, call ─────
def _probe_hermes(url, timeout=2.5):
    """``{url, version, authRequired}`` when a Hermes backend answers its public status page."""
    import urllib.request
    try:
        req = urllib.request.Request(url.rstrip("/") + "/api/status", headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 (fixed candidate list)
            data = json.loads(res.read(65536).decode("utf-8", "replace"))
    except Exception:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("version"), str) or "auth_required" not in data:
        return None
    return {"url": url, "version": data["version"][:40], "authRequired": bool(data.get("auth_required"))}


def test_connection(body):
    kind = str((body or {}).get("kind") or "").strip()
    transport = str((body or {}).get("transport") or "").strip()
    cid = str((body or {}).get("id") or "").strip()
    values = dict((body or {}).get("values") or {}) if isinstance((body or {}).get("values"), dict) else {}
    if kind == "openclaw":
        result = invoke(Target("openclaw", "openclaw", "openclaw", "", "", adapter("openclaw")), "test", values)
        return dict(result or {}, ok=bool((result or {}).get("ok")))
    if kind == "hermes" and transport == "api":
        if not str(values.get("apiKey") or "").strip() and cid:
            row = next((r for r in _legacy_rows() if str(r.get("id")).strip() == cid), {})
            values["apiKey"] = row.get("apiKey") or ""
        return _hook("legacy_test", values, default={"ok": False, "code": "unsupported",
                                                      "detail": "The office cannot test this connection."})
    if kind != "hermes":
        raise ProviderError("invalid", "Unknown connection type.", status=400, field="kind")
    url = normalize_url(values.get("url") or (find_connection(cid) or {}).get("url") or "", ("http", "https"))
    if not url:
        raise _invalid("url", _field(MANIFESTS["hermes"], "url")["error"])
    values["url"] = url
    if cid and STATE.secrets is not None:
        for field in ("token", "password"):
            if not str(values.get(field) or "").strip():
                stored = STATE.secrets.get("hermes", cid, field)
                if stored:
                    values[field] = stored
        values.setdefault("connectionId", cid)
    fn = getattr(adapter("hermes"), "test", None)
    if callable(fn):
        try:
            result = fn(values)
        except Exception as exc:
            err = _adapter_error(exc) or ProviderError("adapter_error", str(exc)[:200], status=502)
            return {"ok": False, "code": err.code, "detail": err.message, "fix": err.fix or ""}
        return result if isinstance(result, dict) else {"ok": False, "code": "adapter_error", "detail": ""}
    found = _probe_hermes(url)
    if not found:
        return {"ok": False, "code": "unreachable", "detail": "Nothing answers as Hermes at this address.",
                "fix": "Check that `hermes serve` is running there."}
    return {"ok": False, "code": "not_started", "version": found["version"],
            "detail": f"Hermes {found['version']} answers here, but the office cannot check the sign-in yet.",
            "fix": "Save the connection; it signs in by itself."}


# ── /api/office/chat-sessions branch for serve agents (design 2.6) ──────────────
def is_serve_agent(office_id):
    """True when the office agent lives on a `hermes serve` connection (cheap: the record only)."""
    if STATE.store is None or not office_id:
        return False
    try:
        return any(office_id in (conn.get("profileAgents") or {}).values() for conn in load()["connections"])
    except ProviderError:
        return False


def _send(handler, payload, status=200):
    handler._send_json(payload, status)
    return True


# ── /api/agent-chat/* for the agents not on the provider layer ───────────────────────────────────────────────────
# (the layer answers its own agents' chat routes: server._pl_layer_chat.) The office's agent menu and Agent Workspace
# read an agent's capability manifest at GET /api/agent-chat/can; these agents chat in the provider layer's window
# (the office bridge), so every other chat route answers "unsupported".
CHAT_PREFIX = "/api/agent-chat"


def chat_handles(path):
    return path == CHAT_PREFIX or path.startswith(CHAT_PREFIX + "/")


def _q(query, name, default=""):
    value = (query or {}).get(name)
    if isinstance(value, list):
        value = value[0] if value else default
    return str(value if value is not None else default)[:2000]


_REGISTRY_CAPS = ("sessions", "history", "stop", "attachments", "approvals", "context", "tools")


def _registry_can(target, manage):
    """Agents that keep their own chat path (legacy Hermes API, Claude Code, ...):
    the manifest is built from their registry flags (design 4.1 'others')."""
    row = target.row or {}
    raw = row.get("capabilities")
    flags = set(raw) if isinstance(raw, list) else {k for k, v in (raw or {}).items() if v} if isinstance(raw, dict) else set()
    overrides = row.get("capabilityOverrides") if isinstance(row.get("capabilityOverrides"), dict) else {}
    on = lambda name, default=False: bool(overrides.get(name, name in flags or default))  # noqa: E731
    approvals = on("approvals")
    caps = {"stream": True, "sessions": on("sessions"), "sessionCreate": on("sessionCreate", on("sessions")),
            "sessionRename": False, "sessionDelete": on("sessionDelete"), "history": on("history", on("sessions")),
            "stop": True, "models": False, "effort": False, "context": target.transport == "hermes-api",
            "attachments": on("attachments"), "files": False, "approvals": approvals,
            "approvalOptions": ["allow-once", "deny"] if approvals else [], "questions": False, "secrets": False,
            "plan": False, "progressCard": False, "tasks": False, "taskSteer": False, "queue": "local",
            "observe": False, "presence": False, "titles": False, "media": False, "browser": False,
            "screen": False, "computer": False, "computerWrite": False}
    access = connection_access("hermes", target.cid) if target.kind == "hermes" else "full"
    return {"ok": True, "agent": target.office_id, "kind": target.kind, "transport": target.transport,
            "view": "default", "manage": manage, "access": access,
            "connection": {"id": target.cid, "name": row.get("provider") or target.kind,
                           "state": "connected" if row.get("available") is not False else "offline",
                           "detail": "", "fix": ""},
            "caps": caps, "locked": {}, "limits": {}, "prefs": {}}


def chat_dispatch(handler, method, path, query=None):
    """Answer ``/api/agent-chat/*`` for an agent the provider layer does not run. True when answered."""
    access = handler._vo_access()
    try:
        if method in ("GET", "HEAD"):
            if path != CHAT_PREFIX + "/can":
                raise ProviderError("unsupported", NOT_HERE_TEXT, status=400)
            return _send(handler, _registry_can(resolve_agent(_q(query, "agent")), _can_manage(access)))
        if method == "POST":
            body = handler._read_json_body(max_bytes=RUN_BODY_MAX_BYTES if path == CHAT_PREFIX + "/runs" else BODY_MAX_BYTES)
            if not isinstance(body, dict):
                raise ProviderError("invalid", "The request body must be a JSON object.", status=400)
            require_manage(access)
            resolve_agent(body.get("agent"))   # (an unknown agent: 404)
            raise ProviderError("unsupported", NOT_HERE_TEXT, status=400)
        raise ProviderError("not_found", "This Agent Providers call is not available.", status=404)
    except ProviderError as exc:
        return _send(handler, exc.payload(), exc.status)


# ── v0.11: Hermes API-server connections beside the copied provider layer ─
# With the layer on, /api/agent-providers* is the layer's and it speaks only `hermes serve`. The older API-server rows
# (vo-config.json hermes.connections, 0.7.x) stay on VO's Python path: their settings are here. Only those rows: never
# a serve connection or OpenClaw (that would start VO's Python Hermes serve link or gateway client beside the layer).
LEGACY_PREFIX = "/api/office/hermes-api"


def legacy_handles(path):
    return path == LEGACY_PREFIX or path.startswith(LEGACY_PREFIX + "/")


def _legacy_view(cid=None):
    data = load()
    legacy_agents = _hook("legacy_agents", default={}) or {}
    rows = [_legacy_row(row, data, legacy_agents) for row in _legacy_rows()
            if cid is None or str(row.get("id")).strip() == cid]
    return rows


def _legacy_status(cid):
    return next(iter(_legacy_view(cid)), {}).get("status") or {}


def legacy_list():
    return {"ok": True, "providers": _legacy_view(), "manifests": {"hermes-api": public_manifests()["hermes-api"]}}


def _legacy_id(body):
    cid = str((body or {}).get("id") or "").strip()
    if not cid or not any(str(r.get("id")).strip() == cid for r in _legacy_rows()):
        raise ProviderError("not_found", "That connection does not exist any more.", status=404)
    return cid


def _legacy_vo_rows(cid, change):
    """Apply ``change(rows, index)`` to vo-config.json hermes.connections for row ``cid``."""
    if not callable(STATE.hooks.get("update_vo_config")):
        raise ProviderError("not_configured", "Saving is not available on this server.", status=503)

    def _apply_vo(root):
        hermes = root.get("hermes") if isinstance(root.get("hermes"), dict) else {}
        rows = hermes.get("connections") if isinstance(hermes.get("connections"), list) else []
        index = next((i for i, r in enumerate(rows) if isinstance(r, dict) and str(r.get("id") or "").strip() == cid),
                     None)
        if index is None:
            raise ProviderError("not_found", "That connection does not exist any more.", status=404)
        change(rows, index)
    STATE.hooks["update_vo_config"](_apply_vo)
    _hook("after_vo_config_change")


def legacy_post(action, body):
    """save / test / enable / reconnect / remove for one API-server row (0.10's own rules for save and test)."""
    if action == "test":
        return test_connection(dict(body, kind="hermes", transport="api"))
    cid = _legacy_id(body)
    if action == "save":
        values = body.get("values") if isinstance(body.get("values"), dict) else {}
        if "name" in body and "name" not in values:
            values = dict(values, name=body.get("name"))
        _save_legacy(cid, values)
        return {"ok": True, "id": cid, "status": _legacy_status(cid)}
    if action == "enable":
        on = bool(body.get("on", True))
        _legacy_vo_rows(cid, lambda rows, i: rows[i].__setitem__("enabled", on))
        return {"ok": True, "status": _legacy_status(cid)}
    if action == "reconnect":
        _hook("legacy_reset_status", cid)
        return {"ok": True, "status": {"state": "connecting", "code": "checking",
                                       "detail": "Checking the API server...", "fix": "", "version": ""}}
    if action == "remove":
        _legacy_vo_rows(cid, lambda rows, i: rows.pop(i))
        _store().update(lambda data: data["legacy"].pop(cid, None) is not None)
        _hook("refresh_discovery")
        return {"ok": True, "agents": []}
    raise ProviderError("not_found", "This Agent Providers call is not available.", status=404)


def legacy_dispatch(handler, method, path, query=None):
    """Answer ``/api/office/hermes-api`` (GET: the API-server rows) and ``/api/office/hermes-api/<action>`` (POST)."""
    try:
        require_manage(handler._vo_access())
        if path == LEGACY_PREFIX and method in ("GET", "HEAD"):
            return _send(handler, legacy_list())
        if method == "POST" and path.startswith(LEGACY_PREFIX + "/"):
            body = handler._read_json_body(max_bytes=BODY_MAX_BYTES)
            if not isinstance(body, dict):
                raise ProviderError("invalid", "The request body must be a JSON object.", status=400)
            return _send(handler, legacy_post(path[len(LEGACY_PREFIX) + 1:], body))
        raise ProviderError("not_found", "This Agent Providers call is not available.", status=404)
    except ProviderError as exc:
        return _send(handler, exc.payload(), exc.status)
    except provider_secrets.SecretStoreError as exc:
        return _send(handler, {"ok": False, "error": "store_unreadable", "message": str(exc)}, 409)
