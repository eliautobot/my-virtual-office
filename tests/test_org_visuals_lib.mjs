// Shared helpers for the organization visuals tests: a loopback office with a real event stream, one headless Chrome.
//
// The page is the real app/ folder. The two lines the integrator adds (the teamwork.js script tag in index.html and
// models-org.js in stack-loader.js) are put in on the way when the tree does not have them yet, so the tests run the
// same before and after. Agents, branches and jobs are made up; every write is refused and counted.
// PLAYWRIGHT_CORE_PATH and CHROME_PATH name the browser; without one the browser tests skip.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(process.env.ORG_VISUALS_APP || path.resolve(here, '..', 'app'));
export const SHOTS = process.env.ORG_VISUALS_SHOTS || '';
const PORT = Number(process.env.ORG_VISUALS_PORT || 0);
const require = createRequire(import.meta.url);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

export const MODES = [
  { id: '2d', name: 'Classic 2D', pref: '2d' }, { id: '3d', name: '3D Retro', pref: '3d' },
  { id: '3dhi', name: '3D High - Voxel', pref: '3dhi' }, { id: '3dhi-smooth', name: '3D High - Smooth', pref: '3dhi-smooth' }];
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function skip(name, reason) { console.log(`SKIP ${name}: ${reason}`); process.exit(0); }
export function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) { try { return require(c); } catch { /* next */ } }
  return null;
}
export function findChrome() {
  const c = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  return c.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

const NAMES = ['Ada', 'Bo', 'Cy', 'Dee', 'Eve', 'Fin', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Max', 'Nia', 'Oz', 'Pia', 'Quin', 'Rex', 'Sol', 'Tia'];
export const BRANCHES = [
  { id: 'ENG', name: 'Engineering', emoji: '', color: '#e65100' }, { id: 'OPS', name: 'Operations', emoji: '', color: '#1565c0' },
  { id: 'BIZ', name: 'Business', emoji: '', color: '#2e7d32' }, { id: 'HQ', name: 'Office', emoji: '', color: '#8e24aa' }];

// An office with `n` agents: three rooms' worth of desks per 1400 px, one branch per block, signs and boards.
export function makeOffice({ n = 12, boards = true, turnedDesks = false, big = false } = {}) {
  const perBlock = 6, blocks = Math.ceil(n / perBlock), cols = big ? 5 : Math.min(3, blocks), rows = Math.ceil(blocks / cols);
  const W = big ? 3200 : 400 + cols * 340, H = big ? 2000 : 300 + rows * 330;
  const furniture = [], agents = [];
  for (let b = 0; b < blocks; b++) {
    const bx = 100 + (b % cols) * (big ? 600 : 340), by = 260 + Math.floor(b / cols) * (big ? 520 : 330), branch = BRANCHES[b % BRANCHES.length];
    if (b < BRANCHES.length) {
      furniture.push({ id: 'sign' + b, type: 'branchSign', x: bx + 100, y: 42, branchId: branch.id });
      if (boards) furniture.push({ id: 'board' + b, type: 'branchBoard', x: bx + 70, y: 96, branchId: branch.id, ...(b % 3 === 1 ? { variant: 'cork' } : b % 3 === 2 ? { variant: 'screen' } : {}) });
    }
    for (let k = 0; k < perBlock && agents.length < n; k++) {
      const i = agents.length, x = bx + (k % 3) * 100, y = by + Math.floor(k / 3) * 140;
      furniture.push({ id: 'd' + i, type: 'desk', x, y, assignedTo: 'a' + i, ...(turnedDesks && k % 3 ? { rotation: [0, 90, 270][k % 3] } : {}) });
      const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? ' ' + (1 + Math.floor(i / NAMES.length)) : '');
      agents.push({ id: 'a' + i, statusKey: 'a' + i, name, branch: branch.id, desk: { x, y } });
    }
  }
  furniture.push({ id: 'plant', type: 'tallPlant', x: W - 60, y: 120 });
  return { canvasWidth: W, canvasHeight: H, branches: BRANCHES.map(b => ({ ...b })), furniture, agents, pet: { enabled: false },
    floor: { color1: '#c8c4bc', color2: '#bdb8af' },
    walls: { height: 90, trimColor: '#ffffff', topWall: { color: '#55606a', accentColor: '#3b444c', trimColor: '#ffffff' }, sections: [{ x: 0, w: W, color: '#55606a', accentColor: '#3b444c' }], interior: [] } };
}

// The office server. `push(ev)` streams one Office life event, `open` is the snapshot the next page load reads.
// app: another tree's app/ folder (the performance test compares two).
export async function startOffice(config, { teamwork = true, app = APP } = {}) {
  const streams = new Set(), stats = { writes: [], saved: null, stateReads: 0, orgReads: 0, org: [] };
  let seq = 1, busy = () => false, clock = 0;
  const office = { config, open: {}, org: { ok: true, available: true, can_manage: true, sign_in: false, passcode: false }, settings: { enabled: true, calm: false, features: { tournaments: false, newspaper: false, standup: false, seasons: false, moods: false } } };
  const agents = config.agents.map((a, i) => ({ id: a.id, statusKey: a.statusKey, name: a.name, emoji: '', role: 'Agent ' + (i + 1), branch: a.branch, providerKind: 'openclaw', available: true, enabled: true }));
  const json = { '/api/license': { demo: false, valid: true, limits: {} }, '/api/meetings/active': [], '/agent-chat': {}, '/api/projects': { projects: [] },
    '/vo-config': { version: '0.23.1', office: { name: 'Visuals test' }, features: {}, weather: { location: null } }, '/weather-proxy': { current_condition: [], configured: false } };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://office.test'), p = u.pathname;
    res.setHeader('Date', new Date(Date.now() + clock).toUTCString());   // (the page takes the office's time from here)
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
    const data = o => send(200, 'application/json', JSON.stringify(o));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let raw = ''; req.on('data', d => { raw += d; });
      req.on('end', () => { stats.writes.push(p); if (p === '/api/office-config') { try { stats.saved = JSON.parse(raw); } catch { stats.saved = null; } } data({ ok: true }); });
      return;
    }
    if (p === '/api/office-life/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': hi\n\n'); streams.add(res); req.on('close', () => streams.delete(res));
      return;
    }
    if (p === '/api/office-life/state') { stats.stateReads++; return data({ ok: true, seq, day: '2026-12-22', tz: 'UTC', settings: office.settings, open: { needs: [], interns: {}, moods: {}, ...office.open }, today: { birthdays: [], birthdayYears: {}, cake: false }, paper: { ready: false } }); }
    if (p === '/api/org/state' && teamwork) { stats.orgReads++; return data(office.org); }
    if (p.startsWith('/api/org/')) { stats.org.push(p); return send(404, 'application/json', '{"ok":false}'); }
    if (p === '/api/agents' || p === '/agents-list') return data({ agents });
    if (p === '/status') return data(Object.fromEntries(agents.map((a, i) => [a.id, { state: busy(i) ? 'working' : 'idle', task: '', updated: Math.floor(Date.now() / 1000) }])));
    if (p === '/api/office-config') return data(office.config);
    if (Object.hasOwn(json, p)) return data(json[p]);
    const file = path.resolve(app, p === '/' ? 'index.html' : decodeURIComponent(p.slice(1))), type = TYPES[path.extname(file)];
    if (type && file.startsWith(app + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      let body = fs.readFileSync(file);
      if (p === '/' && teamwork && !body.includes('office-life/teamwork.js')) body = String(body).replace(/(\n[ \t]*<script src="office-life\/moods\.js[^\n]*)/, '$1\n    <script src="office-life/teamwork.js"></script>');
      if (p === '/' && !teamwork) body = String(body).replace(/\n[ \t]*<script src="office-life\/teamwork\.js[^\n]*/, '');
      if (p === '/stack/stack-loader.js' && fs.existsSync(path.join(app, 'stack/models/models-org.js')) && !body.includes('models-org.js')) body = String(body).replace("'stack/models/models-studio.js',", "'stack/models/models-studio.js', 'stack/models/models-org.js',");
      return send(200, type, body);
    }
    return p.startsWith('/api/') || !path.extname(p) ? data({}) : send(404, 'text/plain', '');
  });
  // ORG_VISUALS_PORT: the first of ten ports to use (a test may run three offices at once); without it any free one.
  for (let port = PORT; ; port++) {
    try { await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', () => { server.off('error', no); ok(); }); }); break; }
    catch (e) { if (e.code !== 'EADDRINUSE' || !PORT || port >= PORT + 9) throw e; }
  }
  const frame = ev => `id: ${++seq}\ndata: ${JSON.stringify({ seq, ts: Date.now() + clock, event: { at: Date.now() + clock, ...ev } })}\n\n`;
  return { url: 'http://127.0.0.1:' + server.address().port, office, stats, agents,
    setBusy(fn) { busy = fn; },
    /** The page's clock is set to an hour of the day (openPage): the office's goes with it, whatever time the test runs at. */
    setClock(ms) { clock = ms; },
    push(...evs) { for (const ev of evs) { const text = frame(ev); for (const s of streams) s.write(text); } },
    dropStreams() { for (const s of streams) s.end(); streams.clear(); },
    streams: () => streams.size,
    close() { for (const s of streams) s.end(); server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}

export async function launch(playwright, { gpu = false } = {}) {
  const args = ['--no-sandbox', '--mute-audio', ...(gpu ? ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])];
  return playwright.chromium.launch({ executablePath: findChrome(), args });
}

// Open the office in one look. hour: the office's clock (13 = day, 23 = night). org: a VOOrg that records what is opened.
export async function openPage(browser, server, { mode = '2d', hour = 13, width = 1400, height = 900, dpr = 1, mobile = false, reduced = false, org = true, yaw = null, plan = false, expectAgents } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, isMobile: mobile, hasTouch: mobile, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await context.addInitScript(({ mode, hour, org, yaw, plan }) => {
    const Real = Date, start = Real.now(), set = new Real(start); set.setHours(hour, 0, 0, 0);
    const shift = set.getTime() - start;
    window.__shift = shift;
    window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); } static now() { return Real.now() + shift; } };
    try {
      if (!localStorage.getItem('vo-display-prefs')) localStorage.setItem('vo-display-prefs', JSON.stringify({ graphics: mode, hiDof: false }));
      localStorage.setItem('vo-onboarding-done', '1');
      if (yaw != null || plan) localStorage.setItem('vo-stack-view', JSON.stringify({ yaw: (yaw || 0) * Math.PI / 180, plan }));
    } catch (e) { /* storage off */ }
    window.__opened = [];
  }, { mode, hour, org, yaw, plan });
  server.setClock(new Date().setHours(hour, 0, 0, 0) - Date.now());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e.stack || e.message).slice(0, 400)));
  page.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && /office life|teamwork|\[stack|\[forms|\[office/i.test(m.text())) errors.push(m.text().slice(0, 400)); });
  await page.goto(server.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(n => window.VOLife && VOLife._debug().live && window.agents && agents.length >= n, expectAgents ?? server.agents.length, { timeout: 60000 });
  if (mode !== '2d') await page.waitForFunction(() => window.VOStack && VOStack.on && VOStack.on() && VOStack.bakePending() === 0 && !(VOStack.hiStats().pending > 0) && __voStats.draws > 5, null, { timeout: 90000 });
  await page.waitForFunction(() => __voStats.draws > 3);
  // what a click opens is written down in the place of the organization windows (their own scripts are loaded by now)
  await page.evaluate(org => {
    if (org) window.VOOrg = Object.assign(window.VOOrg || {}, { openJob: id => window.__opened.push(['job', id]), openBranch: id => window.__opened.push(['branch', id]) });
    else delete window.VOOrg;
  }, org);
  return { context, page, errors, state: () => page.evaluate(() => window.VOTeamwork ? VOTeamwork.feature._debug() : null) };
}
// The page's clock runs shifted: events stamped by this process would look hours old. Send them on the page's clock.
export async function tell(server, page, ...evs) { const shift = await page.evaluate(() => window.__shift); server.push(...evs.map(e => ({ at: Date.now() + shift, ...e }))); await sleep(120); }

export async function shot(page, name, clip) {
  if (!SHOTS) return null;
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  return file;
}

// The office canvas in a box (canvas CSS px) as painted by the last frame: RGBA bytes.
export const grab = (page, b) => page.evaluate(async b => {
  const n = __voStats.draws; _markSceneDirty();
  while (__voStats.draws < n + 2) await new Promise(r => requestAnimationFrame(r));
  const x = Math.max(0, Math.round(b.x * DPR)), y = Math.max(0, Math.round(b.y * DPR));
  return Array.from(canvas.getContext('2d').getImageData(x, y, Math.max(1, Math.round(b.w * DPR)), Math.max(1, Math.round(b.h * DPR))).data);
}, b);
// The share of pixels with a hue in [h0, h1] and a clear colour.
export function hue(a, h0, h1) {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    const r = a[i] / 255, g = a[i + 1] / 255, b = a[i + 2] / 255, mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    if (d < 0.22 || mx < 0.25) continue;
    const h = 60 * (mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4);
    if (h >= h0 && h <= h1) n++;
  }
  return n / (a.length / 4);
}
// Move the office's camera to a world point.
export const look = (page, x, y, zoom) => page.evaluate(([x, y, zoom]) => { _applyCameraView({ x: x - W / 2, y: y - H / 2, zoom }, false); _markSceneDirty(); }, [x, y, zoom]);
