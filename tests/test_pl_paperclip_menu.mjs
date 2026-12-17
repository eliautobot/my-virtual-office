// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the actual Agent Providers shell; intercept all requests, including the external API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { TABS } from '../app/provider-layer/client/js/ui/providers/paperclip.js';

const kind = BUILTIN_MANIFESTS.find(m => m.id === 'paperclip');
assert.equal(kind.menu, 'paperclip');
assert.deepEqual(TABS.map(t => t.id), ['team', 'chats']);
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
  const long = 'A-9_'.repeat(60);
  const agents = [
    {id:'main',name:'Assistant',title:'Team lead',role:'ceo',adapterType:'codex_local',status:'idle'},
    {id:'designer',name:'Assistant',title:bad,role:'design',reportsTo:'main',status:'running',adapterType:'openclaw_gateway'},
    {id:'long',name:long,title:long,role:'engineering',reportsTo:'missing',status:'pending_approval'},
  ];
  const p = { id:7, kind:kind.id, label:'Lab', scope:'installation', level:'manage', enabled:true,
    config:{}, status:{state:'connected'}, agents:agents.map((a,i)=>({id:10+i,name:a.name,nativeId:a.id})) };
  const errors = [], calls = [];
  let unblock, fail = true, empty = false, removed = false, malformed = false;
  const delay = new Promise(resolve => { unblock = resolve; });
  const page = await browser.newPage({viewport:{width,height:810},serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), name = u.pathname;
    if (u.origin !== ORIGIN) return route.abort();
    if (name === '/') return route.fulfill({contentType:'text/html',body:html});
    if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
      const file = path.join(APP, name.replace(/^\/pl\//,'provider-layer/client/'));
      if (!file.startsWith(APP+path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({body:fs.readFileSync(file),contentType:name.endsWith('.css')?'text/css':'text/javascript'});
    }
    const send = (json,status=200)=>route.fulfill({json,status});
    if (name === '/api/agent-providers') return send({providers:[p],kinds:[{...kind,addable:true}]});
    if (name === '/api/agent-providers/call') {
      const {id,method,params} = req.postDataJSON();
      const agentId = params?.agentId;
      calls.push([id,method,params]);
      if (method === 'team.list') return send({companyId:'company',agents:empty?[]:removed?agents.slice(1):agents});
      if (method === 'chat.inspect') {
        if (fail) { fail=false; return send({error:bad},400); }
        if (malformed) return send({session:{key:'@new'}});
        if (agentId === 'long') {
          await delay;
          return send({session:{key:'conv-late',title:'Late data'}});
        }
        if (agentId === 'main') return send({session:null});
        if (agentId === 'designer') return send({session:{
          key:'conv-exact',title:bad,updatedAt:1770999999000,body:'HIDDEN',
        }});
      }
      errors.push('Unexpected request');
      return send({error:'Unexpected request'},400);
    }
    if (['/api/office/hermes-api','/api/provider-settings'].includes(name) && req.method()==='GET') return send({});
    if (name.startsWith('/api/')) errors.push('Unexpected API: '+name);
    return route.abort();
  });
  const panel=page.locator('.paperclip-menu');
  const tab=name=>page.locator(`.ap-tabs [data-tab="${name}"]`).click();
  const action=name=>panel.locator(`[data-action="${name}"]`);
  const checkPane=async()=>{
    assert.equal(await panel.locator('img').count(),0);
    assert(await panel.evaluate(e=>[e,e.closest('.ap-pane')].every(n=>n.scrollWidth<=n.clientWidth+1)), 'Overflow on '+width);
  };
  try {
    await page.goto(ORIGIN);
    await tab('team');
    const search=panel.getByLabel('Search team');
    await search.waitFor();
    await panel.getByText('Reports to Assistant').waitFor();
    await panel.getByText('pending approval').waitFor();
    await checkPane();
    await search.fill('no match');
    assert.equal(await action('inspect').count(),0);
    await search.fill('openclaw_gateway');
    await action('inspect').click();
    await panel.getByRole('alert').waitFor();
    assert.equal(await action('open').count(),0);
    await checkPane();
    await action('retry').click();
    await panel.getByText(bad,{exact:true}).waitFor();
    const select = panel.locator('select');
    assert.equal(await select.inputValue(),'1');
    assert(!(await panel.textContent()).includes('HIDDEN'));
    await checkPane();
    const start = page.waitForRequest(r=>r.postData()?.includes('"long"'));
    const finish = page.waitForResponse(r=>r.request().postData()?.includes('"long"'));
    await select.selectOption('2');
    await start;
    assert.equal(await action('open').count(),0);
    await select.selectOption('0');
    await panel.getByText('No conversation yet').waitFor();
    unblock();
    await (await finish).finished();
    await panel.getByRole('button',{name:'Open desk'}).waitFor();
    assert(!(await panel.textContent()).includes('Late data'));
    malformed=true;
    await action('refresh').click();
    await panel.getByRole('alert').waitFor();
    assert.equal(await action('open').count(),0);
    malformed=false;
    removed = true;
    await action('refresh').click();
    await panel.getByText(/no longer visible/).waitFor();
    assert.equal(await action('open').count(),0);
    removed = false;
    empty = true;
    await action('refresh').click();
    await panel.getByText(/No agents found/).waitFor();
    empty = false;
    await tab('team');
    await search.fill(width===390 ? 'designer' : 'codex_local');
    await action('inspect').click();
    await action('open').waitFor();
    assert.equal(await select.inputValue(),width===390?'1':'0');
    assert.equal(await page.evaluate(()=>window.opened),undefined);
    await action('open').click();
    await page.waitForFunction(()=>window.opened);
    assert.deepEqual(await page.evaluate(()=>window.opened),width===390 ?
      {id:11,opts:{session:{nativeKey:'conv-exact'}}} : {id:10,opts:{}});
    for (const [id,method,params] of calls) {
      assert.equal(id,7);
      if (method==='team.list') assert.deepEqual(params,{});
      else {
        assert.equal(method,'chat.inspect');
        assert(agents.some(a=>a.id===params.agentId));
      }
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Paperclip menu',width,'team search, safe reads, stale responses and exact Agent Chat routing');
  } finally {
    unblock();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}
const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) console.log('SKIP Paperclip menu browser: playwright-core and Chrome required.');
else {
  const browser = await pw.chromium.launch({ executablePath:chrome, headless:true, args:['--no-sandbox'] });
  try { for (const width of [1360,390]) await check(browser, width); }
  finally { await browser.close(); }
}
