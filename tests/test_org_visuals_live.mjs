// The organization visuals against the real office: server.py with its organization layer, its Office life stream and its
// passcode gate, made-up agents who do real jobs through the real service, and the real job window with its replay.
// The server is a process of its own with an empty home, an empty PATH, scratch data and a free port of this machine
// (tests/org_visuals_office.py): no provider, no agent program, no other office. The page reaches nothing but that port.
// Skips without a browser. Run: PLAYWRIGHT_CORE_PATH=... node tests/test_org_visuals_live.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { APP, MODES, findChrome, launch, loadPlaywright, look, makeOffice, shot, skip, sleep } from './test_org_visuals_lib.mjs';

const NAME = 'test_org_visuals_live', playwright = loadPlaywright(), here = path.dirname(fileURLToPath(import.meta.url));
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
if (!fs.existsSync(path.join(APP, 'office_org')) || !fs.existsSync(path.join(APP, 'org'))) skip(NAME, 'this tree has no organization layer');
const python = (process.env.PATH || '').split(':').map(d => path.join(d, 'python3')).find(f => fs.existsSync(f));
if (!python) skip(NAME, 'python3 was not found');
const PORT = Number(process.env.ORG_VISUALS_PORT || 19850) + 5, URL0 = 'http://127.0.0.1:' + PORT, PASS = 'four rooms and a garden';
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mvo-org-visuals-live-'));
for (const d of ['home', 'bin', 'data', 'openclaw', 'tmp']) fs.mkdirSync(path.join(scratch, d));
// (three people, as many as an office without a license shows: one asks from the other branch, one works, one checks)
const layout = makeOffice({ n: 12 });
layout.agents.length = 3; layout.agents[2].branch = 'OPS'; layout.furniture.forEach(f => { if (f.assignedTo && !layout.agents.some(a => a.id === f.assignedTo)) delete f.assignedTo; });
fs.writeFileSync(path.join(scratch, 'data', 'office-config.json'), JSON.stringify(layout));
const log = fs.openSync(path.join(scratch, 'server.log'), 'w');
const office = spawn(fs.realpathSync(python), [path.join(here, 'org_visuals_office.py'), String(PORT)], { stdio: ['pipe', log, log, 'pipe'],
  env: { HOME: path.join(scratch, 'home'), PATH: path.join(scratch, 'bin'), TMPDIR: path.join(scratch, 'tmp'), LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1', ...(process.env.PYTHONPATH ? { PYTHONPATH: process.env.PYTHONPATH } : {}),
    HERMES_HOME: path.join(scratch, 'home', '.hermes'), VO_STATUS_DIR: path.join(scratch, 'data'), VO_CONFIG: path.join(scratch, 'data', 'vo-config.json'), VO_OPENCLAW_PATH: path.join(scratch, 'openclaw'),
    VO_CODEX_INCLUDE_NATIVE_AGENTS: '0', VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS: '0' } });
const answers = readline.createInterface({ input: office.stdio[3] })[Symbol.asyncIterator]();
const answer = async () => { const a = await Promise.race([answers.next(), sleep(60000).then(() => null)]); if (!a || a.done) throw new Error('the office does not answer:\n' + fs.readFileSync(path.join(scratch, 'server.log'), 'utf8').slice(-3000)); return JSON.parse(a.value); };
const tell = async ask => { office.stdin.write(JSON.stringify(ask) + '\n'); const a = await answer(); assert.ok(a.ok, JSON.stringify([ask, a])); return a.result; };
const act = (by, what, ...args) => tell({ by, do: what, args });
const move = (by, job, to, options = {}) => act(by, 'move_job', job.id, to, options);

// The page as people open it; the two lines the integrator adds are put in when the tree does not have them yet.
async function open(browser, mode, { reduced = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await context.addInitScript(mode => { if (!localStorage.getItem('vo-display-prefs')) localStorage.setItem('vo-display-prefs', JSON.stringify({ graphics: mode, hiDof: false })); localStorage.setItem('vo-onboarding-done', '1'); }, mode);
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(URL0 + '/') && !/^(data|blob):/.test(url)) return route.abort();
    const p = new URL(url).pathname;
    if (p !== '/' && p !== '/index.html' && p !== '/stack/stack-loader.js') return route.continue();
    const res = await route.fetch(); let body = await res.text();
    if (p.endsWith('stack-loader.js')) { if (!body.includes('models-org.js')) body = body.replace("'stack/models/models-studio.js',", "'stack/models/models-studio.js', 'stack/models/models-org.js',"); }
    else if (!body.includes('office-life/teamwork.js')) body = body.replace(/(\n[ \t]*<script src="office-life\/moods\.js[^\n]*)/, '$1\n    <script src="office-life/teamwork.js"></script>');
    return route.fulfill({ response: res, body });
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e.stack || e.message).slice(0, 400)));
  await page.goto(URL0 + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.VOTeamwork && window.VOLife && VOLife._debug().live && window.agents && agents.length >= 3, null, { timeout: 60000 });
  if (mode !== '2d') await page.waitForFunction(() => window.VOStack && VOStack.on() && VOStack.bakePending() === 0, null, { timeout: 90000 });
  // a new browser is shown what is new in this version: read, closed
  await page.click('.vo-notes-window button:has-text("Got it")', { timeout: 8000 }).catch(e => { if (e.name !== 'TimeoutError') throw e; });
  await page.waitForFunction(() => !document.querySelector('.vo-notes-window') || !document.querySelector('.vo-notes-window').getClientRects().length);
  return { context, page, errors, state: () => page.evaluate(() => VOTeamwork.feature._debug()) };
}
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 20000 });
const stands = (page, key, slot, kind) => until(page, ([k, s, w]) => { const d = VOTeamwork.feature._debug().desks.find(x => x.key === k); return !!(d && d[s] && d[s].kind === w && !d[s].replay); }, [key, slot, kind]);

const browser = await launch(playwright);
try {
  await answer();
  const { context, page, errors, state } = await open(browser, '2d');
  { const s = await state(); assert.deepEqual([s.desks, s.links, s.rings, s.areas], [[], [], [], []], 'a new company: nothing stands'); assert.ok(s.plates.every(p => p.level === 'calm'), 'its branches are calm'); }

  // --- one job, from the request to its end ---
  const job = await act('a2', 'request_job', { title: 'Count the chairs', to_agent: 'a1' });
  await stands(page, 'a1', 'work', 'folder'); assert.equal((await state()).desks.find(d => d.key === 'a1').work.state, 'fresh');
  await move('a1', job, 'accepted'); await until(page, () => VOTeamwork.feature._debug().desks.some(d => d.key === 'a1' && d.work && d.work.state === 'ok'));
  await move('a1', job, 'working'); await move('a1', job, 'waiting', { waiting: { kind: 'agent', on: 'a0', note: 'Which room?' } });
  await stands(page, 'a1', 'mark', 'wait'); assert.deepEqual((await state()).links.map(l => [l.from, l.to]), [['a1', 'a0']]);
  await until(page, () => (VOTeamwork.branch('ENG') || {}).waiting === 1);
  const second = await act('a2', 'request_job', { title: 'Paint the door', to_agent: 'a0' }); await move('a0', second, 'accepted'); await move('a0', second, 'working'); await move('a0', second, 'blocked', { reason: 'No paint.' });
  await stands(page, 'a0', 'mark', 'cone'); await until(page, () => (VOTeamwork.branch('ENG') || {}).level === 'stuck');
  pass('real jobs: request, accept, wait, blocked and the health of the branch');

  // --- a page opened later ---
  for (const mode of MODES.slice(1)) {
    const later = await open(browser, mode.id, { reduced: true }); await stands(later.page, 'a1', 'mark', 'wait'); await stands(later.page, 'a0', 'mark', 'cone');
    const s = await later.state(); assert.equal(s.links.length, 1); assert.deepEqual(s.plates.map(p => p.branch + p.level).sort(), ['ENGstuck', 'OPScalm']); await sleep(500); await shot(later.page, 'live-' + mode.id);
    assert.deepEqual(later.errors, []); await later.context.close();
  }
  pass('a page opened later shows the same from the snapshot, in the three 3D looks');

  // --- a click opens the real job window ---
  await look(page, 200, 300, 1.5); await sleep(300);
  const p = await page.evaluate(() => { const q = VOTeamwork.feature._canvasOf('a0', 'mark'), r = canvas.getBoundingClientRect(); return { x: r.left + q.x, y: r.top + q.y }; });
  await page.mouse.click(p.x, p.y); await page.waitForSelector('.vo-org-job:visible .vo-org-title:has-text("Paint the door")', { timeout: 15000 });
  pass('a click on the cone opens that job in the Company window');

  // --- finished, then watched again in the office ---
  await move('a1', job, 'working'); await move('a1', job, 'review', { result: 'Forty-one chairs.' });
  await until(page, () => VOTeamwork.feature._debug().desks.some(d => d.work && d.work.kind === 'review'));
  const reviewer = (await act('person', 'job', job.id)).reviewer; assert.equal(reviewer, 'a0', 'the other one of the branch checks it'); await stands(page, reviewer, 'work', 'review');
  await move(reviewer, job, 'done'); await stands(page, 'a1', 'work', 'tray');
  await stands(page, 'a2', 'work', 'folder');     // (the result flies back to whoever asked, lies there for a moment and is put away)
  await until(page, () => !VOTeamwork.feature._debug().desks.some(d => d.key === 'a2'));      // (from here on nothing moves by itself)
  await page.evaluate(id => VOOrg.openJob(id), job.id); await page.waitForSelector('.vo-org-job:visible .vo-org-title:has-text("Count the chairs")');
  await page.click('.vo-org-job:visible [role=tab]:has-text("What happened")');
  const strip = s => JSON.stringify([s.desks.map(d => [d.key, d.work && d.work.kind, d.mark && d.mark.kind]), s.links, s.health]), before = strip(await state());
  await page.click('.vo-org-watch:visible'); await until(page, () => VOTeamwork.feature._debug().replay);
  const seen = new Set(), t0 = Date.now(); let once = false;
  while (Date.now() - t0 < 60000) {
    const s = await state(); if (!s.replay) break;
    s.desks.forEach(d => { for (const o of [d.work, d.mark]) if (o && o.replay) seen.add(o.kind + (o.state ? ':' + o.state : '')); });
    if (!once && s.desks.some(d => d.mark && d.mark.replay)) { once = true; await shot(page, 'live-replay'); }
    await sleep(60);
  }
  assert.equal((await state()).replay, null, 'played to its end it goes by itself');
  for (const k of ['folder:fresh', 'folder:ok', 'wait', 'review', 'tray']) assert.ok(seen.has(k), 'the replay showed ' + k + ': ' + [...seen]);
  assert.equal(strip(await state()), before, 'and the office is as it was');
  await page.click('.vo-org-player:visible .vo-btn--primary'); await until(page, () => VOTeamwork.feature._debug().replay);
  await page.evaluate(() => VOOrg.close()); await until(page, () => !VOTeamwork.feature._debug().replay);
  pass('the job window plays the job again in the office; it ends by itself, and at once when the window is closed');

  // --- a passcode: a page that is not signed in sees the office, not the company ---
  await tell({ passcode: PASS });
  const shut = await open(browser, '2d'); await sleep(1500);
  const gate = await shut.page.evaluate(() => fetch('/api/org/state').then(r => r.json())); assert.equal(gate.sign_in, true);
  await move('a0', second, 'working'); await move('a0', second, 'blocked', { reason: 'Still none.' }); await sleep(1500);
  let s = await shut.state(); assert.deepEqual([s.open, s.any, s.desks.length, s.replay], [false, false, 0, null]);
  const code = await shut.page.evaluate(passcode => fetch('/api/access/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode }) }).then(r => r.status), PASS); assert.equal(code, 200);
  await shut.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await stands(shut.page, 'a0', 'mark', 'cone');
  assert.deepEqual(shut.errors, []); await shut.context.close();
  pass('with a passcode: nothing until the page is signed in, then everything');
  assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0); await context.close();
} finally {
  await browser.close(); office.stdin.end();
  await Promise.race([new Promise(r => office.once('exit', r)), sleep(5000).then(() => office.kill('SIGKILL'))]);
  if (process.exitCode || passed < 5) console.log(fs.readFileSync(path.join(scratch, 'server.log'), 'utf8').slice(-1500));
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(passed + ' passed');
