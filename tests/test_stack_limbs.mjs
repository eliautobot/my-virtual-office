// Arms, legs and shoes keep their proportions in every pose, victory move, wave and dance, in 2D and all 3D styles:
// no bone grows when a hand goes up, raised hands are out beside the head, a leg ends in its shoe and never comes through
// the sole, the shoes of one person never overlap. Made-up office, nothing is written.
// Run: node tests/test_stack_limbs.mjs   (the page part needs PLAYWRIGHT_CORE_PATH and CHROME_PATH)
import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
import { launch, loadPlaywright, makeOffice, openPage, startOffice } from './test_org_visuals_lib.mjs';
const M = createRequire(import.meta.url)('../app/radio/radio-moves.js'); let passed = 0;
const pass = n => { passed++; console.log('[PASS] ' + n); }, dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const rigs = []; for (const m of M.MOVES) for (const sx of [10, 12]) for (const seated of m.seated === 'only' ? [true] : m.seated === 'no' ? [false] : [false, true]) for (const mirror of [false, true]) for (let i = 0; i < 48; i++)
  rigs.push([m.id + ' ' + (m.beats * i / 48).toFixed(2), sx, M.pose(m.id, m.beats * i / 48, { amp: 1, sx, seated, still: false, mirror })]);
{ let arms = 0, up = 0; for (const [n, sx, r] of rigs) for (const A of r.arms) { arms++; const a = dist(A.s, A.e), b = dist(A.e, A.h);
    assert.ok(a < 6.6 && b < 6.6, n + ': an arm grew, ' + a.toFixed(1) + ' + ' + b.toFixed(1)); assert.ok(A.s[2] - r.chest[2] < 26.1, n + ': the shoulder left the shirt');
    if (!A.behind && A.h[2] - r.chest[2] > 34) { up++; assert.ok(Math.hypot(A.h[0] - r.chest[0], A.h[1] - r.chest[1]) > sx + 4, n + ': a raised hand is in the head'); } }
  assert.ok(arms > 5000 && up > 100, arms + ' arms, ' + up + ' raised'); pass('dances: ' + arms + ' arms keep their length, ' + up + ' raised hands are clear of the head'); }

const server = await startOffice(makeOffice({ n: 2, boards: false })), browser = await launch(loadPlaywright(), { gpu: true });
try {
  { const { page, errors, context } = await openPage(browser, server, { mode: '3dhi-smooth', width: 900, height: 700 }); await page.waitForFunction(() => window.VOStack && VOStack.smoothLegFit && VOStack.chars && VOStack.chars._parts);
    const table = await page.evaluate(() => VOStack.chars._parts.ARM), len = v => Math.hypot(...v);
    for (const [name, p] of Object.entries(table)) if (p) for (const J of [p.L, p.R]) if (J) { const l = len(J[0]) + dist(J[0], J[1]); assert.ok(l <= 16.8, name + ': an arm of ' + l.toFixed(1)); }
    for (const name of ['wave', 'waveBig', 'cheer', 'fist', 'highfive', 'stretch']) assert.ok(table[name].L[1][2] >= 11 && table[name].L[1][0] >= 5, name + ': the hand goes up and out');
    pass('3D poses: every arm within the reach of an arm, raised hands up and out');
    const legs = rigs.filter(r => r[2].legs).map(([n, sx, r]) => [n, sx === 10, r.legs]);
    const bad = await page.evaluate(list => { const F = VOStack.smoothLegFit, out = []; for (const [n, slim, legs] of list) { const s = F.spread(legs, slim), j = legs.map(L => F.danceLeg(L, s)); legs.forEach((L, i) => { if (j[i].ankle[2] - L.f[2] < 1.2) out.push(n + ': the leg is in the sole ' + (j[i].ankle[2] - L.f[2]).toFixed(2)); }); const w = (legs[1].f[0] + s) - (legs[0].f[0] - s); if (w < 2 * (slim ? 4.1 : 4.48)) out.push(n + ': the shoes overlap ' + w.toFixed(2)); } return out.slice(0, 5); }, legs);
    assert.deepEqual(bad, []); pass('3D High - Smooth: ' + legs.length * 2 + ' dancing legs end in their shoes, no two shoes in one place');
    // the shirt's shoulder and the arm are one shape: beyond the joint nothing of the shirt lies outside the round top of the arm (whatever way the arm points)
    const joint = await page.evaluate(async () => { const S = VOStack, F = S.smoothArmFit, out = [], seen = { torso: 0, arms: 0 }; window._runSimulation = () => 0;
      for (const g of ['M', 'F']) for (const look of [{}, { shirtStyle: 'suit' }, { shirtStyle: 'vest' }, { shirtStyle: 'hoodie' }, { shirtStyle: 'labcoat' }, { costume: 'santa' }, { costume: 'astronaut' }]) for (const pose of [null, 'cheer', 'stretch', 'highfive', 'give']) {
        const a = agents[0], sv = officeConfig.agents.find(x => x.id === a.id); a.gender = sv.gender = g; sv.appearance = a.appearance = Object.assign({ skinTone: '#fddcb5', hairStyle: 'short', shirtStyle: 'tee' }, look); a._stkParts = null; Object.assign(a, { isSitting: false, state: 'idle', _statusState: 'idle', idleAction: null, targetX: a.x, targetY: a.y, _path: null, _lifePose: pose, _lifePoseData: { still: true } });
        // (figures are made a few parts a frame: until this one is there)
        const mine = it => { const k = it.mesh && String(it.mesh.owner).split('|')[0]; return (k === 'pt' || k === 'pa') && Math.hypot(it.x - a.x, it.y - a.y) <= 14; }; let list = []; for (let t = 0; t < 60 && list.length < 2; t++) { list = S.collect(performance.now(), S.lightEnv(performance.now())).filter(mine); if (list.length < 2) await new Promise(q => requestAnimationFrame(q)); }
        const jx = (g === 'F' ? 10 : 12) - F.seam, r = F.radius(g === 'F'), n = [g, look.shirtStyle || look.costume || 'tee', pose || 'stands'].join(' ');
        for (const it of list) { const k = String(it.mesh.owner).split('|')[0], d = S.highForm(it.mesh, it.mesh.n, 2048); if (!d) continue; let best = 9;
          for (let i = 0; i < d.pos.length; i += 4) { const x = Math.abs(d.pos[i]) - jx, y = d.pos[i + 1], z = d.pos[i + 2] - F.z, q = Math.hypot(x, y, z); if (k === 'pt' && x > 0.05 && q > r) { out.push(n + ': the shirt sticks out of the arm by ' + (q - r).toFixed(2)); break; } if (k === 'pa') best = Math.min(best, Math.abs(q - r)); }
          if (k === 'pa' && best > 0.02) out.push(n + ': the arm does not start at the shoulder ' + best.toFixed(2)); seen[k === 'pt' ? 'torso' : 'arms']++; } }
      return { out: out.slice(0, 5), seen }; });
    assert.deepEqual(joint.out, []); assert.ok(joint.seen.torso >= 70 && joint.seen.arms >= 70, JSON.stringify(joint.seen)); pass('3D High - Smooth: shirt and arm join without a step, ' + joint.seen.arms + ' times (body, outfit, pose)');
    const flat = await page.evaluate(() => { const out = [], reach = (n, a, s) => { if (a) { const d = Math.hypot(Math.abs(a[0]) - s[0], a[1] - s[1]); if (d > 17.2) out.push(n + ' ' + d.toFixed(1)); } }; let pump = [99, 0];
      for (const m of SIGNATURE_MOVES) for (const seat of [false, true]) for (let i = 0; i <= 40; i++) { const f = _sigFrame(m.id, i / 40, seat, false); if (m.id !== 'salute') { reach(m.id, f.L, [11, -20]); reach(m.id, f.R, [11, -20]); reach(m.id + ' side', f.P, [0, -20]); } if (m.id === 'fistpump') pump = [Math.min(pump[0], -f.R[1]), Math.max(pump[1], -f.R[1])]; }
      for (const big of [false, true]) for (let i = 0; i <= 40; i++) reach('wave', _waveFrame({ kind: 'wave', p: i / 40, big }).R, [11, -20]); return { out, pump }; });
    assert.deepEqual(flat.out, []); assert.ok(flat.pump[1] - flat.pump[0] >= 8, 'the fist pump pumps: ' + flat.pump); pass('2D moves and waves: no hand further than an arm reaches, the fist pump really pumps');
    assert.deepEqual(errors, []); await context.close(); }
  // drawn: a cheering person has a hand on each side of the head in every look
  for (const mode of ['2d', '3d', '3dhi', '3dhi-smooth']) { const { page, errors, context } = await openPage(browser, server, { mode, width: 900, height: 700, reduced: false }); await page.waitForFunction(() => agents.length && !document.documentElement.classList.contains('vo-office-loading'));
    const r = await page.evaluate(async () => { const S = window.VOStack, on = !!(S && S.on && S.on()), a = agents[0], sv = officeConfig.agents.find(x => x.id === a.id); window.drawAgentActivityChips = () => {}; window.drawChatBubbles = () => {}; window._runSimulation = () => 0;
      sv.appearance = a.appearance = { skinTone: '#ff00ff', hairStyle: 'bald', shirtStyle: 'tee', pantsColor: '#1f4a7c', shoeColor: '#f57c1f' }; a.gender = sv.gender = 'M'; a.color = '#00897b'; a._stkParts = null; Object.assign(a, { isSitting: false, state: 'idle', _statusState: 'idle', idleAction: null, x: 420, y: 430, targetX: 420, targetY: 430, _path: null, _sigMove: null, _react: null }); agents[1].x = agents[1].targetX = 90; if (on) { S.setYaw(0); S.snapCam(); }
      _cameraMode = 'free'; camera.zoom = Math.min(getMaxZoom(), 4); camera.x = a.x - W / 2; camera.y = a.y - H / 2 - 20;
      const wide = async pose => { for (let k = 0; k < 40; k++) { a.tick = 200; a._lifePose = pose; a._lifePoseData = { still: true }; if (on) a._stk && (a._stk.turn = 0); _sceneDirty = true; _lastDrawAt = 0; _renderFrame(performance.now()); await new Promise(q => setTimeout(q, 10)); if (!on && k > 3) break; }
        const s = getBaseScale() * camera.zoom, D = canvas.width / displayW, q = on ? S.project(a.x, a.y, 34) : _worldToCanvas(a.x, a.y - 30), w = Math.round(60 * s * D), h = Math.round(24 * s * D), x0 = Math.round(q.x * D - w / 2), y0 = Math.round(q.y * D - h / 2), d = ctx.getImageData(x0, y0, w, h).data; let lo = w, hi = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 90 && d[i + 2] > 90 && d[i + 1] < d[i] * 0.55) { const x = (i / 4) % w; if (x < lo) lo = x; if (x > hi) hi = x; } return [(lo - w / 2) / (s * D), (hi - w / 2) / (s * D)]; };
      return { rest: await wide(null), up: await wide('cheer') }; });
    assert.ok(r.up[0] < r.rest[0] - 2 && r.up[1] > r.rest[1] + 2, mode + ': no hands beside the head ' + JSON.stringify(r)); assert.deepEqual(errors, []); await context.close(); pass(mode + ': a cheer shows a hand on each side of the head'); }
} finally { await browser.close(); await server.close(); }
console.log(passed + ' passed');
