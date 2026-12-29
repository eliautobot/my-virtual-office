// The Agent PC's file service (app/provider-layer/server/providers/pc-files.js and each provider's pc-files.js) against the real
// programs: a file of any kind inside and outside the agent's folder is opened, told from a changed one, edited, protected from a
// save over someone else's change, and gone when it is gone; credentials stay closed. Each program runs with an empty home of its
// own: no account, no cost, nothing of the person's touched, no message ever sent to a model.
//
// Tests what is installed (OPENCODE_BIN / CODEX_BIN / OPENCLAW_BIN / HERMES_BIN, else on the PATH) and says what it skipped.
// Run: node tests/test_pl_pc_files_lab.mjs [opencode codex openclaw hermes]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), layer = path.join(here, '..', 'app', 'provider-layer', 'server', 'providers');
const LAB = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vo-pcfiles-lab-'));
process.env.VO_PROVIDER_DATA = path.join(LAB, 'office');
fs.mkdirSync(process.env.VO_PROVIDER_DATA);
const at = f => import(pathToFileURL(path.join(layer, f)).href);
const { PcFiles, pcFiles } = await at('pc-files.js');
const only = process.argv.slice(2), sha = b => createHash('sha256').update(b).digest('hex'), sleep = ms => new Promise(r => setTimeout(r, ms));
const bin = (env, name) => [process.env[env], ...String(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, name)), path.join(os.homedir(), '.local/bin', name)].filter(Boolean).find(c => { try { fs.accessSync(c, fs.constants.X_OK); return true; } catch { return false; } });
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const procs = new Set();
const start = (cmd, args, o) => { const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true, ...o }); p.log = ''; for (const s of [p.stdout, p.stderr]) s?.on('data', d => { p.log += d; }); procs.add(p); return p; };
const end = p => { procs.delete(p); try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } };
const code = c => e => { assert.equal(e.code, c, e.code + ': ' + e.message); return true; };
let failed = 0; const said = [];

/** The same expectations for every program. call(op, params): one file call; dir: a folder of the agent's, out: one outside it. */
async function expectations(name, { call, dir, out, outside = 'opens', save = true, saveOutside = true, big = true, hidden = true, list = true }) {
  const step = async (what, fn) => { try { await fn(); } catch (e) { failed++; console.log('  FAILED ' + name + ': ' + what + '\n    ' + (e.message || e)); return; } said.push(name + ': ' + what); };
  const put = (d, n, b) => { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), b); return path.join(d, n); };
  const files = { 'notes.md': '# Hello\nä ö 漢字\n', 'no extension': 'plain words\n', 'pic.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
    'report.docx': Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(900, 7)]), 'song.mp3': Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5000, 9)]), 'paper.pdf': '%PDF-1.4\n%%EOF\n', 'empty.txt': '' };
  for (const [where, d, how] of [['in its folder', dir, 'opens'], ['outside its folder', out, outside]]) {
    for (const [n, b] of Object.entries(files)) await step(n + ' ' + where + (how === 'opens' ? ' opens byte for byte' : ' is refused with a reason'), async () => {
      const f = put(d, 'any/' + n, b), wait = call('open', { path: f, here: how === 'office' ? [f] : [] });
      if (how === 'refused') return assert.rejects(wait, e => /outside|unsupported/.test(e.code) && e.message.length > 20);
      const r = await wait;
      assert.equal(sha(fs.readFileSync(r.file)), sha(Buffer.from(b)));
      assert.equal(r.size, Buffer.from(b).length); assert.equal(r.version, sha(Buffer.from(b))); assert.equal(r.name, n);
      assert.equal(fs.statSync(r.file).mode & 0o077, 0, 'the copy is private');
    });
  }
  if (big) await step('a text of 3 MB opens', async () => { const f = put(dir, 'big.log', 'line of text\n'.repeat(240000)); const r = await call('open', { path: f }); assert.equal(sha(fs.readFileSync(r.file)), sha(fs.readFileSync(f)));
    fs.appendFileSync(f, 'more\n'); await sleep(2100); const s = await call('open', { path: f }); assert.equal(s.version, sha(fs.readFileSync(f)), 'its change is seen'); });
  await step('a relative path is the agent\'s', async () => { put(dir, 'sub/rel.txt', 'rel'); assert.equal(fs.readFileSync((await call('open', { path: 'sub/rel.txt', cwd: dir })).file, 'utf8'), 'rel'); });
  await step('a change by the agent is seen', async () => {
    const f = put(dir, 'live.txt', 'one'), a = await call('open', { path: f }); fs.writeFileSync(f, 'two, longer'); await sleep(2100);
    const b = await call('open', { path: f }); assert.equal(fs.readFileSync(b.file, 'utf8'), 'two, longer'); assert.notEqual(a.version, b.version);
    fs.rmSync(f); await sleep(2100); const c = await call('open', { path: f }); assert.equal(c.gone, true); assert.equal(c.writable, false); assert.equal(fs.readFileSync(c.file, 'utf8'), 'two, longer');
  });
  await step('a file that is not there', () => assert.rejects(call('open', { path: path.join(dir, 'never.txt') }), code('not_found')));
  await step('a folder is no file', () => assert.rejects(call('open', { path: dir }), e => /is_folder|not_found|outside|bad_request/.test(e.code)));
  await step('credentials stay closed', async () => {
    for (const n of ['.env', 'id_rsa', 'server.pem', 'credentials.json', '.ssh/config']) { const f = put(dir, 'c/' + n, 'SECRET=1'); await assert.rejects(call('open', { path: f, here: [f] }), code('protected')); await assert.rejects(call('stat', { path: f }), code('protected')); }
    const f = put(dir, 'c/harmless.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n'); await assert.rejects(call('open', { path: f }), code('protected'));
    if (hidden) { put(dir, '.config/app/settings.toml', 'a=1'); assert.equal((await call('open', { path: path.join(dir, '.config/app/settings.toml') })).size, 3); }
  });
  for (const [where, d, can] of save ? [['in its folder', dir, true], ['outside its folder', out, saveOutside]] : []) {
    await step('a text ' + where + (can ? ' is saved' : ' is not saved'), async () => {
      const f = put(d, 'edit.txt', 'first\r\nsecond\r\n'); fs.chmodSync(f, 0o640);
      const o = await call('open', { path: f, here: can === 'office' ? [f] : [] });
      assert.equal(o.writable, !!can, o.why);
      if (!can) { assert.ok(o.why); await assert.rejects(call('save', { path: f, content: 'x', version: o.version }), code('read_only')); return; }
      const s = await call('save', { path: f, content: 'first\nsecond, changed ä\n', version: o.version, here: can === 'office' ? [f] : [] });
      assert.equal(fs.readFileSync(f, 'utf8'), 'first\r\nsecond, changed ä\r\n', 'its own line ends stay'); assert.equal(s.version, sha(fs.readFileSync(f)));
      assert.equal(fs.statSync(f).mode & 0o777, 0o640, 'its mode stays');
      fs.writeFileSync(f, 'the agent was faster'); await assert.rejects(call('save', { path: f, content: 'mine', version: s.version, here: can === 'office' ? [f] : [] }), code('conflict')); assert.equal(fs.readFileSync(f, 'utf8'), 'the agent was faster');
      assert.deepEqual(fs.readdirSync(path.dirname(f)).filter(x => /tmp$/.test(x)), [], 'nothing left behind');
    });
  }
  if (list) await step('its folder is listed, without credentials', async () => { const r = await call('list', { path: '' }); const names = r.entries.map(e => e.name); assert.ok(names.includes('any') && names.includes('edit.txt'), names.join()); const c = await call('list', { path: path.join(dir, 'c') }); assert.deepEqual(c.entries.map(e => e.name), ['harmless.txt']); });
}

const LABS = {
  async opencode() {
    const OPENCODE = bin('OPENCODE_BIN', 'opencode'); if (!OPENCODE) return 'no opencode program';
    const HOME = path.join(LAB, 'oc-home'), WORK = path.join(LAB, 'oc work'), OUT = path.join(LAB, 'oc-outside'); for (const d of [HOME, WORK, OUT]) fs.mkdirSync(d, { recursive: true });
    const env = { HOME, PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
    execFileSync('git', ['init', '-q', WORK], { env }); fs.writeFileSync(WORK + '/seed.txt', 'seed');
    const port = await freePort(), p = start(OPENCODE, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], { env, cwd: WORK });
    let pass = ''; for (let i = 0; i < 100 && !(pass = /server password (\S+)/.exec(p.log)?.[1] || ''); i++) await sleep(200);
    const { default: adapter } = await at('opencode/adapter.js'); adapter.attach({ emit() {} });
    const conn = access => ({ connectionId: access === 'full' ? '1' : '2', label: 'OpenCode', allowPrivate: true, config: { url: 'http://127.0.0.1:' + port + '/', folder: WORK, access }, secrets: { password: pass, secret: pass } });
    const call = (op, params, access = 'full') => adapter.pcFiles({ ...conn(access), agentKey: 'build', op, params });
    try {
      await expectations('OpenCode', { call, dir: WORK, out: OUT, outside: 'office', saveOutside: 'office' });
      const f = path.join(WORK, 'edit.txt'), o = await call('open', { path: f }, 'chat'); assert.equal(o.writable, false); assert.match(o.why, /Chat only/);
      await assert.rejects(call('save', { path: f, content: 'x', version: o.version }, 'chat'), code('read_only')); said.push('OpenCode: nothing is saved on a chat-only connection');
      const alone = path.join(OUT, 'alone.txt'); fs.writeFileSync(alone, 'x'); await assert.rejects(call('open', { path: alone }), code('outside')); said.push('OpenCode: outside its folder nothing is opened without the office seeing the same file');
    } finally { await adapter.shutdown(); end(p); }
  },
  async codex() {
    const CODEX = bin('CODEX_BIN', 'codex'); if (!CODEX) return 'no codex program';
    const HOME = path.join(LAB, 'cx-home'), WORK = path.join(LAB, 'cx work'), OUT = path.join(LAB, 'cx-outside'); for (const d of [HOME, WORK, OUT]) fs.mkdirSync(d, { recursive: true });
    const p = start(CODEX, ['app-server'], { env: { PATH: process.env.PATH, HOME, CODEX_HOME: HOME }, cwd: HOME });
    let buf = '', id = 0; const wait = new Map();
    p.stdout.on('data', d => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l), w = wait.get(m.id); if (w) { wait.delete(m.id); m.error ? w[1](Object.assign(new Error(m.error.message), { code: 'provider_error' })) : w[0](m.result); } } catch { /* not for us */ } } });
    const request = (method, params) => new Promise((ok, no) => { const n = ++id; wait.set(n, [ok, no]); p.stdin.write(JSON.stringify({ id: n, method, params }) + '\n'); });
    const link = { request, whenConnected: async () => {} };
    try {
      await request('initialize', { clientInfo: { name: 'vo', title: 'vo', version: '1' }, capabilities: { experimentalApi: true } }); p.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
      const { CodexSource } = await at('codex/pc-files.js');
      await expectations('Codex', { call: (op, params) => pcFiles().call('cx', new CodexSource(link, { root: WORK, config: {} }), op, params), dir: WORK, out: OUT });
    } finally { end(p); }
  },
  async openclaw() {
    const OPENCLAW = bin('OPENCLAW_BIN', 'openclaw'); if (!OPENCLAW) return 'no openclaw program';
    const HOME = path.join(LAB, 'claw-home'), STATE = path.join(HOME, '.openclaw'), OUT = path.join(LAB, 'claw-outside'); for (const d of [STATE, OUT]) fs.mkdirSync(d, { recursive: true });
    const WORK = path.join(STATE, 'workspace'), port = await freePort(), token = 'lab-' + Math.random().toString(36).slice(2);
    fs.mkdirSync(WORK); fs.writeFileSync(path.join(WORK, 'AGENTS.md'), '# Lab\n');
    fs.writeFileSync(path.join(STATE, 'openclaw.json'), JSON.stringify({ gateway: { mode: 'local', port, bind: 'loopback', auth: { mode: 'token', token } }, agents: { defaults: { workspace: WORK, skipBootstrap: true } } }));
    const env = { HOME, OPENCLAW_STATE_DIR: STATE, OPENCLAW_CONFIG_PATH: path.join(STATE, 'openclaw.json'), PATH: [path.dirname(process.execPath), path.dirname(OPENCLAW), '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8', OPENCLAW_SKIP_CHANNELS: '1', OPENCLAW_SKIP_CRON: '1' };
    const p = start(OPENCLAW, ['gateway', 'run', '--port', String(port)], { env, cwd: HOME });
    const { default: adapter } = await at('openclaw/adapter.js'), kept = {}; let last = null;
    adapter.attach({ emit: e => { if (e.type === 'provider.status') last = e; }, persist: (_id, f, v) => { kept[f] = v; } });
    const conn = (id, access) => ({ connectionId: id, label: 'OpenClaw', allowPrivate: true, config: { url: 'ws://127.0.0.1:' + port, auth: 'token', access }, secrets: { token, ...kept } });
    try {
      for (let i = 0; i < 120 && !(await new Promise(r => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }).on('error', () => r(false)); })); i++) await sleep(500);
      let up; for (let i = 0; i < 40 && last?.state !== 'connected'; i++) { up = await adapter.connect(conn('1', 'full')).catch(e => e); await sleep(500);
        if (last?.state === 'pairing') { const id = last.requestId || ''; execFileSync(OPENCLAW, ['devices', 'approve', ...(id ? [id] : ['--latest'])], { env, encoding: 'utf8', timeout: 60000 }); } }
      if (last?.state !== 'connected') throw new Error('the lab gateway did not connect: ' + JSON.stringify(last) + '\n' + p.log.slice(-1500));
      const key = 'agent:main:lab';
      execFileSync(OPENCLAW, ['gateway', 'call', 'sessions.create', '--params', JSON.stringify({ key, agentId: 'main' }), '--url', 'ws://127.0.0.1:' + port, '--token', token, '--json'], { env, encoding: 'utf8', timeout: 60000 });
      const call = (op, params, access = 'full') => adapter.pcFiles({ ...conn(access === 'full' ? '1' : '2', access), agentKey: 'main', sessionKey: key, op, params });
      await expectations('OpenClaw', { call, dir: WORK, out: OUT, saveOutside: 'office' });
      const f = path.join(OUT, 'far.txt'); fs.writeFileSync(f, 'elsewhere'); const o = await call('open', { path: f }); assert.equal(o.writable, false); assert.match(o.why, /workspace|take files back/); said.push('OpenClaw: a file outside the workspace the office does not see is read only, and says why');
      const g = await adapter.pcFiles({ ...conn('1', 'full'), agentKey: 'main', sessionKey: 'agent:main:gone', op: 'open', params: { path: path.join(WORK, 'AGENTS.md') } }); assert.equal(g.name, 'AGENTS.md'); said.push('OpenClaw: a file of a chat that is gone still opens');
    } finally { await adapter.shutdown(); end(p); }
  },
  async hermes() {
    const HERMES = bin('HERMES_BIN', 'hermes'); if (!HERMES) return 'no hermes program';
    const HOME = path.join(LAB, 'he-home'), WORK = path.join(LAB, 'he work'), OUT = path.join(LAB, 'he-outside'); for (const d of [HOME, WORK, OUT]) fs.mkdirSync(d, { recursive: true });
    const port = await freePort(), token = 'lab-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const p = start(HERMES, ['serve', '--port', String(port), '--skip-build', '--isolated'], { env: { HOME, HERMES_HOME: path.join(HOME, '.hermes'), HERMES_DASHBOARD_SESSION_TOKEN: token, TERMINAL_CWD: WORK, PATH: [path.dirname(HERMES), '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8' }, cwd: WORK });
    const { default: adapter } = await at('hermes/adapter.js'); let last = null; adapter.attach({ emit: e => { if (e.type === 'provider.status') last = e; }, persist() {} });
    const conn = access => ({ connectionId: access === 'full' ? '1' : '2', label: 'Hermes', allowPrivate: true, config: { url: 'http://127.0.0.1:' + port, auth: 'token', access }, secrets: { token } });
    const call = (op, params, access = 'full') => adapter.pcFiles({ ...conn(access), agentKey: 'default', op, params });
    try {
      for (let i = 0; i < 120 && !(await fetch('http://127.0.0.1:' + port + '/api/status').then(r => r.status < 500, () => false)); i++) await sleep(500);
      for (let i = 0; i < 60 && last?.state !== 'connected'; i++) { await adapter.connect(conn('full')).catch(() => {}); await sleep(500); }
      if (last?.state !== 'connected') throw new Error('the lab Hermes did not connect: ' + JSON.stringify(last) + '\n' + p.log.slice(-1500));
      await expectations('Hermes', { call: (op, params) => call(op, op === 'list' && !params.path ? { ...params, path: WORK } : params), dir: WORK, out: OUT });
    } finally { await adapter.shutdown(); end(p); }
  },
};
for (const [name, lab] of Object.entries(LABS)) if (!only.length || only.includes(name)) {
  try { const skipped = await lab(); if (skipped) console.log('SKIP ' + name + ': ' + skipped); } catch (e) { failed++; console.log('  FAILED ' + name + ': ' + (e.stack || e)); }
}
for (const p of procs) end(p);
fs.rmSync(LAB, { recursive: true, force: true });
console.log((failed ? 'FAILED ' + failed + ', ' : '') + 'ok ' + said.length + ' checks');
process.exit(failed ? 1 : 0);
