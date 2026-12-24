// An agent of a provider the office used to run itself keeps its desk when the provider connects natively
// (app/provider-layer/vo-agents-bridge.mjs legacyOfficeId): Codex, OpenCode, Antigravity. Run: node tests/test_pl_older_desks.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { OfficeAgents, legacyOfficeId } from '../app/provider-layer/vo-agents-bridge.mjs';

function office() {
  const connections = new Map([[1, { id: 1, kind: 'office', enabled: true }]]), agents = new Map(); let n = 0;
  const o = new OfficeAgents({ dbs: { db: new DatabaseSync(':memory:'), worldId: 'w' }, agents: { get: id => agents.get(id), list: () => [...agents.values()] }, connections: { get: id => connections.get(id) } });
  const add = (connectionId, nativeId) => { const a = { id: ++n, key: 'prov-' + connectionId + '-' + nativeId, name: nativeId, emoji: '', connectionId, nativeId, enabled: true }; agents.set(a.id, a); return [a, o.spawn(a)]; };
  return { o, add, connect: c => { connections.set(c.id, c); return c.id; } };
}

test('OpenCode: the general agent takes the older main desk, one made in the office its own; a new one gets a new desk', () => {
  const { o, add, connect } = office();
  const [older] = add(1, 'opencode-main'), [sam] = add(1, 'opencode-sam'); o.retire(older); o.retire(sam);
  const c = connect({ id: 2, kind: 'opencode' });
  assert.equal(add(c, 'build')[1], 'opencode-main');
  assert.equal(add(c, 'sam')[1], 'opencode-sam');
  assert.equal(add(c, 'plan')[1], 'prov-2-plan', 'the office never had such an agent');
  const second = connect({ id: 3, kind: 'opencode' });
  assert.equal(add(second, 'build')[1], 'prov-3-build', 'another connection\'s is another agent');
});

test('Antigravity: the connection for a folder is the older agent that worked in a folder of that name', () => {
  const { o, add, connect } = office(); o.retire(add(1, 'antigravity-site-one')[0]);
  assert.equal(add(connect({ id: 2, kind: 'antigravity', config: { folder: '/data/antigravity-agents/site-one/' } }), 'main')[1], 'antigravity-site-one');
  assert.equal(add(connect({ id: 3, kind: 'antigravity', config: { folder: '/elsewhere/site-one' } }), 'main')[1], 'prov-3-main', 'taken already');
  assert.equal(add(connect({ id: 4, kind: 'antigravity', config: { folder: '/work/new' } }), 'main')[1], 'prov-4-main');
  assert.equal(add(connect({ id: 5, kind: 'antigravity', config: {} }), 'main')[1], 'prov-5-main');
  assert.equal(legacyOfficeId({ kind: 'antigravity', config: { folder: 'C:\\Work\\shop' } }, 'main').id, 'antigravity-shop');
});

test('Codex as before, and the desks of other kinds are left alone', () => {
  const { add, connect } = office();
  assert.equal(add(connect({ id: 2, kind: 'codex' }), 'main')[1], 'codex-main');
  assert.equal(add(connect({ id: 3, kind: 'mausbot' }), 'main')[1], 'prov-3-main');
  assert.equal(legacyOfficeId({ kind: 'claude-code' }, 'main'), null);
});
