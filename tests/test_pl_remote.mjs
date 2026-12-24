// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {endpoint,json} from '../app/provider-layer/server/providers/remote.js';
import zero from '../app/provider-layer/server/providers/agent-zero/adapter.js';
import {normalize} from '../app/provider-layer/server/providers/bus.js';
test('Remote APIs: no URL credentials, private targets for personal keys, metadata, redirects or off-origin requests',async()=>{
  for (const url of ['https://user:pw@example.org','https://example.org/secret','https://example.org/?key=secret',
    'http://127.0.0.1','https://[::ffff:7f00:1]','https://[::1]','http://example.org','https://10.0.0.1'])
    assert.throws(()=>endpoint(url,false));
  for (const url of ['https://169.254.169.254','http://[fe80::1]','http://8.8.8.8','https://0.0.0.0'])
    assert.throws(()=>endpoint(url,true));
  const base=endpoint('https://example.org',false);
  for (const path of ['//example.org','/\\evil','https://evil','/api/../foo','/api/%2e%2e/foo','/api#secret'])
    await assert.rejects(json(base,path,{}),{code:'incompatible'});
});
test('Error bodies, wrong probes and redirects never authenticate or expose a secret; requests do not replay',async()=>{
  const secret=randomUUID(),seen=[];
  let status=301,body={error:secret};
  const server=http.createServer((req,res)=>{
    seen.push(req.url);
    res.writeHead(status,{Location:'/elsewhere','Content-Type':'application/json'}).end(JSON.stringify(body));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const p={connectionId:'t',config:{url:'http://127.0.0.1:'+server.address().port},allowPrivate:true,secrets:{secret}};
    for (status of [301,400,401,403,404,429,500,200]) {
      const r=await zero.test(p);
      assert.equal(r.ok,false);
      assert(!JSON.stringify(r).includes(secret));
    }
    assert.equal(seen.length,8);
    assert(seen.every(p=>p==='/api/api_log_get'));
    status=400;body={error:'context_id is required'};
    assert.equal((await zero.test(p)).ok,true);
    await assert.rejects(zero.menu({...p,method:'api_terminate_chat'}),{code:'unsupported'});
    await assert.rejects(zero.sessions({...p,agentKey:'other'}),{code:'not_found'});
    // (a chat a person has there stays: only one the office made for a group is deleted, chat.js deleteGroupSession)
    await assert.rejects(zero.deleteSession({...p,sessionKey:'Ctx12345'}),{code:'unsupported'});
    await assert.rejects(zero.stop({...p,runId:'x'}),{code:'unsupported'});
    assert.equal(seen.length,9);
  } finally { await zero.shutdown(); server.close(); }
});
test('Only nonnegative integer counts pass the receipt boundary',()=>{
  const e={type:'run.end',status:'ok',kind:'agent-zero',connectionId:'1',runId:'r'};
  assert.throws(()=>normalize({...e,fileDelivery:{native:-1,shared:1}}));
  assert.deepEqual(normalize({...e,fileDelivery:{native:1,shared:0,private:'no'}}).fileDelivery,{native:1,shared:0});
});
