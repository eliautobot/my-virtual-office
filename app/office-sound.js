// Natural office Foley. Production assets only: no provider requests, keys or speech synthesis.
// World events are ephemeral: an inaudible event is discarded, never queued for later.
(() => {
'use strict';
const storage='vo.office.sound.v1', defaults={master:100,officeVoices:100,chatVoice:100,hostcaster:100,hostcasterLast:100,effects:56,ambience:28,music:32,mute:false,play:true,alerts:false,editor:false};
function read(){let raw={};try{raw=JSON.parse(localStorage.getItem(storage))||{}}catch{}const p={...defaults};for(const k in p){if(typeof raw[k]===typeof p[k])p[k]=typeof p[k]==='number'?Math.min(100,Math.max(0,raw[k])):raw[k]}return p}
let prefs=read(),ctx,root,fx,air,score,owned=false,pending=false,release,activated=false,epoch=0,lastMic=false;
const bank=new Map(),live=new Set(),beds=new Map(),busy=new Map(),mics=new Set(),musicHolds=new Set();
const master=()=>prefs.mute?0:prefs.master/100;
const blocked=()=>document.hidden||!owned||!master()||mics.size>0||window.VOLifePaper?.replaying?.();
function set(node,g){if(node&&node.gain.value!==g)node.gain.setTargetAtTime(g,ctx.currentTime,.024)}
function mix(){set(root,blocked()?0:master());const duck=window.officeSoundSpeaking?.()?0.27:1;
 set(fx,prefs.effects/100*duck);set(air,prefs.ambience/100*duck);set(score,prefs.music/100*duck)}
function stop(s){try{s?.stop()}catch{}}
function clear(){epoch++;for(const v of live)stop(v.s);for(const b of beds.values())stop(b.s);beds.clear();busy.clear()}
function unlock(){activated=true;if(!ctx){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;ctx=new C();root=ctx.createGain();fx=ctx.createGain();air=ctx.createGain();fx.connect(root);air.connect(root);score=ctx.createGain();score.connect(root);root.connect(ctx.destination);mix();for(const n of feet)get(n).catch(()=>{})}catch{return}}
 if(ctx.state==='suspended')ctx.resume().catch(()=>{});claim()}
function claim(){if(!activated||document.hidden||pending||owned||!ctx)return;
 if(!navigator.locks){owned=document.hasFocus();return}
 pending=true;navigator.locks.request('vo-office-sound-v1',{ifAvailable:true},async lock=>{if(!lock||document.hidden)return;owned=true;mix();try{await new Promise(r=>release=r)}finally{owned=false;release=null;clear();mix()}}).catch(()=>{}).finally(()=>pending=false)}
function relinquish(){if(ctx)window.VOScore?.tick(ctx,score,false);clear();owned=false;release?.();mix()}
document.addEventListener('visibilitychange',()=>document.hidden?relinquish():claim());
window.addEventListener('pagehide',relinquish);window.addEventListener('focus',claim);
for(const ev of ['pointerup','keydown'])document.addEventListener(ev,unlock,{capture:true,passive:true});
function get(name){if(!bank.has(name)){const p=fetch('/office-sounds/'+name+'.mp3?v='+(name.startsWith('laugh-')?'toon2':'natural1')).then(r=>{if(!r.ok)throw Error(r.status);return r.arrayBuffer()}).then(b=>ctx.decodeAudioData(b));bank.set(name,p);p.catch(()=>{setTimeout(()=>{if(bank.get(name)===p)bank.delete(name)},10000)})}return bank.get(name)}
const middle={gain:1,pan:0};
function pos(a){return a?window.officeSoundPosition?.(a):middle}
const feet=new Set(['tile','wood','steps','carpet']);
const soft=new Set(['tile','wood','steps','carpet','keys','wheel','paw','pad','cloth']);
async function cue(name,a,kind='physical',valid){
 // The social laugh bank is paused until its replacement passes the listening audition.
 if(/^laugh-[fm][123]$/.test(name))return false;
 const level=()=>kind==='air'?prefs.ambience:prefs.effects;
 if(!ctx||!name||blocked()||!level()||kind==='play'&&!prefs.play||kind==='alert'&&!prefs.alerts||kind==='editor'&&!prefs.editor)return false;
 const where=pos(a);if(!where||where.gain<.025)return false;
 const family=name.startsWith('keys-take-')?'keys':name,low=soft.has(family), now=performance.now(), quiet=name==='applause'?6500:name==='alarm'?1800:low?125:65;
 if(now-(busy.get(family)??-10000)<quiet||live.size>=8||low&&live.size>=3)return false;
 busy.set(family,now);
 const token=epoch, v={name,s:null,valid,kind};live.add(v);
 let g,pan;
 try{const b=await get(name),p=pos(a);
 if(token!==epoch||blocked()||!level()||!p||performance.now()-now>(feet.has(name)?45:750)||valid&&!valid())return false;
 const s=v.s=ctx.createBufferSource();g=ctx.createGain();pan=ctx.createStereoPanner?.();
 s.buffer=b;s.playbackRate.value=(/^(laugh-[fm]-approved|woohoo-[fm])$/.test(name))?1:.96+Math.random()*.08;g.gain.value=p.gain*(kind==='seat-rise'?.12:1)*(name.startsWith('snore-')?.15:feet.has(name)?.105:name==='pad'?.17:name==='paw'?.082:low?.33:.60);
 if(pan){pan.pan.value=p.pan;s.connect(pan);pan.connect(g)}else s.connect(g);
 if(feet.has(name)){const end=ctx.currentTime+Math.min(.16,b.duration/s.playbackRate.value);g.gain.setValueAtTime(g.gain.value,Math.max(ctx.currentTime,end-.04));g.gain.linearRampToValueAtTime(0,end)}
 g.connect(kind==='air'?air:fx);mix();
 await new Promise(resolve=>{s.onended=resolve;s.start();if(feet.has(name))s.stop(ctx.currentTime+.16)});return true;
 }catch{return false}finally{live.delete(v);v.s?.disconnect();pan?.disconnect();g?.disconnect()}}
function bed(name,p,vol){let b=beds.get(name);
 if(!vol||!p){if(b){stop(b.s);beds.delete(name)}return}
 if(b){set(b.g,vol*p.gain);if(b.pan)b.pan.pan.value=p.pan;return}
 b={};beds.set(name,b);
 get(name).then(buf=>{if(beds.get(name)!==b||blocked())return;const s=b.s=ctx.createBufferSource();b.g=ctx.createGain();b.pan=ctx.createStereoPanner?.();s.buffer=buf;s.loop=true;
 if(b.pan){b.pan.pan.value=p.pan;s.connect(b.pan);b.pan.connect(b.g)}else s.connect(b.g);
 b.g.gain.value=vol*p.gain;b.g.connect(air);s.onended=()=>{s.disconnect();b.pan?.disconnect();b.g.disconnect()};s.start()}).catch(()=>{if(beds.get(name)===b)beds.delete(name)})}
let flash=-1,thunderAt=-1e5;
function tick(){if(!ctx)return;for(const v of live)if(v.valid&&!v.valid())stop(v.s);if(!navigator.locks&&!document.hasFocus())owned=false;claim();mix();window.VOScore?.tick(ctx,score,!blocked()&&prefs.music>0&&!musicHolds.size);
 if(blocked()||!prefs.ambience){for(const k of beds.keys())bed(k,null,0);return}
 const env=window.officeSoundEnv?.();if(!env)return;
 bed('room',middle,.20);const wet=({drizzle:.14,light_rain:.22,rain:.38,heavy_rain:.54,thunderstorm:.56,sleet:.17})[env.condition]||0;
 bed('rain',env.p,wet);bed('wind',env.p,/storm/.test(env.condition)?.19:0);
 if(env.condition==='thunderstorm'&&env.p&&flash>=0&&env.flash!==flash&&performance.now()-thunderAt>22000){thunderAt=performance.now();cue('thunder',env.anchor,'air')}flash=env.flash}
setInterval(tick,230);
function setPrefs(delta,save=true){prefs={...prefs,...delta};if(save){try{localStorage.setItem(storage,JSON.stringify(prefs))}catch{}}if(!master())clear();else for(const v of live)if(!(v.kind==='air'?prefs.ambience:prefs.effects)||v.kind==='play'&&!prefs.play||v.kind==='alert'&&!prefs.alerts)stop(v.s);mix();paint();window.dispatchEvent(new Event('vo:office-volume'))}
function paint(){for(const el of document.querySelectorAll('#voSoundSettings [data-sound]')){const k=el.dataset.sound;if(el.type==='checkbox')el.checked=prefs[k];else{el.value=prefs[k];el.nextElementSibling.textContent=prefs[k]+'%'}}}
document.addEventListener('DOMContentLoaded',paint);window.addEventListener('storage',e=>{if(!e.key||e.key===storage)setPrefs(read(),false)});
document.addEventListener('input',e=>{const el=e.target;if(!el.matches?.('#voSoundSettings [data-sound]'))return;setPrefs({[el.dataset.sound]:el.type==='checkbox'?el.checked:Number(el.value)})});
document.addEventListener('click',e=>{const action=e.target.closest?.('[data-sound-action]')?.dataset.soundAction;if(action==='focus')setPrefs({effects:15,ambience:10,music:12,play:false,alerts:false});if(action==='reset')setPrefs(defaults);if(action==='preview'){unlock();setTimeout(()=>cue('cup'),60)}});
window.VOSound={cue,master,
 // Agents' voices, each on its own (0-1; General volume and Mute apply on top: voice.js voiceLevel): 'office' for those
 // speaking around the office, 'chat' for the voice of the agent in the chat window.
 voices:kind=>(kind==='office'?prefs.officeVoices:prefs.chatVoice)/100,
 // An app's own sound (Host-Caster: vo-apps.js sends it as the app's outside level): its slider times General volume,
 // 0 with Mute (0-1; the app's own volume and its dip while agents talk apply on top).
 app:id=>id==='hostcaster'?master()*prefs.hostcaster/100:master(),
 // An app's own slider (Settings > Sound > Host-Caster, the same setting as the volume pill on its window: vo-apps.js),
 // 0-100: read, set (saved, every slider repaints, vo:office-volume fires), and mute/unmute (0, back to the last level).
 appLevel:id=>id==='hostcaster'?prefs.hostcaster:100,
 setAppLevel:(id,v)=>{if(id!=='hostcaster')return;const n=Math.round(Math.min(100,Math.max(0,Number(v)||0))),d={hostcaster:n};if(n>0)d.hostcasterLast=n;setPrefs(d)},
 toggleAppMute:id=>{if(id!=='hostcaster')return;if(prefs.hostcaster>0)setPrefs({hostcasterLast:prefs.hostcaster,hostcaster:0});else setPrefs({hostcaster:prefs.hostcasterLast>0?prefs.hostcasterLast:100})},
 // The office's own sound is off (Mute all office audio, or General volume at 0): an app's slider can't be heard either.
 officeSilent:()=>!!prefs.mute||!prefs.master,
 // An app playing its own music (Host-Caster: vo-apps.js) pauses the office's background music while it plays.
 holdMusic:(source,on)=>{on?musicHolds.add(String(source)):musicHolds.delete(String(source))},active:()=>!!ctx&&!blocked()&&prefs.effects>0, mic:(source,on)=>{on?mics.add(source):mics.delete(source);if(lastMic!==!!mics.size){lastMic=!!mics.size;clear();mix()}},inspect:()=>({owned,enabled:!!ctx&&!blocked(),state:ctx?.state,live:[...live].map(v=>v.name),beds:[...beds.keys()],musicHolds:[...musicHolds],prefs:{...prefs}})};
})();
