// The Antigravity adapter against the real Antigravity CLI (app/provider-layer/server/providers/antigravity/): what is missing is
// said, sign-in with a key, chats, streaming, steps, approvals, questions, plans, files of every kind, Stop, a model that fails,
// helpers, models and modes, the record with its times, names, branches, the same chat used by another program in between, crashes,
// several chats at once, rest and waking, and all of it once more over SSH. The program runs with an empty home of its own and
// a model service that is tests/org/orglab/model.py: no account, no cost, nothing sent to Google, nothing of the person's touched.
//
// Needs the Antigravity CLI: AGY_BIN, else agy on the PATH or in ~/.local/bin. The SSH part needs sshd and sftp-server. Skips without.
// Run: node tests/test_pl_antigravity_lab.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), at = f => pathToFileURL(path.join(here, '..', 'app', 'provider-layer', 'server', 'providers', 'antigravity', f)).href;
const { MIN_VERSION, older } = await import(at('link.js')), { createAntigravityAdapter } = await import(at('adapter.js'));
const skip = why => { console.log('SKIP test_pl_antigravity_lab: ' + why); process.exit(0); };
const runs = c => { try { fs.accessSync(c, fs.constants.X_OK); return true; } catch { return false; } };
const AGY = [process.env.AGY_BIN, ...String(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'agy')), path.join(os.homedir(), '.local/bin/agy')].filter(Boolean).find(runs);
if (!AGY) skip('no agy program found (set AGY_BIN)');
// (a home with a space in its name: every path is written with care)
const LAB = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vo-agy-lab-')), HOME = path.join(LAB, 'my home'), WORK = path.join(LAB, 'my work');
for (const d of [HOME + '/.gemini/antigravity-cli', WORK, LAB + '/data']) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(WORK + '/hello.txt', 'hello there\n');
const version = /\d+\.\d+\.\d+/.exec(execFileSync(AGY, ['--version'], { encoding: 'utf8', env: { HOME, PATH: '/usr/bin:/bin' } }))?.[0] || '0.0.0';
if (older(version, MIN_VERSION)) skip('agy ' + version + ' is older than ' + MIN_VERSION);
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms)), T0 = Date.now(), KEY = 'lab-key-' + Math.random().toString(36).slice(2);
const modelPort = await freePort(), M = 'http://127.0.0.1:' + modelPort;
// (the program as this lab runs it: Google's address is the lab's, everything else has nowhere to go)
const program = (name, home) => { const p = path.join(LAB, name), q = s => "'" + s.replaceAll("'", "'\\''") + "'"; fs.writeFileSync(p, '#!/bin/sh\n' + (home ? 'export HOME=' + q(home) : 'case "$HOME" in ' + q(LAB) + '/*) ;; *) echo "not in the lab: $HOME" >&2; exit 97;; esac\n[ -z "$XDG_RUNTIME_DIR$DBUS_SESSION_BUS_ADDRESS" ] || exit 98\nexport') + ' GOOGLE_GEMINI_BASE_URL=' + M + '/gemini/grav AGY_CLI_DISABLE_AUTO_UPDATE=1 HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1\nunset DBUS_SESSION_BUS_ADDRESS\nif [ "$1" = acp ]; then exec ' + q(AGY) + ' "$@" --disable-telemetry; fi\nexec ' + q(AGY) + ' "$@"\n', { mode: 0o755 }); return p; };
const BIN = program('agy-lab', HOME), procs = new Set();
const start = (cmd, args, o = {}) => { const p = spawn(cmd, args, { stdio: 'ignore', detached: true, ...o }); procs.add(p); p.on('exit', () => procs.delete(p)); return p; };
process.on('exit', () => { for (const p of procs) try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } fs.rmSync(LAB, { recursive: true, force: true }); });
start('/usr/bin/python3', [path.join(here, 'org', 'orglab', 'model.py'), '--port', String(modelPort)]);
for (let i = 0; i < 100; i++) { try { if ((await fetch(M + '/lab/health')).ok) break; } catch { /* starting */ } await sleep(100); }

const listeners = new Set(), all = [], kept = [];
const make = () => { const x = createAntigravityAdapter({ root: LAB + '/data' }); x.attach({ emit: e => { all.push(e); for (const l of [...listeners]) l(e); }, persist: (...k) => kept.push(k) }); return x; };
let a = make();
const C = { connectionId: '901', label: 'Lab', config: { mode: 'local', home: HOME, binary: BIN, folder: WORK, access: 'full' }, secrets: { apiKey: KEY } };
let ok = 0, bad = 0, rid = 0;
const check = (name, cond, detail = '') => { if (cond) ok++; else bad++; console.log((cond ? 'ok' : 'not ok') + ' - ' + name + (cond ? '' : ' — ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900))); };
const refused = async p => { try { await p; return { code: null }; } catch (e) { return e; } };
const ask = (p, body) => fetch(M + p, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
const plan = (...steps) => ask('/lab/script', { worker: 'grav', steps: steps.map(s => typeof s === 'string' ? { say: s } : s), replace: true });
const asked = async () => (await (await fetch(M + '/lab/log?worker=grav&notes=1&after=0')).json()).rows;
const wait = (id, ms = 60000, onEv = null) => new Promise(done => { const evs = [], t = setTimeout(() => { listeners.delete(l); done({ evs, end: null }); }, ms); const l = e => { if (e.runId !== id) return; evs.push(e); onEv?.(e); if (e.type === 'run.end') { clearTimeout(t); listeners.delete(l); done({ evs, end: e }); } }; listeners.add(l); });
async function turn(input, extra = {}, onEv = null, ms) { const { conn = C, ...more } = extra, runId = 'lab' + ++rid, w = wait(runId, ms, onEv), out = await a.run({ ...conn, runId, agent: 'desk', agentKey: 'main', sessionKey: '@new', input, attachments: [], ...more }); return { ...await w, out, key: out.sessionKey }; }
const file = (name, mime, data) => { const p = path.join(LAB, name); fs.writeFileSync(p, data); return { id: name, name, mime, size: fs.statSync(p).size, path: p }; };
const command = (c, say) => ({ call: { name: 'run_command', arguments: { CommandLine: c, WaitMsBeforeAsync: 3000, toolSummary: 'Runs it' } }, say });
const answerAll = decision => { const seen = []; return Object.assign(e => { if (e.type === 'approval.requested') { seen.push(e); a.approve({ ...C, runId: e.runId, approvalId: e.approvalId, decision, approved: decision !== 'deny' }).catch(x => seen.push(x)); } }, { seen }); };
const history = (key, more = {}) => a.history({ ...C, agentKey: 'main', sessionKey: key, ...more });
const lastStep = r => r.evs.filter(e => e.type === 'tool.end').at(-1);

// ── small files of each kind ──
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const wav = () => { const n = 1600, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return b; };
const pdf = () => { const o = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 99 99]>>'], x = []; let b = '%PDF-1.4\n'; o.forEach((k, i) => { x.push(b.length); b += (i + 1) + ' 0 obj' + k + 'endobj\n'; }); const s = b.length; return b + 'xref\n0 4\n0000000000 65535 f \n' + x.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer<</Size 4/Root 1 0 R>>\nstartxref\n' + s + '\n%%EOF\n'; };

async function everyday(where) {
  await plan({ say: 'Hello from the lab.', delay_ms: 600, think: 'They greet me.' });
  let r = await turn('Say hello');
  const S = r.key;
  check(where + 'a new chat answers, streamed word by word, with its thoughts', r.end?.status === 'ok' && r.end.text.endsWith('Hello from the lab.') && r.evs.filter(e => e.type === 'run.delta' && e.text).map(e => e.text).join('') === r.end.text && r.evs.filter(e => e.type === 'run.delta' && e.text).length > 4 && /greet/.test(r.end.thinking || '') && r.evs[0].type === 'run.start', r.end);
  let yes = answerAll('allow-once');
  await plan(command('cat hello.txt', 'It says hello there.'));
  r = await turn('Read it', { sessionKey: S }, yes);
  check(where + 'a command waits for the person, runs once allowed, and is a step with its output', yes.seen[0]?.command === 'cat hello.txt' && yes.seen[0].options.join() === 'allow-once,deny' && lastStep(r)?.ok && lastStep(r).text.includes('hello there') && lastStep(r).exitCode === 0 && r.end?.text === 'It says hello there.', [yes.seen, lastStep(r), r.end]);
  const zip = file('plans.zip', 'application/zip', Buffer.from('504b0506' + '00'.repeat(18), 'hex')), pic = file('dot.png', 'image/png', PNG);
  await plan('Seen.');
  r = await turn('Look', { sessionKey: S, attachments: [pic, zip], canStageFiles: true });
  const got = (await asked()).at(-1), there = /"path":"([^"]*plans\.zip)"/.exec(got.whole)?.[1] || /@\[([^\]]*plans\.zip)\]/.exec(got.whole)?.[1];
  check(where + 'a picture goes with the message, a ZIP is put where its agent can open it', r.end?.text === 'Seen.' && r.out.fileDelivery?.native === 1 && r.out.fileDelivery.shared === 1 && got.images === 1 && there && fs.readFileSync(there).equals(fs.readFileSync(zip.path)), [r.end, r.out, got.whole]);
  return S;
}

try {
  console.log('Antigravity ' + version);
  // ── what is missing is said ──
  let t = await a.test({ ...C, connectionId: '902', secrets: {} }); await a.forget({ connectionId: '902' });
  check('not signed in: said, with what to do', !t.ok && t.code === 'auth_required' && /agy login/.test(t.fix), t);
  t = await a.test({ ...C, connectionId: '903', config: { ...C.config, folder: '/nowhere/at/all' } }); await a.forget({ connectionId: '903' });
  check('a folder that is not there is said, not used', !t.ok && t.code === 'bad_folder', t);
  t = await a.test({ ...C, connectionId: '904', config: { ...C.config, binary: '/nowhere/agy' } }); await a.forget({ connectionId: '904' });
  check('a program that is not there is said', !t.ok && t.code === 'agy_missing', t);
  t = await a.test({ ...C, connectionId: '905', config: { ...C.config, binary: '/bin/true' } }); await a.forget({ connectionId: '905' });
  check('a program that is something else is not taken for it', !t.ok, t);

  t = await a.connect(C);
  check('it connects and says where it works', t.state === 'connected' && t.version === version && t.detail === 'Works in ' + WORK, t);
  check('one agent, with the connection\'s name', JSON.stringify((await a.agents(C)).agents.map(x => [x.id, x.name])) === '[["main","Antigravity · Lab"]]');
  const m = await a.models({ ...C, agentKey: 'main' }), first = m.models.find(x => x.id === m.default), other = m.models.find(x => x.id !== m.default && x.effort?.some(e => e.id === 'low'));
  check('its own models, each with its thinking levels', m.models.length > 2 && first?.effort?.length > 1 && other && m.models.every(x => !/ \((Low|High)/.test(x.label)), m);
  const pm = await a.permissions({ ...C, agentKey: 'main', sessionKey: '@new' });
  check('its own permission modes, the careful one first', pm.mode === 'default' && pm.options.some(o => o.id === 'plan') && pm.options.find(o => o.id === 'accept-edits')?.warn, pm);
  check('connecting leaves no chat there', (await a.sessions({ ...C, agentKey: 'main' })).sessions.length === 0);

  const S = await everyday('');
  check('what the answer took, the context meter, who works', all.some(e => e.type === 'run.end' && e.model === m.default && e.tokensIn > 0) && all.some(e => e.type === 'usage.update' && e.size > 1000) && all.some(e => e.type === 'agent.activity' && e.active && e.keys.includes(S)) && all.findLast(e => e.type === 'agent.activity').active === false);
  const no = answerAll('deny');
  await plan(command('touch never.txt', 'x'), 'I am still here.');
  let r = await turn('Make a file', { sessionKey: S }, no);
  check('denied, it does not run, and the turn ends there', !fs.existsSync(WORK + '/never.txt') && no.seen.length === 1 && r.end?.status === 'stopped' && lastStep(r)?.ok === false, r.end);
  r = await turn('And now', { sessionKey: S });
  check('... and the chat goes on', r.end?.text === 'I am still here.', r.end);
  await plan({ calls: [{ name: 'write_file', arguments: { Path: WORK + '/new.txt', Content: 'fresh\n' } }, { name: 'edit_file', arguments: { Path: WORK + '/new.txt', Target: 'fresh', Replacement: 'changed' } }], say: 'Written.' });
  r = await turn('Write', { sessionKey: S }, answerAll('allow-once'));
  check('a changed file shows what changed', r.end?.text === 'Written.' && fs.readFileSync(WORK + '/new.txt', 'utf8') === 'changed\n' && /- fresh\n\+ changed/.test(lastStep(r)?.text), lastStep(r));
  await plan({ call: { name: 'ask_question', arguments: { questions: [{ question: 'Which colour?', options: ['Red', 'Blue'] }, { question: 'What else?', options: ['A', 'B'], is_multi_select: true }] } }, say: 'Thanks.' });
  let q = null;
  r = await turn('Ask me', { sessionKey: S }, e => { if (e.type === 'question.requested') { q = e; a.answer({ ...C, runId: e.runId, questionId: e.questionId, answers: { q1: ['Blue'], q2: ['A', 'Green'] } }); } });
  check('its questions with their choices, and the answers reach it', q?.questions.map(x => x.question + ':' + x.options.map(o => o.label).join('/') + ':' + x.multiSelect + ':' + x.other).join() === 'Which colour?:Red/Blue:false:true,What else?:A/B:true:true' && /A1: Blue\\nA2: A, Green/.test((await asked()).at(-1).result) && r.evs.some(e => e.type === 'question.resolved' && e.status === 'answered'), [q, (await asked()).at(-1).result]);
  await plan({ call: { name: 'ask_question', arguments: { questions: [{ question: 'Really?', options: ['Yes', 'No'] }] } }, say: 'Fine.' });
  r = await turn('Ask again', { sessionKey: S }, e => { if (e.type === 'question.requested') a.answer({ ...C, runId: e.runId, questionId: e.questionId, cancel: true }); });
  check('... or it goes on without one', r.end?.text === 'Fine.' && r.evs.some(e => e.type === 'question.resolved' && e.status === 'cancelled'), r.end);
  await plan({ call: { name: 'update_steps', arguments: { steps: [{ title: 'Measure', status: 'done' }, { title: 'Cut', status: 'in_progress' }] } }, say: 'Planned.' });
  r = await turn('Plan it', { sessionKey: S });
  check('its list of steps is the plan', JSON.stringify(r.evs.findLast(e => e.type === 'plan.update')?.steps) === JSON.stringify([{ step: 'Measure', status: 'completed' }, { step: 'Cut', status: 'in_progress' }]), r.evs.filter(e => e.type === 'plan.update'));

  // ── files ──
  const sound = file('beep.wav', 'audio/wav', wav()), page = file('page.pdf', 'application/pdf', pdf()), text = file('note.csv', 'text/csv', 'gate;eight o clock\n'), zip = file('more.zip', 'application/zip', Buffer.from('504b0506' + '00'.repeat(18), 'hex'));
  await plan('Heard and read.');
  r = await turn('Listen', { sessionKey: S, attachments: [sound, page] });
  check('sound and PDF go with the message', r.end?.text === 'Heard and read.' && (await asked()).at(-1).kinds.sort().join() === 'application/pdf,audio/wav', (await asked()).at(-1).kinds);
  await plan('A note.');
  r = await turn('Read this', { sessionKey: S, attachments: [text] });
  check('a text is read out to it by someone who may not put files there', r.end?.text === 'A note.' && (await asked()).at(-1).whole.includes('eight o clock') && r.out.fileDelivery?.shared === 0, (await asked()).at(-1).whole);
  let count = (await asked()).length, e = await refused(turn('Open it', { sessionKey: S, attachments: [zip] }));
  check('... a ZIP is refused before anything is sent', e.code === 'unsupported_file' && /more\.zip/.test(e.message) && (await asked()).length === count, e);
  e = await refused(turn('Read it', { sessionKey: S, attachments: [file('broken.pdf', 'application/pdf', '%PDF-1.4 cut off')] }));
  check('a broken PDF is refused with the reason, and nothing was sent', e.code === 'unsupported_file' && /PDF/.test(e.message) && (await asked()).length === count, e);

  await plan('Looked at.');
  r = await turn('Watch', { sessionKey: S, attachments: [file('walk.mp4', 'video/mp4', 'no real film')], canStageFiles: true });
  check('... with the right to put files there, one it refuses in a message is put into its folder instead', r.end?.text === 'Looked at.' && r.out.fileDelivery?.native === 0 && r.out.fileDelivery.shared === 1 && /walk\.mp4/.test((await asked()).at(-1).whole), [r.end, r.out]);

  // ── Stop, failures, helpers ──
  await plan({ say: 'Too late.', delay_ms: 20000 }, 'After.');
  let once = true;
  r = await turn('Take your time', { sessionKey: S }, x => { if (once && x.type === 'run.delta' && x.text) { once = false; a.stop({ ...C, runId: x.runId }); } });
  check('Stop ends the answer', r.end?.status === 'stopped' && !/Too late/.test(r.end.text), r.end);
  await plan(command('cat hello.txt', 'x'));
  r = await turn('Ask first', { sessionKey: S }, x => { if (x.type === 'approval.requested') a.stop({ ...C, runId: x.runId }); });
  check('Stop while it waits for the person withdraws the question', r.end?.status === 'stopped' && r.evs.some(x => x.type === 'approval.resolved' && x.decision === 'cancelled'), r.end);
  await plan({ status: 401, error: 'UNAUTHENTICATED' }, 'Back again.');
  r = await turn('Fail please', { sessionKey: S });
  check('a model that refuses: the turn ends as an error with the reason', r.end?.status === 'error' && /fails on purpose/.test(r.end.error) && !/⚠/.test(r.end.text), r.end);
  r = await turn('Once more', { sessionKey: S });
  check('... and the next message works', r.end?.text === 'Back again.', r.end);
  await plan({ call: { name: 'invoke_subagent', arguments: { Prompt: 'HELPER look', Role: 'Looker', TypeName: 'research' } }, say: 'I sent a helper.' }, { when: 'HELPER', ...command('uname', 'It is Linux.') });
  let yes = answerAll('allow-once');
  r = await turn('Use a helper', { sessionKey: S }, yes, 90000);
  check('what a helper asks is asked in the chat, and the turn lasts until it is done', yes.seen[0]?.command === 'uname' && r.end?.status === 'ok' && /I sent a helper/.test(r.end.text) && r.evs.indexOf(r.end) > r.evs.findIndex(x => x.type === 'approval.resolved'), [yes.seen, r.end]);

  // ── models, modes, instructions ──
  e = await refused(turn('x', { model: 'nope' }));
  check('a model that is not there is refused before a chat is made', e.code === 'bad_model', e);
  await plan('One.', 'Two.', 'Three.');
  r = await turn('With another', { model: other.id, effort: 'low', permissions: 'plan', project: { instructions: 'SPEAK LIKE A SAILOR' } });
  const P2 = r.key; await ask('/lab/watch', { words: ['SPEAK LIKE A SAILOR'] });
  check('the model chosen answers', r.end?.model === other.id && (await a.permissions({ ...C, agentKey: 'main', sessionKey: P2 })).mode === 'plan', r.end);
  await a.patchSession({ ...C, agentKey: 'main', sessionKey: P2, permissions: 'default' });
  r = await turn('Still it', { sessionKey: P2, project: { instructions: 'SPEAK LIKE A SAILOR' } });
  check('... and stays the chat\'s, as do the project\'s instructions, in a chat opened again', r.end?.model === other.id && (await asked()).at(-1).saw.length === 1, [r.end, (await asked()).at(-1).saw]);
  r = await turn('Without', { sessionKey: P2 });
  check('... which go when the chat leaves the project', (await asked()).at(-1).saw.length === 0, (await asked()).at(-1).saw);

  // ── the record ──
  const h = await history(S, { historyPage: { limit: 400 } }), users = h.messages.filter(x => x.role === 'user');
  check('the record: who said what and when, steps, thoughts, a failure', users[0].text === 'Say hello' && users.every(x => x.ts > T0 && x.ts < Date.now()) && h.messages[1].meta.thinking && h.messages.some(x => x.meta?.steps?.some(s => s.output.includes('hello there'))) && h.messages.some(x => x.status === 'error' && /fails on purpose/.test(x.text)) && users.some(x => x.text === 'Look') && h.running === false && h.messages.filter(x => x.role === 'assistant').every(x => x.ts), h.messages.map(x => [x.role, x.text, x.ts]));
  const pages = []; let cursor = null;
  do { const p = await history(S, { historyPage: { limit: 7, before: cursor } }); pages.push(p.messages.map(x => x.text)); cursor = p.historyPage.next; } while (cursor && pages.length < 30);
  check('... page by page, whole and once', pages.length > 3 && JSON.stringify([...pages].reverse().flat()) === JSON.stringify(h.messages.map(x => x.text)), pages.map(p => p.length));
  await a.patchSession({ ...C, agentKey: 'main', sessionKey: S, label: 'Lab chat' });
  const br = await a.branch({ ...C, agentKey: 'main', sessionKey: S });
  const names = () => a.sessions({ ...C, agentKey: 'main' }).then(x => x.sessions.map(s => s.title));
  check('a name given here, and a copy of the whole chat', (await names()).includes('Lab chat') && (await names()).includes('Lab chat (copy)') && (await history(br.sessionKey)).messages.length === h.messages.length, await names());
  await a.deleteSession({ ...C, agentKey: 'main', sessionKey: br.sessionKey });
  check('removed here it is gone from the list, and is not opened again', !(await names()).includes('Lab chat (copy)') && (await refused(history(br.sessionKey))).code === 'not_found');
  e = await refused(turn('Hello?', { sessionKey: '11111111-1111-4111-8111-111111111111' }));
  check('a chat that is not there is said to be gone', e.code === 'not_found', e);

  // ── another program in the same chat ──
  const other2 = createAntigravityAdapter({ root: LAB + '/data2' }); other2.attach({ emit: x => all.push(x), persist() {} });
  await plan('Typed in the terminal.', 'I know what was said there.');
  const outside = new Promise(done => { other2.attach({ emit: x => { if (x.type === 'run.end') done(x); }, persist() {} }); });
  await other2.run({ ...C, runId: 'other', agent: 'x', agentKey: 'main', sessionKey: S, input: 'From elsewhere', attachments: [] }); await outside; await other2.shutdown();
  r = await turn('And here', { sessionKey: S });
  const after = (await history(S)).messages.slice(-4).map(x => x.text);
  check('the same chat used by another program in between: nothing is lost or written over', after.join('|') === 'From elsewhere|Typed in the terminal.|And here|I know what was said there.', after);

  // ── crashes, rest, many at once ──
  await plan({ say: 'never', delay_ms: 20000 }, 'Good morning.');
  const kids = () => execFileSync('/bin/sh', ['-c', 'pgrep -f "[a]cp --process-per-session --disable-telemetry" | while read p; do tr "\\0" "\\n" < /proc/$p/environ 2>/dev/null | grep -qx "HOME=' + HOME + '" && echo $p; done; true'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  once = true;
  r = await turn('And now it crashes', { sessionKey: S }, x => { if (once && x.type === 'run.delta' && x.text) { once = false; for (const p of kids()) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } });
  check('the program ends in the middle: said to be interrupted, never sent again', r.end?.status === 'interrupted' && (await asked()).filter(x => x.text === 'And now it crashes' && x.first).length === 1, r.end);
  for (let i = 0; i < 100 && (await a.status(C)).state !== 'connected'; i++) await sleep(100);
  r = await turn('Are you back?', { sessionKey: S });
  check('... it starts again by itself and the chat goes on', r.end?.text === 'Good morning.', r.end);
  await plan(...Array.from({ length: 5 }, () => ({ say: 'Together.', delay_ms: 800 })));
  const five = await Promise.all([1, 2, 3, 4, 5].map(i => turn('Chat ' + i)));
  check('five chats at once, each with its own answer', five.every(x => x.end?.text.endsWith('Together.')) && new Set(five.map(x => x.key)).size === 5, five.map(x => x.end));
  await plan({ say: 'First.', delay_ms: 1200 });
  const slow = turn('Slow one', { sessionKey: S }); await sleep(700);
  const mid = await history(S); e = await refused(turn('Too early', { sessionKey: S })); await slow;
  check('while it answers: the chat can be read, a second message is told to wait', mid.running && mid.messages.at(-1).text === 'Slow one' && e.code === 'busy', [mid.running, mid.messages.at(-1), e]);
  await a.shutdown(); await sleep(2600);
  check('nothing of it runs on after the office ends', kids().length === 0, kids());
  a = make();
  check('names, models and times are known again after a start', (await a.connect(C)).state === 'connected' && (await names()).includes('Lab chat') && (await history(S)).messages[0].ts > T0 && (await history(P2)).session.model === other.id);
  const talk = { ...C, connectionId: '906', config: { ...C.config, access: 'chat' } };
  await a.connect(talk);
  e = await refused(turn('x', { conn: talk, permissions: 'accept-edits' }));
  check('a chat-only connection never lets it work without asking', e.code === 'forbidden' && (await a.permissions({ ...talk, sessionKey: '@new' })).options.every(o => !o.warn), e);
  await a.forget({ connectionId: '906' });

  // ── over SSH ──
  if (runs('/usr/sbin/sshd') && runs('/usr/lib/openssh/sftp-server')) {
    const D = LAB + '/ssh', FAR = path.join(LAB, 'far home'), port = await freePort(); fs.mkdirSync(D); fs.mkdirSync(FAR + '/.gemini/antigravity-cli', { recursive: true }); fs.mkdirSync(FAR + '/site one'); fs.writeFileSync(FAR + '/site one/hello.txt', 'hello there\n');
    for (const k of ['host', 'user', 'stranger']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', D + '/' + k]);
    fs.copyFileSync(D + '/user.pub', D + '/allowed');
    const sshd = () => { fs.writeFileSync(D + '/config', ['Port ' + port, 'ListenAddress 127.0.0.1', 'HostKey ' + D + '/host', 'AuthorizedKeysFile ' + D + '/allowed', 'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'PidFile none', 'Subsystem sftp /usr/lib/openssh/sftp-server -d "' + FAR + '"'].join('\n')); return start('/usr/sbin/sshd', ['-D', '-f', D + '/config']); };
    let server = sshd(); await sleep(700);
    const far = program('agy-far', FAR), key = fs.readFileSync(D + '/user', 'utf8');
    const X = { connectionId: '910', label: 'Far', config: { mode: 'ssh', host: '127.0.0.1', port, user: os.userInfo().username, remoteBinary: far, folder: '~/site one', access: 'full' }, secrets: { apiKey: KEY, key } };
    t = await a.test({ ...X, connectionId: '911', secrets: { ...X.secrets, key: fs.readFileSync(D + '/stranger', 'utf8') } }); await a.forget({ connectionId: '911' });
    check('SSH: a key that computer does not know is said', t.code === 'auth_rejected', t);
    t = await a.test({ ...X, connectionId: '912', config: { ...X.config, folder: '/nowhere' } }); await a.forget({ connectionId: '912' });
    check('SSH: a folder that is not there is said', t.code === 'bad_folder', t);
    t = await a.connect(X);
    check('SSH: it connects, says where it works, and learns the computer\'s key', t.state === 'connected' && t.detail === 'Works in ' + FAR + '/site one on 127.0.0.1' && kept.some(k => k[0] === '910' && k[1] === 'hostKey' && /ed25519/.test(k[2])), [t, kept]);
    Object.assign(C, X, { secrets: { ...X.secrets, hostKey: kept.find(k => k[0] === '910')[2] } });
    const F = await everyday('SSH: ');
    check('SSH: the key stands in no command line', !fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)).some(p => { try { return fs.readFileSync('/proc/' + p + '/cmdline', 'utf8').includes(KEY); } catch { return false; } }));
    check('SSH: the ZIP lies in the office\'s own folder there', fs.readdirSync(FAR + '/.my-virtual-office/files').some(n => n.startsWith('MVO-files')) && !fs.readdirSync(FAR + '/site one').some(n => n.startsWith('MVO')));
    // another home folder there: another account, with its own chats, files and workspace (the program below takes its HOME from the office)
    const SECOND = FAR + '/second home', own = program('agy-any-home', null), filesOf = d => fs.existsSync(d + '/.my-virtual-office/files') ? fs.readdirSync(d + '/.my-virtual-office/files').sort().join() : '', before = filesOf(FAR);
    const Y = { ...X, connectionId: '913', label: 'Second', config: { ...X.config, remoteBinary: own, home: '~/second home', folder: '' } };
    t = await a.test(Y); await a.forget({ connectionId: '913' });
    check('SSH: a home folder that is not there is said', t.code === 'bad_folder' && t.error.includes('~/second home'), t);
    fs.mkdirSync(SECOND);
    t = await a.test({ ...Y, connectionId: '914', secrets: { key } }); await a.forget({ connectionId: '914' });
    check('SSH: ... nobody signed in there: what to run names that home', t.code === 'auth_required' && t.fix.includes("HOME='" + SECOND + "' agy login"), t);
    t = await a.connect(Y);
    check('SSH: ... it works in a folder of that home', t.state === 'connected' && t.detail === 'Works in ' + SECOND + '/.my-virtual-office/antigravity on 127.0.0.1', t);
    await plan('Second here.');
    r = await turn('Look', { conn: Y, attachments: [file('second.zip', 'application/zip', Buffer.from('504b0506' + '00'.repeat(18), 'hex'))], canStageFiles: true });
    check('SSH: ... its chat and the file sent to it are there, nothing of it in the account\'s own home', r.end?.text === 'Second here.' && filesOf(SECOND).startsWith('MVO-files') && filesOf(FAR) === before && fs.readdirSync(SECOND + '/.gemini/antigravity-cli/conversations').length > 0, [r.end, filesOf(SECOND), before]);
    check('SSH: ... and the other connection does not see that chat', !JSON.stringify(await a.sessions({ ...X, agentKey: 'main' })).includes(r.key) && JSON.stringify(await a.sessions({ ...Y, agentKey: 'main' })).includes(r.key));
    await a.disconnect(Y);
    await plan({ say: 'never', delay_ms: 20000 }, 'Back.');
    once = true;
    r = await turn('Then the line drops', { sessionKey: F }, x => { if (once && x.type === 'run.delta' && x.text) { once = false; execFileSync('/bin/sh', ['-c', 'pkill -KILL -f "[s]sh -T .*-p ' + port + ' " || true']); } });
    check('SSH: the line drops in the middle: said to be interrupted', r.end?.status === 'interrupted', r.end);
    for (let i = 0; i < 150 && (await a.status(X)).state !== 'connected'; i++) await sleep(100);
    r = await turn('Again', { sessionKey: F });
    check('... it connects again by itself and the chat goes on', r.end?.text === 'Back.', r.end);
    await a.disconnect(X); process.kill(-server.pid, 'SIGKILL'); fs.rmSync(D + '/host'); execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', D + '/host']); server = sshd(); await sleep(700);
    t = await a.test({ ...C });
    check('SSH: another computer at the same address is not trusted', t.code === 'host_key_changed', t);
  } else console.log('(no sshd here: the SSH part was not run)');
  const told = JSON.stringify(all);
  check('no key in anything it reports or keeps', !told.includes(KEY) && !told.includes('PRIVATE KEY') && !execFileSync('/bin/sh', ['-c', 'grep -rl "$0" "$1" || true', KEY, LAB + '/data'], { encoding: 'utf8' }));
} catch (e) { bad++; console.log('not ok - the test itself: ' + e.stack); }
await a.shutdown();
console.log((bad ? bad + ' failed, ' : 'all ') + ok + ' passed, ' + Math.round((Date.now() - T0) / 1000) + ' s');
process.exit(bad ? 1 : 0);
