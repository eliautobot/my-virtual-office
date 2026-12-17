// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the actual browser-facing office routes through to a simulated v1 server.
import assert from 'node:assert/strict';
import {remoteOffice} from './remote-office.mjs';
const agentId='agent-lab', key='conv-lab';
const agent={id:agentId,name:'Workspace',model:'lab/default',system:'private system'};
const thread={id:key,agent_id:agentId,summary:'Workspace'};
const request={message_type:'approval_request_message',id:'message-call',run_id:'run-pending',
  tool_call:{name:'lookup',arguments:'{"query":"example"}',tool_call_id:'call-1'}};
let receipt;
const ok=content=>[200,{messages:[{message_type:'assistant_message',content}],stop_reason:'end_turn'}];
let caughtUp=false, waiting=false, finishStream, stops=0, decisions=0;
await remoteOffice('letta',{access:'full'},async({req,data})=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/v1/agents/') return [200,[agent]];
  if(path==='/v1/agents/'+agentId) {
    if(req.method==='PATCH') Object.assign(agent,data);
    return [200,agent];
  }
  if(path==='/v1/models/') return [200,[{handle:'lab/default'},{handle:'lab/alternate',model_endpoint:'hidden'}]];
  if(path==='/v1/runs/') return [200,waiting?[{id:'run-active',agent_id:agentId,status:'running',conversation_id:key}]:[]];
  if(path==='/v1/conversations/') return [200,req.method==='POST'?thread:[thread]];
  if(path==='/v1/conversations/'+key) return [200,thread];
  if(path==='/v1/conversations/'+key+'/cancel') {
    assert.equal(req.method,'POST'); stops++; waiting=false;
    return [200,{'run-active':'cancelled'}];
  }
  if (path==='/v1/conversations/conv-outside') return [200,{id:'conv-outside',agent_id:agentId}];
  if (path==='/v1/conversations/conv-outside/messages') {
    const outside={...request,id:'message-remote',run_id:'run-outside'};
    if (req.method==='GET') return [200,receipt?.id==='message-outside'?[receipt,outside].slice(0,Number(new URL(req.url,'http://localhost').searchParams.get('limit'))):[outside]];
    const msg=data.messages[0];
    assert.equal(msg.approval_request_id,outside.id);
    assert.deepEqual(msg.approvals,[{type:'approval',tool_call_id:'call-1',approve:true}]);
    assert.equal(data.streaming,false);
    decisions++;
    receipt={id:'message-outside',message_type:'approval_response_message',otid:msg.otid,approvals:msg.approvals,
      approval_request_id:'call-1',approve:true};
    return ok('Done.');
  }
  assert.equal(path,'/v1/conversations/'+key+'/messages');
  if(req.method==='GET' && receipt && req.url.endsWith('limit=32')) return [200,[receipt,request]];
  if(req.method==='GET') return [200,caughtUp ?
    [{message_type:'assistant_message',content:'Declined.'},request,{message_type:'user_message',content:'Review this'}]
    : [request]];
  const msg=data.messages[0];
  assert.equal(req.method,'POST');
  if(msg.content==='wait') {
    assert(!data.override_model);
    waiting=true;
    return new Promise(resolve=>{finishStream=()=>resolve([200,{messages:[],stop_reason:'cancelled'}]);});
  }
  assert.equal(data.override_model,'lab/alternate');
  if(msg.type==='approval') {
    decisions++;
    receipt={id:'message-receipt',message_type:'approval_response_message',otid:msg.otid,approvals:msg.approvals,
      approval_request_id:'call-1',approve:false};
    assert.deepEqual(msg.approvals,[{type:'approval',tool_call_id:'call-1',approve:false}]);
    return ok('Declined.');
  }
  return [200,{messages:[request],stop_reason:'requires_approval'}];
},async({agent:desk,session,menu,call,send,finish,until})=>{
  const options=await call('providers/models?agent='+desk);
  assert.deepEqual(options.models.map(x=>x.id),['@inherit','lab/default','lab/alternate']);
  assert(!JSON.stringify(options).includes('hidden'));
  const settings=await menu('agents.edit',{agentId});
  assert.equal(settings.system,'private system');
  const update=await menu('agents.update',{agentId,confirm:true,revision:settings.revision,changes:{description:'Lab'}});
  assert(update.ok);assert.equal(agent.description,'Lab');
  const run=await send('Review this',{model:'lab/alternate'});
  const pending=await until(async()=>{
    const batch=await call('providers/runs/events?run='+run.runId+'&since=0');
    assert(!batch.done,'ended before the approval decision');
    return batch.events.find(x=>x.event.type==='approval.requested')?.event;
  },'approval');
  assert.deepEqual(pending.options,['allow-once','deny']);
  assert.match(pending.command,/example/);
  assert(!decisions);
  await call('providers/approvals',{run:run.runId,approval:pending.approvalId,decision:'deny'});
  const answer=await finish(run);
  assert.equal(answer.model,'lab/alternate');
  assert.equal(answer.text,'Declined.');
  assert.equal(decisions,1);
  // A replica can still show the original approval immediately after the POST
  // has finished. Do not discard the confirmed response or send another decision.
  const history=()=>call('providers/history?agent='+desk+'&session='+session+'&limit=100');
  const pendingHistory=await history();
  assert(pendingHistory.messages.some(x=>x.text==='Declined.'));
  caughtUp=true;
  const synced=await history();
  assert.deepEqual(synced.messages.map(m=>m.text),['Review this','Declined.']);
  assert(synced.messages.every(m=>m.source==='provider'));
  assert.equal(decisions,1);
  console.log('PASS Letta delayed approval history: retained reply and reconciled without duplicates');
  const slow=await send('wait');
  await until(()=>waiting,'delayed reply');
  const list=await menu('runs.list',{agentId});
  assert.equal(list.runs[0].conversation,key);
  await call('providers/interrupt',{run:slow.runId},409);
  assert.equal(stops,0);
  await call('providers/interrupt',{run:slow.runId,confirmConversation:true});
  finishStream();
  await finish(slow,'stopped');
  assert.equal(stops,1);
  const outside={agentId,key:'conv-outside',runId:'run-outside'};
  const preview=await menu('approvals.review',outside);
  assert.equal(preview.requestId,'message-remote');
  assert.equal(decisions,1);
  const committed=await menu('approvals.resolve',{...outside,requestId:preview.requestId,revision:preview.revision,
    choices:[true],confirm:true});
  assert.deepEqual(committed,{ok:true,requestId:preview.requestId,count:1});
  assert.equal(decisions,2);
  assert.deepEqual(await menu('approvals.review',{agentId,key:'conv-outside'}),{pending:false});
  console.log('PASS Letta outside named chat: explicit review, exact decision and persisted provider readback');
});
console.log('PASS Letta manager office → model override, agent save/readback, live approval denial and explicitly confirmed conversation cancellation');
