// The OpenCode adapter against a real OpenCode server (app/provider-layer/server/providers/opencode/): sign-in, its agents and
// models, a new chat, streaming, steps, approvals, questions, plans, files the model takes and files it does not, Stop, a model
// that fails, the record page by page, rename, branch, archive, delete, commands, a helper that asks, a turn started by another
// client, a lost connection in the middle of a turn, several chats at once. OpenCode runs with an empty home of its own whose
// model provider is tests/org/orglab/model.py: no account, no cost, nothing of the person's own OpenCode touched.
//
// Needs OpenCode 2 (npm install @opencode/cli): OPENCODE_BIN, else opencode on the PATH. Skips when there is none.
// Run: node tests/test_pl_opencode_lab.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), at = f => pathToFileURL(path.join(here, '..', 'app', 'provider-layer', 'server', 'providers', 'opencode', f)).href;
const { MIN_VERSION, older } = await import(at('link.js'));
const skip = why => { console.log('SKIP test_pl_opencode_lab: ' + why); process.exit(0); };
const BIN = [process.env.OPENCODE_BIN, ...String(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'opencode'))].filter(Boolean).find(c => { try { fs.accessSync(c, fs.constants.X_OK); return true; } catch { return false; } });
if (!BIN) skip('no opencode program found (set OPENCODE_BIN)');
// (a project of its own: without one OpenCode takes the repository around the folder, all of it)
const LAB = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-opencode-lab-')), HOME = path.join(LAB, 'home'), WORK = fs.realpathSync(LAB) + '/work';
for (const d of [HOME + '/.config/opencode/command', WORK]) fs.mkdirSync(d, { recursive: true });
const env = { HOME, PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
execFileSync('git', ['init', '-q', WORK], { env });
const version = /\d+\.\d+\.\d+/.exec(execFileSync(BIN, ['--version'], { encoding: 'utf8', env }))?.[0] || '0.0.0';
if (older(version, MIN_VERSION)) skip('opencode ' + version + ' is older than ' + MIN_VERSION);
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms)), T0 = Date.now();
const [modelPort, realPort, port] = [await freePort(), await freePort(), await freePort()], M = 'http://127.0.0.1:' + modelPort, REAL = 'http://127.0.0.1:' + realPort;
const model = (name, takes) => ({ name, attachment: true, tool_call: true, reasoning: true, modalities: { input: ['text', ...takes], output: ['text'] }, limit: { context: 32000, output: 4000 } });
fs.writeFileSync(HOME + '/.config/opencode/opencode.json', JSON.stringify({ autoupdate: false, share: 'disabled', experimental: { todo: true }, model: 'lab/worker-opal', small_model: 'lab/small', permission: { bash: 'ask' },
  provider: { lab: { npm: '@ai-sdk/openai-compatible', name: 'Lab', options: { baseURL: M + '/v1', apiKey: 'x' }, models: { 'worker-opal': { ...model('Opal', ['image', 'pdf']), variants: { high: { reasoningEffort: 'high' } } }, 'worker-blind': model('Blind', []), small: model('Small', []) } } },
  agent: { reviewer: { description: 'Reviews what others made', mode: 'primary', prompt: 'You review.' }, hidden_helper: { description: 'x', mode: 'subagent', prompt: 'x' } } }));
fs.writeFileSync(HOME + '/.config/opencode/command/shout.md', '---\ndescription: Says it loudly\n---\nSay this loudly: $ARGUMENTS\n');
fs.writeFileSync(WORK + '/hello.txt', 'hello there\n');
const procs = new Set(), PASS = 'lab-' + Math.random().toString(36).slice(2);
const start = (cmd, args, o = {}) => { const p = spawn(cmd, args, { stdio: 'ignore', detached: true, ...o }); procs.add(p); p.on('exit', () => procs.delete(p)); return p; };
const end = p => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } };
process.on('exit', () => { for (const p of procs) end(p); fs.rmSync(LAB, { recursive: true, force: true }); });
start('/usr/bin/python3', [path.join(here, 'org', 'orglab', 'model.py'), '--port', String(modelPort)]);
const serve = async () => { const p = start(BIN, ['serve', '--port', String(realPort), '--hostname', '127.0.0.1'], { cwd: WORK, env: { ...env, OPENCODE_PASSWORD: PASS } }); for (let i = 0; i < 160; i++) { try { if ((await there('GET', '/api/info')).version) return p; } catch { /* starting */ } await sleep(250); } throw new Error('opencode serve did not start'); };
/** Another client of the same server. */
const there = async (method, p, body) => { const r = await fetch(REAL + p, { method, signal: AbortSignal.timeout(20000), headers: { connection: 'close', authorization: 'Basic ' + Buffer.from('opencode:' + PASS).toString('base64'), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = r.status === 204 ? null : await r.json(); return j && 'data' in j ? j.data : j; };
// (between the adapter and the server: a line that can be cut)
const sockets = new Set(); let cut = false;
net.createServer(c => { if (cut) return c.destroy(); const s = net.connect(realPort, '127.0.0.1'); sockets.add(c); for (const [x, y] of [[c, s], [s, c]]) { x.pipe(y); x.on('error', () => y.destroy()); x.on('close', () => { sockets.delete(c); y.destroy(); }); } }).listen(port, '127.0.0.1').unref();

const a = (await import(at('adapter.js'))).default, listeners = new Set(), all = [];
a.attach({ emit: e => { all.push(e); for (const l of [...listeners]) l(e); }, persist() {} });
const C = { connectionId: '901', label: 'Lab', config: { url: 'http://127.0.0.1:' + port, access: 'full' }, secrets: { secret: PASS }, allowPrivate: true };
let ok = 0, bad = 0, rid = 0;
const check = (name, cond, detail = '') => { if (cond) ok++; else bad++; console.log((cond ? 'ok' : 'not ok') + ' - ' + name + (cond ? '' : ' — ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700))); };
const refused = async p => { try { await p; return { code: null }; } catch (e) { return e; } };
const ask = (p, body) => fetch(M + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const plan = (...steps) => ask('/lab/script', { worker: 'opal', steps: steps.map(s => typeof s === 'string' ? { say: s } : s), replace: true });
const asked = async () => (await (await fetch(M + '/lab/log?worker=opal&notes=1&after=0')).json()).rows;
const wait = (id, ms = 60000, onEv = null) => new Promise(done => { const evs = [], t = setTimeout(() => { listeners.delete(l); done({ evs, end: null }); }, ms); const l = e => { if (e.runId !== id) return; evs.push(e); onEv?.(e); if (e.type === 'run.end') { clearTimeout(t); listeners.delete(l); done({ evs, end: e }); } }; listeners.add(l); });
async function turn(input, extra = {}, onEv = null, ms) { const { conn = C, ...more } = extra, runId = 'lab' + ++rid, w = wait(runId, ms, onEv), out = await a.run({ ...conn, runId, agent: 'desk', agentKey: 'build', sessionKey: '@new', input, attachments: [], ...more }); return { ...await w, out, key: out.sessionKey }; }
const file = (name, mime, data) => { const p = path.join(LAB, name); fs.writeFileSync(p, data); return { id: name, name, mime, size: fs.statSync(p).size, path: p }; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const bash = (command, say) => ({ call: { name: 'shell', arguments: { command, description: 'Runs it' } }, say });
const effort = v => v && v !== 'default';
const SUMMARY = ['## Objective', '- Try the office.', '', '## Requirements', '- (none)', '', '## Decisions', '- (none)', '', '## Work State', '### Completed', '- Everything asked', '', '### Active', '- (none)', '', '### Blocked', '- (none)', '', '## Next Move', '1. (none)', '', '## Relevant Files', '(none)', '', '## Important Context', '- (none)'].join('\n');
const answerAll = decision => { const seen = []; return Object.assign(e => { if (e.type === 'approval.requested') { seen.push(e); a.approve({ ...C, runId: e.runId, approvalId: e.approvalId, decision, approved: decision !== 'deny' }).catch(x => seen.push(x)); } }, { seen }); };

try {
  let server = await serve();
  console.log('OpenCode ' + version);
  const t = await a.connect(C);
  check('it connects with the password and says where it works', t.state === 'connected' && t.version === version && t.detail === 'Works in ' + WORK, t);
  const wrong = await a.test({ ...C, connectionId: '902', secrets: { secret: 'wrong' } }); await a.forget({ connectionId: '902' });
  check('a wrong password is refused, with what to do', !wrong.ok && wrong.code === 'unauthorized' && /OPENCODE_PASSWORD/.test(wrong.fix), wrong);
  const nowhere = await a.test({ ...C, connectionId: '903', config: { ...C.config, folder: '/nowhere/at/all' } }); await a.forget({ connectionId: '903' });
  check('a folder that is not there is said, not used', !nowhere.ok && nowhere.code === 'bad_folder', nowhere);
  const { agents, defaultId } = await a.agents(C);
  check('the agents a person can talk to there are agents of the office, the one it starts with first; helpers are not', defaultId === 'build' && agents.map(x => x.id + ':' + x.name).join() === 'build:OpenCode · Lab,plan:Plan,reviewer:Reviewer', agents);
  const m = await a.models({ ...C, agentKey: 'build' });
  check('its own models and thinking levels, and which one it uses', m.default === 'lab/worker-opal' && m.models.find(x => x.id === 'lab/worker-opal')?.effort?.some(e => e.id === 'high'), m);

  await plan({ say: 'Hello from Opal.', delay_ms: 600, think: 'They greet me.' });
  let r = await turn('Say hello');
  const S = r.key, words = r.evs.filter(e => e.type === 'run.delta' && e.text).map(e => e.text).join('');
  check('a new chat answers, streamed word by word, with its thoughts', r.end?.status === 'ok' && r.end.text.endsWith('Hello from Opal.') && words === r.end.text && r.evs.filter(e => e.type === 'run.delta' && e.text).length > 4 && /greet/.test(r.end.thinking || ''), r.end);
  check('what the answer took: model, tokens, the context meter', r.end?.model === 'lab/worker-opal' && r.end.tokensIn >= 1 && r.evs.some(e => e.type === 'usage.update' && e.size === 32000), r.end);
  check('who works is known while it does, and no longer after', all.some(e => e.type === 'agent.activity' && e.agentKey === 'build' && e.active && e.keys.includes(S)) && all.findLast(e => e.type === 'agent.activity').active === false);

  let yes = answerAll('allow-once');
  await plan(bash('cat hello.txt', 'It says hello there.'));
  r = await turn('Read it', { sessionKey: S }, yes);
  const te = r.evs.find(e => e.type === 'tool.end');
  check('a command waits for the person, runs once allowed, and is a step with its output', yes.seen[0]?.command === 'cat hello.txt' && yes.seen[0].options.join() === 'allow-once,allow-always,deny' && te?.ok && te.text === 'hello there\n' && te.exitCode === 0 && r.end?.text === 'It says hello there.', [yes.seen, te, r.end]);
  check('... in the order it happened', r.evs.findIndex(e => e.type === 'tool.start') < r.evs.findIndex(e => e.type === 'approval.requested') && r.evs.findIndex(e => e.type === 'approval.resolved' && e.decision === 'allow-once') < r.evs.indexOf(te));
  const no = answerAll('deny');
  await plan(bash('touch never.txt', 'I may not.'));
  r = await turn('Make a file', { sessionKey: S }, no);
  check('denied, it does not run, and the agent goes on knowing it', !fs.existsSync(WORK + '/never.txt') && no.seen.length === 1 && r.end?.status === 'ok' && r.end.text === 'I may not.' && r.evs.some(e => e.type === 'tool.end' && !e.ok), r.end);
  yes = answerAll('allow-always');
  await plan(bash('ls -1 hello.txt', 'One.'), bash('ls -1 hello.txt', 'Two.'));
  await turn('List', { sessionKey: S }, yes); r = await turn('List again', { sessionKey: S }, yes);
  check('allowed for good, it is not asked again', yes.seen.length === 1 && r.end?.text === 'Two.', [yes.seen, r.end]);

  await plan({ call: { name: 'question', arguments: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cold' }] }] } }, say: 'Thanks.' });
  let q = null;
  r = await turn('Ask me', { sessionKey: S }, e => { if (e.type === 'question.requested') { q = e; a.answer({ ...C, runId: e.runId, questionId: e.questionId, answers: { q0: ['Blue'] } }); } });
  check('a question with its choices, and the answer reaches the agent', q?.questions[0].options.map(o => o.label).join() === 'Red,Blue' && r.evs.some(e => e.type === 'question.resolved' && e.status === 'answered') && JSON.stringify(await there('GET', '/api/session/' + S + '/message')).includes('\\"Which colour?\\"=\\"Blue\\"'), [q, r.end]);
  await plan({ call: { name: 'todowrite', arguments: { todos: [{ content: 'Measure', status: 'completed', priority: 'high' }, { content: 'Cut', status: 'in_progress', priority: 'high' }] } }, say: 'Planned.' });
  r = await turn('Plan it', { sessionKey: S });
  check('its list of steps is the plan', JSON.stringify(r.evs.findLast(e => e.type === 'plan.update')?.steps) === JSON.stringify([{ step: 'Measure', status: 'completed' }, { step: 'Cut', status: 'in_progress' }]), r.evs.filter(e => e.type === 'plan.update'));

  const pic = file('dot.png', 'image/png', PNG), text = file('note.csv', 'text/csv', 'gate;eight o clock\n'), zip = file('plans.zip', 'application/zip', Buffer.from('504b0506' + '00'.repeat(18), 'hex')), film = file('walk.mp4', 'video/mp4', Buffer.alloc(4000, 7));
  await plan('Seen.', 'Still here.');
  r = await turn('Look at these', { sessionKey: S, attachments: [pic, text, zip, film], canStageFiles: true });
  const got = (await asked()).at(-1), note = /"path":"([^"]*plans\.zip)"/.exec(got.text)?.[1];
  check('files: the picture and the text go with the message, what the model cannot read is put into the project folder', r.end?.status === 'ok' && r.out.fileDelivery?.native === 2 && r.out.fileDelivery.shared === 2 && got.images === 1 && got.text.includes('eight o clock') && note?.startsWith(WORK + '/') && fs.readFileSync(note).equals(fs.readFileSync(zip.path)), [r.end, r.out, got]);
  r = await turn('And now?', { sessionKey: S });
  check('... and the chat goes on afterwards', r.end?.status === 'ok' && r.end.text === 'Still here.', r.end);
  const before = (await asked()).length;
  let e = await refused(turn('Watch', { sessionKey: S, attachments: [film] }));
  check('without the right to put files there it is refused before anything is sent', e.code === 'unsupported_file' && /walk\.mp4/.test(e.message) && (await asked()).length === before, e);
  const talk = { ...C, connectionId: '904', config: { ...C.config, access: 'chat' } };
  e = await refused(turn('Watch', { conn: talk, attachments: [film], canStageFiles: true })); await a.forget({ connectionId: '904' });
  check('... and with chat access too', e.code === 'unsupported_file' && (await asked()).length === before, e);
  const MB = 1024 * 1024, big = { id: 'big', name: 'big.bin', mime: 'application/octet-stream', size: 200 * MB, path: path.join(LAB, 'big.bin') };
  for (let i = 0; i < 200; i++) fs.appendFileSync(big.path, Buffer.alloc(MB, i));
  await plan('Got it.');
  globalThis.gc?.(); const rss = process.memoryUsage().rss; let peak = rss; const meter = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
  r = await turn('Keep this', { sessionKey: S, attachments: [big], canStageFiles: true }); clearInterval(meter);
  const kept = /"path":"([^"]*big\.bin)"/.exec((await asked()).at(-1).text)?.[1];
  check('a large file arrives whole, and is never held in memory', r.end?.text === 'Got it.' && kept && execFileSync('/usr/bin/cmp', [kept, big.path], { encoding: 'utf8' }) === '' && peak - rss < 120 * MB, [r.end, kept, (peak - rss) / MB]);
  e = await refused(turn('Look', { sessionKey: S, attachments: [pic], model: 'lab/worker-blind' }));
  check('a picture for a model that sees none is refused too', e.code === 'unsupported_file', e);

  await plan({ say: 'Too late.', delay_ms: 20000 });
  let began = Date.now();
  r = await turn('Take your time', { sessionKey: S }, x => { if (x.type === 'run.delta' && x.text && began) { began = 0; a.stop({ ...C, runId: x.runId }); } });
  check('Stop ends the answer', r.end?.status === 'stopped' && !/Too late/.test(r.end.text), r.end);
  await plan({ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 });
  began = 1;
  r = await turn('Try hard', { sessionKey: S }, x => { if (x.type === 'run.status' && /Trying again: the lab model fails/.test(x.phase) && began) { began = 0; a.stop({ ...C, runId: x.runId }); } });
  check('OpenCode tries a model again by itself: that is said, and Stop ends it', began === 0 && r.end?.status === 'stopped', r.end);
  await plan({ status: 401, error: 'authentication_error' });
  r = await turn('Fail please', { sessionKey: S });
  check('a model that refuses: the turn ends as an error with the reason', r.end?.status === 'error' && /fails on purpose/.test(r.end.error), r.end);
  await plan('Back again.');
  r = await turn('Once more', { sessionKey: S });
  check('... and the next message works', r.end?.text === 'Back again.', r.end);
  e = await refused(turn('x', { model: 'lab/nope' }));
  check('a model that is not there is refused before a chat is made', e.code === 'bad_model', e);

  const helper = (say, step) => [{ call: { name: 'subagent', arguments: { description: 'Look around', prompt: 'HELPER look', agent: 'general' } }, say }, { when: 'HELPER', ...step }, { say: 'It says Linux.', when: 'Linux[.]' }];
  await plan(...helper('I sent a helper.', bash('uname', 'Linux.')));
  yes = answerAll('allow-once');
  r = await turn('Use a helper', { sessionKey: S }, yes);
  check('what a helper asks is asked in the chat; the answer goes on with its result, its own words stay out', yes.seen[0]?.command === 'uname' && r.end?.status === 'ok' && r.end.text === 'I sent a helper.\n\nIt says Linux.' && all.some(x => x.type === 'agent.helpers' && x.children === 1) && all.findLast(x => x.type === 'agent.helpers').children === 0, [yes.seen, r.end]);
  check('... it is one answer in the record too, and the helper\'s chat is not one of the person\'s', (await a.history({ ...C, agentKey: 'build', sessionKey: S })).messages.at(-1).text === r.end?.text && (await a.sessions({ ...C, agentKey: 'build' })).sessions.map(s => s.key).join() === S);
  await plan(...helper('I sent another.', { say: 'Too late', delay_ms: 20000 }));
  let waits = false;
  r = await turn('Use a slow helper', { sessionKey: S }, x => { if (x.type === 'run.status' && /helper/.test(x.phase) && !waits) { waits = true; a.stop({ ...C, runId: x.runId }); } if (x.type === 'run.delta' && /another/.test(x.text || '')) setTimeout(() => { if (!waits) { waits = true; a.stop({ ...C, runId: x.runId }); } }, 1500); });
  check('Stop ends its helpers as well', r.end?.status === 'stopped' && Object.keys(await there('GET', '/api/session/active')).length === 0, [r.end, await there('GET', '/api/session/active')]);

  await plan('Aye.', 'Aye again.', 'Yes.');
  r = await turn('Who are you', { project: { instructions: 'Speak like a sailor.' } });
  const P = r.key, told = async () => (await there('GET', '/api/experimental/session/' + P + '/instructions/entries')).map(x => x.value).join();
  check('a project\'s instructions stand beside the conversation, not in the person\'s words', r.end?.text === 'Aye.' && await told() === 'Speak like a sailor.' && (await a.history({ ...C, agentKey: 'build', sessionKey: P })).messages.map(x => x.role + ':' + x.text).join() === 'user:Who are you,assistant:Aye.', await told());
  await turn('And now', { sessionKey: P, project: { instructions: 'Speak like a pirate.' } }); const second = await told();
  await turn('And then', { sessionKey: P }); const third = await told();
  check('... they change with the project, and go when the chat leaves it', second === 'Speak like a pirate.' && third === '', [second, third]);
  await plan('One.', 'Two.', 'Three.');
  await turn('With thought', { sessionKey: P, model: 'lab/worker-opal', effort: 'high' }); const m1 = (await there('GET', '/api/session/' + P)).model;
  await turn('Same', { sessionKey: P }); const m2 = (await there('GET', '/api/session/' + P)).model;
  await turn('Other', { sessionKey: P, model: 'lab/worker-blind' }); const m3 = (await there('GET', '/api/session/' + P)).model;
  check('the model and thinking level chosen are the chat\'s, there too, until others are chosen', m1?.id === 'worker-opal' && m1.variant === 'high' && m2?.variant === 'high' && m3?.id === 'worker-blind' && !effort(m3.variant), [m1, m2, m3]);
  await a.deleteSession({ ...C, agentKey: 'build', sessionKey: P });

  const cmds = (await a.commands({ ...C, agentKey: 'build' })).commands.map(c => c.name);
  await plan('LOUD.');
  r = await turn('/shout good morning', { sessionKey: S });
  check('its own commands work', cmds[0] === 'compact' && cmds.includes('shout') && r.end?.text === 'LOUD.' && (await asked()).at(-1).text.includes('Say this loudly: good morning'), [cmds, r.end]);

  let h = await a.history({ ...C, agentKey: 'build', sessionKey: S, historyPage: { limit: 60 } });
  const users = h.messages.filter(x => x.role === 'user');
  check('the record: who said what, steps with output, thoughts, a failure, a stopped answer', users[0].text === 'Say hello' && h.messages[1].meta.thinking && h.messages.some(x => x.meta?.steps?.some(s => s.output === 'hello there\n')) && h.messages.some(x => x.status === 'error') && h.messages.some(x => x.status === 'stopped') && users.some(u => u.text === 'Look at these') && h.running === false, h.messages.map(x => [x.role, x.text, x.status]));
  await a.patchSession({ ...C, agentKey: 'build', sessionKey: S, label: 'Lab chat' });
  check('a new name is OpenCode\'s name', (await there('GET', '/api/session/' + S)).title === 'Lab chat' && (await a.sessions({ ...C, agentKey: 'build' })).sessions[0].title === 'Lab chat');
  const br = await a.branch({ ...C, agentKey: 'build', sessionKey: S, count: 2 }), hb = await a.history({ ...C, agentKey: 'build', sessionKey: br.sessionKey });
  check('a branch holds the chat up to that answer', br.sessionKey !== S && hb.messages.filter(x => x.role === 'user').map(x => x.text).join() === 'Say hello,Read it', hb.messages.map(x => x.text));
  await plan('Reviewed.');
  r = await turn('Look over it', { agentKey: 'reviewer' });
  check('each agent has its own chats', r.end?.text === 'Reviewed.' && (await a.sessions({ ...C, agentKey: 'reviewer' })).sessions.map(s => s.key).join() === r.key && !(await a.sessions({ ...C, agentKey: 'build' })).sessions.some(s => s.key === r.key) && (await refused(a.history({ ...C, agentKey: 'build', sessionKey: r.key }))).code === 'not_found');
  await a.archive({ ...C, agentKey: 'build', sessionKey: br.sessionKey });
  await a.deleteSession({ ...C, agentKey: 'reviewer', sessionKey: r.key, group: true });
  check('archived and deleted there too', (await there('GET', '/api/session/' + br.sessionKey)).time.archived > 0 && !(await there('GET', '/api/session')).some(s => s.id === r.key) && (await refused(a.deleteSession({ ...C, agentKey: 'reviewer', sessionKey: r.key }))).code === 'not_found');
  e = await refused(turn('Hello?', { agentKey: 'reviewer', sessionKey: r.key, expect: true }));
  check('a chat that is gone is said to be gone, nothing is sent elsewhere', e.code === 'not_found', e);

  for (const [what, count, size] of [['large', 70, 90000], ['many-part', 430, 200]]) {
    const long = (await there('POST', '/api/session', { agent: 'build', title: what, location: { directory: WORK } })).id, pages = [];
    await plan(...Array.from({ length: count }, () => 'k'));
    for (let i = 1; i <= count; i++) await there('POST', '/api/session/' + long + '/prompt', { text: 'm' + i + ' ' + 'x'.repeat(size), resume: i === count });
    for (let i = 0; i < 400 && (i < 2 || long in await there('GET', '/api/session/active')); i++) await sleep(150);
    let cursor = null;
    do { const p = await a.history({ ...C, agentKey: 'build', sessionKey: long, historyPage: { limit: 60, before: cursor } }); pages.push(p.messages.filter(x => x.role === 'user').map(x => x.text.split(' ')[0])); cursor = p.historyPage.next; } while (cursor && pages.length < 60);
    check('a ' + what + ' chat comes page by page, whole and once', pages.length > 1 && [...pages].reverse().flat().join() === Array.from({ length: count }, (_, i) => 'm' + (i + 1)).join(), pages.map(p => p.length));
  }

  await a.watch({ ...C, agentKey: 'build', agent: 'desk', sessionKey: S });
  await plan('From the terminal.');
  const seen = new Promise(done => { const l = x => { if (x.type === 'run.end' && x.sessionKey === S) { listeners.delete(l); done(x); } }; listeners.add(l); setTimeout(() => done(null), 30000); });
  await there('POST', '/api/session/' + S + '/prompt', { text: 'Typed elsewhere' });
  const out = await seen;
  check('a turn started in another OpenCode program is followed in an open chat', out?.text === 'From the terminal.' && all.some(x => x.type === 'run.start' && x.outside && x.sessionKey === S) && all.some(x => x.type === 'run.input' && x.text === 'Typed elsewhere'), out);
  await a.unwatch({ ...C, sessionKey: S });

  await plan({ say: 'You did not miss a word.', delay_ms: 5000 });
  let once = true;
  r = await turn('Slowly', { sessionKey: S }, x => { if (once && x.type === 'run.delta' && x.text) { once = false; cut = true; for (const s of sockets) s.destroy(); setTimeout(() => { cut = false; }, 2500); } });
  check('the line is cut in the middle: it connects again and has the whole answer, sent once', r.end?.status === 'ok' && r.end.text.endsWith('You did not miss a word.') && (await asked()).filter(x => x.text.includes('Slowly') && x.first).length === 1 && all.some(x => x.type === 'provider.status' && x.state === 'offline'), r.end);
  await plan({ say: 'never', delay_ms: 30000 });
  once = true;
  r = await turn('And now the server ends', { sessionKey: S }, x => { if (once && x.type === 'run.delta' && x.text) { once = false; end(server); setTimeout(async () => { server = await serve(); }, 500); } });
  check('the server ends in the middle: the turn is said to be interrupted, never sent again', r.end?.status === 'interrupted' && (await asked()).filter(x => x.text.includes('the server ends') && x.first).length === 1, r.end);
  await plan('Good morning.');
  r = await turn('Are you back?', { sessionKey: S });
  check('... and the chat goes on with the new one', r.end?.text === 'Good morning.', r.end);

  await plan(...Array.from({ length: 5 }, () => ({ say: 'Together.', delay_ms: 800 })));
  const five = await Promise.all([1, 2, 3, 4, 5].map(i => turn('Chat ' + i)));
  check('five chats at once, each with its own answer', five.every(x => x.end?.text.endsWith('Together.')) && new Set(five.map(x => x.key)).size === 5, five.map(x => x.end));
  await plan(SUMMARY, 'After.');
  r = await turn('/compact', { sessionKey: S }); const r2 = await turn('Still with me?', { sessionKey: S });
  check('/compact shortens the chat and it goes on', r.end?.status === 'ok' && r2.end?.text === 'After.' && (await a.history({ ...C, agentKey: 'build', sessionKey: S })).messages.some(x => x.status === 'compaction' && /shortened/.test(x.text)), [r.end, r2.end]);
  await plan('No summary.', 'Still none.', 'Goes on.');
  r = await turn('/compact', { sessionKey: S });
  check('... and says so when it could not', r.end?.status === 'error' && /could not shorten/.test(r.end.error), r.end);
  const past = http.createServer((q, res) => { const v = q.url.startsWith('/global/health'); res.writeHead(200, { 'content-type': v ? 'application/json' : 'text/html' }); res.end(v ? '{"healthy":true,"version":"1.19.6"}' : '<!doctype html>'); }).listen(0, '127.0.0.1'); await new Promise(d => past.once('listening', d));
  const v1 = await a.test({ ...C, connectionId: '905', config: { url: 'http://127.0.0.1:' + past.address().port } }); await a.forget({ connectionId: '905' }); past.close();
  check('OpenCode 1 is named, with the update it needs', v1.code === 'update_needed' && /1\.19\.6/.test(v1.error) && /OpenCode 2/.test(v1.fix), v1);
  const secret = JSON.stringify(all);
  check('no password in anything it reports', !secret.includes(PASS) && !secret.includes(Buffer.from('opencode:' + PASS).toString('base64')));
} catch (e) { bad++; console.log('not ok - the test itself: ' + e.stack); }
await a.shutdown();
console.log((bad ? bad + ' failed, ' : 'all ') + ok + ' passed, ' + Math.round((Date.now() - T0) / 1000) + ' s');
process.exit(bad ? 1 : 0);
