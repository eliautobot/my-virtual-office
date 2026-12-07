const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright'), fs=require('node:fs'),path=require('node:path'), assert=require('node:assert/strict');
(async()=>{const base=process.env.OFFICE_TEST_URL||'http://127.0.0.1:8090',b=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--autoplay-policy=no-user-gesture-required']});try{
for(const tagged of [true,false]){
const p=await b.newPage(), errors=[];p.on('pageerror',e=>errors.push(e.message));
if(process.env.STAGE)await p.route('**/pl/**',async r=>{const f=path.join(process.env.STAGE,'client',new URL(r.request().url()).pathname.slice(4));if(fs.existsSync(f))return r.fulfill({path:f,contentType:f.endsWith('.css')?'text/css':'text/javascript'});return r.continue()});
await p.route('**/test-fixture',r=>r.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/pl/css/chat.css"><link rel="stylesheet" href="/pl/css/pl-office.css"><div class="chat-layer"></div>'}));
let model=null,patches=[], key=13; const row=()=>({id:key,agentId:41,key:'fake',label:'fixture',model,effort:'high'});
await p.route('**/api/**',async r=>{const u=new URL(r.request().url()).pathname;let result={};
if(u.endsWith('/can'))result={ok:true,kind:'openclaw',caps:{models:true,sessions:true}};
else if(u.endsWith('/recent'))result={sessions:[row()]};
else if(u.endsWith('/history'))result={messages:[],session:{model,effort:'high'}};
else if(u.endsWith('/models'))result={default:tagged?'p/regular':null,models:[{id:'p/regular',label:'Regular'},{id:'p/other',label:'Alternate'}]};
else if(u.endsWith('/prefs')){const j=r.request().postDataJSON();assert.equal(j.session,key);patches.push(j.model);model=j.model;result={session:row()}}
await r.fulfill({json:result});});
await p.goto(base+'/test-fixture');await p.evaluate(async()=>{
const {create}=await import('/pl/js/ui/chat-window.js'),{S}=await import('/pl/js/core/state.js');S.agentList=[{id:41,name:'Fixture',i:1}];
const mgr=new Proxy({layer:()=>document.querySelector('.chat-layer'),rects:()=>[],count:()=>1,isFront:()=>true},{get:(t,k)=>t[k]||(()=>null)});window.fixture=create({},mgr,{id:1});await fixture.show(41,{session:13});
});
const picker=p.locator('.cw-model');await picker.click();await p.locator('[data-model="p/other"]').click();await p.waitForFunction(()=>document.querySelector('.cw-model').textContent.includes('Alternate'));
await picker.click();await p.locator(tagged?'[data-model="p/regular"]':'[data-model=""]').click();await p.waitForFunction(()=>!document.querySelector('.cw-model').textContent.includes('Alternate'));
assert.deepEqual(patches,['p/other',null]);await p.evaluate(()=>fixture.show(41,{session:13}));assert.ok(!(await picker.textContent()).includes('Alternate'));assert.deepEqual(errors,[]);console.log('Browser model picker: '+(tagged?'tagged default':'untagged fallback')+' cleared and stayed reset after reopening');await p.close();}
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})
