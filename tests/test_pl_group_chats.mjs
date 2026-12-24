// The agents' private chats behind the office's group chats (app/office_org/groups.py, app/provider_layer_turns.py): in no
// list of chats, deleted at the provider with the group's chat, and noticed when somebody deleted them there.
// Offline: adapter, service and an in-memory SQLite, as in test_pl_openclaw_sessions.mjs. No provider, gateway or account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { Sessions, LAZY_KEY } from '../app/provider-layer/server/chat/sessions.js';
import { LinkChat as OpenClaw } from '../app/provider-layer/server/providers/openclaw/chat.js';
import { LinkChat as Hermes } from '../app/provider-layer/server/providers/hermes/chat.js';
import { CodexChat } from '../app/provider-layer/server/providers/codex/chat.js';
import { ZeroChat } from '../app/provider-layer/server/providers/agent-zero/chat.js';
import { removeConversation } from '../app/provider-layer/server/providers/letta/management.js';
import { BUILTIN_MANIFESTS, validateManifest } from '../app/provider-layer/server/providers/manifest.js';

const P = { account: { id: 2 } }, mine = 'agent:alpha:one', behind = 'agent:alpha:group';
const row = key => ({ key, label: 'Native', updatedAt: 100, agentId: 'alpha', sessionId: 'sid', lifecycleRevision: 'v1' });
function fixture(t, other = null) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE chat_sessions (id INTEGER PRIMARY KEY, world_id TEXT, agent_id INTEGER, account_id INTEGER, native_key TEXT, label TEXT, created INTEGER, updated INTEGER, deleted INTEGER, kind TEXT, model TEXT, effort TEXT, mode TEXT, project_id INTEGER, pinned INTEGER DEFAULT 0)');
  const sessions = new Sessions({ db, worldId: 'w' }), a = { id: 4, connectionId: 7, enabled: true, key: 'oc1', nativeId: 'alpha' };
  const c = { id: 7, kind: other ? 'hermes' : 'openclaw', enabled: true, config: { access: 'full' } }, calls = [], f = { rows: [row(mine), row(behind)], deleted: true, removed: [] };
  const adapter = new OpenClaw({ async request(name, p) {
    calls.push({ name, p });
    if (name === 'sessions.list') return { sessions: f.rows };
    if (name === 'sessions.describe') return { session: f.rows.find(s => s.key === p.key) };
    if (name === 'sessions.delete') { if (f.deleted) f.rows = f.rows.filter(s => s.key !== p.key); return { ok: true, deleted: f.deleted, key: p.key }; }
    throw Error('unsupported ' + name);
  } }, { emit() {}, kind: 'openclaw' });
  const chat = new Chat({ sessions, agentOk: () => true, bus: { on() {} }, agents: { get: id => (id === a.id ? a : null), canUse: () => true, list: () => [a] },
    connections: { get: () => c, level: () => 'manage' },
    registry: { implemented: () => true, manifest: () => ({ live: true, erases: other ? true : 'full', capabilities: { sessions: true, branch: true, archive: true } }) },
    transcripts: { search: () => [], remove: (_a, _b, id) => f.removed.push(id) }, inproc: { openclaw: (_, method, params) => adapter[method](params), hermes: (_, method, params) => other(method, params) } });
  return Object.assign(f, { sessions, chat, calls, c, list: async () => (await chat.recent(P, 4)).sessions.map(s => s.key) });
}
/** A private chat behind a group chat, once the agent had its first turn in it. */
function group(f) { const s = f.chat.createSession(P, 4, 'Group chat: Art', 'group'); f.sessions.setKey(s.id, behind); return f.sessions.get(2, s.id); }

test('a private chat behind a group chat is in no list, and what the provider tells about it makes none', async t => {
  const f = fixture(t), s = group(f);
  assert.equal(s.kind, 'group');
  assert.deepEqual(await f.list(), [mine]);
  assert.deepEqual(f.sessions.list(2, 4).map(x => x.key), [mine]);
  assert.ok(f.sessions.behindGroup(4, behind)); assert.ok(!f.sessions.behindGroup(4, mine)); assert.ok(!f.sessions.behindGroup(5, behind));
  assert.equal(f.chat.createSession(P, 4, 'Mine').kind ?? null, null, 'an ordinary chat stays one');
});
test('it is deleted at OpenClaw too, exactly that one and without asking a person again; what is not confirmed is kept', async t => {
  const f = fixture(t), s = group(f);
  f.deleted = false;
  await assert.rejects(f.chat.deleteSession(P, 4, s.id), /confirm/);
  assert.ok(f.sessions.get(2, s.id));
  f.deleted = true;
  await f.chat.deleteSession(P, 4, s.id);
  assert.equal(f.sessions.get(2, s.id), null);
  assert.deepEqual(f.rows.map(x => x.key), [mine]);
  const { key, expectedSessionId, expectedLifecycleRevision } = f.calls.filter(x => x.name === 'sessions.delete').at(-1).p;
  assert.deepEqual([key, expectedSessionId, expectedLifecycleRevision], [behind, 'sid', 'v1']);
});
test('one that is gone there already, or never had a turn, is simply removed here', async t => {
  const f = fixture(t), s = group(f), fresh = f.chat.createSession(P, 4, 'Group chat: Lab', 'group');
  f.rows = [row(mine)];
  await f.chat.deleteSession(P, 4, s.id); await f.chat.deleteSession(P, 4, fresh.id);
  assert.equal(fresh.key, LAZY_KEY);
  assert.deepEqual([f.sessions.get(2, s.id), f.sessions.get(2, fresh.id)], [null, null]);
  assert.ok(!f.calls.some(x => x.name === 'sessions.delete'));
});
test('a connection that may only chat deletes nothing at OpenClaw; what stays there never comes back as an ordinary chat', async t => {
  const f = fixture(t), s = group(f);
  f.c.config.access = 'chat';
  assert.deepEqual(await f.chat.deleteSession(P, 4, s.id), { deleted: s.id, kept: true });
  assert.equal(f.rows.length, 2);
  assert.deepEqual(f.removed, [s.id], 'what was said is gone here');
  assert.deepEqual([(await f.list()), f.sessions.get(2, s.id).label], [[mine], 'Deleted group chat']);
});

test('a provider that is away: the chat behind a group is kept and tried again; an ordinary one, or one that is gone there, is not', async t => {
  let code = 'not_connected'; const asked = [];
  const f = fixture(t, (method, p) => { asked.push([method, p.sessionKey]); throw Object.assign(new Error(code), { code }); }), s = group(f);
  await assert.rejects(f.chat.deleteSession(P, 4, s.id), e => e.code === code && e.status >= 500);
  assert.ok(f.sessions.get(2, s.id));
  const own = f.sessions.create(2, 4, 'mine', 'Mine');
  await f.chat.deleteSession(P, 4, own.id); assert.equal(f.sessions.get(2, own.id), null);
  code = 'not_found';
  await f.chat.deleteSession(P, 4, s.id); assert.equal(f.sessions.get(2, s.id), null);
  assert.deepEqual(asked, [['deleteSession', behind], ['deleteSession', 'mine'], ['deleteSession', behind]]);
});

// ---- whoever goes on with a chat (expect) hears that it was deleted at the provider, before a word is sent
const gone = e => e.code === 'not_found';
test('OpenClaw: a deleted chat is said to be gone, not begun again without its history', async () => {
  const sent = [], there = new Set([mine]);
  const chat = new OpenClaw({ async whenConnected() {}, async request(name, p) { sent.push(name); if (name === 'sessions.describe') return { session: there.has(p.key) ? row(p.key) : null }; return { ok: true }; } }, { emit() {}, kind: 'openclaw' });
  await assert.rejects(chat.run({ runId: 'r1', agentKey: 'alpha', sessionKey: behind, input: 'hello', expect: true }), gone);
  assert.ok(!sent.includes('chat.send'), sent.join());
});
test('Hermes: a deleted chat is said to be gone, asked at its own record or refused when it is opened', async () => {
  for (const how of ['record', 'resume']) {
    const sent = [];
    const link = { gen: 1, info: {}, on() {}, async whenConnected() {}, async rest() { if (how === 'record') throw Object.assign(new Error('404'), { code: 'not_found' }); return {}; },
      async rpc(name) { sent.push(name); if (name === 'session.resume') throw Object.assign(new Error('session not found'), { rpcCode: 4007 }); return {}; } };
    link.request = link.rpc;
    const chat = new Hermes(link, { kind: 'hermes', emit() {} });
    await assert.rejects(chat.run({ runId: 'r1', agentKey: 'default', sessionKey: 's', input: 'hello', expect: how === 'record' }), gone, how);
    assert.ok(!sent.includes('prompt.submit'), how);
  }
});
test('Codex: a deleted thread is said to be gone; any other failure stays what it is', async () => {
  for (const [message, right] of [['no rollout found for thread id t', gone], ['thread not found: t', gone], ['the app server is restarting', e => e.code !== 'not_found' && /restarting/.test(e.message)]]) {
    const chat = Object.assign(Object.create(CodexChat.prototype), { subscribed: new Map(), presets: async () => [], link: { gen: 1, request: async () => { throw new Error(message); } } });
    await assert.rejects(chat.subscribe('t'), right, message);
  }
});

// ---- every provider: what an agent can do in a group, and that a group never touches the chat a person has with it
/** Chat with the real manifest of a kind. answer(method, params): what its adapter says. */
function office(t, kind, { config = { access: 'full' }, ext = null, answer = () => ({ ok: true }) } = {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE chat_sessions (id INTEGER PRIMARY KEY, world_id TEXT, agent_id INTEGER, account_id INTEGER, native_key TEXT, label TEXT, created INTEGER, updated INTEGER, deleted INTEGER, kind TEXT, model TEXT, effort TEXT, mode TEXT, project_id INTEGER, pinned INTEGER DEFAULT 0)');
  const m = BUILTIN_MANIFESTS.find(x => x.id === kind), sessions = new Sessions({ db, worldId: 'w' }), a = { id: 4, name: 'Ada', connectionId: 7, enabled: true, key: 'k', nativeId: 'n', ext }, c = { id: 7, kind, enabled: true, config }, asked = [], removed = [];
  const chat = new Chat({ sessions, agentOk: () => true, bus: { on() {} }, agents: { get: id => (id === 4 ? a : null), canUse: () => true, list: () => [a] }, connections: { get: () => c, level: () => 'manage' },
    registry: { implemented: () => true, manifest: () => m }, transcripts: { search: () => [], read: () => [], remove: (_a, _b, id) => removed.push(id) }, inproc: { [kind]: (_, method, p) => { asked.push([method, p]); return answer(method, p); } } });
  return { chat, sessions, a, asked, removed };
}
const full = { access: 'full' }, some = { access: 'chat' };
test('what each kind of agent can do in a group chat', t => {
  const can = (kind, o) => { const f = office(t, kind, o); return f.chat.abilities(f.a); };
  const say = x => [x.takes, x.stop, x.erase, ...(x.oneChat ? ['one chat'] : [])];
  const caps = { chat: true, sessions: true, stop: true, attachments: true, sessionDelete: true };
  for (const [kind, o, want] of [
    ['openclaw', { config: full }, ['files', true, true]], ['openclaw', { config: some }, ['files', true, false]],
    ['hermes', {}, ['files', true, true]], ['codex', {}, ['files', true, true]], ['mausbot', {}, ['files', true, true]],
    ['nanobot', { config: full }, ['files', true, true]], ['nanobot', { config: some }, ['files', true, false]],
    ['letta', { config: full }, ['images', true, true]], ['letta', { config: some }, ['images', false, false]],
    ['agent-zero', { config: {} }, ['files', 'late', true]], ['agent-zero', { config: { enhanced: 'on' } }, ['files', true, true]],
    ['paperclip', {}, ['files', true, false, 'one chat']],
    ['claude-code', { config: { access: 'edit' } }, ['files', true, false]], ['claude-code', { config: { access: 'read' } }, ['files', true, false]], ['claude-code', { config: { access: 'chat' } }, ['documents', true, false]],
    ['office', { ext: { office: { caps } } }, ['documents', true, true]],
    ['office', { ext: { office: { caps: { chat: true, stop: true } } } }, ['none', true, false]],       // (Antigravity)
  ]) assert.deepEqual(say(can(kind, o)), want, kind + ' ' + JSON.stringify(o));
  assert.equal(new Chat({ bus: { on() {} }, connections: { get: () => null }, registry: { manifest: () => null } }).abilities({ connectionId: 1 }), null);
});
test('the manifest says these things in known words', () => {
  const zero = BUILTIN_MANIFESTS.find(m => m.id === 'agent-zero');
  assert.deepEqual(validateManifest({ ...zero, erases: 'maybe', takes: 'pigs', oneChat: 'yes' }).length, 3);
  assert.deepEqual(validateManifest(zero), []);
});
test('every kind gives a group chats of its own, apart from each other and from the person\'s; one with a single chat refuses', t => {
  for (const { id: kind, capabilities, oneChat } of BUILTIN_MANIFESTS.filter(m => m.capabilities.chat)) {
    const f = office(t, kind), own = f.chat.createSession(P, 4, 'Mine');
    if (oneChat) {
      assert.throws(() => f.chat.createSession(P, 4, 'Group chat: Art', 'group'), e => e.code === 'one_chat' && e.status === 409 && /Ada keeps one single chat/.test(e.message));
      assert.equal(f.chat.createSession(P, 4, 'Again').id, own.id, 'its one chat is used again');
      continue;
    }
    const [one, two] = [1, 2].map(() => f.chat.createSession(P, 4, 'Group chat: Art', 'group'));
    assert.equal(new Set([own.id, one.id, two.id]).size, 3, kind);
    assert.deepEqual([own.kind, one.kind, two.kind], [null, 'group', 'group'], kind);
    assert.ok(capabilities.sessions, kind);
  }
});
test('deleting a group chat deletes its own chat only, at every provider that can', async t => {
  for (const { id: kind } of BUILTIN_MANIFESTS.filter(m => m.capabilities.chat && !m.oneChat && m.id !== 'openclaw')) {
    const f = office(t, kind, { config: { access: 'full' }, ext: kind === 'office' ? { office: { caps: { sessionDelete: true } } } : null });
    const own = f.chat.createSession(P, 4, 'Mine'), s = f.chat.createSession(P, 4, 'Group chat: Art', 'group');
    f.sessions.setKey(own.id, 'mine'); f.sessions.setKey(s.id, 'behind');
    await assert.rejects(f.chat.deleteGroupSession(P, 4, own.id), e => e.status === 404, kind);
    const { kept } = await f.chat.deleteGroupSession(P, 4, s.id), erases = f.chat.abilities(f.a).erase;
    assert.deepEqual([kept, f.asked.map(([method, p]) => [method, p.sessionKey, p.group])], [!erases, erases ? [['deleteSession', 'behind', true]] : []], kind);
    assert.ok(f.sessions.get(2, own.id), kind + ': the person\'s own chat stays');
    assert.deepEqual([f.removed, f.sessions.behindGroup(4, 'behind'), f.sessions.list(2, 4).map(x => x.key)], [[s.id], !erases, ['mine']], kind);
  }
});
test('a provider that is away or still writing is asked again; one that refuses keeps its copy, out of sight', async t => {
  for (const [code, end] of [['busy', 'again'], ['unavailable', 'again'], ['provider_error', 'again'], ['forbidden', 'kept'], ['conflict', 'kept'], ['chat_only', 'kept'], ['not_found', 'gone']]) {
    const f = office(t, 'nanobot', { answer: () => { throw Object.assign(new Error(code), { code, status: { busy: 409, conflict: 409, forbidden: 403, not_found: 404 }[code] }); } });
    const s = f.chat.createSession(P, 4, 'Group chat: Art', 'group'); f.sessions.setKey(s.id, 'behind');
    if (end === 'again') { await assert.rejects(f.chat.deleteGroupSession(P, 4, s.id), e => e.code === code); assert.deepEqual(f.removed, []); }
    else assert.equal((await f.chat.deleteGroupSession(P, 4, s.id)).kept, end === 'kept', code);
    assert.equal(!!f.sessions.get(2, s.id), end !== 'gone', code);
  }
});
test('a turn that expects a chat the provider never had is told so before anything is sent', async t => {
  const f = office(t, 'letta'), s = f.chat.createSession(P, 4, 'Group chat: Art', 'group');
  await assert.rejects(f.chat.startRun(P, { agent: 4, session: s.id, input: 'New: hello', expect: true }), e => e.code === 'not_begun' && e.status === 409);
  assert.deepEqual(f.asked, []);
});
test('Letta: a conversation the office made is deleted there, no other one, and only with management access', async () => {
  const id = 'conv-' + '1'.repeat(36), agent = 'agent-1', sent = [];
  const link = access => ({ config: { access }, allowed: new Set([agent]), async request(path, o) { sent.push([o?.method || 'GET', path]); return o ? {} : { id, agent_id: agent }; } });
  await assert.rejects(removeConversation(link('full'), { agentKey: agent, sessionKey: id }), { code: 'unsupported' });
  await assert.rejects(removeConversation(link('chat'), { agentKey: agent, sessionKey: id, group: true }), { code: 'chat_only' });
  assert.deepEqual(sent, []);
  assert.equal((await removeConversation(link('full'), { agentKey: agent, sessionKey: id, group: true })).deleted, true);
  assert.deepEqual(sent, [['GET', '/conversations/' + id], ['DELETE', '/conversations/' + id]]);
});
test('Agent Zero: only a chat the office made is ended to stop it, and not before it has a name', async () => {
  const sent = [], events = []; let answer;
  const chat = new ZeroChat({ connectionId: '7', config: {}, emit: e => events.push(e), async request(path, { body }) {
    sent.push([path, body.context_id || null]);
    if (path === '/api_log_get') return { context_id: body.context_id, log: { items: [], progress_active: false, total_items: 0, start_position: 0 } };
    if (path === '/api_message') return new Promise(done => { answer = done; });
    return { success: true };
  } });
  const ended = () => events.filter(e => e.type === 'run.end').map(e => [e.runId, e.status]);
  await chat.run({ runId: 'first', agent: 'k', input: 'hello', sessionKey: '@new' });
  await assert.rejects(chat.stop({ runId: 'first', group: true }), { code: 'forbidden' });
  answer({ context_id: 'ctx1', response: 'Hi.' }); await new Promise(r => setTimeout(r, 5));
  await chat.run({ runId: 'second', agent: 'k', input: 'go on', sessionKey: 'ctx1' });
  await assert.rejects(chat.stop({ runId: 'second' }), 'a person\'s own chat is never ended');
  assert.equal((await chat.stop({ runId: 'second', group: true })).aborted, true);
  answer({ context_id: 'ctx1', response: 'too late' }); await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(ended(), [['first', 'ok'], ['second', 'stopped']]);
  await assert.rejects(chat.deleteSession({ sessionKey: 'ctx1' }), { code: 'unsupported' });
  await chat.deleteSession({ sessionKey: 'ctx1', group: true });
  assert.deepEqual(sent.filter(([path]) => path === '/api_terminate_chat'), [['/api_terminate_chat', 'ctx1'], ['/api_terminate_chat', 'ctx1']]);
});
