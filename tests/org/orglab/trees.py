"""A runnable copy of a commit of this repository in the lab's scratch folder (git archive: no checkout is touched)."""

import filecmp
import os
import shutil
import subprocess
import tarfile

SELF = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
LAYER = os.path.join("app", "provider-layer")


def release(ref, base):
    """The folder with ``ref``'s files and its provider layer's packages, made once and used again."""
    folder = os.path.join(base, "tree-" + ref.replace("/", "_"))
    if os.path.isdir(os.path.join(folder, LAYER, "node_modules")):
        return folder
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    with subprocess.Popen(["git", "-C", SELF, "archive", "--format=tar", ref], stdout=subprocess.PIPE) as archive:
        with tarfile.open(fileobj=archive.stdout, mode="r|") as tar:
            tar.extractall(folder, filter="data")
    if archive.returncode:
        raise AssertionError(f"{ref} is not in this repository")
    packages(folder, base)
    return folder


def packages(folder, base):
    """The layer's node_modules: this checkout's own when both ask for the very same packages, else a fresh npm ci."""
    mine, wanted = os.path.join(SELF, LAYER), os.path.join(folder, LAYER)
    if os.path.isdir(os.path.join(mine, "node_modules")) and all(
            filecmp.cmp(os.path.join(mine, name), os.path.join(wanted, name), shallow=False) for name in ("package.json", "package-lock.json")):
        shutil.copytree(os.path.join(mine, "node_modules"), os.path.join(wanted, "node_modules"), symlinks=True)
        return
    home = os.path.join(base, "npm-home")
    os.makedirs(home, exist_ok=True)
    subprocess.run(["npm", "ci", "--omit=dev", "--no-audit", "--no-fund"], cwd=wanted, check=True, timeout=600,
                   env={"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": home, "LANG": "C.UTF-8"})
