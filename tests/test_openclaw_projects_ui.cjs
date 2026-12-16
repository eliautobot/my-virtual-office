// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Offline project picker: all browser traffic intercepted, no real gateway.
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const root = path.join(__dirname, '../app/provider-layer/client');
async function test(browser,mobile,full){
  const page = await browser.newPage({ viewport:{ width:mobile?390:1440,height:mobile?844:900 },isMobile:mobile,hasTouch:mobile });
  const requests=[], errors=[], clicks=[];
  let accept=false, blocked=false, reads=0;
  page.on('pageerror', e=>errors.push(e.message));
  page.on('dialog',async d=>{ clicks.push(d.message()); if(accept) await d.accept(); else await d.dismiss(); });
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url()), p=u.pathname;
    if(u.origin!=='https://office.invalid')return route.abort();
    if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}*{box-sizing:border-box}.hidden{display:none!important}:root{--panel:#fff;--text:#223;--line:#ccc;--vo-topbar-h:0px}</style><link rel="stylesheet" href="/css/chat.css"><link rel="stylesheet" href="/css/pl-office.css"><link rel="stylesheet" href="/css/oc-office.css"><div class="chat-layer"></div>'});
    if(p.startsWith('/js/')||p.startsWith('/css/'))return route.fulfill({path:path.join(root,p)});
    let json={ok:true};
    if(p==='/api/chat/can') json={ok:true,kind:'openclaw',caps:{sessions:true,nativeProjects:true}};
    if(p==='/api/chat/recent') json={sessions:[],projects:[{id:4,name:'Local folder',instructions:'OFFICE_PRIVATE'}],ocAccess:{manage:true,full}};
    if(p==='/api/providers/openclaw/projects'){
      reads++;
      json={intent:'one-shot',projects:[{id:'studio',displayName:'Demo',source:'registered'}]};
    }
    if(p==='/api/providers/openclaw/projects/chat'){
      requests.push(route.request().postDataJSON());
      if(blocked) return route.fulfill({status:409,json:{code:'stale',error:'Project changed'}});
      json={sessionKey:'agent:qa:chat:demo',projectId:'studio'};
    }
    if(p==='/api/chat-sessions/open'){
      const {key}=route.request().postDataJSON();
      requests.push(key);
      json={session:{id:202,key,label:'Exact project chat',agentId:1}};
    }
    if(p==='/api/providers/history')json={messages:[{role:'assistant',text:'Project chat '+u.searchParams.get('session'),historyKey:'h'}],historySource:'provider'};
    if(p==='/api/providers/runs')errors.push('Unexpected message');
    return route.fulfill({json});
  });
  page.setDefaultTimeout(4500);
  await page.goto('https://office.invalid/');
  await page.evaluate(async()=>{
    const {create}=await import('/js/ui/chat-window.js');
    const {auth}=await import('/js/core/auth.js');
    const {S}=await import('/js/core/state.js');
    auth.set({account:{id:1},caps:{'chat.use':true}});
    S.agentList=[{id:1,i:0,key:'qa',name:'QA',provider:{label:'OpenClaw',kind:'openclaw'}}];
    const mgr={layer:()=>document.querySelector('.chat-layer'),front(){},changed(){},closed(){},holder(){},count:()=>1,rects:()=>[],isFront:()=>true,canOpen:()=>true,claimVoice(){},put(){}};
    window.c=create({toast(){}},mgr,{id:1,mode:'max'});
    await c.show(1);
  });
  const q=s=>page.locator(s), click=async s=>q(s).first().evaluate(b=>b.click());
  await click('[data-view=projects]');
  assert.match(await q('.cw-list').textContent(),/Local folder/);
  assert.doesNotMatch(await q('.cw-list').textContent(),/OFFICE_PRIVATE/);
  if(full){
    const choose=async()=>{
      const s=q('.cw-native-projects select');
      await s.waitFor({state:'attached'});
      assert.equal(await q('[data-a=oc-proj-chat]').isDisabled(),true);
      await s.evaluate(el=>{el.value='studio';el.dispatchEvent(new Event('change',{bubbles:true}));});
      assert.equal(await q('[data-a=oc-proj-chat]').isDisabled(),false);
    };
    await choose();
    await click('[data-a=oc-proj-chat]'); await page.waitForFunction(()=>!document.querySelector('[data-a=oc-proj-chat]').disabled);
    assert.equal(clicks.length,1);assert.deepEqual(requests,[]);
    accept=true; blocked=true;
    await click('[data-a=oc-proj-chat]');
    await page.getByText('Project changed').waitFor({state:'attached'});
    assert.equal(requests.length,1);assert.equal(await q('[data-a=oc-proj-chat]').count(),0);
    blocked=false;
    await click('[data-a=oc-proj-reload]'); await choose(); await click('[data-a=oc-proj-chat]');
    await page.getByText('Project chat 202').waitFor({state:'attached'});
    const body={agent:1,projectId:'studio',intent:'one-shot'};
    assert.deepEqual(requests,[body,body,'agent:qa:chat:demo']);
  } else {
    assert.equal(reads,0); assert.equal(await q('[data-a=oc-proj-chat]').count(),0);
    assert.match(await q('.cw-list').textContent(),/Full access/);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS project picker', mobile?'phone':'desktop',full?'full':'chat-only');
  await page.close();
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true});
 try { for(const mobile of [false,true])for(const full of [true,false])await test(browser,mobile,full); }
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
