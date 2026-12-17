// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {getConversation,createConversation,history,sessions} from '../app/provider-layer/server/providers/letta/sessions.js';
import {json,endpoint} from '../app/provider-layer/server/providers/remote.js';
import adapter from '../app/provider-layer/server/providers/letta/adapter.js';

test('Reject default, path, malformed and off-desk conversation IDs on every route',async()=>{
  let calls=0;
  const l={request:async()=>{calls++; return {id:'conv-1',agent_id:'agent-other'};}};
  for (const id of ['default','agent-c','../conv-1','conv-a?x=3','conv-a/foo','conv-'])
    await assert.rejects(getConversation(l,'agent-c',id),{code:'not_found'});
  assert.equal(calls,0);
  await assert.rejects(createConversation(l,'agent-c'),{code:'not_found'});
  await assert.rejects(history(l,{agentKey:'agent-c',sessionKey:'conv-1'}),{code:'not_found'});
  await assert.rejects(sessions(l,{agentKey:'agent-c',sessionKey:'conv-1'}),{code:'not_found'});
  assert.equal(calls,3);
});
test('History reverses native newest-first order without leaking tool output, reasoning or raw images',async()=>{
  const c={agent_id:'agent-c',id:'conv-1'};
  const messages=[
    {message_type:'assistant_message',content:[{type:'text',text:'Yes'},{type:'reasoning',text:'HIDDEN'}]},
    {message_type:'tool_return_message',tool_return:'HIDDEN'},
    {message_type:'user_message',content:[{type:'image',source:{data:'HIDDEN'}},{type:'text',text:'Question'}]}];
  const l={request:async p=>p.includes('/messages')?messages:c};
  const r=await history(l,{agentKey:c.agent_id,sessionKey:c.id});
  assert.deepEqual(r.messages.map(m=>m.text),['Question','Yes']);
  assert(!JSON.stringify(r).includes('HIDDEN'));
});
test('SSE: split Unicode, CRLF, multiframe events, interruption and malformed tail',async()=>{
  const server=http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8'});
    const bytes=Buffer.from(': ping\r\ndata: hé\r\ndata: 123\r\n\r\ndata: [DONE]\n\n');
    res.write(bytes.subarray(0,bytes.indexOf(195)+1));
    setTimeout(()=>res.end(req.url==='/ok'?bytes.subarray(bytes.indexOf(195)+1):'data: unfinished'),15);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const base=endpoint('http://127.0.0.1:'+server.address().port,true),events=[];
    const opts={onEvent:x=>events.push(x)};
    assert.equal(await json(base,'/ok',{},opts),null);
    assert.deepEqual(events,['hé\n123','[DONE]']);
    await assert.rejects(json(base,'/cut',{},opts),{code:'incompatible'});
    const abort=new AbortController();abort.abort();
    await assert.rejects(json(base,'/ok',{},{...opts,signal:abort.signal}),{code:'offline'});
  } finally { server.close(); }
});
test('One-desk selection uses a narrow lookup and gates chat/menu/history operations',async()=>{
  const agent={id:'agent-one',name:'One',agent_environment_variables:[{value:'HIDDEN'}]};
  const paths=[];
  let detailed=agent;
  const server=http.createServer((req,res)=>{
    paths.push(req.url);
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(req.url==='/v1/agents/agent-one'?agent:
      req.url==='/v1/agents/agent-one?include=agent.tools'?detailed:[]));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const p={connectionId:'1',allowPrivate:true,secrets:{secret:randomUUID()},
      config:{url:'http://127.0.0.1:'+server.address().port,agentId:agent.id}};
    assert.equal((await adapter.test(p)).ok,true);
    const list=await adapter.menu({...p,method:'agents.list'});
    assert(!JSON.stringify(list).includes('HIDDEN'));
    assert.deepEqual(list.agents.map(a=>a.id),[agent.id]);
    const details=id=>adapter.menu({...p,method:'agents.details',params:{agentId:id}});
    assert.equal((await details(agent.id)).toolCount,null);
    detailed={...agent,tools:[]};
    assert.equal((await details(agent.id)).toolCount,0);
    detailed={...agent,tools:Array(110).fill({name:'search',source_code:'HIDDEN'})};
    const result=await details(agent.id);
    assert.equal(result.toolCount,110);
    assert.equal(result.tools.length,100);
    assert(!JSON.stringify(result).includes('HIDDEN'));
    detailed={...agent,id:'agent-two'};
    await assert.rejects(details(agent.id),{code:'incompatible'});
    const before=paths.length;
    await assert.rejects(details('agent-two'),{code:'not_found'});
    for (const op of ['run','history','sessions','menu'])
      await assert.rejects(adapter[op]({...p,agentKey:'agent-two',method:'memory.list',params:{agentId:'agent-two'}}),{code:'not_found'});
    assert.equal(paths.length,before);
    assert(!paths.includes('/v1/agents/'));
  } finally { await adapter.shutdown();server.close(); }
});

test('Chat composer never offers Stop for a provider without a safe stop method',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const src=await readFile(new URL('../app/provider-layer/client/js/ui/chat-window.js',import.meta.url),'utf8');
  const paint=src.slice(src.indexOf('  function paintSend()'),src.indexOf('  // Native pending inputs'));
  const {BUILTIN_MANIFESTS}=await import('../app/provider-layer/server/providers/manifest.js');
  const {Chat}=await import('../app/provider-layer/server/chat/chat.js');
  for (const kind of ['agent-zero','letta','nanobot']) {
    const manifest=BUILTIN_MANIFESTS.find(x=>x.id===kind);
    const caps=Chat.prototype.capsOf({}, {kind,config:{}}, manifest);
    if (kind==='letta') {
      const full=Chat.prototype.capsOf({}, {kind,config:{access:'full'}}, manifest);
      assert.equal(full.stop,true); assert.equal(full.approvals,true); assert.equal(caps.approvals,false);
    }
    const button={classList:{toggle(){},add(){}},setAttribute(){}}, input={value:''};
    const ctx={W:{run:{},files:[],can:{ok:true,caps}},$w:s=>s==='.cw-in'?input:button,paintPlaceholder(){},view(){},filesPending:()=>false};
    runInNewContext(paint+';paintSend();',ctx);
    assert.equal(button.disabled,kind!=='nanobot');
    assert.equal(button.title==='Stop',kind==='nanobot');
    input.value='Another message';
    runInNewContext(paint+';paintSend();',ctx);
    assert(!button.disabled);
  }
});
