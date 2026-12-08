// Office score: one transport per audible tab, driven by the office wall clock.
// Soundtrack v2 (2026-12-07): piano with soft 16-bit/8-bit retro sounds, three seamless loops per clock phase
// (office-score/provenance.json). A track plays `plays` times round before the next; `focus: false` = no quiet
// arrangement of its own (the Sound settings' levels make it quieter).
(() => {
'use strict';
const catalog=[
  {
    "title": "Pixel Sunrise",
    "id": "pixel-sunrise",
    "phase": "dawn",
    "bpm": 58,
    "bars": 17,
    "seconds": 70.33,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Kettle Steam",
    "id": "kettle-steam",
    "phase": "dawn",
    "bpm": 62,
    "bars": 20,
    "seconds": 77.45,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Save Point",
    "id": "save-point",
    "phase": "dawn",
    "bpm": 64,
    "bars": 16,
    "seconds": 59.99,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Coffee Quest",
    "id": "coffee-quest",
    "phase": "morning",
    "bpm": 74,
    "bars": 24,
    "seconds": 77.82,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Inbox Meadow",
    "id": "inbox-meadow",
    "phase": "morning",
    "bpm": 68,
    "bars": 24,
    "seconds": 84.71,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Little Victories",
    "id": "little-victories",
    "phase": "morning",
    "bpm": 78,
    "bars": 24,
    "seconds": 73.84,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Lunch at the Inn",
    "id": "lunch-at-the-inn",
    "phase": "midday",
    "bpm": 72,
    "bars": 24,
    "seconds": 79.99,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Sunlit Sprites",
    "id": "sunlit-sprites",
    "phase": "midday",
    "bpm": 76,
    "bars": 24,
    "seconds": 75.79,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Courtyard Fountain",
    "id": "courtyard-fountain",
    "phase": "midday",
    "bpm": 66,
    "bars": 24,
    "seconds": 87.26,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Deep Work Dungeon",
    "id": "deep-work-dungeon",
    "phase": "afternoon",
    "bpm": 64,
    "bars": 22,
    "seconds": 82.25,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Paper Planes",
    "id": "paper-planes",
    "phase": "afternoon",
    "bpm": 72,
    "bars": 18,
    "seconds": 60.0,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Slow Afternoon",
    "id": "slow-afternoon",
    "phase": "afternoon",
    "bpm": 62,
    "bars": 18,
    "seconds": 70.17,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Lantern Hour",
    "id": "lantern-hour",
    "phase": "evening",
    "bpm": 70,
    "bars": 24,
    "seconds": 82.29,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Harbor Lights",
    "id": "harbor-lights",
    "phase": "evening",
    "bpm": 66,
    "bars": 16,
    "seconds": 58.18,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Hearth and Pixels",
    "id": "hearth-and-pixels",
    "phase": "evening",
    "bpm": 60,
    "bars": 20,
    "seconds": 79.99,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Quiet Keys",
    "id": "quiet-keys",
    "phase": "night",
    "bpm": 60,
    "bars": 20,
    "seconds": 79.99,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Starfield Lullaby",
    "id": "starfield-lullaby",
    "phase": "night",
    "bpm": 54,
    "bars": 18,
    "seconds": 77.98,
    "plays": 2,
    "focus": false
  },
  {
    "title": "Moonlit Terminal",
    "id": "moonlit-terminal",
    "phase": "night",
    "bpm": 58,
    "bars": 17,
    "seconds": 70.33,
    "plays": 2,
    "focus": false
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
 const t=bags[pool].splice(i,1)[0];return {t,alt:t.focus===false?false:lastMix[t.id]===undefined?false:!lastMix[t.id],p};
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
    // a clock-phase change waits for the end of a phrase: 16 beats, or 8 for slow pieces (never more than ~12 s)
    const elapsed=when-old.start,beats=16*60/old.t.bpm>12?8:16,phrase=beats*60/old.t.bpm;
    if(old.p!==p&&!wasSkip)when=old.start+Math.ceil(elapsed/phrase)*phrase;
    else if(!wasSkip)when=Math.max(when,old.start+old.len*(old.t.plays||1)-2);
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
 if(!cur||skip||cur.p!==p||ctx.currentTime-cur.start>cur.len*(cur.t.plays||1)-8)load(p,h);
}
function info(){const active=tail&&cur&&ctx.currentTime<cur.audibleAt?tail:cur;return {phase:phase(hour()),playing:active?.t.title||null,version:active?.alt?'focus':'full',pending:!!pending,turns}}
function paint(){const el=document.getElementById('officeScoreNow');if(!el)return;const s=info();const txt=s.playing?s.phase+' · '+s.playing+(s.version==='focus'?' · quiet arrangement':''):s.phase+' · paused';if(el.textContent!==txt)el.textContent=txt}
document.addEventListener('click',e=>{if(e.target.closest?.('[data-score-next]')&&enabled&&!pending){skip=true;retry=0}});
window.VOScore={tick,inspect:info,phase,catalog};
})();
