// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { AgentProviders } from '../app/provider-layer/server/agent-providers.js';
import { addProviderRoutes } from '../app/provider-layer/server/provider-routes.mjs';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';
import { OFFICE_CALLS, MENU_WRITE } from '../app/provider-layer/server/providers/openclaw/menu.js';
import { inspectSession } from '../app/provider-layer/server/providers/openclaw/inspect.js';
import { workspaceCall, safePath } from '../app/provider-layer/server/providers/openclaw/workspace.js';

const target = { agentId:'desk', key:'agent:desk:qa', sessionId:'qa-1', revision:'r1' };
const path = 'lib/greeting.txt', hash = x => createHash('sha256').update(x).digest('hex');
const save = 'session.saveFile', read = 'session.readFile', stop = 'session.stopProcess';
const processTarget = { processId:'p', instanceId:'i' };
function gateway() {
  const f = { calls:[], connectionId:'a', grants:() => true, offers:() => true,
    session:{...target,lifecycleRevision:'r1'}, root:'/not-for-browser/private',
    content:'Welcome\n', process:{...processTarget,canStop:true,status:'running',name:'Example',tail:'not-for-browser'},
    file() {
      return { sessionKey:target.key, source:{ workspaceId:'private-id',root:this.root,fileRoot:null },
        file:{ content:this.content,kind:'modified',previewKind:'text',contentEncoding:'utf8',path,missing:false,hash:hash(this.content),...this.override } };
    },
    async request(method, args, opts) {
      this.calls.push({method,args,opts});
      switch (method) {
        case 'sessions.describe': return {session:this.session};
        case 'sessions.files.list': return {sessionKey:target.key,files:[{path:'/unrelated/outside',kind:'read'}],browser:{path:args.path,entries:[
          {kind:'directory',path:'lib'},{kind:'file',path:'guide.md'},{kind:'file',path:'.env'},{kind:'file',path:'/outside'}]}};
        case 'sessions.files.get': return this.file();
        case 'sessions.files.set':
          if (this.refuse) throw new Error('must not echo '+args.content);
          this.content = args.content;
          if (this.malformed) return {ok:true};
          return this.file();
        case 'sessions.processes.list':return {sessionId:this.session.sessionId,processes:[this.process]};
        case 'sessions.processes.stop':return {requested:!this.refuse};
        case 'sessions.branches.list':return {branches:[{leafEntryId:'not-for-browser',headline:'My branch',messageCount:2,active:true}]};
        case 'sessions.github.readiness':return {policy:{read:'admitted',write:'unknown'},custody:{kind:'qualified',source:'worktree'},target:{kind:'supported'},request:{kind:'observed',receipt:{status:'published',url:'not-for-browser'}}};
        default:throw new Error('Unexpected RPC '+method);
      }
    },
  };
  return f;
}
const get = link => workspaceCall(link,read,{...target,path},'full');
const set = (link, stamp, content = 'Updated\n') => workspaceCall(link,save,{...target,path,stamp,content},'full');
const wrote = g => g.calls.filter(c=>c.method==='sessions.files.set');
test('root folder is an explicit path; no leaked tracked paths or hidden entries', async () => {
  const g=gateway(), r=await inspectSession(g,{...target,section:'files'});
  assert.deepEqual(g.calls.at(-1).args,{sessionKey:target.key,agentId:'desk',path:''});
  assert.deepEqual(r.rows.map(x=>x.name),['lib','guide.md']);
  assert.equal(r.rows[0].directory,true);
  assert.doesNotMatch(JSON.stringify(r),/unrelated|outside|\.env/);
});
test('no raw paths, output, branch ids or publication details in summaries', async () => {
  const g=gateway();
  for (const section of ['branches','publication','processes']) {
    const r=await inspectSession(g,{...target,section});
    assert.doesNotMatch(JSON.stringify(r),/not-for-browser|private-id/);
    if(section==='branches') assert.match(r.rows[0].name,/My branch/);
    if(section==='publication') assert.match(r.rows.at(-1).detail,/published/);
  }
});
test('unchanged workspace, session and hash are required; receipt is checked by re-reading', async () => {
  const g=gateway(), file=await get(g);
  assert.doesNotMatch(JSON.stringify(file),/not-for-browser|private-id/);
  const r=await set(g,file.stamp,'New 💡\n');
  assert.ok(r.verified); assert.notEqual(file.stamp,r.stamp);
  assert.equal(wrote(g).length,1);
  assert.deepEqual(wrote(g)[0].args,{agentId:'desk',sessionKey:target.key,path,content:'New 💡\n',
    expectedHash:hash('Welcome\n'),expectedSource:{workspaceId:'private-id',root:g.root,fileRoot:null}});
  assert.equal(wrote(g)[0].opts.againMs,0);
  assert.equal(g.calls.at(-1).method,'sessions.files.get');
  await assert.rejects(set(g,file.stamp));
  assert.equal(wrote(g).length,1);
});
test('a gateway that no longer names its workspace: a file is still edited, by its hash; an unreadable source is not trusted',async()=>{
  const g=gateway(), whole=g.file; g.file=function(){ const f=whole.call(this); delete f.source; return f; };
  const file=await get(g); assert.equal(file.editable,true);
  const r=await set(g,file.stamp,'Without a source\n');
  assert.ok(r.verified); assert.equal(g.content,'Without a source\n');
  assert.deepEqual(wrote(g)[0].args,{agentId:'desk',sessionKey:target.key,path,content:'Without a source\n',expectedHash:hash('Welcome\n')});
  await assert.rejects(set(g,file.stamp)); assert.equal(wrote(g).length,1);
  g.file=function(){ return {...whole.call(this),source:'?'}; }; assert.equal((await get(g)).editable,false);
});
test('reject stale source, gateway, session, agent, revision, file and busy sessions without writes', async () => {
  for(const mutate of [g=>g.root='/else',g=>g.connectionId='b',g=>g.session.sessionId='other',g=>g.session.agentId='other',
    g=>g.session.lifecycleRevision='r2',g=>g.content='different',g=>g.session.hasActiveRun=true,g=>g.session.archived=true]) {
    const g=gateway(), file=await get(g); mutate(g);
    await assert.rejects(set(g,file.stamp));assert.equal(wrote(g).length,0);
  }
});
test('reject private paths, non-text, secret-like and oversized contents; no historical edits',async()=>{
  for (const p of ['/absolute','C:/x','a/../file','./file','a\\b','config/.secret','.env','id_ed25519','a/credentials.json','a/openclaw.json','key.pem','a//b']) assert.equal(safePath(p),false,p);
  const g=gateway(), f=await get(g);
  for(const text of ['a\0b','😄'.repeat(70000),'Authorization: Bearer synthetic-credential','\ud800']) await assert.rejects(set(g,f.stamp,text));
  g.override={hash:undefined}; assert.equal((await get(g)).editable,false);
  for(const override of [{contentEncoding:'base64'},{previewKind:'image'},{missing:true},{workspacePath:'/absolute'},{path:'other.md'}]) {
    g.override=override; await assert.rejects(get(g));
  }
  assert.equal(wrote(g).length,0);
});
test('do not replay a rejected or ambiguous write, or echo submitted content',async()=>{
  for(const mode of ['refuse','malformed']) {
    const g=gateway(), f=await get(g);g[mode]=true;
    await assert.rejects(set(g,f.stamp,'draft words'),e=>e.code==='unconfirmed'&&!e.message.includes('draft words'));
    assert.equal(wrote(g).length,1);
  }
});
test('process controls require the current instance, permission and an affirmative request receipt',async()=>{
  const request=g=>workspaceCall(g,stop,{...target,...processTarget,extra:true},'full');
  for(const change of [{instanceId:'reused'},{processId:'other'},{status:'killed'},{canStop:false}]) {
    const g=gateway(); Object.assign(g.process,change); await assert.rejects(request(g));
    assert.equal(g.calls.at(-1).method,'sessions.processes.list');
  }
  const g=gateway();
  assert.deepEqual(await request(g),{requested:true});
  assert.deepEqual(g.calls.at(-1).args,{agentId:'desk',key:target.key,sessionId:target.sessionId,...processTarget});
  assert.equal(g.calls.at(-1).opts.againMs,0);
  g.refuse=true; await assert.rejects(request(g));
  assert.ok(!g.calls.some(c=>c.method==='chat.abort'));
});
test('workspace methods are Full-only and separate from the generic Gateway bridge',async()=>{
  for(const method of [read,save,stop]){
    const g=gateway(); assert.ok(!OFFICE_CALLS.includes(method)); assert.ok(!MENU_WRITE.includes(method));
    await assert.rejects(workspaceCall(g,method,target,'chat'));
    g.grants=()=>false; await assert.rejects(workspaceCall(g,method,target,'full'));
    assert.equal(g.calls.length,0);
  }
});
test('office routing checks manager, recent auth and Full access; audit excludes content',async()=>{
  const manifest=BUILTIN_MANIFESTS.find(m=>m.id==='openclaw'), log=[],routes=[];
  const c={id:7,kind:'openclaw',config:{access:'full'}};
  const agentProviders=new AgentProviders({registry:{manifest:()=>manifest,implemented:()=>true},
    connections:{need:(P,id,level)=>{assert.equal(id,c.id);assert.equal(level,'manage'); if(!P.manager)throw new Error('manager only');return c;},
      mayReachLocal:()=>false,secretsFor:()=>({})},audit:{log:(...args)=>log.push(args)}});
  agentProviders.call=async()=>({verified:true});
  addProviderRoutes({add:r=>routes.push(r)},{agentProviders});
  const route=routes.find(r=>r.path==='/api/agent-providers/call');
  assert.equal(route.cap,'connections.use');
  const manager={manager:true,session:{authAt:Date.now()}};
  for(const method of manifest.menuWrite){
    const call=P=>route.handler({P,body:{id:7,method,params:{content:'never log this'}}});
    await assert.rejects(call({}),/manager only/);
    await assert.rejects(call({manager:true}),e=>e.code==='reauth_required');
    c.config.access='chat'; await assert.rejects(call(manager),e=>e.code==='chat_only');
    c.config.access='full';assert.equal((await call(manager)).status,200);
  }
  assert.equal(log.length,manifest.menuWrite.length); assert.doesNotMatch(JSON.stringify(log),/never log this/);
});

import { maintenance } from '../app/provider-layer/server/providers/openclaw/maintenance.js';
test('maintenance lists anonymized backup outcomes and metrics without paths, update details or log payloads',async()=>{
  const calls=[];
  const g={offers:()=>true,grants:()=>true,request:async m=>{
    calls.push(m);
    if (m==='diagnostics.stability')return {events:[{text:'private-fixture'}],count:10,summary:{payloadLarge:{rejected:3}}};
    if (m==='backup.status')return {targets:[{kind:'offsite',target:'private-fixture',latest:{archivePath:'private-fixture',status:'ok',createdAt:1}}],
      schedules:[{enabled:true,nextRunAtMs:44}],locations:[{url:'private-fixture'}]};
    if (m==='update.runs.list')return {runs:[{reason:'private-fixture',status:'ok',phase:'done'}]};
    throw new Error(m);
  }};
  const r=await maintenance(g,'full');
  assert.equal(r.backups.next,44);assert.equal(r.updates.runs[0].status,'ok');assert.equal(r.stability.rejected,3);
  assert.doesNotMatch(JSON.stringify(r),/private-fixture/);
  calls.length=0;
  const limited=await maintenance(g,'chat');
  assert.ok(limited.updates.unavailable);
  assert.ok(!calls.includes('update.runs.list'));
  g.offers=m=>m!=='backup.status';
  const partial=await maintenance(g,'full');
  assert.ok(partial.backups.unavailable);assert.equal(partial.stability.retained,10);
});
