// Group chats as the person at the screen has them (needs the integrated build): the office's own page in a real Chrome, with
// real OpenClaw, Hermes and Claude Code agents of the lab. What the person does goes through the page; what the agents were
// told is read from the scripted model, and what is left at a provider from the provider itself.
//
// Run: tests/tools/org-lab.sh test groups      (pictures in $ORG_LAB_HOME/groups)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome } from './orglab/chrome.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { ORG_URL, ORG_LAB_ROOT, ORG_LAB_MODEL, ORG_LAB_HOME = '/tmp/mvo-org-qa' } = process.env;
if (!ORG_URL || !ORG_LAB_ROOT || !ORG_LAB_MODEL) { console.error('run this with tests/tools/org-lab.sh test groups'); process.exit(2); }
if (!/^http:\/\/127\.0\.0\.1:19\d\d\d$/.test(ORG_URL)) { console.error('refusing ' + ORG_URL + ': only a lab on this machine'); process.exit(2); }
const SHOTS = path.join(ORG_LAB_HOME, 'groups');
mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((done) => setTimeout(done, ms)), S = JSON.stringify;

let failed = 0;
async function check(name, body) {
  try { await body(); console.log('ok   ' + name); return true; } catch (error) { failed++; console.log('FAIL ' + name + '\n     ' + String(error.stack || error).split('\n').slice(0, 5).join('\n     ')); await page?.picture(path.join(SHOTS, 'failed-' + failed + '.png')); return false; }
}
function must(truth, words) { if (!truth) throw new Error(words); }

const team = JSON.parse(execFileSync('python3', [path.join(HERE, 'orglab', 'setup_team.py')], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 300000 }));
const model = async (at, body) => (await fetch(ORG_LAB_MODEL + at, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: S(body) } : undefined)).json();
/** What a worker says whenever it is asked. */
const says = (worker, step) => model('/lab/fallback', { worker, step: typeof step === 'string' ? { say: step } : step });
const heard = async (worker, after) => (await model('/lab/log?worker=' + worker + '&notes=1&after=' + after)).rows.map((row) => row.text);
const seq = async () => Math.max(0, ...(await model('/lab/log')).rows.map((row) => row.seq));
const org = async (route) => (await fetch(ORG_URL + '/api/org/' + route)).json();

/** How many chats OpenClaw itself keeps for the agent Main. */
const kept = async () => {
  const body = await page.run(`const { csrf } = await (await fetch('/api/pl/me')).json(), { connections } = await (await fetch('/api/connections')).json();
    return (await fetch('/api/agent-providers/call', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ id: connections.find((c) => c.kind === 'openclaw').id, method: 'sessions.list', params: { agentId: 'main' } }) })).json()`), list = body.sessions || body.result?.sessions;
  must(Array.isArray(list), 'OpenClaw did not say which chats it has: ' + S(body).slice(0, 200));
  return list.length;
};
const chrome = await openChrome(ORG_LAB_HOME);
let page;
const HELP = "const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };"
  + 'const all = (css, words) => [...document.querySelectorAll(css)].filter((e) => seen(e) && (!words || (e.innerText || e.getAttribute("aria-label") || "").includes(words)));';
const has = (css, words = '', timeout = 20000) => page.until(css + ' ' + words, HELP + 'return all(' + S(css) + ',' + S(words) + ').length > 0', timeout);
const none = (css, words = '', timeout = 20000) => page.until('no ' + css + ' ' + words, HELP + 'return !all(' + S(css) + ',' + S(words) + ').length', timeout);
const texts = (css) => page.run(HELP + 'return all(' + S(css) + ').map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
const write = async (text) => { await page.tap('.cg-in'); await page.type(text); };
const send = async (text) => { await write(text); await page.key('Enter', 'Enter'); await has('.cg-thread .cw-msg.user', text.slice(0, 40)); };
/** Everybody whose turn it was has had it. */
const quiet = async (timeout = 90000) => {
  await wait(700);
  const end = Date.now() + timeout;
  for (;;) {
    const lists = await Promise.all((await org('groups')).groups.map((g) => org('groups/' + encodeURIComponent(g.key) + '/sessions')));
    if (!lists.some((l) => l.sessions.some((s) => s.turns.some((t) => t.state === 'sending' || (t.state === 'queued' && !t.held))))) break;
    must(Date.now() < end, 'somebody still has a turn after ' + timeout / 1000 + ' s');
    await wait(300);
  }
  await page.until('the page to say so', HELP + "return !all('.cg-now').length && !all('.cg-next').length && !all('.cg-send.stop').length");
};
const answers = () => page.run(HELP + "return all('.cg-thread .cg-msg').map((e) => (e.querySelector('.cg-head b')?.innerText || '') + ': ' + e.querySelector('.cw-md').innerText.trim())");

/** The chat window with this group in it, and no other. */
async function show(key) {
  await page.run(HELP + "all('.chatwin .cw-close, .chatwin [aria-label=\"Close\"]').forEach((b) => b.click())");
  await none('.chatwin');
  await page.run('voPL.openGroup(' + S(key) + ')');
  await has('.cg-in');
}

try {
  page = await chrome.page(ORG_URL, { width: 1400, height: 900 });
  const usual = async () => { await says('main', 'Main says hello.'); await says('astra', 'Astra read it.'); await says('clara', 'Clara is in.'); await says('ops', 'nothing to add'); await says('vega', 'Vega checked.'); await says('nova', 'Nova too.'); };
  await usual();

  await check('the picker of the chat window lists the branches as group chats', async () => {
    await page.until('the office to be ready', 'return !!(window.voPL?.ready && window.VOOrg && document.querySelector("canvas"))', 60000);
    await wait(1500);
    await page.run("voPL.openGroup('branch:QA_ENGINEERING')");
    await has('.cg-main'); await has('.cw-agent', 'Engineering');
    await page.tap('.cw-max');
    await page.tap('.cw-agent');
    await has('[data-group]', 'Plumbing'); await has('[data-group]', 'Engineering');
    const picked = (css) => page.run(HELP + 'return all(' + S(css) + ').map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
    must((await picked('[data-tab][aria-selected=true]'))[0].startsWith('Group chats'), 'a window with a group chat opens on the group chats');
    must((await picked('[data-sort]')).join() === 'Branch,Name' && !(await picked('[data-k]')).length, 'group chats have their own orders, and no agents among them: ' + (await picked('[data-sort]')));
    await page.picture(path.join(SHOTS, '1-picker.png'));
    await page.tap('[data-sort=name]'); await page.tap('[data-tab=agents]'); await has('[data-k]', 'Astra');
    must((await picked('[data-sort]')).join() === 'Branch,Name,Provider' && !(await picked('[data-group]')).length, 'agents have their own orders, and no group chats among them');
    must((await page.run("return document.querySelector('[data-sort][aria-pressed=true]').dataset.sort")) === 'branch', 'the order of one list changed the other');
    await page.tap('[data-tab=groups]'); await has('[data-group]', 'Plumbing');
    must((await page.run("return document.querySelector('[data-sort][aria-pressed=true]').dataset.sort")) === 'name', 'the order was not kept');
    await page.tap('[data-sort=branch]');
    await page.key('Escape', 'Escape');
    await none('[data-group]');
  });

  await check('"Create group chat" in the sidebar makes a group of any agents, invited or not', async () => {
    await page.tap('.cg-create');
    await has('.vo-bw-row');
    await page.run(HELP + "const n = all('.vo-bw-look input, .vo-window input').find((e) => e.type === 'text' || !e.type); n.focus(); n.select()");
    await page.type('Site visit');
    for (const name of ['Astra', 'Clara', 'Main', 'Ops']) await page.tap('.vo-bw-row', name);
    await page.picture(path.join(SHOTS, '2-create.png'));
    await page.tap('.vo-bw-foot .vo-btn--primary');
    await has('.cw-agent', 'Site visit'); await has('.cg-who-n', 'Astra');
    const made = (await org('groups')).groups.find((g) => g.name === 'Site visit');
    must(made && made.members.length === 4, 'the group was not recorded: ' + S(made));
  });

  await check('everybody hears a message and answers in turn; one who has nothing to add stays quiet', async () => {
    const from = await seq();
    await send('Who can come on Friday?');
    await quiet();
    const said = await answers();
    must(said.length === 3 && ['Main: Main says hello.', 'Astra: Astra read it.', 'Clara: Clara is in.'].every((a) => said.includes(a)), 'the answers: ' + S(said));
    await has('.cg-turn.is-quiet', 'Ops had nothing to add');
    for (const worker of ['main', 'astra', 'clara', 'ops']) { const notes = await heard(worker, from); must(notes.length === 1 && notes[0].includes('Who can come on Friday?'), worker + ' heard ' + notes.length); }
    const last = said.at(-1).split(':')[0].toLowerCase(), first = said[0].split(': ')[1];
    must((await heard(last, from))[0].includes(first), 'the last one did not read what the first one said');
    must(!(await heard('vega', from)).length, 'somebody outside the group was told');
    await page.picture(path.join(SHOTS, '3-answers.png'));
    // (the bubbles over the desks say what the person said, not what the office told the agent around it)
    const bubbles = S(await (await fetch(ORG_URL + '/agent-chat')).json());
    must(!/Who is here|How this chat works/.test(bubbles), "a bubble shows the office's note: " + bubbles.match(/.{0,80}(Who is here|How this chat works).{0,80}/)?.[0]);
  });

  await check('@name asks one of them only', async () => {
    const from = await seq();
    await write('@Cl');
    await has('.cg-at-row', 'Clara');
    await page.key('Enter', 'Enter');
    await page.type('what about you?');
    must((await page.run("return document.querySelector('.cg-in').value")) === '@Clara what about you?', 'the name was not written');
    await page.key('Enter', 'Enter');
    await has('.cg-thread .cw-msg.user', 'what about you?');
    await wait(400); await quiet();
    must((await heard('clara', from)).length === 1, 'Clara was not asked once');
    for (const worker of ['main', 'astra', 'ops']) must(!(await heard(worker, from)).length, worker + ' was asked too');
  });

  await check('"New chat" starts another one; the first is opened again where it was', async () => {
    const from = await seq();
    await page.tap('.cw-new');
    await has('.cw-hello', 'Site visit');
    await send('Something else entirely');
    await quiet();
    must(!(await heard('main', from))[0].includes('Friday'), 'the new chat carried the old one along');
    const list = await texts('.cg-list .cw-item');
    must(list.length === 2 && list[0].includes('Something else') && list[1].includes('Friday'), 'the list: ' + S(list));
    await page.tap('.cg-list .cw-item-open', 'Friday');
    await has('.cg-thread .cw-msg.user', 'what about you?');
    must((await answers()).length === 4, 'the old chat lost something: ' + S(await answers()));
  });

  await check('a reload brings the open group chat back', async () => {
    await page.go(ORG_URL);
    await page.until('the office', 'return !!window.voPL?.ready', 60000);
    await wait(2000);
    if (!(await page.run(HELP + "return all('.cg-main').length"))) await page.run(HELP + "all('button').find((b) => b.innerText.trim() === 'Chat').click()");
    await has('.cw-agent', 'Site visit', 30000); await has('.cg-thread .cw-msg.user', 'Friday');
  });

  await check('a chat is found by its words, renamed and deleted; at the provider it is gone too', async () => {
    await page.tap('.cg-search input'); await page.type('entirely');
    await none('.cg-list .cw-item', 'Friday'); await has('.cg-list .cw-item', 'Something else');
    await page.run("const i = document.querySelector('.cg-search input'); i.value = ''; i.dispatchEvent(new Event('input'))");
    await has('.cg-list .cw-item', 'Friday');
    await page.tap('.cg-list .cw-item:nth-of-type(1) .cw-item-more, .cg-list .cw-item-more'); await page.tap('.cw-pi, [role=menuitem]', 'Rename');
    await has('[aria-modal=true] input'); await page.run("const i = [...document.querySelectorAll('[aria-modal=true] input')].pop(); i.focus(); i.select()");
    await page.type('Keys and doors'); await page.key('Enter', 'Enter');
    await has('.cg-list .cw-item', 'Keys and doors');
    const before = (await texts('.cg-list .cw-item')).length, there = await kept();
    await page.run(HELP + "all('.cg-list .cw-item', 'Keys and doors')[0].querySelector('.cw-item-more').click()");
    await page.tap('.cw-pi, [role=menuitem]', 'Delete');
    await page.picture(path.join(SHOTS, '4-delete.png'));
    await page.tap('[aria-modal=true] .vo-btn--danger, [aria-modal=true] .danger, [aria-modal=true] .bad', 'Delete');
    await none('.cg-list .cw-item', 'Keys and doors');
    must((await texts('.cg-list .cw-item')).length === before - 1, 'more than one chat is gone');
    for (let i = 0; i < 40 && (await kept()) !== there - 1; i++) await wait(250);
    must((await kept()) === there - 1, 'OpenClaw had ' + there + ' chats of Main and has ' + (await kept()));
  });

  await check('Stop: the one who writes is stopped and nobody else answers', async () => {
    for (const worker of ['main', 'astra', 'clara', 'ops']) await says(worker, { say: 'A long story '.repeat(12), delay_ms: 9000 });
    await page.tap('.cw-new');
    await send('Tell me everything');
    await has('.cg-now', '', 40000);
    const from = await seq();
    await wait(1500);
    await page.tap('.cg-send.stop');
    await quiet(40000);
    await wait(2500);
    const sessions = (await org('groups/' + encodeURIComponent((await org('groups')).groups.find((g) => g.name === 'Site visit').key) + '/sessions')).sessions;
    must(!sessions.some((s) => s.turns.some((t) => ['queued', 'sending'].includes(t.state))), 'somebody still has a turn: ' + S(sessions[0].turns));
    must((await answers()).length <= 1, 'they went on: ' + S(await answers()));
    must((await seq()) - from <= 2, 'agents were asked after Stop');
    for (const [worker, words] of [['main', 'Main says hello.'], ['astra', 'Astra read it.'], ['clara', 'Clara is in.'], ['ops', 'nothing to add']]) await says(worker, words);
  });

  await check('agents who keep asking each other are stopped, and go on when the person says so', async () => {
    // (never the same words: what somebody only repeats wakes nobody)
    for (const [worker, other] of [['main', 'Astra'], ['astra', 'Main']]) await model('/lab/script', { worker, replace: true, steps: Array.from({ length: 60 }, (_, i) => ({ say: '@' + other + ' and you, for the ' + (i + 1) + '. time?' })) });
    await page.tap('.cw-new');
    await send('@Main start');
    await has('.cg-pause', 'without you', 240000);
    await page.picture(path.join(SHOTS, '5-paused.png'));
    const before = (await answers()).length;
    for (const worker of ['main', 'astra']) { await model('/lab/script', { worker, replace: true, steps: [] }); await says(worker, 'nothing to add'); }
    await page.tap('.cg-pause .btn', 'Let them go on');
    await none('.cg-pause');
    await quiet();
    must((await answers()).length >= before, 'the chat lost something');
    await says('main', 'Main says hello.'); await says('astra', 'Astra read it.');
  });

  await check('a second window shows another chat of the group, never the same one twice', async () => {
    const key = (await org('groups')).groups.find((g) => g.name === 'Site visit').key, sid = (await org('groups/' + encodeURIComponent(key) + '/sessions')).sessions[0].id;
    await page.run('voPL.openGroup(' + S(key) + ', { newWindow: true })');
    await page.until('two windows', HELP + "return all('.cg-main').length === 2");
    await page.run('voPL.openGroup(' + S(key) + ', { session: ' + S(sid) + ', newWindow: true })');
    await wait(1200);
    must((await page.run(HELP + "return all('.cg-main').length")) === 2, 'the same chat was opened twice');
    await page.picture(path.join(SHOTS, '6-two-windows.png'));
    await page.run(HELP + "all('.chatwin').pop().querySelector('[aria-label=\"Close\"], [aria-label^=\"Close\"]').click()");
    await page.until('one window', HELP + "return all('.cg-main').length === 1");
  });

  // ---- what an agent's own chat does, for a whole group
  const PICTURE = Buffer.from(await page.run("const c = document.createElement('canvas'); c.width = 480; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#1f6feb'; x.fillRect(0, 0, 480, 300); x.fillStyle = '#fff'; x.font = '44px sans-serif'; x.fillText('Site drawing', 110, 165); return c.toDataURL('image/png').split(',')[1]"), 'base64');
  /** Files as the person picks them, through the + button's own field; each [name, type, words]. */
  const attach = async (...list) => {
    await page.run('const make = ' + String(async (kinds) => {
      const out = [];
      for (const [name, type, words] of kinds) {
        if (!type.startsWith('image/')) { out.push(new File([words], name, { type })); continue; }
        const c = document.createElement('canvas'); c.width = 320; c.height = 200;
        const x = c.getContext('2d'); x.fillStyle = '#2e9e5b'; x.fillRect(0, 0, 320, 200); x.fillStyle = '#fff'; x.font = '34px sans-serif'; x.fillText(name, 20, 110);
        out.push(new File([await new Promise((done) => c.toBlob(done, type))], name, { type }));
      }
      return out;
    }) + '; const files = await make(' + S(list) + "), d = new DataTransfer(); files.forEach((f) => d.items.add(f)); const i = document.querySelector('.cg-main .cw-file'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true }))");
    await page.until('the files to be in the Library', "const all = [...document.querySelectorAll('.cg-main .cw-file-p')]; return all.length === " + list.length + " && all.every((e) => e.textContent === 'In MVO')");
  };
  const newest = async (key) => { const s = (await org('groups/' + encodeURIComponent(key) + '/sessions')).sessions[0]; return { ...s, said: (await org('threads/' + s.id)).messages }; };
  const loaded = "return [...document.querySelectorAll('.cg-thread .cw-media img, .cg-thread .cw-thumb img')].every((i) => i.complete && i.naturalWidth > 0)";
  /** The window as large as it gets: its sidebar beside the chat. */
  const large = async () => { if (await page.run("return document.querySelector('.cw-max').getAttribute('aria-pressed') !== 'true'")) await page.tap('.cw-max'); await has('.cg-lib'); };
  let everybody;

  await check('files go to everybody; what a connection does not take is said', async () => {
    const keys = [...new Set((await org('groups')).groups.flatMap((g) => g.members.map((m) => m.agent)))];
    everybody = await page.run('return (await VOOrg.client("office").post("groups", { name: "Everybody", emoji: "🧪", color: "#2e9e5b", members: ' + S(keys) + ' })).group');
    await show(everybody.key); await large();
    for (const worker of ['main', 'astra', 'clara', 'ops', 'vega', 'nova']) await says(worker, worker + ' has seen it.');
    const from = await seq();
    await attach(['plan.png', 'image/png'], ['notes.txt', 'text/plain', 'The gate opens at eight.'], ['walk.mp4', 'video/mp4', 'no real film']);
    await page.picture(path.join(SHOTS, '11-files.png'));
    await send('Look at these, please.'); await quiet();
    for (const worker of ['main', 'ops']) must((await heard(worker, from)).some((t) => t.includes('The gate opens at eight.')), worker + ' did not get the text file');
    for (const worker of ['astra', 'vega']) must((await heard(worker, from)).some((t) => t.includes('notes.txt') && t.includes('/attachments/')), worker + ' did not get the files');
    const { said } = await newest(everybody.key), clara = said.find((m) => m.author.includes('clara'));
    must(said[0].meta.files.length === 3, 'the message does not hold its files');
    must(S(clara.meta.missing) === '["walk.mp4"]', 'what Clara did not get: ' + S(clara.meta));
    must((await heard('clara', from))[0].includes('walk.mp4. Say so if it matters'), 'Clara was not told what is missing');
    await has('.cg-missing', 'Clara did not get walk.mp4');
    await page.until('the pictures to show', loaded);
    // (the next message goes without them: everybody has them already)
    const again = await seq();
    await send('And the gate?'); await quiet();
    must(!(await heard('main', again)).some((t) => t.includes('The gate opens at eight.</file>') || t.includes('attached to this message')), 'the files went out twice');
  });

  await check("an agent's picture is shown, kept in the Library and passed on; its steps and thoughts show", async () => {
    writeFileSync(path.join(ORG_LAB_ROOT, 'oc/ws-main/drawing.png'), PICTURE); writeFileSync(path.join(ORG_LAB_ROOT, 'hermes-astra/cwd/sketch.png'), PICTURE);
    await says('main', { say: 'The drawing.\nMEDIA:drawing.png' });
    await says('astra', { say: 'And my sketch.\nMEDIA:' + path.join(ORG_LAB_ROOT, 'hermes-astra/cwd/sketch.png'), think: 'They want a sketch.', call: { name: 'terminal', arguments: { command: 'echo from astra' } } });
    const from = await seq();
    await page.tap('.cw-new'); await send('Draw it, please.'); await quiet();
    const { said } = await newest(everybody.key), of = (name) => said.find((m) => m.author === everybody.members.find((x) => x.name === name).agent);
    must(of('Main').meta.files?.[0].name.endsWith('.png'), 'Main\'s picture was not kept: ' + S(of('Main').meta));
    must(of('Astra').meta.files?.[0].name === 'sketch.png' && of('Astra').meta.work.steps[0].output.includes('from astra') && of('Astra').meta.work.thinking.includes('a sketch'), 'Astra: ' + S(of('Astra').meta));
    must((await heard('ops', from))[0].includes('(Files:'), 'Ops was not told of the pictures');
    await page.until('the pictures to show', loaded);
    await has('.cg-thread .cw-tstep', 'Terminal'); await has('.cg-thread .cw-think summary', 'Thought');
    await page.tap('.cg-thread .cw-tstep summary', 'Terminal'); await has('.cg-thread .cw-tout', 'from astra');
    await page.picture(path.join(SHOTS, '12-from-agents.png'));
    await page.tap('.cg-thread .cw-mimg'); await has('.cw-viewer'); await page.key('Escape', 'Escape'); await none('.cw-viewer');
    must(!(await heard('ops', from))[0].includes('They want a sketch'), 'one agent read another one\'s thoughts');
    for (const worker of ['main', 'astra']) await says(worker, worker + ' has seen it.');
  });

  await check('what an agent needs an OK for is asked in the group, also after a reload and from the sign at its desk', async () => {
    const astra = everybody.members.find((m) => m.name === 'Astra').agent, card = '.cg-live [data-a=appr-dec]';
    await says('astra', { say: 'Cleaned up.', call: { name: 'terminal', arguments: { command: 'rm -rf ' + path.join(ORG_LAB_ROOT, 'hermes-astra/cwd/old-stuff') } } });
    await send('@Astra clean up, please.'); await has(card, 'Allow once', 40000); await has('.cw-status', 'Astra needs your answer');
    await page.picture(path.join(SHOTS, '13-approval.png'));
    const id = await page.run("return document.querySelector('.cg-live [data-appr-id]').dataset.apprId");
    await page.go(ORG_URL); await has(card, 'Allow once', 60000);
    await page.run(HELP + "all('.chatwin .cw-x').forEach((b) => b.click())"); await none('.chatwin');
    await page.run('voPL.open(' + S(astra) + ', { focus: { approvalId: ' + S(id) + ' } })'); await has(card, 'Allow once', 30000);
    await page.tap(card, 'Allow once'); await quiet();
    await has('.cg-thread .cg-msg', 'Cleaned up.');
    await says('astra', 'astra has seen it.');
    await says('vega', { say: 'Friday it is.', call: { name: 'clarify', arguments: { questions: [{ question: 'Which day suits you?', choices: ['Thursday', 'Friday'] }] } } });
    await send('@Vega plan the visit.'); await has('.cg-live .cw-qs', 'Which day suits you?', 40000);
    await page.tap('.cg-live .cw-q-o', 'Friday'); await page.tap('.cg-live [data-a=q-send]'); await quiet();
    await has('.cg-thread .cg-msg', 'Friday it is.');
    must((await model('/lab/log?worker=vega')).rows.some((r) => String(r.result || '').includes('Friday')), 'the answer did not reach Vega');
    await says('vega', 'vega has seen it.');
  });

  await check('the Library, a pinned chat, a window of its own, writing again, an export, an agent\'s own chat', async () => {
    const list = () => page.run(HELP + "return all('.cg-list .cw-item, .cg-list .cw-group').map((e) => e.innerText.replace(/\\s+/g, ' ').trim())");
    await page.tap('.cg-lib'); await has('.cg-list .cw-lib-item', 'plan.png'); await has('.cg-list .cw-lib-item', 'sketch.png');
    await page.picture(path.join(SHOTS, '14-library.png'));
    await page.run(HELP + "all('.cg-list .cw-lib-item').find((e) => e.innerText.includes('sketch.png')).querySelector('[data-attach]').click()");
    await has('.cg-main .cw-file-chip', 'sketch.png'); await page.tap('.cg-main .cw-file-x'); await none('.cg-main .cw-file-chip');
    await page.tap('.cg-back');
    const menu = async (title, item) => { await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes(" + S(title) + ")).querySelector('[data-more]').click()"); await page.tap('.cw-pop .cw-pi', item); };
    await menu('Look at these', 'Pin to the top'); await has('.cg-list .cw-group', 'Pinned');
    must((await list())[1].includes('Look at these'), 'the pinned chat is not on top: ' + S(await list()));
    await page.run("window.__saved = []; const make = URL.createObjectURL; URL.createObjectURL = (b) => { b.text?.().then((t) => window.__saved.push(t)); return make.call(URL, b); }; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__name = this.download; }");
    await menu('Look at these', 'Export as Markdown');
    const text = await page.until('the export', 'return window.__saved.find((t) => t.startsWith("# "))');
    must(text.includes('Look at these, please.') && text.includes('- Attached: walk.mp4') && text.includes('clara has seen it.') && (await page.run('return window.__name')).endsWith('.md'), 'the export: ' + text.slice(0, 400));
    await menu('Look at these', 'Open in a new window'); await page.until('two windows', "return document.querySelectorAll('.chatwin').length === 2");
    await page.run("[...document.querySelectorAll('.chatwin')].at(-1).querySelector('.cw-x').click()"); await page.until('one window', "return document.querySelectorAll('.chatwin').length === 1");
    await menu('Look at these', 'Unpin'); await none('.cg-list .cw-group', 'Pinned');
    await page.run(HELP + "all('.cg-list .cw-item').find((e) => e.innerText.includes('Look at these')).querySelector('[data-open]').click()"); await has('.cg-thread .cw-msg.user', 'Look at these');
    must(await page.run("return document.querySelectorAll('.cg-main .cw-rail-tick').length") === 2, 'a mark for each message of the person');
    await page.run("document.querySelector('.cg-thread .cw-msg.user [data-a=again]').click()");
    must(await page.run("return document.querySelector('.cg-in').value") === 'Look at these, please.' && await page.run("return document.querySelectorAll('.cg-main .cw-file-chip').length") === 3, 'the message did not come back into the box');
    await page.run("for (let x; (x = document.querySelector('.cg-main .cw-file-x'));) x.click(); const i = document.querySelector('.cg-in'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true }))");
    await page.tap('.cg-who-b'); await page.tap('.cg-m [data-own]'); await page.until("the agent's own chat beside it", HELP + "return document.querySelectorAll('.chatwin').length === 2 && all('.chatwin:not(.cg-on) .cw-model').length === 1");
    must(!(await page.run(HELP + "return all('.chatwin.cg-on :is(.cw-model, .cw-effort, .cw-ctx, .cw-perm)').length")), 'a group chat has no model or effort of its own');
    await page.run("document.querySelector('.chatwin:not(.cg-on) .cw-x').click()");
  });

  await check('a live conversation: heard, answered by one after another in their own voices, interrupted, ended', async () => {
    const state = (name, timeout = 40000) => page.until('the conversation to be ' + name, "return document.querySelector('.cg-main .cw-vm-state').dataset.state === " + S(name), timeout);
    const api = (route, body) => page.run('const { csrf } = await (await fetch("/api/pl/me")).json(); return (await fetch(' + S(route) + ', { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify(' + S(body) + ') })).json()');
    const spoken = async (from = 0) => (await model('/lab/spoken')).rows.slice(from);
    const voice = await api('/api/connections', { kind: 'voice', label: 'Lab voice', scope: 'installation', config: { provider: 'custom', baseUrl: ORG_LAB_MODEL + '/voice/v1', does: 'both' } });
    await api('/api/voice/settings', { values: { listenConnection: String(voice.id), speakConnection: String(voice.id) } });
    await page.run("window.dispatchEvent(new Event('vo:voice-changed'))");
    // a microphone the test talks into: a tone while somebody speaks, silence after it
    await page.run("const ac = new AudioContext(), out = ac.createMediaStreamDestination(), o = ac.createOscillator(), g = ac.createGain(); g.gain.value = 0; o.connect(g).connect(out); o.start(); window.__mic = g; navigator.mediaDevices.getUserMedia = async () => { await ac.resume(); return out.stream.clone(); }");
    const talk = async (text) => { await model('/lab/hear', { texts: [text] }); await page.run('window.__mic.gain.value = .25'); await wait(900); await page.run('window.__mic.gain.value = 0'); };
    await page.tap('.cw-new'); await has('.cw-hello');
    // dictation: the words stand in the box, nothing is sent
    await page.tap('.cg-main .cw-mic'); await wait(700); await talk('Good morning everybody'); await page.tap('.cg-main .cw-rec-ok');
    await page.until('the words in the box', "return document.querySelector('.cg-in').value === 'Good morning everybody'");
    await page.run("const i = document.querySelector('.cg-in'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true }))");
    // the conversation
    await says('main', { say: 'The plan is ready. We start on Monday.', delay_ms: 900 }); await says('astra', 'The site is dry.'); await says('vega', 'Vega has checked the numbers.');
    for (const worker of ['clara', 'ops', 'nova']) await says(worker, 'nothing to add');
    const from = await seq();
    await page.tap('.cg-main .cw-vm'); await state('listening'); await wait(400);
    await talk('How is it going?');
    await state('speaking'); await page.picture(path.join(SHOTS, '15-talking.png'));
    await has('.cg-thread .cw-msg.user', 'How is it going?');
    await wait(400); await page.until('everybody to be heard', "return document.querySelector('.cg-main .cw-vm-state').dataset.state === 'listening'", 90000);
    const lines = await spoken(), order = everybody.members.map((m) => m.name).filter((n) => ['Main', 'Astra', 'Vega'].includes(n)), words = { Main: 'The plan is ready.', Astra: 'The site is dry.', Vega: 'Vega has checked the numbers.' };
    const at = order.map((n) => lines.findIndex((l) => l.input.includes(words[n])));
    must(at.every((n, i) => n >= 0 && (!i || n > at[i - 1])), 'who was heard: ' + S(lines) + ' instead of ' + order);
    must(new Set(at.map((n) => lines[n].voice)).size === 3, 'three agents, but these voices: ' + lines.map((l) => l.voice));
    const told = await heard('main', from); must(told[0].includes('read aloud to them'), 'the agents were not told that they are heard: ' + S(told.map((t) => t.slice(-700))));
    // one of them by name
    const one = await seq();
    await says('vega', 'Only me, then.'); await talk('Vega, what do you think?'); await state('speaking'); await state('listening', 60000);
    must(!(await heard('main', one)).length && (await heard('vega', one)).length === 1, 'a name at the start asks that one only');
    // a tap: silence, and it listens
    await says('main', 'One thing first. Then another one, which is longer. And a third one. There is a fourth as well. The fifth comes last.');
    await talk('Tell me everything'); await state('speaking'); await page.tap('.cg-main .cw-vm-state'); await state('listening');
    // written instead of said: heard all the same
    await quiet(); await says('main', 'You wrote that.'); await page.tap('.cg-in'); await page.type('Written now'); await page.key('Enter', 'Enter'); await state('speaking'); await state('listening', 60000);
    must((await spoken()).some((l) => l.input.includes('You wrote that.')), 'the answer to what was written was not heard');
    await page.run("document.querySelector('.cg-main .cw-vm').focus()");
    await page.key('Escape', 'Escape'); await none('.cg-main .cw-vm-state'); await has('.cg-in');
    // read aloud, in the voice of the one who wrote it
    const n = (await spoken()).length;
    await says('astra', 'Read this one to me.'); await send('@Astra say something'); await quiet();
    await page.run("[...document.querySelectorAll('.cg-thread .cg-msg')].at(-1).querySelector('[data-a=speak]').click()");
    await page.until('it to be read', 'return (await (await fetch(' + S(ORG_LAB_MODEL + '/lab/spoken') + ')).json().catch(() => ({ rows: [] }))).rows?.length > ' + n + ' || document.querySelector(".cg-thread [data-a=speak].on") !== null').catch(() => {});
    await wait(800);
    const read = (await spoken()).at(-1), astraVoice = lines[at[order.indexOf('Astra')]].voice;
    must(read.input.includes('Read this one to me.') && read.voice === astraVoice, 'read aloud: ' + S(read) + ', Astra speaks as ' + astraVoice);
  });
  await usual(); await show((await org('groups')).groups.find((g) => g.name === 'Site visit').key);

  await check('the group is changed: somebody joins, somebody leaves, and hears no more', async () => {
    await page.tap('.cg-who-b'); await page.tap('[data-do=edit]');
    await has('.vo-bw-row');
    await page.tap('.vo-bw-row', 'Ops'); await page.tap('.vo-bw-row', 'Nova');
    await page.tap('.vo-bw-foot .vo-btn--primary');
    await none('.vo-bw-row');
    await page.until('the new members', async_('groups', "d.groups.find((g) => g.name === 'Site visit').members.map((m) => m.name).sort().join() === 'Astra,Clara,Main,Nova'"));
    const from = await seq();
    await page.tap('.cw-new'); await send('Hello to the new ones'); await quiet();
    must((await heard('nova', from)).length === 1 && !(await heard('ops', from)).length, 'the wrong people were told');
  });

  await check('a branch: the same chats in the company window, and a new one from there', async () => {
    await show('branch:QA_ENGINEERING');
    await has('.cw-agent', 'Engineering');
    await send('Is the riser plan ready?'); await quiet();
    must((await answers()).length === 2, 'the branch answered: ' + S(await answers()));
    await page.run("VOOrg.open({ tab: 'branches', branch: 'QA_ENGINEERING', part: 'talk' })");
    await has('.vo-org-chatbar select'); await has('.vo-org-message', 'Is the riser plan ready?');
    await page.tap('.vo-org-chatbar .vo-btn', 'New chat');
    await none('.vo-org-message');
    await page.tap('.vo-org-composer textarea'); await page.type('Asked in the company window'); await page.key('Enter', 'Enter');
    await has('.vo-org-message', 'Vega checked.', 60000);
    must(!(await texts('.vo-org-message')).some((t) => t.includes('riser plan')), 'it went into the old chat');
    must((await org('groups/branch%3AQA_ENGINEERING/sessions')).sessions.length === 2, 'there are not two chats');
    await page.picture(path.join(SHOTS, '7-company.png'));
    await page.tap('.vo-org-chatbar .vo-btn', 'Open in the chat window');
    await has('.cg-thread .cw-msg.user', 'Asked in the company window');
  });

  await check('two agents with one name: the one that was picked is asked', async () => {
    const reply = await fetch(ORG_URL + '/api/office-config'), config = await reply.json();
    for (const a of config.agents) if (a.id === team.vega.key) a.name = 'Astra';
    const saved = await fetch(ORG_URL + '/api/office-config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-VO-Rev': reply.headers.get('x-vo-rev') || '' }, body: S(config) });
    must(saved.ok, 'the name was not saved: ' + saved.status);
    for (let i = 0; i < 60 && !(await org('directory')).members.every((m) => m.agent !== team.vega.key || m.name === 'Astra'); i++) await wait(500);
    await page.go(ORG_URL); await page.until('the office', 'return !!window.voPL?.ready', 60000); await wait(1500);
    await show('branch:QA_ENGINEERING'); await has('.cg-who-n', 'Astra, Astra');
    for (const worker of ['vega', 'astra']) {
      const from = await seq(), other = worker === 'vega' ? 'astra' : 'vega';
      await write('@As');
      await page.until('both of them', HELP + "return all('.cg-at-row').length === 2");
      await page.tap('.cg-at-row[data-name=' + S(team[worker].key) + ']');
      await page.type('only you, ' + worker); await page.key('Enter', 'Enter'); await has('.cg-thread .cw-msg.user', 'only you, ' + worker); await wait(400); await quiet();
      must((await heard(worker, from)).length === 1 && !(await heard(other, from)).length, worker + ' was meant, but ' + (await heard(worker, from)).length + ' and ' + (await heard(other, from)).length + ' notes arrived');
    }
  });

  await check('a group is deleted in the chat window, a branch in the company settings; the agents stay', async () => {
    const before = (await (await fetch(ORG_URL + '/agents-list')).json()).agents.length;
    await show((await org('groups')).groups.find((g) => g.name === 'Site visit').key);
    await has('.cw-agent', 'Site visit');
    await page.tap('.cg-who-b'); await page.tap('[data-do=delete]');
    await page.tap('[aria-modal=true] .vo-btn--danger, [aria-modal=true] .danger, [aria-modal=true] .bad', 'Delete');
    await page.until('the group to go', async_('groups', "!d.groups.some((g) => g.name === 'Site visit')"));
    await page.run("VOUI.openSettings('organization')");
    await has('.vo-org-teams li', 'Plumbing');
    await page.run(HELP + "all('.vo-org-teams li', 'Plumbing')[0].scrollIntoView({ block: 'center' }); all('.vo-org-teams li', 'Plumbing')[0].querySelectorAll('.vo-btn')[1].click()");
    await page.picture(path.join(SHOTS, '8-delete-branch.png'));
    await page.tap('[aria-modal=true] .vo-btn--danger', 'Delete branch');
    await none('.vo-org-teams li', 'Plumbing');
    await page.until('the branch to go', async_('groups', "!d.groups.some((g) => g.key === 'branch:QA_PLUMBING')"), 30000);
    must((await (await fetch(ORG_URL + '/agents-list')).json()).agents.length === before, 'an agent is gone');
  });

  await check('in the office: the lines of a group chat meet at its name, which glows under the pointer and opens that chat', async () => {
    await usual();
    await page.key('Escape', 'Escape'); await none('.vo-window', 'Limits for the whole office');
    await show((await org('groups')).groups.find((g) => g.kind === 'branch' && g.members.length).key);
    await wait(400); if (!(await page.run(HELP + "return all('.cg-create').length"))) await page.tap('.cw-max');
    await page.tap('.cg-create'); await has('.vo-bw-row');
    await page.run(HELP + "const n = all('.vo-bw-look input, .vo-window input').find((e) => e.type === 'text' || !e.type); n.focus(); n.select()"); await page.type('Roof crew');
    for (const name of ['Astra', 'Clara', 'Main']) await page.tap('.vo-bw-row', name);
    await page.tap('.vo-bw-foot .vo-btn--primary'); await has('.cw-agent', 'Roof crew');
    await send('Who is up on the roof?'); await quiet();
    const key = (await org('groups')).groups.find((g) => g.name === 'Roof crew').key, session = (await org('groups/' + encodeURIComponent(key) + '/sessions')).sessions[0].id;
    await page.run(HELP + "all('.chatwin .cw-close, .chatwin [aria-label=\"Close\"]').forEach((b) => b.click())"); await none('.chatwin');
    const tag = () => page.run('const t = VOTalk.feature._debug().talks.find((x) => x.id === ' + S('g:' + session) + '), c = document.querySelector("canvas").getBoundingClientRect(); return t && t.tag && t.alpha === 1 ? { name: t.tag.name, x: c.left + t.tag.x + t.tag.w / 2, y: c.top + t.tag.y + t.tag.h / 2, glow: t.glow } : null');
    let at = null; for (let i = 0; i < 80 && at?.name !== 'Roof crew'; i++) { at = await tag(); await wait(200); }
    must(at?.name === 'Roof crew', 'its name is not on the lines: ' + S(at) + ' ' + S(await page.run('return VOTalk.feature._debug()')).slice(0, 700));
    await page.point(at.x, at.y); await wait(500); at = await tag(); must(at?.glow === 1, 'it does not glow: ' + S(at)); await page.picture(path.join(SHOTS, '8-name.png'));
    await page.point(at.x, at.y, true); await has('.cg-in'); await has('.cw-agent', 'Roof crew'); await has('.cg-thread .cw-msg.user', 'Who is up on the roof?');
    await page.point(5, 5);
  });

  await check('on a phone: the group chat fills the screen, its list is a drawer', async () => {
    const phone = await chrome.page(ORG_URL, { width: 390, height: 800, touch: true }), desk = page;
    page = phone;
    try {
      await page.until('the office', 'return !!window.voPL?.ready', 60000); await wait(1500);
      await page.run("voPL.openGroup('branch:QA_ENGINEERING')"); await has('.cg-in');
      await wait(900);
      await page.picture(path.join(SHOTS, '9-phone.png'));
      const wide = await page.run("return [...document.querySelectorAll('.cg-main, .cg-main *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('pre, .cg-scroll table'); }).map((e) => e.className).slice(0, 5)");
      must(!wide.length, 'wider than the phone: ' + wide);
      const small = await page.run(HELP + "return all('.cg-main button:not(.cw-ic, .cw-rail *), .cw-head button').map((e) => [e.className, Math.round(e.getBoundingClientRect().height)]).filter((x) => x[1] < 32)");
      must(!small.length, 'too small to touch: ' + S(small));
      await send('From my phone'); await quiet();
      await page.picture(path.join(SHOTS, '10-phone-answers.png'));
    } finally { page = desk; must(!phone.troubles.length, 'the phone page had troubles: ' + phone.troubles); await phone.close(); }
  });

  await check('the page had no errors', async () => { must(!page.troubles.length, page.troubles.join('\n')); });
} finally { await chrome.close(); }
function async_(route, truth) { return 'const d = await (await fetch("/api/org/' + route + '")).json(); return ' + truth; }
console.log(failed ? failed + ' failed' : 'all passed; pictures in ' + SHOTS);
process.exit(failed ? 1 : 0);
