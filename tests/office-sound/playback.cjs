const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright'),fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--autoplay-policy=no-user-gesture-required','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});try{
 const c=await b.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}}),p=await c.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 if(process.env.STAGE)await p.route('**/*',route=>{let u=new URL(route.request().url()),f=u.pathname.replace(/^\/pl\//,'/provider-layer/client/');if(f==='/')f='/index.html';const file=process.env.STAGE+f;if(fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file,contentType:f.endsWith('.mp3')?'audio/mpeg':f.endsWith('.html')?'text/html':'text/javascript'});return route.continue()});
 await p.goto(process.env.OFFICE_TEST_URL||'http://127.0.0.1:8090/',{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.VOUI?.openSettings&&window.voPL?.ready&&window.VOSound);
 if(process.env.OFFICE_3D){await p.evaluate(()=>VOGraphics.set('3d'));await p.waitForFunction(()=>window.VOStack?.on()&&!VOStack.isFlat(),null,{timeout:18000})}
 await p.evaluate(()=>VOUI.openSettings('sound'));await p.getByRole('button',{name:'Preview mug sound'}).click();await p.waitForFunction(()=>VOSound.inspect().owned);
 let r=await p.evaluate(async()=>{
 const check=(ok,m)=>{if(!ok)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms)),snd=window.VOSound,ctl=(k,v)=>{const el=document.querySelector('[data-sound="'+k+'"]');if(el.type==='checkbox')el.checked=v;else el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};
 const starts=[];const real=AudioBufferSourceNode.prototype.start;AudioBufferSourceNode.prototype.start=function(...a){starts.push(this.buffer?.duration);return real.apply(this,a)};
 const anchor=_stackTurned()?VOStack.unproject(displayW/2,displayH/2):{x:W/2+camera.x,y:H/2+camera.y};check(officeSoundPosition(anchor)?.gain>.89,'camera center');
 await wait(800);check(await snd.cue('cup',anchor),'mug did not finish');check(starts.length>0,'not Web Audio');
 check(!await snd.cue('cup',{x:-1e6,y:-1e6}),'far cue');ctl('effects',0);check(!await snd.cue('cup',anchor),'effects off');check(snd.master()===1,'effects muted voices');
 ctl('master',37);check(snd.master()===.37,'general volume');ctl('effects',61);ctl('mute',true);check(!await snd.cue('page',anchor)&&snd.master()===0,'mute');ctl('mute',false);
 const m={};snd.mic(m,true);check(!await snd.cue('page',anchor),'microphone protection');snd.mic(m,false);check(!await snd.cue('alarm',null,'alert'),'alert privacy');
 const calls=[],original=snd.cue; snd.cue=(n,a,cat)=>{calls.push(n);return Promise.resolve(true)};
 const f={id:'test-asset',x:anchor.x,y:anchor.y,type:'microwave'};officeConfig.furniture.push(f);
 const a={id:'fixture',x:f.x,y:f.y},e={agentId:a.id,target:{...f,furnitureId:f.id,furnitureType:'microwave'}};
 VOOfficeFoley.begin(a,e);VOOfficeFoley.reaction(f,{state:1,ms:400});VOOfficeFoley.end(a,{entries:[e]},'interrupted');
 check(calls.join(',')==='motor','cancel/double activation '+calls);VOOfficeFoley.begin(a,e);VOOfficeFoley.end(a,{entries:[e]},'complete');check(calls.join(',')==='motor,motor,ding','completion');officeConfig.furniture.pop();
 const before=calls.length;const old=officeConfig.floor;officeConfig.floor={style:'wood',zones:[{x:0,y:0,w:2,h:2,style:'carpet'}]};
 const a2={x:10,y:10,targetX:200,targetY:10,speed:1,tick:0,state:'idle',isSitting:false};_lifeExtras.push(a2);const prev=_weatherTick;const strikes=[];for(let i=0;i<45;i++){_weatherTick++;a2.tick++;a2.x++;const j=calls.length;VOOfficeFoley.step();if(calls.slice(j).includes('carpet'))strikes.push(a2.tick)}check(strikes.join(',')===(_stackOn()?'4,20,36':'16,32'),'foot plant ticks '+strikes);_weatherTick=prev;_lifeExtras.pop();officeConfig.floor=old;
 check(calls.slice(before).includes('carpet'),'painted floor contact '+calls);
 snd.cue=original;await wait(550);check(snd.inspect().beds.includes('room'),'room bed');
 ctl('ambience',0);await wait(400);check(!snd.inspect().beds.length,'ambience off');ctl('ambience',23);
 return {webAudioStarts:starts.length,fixtureCues:calls,mode:_stackTurned()?'rotated 3D':'plan',loopErrors:_loopErrorCount};});
 await p.reload({waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.VOSound);const prefs=await p.evaluate(()=>VOSound.inspect().prefs);assert.equal(prefs.master,37);assert.equal(prefs.effects,61);assert.equal(prefs.ambience,23);assert.equal(r.loopErrors,0);console.log(JSON.stringify({r,prefs,errors}));assert.equal(errors.length,0);
 }finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
