// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real office chat window, isolated browser fixture; no external requests or messages.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

async function check(browser, mobile) {
  const page = await browser.newPage({viewport:{width:mobile ? 390 : 1440,height:850},isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(4500);
  const errors = [], requests = [];
  const parent = {id:4, agentId:2, key:'agent:alex:parent', label:'Parent', nativeId:'sid', revision:'v1'};
  const child = {id:8, agentId:2, key:'agent:alex:child', label:'Fork'};
  const sessions = [parent];
  const source = 'provider';
  const msg = {role:'user',text:'Same words',source,forkPoint:{entryId:'u1',sessionId:'sid'}};
  const rows = [msg, {role:'assistant',text:'First answer',source}, {...msg,forkPoint:{entryId:'u2',sessionId:'sid'}},
    {role:'assistant',text:'Second answer',source}, {...msg,source:'mirror'}, {...msg,forkPoint:{entryId:'old',sessionId:'replaced'}}];
  let fail = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.hostname!=='office.invalid') return route.abort();
    if (p==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0;font:14px sans-serif}*{box-sizing:border-box}.hidden{display:none!important}:root{--vo-topbar-h:0px}</style>
      <link rel="stylesheet" href="/css/chat.css"><link rel="stylesheet" href="/css/pl-office.css"><div class="chat-layer"></div>`});
    if (p.startsWith('/js/') || p.startsWith('/css/')) return route.fulfill({path:path.join(path.resolve('app/provider-layer/client'),p)});
    let json = {ok:true};
    if(p==='/api/chat/can') json={ok:true,kind:'openclaw',caps:{sessions:true,branch:true}};
    if(p==='/api/chat/recent') json={sessions,projects:[],ocAccess:{manage:true,full:true}};
    if(p==='/api/providers/history') {
      const original = url.searchParams.get('session')==='4';
      json={messages:original ? rows : [{role:'assistant',text:'Fork history',source}],historySource:'provider',
        openclaw:{nativeSessionId:original?'sid':'child',inputs:[],inputCan:{}}};
    }
    if(p==='/api/providers/branch'){
      requests.push(req.postDataJSON());
      if(fail) return route.fulfill({status:409,json:{error:'Refresh this conversation.'}});
      sessions.push(child);
      json={session:child,editorText:'Edited in the new chat',reattach:true};
    }
    if(p==='/api/providers/runs') errors.push('Unexpected send');
    return route.fulfill({json});
  });
  await page.goto('https://office.invalid/');
  await page.evaluate(async()=>{
    const {create}=await import('/js/ui/chat-window.js');
    const {auth}=await import('/js/core/auth.js');
    const {S}=await import('/js/core/state.js');
    auth.set({account:{id:5,displayName:'Tester'},caps:{'chat.use':true}});
    S.agentList=[{id:2,i:0,key:'alex',name:'Alex',provider:{kind:'openclaw',label:'OpenClaw'}}];
    const mgr={layer:()=>document.querySelector('.chat-layer'),front(){},changed(){},closed(){},holder(){},count:()=>1,rects:()=>[],
      isFront:()=>true,canOpen:()=>true,claimVoice(){},put(){}};
    window.notes=[];
    const c=create({toast:m=>notes.push(m)},mgr,{id:1,mode:'max'});
    await c.show(2,{session:4});
  });
  const forks=page.locator('[data-a="oc-fork"]'), draft=page.locator('.cw-in');
  assert.equal(await forks.count(),2);
  await draft.fill('My unsent draft');
  await forks.last().click();
  assert.equal(await draft.inputValue(),'My unsent draft');
  assert.equal(requests.length,0);
  await draft.fill('');
  page.once('dialog',d=>d.dismiss());
  await forks.last().click();
  assert.equal(requests.length,0);
  fail=true;
  page.once('dialog',d=>d.accept());
  await forks.last().click();
  await page.waitForFunction(()=>notes.includes('Refresh this conversation.'));
  assert.equal(await forks.count(),2);
  fail=false;
  page.once('dialog',d=>d.accept());
  await forks.last().click();
  await page.getByText('Fork history',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.cw-in').value==='Edited in the new chat');
  assert.equal(requests.length,2);
  assert.deepEqual(requests.at(-1),{agent:2,session:4,entryId:'u2',observed:{nativeId:'sid',revision:'v1'}});
  assert.equal(await forks.count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS',mobile?'phone':'desktop','targeted fork, draft preservation, cancel, conflict, new unsent draft');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true});
  try { await check(browser,false); await check(browser,true); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
