// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real office chat window and upload transport; all requests terminate at a disposable browser fixture.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const CHUNK = 4 * 1024 * 1024;

async function check(browser, mobile) {
  const page = await browser.newPage({viewport:{width:mobile ? 390 : 1440,height:850},isMobile:mobile,hasTouch:mobile});
  page.setDefaultTimeout(8000);
  const errors = [], runs = [], library = [], raw = new Map(), chunks = [], cancelled = [];
  const session = {id:4, agentId:2, key:'agent:alex:parent', label:'Parent', nativeId:'sid', revision:'v1'};
  let uid = 0, partial = new Map(), dropped = true, retryFinish = true, refuse = true;
  const save = (name,size) => {
    const saved={id:library.length+1,name,size,mime:'application/octet-stream'};
    library.push(saved); return saved;
  };
  page.on('pageerror', e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname, query=url.searchParams;
    if (url.hostname!=='office.invalid') return route.abort();
    if (p==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0;font:14px sans-serif}*{box-sizing:border-box}.hidden{display:none!important}:root{--vo-topbar-h:0px}</style>
      <link rel="stylesheet" href="/css/chat.css"><link rel="stylesheet" href="/css/pl-office.css"><div class="chat-layer"></div>`});
    if (p.startsWith('/js/') || p.startsWith('/css/')) return route.fulfill({path:path.join(path.resolve('app/provider-layer/client'),p)});
    let json={ok:true};
    if (req.method()==='POST' && req.headers()['x-csrf-token']!=='fixture-token') errors.push('Missing CSRF token on '+p);
    if (p==='/api/chat/can') json={ok:true,kind:'openclaw',caps:{sessions:true,attachments:true,files:false}};
    if (p==='/api/chat/recent') json={sessions:[session],projects:[],ocAccess:{manage:true,full:true}};
    if (p==='/api/providers/history') json={messages:[],historySource:'provider'};
    if (p==='/api/providers/limits') json={maxBytes:2,maxImageBytes:2};
    if (p==='/api/chat/attachments') {
      if (req.method()==='POST') {
        const name=query.get('name'), bytes=req.postDataBuffer() || Buffer.alloc(0);
        if (name==='blocked.obj' && refuse) {
          refuse=false;
          return route.fulfill({status:413,json:{code:'quota_exceeded',error:'Storage quota exhausted'}});
        }
        raw.set(name,bytes);
        json={attachment:save(name,bytes.length)};
      } else json={attachments:library,used:123,quotaBytes:20000000};
    }
    if (p.endsWith('/attachments/start')) {
      const {name,size}=req.postDataJSON();
      const uploadId=String(++uid); partial.set(uploadId,{name,size,offset:0,bytes:[]});
      if(name==='cancel.blend') await new Promise(r=>setTimeout(r,550));
      json={uploadId,offset:0};
    }
    if (p.endsWith('/attachments/chunk')) {
      const at=Number(query.get('offset')),u=partial.get(query.get('uploadId')), bytes=req.postDataBuffer();
      if(!u || bytes.length>CHUNK || at!==u.offset) errors.push('Invalid chunk offset or length');
      chunks.push([at,bytes.length]);
      if (dropped) {
        dropped=false;
        return route.fulfill({status:503,json:{error:'Server busy'}});
      }
      if(u.name==='corrupt.zip') return route.fulfill({json:{offset:u.offset+1}});
      u.bytes.push(bytes); u.offset+=bytes.length; json={offset:u.offset};
    }
    if(p.endsWith('/attachments/finish')) {
      const u=partial.get(req.postDataJSON().uploadId);
      if(u.size!==u.offset) errors.push('Incomplete finish');
      u.saved ||= save(u.name,u.size);
      if (retryFinish) {retryFinish=false;return route.abort('failed');}
      json={attachment:u.saved};
    }
    if(p.endsWith('/attachments/cancel')) cancelled.push(req.postDataJSON().uploadId);
    if (p==='/api/providers/runs') {
      runs.push(req.postDataJSON());
      if (runs.length===1) return route.fulfill({status:415,json:{code:'attachment_refused',error:'No verified destination. Nothing was sent.'}});
      json={runId:'accepted',session,fileDelivery:{native:1,shared:1}};
    }
    if (p==='/api/providers/runs/events') json={events:[],since:0};
    return route.fulfill({json});
  });
  await page.goto('https://office.invalid/');
  await page.evaluate(async()=>{
    const {create}=await import('/js/ui/chat-window.js');
    const {auth}=await import('/js/core/auth.js');
    const {S}=await import('/js/core/state.js');
    auth.set({account:{id:5,displayName:'Tester'},caps:{'chat.use':true},csrf:'fixture-token'});
    S.agentList=[{id:2,i:0,key:'alex',name:'Alex',provider:{kind:'openclaw',label:'OpenClaw'}}];
    const mgr={layer:()=>document.querySelector('.chat-layer'),front(){},changed(){},closed(){},holder(){},count:()=>1,rects:()=>[],
      isFront:()=>true,canOpen:()=>true,claimVoice(){},put(){}};
    window.notes=[];
    const c=create({toast:m=>notes.push(m)},mgr,{id:1,mode:'max'});
    await c.show(2,{session:4});
  });
  const q=sel=>page.locator(sel), picker=q('input.cw-file'), send=q('.cw-send');
  const pick=(name,buffer,mimeType='application/octet-stream')=>picker.setInputFiles({name,buffer,mimeType});
  const ready=n=>page.waitForFunction(count=>[...document.querySelectorAll('.cw-file-p')].filter(el=>el.textContent==='In MVO').length===count,n);
  const clear=async()=>{while(await q('.cw-file-x').count()) await q('.cw-file-x').first().click();};
  assert.equal(await picker.getAttribute('accept'),null);
  const image=Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScLxgwAAAABJRU5ErkJggg==','base64'),Buffer.alloc(3300000)]);
  await pick('original.png',image,'image/png');await ready(1);
  assert.ok(image.equals(raw.get('original.png')));
  await page.evaluate(()=>{
    const dataTransfer=new DataTransfer();
    for (const [name,type] of [['readme',''],['scene.3ds','application/octet-stream'],['clip.mkv','video/x-matroska'],['<sample>.zip','application/zip']])
      dataTransfer.items.add(new File(['xyz'],name,{type}));
    document.querySelector('.cw-main').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
  });
  await ready(5);
  assert.equal(raw.get('readme').toString(),'xyz');
  assert.equal(await q('.cw-file-n sample').count(),0);
  assert.equal(await q('.cw-files').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
  await clear();
  await picker.setInputFiles(Array.from({length:11},(_,i)=>({name:'n'+i,mimeType:'application/octet-stream',buffer:Buffer.from('x')})));
  await ready(10); assert.equal(await q('.cw-file-chip').count(),10);
  assert.ok((await page.evaluate(()=>window.notes)).some(m=>m.includes('10 files')));
  await clear();
  await pick('blocked.obj',Buffer.from('abc'));
  await q('.cw-file-alert').waitFor(); assert.match(await q('.cw-file-alert').innerText(),/quota exhausted/);
  await q('.cw-in').fill('test message'); await q('.cw-in').press('Enter');
  assert.equal(await send.isDisabled(),true); assert.equal(runs.length,0);
  await q('[data-retry]').click(); await ready(1); await clear();
  const data=Buffer.concat([Buffer.alloc(CHUNK,27),Buffer.alloc(48,35)]);
  const start=page.waitForRequest(r=>r.url().endsWith('/attachments/start'));
  await pick('cancel.blend',data);await start;
  const cancel=page.waitForResponse(r=>r.url().endsWith('/attachments/cancel'));
  await q('.cw-file-x').click(); await cancel;
  assert.deepEqual(cancelled,['1']);assert.equal(chunks.length,0);
  await pick('model.glb',data);
  assert.ok(await send.isDisabled());
  await ready(1);
  assert.deepEqual(chunks,[[0,CHUNK],[0,CHUNK],[CHUNK,48]]);
  assert.deepEqual(Buffer.concat(partial.get('2').bytes),data);
  assert.equal(library.filter(f=>f.name==='model.glb').length,1);
  assert.equal(await q('.cw-file-receipt').count(),0);
  await pick('corrupt.zip',data);
  await q('.cw-file-alert').waitFor(); assert.match(await q('.cw-file-alert').innerText(),/did not confirm/);
  assert.equal(await send.isDisabled(),true); await q('.cw-file-chip.bad .cw-file-x').click();
  if(mobile) await q('.cw-burger').click();
  await q('.cw-nav[data-view=library]').click();
  const zip=library.find(f=>f.name==='<sample>.zip');
  await q('[data-attach="'+zip.id+'"]').click();
  await ready(2); assert.ok(await send.isEnabled());
  await q('.cw-in').fill('inspect both');
  await send.click();
  await page.getByText('No verified destination. Nothing was sent.',{exact:true}).first().waitFor();
  await ready(2);
  assert.equal(await q('.cw-in').inputValue(),'inspect both');
  assert.equal(await q('.cw-file-receipt').count(),0);
  assert.equal(runs.length,1);
  await send.click();
  await q('.cw-file-receipt').waitFor();
  assert.match(await q('.cw-file-receipt').innerText(),/Provider accepted: 1 native attachment · 1 private file reference/);
  assert.deepEqual(runs.map(x=>x.attachments),Array(2).fill([partial.get('2').saved.id,zip.id]));
  assert.deepEqual(errors,[]);
  console.log('PASS '+(mobile?'mobile':'desktop')+': intact original image, drop, max ten, quota refusal, retry, cancellation, chunk integrity, library, draft retained on refusal and delivery status');
  await page.unrouteAll({behavior:'wait'});
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true});
  try {await check(browser,false);await check(browser,true);} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
