// Office score: one transport per audible tab, driven by the office wall clock.
// catalog entries are generated from the checked-in arrangement book.
(() => {
'use strict';
const catalog=[
  {
    "title": "First Window",
    "id": "first-window",
    "phase": "dawn",
    "bpm": 84,
    "bars": 48,
    "seconds": 137.1428
  },
  {
    "title": "Quiet Platform",
    "id": "quiet-platform",
    "phase": "dawn",
    "bpm": 80,
    "bars": 48,
    "seconds": 144.0
  },
  {
    "title": "Before the Kettle",
    "id": "before-the-kettle",
    "phase": "dawn",
    "bpm": 88,
    "bars": 48,
    "seconds": 130.9091
  },
  {
    "title": "Maple Row",
    "id": "maple-row",
    "phase": "morning",
    "bpm": 104,
    "bars": 64,
    "seconds": 147.6923
  },
  {
    "title": "Side Door Shortcut",
    "id": "side-door-shortcut",
    "phase": "morning",
    "bpm": 102,
    "bars": 56,
    "seconds": 131.7647
  },
  {
    "title": "Postbox Parade",
    "id": "postbox-parade",
    "phase": "morning",
    "bpm": 98,
    "bars": 56,
    "seconds": 137.1428
  },
  {
    "title": "Lunch Bell Lane",
    "id": "lunch-bell-lane",
    "phase": "midday",
    "bpm": 110,
    "bars": 64,
    "seconds": 139.6364
  },
  {
    "title": "Corner Sandwich",
    "id": "corner-sandwich",
    "phase": "midday",
    "bpm": 108,
    "bars": 64,
    "seconds": 142.2222
  },
  {
    "title": "Paper Kite Plaza",
    "id": "paper-kite-plaza",
    "phase": "midday",
    "bpm": 106,
    "bars": 64,
    "seconds": 144.9057
  },
  {
    "title": "Margin Notes",
    "id": "margin-notes",
    "phase": "afternoon",
    "bpm": 96,
    "bars": 56,
    "seconds": 140.0
  },
  {
    "title": "Mint Pencil",
    "id": "mint-pencil",
    "phase": "afternoon",
    "bpm": 98,
    "bars": 56,
    "seconds": 137.1428
  },
  {
    "title": "Open Workbook",
    "id": "open-workbook",
    "phase": "afternoon",
    "bpm": 94,
    "bars": 56,
    "seconds": 142.9787
  },
  {
    "title": "Amber Desklight",
    "id": "amber-desklight",
    "phase": "evening",
    "bpm": 90,
    "bars": 56,
    "seconds": 149.3333
  },
  {
    "title": "Last Tram Home",
    "id": "last-tram-home",
    "phase": "evening",
    "bpm": 92,
    "bars": 56,
    "seconds": 146.087
  },
  {
    "title": "Windows Turning Gold",
    "id": "windows-turning-gold",
    "phase": "evening",
    "bpm": 86,
    "bars": 48,
    "seconds": 133.9535
  },
  {
    "title": "After the Bell",
    "id": "after-the-bell",
    "phase": "night",
    "bpm": 84,
    "bars": 48,
    "seconds": 137.1428
  },
  {
    "title": "Blue Monitor",
    "id": "blue-monitor",
    "phase": "night",
    "bpm": 78,
    "bars": 48,
    "seconds": 147.6923
  },
  {
    "title": "Night Reception",
    "id": "night-reception",
    "phase": "night",
    "bpm": 76,
    "bars": 48,
    "seconds": 151.5789
  }
];
const phases=['dawn','morning','midday','afternoon','evening','night'], starts=[5,7,11,14,18,22];
function phase(h){for(let i=5;i>=0;i--)if(h>=starts[i])return phases[i];return 'night'}
const hour=()=>{const d=new Date();return d.getHours()+d.getMinutes()/60};
let cur=null,tail=null,pending=null,hold=null,retry=0,skip=false,turns=0,cache=null,enabled=false;
let history=[],bags={},lastMix={},ctx,out;
const shuffle=a=>{for(let i=a.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
function choose(p,h,allowNeighbor){
 let pool=p;
 if(allowNeighbor&&turns%4===3){
  for(let i=0;i<6;i++){const diff=h-starts[i];if(Math.abs(diff)<.5){pool=diff>=0?phases[(i+5)%6]:phases[i];break}}
 }
 if(!bags[pool]?.length)bags[pool]=shuffle(catalog.filter(t=>t.phase===pool));
 let i=bags[pool].findIndex(t=>!history.slice(-2).includes(t.id));if(i<0)i=bags[pool].findIndex(t=>t.id!==history.at(-1));if(i<0)i=0;
 const t=bags[pool].splice(i,1)[0];return {t,alt:lastMix[t.id]===undefined?false:!lastMix[t.id],p};
}
function stop(v){if(v){v.s.onended=null;try{v.s.stop()}catch{}v.s.disconnect();v.g.disconnect()}}
function cancel(){if(pending){pending.abort.abort();pending=null}}
function pause(){
 const v=tail&&cur&&ctx.currentTime<cur.audibleAt?tail:cur;
 if(v){hold={t:v.t,alt:v.alt,p:v.p,offset:Math.max(0,ctx.currentTime-v.start)%v.len};cache={key:v.key,buf:v.s.buffer}}
 cancel();stop(cur);stop(tail);cur=tail=null;skip=false;enabled=false;
}
function fade(v,to,start,end){const g=v.g.gain;g.cancelScheduledValues(start);g.setValueAtTime(to?0:1,start);g.linearRampToValueAtTime(to,end)}
function load(p,h){
 const resume=hold?.p===p&&!skip?hold:null;hold=null;
 const pick=resume||choose(p,h,!!cur&&cur.p===p&&!skip),key=pick.t.id+(pick.alt?'-focus':'');
 const req=pending={p,abort:new AbortController()};const wasSkip=skip;skip=false;
 (async()=>{
  try{
   let buf=cache?.key===key?cache.buf:null;cache=null;
   if(!buf){const r=await fetch('/office-score/'+key+'.mp3',{signal:req.abort.signal});if(!r.ok)throw Error(r.status);buf=await ctx.decodeAudioData(await r.arrayBuffer())}
   if(req!==pending||!enabled||phase(hour())!==p)return;
   const now=ctx.currentTime,old=cur;let when=now+.035,fadeSec=1.6,gap=0;
   if(old){
    const elapsed=when-old.start,phrase=16*60/old.t.bpm;
    if(old.p!==p&&!wasSkip)when=old.start+Math.ceil(elapsed/phrase)*phrase;
    else if(!wasSkip)when=Math.max(when,old.start+old.len-2);
    if(!wasSkip&&old.p===p&&turns%5===0){gap=3;when+=2}
    fadeSec=Math.min(2,4*60/old.t.bpm);stop(tail);tail=old;
    fade(old,0,when,when+fadeSec);old.s.stop(when+fadeSec+.015);
   }
   const s=ctx.createBufferSource(),g=ctx.createGain();s.buffer=buf;s.loop=true;s.connect(g);g.connect(out);
   const start=when+(gap?fadeSec+gap:0),offset=resume?Math.max(0,pick.offset)%buf.duration:0;
   g.gain.value=0;fade({g},1,start,start+fadeSec);s.start(start,offset);
   cur={...pick,key,s,g,len:buf.duration,start:start-offset,audibleAt:start};
   if(old)old.s.onended=()=>{old.s.disconnect();old.g.disconnect();if(tail===old)tail=null};
   if(!resume){lastMix[pick.t.id]=pick.alt;history.push(pick.t.id);history=history.slice(-6);turns++}
   paint();
  }catch(e){if(req===pending&&!req.abort.signal.aborted)retry=performance.now()+10000}
  finally{if(pending===req)pending=null}
 })();
}
function tick(ac,bus,on){
 ctx=ac;out=bus;
 if(!on||ctx.state!=='running'){if(enabled||pending||cur)pause();paint();return}
 enabled=true;paint();const h=hour(),p=phase(h);
 if(pending&&pending.p!==p)cancel();
 if(pending||performance.now()<retry)return;
 if(cur&&ctx.currentTime<cur.audibleAt+1&&!skip)return;
 if(!cur||skip||cur.p!==p||ctx.currentTime-cur.start>cur.len-8)load(p,h);
}
function info(){const active=tail&&cur&&ctx.currentTime<cur.audibleAt?tail:cur;return {phase:phase(hour()),playing:active?.t.title||null,version:active?.alt?'focus':'full',pending:!!pending,turns}}
function paint(){const el=document.getElementById('officeScoreNow');if(!el)return;const s=info();const txt=s.playing?s.phase+' · '+s.playing+(s.version==='focus'?' · quiet arrangement':''):s.phase+' · paused';if(el.textContent!==txt)el.textContent=txt}
document.addEventListener('click',e=>{if(e.target.closest?.('[data-score-next]')&&enabled&&!pending){skip=true;retry=0}});
window.VOScore={tick,inspect:info,phase,catalog};
})();
