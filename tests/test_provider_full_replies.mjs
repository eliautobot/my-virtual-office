// No local server, credentials or vendor calls. Exercise actual translators, bus, chat, SQLite and body decoders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { Transcripts, mergeHistory } from '../app/provider-layer/server/chat/transcript.js';
import { PAGE_BYTES, pageMessages } from '../app/provider-layer/server/chat/history-pages.js';
import { LIVE_BYTES, liveText } from '../app/provider-layer/server/chat/reply-text.js';
import { EventBus, normalize, TEXT_MAX } from '../app/provider-layer/server/providers/bus.js';
import { RunTranslator as OpenClaw } from '../app/provider-layer/server/providers/openclaw/translate.js';
import { RunTranslator as Hermes, historyOf as hermesHistory } from '../app/provider-layer/server/providers/hermes/translate.js';
import { LinkChat as HermesChat } from '../app/provider-layer/server/providers/hermes/chat.js';
import { RunTranslator as Codex, historyOf as codexHistory } from '../app/provider-layer/server/providers/codex/translate.js';
import { Turn as Claude } from '../app/provider-layer/server/providers/claude-code/turn.js';
import { OfficeBridge } from '../app/provider-layer/server/office-bridge.mjs';
import models from '../app/provider-layer/server/providers/models.js';

const answer = 'x'.repeat(TEXT_MAX - 1) + '💡' + 'A paragraph of text.\n\n'.repeat(10000) +
  '|Name|Detail|\n|---|---|\n|A|First|\n|B|Second|\n\n## 8. Done\n\nEnd of the answer. ✓';
const P = { account: { id: 7 } };
const same = (actual, expected) => {
  assert.equal(actual?.length, expected.length);
  assert.ok(actual === expected, 'text changed');
};

function setup(t, kind) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE chat_messages(id INTEGER PRIMARY KEY, world_id, account_id, agent_id, session_id, role, text, run_id, status, meta_json, ts); CREATE TABLE chat_sessions(id, world_id, deleted); CREATE VIRTUAL TABLE chat_messages_fts USING fts5(text)');
  const transcripts = new Transcripts({ db, worldId: 4 });
  const bus = new EventBus(), frames = [], errors = [];
  bus.log = { error: (...args) => errors.push(args) };
  const chat = new Chat({ agents: { get: id => ({ id, enabled: true, key: 'test', connectionId: 4 }), canUse: () => true },
    sessions: { get: () => ({ id: 2, agentId: 1, key: 'session' }), touch() {} }, bus, transcripts,
    send: (id, frame) => frames.push({ id, frame }) });
  chat.runs.set('run', { accountId: 7, agentId: 1, sessionId: 2, seq: 0, kind, partial: '', thinking: '', events: [], approvals: new Map() });
  const emit = e => bus.emit({ ...e, kind, runId: 'run', agentKey: 'test', sessionKey: 'session', connectionId: '4' });
  chat.linkOf = () => ({});
  chat.call = async () => { throw Error('offline'); };
  t.after(() => assert.deepEqual(errors, []));
  return { chat, transcripts, frames, emit, bus };
}

for (const kind of ['openclaw', 'hermes', 'codex', 'claude-code', 'office', 'future-provider']) {
  test(kind + ': a long burst survives streaming, reconnect, final, offline mirror and reload', async t => {
    const { emit, frames, chat, transcripts, bus } = setup(t, kind);
    let finish;
    if (kind === 'openclaw') {
      const tr = new OpenClaw({ emit });
      tr.feed({ event: 'chat', payload: { state: 'delta', deltaText: answer } });
      finish = () => tr.feed({ event: 'chat', payload: { state: 'final', message: { role: 'assistant', content: answer } } });
    } else if (kind === 'hermes') {
      const tr = new Hermes({ emit });
      tr.feed({ type: 'message.delta', payload: { text: answer } });
      finish = () => tr.feed({ type: 'message.complete', payload: { text: answer } });
    } else if (kind === 'codex') {
      const tr = new Codex({ emit });
      tr.feed('item/agentMessage/delta', { itemId: 'a', delta: answer });
      finish = () => tr.feed('turn/completed', { turn: { status: 'completed' } });
    } else if (kind === 'claude-code') {
      const tr = new Claude({ models: { default: 'test', models: [{ id: 'test' }] } }, { sessionKey: '@new' }, emit, () => {});
      tr.accept({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer } } });
      tr.accept({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } });
      finish = () => tr.accept({ type: 'result', subtype: 'success', result: answer });
    } else if (kind === 'office') {
      const bridge = Object.assign(Object.create(OfficeBridge.prototype), { bus, runs: new Map([['run',
        { agentKey: 'test', connectionId: '4', sessionKey: 'session' }]]) });
      bridge.onRunEvent('run', { type: 'run.delta', text: answer });
      finish = () => bridge.onRunEvent('run', { type: 'run.end', status: 'ok', text: answer });
    } else {
      emit({ type: 'run.delta', text: answer });
      finish = () => emit({ type: 'run.end', status: 'ok' }); // delta-only provider
    }
    let joined = '';
    for (const { id, frame: { delta } } of frames) {
      assert.equal(id, 7);
      if (!delta?.text) continue;
      assert.equal(delta.at, joined.length);
      assert.ok(delta.text.length <= TEXT_MAX && delta.text.isWellFormed());
      joined += delta.text;
    }
    same(joined, answer);
    same(chat.events(P, 'run').partial, answer);
    assert.throws(() => chat.events({ account: { id: 9 } }, 'run'), { status: 404 });
    finish();
    const end = chat.events(P, 'run').events.at(-1).event;
    assert.equal(end.type, 'run.end');
    same(end.text, answer);
    const response = await chat.history(P, 1, 2, { limit: 500 });
    assert.equal(response.historySource, 'mirror');
    assert.equal(response.messages.length, 1);
    same(response.messages[0].text, answer);
    const [saved] = transcripts.read(7, 1, 2);
    same(saved.text, answer);
    assert.equal(mergeHistory([{ role: 'assistant', text: answer }], [saved]).length, 1);
    same(transcripts.update(7, 2, saved.id, { text: answer + '!' }).text, answer + '!');
  });
}

test('Claude Code: an incomplete stream can finish in the SDK result; output limits stay visible', t => {
  const { emit, transcripts } = setup(t, 'claude-code');
  const tr = new Claude({ models: { default: 'test', models: [{ id: 'test' }] } }, { sessionKey: '@new' }, emit, () => {});
  tr.delta(answer.slice(0, 8000));
  tr.accept({ type: 'result', subtype: 'success', result: answer, stop_reason: 'max_tokens' });
  const [row] = transcripts.read(7, 1, 2);
  same(row.text, answer);
  assert.equal(row.meta.historyPreview, 'limit');
});

test('replacement replaces once; shortened finals win; tool caps and private field filtering still hold', t => {
  const { chat, emit, frames } = setup(t, 'codex');
  emit({ type: 'run.delta', text: 'discard this' });
  emit({ type: 'run.delta', text: answer, replace: true, secret: 'test' });
  assert.equal(frames.filter(x => x.frame.delta?.replace).length, 1);
  assert.ok(frames.every(x => !('secret' in x.frame)));
  same(chat.events(P, 'run').partial, answer);
  emit({ type: 'run.end', status: 'ok', text: 'edited' });
  assert.equal(chat.events(P, 'run').events.at(-1).event.text, 'edited');
  const e = normalize({ type: 'tool.update', toolId: 'step-1', runId: 'run', kind: 'hermes', connectionId: '4', text: answer });
  assert.equal(e.text.length, TEXT_MAX);
});

test('a stopped run preserves what was actually written and a steered turn is not duplicated', t => {
  for (const steered of [false, true]) {
    const { emit, transcripts } = setup(t, 'hermes');
    emit({ type: 'run.delta', text: answer });
    emit({ type: 'run.end', status: steered ? 'ok' : 'stopped', steered });
    const rows = transcripts.read(7, 1, 2);
    if (steered) assert.equal(rows.length, 0);
    else same(rows[0].text, answer);
  }
});

test('live safety budget never breaks a code point, never silently marks a preview complete', t => {
  const { transcripts, emit } = setup(t, 'office');
  const s = 'x'.repeat(LIVE_BYTES - 1) + '🌄';
  const preview = liveText(s);
  assert.equal(preview.length, LIVE_BYTES - 1);
  emit({ type: 'run.end', status: 'ok', text: s, thinking: 'x'.repeat(5000) });
  const [row] = transcripts.read(7, 1, 2);
  assert.equal(row.meta.historyPreview, 'oversized');
  same(row.text, preview);
});

test('native history and SQLite pages budget complete messages rather than cutting their tails', t => {
  const { transcripts } = setup(t, 'codex');
  const data = Array.from({ length: 13 }, (_, i) => ({ role: 'assistant', text: 'é'.repeat(Math.floor(PAGE_BYTES / 11)) + i }));
  for (const m of data) transcripts.append(7, 1, 2, m);
  for (const read of [p => pageMessages(data, p), p => transcripts.page(7, 1, 2, p)]) {
    let before, all = [], calls = 0;
    do {
      const r = read({ limit: 500, before });
      assert.ok(r.messages.length > 0 && r.messages.length <= 5);
      all = r.messages.concat(all);
      before = r.historyPage.next;
      assert.ok(++calls <= 4);
    } while (before);
    assert.equal(all.length, data.length);
    all.forEach((m,i) => same(m.text, data[i].text));
  }
});

test('Hermes reconciles only an explicitly shortened row with the matching live session and visible prefix', async () => {
  const cut = answer.slice(0, 8000);
  for (const [id, sid, text, ok] of [[12, 'live', answer, true], [13, 'live', answer, false],
    [12, 'other', answer, false], [12, 'live', 'another answer', false]]) {
    const rows = [{ id: 12, role: 'assistant', content: cut, truncated: true }];
    const h = Object.assign(Object.create(HermesChat.prototype), {
      renamed: new Map(), turns: new Map(), runs: new Map(), foreign: new Map(), usage: new Map(), todos: new Map(),
      liveFor: async () => 'live', link: { rest: async () => ({ messages: rows }), request: async () =>
        ({ session_id: sid, messages: [{ role: 'assistant', row_id: id, text }] }) } });
    const r = await h.history({ agentKey: 'test', sessionKey: 'thread' });
    assert.equal(r.messages.length, 1);
    const [m] = r.messages;
    same(m.text, ok ? answer : cut);
    same(m.meta.parts[0].text, m.text);
    assert.equal(!!m.meta.historyPreview, !ok);
  }
});

test('native histories distinguish explicit provider limits from text that happens to contain a marker', () => {
  const text = 'Literal ...(truncated)...';
  for (const finish_reason of ['length', 'stop']) {
    const h = hermesHistory([{ role: 'assistant', content: text, finish_reason }]);
    const c = codexHistory([{ id: 'turn', items: [{ type: 'agentMessage', text, finish_reason }] }]);
    for (const [m] of [h, c]) {
      assert.equal(m.text, text);
      assert.equal(m.meta.historyPreview, finish_reason === 'length' ? 'limit' : undefined);
    }
  }
});

// In-process response streams exercise each decoder without opening a socket or contacting a provider.
for (const provider of ['openai','openrouter','google','anthropic','custom']) {
  test(provider + ': JSON, stream and JSON fallback all preserve the same complete answer', async t => {
    const anthropic = provider === 'anthropic';
    const json = anthropic ? { content: [{ type: 'text', text: answer }], stop_reason: 'end_turn' } :
      { choices: [{ message: { content: answer }, finish_reason: 'stop' }] };
    const chunks = [answer.slice(0, 120000), answer.slice(120000)].map(text => anthropic ?
      { type: 'content_block_delta', delta: { type: 'text_delta', text } } : { choices: [{delta:{content:text}}] });
    chunks.push(anthropic ? { type: 'message_delta', delta: { stop_reason: 'end_turn' } } : { choices: [{ finish_reason: 'stop' }] });
    let sse = false;
    t.mock.method(https, 'request', (_url, _opts, cb) => {
      const req = new EventEmitter();
      req.write = () => {};
      req.destroy = () => {};
      req.end = () => {
        const data = sse ? chunks.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') : JSON.stringify(json);
        const bytes = Buffer.from(data);
        const res = Readable.from([bytes.subarray(0, 4016), bytes.subarray(4016)]);
        res.statusCode = 200;
        res.headers = { 'content-type': sse ? 'text/event-stream' : 'application/json' };
        cb(res);
      };
      return req;
    });
    for (const mode of ['json', 'stream', 'fallback']) {
      sse = mode === 'stream';
      const deltas = [];
      const r = await models.complete({ user: 'hello', stream: mode !== 'json', secrets: { apiKey: 'fake' },
        config: { provider, baseUrl: 'https://custom.invalid/v1', model: 'test-model' } },
        { delta: e => deltas.push(e.text) });
      same(r.text, answer);
      assert.equal(r.finish, anthropic ? 'end_turn' : 'stop');
      if (mode !== 'json') same(deltas.join(''), answer);
    }
  });
}

test('a watched session gets all frames at the right offsets, including replacements', t => {
  const { chat, bus, frames } = setup(t, 'openclaw');
  chat.watchers.set('4|session', new Map([[7, { agentId: 1, sessionId: 2, until: Date.now() + 30000 }]]));
  const frame = { kind: 'openclaw', connectionId: '4', sessionKey: 'session', type: 'run.delta', runId: 'foreign' };
  bus.emit({...frame, text:'draft'});
  bus.emit({...frame, text:answer, replace:true});
  let current = '';
  for (const { id, frame: f } of frames) {
    assert.equal(id,7);
    assert.ok(f.observed);
    if (f.delta.replace) current = '';
    assert.equal(f.delta.at, current.length);
    current += f.delta.text;
  }
  same(current,answer);
});

test('task view preserves long messages and explicitly flags unavailable provider text', async t => {
  const {chat} = setup(t,'openclaw');
  chat.managed = () => ({ a:{ id:1 }, at:{agentKey:'a', sessionKey:'s'} });
  chat.call = async () => ({messages:[{role:'assistant', text:answer},
    {role:'assistant',text:'preview',meta:{historyPreview:'provider'}}]});
  const {messages} = await chat.taskHistory(P,1,2,'test');
  same(messages[0].text,answer);
  assert.ok(!messages[0].preview && messages[1].preview);
});
