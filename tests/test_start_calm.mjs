// The page opens calmly: whatever it shows first is what stays (game.js _bootWait, the curtain in index.html). Every painted
// state is written down frame by frame, so a look, a dashboard or a language that was there for one moment only is seen here.
// Skips the browser part without a browser. Run: PLAYWRIGHT_CORE_PATH=... node tests/test_start_calm.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP, findChrome, launch, loadPlaywright, makeOffice, startOffice } from './test_org_visuals_lib.mjs';

let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };
const html = fs.readFileSync(APP + '/index.html', 'utf8');

{ const body = html.slice(html.indexOf('<body>') + 6).replace(/<!--[\s\S]*?-->/g, ''), first = body.search(/<(?!link\b)[a-z]/i);
  assert.ok(!/<link rel="stylesheet"/.test(body.slice(first)), 'every style sheet stands before the first thing that can be painted');
  const list = /var FILES = \[([\s\S]*?)\];/.exec(fs.readFileSync(APP + '/stack/stack-loader.js', 'utf8'))[1].match(/stack\/[\w\/.-]+\.js/g).concat('stack/stack-forms.js');
  for (const f of list) assert.ok(html.includes('data-part="stack" href="' + f + '?v='), f + ' is named in index.html, so that the browser keeps it');
  assert.equal((html.match(/data-part="stack"/g) || []).length, list.length);
  const css = fs.readFileSync(APP + '/ui-modern.css', 'utf8'), surround = /var OFFICE_SURROUND = '(#\w+)'/.exec(fs.readFileSync(APP + '/game.js', 'utf8'))[1];
  assert.ok(css.slice(css.indexOf('.vo-curtain {')).split('}')[0].includes('background: ' + surround), 'the curtain has the colour the canvas starts with');
  pass('the page itself: styles first, the 3D files with their cache tokens, a curtain nobody sees lift off'); }

const playwright = loadPlaywright();
if (!playwright || !findChrome()) { console.log(passed + ' passed (no browser: the start was not watched)'); process.exit(0); }

const watch = () => {
  window.__seen = []; window.__moved = []; let last = '';
  new PerformanceObserver(l => l.getEntries().forEach(e => (e.sources || []).forEach(s => { if (s.node && s.node.id === 'sidebar') window.__moved.push(s.node.id); }))).observe({ type: 'layout-shift', buffered: true });
  const frame = () => {
    const canvas = document.getElementById('officeCanvas'), bar = document.getElementById('sidebar'), curtain = document.getElementById('vo-curtain'), label = document.querySelector('#btn-projects .vo-btn-label');
    if (canvas && bar && label && getComputedStyle(document.body).visibility === 'visible') {
      const up = !curtain || +getComputedStyle(curtain).opacity < 1, S = window.VOStack;
      const s = { look: up ? (S && S.on && S.on() ? '3D ' + (S.hiStats().model || 'retro') : '2D') : 'curtain', bar: Math.round(bar.getBoundingClientRect().width), word: label.textContent, people: up ? agents.length : 0, waiting: up && S && S.on && S.on() ? S.bakePending() : 0 };
      if (JSON.stringify(s) !== last) { last = JSON.stringify(s); window.__seen.push(s); }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
const server = await startOffice(makeOffice({ n: 8 })), browser = await launch(playwright);
async function start({ look = '3dhi-smooth', store = {}, route, size = { width: 1300, height: 800 }, phone = false, then } = {}) {
  const context = await browser.newContext({ viewport: size, isMobile: phone, hasTouch: phone });
  await context.addInitScript(s => { for (const k in s) if (localStorage.getItem(k) === null) localStorage.setItem(k, s[k]); }, { 'vo-onboarding-done': '1', 'vo-display-prefs': JSON.stringify({ graphics: look }), ...store });
  await context.addInitScript(watch);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  if (route) await route(page);
  await page.goto(server.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window._boot && _boot.lifted && !document.getElementById('vo-curtain'), null, { timeout: 90000 });
  const seen = await page.evaluate(() => ({ seen: window.__seen, moved: window.__moved })), more = then ? await then(page) : null;
  assert.deepEqual(errors, []);
  await context.close();
  return { ...seen, more, looks: [...new Set(seen.seen.map(s => s.look))], bars: [...new Set(seen.seen.map(s => s.bar))], words: [...new Set(seen.seen.map(s => s.word))] };
}
try {
  for (const [look, name] of [['3dhi-smooth', '3D smooth'], ['3dhi', '3D voxel'], ['3d', '3D retro'], ['2d', '2D']]) {
    const r = await start({ look, store: { 'vo-dashboard-hidden': '1' }, then: page => page.evaluate(() => ({ body: document.body.classList.contains('vo-dash-hidden'), label: document.getElementById('sidebar-edge').getAttribute('aria-label'), expanded: document.getElementById('sidebar-edge').getAttribute('aria-expanded') })) });
    assert.deepEqual(r.looks, ['curtain', name], 'nothing but the curtain and the chosen look: ' + r.looks);
    assert.deepEqual(r.bars, [0], 'a folded dashboard is never seen open: ' + r.bars); assert.deepEqual(r.moved, []);
    assert.deepEqual(r.more, { body: true, label: 'Show dashboard', expanded: 'false' });
    assert.ok(r.seen.filter(s => s.look === name).every(s => s.people === 8 && s.waiting === 0), 'everybody and every piece is there when it opens');
    pass(name + ': opens once, complete, with the dashboard folded as it was left');
  }
  { const r = await start({ store: { 'vo-dashboard-hidden': '0' }, then: async page => { await page.click('.vo-hide-dash'); await page.waitForFunction(() => document.getElementById('sidebar').getBoundingClientRect().width === 0); const off = await page.evaluate(() => localStorage.getItem('vo-dashboard-hidden')); await page.click('#sidebar-edge'); await page.waitForFunction(() => document.getElementById('sidebar').getBoundingClientRect().width > 250); return [off, await page.evaluate(() => localStorage.getItem('vo-dashboard-hidden'))]; } });
    assert.equal(r.bars.length, 1); assert.ok(r.bars[0] > 250); assert.deepEqual(r.more, ['1', '0']);
    const p = await start({ store: { 'vo-dashboard-hidden': '1' }, size: { width: 390, height: 800 }, phone: true }); assert.deepEqual(p.bars, [390], 'a phone has its sheet, folded on the desktop or not');
    pass('an open dashboard stays open, folding and opening it still work and are remembered, a phone keeps its sheet'); }
  { const wait = ms => new Promise(r => setTimeout(r, ms));
    const slow = await start({ route: p => p.route('**/stack/stack-chars.js*', async r => { await wait(11500); await r.continue(); }) }); assert.deepEqual(slow.looks, ['curtain', '3D smooth'], '3D files that take longer than 10 seconds: ' + slow.looks);
    const gone = await start({ route: p => p.route('**/stack/stack-chars.js*', r => r.abort()), then: async page => { await wait(800); return page.evaluate(() => [VOGraphics.resolved(), !!VOStack.on()]); } }); assert.deepEqual(gone.looks, ['curtain', '2D']); assert.deepEqual(gone.more, ['2d', false], 'and it stays 2D for this visit');
    pass('slow 3D files are waited for; missing ones give 2D at once and for the whole visit; never one after the other'); }
  { const empty = await start({ route: p => p.route('**/api/agents', r => r.fulfill({ json: { agents: [] } })) }); assert.deepEqual(empty.looks, ['curtain', '3D smooth']);
    const mute = await start({ route: p => p.route('**/api/agents', () => {}) }); assert.deepEqual(mute.looks, ['curtain', '3D smooth']);
    pass('an office without agents opens, and one whose agent list never comes'); }
  { const es = JSON.parse(fs.readFileSync(APP + '/locales/es.json', 'utf8')).Projects, r = await start({ store: { 'vo-ui-language': 'es' } }); assert.deepEqual(r.words, [es], 'only Spanish was ever seen: ' + r.words);
    const lost = await start({ store: { 'vo-ui-language': 'es' }, route: p => p.route('**/locales/es.json*', r => r.abort()) }); assert.deepEqual(lost.words, ['Projects'], 'words that do not come do not keep the page hidden');
    pass('a page in another language never starts in English'); }
  { const r = await start({ then: page => page.evaluate(async () => {
      const wait = async f => { const end = performance.now() + 20000; while (!f() && performance.now() < end) { _markSceneDirty(); await new Promise(requestAnimationFrame); } return f(); }, S = VOStack, atlas = S.state.renderer.atlas;
      const drawn = () => { const now = performance.now(); return S.collect(now, S.lightEnv(now)).map(i => i.mesh).filter(m => m && m.alive); }, light = drawn().filter(m => m.light).length, all = drawn().length;
      VOGraphics.set('3d'); const first = drawn().length; const shaded = await wait(() => !S.hiStats().model && S.bakePending() === 0 && drawn().every(m => !m.light)); void atlas;
      VOGraphics.set('3dhi-smooth'); const back = await wait(() => S.hiStats().model === 'smooth'); return { light, all, first, shaded, back }; }) });
    assert.ok(r.more.light === r.more.all && r.more.all > 40, 'High makes its pieces without the shading only Retro reads: ' + JSON.stringify(r.more)); assert.ok(r.more.first >= r.more.all * 0.95 && r.more.shaded && r.more.back, 'nothing is missing while Retro gets it: ' + JSON.stringify(r.more));
    pass('switching from a High look to Retro: every piece stays and gets its shading'); }
} finally { await browser.close(); await server.close(); }
console.log(passed + ' passed');
