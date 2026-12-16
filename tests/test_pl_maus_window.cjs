// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real office chat window, isolated browser fixture; no external requests or messages.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

async function check(browser, mobile) {
  const page = await browser.newPage({viewport:{width:mobile ? 390 : 1440,height:850},isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(4500);
  const errors = [], requests = [];
  const session = {id:4, agentId:2, key:'thread-4', label:'Example'};
  const answer = {role:'assistant',text:'An answer',source:'provider',id:'25a828fa-400e-497c-a925-1c4362c48274'};
  let fail = true;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.hostname!=='office.invalid') return route.abort();
    if (p==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0;font:14px sans-serif}*{box-sizing:border-box}.hidden{display:none!important}:root{--vo-topbar-h:0px}</style>
      <link rel="stylesheet" href="/css/chat.css"><link rel="stylesheet" href="/css/pl-office.css"><div class="chat-layer"></div>`});
    if (p.startsWith('/js/') || p.startsWith('/css/')) return route.fulfill({path:path.join(path.resolve('app/provider-layer/client'),p)});
    let json = {ok:true};
    if(p==='/api/chat/can') json={ok:true,kind:'mausbot',caps:{sessions:true,rewrite:false,observe:true}};
    if(p==='/api/chat/recent') json={sessions:fail?[session]:[],projects:[]};
    if(p==='/api/providers/history') json={messages:[answer],historySource:'provider'};
    if(p==='/api/voice/speak') {
      requests.push(req.postDataJSON());
      return route.fulfill({status:503,json:{error:'Speech not configured'}});
    }
    if(p==='/api/providers/watch') requests.push(req.postDataJSON().on===false?'off':'on');
    if(p==='/api/chat-sessions/delete') {
      requests.push('delete');
      if(fail) return route.fulfill({status:409,json:{error:'Stop the turn'}});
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
    S.agentList=[{id:2,i:0,key:'alex',name:'Alex',provider:{kind:'mausbot',label:'MausBot'}}];
    const mgr={layer:()=>document.querySelector('.chat-layer'),front(){},changed(){},closed(){},holder(){},count:()=>1,rects:()=>[],
      isFront:()=>true,canOpen:()=>true,claimVoice(){},put(){}};
    window.notes=[];
    const c=window.chat=create({sure:async()=>true,toast:m=>notes.push(m)},mgr,{id:1,mode:'max'});
    await c.show(2,{session:4});
  });
  const draft=page.locator('.cw-in');
  await draft.fill('First');
  await draft.press('Shift+Enter');
  await draft.pressSequentially('Second');
  assert.equal(await draft.inputValue(),'First\nSecond');
  await draft.fill('');
  await page.click('[data-a=speak]');
  await page.waitForFunction(()=>window.notes.length>0);
  const read=requests.find(x=>x?.text);
  assert.equal(read?.text,answer.text);
  assert.equal(read?.agent,2);
  assert(!read.message);
  const attempt=async()=>{
    if(!await page.locator('.chatwin.wide:not(.side-hidden),.cw-main.side-open').count())await page.click('.cw-burger');
    await page.click('.cw-item.on .cw-item-more');
    await page.locator('.cw-pi-l').getByText('Delete',{exact:true}).click();
  };
  const rewatch=page.waitForRequest(r=>r.url().endsWith('/api/providers/watch') && r.postDataJSON().on!==false);
  await attempt();
  await rewatch;
  assert.equal(await page.evaluate(()=>chat.snapshot().s),4);
  fail=false;
  await attempt();
  await page.waitForFunction(()=>chat.snapshot().s===null);
  assert.deepEqual(requests.filter(x=>typeof x==='string'),['on','off','delete','on','off','delete']);
  assert.deepEqual(errors,[]);
  console.log('PASS',mobile?'touch':'desktop','Shift+Enter, UUID voice, watch release/restore and deletion');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true});
  try { await check(browser,false); await check(browser,true); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
