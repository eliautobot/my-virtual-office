// Credential-free contract tests. No optional npm package is needed for these tests.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createClaudeAdapter } from '../app/provider-layer/server/providers/claude-code/adapter.js';
import { blocksOf, checkAccount, eligible, modelsOf, runtimeError, workspace } from '../app/provider-layer/server/providers/claude-code/runtime.js';
import { Turn } from '../app/provider-layer/server/providers/claude-code/turn.js';
import { validateManifest } from '../app/provider-layer/server/providers/manifest.js';
import { normalize } from '../app/provider-layer/server/providers/bus.js';

const key = 'unit-test-key-123', args = { connectionId: '21', secrets:{apiKey:key}, config: {access:'edit'} };
function dir(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-unit-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  return tmp;
}
const manifest = createClaudeAdapter().manifest;
test('Claude Code is a live, manager-run, host-only agent provider with one sealed secret', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.ok(manifest.live && manifest.managerRuns && manifest.capabilities.sessions);
  assert.equal(manifest.connectionKind, 'host-process');
  assert.deepEqual(manifest.fields.filter(f=>f.type==='secret').map(f=>f.key), ['apiKey']);
  assert.ok(!manifest.fields.some(f=>['binary','endpoint','env','args'].includes(f.key)));
});
test('Model discovery fails closed on rejected keys, non-JSON, rate limits and empty catalogs; no prompt or redirect', async t => {
  for (const [status,body,code] of [[401,key,'bad_credentials'],[403,key,'bad_credentials'],[429,'','catalog_unavailable'],[200,key,'catalog_unavailable'],[200,'{}','no_models'],[200,'{"data":[{"id":"claude-1"}]}',null]]) {
    let hit;
    const stub = t.mock.method(globalThis,'fetch',async (url,o)=>{hit={url,o};return new Response(body,{status});});
    const promise = checkAccount(key,new AbortController().signal);
    if (code) await assert.rejects(promise,e=>e.code===code&&!e.message.includes(key));
    else assert.equal((await promise)[0].id,'claude-1');
    assert.equal(hit.url,'https://api.anthropic.com/v1/models?limit=100');
    assert.equal(hit.o.redirect,'error');
    assert.equal(hit.o.headers['x-api-key'],key);
    assert.ok(!hit.o.body);
    stub.mock.restore();
  }
});
test('Absent or broken SDK stays disconnected with an actionable, secret-free reason', async () => {
  for (const e of [runtimeError(),new Error('private '+key)]) {
    const emitted = [], a = createClaudeAdapter({runtime:async()=>{throw e;}});
    a.attach({emit:v=>emitted.push(normalize(v))});
    const s = await a.test(args);
    assert.equal(s.ok,false); assert.equal(s.state,'error'); assert.ok(s.fix);
    assert.deepEqual(emitted.map(e=>e.state),['connecting','error']);
    assert.ok(!JSON.stringify([emitted,s]).includes(key));
    assert.equal(a.status(args).state,'error');
    a.shutdown();
  }
});
test('Private homes are distinct, no ambient credentials; relative, hidden and escaping file paths refused',async t=>{
  const base = dir(t), root = path.join(base,'data','agent-data');
  const w = await workspace(args,root), w2 = await workspace({...args,connectionId:'22'},root);
  assert.notEqual(w.env.CLAUDE_CONFIG_DIR,w2.env.CLAUDE_CONFIG_DIR);
  assert.equal(w.env.ANTHROPIC_BASE_URL,undefined);
  assert.equal(w.env.CLAUDE_CODE_OAUTH_TOKEN,undefined);
  assert.equal(w.env.VO_PL_SECRET_FILE,undefined);
  const out = path.join(base,'outside');fs.mkdirSync(out);
  fs.symlinkSync(out,path.join(w.cwd,'escape'),'dir');
  for(const file_path of ['../x','escape/x','.claude/settings.json','.env',path.join(w2.cwd,'x'),path.join(out,'x')])
    assert.ok(!await eligible(w,'Write',{file_path}));
  assert.ok(!await eligible(w,'Bash',{command:'test'}));
  assert.ok(!await eligible(w,'Glob',{pattern:'../*'}));
  assert.ok(await eligible(w,'Write',{file_path:'hello.md'}));
  for(const folder of ['relative',base,path.dirname(root),root]) await assert.rejects(workspace({...args,config:{access:'read',folder}},root),{code:'bad_workspace'});
  const chat = await workspace({...args,config:{access:'chat',folder:out}},root);
  assert.notEqual(chat.cwd,out); assert.deepEqual(chat.tools,[]);
});
test('Attachments become typed content, never server paths; unsupported or oversized attachments fail before a turn',async t=>{
  const folder = dir(t), file = path.join(folder,'attachment');
  fs.writeFileSync(file,'abc');
  const files = ['text/plain','image/png','application/pdf'].map(mime=>({mime,path:file,name:'example'}));
  const b = await blocksOf({input:'check this',attachments:files});
  assert.deepEqual(b.map(x=>x.type),['text','image','document','text']);
  assert.ok(!JSON.stringify(b).includes(folder));
  assert.equal(b[1].source.data,'YWJj');
  await assert.rejects(blocksOf({attachments:[{mime:'video/mp4'}]}),{code:'unsupported_file'});
  fs.truncateSync(file,250001);
  await assert.rejects(blocksOf({attachments:[files[0]]}),{code:'attachment_size'});
});
test('With file access any file goes into a folder of the connection; reading there is allowed, writing is not',async t=>{
  const base = dir(t), root = path.join(base,'data','agent-data'), project = path.join(base,'project'), file = path.join(base,'a');
  fs.mkdirSync(project); fs.writeFileSync(file,Buffer.from([80,75,0,1]));
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  for (const access of ['read','edit']) {
    const w = await workspace({...args,config:{access,folder:project}},root);
    const b = await blocksOf({input:'look',canStageFiles:true,attachments:[{mime:'application/zip',path:file,name:'plans.zip',size:4,sha256}]},w);
    const at = JSON.parse(b[0].text.split('\n').find(l=>l.startsWith('{'))).path;
    assert.ok(at.startsWith(w.inbox+path.sep)); assert.deepEqual(fs.readFileSync(at),fs.readFileSync(file));
    assert.match(b[0].text,/cannot open archives/); assert.deepEqual(fs.readdirSync(project),[]);
    assert.ok(await eligible(w,'Read',{file_path:at}));
    for (const name of ['Write','Edit']) assert.ok(!await eligible(w,name,{file_path:at}));
    await assert.rejects(blocksOf({attachments:[{mime:'application/zip',path:file,name:'plans.zip'}]},w),{code:'unsupported_file'});   // someone who may not manage it
  }
  const chat = await workspace({...args,config:{access:'chat'}},root);
  assert.equal(chat.inbox,null);
  await assert.rejects(blocksOf({canStageFiles:true,attachments:[{mime:'application/zip',path:file,name:'plans.zip'}]},chat),e=>e.code==='unsupported_file'&&/plans\.zip/.test(e.message));
});
const models = modelsOf({models:[{value:'sonnet',resolvedModel:'claude-1',supportedEffortLevels:['high']},{value:'other',resolvedModel:'claude-2'}]},[{id:'claude-1'}]);
const req = {sessionKey:'@new',model:'sonnet',effort:'high'};
test('Disallowed models, wrong session keys or unoffered effort levels are not sent to the runtime',()=>{
  assert.equal(models.models.length,1);
  for(const p of [{sessionKey:'other-session'},{model:'not-offered'},{effort:'max'}])
    assert.throws(()=>new Turn({models},{...req,...p},()=>{},()=>{}),/Choose|new Claude/);
});
test('Decline oversized tools, block blanket grants, end unanswered requests when stopped, ignore late completion',async t=>{
  const work = await workspace(args,path.join(dir(t),'data','agent-data'));
  const events=[], turn = new Turn({work,models},req,e=>events.push(e),()=>{});
  assert.equal((await turn.ask('Write',{file_path:'x',content:'x'.repeat(4000)})).behavior,'deny');
  const asked = turn.ask('Write',{file_path:'x',content:'A'});
  while (!events.length) await new Promise(r=>setTimeout(r,5));
  const approvalId = events[0].approvalId;
  assert.throws(()=>turn.approve({approvalId,approved:true,decision:'allow-always'}),{code:'bad_approval'});
  turn.finish('stopped');turn.finish('ok');
  assert.equal((await asked).behavior,'deny');
  assert.deepEqual(events.map(x=>x.type),['approval.requested','approval.resolved','run.end']);
  assert.throws(()=>turn.approve({approvalId,approved:true}),{code:'bad_approval'});
});
test('Do not publish hidden reasoning or private SDK errors; count streamed and snapshot text once',()=>{
  const events=[], turn=new Turn({models},req,e=>events.push(e),()=>{});
  turn.accept({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:key}}});
  turn.accept({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'part'}}});
  turn.accept({type:'assistant',message:{content:[{type:'text',text:'partial'}]}});
  turn.accept({type:'assistant',error:'authentication_failed',message:{content:[{type:'text',text:key}]}});
  turn.accept({type:'result',subtype:'error_during_execution',errors:[key],result:key});
  assert.equal(events.at(-1).text,'partial');assert.equal(events.at(-1).status,'error');
  assert.ok(!JSON.stringify(events).includes(key));
});
