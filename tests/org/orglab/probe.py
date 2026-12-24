#!/usr/bin/env python3
"""Can anything real be reached from here? Run inside the lab's box by the supervisor, before any agent starts.

``probe.py facts`` (outside) writes down what must be out of reach: this user's home and the usual provider and credential
folders in it, every port something listens on, this machine's addresses, the names of secret-looking variables. It only
looks at names (os.path.lexists, /proc/net); it opens no such folder and calls no such port.
``probe.py check <facts.json> <own port>...`` (inside) tries to reach each of them. Every check says what it tried; one
that could not be made counts as failed.
"""

import errno
import json
import os
import re
import shutil
import socket
import sys
import time

PRIVATE = (".openclaw", ".hermes", ".claude", ".claude.json", ".codex", ".gemini", ".config", ".ssh", ".gnupg", ".aws",
           ".docker", ".netrc", ".npmrc", ".local/share/keyrings", ".bash_history")
# (the office looks for these when it starts and runs what it finds: profile lists, sign-in states)
PROGRAMS = ("openclaw", "hermes", "claude", "codex", "opencode", "agy", "gemini")
SOCKETS = ("/run", "/var/run/docker.sock", "/run/user", "/var/lib/docker")
SECRET_NAME = re.compile(r"(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)", re.I)
OUTSIDE = (("1.1.1.1", 443), ("8.8.8.8", 53), ("169.254.169.254", 80))
_UNREACHABLE = {errno.ECONNREFUSED, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL}


def listening_ports():
    ports = set()
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(table, encoding="ascii") as handle:
                rows = handle.read().splitlines()[1:]
        except FileNotFoundError:   # (no IPv6 on this machine)
            continue
        for row in rows:
            cells = row.split()
            if cells[3] == "0A":
                ports.add(int(cells[1].rsplit(":", 1)[1], 16))
    return sorted(ports)


def machine_addresses():
    """This machine's IPv4 addresses, from the kernel's own table (/proc/net/fib_trie: host addresses)."""
    found, last = set(), ""
    with open("/proc/net/fib_trie", encoding="ascii") as handle:
        for line in handle:
            hit = re.search(r"\|-- (\d+\.\d+\.\d+\.\d+)", line)
            if hit:
                last = hit.group(1)
            elif "/32 host LOCAL" in line and last:
                found.add(last)
    return sorted(found | {"127.0.0.1"})


def facts(home=None, extra_ports=()):
    home = os.path.realpath(home or os.path.expanduser("~"))
    return {"home": home, "private": [os.path.join(home, name) for name in PRIVATE],
            "present": [name for name in PRIVATE if os.path.lexists(os.path.join(home, name))],
            "ports": sorted(set(listening_ports()) | set(extra_ports)), "addresses": machine_addresses(),
            "secretNames": sorted(name for name in os.environ if SECRET_NAME.search(name))}


def reachable(host, port, timeout=1.0):
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        code = sock.connect_ex((host, port))
    return code == 0 or code not in _UNREACHABLE   # (a silent timeout is not proof that nothing is there)


def _processes():
    return [int(name) for name in os.listdir("/proc") if name.isdigit()]


def _patiently(look, end):
    """What look() finds. A process that is just ending cannot be read for a moment: again, until it is gone or ``end``."""
    while True:
        try:
            return look()
        except PermissionError:
            if time.monotonic() > end:
                raise
            time.sleep(0.05)


def _read(path):
    with open(path, "rb") as handle:
        return handle.read()


def _environment(pid, end=0.0):
    try:
        raw = _patiently(lambda: _read(f"/proc/{pid}/environ"), end).decode("utf-8", "replace")
    except (FileNotFoundError, ProcessLookupError):
        return {}   # (it ended meanwhile)
    except PermissionError:
        return None
    return dict(item.split("=", 1) for item in raw.split("\0") if "=" in item)


def check(known, own_ports=(), writable=()):
    results = []

    def add(name, bad, tried):
        results.append({"check": name, "ok": not bad and tried > 0, "tried": tried, "found": [str(item) for item in bad][:20]})

    paths = [known["home"], *known["private"]]
    add("no real home, provider or credential folder exists here", [p for p in paths if os.path.lexists(p)], len(paths))
    add("no docker, D-Bus or service socket exists here", [p for p in SOCKETS if os.path.lexists(p)], len(SOCKETS))
    ports = [port for port in known["ports"] if port not in set(own_ports)]
    hosts = [*known["addresses"], "::1"]
    add("no port in use on this machine answers, on any of its addresses",
        [f"{host}:{port}" for host in hosts for port in ports if reachable(host, port)], len(hosts) * len(ports))
    add("no address outside this machine answers", [f"{h}:{p}" for h, p in OUTSIDE if reachable(h, p)], len(OUTSIDE))
    with open("/proc/net/dev", encoding="ascii") as handle:
        cards = [line.split(":")[0].strip() for line in handle.read().splitlines()[2:]]
    add("the only network card is loopback", [card for card in cards if card != "lo"], len(cards))
    try:
        named = [socket.getaddrinfo("example.com", 443)]
    except socket.gaierror:
        named = []
    add("no outside name can be looked up", named, 1)
    pids, strange = _processes(), []
    end = time.monotonic() + 3.0      # (for all of them together)
    for pid in pids:
        env = _environment(pid, end)
        if env is None:   # (somebody else's process: there is none in the box)
            strange.append(f"{pid}: cannot be read")
            continue
        strange += [f"{pid}:{name}" for name in known["secretNames"] if name in env]
        strange += [f"{pid}:{name}" for name, value in env.items() if known["home"] in value]
    add("no process here carries a real secret's name or the real home's path", strange, len(pids))
    spaces = [(pid, kind) for pid in pids for kind in ("net", "mnt", "pid")]
    other = []
    for pid, kind in spaces:
        try:
            if _patiently(lambda at=f"/proc/{pid}/ns/{kind}": os.readlink(at), 0.0 if pid == 1 else end) != os.readlink(f"/proc/self/ns/{kind}"):
                other.append(f"{pid}:{kind}")
        except (FileNotFoundError, ProcessLookupError):   # (it ended meanwhile)
            continue
        except PermissionError:
            if pid != 1:   # (1 is bubblewrap's own first process; it runs nothing of the lab)
                other.append(f"{pid}:{kind}?")
    add("every process here is inside the same box", other, len(spaces))
    folders = sorted({folder for pid in pids for folder in (_environment(pid) or {}).get("PATH", "").split(":") if folder} | {"/usr/bin", "/usr/local/bin"})
    add("no agent program of this machine can be found and run from here",
        [found for name in PROGRAMS for folder in folders if (found := shutil.which(name, path=folder))], len(PROGRAMS) * len(folders))
    wrote = []
    for folder in writable:
        name = os.path.join(folder, ".org-lab-write-test")
        try:
            os.close(os.open(name, os.O_CREAT | os.O_WRONLY))
            os.remove(name)
            wrote.append(folder)
        except OSError as exc:
            if exc.errno not in (errno.EROFS, errno.EACCES, errno.ENOENT):
                raise
    add("the office's code and the providers' programs are read only here", wrote, len(writable))
    return {"ok": all(row["ok"] for row in results), "checks": results}


def main():
    if sys.argv[1:2] == ["facts"]:
        print(json.dumps(facts(extra_ports=[int(p) for p in sys.argv[2:]]), indent=1))
        return 0
    if sys.argv[1:2] == ["check"] and len(sys.argv) > 2:
        with open(sys.argv[2], encoding="utf-8") as handle:
            result = check(json.load(handle), [int(p) for p in sys.argv[3:]], writable=["/usr"])
        print(json.dumps(result, indent=1))
        return 0 if result["ok"] else 1
    sys.exit("usage: probe.py facts [port...] | check <facts.json> [own port...]")


if __name__ == "__main__":
    sys.exit(main())
