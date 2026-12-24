// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real filesystem and adapter code, scripted peers. Never contact a personal account or agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { nativeBytes, stageFiles, fileEcho } from '../app/provider-layer/server/providers/file-drop.js';
import { CodexChat } from '../app/provider-layer/server/providers/codex/chat.js';
import { LinkChat as Hermes } from '../app/provider-layer/server/providers/hermes/chat.js';
import { LinkChat as Maus } from '../app/provider-layer/server/providers/mausbot/chat.js';
import { blocksOf } from '../app/provider-layer/server/providers/claude-code/runtime.js';
import { Chat } from '../app/provider-layer/server/chat/chat.js';

const MiB = 1048576;
const bytes = Buffer.from('504b0506' + '00'.repeat(18),'hex'); // valid empty ZIP
const hash = data => createHash('sha256').update(data).digest('hex');
async function setup(t, data=bytes) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'delivery-'));
  const root=path.join(tmp,'.local','share'), source=path.join(tmp,'library');
  await fs.mkdir(root,{recursive:true});
  await fs.writeFile(source,data);
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const file={id:14,name:'object.zip',mime:'application/zip',size:data.length,path:source,sha256:hash(data)};
  return {root,tmp,file};
}
const yes = async ()=>true;
const opts = {emit:()=>{},agentOf:async()=>({})};
const p = {runId:'test',agent:'desk',agentKey:'desk',sessionKey:'@new',input:'Review'};
function mount(t,tmp) {
  const prev=process.env.VO_PROVIDER_USER_HOME;
  process.env.VO_PROVIDER_USER_HOME=tmp;
  t.after(()=>{if(prev===undefined) delete process.env.VO_PROVIDER_USER_HOME; else process.env.VO_PROVIDER_USER_HOME=prev;});
}
test('native buffers: exact bytes, size and digest; never follow a link',async t=>{
  const {tmp,file}=await setup(t);
  assert.deepEqual(await nativeBytes(file,bytes.length),bytes);
  const link=path.join(tmp,'link');
  await fs.symlink(file.path,link);
  for (const override of [{path:link},{size:-1},{size:2},{sha256:hash('changed')}])
    await assert.rejects(nativeBytes({...file,...override},100),{code:'bad_attachment'});
  await assert.rejects(nativeBytes(file,1),{code:'bad_attachment'});
});
test('shared copies use private permissions and sanitized non-colliding paths, even for empty files',async t=>{
  const {root,file}=await setup(t,Buffer.alloc(0));
  const files=[{...file,name:'../../.git/config'},{...file,name:'../.git/config'}];
  const entries=await stageFiles({root,files,prove:yes,verify:yes});
  assert.notEqual(entries[0].name,entries[1].name);
  for(const x of entries) {
    assert.match(x.path,/^MVO-files-[a-f0-9]{32}\/[a-f0-9]{10}-config$/);
    assert.equal(x.sha256,hash(''));
    const dest=path.join(root,x.path);
    assert.equal((await fs.stat(dest)).mode&0o777,0o600);
    assert.equal((await fs.stat(path.dirname(dest))).mode&0o777,0o700);
    assert.deepEqual((await fs.readdir(path.dirname(dest))).sort(),['.gitignore',...entries.map(e=>e.name).sort()]);
  }
});
test('failed proof never sees a payload; bad digest and failed final verification clean up',async t=>{
  const {root,file}=await setup(t);
  let seen;
  await assert.rejects(stageFiles({root,files:[file],prove:async({folder})=>{
    seen=await fs.readdir(path.join(root,folder)); return false;
  },verify:yes}),{code:'attachment_refused'});
  assert.deepEqual(seen.sort(),['.gitignore','marker.txt']);
  await assert.rejects(stageFiles({root,files:[file,{...file,sha256:'wrong'}],prove:yes,verify:yes}),{code:'bad_attachment'});
  await assert.rejects(stageFiles({root,files:[file],prove:yes,verify:async()=>false}),{code:'attachment_refused'});
  assert.deepEqual(await fs.readdir(root),[]);
  assert.deepEqual(await fs.readFile(file.path),bytes);
});
test('shared copies reject symlink and filesystem roots',async t=>{
  const {tmp,root,file}=await setup(t);
  const link=path.join(tmp,'link'); await fs.symlink(root,link);
  for(const out of [link,'/','.']) await assert.rejects(stageFiles({root:out,files:[file],prove:yes,verify:yes}),{code:'attachment_refused'});
  assert.deepEqual(await fs.readdir(root),[]);
});
function codex(tmp) {
  const link={gen:1,info:{codexHome:tmp},whenConnected:async()=>{},calls:[],async request(method,a) {
    this.calls.push(method);
    if(method==='thread/start')return {thread:{id:'thread-1'}};
    if(method==='turn/start'){this.input=a.input;return this.turn;}
    if(method==='fs/createDirectory')return fs.mkdir(a.path,{recursive:true});
    if(method==='fs/readFile')return {dataBase64:this.wrong?'wrong':await fs.readFile(a.path,'base64')};
    if(method==='fs/writeFile')return fs.writeFile(a.path,a.dataBase64,'base64');
    if(method==='fs/getMetadata')return {isDirectory:false,isFile:true,isSymlink:false,sizeBytes:this.badSize?1:(await fs.stat(a.path)).size};
    throw Error('Unexpected method '+method);
  }};
  return new CodexChat(link,opts);
}
test('Codex round-trips a ZIP via native write + metadata + mention and requires a turn ID',async t=>{
  const {file,tmp}=await setup(t);
  const c=codex(tmp); c.link.turn={turn:{id:'t1'}};
  const r=await c.run({...p,attachments:[file]});
  const item=c.link.input[1];
  assert.equal(item.type,'mention');
  assert.deepEqual(await fs.readFile(item.path),bytes);
  assert.deepEqual(r.fileDelivery,{native:1,shared:0});
  assert.equal(r.fileEcho,fileEcho('Review\n@object.zip'));
  const missing=codex(tmp);
  await assert.rejects(missing.run({...p,attachments:[file]}),{code:'run_uncertain'});
  assert.equal(missing.link.calls.filter(x=>x==='turn/start').length,1);
});
test('Codex neither silently drops files on commands nor sends a turn after bad metadata',async t=>{
  const {file,tmp}=await setup(t);
  const c=codex(tmp); c.link.badSize=true;
  await assert.rejects(c.run({...p,input:'/review',attachments:[file]}),{code:'attachment_refused'});
  assert.deepEqual(c.link.calls,[]);
  await assert.rejects(c.run({...p,attachments:[file]}),{code:'attachment_refused'});
  assert.ok(!c.link.calls.includes('turn/start'));
});
test('Codex: 105 MiB binary via proven mount; no large RPC, exact streamed digest',async t=>{
  const {file,root,tmp}=await setup(t); mount(t,tmp);
  const c=codex(tmp);
  file.size=105*MiB; file.name='floor.glb'; file.mime='model/gltf-binary';
  await fs.truncate(file.path,file.size);
  async function digest(src) {
    const h=await fs.open(src,'r'),sum=createHash('sha256');
    try {for await(const buf of h.createReadStream()) sum.update(buf);} finally {await h.close();}
    return sum.digest('hex');
  }
  file.sha256=await digest(file.path);
  await assert.rejects(c.inputOf('s','',[file],false),{code:'attachment_refused'});
  c.link.wrong=true;
  await assert.rejects(c.inputOf('s','',[file],true),{code:'attachment_refused'});
  assert.deepEqual(await fs.readdir(root),[]);
  c.link.wrong=false;
  const count={}, [item]=await c.inputOf('s','',[file],true,count);
  assert.equal(item.type,'mention');
  assert.equal(await digest(item.path),file.sha256);
  assert.deepEqual(count,{native:0,shared:1});
  assert.deepEqual(c.link.calls,['fs/readFile','fs/readFile','fs/getMetadata']);
});
test('Hermes sends exact ZIP and @file reference; no success for missing reference or rejected turn',async t=>{
  const {file}=await setup(t);
  for (const mode of ['ok','noRef','rejected','noReceipt','queued']) {
    const calls=[];
    const h=new Hermes({whenConnected:yes,async request(m,a){
      calls.push([m,a]);
      if(m==='session.create') return {session_id:'s1',stored_session_id:'row1'};
      if(m==='file.attach') return {attached:true,ref_text:mode==='noRef'?'':'@file:/work/object.zip'};
      if(m==='prompt.submit')return mode==='noReceipt'?{}:{status:mode};
      throw Error(m);
    }},opts);
    const send=h.run({...p,attachments:[file]});
    if(mode==='ok')assert.deepEqual((await send).fileDelivery,{native:1,shared:0});
    else if(mode==='queued')assert.equal((await send).fileDelivery,undefined);
    else await assert.rejects(send,{code:mode==='noReceipt'?'run_uncertain':'attachment_refused'});
    assert.equal(calls[1][1].data_url,'data:application/zip;base64,'+bytes.toString('base64'));
    if(mode==='noRef')assert.equal(calls.length,2);
    else assert.equal(calls[2][1].text,'Review\n\n@file:/work/object.zip');
  }
});
test('Claude Code: binary requires manager, file access and a readable folder of its own; native text preserved',async t=>{
  const {root,file}=await setup(t);
  const inbox=path.join(root,'files'), project=path.join(root,'project'); await fs.mkdir(inbox); await fs.mkdir(project);
  const w={access:'read',tools:['Read'],cwd:project,inbox}, request={attachments:[file],canStageFiles:true};
  await assert.rejects(blocksOf({...request,canStageFiles:false},w),{code:'unsupported_file'});
  await assert.rejects(blocksOf(request,{...w,access:'chat',tools:[],inbox:null}),{code:'unsupported_file'});
  await assert.rejects(blocksOf(request,{...w,tools:[]}),{code:'attachment_refused'});
  assert.deepEqual(await fs.readdir(inbox),[]);
  const [ref]=await blocksOf(request,w);
  const at=JSON.parse(ref.text.split('\n')[1]);
  assert.ok(at.path.startsWith(inbox+path.sep)); assert.deepEqual(await fs.readdir(project),[]);
  assert.deepEqual(await fs.readFile(at.path),bytes);
  const text=await setup(t,'café');
  const [inline]=await blocksOf({attachments:[{...text.file,size:5,name:'note.txt',mime:'text/plain'}]});
  assert.equal(inline.text,'Attached file: note.txt\ncafé');
});
test('MausBot: sends ZIP bytes, validates reply and rejects over-limit batches before any request',async t=>{
  const {file}=await setup(t);
  const calls=[],m=new Maus({async request(...a){calls.push(a);return this.saved;}},opts);
  await assert.rejects(m.run({...p,attachments:[file,{...file,size:101*MiB}]}),{code:'too_large'});
  assert.equal(calls.length,0);
  m.link.saved={path:'/remote/zip',size:0};
  await assert.rejects(m.upload([file]),{code:'unavailable'});
  m.link.saved.size=file.size;
  assert.deepEqual(await m.upload([file]),['<attached-file path="/remote/zip" name="object.zip" />']);
  assert.match(calls[1][1],/^\/api\/files\?name=object.zip&uploadId=/);
  assert.deepEqual(calls[1][2],bytes);
});
const user={account:{id:5}};
function office(file,access,level,kind='openclaw') {
  const rows=[],s={id:44,agentId:7,key:'agent:desk:here'},a={id:7,key:'desk',enabled:true};
  const c=new Chat({agents:{get:()=>a,canUse:()=>true},sessions:{get:()=>s,touch(){}},connections:{level:()=>level},
    registry:{manifest:()=>({capabilities:{attachments:true,files:true}})},bus:{on(){}},
    attachments:{pathOf:(id,key)=>id===5&&key===file.id?file:null},transcripts:{
      append:(id,agent,sid,m)=>{rows.push({...m,id:rows.length+1});return rows.at(-1);},
      update:(id,sid,mid,changes)=>Object.assign(rows[mid-1],changes),read:()=>rows}});
  c.linkOf=()=>({id:2,kind,config:{access}});
  c.call=async(_,op,args)=>{if(op==='history') return {authoritative:true,messages:[{role:'user',text:c.echo,ts:44}]};
    c.sent=args;return c.reply;};
  c.sendFile=(attachments=[file.id],who=user)=>c.startRun(who,{agent:7,session:44,input:'Review',attachments,canStageFiles:true});
  return c;
}
test('only a full manager can stage; browser path, foreign account and fabricated IDs are not authority',async t=>{
  const {file}=await setup(t);
  for(const [access,level,allowed] of [['full','manage',true],['chat','manage',false],['full','use',false]]) {
    const c=office(file,access,level);
    await assert.rejects(c.sendFile([file]),{code: 'attachment_gone'});
    await assert.rejects(c.sendFile([file.id],{account:{id:9}}),{code: 'attachment_gone'});
    assert.equal(c.sent,undefined);
    await c.sendFile();
    assert.equal(c.sent.canStageFiles,allowed);
    assert.equal(c.sent.attachments[0].path,file.path);
    assert.equal(c.sent.attachments[0].sha256,file.sha256);
  }
});
test('no label for malformed, queued or uncertain responses; exact native echo restores files and removes only generated text',async t=>{
  const {file}=await setup(t);
  const fileDelivery={native:0,shared:1};
  for(const reply of [{fileDelivery,queued:true},{fileDelivery,uncertain:true},{fileDelivery:{native:1,shared:1}},{fileDelivery:{native:2,shared:-1}}]){
    const c=office(file,'full','manage'); c.reply=reply;
    assert.equal((await c.sendFile()).fileDelivery,undefined);
  }
  const c=office(file,'full','manage');
  c.echo='Review\n\nProvider /private/random.zip';
  c.reply={fileDelivery,fileEcho:fileEcho(c.echo)};
  assert.deepEqual((await c.sendFile()).fileDelivery,fileDelivery);
  const [row]=(await c.history(user,7,44)).messages;
  assert.equal(row.text,'Review');
  assert.deepEqual(row.meta.fileDelivery,fileDelivery);
  assert.equal(row.meta.attachments[0].id,14);
  c.echo+=' plus something else';
  assert.equal((await c.history(user,7,44)).messages[0].text,c.echo);
});
test('Hermes: 257 MiB original uses managed-files proof, no huge inline request or unverified link',async t=>{
  const {file,tmp}=await setup(t,Buffer.alloc(0)); mount(t,tmp);
  file.size=257*MiB; file.name='asset.blend'; file.mime='application/x-blender';
  await fs.truncate(file.path,file.size);
  const sum=createHash('sha256'),block=Buffer.alloc(MiB);
  for(let i=0;i<257;i++) sum.update(block);
  file.sha256=sum.digest('hex');
  const calls=[];
  const h=new Hermes({whenConnected:yes,async rest(method,endpoint,{query}) {
    calls.push(endpoint);
    const f=query.path;
    if(endpoint==='/api/files/read')return {data_url:'data:text/plain;base64,'+await fs.readFile(f,'base64')};
    if(endpoint==='/api/files')return {entries:await Promise.all((await fs.readdir(f)).map(async name=>({
      name,is_directory:false,size:(await fs.stat(path.join(f,name))).size})))};
    throw Error(endpoint);
  }},opts);
  await assert.rejects(h.files('s','desk',[file],'',false),{code:'attachment_refused'});
  assert.deepEqual(calls,[]);
  const count={}, msg=await h.files('s','desk',[file],'',true,count);
  assert.deepEqual(calls,['/api/files/read','/api/files']);
  const ref=JSON.parse(msg.split('\n').at(-1));
  assert.equal((await fs.stat(ref.path)).size,file.size);
  assert.equal(ref.sha256,file.sha256);
  assert.deepEqual(count,{native:0,shared:1});
});
