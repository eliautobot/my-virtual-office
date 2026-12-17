// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { remoteOffice } from './remote-office.mjs';
import { ZeroChat } from '../app/provider-layer/server/providers/agent-zero/chat.js';
import { monitor } from '../app/provider-layer/server/providers/agent-zero/native.js';
import { setTimeout as wait } from 'node:timers/promises';

const path = fileURLToPath(new URL('fixtures/agent-zero/extension.py',import.meta.url));
const child = spawn('python3',['-B','-u',path],{stdio:['pipe','pipe','inherit']});
const waiting = [];
createInterface({input:child.stdout}).on('line',s=>waiting.shift().resolve(JSON.parse(s)));
child.on('exit',()=>{for(const op of waiting) op.reject(new Error('Fixture closed'));});
const sendToAgent = data => new Promise((resolve,reject)=>{
  if (child.exitCode!==null) return reject(new Error('Fixture exited'));
  waiting.push({resolve,reject});
  child.stdin.write(JSON.stringify(data)+'\n');
});
let first, posts=0;
try {
  await remoteOffice('agent-zero',{enhanced:'on',profile:'developer',project:'studio'},async({req,key,data})=>{
    assert.equal(req.headers['x-api-key'],key);
    if (req.url === '/api/api_log_get') return data.context_id ? sendToAgent({...data,op:'log'}) : [400,{error:'context_id is required'}];
    assert.equal(req.url,'/api/mvo');
    assert.equal(data.protocol,'mvo.agent-zero.v1');
    const response = await sendToAgent(data);
    if (data.op==='start') {
      posts++;
      if (!first) first=response[1];
    }
    return response;
  },async({call,agent,session,menu,send,finish,until})=>{
    assert.deepEqual(await menu('context.list'),{sessions:[]});
    const info = await menu('native.info');
    assert.deepEqual(info.profiles,['default','developer']);
    assert(!JSON.stringify(info).includes('private'));
    const models = () => call('providers/models?agent='+agent+'&session='+session);
    const catalog = await models();
    const selected = catalog.models[1].id;
    assert.equal(catalog.models[1].label,'Reasoning pro · test-model');
    const {attachment} = await call('chat/attachments?name=a.zip',Buffer.from('PK\x03\x04'));
    const live = await send('Test',{attachments:[attachment.id],model:selected});
    const events = id=>call('providers/runs/events?run='+id+'&since=0');
    assert.equal(live.session.key,'ctx1');
    const during = await until(async()=>{
      const v=await events(live.runId); return v.partial && !v.done ? v : null;
    },'public streaming text');
    assert(!JSON.stringify(during).includes('private'));
    assert.equal(during.partial,'Part');
    assert(during.events.some(x=>x.event.type==='tool.start' && x.event.name==='tool'));
    const done = await finish(live);
    assert.equal(done.text,'Rewritten reply');
    assert.equal(done.fileDelivery.native,1);
    assert(!JSON.stringify(done).includes(first.ticket));
    const {sessions:[row]} = await menu('context.list');
    assert.equal(row.profile,'developer');
    assert.equal(row.project,'studio');
    assert.equal((await models()).current,selected);
    const set = model=>call('chat-sessions/prefs',{agent,session,model});
    await set(null);
    assert.equal((await models()).current,null);
    await set(selected);
    assert.equal((await models()).current,selected);
    const profile = await menu('context.profile',{id:row.key,expected:'developer',profile:'default'});
    assert.equal(profile.profile,'default');
    const change = (expected,project)=>menu('context.project',{id:row.key,expected,project});
    assert.equal((await change('studio','')).project,'');
    assert.equal((await change('','studio')).project,'studio');
    const catalogSkills = await menu('context.skills',{id:row.key});
    assert.equal(catalogSkills.skills.length,1);
    assert(!JSON.stringify(catalogSkills).includes('private'));
    for (const active of [true,false])
      assert.equal((await menu('context.skill',{id:row.key,skill:catalogSkills.skills[0].id,active})).active,active);
    const hold = await send('hold');
    assert.equal(hold.session.key,'ctx1');
    // An old ticket cannot stop the next turn, even if the task object is reused.
    const check = await sendToAgent({protocol:first.protocol,op:'stop',context_id:'ctx1',ticket:first.ticket});
    assert.equal(check[0],409);
    await call('providers/interrupt',{run:hold.runId});
    await finish(hold,'stopped');
    assert.equal((await menu('context.details',{id:row.key})).context.running,false);
    assert.equal((await finish(await send('continue'))).text,'Rewritten reply');
    assert.equal(posts,3);
    const history = await call('providers/history?agent='+agent+'&session='+session);
    assert(!JSON.stringify(history).includes('private'));
    assert.equal((await menu('context.list')).sessions.length,1);
  });
  const isolated = new Map();
  const delivered = new Set();
  const engine = new ZeroChat({
    config:{enhanced:'on',profile:'developer',project:'studio'},
    emit:e=>{
      if (e.type!=='run.end') return;
      const done = isolated.get(e.runId);
      assert(done);
      isolated.delete(e.runId);
      done.resolve(e);
    },
    async request(path,{body}){
      assert.equal(path,'/mvo');
      const [status,out]=await sendToAgent(body);
      assert.equal(status,200);
      return out;
    },
  });
  try {
    await Promise.all(Array.from({length:16},async(_,index)=>{
      let sessionKey='@new';
      for(let n=0;n<6;n++){
        const runId='stream-'+index+'-'+n;
        const done = Promise.withResolvers();
        isolated.set(runId,done);
        const out=await engine.run({sessionKey,input:'stress '+index+' '+n,runId});
        if (sessionKey==='@new') {
          assert(!delivered.has(out.sessionKey));
          delivered.add(out.sessionKey);
          sessionKey=out.sessionKey;
        }
        assert.equal(out.sessionKey,sessionKey);
        const final=await done.promise;
        assert.equal(final.sessionKey,sessionKey);
        assert.equal(final.status,'ok');
        assert.equal(final.text,'Rewritten reply');
      }
    }));
    assert.equal(isolated.size,0);
    assert.equal(delivered.size,16);
    console.log('PASS Agent Zero enhanced: 96 turns across 16 concurrent contexts, no misrouting or duplicate ends');
  } finally { engine.close(); }
} finally { child.stdin.end(); }
console.log('PASS Agent Zero enhanced office → extension: presets, exact Stop, discovery, streaming, file, profiles and follow-up');

const config={enhanced:'on'},protocol='mvo.agent-zero.v1',run={sessionKey:'@new',runId:'r',input:'one'};
const message_id='b'.repeat(32), ticket='c'.repeat(64);
const events=[];
let starts=0;
const chat = new ZeroChat({config,emit:e=>events.push(e),async request(path,{body}){
  if(body.op==='start') { starts++; return {protocol,context_id:'target',message_id,ticket}; }
  return {protocol,context_id:'another',message_id,ticket,state:'ok',text:'private'};
}});
await chat.run(run);
await wait(5);
assert.equal(events.at(-1).status,'error');
assert(!JSON.stringify(events).includes('private'));
await assert.rejects(chat.stop({runId:'r'}));
assert.equal(starts,1);
chat.close();
const activity = await monitor({config,request:async()=>({protocol,active:['browser','private']})});
assert.deepEqual(activity,[{agentKey:'main',task:'Browsing'}]);
const missing = new ZeroChat({config,request:async()=>{throw Error('unknown');}});
await assert.rejects(missing.run(run),{code:'run_uncertain'});
await assert.rejects(missing.run({...run,model:'unlisted'}),{code:'bad_model'});
missing.close();
console.log('PASS foreign replies, lost start receipt, safe activity labels, unknown model and stale stop');
