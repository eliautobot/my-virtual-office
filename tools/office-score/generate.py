"""Make (or remake) a background music loop of the office soundtrack (app/office-score/).

The shipped loops were generated once, offline, with the ElevenLabs music model (instrumental) and made seamless here;
their prompts, model, song ids, loop points and SHA-256 are in app/office-score/provenance.json. A music model gives a
new piece for the same prompt, so this remakes a track in the same spirit, not the same recording.

    ELEVENLABS_API_KEY=... python3 tools/office-score/generate.py --out /tmp/score [id ...]

- With no ids: every track in provenance.json. ``--prompt-file new.json`` takes new tracks instead (a list of
  {id, title, phase, bpm, seconds, prompt}).
- Writes into --out only: raw/<id>.mp3 (as generated) + raw/<id>.json, <id>.mp3 (the loop), preview/<id>-x2.mp3 (the
  loop twice: the join is in the middle) and provenance.json (the entries of the tracks made). Listen to the previews,
  then copy the loops and merge the provenance entries into app/office-score/ yourself, update the catalog in
  app/office-score.js (seconds) and run verify_audio.py.
- The key is read from ELEVENLABS_API_KEY and never written anywhere. Requires numpy and ffmpeg.
- Loops: the start (in the first 12 s) and the end (near the end, never where the piece fades) are the pair whose
  2.5 s of music match best at calm moments, lined up to +-30 ms, joined with a 1 s equal-power crossfade; then the
  level is set to -20 dBFS RMS with peaks under -1 dBFS.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PROVENANCE = os.path.join(ROOT, "app", "office-score", "provenance.json")
RATE = 44100
MODEL = os.environ.get("ELEVENLABS_MUSIC_MODEL", "music_v2_5")
API = "https://api.elevenlabs.io/v1/music?output_format=mp3_44100_192"


def generate(spec, out, key):
    raw_dir = os.path.join(out, "raw")
    os.makedirs(raw_dir, exist_ok=True)
    path = os.path.join(raw_dir, f"{spec['id']}.mp3")
    if os.path.exists(path) and os.path.getsize(path) > 100_000:
        print(f"{spec['id']}: raw exists, reusing")
        return path, json.load(open(path[:-4] + ".json"))
    body = json.dumps({"prompt": spec["prompt"], "music_length_ms": int(float(spec.get("length", 96)) * 1000),
                       "model_id": MODEL, "force_instrumental": True}).encode()
    req = urllib.request.Request(API, data=body, method="POST",
                                 headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/mpeg"})
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=600) as res:
            data, headers = res.read(), {k.lower(): v for k, v in res.headers.items()}
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"{spec['id']}: ElevenLabs answered {exc.code}: {exc.read()[:400].decode('utf-8', 'replace')}")
    with open(path, "wb") as fh:
        fh.write(data)
    meta = {"id": spec["id"], "model": MODEL, "songId": headers.get("song-id", ""),
            "generated": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "prompt": spec["prompt"]}
    with open(path[:-4] + ".json", "w") as fh:
        json.dump(meta, fh, indent=2)
    print(f"{spec['id']}: generated {len(data)} bytes in {time.time() - started:.0f} s")
    return path, meta


def decode(path):
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(RATE), "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(pcm, dtype=np.float32).reshape(-1, 2).copy()


def encode(samples, path, title):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ac", "2", "-ar", str(RATE), "-i", "-",
                    "-metadata", f"title={title}", "-metadata", "artist=My Virtual Office", "-b:a", "192k", path],
                   input=samples.astype(np.float32).tobytes(), check=True)


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0


def features(mono, hop=512, size=2048, bands=32):
    """log band energies per frame (hop 512 = 11.6 ms): what plays, its chords and its rhythm"""
    frames = 1 + (len(mono) - size) // hop
    idx = np.arange(size)[None, :] + hop * np.arange(frames)[:, None]
    spec = np.abs(np.fft.rfft(mono[idx] * np.hanning(size), axis=1))
    edges = np.unique(np.geomspace(2, spec.shape[1] - 1, bands + 1).astype(int))
    out = np.stack([spec[:, edges[i]:edges[i + 1]].mean(axis=1) for i in range(len(edges) - 1)], axis=1)
    return np.log1p(out * 10)


def make_loop(spec, raw, out):
    a = decode(raw)
    mono = a.mean(axis=1)
    hop = 512
    fr = RATE / hop
    feat = features(mono, hop)
    change = np.r_[np.zeros(5), np.abs(feat[5:] - feat[:-5]).mean(axis=1)]
    typical = float(np.median(change))
    w = int(2.5 * fr)
    sec_db = np.array([20 * np.log10(max(rms(mono[i:i + RATE]), 1e-9)) for i in range(0, len(mono) - RATE + 1, RATE // 4)])
    median_db = float(np.median(sec_db))

    def level_at(frame):
        return sec_db[min(len(sec_db) - 1, int(frame * hop / (RATE / 4)))]

    def window(frames):
        m = np.stack([feat[f:f + w].ravel() for f in frames])
        m = m - m.mean(axis=1, keepdims=True)
        return m / (np.linalg.norm(m, axis=1, keepdims=True) + 1e-9)

    def calm(f):
        return float(change[max(0, f - 13):f + 13].max())

    starts = [f for f in range(int(0.3 * fr), int(12 * fr), 2) if level_at(f) > median_db - 4]
    ends = [f for f in range(len(feat) - int(36 * fr), len(feat) - w - int(2 * fr), 2)
            if level_at(f) > median_db - 3 and level_at(f + int(2 * fr)) > median_db - 3]
    if not starts or not ends:
        raise SystemExit(f"{spec['id']}: nowhere to close the loop (too short, or it fades): generate again")
    sim = window(starts) @ window(ends).T
    cs = np.array([calm(f) for f in starts])[:, None]
    ce = np.array([calm(f) for f in ends])[None, :]
    long_enough = (np.array(ends)[None, :] - np.array(starts)[:, None]) > int(55 * fr)
    score = sim - 0.08 * (cs + ce) / max(typical, 1e-6) - (~long_enough) * 10
    i, j = np.unravel_index(int(np.argmax(score)), score.shape)
    s0, e0, match = starts[i] * hop, ends[j] * hop, float(sim[i, j])
    # sample-exact: line the waveform envelopes up within +-30 ms
    n_env = int(0.6 * RATE)
    env_a = np.convolve(np.abs(mono[s0:s0 + n_env]), np.ones(220) / 220, mode="same")
    shift, best = 0, -1e18
    for sh in range(-int(0.03 * RATE), int(0.03 * RATE) + 1, 8):
        seg = mono[e0 + sh:e0 + sh + n_env]
        if len(seg) < n_env:
            continue
        env_b = np.convolve(np.abs(seg), np.ones(220) / 220, mode="same")
        c = float(np.dot(env_a - env_a.mean(), env_b - env_b.mean()))
        if c > best:
            best, shift = c, sh
    e0 += shift
    n = RATE
    loop = a[s0:e0].copy()
    ramp = np.linspace(0.0, np.pi / 2, n, dtype=np.float32)
    loop[:n] = a[s0:s0 + n] * np.sin(ramp)[:, None] + a[e0:e0 + n] * np.cos(ramp)[:, None]
    gain = 10 ** (-20 / 20) / max(rms(loop), 1e-6)
    peak = float(np.abs(loop).max()) * gain
    if peak > 0.89:
        gain *= 0.89 / peak
    loop *= gain
    path = os.path.join(out, f"{spec['id']}.mp3")
    encode(loop, path, spec["title"])
    os.makedirs(os.path.join(out, "preview"), exist_ok=True)
    encode(np.concatenate([loop, loop]), os.path.join(out, "preview", f"{spec['id']}-x2.mp3"), f"{spec['title']} (loop x2)")
    return path, {"sourceStart": round(s0 / RATE, 2), "sourceEnd": round(e0 / RATE, 2), "crossfade": 1.0,
                  "match": round(match, 3)}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--out", required=True, help="a scratch folder (never app/office-score itself)")
    ap.add_argument("--prompt-file", help="new tracks: a JSON list of {id, title, phase, bpm, seconds, prompt}")
    args = ap.parse_args()
    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise SystemExit("Set ELEVENLABS_API_KEY.")
    out = os.path.abspath(args.out)
    if out.startswith(os.path.join(ROOT, "app")):
        raise SystemExit("--out must be a scratch folder outside app/.")
    specs = json.load(open(args.prompt_file)) if args.prompt_file else json.load(open(PROVENANCE))["tracks"]
    if args.ids:
        specs = [s for s in specs if s["id"] in set(args.ids)]
    made = []
    for spec in specs:
        raw, meta = generate(spec, out, key)
        path, loop = make_loop(spec, raw, out)
        data = open(path, "rb").read()
        seconds = round(len(decode(path)) / RATE, 2)
        made.append({"id": spec["id"], "title": spec["title"], "phase": spec["phase"], "bpm": spec["bpm"],
                     "file": f"{spec['id']}.mp3", "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                     "seconds": seconds, "model": f"ElevenLabs {meta['model']}", "songId": meta.get("songId", ""),
                     "generated": meta["generated"], "prompt": spec["prompt"], "loop": loop})
        print(json.dumps({k: made[-1][k] for k in ("id", "seconds")} | loop))
    with open(os.path.join(out, "provenance.json"), "w") as fh:
        json.dump({"tracks": made}, fh, indent=2)
    print(f"{len(made)} loop(s) in {out}: listen to preview/*-x2.mp3 before using them.")


if __name__ == "__main__":
    sys.exit(main())
