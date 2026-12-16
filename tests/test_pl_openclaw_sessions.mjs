// Offline adapter → service → in-memory SQLite contracts. No provider, gateway, office or account required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { Sessions } from '../app/provider-layer/server/chat/sessions.js';
import { LinkChat } from '../app/provider-layer/server/providers/openclaw/chat.js';

const P = { account: { id: 2 } }, other = { account: { id: 3 } };
const key = 'agent:alpha:one', old = 'agent:alpha:old', alien = 'agent:beta:one';
function row(key, label = 'Native') {
  return { key, label, updatedAt: 100, agentId: 'alpha', sessionId: 'sid', lifecycleRevision: 'v1' };
}
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE chat_sessions (id INTEGER PRIMARY KEY, world_id TEXT, agent_id INTEGER, account_id INTEGER, native_key TEXT, label TEXT, created INTEGER, updated INTEGER, deleted INTEGER, kind TEXT, model TEXT, effort TEXT, mode TEXT, project_id INTEGER, pinned INTEGER DEFAULT 0)');
  const sessions = new Sessions({ db, worldId: 'w' });
  const a = { id: 4, connectionId: 7, enabled: true, key: 'oc1', nativeId: 'alpha' };
  const c = { id: 7, kind: 'openclaw', enabled: true, config: { access: 'full' } };
  const calls = [], removed = [], f = { rows: [row(key)], responses: {} };
  const adapter = new LinkChat({ async request(name, p) {
    calls.push({ name, p });
    if (f.responses[name]) return f.responses[name](p);
    if (name === 'sessions.list') return { sessions: f.rows };
    if (name === 'sessions.describe') return { session: f.rows.find(s => s.key === p.key) };
    if (name === 'sessions.patch') return { ok: true, key: p.key, entry: { label: p.label, pinnedAt: p.pinned ? 121 : undefined, archivedAt: p.archived ? 122 : undefined } };
    if (name === 'sessions.delete') return { ok: true, deleted: true, key: p.key };
    if (name === 'sessions.create') return { ok: true, key: 'agent:alpha:' + (p.fork ? 'fork' : 'nested') };
    throw Error('unsupported');
  } }, { emit() {}, kind: 'openclaw' });
  const chat = new Chat({ sessions, agentOk: () => true, bus: { on() {} }, agents: { get: id => id === a.id ? a : null, canUse: () => true, list: () => [a] },
    connections: { get: () => c, level: who => who === P ? 'manage' : 'use' },
    registry: { implemented: () => true, manifest: () => ({ live: true, capabilities: { sessions: true, branch: true, archive: true } }) },
    transcripts: { search: () => [], remove: (...args) => removed.push(args) },
    inproc: { openclaw: (_, method, params) => adapter[method](params) } });
  return Object.assign(f, { sessions, chat, calls, removed, c, async list() { return (await chat.recent(P, 4)).sessions; } });
}
test('exact-key adoption beyond recents rejects missing, archived, foreign, mismatched and cross-account requests', async t => {
  const f = fixture(t);
  const [recent] = await f.list();
  f.rows.push(row(old));
  const { session: s } = await f.chat.openSession(P, 4, { key: old });
  assert.notEqual(s.id, recent.id);
  assert.equal(s.key, old);
  assert.equal((await f.chat.openSession(P, 4, { session: s.id })).session.key, old);
  await assert.rejects(f.chat.openSession(other, 4, { session: s.id }), /No such/);
  await assert.rejects(f.chat.openSession(other, 4, { key: old }), /No such/);
  await assert.rejects(f.chat.openSession(P, 4, { key: alien }), /No such/);
  await assert.rejects(f.chat.openSession(P, 4, { key: 'absent' }), /exact chat/);
  f.responses['sessions.describe'] = () => ({ session: row(key) });
  await assert.rejects(f.chat.openSession(P, 4, { key: old }), /exact chat/);
  f.responses['sessions.describe'] = () => ({ session: { ...row(old), archived: true } });
  await assert.rejects(f.chat.openSession(P, 4, { key: old }), /Restore/);
  assert.equal(f.sessions.list(2, 4).length, 1);
});
test('search is agent-scoped; foreign and archived hits never enter recents, local-only fallback is explicit', async t => {
  const f = fixture(t);
  f.responses['sessions.search'] = () => ({ results: [old, alien, key].map(sessionKey => ({ sessionKey, snippet: 'hit' })),
    sessions: [row(old), row(alien), { ...row(key), archivedAt: 1 }] });
  const r = await f.chat.search(P, 'needle', 4);
  assert.equal(r.source, 'openclaw');
  assert.equal(r.results.length, 1);
  assert.equal(f.sessions.get(2, r.results[0].session).key, old);
  assert.deepEqual(f.calls[0].p, { query: 'needle', limit: 25, scope: { agentId: 'alpha', archived: false, excludeDock: true } });
  assert.equal((await f.chat.search(other, 'a', 4)).source, 'local');
  assert.equal(f.calls.length, 1);
  delete f.responses['sessions.search'];
  assert.equal((await f.chat.search(P, 'a', 4)).source, 'local');
});
test('native title, pin and timestamp reconcile in both directions; refusal leaves the old title intact', async t => {
  const f = fixture(t);
  const [s] = await f.list();
  assert.equal(s.nativeId, 'sid');
  f.responses['sessions.patch'] = () => ({ ok: false });
  await assert.rejects(f.chat.renameSession(P, 4, s.id, 'No'), /confirm/);
  await assert.rejects(f.chat.setPrefs(P, 4, s.id, { pinned: true }), /confirm/);
  assert.equal(f.sessions.get(2, s.id).label, 'Native');
  assert.equal(f.sessions.get(2, s.id).pinned, false);
  delete f.responses['sessions.patch'];
  await f.chat.renameSession(P, 4, s.id, 'Accepted');
  assert.equal(f.sessions.get(2, s.id).label, 'Accepted');
  await f.chat.setPrefs(P, 4, s.id, { pinned: true });
  assert.equal(f.sessions.get(2, s.id).pinned, true);
  assert.deepEqual(f.calls.at(-1).p, { key, agentId: 'alpha', pinned: true, expectedSessionId: 'sid', expectedLifecycleRevision: 'v1' });
  f.rows[0].label = 'External';
  const [fresh] = await f.list();
  assert.equal(fresh.label, 'External');
  assert.equal(fresh.updated, 100);
  assert.equal(fresh.pinned, false);
});
test('delete requires confirmed deletion; stale lifecycle, running, main, chat-only and negative receipts preserve the mirror', async t => {
  const f = fixture(t);
  f.rows.push(row('agent:alpha:main'));
  const chats = await f.list(), s = chats.find(x => x.key === key), main = chats.find(x => x.main);
  const del = () => f.chat.deleteSession(P, 4, s.id, s, false, true);
  await assert.rejects(f.chat.deleteSession(P, 4, s.id, s), err => err.code === 'reauth_required');
  await assert.rejects(f.chat.deleteSession(P, 4, main.id, main, false, true), /main/);
  f.c.config.access = 'chat';
  await assert.rejects(del(), /Full/);
  f.c.config.access = 'full';
  f.rows[0].lifecycleRevision = 'v2';
  await assert.rejects(del(), /changed/);
  f.rows[0].lifecycleRevision = 'v1';
  f.rows[0].hasActiveRun = true;
  await assert.rejects(del(), /finish/);
  f.rows[0].hasActiveRun = false;
  assert.equal(f.calls.some(x => x.name === 'sessions.delete'), false);
  f.responses['sessions.delete'] = () => ({ deleted: false });
  await assert.rejects(del(), /confirm/);
  assert.equal(f.removed.length, 0);
  assert.equal(f.sessions.get(2, s.id).key, key);
  delete f.responses['sessions.delete'];
  await del();
  assert.equal(f.sessions.get(2, s.id), null);
  assert.deepEqual(f.removed, [[2, 4, s.id]]);
});
test('local hide survives sync; reopen recovers the same folder; archive then restore preserve local identity', async t => {
  const f = fixture(t);
  const [s] = await f.list();
  f.sessions.setProject(2, s.id, 123);
  await f.chat.deleteSession(P, 4, s.id, s, true);
  assert.equal(f.calls.length, 1);
  f.chat.synced.clear();
  assert.equal((await f.list()).length, 0);
  assert.equal((await f.chat.openSession(P, 4, { key })).session.id, s.id);
  await f.chat.archiveSession(P, 4, s.id, s);
  assert.throws(() => f.chat.need(P, 4, s.id), /No such session/);
  f.chat.menuSessionChange(P, 7, 'sessions.patch', { key, agentId: 'alpha' }, { key, ok: true, entry: { label: 'Restored' } });
  assert.equal(f.sessions.byKey(2, 4, key).projectId, 123);
  assert.equal(f.sessions.byKey(2, 4, key).id, s.id);
  assert.equal(f.removed.length, 0);
  f.chat.menuSessionChange(P, 7, 'sessions.delete', { key, agentId: 'alpha' }, { key, ok: true, deleted: true });
  assert.deepEqual(f.removed, [[2, 4, s.id]]);
});
test('fork and blank nested chats are distinct native requests; neither modifies the parent', async t => {
  const f = fixture(t);
  const [s] = await f.list();
  await assert.rejects(f.chat.branchSession(P, 4, s.id, 3), /whole-chat/);
  for (const nested of [false, true]) {
    const r = await f.chat.branchSession(P, 4, s.id, null, nested, s);
    assert.equal(r.session.key, 'agent:alpha:' + (nested ? 'nested' : 'fork'));
    const { name, p } = f.calls.at(-1);
    assert.equal(name, 'sessions.create');
    assert.equal(p.parentSessionKey, key);
    assert.equal(p.fork, !nested);
    assert.equal(p.projectId, undefined);
    assert.equal(typeof p.idempotencyKey, 'string');
  }
  assert.equal(f.sessions.get(2, s.id).label, 'Native');
});
test('a stale list cannot undo an archive; non-managers never receive discovery or provider writes', async t => {
  const f = fixture(t);
  const [s] = await f.list();
  const own = f.sessions.create(3, 4, 'private', 'Private');
  await assert.rejects(f.chat.renameSession(other, 4, own.id, 'Change'), /managers/);
  await assert.rejects(f.chat.archiveSession(other, 4, own.id), /managers/);
  await assert.rejects(f.chat.deleteSession(other, 4, own.id), /Full/);
  await assert.rejects(f.chat.branchSession(other, 4, own.id), /managers/);
  assert.equal((await f.chat.recent(other, 4)).sessions.length, 1);
  assert.equal(f.calls.length, 1);
  let resolve;
  f.responses['sessions.list'] = () => new Promise(r => { resolve = r; });
  f.chat.synced.clear();
  const pending = f.list();
  await f.chat.archiveSession(P, 4, s.id);
  resolve({ sessions: [row(key)] });
  assert.deepEqual(await pending, []);
});
test('HTTP route never trusts caller-supplied authentication or key overrides', async t => {
  const { addProviderRoutes } = await import('../app/provider-layer/server/provider-routes.mjs');
  const f = fixture(t);
  const routes = new Map();
  addProviderRoutes({ add: r => routes.set(r.path, r) }, { chat: f.chat });
  const open = routes.get('/api/chat-sessions/open'), del = routes.get('/api/chat-sessions/delete');
  assert.equal(open.cap, 'chat.use');
  assert.equal(del.cap, 'chat.use');
  const { json: { session } } = await open.handler({ P, body: { agent: 4, key } });
  const body = { agent: 4, session: session.id, key: alien, recentAuth: true, observed: { key: alien, expectedSessionId: 'tampered' } };
  await assert.rejects(del.handler({ P, body }), err => err.code === 'reauth_required');
  assert.equal(f.calls.some(x => x.name === 'sessions.delete'), false);
  P.session = { authAt: Date.now() };
  try {
    assert.equal((await del.handler({ P, body })).json.deleted, session.id);
    assert.deepEqual(f.calls.at(-1).p, { key, agentId: 'alpha', expectedSessionId: 'sid', expectedLifecycleRevision: 'v1', deleteTranscript: true });
  } finally { delete P.session; }
});
