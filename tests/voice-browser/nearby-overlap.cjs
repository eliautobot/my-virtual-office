// Served-page aircheck. Synthetic completion frames; real office positions,
// Settings control, configured TTS and Web Audio. Disposable device preferences.
const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const page=await browser.newPage();
    await page.goto(new URL('/',process.env.OFFICE_TEST_URL).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.voPL?.ready && typeof window.voVoicePosition==='function' && voPL.agents().length);
    // (measures Web Audio playback: an office whose agents speak with the browser's own voice has nothing to measure here)
    const source=await page.evaluate(async()=>{try{return (await (await fetch('/api/voice/options',{cache:'no-store'})).json())?.speak?.source||''}catch{return ''}});
    if(source==='browser'){console.log('SKIP nearby-overlap: this office has no voice service for speech (Settings > Voice); add one to run this check');return;}
    console.log(await page.evaluate(async()=>{
      const {bus}=await import('/pl/js/core/state.js');
      const {mountVoiceSettings}=await import('/pl/js/ui/office-voice-settings.js');
      const {policy}=await import('/pl/js/ui/office-voice-policy.js');
      const rows=voPL.agents().filter(a=>a.officeId && voVoicePosition(a.officeId));
      if(rows.length<2)throw Error('Test requires two agents in earshot');
      const check=(v,s)=>{if(!v)throw Error(s);};
      const delay=ms=>new Promise(r=>setTimeout(r,ms));
      const until=async f=>{const start=Date.now();while(!f()){if(Date.now()-start>45000)throw Error('Timeout: '+f);await delay(35);}};
      const box=document.createElement('section');document.body.append(box);
      await mountVoiceSettings(box,{});
      const on=box.querySelector('[data-behavior=ambient]'), mode=box.querySelector('.vs-ambient-mode');
      check(mode.disabled && mode.value==='queue','default must be one at a time');on.click();
      const change=v=>{mode.value=v;mode.dispatchEvent(new Event('change'));};
      let playing=0,peak=0,starts=0,ends=0;const requests=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        if(this.buffer?.duration>.02){starts++;peak=Math.max(peak,++playing);this.addEventListener('ended',()=>{playing--;ends++;},{once:true});}
        return start.apply(this,args);
      };
      const fetch0=window.fetch.bind(window);
      window.fetch=(url,opts)=>{if(String(url).endsWith('/voice/speak'))requests.push(JSON.parse(opts.body));return fetch0(url,opts);};
      const emit=(row,text)=>{const m={agent:row.id,session:0,run:crypto.randomUUID(),event:{type:'run.end',status:'ok',text}};bus.emit('msg:chat',m);bus.emit('msg:voice.floor',m);};
      check(!voPL.chatsShown(),'Requires closed chats');
      const [a,b]=rows, first='The first agent is speaking near the office window. There is enough time for another nearby agent to reply while this message is still being read.';
      emit(a,'The first agent is testing the default queue.');await until(()=>starts===1);emit(b,'The second agent is ready.');await until(()=>ends===2);
      check(peak===1 && requests.length===2,'Serial playback or duplicate failure');
      change('overlap');check(policy().overlap,'Setting not saved');
      emit(a,first);await until(()=>starts===3);
      emit(a,'Same agent follow-up.');emit(b,'Another nearby agent is speaking.');await until(()=>ends===5);
      check(peak===2,'Distinct agents did not overlap');check(requests.slice(2).map(q=>q.agent).join(',')===[a.id,b.id,a.id].join(','),'Per-agent order or duplicate failure');
      emit(a,first);emit(b,first);await until(()=>playing===2);await until(()=>[a,b].every(r=>_tagVoices.has(_findOfficeAgent(r.officeId).statusKey)));emit(a,'This queued line must not play.');on.click();await until(()=>playing===0);await delay(350);
      check(!_tagVoices.size && starts===7 && requests.length===7 && mode.disabled,'Disabling nearby speech did not clear all voices and queued work');
      return {serialPeak:1,overlapPeak:peak,noChatOpen:true,stoppedBoth:true};
    }));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
