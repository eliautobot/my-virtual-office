// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The real MVO proxy, helper and provider; a simulated authenticated Paperclip board.
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {remoteOffice} from './remote-office.mjs';

const validators=process.env.PAPERCLIP_TEST_SHARED?await import(process.env.PAPERCLIP_TEST_SHARED):null;
const companyId=randomUUID(),userId='board-'+randomUUID(),privateData=randomUUID();
const auth={companyIds:[companyId],source:'board_key',userId,keyId:randomUUID(),isInstanceAdmin:false};
const agents=['Alice','Ben'].map(name=>({companyId,id:randomUUID(),name,title:name+' title',status:'idle',
  role:'engineer',adapterType:'codex_local',adapterConfig:{env:{SECRET:privateData}}}));
const a=agents[0],c='/api/companies/'+companyId,issueId=randomUUID(),path='/api/issues/'+issueId;
const thread={companyId,id:issueId,title:'Chat with Alice',conversationAgentId:a.id,
  conversationUserId:userId,conversationState:'waiting',updatedAt:new Date().toISOString()};
const comment=fields=>({companyId,id:randomUUID(),issueId,origin:'comment',createdAt:new Date().toISOString(),...fields});
const file=Buffer.from([80,75,3,4,1,255,200,100,0]),comments=[],attachments=[],writes=[],runs=new Map();
const safe=x=>assert(!JSON.stringify(x).includes(privateData));
let created=false;
await remoteOffice('paperclip',{companyId},async({key,req,data})=>{
  assert.equal(req.headers.authorization,'Bearer '+key);
  const {pathname:p,searchParams:q}=new URL(req.url,'http://localhost');
  if (req.method==='GET') {
    if (p==='/api/cli-auth/me') return [200,auth];
    if (p===c+'/agents') return [200,agents];
    if (p===c+'/chats') return [200,created?[thread]:[]];
    if (p===c+'/chats/'+a.id) return [200,created?thread:null];
    if (p===c+'/chats/'+agents[1].id) return [200,null];
    if (p===path+'/attachments') return [200,attachments];
    if (p===path+'/comments') {
      if (q.has('after')) {
        const n=comments.findIndex(x=>x.id===q.get('after'));
        assert(n>=0);
        assert.equal(q.get('order'),'asc');
        return [200,comments.slice(n+1)];
      }
      return [200,comments.slice().reverse()];
    }
    if (p.startsWith('/api/heartbeat-runs/')) {
      const run=runs.get(p.split('/').at(-1));assert(run);
      return [200,run];
    }
  }
  assert.equal(req.method,'POST');
  writes.push(p);
  if (p===c+'/chats/'+a.id) {
    assert.deepEqual(data,{});
    assert(!created);created=true;
    return [201,thread];
  }
  if (p===c+'/issues/'+issueId+'/attachments') {
    const upload=await new Response(data,{headers:{'Content-Type':req.headers['content-type']}}).formData();
    const original=upload.get('file');
    assert.equal(original.name,'scene.zip');
    assert.deepEqual(Buffer.from(await original.arrayBuffer()),file);
    validators?.createIssueAttachmentMetadataSchema.parse({});
    const row={companyId,issueId,id:randomUUID(),issueCommentId:null,byteSize:file.length,
      createdByUserId:userId,sha256:createHash('sha256').update(file).digest('hex')};
    attachments.push(row);
    return [201,row];
  }
  assert.equal(p,path+'/comments');
  validators?.addIssueCommentSchema.parse(data);
  assert(!data.authorType && !data.authorAgentId && data.clientRequestId);
  const receipt=comment({authorType:'user',authorUserId:userId,...data});
  if (data.attachmentIds) {
    assert.deepEqual(data.attachmentIds,[attachments[0].id]);
    attachments[0].issueCommentId=receipt.id;
  }
  const id=randomUUID();
  runs.set(id,{id,companyId,agentId:a.id,status:'succeeded',contextSnapshot:{issueId,commentId:receipt.id,wakeCommentId:receipt.id,privateData}});
  comments.push(receipt,comment({authorType:'agent',authorAgentId:agents[1].id,body:privateData}),
    comment({authorType:'agent',authorAgentId:a.id,createdByRunId:id,body:'Reply: '+data.body}));
  return [201,receipt];
},async({id,p,agent,session,menu,call,send,finish})=>{
  assert.equal(p.agents.length,2);
  const team=await menu('team.list');
  assert.deepEqual(team.agents.map(x=>x.id),agents.map(x=>x.id));
  safe(team);safe(p);
  assert.equal((await menu('chat.inspect',{agentId:a.id})).session,null);
  const can=await call('chat/can?agent='+agent);
  assert.equal(can.caps.sessions,false);
  assert.equal(can.caps.stop,false);
  assert.equal(writes.length,0);
  await call('connections/update',{id,config:{url:'https://example.invalid'}},400);
  const {attachment}=await call('chat/attachments?name=scene.zip',file);
  const out=await send('Inspect',{attachments:[attachment.id]});
  assert.deepEqual(out.fileDelivery,{native:1,shared:0});
  assert.equal((await finish(out)).text,'Reply: Inspect');
  const {session:again}=await call('chat-sessions/create',{agent});
  assert.equal(again.id,session);
  assert.equal(again.key,issueId);
  assert.equal((await menu('chat.inspect',{agentId:a.id})).session.key,issueId);
  assert.equal((await finish(await send('Continue'))).text,'Reply: Continue');
  const history=await call('providers/history?agent='+agent+'&session='+session);
  safe(history);
  assert.deepEqual(history.messages.map(x=>x.text),['Inspect','Reply: Inspect','Continue','Reply: Continue']);
  assert.equal(history.messages[0].meta.fileDelivery.native,1);
  assert.deepEqual(writes,[c+'/chats/'+a.id,c+'/issues/'+issueId+'/attachments',path+'/comments',path+'/comments']);
});
console.log('PASS Paperclip: board, team, exact one-chat routing, native ZIP, binding, run provenance, reuse and privacy'+(validators?' with official validators':''));
