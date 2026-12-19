// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A Hermes model's thinking levels as Hermes' own Desktop offers them (app/provider-layer/server/providers/hermes): each
// model's declared levels (capabilities.reasoning_efforts) in ladder order, else the ladder of the Hermes connected
// (max and ultra from 0.21.6); Persistent only where offered; Off unless thinking is mandatory; none for a model that does
// not think; the session's own model, level and the level its route sends from Hermes' session info — answered to a
// change at once and pushed to a chat open on it; the bus passes that info, its fields bounded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effortChoices, capabilitiesOf, modelsOf, providerMatches, EFFORT_LEVELS, ladderFor } from '../app/provider-layer/server/providers/hermes/translate.js';
import { LinkChat } from '../app/provider-layer/server/providers/hermes/chat.js';
import { nativeOp } from '../app/provider-layer/server/providers/hermes/native.js';

const ids = (cap, ladder) => effortChoices(cap, ladder).map(x => x.id);
const FULL = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

test('Hermes\' ladder, and the ladder of the Hermes connected (max and ultra from 0.21.6)', () => {
  assert.deepEqual([...EFFORT_LEVELS], ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  for (const v of ['0.21.5', 'v0.20.9']) assert.ok(!ladderFor(v).includes('max') && !ladderFor(v).includes('ultra'), v);
  for (const v of ['0.21.6', '0.23.6', '1.0.7', undefined, 'dev']) assert.deepEqual([...ladderFor(v)], [...EFFORT_LEVELS], String(v));
});

test('each model\'s own levels, as Hermes\' Desktop offers them', () => {
  assert.deepEqual(ids({ reasoning: true }), FULL);
  assert.deepEqual(ids({ reasoning: true, reasoning_efforts: ['high', 'low', 'max'] }), ['none', 'low', 'high', 'max']);
  assert.deepEqual(ids({ reasoning: true, can_disable_reasoning: false }), FULL.slice(1));
  assert.deepEqual(ids({ reasoning: true, persistent_reasoning: true }), [...FULL, 'persistent']);
  assert.deepEqual(ids({ reasoning: false }), []);
  assert.deepEqual(ids({ reasoning: true }, ladderFor('0.21.5')), ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(effortChoices({ reasoning: true }).find(x => x.id === 'xhigh'), { id: 'xhigh', label: 'Extra High' });
});

test('the catalog as the picker gets it: model and provider names, aliases, a variant reading its base, a fallback ladder', () => {
  const caps = { 'gpt-6.3-astra': { reasoning: true, persistent_reasoning: true } };
  assert.equal(capabilitiesOf(caps, 'gpt-6.3-astra-900k'), caps['gpt-6.3-astra']);
  const m = modelsOf({ provider: 'local', model: 'qwen', providers: [{ slug: 'local', name: 'My server', is_current: true, aliases: ['custom:local'], models: ['qwen', 'tiny'],
    capabilities: { qwen: { reasoning: true, reasoning_efforts: ['low', 'high'] }, tiny: { reasoning: false } } }] }, { version: '1.0.7' });
  assert.deepEqual(m.models.map(x => [x.id, x.model, x.provider, x.effort.map(e => e.id).join(',')]), [['local:qwen', 'qwen', 'local', 'none,low,high'], ['local:tiny', 'tiny', 'local', '']]);
  assert.deepEqual(m.fallbackEffort.map(x => x.id), FULL);
  assert.ok(providerMatches(m.providers[0], 'custom:local') && providerMatches(m.providers[0], 'My server') && !providerMatches(m.providers[0], 'x'));
});

test('the session\'s own model and thinking: Hermes\' session info (else its stored row), answered to a change, pushed live', async () => {
  const rows = [{ id: 1, role: 'user', content: 'hi', active: 1 }, { id: 2, role: 'assistant', content: 'hello', active: 1 }], sent = [], emitted = [];
  let chat;
  const link = { gen: 1, connectionId: 'c1',
    request: async (m, p) => { sent.push([m, p]); if (m === 'session.resume') return { session_id: 'live-1', info: {} };
      if (m === 'config.set' && p.key === 'reasoning') chat.onEvent({ type: 'session.info', session_id: 'live-1', payload: { model: 'gpt-6.3-astra', provider: 'openai-codex', reasoning_effort: p.value, reasoning_effort_wire: p.value === 'ultra' ? 'max' : p.value } });
      return { key: p.key, value: p.value }; },
    rest: async (m, path) => /\/messages$/.test(path) ? { messages: rows } : { id: 's1', model: 'qwen', billing_provider: 'local' } };
  chat = new LinkChat(link, { emit: e => emitted.push(e), kind: 'hermes' });
  let h = await chat.history({ agentKey: 'default', sessionKey: 's1' });
  assert.deepEqual(h.session, { model: 'local:qwen', modelName: 'qwen', provider: 'local', effort: null, effortWire: null });
  const r = await chat.patchSession({ agentKey: 'default', sessionKey: 's1', effort: 'ultra' });
  assert.deepEqual(sent.filter(([m]) => m === 'config.set').map(([, p]) => [p.key, p.value]), [['reasoning', 'ultra']]);
  assert.deepEqual(r.session, { model: 'openai-codex:gpt-6.3-astra', modelName: 'gpt-6.3-astra', provider: 'openai-codex', effort: 'ultra', effortWire: 'max' });
  const push = emitted.filter(e => e.type === 'session.native' && e.ev?.op === 'info').at(-1);
  assert.equal(push.sessionKey, 's1'); assert.equal(push.ev.effortWire, 'max');
  assert.deepEqual(nativeOp(push.ev), { op: 'info', model: 'openai-codex:gpt-6.3-astra', modelName: 'gpt-6.3-astra', provider: 'openai-codex', effort: 'ultra', effortWire: 'max' }, 'the bus passes it');
  assert.equal(nativeOp({ op: 'info', effort: 'ULTRA <b>', model: 'x'.repeat(999) }).effort, null, 'a level that is not a level name is dropped');
  assert.equal(nativeOp({ op: 'info', model: 'x'.repeat(999) }).model.length, 300, 'bounded');
});
