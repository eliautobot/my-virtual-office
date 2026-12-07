const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright'), fs=require('node:fs'),path=require('node:path'), assert=require('node:assert/strict');
(async()=>{const base=process.env.OFFICE_TEST_URL||'http://127.0.0.1:8090',b=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--autoplay-policy=no-user-gesture-required']});try{
for(const source of ['server','browser']){
const p=await b.newPage(), errors=[];p.on('pageerror',e=>errors.push(e.message));
if(process.env.STAGE)await p.route('**/pl/**',async r=>{const f=path.join(process.env.STAGE,'client',new URL(r.request().url()).pathname.slice(4));if(fs.existsSync(f))return r.fulfill({path:f,contentType:f.endsWith('.css')?'text/css':'text/javascript'});return r.continue()});
await p.route('**/test-fixture',r=>r.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/pl/css/chat.css"><link rel="stylesheet" href="/pl/css/pl-office.css"><div class="chat-layer"></div>'}));
await p.route('**/api/**',async r=>{if(r.request().url().includes('voice/options'))return r.fulfill({json:{listen:{source},speak:{source:'browser'},prefs:{listen:{}}}});throw Error('unexpected API: '+r.request().url())});
await p.goto(base+'/test-fixture');console.log(await p.evaluate(async source=>{
const {attach}=await import('/pl/js/ui/chat-voice.js'),{auth}=await import('/pl/js/core/auth.js'),{savePolicy,policy}=await import('/pl/js/ui/office-voice-policy.js');
auth.set({account:{id:1}});savePolicy('patience','relaxed');if(policy().patience!=='relaxed')throw Error('preference');savePolicy('patience','normal');
const wait=ms=>new Promise(r=>setTimeout(r,ms)),until=async(f,m)=>{const start=Date.now();while(!f()){if(Date.now()-start>5000)throw Error(m);await wait(20)}}, messages=[], owners=new Set();window.VOSound={mic:(who,on)=>on?owners.add(who):owners.delete(who),master:()=>1};
const el=document.querySelector('.chat-layer');el.innerHTML='<div class="chatwin"><div class="cw-box"><button class="cw-mic"></button><button class="cw-vm"></button><button class="cw-vm-state"></button></div></div>';
const pill=el.querySelector('.cw-vm-state');let rec,ac,g,track,phase=1,heardWav=false;
window.SpeechRecognition=class {constructor(){rec=this} start(){} stop(){this.onend?.()} abort(){this.onend?.()} say(text){const a=[{transcript:text}];a.isFinal=true;this.onresult({resultIndex:0,results:[a]})}};
if(source==='server'){
ac=new AudioContext();const dest=ac.createMediaStreamDestination(),osc=ac.createOscillator();g=ac.createGain();g.gain.value=0;osc.connect(g).connect(dest);osc.start();await ac.resume();
navigator.mediaDevices.getUserMedia=async()=>{const s=dest.stream.clone();track=s.getTracks()[0];return s};
const raw=fetch;window.fetch=async(u,o)=>{if(!String(u).startsWith('/api/voice/transcribe'))return raw(u,o);if(o.body.type==='audio/wav')heardWav=true;
return Response.json({text:phase===1?'I wanted to ask because':'I wanted to ask because the meeting is tomorrow.'})};
}
const v=attach({el,agentId:1,run:()=>null,labelGlow(){},toast:t=>console.log(t),say:async t=>{messages.push(t);return 'fixture-run'}});v.openVoiceMode();
await until(()=>pill.dataset.state==='listening','not listening');
await wait(300);if(source==='server'){g.gain.value=.25;await wait(750);g.gain.value=0}else rec.say('I wanted to ask because');
await until(()=>pill.classList.contains('waiting'),'no visual wait');
if(!getComputedStyle(pill).backgroundImage.includes('gradient'))throw Error('pause gradient hidden under office theme');
if(source==='browser'){const old=rec;rec.stop();await until(()=>rec!==old,'recognizer did not restart');}
await wait(1300);if(messages.length)throw Error('premature send');phase=2;
if(source==='server'){g.gain.value=.24;await wait(350);if(pill.classList.contains('waiting'))throw Error('server countdown not reset');await wait(420);g.gain.value=0}else{rec.say('the meeting is tomorrow.');if(pill.classList.contains('waiting'))throw Error('browser countdown not reset')}
await until(()=>messages.length,'no send');await wait(200);
if(messages.length!==1||messages[0]!=='I wanted to ask because the meeting is tomorrow.')throw Error('wrong message: '+messages);
if(owners.size||pill.classList.contains('waiting')||track&&track.readyState!=='ended')throw Error('microphone/countdown left active');
v.close();
v.openVoiceMode();await until(()=>pill.dataset.state==='listening','second listen');await wait(250);if(source==='server'){g.gain.value=.25;await wait(600);g.gain.value=0}else rec.say('cancel this turn');
await until(()=>pill.classList.contains('waiting'),'no second countdown');el.querySelector('.cw-mic').click();await wait(1900);
if(messages.length!==1||owners.size||pill.dataset.state!=='muted'||pill.classList.contains('waiting'))throw Error('muted turn leaked');
v.close();if(source==='server'){
 let run={id:'old',text:''},stops=0;g.gain.value=0;
 const iv=attach({el,agentId:1,run:()=>run,stop(){run=null;stops++},say:async()=> 'new',labelGlow(){},toast(){}});
 iv.openVoiceMode();await until(()=>pill.dataset.state==='thinking','initial thinking');
 if(owners.size)throw Error('talk-over opened without opting in');
 savePolicy('barge',true);iv.applyPolicy();
 await until(()=>owners.size>0,'opted-in listener did not open');
 await wait(350);g.gain.value=.3;await until(()=>stops===1&&pill.dataset.state==='heard','barge did not interrupt');
 g.gain.value=0;await until(()=>pill.classList.contains('waiting'),'interruption has no pause buffer');
 iv.close();if(owners.size)throw Error('talk-over mic leaked');await ac.close();}
 if(source==='server'&&!heardWav)throw Error('worklet WAV not delivered');return source+': visible pause, resume, one complete message, cancel on mute, microphone released';
},source));assert.deepEqual(errors,[]);await p.close()}
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})
