// Shared fixture office for the radio tests and the review reel (tests/radio/*.mjs, tools/radio-reel): the office's
// own app/ served on http://office.test by a playwright route, every API answered here (agents, status, the layout with
// its save, the apps list, the hosts' looks store), and Host-Caster replaced by tests/radio/fake-hostcaster.html (the
// office protocol, driven by the test). Nothing touches a running office.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(here, '..', '..', 'app');
export const ORIGIN = 'http://office.test';
const require = createRequire(import.meta.url);

export function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) {
    try { return require(c); } catch { /* next */ }
  }
  return null;
}
export function findChrome() {
  return [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    .filter(Boolean).find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav' };
const NAMES = ['Ada', 'Bo', 'Cy', 'Dee', 'Eve', 'Fin', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Max', 'Nia', 'Oz', 'Pia', 'Quin', 'Rex', 'Sol', 'Tia',
  'Uma', 'Vic', 'Wes', 'Xan', 'Yui', 'Zed', 'Ace', 'Bea', 'Cal', 'Dot'];
const COLORS = ['#ffd700', '#d32f2f', '#1976d2', '#388e3c', '#f9a825', '#e65100', '#00897b', '#7b1fa2', '#6d4c41', '#5c6bc0', '#78909c', '#4caf50', '#00bcd4', '#e91e90', '#ff6d00'];

/** A test layout: n desks in a grid, a meeting table, a lounge, a kitchen, a front desk and (studio: true) a Radio
 *  Studio at studioAt with rotation studioRot. */
export function testLayout(opts = {}) {
  const n = opts.desks == null ? 25 : opts.desks;
  const furniture = [];
  let k = 0;
  for (let r = 0; r < 5 && k < n; r++) for (let c = 0; c < 5 && k < n; c++, k++) furniture.push({ id: 'd' + k, type: 'desk', x: 90 + c * 104, y: 230 + r * 128 });
  furniture.push({ id: 'meet', type: 'meetingTable', x: 620, y: 720 });
  furniture.push({ id: 'couch', type: 'couch', x: 1180, y: 690 }, { id: 'ctab', type: 'coffeeTable', x: 1220, y: 800 }, { id: 'tv', type: 'tv', x: 1360, y: 700 });
  furniture.push({ id: 'kc1', type: 'kitchenCounter', x: 1380, y: 300 }, { id: 'cof', type: 'coffeeMaker', x: 1390, y: 280 }, { id: 'wc', type: 'waterCooler', x: 1300, y: 300 });
  furniture.push({ id: 'front', type: 'receptionDesk', x: 1000, y: 930 });
  if (opts.studio !== false) furniture.push(Object.assign({ id: 'studio1', type: 'radioStudio', x: (opts.studioAt || [880, 190])[0], y: (opts.studioAt || [880, 190])[1] }, opts.studioRot ? { rotation: opts.studioRot } : {}));
  return {
    canvasWidth: opts.w || 1600, canvasHeight: opts.h || 1040,
    walls: { height: 90, trimColor: '#ffffff', topWall: { color: '#37474f', accentColor: '#263238', trimColor: '#ffffff' },
      sections: [{ x: 0, w: opts.w || 1600, color: '#37474f', accentColor: '#263238' }], interior: [] },
    floor: { color1: '#c0c0c0', color2: '#b0b0b0' },
    furniture, branches: [{ id: 'HQ', name: 'Headquarters', emoji: '', theme: 'branch-gold' }], agents: [], pet: { enabled: false }
  };
}

/** One fixture world: its agents, their states, the layout (saved by POST), the hosts' looks. */
export function makeWorld(opts = {}) {
  const n = opts.agents == null ? 8 : opts.agents;
  const agents = [];
  for (let i = 0; i < n; i++) agents.push({ id: 'a' + i, statusKey: 'a' + i, name: NAMES[i % NAMES.length] + (i >= NAMES.length ? i : ''), emoji: '', role: 'Tester', providerKind: 'openclaw', available: true });
  const status = {};
  agents.forEach((a) => { status[a.statusKey] = { state: 'idle', task: '' }; });
  const layout = opts.layout || testLayout(opts);
  layout.agents = agents.map((a, i) => ({ id: a.id, name: a.name, color: COLORS[i % COLORS.length], gender: i % 2 ? 'F' : 'M' }));
  return {
    agents, status, layout, looks: {}, saves: [], lookWrites: [], apps: opts.apps !== false, shown: opts.shown !== false,
    realBundle: !!opts.realBundle, demo: !!opts.demo, dancing: opts.dancing || null,   // Office life > Dancing to the radio   // serve app/apps/hostcaster/bundle (the real Host-Caster office copy) instead of the test double
    life: { enabled: true, calm: !!opts.calm },
    rev: 1
  };
}

function lifeState(w) {
  return { ok: true, seq: 1, day: '2026-12-07', tz: 'UTC', settings: { enabled: w.life.enabled, calm: w.life.calm, features: {}, radio: { dancing: w.dancing || 'sometimes' } },
    open: { needs: [], interns: {}, moods: {} }, today: { birthdays: [], cake: false }, paper: { day: '2026-12-07', ready: false } };
}

export function router(w) {
  const fake = fs.readFileSync(path.join(here, 'fake-hostcaster.html'));
  const json = (r, body, status = 200, headers = {}) => r.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });
  return async (r) => {
    const req = r.request(), url = new URL(req.url()), p = url.pathname, m = req.method();
    if (url.origin !== ORIGIN) return r.abort();
    if (p === '/api/office-config') {
      if (m === 'GET') return json(r, w.layout, 200, { 'X-VO-Rev': String(w.rev) });
      if (m === 'POST') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { body = {}; }
        w.layout = body; w.rev++; w.saves.push(body);
        return json(r, { ok: true, rev: String(w.rev) }, 200, { 'X-VO-Rev': String(w.rev) });
      }
    }
    if (p === '/api/apps') return json(r, { apps: w.apps ? [{ id: 'hostcaster', name: 'Host-Caster', installed: true, version: '9.9.9', shown: w.shown, url: '/apps/hostcaster/', icon: '/apps/hostcaster/logo.svg', manage: true }] : [] });
    if (w.realBundle && p.startsWith('/apps/hostcaster/')) {
      const BUNDLE = path.join(APP, 'apps', 'hostcaster', 'bundle');
      const rel = decodeURIComponent(p.slice('/apps/hostcaster/'.length)) || 'index.html';
      const file = path.resolve(BUNDLE, rel);
      if (file.startsWith(BUNDLE + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
      }
      return r.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    }
    if (w.realBundle && p === '/api/apps/hostcaster/config') return json(r, { office: '0.16.0-test', manage: false, music: { folders: 0 }, relay: false, update: { available: false } });
    if (w.realBundle && p.startsWith('/api/apps/hostcaster/') && !/^\/api\/apps\/hostcaster\/(hosts|update)/.test(p)) return json(r, { error: { code: 'not_found', message: 'Not found.' } }, 404);
    if (p === '/apps/hostcaster/' || p === '/apps/hostcaster/index.html') return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fake });
    if (p === '/apps/hostcaster/logo.svg') return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: fs.readFileSync(path.join(APP, 'apps', 'hostcaster', 'bundle', 'logo.svg')) });
    if (p === '/api/apps/hostcaster/update') return json(r, { available: false, current: '9.9.9', checkedAt: 0 });
    if (p === '/api/apps/hostcaster/hosts' && m === 'GET') return json(r, { hosts: w.looks });
    if (p.startsWith('/api/apps/hostcaster/hosts/')) {
      const id = decodeURIComponent(p.slice('/api/apps/hostcaster/hosts/'.length));
      if (m === 'PUT' || m === 'POST') {
        let body = {};
        try { body = JSON.parse(req.postData() || '{}'); } catch { body = {}; }
        const rec = { appearance: body.appearance || {}, gender: body.gender === 'F' ? 'F' : 'M', updatedAt: Date.now() };
        if (body.dance) rec.dance = body.dance;
        w.looks[id] = rec; w.lookWrites.push({ id, rec });
        return json(r, { host: rec });
      }
      if (m === 'DELETE') { const had = !!w.looks[id]; delete w.looks[id]; return json(r, had ? { ok: true } : { error: { code: 'not_found' } }, had ? 200 : 404); }
    }
    if (p === '/api/office-life/state') return json(r, lifeState(w));
    if (p === '/api/office-life/stream') return r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 60000\n: seq 1\n\n' });
    if (p === '/api/agents') return json(r, { agents: w.agents });
    if (p === '/status') return json(r, w.status);
    if (p === '/agent-chat') return json(r, {});
    if (p === '/api/license') return json(r, w.demo ? { demo: true, valid: false, limits: { agents: 3 } } : { demo: false, valid: true, limits: {} });
    if (p === '/vo-config') return json(r, { version: '0.16.0-test', office: { name: 'Radio Test Office' }, features: {}, weather: { location: null } });
    if (p === '/weather-proxy') return json(r, { current_condition: [], configured: false });
    if (m !== 'GET' && m !== 'HEAD') return json(r, { ok: true });
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p.replace(/^\/+/, ''));
    const file = path.resolve(APP, rel), ext = path.extname(file);
    if (file.startsWith(APP + path.sep) && TYPES[ext] && fs.existsSync(file) && fs.statSync(file).isFile()) return r.fulfill({ status: 200, contentType: TYPES[ext], body: fs.readFileSync(file) });
    return json(r, {});
  };
}

/** A browser page on the fixture office. opts: { world, graphics: '2d'|'3d', viewport, dpr, reducedMotion, query, initScript, clock,
 *  touch (a touchscreen: hasTouch), mobile (a phone or tablet browser: isMobile) }. */
export async function openOffice(browser, opts = {}) {
  const w = opts.world || makeWorld(opts);
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1600, height: 1000 }, deviceScaleFactor: opts.dpr || 1, reducedMotion: opts.reducedMotion ? 'reduce' : 'no-preference',
    serviceWorkers: opts.serviceWorkers || 'allow', hasTouch: !!(opts.touch || opts.mobile), isMobile: !!opts.mobile });
  await ctx.addInitScript((g) => {
    try {
      localStorage.setItem('vo-display-prefs', JSON.stringify({ graphics: g }));
      localStorage.setItem('vo-onboarding-done', '1');
    } catch (e) { /* storage */ }
  }, opts.graphics === '3d' ? '3d' : '2d');
  if (opts.initScript) await ctx.addInitScript(opts.initScript);
  if (opts.clock != null) await ctx.clock.install({ time: opts.clock });   // fake time (flows until paused: tools/radio-reel)
  await ctx.route('**/*', router(w));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource|ERR_/.test(m.text())) errors.push('console: ' + m.text().slice(0, 300)); });
  const q = opts.graphics === '3d' ? '?stack=1' : '?classic=1';
  await page.goto(ORIGIN + '/' + q + (opts.query ? '&' + opts.query : ''), { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction((n) => window.agents && window.agents.length >= n && window.VORadioOffice && window._serverConfigLoaded !== false, w.agents.length, { timeout: 30000 });
  await page.waitForTimeout(800);
  if (opts.noon !== false) await page.evaluate(() => { window._timeOverride = 12; if (typeof _timeOverride !== 'undefined') _timeOverride = 12; });   // daylight: the same light every run
  await page.locator('button:has-text("Got it")').first().click({ timeout: 1500 }).catch(() => {});
  return { ctx, page, errors, world: w };
}

/** The fake Host-Caster frame (loaded in the background by the office once a studio is placed). */
export async function hcFrame(page, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const f = page.frames().find((fr) => fr.url().includes('/apps/hostcaster/'));
    if (f) {
      try { if (await f.evaluate(() => !!window.__hc)) return f; } catch { /* loading */ }
    }
    await page.waitForTimeout(100);
  }
  throw new Error('the Host-Caster frame did not load');
}

export const HOSTS = [
  { id: 'host-ana', name: 'Ana', color: '#e53935', energy: 4, humor: 3, lead: true },
  { id: 'host-ben', name: 'Ben', color: '#1e88e5', energy: 2, humor: 4 },
  { id: 'host-cleo', name: 'Cleo', color: '#43a047', energy: 5, humor: 5 },
  { id: 'host-dev', name: 'Dev', color: '#fb8c00', energy: 3, humor: 2 }
];
export const STATION = { id: 'st-1', name: 'Morning Drive' };

/** The usual "on air with music" status. */
export function onAir(extra = {}) {
  return Object.assign({ playing: true, talking: false, title: 'Blue Hour', artist: 'The Test Trio', account: 'ok', station: STATION, phase: 'music', onAir: true,
    hosts: HOSTS.slice(0, 2), speaking: null, genre: 'funk' }, extra);
}

export function checker(name) {
  const results = [];
  const check = (label, ok, detail = '') => { results.push({ ok: !!ok, label, detail: String(detail).slice(0, 400) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ' :: ' + String(detail).slice(0, 400)}`); };
  const done = () => {
    const bad = results.filter((r) => !r.ok);
    console.log(`${name}: ${results.length - bad.length}/${results.length} passed`);
    return bad.length === 0;
  };
  return { check, done, results };
}
