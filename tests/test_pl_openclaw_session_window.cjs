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
  const inputs = [], models = [];
  const sessions = [{ id: 1, key: 'agent:a:latest', agentId: 1, label: 'Most recent', updated: Date.now() }];
  let allow = false;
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
    if (p === '/api/chat/can') json = { ok: true, kind, caps: { sessions: true, models:true, effort:true, branch: true, archive: true, titles: true } };
    if (p === '/api/chat/recent') json = { sessions, ocAccess: { manage: true, full: true }, projects: [] };
    if (p === '/api/chat-sessions/open') {
      const { key } = route.request().postDataJSON();
      calls.push(key);
      if (!allow) return route.fulfill({ status: 404, json: { message: 'Exact chat unavailable' } });
      json = { session: { id: 202, key, label: 'Exact chat', agentId: 1, updated: Date.now() } };
    }
    if (p === '/api/chat/search') json = { source: 'local', results: [] };
    if (p === '/api/providers/models') {
      models.push(q.get('session'));
      json = { default:'p/old', models:[{id:'p/native',label:'External',effort:[]}] };
    }
    if (p === '/api/providers/openclaw/input') {
      const x = route.request().postDataJSON();
      inputs.push(x);
      json = { status:'interrupted', dismissed:true };
    }
    if (p === '/api/providers/history') {
      calls.push(Number(q.get('session')));
      json = { messages: [{ role: 'user', text: 'Target ' + q.get('session'), historyKey: 't' }], historySource: 'provider',
        session:{model:'p/native',effort:null}, openclaw:{ nativeSessionId:'sid', inputCan:{steer:true,dismiss:true,stop:true}, activeRunId:'run-active',
          inputs:[{state:'queued',id:'wait',text:'Waiting',runId:'run-pending',steerNow:'available'},{state:'cancelled',id:'gone',text:'Cancelled'}] } };
    }
    return route.fulfill({ json });
  });
  page.setDefaultTimeout(3000);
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
    await c.show(1, { session: { nativeKey: '1' } });
  }, kind);
  assert.deepEqual(calls, ['1']);
  const card = page.locator('.cw-blk-card');
  await card.waitFor();
  assert.ok(await card.getByText('Retry').isVisible());
  assert.ok(await card.getByText('New chat').isVisible());
  assert.equal(await page.locator('.cw-thread').getByText('Target 1').count(), 0);
  allow = true;
  await card.getByText('Retry').click();
  await page.locator('.cw-thread').getByText('Target 202').waitFor({ timeout: 3000 });
  assert.deepEqual(calls, ['1', '1', 202]);
  await page.evaluate(() => c.show(1, { session: 'agent:a:old' }));
  assert.deepEqual(calls, ['1', '1', 202, 'agent:a:old', 202]);
  await page.waitForFunction(() => document.querySelector('.cw-model .cw-tool-lb').textContent === 'External');
  assert.equal(models.at(-1),'202');
  assert.equal(await page.locator('.cw-effort').isVisible(),false);
  for (const action of ['steerNow','dismissInput','stopObserved']) {
    if (action === 'stopObserved') page.once('dialog', d=>d.accept());
    const before = calls.length;
    await page.locator(`[data-oc="${action}"]`).click();
    for (let i=0; i<60 && calls.length === before; i++) await page.waitForTimeout(25);
    assert.ok(calls.length > before);
    assert.deepEqual(inputs.at(-1), {agent:1,session:202,nativeSessionId:'sid',action,
      ...(action==='dismissInput' ? {id:'gone'} : {runId: action==='steerNow' ? 'run-pending' : 'run-active'})});
  }
  await page.locator('[data-view="projects"]').first().evaluate(e => e.click());
  assert.match(await page.locator('.cw-list').textContent(), /not sent to OpenClaw/);
  await page.locator('.cw-back').first().evaluate(e => e.click());
  await page.locator('[data-more="1"]').first().evaluate(e => e.click());
  const text = await page.locator('body').textContent();
  for (const label of ['Fork with history', 'New nested chat', 'Rename on OpenClaw', 'Delete on OpenClaw', 'Hide in this office']) {
    assert.ok(text.includes(label), label);
  }
  assert.deepEqual(errors, []);
  console.log('PASS', mobile ? 'mobile' : 'desktop', 'exact keys, no fallback, retry, project copy, session menu');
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
      [true, 'openclaw']
    ])
      await test(browser, mobile, kind);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack.slice(0, 800));
  process.exitCode = 1;
});
