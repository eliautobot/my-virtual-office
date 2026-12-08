// Agent Providers > Add provider > Hermes > Find (POST /api/agent-providers/detect, the provider layer's route): the
// Hermes adapter probes each candidate's /api/status and keeps only a `hermes serve` status page (a version and
// auth_required), never another server or a dead address. (0.10's Python detect and its Desktop discovery are gone.)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const LAYER = path.resolve(here, '..', 'app', 'provider-layer');
if (!fs.existsSync(path.join(LAYER, 'node_modules'))) { console.log('SKIP test_pl_hermes_detect: run npm ci in app/provider-layer'); process.exit(0); }
const { default: adapter } = await import(path.join(LAYER, 'server', 'providers', 'hermes', 'adapter.js'));

function serve(answer) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(req.url === '/api/status' ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/api/status' ? answer : {}));
    }).listen(0, '127.0.0.1', () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}
const hermes = await serve({ version: '0.22.1', auth_required: true });
const other = await serve({ ok: true, name: 'not hermes' });
try {
  const out = await adapter.detect({ candidates: [other.url, hermes.url, 'http://127.0.0.1:9', 'ftp://x', 42, hermes.url] });
  assert.deepEqual(out, { found: [hermes.url] }, JSON.stringify(out));
  assert.deepEqual(await adapter.detect({}), { found: [] });
  const routes = fs.readFileSync(path.join(LAYER, 'server', 'provider-routes.mjs'), 'utf8');
  assert.match(routes, /method: 'POST', path: '\/api\/agent-providers\/detect', cap: 'connections\.manage'/, 'the route needs connections.manage');
  console.log('test_pl_hermes_detect: 3 checks passed');
} finally { hermes.s.close(); other.s.close(); }
