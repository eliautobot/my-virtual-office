import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Chat} from '../app/provider-layer/server/chat/chat.js';import {LinkChat} from '../app/provider-layer/server/providers/openclaw/chat.js';import {modelsOf} from '../app/provider-layer/server/providers/openclaw/translate.js';
function fixture(key='s'){
 const a={id:4,nativeId:'agent',connectionId:7}, s={id:3,key,model:null,effort:'high'},patches=[],writes=[],failure={on:false};
 const adapter={prefs:new Map(),link:{async request(name,p){assert.equal(name,'sessions.patch');if(failure.on)throw Error('offline');patches.push(p)}}};
 const chat={need:()=>({a,s}),connections:{get:()=>({kind:'openclaw'})},patches:()=>true,linkOf:()=>7,call:(_l,k,p)=>LinkChat.prototype[k].call(adapter,p),sessions:{setPrefs:(_a,_s,p)=>{writes.push(p);return Object.assign(s,p)}}};
 return {set:p=>Chat.prototype.setPrefs.call(chat,{account:{id:2}},4,3,p),patches,s,writes,failure};
}
test('switch to alternate then inherit: native override cleared explicitly without changing effort',async()=>{const f=fixture();await f.set({model:'vendor/other'});await f.set({model:null});assert.deepEqual(f.patches.map(p=>p.model),['vendor/other',null]);assert.equal('thinkingLevel' in f.patches[1],false);assert.equal(f.s.model,null);assert.equal(f.s.effort,'high');});
test('failure is not saved as a successful reset',async()=>{const f=fixture();await f.set({model:'vendor/other'});f.failure.on=true;await assert.rejects(f.set({model:null}));assert.equal(f.s.model,'vendor/other');});
test('no native calls for lazy chats or unrelated settings',async()=>{const f=fixture('@new');await f.set({model:null});const g=fixture();await g.set({pinned:true});assert.equal(f.patches.length+g.patches.length,0);});
test('unavailable tagged default remains selectable, even after catalog cap',()=>{let d={id:'base',provider:'p',available:false,unavailableReason:'no_auth',tags:['default']};const l=modelsOf({models:[...Array.from({length:301},(_,i)=>({id:'m'+i})),{id:'other',available:false},d]});assert.equal(l.default,'p/base');assert.equal(l.models.length,300);assert.equal(l.models.find(x=>x.id===l.default).unavailable,'no_auth');assert.ok(!l.models.some(x=>x.id==='other'));});
