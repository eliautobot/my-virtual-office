// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Run with node; all HTTP and Gateway traffic is intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

(async () => {
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome', headless:true });
  try {
    for (const [width,access] of [[390,'full'],[1440,'full'],[390,'chat']]) {
      const page = await browser.newPage({viewport:{width,height:800}});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.setDefaultTimeout(5000);
      await page.route('**/*',route=>{
        const {hostname,pathname}=new URL(route.request().url());
        if (hostname!=='office.invalid') return route.abort();
        if (pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css/oc-office.css"><main></main>'});
        return route.fulfill({path:path.join(path.resolve('app/provider-layer/client'),pathname)});
      });
      await page.goto('https://office.invalid/');
      await page.evaluate(async access=>{
        const {branchPanel}=await import('/js/ui/providers/openclaw-branches.js');
        window.calls=[]; window.allow=false; window.fail=false;
        let switched=false;
        const ctx={access,supports:()=>true,gateway:{scopes:['operator.admin']},toast:()=>{},
          confirm:async data=>{window.note=data.note;return window.allow;},
          call:async (method,p)=>{
            window.calls.push([method,{...p}]);
            if(method==='session.switchBranch'){
              if(window.fail) throw new Error('Refresh Sessions');
              switched=true;
            }
            return {verified:switched,revision:switched?'r2':'r1',rows:[
              {name:'One',active:!switched,count:1,choice:switched?'first':null},
              {name:'<img src=x onerror=evil()>',active:switched,count:2,choice:!switched?'second':null},
            ]};
          }};
        await branchPanel(document.querySelector('main'),ctx,{key:'agent:qa:old',agentId:'qa',sessionId:'id',lifecycleRevision:'r1'});
      },access);
      const action=page.getByRole('button',{name:'Switch…'});
      assert.equal(await page.locator('main img').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(access==='chat') assert.equal(await action.count(),0);
      else {
        await action.click();
        assert.match(await page.evaluate(()=>window.note),/queued messages/);
        assert.equal(await page.evaluate(()=>window.calls.length),1);
        await page.evaluate(()=>{window.allow=true;});
        await action.click();
        assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),['session.switchBranch',{agentId:'qa',key:'agent:qa:old',sessionId:'id',revision:'r1',choice:'second'}]);
        assert.match(await page.locator('.oc-ws-list > div:has(.tag)').innerText(),/<img/);
        await page.getByRole('button',{name:'Refresh'}).click();
        assert.equal(await page.evaluate(()=>window.calls.at(-1)[1].revision),'r2');
        await page.evaluate(()=>{window.fail=true;});
        await action.click();
        await page.getByRole('alert').waitFor();
        assert.equal(await action.count(),0);
        assert.equal(await page.evaluate(()=>window.calls.length),4);
      }
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('Conversation branch controls:',width,access,'passed');
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
