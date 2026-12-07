const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright'),assert=require('assert/strict'),fs=require('fs');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome'});try{
 const c=await b.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844},timezoneId:'America/New_York'}),p=await c.newPage();let paths=[],errors=[];
 p.on('request',r=>{if(r.url().includes('/office-score/'))paths.push(r.url())});p.on('pageerror',e=>errors.push(e.message));
 if(process.env.STAGE)await p.route('**/*',r=>{let f=new URL(r.request().url()).pathname;if(f==='/')f='/index.html';const file=process.env.STAGE+f;if(fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file,contentType:f.endsWith('.mp3')?'audio/mpeg':f.endsWith('.html')?'text/html':'text/javascript'});return r.continue()});
 await p.addInitScript(()=>{window.songs=[];const start=AudioBufferSourceNode.prototype.start;AudioBufferSourceNode.prototype.start=function(...a){if(this.buffer?.duration>100)window.songs.push(this.buffer.duration);return start.apply(this,a)}});
 await p.goto(process.env.OFFICE_TEST_URL,{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.VOScore&&window.VOUI?.openSettings&&window.VOSound);assert.equal(paths.length,0);
 await p.evaluate(()=>VOUI.openSettings('sound'));await p.getByRole('button',{name:'Preview mug sound'}).click();await p.waitForFunction(()=>songs.length&&VOScore.inspect().playing);const first=await p.evaluate(()=>VOScore.inspect().playing);
 await p.getByRole('button',{name:'Next track'}).click();await p.waitForFunction(t=>songs.length>=2&&VOScore.inspect().playing!==t,first);
 const set=async(k,v)=>p.evaluate(([k,v])=>{const e=document.querySelector('[data-sound="'+k+'"]');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))},[k,v]);
 await set('music',0);await p.waitForFunction(()=>!VOScore.inspect().playing);assert.equal(await p.evaluate(()=>VOSound.master()),1);await set('music',27);await p.waitForFunction(()=>VOScore.inspect().playing);
 await p.evaluate(()=>VOSound.mic('test',true));await p.waitForFunction(()=>!VOScore.inspect().playing);await p.evaluate(()=>VOSound.mic('test',false));await p.waitForFunction(()=>VOScore.inspect().playing);
 const status=await p.evaluate(()=>({phase:VOScore.inspect().phase,title:VOScore.inspect().playing,display:document.querySelector('#officeScoreNow').textContent,starts:songs}));
 await p.reload({waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.VOSound);assert.equal(await p.evaluate(()=>VOSound.inspect().prefs.music),27);assert.deepEqual(errors,[]);console.log({first,...status,requests:paths.length});
 }finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
