#!/usr/bin/env python3
"""The sealed box the organization lab runs in, and the one process outside it.

``python3 sandbox.py serve <lab.json>`` (started by tests/tools/org-lab.sh) launches bubblewrap with supervisor.py inside
and passes the office's port (and the scripted model's) from 127.0.0.1 into the box over unix sockets. The box:

* has its own network with nothing but its own loopback: no office, gateway, Hermes, LAN or internet address exists in it;
* sees only the folders named here, each under a neutral path and read only, plus the lab's scratch folder: no home
  folder, no credentials, no docker or D-Bus socket is mounted;
* starts from an empty environment;
* dies with this process, whatever way it ends, and takes every lab process with it (its own process tree).
"""

import asyncio
import json
import os
import signal
import socket
import subprocess
import sys

BOX_TREE = "/lab/tree"        # the checkout these lab files are in
BOX_OFFICE = "/lab/office"    # the checkout whose office runs (the same one unless ORG_LAB_TREE says otherwise)
BOX_OPENCLAW = "/lab/openclaw"
BOX_SITE = "/lab/site"
BOX_CODEX = "/lab/codex"      # (ORG_LAB_PROVIDERS=1: the folder of a Codex program, and of an installed MausBot)
BOX_MAUSBOT = "/lab/mausbot"
BOX_OPENCODE = "/lab/opencode"   # (these two are one program each)
BOX_AGY = "/lab/agy"
_ETC = ("ld.so.cache", "ld.so.conf", "ld.so.conf.d", "alternatives", "localtime", "ssl", "ca-certificates", "nsswitch.conf")
_BUFFER = 64 * 1024


def bwrap_command(lab):
    """The bubblewrap command for ``lab`` (see org-lab.sh for its fields). Everything mounted is listed here."""
    command = ["bwrap", "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
               "--hostname", "org-lab", "--die-with-parent", "--new-session", "--clearenv",
               "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin",
               "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
               "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/etc"]
    for name in _ETC:
        command += ["--ro-bind-try", f"/etc/{name}", f"/etc/{name}"]
    for name in ("passwd", "group", "hosts"):   # (written by org-lab.sh: one user, no real names, localhost only)
        command += ["--ro-bind", os.path.join(lab["root"], "etc", name), f"/etc/{name}"]
    command += ["--ro-bind", lab["self"], BOX_TREE, "--ro-bind", lab["tree"], BOX_OFFICE]
    if lab.get("openclaw"):
        command += ["--ro-bind", lab["openclaw"], BOX_OPENCLAW]
    for name in lab.get("site") or []:          # (only the Python packages the office needs, not the whole user site)
        command += ["--ro-bind", name, os.path.join(BOX_SITE, os.path.basename(name))]
    for path in lab.get("hermesPaths") or []:   # (a virtual environment holds absolute paths: the same path inside)
        command += ["--ro-bind", path, path]
    more = lab.get("providers") or {}
    for path in more.get("nanobotPaths") or []:
        if path not in (lab.get("hermesPaths") or []):
            command += ["--ro-bind", path, path]
    for name, place in (("codex", BOX_CODEX), ("mausbot", BOX_MAUSBOT), ("opencode", BOX_OPENCODE), ("agy", BOX_AGY)):
        if more.get(name):
            command += ["--ro-bind", more[name], place]
    command += ["--bind", lab["root"], lab["root"], "--remount-ro", "/",
                "--setenv", "HOME", os.path.join(lab["root"], "home"), "--setenv", "PATH", "/usr/bin:/bin",
                "--setenv", "LANG", "C.UTF-8", "--setenv", "TMPDIR", "/tmp", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
                "--setenv", "PYTHONPATH", BOX_SITE, "--chdir", lab["root"],
                "/usr/bin/python3", "-u", os.path.join(BOX_TREE, "tests/org/orglab/supervisor.py"),
                os.path.join(lab["root"], "lab.json")]
    return command


async def _copy(reader, writer):
    try:
        while data := await reader.read(_BUFFER):
            writer.write(data)
            await writer.drain()
        if writer.can_write_eof():
            writer.write_eof()
    except OSError:
        writer.transport.abort()


def forwarder(connect):
    """A connection handler that joins each caller to a new ``connect()`` stream until both sides are done."""
    async def handle(reader, writer):
        try:
            far_reader, far_writer = await connect()
        except OSError:
            writer.transport.abort()   # (nobody listens there now: the caller sees a dropped connection)
            return
        await asyncio.gather(_copy(reader, far_writer), _copy(far_reader, writer))
        for side in (writer, far_writer):
            side.close()
    return handle


def socket_path(root, name):
    return os.path.join(root, "run", f"{name}.sock")


async def serve(lab):
    root = lab["root"]
    listeners = []
    for name, port in lab["open"].items():
        path = socket_path(root, name)
        listeners.append(await asyncio.start_server(
            forwarder(lambda path=path: asyncio.open_unix_connection(path)), "127.0.0.1", port, backlog=512,
            family=socket.AF_INET))
    with open(os.path.join(root, "logs", "box.log"), "ab") as log:
        box = subprocess.Popen(bwrap_command(lab), stdin=subprocess.DEVNULL, stdout=log, stderr=log)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for number in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(number, stop.set)
    while box.poll() is None and not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), 0.5)
        except asyncio.TimeoutError:
            continue
    if box.poll() is None:
        box.kill()          # (--die-with-parent: the box's first process and with it every lab process ends too)
    box.wait()
    for listener in listeners:
        listener.close()
    return 0 if stop.is_set() else 1


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in ("serve", "command"):
        sys.exit("usage: sandbox.py serve|command <lab.json>")
    with open(sys.argv[2], encoding="utf-8") as handle:
        lab = json.load(handle)
    if sys.argv[1] == "command":
        print(json.dumps(bwrap_command(lab)))
        return 0
    return asyncio.run(serve(lab))


if __name__ == "__main__":
    sys.exit(main())
