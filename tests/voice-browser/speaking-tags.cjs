// Use controlled waveforms to distinguish each agent's meter from the mixed
// output. Inspect painted pixels of the live office canvas, not DOM classes.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  const p=await b.newPage({viewport:{width:1280,height:850}});
  await p.goto(new URL('/',process.env.OFFICE_TEST_URL).href,{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>window.voPL?.trackSpeech && voPL.agents().some(r=>window._findOfficeAgent(r.officeId)?._ctl));
  const result=await p.evaluate(async()=>{
   const {Player}=await import('/pl/js/ui/voice.js');
   const rows=voPL.agents().map(r=>({r,a:_findOfficeAgent(r.officeId)})).filter(({a})=>a?._ctl?.tag && a._ctl.tag.x>1 && a._ctl.tag.y>1 && a._ctl.tag.x+a._ctl.tag.w<displayW && a._ctl.tag.y<displayH);
   if(rows.length<2)throw Error('Need two visible agents');
   const [a,b]=rows, played=new Map(),coverage=new Map(),draw=window._drawSpeakingEdge;
   window._drawSpeakingEdge=function(t,voices){
     const row=rows.find(({a})=>a._ctl?.tag===t);if(!row)return draw(t,voices);
     const id=row.r.id,x=Math.round((t.x+t.w/2)*DPR),y=Math.round((t.y-1)*DPR);
     const before=ctx.getImageData(x,y,1,1).data;draw(t,voices);
     const after=ctx.getImageData(x,y,1,1).data;
     if(after[2]>after[0]+65 && after[1]>after[0]+50 && after.some((v,i)=>v!==before[i]))coverage.set(id,true);
     played.set(id,(played.get(id)||0)+1);
   };
   function wav(amplitude){
     const n=48000*4,buf=new ArrayBuffer(44+n*2),v=new DataView(buf);
     const str=(i,s)=>[...s].forEach((c,j)=>v.setUint8(i+j,c.charCodeAt(0)));
     str(0,'RIFF');v.setUint32(4,36+n*2,true);str(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,48000,true);v.setUint32(28,96000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,n*2,true);
     for(let i=0;i<n;i++)v.setInt16(44+i*2,Math.sin(i*Math.PI/60)*amplitude*32767,true);return buf;
   }
   const wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(x,m)=>{if(!x)throw Error(m);};
   const until=async(f)=>{let i=0;while(!f()){if(++i>100)throw Error('Timeout '+f);await wait(25);}};
   const left=new Player(a.r.id),right=new Player(b.r.id);
   const one=left.play({audio:wav(.02)});await until(()=>coverage.get(a.r.id));check(played.size===1,'Silent agent glowed');
   const two=right.play({audio:wav(.3)});await until(()=>coverage.get(b.r.id));await wait(120);
   check(left.level()<.05 && right.level()>.12,'Tags share the output meter');
   check(_tagVoices.size===2 && played.size===2,'Only the two playing agents should glow');
   const t=b.a._ctl.tag, crop=document.createElement('canvas');crop.width=t.w+36;crop.height=t.h+36;
   crop.getContext('2d').drawImage(canvas,(t.x-18)*DPR,(t.y-18)*DPR,crop.width*DPR,crop.height*DPR,0,0,crop.width,crop.height);
   left.stop();await one;check(!_tagVoices.has(a.a.statusKey)&&_tagVoices.has(b.a.statusKey),'Stopping one cleared the wrong tag');
   await two;check(!_tagVoices.size,'Glow remained after natural end');
   // Browser speech can wait in the native queue: do not mark the tag before onstart.
   let utter;window.speechSynthesis.speak=u=>{utter=u;};
   const native=left.play({text:'Test.'});check(utter && !_tagVoices.size,'Browser speech glowed before start');
   utter.onstart();check(_tagVoices.has(a.a.statusKey),'Browser speech start did not light its tag');
   utter.onend();await native;check(!_tagVoices.size,'Browser speech end left a glow');
   return {independent:true,blueEdgesPainted:coverage.size,cleanup:true,browserFallback:true,image:crop.toDataURL()};
  });
  if(process.env.TAG_GLOW_CAPTURE)require('fs').writeFileSync(process.env.TAG_GLOW_CAPTURE,Buffer.from(result.image.split(',')[1],'base64'));delete result.image;console.log(result);
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
