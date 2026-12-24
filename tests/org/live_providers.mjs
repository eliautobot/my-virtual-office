// One agent of every provider in one group chat and one company (needs the integrated build and a lab started with
// ORG_LAB_PROVIDERS=1): the same questions put to all of them. Is a group's chat its own, apart from the person's and from
// another session? Does everybody still know what was said? Who gets which file, and was that said before? What does Stop do?
// What is left after a chat is deleted, or lost at the provider? Real programs: OpenClaw, Hermes (both ways), Codex, OpenCode,
// Antigravity, nanobot, MausBot. Stand-ins with the documented interfaces: Letta, Agent Zero, Paperclip, Claude Code.
// What the person does with a group goes through the page; what the agents were told is read from the scripted model.
//
// Run: tests/tools/org-lab.sh test providers      (pictures in $ORG_LAB_HOME/providers)
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome } from './orglab/chrome.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { ORG_URL, ORG_LAB_ROOT: ROOT, ORG_LAB_MODEL, ORG_LAB_HOME = '/tmp/mvo-org-qa' } = process.env;
if (!ORG_URL || !ROOT || !ORG_LAB_MODEL) { console.error('run this with tests/tools/org-lab.sh test providers'); process.exit(2); }
if (!/^http:\/\/127\.0\.0\.1:19\d\d\d$/.test(ORG_URL)) { console.error('refusing ' + ORG_URL + ': only a lab on this machine'); process.exit(2); }
const SHOTS = path.join(ORG_LAB_HOME, 'providers'); mkdirSync(SHOTS, { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms)), S = JSON.stringify;
let failed = 0, page;
async function check(name, body) {
  const began = Date.now();
  try { await body(); console.log('ok   ' + name + '  (' + Math.round((Date.now() - began) / 1000) + ' s)'); }
  catch (error) { failed++; console.log('FAIL ' + name + '\n     ' + String(error.stack || error).split('\n').slice(0, 6).join('\n     ')); await page?.picture(path.join(SHOTS, 'failed-' + failed + '.png')).catch(() => {}); }
}
function must(truth, words) { if (!truth) throw new Error(words); }
const same = (a, b, words) => must(S(a) === S(b), words + ': ' + S(a) + ' instead of ' + S(b));

const model = async (at, body) => (await fetch(ORG_LAB_MODEL + at, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: S(body) } : undefined)).json();
const says = (worker, step) => model('/lab/fallback', { worker, step: typeof step === 'string' ? { say: step } : step });
const seq = async () => Math.max(0, ...(await model('/lab/log')).rows.map(r => r.seq));
const notes = async (worker, after) => (await model('/lab/log?worker=' + worker + '&notes=1&after=' + after)).rows;
const org = async route => (await fetch(ORG_URL + '/api/org/' + route)).json();
const until = async (what, look, timeout = 60000) => { const end = Date.now() + timeout; for (;;) { const found = await look(); if (found) return found; must(Date.now() < end, what + ' did not happen in ' + timeout / 1000 + ' s'); await wait(300); } };
const ctl = (order, part) => execFileSync(path.join(HERE, '..', 'tools', 'org-lab.sh'), ['ctl', order, part], { encoding: 'utf8', timeout: 240000 });

// name, its worker in the scripted model, provider, what it takes, what Stop does in a chat it has answered in, whether a deleted chat goes there too
const CREW = [
  ['Main', 'main', 'openclaw', 'files', true, true], ['Astra', 'astra', 'hermes', 'files', true, true], ['Nova', 'nova', 'hermes', 'none', true, true],
  ['Dex', 'dex', 'codex', 'files', true, true], ['Nano', 'nano', 'nanobot', 'files', true, true], ['Maus', 'maus', 'mausbot', 'files', true, true],
  ['Letty', 'letty', 'letta', 'images', true, true], ['Zero', 'zero', 'agent-zero', 'files', 'late', true], ['Clara', 'clara', 'claude-code', 'documents', true, true],
  ['Opal', 'opal', 'opencode', 'model', true, true], ['Gravity', 'gravity', 'antigravity', 'files', true, false], ['Paper', 'paper', 'paperclip', 'files', true, false],
].map(([name, worker, kind, takes, stop, erase]) => ({ name, worker, kind, takes, stop, erase }));
const paper = CREW.at(-1), crew = CREW.slice(0, -1);         // (one keeps a single chat: it works in the company and is in no group)
const BRANCH = 'QA_EVERYBODY', A = 'ALPHA-' + process.pid, B = 'BETA-' + process.pid, OWN = 'PRIVATE-' + process.pid;

const AGY = path.join(ROOT, 'agy', 'home', '.gemini', 'antigravity-cli');

const chrome = await openChrome(ORG_LAB_HOME);
const HELP = "const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };"
  + 'const all = (css, words) => [...document.querySelectorAll(css)].filter((e) => seen(e) && (!words || (e.innerText || e.getAttribute("aria-label") || "").includes(words)));';
const has = (css, words = '', timeout = 20000) => page.until(css + ' ' + words, HELP + 'return all(' + S(css) + ',' + S(words) + ').length > 0', timeout);
const none = (css, words = '', timeout = 20000) => page.until('no ' + css + ' ' + words, HELP + 'return !all(' + S(css) + ',' + S(words) + ').length', timeout);
const texts = css => page.run(HELP + 'return all(' + S(css) + ').map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
const send = async text => { await page.tap('.cg-in'); await page.type(text); await page.key('Enter', 'Enter'); await has('.cg-thread .cw-msg.user', text.slice(0, 40)); };
/** The office's own routes, as its page calls them. */
const api = (route, body, method) => page.run('const { csrf } = await (await fetch("/api/pl/me")).json(); const r = await fetch(' + S(route) + ', ' + (body === undefined ? '{}' : '{ method: ' + S(method || 'POST')
  + ', headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify(' + S(body) + ') }') + '); return { status: r.status, body: await r.json().catch(() => null) }');
const post = async (route, body) => { const r = await page.run('try { return { ok: await VOOrg.client("office").post(' + S(route) + ', ' + S(body) + ', { rid: false }) } } catch (e) { return { code: e.code, message: e.message } }'); return r; };
let group;
const sessions = async () => (await org('groups/' + encodeURIComponent(group.key) + '/sessions')).sessions;
const said = async id => (await org('threads/' + id)).messages;
/** Everybody whose turn it was has had it. */
const quiet = async (timeout = 180000) => {
  await wait(500);
  await until('everybody to have answered', async () => !(await sessions()).some(s => s.turns.some(t => t.state === 'sending' || (t.state === 'queued' && !t.held))), timeout);
  const bad = (await sessions()).flatMap(s => s.turns.filter(t => t.state === 'failed' || t.state === 'uncertain').map(t => who(t.agent) + ': ' + t.error));
  must(!bad.length, 'not everybody could answer: ' + bad.join(' | '));
};
const who = key => CREW.find(c => c.key === key)?.name || key;
/** One message of the person in this agent's ordinary chat, and its answer. */
async function privately(c, text) {
  c.chat ||= (await api('/api/chat-sessions/create', { agent: c.lid, label: 'Mine' })).body.session.id;
  const r = await api('/api/providers/runs', { agent: c.lid, session: c.chat, input: text });
  must(r.status === 200, c.name + ' in its own chat: ' + S(r).slice(0, 300));
  return until(c.name + ' to answer in its own chat', async () => { const e = (await api('/api/providers/runs/events?run=' + r.body.runId + '&since=0')).body; const end = e.events?.map(x => x.event).find(x => x.type === 'run.end'); if (end) must(end.status === 'ok', c.name + ' in its own chat: ' + S(end).slice(0, 300)); return end; }, 90000);
}
const chatsOf = async c => (await api('/api/chat-sessions?agent=' + c.lid)).body.sessions;
/** The layer's rows of the chats it made for groups: what is left of them. */
function rowsBehind() {
  const find = dir => readdirSync(dir).flatMap(f => { const p = path.join(dir, f); return statSync(p).isDirectory() ? find(p) : /\.db$/.test(f) ? [p] : []; });
  for (const file of find(path.join(ROOT, 'office', 'data')).filter(f => !/org\.db$/.test(f))) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare("SELECT agent_id, label, native_key FROM chat_sessions WHERE kind = 'group' AND deleted IS NULL").all(); } catch { /* another one */ } finally { db.close(); }
  }
  throw new Error('no chat store found');
}
const standins = () => JSON.parse(readFileSync(path.join(ROOT, 'standins', 'state.json'), 'utf8'));
/** After a message to all in this session: what each one had before it when it answered. */
async function round(words, { sees, not }, first = '') {
  const from = await seq();
  await send(words); await quiet();
  const wrong = [];
  for (const c of crew) {
    const mine = await notes(c.worker, from), last = mine.at(-1);
    if (!last) { wrong.push(c.name + ' heard nothing'); continue; }
    if (sees && !last.saw.includes(sees)) wrong.push(c.name + ' does not know what was said');
    for (const word of not) if (mine.some(r => r.saw.includes(word))) wrong.push(c.name + ' knows ' + (word === OWN ? 'the person\'s own chat' : 'another session'));
    if (first !== '' && mine.some(r => r.text.includes('How this chat works')) !== first) wrong.push(c.name + (first ? ' was not told where it is' : ' was told everything again'));
  }
  must(!wrong.length, wrong.join(', '));
}

try {
  page = await chrome.page(ORG_URL, { width: 1400, height: 900 });
  await page.until('the office', 'return !!(window.voPL?.ready && window.VOOrg && window.agents?.length > 11)', 90000);
  await model('/lab/watch', { words: [A, B, OWN] });
  const labels = Object.fromEntries((await api('/api/connections')).body.connections.map(c => ['pl-' + c.id, c.label]));
  for (const row of (await (await fetch(ORG_URL + '/agents-list')).json()).agents) {
    const name = ['openclaw', 'claude-code'].includes(row.providerKind) || row.key === 'hermes-nova' ? row.name : labels[row.providerConnectionId];
    const c = CREW.find(x => x.name === name && x.kind === row.providerKind);
    if (c) c.key = row.key;
  }
  must(CREW.every(c => c.key), 'not in the office: ' + CREW.filter(c => !c.key).map(c => c.name));
  for (const c of CREW) { c.lid = await page.until(c.name, 'return voPL.layerIdFor(' + S(c.key) + ')'); await says(c.worker, c.name + ' says hello.'); }

  await check('everybody answers in its own chat', async () => { for (const c of CREW) { const end = await privately(c, 'This stays between us: ' + OWN); must(end.text.includes(c.name + ' says hello.'), c.name + ' said ' + S(end.text)); } });

  await check('the company: a branch of every provider, everybody finds its place, takes a job and finishes it', async () => {
    const seat = await page.run('const r = await fetch("/api/office-config"), config = await r.json(); config.branches = [...(config.branches || []).filter((b) => b.id !== ' + S(BRANCH) + '), { id: ' + S(BRANCH) + ', name: "Everybody", emoji: "🧪", color: "#2e9e5b" }];'
      + 'const mine = ' + S(CREW.map(c => ({ id: c.key, statusKey: c.key, name: c.name, role: c.name + ' role', emoji: '🙂', color: '#888888', gender: 'M', branch: BRANCH }))) + ';'
      + 'config.agents = [...(config.agents || []).filter((a) => !mine.some((m) => m.id === a.id)), ...mine];'
      + 'const saved = await fetch("/api/office-config", { method: "POST", headers: { "Content-Type": "application/json", ...(r.headers.get("X-VO-Rev") ? { "X-VO-Rev": r.headers.get("X-VO-Rev") } : {}) }, body: JSON.stringify(config) }); return saved.status');
    same(seat, 200, 'the branch was not saved');
    await until('the company to see the branch', async () => (await org('groups')).groups.some(g => g.key === 'branch:' + BRANCH && g.members.length === CREW.length));
    const limits = await post('settings', { limits: { wakesPerHour: 1000, wakesPerDay: 10000 } }); must(limits.ok, 'the limits: ' + S(limits));
    must((await post('branches/' + BRANCH, { lead: CREW[0].key, limits: { wakesPerHour: 500, wakesPerDay: 5000, turnsPerThread: 30, openJobs: 200, maxMinutesPerTurn: 5 } })).ok, 'the lead');
    const known = (await org('state')).members;                    // (the role the office tells each one: its provider's, or its own)
    for (const c of CREW) await model('/lab/script', { worker: c.worker, replace: true, steps: ['Main', CREW[0].key].map(lead => ({ when: 'confirm_orientation', say: 'Thank you.', actions: [{ do: 'confirm_orientation', code: '$CODE', role: known.find(m => m.agent === c.key).role, lead }] })) });
    must((await post('invites', { agents: CREW.map(c => c.key) })).ok, 'the invitations');
    const state = async () => (await org('state')).members.filter(m => CREW.some(c => c.key === m.agent));
    await until('everybody to be ready', async () => (await state()).every(m => m.state === 'ready'), 240000).catch(async e => { throw new Error(e.message + ': ' + (await state()).filter(m => m.state !== 'ready').map(m => who(m.agent) + ' ' + m.state + ' ' + S(m.orientation?.reason || '')).join(', ')); });
    for (const c of CREW) {
      await model('/lab/script', { worker: c.worker, replace: true, steps: [{ when: 'Count the pipes', say: 'Counted.', actions: [{ do: 'answer_work', job: '$JOB', answer: 'accept' }, { do: 'update_work', job: '$JOB', state: 'working' }, { do: 'update_work', job: '$JOB', state: 'done', result: c.name + ' counted 7.' }] }] });
      const r = await post('jobs', { to_agent: c.key, title: 'Count the pipes, ' + c.name, goal: 'How many are there?', done_when: 'There is a number' });
      must(r.ok, 'the job for ' + c.name + ': ' + S(r)); c.job = r.ok.job.id;
    }
    await until('every job to be done', async () => { const jobs = await Promise.all(CREW.map(c => org('jobs/' + c.job))); return jobs.every(j => (j.job || j).state === 'done') ; }, 240000)
      .catch(async e => { throw new Error(e.message + ': ' + (await Promise.all(CREW.map(async c => { const j = await org('jobs/' + c.job); return c.name + ' ' + (j.job || j).state; }))).join(', ')); });
    for (const c of CREW) await model('/lab/script', { worker: c.worker, replace: true, steps: [] });
    await page.go(ORG_URL); await page.until('the office', 'return !!(window.voPL?.ready && window.VOOrg && window.agents?.length > 11)', 90000);   // (saved past the page: it reads who sits where)
  });

  await check('who keeps one single chat cannot join a group: the window says why, and so does the office', async () => {
    same((await post('groups', { name: 'With Paper', members: [paper.key] })).code, 'one_chat', 'a group with it');
    await page.run('voPL.openGroup(' + S('branch:' + BRANCH) + ')'); await has('.cg-in'); await has('.cw-hello', 'Paper keeps one single chat, so it is not part of this.');
    await page.tap('.cg-who-b'); await has('.cg-m.is-out', 'Paper'); await has('.cg-m.is-out .cg-m-why', 'one single chat'); await page.picture(path.join(SHOTS, '1-who-is-here.png'));
    await page.key('Escape', 'Escape');
    await page.run("document.querySelector('.cw-max')?.getAttribute('aria-pressed') === 'true' || document.querySelector('.cw-max').click()"); await page.tap('.cg-create'); await has('.vo-bw-row.is-apart', 'Paper');
    await page.run(HELP + "const row = all('.vo-bw-row.is-apart')[0]; row.scrollIntoView({ block: 'center' }); row.click()"); await wait(300);
    same(await page.run(HELP + "const t = all('.vo-bw-row.is-apart')[0].querySelector('input'); return [t.disabled, t.checked]"), [true, false], 'its tick');
    await page.picture(path.join(SHOTS, '2-create.png'));
    await page.type('Everybody'); for (const c of crew) await page.run(HELP + 'all(".vo-bw-row").find((r) => r.querySelector("strong").textContent === ' + S(c.name) + ').click()');
    await page.tap('.vo-bw-foot .vo-btn--primary'); await none('#vo-branch-window');
    group = await until('the group', async () => (await org('groups')).groups.find(g => g.name === 'Everybody' && g.kind === 'group'));
    same(group.members.map(m => m.name).sort(), crew.map(c => c.name).sort(), 'who is in it');
    for (const c of crew) { const m = group.members.find(x => x.agent === c.key); same([m.why, m.can.takes, m.can.stop, m.can.erase], ['', c.takes, c.stop, c.erase], c.name + ' can'); }
    await has('.cg-who-n', '');
  });

  let one, two;
  await check('files: it is said beforehand who will not get which, and so it is', async () => {
    const kinds = [['plan.png', 'image/png'], ['notes.txt', 'text/plain', 'The gate opens at eight.'], ['walk.mp4', 'video/mp4', 'no real film']];
    await page.run('const files = []; for (const [name, type, words] of ' + S(kinds) + ") { if (words) { files.push(new File([words], name, { type })); continue; } const c = document.createElement('canvas'); c.width = 320; c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#2e9e5b'; x.fillRect(0, 0, 320, 200); files.push(new File([await new Promise((d) => c.toBlob(d, type))], name, { type })); }"
      + "const d = new DataTransfer(); files.forEach((f) => d.items.add(f)); const i = document.querySelector('.cg-main .cw-file'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true }))");
    await page.until('the files to be in the Library', "const all = [...document.querySelectorAll('.cg-main .cw-file-p')]; return all.length === 3 && all.every((e) => e.textContent === 'In MVO')");
    const told = (await texts('.cg-lacks'))[0] || '';
    for (const words of ['Nova will not get these files.', 'Letty will not get notes.txt and walk.mp4.', 'Clara will not get walk.mp4.'])
      must(words.split(' will')[0].split(' and ').every(n => told.includes(n)) && told.includes(words.split('will not get')[1]), 'said beforehand: ' + S(told) + ' lacks ' + words);
    await page.picture(path.join(SHOTS, '3-before-sending.png'));
    await round('Look at these, please. Our word is ' + A + '.', { sees: A, not: [OWN] }, true);
    one = (await sessions())[0].id;
    const lost = { none: ['notes.txt', 'plan.png', 'walk.mp4'], images: ['notes.txt', 'walk.mp4'], documents: ['walk.mp4'], files: [], model: [] }, messages = await said(one);
    for (const c of crew) { const m = messages.find(x => x.author === c.key); must(m?.text.includes(c.name + ' says hello.'), c.name + ' did not answer: ' + S(m?.text)); same((m.meta.missing || []).sort(), lost[c.takes], c.name + ' did not get'); }
    await page.picture(path.join(SHOTS, '4-answers.png'));
  });

  await check('everybody still knows what was said, hears only what is new, and nothing gets into or out of another chat', async () => {
    await round('And now?', { sees: A, not: [B, OWN] }, false);
    await page.tap('.cw-new'); await has('.cw-hello');
    await round('Something else. The word here is ' + B + '.', { sees: B, not: [A, OWN] }, true);
    two = (await sessions())[0].id; must(two !== one, 'a session of its own');
    await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes('Look at these')).querySelector('[data-open]').click()"); await has('.cg-thread .cw-msg.user', A);
    await round('Back here again.', { sees: A, not: [B, OWN] }, false);
    for (const c of CREW) {
      const from = await seq(); await privately(c, 'Are you still there?');
      const mine = await notes(c.worker, from); must(mine.at(-1).saw.includes(OWN), c.name + ' forgot the person\'s own chat'); must(!mine.some(r => r.saw.includes(A) || r.saw.includes(B)), 'the group got into the chat the person has with ' + c.name);
      const h = (await api('/api/providers/history?agent=' + c.lid + '&session=' + c.chat)).body.messages; must(h.some(m => m.text.includes(OWN)) && !S(h).includes(A) && !S(h).includes(B), c.name + '\'s own chat shows something else: ' + S(h).slice(0, 300));
      const listed = await chatsOf(c); must(listed.some(s => s.id === c.chat) && !listed.some(s => /group/i.test(s.kind || '') || /^Group chat/.test(s.label) || S(s).includes(A)), c.name + '\'s list of chats: ' + S(listed.map(s => s.label)));
    }
  });

  await check('Stop: whoever writes stops, nobody else answers, and it goes on with everything it knew', async () => {
    const wrong = [];
    for (const c of crew) {
      await says(c.worker, { say: c.name + ' was slow.', delay_ms: 12000 });
      const before = (await said(one)).length, from = await seq();
      await send('@' + c.name + ' take your time with ' + A + '.');
      await until(c.name + ' to be asked', async () => (await notes(c.worker, from)).length, 60000); await wait(900);
      const pressed = Date.now(); await page.tap('.cg-send.stop');
      await until(c.name + ' to stop', async () => !(await sessions()).find(s => s.id === one).turns.some(t => t.state === 'sending'), 45000);
      const took = Date.now() - pressed, more = (await said(one)).slice(before + 1);
      if (took > 9000 || more.length) wrong.push(c.name + ' stopped after ' + took + ' ms and said ' + S(more.map(m => m.text)));
      await says(c.worker, c.name + ' says hello.');
      const again = await seq(); await send('@' + c.name + ' and now?'); await quiet().catch(e => wrong.push(e.message));
      const mine = await notes(c.worker, again);
      if (!mine.at(-1)?.saw.includes(A)) wrong.push(c.name + ' does not know after Stop what it was asked');
      if ((await said(one)).at(-1).author !== c.key) wrong.push(c.name + ' did not go on after Stop');
    }
    must(!wrong.length, wrong.join(' | '));
  });

  await check('one that cannot be stopped yet finishes: the answer is shown as late and starts nobody', async () => {
    const zero = CREW.find(c => c.stop === 'late');
    await page.tap('.cw-new'); await has('.cw-hello');
    await says(zero.worker, { say: '@Main over to you.', delay_ms: 16000 });
    const from = await seq();
    await send('@Zero say something about ' + B + '.'); const three = (await sessions())[0].id;
    await until('Zero to be asked', async () => (await notes(zero.worker, from)).length); await wait(900);
    await page.tap('.cg-send.stop'); await has('.cg-doing', 'is stopping'); await has('.cg-doing', 'cannot be stopped and finishes its answer', 20000);
    await page.picture(path.join(SHOTS, '5-cannot-stop.png')); await quiet();
    await has('.cg-thread .cg-late', 'after you pressed Stop'); await page.picture(path.join(SHOTS, '6-late.png'));
    const all = await said(three); same([all.length, all.at(-1).author, all.at(-1).meta.late], [2, zero.key, true], 'the late answer');
    same((await notes('main', from)).length, 0, 'nobody is started by it');
    await says(zero.worker, 'Zero says hello.');
  });

  await check('a chat that was lost at the provider begins again, and the agent is told what was said', async () => {
    ctl('restart', 'standins');                                    // (Letta and Agent Zero know no conversation any more)
    rmSync(path.join(ROOT, 'office', 'home', '.claude', 'projects'), { recursive: true, force: true });
    for (const f of readdirSync(AGY).filter(f => /^conversation/.test(f))) rmSync(path.join(AGY, f), { recursive: true, force: true });
    ctl('stop', 'opencode'); rmSync(path.join(ROOT, 'opencode', 'home', '.local'), { recursive: true, force: true }); ctl('start', 'opencode');
    await until('everybody to be back', async () => (await (await fetch(ORG_URL + '/agents-list')).json()).agents.filter(a => CREW.some(c => c.key === a.key)).every(a => a.available), 90000);
    await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes('Look at these')).querySelector('[data-open]').click()"); await has('.cg-thread .cw-msg.user', A);
    const from = await seq(); await round('Does everybody still know?', { sees: A, not: [B, OWN] });
    const retold = []; for (const c of crew) if ((await notes(c.worker, from)).some(r => r.text.includes('How this chat works'))) retold.push(c.name);
    same(retold.sort(), ['Clara', 'Gravity', 'Letty', 'Opal', 'Zero'], 'who had to be told again');
  });

  await check('the office starts again: everybody goes on where they were', async () => {
    ctl('restart', 'office'); await page.go(ORG_URL); await page.until('the office', 'return !!(window.voPL?.ready && window.VOOrg && window.agents?.length > 11)', 120000);
    await until('everybody to be back', async () => (await (await fetch(ORG_URL + '/agents-list')).json()).agents.filter(a => CREW.some(c => c.key === a.key)).every(a => a.available), 90000);
    await page.run('voPL.openGroup(' + S(group.key) + ', { session: ' + S(one) + ' })'); await has('.cg-thread .cw-msg.user', A);
    await round('Good morning.', { sees: A, not: [B, OWN] }, false);
  });

  await check('deleting: the group\'s own chats go, at every provider that can; who keeps a copy is said; the person\'s chats stay', async () => {
    await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes('Look at these')).querySelector('[data-more]').click()"); await page.tap('.cw-pop .cw-pi', 'Delete');
    await has('.vo-dialog', 'Gravity keeps its own copy at its provider'); await page.picture(path.join(SHOTS, '7-delete.png'));
    must(!(await texts('.vo-dialog')).join(' ').match(/(Letty|Zero|Nano|Opal|Clara)[^.]*keeps?/), 'only who keeps a copy is named');
    const behind = rowsBehind().length;
    await page.tap('.vo-dialog button', 'Delete'); await until('the session to be gone', async () => !(await sessions()).some(s => s.id === one));
    const left = await until('the chats behind it to be gone', () => { const rows = rowsBehind(); return rows.length <= behind - (crew.length - 1) && rows; }, 120000).catch(e => { throw new Error(e.message + ': ' + S(rowsBehind().map(r => CREW.find(c => c.lid === r.agent_id)?.name + ' ' + r.label))); });
    same([...new Set(left.filter(r => r.label === 'Deleted group chat').map(r => CREW.find(c => c.lid === r.agent_id).name))], ['Gravity'], 'whose copies stay, out of sight');
    const there = standins(); must(!S([there.letta, there.zero]).includes(A), 'Letta or Agent Zero still has the deleted chat');
    for (const c of CREW) { const listed = await chatsOf(c); must(!listed.some(s => /^(Deleted g|G)roup chat/.test(s.label) || S(s).includes(A)), 'a deleted group chat came back as a chat with ' + c.name + ': ' + S(listed.map(s => s.label))); if (!['Letty', 'Zero', 'Paper', 'Clara', 'Opal', 'Gravity'].includes(c.name)) must(listed.some(s => s.id === c.chat), 'the chat with ' + c.name + ' is gone'); }
    for (const c of crew.filter(x => ['openclaw', 'hermes', 'codex', 'nanobot', 'mausbot'].includes(x.kind))) { const h = (await api('/api/providers/history?agent=' + c.lid + '&session=' + c.chat)).body.messages; must(h.some(m => m.text.includes(OWN)), 'the person\'s chat with ' + c.name + ' lost its words'); }
    await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes('Something else')).querySelector('[data-open]').click()"); await has('.cg-thread .cw-msg.user', B);
    await round('The other one is still here.', { sees: B, not: [A, OWN] });
  });

  await check('the page had no errors', () => { must(!page.troubles.filter(t => !/ERR_|Failed to fetch|NetworkError|50[23]|^409 .*\/api\/org\/groups$/.test(t)).length, page.troubles.join(' | ').slice(0, 900)); });
} catch (error) { failed++; console.log('FAIL the suite itself\n     ' + String(error.stack || error).slice(0, 900)); await page?.picture(path.join(SHOTS, 'failed-suite.png')).catch(() => {}); }
finally { await chrome.close(); }
console.log(failed ? failed + ' failed' : 'all passed; pictures in ' + SHOTS);
process.exit(failed ? 1 : 0);
