// The Codex adapter against a real Codex app server (app/provider-layer/server/providers/codex/): every chat-window control
// end to end — a new chat, streaming, reasoning, a command step, an approval allowed and one denied, a file change, Codex's
// goal as the progress card, a question in Plan mode, Stop, steering into a running turn, Codex's own queue, a failed turn,
// the thread's record (steps, reasoning, a steered message), rename, branch, rewind, archive, delete, files on Codex's
// machine, attachments, /compact, five chats at once, permission presets — over the WebSocket transport with a capability
// token (and a wrong token refused), then the "this computer" control socket. Codex runs with an isolated home whose model
// provider is tests/fixtures/codex/mock-responses.mjs: no account, no cost, nothing of the person's own Codex touched.
//
// Needs Codex 0.163 or newer: CODEX_BIN, else codex on the PATH, else ~/.codex/packages/standalone/current/bin/codex.
// Skips when there is none. Run: node tests/test_pl_codex_lab.mjs
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ADAPTER = pathToFileURL(path.join(here, '..', 'app', 'provider-layer', 'server', 'providers', 'codex', 'adapter.js')).href;
const LINK = pathToFileURL(path.join(here, '..', 'app', 'provider-layer', 'server', 'providers', 'codex', 'link.js')).href;
const MOCK = path.join(here, 'fixtures', 'codex', 'mock-responses.mjs');
const { olderThan, versionOf, MIN_VERSION } = await import(LINK);
const skip = why => { console.log(`SKIP test_pl_codex_lab: ${why}`); process.exit(0); };

function findCodex() {
  const list = [process.env.CODEX_BIN, ...String(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'codex')), path.join(os.homedir(), '.codex/packages/standalone/current/bin/codex')];
  for (const c of list.filter(Boolean)) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ } }
  return null;
}
const CODEX = findCodex();
if (!CODEX) skip('no codex program found (set CODEX_BIN)');
const version = versionOf(execFileSync(CODEX, ['--version'], { encoding: 'utf8' }));
if (!version || olderThan(version, MIN_VERSION)) skip(`codex ${version} is older than ${MIN_VERSION}`);

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const LAB = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-codex-lab-'));
const HOME = path.join(LAB, 'home'), WORK = path.join(LAB, 'work');
fs.mkdirSync(HOME); fs.mkdirSync(WORK);
const mockPort = await freePort(), wsPort = await freePort();
fs.writeFileSync(path.join(HOME, 'config.toml'), `model = "gpt-5.6-luna"\nmodel_provider = "mock"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n
[model_providers.mock]\nname = "Mock"\nbase_url = "http://127.0.0.1:${mockPort}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n
[projects."${WORK}"]\ntrust_level = "trusted"\n`);
const TOKEN = 'lab-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
fs.writeFileSync(path.join(LAB, 'token'), TOKEN, { mode: 0o600 });
const procs = [];
const start = (cmd, args, env) => { const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], detached: false }); procs.push(p); return p; };
const cleanup = () => { for (const p of procs) { try { p.kill('SIGTERM'); } catch { /* gone */ } } try { fs.rmSync(LAB, { recursive: true, force: true }); } catch { /* left */ } };
process.on('exit', cleanup);

start(process.execPath, [MOCK], { PORT: String(mockPort) });
const server = start(CODEX, ['app-server', '--listen', `ws://127.0.0.1:${wsPort}`, '--ws-auth', 'capability-token', '--ws-token-file', path.join(LAB, 'token')], { CODEX_HOME: HOME });
for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${wsPort}/readyz`); if (r.ok) break; } catch { /* starting */ } await sleep(250); }

const a = (await import(ADAPTER)).default;
const listeners = new Set();
a.attach({ emit: e => { for (const l of listeners) l(e); }, persist: () => {} });
const P = { connectionId: '901', config: { mode: 'websocket', url: `ws://127.0.0.1:${wsPort}`, access: 'full', folder: WORK }, secrets: { token: TOKEN }, allowPrivate: true };
const results = [];
const check = (name, cond, detail = '') => { results.push(!!cond); console.log(`${cond ? 'ok' : 'not ok'} - ${name}${!cond && detail ? ` — ${String(detail).slice(0, 300)}` : ''}`); };
let rid = 0;
const waitRun = (runId, ms, onEv) => new Promise(res => {
  const evs = [];
  const t = setTimeout(() => { listeners.delete(l); res({ evs, end: null }); }, ms);
  const l = e => { if (e.runId !== runId) return; evs.push(e); onEv && onEv(e); if (e.type === 'run.end') { clearTimeout(t); listeners.delete(l); res({ evs, end: e }); } };
  listeners.add(l);
});
async function run(input, extra = {}, { ms = 40000, onEv = null, conn = P } = {}) {
  const runId = `lab${++rid}`;
  const w = waitRun(runId, ms, onEv);
  const out = await a.run({ ...conn, runId, agent: 'prov-901-main', agentKey: 'main', sessionKey: extra.sessionKey || '@new', input, attachments: extra.attachments || [], ...extra });
  return { ...(await w), runId, sessionKey: out.sessionKey };
}
const gone = f => { try { fs.unlinkSync(f); } catch { /* none */ } };

try {
  const t = await a.test(P);
  check('connects over WebSocket with the capability token', t.ok, JSON.stringify(t));
  const bad = await a.test({ ...P, connectionId: '902', secrets: { token: 'wrong' } });
  check('a wrong token is refused, with the reason', !bad.ok && bad.code === 'auth_rejected', JSON.stringify(bad));
  await a.forget({ connectionId: '902' });

  let r = await run('MOCK say hello from the office');
  check('a new chat answers, streamed', r.end?.status === 'ok' && r.end.text === 'hello from the office' && r.evs.filter(e => e.type === 'run.delta').length >= 2, JSON.stringify(r.end));
  check('the context meter', r.evs.some(e => e.type === 'usage.update' && e.size > 0));
  const S = r.sessionKey;
  {
    // (an agent's default model and thinking level come with the first message of a new chat: server/agent-defaults.js)
    const m = await a.models({ ...P, agentKey: 'main' }), other = m.models.find(x => x.id !== m.default && x.effort?.length > 1), level = other?.effort.find(e => e.id !== other.effortDefault)?.id;
    r = await run('MOCK level', { model: other?.id, effort: level });
    check('a new chat starts with the model and thinking level it is given', !!level && r.end?.text === other.id + ' at ' + level, JSON.stringify([other?.id, level, r.end]));
    const kept = await run('MOCK level', { sessionKey: r.sessionKey });
    check('and keeps both', kept.end?.text === other.id + ' at ' + level, JSON.stringify(kept.end));
  }
  r = await run('MOCK think', { sessionKey: S });
  check('reasoning streams as thinking', r.evs.some(e => e.type === 'run.delta' && e.thinking) && r.end?.thinking);
  r = await run('MOCK goal Ship the office fix', { sessionKey: S });
  const goal = r.evs.find(e => e.type === 'plan.update');
  check('Codex\'s goal is the progress card', goal?.title === 'Goal' && goal.steps[0]?.step === 'Ship the office fix', JSON.stringify(goal));
  r = await run('MOCK shell echo lab-shell-ok', { sessionKey: S });
  const te = r.evs.find(e => e.type === 'tool.end');
  check('a command is a step, its output and exit code', te?.ok && te.exitCode === 0 && /lab-shell-ok/.test(te.text), JSON.stringify(te));
  const outside = path.join(LAB, 'outside.txt');
  let seen = null;
  r = await run(`MOCK escalate touch ${outside}`, { sessionKey: S }, { onEv: e => { if (e.type === 'approval.requested' && !seen) { seen = e; a.approve({ ...P, runId: e.runId, approvalId: e.approvalId, approved: true, decision: 'allow-once' }); } } });
  check('an approval card for a command outside the sandbox; allowed once, it runs', seen?.options.includes('deny') && fs.existsSync(outside) && r.end?.status === 'ok', JSON.stringify(seen));
  const outside2 = path.join(LAB, 'outside2.txt');
  seen = null;
  r = await run(`MOCK escalate touch ${outside2}`, { sessionKey: S }, { onEv: e => { if (e.type === 'approval.requested' && !seen) { seen = e; a.approve({ ...P, runId: e.runId, approvalId: e.approvalId, approved: false, decision: 'deny' }); } } });
  check('denied, it does not run', seen && !fs.existsSync(outside2) && r.end?.status === 'ok');
  const note = path.join(WORK, 'mock-note.txt');
  gone(note);
  r = await run(`MOCK patch ${note}`, { sessionKey: S }, { onEv: e => { if (e.type === 'approval.requested') a.approve({ ...P, runId: e.runId, approvalId: e.approvalId, approved: true, decision: 'allow-once' }); } });
  const fe = r.evs.find(e => e.type === 'tool.end' && e.name === 'fileChange');
  check('a file change is an edit step, and the file is there', fe?.ok && /mock-note\.txt/.test(fe.title) && fs.existsSync(note), JSON.stringify(fe));
  let q = null;
  r = await run('MOCK ask', { mode: 'plan' }, { onEv: e => { if (e.type === 'question.requested' && !q) { q = e; a.answer({ ...P, runId: e.runId, questionId: e.questionId, answers: { color: ['Blue'] } }); } } });
  check('Plan mode: Codex asks, the answer reaches it', q?.questions[0]?.options.length === 2 && /Blue/.test(r.end?.text || ''), JSON.stringify(r.end));
  let stopped = false;
  r = await run('MOCK slow 150', { sessionKey: S }, { onEv: e => { if (!stopped && e.type === 'run.delta' && e.text) { stopped = true; a.stop({ ...P, runId: e.runId }); } } });
  check('Stop interrupts the turn', r.end?.status === 'stopped', JSON.stringify(r.end));
  {
    const w1 = run('MOCK slow 120', { sessionKey: S });
    await sleep(800);
    const w2 = run('and also this', { sessionKey: S, queue: 'redirect' });
    const [x1, x2] = await Promise.all([w1, w2]);
    check('a message into the running turn (steer): its own run ends steered, the turn goes on', x2.end?.steered === true && x1.end?.status === 'ok', JSON.stringify([x1.end?.status, x2.end]));
  }
  {
    const w1 = run('MOCK slow 60', { sessionKey: S });
    await sleep(600);
    const w2 = run('MOCK say queued-ok', { sessionKey: S, queue: 'later' });
    const [x1, x2] = await Promise.all([w1, w2]);
    check('a message after it (Codex\'s queue): Codex starts it next', x1.end?.status === 'ok' && x2.end?.status === 'ok' && x2.end.text === 'queued-ok', JSON.stringify([x1.end?.status, x2.end]));
  }
  r = await run('MOCK fail', { sessionKey: S });
  check('a failed turn ends as an error with Codex\'s reason', r.end?.status === 'error' && r.end.error, JSON.stringify(r.end));
  const h = await a.history({ ...P, agentKey: 'main', sessionKey: S });
  check('the record: messages, a step with its output, reasoning, a steered message, the failure', h.messages.some(m => m.meta?.steps?.some(s => /lab-shell-ok/.test(s.output || '')))
    && h.messages.some(m => m.meta?.thinking) && h.messages.some(m => m.role === 'user' && m.meta?.steered) && h.messages.some(m => m.role === 'system' && m.status === 'failed'), '');
  check('the record brings the goal back as the progress card', h.plan?.steps?.[0]?.step === 'Ship the office fix', JSON.stringify(h.plan));
  await a.patchSession({ ...P, agentKey: 'main', sessionKey: S, label: 'Lab chat' });
  let ss = await a.sessions({ ...P, agentKey: 'main', limit: 50 });
  check('rename shows in Codex\'s list', ss.sessions.find(s => s.key === S)?.title === 'Lab chat');
  const br = await a.branch({ ...P, agentKey: 'main', sessionKey: S, count: 2 });
  const hb = await a.history({ ...P, agentKey: 'main', sessionKey: br.sessionKey });
  check('branch: a new chat with the first two turns', br.sessionKey !== S && hb.messages.filter(m => m.role === 'user' && !m.meta?.steered).length === 2);
  r = await run('MOCK say rewound-ok', { sessionKey: br.sessionKey, rewind: 1 });
  const hr = await a.history({ ...P, agentKey: 'main', sessionKey: br.sessionKey });
  check('rewind: going back to the second turn replaces it', r.end?.status === 'ok' && hr.messages.filter(m => m.role === 'user').length === 2 && hr.messages.at(-1).text === 'rewound-ok');
  await a.archive({ ...P, agentKey: 'main', sessionKey: br.sessionKey });
  ss = await a.sessions({ ...P, agentKey: 'main', limit: 50 });
  check('archive takes it out of the list', !ss.sessions.some(s => s.key === br.sessionKey));
  await a.files({ ...P, agentKey: 'main', op: 'write', params: { path: path.join(WORK, 'f.txt'), content: 'file api ok' } });
  const fr = await a.files({ ...P, agentKey: 'main', op: 'read', params: { path: path.join(WORK, 'f.txt') } });
  const fl = await a.files({ ...P, agentKey: 'main', op: 'list', params: {} });
  check('files on Codex\'s machine: write, read, list (the agent\'s folder)', Buffer.from(fr.content, 'base64').toString() === 'file api ok' && fl.path === WORK && fl.entries.some(e => e.name === 'f.txt'));
  const att = path.join(LAB, 'note.txt'); fs.writeFileSync(att, 'attached');
  r = await run('MOCK say got-it', { sessionKey: S, attachments: [{ name: 'note.txt', mime: 'text/plain', size: 8, path: att }] });
  check('an attachment is written beside Codex and sent', r.end?.status === 'ok' && fs.readdirSync(path.join(HOME, 'tmp', 'my-virtual-office', S)).length === 1);
  r = await run('/compact', { sessionKey: S });
  check('/compact runs Codex\'s compaction', r.end?.status === 'ok', JSON.stringify(r.end));
  const many = await Promise.all([1, 2, 3, 4, 5].map(i => run(`MOCK say parallel-${i}`)));
  check('five chats at once', many.every((x, i) => x.end?.text === `parallel-${i + 1}`));
  for (const x of many) await a.deleteSession({ ...P, agentKey: 'main', sessionKey: x.sessionKey });
  ss = await a.sessions({ ...P, agentKey: 'main', limit: 50 });
  check('delete removes them from Codex', !many.some(x => ss.sessions.some(s => s.key === x.sessionKey)));
  const pm = await a.permissions({ ...P, agentKey: 'main', sessionKey: S });
  await a.patchSession({ ...P, agentKey: 'main', sessionKey: S, permissions: 'read-only' });
  const pm2 = await a.permissions({ ...P, agentKey: 'main', sessionKey: S });
  check('permission presets from Codex\'s profiles; one set sticks', pm.options.some(o => o.id === 'full' && o.warn) && pm.mode && pm2.mode === 'read-only', JSON.stringify([pm.mode, pm2.mode]));

  // another of Codex's clients (its terminal app, say) on the same thread: what it does there is followed live
  {
    const { CodexLink } = await import(LINK);
    const other = new CodexLink({ connectionId: 'other', emit: () => {}, persist: () => {} });
    other.configure({ mode: 'websocket', url: `ws://127.0.0.1:${wsPort}` }, { token: TOKEN });
    await other.settle(10000);
    await a.watch({ ...P, agentKey: 'main', agent: 'prov-901-main', sessionKey: S, ms: 60000 });
    const seenOut = [];
    const l = e => { if (e.sessionKey === S && (e.outside || e.type === 'run.input' || (e.type === 'run.end' && seenOut.length))) seenOut.push(e); };
    listeners.add(l);
    await other.request('thread/resume', { threadId: S, excludeTurns: true });
    await other.request('turn/start', { threadId: S, input: [{ type: 'text', text: 'MOCK say from-another-client', text_elements: [] }] });
    for (let i = 0; i < 40 && !seenOut.some(e => e.type === 'run.end'); i++) await sleep(250);
    listeners.delete(l);
    await other.stop();
    check('a turn another Codex client starts in a chat open here is followed live, with its message',
      seenOut.some(e => e.type === 'run.start' && e.outside) && seenOut.some(e => e.type === 'run.input' && e.text === 'MOCK say from-another-client') && seenOut.some(e => e.type === 'run.end' && e.text === 'from-another-client'),
      JSON.stringify(seenOut.map(e => [e.type, e.text || e.input || ''])));
  }

  // "this computer": the same Codex home through its control socket
  await a.shutdown();
  server.kill('SIGTERM'); await sleep(800);
  start(CODEX, ['app-server', '--listen', 'unix://'], { CODEX_HOME: HOME });
  for (let i = 0; i < 60 && !fs.existsSync(path.join(HOME, 'app-server-control', 'app-server-control.sock')); i++) await sleep(250);
  const L = { connectionId: '903', config: { mode: 'local', home: HOME, start: false, access: 'full', folder: WORK }, secrets: {}, allowPrivate: true };
  a.attach({ emit: e => { for (const l of listeners) l(e); }, persist: () => {} });
  const tl = await a.test(L);
  check('"this computer": connects through Codex\'s control socket', tl.ok, JSON.stringify(tl));
  r = await run('MOCK say local-ok', {}, { conn: L });
  check('"this computer": a chat answers', r.end?.text === 'local-ok', JSON.stringify(r.end));
  const ls = await a.sessions({ ...L, agentKey: 'main', limit: 100 });
  check('"this computer": the chats made over WebSocket are there too (one Codex)', ls.sessions.some(s => s.key === S));
  await a.shutdown();
} catch (e) { check(`no error: ${e.message}`, false, e.stack); }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
cleanup();
process.exit(failed ? 1 : 0);
