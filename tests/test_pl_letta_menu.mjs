// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the actual Agent Providers shell; intercept all requests, including the external API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { TABS } from '../app/provider-layer/client/js/ui/providers/letta.js';

const kind = BUILTIN_MANIFESTS.find(m => m.id === 'letta');
assert.equal(kind.menu, 'letta');
assert.deepEqual(TABS.map(t => t.id), ['agents', 'conversations', 'memory', 'runs']);
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  ${['ui-tokens','style','ui-modern','ui-themes','pl/css/agent-providers','pl/css/pl-office'].map(f => '<link rel="stylesheet" href="/'+f+'.css">').join('')}
  <body><script type="module">
  import * as AP from '/pl/js/ui/agent-providers.js';
  import { auth } from '/pl/js/core/auth.js';
  auth.set({ account:{id:1,name:'Owner'}, caps:{'connections.use':true,'connections.manage':true} });
  AP.init({ toast(text,level) { window.notice = {text,level}; }, chat:{ open(id,opts) { window.opened = {id,opts}; } } });
  await AP.open({id:7});
  </script>`;

async function check(browser, width, full=false) {
  const bad = '<img src=x onerror="throw 1">';
  const long = 'A-9_'.repeat(60);
  const agents = [
    {id:'agent-main',name:'Assistant',model:'Model 1'},
    {id:'agent-designer',name:'Assistant',model:'Model 2',description:bad},
    {id:'agent-long',name:long,description:long},
  ];
  const p = { id:7, kind:kind.id, label:'Lab', scope:'installation', level:'manage', enabled:true,
    config:full?{access:'full'}:{}, status:{state:'connected'}, agents:agents.map((a,i)=>({id:10+i,name:a.name,nativeId:a.id})) };
  const errors = [], calls = [];
  let unblock, fail = true, empty = false;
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
      if (method === 'agents.edit') return send({id:agentId,name:'Assistant',description:bad,model:'lab/first',system:'private prompt',temperature:0,strict:false,revision:'v1'});
      if (method === 'models.list') return send({models:[{id:'lab/first'},{id:'lab/second'}]});
      if (method === 'agents.update' || method==='memory.update') return send({ok:true});
      if (method === 'tools.list') return send({tools:[{id:'tool-1',name:'Search',description:bad,attached:true,requiresApproval:false}]});
      if (method === 'tools.approval') return send({ok:true});
      if (method === 'approvals.review') return send({pending:true,requestId:'message-1',revision:'approved-snapshot',
        calls:[{name:'lookup',args:bad},{name:'read',args:'{}'}]});
      if (method === 'approvals.resolve') return send({ok:true,count:2,requestId:'message-1'});
      if (method === 'runs.list') return send({runs:[{id:'run-abc',conversation:'conv-sample',status:'running'}]});
      if (method === 'memory.read') return send({label:'human',value:'private memory',limit:70,revision:'block-v1'});
      if (method === 'agents.list') return send({agents:empty?[]:agents});
      if (method === 'agents.details') return send({id:agentId,agentType:'letta_v1_agent',model:'Model 2',
        contextWindow:32768,maxTokens:4096,temperature:0,toolCount:3,tools:['search',bad,long],source_code:'hidden source'});
      if (method === 'memory.list') {
        if (fail) { fail = false; return send({error:bad},400); }
        return send({blocks:[
          {label:'human',length:8,limit:10,readOnly:true,description:bad,value:'hidden block text'},
          {label:long,length:34,limit:null,description:long},
        ]});
      }
      if (method === 'conversations.edit') return send({archived:true,context_window_limit:32768,summary:'Desk',revision:'v2'});
      if (method === 'conversations.update') return send({ok:true});
      if (method === 'conversations.list') {
        if (agentId === 'agent-long') {
          await delay;
          return send({sessions:[{key:'conv-late',title:'Late data'}]});
        }
        if (agentId === 'agent-main') return send({sessions:[]});
        if (agentId === 'agent-designer') return send({sessions:[
          {key:'conv-sample',title:long,updatedAt:1770999999000},
          {key:'conv-resume',title:bad,updatedAt:0},
        ]});
      }
      errors.push('Unexpected request');
      return send({error:'Unexpected request'},400);
    }
    if (['/api/office/hermes-api','/api/provider-settings'].includes(name) && req.method()==='GET') return send({});
    if (name.startsWith('/api/')) errors.push('Unexpected API: '+name);
    return route.abort();
  });
  const panel=page.locator('.letta-menu');
  const tab=name=>page.locator(`.ap-tabs [data-tab="${name}"]`).click();
  const action=name=>panel.locator(`[data-action="${name}"]`);
  const checkPane=async()=>{
    assert.equal(await panel.locator('img').count(),0);
    assert(await panel.evaluate(e=>[e,e.closest('.ap-pane')].every(n=>n.scrollWidth<=n.clientWidth+1)), 'Overflow on '+width);
  };
  try {
    await page.goto(ORIGIN);
    await tab('agents');
    await panel.getByText(/never approves tool/).waitFor();
    await panel.getByText(bad,{exact:true}).waitFor();
    await checkPane();
    if (full) {
      assert(!(await panel.textContent()).includes('private prompt'));
      await action('edit').first().click();
      const editor=panel.locator('.editor');
      await editor.getByRole('option',{name:'lab/second'}).waitFor({state:'attached'});
      await editor.getByLabel('Model').selectOption('lab/second');
      assert.equal(await editor.getByLabel('System prompt').inputValue(),'private prompt');
      await checkPane();
      await action('review').click();
      await page.locator('.ap-no').click();
      assert(!calls.some(x=>x[1]==='agents.update'));
      await action('review').click();
      await page.locator('.ap-yes').click();
      await action('tools').first().click();
      assert.deepEqual(calls.find(x=>x[1]==='agents.update')[2],{agentId:'agent-main',changes:{model:'lab/second'},revision:'v1',confirm:true});
      await action('detach').waitFor();
      await action('rule').click();
      await page.locator('.ap-no').click();
      assert(!calls.some(x=>x[1]==='tools.approval'));
      await checkPane();
      await action('back').click();
      fail=false;
      await action('memory').first().click();
      await action('block').first().click();
      await editor.getByLabel('Block contents').fill('Revised');
      await checkPane();
      await action('review').click();
      await page.locator('.ap-yes').click();
      await action('block').first().waitFor();
      assert.deepEqual(calls.find(x=>x[1]==='memory.update')[2],{agentId:'agent-main',label:'human',revision:'block-v1',value:'Revised',confirm:true});
      await tab('runs');
      await action('cancel').click();
      await page.getByText(/Includes runs from other clients/).waitFor();
      await page.locator('.ap-no').click();
      assert(!calls.some(x=>x[1]==='conversations.cancel'));
      await tab('conversations');
      await panel.locator('select').selectOption('1');
      await action('session').first().click();
      await editor.getByLabel('Archive status').selectOption('false');
      await editor.getByLabel('Context window limit').fill('8192');
      await checkPane();
      await action('review').click();
      await page.locator('.ap-yes').click();
      await action('session').first().waitFor();
      assert.deepEqual(calls.find(x=>x[1]==='conversations.update')[2],{agentId:'agent-designer',key:'conv-sample',
        changes:{archived:false,context_window_limit:8192},revision:'v2',confirm:true});
      await checkPane();
      await action('approval').first().click();
      await action('decide').waitFor();
      await checkPane();
      assert(await action('decide').isDisabled());
      const fields=panel.locator('.editor select');
      await fields.nth(0).selectOption('allow');
      assert(await action('decide').isDisabled());
      await fields.nth(1).selectOption('deny');
      await action('decide').click();
      await page.locator('.ap-no').click();
      assert(!calls.some(x=>x[1]==='approvals.resolve'));
      await action('decide').click();
      await page.locator('.ap-yes').click();
      await panel.getByText(/recorded all 2/).waitFor();
      assert.deepEqual(calls.find(x=>x[1]==='approvals.resolve')[2],{agentId:'agent-designer',key:'conv-sample',
        requestId:'message-1',revision:'approved-snapshot',choices:[true,false],confirm:true});
      await checkPane();
      assert.deepEqual(errors,[]);
      console.log('PASS Letta management',width,'model edits, memory, tool rules, scoped approvals and cancellation warning');
      return;
    }
    assert.equal(await action('edit').count(),0);
    await panel.getByLabel('Search agents').fill('agent-designer');
    assert(!calls.some(c=>c[1]==='agents.details'));
    await action('details').click();
    const box=panel.locator('.letta-details');
    await box.getByText('search',{exact:true}).waitFor();
    assert.match(await box.textContent(),/Temperature:\s*0/);
    assert(!(await box.textContent()).includes('hidden source'));
    assert.equal(await page.evaluate(()=>!!window.opened),false);
    await checkPane();
    await action('details').click();
    assert(await box.isHidden());
    await action('memory').click();
    await panel.getByRole('alert').waitFor();
    await checkPane();
    await action('retry').click();
    await panel.getByText('Read-only in Letta').waitFor();
    assert.equal(await panel.locator('select').inputValue(),'1');
    assert.equal(await panel.locator('.op-bar i').evaluate(el=>el.style.width),'80%');
    assert(!(await panel.textContent()).includes('hidden block text'));
    await checkPane();
    await tab('conversations');
    const select = panel.locator('select');
    const search = panel.getByLabel('Search conversations');
    await search.waitFor();
    assert.equal(await select.inputValue(),'1');
    await checkPane();
    const start = page.waitForRequest(r=>r.postData()?.includes('agent-long'));
    const finish = page.waitForResponse(r=>r.request().postData()?.includes('agent-long'));
    await select.selectOption('2');
    await start;
    assert.equal(await action('resume').count(),0);
    await select.selectOption('0');
    await panel.getByText(/No conversations found/).waitFor();
    unblock();
    await (await finish).finished();
    assert.equal(await action('resume').count(),0);
    await action('chat').waitFor();
    empty = true;
    await action('refresh').click();
    await panel.getByText(/No agents found/).waitFor();
    empty = false;
    await tab('agents');
    await panel.getByLabel('Search agents').fill('Model 2');
    if (width === 390) {
      await action('conversations').click();
      await search.fill('conv-resume');
      await action('resume').click();
    } else await action('chat').click();
    await page.waitForFunction(()=>window.opened);
    assert.deepEqual(await page.evaluate(()=>window.opened),{id:11,opts:width===390?{session:{nativeKey:'conv-resume'}}:{}});
    for (const [id,method,params] of calls) {
      assert.equal(id,7);
      if (method==='agents.list') assert.deepEqual(params,{});
      else if (method==='memory.list' || method==='agents.details') assert.deepEqual(params,{agentId:'agent-designer'});
      else assert(agents.some(a=>a.id===params.agentId));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Letta menu',width,'agent routing, memory privacy, stale reads and conversation resume');
  } finally {
    unblock();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}
const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) console.log('SKIP Letta menu browser: playwright-core and Chrome required.');
else {
  const browser = await pw.chromium.launch({ executablePath:chrome, headless:true, args:['--no-sandbox'] });
  try { for (const width of [1360,390]) for (const full of [false,true]) await check(browser,width,full); }
  finally { await browser.close(); }
}
