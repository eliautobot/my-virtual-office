// The files agents work on, in the Agent PC, with the real programs of every provider (a lab started with ORG_LAB_PROVIDERS=1): an
// agent writes and reads files far outside its own folder, and with no chat open the live view shows them, they open byte for byte
// (a Word file as words), are saved from the office, and follow what the agent does next. What it never shows: credentials.
//
// Run: tests/tools/org-lab.sh test files        (pictures in $ORG_LAB_HOME/files)
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openChrome } from './orglab/chrome.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { ORG_URL, ORG_LAB_ROOT: ROOT, ORG_LAB_MODEL, ORG_LAB_HOME = '/tmp/mvo-org-qa' } = process.env, SHOTS = path.join(ORG_LAB_HOME, 'files');
if (!ORG_URL || !ROOT || !ORG_LAB_MODEL) { console.error('run this with tests/tools/org-lab.sh test files'); process.exit(2); }
if (!/^http:\/\/127\.0\.0\.1:19\d\d\d$/.test(ORG_URL)) { console.error('refusing ' + ORG_URL + ': only a lab on this machine'); process.exit(2); }
const only = process.argv.slice(2), S = JSON.stringify, sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, turns = 0;
const must = (truth, words) => { if (!truth) throw new Error(words); };
async function check(name, body) { const t = Date.now(); try { await body(); console.log('ok   ' + name + '  (' + Math.round((Date.now() - t) / 1000) + ' s)'); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message || e).slice(0, 1200)); } }
const call = async (base, route, body, method = body ? 'POST' : 'GET') => { const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: S(body) } : {}) }); const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data }; };
const office = (...a) => call(ORG_URL, ...a), model = (...a) => call(ORG_LAB_MODEL, ...a);
const until = async (what, look, timeout = 60000) => { const end = Date.now() + timeout; let last; for (;;) { last = await look(); if (last) return last; if (Date.now() > end) throw new Error(what + ' did not happen in ' + timeout / 1000 + ' s'); await sleep(400); } };

// name, its worker in the scripted model, how its own tools write and read
const CREW = [
  { name: 'Main', worker: 'main', kind: 'openclaw', write: (p, c) => ['write', { path: p, content: c }], read: p => ['read', { path: p }] },
  { name: 'Astra', worker: 'astra', kind: 'hermes', nth: 0, write: (p, c) => ['write_file', { path: p, content: c }], read: p => ['read_file', { path: p }] },
  { name: 'Dex', worker: 'dex', kind: 'codex', write: (p, c) => ['exec_command', { cmd: 'cat > ' + S(p) + " <<'EOF'\n" + c + 'EOF', sandbox_permissions: 'require_escalated', justification: 'lab' }], read: p => ['exec_command', { cmd: 'head -c 100 ' + S(p), sandbox_permissions: 'require_escalated', justification: 'lab' }] },
  { name: 'Opal', worker: 'opal', kind: 'opencode', write: (p, c) => ['write', { filePath: p, path: p, content: c }], read: p => ['read', { filePath: p, path: p }] },
  { name: 'Gravity', worker: 'gravity', kind: 'antigravity', write: (p, c) => ['write_file', { Path: p, Content: c }], read: p => ['read_file', { Path: p }] },
  { name: 'Nano', worker: 'nano', kind: 'nanobot', write: (p, c) => ['write_file', { path: p, content: c }], read: p => ['read_file', { path: p }], texts: true, home: path.join(ROOT, 'nanobot', 'nanobot-home', 'workspace') },
  // (nanobot: its gateway shows a chat its own workspace only, and takes nothing back: the office saves the file it sees itself)
];
const agents = (await office('/api/pl/agents')).data.agents;
const docx = (() => { const f = path.join(ROOT, 'run', 'plan.docx'); execFileSync('python3', ['-c', "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],'w');z.writestr('word/document.xml','<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>Words in a Word file</w:t></w:r></w:p></w:body></w:document>');z.close()", f]); return readFileSync(f); })();

/** An agent of the crew at work: a folder for its files, a chat of its own, and one turn after another in it. */
async function hire(who) {
  const agent = agents.filter(a => a.provider?.kind === who.kind)[who.nth || 0], far = who.home || path.join(ROOT, 'far', who.worker), id = agent?.officeId;
  if (!agent) throw new Error(who.name + ' is not in the office');
  mkdirSync(far, { recursive: true }); if (!who.home) for (const d of [path.dirname(far), far]) chmodSync(d, 0o777);
  const session = (await office('/api/chat-sessions/create', { agent: agent.id })).data.session.id;
  /** One turn of the agent in which it uses one of its tools; what it asks leave for is allowed. */
  const turn = async ([name, args], said) => {
    const words = said + ' (' + process.pid + '-' + ++turns + ')';   // (the scripted model gives the same words the same answer)
    await model('/lab/fallback', { worker: who.worker, step: { call: { name, arguments: args }, say: 'Done.' } });
    const { data } = await office('/api/providers/runs', { agent: agent.id, session, input: words, text: words });
    must(data.runId, 'the turn did not start: ' + S(data).slice(0, 300));
    let events = []; const allowed = new Set();
    return until('the end of the turn', async () => {
      // (an ended run is told of for a moment only)
      const r = await office('/api/providers/runs/events?run=' + data.runId);
      if (r.data.events?.length) events = r.data.events.map(x => x.event || x);
      for (const e of events) if (e.type === 'approval.requested' && !allowed.has(e.approvalId)) { allowed.add(e.approvalId); await office('/api/providers/approvals', { run: data.runId, approval: e.approvalId, approved: true, decision: 'allow-once' }); }
      return (r.status === 404 || r.data.done || events.some(x => x.type === 'run.end')) && events;
    }, 90000);
  };
  return { far, id, turn };
}

for (const who of CREW.filter(c => !only.length || only.includes(c.worker))) {
  let far, id, turn;
  try { ({ far, id, turn } = await hire(who)); } catch (e) { failed++; console.log('FAIL ' + who.name + ': ' + e.message); continue; }
  const live = async () => (await office('/api/previews?after=0')).data.live.agents.find(a => a.agentId === id);
  const shown = (file, ms = 20000) => until(path.basename(file) + ' in the live view', async () => (await live())?.files.find(f => (f.rootId === 'computer' ? f.path : f.path.split('/').pop()) === (f.rootId === 'computer' ? file : path.basename(file))), ms);
  const at = f => '/api/agent-pc/' + encodeURIComponent(id) + '/' + f.route + '?' + new URLSearchParams({ rootId: f.rootId, path: f.path });
  const tell = async f => { const r = await office(at({ ...f, route: 'descriptor' })); must(r.status === 200, S(r.data)); return r.data.preview; };
  const bytes = async f => Buffer.from(await (await fetch(ORG_URL + at({ ...f, route: 'content' }))).arrayBuffer());
  const words = '# From ' + who.name + '\n' + 'a line with ü and 漢字\n'.repeat(400), report = path.join(far, 'report of ' + who.worker + '.md'), plan = path.join(far, 'plan.docx');
  let file;

  await check(who.name + ': a file it writes outside its folder is in the live view, with no chat open', async () => {
    const events = await turn(who.write(report, words), 'write the report');
    must(existsSync(report), 'its tool wrote nothing: ' + S(events.filter(e => /^tool.end|run.end/.test(e.type)).map(e => [e.type, String(e.text || e.error || '').slice(0, 300)])).slice(0, 900));
    file = await shown(report); must(file.op === 'write', 'it is shown as ' + file.op);
  });
  await check(who.name + ': it opens byte for byte', async () => { must((await bytes(file)).equals(readFileSync(report)), 'other bytes'); const d = await tell(file); must(d.kind === 'markdown' && d.editable, S(d)); });
  await check(who.name + ': it is edited from the office, and not over the agent\'s own change', async () => {
    const d = await tell(file), put = (content, revision) => office('/api/agent-pc/' + encodeURIComponent(id) + '/file', { rootId: file.rootId, path: file.path, content, revision }, 'PUT');
    const r = await put('# Edited in the office\n', d.revision); must(r.status === 200, S(r.data)); must(readFileSync(report, 'utf8') === '# Edited in the office\n', 'the file was not changed');
    writeFileSync(report, 'the agent went on\n'); const late = await put('mine\n', r.data.preview.revision); must(late.status === 409, 'a stale save was taken: ' + S(late.data)); must(readFileSync(report, 'utf8') === 'the agent went on\n', 'the agent\'s work was lost');
  });
  await check(who.name + ': a file it reads follows, and a Word file is read', async () => {
    writeFileSync(plan, docx); chmodSync(plan, 0o666); await turn(who.read(plan), 'read the plan');
    if (who.texts) { const f = path.join(far, 'notes.txt'); writeFileSync(f, 'plain notes'); await turn(who.read(f), 'read the notes'); const n = await shown(f); must((await bytes(n)).toString() === 'plain notes', 'other bytes'); }
    const f = await shown(plan), page = await office(at({ ...f, route: 'view' }));
    if (who.texts) must(page.status === 200 || /only sends/.test(page.data?.error?.message), S(page.data).slice(0, 300)); else must(page.status === 200 && page.data.includes('Words in a Word file'), S(page.data).slice(0, 300));
  });
  await check(who.name + ': a credential it reads is not shown', async () => {
    const secret = path.join(far, '.env'); writeFileSync(secret, 'PASSWORD=lab\n'); await turn(who.read(secret), 'read the settings'); await sleep(2500);
    must(!S(await live() || {}).includes('.env'), 'it is in the live view'); must((await office(at({ rootId: 'computer', path: secret, route: 'content' }))).status === 403, 'it opens');
  });
  await check(who.name + ': its own folder is listed', async () => {
    const pc = (await office('/api/agent-pc/' + encodeURIComponent(id))).data, home = pc.roots?.find(r => r.id === 'home');
    must(pc.recent.some(r => r.title === path.basename(report)), 'the report is not in its work'); if (who.texts) return;
    must(home?.online, 'it has no folder: ' + S(pc.roots)); const tree = await office('/api/agent-pc/' + encodeURIComponent(id) + '/tree?rootId=home&path='); must(tree.status === 200, S(tree.data));
  });
}

// ── work somebody started in the provider's own program ──
if (!only.length || only.includes('elsewhere')) {
  // (a client of its own in the lab's network, orglab/elsewhere.mjs; its first step is over before the office can have heard of it)
  const inside = readdirSync('/proc').find(p => { try { return /^\d+$/.test(p) && readFileSync('/proc/' + p + '/cmdline', 'utf8').includes('orglab/model.py') && readFileSync('/proc/' + p + '/cmdline', 'utf8').includes(new URL(ORG_LAB_MODEL).port); } catch { return false; } });
  const port = Number(new URL(ORG_URL).port), home = n => 'http://127.0.0.1:' + (port + n), key = (...f) => readFileSync(path.join(ROOT, ...f), 'utf8').trim(), full = { access: 'full' };
  const THERE = { main: ['main', { url: 'ws://127.0.0.1:' + (port + 4), auth: 'token', ...full }, () => ({ token: key('oc', 'token') })], astra: ['default', { url: home(12), auth: 'token', ...full }, () => ({ token: key('hermes-astra', 'session-token') })],
    dex: ['codex', { mode: 'websocket', url: 'ws://127.0.0.1:' + (port + 18), ...full }, () => ({ token: key('codex', 'secret') })], opal: ['build', { url: home(24), ...full }, () => ({ secret: key('opencode', 'secret') })] };
  for (const who of CREW.filter(c => THERE[c.worker])) await check(who.name + ': a file it writes for somebody who asked it elsewhere is in the live view', async () => {
    const { far, id } = await hire(who), [agentKey, config, secrets] = THERE[who.worker], file = path.join(far, 'elsewhere of ' + who.worker + '.md');
    // (Codex is asked every 8 seconds: its turn goes on for as long after the file is written, which is then told from the thread)
    const [name, args] = who.write(file, 'x\n'), call = { name, arguments: who.kind === 'codex' ? { ...args, cmd: args.cmd + '\nsleep 9' } : args };
    await model('/lab/script', { worker: who.worker, replace: true, steps: [{ delay_ms: 1500, call, say: 'Done.' }] });
    const there = promisify(execFile)('nsenter', ['-t', inside, '-U', '-n', '--preserve-credentials', process.execPath, fileURLToPath(new URL('./orglab/elsewhere.mjs', import.meta.url)), who.kind, S({ agentKey, input: 'write it (' + process.pid + ')', config, secrets: secrets() })], { timeout: 90000 }).catch(e => ({ stdout: e.stdout || S({ error: e.message }) }));
    const shown = until(path.basename(file) + ' in the live view', async () => (await office('/api/previews?after=0')).data.live.agents.find(a => a.agentId === id && a.working)?.files.find(f => f.title === path.basename(file)), 25000).catch(e => e);
    const said = JSON.parse((await there).stdout.trim().split('\n').at(-1)); must(said.ended === 'ok', S(said));
    const f = await shown; if (f instanceof Error) throw f; must(f.op === 'write', S(f));
  });
}

if (!only.length || only.includes('others')) {
  await check('Zero: a file its answer names is in the live view and opens; it takes none back', async () => {
    const zero = agents.find(a => a.provider?.kind === 'agent-zero'), session = (await office('/api/chat-sessions/create', { agent: zero.id })).data.session.id, words = 'write a report (' + process.pid + ')';
    await model('/lab/fallback', { worker: 'zero', step: { say: 'Saved to `/a0/usr/workdir/lab-report.md`, not to `/a0/usr/workdir/nowhere.md`.' } }); await office('/api/providers/runs', { agent: zero.id, session, input: words });
    const f = await until('its report', async () => (await office('/api/previews?after=0')).data.live.agents.find(a => a.agentId === zero.officeId)?.files.find(x => x.title === 'lab-report.md'), 40000);
    const at = r => '/api/agent-pc/' + encodeURIComponent(zero.officeId) + '/' + r + '?' + new URLSearchParams({ rootId: f.rootId, path: f.path }); must((await (await fetch(ORG_URL + at('content'))).text()) === '# From Zero\n', 'other words');
    const d = (await office(at('descriptor'))).data.preview; must(!d.editable && /Agent Zero/.test(d.why), S(d)); must(!(await office('/api/agent-pc/' + encodeURIComponent(zero.officeId))).data.recent.some(r => r.title === 'nowhere.md'), 'a file that is not there is in its work');
  });
  await check('Clara: the office runs her program itself: a file outside her folder opens where it is', async () => {
    const file = path.join(ROOT, 'far', 'clara.md'), id = 'claude-code-clara'; mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, '# Clara\n');
    const r = await office('/api/agent-pc/' + id + '/activity', { kind: 'file', path: file, toolName: 'Read' }); must(r.data.exists && r.data.rootId === 'computer', S(r.data));
    must((await (await fetch(ORG_URL + '/api/agent-pc/' + id + '/content?' + new URLSearchParams({ rootId: 'computer', path: file }))).text()) === '# Clara\n', 'other words');
    const own = await office('/api/agent-pc/' + id + '/activity', { kind: 'file', path: path.join(ROOT, 'office', 'data', 'vo-config.json'), toolName: 'Read' }); must(own.status === 403, S(own.data));
  });
}

// ── at the screen ──
if (!only.length || only.includes('screen')) {
  mkdirSync(SHOTS, { recursive: true });
  const chrome = await openChrome(ORG_LAB_HOME), page = await chrome.page(ORG_URL + '/', { width: 1440, height: 900 });
  const who = CREW[0], { far, id, turn } = await hire(who), notes = path.join(far, 'screen notes.md'), code = path.join(far, 'tool.py');
  const live = "const w = document.querySelector('#agentPreviewPanel .agent-pc-live'); const text = () => w?.querySelector('.agent-pc-live-stage')?.innerText || w?.querySelector('iframe')?.srcdoc || '';";
  const pc = "const p = document.querySelector('#agentPreviewPanel'); ", see = (what, look, ms) => page.until(what, look, ms), shot = name => page.picture(path.join(SHOTS, name + '.png'));
  try {
    await see('the office', 'return !!(window.VirtualOfficePreviews && document.querySelector("canvas"))', 60000); await sleep(2500);
    await check('Screen: a bubble over the desk shows the file an agent works on, with no chat open', async () => {
      await turn(who.write(notes, '# Working title\n\nFirst words of the agent.\n'), 'write notes');
      await see('the bubble', "return [...document.querySelectorAll('.agent-preview-bubble')].some(b => getComputedStyle(b).display !== 'none' && b.innerText.includes('screen notes.md'))", 15000);
      await see('its words', "return [...document.querySelectorAll('.agent-preview-bubble iframe')].some(f => f.srcdoc.includes('First words of the agent'))", 15000); await shot('1-bubble');
    });
    await check('Screen: the Agent PC opens on what its agent does, and follows it', async () => {
      const tab = (file, source) => ({ agentId: id, kind: 'file', rootId: 'computer', path: path.join(far, file), title: file, source, workspaceOnly: true });
      await office('/api/agent-pc/' + encodeURIComponent(id) + '/state', { state: { section: 'recent', activeKey: '', tabs: [tab('old one.md', 'tool:edit'), tab('kept by a person.md', 'agent-pc:recent')] } }, 'PUT');
      await page.run('window.VirtualOfficePreviews.openPC(' + S(id) + ')');
      await see('the live view', live + "return !!w && text().includes('First words of the agent')", 15000); await shot('2-live');
      await see('only the tabs a person opened', pc + "const t = p.querySelector('.agent-preview-tabs').innerText; return t.includes('kept by a person') && !t.includes('old one')", 5000); await page.tap('.agent-preview-tab-close');
      await turn(who.write(code, Array.from({ length: 90 }, (_, i) => 'line_' + i + ' = ' + i).join('\n') + '\n'), 'write code');
      await see('the next file', live + "return text().includes('line_40 = 40')", 15000);
      await turn(['edit', { path: code, edits: [{ oldText: 'line_70 = 70', newText: 'line_70 = "changed"' }] }], 'change a line');
      await see('the change', live + "return text().includes('line_70 = \"changed\"')", 15000);
      await see('the changed line in sight', live + "const s = w.querySelector('.agent-pc-live-stage'); return s.scrollTop > 200", 5000); await shot('3-follows');
      await page.tap('.agent-pc-live-file', 'screen notes.md'); await see('the chosen file', live + "return text().includes('First words of the agent') && w.innerText.includes('Follow the agent')", 8000);
      await page.tap('.agent-pc-live-follow'); await see('the agent\'s again', live + "return text().includes('line_70')", 8000);
    });
    await check('Screen: a text is edited and saved, undone, and never over the agent\'s own change', async () => {
      await page.tap('[data-preview-action="edit"]'); await see('the editor', pc + "const t = p.querySelector('textarea'); return !!t && t.value.includes('line_70')", 10000);
      const put = async v => { await page.run(pc + "const t = p.querySelector('.agent-pc-editor textarea'); t.focus(); t.setSelectionRange(0, " + (v.all ? 't.value.length' : '0') + ')'); await page.type(v.text); };
      await put({ text: 'edited_here = True\n' }); await see('unsaved', pc + "return p.querySelector('.agent-pc-editor-bar').innerText.includes('Not saved yet')"); await shot('4-edit');
      await page.tap('[data-do="save"]'); await see('saved', pc + "return p.querySelector('.agent-pc-toast')?.innerText.includes('saved')", 10000); must(readFileSync(code, 'utf8').startsWith('edited_here = True\nline_0 = 0'), 'the file was not saved');
      await page.tap('.agent-pc-toast button', 'Undo'); await until('the undo', async () => readFileSync(code, 'utf8').startsWith('line_0 = 0'), 10000);
      await sleep(600); await page.tap('[data-preview-action="edit"]'); await see('the editor again', pc + "return !!p.querySelector('textarea')", 10000); await put({ text: 'mine = 1\n' });
      await turn(['edit', { path: code, edits: [{ oldText: 'line_3 = 3', newText: 'line_3 = "agent"' }] }], 'change line three');
      await see('the warning', pc + "return p.querySelector('.agent-pc-notice').innerText.includes('changed while you were editing')", 15000); must(await page.run(pc + "return p.querySelector('textarea').value.startsWith('mine = 1')"), 'the draft is gone'); await shot('5-conflict');
      await page.tap('[data-do="save"]'); await see('the refusal', pc + "return p.querySelector('.agent-pc-toast')?.innerText.includes('was changed since')", 10000); must(readFileSync(code, 'utf8').includes('line_3 = "agent"'), 'the agent\'s change was lost');
      await page.tap('.agent-pc-notice button', 'Take the new version'); await see('the new version', pc + "return p.querySelector('textarea')?.value.includes('line_3 = \"agent\"') && !p.querySelector('textarea').value.includes('mine')", 10000); await page.tap('[data-do="cancel"]');
    });
    await check('Screen: a Word file and one nothing can show; its lists open files outside its folder', async () => {
      const plan = path.join(far, 'plan.docx'), odd = path.join(far, 'odd.bin'); writeFileSync(plan, docx); writeFileSync(odd, Buffer.from([0, 1, 2, 3])); await turn(who.read(plan), 'read plan'); await turn(['exec', { command: 'head -c 2 ' + S(odd) }], 'look at it');
      await page.tap('[data-agent-pc-section="recent"]'); await see('the list', pc + "return ['plan.docx','odd.bin','tool.py'].every(n => p.querySelector('.agent-pc-browser')?.innerText.includes(n))", 15000); await shot('6-recent');
      await page.tap('.agent-pc-resource-row', 'plan.docx'); await see('its words', pc + "return p.querySelector('iframe')?.srcdoc.includes('Words in a Word file')", 10000); await shot('7-word');
      await page.tap('[data-agent-pc-section="recent"]'); await page.tap('.agent-pc-resource-row', 'odd.bin'); await see('the card', pc + "return p.querySelector('.agent-pc-file-card')?.innerText.includes('no preview')", 10000); await shot('8-card');
      await page.tap('[data-agent-pc-section="files"]'); await see('its folder', pc + "return p.querySelectorAll('.agent-pc-tree-row').length > 0", 10000);
    });
    await check('Screen: when the work is done the bubble goes; a deleted file says so', async () => {
      await turn(['exec', { command: 'rm ' + S(notes) }], 'remove the notes'); await page.tap('[data-agent-pc-section="recent"]'); await page.tap('.agent-pc-resource-row', 'screen notes.md');
      await see('that it is gone', pc + "return /deleted|no longer/i.test(p.querySelector('.agent-pc-notice').innerText + p.querySelector('.agent-preview-render-surface').innerText)", 10000); await shot('9-gone');
      await page.run("document.querySelector('[data-preview-action=\"close\"]').click()"); await see('the empty floor', "return !window.VirtualOfficePreviews.isBubbleVisible(" + S(id) + ')', 60000);
    });
    const troubles = page.troubles.filter(t => !/WebGL|GPU|favicon/i.test(t)); await check('Screen: nothing went wrong in the page', async () => must(!troubles.length, troubles.slice(0, 5).join(' | ')));
  } finally { await chrome.close(); }
}
console.log(failed ? failed + ' failed' : 'all well');
process.exit(failed ? 1 : 0);
