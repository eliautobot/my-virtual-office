// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the office route, account/session ownership, adapter and gateway contract offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { addProviderRoutes } from '../app/provider-layer/server/provider-routes.mjs';
import { LinkChat } from '../app/provider-layer/server/providers/openclaw/chat.js';
import { historyOf } from '../app/provider-layer/server/providers/openclaw/translate.js';

const actor = {account:{id:5}, level:'manage'};
const original = { agentId:2, id:4, key:'agent:alex:original', label:'Parent' };
const child = {agentId:2, id:8, key:'agent:alex:child', label:'Child'};
const message = {role:'user', content:'Original draft', __openclaw:{id:'input-1'}};
const history = [message, {role:'assistant',content:'Response',__openclaw:{id:'assistant-2'}}];
const observed = {nativeId:'sid',revision:'v1'};
const source = {sessionKey:original.key,agentId:'alex'};
function office() {
  const rows = [original], calls = [], routes = [];
  const f = {
    parent:{key:original.key,agentId:'alex',sessionId:'sid',lifecycleRevision:'v1'},
    visible:message, write:true, remove:null,
    receipt:{sessionKey:child.key,editorText:'A safe new draft',editorAttachments:[{data:'not for forwarding'}]},
    async request(method, params, opts) {
      calls.push({method,params,opts});
      if (method==='chat.history') return {sessionId:'sid',messages:history};
      if (method==='sessions.describe') return {session:{...this.parent}};
      if (method==='chat.message.get') {
        this.beforeCommit?.();
        return {ok:true,message:this.visible};
      }
      if (method==='sessions.fork') return this.receipt;
      throw Error('Unexpected gateway method: '+method);
    },
    offers(method) { return ['sessions.fork','chat.message.get','sessions.describe'].includes(method) && method!==this.remove; },
    grants(scope) { return scope==='operator.write' && this.write; },
  };
  const adapter = new LinkChat(f,{emit(){},kind:'openclaw'});
  const conn = {id:7,kind:'openclaw',enabled:true};
  const chat = new Chat({
    agentOk:()=>true, bus:{on(){}}, transcripts:{ read:()=>[] },
    agents:{get:id=>id===2?{id,nativeId:'alex',key:'desk',connectionId:7,enabled:true}:null,canUse:()=>true},
    registry:{implemented:()=>true,manifest:()=>({capabilities:{branch:true}})},
    connections:{get:id=>id===7?conn:null,level:P=>P.level},
    sessions:{get:(account,id)=>account===5 && rows.find(s=>s.id===id),byKey:()=>null,
      adopt:(account,agent,key)=>{assert.deepEqual([account,agent,key],[5,2,child.key]); rows.push(child); return child;}},
    inproc:{ openclaw:(_,method,params)=>adapter[method](params) }
  });
  addProviderRoutes({add:r=>routes.push(r)},{chat});
  const route=routes.find(r=>r.path==='/api/providers/branch');
  assert.equal(route.cap,'chat.use');
  const fork = async (more={},P=actor) => (await route.handler({P,body:{agent:2,session:4,observed,entryId:'input-1',...more}})).json;
  return Object.assign(f,{chat,fork,rows,calls,conn});
}
test('only saved native user input points; never grouped assistant replies, pending projections or previews', () => {
  const fake = id=>({...message,__openclaw:{id}});
  const all = [...history, {...message,__openclaw:{id:'future',kind:'pending-send'}}, fake('pending:5'),
    fake(''),fake(123),fake(' '),fake('x\n'),fake('a'.repeat(513)),{...message, __openclaw:{id:'short',truncated:true}},
    {...message,display:false}, {...message,id:9,__openclaw:{}},fake('other-message')];
  assert.deepEqual(historyOf(all).filter(m=>m.forkPoint),[]);
  const projected=historyOf(all,{forkSessionId:'sid'});
  assert.deepEqual(projected.filter(m=>m.forkPoint).map(m=>m.forkPoint.entryId),['input-1','other-message']);
});
test('history sends eligible fork points only to the manager on a supporting gateway', async () => {
  const f=office();
  const read = P => f.chat.history(P,2,4,{limit:10});
  assert.deepEqual((await read(actor)).messages[0].forkPoint,{sessionId:'sid',entryId:'input-1'});
  assert.equal((await read({...actor,level:'read'})).messages[0].forkPoint,undefined);
  f.remove='sessions.fork';
  assert.equal((await read(actor)).messages[0].forkPoint,undefined);
  f.remove=null; f.write=false;
  assert.equal((await read(actor)).messages[0].forkPoint,undefined);
});
test('fork uses the exact observed session and message; original is untouched and the draft is never sent',async()=>{
  const f=office();
  const r=await f.fork({agentId:'override',sessionKey:'different',editorText:'forged'});
  assert.deepEqual(f.calls.map(x=>x.method),['sessions.describe','chat.message.get','sessions.describe','sessions.fork']);
  assert.deepEqual(f.calls[1].params,{...source,sessionId:'sid',messageId:'input-1'});
  assert.deepEqual(f.calls.at(-1).params,{...source,entryId:'input-1'});
  assert.equal(f.calls.at(-1).opts.againMs,0);
  assert.deepEqual(r,{session:child,editorText:'A safe new draft',reattach:true});
  assert.deepEqual(f.rows,[original,child]);
});
test('bad targets and non-manager requests do not reach a provider',async()=>{
  const f=office();
  for(const entryId of [null,0,{},'', 'pending:5','text with spaces','id\n','x'.repeat(513)]) {
    await assert.rejects(f.fork({entryId}),{status:400});
  }
  for(const args of [{nested:true},{upto:5},{observed:{}},{observed:{nativeId:1}}]) await assert.rejects(f.fork(args),{status:400});
  await assert.rejects(f.fork({}, {...actor,level:'use'}),{status:403});
  await assert.rejects(f.fork({}, {account:{id:9},level:'manage'}),{status:404});
  await assert.rejects(f.fork({agent:9}),{status:404});
  f.conn.kind='other';
  await assert.rejects(f.fork(),{status:400});
  assert.equal(f.calls.length,0);
});
test('missing permission, foreign entry, active, archived or concurrently changed parent: no fork or fallback', async()=>{
  for(const mutate of [
    f=>{f.remove='chat.message.get';},f=>{f.write=false;},f=>{f.parent.agentId='different';},
    f=>{f.visible=history[1];},f=>{f.visible={...message,__openclaw:{id:'another'}};},
    f=>{f.visible=null;},f=>{f.parent.hasActiveRun=true;},f=>{f.parent.archived=true;},
    f=>{f.parent.sessionId='new';},f=>{f.beforeCommit=()=>{f.parent.lifecycleRevision='v2';};},
  ]){
    const f=office();mutate(f);
    await assert.rejects(f.fork());
    assert.ok(f.calls.every(x=>['sessions.describe','chat.message.get'].includes(x.method)));
    assert.deepEqual(f.rows,[original]);
  }
});
test('unconfirmed or wrong-agent fork receipts never redirect or cause an implicit retry',async()=>{
  for(const r of [{},{ok:false,sessionKey:child.key},{sessionKey:'@new'},{sessionKey:original.key},{sessionKey:'agent:b:other'}]){
    const f=office();f.receipt=r;
    await assert.rejects(f.fork(),/confirm/);
    assert.equal(f.calls.filter(x=>x.method==='sessions.fork').length,1);
    assert.deepEqual(f.rows,[original]);
  }
});
