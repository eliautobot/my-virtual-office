#!/usr/bin/env python3
"""The running lab, seen from a test: its parts (over the control socket) and its scripted workers.

``python3 lab.py ctl <root> <status|probe|start|stop|kill|restart|freeze|thaw> [part]`` is what org-lab.sh ctl calls.
"""

import json
import os
import socket
import sys
import time
import urllib.parse
import urllib.request


class LabError(Exception):
    pass


def control(root, do, part=None, timeout=240):
    path = os.path.join(root, "run", "control.sock")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        sock.connect(path)
        sock.sendall(json.dumps({"do": do, "part": part}).encode() + b"\n")
        with sock.makefile("rb") as stream:
            line = stream.readline()
    if not line:
        raise LabError(f"the lab gave no answer to {do} {part or ''}")
    return json.loads(line)


class Lab:
    """Parts and workers of a lab started by tests/tools/org-lab.sh."""

    def __init__(self, root, model_url):
        self.root, self.model_url = root, model_url.rstrip("/")

    def order(self, do, part=None):
        answer = control(self.root, do, part)
        if not answer.get("ok"):
            raise LabError(f"{do} {part}: {answer.get('error') or answer}")
        return answer

    def _model(self, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.model_url + path, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=20) as reply:
            return json.load(reply)

    def script(self, worker, *steps, replace=False):
        """The next answers of a worker, in order (the steps of model.py)."""
        return self._model("/lab/script", {"worker": worker, "steps": list(steps), "replace": replace})

    def fallback(self, worker, step):
        return self._model("/lab/fallback", {"worker": worker, "step": step})

    def reset_model(self):
        return self._model("/lab/reset", {})

    def seq(self):
        return self._model("/lab/state")["seq"]

    def left(self, worker):
        return self._model("/lab/state")["left"].get(worker, 0)

    def asked(self, worker=None, after=0, notes=True):
        """What the workers were asked since ``after``: the office's notes, or with notes=False every model call."""
        query = urllib.parse.urlencode({"worker": worker or "", "after": after, "notes": "1" if notes else ""})
        return self._model("/lab/log?" + query)["rows"]

    def wait_note(self, worker, after=0, containing="", timeout=90):
        """The first new note to ``worker`` that holds the given words."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for row in self.asked(worker, after):
                if row["first"] and containing in row["text"]:
                    return row
            time.sleep(0.3)
        seen = [row["text"][:300] for row in self.asked(worker, after)]
        raise AssertionError(f"{worker} got no note with {containing!r} in {timeout} s; it got {seen}")


def main():
    if len(sys.argv) < 4 or sys.argv[1] != "ctl":
        sys.exit("usage: lab.py ctl <root> <order> [part]")
    answer = control(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
    print(json.dumps(answer, indent=1))
    return 0 if answer.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
