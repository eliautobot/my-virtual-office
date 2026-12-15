// Synthetic OpenClaw responses. Run with node --test; no running gateway or office needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LinkChat } from '../app/provider-layer/server/providers/openclaw/chat.js';
import { LinkTasks } from '../app/provider-layer/server/providers/openclaw/tasks.js';
import { RunTranslator } from '../app/provider-layer/server/providers/openclaw/translate.js';
import { fullMessages } from '../app/provider-layer/server/providers/openclaw/full-messages.js';

const marker = '\n...(truncated)...';
const table = '|Memory|Owner|Purpose|\n|---|---|---|\n|Personal|Agent|individua';
const first = 'A'.repeat(7998 - table.length) + '\n\n' + table;
const answer = first + 'l preferences|\n|Office|Team|Shared facts|\n\n## 8. Next\n\nThe final sentence. 📝';
const query = { sessionKey: 'agent:test:one', agentId: 'test', limit: 500, offset: 0, maxBytes: 1048576 };
const params = { agentKey: query.agentId, sessionKey: query.sessionKey, historyPage: { limit: 500 } };
const text = s => ({ type: 'text', text: s });
const row = (id, role, content, cut = true) => ({ role, timestamp: 123, content,
  __openclaw: { id, runId: 'run', seq: 9, ...(cut ? { truncated: true, reason: 'display-cap' } : {}) } });
const preview = (id = 'reply') => row(id, 'assistant', [text(first + marker)]);
const full = (id = 'reply', value = answer) => row(id, 'assistant', [text(value)], false);
const page = (...messages) => ({ sessionId: 'session-v1', messages, olderCursor: 'older' });
function fixture(history, get, reader = true) {
  const calls = [];
  const link = {
    offers: k => k === 'chat.history' || (reader && k === 'chat.message.get'),
    async request(method, args, opts) {
      calls.push({ method, args, opts });
      if (method === 'chat.history') return typeof history === 'function' ? history(args) : history;
      if (method === 'chat.message.get' && reader) return get(args);
      throw Error('unexpected RPC');
    }
  };
  return { chat: new LinkChat(link, { emit() {}, kind: 'openclaw' }), link, calls };
}

test('an 8k preview is hydrated before Markdown, media and step translation, preserving the page boundary', async () => {
  const reply = preview();
  reply.content.unshift(text('Earlier paragraph'), { type: 'image', artifactId: 'art', fileName: 'pic.png' });
  reply.usage = { input: 11, output: 22 };
  const stored = full();
  stored.content.unshift(text('Earlier paragraph'), { type: 'image', artifactId: 'other' });
  const h = page(row('u', 'user', 'question', false), row('call','assistant', [{type:'toolCall', id:'x', name:'read'}],false),
    { ...row('result','toolResult',[text('log' + marker)]), toolCallId:'x' }, reply);
  const { chat, calls } = fixture(h, () => ({ ok: true, message: stored }));
  const r = await chat.history(params);
  assert.deepEqual(calls.map(c => c.method), ['chat.history', 'chat.message.get']);
  assert.deepEqual(calls[0].args, query);
  assert.deepEqual(calls[1].args, { sessionKey: query.sessionKey, agentId: 'test', messageId: 'reply', sessionId:'session-v1' });
  assert.equal(r.messages.length, 2);
  const m = r.messages.at(-1);
  assert.equal(m.text, 'Earlier paragraph\n\n' + answer);
  assert.ok(!m.meta.historyPreview);
  assert.equal(m.meta.tokensOut, 22);
  assert.equal(m.meta.steps.length, 1);
  assert.equal(m.meta.media[0].ref.artifactId, 'art');
  assert.deepEqual(r.historyPage.next, { cursor: 'older', sid: 'session-v1', first: 'u' });
  assert.equal(reply.content.at(-1).text, first + marker);
});

test('normal replies, literal markers, tool logs and non-text caps are never re-read', async () => {
  const activity = preview('activity');
  activity.__openclaw.truncatedField = 'activity';
  const { chat, calls } = fixture(page(full('literal', first + marker), activity, row('tool','toolResult','log' + marker),
    row('no-text','assistant',[{type:'thinking', thinking:'details'}]), full('long',answer)));
  const [m] = (await chat.history(params)).messages;
  assert.equal(calls.length, 1);
  assert.ok(m.text.startsWith(first + marker) && m.text.endsWith(answer) && !m.meta.historyPreview);
});

test('long pasted input, mixed strings and a >100k reply survive; no alternate tool arguments are imported', async () => {
  const h = page(row('user','user','A'.repeat(8000)+marker),preview());
  const large = answer + 'b'.repeat(120000);
  const { chat } = fixture(h, ({messageId:id})=>({ok:true, message:id==='user' ?
    row(id,'user',[text('A'.repeat(9000))],false) : { ...full(),content:[text(large),{type:'toolCall',id:'bad',name:'read'}] }}));
  const [u, a] = (await chat.history(params)).messages;
  assert.equal(u.text, 'A'.repeat(9000));
  assert.equal(a.text,large);
  assert.ok(!a.meta.steps);
});

test('reset and overlapping rows are handled before expansion, including older offset pages', async () => {
  const h = { ...page(preview('old'),preview('seen')), olderCursor: undefined, hasMore:true, nextOffset:32 };
  const { chat,calls } = fixture(h, ({messageId}) => ({ok:true,message:full(messageId)}));
  const args = { ...params, historyPage:{limit:160, before:{offset:16,first:'seen',sid:'session-v1'}} };
  const r = await chat.history(args);
  assert.deepEqual(r.historyPage.next, {offset:32,first:'old',sid:'session-v1'});
  assert.equal(r.messages[0].text,answer);
  assert.equal(calls.length,2);
  assert.equal(calls[1].args.messageId,'old');
  h.windowReset = true;
  assert.ok((await chat.history(args)).historyPage.reset);
  assert.equal(calls.length,3);
});

test('oversize stand-ins use only their own normalized row', async () => {
  const m=preview();
  m.__openclaw.reason='oversized';
  m.content=[text('[chat.history omitted: message too large]')];
  const {chat}=fixture(page(m),()=>({ok:true,message:full()}));
  assert.equal((await chat.history(params)).messages[0].text,answer);
});

test('unavailable, denied, wrong role/id/run/sequence, divergent text and still-capped replies do not replace the preview', async () => {
  const good = full();
  for (const get of [
    () => { throw Error('timeout'); }, () => ({ok:false, unavailableReason:'not_visible', message:good}),
    () => ({ok:false, unavailableReason:'oversized'}), () => ({}),
    ...[full('wrong'), {...good, role:'user'}, {...good,__openclaw:{...good.__openclaw,runId:'wrong'}},
      {...good,__openclaw:{...good.__openclaw,seq:2}}, full('reply','another answer'), preview()
    ].map(message => () => ({ok:true,message}))
  ]) {
    const { chat,calls }=fixture(page(preview()), get);
    const [m]=(await chat.history(params)).messages;
    assert.equal(m.text,first + marker);
    assert.ok(m.meta.historyPreview);
    assert.equal(calls.length,2,'no history fallback after a failed or denied lookup');
  }
});

test('one failure does not spoil other entries and simultaneous reads are bounded and ordered', async () => {
  const rows = Array.from({length:13},(_,i)=>preview(String(i)));
  let active=0, max=0;
  const {link,calls}=fixture(null,async ({messageId:id})=>{
    max=Math.max(max,++active);
    await new Promise(r=>setTimeout(r,2+Number(id)%3));
    --active;
    return id==='3' ? {ok:false,unavailableReason:'not_found'} : {ok:true,message:full(id,answer + id)};
  });
  const result=await fullMessages(link,query,page(...rows));
  assert.equal(max,4);
  assert.equal(calls[0].args.messageId,'12');
  assert.equal(calls.length,13);
  result.forEach((m,i)=>assert.equal(m.content[0].text, i===3 ? first+marker : answer+i));
});

test('an old gateway gets one bounded history retry, never a different session or a new page position', async () => {
  for(const rotated of [false,true]) {
    const { chat,calls }=fixture(q=>q.maxChars ? {...page(full()),sessionId:rotated?'new':'session-v1',olderCursor:'wrong'} : page(preview()), null,false);
    const r=await chat.history(params);
    assert.equal(r.messages[0].text,rotated ? first+marker : answer);
    assert.equal(r.historyPage.next.cursor,'older');
    assert.equal(calls.length,2);
    assert.ok(calls.every(c=>c.method==='chat.history'));
    assert.equal(calls[1].args.maxBytes,query.maxBytes);
  }
});

test('a flagged final frame cannot downgrade a matching stream; legitimate revisions win',()=>{
  for (const [final,expected] of [[preview(),answer],[full('edited',first+marker),first+marker],[full('edited','shorter'), 'shorter']]) {
    const events=[], tr=new RunTranslator({emit:e=>events.push(e)});
    tr.feed({event:'chat',payload:{state:'delta',deltaText:answer}});
    tr.feed({event:'chat',payload:{state:'final',message:final}});
    assert.equal(events.at(-1).text,expected);
  }
});

test('live repair matches exact run and preview; reconnect cannot take a newer run’s answer',async()=>{
  const other=preview('other'); other.__openclaw.runId='other';
  const {chat,calls}=fixture(page(preview(),other),()=>({ok:true,message:full()}));
  const end={type:'run.end',status:'ok',text:first+marker};
  assert.equal((await chat.withMedia('key',['run'],end,'test')).text,answer);
  assert.equal(calls[1].args.messageId,'reply');
  assert.equal(calls[1].args.agentId,'test');
  for(const [ids,value] of [[['run'],answer],[['run'],'edited'],[['other-run'],end.text]]) {
    assert.equal((await chat.withMedia('key',ids,{...end,text:value},'test')).text,value);
  }
  assert.equal(calls.filter(c=>c.method==='chat.message.get').length,1);
  const events=[];
  const r={key:'key',agentId:'test',tr:new RunTranslator({emit:e=>events.push(e)})};
  chat.runs.set('run',r);
  await chat.reconcile('run',r);
  assert.equal(events.at(-1).text,answer);
  assert.equal(calls.at(-1).args.messageId,'reply');
});

test('a child chat uses the authorized child session, not the parent', async()=>{
  const {link,calls}=fixture(page(preview()),()=>({ok:true,message:full()}));
  const tasks=Object.create(LinkTasks.prototype);
  tasks.link=link;
  tasks.mine=async()=>({source:'session',childSessionKey:'child',agentId:'helper'});
  const {messages}=await tasks.history({sessionKey:'parent'});
  assert.equal(messages[0].text,answer);
  assert.ok(calls.every(c=>c.args.sessionKey==='child'&&c.args.agentId==='helper'));
});
