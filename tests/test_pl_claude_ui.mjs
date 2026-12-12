// Hermetic Agent Providers UI smoke test, desktop + narrow portrait. All office responses are fixtures.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { APP, ORIGIN, skip, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) skip('test_pl_claude_ui', 'playwright-core and Chrome required');
const kinds = BUILTIN_MANIFESTS.filter(x => ['openclaw','hermes','codex','claude-code'].includes(x.id)).map(x => ({...x, addable:true}));
const kind = 'claude-code';
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  ${['ui-tokens','style','ui-modern','ui-themes','pl/css/agent-providers','pl/css/pl-office'].map(f => '<link rel="stylesheet" href="/'+f+'.css">').join('')}
  <body><script type="module">
  import * as AP from '/pl/js/ui/agent-providers.js';
  import { auth } from '/pl/js/core/auth.js';
  auth.set({ account: {id:1,name:'Owner'}, caps:{'connections.use':true,'connections.manage':true} });
  AP.init({ toast() {}, chat:{ open(id) { window.chatId = id; } } });
  window.AP = AP; await AP.open({kind:'claude-code'});
</script>`;
const browser = await pw.chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
try {
  for (const width of [1360,390]) {
    const page = await browser.newPage({viewport:{width,height:830}});
    page.setDefaultTimeout(4500);
    const errors = [], providers = [], writes = [];
    page.on('pageerror',e => errors.push(e.message));
    let installed = false;
    await page.route('**/*',route => {
      const req = route.request(), u = new URL(req.url()), name = u.pathname;
      if (u.origin !== ORIGIN) return route.abort();
      if (name === '/') return route.fulfill({contentType:'text/html',body:html});
      if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
        const file = path.join(APP, name.replace(/^\/pl\//,'provider-layer/client/'));
        if(!file.startsWith(APP + path.sep) || !fs.existsSync(file)) return route.abort();
        return route.fulfill({body:fs.readFileSync(file),contentType:name.endsWith('css')?'text/css':'text/javascript'});
      }
      const json = data => route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      if (name === '/api/agent-providers') return json({providers,kinds:kinds.map(k=>k.id===kind && !installed?{...k,setup:'Install runtime first.'}:k)});
      if (name === '/api/provider-settings') return json({providers:[{id:kind,name:'Claude Code',values:{enabled:true},settingsSchema:{sections:[]},health:{ok:true}}]});
      if (name === '/api/connections') {
        const {label,config} = req.postDataJSON();
        writes.push(req.postDataJSON());
        const p = {id:7,kind,scope:'installation',level:'manage',enabled:true,label,config,secrets:{apiKey:true},status:{state:'connected',version:'2.1'},agents:[{id:2,name:'Scout',nativeId:'main'}]};
        providers.push(p); return json(p);
      }
      if (name === '/api/agent-providers/call') return json({access:'read',folder:'/work/project',tools:['Read','Glob','Grep'],models:[{id:'sonnet',label:'Sonnet <b>safe</b>',effort:[{id:'high',label:'High'}]}],active:0});
      return name.startsWith('/api/') ? json({}) : route.abort();
    });
    try {
      await page.goto(ORIGIN+'/');
      await page.waitForSelector('.ap-card.wait');
      assert.equal(await page.locator('#apf-apiKey').count(),0);
      assert.equal(await page.locator('.ap-form button[type=submit]').isDisabled(),true);
      installed = true;
      await page.keyboard.press('Escape');
      await page.evaluate(()=>window.AP.open({kind:'claude-code'}));
      await page.waitForSelector('#apf-apiKey');
      assert.equal(await page.locator('.ap-kind.on').textContent().then(x=>x.trim()),'Claude Code');
      assert.equal(await page.locator('#apf-apiKey').getAttribute('type'),'password');
      assert.equal(await page.locator('#apf-access').inputValue(),'chat');
      assert.ok(!await page.locator('#apf-folder').isVisible());
      await page.fill('.ap-label','Workspace');
      await page.fill('#apf-apiKey','fake-key-only');
      await page.fill('#apf-agentName','Scout');
      await page.selectOption('#apf-access','read');
      await page.fill('#apf-folder','/work/project');
      const capture = async name => {
        await page.locator('.ap-back').evaluate(async el=>{ await Promise.all(el.getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations !== Infinity).map(a=>a.finished.catch(()=>{}))); });
        await page.locator('.ap-pane').evaluate(el=>{ el.scrollTop=0; });
        if (process.env.VO_CAPTURE_DIR) await page.screenshot({path:path.join(process.env.VO_CAPTURE_DIR, 'claude-'+width+'-'+name+'.png')});
        assert.ok(await page.locator('.ap-pane').evaluate(el=>el.scrollWidth <= el.clientWidth+2), 'no horizontal overflow in ' + name);
      };
      await capture('add');
      await page.click('.ap-form button[type=submit]');
      await page.waitForSelector('.ap-tabs [data-tab=workspace]');
      assert.deepEqual(writes,[{kind,label:'Workspace',scope:'installation',config:{agentName:'Scout',access:'read',folder:'/work/project'},secrets:{apiKey:'fake-key-only'}}]);
      assert.equal(await page.locator('.ap-office-fold').count(),0);
      assert.ok(!(await page.locator('body').innerText()).includes('fake-key-only'));
      await page.click('[data-tab=models]');
      await page.getByText('Sonnet <b>safe</b>').waitFor();
      assert.ok((await page.locator('.ap-tabbody').innerText()).includes('High'));
      await page.click('[data-tab=workspace]'); await page.waitForSelector('[data-claude-chat]');
      await capture('workspace');
      await page.click('.ap-builtin-row[data-builtin=claude-code]');
      await page.getByText('Claude Code (legacy)',{exact:true}).waitFor();
      await page.click('.ap-prov[data-id="7"]'); await page.click('[data-tab=workspace]');
      await page.click('[data-claude-chat]');
      assert.equal(await page.evaluate(()=>window.chatId),2);
      assert.deepEqual(errors,[]);
      console.log('PASS · '+width+'px: setup, new connection, key separation, workspace, models, legacy settings, chat');
    } catch(e) {
      console.error(errors, await page.locator('body').innerText().then(x=>x.slice(0,400)));
      throw e;
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
