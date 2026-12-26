// "Lost connection" only when it is lost. A browser at phone size reaches a made-up office over one shared HTTP/2 connection
// (as through an HTTPS gateway) and a line with a speed, a delay and a switch:
//   - a gap of a moment, a voice recording or pictures on their way up, a long answer on its way down: no notice, and the
//     upload arrives, on a very slow line too (regular questions wait for it, or the browser would drop the connection)
//   - an office that is really gone: the notice within about ten seconds, and "Back online" after
// Nothing is written. Run: node tests/test_connection_slow.mjs   (PLAYWRIGHT_CORE_PATH, CHROME_PATH, openssl)
import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import http2 from 'node:http2'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import { findChrome, launch, loadPlaywright, makeOffice, skip, startOffice } from './test_org_visuals_lib.mjs';
const playwright = loadPlaywright(); if (!playwright || !findChrome()) skip('test_connection_slow', 'no browser');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-line-')); try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', dir + '/k.pem', '-out', dir + '/c.pem', '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' }); } catch { skip('test_connection_slow', 'no openssl'); }
process.on('uncaughtException', e => { if (/ECONN|EPIPE|premature|ERR_HTTP2|ERR_STREAM/i.test(String(e.code || e))) return; console.error(e); process.exit(1); });
let passed = 0; const pass = n => { passed++; console.log('[PASS] ' + n); };

// the line: one queue up, one down (bytes a second), shared by every connection
function line(port) { const st = { up: 1e9, down: 1e9, lat: 40, cut: false, upBusy: 0, downBusy: 0 }, socks = new Set();
  const pipe = (from, to, d) => from.on('data', b => { from.pause(); const now = Date.now(), k = d + 'Busy', at = Math.max(now, st[k]) + b.length / st[d] * 1000; st[k] = at; setTimeout(() => { if (!to.destroyed) to.write(b); }, at - now + st.lat); setTimeout(() => from.resume(), Math.max(0, at - now - 60)); });
  const s = net.createServer(c => { if (st.cut) return c.destroy(); const u = net.connect(port, '127.0.0.1'); socks.add(c); pipe(c, u, 'up'); pipe(u, c, 'down'); c.on('close', () => { socks.delete(c); u.end(); }); u.on('close', () => setTimeout(() => c.end(), st.lat + Math.max(0, st.downBusy - Date.now()))); c.on('error', () => u.destroy()); u.on('error', () => c.destroy()); });
  return new Promise(ok => s.listen(0, '127.0.0.1', () => ok({ port: s.address().port, st, cut() { st.cut = true; socks.forEach(c => c.destroy()); }, mend() { st.cut = false; }, close() { socks.forEach(c => c.destroy()); s.close(); } }))); }
// the HTTPS gateway: HTTP/2 to the browser, HTTP/1 to the office
function gateway(target) { const got = [], s = http2.createSecureServer({ key: fs.readFileSync(dir + '/k.pem'), cert: fs.readFileSync(dir + '/c.pem'), allowHTTP1: true, settings: { initialWindowSize: 1 << 20 } }); s.on('session', q => { try { q.setLocalWindowSize(1 << 20); } catch { /* closing */ } q.on('error', () => {}); }); s.on('sessionError', () => {});
  s.on('request', (q, r) => { const big = /^\/big\?kb=(\d+)/.exec(q.url); if (big) { r.writeHead(200, { 'content-type': 'application/octet-stream' }); return r.end(Buffer.alloc(big[1] * 1024, 7)); }
    if (q.url === '/upload') { let n = 0; q.on('data', b => { n += b.length; }); q.on('end', () => { got.push(n); r.writeHead(200); r.end('ok'); }); return; }
    const h = {}; for (const [k, v] of Object.entries(q.headers)) if (k[0] !== ':' && k !== 'host') h[k] = v; const u = http.request({ host: '127.0.0.1', port: target.port, path: q.url, method: q.method, headers: { ...h, host: target.host } }, a => { const o = {}; for (const [k, v] of Object.entries(a.headers)) if (!['connection', 'transfer-encoding', 'keep-alive'].includes(k)) o[k] = v; r.writeHead(a.statusCode, o); a.pipe(r); }); u.on('error', () => { try { r.writeHead(502); r.end(); } catch { /* gone */ } }); q.on('aborted', () => u.destroy()); q.pipe(u); });
  return new Promise(ok => s.listen(0, '127.0.0.1', () => ok({ port: s.address().port, got }))); }

const server = await startOffice(makeOffice({ n: 3, boards: false })), base = new URL(server.url), G = await gateway(base), browser = await launch(playwright, {});
const run = async (speed, act, ms) => { const L = await line(G.port), context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 412, height: 830 } }), page = await context.newPage();
  await context.addInitScript(() => { localStorage.setItem('vo-onboarding-done', '1'); localStorage.setItem('vo-display-prefs', JSON.stringify({ graphics: '2d' })); window.__ev = []; for (const n of ['vo:offline', 'vo:online']) window.addEventListener(n, () => __ev.push([n, Date.now()])); });
  await page.goto('https://127.0.0.1:' + L.port + '/', { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.VOConnection && typeof agents !== 'undefined' && agents.length, null, { timeout: 60000 }); await page.waitForTimeout(6000);   // (its regular questions have come round)
  Object.assign(L.st, speed); const t = Date.now(); await act(page, L); const end = t + ms; let up = null; page.on('console', m => { if (m.text() === 'arrived') up = Date.now(); });   // (no look into the page: it would count as a tap)
  while (Date.now() < end && !(up && Date.now() > up + 2500)) await new Promise(ok => setTimeout(ok, 250));
  const ev = (await page.evaluate(() => __ev)).map(([n, at]) => [n.slice(3), (at - t) / 1000]); await context.close(); L.close(); return { ev, done: up && (up - t) / 1000 }; };
const send = kb => p => p.evaluate(kb => { fetch('/upload', { method: 'POST', body: new Blob([new Uint8Array(kb * 1024)]) }).then(r => { if (r.ok) console.log('arrived'); }).catch(() => {}); }, kb);
const gap = ms => async (p, L) => { L.cut(); await p.evaluate(() => { fetch('/status').catch(() => {}); }); setTimeout(() => L.mend(), ms); };
try {
  const R = await Promise.all([run({}, gap(400), 7000), run({}, gap(2500), 9000), run({ up: 40e3, lat: 90 }, send(540), 40000), run({ up: 20e3, lat: 120 }, send(540), 60000), run({ down: 100e3, lat: 90 }, p => p.evaluate(() => { fetch('/big?kb=2500').then(r => r.arrayBuffer()).then(() => { console.log('arrived'); }); }), 50000), run({}, async (p, L) => { L.cut(); setTimeout(() => L.mend(), 18000); }, 30000)]);
  assert.deepEqual([R[0].ev, R[1].ev], [[], []]); pass('a gap of 0.4 s and one of 2.5 s: no notice');
  assert.deepEqual([R[2].ev, R[3].ev], [[], []]); assert.ok(R[2].done && R[2].done < 25, 'weak line ' + R[2].done); assert.ok(R[3].done && R[3].done < 45, 'very slow line ' + R[3].done); assert.ok(G.got.filter(n => n === 540 * 1024).length === 2, 'arrived once each: ' + G.got); pass('a voice recording on a weak line (' + R[2].done.toFixed(0) + ' s) and a very slow one (' + R[3].done.toFixed(0) + ' s): no notice, it arrives, once');
  assert.deepEqual(R[4].ev, []); assert.ok(R[4].done > 15, 'too fast to say anything: ' + R[4].done); pass('a long answer for ' + R[4].done.toFixed(0) + ' s: no notice');
  assert.deepEqual(R[5].ev.map(e => e[0]), ['offline', 'online']); assert.ok(R[5].ev[0][1] > 5 && R[5].ev[0][1] < 14, 'notice after ' + R[5].ev[0][1]); pass('the office is gone for 18 s: the notice after ' + R[5].ev[0][1].toFixed(0) + ' s, back online at ' + R[5].ev[1][1].toFixed(0) + ' s');
} finally { await browser.close(); await server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(passed + ' passed'); process.exit(0);
