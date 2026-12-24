"""Starting and stopping orglab/host.py from a test or from run.py."""

import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


class HostLab:
    """host.py while the ``with`` block runs, on fresh data (or the data a last one left, with keep=True)."""

    def __init__(self, base, port, tree, *options, keep=False):
        self.root = os.path.join(base, "host")
        self.url, self.model = f"http://127.0.0.1:{port + 20}", f"http://127.0.0.1:{port + 21}"
        self.command = [sys.executable, os.path.join(HERE, "host.py"), "serve", "--root", self.root, "--tree", tree,
                        "--port", str(port + 20), "--model-port", str(port + 21), *options]
        self.process, self.keep = None, keep

    def __enter__(self):
        if not self.keep:
            shutil.rmtree(self.root, ignore_errors=True)
        os.makedirs(os.path.join(self.root, "run"), exist_ok=True)
        if os.path.exists(self._control()):
            os.remove(self._control())
        with open(os.path.join(self.root, "host.log"), "ab") as log:
            self.process = subprocess.Popen(self.command, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        deadline = time.monotonic() + 60
        while not os.path.exists(self._control()):
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.__exit__()
                raise SystemExit(f"the host office did not start; see {self.root}/host.log and {self.root}/office.log")
            time.sleep(0.1)
        return self

    def _control(self):
        return os.path.join(self.root, "run", "control.sock")

    def __exit__(self, *_exc):
        self.process.terminate()
        try:
            self.process.wait(30)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()

    def env(self):
        return {"ORG_URL": self.url, "ORG_LAB_ROOT": self.root, "ORG_LAB_MODEL": self.model}
