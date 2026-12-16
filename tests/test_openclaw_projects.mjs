// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Project sessions through the real route, chat access checks and adapter contract. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { addProviderRoutes } from '../app/provider-layer/server/provider-routes.mjs';
import { nativeProjects, createProjectChat } from '../app/provider-layer/server/providers/openclaw/projects.js';

const manager = { account: { id: 2 }, level: 'manage', session: { authAt: Date.now() } };
const target = { agentId: 'qa', sessionId: 'new-id', key: 'agent:qa:chat:new', projectId: 'studio' };
function fixture() {
  const calls = [], routes = [], project = { id: 'studio', source: 'registered', displayName: 'Demo', repoRoot: '/hidden', originUrl: 'https://secret.invalid' };
  const gateway = {
    connectionId: '6', grants: scope => scope === 'operator.admin', offers: () => true,
    data: {
      'projects.list': { projects: [project, { id: 'workspace:qa', source: 'workspace', agentId: 'qa' },
        { id:'observed', source:'observed' }, { id:'other', source:'workspace', agentId:'other' },
        { id:'cloned', source:'cloned', displayName:'https://secret.invalid' }],
        observed: [{ id:'recent' }], recents: [{ id:'private' }], defaultRepository: 'hidden' },
      'sessions.create': { ok:true, sessionId:target.sessionId, key:target.key, runStarted:false, entry:{...target} },
      'sessions.describe': { session:{...target} },
    },
    async request(method, params, opts) {
      calls.push({ method, params, opts });
      const reply = this.data[method];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  const c = { id: 6, kind:'openclaw', enabled:true, config:{access:'full'} };
  const a = { id: 1, key:'desk', nativeId:'qa', connectionId:6, enabled:true };
  const actions = { nativeProjects, createProjectChat };
  let now = Date.now();
  const chat = new Chat({
    agents:{ get:id => id === 1 ? a : null, canUse:P => !P.blocked, isOwner:() => true },
    connections:{ get:()=>c, level:P=>P.level },
    registry:{ implemented:()=>true, manifest:()=>({capabilities:{chat:true,nativeProjects:true}}) },
    agentOk:()=>true, bus:{on(){}}, now:()=>now,
    inproc:{openclaw:(_,method,p)=>actions[method](gateway,p)},
  });
  addProviderRoutes({add:r=>routes.push(r)},{chat});
  const [read,create] = routes.filter(r=>r.path?.startsWith('/api/providers/openclaw/projects'));
  assert.equal(read.method,'GET'); assert.equal(create.method,'POST'); assert.equal(create.reauth,true);
  for (const r of [read,create]) assert.equal(r.cap,'chat.use');
  return { gateway, calls, project, a, c, advance:()=>{now+=301000;},
    list: async (P=manager) => (await read.handler({P,url:new URL('https://office.invalid/?agent=1')})).json,
    start: async (intent,fields={},P=manager) => (await create.handler({P,body:{agent:1,projectId:'studio',intent,...fields}})).json,
  };
}
test('manager sees only registered project summaries and their own agent workspace; no path or remote URL', async () => {
  const f = fixture(), r = await f.list();
  assert.deepEqual(r.projects.map(p=>p.id),['studio','workspace:qa','cloned']);
  assert.doesNotMatch(JSON.stringify(r), /hidden|secret|originUrl|repoRoot|revision|observed|private/);
  assert.deepEqual(f.calls[0].params,{includeObserved:false});
});
test('project create sends one exact identity only, then verifies agent, session and project before opening', async () => {
  const f=fixture(), {intent}=await f.list();
  const fake = {cwd:'/override',projectGitUrl:'https://bad.invalid',instructions:'secret',message:'secret',agentId:'other',key:'bad',worktree:true};
  const r = await f.start(intent,fake);
  assert.deepEqual(r,{projectId:'studio',sessionKey:target.key});
  assert.deepEqual(f.calls.map(x=>x.method),['projects.list','projects.list','sessions.create','sessions.describe']);
  const create=f.calls[2];
  assert.deepEqual(Object.keys(create.params).sort(),['agentId','idempotencyKey','projectId']);
  assert.equal(create.params.agentId,'qa'); assert.equal(create.params.projectId,'studio');
  assert.match(create.params.idempotencyKey,/^[a-f0-9]{64}$/);
  assert.equal(create.opts.againMs,0);
  assert.deepEqual(f.calls[3].params,{agentId:'qa',key:target.key});
  await assert.rejects(f.start(intent),{status:409}); assert.equal(f.calls.length,4);
});
test('no listing or creation on chat-only, shared, disabled, ungranted or unsupported connections', async () => {
  for (const change of ['chat','shared','disabled','blocked','scopes','other','unsupported']) {
    const f=fixture(), {intent}=await f.list();
    const P={...manager};
    if (change==='chat') f.c.config.access='chat';
    if (change==='shared') P.level='use';
    if (change==='disabled') f.c.enabled=false;
    if (change==='blocked') P.blocked=true;
    if (change==='scopes') f.gateway.grants=()=>false;
    if (change==='other') f.c.kind='other';
    if (change==='unsupported') f.gateway.offers=()=>false;
    await assert.rejects(f.list(P)); await assert.rejects(f.start(intent,{},P));
    assert.equal(f.calls.length,1,change);
  }
});
test('selection cannot cross agent, account, connection or project, or outlive its five-minute limit', async () => {
  const f=fixture(), {intent}=await f.list();
  await assert.rejects(f.start(intent,{agent:2}),{status:404});
  await assert.rejects(f.start(intent,{projectId:'unknown'}),{status:409});
  await assert.rejects(f.start(intent,{}, {...manager,account:{id:44}}),{status:409});
  f.c.id=7; await assert.rejects(f.start(intent),{status:409}); f.c.id=6;
  f.a.nativeId='other'; await assert.rejects(f.start(intent),{status:409}); f.a.nativeId='qa';
  f.advance(); await assert.rejects(f.start(intent),{status:409}); assert.equal(f.calls.length,1);
});
test('replaced checkouts and duplicate identities fail without sending a create',async()=>{
  for(const mutation of ['replace','remove','duplicate']){
    const f=fixture(), {intent}=await f.list(), projects=f.gateway.data['projects.list'].projects;
    if(mutation==='replace')f.project.repoRoot='/elsewhere';
    if(mutation==='remove')projects.shift();
    if(mutation==='duplicate')projects.push({...f.project});
    await assert.rejects(f.start(intent)); assert.equal(f.calls.some(x=>x.method==='sessions.create'),false);
  }
});
test('wrong, absent or uncertain receipts never fall back to a different chat or replay a create',async()=>{
  for (const change of ['entry','agent','key','project','session','archived','run','timeout']) {
    const f=fixture(), {intent}=await f.list(), r=f.gateway.data['sessions.create'], s=f.gateway.data['sessions.describe'].session;
    if(change==='entry') r.entry.projectId='other';
    if(change==='agent') s.agentId='other';
    if(change==='key') s.key='agent:qa:other';
    if(change==='project') s.projectId='other';
    if(change==='session') s.sessionId='other';
    if(change==='archived') s.archived=true;
    if(change==='run') r.runStarted=true;
    if(change==='timeout')f.gateway.data['sessions.create']=new Error('timeout');
    await assert.rejects(f.start(intent),/Could not confirm/);
    await assert.rejects(f.start(intent),{status:409});
    assert.equal(f.calls.filter(c=>c.method==='sessions.create').length,1);
  }
});
