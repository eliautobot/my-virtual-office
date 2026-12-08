// Bridge the fixed-step office and its sound mixer, independent of the renderer.
(() => {
'use strict';
const A=window.VOSound;let states=new WeakMap(),running=false;
window.officeSoundSpeaking=()=>typeof _tagVoices!=='undefined'&&_tagVoices.size>0;
function listener(){return _stackTurned()?window.VOStack.unproject(displayW/2,displayH/2):{x:W/2+camera.x,y:H/2+camera.y}}
window.officeSoundPosition=a=>{
 if(!Number.isFinite(a.x)||!Number.isFinite(a.y)||!displayW||!displayH)return null;
 const p=_entityCanvasAt(a,0),s=getBaseScale()*camera.zoom;if(!p||!s)return null;
 const r=14*TILE,dx=(p.x-displayW/2)/s,dy=(p.y-displayH/2)/s;
 let gain=Math.max(0,1-Math.hypot(dx,dy)/r)**1.5;if(!gain)return null;
 const l=listener();if(l&&collisionGrid){const n=Math.ceil(Math.hypot(a.x-l.x,a.y-l.y)/(TILE*.45));let x=l.x,y=l.y;
 for(let i=1;i<=n;i++){const nx=l.x+(a.x-l.x)*i/n,ny=l.y+(a.y-l.y)*i/n;if(_tileWallBetween(x,y,nx,ny)){gain*=.43;break}x=nx;y=ny}}
 return {gain,pan:Math.max(-1,Math.min(1,dx/r))}};
window.officeSoundEnv=()=>{if(typeof weatherData==='undefined')return null;let p=null,anchor=null;
 for(const f of officeConfig.furniture||[])if(f.type==='interactiveWindow'&&f.weather!==false&&_displayPrefs.showWeather!==false){const t=window.officeSoundPosition(f);if(t&&(!p||t.gain>p.gain)){p=t;anchor=f}}
 return {p,anchor,condition:weatherData.condition,flash:_lastLightningFlash}};
const cue=(...args)=>A.cue(...args);
function floor(a){const f=officeConfig.floor||{},x=a.x/TILE,y=a.y/TILE;let k=f.style;
 for(const z of f.zones||[])if(x>=z.x&&x<+z.x+ +z.w&&y>=z.y&&y<+z.y+ +z.h)k=z.style;
 return ['wood','tile','carpet'].includes(k)?k:'steps'}
// Classic feet touch bottom when the absolute-sine walk bob reaches zero.
 // The diorama plants alternate shoes as its quantized leg frame enters 1 or 3.
 let walkers=new WeakMap();
 function foot(a,stack,still){
  if(!a)return;const t=a.tick,x=a.x,y=a.y;
  const beat=Math.floor((t*.2+(stack?Math.PI/4:0))/Math.PI-(stack?.5:0));
  let o=walkers.get(a);if(!o){o={};walkers.set(a,o)}
  if(!still&&a.state!=='offline'&&!a.isSitting&&o.stack===stack&&t-o.t===1&&beat!==o.beat&&
     (Math.abs(a.targetX-x)>a.speed||Math.abs(a.targetY-y)>a.speed)){
    const d=Math.hypot(x-o.x,y-o.y);if(d>0&&d<=Math.max(4,a.speed*2))cue(floor(a),a);
  }
  o.t=t;o.x=x;o.y=y;o.beat=beat;o.stack=stack;
 }
// Roll only for an actual sleeping pose; limit the whole room to one breath at a time.
let sleepDue=new WeakMap(),nextRoomBreath=0;
function asleep(a,pet){
 if(pet)return a.state==='sleeping';
 return (a.state==='offline'||a._lifePose==='snooze') && !a.notify && !(a.waitingApprovalCount>0) &&
   !(Math.abs(a.targetX-a.x)>a.speed||Math.abs(a.targetY-a.y)>a.speed);
}
function sleepSound(a,pet){
 if(!a)return;
 if(!asleep(a,pet)){sleepDue.delete(a);return}
 const t=performance.now(),due=sleepDue.get(a);
 if(due===undefined){sleepDue.set(a,t+1800+Math.random()*5500);return}
 if(t<due||t<nextRoomBreath)return;
 sleepDue.set(a,t+7000+Math.random()*7000);
 const near=()=>window.officeSoundPosition(a)?.gain>.32;
 if(!near()||pet&&!A.inspect().prefs.play)return;
 nextRoomBreath=t+3500;
 cue(pet?'snore-pet-low':'snore-person-low',a,pet?'play':'physical',()=>asleep(a,pet)&&near()&&(pet?officePets.includes(a):agents.includes(a)||_lifeExtras.includes(a)));
}
function nextTyping(o){
 if(!o.keysLeft?.length){
  const bag=['keys','keys-take-1','keys-take-2','keys-take-3','keys-take-4','keys-take-5','keys-take-6'];
  for(let i=bag.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[bag[i],bag[j]]=[bag[j],bag[i]]}
  if(bag[6]===o.lastKey)[bag[0],bag[6]]=[bag[6],bag[0]];
  o.keysLeft=bag;
 }
 return o.lastKey=o.keysLeft.pop();
}
function actor(a,pet){sleepSound(a,pet);if(!a||a.state==='offline')return;let o=states.get(a);
 if(!o){states.set(a,{x:a.x,y:a.y,seat:a.isSitting,act:a.idleAction,state:a.state,dist:0,tick:a.tick,last:a.tick});return}
 const dx=a.x-o.x,dy=a.y-o.y,d=Math.hypot(dx,dy),t=a.tick,still=_rxStill();
 if(pet&&d>0&&d<15&&!still){o.dist+=d;if(o.dist>18&&t-o.last>15){o.last=t;o.dist=0;cue('pad',a,'play');o.pads=(o.pads||0)+1;if(o.pads%4===0&&['pug','corgi','cat'].includes(a.species))cue('paw',a,'play')}}
 else if(d>=15)o.dist=0;
 if(!pet&&a.isSitting!==o.seat)cue(['couch','watch_tv','lounge'].includes(a.idleAction||o.act)?'cloth':'seat-brush',a,a.isSitting?'physical':'seat-rise');
 if(!pet&&!still&&d<.1&&a.isSitting){const k=_workAnim(a),age=t-(o.workAt??-500);
 if((k==='type'||k==='burst'&&t%96<18)&&t>=(o.nextKeys??0)){cue(nextTyping(o),a);o.nextKeys=t+72+Math.floor(Math.random()*90);o.workAt=t}
 if(k==='scroll'&&t%50<6&&age>40){cue('wheel',a);o.workAt=t}
 if(k==='papers'&&t%200>=70&&t%200<76&&age>12){cue('page',a);o.workAt=t}}
 if(!pet&&!still&&a.idleAction==='read_book'&&d<.1){const turn=Math.floor(a.interactTimer/120)%2===0;if(turn&&o.turn===false)cue('page',a);o.turn=turn}else o.turn=null;
 if(pet&&a.state!==o.state){if(a.state==='eating')cue('bowl',a,'play');if(a.state==='sleeping'&&a._inBed)cue('cloth',a,'play')}
 if(pet&&!still&&a.state==='trick'){const age=t-a._trickAt;let at=18,n=null;
 if(a._trick==='hop'){at=59;n='pad'}else if(a._trick==='species'){n=({cat:'pad',bunny:'pad',fox:'pad',pug:'cloth',corgi:'cloth',lobster:'snap',duck:'flutter'})[a.species];if(n==='pad')at=54}
 if(n&&age>=at&&o.trick!==a._trickAt){cue(n,a,'play');o.trick=a._trickAt}}
 const m=a._sigMove;if(m&&!m.still&&!m.preview&&!still&&d<.1){let p=(performance.now()-m.at)/m.ms,beat=-1,n;
 if(p>=0&&p<1){if(m.id==='clap'&&(p*4)%1>=.75){beat=Math.floor(p*4);n='clap'}
 if(m.id==='spin'&&a.isSitting){beat=0;n='seat-brush'}if(m.id==='jump'&&p>.92){beat=0;n=a.isSitting?'seat-brush':floor(a)}
 if(m.id==='dance'&&!a.isSitting){beat=Math.floor(p*4);n=floor(a)}}
 if(n&&(o.move!==m||o.beat!==beat)){cue(n,a,'play');o.move=m;o.beat=beat}}
 Object.assign(o,{x:a.x,y:a.y,seat:a.isSitting,act:a.idleAction,state:a.state,tick:t})}
const machineStart={coffeeMaker:'coffee-drip',waterCooler:'cooler-pour',vendingMachine:'snack-spiral',microwave:'motor',toaster:'toast-lever',fridge:'fridge'};
const objectCue={...machineStart,filingCabinet:'drawer',whiteboard:'marker',noticeBoard:'page',tv:'static',bookshelf:'book',plant:'leaf',tallPlant:'leaf',clock:'clock',floorLamp:'switch',trashCan:'paperball',dartBoard:'dart',pingPongTable:'paddle'};
const cycles=new WeakMap();
function owner(target){return (officeConfig.furniture||[]).find(f=>f.id!=null&&f.id===target.furnitureId)||target}
const api={
 step(){if(!A.active()||editMode){if(running){states=new WeakMap();walkers=new WeakMap();sleepDue=new WeakMap();nextRoomBreath=0;running=false}return}running=true;
 const stack=_stackOn(),still=_rxStill();for(const a of agents)foot(a,stack,still);for(const a of _lifeExtras)foot(a,stack,still);for(const a of (typeof _radioHosts!=='undefined'?_radioHosts:[]))foot(a,stack,still);
 if(_weatherTick%4)return;for(const a of agents)actor(a,false);for(const a of _lifeExtras)actor(a,false);for(const a of (typeof _radioHosts!=='undefined'?_radioHosts:[]))actor(a,false);for(const a of officePets)actor(a,true)},
 begin(a,e){const f=owner(e.target),type=e.target.furnitureType||f.type,n=machineStart[type];if(!n)return;
 const c={a,f,type,x:f.x,y:f.y};cycles.set(f,c);e.soundCycle=c;
 cue(n,f,'physical',()=>cycles.get(f)===c&&f.x===c.x&&f.y===c.y&&(!e.target.furnitureId||officeConfig.furniture.includes(f)))},
 end(a,q,why){const c=q?.entries.find(e=>e.agentId===a.id)?.soundCycle;if(!c)return;cycles.delete(c.f);
 if(why==='complete'&&c.f.x===c.x&&c.f.y===c.y&&(!c.f.id||officeConfig.furniture.includes(c.f))){const n={microwave:'ding',toaster:'toast-lift',fridge:'fridge'}[c.type];if(n)cue(n,c.f)}},
 reaction(f,r){if(cycles.has(f)||(!r.ms&&(!_rxSpec(f)?.states||_rxSpec(f).states<2)))return;const n=f.type==='toaster'?(r.state?'toast-lever':'toast-lift'):objectCue[f.type];
 if(f.type==='microwave'&&r.ms&&A.active()){
 const x=f.x,y=f.y,at=r.at;setTimeout(()=>{if(A.active()&&performance.now()-at<r.ms+300&&_rxTable.get(_rxKey(f))===r&&r.at===at&&!cycles.has(f)&&officeConfig.furniture.includes(f)&&f.x===x&&f.y===y)cue('ding',f)},r.ms)}
 if(n)cue(n,f,['dartBoard','pingPongTable'].includes(f.type)?'play':'physical')},
 cue};
window.VOOfficeFoley=api;
})();
