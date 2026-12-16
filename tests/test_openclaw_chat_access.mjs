// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Real route handlers and Chat permission checks with isolated accounts and an in-memory provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chat } from '../app/provider-layer/server/chat/chat.js';
import { addProviderRoutes } from '../app/provider-layer/server/provider-routes.mjs';

const manager = { account: { id: 1 }, level: 'manage' };
const deskOwner = { account: { id: 1 }, level: 'use', owner: true };
const input = { agent: 1, session: 10, action: 'steerNow', nativeSessionId: 'session-id', runId: 'run' };
const scope = { agentKey: 'bot', sessionKey: 'agent:bot:one', nativeSessionId: input.nativeSessionId };

function office() {
  const calls = [], routes = [];
  const a = { id: 1, key: 'desk', nativeId: 'bot', enabled: true, connectionId: 6, name: 'Bot' };
  const c = { id: 6, kind: 'openclaw', enabled: true };
  const row = { id: 10, accountId: 1, agentId: 1, key: scope.sessionKey };
  const manifest = { capabilities: { chat: true, models: true, stop: true, branch: false, queue: true } };
  const replies = {
    features: { stop: false, models: true, branch: true, privileged: true, rawCredentials: 'never-forward' },
    history: { authoritative: true, messages: [], nativeSessionId: input.nativeSessionId, activeRunId: 'native-active',
      inputs: [{ id: 'q', state: 'queued', text: 'waiting' }], inputTotal: 1, inputCan: { dismiss: true, stop: true } },
  };
  const chat = new Chat({
    agents: { get: id => id === a.id ? a : null, isOwner: p => !!p.owner, canUse: p => p.blocked !== true },
    connections: { get: id => id === c.id ? c : null, level: p => p.level },
    sessions: { get: (account, id) => account === row.accountId && id === row.id ? row : null },
    registry: { implemented: () => true, manifest: () => manifest }, transcripts: { read: () => [] },
    bus: { on() {} }, agentOk: () => true,
    inproc: { openclaw: async (conn, method, args) => {
      calls.push({ conn: conn.id, method, args });
      const r = replies[method];
      if (r instanceof Error) throw r;
      return r || { ok: true };
    } },
  });
  addProviderRoutes({ add: r => routes.push(r) }, { chat });
  const find = (method, path) => {
    const r = routes.find(x => x.method === method && x.path === path);
    assert.equal(r.cap, 'chat.use');
    return r.handler;
  };
  const post = find('POST', '/api/providers/openclaw/input');
  const can = find('GET', '/api/chat/can');
  return { calls, chat, row, c, a, manifest, replies,
    act: (P, fields = {}) => post({ P, body: { ...input, ...fields } }),
    caps: async (P, id = 1) => (await can({ P, url: new URL('/api/chat/can?agent=' + id, 'https://office.invalid') })).json,
  };
}

test('only a connection manager can act, even when the requester owns the desk', async () => {
  const { act, calls } = office();
  for (const action of ['stopObserved', 'steerNow', 'dismissInput']) {
    for (const P of [deskOwner, { account: manager.account }, { ...manager, level: 'read' }]) {
      await assert.rejects(act(P, { action, id: 'input' }), { status: 403 });
    }
  }
  assert.deepEqual(calls, []);
});

test('no cross-account, other agent, archived, missing or lazy session reaches the provider', async () => {
  const { act, calls, row, c } = office();
  await assert.rejects(act({ ...manager, account: { id: 2 } }), { status: 404 });
  await assert.rejects(act({ ...manager, blocked: true }), { status: 404 });
  await assert.rejects(act(manager, { agent: 2 }), { status: 404 });
  await assert.rejects(act(manager, { session: null }), { status: 403 });
  row.agentId = 2;
  await assert.rejects(act(manager), { status: 404 });
  row.agentId = 1;
  for (row.kind of ['archived', 'hidden']) await assert.rejects(act(manager), { status: 404 });
  row.kind = null; row.key = '@new';
  await assert.rejects(act(manager), { status: 403 });
  row.key = scope.sessionKey; c.kind = 'other';
  await assert.rejects(act(manager), { status: 403 });
  assert.deepEqual(calls, []);
});

test('manager input actions send only scoped agent/session and the exact native IDs', async () => {
  const { act, calls } = office();
  const spoof = { key: 'other', agentId: 2, sessionKey: 'other', connectionId: 9, agentKey: 'other', id: 'i', command: 'ignore' };
  for (const action of ['stopObserved', 'steerNow', 'dismissInput']) {
    assert.equal((await act(manager, { ...spoof, action })).status, 200);
    assert.deepEqual(calls.at(-1), { conn: 6, method: action, args: { ...scope, ...(action === 'dismissInput' ? { id: 'i' } : { runId: 'run' }) } });
  }
  assert.equal(calls.length, 3);
});

test('unlisted methods and malformed input identifiers are refused before dispatch', async () => {
  const { act, calls } = office();
  for (const body of [{ action: 'chat.abort' }, { action: 'config.patch' }, { nativeSessionId: '' }, { nativeSessionId: 3 }, { runId: [] },
    { runId: 'x'.repeat(301) }, { action: 'dismissInput' }, { action: 'dismissInput', id: ' ' }]) {
    await assert.rejects(act(manager, body), { status: 400 });
  }
  assert.deepEqual(calls, []);
});

test('retained inputs and native run IDs are not shared with nonmanagers through authoritative history', async () => {
  const { chat } = office();
  const mine = await chat.history(manager, 1, 10);
  assert.equal(mine.openclaw.activeRunId, 'native-active');
  assert.equal(mine.openclaw.inputs[0].text, 'waiting');
  const limited = await chat.history(deskOwner, 1, 10);
  assert.equal(limited.openclaw, undefined);
  assert.doesNotMatch(JSON.stringify(limited), /waiting|native-active|session-id/);
});

test('capabilities do not probe hidden, disabled, manager-only or other-provider desks', async () => {
  const { caps, calls, manifest, c, a } = office();
  for (const P of [{}, { ...manager, blocked: true }]) assert.equal((await caps(P)).ok, false);
  assert.equal((await caps(manager, 2)).ok, false);
  manifest.managerRuns = true;
  assert.equal((await caps(deskOwner)).ok, false);
  c.enabled = false; assert.equal((await caps(manager)).ok, false);
  c.enabled = true; a.enabled = false; assert.equal((await caps(manager)).ok, false);
  a.enabled = true; c.kind = 'other'; assert.equal((await caps(manager)).kind, 'other');
  assert.equal(calls.length, 0);
});

test('negotiation only subtracts known capabilities; no privilege escalation or raw hello data', async () => {
  const { caps, calls, manifest, replies } = office();
  const result = await caps(manager);
  assert.deepEqual(result.caps, { ...manifest.capabilities, stop: false });
  assert.equal(manifest.capabilities.stop, true);
  assert.deepEqual(calls, [{ conn: 6, method: 'features', args: {} }]);
  assert.doesNotMatch(JSON.stringify(result), /privileged|never-forward/);
  replies.features = Error('offline');
  const offline = await caps(manager);
  assert.equal(offline.ok, true);
  assert.equal(offline.caps.branch, false);
});
