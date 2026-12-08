// Consume only run completions already delivered to this signed-in page. Never
// subscribe to other accounts, enumerate histories, or speak tools/reasoning.
import { auth } from '../core/auth.js';
import { bus } from '../core/state.js';
import { policy, capSpeech } from './office-voice-policy.js';
import { audioCtx, Player, speak, options, voiceLevel } from './voice.js';

export function initAmbient(app, officeIdFor, net) {
  const active=new Map(), pending=[], seen=new Set();
  // Native speech synthesis has one page-wide queue and one cancel() for all
  // voices. Own that output for a whole reply, not just one sentence or part.
  let browserTail=Promise.resolve();
  const position=a=>window.voVoicePosition?.(officeIdFor(a));
  // (Settings → Sound's Office voices at 0, or Mute: no speech around the office at all, so none is asked for)
  const enabled=()=>policy().controls && policy().ambient && auth.can('chat.use') && !document.hidden && voiceLevel('office')>0;
  const subscribe=()=>net.send({t:'voice.floor',on:!!enabled()});
  bus.on('net',up=>{if(up)subscribe();});
  bus.on('auth',subscribe);
  window.addEventListener('vo:voice-behavior',subscribe);
  document.addEventListener('visibilitychange',subscribe);
  let generation=0;
  const stop=()=>{generation++;for(const entry of pending.splice(0))entry.done();for(const c of active.values())cancel(c);};
  function cancel(c){if(!c.abort.signal.aborted){c.abort.abort();c.player.stop();}}
  const silenceIfNeeded=()=>{if(!enabled())stop();};
  bus.on('auth',(me,prev)=>{if(me?.account?.id!==prev?.account?.id || !auth.can('chat.use')){stop();seen.clear();}});
  window.addEventListener('pagehide',stop);
  document.addEventListener('visibilitychange',silenceIfNeeded);
  let previous=policy();
  window.addEventListener('vo:voice-behavior',()=>{
    const next=policy(), was=previous;previous=next;
    if(!enabled()||next.limit!==was.limit)stop();
    else pump(); // Changing modes never cuts off a reply that already started.
  });
  bus.on('voice:foreground',stop);
  // Office voices turned down to 0 (or back up): stop now and leave the voice floor, or join it again
  let officeOn=voiceLevel('office')>0;
  window.addEventListener('vo:office-volume',()=>{const on=voiceLevel('office')>0;if(on===officeOn)return;officeOn=on;subscribe();silenceIfNeeded();});
  // Unlock Web Audio inside a real interaction without opening the microphone.
  const unlock=()=>{if(enabled())audioCtx();};
  document.addEventListener('pointerdown',unlock,{passive:true});
  document.addEventListener('keydown',unlock);
  function pump(){
    const overlap=policy().overlap;
    while(enabled() && pending.length && (overlap || !active.size)){
      // Preserve arrival order per agent, but never block an unrelated voice.
      const i=overlap ? pending.findIndex(e=>!active.has(e.m.agent)) : 0;
      if(i<0)return;
      const [{m,done}]=pending.splice(i,1);
      if(!position(m.agent)||app.chat.voiceBusy()){done();continue;}
      const c={abort:new AbortController(),player:new Player(m.agent,{kind:'office'})};
      active.set(m.agent,c);
      play(m,c).finally(()=>{active.delete(m.agent);done();pump();});
    }
  }
  async function play(m,c){
    const spatial=()=>position(m.agent);
    const audible=()=>!c.abort.signal.aborted && enabled() && !app.chat.voiceBusy() && spatial();
    const timer=setInterval(()=>{const pos=audible();if(pos)c.player.move(pos);else cancel(c);},150);
    let releaseBrowser;
    try{
      if(!m.observed && app.chat.holder(m.agent,m.session) && (await options(m.agent)).prefs?.autoRead && policy().read)return;
      const text=capSpeech(m.event.text,policy().limit);
      for(let part=0,parts=1;part<parts && audible();part++){
        const r=await speak({agent:m.agent,text,long:true,part},c.abort.signal);
        if(r.browser && !releaseBrowser && audible()){
          const before=browserTail;
          browserTail=new Promise(resolve=>{releaseBrowser=resolve;});
          await before;
        }
        const pos=audible();if(!pos)break;
        parts=r.parts;await c.player.play({...r,spatial:pos});
      }
    }catch(e){if(!c.abort.signal.aborted)app.toast?.('Nearby speech: '+e.message,'bad');}
    finally{clearInterval(timer);releaseBrowser?.();}
  }
  const receive=m=>{
    if(!enabled()||!m?.run||m.visitorRun||m.event?.type!=='run.end'||m.event.status!=='ok'||!m.event.text?.trim()||seen.has(m.run))return;
    seen.add(m.run);if(seen.size>1024)seen.delete(seen.values().next().value);
    if(!position(m.agent)||app.chat.voiceBusy())return;
    const g=generation;
    const enqueue=()=>new Promise(done=>{
      if(g!==generation||!enabled()||!position(m.agent)||app.chat.voiceBusy()){done();return;}
      pending.push({m,done});pump();
    });
    // One audible copy across office tabs. Hold the claim until playback (or
    // cancellation) completes; never wait to replay an already claimed turn.
    if(navigator.locks)navigator.locks.request('vo.voice.run:'+auth.account.id+':'+m.run,{ifAvailable:true},lock=>lock?enqueue():undefined).catch(()=>{});
    else if(document.hasFocus())enqueue();
  };
  bus.on('msg:chat',receive);bus.on('msg:voice.floor',receive);
}
