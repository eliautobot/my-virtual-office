// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const root = path.resolve('app/provider-layer/client');
const requestId = '64446bba-7767-4831-99a8-acd9a1acbb64';
(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true});
  try {
    for(const [width,access] of [[1440,'full'],[390,'full'],[390,'chat']]) {
      const page=await browser.newPage({viewport:{width,height:820}}), errors=[];
      page.setDefaultTimeout(5000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.hostname!=='office.invalid') { errors.push(url.hostname);return route.abort(); }
        if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font:14px system-ui}*{box-sizing:border-box}</style>
          <link rel="stylesheet" href="/css/agent-providers.css"><link rel="stylesheet" href="/css/oc-office.css">
          <div class="oc-console"><div class="oc-results"></div></div>`});
        return route.fulfill({path:path.join(root,url.pathname)});
      });
      await page.goto('https://office.invalid/');
      await page.evaluate(async({access,requestId})=>{
        const {publicationPanel}=await import('/js/ui/providers/openclaw-publication.js');
        window.calls=[];
        await publicationPanel(document.querySelector('.oc-results'),{access,supports:()=>true,
          async call(method,p) {
            window.calls.push([method,p]);
            if(method==='session.inspect') return {rows:[{name:'Workspace',detail:'Qualified'}],notice:'Read only'};
            if(method!=='session.publishStatus') throw new Error('Unexpected operation');
            if(p.requestId && p.requestId!==requestId) throw new Error('Unknown request ID');
            if(!p.requestId) return {status:'publishing',requestId,effect:{kind:'push',status:'dispatched'}};
            return {requestId,status:'published',repository:'demo/repo',branch:'topic/next',number:121,headCommit:'a'.repeat(40)};
          }},{key:'agent:desk:older',agentId:'desk',sessionId:'sid',lifecycleRevision:'1'});
      },{access,requestId});
      const calls=()=>page.evaluate(()=>window.calls);
      const target={key:'agent:desk:older',agentId:'desk',sessionId:'sid',revision:'1'};
      assert.deepEqual(await calls(),[['session.inspect',{...target,section:'publication'}]]);
      const q=s=>page.locator(s);
      assert.match(await q('.oc-overview').innerText(),/Qualified/);
      if(access==='chat') assert.equal(await q('form').count(),0);
      else {
        await q('[data-ws="latest"]').click();
        assert.equal(await q('input').inputValue(),requestId);
        assert.match(await q('.oc-receipt').innerText(),/not confirmed/);
        assert.equal(await q('a').count(),0);
        await q('[type=submit]').click();
        assert.equal(await q('a').getAttribute('href'),'https://github.com/demo/repo/pull/121');
        assert.equal(await q('a').getAttribute('rel'),'noopener noreferrer');
        assert.deepEqual((await calls()).slice(1),[['session.publishStatus',target],['session.publishStatus',{...target,requestId}]]);
        await q('[data-ws=refresh]').click();
        assert.equal(await q('input').inputValue(),requestId);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await q('input').fill('unknown');
        await q('[type=submit]').click();
        assert.match(await q('[role=alert]').innerText(),/Unknown/);
        assert.equal(await q('a').count(),0);
      }
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('Shared publication UI passed',width,access);
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
