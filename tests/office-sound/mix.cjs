// Run against a served office in an isolated Chromium profile. No server writes.
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright'),assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome'});try{
 const c=await b.newContext({ignoreHTTPSErrors:true}),page=await c.newPage();
 const url=process.env.OFFICE_TEST_URL;await page.goto(url,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.VOUI?.openSettings&&window.voPL?.ready);
 await page.evaluate(()=>VOUI.openSettings('sound'));await page.locator('[data-sound-action="preview"]').click();
 await page.waitForFunction(()=>VOSound.inspect().owned);
 console.log(await page.evaluate(async()=>{
 const wait=n=>new Promise(r=>setTimeout(r,n)),check=(v,m)=>{if(!v)throw Error(m)},gains=[];
 const mk=AudioContext.prototype.createGain;AudioContext.prototype.createGain=function(){const g=mk.call(this);gains.push(g);return g};
 const {audioCtx,Player}=await import('/pl/js/ui/voice.js'),ctx=audioCtx();
 const list=document.querySelector('[data-sound="master"]'),vol=n=>{list.value=n;list.dispatchEvent(new Event('input',{bubbles:true}))};
 vol(31);await wait(450);check(gains.some(g=>Math.abs(g.gain.value-.31)<.005),'live voice bus did not follow master');vol(100);
 const make=window.VOLifePaper.replaying;window.VOLifePaper.replaying=()=>true;check(!await VOSound.cue('cup'),'replay emitted');await wait(500);check(!VOSound.inspect().beds.length,'replay kept background');window.VOLifePaper.replaying=make;
 const names='room cup keys steps carpet tile wood chair cloth page wheel brew water can motor ding pop fridge drawer marker book leaf switch static clock paperball plane knock envelope paddle bounce dart clap applause rain thunder paw snap flutter bowl wrapper alarm laugh wind'.split(' ');
 const decoded=await Promise.all(names.map(async n=>{const r=await fetch('/office-sounds/'+n+'.mp3');check(r.ok,n);const buf=await ctx.decodeAudioData(await r.arrayBuffer());const x=buf.getChannelData(0);let energy=0,peak=0;for(const v of x){energy+=v*v;peak=Math.max(peak,Math.abs(v))}check(Math.sqrt(energy/x.length)>.004&&peak<1&&buf.duration>.07,n+' silent, clipped or corrupt');return n}));
 return {decodableAudibleFiles:decoded.length,masterScalesVoiceBus:true,replaySilent:true};
 }));
 const second=await c.newPage();await second.goto(url,{waitUntil:'domcontentloaded'});await second.waitForFunction(()=>window.VOUI?.openSettings);await second.evaluate(()=>VOUI.openSettings('sound'));await second.locator('[data-sound-action="preview"]').click();
 await new Promise(r=>setTimeout(r,450));assert.equal((await Promise.all([page,second].map(p=>p.evaluate(()=>VOSound.inspect().owned)))).filter(Boolean).length,1);
 await page.close();await second.waitForFunction(()=>VOSound.inspect().owned);console.log('one effects owner across two tabs; ownership handed off');
 }finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
