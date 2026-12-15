// Synthetic, intercepted network only. Run directly with node; no office, model or account.
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core'));
} catch {
  console.log('SKIP: set PLAYWRIGHT_CORE_PATH');
  process.exit(0);
}
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
if (!fs.existsSync(chrome)) {
  console.log('SKIP: set CHROME_PATH');
  process.exit(0);
}
const root = path.resolve(__dirname, '../app/provider-layer/client');
const end = 'End of section eight.';
const table = '|Memory|Owner|Purpose|\n|---|---|---|\n|Personal|Agent|individua';
const start = 'Paragraph. '.repeat(800).slice(0, 7998 - table.length) + '\n\n' + table;
const answer = start + 'l preferences|\n|Office|Team|Shared work|\n|Project|Owner|Deliverables|\n\n## 7. Next\n\n' +
  'Example text. '.repeat(300) + '\n\n## 8. Done\n\n' + end;
const mod = f => import('../app/provider-layer/server/' + f);
async function history(kind, state) {
  const { Chat } = await mod('chat/chat.js');
  const office = new Chat({
    agents: { get: id => ({ enabled: true, id, key: 'a', connectionId: 1 }), canUse: () => true },
    sessions: { get: () => ({ id: 1, agentId: 1, key: 's' }) }, bus: { on() {} }, transcripts: { read: () => [] }
  });
  const query = { role: 'user', content: 'Explain this' };
  const cut = start + '\n...(truncated)...';
  const text = state.fail ? cut : answer;
  const done = state.done;
  if (kind === 'openclaw') {
    const { LinkChat } = await mod('providers/openclaw/chat.js');
    const row = { role: 'assistant', content: cut, __openclaw: { id: 'm', truncated: true, reason: 'display-cap' } };
    const adapter = new LinkChat({ offers: k => k === 'chat.message.get', request: async k =>
      k === 'chat.history' ? { messages: done ? [query, row] : [query], sessionId: 'sid' } :
        state.fail ? { ok: false, unavailableReason: 'not_found' } :
          { ok: true, message: { role: 'assistant', content: answer, __openclaw: { id: 'm' } } }
    }, { kind, emit() {} });
    office.call = (_, __, p) => adapter.history(p);
  } else if (kind === 'hermes') {
    const { historyOf } = await mod('providers/hermes/translate.js');
    office.call = async () => ({ authoritative: true, messages: historyOf(done ?
      [query, { role: 'assistant', content: text, truncated: state.fail }] : [query]) });
  } else if (kind === 'codex') {
    const { historyOf } = await mod('providers/codex/translate.js');
    const items = [{ type: 'userMessage', content: [{ type: 'text', text: query.content }] }];
    if (done) items.push({ type: 'agentMessage', text, truncated: state.fail });
    office.call = async () => ({ authoritative: true, messages: historyOf([{ id: 'turn', items }]) });
  } else if (kind === 'claude-code') {
    // The SDK adapter relies on the account's office transcript, not terminal history.
    const rows = [{ role: 'user', text: query.content, ts: 1 }];
    if (done) rows.push({ role: 'assistant', text, ts: 2, meta: state.fail ? { historyPreview: 'provider' } : {} });
    office.transcripts.read = () => rows;
    office.call = async () => ({ messages: [] });
  } else {
    const { OfficeBridge } = await mod('office-bridge.mjs');
    const bridge = Object.create(OfficeBridge.prototype);
    const messages = [{ role: 'user', text: query.content }];
    if (done) messages.push({ role: 'assistant', text, meta: state.fail ? { historyPreview: 'provider' } : {} });
    bridge.request = async () => ({ messages, authoritative: true });
    office.call = (_, name, p) => bridge.handle({ id: 1 }, name, p);
  }
  office.linkOf = () => ({});
  return office.history({account: {id: 1}}, 1, 1, {limit: 500});
}
async function test(browser, mobile, kind) {
  const ctx = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1
  });
  const page = await ctx.newPage(),
    errors = [],
    calls = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('pageerror', e.stack.slice(0, 330));
  });
  const state = { done: false, fail: false };
  const sessions = [1, 2].map((id) => ({ id, key: 'test' + id, agentId: 1, label: 'Chat ' + id, updatedAt: Date.now() }));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url()),
      p = url.pathname,
      q = url.searchParams;
    if (url.hostname !== 'office.invalid') return route.abort();
    if (p === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:14px sans-serif}*{box-sizing:border-box}.hidden{display:none!important}:root{--panel:#fff;--text:#223;--line:#ccc;--vo-topbar-h:0px}</style><link rel="stylesheet" href="/css/chat.css"><link rel="stylesheet" href="/css/pl-office.css"><div class="chat-layer"></div>'
      });
    if (p.startsWith('/js/') || p.startsWith('/css/')) return route.fulfill({ path: path.join(root, p) });
    let json = { ok: true };
    if (p === '/api/chat/can') json = { ok: true, kind, caps: { sessions: true } };
    if (p === '/api/chat/recent') json = { sessions, projects: [] };
    if (p === '/api/providers/history') {
      calls.push(q.get('session'));
      json = q.get('session') === '1' ? await history(kind, state) :
        { messages: [{role: 'user', text:'Second conversation'}] };
    }
    return route.fulfill({ json });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } });
  });
  await page.goto('https://office.invalid/');
  const open = () => page.evaluate(async (kind) => {
    const { create } = await import('/js/ui/chat-window.js');
    const { auth } = await import('/js/core/auth.js');
    const { S } = await import('/js/core/state.js');
    auth.set({ account: { id: 1, displayName: 'Tester' }, caps: { 'chat.use': true } });
    S.agentList = [{ id: 1, i: 0, key: 'a', name: 'Test', emoji: '🤖', provider: { label: kind, kind } }];
    const mgr = {
      layer: () => document.querySelector('.chat-layer'),
      front() {},
      changed() {},
      closed() {},
      holder() {},
      count: () => 1,
      rects: () => [],
      isFront: () => true,
      canOpen: () => true,
      claimVoice() {},
      put() {}
    };
    window.c = create({ toast: (m) => console.log(m) }, mgr, { id: 1, mode: 'max' });
    await c.show(1, { session: 1 });
    window.frame = data => c.frame({ session: 1, agent: 1, observed: true, run: 'new', ...data });
  }, kind);
  await open();
  const wait = fn => page.waitForFunction(fn, null, {timeout: 5500});
  const check = async () => {
    await wait(() => !document.querySelector('.cw-msg.live') &&
      document.querySelector('.cw-msg.assistant')?.textContent.includes('End of section eight.'));
    const row = page.locator('.cw-thread .cw-msg.assistant');
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('tbody tr').count(), 3);
    assert.ok((await row.textContent()).includes('individual preferences'));
    assert.ok(!(await row.textContent()).includes('...(truncated)...'));
    await page.evaluate(() => { window.copied = null; document.querySelector('.cw-msg.assistant [data-a="copy"]').click(); });
    assert.ok(await page.evaluate(expected => window.copied === expected, answer), 'clipboard differs from original Markdown');
  };
  await page.evaluate(({ kind, answer }) => {
    if (kind === 'hermes') frame({ event: {type:'native',ev:{op:'seg',k:'text',at:0}} });
    for (let at=0; at < answer.length; at+=3980) frame({delta:{text:answer.slice(at, at+3980), at}});
  }, {kind,answer});
  await wait(() => document.querySelector('.cw-msg.live')?.textContent.includes('End of section eight.'));
  state.done = true;
  await page.evaluate(() => frame({event:{type:'run.end',status:'ok'}}));
  await check();
  await page.evaluate(() => c.show(1, {session:2}));
  await wait(() => document.querySelector('.cw-thread')?.textContent.includes('Second conversation'));
  await page.evaluate(() => c.show(1, {session:1}));
  await check();
  state.fail = true;
  await page.reload();
  await open();
  await wait(() => !!document.querySelector('.cw-msg.assistant [role="note"]'));
  await page.evaluate(() => document.querySelector('.cw-msg.assistant [data-a="copy"]').click());
  assert.ok(await page.evaluate(t => window.copied === t, start + '\n...(truncated)...'));
  state.fail = false;
  await page.reload();
  await open();
  await check();
  assert.deepEqual(errors, []);
  console.log('PASS', kind, mobile ? 'mobile' : 'desktop', 'live, final, table, copy, session switch, preview, reload');
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']
  });
  try {
    for (const kind of ['openclaw', 'hermes', 'codex', 'claude-code', 'office']) {
      for (const mobile of [true, false]) {
        console.log('Testing', kind, mobile ? 'mobile' : 'desktop');
        await test(browser, mobile, kind);
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack.slice(0, 800));
  process.exitCode = 1;
});
