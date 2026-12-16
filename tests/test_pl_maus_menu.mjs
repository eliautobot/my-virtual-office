// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Node tests/test_pl_maus_menu.mjs. Also set OMB_CLI for an actual disposable paired workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { menuCall, MENU_WRITE } from '../app/provider-layer/server/providers/mausbot/menu.js';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';

const native = BUILTIN_MANIFESTS.find(m => m.id === 'mausbot');
const modelSelection = { instanceId: 'test', model: 'test-chat' };
function fixture() {
  const secret = 'NEVER-TO-MENU';
  const priv = { key: secret, cwd: secret, token: secret, messages: [{ text: secret }], config: { foo: secret } };
  const bots = [{ id: 'abc', name: '<img src=x>', modelSelection, ...priv }, { id: 'def', name: 'Scout' }];
  const group = { id: 'eng', name: 'Design', memberIds: ['abc'], defaultResponder: { kind: 'auto', fallbackBotId: 'abc' } };
  const routine = { id: 'timer', botId: 'abc', name: 'Calendar', prompt: 'Review the day', target: 'bot', enabled: false,
    schedule: { type: 'cron', expression: '0 8 * * 1-5', timeZone: 'UTC', key: secret } };
  const instances = [{ ...priv, instanceId: 'test', snapshot: { state: 'available' }, models: { default: 'test-chat' } }];
  const writes = [];
  const link = { full: true, admin: true, async request(method, url, body) {
    if (method === 'GET') {
      if (url === '/api/health') return { ...priv, version: '0.1.test', doctor: { checked: 3, problems: [] } };
      if (url === '/api/bots?messages=0') return { bots, groups: [{ ...group, ...priv }, { ...group, id: 'secret', name: secret, dm: true }] };
      if (url === '/api/instances') return { instances, ...priv };
      if (url === '/api/routines') return { routines: [{ ...routine, ...priv }, { ...routine, id: 'script', script: { key: secret }, prompt: secret }] };
    }
    writes.push({ method, url, body });
    if (url.startsWith('/api/groups')) return { group: { ...group, ...priv } };
    if (url.startsWith('/api/routines')) return { routine: { ...routine, ...priv } };
    if (url.startsWith('/api/bots')) return { bot: bots[0] };
    throw new Error('Unexpected route: ' + url);
  } };
  return { link, writes, bots, secret };
}

async function checks() {
  const { link, writes, bots, secret } = fixture();
  const call = (method, p) => menuCall(link, method, p);
  for (const name of ['overview','models.list','agents.list','channels.list','automations.list']) {
    assert(!JSON.stringify(await call(name)).includes(secret), name);
  }
  for (const method of ['toString','constructor','__proto__','agents.delete','automations.run']) {
    await assert.rejects(call(method), { code: 'unsupported' });
  }
  for (const method of Object.keys(MENU_WRITE)) {
    for (const permissions of [{ full: false }, { admin: false }]) {
      await assert.rejects(menuCall({ ...link, ...permissions }, method, {}), { code: 'forbidden' });
    }
  }
  assert(!('prompt' in (await menuCall({ ...link, admin: false }, 'automations.list')).routines[0]));
  const [a] = (await call('agents.list')).bots;
  const [channel] = (await call('channels.list')).channels;
  assert.equal(channel.defaultResponder.fallbackBotId, 'abc');
  const [, script] = (await call('automations.list')).routines;
  for (const [method, params] of [
    ['agents.create',{ changes: { name: 'A', cwd: '/' } }],
    ['agents.create',{ changes: { name: 'A', modelSelection: { ...modelSelection, model: 'gone' } } }],
    ['agents.update',{ ...a, id: '..', changes: { name: 'A' } }],
    ['channels.update',{ ...channel, changes: { defaultResponder: { kind: 'member', botId: 'def' } } }],
    ['channels.update',{ ...channel, changes: { memberIds: ['bot-from-other-workspace'] } }],
    ['channels.update',{ ...channel, changes: { memberIds: ['def'] } }],
    ['automations.update',{ ...script, changes: { prompt: 'change' } }],
    ['automations.update',{ ...script, changes: { enabled: 'false' } }],
  ]) await assert.rejects(call(method, params), { code: 'bad_request' });
  bots[0].title = 'Changed elsewhere';
  await assert.rejects(call('agents.update', { ...a, changes: { name: 'Scout' } }), { code: 'conflict' });
  assert.equal(writes.length, 0);
  assert.deepEqual(await call('agents.create', { changes: { name: 'Welcome', modelSelection } }), { agentId: 'abc' });
  assert.deepEqual(writes[0], { method: 'POST', url: '/api/bots', body: { name: 'Welcome', modelSelection, requireAvailableModel: true } });
  await call('channels.create', { changes: { name: 'Support', memberIds: ['def'], defaultResponder: { kind: 'mentions', key: secret } } });
  assert.deepEqual(writes[1].body.setup, { bulletin: '', defaultResponder: { kind: 'mentions' } });
  console.log('MausBot menu: permissions, revision checks, projections, paths and mutation allowlists passed.');
}
async function real() {
  const { startLab } = await import('./fixtures/mausbot/lab.mjs');
  const { endpoint, request } = await import('../app/provider-layer/server/providers/mausbot/http.js');
  const lab = await startLab();
  try {
    const { token } = await lab.api('/api/auth/pair', { label: 'Menu fixture', code: await lab.pairCode() });
    const base = endpoint(lab.url, true);
    const link = { full: true, admin: true, request: (method, url, body) => request(base, token, method, url, body) };
    const call = (method, p) => menuCall(link, method, p);
    assert.equal((await call('overview')).bots, lab.bots.length);
    const selection = lab.bots[0].modelSelection;
    assert((await call('models.list')).instances.some(x => x.id === selection.instanceId && x.models.includes(selection.model)));
    for (const [name, collection, values] of [
      ['agents', 'bots', { name: 'Assistant', title: 'QA', modelSelection: selection }],
      ['channels', 'channels', { name: 'Review', memberIds: lab.bots.map(b => b.id), defaultResponder: { kind: 'auto', fallbackBotId: lab.bots[0].id } }],
      ['automations', 'routines', { name: 'Daily review', botId: lab.bots[0].id, prompt: 'Check in', enabled: false,
        schedule: { type: 'cron', expression: '0 8 * * *', timeZone: 'UTC' } }],
    ]) {
      const created = await call(name + '.create', { changes: values });
      const id = created.agentId || created.id;
      const get = async () => (await call(name + '.list'))[collection].find(i => i.id === id);
      const row = await get();
      assert.equal(row.name, values.name);
      if (name === 'automations') assert.equal(row.enabled, false);
      if (name === 'channels') assert.deepEqual(row.defaultResponder, values.defaultResponder);
      await call(name + '.update', { id, revision: row.revision, changes: { name: 'Updated' } });
      assert.equal((await get()).name, 'Updated');
      assert.equal((await get()).enabled, row.enabled);
      console.log('MausBot native paired ' + name + ': create, reread, edit passed.');
    }
  } finally { await lab.close(); }
}

await checks();
if (process.env.OMB_CLI) await real();

async function browserCheck() {
  const pw = loadPlaywright(), chrome = findChrome();
  if (!pw || !chrome) { console.log('SKIP MausBot menu browser: playwright-core and Chrome required.'); return; }
  const browser = await pw.chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  try {
    for (const width of [1360, 390]) {
      const { link, writes } = fixture(), errors = [];
      const page = await browser.newPage({ viewport: { width, height: 830 } });
      page.setDefaultTimeout(3500);
      page.on('pageerror', e => errors.push(e.message));
      const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        ${['ui-tokens','style','ui-modern','ui-themes','pl/css/agent-providers','pl/css/pl-office'].map(f => '<link rel="stylesheet" href="/'+f+'.css">').join('')}
        <body><script type="module">
        import * as AP from '/pl/js/ui/agent-providers.js';
        import { auth } from '/pl/js/core/auth.js';
        auth.set({ account:{id:1,name:'Owner'}, caps:{'connections.use':true,'connections.manage':true} });
        AP.init({ toast(s) { window.lastToast = s; }, chat:{ open(id) { window.chatId = id; } } });
        await AP.open({id:7});
        </script>`;
      const p = { id: 7, kind: native.id, scope: 'installation', level: 'manage', enabled: true, label: 'Lab',
        config: { access: 'full' }, status: { state: 'connected' }, agents: [{ id: 2, name: 'Scout', nativeId: 'def' }] };
      await page.route('**/*', async route => {
        const req = route.request(), u = new URL(req.url()), name = u.pathname;
        if (u.origin !== ORIGIN) return route.abort();
        if (name === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
          const file = path.join(APP, name.replace(/^\/pl\//, 'provider-layer/client/'));
          if (!file.startsWith(APP + path.sep) || !fs.existsSync(file)) return route.abort();
          return route.fulfill({ body: fs.readFileSync(file), contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript' });
        }
        const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
        if (name === '/api/agent-providers') return json({ providers: [p], kinds: [{ ...native, addable: true }] });
        if (name === '/api/agent-providers/call') {
          const { method, params } = req.postDataJSON();
          return json(await menuCall(link, method, params));
        }
        return name.startsWith('/api/') ? json({}) : route.abort();
      });
      await page.goto(ORIGIN);
      const tab = name => page.click('.ap-tabs [data-tab="' + name + '"]');
      const action = name => page.locator('.ap-tabbody [data-action="' + name + '"]');
      const form = page.locator('.ap-tabbody form');
      const noOverflow = async () => assert(await page.locator('.ap-tabbody').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Overflow at ' + width);
      await tab('overview');
      await page.getByText('Diagnostics').waitFor();
      await tab('agents');
      await action('edit').first().click();
      await noOverflow();
      assert.equal(await page.locator('.ap-tabbody img').count(), 0);
      await form.locator('[name="title"]').fill('Writer');
      await form.locator('[type=submit]').click();
      await page.click('.ap-no');
      assert.equal(writes.length, 0);
      await form.locator('[type=submit]').click();
      await page.click('.ap-yes');
      await action('new').waitFor();
      assert.deepEqual(writes.at(-1).body, { title: 'Writer' });
      await tab('channels');
      await action('new').click();
      await noOverflow();
      await form.locator('[name=name]').fill('Review');
      await form.locator('[name=members]').first().check();
      await form.locator('[type=submit]').click();
      await page.click('.ap-yes');
      await action('new').waitFor();
      assert.deepEqual(writes.at(-1).body.memberIds, ['abc']);
      await tab('automations');
      await action('new').click();
      await noOverflow();
      await form.locator('[name=name]').fill('Standup');
      await form.locator('[name=botId]').selectOption('def');
      await form.locator('[name=prompt]').fill('Summarize changes');
      await form.locator('[name=repeat]').selectOption('weekdays');
      await form.locator('[name=at]').fill('09:30');
      await form.locator('[type=submit]').click();
      await page.click('.ap-yes');
      await action('new').waitFor();
      assert.equal(writes.at(-1).body.schedule.expression, '30 9 * * 1-5');
      assert.equal(writes.at(-1).body.enabled, false);
      link.admin = false;
      await tab('agents');
      await action('chat').first().waitFor();
      assert.equal(await action('edit').count(), 0);
      assert.equal(await action('new').count(), 0);
      await action('chat').last().click();
      assert.equal(await page.evaluate(() => window.chatId), 2);
      assert.deepEqual(errors, []);
      await page.close();
      console.log('MausBot menu: confirmed changes, cancel, scoped controls and chat passed at width ' + width);
    }
  } finally { await browser.close(); }
}
assert.deepEqual(native.menuWrite.slice().sort(), Object.keys(MENU_WRITE).sort());
await browserCheck();
