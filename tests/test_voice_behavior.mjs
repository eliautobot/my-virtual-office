import assert from 'node:assert/strict';
import test from 'node:test';
import { TurnSpeech, turnSpeech } from '../app/provider-layer/client/js/ui/voice-core.js';
import { capSpeech, validLimit } from '../app/provider-layer/client/js/ui/office-voice-policy.js';
const u=text=>({role:'user',text}),a=text=>({role:'assistant',text}),run={id:'run',text:''};
test('history restricted to current turn and visible assistant rows',()=>assert.equal(turnSpeech([u('old'),a('private old answer'),u('new'),a('Checking.'),{...a('hidden note'),meta:{note:{}}},{...a('other run'),runId:'different'},a('Found it.')],run,'Found it.'),'Checking.\n\nFound it.'));
for(const [name,events,final,expected] of [
 ['stream and final duplicate',['Check now. More','Check now. More soon. '],'Check now. More soon.','Check now. More soon.'],
 ['split history',['Checking now. '],'Checking now.\n\nFinal answer.','Checking now. Final answer.'],
 ['final-only',[],'Everything here.','Everything here.'],
 ['provider replaces progress with new snapshot',['Working here. ','All done. '],'Working here.\n\nAll done.','Working here. All done.'],
 ['partial sentence',['Not enough'],'Not enough words until now.','Not enough words until now.'],
 ['intentional repetition',['Again now. '],'Again now. Again now.','Again now. Again now.'],
 ['late progress, already voiced final',['Final answer. '],'Earlier progress.\n\nFinal answer.','Final answer. Earlier progress.']
])test(name,()=>{const t=new TurnSpeech();assert.equal([...events.flatMap(x=>t.feed(x)),...t.feed(final,true)].join(' '),expected);});
test('cap counts Unicode code points, zero is unlimited',()=>{assert.equal(capSpeech('a😀bc',2),'a😀');assert.equal(capSpeech('x'.repeat(10001),0).length,10001);for(const x of [-1,.2,NaN,Infinity])assert.ok(!validLimit(x));assert.ok(validLimit(9999999));});
import {floorVoice} from '../app/provider-layer/office-floor-voice.mjs';
test('outside completions only: subscribed authorized manager, no internal fields or old runs',()=>{
 const frames=[],client=(manage,on,allow=true)=>({P:{account:{id:2},manage,allow},readyState:1,floorVoice:on,send:s=>frames.push(JSON.parse(s))});
 const handler=floorVoice({clients:[client(true,true),client(true,false),client(false,true),client(true,true,false)],chat:{floor:new Map([['3|s',{a:{id:5}}]]),patches:()=>true},connections:{get:()=>({id:3,enabled:true}),level:p=>p.manage?'manage':'use'},agents:{get:()=>({id:5,enabled:true,connectionId:3}),canUse:p=>p.allow},perms:{allowed:()=>true}});
 const e={connectionId:3,sessionKey:'s',runId:'r',text:'Visible answer.',thinking:'secret'};
 handler({...e,type:'run.end',status:'ok'});handler({...e,type:'run.start',outside:true});handler({...e,type:'run.delta'});handler({...e,type:'run.end',status:'ok'});handler({...e,type:'run.end',status:'ok'});
 assert.deepEqual(frames,[{t:'voice.floor',run:'r',agent:5,event:{type:'run.end',status:'ok',text:'Visible answer.'}}]);
});
