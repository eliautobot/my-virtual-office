# Rebuilding the Host-Caster office copy

`app/apps/hostcaster/bundle` is built from Host-Caster's public source plus `office-shell-app.patch`. The patch
changes Host-Caster's `app/` folder only:

- **The office shell.** `core/native/office.ts` and `core/office/shell.ts`: the office copy's postMessage link to My
  Virtual Office (protocol 1: `ready`, `status`, `groove`; from the office `hello`, `duck`, `open`), the office's music
  folders and Your devices streaming, the mixer's outside level used for ducking, and `scripts/build-office.mjs`.
- **The Radio Studio protocol** (`core/office/status.ts`, `lineup.ts`, `account.ts`). `status` adds `caps {hosts,
  groove}`, `account` (`ok` only while signed in and the last authenticated call was answered, then `none`,
  `signed-out`, `expired`, `error`), the tuned `station`, `phase`, `onAir`, `genre`, the line-up as `hosts` (lead
  first, at most four, each with its palette colour, energy and humour; `[]` unless `ok`) and `speaking`. `open
  {view: station | hosts | host}` shows that screen. The API client reports answered and unauthorized calls for
  this (`core/api/client.ts`, `auth.ts`, `online.ts`).
- **The groove analyser** (`core/office/groove/`). An AudioWorklet tap on the player's audio graph feeds band
  energies to a beat tracker (tempo, phase, `lastBeat` as heard), the section, and a style from the sound plus the
  station's words. A per-song cache locks a known song from its first second. A reporter sends `groove` about 10
  times a second while music is heard, and one stop message (`bpm: null, energy: 0`) when it stops or is muted.
- **Tests.** Unit tests next to each file (`*.test.ts`), and `e2e/office-groove.e2e.mjs`: the built copy in a real
  Chromium under a stand-in office page, checking status, groove from a real routed song, the stop message, the cache
  and `open`.

```bash
git clone https://github.com/eliautobot/host-caster.git
cd host-caster
git apply /path/to/my-virtual-office/tools/hostcaster-office/office-shell-app.patch
cd app
npm ci
node scripts/build-office.mjs --out /tmp/hostcaster-office
# the built web app is /tmp/hostcaster-office/host-caster-office-<version> (index.html, office.json, assets):
rm -rf /path/to/my-virtual-office/app/apps/hostcaster/bundle
cp -a /tmp/hostcaster-office/host-caster-office-<version> /path/to/my-virtual-office/app/apps/hostcaster/bundle
```

Requires Node.js 22 or newer. Then run these (see docs/APPS.md):

- `tests/test_vo_apps.py`;
- the Apps browser test;
- the Radio Studio test against the new copy: `PLAYWRIGHT_CORE_PATH=... node tests/radio/realbundle.mjs 2d` (and
  `3d`). It plays a song in the copy and checks status, groove, dancing and `open` in the office.

When a Host-Caster release includes the office shell, this patch is no longer needed: build from that release
instead.
