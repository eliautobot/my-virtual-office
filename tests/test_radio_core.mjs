// The office hears Host-Caster (v0.16), offline: app/radio/radio-core.js and radio-moves.js as they are (no page).
//   - Host-Caster's status checked, an older copy (no caps) = no hosts; the presence plan by account state, line-up
//     order (lead first), on air / off air, speaking, line-up changes;
//   - the beat clock: extrapolated between messages from lastBeat and the period, eased onto new measurements (never
//     a jump), re-anchored on a tempo change, stopped by the stop message, a copy without groove = a medium groove;
//   - the music -> style and size (mellow subtle, a drop, Calm / reduced motion subtle only), genre tags;
//   - personalities (stable per id, hosts from energy / humour, Agent Studio presets), the move chosen per phrase
//     (deterministic, by style, seated or standing, silly only with humour, still = subtle only);
//   - the moves: at least 25 to pick from incl. the moonwalk, every move solved at every phase and view (finite,
//     limbs of their lengths, seated = no legs), keyed to the beat (the head nod lowest on the beat).
// Run: node tests/test_radio_core.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(here, '..', 'app', 'radio', 'radio-core.js'));
const M = require(path.join(here, '..', 'app', 'radio', 'radio-moves.js'));
let n = 0;
function pass(name) { n++; console.log('[PASS] ' + name); }

const HOSTS = [{ id: 'h-a', name: 'Ana', color: '#E53935', energy: 4, humor: 2 }, { id: 'h-b', name: 'Ben', color: '#1e88e5', energy: 2, humor: 5, lead: true },
  { id: 'h-c', name: 'Cleo', color: 'red', energy: 9, humor: 0 }, { id: 'h-d', name: 'Dev' }, { id: 'h-e', name: 'Eve' }];
const ok = (x) => Object.assign({ type: 'status', playing: true, talking: false, caps: { hosts: 1, groove: 1 }, account: 'ok', station: { id: 'st1', name: 'Drive' },
  phase: 'music', onAir: true, hosts: HOSTS, speaking: null }, x || {});

// ---------------------------------------------------------------- status and presence
{
  const s = C.normStatus(ok());
  assert.equal(s.hosts.length, 4, 'max 4 hosts');
  assert.equal(s.hosts[0].id, 'h-b', 'the lead first');
  assert.ok(s.hosts[0].lead && !s.hosts.slice(1).some((h) => h.lead), 'one lead');
  assert.equal(s.hosts[1].color, '#e53935', 'colours lower case');
  assert.match(s.hosts[2].color, /^#[0-9a-f]{6}$/, 'a broken colour gets one from the id');
  assert.equal(C.normStatus(ok()).hosts[2].color, s.hosts[2].color, 'the same one every time');
  assert.deepEqual([s.hosts[2].energy, s.hosts[2].humor], [5, 1], 'energy and humour clamped to 1..5');
  assert.deepEqual([s.hosts[3].energy, s.hosts[3].humor], [3, 3], 'defaults 3');
  const bad = C.normStatus(ok({ hosts: [{ id: '../x' }, { id: '' }, { name: 'no id' }, { id: 'h-a' }, { id: 'h-a' }, null, 'x'] }));
  assert.deepEqual(bad.hosts.map((h) => h.id), ['h-a'], 'bad ids and repeats dropped');
  pass('status: the line-up checked (max 4, lead first, colours, energy and humour, bad ids)');
}
{
  const old = C.normStatus({ type: 'status', playing: true, talking: false, title: 'x' });
  assert.equal(old.hostsKnown, false);
  assert.equal(old.account, 'unknown');
  const p = C.presence(old, true);
  assert.equal(p.show, false); assert.equal(p.reason, 'old-copy');
  const noAcc = C.presence(C.normStatus(ok({ account: undefined })), true);
  assert.equal(noAcc.show, false);
  pass('an older Host-Caster (no caps / no account): no hosts');
}
{
  for (const acc of ['none', 'signed-out', 'expired', 'error', 'bogus']) {
    const p = C.presence(C.normStatus(ok({ account: acc })), true);
    assert.equal(p.show, false, acc);
    assert.equal(p.hosts.length, 0);
  }
  const p = C.presence(C.normStatus(ok()), true);
  assert.equal(p.show, true); assert.equal(p.reason, 'ok');
  assert.equal(C.presence(C.normStatus(ok()), false).show, false, 'no studio: no hosts');
  assert.equal(C.presence(C.normStatus(ok({ hosts: [] })), true).reason, 'no-hosts');
  pass('hosts only with account ok (none / signed-out / expired / error: none), a studio and a line-up');
}
{
  let p = C.presence(C.normStatus(ok()), true);
  assert.equal(p.onAir, true);
  assert.deepEqual(p.hosts.map((h) => h.seat), [0, 1, 2, 3], 'on air: seats in line-up order');
  p = C.presence(C.normStatus(ok({ playing: false, onAir: false, phase: 'off' })), true);
  assert.equal(p.onAir, false);
  assert.ok(p.hosts.every((h) => h.seat === -1), 'off air: idle (no seat), still shown');
  assert.equal(p.show, true);
  p = C.presence(C.normStatus(ok({ onAir: undefined, phase: 'preparing', playing: false })), true);
  assert.equal(p.onAir, true, 'onAir missing: from the phase');
  // paused: the station still on air in Host-Caster, nothing heard: off the desk (idle), the station on air
  p = C.presence(C.normStatus(ok({ playing: false, talking: false, onAir: true, phase: 'music' })), true);
  assert.equal(p.onAir, false, 'paused: not at the desk');
  assert.equal(p.stationOnAir, true, 'paused: the station is still on air');
  assert.ok(p.hosts.every((h) => h.seat === -1), 'paused: idle');
  p = C.presence(C.normStatus(ok({ playing: false, talking: true, onAir: true, phase: 'talking' })), true);
  assert.equal(p.onAir, true, 'a break between songs (music stopped, a host talking): at the desk');
  pass('on air and live: at the desk in line-up order; off air or paused: idle; onAir from the phase when missing');
}
{
  const line = 'That was Blue Hour by The Test Trio, and here is the weather.';
  let p = C.presence(C.normStatus(ok({ phase: 'talking', talking: true, speaking: { hostId: 'h-a', text: line } })), true);
  assert.equal(p.talking, true); assert.equal(p.speakingId, 'h-a');
  assert.equal(p.hosts.find((h) => h.id === 'h-a').text, line);
  assert.ok(p.hosts.filter((h) => h.speaking).length === 1);
  p = C.presence(C.normStatus(ok({ phase: 'music', speaking: { hostId: 'h-a', text: line } })), true);
  assert.equal(p.speakingId, null, 'no line outside a break');
  p = C.presence(C.normStatus(ok({ phase: 'talking', talking: true, speaking: { hostId: 'someone-else', text: 'x' } })), true);
  assert.equal(p.speakingId, null, 'only a host of the line-up speaks');
  const long = C.normStatus(ok({ phase: 'talking', speaking: { hostId: 'h-a', text: 'word '.repeat(200) + '\u0007' } }));
  assert.ok(long.speaking.text.length <= 241 && long.speaking.text.endsWith('…'), 'a long line is cut with an ellipsis');
  pass('speaking: the speaking host and its line (trimmed), only in a break and only of the line-up');
}
{
  const a = C.presence(C.normStatus(ok({ hosts: HOSTS.slice(0, 3) })), true);
  const b = C.presence(C.normStatus(ok({ hosts: [HOSTS[2], HOSTS[3]] })), true);
  const d = C.lineupDiff(a, b);
  assert.deepEqual(d, { joined: ['h-d'], left: ['h-b', 'h-a'], stayed: ['h-c'] });
  assert.deepEqual(C.lineupDiff(a, C.presence(C.normStatus(ok({ account: 'signed-out' })), true)).left.sort(), ['h-a', 'h-b', 'h-c']);
  pass('line-up changes: who joins, who leaves (also all of them when the account goes)');
}

// ---------------------------------------------------------------- the beat clock
{
  const T = 1_800_000_000_000, g = new C.GrooveClock();
  g.update(C.normGroove({ at: T, bpm: 120, period: 500, lastBeat: T - 100, energy: 0.6, section: 'steady', style: 'dance', locked: true }), T);
  let at = g.at(T + 50);
  assert.ok(Math.abs(at.phase - 0.3) < 1e-9, 'phase from lastBeat: ' + at.phase);
  assert.equal(at.bpm, 120); assert.equal(at.style, 'dance'); assert.ok(at.playing && at.known);
  // between messages the beat runs on
  const b0 = g.beatAt(T + 50), b1 = g.beatAt(T + 1050);
  assert.ok(Math.abs(b1 - b0 - 2) < 1e-9, 'two beats in a second at 120');
  // a new measurement 40 ms off the clock's grid (a beat detector's jitter): eased, never a jump
  let prev = g.beatAt(T + 1100);
  g.update(C.normGroove({ at: T + 1100, bpm: 120, period: 500, lastBeat: T + 940, energy: 0.6, style: 'dance', locked: true }), T + 1100);
  assert.ok(Math.abs(g.beatAt(T + 1100) - prev) < 1e-9, 'no jump at the update');
  let maxStep = 0;
  for (let t = T + 1100; t < T + 2200; t += 16) { const b = g.beatAt(t); maxStep = Math.max(maxStep, b - prev); prev = b; }
  assert.ok(maxStep < 16 / 500 * 1.25, 'eased onto the new grid: ' + maxStep);
  // after the ease the clock sits on the measured grid
  const onGrid = g.beatAt(T + 940 + 500 * 3);
  assert.ok(Math.abs(onGrid - Math.round(onGrid)) < 1e-6, 'on the measured beat: ' + onGrid);
  pass('beats extrapolated from lastBeat and the period, eased onto each new measurement (no jump)');
}
{
  const T = 1_800_000_000_000, g = new C.GrooveClock();
  g.update(C.normGroove({ at: T, bpm: 100, lastBeat: T, energy: 0.5, style: 'groove' }), T);
  const before = g.beatAt(T + 1000);
  g.update(C.normGroove({ at: T + 1000, bpm: 140, lastBeat: T + 990, energy: 0.8, style: 'dance', section: 'drop' }), T + 1000);
  assert.equal(g.at(T + 1000).bpm, 140, 'a new tempo');
  assert.ok(Math.abs(g.beatAt(T + 1000) - before) < 1, 'the beat count goes on (bar phase kept)');
  assert.ok(g.at(T + 1000).drop > 0.9, 'a drop starts');
  assert.ok(g.at(T + 1000 + 4.2 * 60000 / 140).drop === 0, 'and fades after a bar');
  g.update(C.normGroove({ at: T + 2000, bpm: null, period: null, lastBeat: null, energy: 0, section: 'calm', style: 'dance', locked: false }), T + 2000);
  assert.equal(g.at(T + 2000).playing, false, 'the stop message stops it');
  pass('a tempo change re-anchors (the count goes on), a drop, the stop message');
}
{
  const T = 1_800_000_000_000, g = new C.GrooveClock();
  g.setPlaying(true, T, 'Synthwave');
  const at = g.at(T + 1000);
  assert.ok(at.playing && !at.known);
  assert.equal(at.bpm, 112, 'a copy without groove: a medium tempo');
  assert.equal(at.energy, 0.5);
  assert.equal(at.style, 'dance', 'the style from the genre tag');
  assert.equal(at.locked, false);
  g.setPlaying(false, T + 2000);
  assert.equal(g.at(T + 2001).playing, false);
  // stale: a copy that stops sending groove mid-song keeps a medium groove a while, then the playing flag rules
  const h = new C.GrooveClock();
  h.update(C.normGroove({ at: T, bpm: 128, lastBeat: T, energy: 0.9, style: 'dance' }), T);
  const st = h.at(T + 5000);
  assert.ok(st.stale && st.playing && st.energy === 0.5, 'stale: medium');
  pass('a copy without groove: playing = a medium unlocked groove; a stale feed falls back to medium');
}

// ---------------------------------------------------------------- the music -> style and size
{
  const g = (o) => Object.assign({ playing: true, energy: 0.7, section: 'steady', style: 'groove', bpm: 110, drop: 0 }, o);
  const mellow = C.level(g({ style: 'mellow', energy: 1 }));
  assert.ok(mellow.intensity <= 0.42 && mellow.tier <= 2, 'mellow: subtle');
  const dance = C.level(g({ style: 'dance', energy: 0.95, section: 'drop', bpm: 128 }));
  assert.equal(dance.tier, 4, 'a loud drop: the big moves');
  const build = C.level(g({ energy: 0.5, section: 'build' })), steady = C.level(g({ energy: 0.5 }));
  assert.ok(build.intensity > steady.intensity, 'a build grows');
  assert.ok(C.level(g({ section: 'break' })).intensity < steady.intensity + 0.2, 'a break calms');
  const still = C.level(g({ style: 'dance', energy: 1, section: 'drop', drop: 1 }), { still: true });
  assert.equal(still.tier, 1); assert.equal(still.drop, 0, 'Calm / reduced motion: subtle, no drop jumps');
  assert.equal(C.level({ playing: false }).playing, false);
  pass('the music decides the size: mellow subtle, builds grow, drops big; Calm / reduced motion subtle only');
}
{
  const cases = { 'Heavy Metal': 'rock', 'punk rock': 'rock', 'Deep House': 'dance', trance: 'dance', 'Disco': 'dance', salsa: 'latin', reggaeton: 'latin',
    'lo-fi beats': 'mellow', 'Jazz': 'mellow', 'classical': 'mellow', funk: 'groove', 'Hip Hop': 'groove', 'K-Pop': 'groove', polka: 'other' };
  for (const [g, want] of Object.entries(cases)) assert.equal(C.styleOfGenre(g), want, g);
  assert.equal(C.styleOfGenre(''), null);
  pass('genre tags -> styles (rock, dance, latin, mellow, groove, other)');
}

// ---------------------------------------------------------------- personalities and the move per phrase
const IDS = M.pickable().map((m) => m.id);
{
  const a = C.personality('agent-1', null, null, IDS), b = C.personality('agent-1', null, null, IDS);
  assert.deepEqual(a, b, 'stable per id');
  const host = C.personality('h', null, { energy: 5, humor: 1 }, IDS);
  assert.deepEqual([host.energy, host.silly], [5, 1], 'a host: from its energy and humour');
  const set = C.personality('h', { personality: 'shy', favorite: 'moonwalk' }, { energy: 5, humor: 5 }, IDS);
  assert.deepEqual([set.preset, set.energy, set.silly, set.fav], ['shy', 1, 1, 'moonwalk'], 'Agent Studio wins');
  assert.equal(C.personality('x', { favorite: 'no-such-move' }, null, IDS).fav, null);
  const spread = new Set(); for (let i = 0; i < 60; i++) spread.add(C.personality('agent-' + i, null, null, IDS).energy);
  assert.ok(spread.size >= 3, 'agents differ');
  pass('dance personalities: stable per id, hosts from energy / humour, Agent Studio presets and favourites');
}
{
  // the moonwalk reads as one: in profile, the body glides backwards; the foot on its toes stays planted on the floor
  // while the body passes over it, the flat foot slides back twice as fast; they swap on every beat; then an about-face
  const mw = M.spec('moonwalk'), A = { amp: 0.9, sx: 12, seated: false };
  const rot = (v, turn) => { const a = turn * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a); return [v[0] * c - v[1] * s, v[0] * s + v[1] * c]; };
  const world = (r, foot) => { const q = rot(foot.f, r.turn); return [r.root[0] + q[0], r.root[1] + q[1]]; };
  for (const half of [0, 4]) {
    for (let b = 0; b < 3; b++) {
      const t0 = half + b + 0.15, t1 = half + b + 0.95, r0 = mw.frame(t0, A), r1 = mw.frame(t1, A);
      const planted = r0.fl.toe === -1 ? 'fl' : 'fr', sliding = planted === 'fl' ? 'fr' : 'fl';
      assert.equal(r1[planted].toe, -1, 'the same foot on its toes all beat');
      assert.equal(r0[sliding].toe, 0, 'the other flat');
      const p0 = world(r0, r0[planted]), p1 = world(r1, r1[planted]);
      assert.ok(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 0.6, `planted foot stays put (half ${half}, beat ${b}): ${p0} -> ${p1}`);
      const face = rot([0, 1], r0.turn), body = [r1.root[0] - r0.root[0], r1.root[1] - r0.root[1]];
      const bodyBack = -(body[0] * face[0] + body[1] * face[1]);
      const s0 = world(r0, r0[sliding]), s1 = world(r1, r1[sliding]);
      const footBack = -((s1[0] - s0[0]) * face[0] + (s1[1] - s0[1]) * face[1]);
      assert.ok(bodyBack > 3.5, `the body glides backwards (${bodyBack.toFixed(2)} px over 0.8 beat)`);
      assert.ok(footBack > 1.7 * bodyBack, `the flat foot slides back faster than the body (${footBack.toFixed(2)} vs ${bodyBack.toFixed(2)})`);
      const next = mw.frame(half + b + 1.2, A);
      assert.notEqual(next.fl.toe === -1 ? 'fl' : 'fr', planted, 'they swap on the beat');
    }
    const t = half + 3.75, r = mw.frame(t, A);
    assert.ok(Math.abs(r.turn) < 0.2 && r.fl.toe === -1 && r.fr.toe === -1, 'the about-face: on both toes, turning through the front');
  }
  assert.ok(Math.abs(mw.frame(0.2, A).turn - (-0.25)) < 1e-9 && Math.abs(mw.frame(4.2, A).turn - 0.25) < 1e-9, 'profile, one way then the other');
  // the headbang: the head well down on every beat, up by the off-beat
  const hb = M.spec('headbang');
  for (const seated of [false, true]) {
    const on = hb.frame(0, { amp: 0.9, seated }), off = hb.frame(0.5, { amp: 0.9, seated }), before = hb.frame(0.9, { amp: 0.9, seated });
    assert.ok(on.head[2] < -5 && off.head[2] > 0.5, `down on the beat, up off it (${on.head[2]} / ${off.head[2]})`);
    assert.ok(before.head[2] < on.head[2] * 0.3 && before.head[2] > on.head[2], 'on its way down just before the next beat');
  }
  pass('the moonwalk: planted toes, the flat foot sliding back, the body gliding back, swaps on the beat, an about-face; the headbang down on the beat');
}
{
  const lvOf = (style, intensity) => ({ playing: true, style, intensity, tier: intensity < 0.3 ? 1 : intensity < 0.55 ? 2 : intensity < 0.8 ? 3 : 4, still: false, drop: 0 });
  const party = { energy: 5, silly: 5, fav: null }, shy = { energy: 1, silly: 1, fav: null };
  const pick = (p, lv, id, phrase, o) => C.pickMove(M.MOVES, p, lv, id, phrase, o);
  assert.equal(pick(party, lvOf('dance', 0.9), 'a', 3), pick(party, lvOf('dance', 0.9), 'a', 3), 'deterministic');
  const seen = (p, lv, o) => { const s = new Set(); for (let i = 0; i < 400; i++) { const m = pick(p, lv, 'd' + i, i, o); if (m) s.add(m.id); } return s; };
  const rock = seen(party, lvOf('rock', 0.9));
  assert.ok(rock.has('headbang') && rock.has('airguitar'), 'rock: headbanging, air guitar');
  assert.ok(!rock.has('salsa') && !rock.has('ravehands'), 'rock: no salsa, no rave hands');
  const latin = seen(party, lvOf('latin', 0.6));
  assert.ok(latin.has('salsa') && !latin.has('headbang'), 'latin: salsa');
  const mellow = seen(party, lvOf('mellow', 0.4));
  assert.ok([...mellow].every((id) => M.spec(id).tier <= 3) && !mellow.has('pogo') && !mellow.has('moonwalk'), 'mellow: no big moves');
  const shyDance = seen(shy, lvOf('dance', 0.95));
  assert.ok([...shyDance].every((id) => M.spec(id).tier <= 2 && !M.spec(id).silly), 'shy: small, never silly');
  const silly = seen(party, lvOf('groove', 0.95));
  assert.ok(silly.has('moonwalk') || silly.has('sprinkler') || silly.has('floss'), 'a show-off does the silly ones');
  const seated = seen(party, lvOf('dance', 0.9), { seated: true });
  assert.ok([...seated].every((id) => M.spec(id).seated !== 'no'), 'seated: only seated moves');
  const standing = seen(party, lvOf('groove', 0.6));
  assert.ok(![...standing].some((id) => M.spec(id).seated === 'only'), 'standing: no chair-only moves');
  const still = seen(party, Object.assign(lvOf('dance', 1), { still: true, tier: 1 }));
  assert.ok([...still].every((id) => M.spec(id).still), 'still: only the subtle ones');
  pass('the move per phrase: deterministic, by style (rock headbangs, latin salsa, mellow subtle), personality, seated, still');
}

// ---------------------------------------------------------------- the moves
{
  const pickable = M.pickable();
  assert.ok(pickable.length >= 25, 'at least 25 moves: ' + pickable.length);
  for (const id of ['headnod', 'sway', 'foottap', 'snaps', 'chairgroove', 'pendrum', 'bounce', 'twostep', 'shimmy', 'clap24', 'bodyroll', 'runningman', 'robot',
    'fistpump', 'ravehands', 'shuffle', 'headbang', 'airguitar', 'airdrums', 'pogo', 'salsa', 'hipsway', 'discopoint', 'sprinkler', 'shoppingcart', 'floss', 'moonwalk', 'spin'])
    assert.ok(M.spec(id), id);
  assert.ok(pickable.some((m) => m.tier === 1) && pickable.some((m) => m.tier === 4), 'subtle to silly');
  let rigs = 0;
  for (const m of M.MOVES) {
    for (const seated of [false, true]) {
      if (seated ? m.seated === 'no' : m.seated === 'only') continue;
      for (let t = 0; t < m.beats; t += 0.125) for (const amp of [0.2, 1]) for (const mirror of [false, true]) {
        const r = M.pose(m.id, t, { amp, sx: 12, seated, mirror });
        assert.ok(!/NaN|Infinity/.test(JSON.stringify(r)), m.id + ' finite');
        if (seated) assert.equal(r.legs, null, m.id + ' seated: no legs');
        for (const a of r.arms) {
          const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          assert.ok(Math.abs(d(a.s, a.e) - a.len) < 1e-6 && Math.abs(d(a.e, a.h) - a.len) < 1e-6, m.id + ' arm lengths');
          assert.ok(a.len >= M.LIMBS.ARM_U - 1e-9 && a.len <= M.LIMBS.ARM_U * 1.86, m.id + ' arm length in range');
        }
        if (r.legs) for (const L of r.legs) {
          const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          assert.ok(Math.abs(d(L.hip, L.k) - M.LIMBS.LEG_U) < 1e-6 && Math.abs(d(L.k, L.f) - M.LIMBS.LEG_L) < 1e-6, m.id + ' leg lengths');
          assert.ok(L.f[2] > -0.01, m.id + ' feet never under the floor');
        }
        for (const v of ['down', 'up', 'left', 'right']) {
          const f = M.frame2d(r, v, mirror);
          assert.ok(!/NaN|Infinity/.test(JSON.stringify(f)), m.id + ' ' + v);
          rigs++;
        }
      }
    }
  }
  pass(`${pickable.length} moves (subtle to silly, the moonwalk too): ${rigs} frames solved, limbs keep their lengths, feet on or over the floor`);
}
{
  // on the beat: the head nod is lowest just after the beat, back up between
  const z = (t) => M.pose('headnod', t, { amp: 1, sx: 12 }).head[2];
  assert.ok(z(0.05) < z(0.6) - 1, 'down on the beat');
  // a bounce dips on the beat
  const pz = (t) => M.pose('bounce', t, { amp: 1, sx: 12 }).pelvis[2];
  assert.ok(pz(0) < pz(0.5) - 1, 'the knees give on the beat');
  // a pogo is in the air between beats, on the floor on them
  const rz = (t) => M.pose('pogo', t, { amp: 1, sx: 12 }).root[2];
  assert.ok(rz(0) < 0.01 && rz(0.5) > 5, 'pogo: up between the beats');
  // the moonwalk glides back and turns round half way
  const mw = (t) => M.pose('moonwalk', t, { amp: 1, sx: 12 });
  assert.ok(mw(0).root[0] > mw(3.9).root[0] + 10, 'glides one way');
  assert.ok(mw(4.1).root[0] < mw(7.9).root[0] - 10, 'then the other');
  assert.equal(M.frame2d(mw(1), 'down').view, 'right', 'in profile');
  assert.equal(M.frame2d(mw(5), 'down').view, 'left');
  assert.ok(M.frame2d(mw(1), 'down').legs.some((L) => L.toe < 0), 'on the toes of one foot');
  // a spin goes round once
  const views = new Set(); for (let t = 2; t < 3.8; t += 0.1) views.add(M.frame2d(M.pose('spin', t, { amp: 1, sx: 12 }), 'down').view);
  assert.equal(views.size, 4, 'a spin shows every side');
  pass('keyed to the beat: nods and dips on it, pogo between, the moonwalk glides and turns, a spin turns round');
}
{
  // still (Calm / reduced motion): no jumps, no travel, no turns
  for (const m of M.MOVES) {
    if (m.seated === 'only') continue;
    for (let t = 0; t < m.beats; t += 0.25) {
      const r = M.pose(m.id, t, { amp: 1, sx: 12, still: true });
      assert.deepEqual(r.root, [0, 0, 0], m.id); assert.equal(r.turn, 0, m.id);
    }
  }
  // the working nod moves the head only
  const w = M.pose('worknod', 0.05, { amp: 1, sx: 12, seated: true });
  assert.ok(w.keepArms && w.keepLegs && w.head[2] < 0);
  pass('still: no jumps, no gliding, no turns; the working nod is the head alone');
}
console.log(`test_radio_core: ${n} passed`);
