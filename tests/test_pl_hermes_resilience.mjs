// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A Hermes connection rides out what passes and stops only for what a person must fix
// (app/provider-layer/server/providers/hermes/link.js): a backend slow, restarting, answering 5xx/429, a proxy's page, a
// status page stalled midway or a reset — retried by itself, never left in error; an address that never answered as Hermes
// says so and is looked at again, slowly; a wrong password is never tried again by itself; Test tries at once; a socket kept
// while it lives (WebSocket pings) so an answer that holds up the others arrives; one alive but answering nothing is made
// again; a REST answer stopping midway is an error, never an empty answer; a reconnect during a sign-in renewal keeps the
// renewed sign-in; Hermes' live transcript of a long session read once per change of its record; sessions ≤ 100 at a time.
// The Hermes here is a small stand-in (its status page, gateway socket, REST and native sign-in), with faults injected.
import assert from 'node:assert/strict';
import { after, test, mock } from 'node:test';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { HermesLink, transient } from '../app/provider-layer/server/providers/hermes/link.js';
import { LinkChat } from '../app/provider-layer/server/providers/hermes/chat.js';

const { WebSocketServer } = createRequire(new URL('../app/provider-layer/package.json', import.meta.url))('ws');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const FAST = { heartbeatMs: 60, deadlineMs: 400, appSilenceMs: 1000, backoffBaseMs: 20, backoffCapMs: 120, stableOpenMs: 200, recheckBaseMs: 150, recheckCapMs: 600, statusMs: 400, readyMs: 500 };
const servers = [], links = [];
after(async () => { for (const l of links) await l.stop(); for (const s of servers) await s.stop(); });

/** A stand-in Hermes: token or password sign-in; faults: httpFault, appSilent, serial + callDelay, refreshDelay. */
async function hermes({ mode = 'token', token = 'session-token', username = 'member', password = 'right-password' } = {}) {
  const f = { token, mode, sockets: new Set(), calls: [], tokens: new Map(), pkce: new Map(), codes: new Map(), accessTtl: 3600, refreshed: 0,
    httpFault: null, appSilent: false, serial: false, callDelay: null, refreshDelay: 0, noReady: false };
  const json = (res, code, body) => { const s = Buffer.from(JSON.stringify(body)); res.writeHead(code, { 'content-type': 'application/json', 'content-length': s.length }); res.end(s); };
  const bodyOf = req => new Promise(r => { let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => { try { r(raw ? JSON.parse(raw) : {}); } catch { r({}); } }); });
  const mint = (kind, ttl) => { const t = b64url(crypto.randomBytes(18)); f.tokens.set(t, { kind, exp: Date.now() / 1000 + ttl }); return t; };
  const pair = () => ({ access_token: mint('access', f.accessTtl), refresh_token: mint('refresh', 86400), token_type: 'Bearer', expires_at: Date.now() / 1000 + f.accessTtl, provider: 'basic' });
  const validAccess = t => { const x = t && f.tokens.get(t); return !!(x && x.kind === 'access' && x.exp > Date.now() / 1000); };
  const authOk = req => mode === 'token' ? req.headers['x-hermes-session-token'] === token : validAccess((/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1]);
  const web = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    f.calls.push(`${req.method} ${p}`);
    if (f.httpFault && await f.httpFault(p, req, res)) return;
    if (p === '/api/status') return json(res, 200, { version: '1.0.4', auth_required: mode === 'password', auth_providers: mode === 'password' ? ['basic'] : [], profiles: ['default'] });
    if (p === '/api/auth/providers') return json(res, 200, mode === 'password' ? [{ name: 'basic', supports_password: true }] : []);
    if (mode === 'password' && p === '/auth/native/authorize') {
      const st = b64url(crypto.randomBytes(8));
      f.pkce.set(st, { challenge: u.searchParams.get('code_challenge'), redirect: u.searchParams.get('redirect_uri'), state: u.searchParams.get('state') });
      res.writeHead(302, { location: '/login', 'set-cookie': `hermes_pkce=${st}; Path=/; HttpOnly` }); res.end(); return;
    }
    if (mode === 'password' && p === '/auth/password-login' && req.method === 'POST') {
      const b = await bodyOf(req), c = /hermes_pkce=([^;]+)/.exec(req.headers.cookie || ''), pend = c && f.pkce.get(c[1]);
      if (b.username !== username || b.password !== password) return json(res, 401, { detail: 'Invalid credentials' });
      if (!pend) return json(res, 400, { detail: 'no flow' });
      const code = b64url(crypto.randomBytes(12)); f.codes.set(code, pend);
      return json(res, 200, { ok: true, next: `${pend.redirect}?code=${code}&state=${pend.state}` });
    }
    if (mode === 'password' && p === '/auth/native/token' && req.method === 'POST') {
      const b = await bodyOf(req), pend = f.codes.get(b.code); f.codes.delete(b.code);
      if (!pend || b64url(crypto.createHash('sha256').update(String(b.code_verifier || '')).digest()) !== pend.challenge) return json(res, 400, { detail: 'Invalid code' });
      return json(res, 200, pair());
    }
    if (mode === 'password' && p === '/auth/native/refresh' && req.method === 'POST') {
      const b = await bodyOf(req), t = f.tokens.get(b.refresh_token);
      if (!t || t.kind !== 'refresh') return json(res, 401, { error: 'session_expired' });
      f.tokens.delete(b.refresh_token); f.refreshed++;
      if (f.refreshDelay) await sleep(f.refreshDelay);
      return json(res, 200, pair());
    }
    if (!authOk(req)) return json(res, 401, { detail: 'Unauthorized' });
    if (p === '/api/sessions') return json(res, 200, { sessions: [] });
    json(res, 404, { detail: 'Not found' });
  });
  const wss = new WebSocketServer({ noServer: true });
  web.on('upgrade', (req, socket, head) => {
    const t = new URL(req.url, 'http://x').searchParams.get('token') || '';
    if (!(mode === 'token' ? t === token : validAccess(t))) { socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      f.sockets.add(ws); ws.on('close', () => f.sockets.delete(ws));
      const send = o => { if (ws.readyState === 1) ws.send(`${JSON.stringify(o)}\n`); };
      if (!f.noReady) send({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { replay_epoch: 'e1', heartbeat: true } } });
      const handle = async d => {
        if (f.appSilent) return;
        for (const line of String(d).split('\n')) {
          let fr; try { fr = JSON.parse(line); } catch { continue; }
          if (!fr.method) continue;
          const delay = f.callDelay ? f.callDelay(fr.method) : 0;
          if (delay) await sleep(delay);
          const result = fr.method === 'client.capabilities' ? { server_requests: [] } : fr.method === 'gateway.ping' ? { pong: true }
            : fr.method === 'model.options' ? { model: 'm1', provider: 'custom', providers: [{ slug: 'custom', name: 'Custom', models: ['m1'] }] } : {};
          send({ jsonrpc: '2.0', id: fr.id, result });
        }
      };
      let chain = Promise.resolve();
      ws.on('message', d => { if (f.serial) chain = chain.then(() => handle(d)).catch(() => {}); else handle(d); });
    });
  });
  await new Promise(r => web.listen(0, '127.0.0.1', r));
  f.url = `http://127.0.0.1:${web.address().port}`;
  f.dropSockets = () => { for (const ws of f.sockets) ws.terminate(); };
  f.stop = async () => { for (const ws of f.sockets) ws.terminate(); await new Promise(r => wss.close(r)); await new Promise(r => web.close(r)); };
  servers.push(f);
  return f;
}
function link(hm, { config = null, secrets = null } = {}) {
  const events = [], persisted = [];
  const l = new HermesLink({ connectionId: 'c1', emit: e => events.push(e), persist: (field, value) => persisted.push([field, value]), timing: FAST });
  links.push(l);
  l.configure(config || { url: hm.url, auth: 'token' }, secrets || { token: hm.token });
  return { l, events, persisted };
}
async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(10); }
  assert.fail(`timed out waiting for ${what}`);
}
const connected = (l, ms) => until(() => l.connected, 'connected', ms);
function statusFault(hm, n, answer) {
  let left = n;
  hm.httpFault = (p, req, res) => { if (p !== '/api/status' || left <= 0) return false; left--; answer(req, res); return true; };
  return () => left;
}
const FAULTS = {
  '503': (req, res) => { res.writeHead(503); res.end(); },
  '429': (req, res) => { res.writeHead(429); res.end(); },
  'a proxy\'s HTML page': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>Bad gateway</html>'); },
  'JSON without a version': (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); },
  'a body that stalls midway': (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"vers'); setTimeout(() => res.destroy(), 1500).unref(); },
  'a reset connection': req => { req.socket.destroy(); },
};

test('transient: what passes by itself, and what needs a person', () => {
  for (const code of ['unreachable', 'timeout', 'unavailable', 'rate_limited', 'signin_cancelled', 'unexpected_answer']) assert.equal(transient({ code }), true, code);
  for (const st of [500, 502, 503, 504, 408, 429]) assert.equal(transient({ code: 'signin_refused', httpStatus: st }), true);
  for (const code of ['not_hermes', 'bad_credentials', 'signin_needed', 'auth_rejected', 'host_refused', 'signin_engaged', 'signin_proxy_blocked']) assert.equal(transient({ code }), false, code);
});

test('after a drop, a status page answering 5xx, 429, a proxy\'s page, garbage, stalling or resetting is retried by itself — never left in error', async () => {
  const hm = await hermes();
  const { l, events } = link(hm);
  await connected(l);
  for (const [name, answer] of Object.entries(FAULTS)) {
    const left = statusFault(hm, 3, answer), from = events.length;
    hm.dropSockets();
    await until(() => left() === 0, `${name}: three faulty status pages`);
    await connected(l);
    const seen = events.slice(from).map(e => `${e.state}:${e.code || ''}`);
    assert.ok(!seen.some(x => x.startsWith('error')), `${name}: never in error (${seen.join(' → ')})`);
    hm.httpFault = null;
  }
});

test('an address that never answered as Hermes says so, is looked at again slowly, and connects once Hermes answers', async () => {
  const hm = await hermes();
  const left = statusFault(hm, 3, FAULTS['a proxy\'s HTML page']);
  const { l } = link(hm);
  await until(() => l.status.state === 'error' && l.status.code === 'not_hermes', 'not_hermes');
  await until(() => left() === 0, 'looked at again');
  await connected(l, 5000);
});

test('a wrong password is not tried again by itself; Test tries once more', async () => {
  const hm = await hermes({ mode: 'password' });
  const logins = () => hm.calls.filter(c => c.endsWith('/auth/password-login')).length;
  const { l } = link(hm, { config: { url: hm.url, auth: 'password', username: 'member' }, secrets: { password: 'wrong' } });
  await until(() => l.status.code === 'bad_credentials', 'bad_credentials');
  await sleep(700);
  assert.equal(logins(), 1, 'not retried by itself');
  assert.equal(l.retryNow(), true);
  await until(() => logins() === 2, 'tried once more');
});

test('Test while connected starts nothing; an answer that holds up the others arrives on the same socket', async () => {
  const hm = await hermes();
  const { l } = link(hm);
  await connected(l);
  assert.equal(l.retryNow(), false);
  hm.serial = true; hm.callDelay = m => m === 'model.options' ? 700 : 0;
  const gen = l.gen;
  const r = await l.request('model.options', { profile: 'default' }, { timeoutMs: 5000 });
  assert.ok(Array.isArray(r.providers));
  assert.equal(l.gen, gen, 'the same socket');
  hm.serial = false; hm.callDelay = null;
});

test('a socket alive but answering nothing is made again after the longer limit', async () => {
  const hm = await hermes();
  const { l } = link(hm);
  await connected(l);
  const first = [...hm.sockets][0];
  let closedAt = null; first.on('close', () => { closedAt = Date.now(); });
  const at = Date.now();
  hm.appSilent = true;
  await until(() => closedAt, 'dropped', 5000);
  assert.ok(closedAt - at >= FAST.deadlineMs && closedAt - at < FAST.appSilenceMs + 600, `${closedAt - at} ms`);
  hm.appSilent = false;
  await connected(l, 15000);
});

test('a socket Hermes accepts but never readies (its gateway restarting) is dropped and made again', async () => {
  const hm = await hermes();
  hm.noReady = true;
  const { l } = link(hm);
  await until(() => l.status.state === 'offline', 'offline, trying again', 4000);
  hm.noReady = false;
  await connected(l, 5000);
});

test('a REST answer that stops midway is an error, never an empty answer', async () => {
  const hm = await hermes();
  const { l } = link(hm);
  await connected(l);
  hm.httpFault = (p, req, res) => { if (p !== '/api/sessions') return false; res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"sessions":['); setTimeout(() => res.destroy(), 2000).unref(); return true; };
  await assert.rejects(l.rest('GET', '/api/sessions', { timeoutMs: 300 }), e => e.code === 'timeout' || e.code === 'unreachable');
  hm.httpFault = null;
});

test('a reconnect while the sign-in is renewed keeps the renewed sign-in', async () => {
  const hm = await hermes({ mode: 'password' });
  hm.accessTtl = 61;
  const { l, persisted } = link(hm, { config: { url: hm.url, auth: 'password', username: 'member' }, secrets: { password: 'right-password' } });
  await connected(l);
  const first = persisted.filter(([f, v]) => f === 'tokens' && v).at(-1)[1];
  await sleep(1100);
  hm.accessTtl = 3600; hm.refreshDelay = 300;
  const call = l.rest('GET', '/api/sessions');
  await until(() => hm.refreshed === 1, 'renewal under way');
  hm.dropSockets();
  await call;
  await connected(l, 8000);
  assert.notEqual(persisted.filter(([f, v]) => f === 'tokens' && v).at(-1)[1], first, 'renewed sign-in kept');
  assert.equal(hm.refreshed, 1);
});

test('a long session\'s live transcript is read once per change of its record; sessions at most 100 at a time', async () => {
  const calls = { history: 0, limits: [] }, st = { revision: 1 };
  const rows = [{ id: 1, role: 'user', content: 'Do it', active: 1 }, { id: 2, role: 'assistant', content: '', display_kind: 'hidden', active: 1 },
    { id: 3, role: 'user', content: 'Again', active: 1 }, { id: 4, role: 'assistant', content: 'Done', active: 1 }];
  const stub = { gen: 1,
    async request(m) { if (m === 'session.resume') return { session_id: 'live-1' }; if (m === 'session.history') { calls.history++; await sleep(20); return { session_id: 'live-1', messages: [{ role: 'assistant', row_id: 2, text: 'What it wrote' }] }; } return {}; },
    async rest(method, path, { query } = {}) { if (path === '/api/sessions') { calls.limits.push(query.limit); return { sessions: [] }; } if (/\/messages$/.test(path)) return { messages: rows }; return { id: 's1', transcript_revision: st.revision }; } };
  const chat = new LinkChat(stub, { emit: () => {}, kind: 'hermes' });
  const h = await chat.history({ agentKey: 'default', sessionKey: 's1' });
  assert.ok(JSON.stringify(h.messages).includes('What it wrote'));
  await chat.history({ agentKey: 'default', sessionKey: 's1' });
  assert.equal(calls.history, 1);
  st.revision = 2;
  await Promise.all([1, 2, 3].map(() => chat.history({ agentKey: 'default', sessionKey: 's1' })));
  assert.equal(calls.history, 2);
  const now = Date.now(), m = mock.method(Date, 'now', () => now + 3 * 60 * 1000);
  try { await chat.history({ agentKey: 'default', sessionKey: 's1' }); } finally { m.mock.restore(); }
  assert.equal(calls.history, 3);
  await chat.sessions({ agentKey: 'default', limit: 500 });
  await chat.sessions({ agentKey: 'default' });
  assert.deepEqual(calls.limits, [100, 100]);
});
