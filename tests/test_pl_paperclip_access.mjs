// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import assert from 'node:assert/strict';
import adapter from '../app/provider-layer/server/providers/paperclip/adapter.js';

test('No implicit board login, agent identity, foreign company, paused send, or out-of-scope agent',async()=>{
  const companyId=randomUUID(),agentId=randomUUID(),other=randomUUID();
  const company='/api/companies/'+companyId,userId=randomUUID();
  const me={source:'board_key',keyId:randomUUID(),companyIds:[companyId],userId};
  const team=[{id:agentId,name:'Ada',companyId,status:'paused',reportsTo:other},
    {id:other,name:'Not shared',companyId,status:'idle'}];
  let actor=me,rows=team,chats=[];
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push([req.method,req.url]);
    const reply={'/api/cli-auth/me':actor,[company+'/agents']:rows,[company+'/chats']:chats}[req.url];
    res.writeHead(reply?200:404,{'Content-Type':'application/json'}).end(JSON.stringify(reply||{}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const url='http://127.0.0.1:'+server.address().port;
    const p={connectionId:'1',config:{url,companyId,agentId},secrets:{secret:randomUUID()},allowPrivate:true};
    for (const source of ['agent','local_implicit','session','none']) {
      actor={...me,source};
      assert.equal((await adapter.test(p)).code,'unauthorized');
    }
    actor={...me,companyIds:[randomUUID()]};
    assert.equal((await adapter.test(p)).code,'forbidden');
    assert(requests.every(([,u])=>u==='/api/cli-auth/me'));
    actor=me;rows=[...team,{...team[0],companyId:randomUUID(),id:randomUUID()}];
    assert.equal((await adapter.test(p)).code,'incompatible');
    rows=team;chats=[{companyId,conversationUserId:randomUUID()}];
    assert.equal((await adapter.test(p)).ok,false);
    chats=[];
    assert.equal((await adapter.test(p)).ok,true);
    const t=await adapter.menu({...p,method:'team.list'});
    assert.equal(t.agents.length,1);
    assert.equal(t.agents[0].reportsTo,null);
    assert(!JSON.stringify(t).includes(other));
    for (const op of ['run','history','sessions','menu'])
      await assert.rejects(adapter[op]({...p,agentKey:other,method:'chat.inspect',params:{agentId:other}}),{code:'not_found'});
    await assert.rejects(adapter.run({...p,agentKey:agentId,runId:'test',input:'do not start'}),{code:'unavailable'});
    team[0].status='idle';
    for (const [lifecycleState,lifecycleHolds] of [['preparing',[]],['ready',[{reason:other}]]]) {
      Object.assign(team[0],{lifecycleState,lifecycleHolds});
      const projection=await adapter.menu({...p,method:'team.list'});
      assert.equal(projection.agents[0].lifecycleState,lifecycleState);
      assert(!JSON.stringify(projection).includes(other));
      await assert.rejects(adapter.run({...p,agentKey:agentId,runId:'test',input:'do not start'}),{code:'unavailable'});
    }
    assert(requests.every(([method])=>method==='GET'));
    assert.equal((await adapter.test({...p,config:{...p.config,companyId:'../wrong'}})).ok,false);
  } finally { await adapter.shutdown();server.close(); }
});
