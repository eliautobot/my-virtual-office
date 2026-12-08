"""Apps built into the office (v0.15): each opens in a window of its own from an icon in the office's corner.

The first is Host-Caster, the AI radio (https://host-caster.com). Its web app ships with the office (``apps/hostcaster/
bundle``, built by Host-Caster's ``app/scripts/build-office.mjs``) and newer copies come from host-caster.com into the
data folder (``apps/hostcaster/versions/<version>``), checked by size and SHA-256 before they are used. The office serves
the newer of the two at ``/apps/hostcaster/`` and gives it what a web page cannot do (Host-Caster's
``core/native/office.ts`` is the other side):

- the music folders of the computer the office runs on: listed, scanned and played with byte ranges;
- calls to AI and voices on the home network (an address on this network only; Full access);
- updates of the copy (Full access).

Host-Caster's account, plans and sync stay Host-Caster's: the app talks to its own server with its own sign-in.

Routes (server.py hands every /apps/ and /api/apps path to ``handle``):

    GET    /api/apps                                        the apps and their office-wide settings
    PUT    /api/apps/hostcaster                             {shown}                                 Full access
    GET    /apps/hostcaster/<file>                          the app's files
    GET    /api/apps/hostcaster/config
    GET    /api/apps/hostcaster/music/folders
    POST   /api/apps/hostcaster/music/folders               {path}                                  Full access
    DELETE /api/apps/hostcaster/music/folders/<id>                                                  Full access
    GET    /api/apps/hostcaster/music/scan
    GET    /api/apps/hostcaster/music/file/<id>/<path>      (ranges)
    GET    /api/apps/hostcaster/music/browse?path=                                                  Full access
    *      /api/apps/hostcaster/relay?url=                  home network addresses only             Full access
    GET    /api/apps/hostcaster/update[?now=1]
    POST   /api/apps/hostcaster/update/install                                                      Full access
    GET    /api/apps/hostcaster/hosts                       the radio hosts' looks in this office (v0.16)
    PUT    /api/apps/hostcaster/hosts/<host id>             {appearance, gender, dance}             a person
    DELETE /api/apps/hostcaster/hosts/<host id>             back to the look made from its colour   a person

The radio hosts (v0.16): Host-Caster's hosts appear in the office as characters of their own in the browser where that
person's Host-Caster runs (radio/radio-office.js). Their look is made from each host's colour; a look changed in Agent
Studio is kept here, in the office's data (apps/hostcaster/hosts.json), by the host's id only (no name, no account).
Like the rest of the apps, people only: agents' tokens get 403.
"""

import base64
import hashlib
import http.client
import io
import ipaddress
import json
import os
import re
import shutil
import socket
import ssl
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import data_owner

APP_ID = "hostcaster"
APP_NAME = "Host-Caster"
BUNDLE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "apps", APP_ID, "bundle")
UPDATE_URL = (os.environ.get("VO_HOSTCASTER_UPDATE_URL") or "https://host-caster.com/download/office/latest.json").strip()
CHECK_EVERY_S = 3 * 60 * 60
CHECK_NOW_MIN_S = 30
MANIFEST_MAX = 64 * 1024
ARCHIVE_MAX = 100 * 1024 * 1024
UNPACKED_MAX = 300 * 1024 * 1024
UNPACKED_FILES_MAX = 5000
KEEP_VERSIONS = 2

SCAN_MAX_FILES = 50_000
SCAN_MAX_DEPTH = 12
FOLDERS_MAX = 20
RELAY_BODY_MAX = 32 * 1024 * 1024
RELAY_TIMEOUT_S = 600

AUDIO_MIME = {
    "mp3": "audio/mpeg", "m4a": "audio/mp4", "m4b": "audio/mp4", "mp4": "audio/mp4", "aac": "audio/aac",
    "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac", "wav": "audio/wav",
    "wave": "audio/wav", "webm": "audio/webm", "weba": "audio/webm", "aif": "audio/aiff", "aiff": "audio/aiff",
    "caf": "audio/x-caf",
}
# music files a browser does not play: counted, so Host-Caster can say why they are not there
UNSUPPORTED = {"wma", "ape", "wv", "mpc", "dsf", "dff", "mka", "ra", "rm", "mid", "midi", "ac3", "dts", "amr"}
# folders never offered or read (the system's own)
SYSTEM_DIRS = ("/proc", "/sys", "/dev", "/run", "/boot", "/etc", "/bin", "/sbin", "/lib", "/lib64", "/usr", "/var/lib",
               "/snap")

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".map": "application/json",
}

# headers a relayed AI or voice call may carry (keys and the request's own description), and what comes back
RELAY_REQUEST_HEADERS = {"accept", "accept-language", "authorization", "content-type", "x-api-key", "xi-api-key",
                         "anthropic-version", "anthropic-beta", "openai-organization", "openai-project", "x-goog-api-key",
                         "range", "cache-control"}
RELAY_RESPONSE_HEADERS = {"content-type", "content-length", "content-encoding", "content-range", "accept-ranges",
                          "cache-control", "x-request-id", "openai-processing-ms"}
PROXY_ERROR_HEADER = "x-hc-proxy-error"


class AppError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# ── the office's side: set once by server.py ────────────────────────────────────────────────────────────────────────
_ctx = {"data_dir": None, "office_version": "", "blocked_ports": lambda: (), "update_check": lambda: True}
_lock = threading.RLock()
_install_lock = threading.Lock()


def configure(data_dir, office_version, blocked_ports=lambda: (), update_check=lambda: True):
    """``blocked_ports()``: ports on this computer the relay never calls (the office itself, its provider layer).
    ``update_check()``: False when the office's own update check is off (VO_UPDATE_CHECK=0 or Settings): then the
    copy's updates are only looked for when someone asks (Check now), never on their own."""
    _ctx.update(data_dir=data_dir, office_version=str(office_version or ""), blocked_ports=blocked_ports,
                update_check=update_check)


def _auto_check():
    try:
        return bool(_ctx["update_check"]())
    except Exception:  # noqa: BLE001
        return True


def _blocked_ports():
    try:
        return {int(p) for p in _ctx["blocked_ports"]() if p}
    except Exception:  # noqa: BLE001
        return set()


def _app_dir():
    base = _ctx["data_dir"] or os.environ.get("VO_STATUS_DIR") or "/data"
    return os.path.join(base, "apps", APP_ID)


def _json_write(path, data):
    folder = os.path.dirname(path)
    data_owner.makedirs(folder, exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
    with data_owner.open_new(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
    os.replace(tmp, path)
    data_owner.adopt(path)


def _json_read(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, type(default)) else default
    except (OSError, ValueError):
        return default


# ── office-wide settings (apps/hostcaster/settings.json) ─────────────────────────────────────────────────────────────
def _settings_path():
    return os.path.join(_app_dir(), "settings.json")


def settings():
    data = _json_read(_settings_path(), {})
    folders = [f for f in data.get("folders", []) if isinstance(f, dict) and f.get("id") and f.get("path")]
    return {"shown": data.get("shown", True) is not False, "folders": folders[:FOLDERS_MAX]}


def _save_settings(data):
    with _lock:
        _json_write(_settings_path(), {"shown": bool(data.get("shown", True)), "folders": data.get("folders", [])})


# ── the radio hosts' looks (apps/hostcaster/hosts.json, v0.16) ─────────────────────────────────────────────────────
HOSTS_MAX = 200                  # hosts kept (the oldest change goes first)
HOST_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,79}$")
LOOK_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9]{0,31}$")
LOOK_KEYS_MAX = 48
DANCE_PRESETS = {"auto", "shy", "chill", "groovy", "party", "showoff"}
MOVE_ID = re.compile(r"^[a-z][a-z0-9]{0,23}$")


def _hosts_path():
    return os.path.join(_app_dir(), "hosts.json")


def _clean_look(appearance):
    """A look as Agent Studio writes it: up to LOOK_KEYS_MAX keys, each a short name with a short text, a number, a
    yes/no or nothing (colours, styles, ids). Nested values are dropped, except the dance personality."""
    if not isinstance(appearance, dict):
        raise AppError(400, "invalid_look", "The look must be an object.")
    out = {}
    for key, value in appearance.items():
        if len(out) >= LOOK_KEYS_MAX:
            break
        if not isinstance(key, str) or not LOOK_KEY.match(key):
            continue
        if key == "dance":
            dance = _clean_dance(value)
            if dance:
                out["dance"] = dance
            continue
        if value is None or isinstance(value, bool):
            out[key] = value
        elif isinstance(value, (int, float)) and value == value and abs(value) < 1e9:
            out[key] = value
        elif isinstance(value, str):
            out[key] = value[:64]
    return out


def _clean_dance(dance):
    if not isinstance(dance, dict):
        return None
    preset = dance.get("personality")
    favorite = dance.get("favorite")
    out = {"personality": preset if preset in DANCE_PRESETS else "auto",
           "favorite": favorite if isinstance(favorite, str) and (favorite == "auto" or MOVE_ID.match(favorite)) else "auto"}
    return out


def hosts_looks():
    data = _json_read(_hosts_path(), {})
    hosts = data.get("hosts") if isinstance(data.get("hosts"), dict) else {}
    return {k: v for k, v in hosts.items() if isinstance(k, str) and HOST_ID.match(k) and isinstance(v, dict)}


def save_host_look(host_id, body):
    if not isinstance(host_id, str) or not HOST_ID.match(host_id):
        raise AppError(400, "invalid_host", "That is not a host id.")
    record = {
        "appearance": _clean_look(body.get("appearance") or {}),
        "gender": "F" if body.get("gender") == "F" else "M",
        "updatedAt": int(time.time() * 1000),
    }
    dance = _clean_dance(body.get("dance"))
    if dance:
        record["dance"] = dance
    with _lock:
        hosts = hosts_looks()
        hosts[host_id] = record
        if len(hosts) > HOSTS_MAX:
            for old in sorted(hosts, key=lambda k: hosts[k].get("updatedAt") or 0)[:len(hosts) - HOSTS_MAX]:
                hosts.pop(old, None)
        _json_write(_hosts_path(), {"hosts": hosts})
    return record


def reset_host_look(host_id):
    if not isinstance(host_id, str) or not HOST_ID.match(host_id):
        raise AppError(400, "invalid_host", "That is not a host id.")
    with _lock:
        hosts = hosts_looks()
        found = hosts.pop(host_id, None) is not None
        if found:
            _json_write(_hosts_path(), {"hosts": hosts})
    return found


# ── the app's files: the bundled copy or a newer one from host-caster.com ───────────────────────────────────────────
_VERSION = re.compile(r"^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$")


def version_code(version):
    m = _VERSION.match(str(version or ""))
    return int(m.group(1)) * 1_000_000 + int(m.group(2)) * 10_000 + int(m.group(3)) * 100 if m else 0


def _bundle_info(folder):
    """office.json of a copy (None when it is not a whole, valid office copy of Host-Caster)."""
    info = _json_read(os.path.join(folder, "office.json"), {})
    if info.get("app") != APP_ID or info.get("shell") != "office" or not version_code(info.get("version")):
        return None
    if not os.path.isfile(os.path.join(folder, "index.html")):
        return None
    return {"version": str(info["version"]), "code": version_code(info["version"]), "dir": folder}


def _versions_dir():
    return os.path.join(_app_dir(), "versions")


def active_bundle():
    """The copy served now: the newer of the bundled one and the one installed from host-caster.com."""
    best = _bundle_info(BUNDLE_DIR)
    active = _json_read(os.path.join(_app_dir(), "active.json"), {}).get("version")
    if active and _VERSION.match(str(active)):
        got = _bundle_info(os.path.join(_versions_dir(), str(active)))
        if got and (best is None or got["code"] > best["code"]):
            best = got
    return best


_csp_cache = {}


def _csp(folder):
    """The page's rules (Host-Caster's own, online/headers.js), framed only by the office itself."""
    index = os.path.join(folder, "index.html")
    try:
        stamp = os.stat(index).st_mtime_ns
    except OSError:
        stamp = 0
    key = (folder, stamp)
    if key not in _csp_cache:
        hashes = []
        try:
            with open(index, encoding="utf-8") as handle:
                html = handle.read()
            for m in re.finditer(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html, re.I):
                if m.group(1).strip():
                    hashes.append("'sha256-" + base64.b64encode(hashlib.sha256(m.group(1).encode("utf-8")).digest()).decode() + "'")
        except OSError:
            pass
        scripts = ["'self'", *hashes, "https://www.youtube.com", "https://s.ytimg.com", "https://sdk.scdn.co"]
        _csp_cache.clear()
        _csp_cache[key] = "; ".join([
            "default-src 'self'",
            "script-src " + " ".join(scripts),
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https: http:",
            "media-src 'self' data: blob: https: http:",
            "font-src 'self' data:",
            # its Host-Caster server (hosted or the person's own), AI and voices: any https, and plain http on a home network
            "connect-src 'self' https: wss: http: ws:",
            "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://sdk.scdn.co",
            "worker-src 'self' blob:",
            "manifest-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'self'",
        ])
    return _csp_cache[key]


def serve_static(handler, rel):
    bundle = active_bundle()
    if bundle is None:
        return handler._send_json({"ok": False, "error": {"code": "not_installed", "message": "Host-Caster is not installed in this office."}}, 404)
    rel = urllib.parse.unquote(rel or "").lstrip("/") or "index.html"
    if "\x00" in rel or any(part in ("", ".", "..") for part in rel.split("/")):
        return handler._send_json({"ok": False, "error": {"code": "not_found", "message": "Not found"}}, 404)
    root = os.path.realpath(bundle["dir"])
    full = os.path.realpath(os.path.join(root, rel))
    if os.path.commonpath([root, full]) != root or not os.path.isfile(full):
        return handler._send_json({"ok": False, "error": {"code": "not_found", "message": "Not found"}}, 404)
    ext = os.path.splitext(full)[1].lower()
    ctype = STATIC_TYPES.get(ext, "application/octet-stream")
    with open(full, "rb") as handle:
        body = handle.read()
    handler.send_response(200)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
    # hashed file names never change; the page and its description are read again each time
    hashed = rel.startswith("assets/") and re.search(r"-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$", rel)
    handler.send_header("Cache-Control", "public, max-age=31536000, immutable" if hashed else "no-cache")
    if ext == ".html":
        handler.send_header("Content-Security-Policy", _csp(root))
        handler.send_header("Permissions-Policy", "camera=(), geolocation=(self), microphone=(self), payment=()")
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)


# ── music folders of this computer ──────────────────────────────────────────────────────────────────────────────────
def _folder_id(path):
    return hashlib.sha256(os.path.normpath(path).encode("utf-8", "surrogatepass")).hexdigest()[:16]


def _is_system(path):
    norm = os.path.normpath(path)
    return any(norm == d or norm.startswith(d + "/") for d in SYSTEM_DIRS)


def _checked_folder(path):
    raw = str(path or "").strip()
    if not raw or "\x00" in raw or len(raw) > 1024:
        raise AppError(400, "invalid_path", "Choose a folder.")
    if not os.path.isabs(raw):
        raise AppError(400, "invalid_path", "Choose a folder by its full path.")
    norm = os.path.normpath(raw)
    if norm == "/" or _is_system(norm):
        raise AppError(400, "invalid_path", "That is a folder of the system, not a music folder.")
    if not os.path.isdir(norm):
        raise AppError(404, "not_found", "The office cannot see that folder. In Docker, the folder must be shared with the office's container.")
    if not os.access(norm, os.R_OK | os.X_OK):
        raise AppError(403, "unreadable", "The office may not read that folder.")
    return norm


def add_folder(path):
    norm = _checked_folder(path)
    with _lock:
        data = settings()
        for f in data["folders"]:
            if f["path"] == norm:
                return f
            inside = norm.startswith(f["path"].rstrip("/") + "/")
            around = f["path"].startswith(norm.rstrip("/") + "/")
            if inside or around:
                raise AppError(409, "overlaps", f"That folder {'is inside' if inside else 'holds'} a music folder already added: {f['path']}")
        if len(data["folders"]) >= FOLDERS_MAX:
            raise AppError(409, "too_many", f"Up to {FOLDERS_MAX} music folders.")
        folder = {"id": _folder_id(norm), "path": norm}
        data["folders"].append(folder)
        _save_settings(data)
        return folder


def remove_folder(folder_id):
    with _lock:
        data = settings()
        left = [f for f in data["folders"] if f["id"] != folder_id]
        if len(left) == len(data["folders"]):
            raise AppError(404, "not_found", "No such music folder.")
        data["folders"] = left
        _save_settings(data)


def _folder(folder_id):
    for f in settings()["folders"]:
        if f["id"] == folder_id:
            return f
    return None


def scan():
    """Every song file in the music folders (hidden files and folders left out; folder links are not followed)."""
    files, problems, unsupported = [], [], {}
    for f in settings()["folders"]:
        root = f["path"]
        if not os.path.isdir(root):
            problems.append({"folder": f["id"], "rel": "", "code": "missing"})
            continue
        stack = [("", 0)]
        while stack and len(files) < SCAN_MAX_FILES:
            rel_dir, depth = stack.pop()
            here = os.path.join(root, rel_dir) if rel_dir else root
            try:
                entries = list(os.scandir(here))
            except OSError:
                problems.append({"folder": f["id"], "rel": rel_dir, "code": "unreadable"})
                continue
            for entry in entries:
                if entry.name.startswith("."):
                    continue
                rel = f"{rel_dir}/{entry.name}" if rel_dir else entry.name
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if depth + 1 <= SCAN_MAX_DEPTH:
                            stack.append((rel, depth + 1))
                        continue
                    if not entry.is_file(follow_symlinks=True):
                        continue
                    ext = entry.name.rsplit(".", 1)[-1].lower() if "." in entry.name else ""
                    if ext in UNSUPPORTED:
                        unsupported[(f["id"], ext)] = unsupported.get((f["id"], ext), 0) + 1
                        continue
                    if ext not in AUDIO_MIME:
                        continue
                    if entry.is_symlink() and not _inside(root, os.path.join(here, entry.name)):
                        continue
                    st = entry.stat(follow_symlinks=True)
                    files.append({"folder": f["id"], "rel": rel, "size": st.st_size, "modifiedAt": int(st.st_mtime * 1000)})
                except OSError:
                    problems.append({"folder": f["id"], "rel": rel, "code": "unreadable", "file": True})
                if len(files) >= SCAN_MAX_FILES:
                    break
    files.sort(key=lambda x: (x["folder"], x["rel"]))
    return {
        "files": files,
        "problems": problems,
        "unsupported": [{"folder": k[0], "ext": "." + k[1], "count": n} for k, n in sorted(unsupported.items())],
    }


def _inside(root, path):
    real_root = os.path.realpath(root)
    real = os.path.realpath(path)
    try:
        return os.path.commonpath([real_root, real]) == real_root
    except ValueError:
        return False


def music_file(handler, folder_id, rel):
    f = _folder(folder_id)
    rel = urllib.parse.unquote(rel or "")
    parts = rel.split("/")
    if not f or not rel or "\x00" in rel or any(p in ("", ".", "..") or p.startswith(".") for p in parts):
        raise AppError(404, "not_found", "No such song.")
    full = os.path.join(f["path"], *parts)
    ext = parts[-1].rsplit(".", 1)[-1].lower() if "." in parts[-1] else ""
    if ext not in AUDIO_MIME or not _inside(f["path"], full) or not os.path.isfile(full):
        raise AppError(404, "not_found", "No such song.")
    size = os.path.getsize(full)
    start, end, status = 0, max(0, size - 1), 200
    rng = str(handler.headers.get("Range") or "").strip()
    if rng and size > 0:
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", rng)
        if not m or not (m.group(1) or m.group(2)):
            return _range_refused(handler, size)
        if m.group(1):
            start = int(m.group(1))
            end = min(int(m.group(2)) if m.group(2) else end, size - 1)
        else:
            start = max(0, size - int(m.group(2)))
        if start >= size or start > end:
            return _range_refused(handler, size)
        status = 206
    length = end - start + 1 if size else 0
    handler.send_response(status)
    handler.send_header("Content-Type", AUDIO_MIME[ext])
    handler.send_header("Content-Length", str(length))
    handler.send_header("Accept-Ranges", "bytes")
    if status == 206:
        handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
    handler.send_header("Cache-Control", "private, no-cache")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.end_headers()
    if handler.command == "HEAD" or not length:
        return
    with open(full, "rb") as stream:
        stream.seek(start)
        left = length
        while left > 0:
            chunk = stream.read(min(256 * 1024, left))
            if not chunk:
                break
            handler.wfile.write(chunk)
            left -= len(chunk)


def _range_refused(handler, size):
    handler.send_response(416)
    handler.send_header("Content-Range", f"bytes */{size}")
    handler.send_header("Content-Length", "0")
    handler.end_headers()


def browse(path):
    """The folders in ``path`` (folders only, hidden and system ones left out), for the office's folder chooser."""
    home = os.path.expanduser("~")
    places = []
    # (in Docker the office's own home is root's: people's folders are under /home or where they were shared)
    candidates = (os.environ.get("VO_MUSIC_DIR"), "/music", os.path.join(home, "Music"), "/home", "/media", "/mnt",
                  home if home not in ("/root", "/") else None)
    for p in candidates:
        if p and os.path.isdir(p) and not _is_system(p) and p not in places:
            places.append(p)
    raw = str(path or "").strip() or (places[0] if places else "/")
    if "\x00" in raw or not os.path.isabs(raw):
        raise AppError(400, "invalid_path", "Choose a folder by its full path.")
    here = os.path.normpath(raw)
    if _is_system(here) or not os.path.isdir(here):
        raise AppError(404, "not_found", "The office cannot see that folder.")
    dirs = []
    try:
        for entry in sorted(os.scandir(here), key=lambda e: e.name.lower()):
            if entry.name.startswith(".") or not entry.is_dir(follow_symlinks=True):
                continue
            full = os.path.join(here, entry.name)
            if _is_system(full):
                continue
            dirs.append({"name": entry.name, "path": full})
            if len(dirs) >= 500:
                break
    except OSError:
        raise AppError(403, "unreadable", "The office may not read that folder.")
    parent = os.path.dirname(here) if here != "/" else None
    return {"path": here, "parent": parent, "dirs": dirs, "places": places}


# ── calls to AI and voices on the home network ──────────────────────────────────────────────────────────────────────
_CGNAT = ipaddress.ip_network("100.64.0.0/10")
_METADATA = {ipaddress.ip_address("169.254.169.254"), ipaddress.ip_address("fd00:ec2::254")}


def _home_address(ip):
    if ip in _METADATA:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_loopback or ip.is_private or ip.is_link_local or (isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT)


def relay_target(url):
    """(url parts, the addresses it reaches): only http(s) on this computer or the home network."""
    try:
        u = urllib.parse.urlsplit(str(url or ""))
    except ValueError:
        raise AppError(400, "invalid_url", "That address is not valid.")
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        raise AppError(400, "invalid_url", "Only http and https addresses.")
    port = u.port or (443 if u.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(u.hostname, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise AppError(502, "unreachable", f"The office cannot find {u.hostname}.")
    addresses = sorted({info[4][0] for info in infos})
    if not addresses:
        raise AppError(502, "unreachable", f"The office cannot find {u.hostname}.")
    for a in addresses:
        ip = ipaddress.ip_address(a.split("%")[0])
        if not _home_address(ip):
            raise AppError(403, "not_home_network", f"{u.hostname} is not on this computer or your home network: Host-Caster calls it itself.")
        if ip.is_loopback and port in _blocked_ports():
            raise AppError(403, "not_allowed", "That is the office itself.")
    return u, addresses


def relay(handler, url):
    """Passes one AI or voice call on and streams the answer back as it comes (a model's words, a voice's audio)."""
    try:
        u, addresses = relay_target(url)
    except AppError as exc:
        return _relay_error(handler, exc.status, exc.message)
    length = handler._content_length() if handler.command in {"POST", "PUT", "PATCH", "DELETE"} else 0
    if length > RELAY_BODY_MAX:
        return _relay_error(handler, 413, "That request is too big for the office to pass on.")
    body = handler.rfile.read(length) if length else b""
    path = (u.path or "/") + (f"?{u.query}" if u.query else "")
    port = u.port or (443 if u.scheme == "https" else 80)
    host_header = u.hostname if u.port is None else f"{u.hostname}:{u.port}"
    if ":" in (u.hostname or "") and not host_header.startswith("["):
        host_header = f"[{u.hostname}]" + (f":{u.port}" if u.port else "")
    try:
        if u.scheme == "https":
            ctx = ssl.create_default_context()
            conn = http.client.HTTPSConnection(u.hostname, port, timeout=RELAY_TIMEOUT_S, context=ctx)
        else:
            # plain http: to the address that was checked (a name that changes its answer cannot move the call elsewhere)
            conn = http.client.HTTPConnection(addresses[0].split("%")[0], port, timeout=RELAY_TIMEOUT_S)
        conn.putrequest(handler.command, path, skip_host=True, skip_accept_encoding=True)
        conn.putheader("Host", host_header)
        for key, value in handler.headers.items():
            if key.lower() in RELAY_REQUEST_HEADERS:
                conn.putheader(key, value)
        if body or handler.command in {"POST", "PUT", "PATCH"}:
            conn.putheader("Content-Length", str(len(body)))
        conn.endheaders(body or None)
        resp = conn.getresponse()
    except (OSError, http.client.HTTPException, ssl.SSLError) as exc:
        return _relay_error(handler, 502, f"The office could not reach {u.hostname}: {type(exc).__name__}.")
    raw = getattr(handler, "_vo_raw_wfile", None) or handler.wfile
    handler._vo_committed = True   # (streamed as it comes: the office's buffer stays out of it)
    head = [f"{handler.protocol_version} {resp.status} {resp.reason}\r\n",
            f"Date: {handler.date_time_string()}\r\n", "X-Content-Type-Options: nosniff\r\n", "Cache-Control: no-store\r\n"]
    has_length = False
    chunked = (resp.getheader("Transfer-Encoding") or "").lower() == "chunked"
    for key, value in resp.getheaders():
        low = key.lower()
        if low not in RELAY_RESPONSE_HEADERS or low == "cache-control":
            continue
        if low == "content-length":
            if chunked:
                continue
            has_length = True
        head.append(f"{key}: {value}\r\n")
    if not has_length:
        handler.close_connection = True
        head.append("Connection: close\r\n")
    head.append("\r\n")
    try:
        raw.write("".join(head).encode("latin-1", "replace"))
        raw.flush()
        handler.log_request(resp.status)
        if handler.command != "HEAD":
            while True:
                chunk = resp.read1(65536) if hasattr(resp, "read1") else resp.read(65536)
                if not chunk:
                    break
                raw.write(chunk)
                raw.flush()
    finally:
        conn.close()


def _relay_error(handler, status, message):
    body = json.dumps({"error": {"code": "relay_failed", "message": message}}).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header(PROXY_ERROR_HEADER, "1")
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(body)


# ── updates from host-caster.com ─────────────────────────────────────────────────────────────────────────────────────
_SHA = re.compile(r"^[0-9a-f]{64}$")


def _download_url_ok(url):
    try:
        u = urllib.parse.urlsplit(str(url or ""))
    except ValueError:
        return False
    if u.username or u.password or len(str(url)) > 2048:
        return False
    if u.scheme == "https" and u.hostname:
        return True
    # plain http only from this computer (tests and a local mirror)
    return u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost", "::1")


def parse_manifest(data):
    """Strict reading of the office manifest: anything unexpected means no update."""
    if not isinstance(data, dict):
        return None
    version = str(data.get("version") or "")
    code = version_code(version)
    files = data.get("files") if isinstance(data.get("files"), dict) else {}
    f = files.get("office-web") if isinstance(files.get("office-web"), dict) else None
    if not code or not f:
        return None
    url, size, sha = f.get("url"), f.get("size"), str(f.get("sha256") or "").lower()
    if not _download_url_ok(url) or not isinstance(size, int) or not 0 < size <= ARCHIVE_MAX or not _SHA.match(sha):
        return None
    notes = [str(n)[:300] for n in (data.get("notes") or []) if isinstance(n, str) and n.strip()][:5]
    return {"version": version, "code": code, "notes": notes, "url": url, "size": size, "sha256": sha,
            "released": str(data.get("released") or "")[:20]}


def _update_state_path():
    return os.path.join(_app_dir(), "update.json")


def _fetch(url, limit, timeout=20):
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "MyVirtualOffice"})
    with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 (https, or http on this computer)
        if not _download_url_ok(res.geturl()):
            raise AppError(502, "bad_redirect", "The update was sent somewhere the office does not download from.")
        data = res.read(limit + 1)
    if len(data) > limit:
        raise AppError(502, "too_big", "The update answer is too big.")
    return data


def update_status(now=False):
    current = active_bundle()
    state = _json_read(_update_state_path(), {})
    stale = time.time() - float(state.get("checkedAt") or 0) > CHECK_EVERY_S
    recent = time.time() - float(state.get("checkedAt") or 0) < CHECK_NOW_MIN_S
    auto = _auto_check()
    if ((stale and auto) or now) and not recent:
        try:
            manifest = parse_manifest(json.loads(_fetch(UPDATE_URL, MANIFEST_MAX).decode("utf-8")))
            state = {"checkedAt": time.time(), "manifest": manifest, "error": "" if manifest else "host-caster.com offers no office copy yet."}
        except AppError as exc:
            state = {"checkedAt": time.time(), "manifest": state.get("manifest"), "error": exc.message}
        except urllib.error.HTTPError as exc:
            error = "host-caster.com offers no office copy yet." if exc.code == 404 else f"host-caster.com answered {exc.code}."
            state = {"checkedAt": time.time(), "manifest": state.get("manifest"), "error": error}
        except Exception as exc:  # noqa: BLE001 (any network problem is the same answer: try later)
            state = {"checkedAt": time.time(), "manifest": state.get("manifest"),
                     "error": f"host-caster.com did not answer ({type(exc).__name__})."}
        try:
            _json_write(_update_state_path(), state)
        except OSError:
            pass
    manifest = state.get("manifest") if isinstance(state.get("manifest"), dict) else None
    current_code = current["code"] if current else 0
    available = bool(manifest and manifest.get("code", 0) > current_code)
    return {
        "current": current["version"] if current else "",
        "latest": manifest.get("version") if manifest else None,
        "available": available,
        "notes": manifest.get("notes", []) if available else [],
        "checkedAt": int(float(state.get("checkedAt") or 0) * 1000) or None,
        **({"error": state["error"]} if state.get("error") and not available else {}),
        "installing": _install_lock.locked(),
        "autoCheck": auto,
    }


def _safe_members(tar):
    total, count = 0, 0
    for member in tar.getmembers():
        name = member.name
        while name.startswith("./"):
            name = name[2:]
        if name in ("", "."):
            continue
        parts = name.split("/")
        if name.startswith("/") or any(p in ("..",) for p in parts) or "\x00" in name or "\\" in name:
            raise AppError(502, "bad_archive", "The update holds a file outside its folder.")
        if not (member.isfile() or member.isdir()):
            raise AppError(502, "bad_archive", "The update holds links or special files.")
        count += 1
        total += member.size if member.isfile() else 0
        if count > UNPACKED_FILES_MAX or total > UNPACKED_MAX:
            raise AppError(502, "bad_archive", "The update is too big.")
        member.name = name
        yield member


def install_update():
    """Downloads the newer copy, checks its size and SHA-256, unpacks it safely and makes it the one served."""
    if not _install_lock.acquire(blocking=False):
        raise AppError(409, "busy", "An update is already being installed.")
    try:
        status = update_status(now=True)
        state = _json_read(_update_state_path(), {})
        manifest = state.get("manifest") if isinstance(state.get("manifest"), dict) else None
        if not status["available"] or not manifest:
            raise AppError(409, "no_update", "There is no newer Host-Caster to install.")
        data = _download(manifest["url"], manifest["size"])
        if len(data) != manifest["size"]:
            raise AppError(502, "bad_size", "The download was not complete. Try again.")
        if hashlib.sha256(data).hexdigest() != manifest["sha256"]:
            raise AppError(502, "bad_checksum", "The download did not match its checksum, so it was not used.")
        versions = _versions_dir()
        data_owner.makedirs(versions, exist_ok=True)
        target = os.path.join(versions, manifest["version"])
        work = f"{target}.part-{os.getpid()}"
        shutil.rmtree(work, ignore_errors=True)
        os.makedirs(work)
        try:
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
                for member in _safe_members(tar):
                    dest = os.path.join(work, *member.name.split("/"))
                    if member.isdir():
                        os.makedirs(dest, exist_ok=True)
                        continue
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    source = tar.extractfile(member)
                    with open(dest, "wb") as out:
                        shutil.copyfileobj(source, out)
            info = _bundle_info(work)
            if not info or info["version"] != manifest["version"]:
                raise AppError(502, "bad_archive", "The download is not the Host-Caster copy it says it is.")
            shutil.rmtree(target, ignore_errors=True)
            os.replace(work, target)
            data_owner.adopt_tree(target)
        finally:
            shutil.rmtree(work, ignore_errors=True)
        _json_write(os.path.join(_app_dir(), "active.json"), {"version": manifest["version"], "installedAt": int(time.time())})
        _prune(manifest["version"])
        return {"ok": True, "version": manifest["version"]}
    finally:
        _install_lock.release()


def _download(url, size):
    req = urllib.request.Request(url, headers={"User-Agent": "MyVirtualOffice"})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (checked url)
        if not _download_url_ok(res.geturl()):
            raise AppError(502, "bad_redirect", "The update was sent somewhere the office does not download from.")
        data = res.read(size + 1)
    return data


def _prune(keep_version):
    """Keeps the copy now in use and the one before it (to go back by hand); removes older ones."""
    folder = _versions_dir()
    try:
        names = [n for n in os.listdir(folder) if _VERSION.match(n)]
    except OSError:
        return
    names.sort(key=version_code, reverse=True)
    keep = {keep_version, *names[:KEEP_VERSIONS]}
    for name in names:
        if name not in keep:
            shutil.rmtree(os.path.join(folder, name), ignore_errors=True)


# ── requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def is_app_path(path):
    return path == "/api/apps" or path.startswith("/api/apps/") or path == f"/apps/{APP_ID}" or path.startswith(f"/apps/{APP_ID}/")


def _send(handler, data, status=200):
    body = json.dumps(data).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)


def _manage(access):
    return access is not None and not getattr(access, "via_token", False) and bool(getattr(access, "can_manage", False))


def _require_manage(access):
    if not _manage(access):
        raise AppError(403, "full_access", "This needs Full access in the office.")


def _json_body(handler, limit=64 * 1024):
    length = handler._content_length()
    if length > limit:
        raise AppError(413, "too_big", "The request is too big.")
    try:
        data = json.loads(handler.rfile.read(length) or b"{}")
    except ValueError:
        raise AppError(400, "invalid_json", "The request is not valid JSON.")
    if not isinstance(data, dict):
        raise AppError(400, "invalid_json", "The request is not valid JSON.")
    return data


def app_info(access):
    s = settings()
    bundle = active_bundle()
    return {
        "id": APP_ID,
        "name": APP_NAME,
        "installed": bundle is not None,
        "version": bundle["version"] if bundle else "",
        "shown": s["shown"],
        "url": f"/apps/{APP_ID}/",
        "icon": f"/apps/{APP_ID}/logo.svg",
        "manage": _manage(access),
    }


def handle(handler):
    """Answers an /apps/ or /api/apps request (server.py checked the office gate already)."""
    parsed = urllib.parse.urlsplit(handler.path)
    path, method = parsed.path, handler.command
    query = urllib.parse.parse_qs(parsed.query)
    access = handler._vo_access()
    # agents' own tokens use the office's API, not its apps. The hosts' looks are the exception: they follow the rule of
    # an agent's look exactly (Agent Studio saves that into the office layout, POST /api/office-config, which every
    # caller past the office's gate may write: a person, this machine, an open office, the agents' API token), so a
    # host's look may be read and changed by whoever may change an agent's look (tests/test_radio_hosts_store.py).
    looks = path == f"/api/apps/{APP_ID}/hosts" or path.startswith(f"/api/apps/{APP_ID}/hosts/")
    if getattr(access, "via_token", False) and not getattr(access, "via_session", False) and not looks:
        return _send(handler, {"error": {"code": "forbidden", "message": "Apps are for people using the office."}}, 403)
    try:
        if path.startswith(f"/apps/{APP_ID}"):
            if method not in ("GET", "HEAD"):
                raise AppError(405, "method", "Not allowed.")
            if path == f"/apps/{APP_ID}":
                handler.send_response(302)
                handler.send_header("Location", f"/apps/{APP_ID}/")
                handler.send_header("Content-Length", "0")
                return handler.end_headers()
            return serve_static(handler, path[len(f"/apps/{APP_ID}/"):])
        if path == "/api/apps" and method in ("GET", "HEAD"):
            return _send(handler, {"apps": [app_info(access)]})
        if path == f"/api/apps/{APP_ID}" and method in ("PUT", "POST"):
            _require_manage(access)
            body = _json_body(handler)
            with _lock:
                data = settings()
                if "shown" in body:
                    data["shown"] = bool(body["shown"])
                _save_settings(data)
            return _send(handler, {"app": app_info(access)})
        base = f"/api/apps/{APP_ID}/"
        if not path.startswith(base):
            raise AppError(404, "not_found", "Not found.")
        sub = path[len(base):]
        if sub == "config" and method in ("GET", "HEAD"):
            return _send(handler, {
                "office": _ctx["office_version"],
                "manage": _manage(access),
                "music": {"folders": len(settings()["folders"])},
                "relay": _manage(access),
                "update": update_status(),
            })
        if sub == "music/folders":
            if method in ("GET", "HEAD"):
                return _send(handler, {"folders": settings()["folders"]})
            if method == "POST":
                _require_manage(access)
                return _send(handler, {"folder": add_folder(_json_body(handler).get("path"))}, 201)
        if sub.startswith("music/folders/") and method == "DELETE":
            _require_manage(access)
            remove_folder(urllib.parse.unquote(sub[len("music/folders/"):]))
            return _send(handler, {"ok": True})
        if sub == "music/scan" and method in ("GET", "HEAD"):
            return _send(handler, scan())
        if sub.startswith("music/file/") and method in ("GET", "HEAD"):
            rest = sub[len("music/file/"):]
            folder_id, _, rel = rest.partition("/")
            return music_file(handler, urllib.parse.unquote(folder_id), rel)
        if sub == "music/browse" and method in ("GET", "HEAD"):
            _require_manage(access)
            return _send(handler, browse((query.get("path") or [""])[0]))
        if sub == "relay":
            if not _manage(access):
                return _relay_error(handler, 403, "Calls to AI and voices on your home network go through the office, which needs Full access.")
            return relay(handler, (query.get("url") or [""])[0])
        if sub == "update" and method in ("GET", "HEAD"):
            return _send(handler, update_status(now=(query.get("now") or [""])[0] == "1" and _manage(access)))
        if sub == "update/install" and method == "POST":
            _require_manage(access)
            return _send(handler, install_update())
        if sub == "hosts" and method in ("GET", "HEAD"):
            return _send(handler, {"hosts": hosts_looks()})
        if sub.startswith("hosts/") and method in ("PUT", "POST"):
            host_id = urllib.parse.unquote(sub[len("hosts/"):])
            return _send(handler, {"host": save_host_look(host_id, _json_body(handler, 32 * 1024))})
        if sub.startswith("hosts/") and method == "DELETE":
            host_id = urllib.parse.unquote(sub[len("hosts/"):])
            if not reset_host_look(host_id):
                raise AppError(404, "not_found", "That host has no saved look.")
            return _send(handler, {"ok": True})
        raise AppError(404, "not_found", "Not found.")
    except AppError as exc:
        if getattr(handler, "_vo_committed", False):
            return None
        return _send(handler, {"error": {"code": exc.code, "message": exc.message}}, exc.status)
