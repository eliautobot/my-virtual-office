// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeActivity} from '../app/provider-layer/server/providers/activity.js';
import {BusState} from '../app/provider-layer/vo-bus-state.mjs';
import {settingsMenu} from '../app/provider-layer/server/providers/nanobot/settings.js';
import {Chat} from '../app/provider-layer/server/chat/chat.js';
import {BUILTIN_MANIFESTS} from '../app/provider-layer/server/providers/manifest.js';
test('Only confirmed scoped activity, no prompt leakage, serialized backoff and abort',async()=>{
  let next, delay, rows, events=[];
  const link={controller:new AbortController(),desks:new Set(['one']),status:{state:'connected'},emit:e=>events.push(e)};
  observeActivity(link,async()=>{if (rows instanceof Error) throw rows;return rows;},(f,ms)=>{next=f;delay=ms;return {unref(){return this;}};});
  rows=[{agentKey:'one',task:'Thinking',secret:'PRIVATE'},{agentKey:'two',task:'PRIVATE'}];
  await next(); await next();
  assert.deepEqual(events,[{type:'agent.activity',agentKey:'one',active:true,task:'Thinking'}]);
  assert.equal(delay,15000);
  rows=Object.assign(Error(),{status:429});
  await next();assert.equal(delay,60000);assert(events.at(-1).unknown);
  rows=[{agentKey:'one'}]; await next();assert.equal(delay,15000);
  rows=[];await next();assert.equal(events.at(-1).active,false);
  rows=[{agentKey:'one'}];const pending=next();link.controller.abort();await pending;
  assert.equal(events.length,4);
});
test('Letta pending approval sign survives only until decision; no prompt or tool detail in replay',()=>{
  const bus=new BusState();
  const e={kind:'letta',agentKey:'agent-1',connectionId:'1',runId:'r1'};
  bus.take({...e,type:'run.start'});
  bus.take({...e,type:'approval.requested',approvalId:'a1',summary:'PRIVATE'});
  assert.equal(bus.replay().at(-2).approvalId,'a1');
  assert(!JSON.stringify(bus.replay()).includes('PRIVATE'));
  bus.take({...e,type:'approval.resolved',approvalId:'a1'});
  assert(!bus.replay().some(x=>x.approvalId));
});
test('Chat exposes Stop/model controls only in the selected connection mode',()=>{
  const caps=(kind,config)=>Chat.prototype.capsOf(null,{kind,config},BUILTIN_MANIFESTS.find(m=>m.id===kind));
  for (const config of [{},{access:'chat'}]) {
    assert.equal(caps('agent-zero',config).stop,false);
    assert.equal(caps('letta',config).stop,false);
    assert.equal(caps('letta',config).approvals,false);
    assert.equal(caps('letta',config).models,true);
  }
  assert(caps('letta',{access:'full'}).approvals);
  assert(caps('agent-zero',{enhanced:'on'}).models);
  assert(caps('agent-zero',{enhanced:'on'}).stop);
});
test('nanobot manager settings filter credentials, reject stale/forged updates and verify actual state',async()=>{
  const key='agents.defaults.max_tool_iterations';
  const d={providers:[{name:'custom',api_key_hint:'PRIVATE'}],model_presets:[],runtime_config:{[key]:10,'network.proxy':'PRIVATE'}};
  const calls=[];
  const l={config:{access:'chat'},read:async()=>d,mutate:async(...args)=>{calls.push(args);return {ok:true};}};
  await assert.rejects(settingsMenu(l,'settings.read'),{code:'forbidden'});
  l.config.access='full';
  const menu=await settingsMenu(l,'settings.read');
  assert(!JSON.stringify(menu).includes('PRIVATE'));
  const save=values=>settingsMenu(l,'settings.update',{key:'runtime',revision:menu.sections[0].revision,values});
  for(const obj of [{'tools.exec.enable':true},{[key]:-1},{'network.proxy':'abc'},{[key]:true},{}])
    await assert.rejects(save(obj),{code:'bad_request'});
  d.runtime_config[key]=99;
  await assert.rejects(save({[key]:40}),{code:'conflict'});
  assert(!calls.length);
  d.runtime_config[key]=10;
  await assert.rejects(save({[key]:40}),{code:'unconfirmed'});
  assert.equal(calls.length,1);
});

import {Helpers,taskMethods} from '../app/provider-layer/server/providers/nanobot/tasks.js';
import {AgentProviders} from '../app/provider-layer/server/agent-providers.js';
test('nanobot: helper counts are scoped, ordered, private and cleared on disconnect',()=>{
  const events=[],bus=new BusState();
  const l={connectionId:'1',config:{access:'full'},caps:['webui.subagents.v1'],emit:e=>{events.push(e);bus.take(e);}};
  const helper=new Helpers(l), item={task_id:'a',state:'running',revision:2,result:'PRIVATE'};
  helper.update('one',[item,item]);
  helper.update('two',[item]);
  helper.update('one',[{...item,state:'done',revision:3}]);
  helper.update('one',[item]);
  assert.deepEqual(events.map(e=>e.children),[1,2,1]);
  assert.equal(bus.replay().find(e=>e.type==='agent.helpers').children,1);
  assert(!JSON.stringify(events).includes('PRIVATE'));
  helper.clear();
  assert(!bus.replay().some(e=>e.type==='agent.helpers'));
  l.config.access='chat';helper.update('two',[item]);
  assert.equal(events.at(-1).children,0);
});
test('nanobot: no unscoped Stop, foreign transcript, private intermediate rows or false cancellation',async()=>{
  const row={task_id:'a',revision:1,state:'running',task_description:'PRIVATE'};
  const params={sessionKey:'one',taskId:'a'}, thread={sessionKey:'subagent:other',events:[]};
  let writes=0;
  const l={config:{access:'full'},chat:{current:new Map()},caps:['webui.subagents.v1','webui.subagents.history.v1'],
    read:async path=>path==='/api/sessions'?{sessions:[{key:'websocket:one'}]}:
      path.endsWith('/subagents')?{tasks:[row]}:thread,
    mutate:async(op,data)=>{writes++; assert.equal(op,'subagent.cancel');assert.equal(data.session_key,'websocket:one');return {...row,state:'cancelled'};}};
  assert(!JSON.stringify(await taskMethods.tasks(l,params)).includes('PRIVATE'));
  for (const p of [{scope:'agent'},{sessionKey:'../'},{taskId:'other'}])
    await assert.rejects(taskMethods.cancelTask(l,{...params,...p}));
  assert.equal(writes,0);
  assert.equal((await taskMethods.cancelTask(l,params)).cancelled,false);
  assert.equal(writes,1);
  await assert.rejects(taskMethods.taskHistory(l,params));
  thread.sessionKey='subagent:a';
  thread.events=['progress','reasoning','tool_hint','response'].map(kind=>({event:'message',kind,text:kind,chat_id:'a'}));
  assert.deepEqual((await taskMethods.taskHistory(l,params)).messages.map(m=>m.text),['response']);
  l.config.access='chat';
  await assert.rejects(taskMethods.cancelTask(l,params),{code:'forbidden'});
});
test('Late discovery cannot recreate a disabled desk, malformed lists do not retire desks',async()=>{
  const c={enabled:true,id:1,kind:'letta'},seen=[];
  const ctx=new AgentProviders({connections:{get:()=>c},registry:{manifest:()=>({capabilities:{agents:true},verifyReconnect:true})},
    agents:{list:()=>{seen.push(true);return [];}}});
  ctx.params=()=>({});ctx.setStatus=()=>{};
  let start,release;
  const started=new Promise(r=>{start=r;});
  ctx.call=async (_,op)=>op==='agents'?new Promise(r=>{start();release=r;}):undefined;
  const old=ctx.syncSoon(1);
  await started;
  c.enabled=false;
  ctx.onChange(1,'update');
  release({agents:[{id:'one'}]});
  await old;
  assert.deepEqual(seen,[]);
  c.enabled=true;ctx.call=async()=>({agents:null});
  await assert.rejects(ctx.syncAgents(1),{code:'incompatible'});
  assert.deepEqual(seen,[]);
});
