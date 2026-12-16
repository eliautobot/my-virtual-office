// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// An isolated filesystem + scoped fake Gateway. No live sessions or provider credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LinkChat } from '../app/provider-layer/server/providers/openclaw/chat.js';

async function rig(t, leaf='workspace-bot') {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),'mvo-ocdrop-'));
  const prev = process.env.VO_OPENCLAW_PATH;
  process.env.VO_OPENCLAW_PATH = home;
  t.after(async () => {
    if (prev === undefined) delete process.env.VO_OPENCLAW_PATH;
    else process.env.VO_OPENCLAW_PATH = prev;
    await fs.rm(home, { recursive:true, force:true });
  });
  const local = path.join(home,leaf), workspace = '/gateway/state/' + leaf;
  await fs.mkdir(local);
  const sessionKey = 'agent:bot:chat', events = [], calls = [];
  const p = { agentKey:'bot', sessionKey, input:'original', runId:'one', canStageFiles:true, attachments:[] };
  async function add(name,data,mime='application/octet-stream') {
    const src = path.join(home,'src-' + p.attachments.length);
    await fs.writeFile(src,data);
    const f = { path:src,name,mime,size:data.length,sha256:createHash('sha256').update(data).digest('hex') };
    p.attachments.push(f);
    return f;
  }
  const reply = {
    'chat.send': () => ({ runId:p.runId }),
    'sessions.describe': () => ({ session:{key:sessionKey,agentId:'bot',sessionId:'sid',lifecycleRevision:'v1'} }),
    'config.get': () => ({ valid:true,config:{},path:'/gateway/state/openclaw.json' }),
    'agents.files.list': () => ({ agentId:'bot', workspace }),
    'sessions.files.get': async a => ({ sessionKey,root:workspace,file:{ missing:false,path:a.path,workspacePath:a.path,
      contentEncoding:'utf8',content:await fs.readFile(path.join(local,a.path),'utf8') } }),
    'sessions.files.list': async a => {
      const dir = path.join(local,a.path), names = await fs.readdir(dir);
      const entries = await Promise.all(names.map(async n => ({kind:'file',path:a.path+'/'+n,size:(await fs.stat(path.join(dir,n))).size})));
      return { sessionKey,root:workspace,browser:{path:a.path,entries} };
    },
  };
  const policy = { maxPayload:25000000,attachments:{maxBytes:32,maxImageBytes:8} };
  const link = { connectionId:'link',client:{},connected:true,whenConnected:async()=>{},offers:()=>true,grants:()=>true,hello:{policy},
    async request(method,args,opts) {
      calls.push({method,args,opts});
      return reply[method] ? reply[method](args) : {};
    },
  };
  const c = new LinkChat(link, { emit:e=>events.push(e),kind:'openclaw' });
  return { p,link,policy,local,workspace,home,add,reply,events,run:()=>c.run(p),by:m=>calls.filter(x=>x.method===m) };
}

test('ZIP, unknown binary and images use native bytes without admin, local mapping or config reads', async t=>{
  const r = await rig(t);
  const parts = [Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==','base64'),Buffer.of(0,255,211,22),Buffer.of(137,80,78,71)];
  await r.add('file.zip',parts[0],'application/zip');
  await r.add('model.glb',parts[1]);
  await r.add('photo.png',parts[2],'image/png');
  r.link.grants=()=>false;
  r.p.canStageFiles=false;
  assert.deepEqual((await r.run()).fileDelivery,{native:3,shared:0});
  const [{args,opts}] = r.by('chat.send');
  assert.deepEqual(args.attachments.map(x=>Buffer.from(x.content,'base64')),parts);
  assert.deepEqual(args.attachments.map(x=>x.type),['file','file','image']);
  assert.equal(args.message,'original');
  assert.equal(opts.againMs,0);
  assert.equal(r.by('config.get').length,0);
});

for (const leaf of ['workspace','workspace-bot']) test('verified mount '+leaf+' delivers mixed files and empty files', async t=>{
  const r = await rig(t,leaf);
  await r.add('small.blend',Buffer.from('abc'));
  const files = [await r.add('large.zip',Buffer.alloc(35000,122),'application/zip'),await r.add('empty',Buffer.alloc(0))];
  assert.deepEqual((await r.run()).fileDelivery,{native:1,shared:2});
  const [{args}] = r.by('chat.send');
  assert.equal(args.attachments.length,1);
  assert.equal(r.events.find(x=>x.type==='run.start').input,'original');
  assert(!args.message.includes(r.home));
  const refs = args.message.split('\n').slice(-2).map(x=>JSON.parse(x));
  for (const [i,ref] of refs.entries()) {
    assert.equal(ref.sha256,files[i].sha256);
    assert.deepEqual(await fs.readFile(path.join(r.local,ref.path)),await fs.readFile(files[i].path));
  }
  assert.deepEqual(Object.keys(r.by('sessions.files.get')[0].args).sort(),['agentId','path','sessionKey']);
  assert.equal(r.by('sessions.describe').length,2);
});

test('aggregate base64 and image-specific budgets are preflighted', async t=>{
  const r = await rig(t);
  r.policy.maxPayload=1024*1024;
  r.policy.attachments.maxBytes=1024*1024;
  await r.add('first',Buffer.alloc(450000));
  await r.add('second',Buffer.alloc(450000));
  await r.add('third.jpg',Buffer.alloc(10),'image/jpeg');
  assert.deepEqual((await r.run()).fileDelivery,{native:1,shared:2});
  assert.deepEqual(r.by('chat.send')[0].args.attachments.map(x=>x.fileName),['first']);
});

test('105 MiB original delivered byte-for-byte via a verified local mount, without base64', async t=>{
  const r = await rig(t);
  const src = path.join(r.home,'large.blend'), block = Buffer.alloc(1024*1024), hash=createHash('sha256');
  const h = await fs.open(src,'wx');
  try {
    for (let i=0; i<105; i++) {
      block.fill(i);
      await h.writeFile(block);
      hash.update(block);
    }
  } finally { await h.close(); }
  const size=105*1024*1024, sha256=hash.digest('hex');
  r.p.attachments.push({path:src,name:'large.blend',size,sha256,mime:'application/octet-stream'});
  r.policy.attachments.maxBytes=20*1024*1024;
  assert.deepEqual((await r.run()).fileDelivery,{native:0,shared:1});
  const [{args}] = r.by('chat.send');
  assert.equal(args.attachments,undefined);
  const ref=JSON.parse(args.message.split('\n').at(-1));
  assert.equal(ref.sha256,sha256);
  assert.equal(ref.size,size);
  const copy=await fs.open(path.join(r.local,ref.path),'r');
  try {
    assert.equal((await copy.stat()).size,size);
    for (let i=0; i<105; i++) {
      const {bytesRead}=await copy.read(block,0,block.length,i*block.length);
      assert.equal(bytesRead,block.length);
      assert(block.equals(Buffer.alloc(block.length,i)));
    }
  } finally { await copy.close(); }
});

for (const [reason,alter] of Object.entries({
  'non-manager':r=>{r.p.canStageFiles=false;},
  'non-admin':r=>{r.link.grants=()=>false;},
  'gateway disabled':r=>{r.policy.attachments.enabled=false;},
  'config disabled':r=>{r.reply['config.get']=()=>({valid:true,config:{gateway:{uploads:{enabled:false}}},path:'/gateway/state/openclaw.json'});},
  'unapplied policy':r=>{const old=r.reply['config.get'];r.reply['config.get']=()=>({...old(),configRevisionHash:'next',appliedConfigHash:'current'});},
  'missing API':r=>{r.link.offers=m=>m!=='sessions.files.get';},
  'wrong agent':r=>{r.p.sessionKey='agent:other:chat';},
  'foreign root':r=>{r.reply['agents.files.list']=()=>({agentId:'bot',workspace:'/other/workspace-bot'});},
  'arbitrary folder':r=>{r.reply['agents.files.list']=()=>({agentId:'bot',workspace:'/gateway/state/private'});},
  'symlink':async r=>{await fs.rename(r.local,r.local+'-real');await fs.symlink(r.local+'-real',r.local);},
  'read only':r=>{const old=r.reply['sessions.describe'];r.reply['sessions.describe']=()=>({session:{...old().session,workspaceWriteDisabledReason:'locked'}});},
  'read-only permission':r=>{const old=r.reply['sessions.describe'];r.reply['sessions.describe']=()=>({session:{...old().session,permissionMode:'read-only'}});},
  'viewer':r=>{const old=r.reply['sessions.describe'];r.reply['sessions.describe']=()=>({session:{...old().session,sharingRole:'viewer'}});},
  'stale session':r=>{const old=r.reply['sessions.describe'];let n=0;r.reply['sessions.describe']=()=>({session:{...old().session,sessionId:'s'+ ++n}});},
  'bad nonce':r=>{const old=r.reply['sessions.files.get'];r.reply['sessions.files.get']=async a=>{const out=await old(a);out.file.content='not a match';return out;};},
  'wrong size':r=>{const old=r.reply['sessions.files.list'];r.reply['sessions.files.list']=async a=>{const out=await old(a);for(const e of out.browser.entries)e.size++;return out;};},
  'reconnected':r=>{const old=r.reply['sessions.files.get'];r.reply['sessions.files.get']=a=>{r.link.client={};return old(a);};},
  'bad checksum':r=>{r.p.attachments[0].sha256='wrong';},
})) test('no unverified workspace delivery: '+reason, async t=>{
  const r=await rig(t);
  await r.add('file.zip',Buffer.alloc(200));
  await alter(r);
  await assert.rejects(r.run(),e=>['too_large','attachment_refused','forbidden','bad_attachment'].includes(e.code));
  assert.equal(r.by('chat.send').length,0);
  assert.deepEqual(await fs.readdir(r.local),[]);
});

test('native metadata mismatch fails closed', async t=>{
  const r=await rig(t);
  const f=await r.add('file',Buffer.alloc(20));
  f.size--;
  await assert.rejects(r.run(),{code:'bad_attachment'});
  assert.equal(r.by('chat.send').length,0);
});

for (const [reason,reply] of Object.entries({denied:()=>{throw new Error('denied');},uncertain:()=>({})}))
  test('no retry or copy after '+reason+' chat.send', async t=>{
    const r=await rig(t);
    await r.add('file',Buffer.alloc(20));
    r.reply['chat.send']=reply;
    await assert.rejects(r.run(),reason==='denied'?/denied/:{code:'run_uncertain'});
    assert.equal(r.by('chat.send').length,1);
    assert.equal(r.by('config.get').length,0);
  });
