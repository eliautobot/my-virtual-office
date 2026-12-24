// Organization visuals in the real page, all four looks (Classic 2D, 3D Retro, 3D High - Voxel, 3D High - Smooth): each
// visual is really painted where it belongs, a mouse or a finger on it opens its job or branch, a page opened later shows
// the same things, and an office without the organization layer shows and does nothing.
// Headless Chrome on a loopback fixture office (test_org_visuals_lib.mjs), one page at a time. Skips without a browser.
// ORG_VISUALS_SHOTS=<folder> also saves pictures; ORG_VISUALS_MODES=2d,3d runs some looks only.
// Run: PLAYWRIGHT_CORE_PATH=... node tests/test_org_visuals_browser.mjs
import assert from 'node:assert/strict';
import { MODES, findChrome, grab, hue, launch, loadPlaywright, look, makeOffice, openPage, shot, skip, sleep, startOffice, tell } from './test_org_visuals_lib.mjs';

const NAME = 'test_org_visuals_browser', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
const only = (process.env.ORG_VISUALS_MODES || '').split(',').filter(Boolean), modes = MODES.filter(m => !only.length || only.includes(m.id));
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };
const E = (type, o) => ({ type, ...o });

function changed(a, b) { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++; return n / (a.length / 4); }
// How much redder than green the picture is on average (the glow is a soft tint on the floor).
const pink = a => { let s = 0; for (let i = 0; i < a.length; i += 4) s += a[i] - a[i + 1]; return s / (a.length / 4); };
const around = (p, r) => ({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 });
const offset = page => page.evaluate(() => { const r = canvas.getBoundingClientRect(); return { x: r.left, y: r.top }; });
const spot = (page, key, which) => page.evaluate(([k, w]) => VOTeamwork.feature._canvasOf(k, w), [key, which]);
// The box a desk's thing will be painted in (canvas CSS px), known before anything stands there.
const boxOf = (page, key, which) => page.evaluate(([k, w]) => {
  const S = window.VOStack && window.VOStack.on() ? window.VOStack : null, a = VOLifeHost.agent(k), side = S ? (() => { const l = VOLifeHost.deskPlaces(k, -1).mark, r = VOLifeHost.deskPlaces(k, 1).mark, s = Math.sin(S.state.yawTo), c = Math.cos(S.state.yawTo); return l.x * s + l.y * c > r.x * s + r.y * c + 1 ? -1 : 1; })() : 1;
  const p = VOLifeHost.deskPlaces(a.statusKey, side)[w], q = S ? S.project(p.x, p.y, p.z + (w === 'mark' ? 8 : 2)) : VOLifeHost.worldToCanvas(p.x, p.y - p.z - (w === 'mark' ? 8 : 2)), r = 9 * VOLifeHost.scale();
  return { x: q.x - r, y: q.y - r, w: r * 2, h: r * 2 };
}, [key, which]);
const place = (page, kind) => page.evaluate(k => VOTeamwork.feature._find(k), kind);
const J = n => ({ job: 'job_' + n, number: n });

const browser = await launch(playwright);
try {
  for (const mode of modes) {
    const config = makeOffice({ n: 12 }), server = await startOffice(config);
    try {
      // --- every visual, painted ---
      const { context, page, errors, state } = await openPage(browser, server, { mode: mode.id, reduced: true });
      await look(page, 330, 300, 1.7); await sleep(500);
      // where each thing will be: its place is known before anything stands there
      const seen = {};
      const steps = [
        ['job folder', 'a0', 'work', E('work.request', { to: 'a0', branch: 'BIZ', ...J(1) }), a => hue(a, 90, 160)],
        ['review clipboard', 'a1', 'work', E('work.review', { agent: 'a4', to: 'a1', branch: 'ENG', ...J(2) }), null],
        ['done tray', 'a2', 'work', E('work.done', { agent: 'a2', branch: 'BIZ', ...J(3) }), a => hue(a, 90, 160)],
        ['blocked cone', 'a3', 'mark', E('work.blocked', { agent: 'a3', branch: 'ENG', ...J(4) }), a => hue(a, 8, 30)],
        ['waiting hourglass', 'a5', 'mark', E('work.wait', { agent: 'a5', on: 'a8', onKind: 'agent', branch: 'ENG', ...J(5) }), a => hue(a, 32, 50)],
        ['question sign', 'a6', 'mark', E('work.question', { agent: 'a6', branch: 'OPS', ...J(6) }), a => hue(a, 32, 52)]];
      for (const [name, key, which, ev, colour] of steps) {
        // the same spot before: the event is told, looked up, taken back, painted, told again
        const box = await boxOf(page, key, which);
        const before = await grab(page, box);
        await tell(server, page, ev); await sleep(mode.id === '2d' ? 200 : 500);
        const after = await grab(page, box), diff = changed(before, after);
        assert.ok(diff > 0.18, `${mode.name}: ${name} painted (${(diff * 100).toFixed(0)}% of its box changed)`);
        if (colour) assert.ok(colour(after) > colour(before) + 0.05, `${mode.name}: ${name} in its colour (${colour(before).toFixed(2)} -> ${colour(after).toFixed(2)})`);
        const p = await spot(page, key, which);
        assert.ok(p && Math.abs(p.x - box.x - box.w / 2) < box.w / 2 && Math.abs(p.y - box.y - box.h / 2) < box.h / 2, `${name}: found where it is painted`);
        seen[key] = p;
      }
      // the string of beads, the ring, the plate, the glow, the board
      const bead = await place(page, 'links'); assert.ok(hue(await grab(page, around(bead, 7)), 32, 56) > 0.08, mode.name + ': beads of the wait');
      await look(page, 540, 330, 1.7); await sleep(400);
      const floor0 = await grab(page, { x: 100, y: 100, w: 700, h: 500 });
      await tell(server, page, E('huddle.start', { agents: ['a7', 'a10', 'a11'], branch: 'OPS', ...J(7) })); await sleep(500);
      const ring = await place(page, 'rings'); assert.ok(ring, 'a huddle ring');
      const sign = hue(await grab(page, around(ring, 10)), 195, 230); assert.ok(sign > 0.1, `${mode.name}: the huddle sign in the branch colour (${sign.toFixed(2)})`);
      await tell(server, page, E('branch.health', { branch: 'OPS', level: 'needs', open: 12, waiting: 3, blocked: 1, done: 2 }), E('branch.health', { branch: 'ENG', level: 'busy', open: 4, waiting: 1, blocked: 0, done: 7 })); await sleep(2600);
      const floor1 = await grab(page, { x: 100, y: 100, w: 700, h: 500 }); assert.ok(pink(floor1) > pink(floor0) + 3, `${mode.name}: the area glows (${pink(floor0).toFixed(1)} -> ${pink(floor1).toFixed(1)})`);
      const plate = await place(page, 'plates'); assert.ok(plate, 'a plate by the sign');
      const st = await state();
      assert.deepEqual(st.plates.map(p => p.branch + p.level).sort(), ['ENGbusy', 'OPSneeds']); assert.equal(st.rings.length, 1); assert.equal(st.links.length, 1);
      if (mode.id !== '2d') assert.equal(await page.evaluate(() => VOStack.hiStats().model), { '3d': null, '3dhi': 'voxel', '3dhi-smooth': 'smooth' }[mode.id]);
      await shot(page, 'all-' + mode.id);
      assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0);
      pass(mode.name + ': folder, clipboard, tray, cone, hourglass, question, beads, huddle, plate and glow are painted');

      // --- 3D: every turn, and the straight view ---
      if (mode.id !== '2d') {
        for (let i = 0; i < 8; i++) {
          await page.evaluate(() => VOStack.rotate(1)); await page.waitForFunction(() => !VOStack.state.moving && Math.abs(VOStack.cam().yaw - VOStack.state.yawTo) < 0.01); await sleep(150);
          const m = await page.evaluate(() => { const S = VOStack, a = VOTeamwork.scene().desks.find(d => d.key === 'a3').mark, o = VOLifeHost.deskPlaces('a3', 1).mark, l = VOLifeHost.deskPlaces('a3', -1).mark; return { at: S.viewY(a.x, a.y), best: Math.max(S.viewY(o.x, o.y), S.viewY(l.x, l.y)) }; });
          assert.ok(m.at >= m.best - 1.01, 'the mark hangs on the side nearer to the viewer');
        }
        await page.evaluate(() => VOStack.togglePlan()); await page.waitForFunction(() => VOStack.isFlat()); await sleep(400);
        const cone = await spot(page, 'a3', 'mark'); if (cone.x > 20 && cone.y > 20) assert.ok(hue(await grab(page, around(cone, 9)), 8, 30) > 0.08, 'the cone in the straight view');
        await shot(page, 'plan-' + mode.id);
        assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0);
        pass(mode.name + ': eight turns and the straight view');
      }
      await context.close();

      // --- a page opened later, clicks ---
      server.office.open = { waits: [{ type: 'work.wait', agent: 'a0', on: 'a8', onKind: 'agent', branch: 'ENG', ...J(1) }], blocked: [{ type: 'work.blocked', agent: 'a1', branch: 'ENG', ...J(2) }], reviews: [{ type: 'work.review', agent: 'a2', to: 'a3', branch: 'ENG', ...J(3) }],
        health: { ENG: { type: 'branch.health', branch: 'ENG', level: 'stuck', open: 4, waiting: 1, blocked: 1, done: 7 } }, huddles: [{ type: 'huddle.start', agents: ['a9', 'a10', 'a11'], branch: 'OPS', ...J(4) }] };
      const later = await openPage(browser, server, { mode: mode.id, hour: 23 });
      const s = await later.state();
      assert.deepEqual(s.desks.map(d => [d.key, d.work && d.work.kind, d.mark && d.mark.kind]).sort(), [['a0', null, 'wait'], ['a1', null, 'cone'], ['a3', 'review', null]]);
      assert.deepEqual([s.links.length, s.rings.length, s.plates[0].level, s.areas[0].level], [1, 1, 'stuck', 'stuck']);
      await sleep(800);
      const o = await offset(later.page), opened = () => later.page.evaluate(() => window.__opened.splice(0));
      const board = await later.page.evaluate(() => { const f = officeConfig.furniture.find(x => x.type === 'branchBoard' && x.branchId === 'ENG'); return window.VOStack && window.VOStack.on() ? VOStack.project(f.x + 30, f.y + 46 + VOStack.nudgeOf(f), 30) : VOLifeHost.worldToCanvas(f.x + 30, f.y + 20); });
      for (const [p, want] of [[await later.page.evaluate(() => VOTeamwork.feature._canvasOf('a0', 'mark')), ['job', 'job_1']], [await later.page.evaluate(() => VOTeamwork.feature._canvasOf('a1', 'mark')), ['job', 'job_2']],
        [await later.page.evaluate(() => VOTeamwork.feature._canvasOf('a3', 'work')), ['job', 'job_3']], [await place(later.page, 'rings'), ['job', 'job_4']], [await place(later.page, 'plates'), ['branch', 'ENG']], [board, ['branch', 'ENG']]]) {
        await later.page.mouse.move(o.x + p.x, o.y + p.y); await sleep(120);
        assert.equal(await later.page.evaluate(() => canvas.style.cursor), 'pointer', 'the hand over ' + want);
        const words = (await later.state()).label; assert.ok(words.length > 5, mode.name + ': its words on hover over ' + want);
        if (want[0] === 'branch') {
          const shown = await later.page.evaluate(() => { const S = VOLifeSprites, C = window.VOChip, fit = C.fit; let out = ''; C.fit = (...a) => (out = fit.apply(C, a)); try { S.label(canvas.getContext('2d'), VOTeamwork.feature._debug().label, 200, 100, { kind: 'neutral', maxW: 460 }); } finally { C.fit = fit; } _markSceneDirty(); return out; });
          assert.equal(shown, words, 'the counts are not cut off');
        }
        await later.page.mouse.click(o.x + p.x, o.y + p.y); assert.deepEqual(await opened(), [want], mode.name);
      }
      await shot(later.page, 'night-' + mode.id);
      server.office.open = {};
      await tell(server, later.page, E('work.wait.end', { agent: 'a0', ...J(1) }), E('work.wait.end', { agent: 'a1', ...J(2) }), E('work.done', { agent: 'a2', ...J(3) }), E('huddle.end', J(4)));
      const e = await later.state(); assert.deepEqual([e.links.length, e.rings.length, e.desks.map(d => d.key + ':' + (d.work && d.work.kind))], [0, 0, ['a2:tray']]);
      assert.deepEqual(later.errors, []);
      await later.context.close();
      pass(mode.name + ': a page opened later shows the same, and each thing opens its job or branch');

      // --- a folder in the air ---
      server.setBusy(i => i === 0);
      const air = await openPage(browser, server, { mode: mode.id });
      await air.page.waitForFunction(() => VOLifeHost.agent('a0').state === 'working', null, { timeout: 15000 });
      await tell(server, air.page, E('work.request', { agent: 'a0', to: 'a8', branch: 'BIZ', ...J(1) }));
      await air.page.waitForFunction(() => paperAirplanes.some(p => p.job && p.progress > 0.3));
      const fly = await air.page.evaluate(() => { const p = paperAirplanes.find(q => q.job); return { solid: !!(p.spec && p.spec.mesh && p.spec.mesh.alive), tint: p.job.look.tint, seal: p.job.look.seal }; });
      assert.equal(fly.solid, mode.id !== '2d', 'a model in 3D, a drawing in 2D'); assert.equal(fly.tint, await air.page.evaluate(() => _branchTint('BIZ')));
      await shot(air.page, 'flight-' + mode.id);
      await air.page.waitForFunction(() => { const d = VOTeamwork.feature._debug().desks.find(x => x.key === 'a8'); return d && d.work && d.work.kind === 'folder'; }, null, { timeout: 15000 });
      await tell(server, air.page, E('work.accept', { agent: 'a8', to: 'a0', ...J(1) })); await sleep(250); await shot(air.page, 'stamp-' + mode.id);
      assert.deepEqual(air.errors, []); assert.equal(await air.page.evaluate(() => _loopErrorCount), 0);
      await air.context.close(); server.setBusy(() => false);
      pass(mode.name + ': a folder flies over in the branch colour, lands and is stamped');
    } finally { await server.close(); }
  }

  // --- changing the look while things stand ---
  if (modes.length === MODES.length) {
    const server = await startOffice(makeOffice({ n: 12 }));
    try {
      const { context, page, errors, state } = await openPage(browser, server, { mode: '2d', reduced: true });
      await tell(server, page, E('work.blocked', { agent: 'a1', branch: 'ENG', ...J(1) }), E('work.wait', { agent: 'a0', on: 'a8', onKind: 'agent', ...J(2) }), E('branch.health', { branch: 'ENG', level: 'stuck', open: 2 }));
      for (const pref of ['3d', '3dhi', '3dhi-smooth', '2d', '3dhi-smooth']) {
        await page.evaluate(p => VOGraphics.set(p), pref);
        await page.waitForFunction(p => VOGraphics.status().active === (p !== '2d') && (p === '2d' || p === '3d' || (VOStack.hiStats().on && !VOStack.hiStats().switching && VOStack.hiStats().model === (p === '3dhi' ? 'voxel' : 'smooth'))), pref, { timeout: 60000 });
        await sleep(700);
        const p = await spot(page, 'a1', 'mark'); assert.ok(hue(await grab(page, around(p, 7)), 8, 30) > 0.08, 'the cone in ' + pref); assert.equal((await state()).links.length, 1);
      }
      assert.deepEqual(errors, []); await context.close();
      pass('changing the look while things stand');
    } finally { await server.close(); }
  }

  // --- a phone: fingers ---
  {
    const server = await startOffice(makeOffice({ n: 12 }));
    try {
      const { context, page, errors } = await openPage(browser, server, { mode: '2d', width: 390, height: 844, dpr: 2, mobile: true });
      await tell(server, page, E('work.blocked', { agent: 'a7', branch: 'OPS', ...J(1) })); await look(page, 540, 300, 1.6); await sleep(400);
      const o = await offset(page), p = await spot(page, 'a7', 'mark');
      await page.touchscreen.tap(o.x + p.x + 9, o.y + p.y - 9); await sleep(200);
      assert.deepEqual(await page.evaluate(() => window.__opened), [['job', 'job_1']], 'a finger near the cone'); await shot(page, 'phone');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); assert.deepEqual(errors, []); await context.close();
      pass('phone: a finger near a mark opens its job');
    } finally { await server.close(); }
  }

  // --- an office with a passcode, on a page that is not signed in ---
  for (const mode of modes.filter(m => m.id === '2d' || m.id === '3dhi-smooth')) {
    const server = await startOffice(makeOffice({ n: 12 })), may = server.office.org;
    const shut = { ok: true, available: true, can_manage: false, sign_in: true, passcode: true };
    try {
      server.office.org = shut;
      server.office.open = { blocked: [{ type: 'work.blocked', agent: 'a1', branch: 'ENG', ...J(1) }], health: { ENG: { type: 'branch.health', branch: 'ENG', level: 'stuck', open: 4 } } };
      const { context, page, errors, state } = await openPage(browser, server, { mode: mode.id, reduced: true });
      await look(page, 330, 300, 1.7); await sleep(500);
      const box = await boxOf(page, 'a1', 'mark'), at = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      const closed = await grab(page, box), nothing = async why => {
        const s = await state(); assert.deepEqual([s.open, s.any, s.desks.length, s.links.length, s.rings.length, s.areas.length], [false, false, 0, 0, 0, 0], why);
        assert.equal(await page.evaluate(() => VOTeamwork.branch('ENG')), null, 'no numbers on the board'); assert.equal(await page.evaluate(() => paperAirplanes.some(p => p.job)), false);
      };
      await nothing('what stood before');
      await tell(server, page, E('work.request', { agent: 'a0', to: 'a2', branch: 'BIZ', ...J(2) }), E('work.wait', { agent: 'a3', on: 'a8', onKind: 'agent', branch: 'ENG', ...J(3) }), E('huddle.start', { agents: ['a7', 'a10'], branch: 'OPS', ...J(4) })); await sleep(700);
      await nothing('what happens meanwhile');
      let same = 1;                                          // (people move in their seats; a cone that hangs there is in every picture)
      for (let i = 0; i < 8 && same >= 0.05; i++) { same = Math.min(same, changed(closed, await grab(page, box))); await sleep(400); }
      assert.ok(same < 0.05, 'the desk looks as it did: ' + same.toFixed(2));
      const o = await offset(page); await page.mouse.click(o.x + at.x, o.y + at.y); assert.deepEqual(await page.evaluate(() => window.__opened), []);
      assert.ok(server.stats.orgReads >= 1 && server.stats.orgReads <= 2, 'the state is asked once, not all the time: ' + server.stats.orgReads); assert.deepEqual(server.stats.org, [], 'nothing else of the layer, no stream');
      // signed in elsewhere, back on the page
      server.office.org = may; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForFunction(() => VOTeamwork.feature._debug().open, null, { timeout: 10000 }); await sleep(700);
      const s = await state(); assert.deepEqual(s.desks.map(d => d.key).sort(), ['a1', 'a2', 'a3']); assert.deepEqual([s.links.length, s.rings.length], [1, 1]);
      assert.ok(changed(closed, await grab(page, box)) > 0.18, mode.name + ': the cone is painted once the page may see it');
      assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0); assert.deepEqual(server.stats.org, []); await context.close();
      // a page opened later that has to sign in
      server.office.org = shut; const again = await openPage(browser, server, { mode: mode.id }); await sleep(500);
      assert.equal((await again.state()).open, false); assert.equal((await again.state()).any, false); assert.deepEqual(again.errors, []); await again.context.close();
      pass(mode.name + ': a page that has to sign in shows and asks for nothing, and shows all of it once it may');
    } finally { await server.close(); }
  }

  // --- without the organization layer ---
  for (const [name, opts, org] of [['the script is not there', { teamwork: false }, true], ['no organization windows', { teamwork: true }, false]]) {
    const server = await startOffice(makeOffice({ n: 6 }), opts);
    try {
      const { context, page, errors } = await openPage(browser, server, { mode: '2d', org });
      if (!opts.teamwork) assert.equal(await page.evaluate(() => typeof window.VOTeamwork), 'undefined');
      await tell(server, page, E('work.blocked', { agent: 'a1', ...J(1) }), E('work.request', { agent: 'a0', to: 'a2', ...J(2) })); await sleep(500);
      const o = await offset(page), b = await page.evaluate(() => { const f = officeConfig.furniture.find(x => x.type === 'branchBoard'), p = VOLifeHost.worldToCanvas(f.x + 30, f.y + 20); return p; });
      await page.mouse.move(o.x + b.x, o.y + b.y); await sleep(100); assert.notEqual(await page.evaluate(() => canvas.style.cursor), 'pointer'); await page.mouse.click(o.x + b.x, o.y + b.y);
      assert.deepEqual(await page.evaluate(() => window.__opened), []); assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0);
      await context.close(); pass('without the layer (' + name + '): no error, nothing opens');
    } finally { await server.close(); }
  }
} finally { await browser.close(); }
console.log(passed + ' passed');
