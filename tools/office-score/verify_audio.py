"""Check the office soundtrack as shipped: every loop in app/office-score/provenance.json decodes, matches its SHA-256
and length, sits at the office's level (-20 dBFS RMS +-1.5 dB, peaks under -0.5 dBFS, no clipping), has no silent
stretch, and the player's catalog (app/office-score.js) lists exactly these tracks with the same phase and length.

    python3 tools/office-score/verify_audio.py        (numpy and ffmpeg required)
"""
import hashlib
import json
import os
import re
import subprocess
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCORE = os.path.join(ROOT, "app", "office-score")
PHASES = {"dawn", "morning", "midday", "afternoon", "evening", "night"}


def main():
    prov = json.load(open(os.path.join(SCORE, "provenance.json")))["tracks"]
    js = open(os.path.join(ROOT, "app", "office-score.js"), encoding="utf-8").read()
    catalog = json.loads(re.search(r"const catalog=(\[.*?\n\]);", js, re.S).group(1))
    assert {t["id"] for t in catalog} == {t["id"] for t in prov}, "catalog and provenance list different tracks"
    by_id = {t["id"]: t for t in catalog}
    assert {t["phase"] for t in prov} == PHASES, "every clock phase needs music"
    for t in prov:
        path = os.path.join(SCORE, t["file"])
        data = open(path, "rb").read()
        assert hashlib.sha256(data).hexdigest() == t["sha256"], f"{t['file']}: SHA-256 differs from provenance"
        x = np.frombuffer(subprocess.check_output(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar",
                                                   "44100", "-"]), dtype=np.float32)
        seconds = len(x) / 2 / 44100
        assert abs(seconds - t["seconds"]) < 0.05, f"{t['file']}: {seconds:.2f} s, provenance says {t['seconds']}"
        assert abs(seconds - by_id[t["id"]]["seconds"]) < 0.05, f"{t['file']}: catalog length differs"
        assert by_id[t["id"]]["phase"] == t["phase"], f"{t['file']}: catalog phase differs"
        level = 20 * np.log10(np.sqrt(np.mean(x * x)))
        peak = 20 * np.log10(np.abs(x).max())
        assert -21.5 < level < -18.5, f"{t['file']}: level {level:.1f} dBFS"
        assert peak < -0.5 and not (np.abs(x) > 0.999).any(), f"{t['file']}: peak {peak:.1f} dBFS"
        mono = x.reshape(-1, 2).mean(axis=1)
        quiet = [20 * np.log10(max(np.sqrt(np.mean(s * s)), 1e-9)) for s in np.array_split(mono, int(seconds))]
        assert min(quiet) > -45, f"{t['file']}: a silent second ({min(quiet):.0f} dBFS)"
    print(f"{len(prov)} loops: hashes, lengths, levels and the player's catalog check out.")


if __name__ == "__main__":
    sys.exit(main())
