// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import {NanoLink} from '../app/provider-layer/server/providers/nanobot/link.js';
import {endpoint,json} from '../app/provider-layer/server/providers/nanobot/transport.js';
import {sessions,openSession,history,menu} from '../app/provider-layer/server/providers/nanobot/sessions.js';
import {Chat} from '../app/provider-layer/server/chat/chat.js';

const {WebSocketServer}=createRequire(new URL('../app/provider-layer/package.json',import.meta.url))('ws');
const localhost='http://127.0.0.1';
const fixture=async t=>{
  const seen=[],notices=[],sockets=[],frames=[];
  const state={status:200,revision:1,issued:0,ready:true};
  const server=createServer((req,res)=>{
    seen.push(req.url);
    const respond=(obj,code=200)=>res.writeHead(code,{'Content-Type':'application/json',Location:'/secret-redirect'}).end(JSON.stringify(obj));
    if(req.url==='/webui/bootstrap'){
      assert.equal(req.headers.authorization,'Bearer fixture-secret');
      if(state.status!==200) return respond({error:'fixture-secret'},state.status);
      const id=++state.issued;
      return respond({terminal:{protocolVersion:1,gatewayId:'test-id',webui:{version:'0.5.1',min_protocol:1,max_protocol:1,capabilities:['webui.core.v1']}},
        token:'socket-'+id,api_token:'read-'+id,expires_in:300,ws_url:'ws://example.invalid:123/',ws_path:state.path||'/private-channel'});
    }
    assert.equal(req.headers.authorization,'Bearer read-'+state.issued);
    if(req.url==='/api/sessions')return respond({sessions:[{key:'websocket:one',title:'Example',workspace_scope:{project_path:'/private'}},
      {key:'discord:123',kind:'channel'},{key:'websocket:../bad'},{key:'websocket:fake',kind:'channel'}]});
    if(req.url.startsWith('/api/sessions/websocket%3Aone/webui-thread'))return respond({sessionKey:'websocket:one',
      events:[{chat_id:'one',event:'user_message',text:'hello'}],page:{history_generation:String(state.revision),has_more_before:true,before_cursor:'p0'}});
    if(req.url==='/api/settings')return respond({model_presets:[{name:'fast',model:'test',api_key:'fixture-secret'}],providers:['fixture-secret']});
    respond({},404);
  });
  const wss=new WebSocketServer({server,path:'/private-channel'});
  wss.on('connection',(ws,req)=>{
    const url=new URL(req.url,localhost);
    assert.equal(url.searchParams.get('token'),'socket-'+state.issued);
    assert.equal(url.searchParams.get('terminal_instance'),'test-id');
    sockets.push(ws);
    ws.on('message',raw=>{
      const f=JSON.parse(raw.toString());
      if(f.type==='get_active_dialogues') ws.send(JSON.stringify({event:'active_dialogues',rows:[{key:'websocket:one',running:true},{key:'sms:hidden',running:true}]}));
      else frames.push(f);
    });
    ws.send(JSON.stringify({event:'ready',chat_id:'initial',terminal:{gatewayId:state.ready?'test-id':'wrong',protocolVersion:1},client_id:'mvo'}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url=localhost+':'+server.address().port;
  const link=new NanoLink({connectionId:'2',config:{url,clientId:'mvo',access:'chat'},secret:'fixture-secret',allowPrivate:true,emit:e=>notices.push(e)});
  t.after(()=>{link.stop();for(const ws of sockets)ws.terminate();wss.close();server.close();});
  return {link,state,notices,sockets,frames,seen};
};
test('nanobot: credentials stay at an authorized origin, including reconnects and uploads',async()=>{
  for(const url of [localhost,'http://example.org','https://127.0.0.1','https://[::ffff:7f00:1]','https://[::1]','https://10.0.0.1','https://100.64.0.8','https://169.254.169.254','http://user:pass@example.org','https://example.org/?secret=test'])
    assert.throws(()=>endpoint(url,false));
  const admin=endpoint(localhost,true);
  for(const path of ['//example.org','http://example.org','/../remote','/a#data','/\\example.org']) await assert.rejects(json(admin,path),{code:'incompatible'});
  assert.throws(()=>endpoint('http://1.1.1.1',true));
  const lookup=endpoint('https://localhost',false).lookup;
  await assert.rejects(new Promise((ok,no)=>lookup('localhost',{all:true},(e,v)=>e?no(e):ok(v))),{code:'address_not_public'});
});
test('nanobot: failed sign-in, redirects, bad WS paths and mismatched gateway never reach connected', async t=>{
  const {link,state,notices,seen}=await fixture(t);
  for(const settings of [{status:401},{status:302},{status:200,path:'//bad'},{path:'/private-channel',ready:false}]){
    Object.assign(state,settings);link.start();await assert.rejects(link.ready());
  }
  assert(notices.every(e=>e.state!=='connected'));
  assert(!seen.includes('/secret-redirect'));assert(!JSON.stringify(notices).includes('fixture-secret'));
});
test('nanobot: native session and model views exclude credentials, unrelated channels and forged keys',async t=>{
  const {link,notices,frames}=await fixture(t);link.start();await link.ready();
  assert.deepEqual((await sessions(link)).map(r=>r.key),['one']);
  assert(!JSON.stringify(await sessions(link)).includes('/private'));
  assert(!JSON.stringify(await menu(link,'overview')).includes('fixture-secret'));
  await assert.rejects(openSession(link,{sessionKey:'missing'}),{code:'not_found'});
  await assert.rejects(menu(link,'skill.toggle',{name:'one',enabled:true}),{code:'forbidden'});
  await assert.rejects(menu(link,'sessions.restore',{key:'one'}),{code:'forbidden'});
  await assert.rejects(menu(link,'gateway.stop'),{code:'unsupported'});
  assert.equal(frames.length,0);
  assert.deepEqual(notices.find(n=>n.type==='agent.activity').keys,['one']);
  link.stop();
  assert.deepEqual(notices.at(-1).keys,[]);
  assert(!JSON.stringify(notices).includes('socket-'));
});
test('nanobot: shared API token renewal and generation-bound history cursor',async t=>{
  const {link,state,sockets}=await fixture(t);link.start();await link.ready();
  const h=await history(link,{sessionKey:'one',historyPage:{limit:5}});
  state.revision++;link.expires=0;
  await Promise.all([sessions(link),sessions(link),sessions(link)]);
  assert.equal(state.issued,2);assert.equal(sockets.length,1);
  const earlier=await history(link,{sessionKey:'one',historyPage:{limit:5,before:h.historyPage.next}});
  assert(earlier.historyPage.reset);
});
test('nanobot: disconnected request is not replayed; new socket has new credentials',async t=>{
  const {link,sockets,frames,state}=await fixture(t);link.start();await link.ready();
  await delay(70);
  const request=link.request({type:'new_chat',request_id:'a'},()=>false);
  await once(sockets[0],'message');sockets[0].terminate();await assert.rejects(request);
  assert.equal(link.readyFrame,null);
  for(let i=0;i<90&&link.status.state!=='connected';i++)await delay(40);
  assert.equal(link.status.state,'connected');assert.equal(state.issued,2);
  assert.equal(frames.length,1);assert.equal(link.pending.size,0);
});
test('nanobot: sharing an office agent does not grant access to personal gateway conversations',async()=>{
  const P={account:{id:3}},c={id:1,kind:'nanobot',enabled:true,config:{access:'full'}};
  const chat=Object.assign(Object.create(Chat.prototype),{agents:{get:()=>({id:7,key:'k',enabled:true,connectionId:1,nativeId:'main'}),canUse:()=>true},
    connections:{get:()=>c,level:()=> 'use'},agentOk:()=>true,registry:{implemented:()=>true},runs:new Map(),
    sessions:{get:()=>({id:4,agentId:7,key:'one'}),remove:()=>assert.fail('must keep local copy')}});
  await assert.rejects(chat.history(P,7,4),{code:'forbidden'});
  chat.connections.level=()=> 'manage';
  chat.call=async()=>({deleted:false});
  await assert.rejects(chat.deleteSession(P,7,4),{code:'reauth_required'});
  await assert.rejects(chat.deleteSession(P,7,4,null,false,true),{code:'provider_error'});
  c.config.access='chat';
  await assert.rejects(chat.deleteSession(P,7,4,null,false,true),{code:'chat_only'});
});

test('overview exposes only typed native defaults to management; fallback order uses public rows', async()=>{
  const secret='private-marker';
  const data={
    agent:{context_window_tokens:32000,max_tokens:1024,temperature:0,supports_images:false,api:{key:secret}},
    model_presets:[{name:'Fast plus',model:'fast',key:secret},{name:'Primary',model:'big',active:true}],
    model_call_order:['Primary','Fast plus'], image_fallback_configured:true, providers:[secret],
    advanced:{mcp_server_count:0,exec_enabled:false,restrict_to_workspace:true,sandbox:secret},
    runtime_config:{'agents.defaults.max_tool_iterations':50,'agents.defaults.max_concurrent_subagents':2,
      'tools.exec.path_append':secret,'gateway.host':secret},
    runtime:{workspace_path:secret,heartbeat:{enabled:true}}, web:{enable:false,proxy:secret},
  };
  const calls=[];
  const link={config:{access:'full'},read:async path=>{
    calls.push(path);return path==='/api/settings'?data:{sessions:[]};
  }};
  const response=await menu(link,'overview');
  assert.deepEqual(calls,['/api/settings','/api/sessions']);
  assert.deepEqual(response.settings,{
    order:[1,0],contextTokens:32000,outputTokens:1024,temperature:0,
    supportsImages:false,imageFallback:true,toolIterations:50,concurrentSubagents:2,
    web:false,shell:false,workspaceRestriction:true,mcpServers:0,heartbeat:true,
  });
  assert(!JSON.stringify(response).includes(secret));
  for(const access of ['chat',undefined,'unknown']){
    link.config.access=access;
    assert(!Object.hasOwn(await menu(link,'overview',{access:'full'}),'settings'));
  }
  link.config.access='full';
  data.agent={max_tokens:secret,temperature:{key:secret},context_window_tokens:-1,supports_images:'false'};
  data.advanced={mcp_server_count:2.1,exec_enabled:1,restrict_to_workspace:secret};
  delete data.runtime_config;
  for(const order of [undefined,[],['Primary',secret],['Primary','Primary'],['Fast plus','Primary'],[{}]]){
    data.model_call_order=order;
    const reply=await menu(link,'overview');
    for(const k of ['order','contextTokens','outputTokens','temperature','supportsImages','toolIterations',
      'concurrentSubagents','shell','workspaceRestriction','mcpServers']) assert.equal(reply.settings[k],null,k);
    assert(!JSON.stringify(reply).includes(secret));
  }
});
