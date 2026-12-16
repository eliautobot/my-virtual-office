// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Intercept the entire office boundary. Never use a configured gateway for write checks.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { PROJECT_WRITES } from '../app/provider-layer/server/providers/openclaw/project-manager.js';
import { WORKSPACE_WRITES } from '../app/provider-layer/server/providers/openclaw/workspace.js';
import { menuCall, MENU_WRITE } from '../app/provider-layer/server/providers/openclaw/menu.js';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const root = path.resolve('app/provider-layer/client'), chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const manifest = BUILTIN_MANIFESTS.find(x => x.id === 'openclaw');
assert.deepEqual([...manifest.menuWrite].sort(), [...MENU_WRITE, ...WORKSPACE_WRITES, ...PROJECT_WRITES, 'session.switchBranch', 'profile.rename'].sort());
const s = { key:'agent:qa:older', sessionId:'sid', lifecycleRevision:'rev', agentId:'qa', title:'A real session', label:'An older chat', modelProvider:'p', model:'model' };
const browser = await chromium.launch({ executablePath:chrome, headless:true });
try {
  for (const [width, access] of [[1440,'full'],[390,'full'],[960,'chat']]) {
    const page = await browser.newPage({ viewport: { width, height:890 } });
    const calls = [], errors = [], writes = [];
    let snoozedUntil;
    let projectName='Studio', profileName='Taylor';
    let text = 'sample\r\ntext\r\n', failWrite = false, stopped = false;
    let cfg = { agents:{ defaults:{ timeoutSeconds: 10 } } };
    const obj = properties => ({ type:'object', properties });
    const schema = { schema: obj({ agents: obj({ defaults: obj({timeoutSeconds:{type:'integer', minimum:1}}) }) }), uiHints:{} };
    const link = { hello:{}, async request(m) { return m === 'config.schema' ? schema : { valid:true, hash:'one', config:cfg }; } };
    const agent = { id:3, name:'Demo', nativeId:'qa' };
    const provider = { id:22, kind:'openclaw', label:'Studio', enabled:true, level:'manage', config:{access}, status:{state:'connected'}, agents:[agent] };
    page.setDefaultTimeout(6500);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()), p = url.pathname;
      if (url.hostname !== 'office.invalid') return route.abort();
      if (p === '/') return route.fulfill({ contentType:'text/html', body:`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body{margin:0;font:14px system-ui}*{box-sizing:border-box}.hidden{display:none!important}</style>
        <link rel="stylesheet" href="/ui-tokens.css">
        ${['chat','agent-providers','pl-office','oc-office','oc-settings'].map(x=>`<link rel="stylesheet" href="/pl/css/${x}.css">`).join('')}<div id="ui"></div>` });
      if (p === '/ui-tokens.css') return route.fulfill({ path:path.resolve('app/ui-tokens.css') });
      if (p.startsWith('/pl/')) return route.fulfill({ path:path.join(root,p.slice(4)) });
      if (p === '/api/agent-providers') return route.fulfill({json:{kinds:[manifest],providers:[provider]}});
      if (p !== '/api/agent-providers/call') return route.fulfill({json:{providers:[]}});
      const {id,method:m,params:q} = route.request().postDataJSON();
      if (id !== provider.id) errors.push('Wrong connection');
      calls.push([m,q]);
      if (manifest.menuWrite.includes(m)) writes.push([m,q]);
      if (m === 'exec.approvals.get' || m === 'update.status') return route.fulfill({status:403,json:{error:'Unavailable'}});
      const payloads = {
        'project.catalog':{projects:[{id:'studio',name:projectName,revision:'test',source:'registered'}]},
        'profile.list':{profiles:[{name:profileName,choice:'opaque',source:'assigned',role:'member'}]},
        'project.destinations':{available:true,projects:[{id:'studio',name:projectName,options:[
          {choice:'default',label:'Default branch'},{choice:'second',label:'Copy demo · 3 unsaved'}]}]},
        'session.listBranches':{rows:[{active:true,name:'Original',count:2},{active:false,choice:'branch',name:'Alternate',count:1}]},
        'connection.info':{version:'test',scopes:access === 'full' ? ['operator.admin'] : ['operator.read']},
        'agents.list':{ agents:[{id:'qa',name:'Demo'},{id:'second',name:'Secondary'}],defaultId:'qa' },
        'models.list':{models:[{id:'model',provider:'p',supportsFastMode:true,contextWindows:[{id:'small',label:'Short'}],thinkingLevels:[{id:'<img onerror=evil()>'}]}]},
        'sessions.list':{sessions:[{...s,snoozedUntil,archived:q.archived === true}],totalCount:1},
        'sessions.patch':{ok:true,key:s.key,entry:{...s,...q}},
        'session.inspect':{rows:q.section === 'processes' ? [{name:'Job',detail:stopped?'completed':'running',...(!stopped ? { processId:'p',instanceId:'i' } : {})}] :
          q.section === 'files' ? (q.path ? [{name:'nested.txt',detail:'file',path:'demo/nested.txt'}] :
            [{name:'demo',directory:true,path:'demo'},{ name:'open.txt',detail:'file',path:'open.txt' }]) : [] },
        'session.readFile':{content:text,editable:true,stamp:'test-revision'},
        'skills.status':{skills:[{ name:'Explore', eligible:true }]},
        'cron.status':{ enabled:true }, 'cron.list':{ jobs:[{ id:'job', name:'Nightly', schedule:{kind:'cron',expr:'0 5 * * *'},configRevision:'v1' }] },
        'cron.runs':{ entries:[{ts:1,status:'ok',deliveryStatus:'delivered'}] },
        'exec.approval.list':[], 'plugin.approval.list':[{id:'r',request:{title:'Plugin step',allowedDecisions:['deny']}}],
        'approval.history':{ entries:[{kind:'exec',decision:'deny'}] },
        'node.list':{nodes:[{displayName:'Lab device',connected:true}]},
        'device.pair.list':{paired:[{displayName:'Office'}]}, 'channels.status':{channelOrder:['demo'],channelAccounts:{demo:[{running:true}]}},
        'usage.cost':{totals:{totalCost:20,input:52}}, 'usage.status':{providers:[{provider:'demo'}]},
      };
      let json = payloads[m] || {ok:true};
      if (['settings.outline','config.get'].includes(m)) json = await menuCall(link,m,q);
      if (m === 'sessions.patch' && 'snoozedUntil' in q) snoozedUntil=q.snoozedUntil;
      if (m === 'project.register') json={verified:true};
      if (m === 'project.rename') { projectName=q.name; json={verified:true}; }
      if (m === 'profile.rename') { profileName=q.name; json={verified:true}; }
      if (m === 'project.move') json={verified:true,projectId:q.projectId};
      if (m === 'config.patch') cfg = JSON.parse(q.raw);
      if (m === 'session.saveFile') {
        if (failWrite) return route.fulfill({status:409,json:{error:'File changed elsewhere'}});
        text = q.content; json = {verified:true};
      }
      if (m === 'session.stopProcess') { stopped = true; json = {requested:true}; }
      await route.fulfill({json});
    });
    await page.goto('https://office.invalid/');
    await page.evaluate(async () => {
      const {auth} = await import('/pl/js/core/auth.js');
      auth.set({ account:{id:1},caps:{'connections.use':true} });
      const mod = await import('/pl/js/ui/agent-providers.js');
      window.notices = [];
      mod.init({ toast:msg=>window.notices.push(msg),chat:{open:(...args)=>{window.opened=args;}} });
      await mod.open({kind:'openclaw'});
    });
    const q = sel => page.locator(sel);
    const go = async id => {
      await q(`[data-tab="${id}"]`).waitFor({state:'attached'});
      if (width > 1080) await q(`[data-tab="${id}"]`).click();
      else await q('.oc-jump').selectOption(id);
      await q('.oc-page').waitFor();
      await page.waitForFunction(() => !document.querySelector('.oc-page > [role=status]'));
      assert.equal(await q('.oc-page > [role=alert]').count(),0,id);
      const over = await q('.ap-tabbody').evaluate(x => x.scrollWidth - x.clientWidth);
      assert.ok(over <= 2, `${id} overflow ${over}px @${width}${access}`);
    };
    await go('overview'); assert.match(await q('.oc-page').innerText(),/Update status unavailable/);
    for (const id of ['agents','models','skills','tools','devices','channels','maintenance','usage']) {
      await go(id);
      if (id !== 'tools') continue;
      await q('.op-agent').selectOption('second');
      await q('.op-agent').waitFor();
      assert.equal(await q('.op-agent').inputValue(),'second');
      assert.equal(calls.filter(([m])=>m==='tools.effective').at(-1)[1].agentId,'second');
    }
    assert.match(await q('.oc-page').innerText(),/20\.00/);
    await go('projects');
    if (access==='full') {
      await q('[data-register]').click();
      await q('.oc-project-edit [name=path]').fill('/workspace/demo');
      await q('.oc-project-edit [name=display]').fill('Demo');
      await q('.oc-project-edit [type=submit]').click(); await q('.ap-no').click();
      assert.equal(writes.length,0);
      await q('.oc-project-edit [type=submit]').click(); await q('.ap-yes').click();
      await page.waitForFunction(()=>window.notices.includes('Project registered'));
      assert.deepEqual(writes.at(-1),['project.register',{path:'/workspace/demo',name:'Demo'}]);
      await q('[data-rename]').click();
      await q('.oc-project-edit [name=display]').fill('Design');
      await q('.oc-project-edit [type=submit]').click(); await q('.ap-yes').click();
      await page.getByText('Design',{exact:true}).waitFor();
      assert.deepEqual(writes.at(-1),['project.rename',{projectId:'studio',revision:'test',name:'Design'}]);
    } else assert.equal(await q('[data-register],[data-rename]').count(),0);
    await go('profiles');
    if (access==='full') {
      await q('[data-profile]').click();
      await q('.oc-runtime input').fill('New display');
      await q('.oc-runtime [type=submit]').click(); await q('.ap-yes').click();
      await page.getByText('New display',{exact:true}).waitFor();
      assert.deepEqual(writes.at(-1),['profile.rename',{choice:'opaque',name:'New display'}]);
    } else {
      assert.equal(await q('[data-profile]').count(),0);
      assert.ok(!calls.some(([m])=>m==='profile.list'||m==='project.catalog'));
    }
    await go('automations'); await q('[data-do=history]').click();
    await page.getByText(/delivered/).waitFor();
    await go('approvals'); await page.getByText('Plugin step').waitFor();
    if (access === 'chat') assert.ok(await q('[data-do=answer]').isDisabled());
    else {
      await q('[data-do=answer]').click();
      await page.waitForFunction(() => window.notices.includes('Answered'));
      assert.deepEqual(writes.at(-1),['plugin.approval.resolve',{id:'r',decision:'deny'}]);
    }
    await go('settings');
    if (access === 'full') {
      const input = q('[data-field="agents.defaults.timeoutSeconds"] input');
      await q('.oc-settings input[type=search]').fill('timeoutSeconds');
      await input.fill('36');
      await q('.oc-settings[data-dirty=true]').waitFor();
      await q('.oc-refresh').click();
      await q('.ap-no').click();
      assert.equal(await input.inputValue(),'36');
      await q('[data-action=review]').click();
      await q('.ap-yes').click();
      await q('.oc-settings[data-dirty=false]').waitFor();
      const [method,payload] = writes.at(-1);
      assert.equal(method,'config.patch'); assert.equal(payload.baseHash,'one');
      assert.deepEqual(JSON.parse(payload.raw),{agents:{defaults:{timeoutSeconds:36}}});
    }
    await go('sessions');
    if (access==='full') {
      await q('[name=project]').selectOption('studio');
      await q('[data-op=detail]').waitFor();
      await q('[name=pinned]').selectOption('yes');
      await q('[data-op=detail]').waitFor();
      const search=calls.filter(([m])=>m==='sessions.list').at(-1)[1];
      assert.equal(search.projectId,'studio'); assert.equal(search.pinned,true);
      await q('[name=project]').selectOption(''); await q('[data-op=detail]').waitFor();
      await q('[name=pinned]').selectOption(''); await q('[data-op=detail]').waitFor();
      await q('[data-op=detail]').click(); await q('[data-op=snooze]').click();
      await page.getByText('Review snooze',{exact:true}).click(); await q('.ap-yes').click();
      await page.getByText('Snoozed',{exact:true}).waitFor();
      assert.ok(Math.abs(writes.at(-1)[1].snoozedUntil - Date.now() - 3600000)<10000);
      await q('[data-op=detail]').click(); await q('[data-op=snooze]').click(); await q('.ap-yes').click();
      await page.getByText('Snoozed',{exact:true}).waitFor({state:'detached'});
      assert.deepEqual(writes.at(-1),['sessions.patch',{key:s.key,agentId:'qa',expectedSessionId:'sid',expectedLifecycleRevision:'rev',snoozedUntil:null}]);
    } else assert.equal(await q('[data-op=snooze]').count(),0);
    await q('[data-op=detail]').click();
    if (access==='full') {
      await q('[data-op=branches]').click();await q('[data-branch="1"]').click();await q('.ap-no').click();
      assert.ok(!writes.some(([m])=>m==='session.switchBranch'));
      await q('[data-op=move]').click();
      await q('[name=destination]').selectOption('0');
      await q('[name=checkout]').selectOption('1');
      await page.getByText('Review move',{exact:true}).click();
      assert.match(await q('.ap-confirm').innerText(),/3 unsaved/);
      await q('.ap-no').click();
      assert.ok(!writes.some(([m])=>m==='project.move'));
      await page.getByText('Review move',{exact:true}).click();await q('.ap-yes').click();
      await page.waitForFunction(()=>window.notices.includes('Project move verified'));
      assert.deepEqual(writes.at(-1),['project.move',{agentId:'qa',key:s.key,sessionId:'sid',revision:'rev',projectId:'studio',choice:'second'}]);
    } else assert.equal(await q('[data-op=move]').count(),0);
    await q('[data-op=files]').click();
    await page.getByText(/open.txt/).waitFor();
    await q('[data-ws=dir]').click();
    await page.getByText('nested.txt').waitFor();
    await q('[data-ws=up]').click();
    await page.getByText('open.txt').waitFor();
    if (access === 'chat') {
      assert.equal(await q('[data-ws=view]').count(),0);
      await q('[data-op=processes]').click();
      await page.getByText('running',{exact:true}).waitFor();
      assert.equal(await q('[data-ws=stop]').count(),0);
    } else {
      await q('[data-ws=view]').click();
      const editor = q('.oc-editor textarea');
      await editor.waitFor();
      assert.equal(await editor.inputValue(), 'sample\ntext\n');
      await q('[data-ws=edit]').click();
      await editor.fill('line 1\nline 2\n');
      page.once('dialog',d=>d.dismiss());
      await q('[data-ws=back]').click();
      assert.equal(await editor.inputValue(),'line 1\nline 2\n');
      await q('[data-ws=edit]').click();await q('.ap-no').click();
      assert.equal(writes.filter(([m])=>m==='session.saveFile').length,0);
      await q('[data-ws=edit]').click();await q('.ap-yes').click();
      await page.waitForFunction(()=>window.notices.includes('File saved and verified'));
      assert.deepEqual(writes.at(-1),['session.saveFile',{key:s.key,agentId:'qa',sessionId:'sid',revision:'rev',path:'open.txt',content:'line 1\r\nline 2\r\n',stamp:'test-revision'}]);
      await page.waitForFunction(()=>document.querySelector('[data-ws=edit]')?.textContent === 'Edit text');
      failWrite = true;
      await q('[data-ws=edit]').click(); await editor.fill('Keep this draft');
      await q('[data-ws=edit]').click(); await q('.ap-yes').click();
      await q('.oc-editor [role=alert]').waitFor();
      assert.equal(await editor.inputValue(),'Keep this draft');
      assert.equal(writes.filter(([m])=>m==='session.saveFile').length,2);
      page.once('dialog',d=>d.accept()); await q('[data-ws=back]').click();
      await q('[data-op=processes]').click();
      await q('[data-ws=stop]').click(); await q('.ap-yes').click();
      await page.getByText('completed',{exact:true}).waitFor();
      assert.deepEqual(writes.at(-1),['session.stopProcess',{key:s.key,agentId:'qa',sessionId:'sid',revision:'rev',processId:'p',instanceId:'i'}]);
      const over = await q('.ap-tabbody').evaluate(x=>x.scrollWidth-x.clientWidth);
      assert.ok(over < 3);
    }
    if (access === 'full') {
      await q('[data-op=runtime]').click();
      await q('[name=fastMode]').selectOption('0');
      await q('.oc-runtime button').click();
      await q('.ap-yes').click();
      await page.waitForFunction(() => window.notices.includes('Session updated'));
      assert.deepEqual(writes.at(-1),['sessions.patch',{key:s.key,agentId:'qa',expectedSessionId:'sid',expectedLifecycleRevision:'rev',fastMode:true}]);
      await page.evaluate(() => window.notices.length = 0);
      await q('[name=archive]').selectOption({label:'Archived'});
      await page.getByText('Restore',{exact:true}).click();
      await q('.ap-yes').click();
      await page.waitForFunction(() => window.notices.includes('Session updated'));
      assert.deepEqual(writes.at(-1),['sessions.patch',{key:s.key,agentId:'qa',expectedSessionId:'sid',expectedLifecycleRevision:'rev',archived:false}]);
      await q('[name=archive]').selectOption({label:'Active'});
    } else {
      assert.equal(await q('[data-op=del]').count(),0); assert.deepEqual(writes,[]);
    }
    await q('[data-op=open]').click();
    assert.deepEqual(await page.evaluate(()=>window.opened),[3,{session:{nativeKey:s.key}}]);
    assert.deepEqual(errors,[]);
    console.log('PASS console, all sections',width,access,'·',calls.length,'mock calls');
    await page.close();
  }
} finally { await browser.close(); }
