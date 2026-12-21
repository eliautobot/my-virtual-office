import test from 'node:test';
import assert from 'node:assert/strict';
import { documentAction } from '../app/provider-layer/server/studio-documents.mjs';
import { Voice } from '../app/provider-layer/server/voice/voice.js';

const P = { account: { id: 10, login: 'tester' } };
function setup({manage=true,docs=true,write=true}={}) {
  const calls=[];
  const agent = {id:42};
  const deps = {
    agents:{get:id=>id===42 && agent,canManage:(p,a)=>p===P && a===agent && manage},
    agentProviders:{
      computerOf:()=>({docs,write}),
      computer:async(p,a,op,params,actor,flags)=>{
        calls.push({p,a,op,params,actor,flags});
        return op==='docs' ? {files:[{name:'SOUL.md'},{name:'AGENTS.md'},{name:'private.txt'}]} : {hash:'next'};
      }
    }
  };
  return {calls,agent,run:b=>documentAction(deps,P,{agent:42,...b})};
}
const edit={op:'docSet',name:'SOUL.md',expectedHash:'previous',content:'New draft'};
test('Studio document access requires the selected agent, management and document support',async()=>{
  for(const opts of [{manage:false},{docs:false}]){
    const {run,calls}=setup(opts);
    for(const b of [{op:'docs'},{op:'doc',name:'AGENTS.md'},edit]) await assert.rejects(run(b),{status:403});
    assert.equal(calls.length,0);
  }
  for(const id of [null,'42',43]) await assert.rejects(setup().run({agent:id,op:'docs'}),{status:403});
});
test('Only the agent instruction set is displayed or addressable',async()=>{
  const {run,calls}=setup({write:false});
  assert.deepEqual(await run({op:'docs'}),{files:[{name:'SOUL.md'},{name:'AGENTS.md'}],write:false});
  await assert.rejects(run(edit),{status:403});
  for(const name of ['private.txt','sub/AGENTS.md','/SOUL.md','']) await assert.rejects(run({name,op:'doc'}),{status:400});
  assert.equal(calls.length,1);
});
test('A save requires a revision and uses the authenticated account and exact agent',async()=>{
  const {run,calls,agent}=setup();
  for(const expectedHash of [null,'',12]) await assert.rejects(run({...edit,expectedHash}),{status:400});
  await assert.rejects(run({...edit,content:null}),{status:400});
  await run({...edit,actor:'ignored',path:'ignored'});
  assert.deepEqual(calls,[{p:P,a:agent,op:'docSet',params:{name:edit.name,expectedHash:edit.expectedHash,content:edit.content},actor:P.account,flags:{change:true}}]);
});

function voices() {
  const a={id:2,enabled:true,ownerId:10,voice:{connection:null,voices:{7:'reader'},speed:1}};
  const v=new Voice({dbs:{db:{prepare:()=>({})}},principalFor:()=>P,config:()=>({}),
    agents:{isOwner:()=>true,canUse:()=>true,get:()=>a,update:(_,patch)=>Object.assign(a,patch)},
    connections:{get:id=>({id,scope:'account',config:{}})}});
  const calls=[];
  v.prefs=()=>({speak:{connection:7,speed:1.25},listen:{}});
  v.canUse=v.works=()=>true;
  v.call=async(c,mode,params)=>{
    calls.push({id:c.id,mode,speed:params.speed,voice:params.voice});
    return {audio:Buffer.from('RIFF0000WAVE'+'.'.repeat(44)).toString('base64'),seconds:0.1};
  };
  return {v,a,calls};
}
test('An agent can inherit a voice service without losing its own speed at synthesis',async()=>{
  const {a,v,calls}=voices();
  assert.equal(v.speaker(P,{agent:a}).speed,1.25);
  for(const speed of [1.05,1]) {
    v.setAgentVoice(P,2,{speed});
    await v.speak(P,{agent:2,text:'A test'});
    assert.deepEqual(calls.at(-1),{id:7,mode:'speak',speed,voice:'reader'});
    assert.equal(v.speaker(P).speed,1.25);
  }
  v.setAgentVoice(P,2,{inheritSpeed:true});
  assert.equal(v.speaker(P,{agent:a}).speed,1.25);
});
test('Browser fallback preserves the same per-agent speed',()=>{
  const {a,v}=voices();
  v.setAgentVoice(P,2,{connection:'browser',speed:0.8});
  assert.equal(v.speaker(P,{agent:a}).source,'browser');
  assert.equal(v.speaker(P,{agent:a}).speed,0.8);
});
