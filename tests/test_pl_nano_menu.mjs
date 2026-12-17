// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real Agent Providers and confirmation dialogs; every network request is intercepted in the browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { TABS } from '../app/provider-layer/client/js/ui/providers/nanobot.js';

const kind = BUILTIN_MANIFESTS.find(m => m.id === 'nanobot');
assert.equal(kind.menu, 'nanobot');
assert.deepEqual(TABS.map(t => t.id), ['assistant', 'chats', 'models', 'skills', 'approvals', 'settings', 'services', 'automations']);
for (const write of ['skill.toggle', 'sessions.restore', 'pairing.resolve', 'recovery.continue', 'recovery.dismiss']) assert(kind.menuWrite.includes(write));

const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  ${['ui-tokens','style','ui-modern','ui-themes','pl/css/agent-providers','pl/css/pl-office'].map(f => '<link rel="stylesheet" href="/'+f+'.css">').join('')}
  <body><script type="module">
  import * as AP from '/pl/js/ui/agent-providers.js';
  import { auth } from '/pl/js/core/auth.js';
  auth.set({ account:{id:1,name:'Owner'}, caps:{'connections.use':true,'connections.manage':true} });
  AP.init({ toast(text,level) { window.notice = {text,level}; }, chat:{ open(id,opts) { window.opened = {id,opts}; } } });
  await AP.open({id:7});
  </script>`;

async function check(browser, width, full) {
  const p = { id: 7, kind: kind.id, scope: 'installation', level: 'manage', enabled: true, label: 'Lab',
    config: { access: full ? 'full' : 'chat' }, status: { state: 'connected' }, agents: [{ id: 2, name: 'Kit', nativeId: 'main' }] };
  const bad = '<img src=x onerror="throw 1">';
  const long = 'a'.repeat(128);
  const overview = { agentName: 'Kit ' + bad, version: '0.5.1', model: long, clientId: long, sessionCount: 2,
    uploads: false, streaming: null, models: [{ id: 'fast', label: 'Fast', model: long, active: true },
      { id: 'other', label: bad + long, model: 'second' }],
    // Send these even to chat-only UI to verify it independently enforces the connection scope.
    settings:{ order:[0,1],contextTokens:32768,outputTokens:2048,temperature:0,supportsImages:true,
      imageFallback:false,toolIterations:50,concurrentSubagents:2,web:false,shell:true,workspaceRestriction:true,
      mcpServers:0,heartbeat:false } };
  const sessions = [{ key: 'one', model: 'hello%20world', title: 'First ' + long, running: true, archived: false, updatedAt: 1600000000000 },
    { key: 'two', title: 'Second ' + bad, running: false, archived: true, updatedAt: 1500000000000 }];
  const skills = [{ name: 'Notes', source: 'Workspace', description: long, available: true, enabled: false, toggle: true },
    { name: 'Offline', source: 'Local', description: bad, available: false, enabled: false, toggle: true },
    { name: 'Built-in', source: 'Bundled', description: 'Read only', available: true, enabled: true, toggle: false }];
  const writes = [], errors = [];
  let n=10;
  const saved=[],reviews=[];
  const requests = [{review:'approve-ticket',channel:'demo',sender:'verified-id',created:Date.now(),expires:Date.now()+60000},
    {review:'deny-ticket',channel:'test',sender:'unverified-id',created:Date.now(),expires:Date.now()+60000}];
  const interrupted = {key:'recover',title:'Interrupted call',recovery:true,
    interruption:{review:'resume-ticket',canContinue:true,attempts:1,uncertainTools:true}};
  sessions.push(interrupted);
  let failRead = true, failWrite = true, firstStatus = true;
  const page = await browser.newPage({ viewport: { width, height: 810 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), name = u.pathname;
    if (u.origin !== ORIGIN) return route.abort();
    if (name === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
      const file = path.join(APP, name.replace(/^\/pl\//, 'provider-layer/client/'));
      if (!file.startsWith(APP + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ body: fs.readFileSync(file), contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript' });
    }
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (name === '/api/agent-providers') {
      const row = firstStatus ? { ...p, status:{state:'connecting'}, agents:[] } : p;
      firstStatus = false;
      return send({ providers: [row], kinds: [{ ...kind, addable: true }] });
    }
    if (name === '/api/agent-providers/call') {
      const { id, method, params } = req.postDataJSON();
      if (id !== 7) errors.push('Wrong connection');
      if (method==='settings.read') return send({sections:[
        {key:'runtime',label:'Runtime',revision:'first',fields:[{id:'limit',label:'Limit',type:'number',value:n,min:1,max:100,step:1}]},
        {key:'order',label:'Model fallback order',revision:'second',fields:[{id:'order',label:'Order',type:'order',value:['One','Two'],options:['One','Two','Three']}]}
      ],providers:[{name:bad,configured:true}]});
      if (method==='settings.update') {saved.push(params);n=params.values.limit||n;return send({ok:true});}
      if (method==='integrations.list') return send({mcp:[{name:'lab',label:bad,status:'Ready',installed:true,configured:true}],channels:[],usage:{month:7}});
      if (method==='jobs.list') return send({jobs:[{id:'job',name:bad,enabled:true,locked:true}]});
      if (method==='pairing.list') {assert(full);return send({requests});}
      if (method==='pairing.resolve') {
        reviews.push({method,params});
        requests.splice(requests.findIndex(r=>r.review===params.review),1);
        return send({ok:true,action:params.action});
      }
      if (method==='recovery.continue') {
        reviews.push({method,params});
        sessions.splice(sessions.indexOf(interrupted),1);
        return send({ok:true,action:method});
      }
      if (method === 'overview') return send(overview);
      if (method === 'sessions') return send({ sessions });
      if (method === 'skills') {
        if (failRead) { failRead = false; return send({ error: bad }, 502); }
        return send({ skills });
      }
      writes.push({ method, params });
      if (method === 'skill.toggle') {
        if (failWrite) { failWrite = false; return send({ ok: false }); }
        skills[0].enabled = params.enabled;
      } else if (method === 'sessions.restore') sessions[1].archived = false;
      else return send({ error: 'Unexpected mutation' }, 400);
      return send({ ok: true });
    }
    return name.startsWith('/api/') ? send({}) : route.abort();
  });
  const section = page.locator('.nb-menu');
  const tab = name => page.locator(`.ap-tabs [data-tab="${name}"]`).click();
  const action = name => section.locator(`[data-action="${name}"]`);
  const checkPane = async () => {
    assert.equal(await section.locator('img').count(), 0);
    assert(await section.evaluate(e => [e,e.closest('.ap-pane')].every(n => n.scrollWidth <= n.clientWidth + 1)),
      'Horizontal overflow on width ' + width);
  };
  try {
    await page.goto(ORIGIN);
    // No status frame at all: a stale connection view must recover on its own.
    await page.locator('.ap-chat:enabled').waitFor();
    await tab('assistant');
    await section.getByText('Not reported').waitFor();
    await section.getByText('Unavailable').waitFor();
    await section.getByText(/Open chat to start/).waitFor();
    for (const label of ['Model defaults','Tools and runtime']) {
      assert.equal(await section.getByText(label, { exact:true }).count(), full ? 1 : 0);
    }
    if (full) {
      const value = name => section.locator('.kv2').filter({hasText:name}).locator('b').innerText();
      assert.equal(await value('Temperature'), '0');
      assert.equal(await value('Web tools'), 'Off');
      assert.equal(await value('MCP servers'), '0');
    }
    await checkPane();
    await action('models').click();
    await section.getByText('Default', { exact: true }).waitFor();
    assert.equal(await section.getByText('Default call order').count(), full ? 1 : 0);
    if (full) {
      assert.deepEqual(await section.locator('.kv2 span').allTextContents(), ['Primary','Fallback 1']);
      assert.deepEqual(await section.locator('.kv2 b').allTextContents(), ['Fast',bad + long]);
    }
    await checkPane();
    await tab('skills');
    await action('retry').waitFor();
    await checkPane();
    await action('retry').click();
    await section.getByText('Unavailable', { exact: true }).waitFor();
    await checkPane();
    assert.equal(await action('toggle').count(), full ? 1 : 0);
    if (full) {
      await action('toggle').click();
      await page.click('.ap-no');
      assert.equal(writes.length, 0);
      await action('toggle').click();
      await page.click('.ap-yes');
      await page.waitForFunction(() => window.notice?.level === 'bad');
      assert.equal(await action('toggle').innerText(), 'Enable');
      await action('toggle').click();
      await page.click('.ap-yes');
      await section.getByRole('button', { name: 'Disable', exact: true }).waitFor();
      assert.deepEqual(writes, Array(2).fill({ method:'skill.toggle', params:{name:'Notes',enabled:true} }));
    }
    await tab('settings');
    if (!full) await section.getByText(/Choose Chat and management/).waitFor();
    else {
      const limit=section.getByLabel('Limit');
      await limit.fill('22');
      await section.getByText('Review changes').click();
      await page.click('.ap-no');
      assert(!saved.length);
      await section.getByText('Review changes').click();
      await page.click('.ap-yes');
      await page.waitForFunction(()=>document.querySelector('.nb-body input')?.getAttribute('value')==='22');
      assert.deepEqual(saved[0],{key:'runtime',revision:'first',values:{limit:22}});
      await section.locator('.nb-section').selectOption('1');
      await section.getByText('Move down').first().click();
      await section.getByText('Add fallback').click();
      await checkPane();
      await section.getByText('Review changes').click();
      await page.click('.ap-yes');
      await page.waitForFunction(()=>document.querySelector('.nb-body [data-order] b')?.textContent.includes('One'));
      assert.deepEqual(saved[1].values.order,['Two','One','Three']);
      await tab('services');
      await section.getByText('Reconnect',{exact:true}).waitFor();
      await checkPane();
      await tab('automations');
      await section.getByText('Managed by nanobot').waitFor();
      assert.equal(await section.locator('[data-op=toggle]').count(),0);
      await checkPane();
    }
    await tab('approvals');
    if (full) {
      await section.getByText('verified-id',{exact:true}).waitFor();
      await checkPane();
      await action('approve').first().click();
      await page.locator('.ap-confirm .ap-decl p').filter({hasText:'verified-id'}).waitFor();
      await page.click('.ap-no');
      assert.equal(reviews.length,0);
      await action('approve').first().click();
      await page.click('.ap-yes');
      await section.getByText('verified-id',{exact:true}).waitFor({state:'hidden'});
      await action('deny').first().click();
      await page.click('.ap-yes');
      await section.getByText('No channel pairing requests',{exact:false}).waitFor();
      assert.deepEqual(reviews.map(r=>r.params),['approve','deny'].map(action=>({review:action+'-ticket',action,confirmed:true})));
    } else {
      await section.getByText(/Choose Chat and management/).waitFor();
      assert.equal(await action('approve').count(),0);
    }
    await tab('chats');
    await section.getByText('Working').waitFor();
    await checkPane();
    if (full) {
      await action('dismiss').click();
      await page.click('.ap-no');
      assert.equal(reviews.length,2);
      await action('continue').click();
      await page.click('.ap-yes');
      await section.getByText('Interrupted call').waitFor({state:'hidden'});
      assert.deepEqual(reviews[2],{method:'recovery.continue',params:{review:'resume-ticket',key:'recover',confirmed:true}});
    } else assert.equal(await action('continue').count(),0);
    await section.locator('input').fill('hello world');
    assert.equal(await action('open').count(), 1);
    await section.locator('input').fill('Missing');
    await section.getByText(/No matches/).waitFor();
    await section.locator('input').fill('');
    await section.locator('select').selectOption('Archived');
    assert.equal(await action('open').count(), 0);
    assert.equal(await action('restore').count(), full ? 1 : 0);
    if (full) {
      await action('restore').click();
      await page.click('.ap-yes');
      await section.getByText('Working').waitFor();
      assert.deepEqual(writes[2], { method:'sessions.restore', params:{key:'two'} });
      assert.equal(writes.length, 3);
      await section.locator('input').fill('Second');
      await action('open').click();
      await page.waitForFunction(() => window.opened);
      assert.deepEqual(await page.evaluate(() => window.opened), { id:2, opts:{session:{nativeKey:'two'}} });
    } else {
      sessions.length = 0;
      await action('refresh').click();
      await section.getByText(/No chats yet/).waitFor();
      await action('chat').click();
      await page.waitForFunction(() => window.opened);
      assert.equal(await page.evaluate(() => window.opened.id), 2);
      assert.equal(writes.length, 0);
    }
    assert.deepEqual(errors, []);
    console.log('PASS nanobot menu', width, p.config.access);
  } finally {
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}
const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) console.log('SKIP nanobot menu browser: playwright-core and Chrome required.');
else {
  const browser = await pw.chromium.launch({ executablePath:chrome, headless:true, args:['--no-sandbox'] });
  try {
    for (const width of [1360, 390]) for (const full of [false, true]) await check(browser, width, full);
  } finally { await browser.close(); }
}
