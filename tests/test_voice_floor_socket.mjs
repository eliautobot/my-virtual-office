import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHost} from '../app/provider-layer/vo-host.mjs';
import {signPrincipal,PRINCIPAL_HEADER} from '../app/provider-layer/vo-router.mjs';
const require=createRequire(new URL('../app/provider-layer/package.json',import.meta.url));
const WS=require('ws');
test('isolated office host: floor subscription is explicit, reversible and separate from chat', {timeout:15000},async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vo-floor-test-')),secret='isolated-voice-test-not-a-service-credential';
 const h=await createHost({data:path.join(root,'layer'),secret,adapters:[],test:true});
 let ws;
 try{
  h.server.listen(0,'127.0.0.1');await once(h.server,'listening');
  ws=new WS('ws://127.0.0.1:'+h.server.address().port+'/api/pl/ws',{headers:{[PRINCIPAL_HEADER]:signPrincipal(secret,{via:'session',role:'owner',authAt:Date.now(),csrf:'test-only'})}});
  assert.equal(JSON.parse((await once(ws,'message'))[0]).t,'hello');
  for(const on of [true,false]){const next=once(ws,'message');ws.send(JSON.stringify({t:'voice.floor',on}));assert.deepEqual(JSON.parse((await next)[0]),{t:'voice.floor.state',subscribed:on});}
 }finally{ws?.terminate();await h.close();await fs.rm(root,{recursive:true,force:true});}
});
