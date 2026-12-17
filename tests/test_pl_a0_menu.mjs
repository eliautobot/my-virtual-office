// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the actual Agent Providers shell; intercept all requests, including the external API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { TABS } from '../app/provider-layer/client/js/ui/providers/agent-zero.js';

const kind = BUILTIN_MANIFESTS.find(m => m.id === 'agent-zero');
assert.equal(kind.menu, 'agent-zero');
assert.deepEqual(TABS.map(t => t.id), ['assistant', 'contexts']);
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  ${['ui-tokens','style','ui-modern','ui-themes','pl/css/agent-providers','pl/css/pl-office'].map(f => '<link rel="stylesheet" href="/'+f+'.css">').join('')}
  <body><script type="module">
  import * as AP from '/pl/js/ui/agent-providers.js';
  import { auth } from '/pl/js/core/auth.js';
  auth.set({ account:{id:1,name:'Owner'}, caps:{'connections.use':true,'connections.manage':true} });
  AP.init({ toast(text,level) { window.notice = {text,level}; }, chat:{ open(id,opts) { window.opened = {id,opts}; } } });
  await AP.open({id:7});
  </script>`;

async function check(browser, width) {
  const bad = '<img src=x onerror="throw 1">';
  const long = 'A9-_'.repeat(32);
  const p = { id:7, kind:kind.id, label:'Lab', scope:'installation', level:'manage', enabled:true,
    config:width === 390 ? { profile:long, project:bad, lifetime:'1' } : {},
    status:{ state:'connected' }, agents:[{ id:2, name:'Lab', nativeId:'main' }] };
  const errors = [], calls = [];
  let unblock;
  const delay = new Promise(resolve => { unblock = resolve; });
  const page = await browser.newPage({ viewport:{width, height:810}, serviceWorkers:'block' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), name = u.pathname;
    if (u.origin !== ORIGIN) return route.abort();
    if (name === '/') return route.fulfill({ contentType:'text/html', body:html });
    if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
      const file = path.join(APP, name.replace(/^\/pl\//, 'provider-layer/client/'));
      if (!file.startsWith(APP + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ body:fs.readFileSync(file), contentType:name.endsWith('.css') ? 'text/css' : 'text/javascript' });
    }
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (name === '/api/agent-providers') return send({ providers:[p], kinds:[{...kind, addable:true}] });
    if (name === '/api/agent-providers/call') {
      const { id, method, params } = req.postDataJSON();
      if (id !== 7 || method !== 'context.inspect' || Object.keys(params).join() !== 'id') {
        errors.push('Unexpected request'); return send({error:'Unexpected request'}, 400);
      }
      const key = params.id;
      calls.push(key);
      if (key === 'gone') return send({ error:bad }, 404);
      if (key === 'slow') await delay;
      if (key === long) return send({id:key, total:80, returned:2, active:true,
        items:[{type:'agent', timestamp:null, heading:bad}, {type:'tool', timestamp:1600000000, heading:long}],
        content:'private log body' });
      return send({id:key === 'wrong' ? 'other' : key, total:0, returned:0, active:false, items:[]});
    }
    if (['/api/office/hermes-api', '/api/provider-settings'].includes(name) && req.method() === 'GET') return send({});
    if (name.startsWith('/api/')) errors.push('Unexpected API: ' + name);
    return route.abort();
  });
  const panel = page.locator('.a0-menu');
  const tab = name => page.locator(`.ap-tabs [data-tab="${name}"]`).click();
  const action = name => panel.locator(`[data-action="${name}"]`);
  const checkPane = async () => {
    assert.equal(await panel.locator('img').count(), 0);
    assert(await panel.evaluate(e => [e,e.closest('.ap-pane')].every(n => n.scrollWidth <= n.clientWidth + 1)), 'Overflow on width ' + width);
  };
  try {
    await page.goto(ORIGIN);
    await tab('assistant');
    await panel.getByText(width === 390 ? '1 hour' : '24 hours', {exact:true}).waitFor();
    await panel.getByText(width === 390 ? bad : 'Agent Zero default', {exact:true}).waitFor();
    await checkPane();
    await action('connection').click();
    await page.locator('.ap-tabs [data-tab="connection"].on').waitFor();
    await tab('assistant');
    await action('contexts').click();
    const input = panel.getByLabel('Agent Zero context ID');
    const submit = panel.locator('[type="submit"]');
    for (const v of ['url/../../path', long + 'a', '']) {
      await input.fill(v);
      await input.press('Enter');
      await panel.getByText(/Paste just the ID/).waitFor();
      assert.equal(await input.getAttribute('aria-invalid'), 'true');
    }
    assert.deepEqual(calls, []);
    await input.fill('gone');
    await submit.click();
    await panel.getByRole('alert').waitFor();
    await checkPane();
    assert.equal(await action('open').count(), 0);
    await input.fill('wrong');
    await submit.click();
    await panel.getByText(/did not confirm/).waitFor();
    assert.equal(await action('open').count(), 0);
    await input.fill('slow');
    const start = page.waitForRequest(r => r.postData()?.includes('slow'));
    const finish = page.waitForResponse(r => r.request().postData()?.includes('slow'));
    await submit.click();
    await start;
    assert(await submit.isDisabled());
    await input.fill('empty');
    await submit.click();
    await panel.getByText('No activity to show.').waitFor();
    unblock();
    await (await finish).finished();
    await panel.getByText('empty', {exact:true}).waitFor();
    await input.fill('  ' + long + '  ');
    assert.equal(await action('open').count(), 0);
    await input.press('Enter');
    await panel.getByText(/Showing 2 of 80/).waitFor();
    await checkPane();
    assert.equal(await panel.locator('.op-main b').first().innerText(), long);
    assert.equal(await panel.getByText('private log body').count(), 0);
    await submit.click();
    await action('open').waitFor();
    assert.deepEqual(calls, ['gone','wrong','slow','empty',long,long]);
    if (width === 390) await action('open').click();
    else { await tab('assistant'); await action('chat').click(); }
    await page.waitForFunction(() => window.opened);
    assert.deepEqual(await page.evaluate(() => window.opened), {id:2, opts:width === 390 ? {session:{nativeKey:long}} : {}});
    assert.deepEqual(errors, []);
    console.log('PASS Agent Zero menu', width, 'defaults, ID validation, stale reads and chat routing');
  } finally {
    unblock();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}

const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) console.log('SKIP Agent Zero menu browser: playwright-core and Chrome required.');
else {
  const browser = await pw.chromium.launch({ executablePath:chrome, headless:true, args:['--no-sandbox'] });
  try { for (const width of [1360,390]) await check(browser, width); }
  finally { await browser.close(); }
}
