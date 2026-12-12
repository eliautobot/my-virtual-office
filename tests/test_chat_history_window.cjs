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
const root = path.join(__dirname, '../app/provider-layer/client');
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
  const rows = Array.from({ length: 1146 }, (_, i) => ({
    historyKey: 'k' + i,
    role: i % 2 ? 'assistant' : 'user',
    ts: 1700000000000 + i,
    text: 'item ' + i + (i % 17 ? '' : ' · line of text for a message that might wrap on the narrow screen.')
  }));
  let fail = false,
    delay = 45;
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
      const id = q.get('session'),
        before = q.get('before'),
        limit = +q.get('limit');
      calls.push({ id, before, limit });
      if (before) {
        await new Promise((r) => setTimeout(r, delay));
        if (fail) {
          fail = false;
          return route.fulfill({ status: 502, json: { error: 'unavailable' } });
        }
      }
      const data = id === '1' ? rows : [{ role: 'user', text: 'second chat', historyKey: 'only' }];
      const end = before ? Number(before) : data.length;
      const i = Math.max(0, end - limit);
      json = { messages: data.slice(i, end), historySource: 'provider', before: i ? String(i) : null };
    }
    return route.fulfill({ json });
  });
  await page.goto('https://office.invalid/');
  await page.evaluate(async (kind) => {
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
    window.s = document.querySelector('.cw-scroll');
    window.btn = document.querySelector('.cw-earlier');
    window.n = () => document.querySelectorAll('.cw-thread .cw-msg:not(.live)').length;
    window.topRow = () => document.querySelector('.cw-thread .cw-msg');
    window.goUp = () => {
      s.scrollTop = 56;
      window.a = topRow();
      window.y = a.getBoundingClientRect().top;
    };
    window.frame = (data) => c.frame({ session: 1, agent: 1, observed: true, run: 'new', ...data });
  }, kind);
  const wait = (fn) => page.waitForFunction(fn, null, { timeout: 4500 });
  await page.waitForTimeout(160);
  const initial = await page.evaluate(() => [n(), s.scrollTop, s.clientHeight, s.scrollHeight, btn.hidden]);
  console.log(kind, mobile ? 'mobile' : 'desktop', initial, calls.length);
  assert.equal(initial[0], 500);
  assert.equal(initial[4], false);
  assert.equal(calls.length, 1);
  assert.ok(initial[1] > 1000);
  assert.ok(Math.abs(initial[3] - initial[2] - initial[1]) <= 1, 'should open on latest');
  await page.evaluate(() => {
    document.querySelector('.cw-in').value = 'draft test';
    goUp();
  });
  await wait(() => n() === 660 && !btn.disabled);
  const diff = await page.evaluate(() => Math.abs(a.getBoundingClientRect().top - y));
  console.log('anchor displacement', diff);
  assert.ok(diff <= 1);
  assert.equal(calls.length, 2);
  fail = true;
  await page.evaluate(() => {
    goUp();
    s.dispatchEvent(new Event('scroll'));
    s.dispatchEvent(new Event('scroll'));
  });
  await wait(() => btn.textContent.includes('Retry'));
  assert.equal(calls.length, 3);
  assert.equal(await page.evaluate(() => n()), 660);
  await page.evaluate(() => btn.click());
  await wait(() => n() === 820);
  await page.evaluate(() => {
    frame({ delta: { text: 'live text', at: 0 } });
  });
  await wait(() => !!document.querySelector('.cw-msg.live'));
  const overlap = kind === 'codex' || kind === 'hermes';
  if (overlap) delay = 550;
  await page.evaluate(() => {
    window.live = document.querySelector('.cw-msg.live');
    goUp();
  });
  await wait(() => btn.disabled);
  if (!overlap) {
    await wait(() => n() === 980 && !btn.disabled);
    assert.ok(await page.evaluate(() => live && live.isConnected && live.textContent.includes('live text')));
  }
  rows.push({ historyKey: 'last', role: 'assistant', text: 'live text', ts: Date.now() });
  await page.evaluate(() => frame({ event: { type: 'run.end', status: 'ok' } }));
  await wait(() => n() === 981 && !document.querySelector('.cw-msg.live'));
  delay = 45;
  assert.ok(
    await page.evaluate(
      () => topRow().textContent.includes('item 166') && document.querySelector('.cw-in').value === 'draft test'
    )
  );
  for (const total of [1141, 1147]) {
    await page.evaluate(() => goUp());
    await page.waitForFunction((t) => n() === t, total, { timeout: 5000 });
  }
  assert.ok(
    await page.evaluate(
      () =>
        btn.hidden &&
        topRow().textContent.includes('item 0') &&
        new Set([...document.querySelectorAll('.cw-msg')].map((m) => m.dataset.id)).size === n()
    )
  );
  await page.evaluate(() => c.show(1, { session: 1 }));
  await page.waitForTimeout(120);
  delay = 450;
  const call = calls.length;
  await page.evaluate(() => goUp());
  await wait(() => btn.disabled);
  await page.evaluate(() => c.show(1, { session: 2 }));
  await page.waitForTimeout(620);
  assert.equal(calls.length, call + 2);
  assert.ok(await page.evaluate(() => n() === 1 && topRow().textContent.includes('second chat') && btn.hidden));
  assert.deepEqual(errors, []);
  console.log('PASS', kind, 'retry, draft, live reply, earliest, switch', calls.length);
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']
  });
  try {
    for (const [mobile, kind] of [
      [false, 'openclaw'],
      [true, 'hermes'],
      [false, 'codex'],
      [true, 'office']
    ])
      await test(browser, mobile, kind);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack.slice(0, 800));
  process.exitCode = 1;
});
