// Organization visuals, frame time: a very large office (3200 x 2000, 60 agents) in 2D and 3D, idle and with 40 job events
// a minute. Three pages are open side by side and drawn by turns in short bursts, so a busy computer hits all alike:
//   before        the office without the visuals
//   after         the same office with them, nothing standing
//   with boards   the same office with four Branch Boards; it also gets the events
// What counts is the difference between bursts that ran next to each other (its median over all rounds). Idle must not get
// slower, the still layer may not be drawn again, and the busy office must stay well inside a frame.
//   node tests/perf/org-visuals.mjs                        this tree without its two visuals files against with them
//   ORG_VISUALS_BASE=<other app folder> node ...                another tree (the one before) against this one
//   ORG_VISUALS_PERF_ROUNDS=80  ORG_VISUALS_MODES=2d,3d,3dhi,3dhi-smooth  ORG_VISUALS_GPU=1 (the real graphics card)
// The times are the page's own work for a frame (simulation and drawing); in 3D the graphics card's time is not in them.
// The checks are made for the default looks. 3D High - Smooth keeps the graphics card so busy that three pages differ by several
// ms, and one page by about one, from run to run: read its numbers over some runs, a single red idle line there says little.
// With the events one page is open, everybody is at work (folders fly, nobody walks) and the visuals are switched on and
// off between bursts, so what differs is the visuals: not people walking (which costs the same with and without them),
// and not three pages waiting for one graphics card.
import assert from 'node:assert/strict';
import { MODES, findChrome, launch, loadPlaywright, makeOffice, openPage, skip, sleep, startOffice, tell } from '../test_org_visuals_lib.mjs';

const NAME = 'test_org_visuals_perf', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
const ROUNDS = Number(process.env.ORG_VISUALS_PERF_ROUNDS || 40), BURST = 12, BASE = process.env.ORG_VISUALS_BASE || '';
const only = (process.env.ORG_VISUALS_MODES || '2d,3d').split(','), modes = MODES.filter(m => only.includes(m.id));
const at = (a, q) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))], median = a => at(a, 0.5);
const f = x => x.toFixed(2), signed = x => (x < 0 ? '' : '+') + f(x);

// `n` frames drawn one after the other: ms of JavaScript each, and of the whole burst for a frame (the clock of a page
// ticks in tenths of a ms: too coarse for one frame).
const burst = (page, n) => page.evaluate(n => {
  const should = window._shouldDrawFrame, ms = [], t0 = performance.now();
  window._shouldDrawFrame = () => true;
  try { for (let i = 0; i < n; i++) { const t = performance.now(); _renderFrame(t); ms.push(performance.now() - t); } } finally { window._shouldDrawFrame = should; }
  return { ms, mean: (performance.now() - t0) / n };
}, n);
// The frames the office draws by itself, and still layers drawn, in `ms`.
const own = (page, ms) => page.evaluate(async ms => { const d = __voStats.draws, b = __voStats.staticBuilds, t = performance.now(); await new Promise(r => setTimeout(r, ms)); return { fps: (__voStats.draws - d) / (performance.now() - t) * 1000, builds: __voStats.staticBuilds - b }; }, ms);

// 40 events a minute, all kinds, and by the end about what a busy company has standing.
function script() {
  let n = 0;
  const a = i => 'a' + (i % 60), kinds = [
    i => ({ type: 'work.request', agent: a(i), to: a(i + 7), job: 'j' + i, branch: ['ENG', 'OPS', 'BIZ', 'HQ'][i % 4] }), i => ({ type: 'work.accept', agent: a(i + 6), to: a(i - 1), job: 'j' + (i - 1), branch: 'ENG' }),
    i => ({ type: 'work.wait', agent: a(i * 7), on: a(i * 7 + 31), onKind: 'agent', job: 'w' + i, branch: 'OPS' }), i => ({ type: 'branch.health', branch: ['ENG', 'OPS', 'BIZ', 'HQ'][i % 4], level: ['busy', 'stuck', 'needs', 'busy'][(i >> 2) % 4], open: i % 90, waiting: i % 9, blocked: i % 3, needs: 1, done: i }),
    i => ({ type: 'work.review', agent: a(i * 3), to: a(i * 3 + 5), job: 'r' + i, branch: 'BIZ' }), i => ({ type: 'work.done', agent: a(i * 3 - 3), to: a(i), job: 'r' + (i - 1), branch: 'BIZ' }),
    i => ({ type: 'work.blocked', agent: a(i * 11), job: 'b' + i, branch: 'HQ' }), i => ({ type: 'huddle.start', agents: [a(i), a(i + 13), a(i + 29)], job: 'h' + i, branch: 'ENG' })];
  return () => { const i = n++; return kinds[i % kinds.length](i); };
}

// Bursts by turns, in an order that moves on every round: each page's burst medians, and all its frames.
async function compare(pages, rounds) {
  const got = pages.map(() => ({ rounds: [], all: [] }));
  for (const p of pages) await burst(p, 30);                                 // (warm)
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < pages.length; k++) { const i = (k + r) % pages.length, b = await burst(pages[i], BURST); got[i].rounds.push(b.mean); got[i].all.push(...b.ms); }
    await sleep(60);
  }
  return got.map(g => ({ p50: median(g.all), p95: at(g.all, 0.95), diff: median(g.rounds.map((v, i) => v - got[0].rounds[i])) }));
}

// The same page with its visuals and without them, burst by burst: the median difference, and all frames with them. What the
// switch itself costs is not counted: one frame before each burst, and in 3D the card has finished it (the glow of a very
// large floor is uploaded again when it comes back; in the office that happens only when a branch's level changes).
const WAIT = process.env.ORG_VISUALS_PERF_NOWAIT !== '1';
const toggled = (page, rounds, n) => page.evaluate(async ([rounds, n, wait]) => {
  const R = window.VOStack && VOStack.on() && VOStack.state.renderer, gl = wait && R && R.gl, px = new Uint8Array(4);
  const L = VOLife, isOn = L.isOn, should = window._shouldDrawFrame, diff = [], all = [], base = [];
  const run = off => {
    VOTeamwork.scene(); if (off) L.isOn = name => name !== 'teamwork' && isOn.call(L, name);
    try { _renderFrame(performance.now()); if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const t0 = performance.now(); for (let i = 0; i < n; i++) { const t = performance.now(); _renderFrame(t); if (!off) all.push(performance.now() - t); } return (performance.now() - t0) / n; } finally { L.isOn = isOn; }
  };
  window._shouldDrawFrame = () => true;
  try { for (let r = 0; r < rounds; r++) { let a, b; if (r & 1) { a = run(false); b = run(true); } else { b = run(true); a = run(false); } diff.push(a - b); base.push(b); await new Promise(q => setTimeout(q, 150)); } } finally { window._shouldDrawFrame = should; }
  const at = (a, q) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * q)];
  return { diff: at(diff, 0.5), off: at(base, 0.5), p50: at(all, 0.5), p95: at(all, 0.95) };
}, [rounds, n, WAIT]);

const browser = await launch(playwright, { gpu: process.env.ORG_VISUALS_GPU === '1' });
let bad = 0;
try {
  for (const mode of modes) {
    const plain = { teamwork: false, ...(BASE ? { app: BASE } : {}) }, servers = [], open = [];
    try {
      for (const [boards, opts] of [[false, plain], [false, {}], [true, {}]]) {
        const server = await startOffice(makeOffice({ n: 60, big: true, boards }), opts); servers.push(server); server.setBusy(i => i % 3 === 0);
        open.push(await openPage(browser, server, { mode: mode.id, width: 1600, height: 900 }));
      }
      await sleep(15000);                                                      // (3D builds its models for a while)
      const pages = open.map(o => o.page), card = mode.id === '2d' ? '' : await pages[0].evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'), e = g && g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : ''; });
      const quiet = []; for (const p of pages) quiet.push(await own(p, 3000));
      const idle = await compare(pages, ROUNDS);
      for (const o of open.slice(0, 2)) { assert.deepEqual(o.errors, []); assert.equal(await o.page.evaluate(() => _loopErrorCount), 0); await o.context.close(); }
      const alone = await toggled(pages[2], ROUNDS * 2, BURST);
      servers[2].setBusy(() => true); await pages[2].waitForFunction(() => agents.every(a => a.state === 'working'), null, { timeout: 30000 }); await sleep(4000);
      const next = script(); for (let i = 0; i < 32; i++) await tell(servers[2], pages[2], next());        // what a company has standing after a while
      let telling = true;
      const pour = (async () => { while (telling) { await tell(servers[2], pages[2], next()); await sleep(1380); } })();       // 40 a minute
      await sleep(1500);
      const busy = await toggled(pages[2], ROUNDS * 2, BURST), work = await own(pages[2], 6000); telling = false; await pour;
      const st = await pages[2].evaluate(() => { const d = VOTeamwork.feature._debug(); return [d.desks.length, d.links.length, d.rings.length, d.areas.length]; });
      assert.deepEqual(open[2].errors, []); assert.equal(await pages[2].evaluate(() => _loopErrorCount), 0);
      console.log(`${mode.name}, 60 agents, ms per frame, p50 / p95 (difference between neighbouring bursts)${card ? ' on ' + card.slice(0, 60) : ''}`);
      console.log(`  idle: before ${f(idle[0].p50)} / ${f(idle[0].p95)}, after ${f(idle[1].p50)} / ${f(idle[1].p95)} (${signed(idle[1].diff)}), with four boards ${f(idle[2].p50)} / ${f(idle[2].p95)} (${signed(idle[2].diff)}); one page, the visuals switched on and off: ${f(alone.off)} (${signed(alone.diff)})`);
      console.log(`  everybody at work, 40 events a minute: without the visuals ${f(busy.off)}, with them ${f(busy.p50)} / ${f(busy.p95)} (${signed(busy.diff)}); standing: ${st[0]} desks, ${st[1]} strings, ${st[2]} rings, ${st[3]} areas`);
      console.log(`  frames drawn by itself a second: ${quiet.map(q => f(q.fps)).join(', ')}, busy ${f(work.fps)}; still layers drawn idle: ${quiet.map(q => q.builds).join(', ')}, in 6 busy seconds ${work.builds}`);
      const check = (name, ok) => { console.log((ok ? '[PASS] ' : '[FAIL] ') + mode.name + ': ' + name); if (!ok) bad++; };
      // The page with boards runs all of 'after' and more: only when both are slower is it the code and not the computer
      // (three 3D High - Smooth pages at once differ by some ms from run to run). The one page alone tells small costs.
      check('idle is not slower than before (5% and 0.1 ms)', Math.min(idle[1].diff, idle[2].diff) <= idle[0].p50 * 0.05 + 0.1);
      check('idle, the visuals themselves cost nothing (5% and 0.1 ms)', alone.diff <= alone.off * 0.05 + 0.1);
      check('idle draws no more frames by itself', quiet[1].fps <= quiet[0].fps * 1.1 + 2);
      check('nothing standing: the still layer is left alone', quiet[1].builds <= quiet[0].builds && quiet[2].builds <= quiet[0].builds);
      check('40 events a minute with all of it standing: under 5 ms more a frame', busy.diff < 5);
      check('the still layer is drawn at most every 2 s', work.builds <= 4);
    } finally { for (const o of open) await o.context.close(); for (const x of servers) await x.close(); }
  }
} finally { await browser.close(); }
if (bad) { console.log(bad + ' failed'); process.exit(1); }
console.log('passed');
