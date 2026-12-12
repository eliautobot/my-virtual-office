// Synthetic transcripts only. No provider credentials or running office needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { Transcripts, mergeHistory } from '../app/provider-layer/server/chat/transcript.js';
import { LinkChat as OpenClaw } from '../app/provider-layer/server/providers/openclaw/chat.js';
import { LinkChat as Hermes } from '../app/provider-layer/server/providers/hermes/chat.js';
import { CodexChat } from '../app/provider-layer/server/providers/codex/chat.js';

const P = { account: { id: 7 } };
const raw = i => ({ id: i + 1, role: i % 2 ? 'assistant' : 'user', timestamp: 1700000000 + i, content: 'row ' + i, __openclaw: { id: 'id-' + i } });
const rows = n => Array.from({ length: n }, (_, i) => raw(i));
const plain = n => rows(n).map(({ role, content, timestamp }) => ({ role, text: content, ts: timestamp }));
function office(call, transcripts = { read: () => [] }) {
  const c = new Chat({ agents: { get: id => ({ enabled: true, id, key: 'agent', connectionId: 9 }), canUse: p => p.account.id !== 99 },
    sessions: { get: (account, id) => ({ id, agentId: 1, key: 'session' + id }) }, bus: { on() {} }, transcripts });
  c.linkOf = () => ({});
  c.call = (link, method, args) => { assert.equal(method, 'history'); return call(args); };
  return c;
}
async function walk(c, n, append = () => {}) {
  let before = null, seen = [], pages = 0;
  do {
    const limit = pages ? 160 : 500;
    const r = await c.history(P, 1, 2, { limit, before });
    assert.ok(r.messages.length <= limit);
    seen = r.messages.concat(seen);
    before = r.before;
    if (!pages++) append();
    assert.ok(pages < 100, 'continuation must make progress');
  } while (before);
  assert.equal(seen.length, n);
  assert.equal(new Set(seen.map(m => m.historyKey)).size, n);
  assert.deepEqual(seen.map(m => m.text), plain(n).map(m => m.text));
  return pages;
}
for (const mode of ['cursor', 'offset']) test('OpenClaw: byte-limited ' + mode + ' pages, including a new reply', async () => {
  const data = rows(1234);
  const adapter = Object.create(OpenClaw.prototype);
  let cards = 0;
  adapter.link = { offers: k => k === 'progressCard.get', request: async (method, args) => {
    if (method === 'progressCard.get') { cards++; return null; }
    assert.equal(method, 'chat.history');
    assert.ok(!('cursor' in args && 'offset' in args));
    if (mode === 'cursor' && args.cursor) assert.equal(typeof args.cursor, 'string');
    const end = args.cursor ? Number(args.cursor.slice(2)) : data.length - args.offset;
    const start = Math.max(0, end - Math.min(73, args.limit));
    return { messages: data.slice(start, end), sessionId: 'test', hasMore: start > 0, nextOffset: data.length - start,
      ...(mode === 'cursor' && start ? { olderCursor: 'p:' + start } : {}) };
  } };
  const n = await walk(office(p => adapter.history(p)), data.length, () => data.push(raw(1234), raw(1235)));
  assert.equal(cards, 1); assert.ok(n > 10);
});
test('OpenClaw: reset, repeated cursors and provider failure do not insert a second tail', async () => {
  const adapter = Object.create(OpenClaw.prototype);
  let response = { messages: rows(6), olderCursor: 'one', sessionId: 'x' };
  adapter.link = { offers: () => false, request: async () => response };
  const c = office(p => adapter.history(p));
  const { before } = await c.history(P, 1, 2, { limit: 9 });
  await assert.rejects(c.history(P, 1, 2, { before }), { code: 'history_changed' });
  response = { windowReset: true, messages: [] };
  await assert.rejects(c.history(P, 1, 2, { before }), { code: 'history_changed' });
  adapter.link.request = async () => { throw new Error('offline'); };
  await assert.rejects(c.history(P, 1, 2, { before }), /offline/);
});
test('Codex thread/read: preceding the formerly last 600 rows', async () => {
  const turns = Array.from({ length: 813 }, (_, i) => ({ id: 't' + i, items: [
    { type: 'userMessage', content: [{ type: 'text', text: 'row ' + (i * 2) }] },
    { type: 'agentMessage', text: 'row ' + (i * 2 + 1) }] }));
  const adapter = Object.assign(Object.create(CodexChat.prototype), {
    threadInfo: new Map(), plans: new Map(), usage: new Map(), runs: new Map(),
    link: { request: async m => m === 'thread/read' ? { thread: { turns } } : {} } });
  await walk(office(p => adapter.history(p)), 1626);
});
test('Hermes: hidden provider rows never count as a visible message', async () => {
  const data = rows(1470);
  data.splice(50, 0, { role: 'assistant', content: 'not displayed', display_kind: 'hidden' });
  const adapter = Object.assign(Object.create(Hermes.prototype), {
    renamed: new Map(), turns: new Map(), runs: new Map(), foreign: new Map(), usage: new Map(), todos: new Map(),
    link: { rest: async () => ({ messages: data }) } });
  await walk(office(p => adapter.history(p)), 1470);
});
test('generic history: appends, identical text, stale anchors, scope, old API and live state', async () => {
  const data = plain(1937);
  const c = office(async () => ({ messages: data, authoritative: true, usage: { used: 12 } }));
  c.runs.set('live1', { sessionId: 2, accountId: 7 });
  await walk(c, data.length, () => data.push(...plain(2)));
  const j = await c.history(P, 1, 2, { limit: 999999 });
  assert.equal(j.messages.length, 500); assert.equal(j.live, 'live1'); assert.equal(j.usage.used, 12);
  assert.equal((await c.history(P, 1, 2)).messages.length, data.length);
  const opts = { before: j.before };
  await assert.rejects(c.history({ account: { id: 99 } }, 1, 2, opts), { status: 404 });
  await assert.rejects(c.history({ account: { id: 10 } }, 1, 2, opts), { status: 409 });
  await assert.rejects(c.history(P, 1, 3, opts), { status: 409 });
  data.splice(10, 1);
  await assert.rejects(c.history(P, 1, 2, opts), { status: 409 });
  assert.equal(mergeHistory(plain(2), [...plain(2), ...plain(2)]).length, 4);
});
test('SQLite-only chats: stable paging past 5000 without duplicates or foreign rows', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE chat_messages(id INTEGER PRIMARY KEY, world_id, account_id, agent_id, session_id, role, text, run_id, status, meta_json, ts); CREATE TABLE chat_sessions(id, world_id, deleted); CREATE VIRTUAL TABLE chat_messages_fts USING fts5(text)");
  const t = new Transcripts({ db, worldId: 3 });
  const add = db.prepare('INSERT INTO chat_messages(world_id,account_id,agent_id,session_id,role,text,ts) VALUES (3,?,1,2,?,?,?)');
  for (const m of plain(5217)) add.run(7, m.role, m.text, m.ts);
  add.run(9, 'user', 'private', 42);
  const c = office(async () => { throw new Error('not connected'); }, t);
  await walk(c, 5217, () => add.run(7, 'user', 'new', 1));
  db.close();
});
