// v0.14.1: the office's own provider settings inside the Agent Providers window (provider-layer/client/js/ui/
// office-settings.js), in headless Chrome against a fake office (every request answered here, nothing saved anywhere):
// only changed fields are sent; a field typed while a save is on its way keeps its value and the next Save sends it
// (and only it); a refused value is shown and nothing changes; a typed secret is sent once and never shown again; Test
// sends the form's values (unsaved too) and saves nothing; per-connection fields stay out of the office-wide fold; an
// older Hermes API-server row is edited and removed without touching the other rows or their keys; someone who does not
// manage connections sees the settings but cannot change them.
//   PLAYWRIGHT_CORE_PATH=... node tests/test_pl_office_settings.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { APP, launch, makeChecker } from './test_v10_editor_lib.mjs';

const check = makeChecker('test_pl_office_settings');
const CLIENT = path.join(APP, 'provider-layer', 'client');
const PAGE = `<!doctype html><html><body><div id="host"></div><script type="module">
  import * as OS from '/js/ui/office-settings.js';
  import { auth } from '/js/core/auth.js';
  window.OS = OS; window.AUTH = auth; window.ready = true;
</script></body></html>`;

// static files of the layer's client, and the page above
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/t.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
  const file = path.join(CLIENT, path.normalize(url.pathname));
  if (!file.startsWith(CLIENT + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/plain' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const CLAUDE = saved => ({ id: 'claude-code', name: 'Claude Code', health: { ok: true },
  values: { enabled: true, binary: 'claude', timeoutSec: 900, permissionMode: 'acceptEdits', apiKey: { configured: false }, ...saved },
  settingsSchema: { sections: [
    { id: 'connection', label: 'Connection', fields: [
      { key: 'enabled', label: 'Enabled', type: 'boolean', default: true },
      { key: 'binary', label: 'Executable', type: 'path' },
      { key: 'timeoutSec', label: 'Turn timeout', type: 'number', min: 30 },
      { key: 'apiKey', label: 'API key', type: 'secret' },
      { key: 'gatewayUrl', label: 'Gateway', type: 'url', perConnection: true }] },
    { id: 'permissions', label: 'Permissions', fields: [
      { key: 'permissionMode', label: 'Mode', type: 'select', options: [{ value: 'default', label: 'Read only' }, { value: 'acceptEdits', label: 'Edit files' }] }] }] } });
const HERMES = { id: 'hermes', name: 'Hermes', values: { connections: [
  { id: 'alpha', name: 'Alpha', apiUrl: 'http://127.0.0.1:1', apiKey: '', apiKeyConfigured: true, enabled: true },
  { id: 'beta', name: 'Beta', apiUrl: 'http://127.0.0.1:2', apiKey: '', apiKeyConfigured: true, enabled: true }] },
  settingsSchema: { sections: [{ id: 'connection', fields: [{ key: 'connections', type: 'connection-list', itemLabel: 'Hermes connection', itemFields: [
    { key: 'id', label: 'Connection ID', type: 'slug' }, { key: 'name', label: 'Display name', type: 'text' },
    { key: 'apiUrl', label: 'API URL', type: 'url' }, { key: 'apiKey', label: 'API key', type: 'secret' },
    { key: 'enabled', label: 'Enabled', type: 'boolean' }] }] }] } };

/** A page with the module, a fake office (state.posts; state.hold holds the next save until state.release()). */
async function open(browser, caps = { 'connections.manage': true }) {
  const state = { posts: [], saved: {}, hold: false, release: null, refuse: '', errors: [] };
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', e => state.errors.push(e.message));
  await page.route(`${BASE}/api/**`, async route => {
    const req = route.request(), url = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (req.method() !== 'POST') return json(404, { ok: false, error: 'not here' });
    state.posts.push({ path: url.pathname, body });
    if (url.pathname === '/api/provider-test') return json(200, { ok: true, draftTested: true });
    if (state.refuse) return json(400, { ok: false, error: state.refuse });
    if (state.hold) { state.hold = false; await new Promise(r => { state.release = r; }); }
    if (body.providerId === 'hermes') { state.hermesRows = body.values.connections; return json(200, { ok: true }); }
    Object.assign(state.saved, Object.fromEntries(Object.entries(body.values).filter(([k]) => k !== 'apiKey')));
    return json(200, { ok: true, provider: CLAUDE(state.saved) });
  });
  await page.goto(`${BASE}/t.html`);
  await page.waitForFunction(() => window.ready);
  await page.evaluate(c => { window.AUTH.me = { account: { id: 1 }, caps: c, csrf: 'c' }; window.toasts = []; }, caps);
  return { context, page, state };
}
const draw = (page, opts = {}) => page.evaluate(([p, o]) => {
  const host = document.getElementById('host'); host.innerHTML = '';
  window.OS.renderSettings(host, p, { toast: (m, k) => window.toasts.push([m, k]) }, o);
}, [CLAUDE({}), opts]);
const fill = (page, key, v) => page.evaluate(([k, val]) => {
  const el = document.querySelector(`[data-os="${k}"]`);
  if (el.type === 'checkbox') el.checked = val; else el.value = val;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, [key, v]);
const val = (page, key) => page.evaluate(k => document.querySelector(`[data-os="${k}"]`)?.value ?? null, key);
const saveOff = page => page.evaluate(() => document.querySelector('.os-save').disabled);
const msg = page => page.evaluate(() => document.querySelector('.os-msg').textContent);
async function until(fn, ms = 5000) { for (let t = 0; t < ms; t += 25) { if (await fn()) return true; await new Promise(r => setTimeout(r, 25)); } return false; }

const browser = await launch('test_pl_office_settings');
try {
  { // Save: only what changed; a field typed while a save is on its way is kept, and the next Save sends only it
    const { context, page, state } = await open(browser);
    await draw(page, { test: true });
    check.ok(await saveOff(page), 'save: nothing to save at first');
    await fill(page, 'binary', '/opt/claude');
    check.ok(!(await saveOff(page)), 'save: a change enables Save');
    await fill(page, 'binary', 'claude');
    check.ok(await saveOff(page), 'save: an edit undone leaves nothing to save');
    await fill(page, 'binary', '/opt/claude');
    state.hold = true;
    await page.click('.os-save');
    check.ok(await until(() => !!state.release), 'save: on its way');
    await fill(page, 'timeoutSec', '42');
    state.release();
    check.ok(await until(async () => (await msg(page)) === '' && !(await saveOff(page))), 'save: done, the later edit still to save');
    check.ok(JSON.stringify(state.posts[0].body) === JSON.stringify({ providerId: 'claude-code', values: { binary: '/opt/claude' } }), 'save: only the changed field was sent', JSON.stringify(state.posts[0].body));
    check.ok((await val(page, 'timeoutSec')) === '42', 'save: a field typed during the save keeps its value');
    check.ok((await val(page, 'binary')) === '/opt/claude', 'save: the saved value shows');
    await page.click('.os-save');
    check.ok(await until(() => state.posts.length === 2), 'save: the next save goes');
    check.ok(JSON.stringify(state.posts[1].body.values) === JSON.stringify({ timeoutSec: 42 }), 'save: the next save sends it, and only it', JSON.stringify(state.posts[1].body.values));
    check.ok(await until(() => page.evaluate(() => window.toasts.length === 2)), 'save: each save says so');
    check.ok(state.errors.length === 0, 'save: no page errors', state.errors[0]);
    await context.close();
  }
  { // a refused value: shown, nothing saved, Save usable again
    const { context, page, state } = await open(browser);
    await draw(page);
    state.refuse = 'timeoutSec must be at least 30';
    await fill(page, 'timeoutSec', '5');
    await page.click('.os-save');
    check.ok(await until(async () => /at least 30/.test(await msg(page))), 'refused: the office\'s reason is shown');
    check.ok(!(await saveOff(page)) && Object.keys(state.saved).length === 0, 'refused: nothing saved, Save usable');
    await context.close();
  }
  { // secrets: a typed one is sent once, cleared, never shown again; blank keeps the saved one
    const { context, page, state } = await open(browser);
    await draw(page);
    check.ok(await page.evaluate(() => document.querySelector('[data-os="apiKey"]').type === 'password'), 'secret: a password box');
    await fill(page, 'apiKey', 'sk-secret-1');
    await page.click('.os-save');
    check.ok(await until(() => state.posts.length === 1), 'secret: saved');
    check.ok(JSON.stringify(state.posts[0].body.values) === '{"apiKey":"sk-secret-1"}', 'secret: sent once', JSON.stringify(state.posts[0].body.values));
    check.ok(await until(async () => (await val(page, 'apiKey')) === ''), 'secret: cleared after the save');
    check.ok(/Saved/.test(await page.evaluate(() => document.querySelector('[data-os="apiKey"]').placeholder)), 'secret: shown as saved, never as text');
    await context.close();
  }
  { // Test: the form's values, unsaved too; nothing saved
    const { context, page, state } = await open(browser);
    await draw(page, { test: true });
    await fill(page, 'timeoutSec', '1200');
    await page.click('.os-test');
    check.ok(await until(async () => /values in this form/.test(await msg(page))), 'test: says it used the form\'s values');
    const t = state.posts.find(x => x.path === '/api/provider-test');
    check.ok(t && t.body.draft === true && t.body.values.timeoutSec === 1200, 'test: the unsaved value was tested', JSON.stringify(t && t.body));
    check.ok(!state.posts.some(x => x.path === '/api/provider-settings/save'), 'test: nothing saved');
    await context.close();
  }
  { // the office-wide fold leaves out what each connection owns
    const { context, page } = await open(browser);
    await draw(page, { skipPerConnection: true });
    check.ok((await val(page, 'gatewayUrl')) === null && (await val(page, 'timeoutSec')) !== null, 'fold: per-connection fields left out');
    await draw(page);
    check.ok((await val(page, 'gatewayUrl')) !== null, 'page: a provider\'s own page shows them');
    await context.close();
  }
  { // not a manager: sees, cannot change
    const { context, page } = await open(browser, { 'connections.use': true });
    await draw(page, { test: true });
    const r = await page.evaluate(() => ({ save: !!document.querySelector('.os-save'), test: !!document.querySelector('.os-test'),
      locked: [...document.querySelectorAll('fieldset')].every(f => f.disabled) }));
    check.ok(!r.save && !r.test && r.locked, 'viewer: no Save, no Test, fields locked', JSON.stringify(r));
    await context.close();
  }
  { // an older Hermes API-server row: edit (rename keeps its key) and remove; other rows and keys untouched
    const { context, page, state } = await open(browser);
    await page.evaluate(h => { window.done = []; window.OS.renderConnectionRow(document.getElementById('host'), h, 'alpha', { confirm: async () => true }, w => window.done.push(w)); }, HERMES);
    check.ok((await val(page, 'apiKey')) === '', 'row: a saved key is never put in the page');
    await fill(page, 'id', 'alpha2');
    await fill(page, 'name', 'Alpha Two');
    await page.click('.os-save');
    check.ok(await until(() => page.evaluate(() => window.done.length === 1)), 'row: saved');
    check.ok(JSON.stringify(state.hermesRows) === JSON.stringify([
      { id: 'alpha2', name: 'Alpha Two', apiUrl: 'http://127.0.0.1:1', enabled: true, originalId: 'alpha' },
      { id: 'beta', name: 'Beta', apiUrl: 'http://127.0.0.1:2', enabled: true, originalId: 'beta' }]), 'row: renamed with originalId, the other row as it was, no keys sent', JSON.stringify(state.hermesRows));
    await page.evaluate(h => { window.OS.renderConnectionRow(document.getElementById('host'), h, 'beta', { confirm: async () => true }, w => window.done.push(w)); }, HERMES);
    await page.click('.os-remove');
    check.ok(await until(() => page.evaluate(() => window.done.length === 2)), 'row: removed');
    check.ok(JSON.stringify((state.hermesRows || []).map(r => r.id)) === '["alpha"]', 'row: only the removed row is gone', JSON.stringify(state.hermesRows));
    check.ok(state.errors.length === 0, 'row: no page errors', state.errors[0]);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
check.done();
