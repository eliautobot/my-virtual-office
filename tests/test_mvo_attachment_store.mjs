// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real SQLite, isolated temporary storage and the signed office router. No gateway or live files.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { Attachments, CHUNK_BYTES, typeOf } from '../app/provider-layer/server/chat/attachments.js';
import { openDb } from '../app/provider-layer/server/db.js';
import { addProviderRoutes } from '../app/provider-layer/server/provider-routes.mjs';
import { Router, handleApi, signPrincipal } from '../app/provider-layer/vo-router.mjs';

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stream = (...parts) => Readable.from(parts.map(p => Buffer.from(p)));
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'mvo-attachment-'));
  const dbs = openDb(base), root = path.join(base,'files');
  const state = { maxBytes:null, quotaBytes:2 * 1024 ** 3 };
  let time = 100;
  const at = new Attachments(dbs, root, { limits:()=>state, now:()=>time });
  t.after(()=>{ dbs.db.close(); fs.rmSync(base,{recursive:true,force:true}); });
  const router = new Router(), secret = 'test-key';
  addProviderRoutes(router,{attachments:at});
  async function request(endpoint,json,{ bytes,role='owner',csrf='abc',range,can=true,token=true }={}) {
    const body = bytes || (json ? Buffer.from(JSON.stringify(json)) : undefined);
    const req = body ? stream(body) : stream();
    req.method = body ? 'POST' : 'GET';
    req.headers = {
      ...(token ? { 'x-vo-principal':signPrincipal(secret,{role,csrf:'abc',via:'session'}) } : {}),
      'x-csrf-token':csrf, 'content-type':bytes?'application/octet-stream':'application/json',
      'content-length':String(body?.length || 0), range,
    };
    const chunks=[];
    const res = new Writable({ write(chunk,encoding,cb){ chunks.push(chunk); cb(); } });
    res.writeHead=(status,h)=>{ res.status=status; res.headers=h; };
    const done=finished(res);
    await handleApi(req,res,new URL('https://office.invalid/api/chat/attachments'+endpoint),
      {router,secret,perms:{allowed:(p,cap)=>can && cap==='chat.use'}});
    await done;
    const data=Buffer.concat(chunks);
    return {status:res.status,headers:res.headers,body:res.headers['content-type'].includes('application/json') ? JSON.parse(data) : data};
  }
  return {at,request,state,advance:ms=>{time+=ms;}};
}
test('arbitrary names and extensions use fixed MIME types, not browser claims',async t=>{
  const {at}=fixture(t);
  for(const [name,mime] of Object.entries({
    'set.ZIP':'application/zip','a.7z':'application/x-7z-compressed','part.blend':'application/x-blender',
    'part.GLB':'model/gltf-binary','scene.gltf':'model/gltf+json','part.stl':'model/stl','part.obj':'model/obj',
    'データ.unknown':'application/octet-stream',README:'application/octet-stream','file.svg':'application/octet-stream',
    'app.exe':'application/octet-stream','old.md':'text/markdown',
  })) {
    assert.equal(typeOf(name),mime);
    const data=Buffer.from(name);
    const row=await at.store(1,'C:\\discard\\'+name,stream(data),data.length);
    assert.equal(row.name,name); assert.equal(row.mime,mime); assert.equal(row.sha256,digest(data));
    assert.deepEqual(fs.readFileSync(at.pathOf(1,row.id).path),data);
    assert.equal(at.pathOf(2,row.id),null);
  }
  for(const name of ['','..','../','x'.repeat(256)]) assert.throws(()=>at.start(1,name,1),{code:'bad_name'});
  const empty=await at.store(1,'empty',stream(),0);
  assert.equal(empty.sha256,digest('')); assert.equal(empty.size,0);
});
test('same-content aliases keep independent MIME and name, quota releases only after last deletion',async t=>{
  const {at}=fixture(t);
  const [a,b,c] = await Promise.all(['sample.zip','sample.glb','sample.zip'].map(name=>at.store(1,name,stream('xyz'),3)));
  assert.equal(a.id,c.id);assert.notEqual(a.id,b.id);
  assert.equal([a,c].filter(x=>x.duplicate).length,1);
  assert.equal(a.mime,'application/zip'); assert.equal(b.mime,'model/gltf-binary');
  const file=at.pathOf(1,a.id).path;
  assert.equal(file,at.pathOf(1,b.id).path);assert.equal(at.used(1),3);
  assert.equal(at.remove(2,a.id),null);
  at.remove(1,a.id); assert.equal(at.used(1),3);assert.equal(fs.readFileSync(file,'utf8'),'xyz');
  at.remove(1,b.id); assert.equal(at.used(1),0); assert.ok(!fs.existsSync(file));
  const next=await at.store(1,'new',stream('hello'),5);
  assert.notEqual(next.id,a.id);assert.notEqual(next.id,b.id);
});
test('a 104 MiB upload stays out of the library until complete, then matches the original digest',async t=>{
  const {at}=fixture(t), block=Buffer.alloc(CHUNK_BYTES,101);
  const {uploadId}=at.start(1,'large.3ds',block.length*26);
  const hash=crypto.createHash('sha256');
  for(let i=0;i<26;i++){
    hash.update(block);
    const result=await at.chunk(1, uploadId,i*block.length,Readable.from([block]),block.length);
    assert.equal(result.offset,(i+1)*block.length);
  }
  assert.equal(at.used(1),0);assert.equal(at.list(1).length,0);
  const sha=hash.digest('hex'), result=at.finish(1,uploadId,sha);
  assert.equal(result.sha256,sha);assert.equal(at.used(1),104*1048576);
  const disk=crypto.createHash('sha256');
  for await(const part of fs.createReadStream(at.pathOf(1,result.id).path)) disk.update(part);
  assert.equal(disk.digest('hex'),sha);
});
test('chunks enforce contiguous offsets, idempotent retransmission, length and integrity',async t=>{
  const {at}=fixture(t), u=at.start(1,'demo',7).uploadId;
  const chunk=(offset,data,len=data.length)=>at.chunk(1,u,offset,stream(data),len);
  await assert.rejects(chunk(1,'a'),{code:'wrong_offset'});
  await assert.rejects(chunk(0,'a',CHUNK_BYTES+1),{code:'bad_chunk_size'});
  await assert.rejects(chunk(0,'abc',4),{code:'wrong_size'});
  assert.equal(at.status(1,u).offset,0);
  await chunk(0,'abc'); assert.deepEqual(await chunk(0,'abc'),{offset:3});
  await assert.rejects(chunk(0,'abd'),{code:'wrong_chunk'});
  assert.throws(()=>at.finish(1,u),{code:'incomplete'});
  await assert.rejects(chunk(3,'defgh'),{code:'wrong_size'});
  assert.deepEqual(await chunk(3,'defg'),{offset:7});
  assert.throws(()=>at.finish(1,u,digest('wrong')),{code:'hash_mismatch'});
  const accepted=at.finish(1,u,digest('abcdefg'));
  assert.throws(()=>at.finish(1,u,digest('wrong')),{code:'hash_mismatch'});
  assert.deepEqual(at.finish(1,u),accepted);assert.equal(at.list(1).length,1);
  assert.equal(fs.readFileSync(at.pathOf(1,accepted.id).path,'utf8'),'abcdefg');
  at.remove(1,accepted.id);
  assert.throws(()=>at.finish(1,u),{code:'upload_missing'});
});
test('an interrupted or racing chunk cannot leave a partial append or consume another upload',async t=>{
  const {at}=fixture(t), u=at.start(1,'file',5).uploadId;
  await at.chunk(1,u,0,stream('A'),1);
  const broken=Readable.from((async function*(){yield Buffer.from('bad');throw new Error('transport error');})());
  await assert.rejects(at.chunk(1,u,1,broken,4),{code:'upload_failed'});
  assert.equal(at.status(1,u).offset,1);
  const pending=at.chunk(1,u,1,stream('BC','DE'),4);
  await assert.rejects(at.chunk(1,u,1,stream('XXXX'),4),{code:'upload_busy'});
  assert.throws(()=>at.finish(1,u),{code:'upload_busy'});
  await pending;
  const accepted=at.finish(1,u);
  assert.equal(fs.readFileSync(at.pathOf(1,accepted.id).path,'utf8'),'ABCDE');
});
test('reservations, explicit limits, cancellation, unknown lengths and expiry preserve shared storage',async t=>{
  const {at,state,advance}=fixture(t);
  state.quotaBytes=10;
  const u=at.start(1,'file',9).uploadId;
  assert.throws(()=>at.start(1,'another',2),{code:'quota_exceeded'});
  await assert.rejects(at.store(1,'another',stream('ab')),{code:'quota_exceeded'});
  assert.throws(()=>at.cancel(2,u),{code:'upload_missing'});
  const other=at.start(2,'file',9).uploadId;
  await at.chunk(1,u,0,stream('abcd'),4);
  at.cancel(1,u);
  assert.throws(()=>at.status(1,u),{code:'upload_missing'});
  assert.equal(at.status(2,other).offset,0);
  advance(3600001);at.expire();assert.deepEqual(fs.readdirSync(at.staging),[]);
  state.maxBytes=3;
  assert.throws(()=>at.start(1,'file',4),{code:'file_too_large'});
  await assert.rejects(at.store(1,'file',stream('123','4')),{code:'file_too_large'});
  await assert.rejects(at.store(1,'file',stream('12'),3),{code:'wrong_size'});
  await assert.rejects(at.store(1,'file',stream('123'),2),{code:'wrong_size'});
  assert.deepEqual(fs.readdirSync(at.staging),[]);
});
test('all upload routes require principal, chat capability and CSRF; uploaded files remain account-private',async t=>{
  const {request}=fixture(t);
  for(const op of ['/start','/status','/chunk?offset=0','/finish','/cancel']){
    assert.equal((await request(op,{},{token:false})).status,401);
    assert.equal((await request(op,{},{can:false})).status,403);
    assert.equal((await request(op,{},{csrf:'wrong'})).body.code,'csrf');
  }
  const started=await request('/start',{name:'模型.glb',size:6});
  assert.equal(started.status,200);assert.equal(started.body.offset,0);
  const uploadId=started.body.uploadId;
  const chunk='/chunk?uploadId='+uploadId+'&offset=0';
  for(const op of ['/status','/finish','/cancel'])assert.equal((await request(op,{uploadId},{role:'member'})).status,404);
  assert.equal((await request(chunk,null,{bytes:Buffer.from('ABCDEF'),role:'member'})).status,404);
  assert.equal((await request(chunk,null,{bytes:Buffer.from('ABCDEF')})).body.offset,6);
  assert.equal((await request('/status',{uploadId})).body.offset,6);
  const {body:{attachment}}=await request('/finish',{uploadId});
  assert.equal(attachment.mime,'model/gltf-binary'); assert.equal(attachment.sha256,digest('ABCDEF'));
  const url='/file?id='+attachment.id;
  assert.equal((await request(url,null,{role:'member'})).status,404);
  const partial=await request(url,null,{range:'bytes=2-4'});
  assert.equal(partial.status,206);assert.equal(partial.body.toString(),'CDE');
  assert.match(partial.headers['content-disposition'],/attachment;.*filename\*=UTF-8''%/);
  assert.equal((await request('/delete',{id:attachment.id})).status,200);
  assert.equal((await request(url)).status,404);
});
test('legacy raw uploads preserve bytes, active and unknown formats can only download',async t=>{
  const {request}=fixture(t);
  for(const name of ['index.html','diagram.svg','file.pdf','demo.xyz','noextension']){
    const content=Buffer.from('example bytes');
    const {body:{attachment}}=await request('?name='+name,null,{bytes:content});
    const r=await request('/file?id='+attachment.id);
    assert.equal(r.headers['content-type'],'application/octet-stream');
    assert.equal(r.headers['x-content-type-options'],'nosniff');
    assert.match(r.headers['content-security-policy'],/sandbox/);
    assert.match(r.headers['content-disposition'],/^attachment;/);
    assert.deepEqual(r.body,content);
  }
});

test('a file an agent sent gets a name that says what it is', async () => {
  const { nameFor } = await import('../app/provider-layer/server/chat/attachments.js');
  assert.deepEqual([nameFor('plan.png', 'image/png'), nameFor('drawing', 'image/png'), nameFor('', 'video/mp4'), nameFor('a/b\\c.txt', 'text/plain'), nameFor('data.bin', 'application/octet-stream')].map(n => n.split('.').at(-1)),
    ['png', 'png', 'mp4', 'txt', 'bin']);
  assert.equal(nameFor('photo.jpeg', 'image/jpeg'), 'photo.jpeg');
});
