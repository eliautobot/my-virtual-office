// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// An agent's default model and thinking level (Agent Studio > Brain) for every kind of provider: read and saved where the
// provider keeps it (server/providers/defaults.js, each against a stand-in of its own interface), kept by the office for the
// others and used by every new chat (server/agent-defaults.js, server/chat/chat.js). Nothing real is contacted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { NATIVE, defaultsOps } from '../app/provider-layer/server/providers/defaults.js';
import { AgentDefaults, NATIVE_KINDS } from '../app/provider-layer/server/agent-defaults.js';
import { modelRef, parseModelRef } from '../app/provider-layer/server/providers/hermes/translate.js';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';

const ops = kind => { const o = defaultsOps(kind); return { read: (l, p) => o.defaults(l, p), save: (l, p) => o.setDefaults(l, p) }; };
const copy = v => JSON.parse(JSON.stringify(v));
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) { if (v === null) delete a[k]; else if (v && typeof v === 'object' && !Array.isArray(v)) a[k] = merge(a[k] || {}, v); else a[k] = v; } return a; };

test('every provider with agents and models has a place for its default', () => {
  const kinds = BUILTIN_MANIFESTS.filter(m => m.implemented !== false && m.live && !m.internal && m.capabilities?.agents).map(m => m.id);
  assert.deepEqual([...NATIVE_KINDS].sort(), Object.keys(NATIVE).sort());
  for (const k of ['openclaw', 'hermes', 'codex', 'claude-code', 'mausbot', 'letta', 'paperclip', 'nanobot', 'agent-zero', 'opencode', 'antigravity']) assert.ok(kinds.includes(k), k);
  for (const k of kinds) assert.ok(NATIVE_KINDS.includes(k) || ['codex', 'claude-code', 'agent-zero', 'opencode', 'antigravity'].includes(k), 'nobody decided who keeps the default of ' + k);
});

// ------------------------------------------------------------------ the providers that keep it themselves
function openclaw({ older = false, readable = true } = {}) {
  const config = { agents: { defaults: { model: { primary: 'lab/one', fallbacks: ['lab/two'] } }, ...(older ? { list: [{ id: 'ops', thinkingDefault: 'low' }] } : { entries: { ops: { name: 'Ops' }, main: {} } }) } };
  const calls = [];
  let hash = 1;
  return { config, calls, hello: {}, grants: () => true, async request(method, p) {
    if (!/list$|get$/.test(method)) calls.push([method, copy(p)]);
    const e = config.agents.entries?.ops || {};
    if (method === 'agents.list') return { agents: [{ id: 'ops', model: e.model || config.agents.defaults.model, thinkingDefault: e.thinkingDefault || 'medium' }] };
    if (method === 'models.list') return { models: [{ provider: 'lab', id: 'one', name: 'One', tags: ['default'], thinkingLevels: [{ id: 'low' }, { id: 'high' }] }, { provider: 'lab', id: 'two', thinkingLevels: [] }, { provider: 'lab', id: 'away', available: false }] };
    if (method === 'config.get') { if (!readable) throw new Error('missing scope'); return { config: copy(config), hash: 'h' + hash }; }
    if (method === 'agents.update') { if (p.model) e.model = p.model; else delete e.model; hash++; return { ok: true }; }
    if (method === 'config.patch') { assert.equal(p.baseHash, 'h' + hash, 'the newest settings are the base'); merge(config, JSON.parse(p.raw)); hash++; return { ok: true, billingRouteWarnings: [{ message: 'Paid by the API key now' }] }; }
    throw new Error('unexpected ' + method);
  } };
}
test('OpenClaw: the agent\'s own entry; the general model is never shown as its choice; clearing gives it back', async () => {
  const { read, save } = ops('openclaw'), l = openclaw(), at = { agentKey: 'ops' };
  let d = await read(l, at);
  assert.deepEqual([d.model, d.fallback, d.effort, d.effortNow, d.inherit], [null, 'lab/one', null, 'medium', true]);
  assert.deepEqual(d.models.map(m => m.id), ['lab/one', 'lab/two'], 'a model that is not available is not offered');
  assert.deepEqual((await save(l, { ...at, model: 'lab/two', effort: 'high' })).warnings, ['Paid by the API key now']);
  d = await read(l, at); assert.deepEqual([d.model, d.effort], ['lab/two', 'high']);
  assert.deepEqual(l.calls.map(c => c[0]), ['agents.update', 'config.patch']);
  assert.deepEqual(JSON.parse(l.calls[1][1].raw), { agents: { entries: { ops: { thinkingDefault: 'high' } } } }, 'only this one setting');
  await save(l, { ...at, model: null, effort: null });
  assert.deepEqual(l.config.agents.entries, { ops: { name: 'Ops' }, main: {} });
  await assert.rejects(read(l, { agentKey: 'gone' }), { code: 'not_found' });
});
test('OpenClaw: an older settings layout, or settings that may not be read: the office keeps the level', async () => {
  const { read } = ops('openclaw');
  const d = await read(openclaw({ older: true }), { agentKey: 'ops' });
  assert.deepEqual([d.officeEffort, d.effort], [true, 'low']);
  assert.equal((await read(openclaw({ readable: false }), { agentKey: 'ops' })).officeEffort, true);
});
test('OpenClaw: the model is saved and the level fails: said as it is', async () => {
  const l = openclaw(), request = l.request;
  l.request = (m, p) => (m === 'config.patch' ? Promise.reject(new Error('changed since')) : request.call(l, m, p));
  await assert.rejects(ops('openclaw').save(l, { agentKey: 'ops', model: 'lab/two', effort: 'high' }), e => e.code === 'conflict' && /^The model is saved, the thinking level is not\./.test(e.message));
});

function hermes(agent = {}) {
  const l = { info: { version: '1.0.7' }, config: { agent }, model: ['lab', 'alpha-4.5'], writes: [], async whenConnected() {}, async request(m, p) {
    assert.equal(m, 'model.options'); assert.equal(p.profile, 'work');
    return { provider: l.model[0], model: l.model[1], providers: [{ slug: 'lab', name: 'Lab', authenticated: true, models: ['alpha-4.5', 'plain', 'dear'], capabilities: { 'alpha-4.5': { reasoning: true, reasoning_efforts: ['low', 'high'] }, plain: { reasoning: false } } }] };
  }, async rest(method, path, { query, body } = {}) {
    assert.equal(query.profile, 'work');
    if (method === 'GET') return copy(l.config);
    l.writes.push([path, copy(body)]);
    if (path === '/api/model/set') { if (body.model === 'dear' && !body.confirm_expensive_model) return { confirm_required: true, confirm_message: 'It costs a lot' }; l.model = [body.provider, body.model]; return { ok: true }; }
    assert.equal(path, '/api/config'); for (const [k, v] of Object.entries(body.config.agent)) l.config.agent[k] = typeof v === 'object' ? { ...l.config.agent[k], ...v } : v;
    return { ok: true };
  } };
  return l;
}
test('Hermes: the profile\'s model and level; an exception for one model that is in the way changes too; dear models ask', async () => {
  const { read, save } = ops('hermes'), at = { agentKey: 'work' };
  let l = hermes({ reasoning_effort: 'low' });
  let d = await read(l, at);
  assert.deepEqual([d.model, d.effort, d.inherit], ['lab:alpha-4.5', 'low', false]);
  assert.deepEqual(d.models.map(m => m.effort.map(e => e.id).includes('high')), [true, false, true]);
  await save(l, { ...at, effort: 'high' });
  assert.deepEqual(l.writes, [['/api/config', { profile: 'work', config: { agent: { reasoning_effort: 'high' } } }]]);
  // (Hermes finds an exception by another spelling of the model too)
  l = hermes({ reasoning_effort: 'low', reasoning_overrides: { 'other/alpha-4-5': 'none', plain: 'low' } });
  assert.equal((await read(l, at)).effort, 'none');
  await save(l, { ...at, effort: 'high' });
  assert.deepEqual(l.config.agent, { reasoning_effort: 'high', reasoning_overrides: { 'other/alpha-4-5': 'high', plain: 'low' } });
  await save(l, { ...at, effort: null }); assert.equal((await read(l, at)).effort, null);
  assert.equal((await read(hermes({ reasoning_effort: false }), at)).effort, 'none', 'switched off in its file');
  assert.deepEqual(await save(l, { ...at, model: 'lab:dear', effort: 'high' }), { confirm: 'It costs a lot' });
  assert.equal((await read(l, at)).effort, null, 'nothing is saved before the answer');
  await save(l, { ...at, model: 'lab:dear', effort: 'high', confirm: true });
  d = await read(l, at); assert.deepEqual([d.model, d.effort], ['lab:dear', 'high']);
});

test('Hermes: a provider somebody added, with a colon in its name, and a model with one', async () => {
  const { read, save } = ops('hermes'), at = { agentKey: 'work' }, l = hermes({}), request = l.request;
  l.model = ['custom:api.example.com', 'qwen3.6:27b'];
  l.request = async (m, p) => { const r = await request(m, p); r.providers.push({ slug: 'custom:api.example.com', name: 'Mine', authenticated: true, models: ['qwen3.6:27b', 'oss'] }); return r; };
  const d = await read(l, at); assert.equal(d.models.filter(m => m.id === d.model).length, 1); assert.deepEqual(parseModelRef(d.model), { provider: 'custom:api.example.com', model: 'qwen3.6:27b' });
  await save(l, { ...at, model: d.models.at(-1).id, effort: 'high' });
  assert.deepEqual([l.writes[0][1].provider, l.writes[0][1].model], ['custom:api.example.com', 'oss']);
  l.request = async (m, p) => { const r = await request(m, p); r.providers.push({ slug: 'custom', name: 'Custom endpoint', authenticated: true, api_url: 'http://10.0.0.2/v1', models: ['here'] }); return r; };
  await save(l, { ...at, model: 'custom:here' }); assert.deepEqual([l.writes.at(-1)[1].provider, l.writes.at(-1)[1].base_url], ['custom', 'http://10.0.0.2/v1'], 'an endpoint without a name goes with its address');
  assert.deepEqual(parseModelRef('custom:api.example.com:oss'), { provider: 'custom:api.example.com', model: 'oss' }, 'as chats kept it before');
  for (const [p, m] of [['lab', 'a:b'], ['100%', 'x'], ['custom', 'one'], ['a%3Ab', 'c']]) assert.deepEqual(parseModelRef(modelRef(p, m)), { provider: p, model: m });
});

test('MausBot: the whole selection is written; a level goes along only where the new model has it; not while the bot works', async () => {
  const { read, save } = ops('mausbot'), at = { agentKey: 'abc' }, writes = [];
  const bot = { id: 'abc', modelSelection: { instanceId: 'x', model: 'one', effort: 'high' } };
  const l = { admin: true, full: true, async request(method, url, body) {
    if (url === '/api/instances') return { instances: [{ instanceId: 'x', displayName: 'X', snapshot: { state: 'available' }, models: { options: [{ id: 'one', effortLevels: ['low', 'high'] }, { id: 'two', variants: [{ id: 'fast' }, { id: 'high' }] }, { id: 'three', effortLevels: [] }] } }] };
    if (method === 'PATCH') { assert.equal(url, '/api/bots/abc'); writes.push(body); bot.modelSelection = body.modelSelection; }
    return { bot };
  } };
  assert.deepEqual([(await read(l, at)).model, (await read(l, at)).effort], ['x:one', 'high']);
  await save(l, { ...at, model: 'x:two' });
  assert.deepEqual(writes, [{ modelSelection: { instanceId: 'x', model: 'two', variant: 'high' }, requireAvailableModel: true }]);
  await save(l, { ...at, model: 'x:three' }); assert.deepEqual(bot.modelSelection, { instanceId: 'x', model: 'three' });
  bot.busy = true; await assert.rejects(save(l, { ...at, model: 'x:one' }), { code: 'conflict' });
  bot.busy = false; assert.equal((await read({ ...l, admin: false }, at)).locked, 'pairing');
  await assert.rejects(save({ ...l, admin: false }, { ...at, effort: 'low' }), { code: 'forbidden' });
});

test('Letta: only what the settings of the agent\'s model declare, and nothing else of them changes', async () => {
  const { read, save } = ops('letta'), at = { agentKey: 'agent-one' };
  const settings = { openai: { provider_type: 'openai', temperature: 1, reasoning: { reasoning_effort: 'high', other: 1 } }, anthropic: { provider_type: 'anthropic', effort: null, thinking: { type: 'adaptive' } }, google: { provider_type: 'google_ai', thinking_config: { thinking_budget: 1024 } } };
  const a = { id: 'agent-one', model: 'openai/x', model_settings: copy(settings.openai), secrets: ['HIDDEN'] };
  const l = { config: { access: 'full' }, allowed: new Set(['agent-one']), async request(path, { method = 'GET', body } = {}) {
    if (path === '/models/') return ['openai/x', 'anthropic/y', 'google/z'].map(handle => ({ handle }));
    assert.equal(path, '/agents/agent-one');
    if (method === 'PATCH') { Object.assign(a, copy(body)); if (body.model) a.model_settings = copy(settings[body.model.split('/')[0]]); }
    return a;
  } };
  let d = await read(l, at);
  assert.deepEqual([d.model, d.effort, d.later], ['openai/x', 'high', true]); assert.ok(!JSON.stringify(d).includes('HIDDEN'));
  assert.deepEqual(d.models.map(m => m.effort?.length), [6, undefined, undefined], 'the levels of another model are not known yet');
  await save(l, { ...at, effort: 'minimal' });
  assert.deepEqual(a.model_settings, { provider_type: 'openai', temperature: 1, reasoning: { reasoning_effort: 'minimal', other: 1 } });
  await save(l, { ...at, model: 'anthropic/y' }); await save(l, { ...at, effort: 'max' });
  assert.deepEqual(a.model_settings, { provider_type: 'anthropic', effort: 'max', thinking: { type: 'adaptive' } });
  await save(l, { ...at, model: 'google/z' }); d = await read(l, at); assert.deepEqual(d.models.find(m => m.id === 'google/z').effort, []);
  await assert.rejects(save(l, { ...at, effort: 'low' }), { code: 'bad_effort' });
  await assert.rejects(read(l, { agentKey: 'agent-other' }), { code: 'not_found' });
});

test('Paperclip: the field of the agent\'s runner, guarded by its revision; its other settings stay out of sight', async () => {
  const { read, save } = ops('paperclip'), companyId = randomUUID(), id = randomUUID(), at = { agentKey: id };
  const c = { id, companyId, name: 'Ada', role: 'ceo', budgetMonthlyCents: 0, configurationRevision: 'a'.repeat(64), adapterType: 'codex_local', adapterConfig: { model: 'one', env: 'HIDDEN', modelReasoningEffort: 'ultra' } };
  const bodies = [];
  const l = { config: { access: 'full', companyId }, allowed: new Set([id]), async request(path, { method, body } = {}) {
    if (path.includes('/models?')) return [{ id: 'one' }, { id: 'two' }];
    if (method === 'PATCH') { bodies.push(body); if (body.expectedConfigurationRevision !== c.configurationRevision) throw Object.assign(new Error('changed'), { status: 409, code: 'conflict' }); Object.assign(c.adapterConfig, body.adapterConfig); c.configurationRevision = 'b'.repeat(64); }
    return c;
  } };
  const d = await read(l, at);
  assert.deepEqual([d.model, d.effort], ['one', 'ultra']); assert.ok(!JSON.stringify(d).includes('HIDDEN'));
  assert.deepEqual(d.models[0].effort.map(e => e.id), ['low', 'medium', 'high', 'xhigh', 'ultra'], 'the level that is set stays a choice');
  await save(l, { ...at, model: 'two', effort: 'high' });
  assert.deepEqual(bodies, [{ expectedConfigurationRevision: 'a'.repeat(64), adapterConfig: { model: 'two', modelReasoningEffort: 'high' } }]);
  await save(l, { ...at, effort: null }); assert.equal(c.adapterConfig.modelReasoningEffort, '');
  for (const [type, field] of [['claude_local', 'effort'], ['opencode_local', 'variant']]) { c.adapterType = type; await save(l, { ...at, effort: 'low' }); assert.equal(c.adapterConfig[field], 'low'); }
  c.adapterType = 'process'; assert.deepEqual((await read(l, at)).models[0].effort, [], 'a runner without levels offers none');
});

function nano() {
  const data = { runtime_config: {}, providers: [], model_presets: [
    { name: 'fast', label: 'Fast', model: 'm1', provider: 'p', active: true, reasoning_effort: 'low', reasoning_effort_values: ['', 'low', 'high'], temperature: 1 },
    { name: 'deep one', label: 'Deep', model: 'm2', provider: 'p', reasoning_effort: null, reasoning_effort_values: ['', 'low', 'high'] }, { name: 'plain', model: 'm3', provider: 'p' }] };
  const l = { config: { access: 'full' }, data, calls: [], read: async () => copy(data), async mutate(op, p) { l.calls.push([op, p]); Object.assign(data.model_presets.find(x => x.name === p.name), { reasoning_effort: p.reasoning_effort }); return {}; } };
  return l;
}
test('nanobot: the level is a part of each preset', async () => {
  const { read, save } = ops('nanobot'), l = nano();
  const d = await read(l, {});
  assert.deepEqual([d.model, d.fallback, d.effort, d.officeModel], [null, 'fast', 'low', true]);
  assert.deepEqual(d.models.map(m => [m.effortSet, m.effort.length]), [['low', 2], [null, 2], [null, 0]]);
  await save(l, { effort: 'high', target: 'deep%20one' });
  assert.deepEqual(l.calls, [['settings.model_configuration.update', { name: 'deep one', reasoning_effort: 'high' }]]);
  l.config.access = 'chat'; assert.deepEqual((await read(l, {})).models.map(m => m.effort.length), [0, 0, 0]);
});

// ------------------------------------------------------------------ the server's part
const P = { account: { id: 1, login: 'owner' } };
function office(kind, { got, list, config = { access: 'full' }, level = 'manage', state = 'connected', link } = {}) {
  const a = { id: 5, key: 'x', name: 'Ada', nativeId: 'main', connectionId: 9, enabled: true, ext: { v: 1, [kind]: { caps: {} } } }, sent = [], synced = [], audited = [];
  const c = { id: 9, kind, enabled: true, config, status: { state } };
  const agents = { get: id => (id === a.id ? a : null), canUse: () => true, level: () => level, setExt(id, k, v) { if (v === null) delete a.ext[k]; else a.ext[k] = v; } };
  const agentProviders = { params: (x, extra = {}) => ({ connectionId: '9', config: x.config, ...extra }), syncAfter: (...x) => synced.push(x), async call(k, op, p) {
    if (link && op !== 'models') return defaultsOps(kind)[op](link, p);
    if (op === 'setDefaults') { sent.push(p); const { model, effort } = p; if (model !== undefined) got.model = model; if (effort !== undefined) got.effort = effort; return {}; }
    return copy(op === 'defaults' ? got : list);
  } };
  const d = new AgentDefaults({ agents, connections: { get: () => c, level: () => level }, registry: { manifest: k => BUILTIN_MANIFESTS.find(m => m.id === k), implemented: () => true }, agentProviders, audit: { log: (what, x) => audited.push([what, x.detail]) } });
  const save = async change => d.save(P, { agent: 5, revision: (await d.read(P, 5)).revision, ...change }, { id: 1 });
  return { a, c, d, sent, synced, audited, save, read: () => d.read(P, 5) };
}
const L = (...ids) => ids.map(id => ({ id, label: id }));
const LIST = { default: 'big', models: [{ id: 'big', label: 'Big', effort: L('low', 'high'), effortDefault: 'low' }, { id: 'small', label: 'Small', effort: L('low') }, { id: 'none', label: 'None' }] };

test('the office keeps it for the others: saved with the agent, the provider is never written to', async () => {
  for (const kind of ['codex', 'claude-code', 'opencode', 'antigravity']) {
    const o = office(kind, { list: LIST, config: {} });
    let d = await o.read();
    assert.deepEqual([d.by, d.model, d.fallback, d.effort, d.can], ['office', null, 'big', null, { model: true, effort: true }], kind);
    await o.save({ model: 'big', effort: 'high' });
    assert.deepEqual(o.a.ext, { v: 1, [kind]: { caps: {} }, defaults: { model: 'big', effort: 'high' } });
    d = (await o.save({ model: 'small' })).defaults; assert.deepEqual([d.model, d.effort], ['small', null], 'a level the new model has not does not go along');
    await assert.rejects(o.save({ effort: 'high' }), { code: 'bad_effort' }); await assert.rejects(o.save({ model: 'other' }), { code: 'bad_model' });
    await o.save({ model: null, effort: 'high' }); assert.deepEqual(o.a.ext.defaults, { model: null, effort: 'high' }, 'a level for the provider\'s own model');
    await o.save({ effort: null }); assert.ok(!('defaults' in o.a.ext)); assert.equal(o.sent.length, 0);
    assert.ok(o.audited.every(([w, x]) => w === 'provider.change' && x.by === 'office' && !('model' in x)));
  }
});
test('Agent Zero: with its extension its presets; without it nothing is offered', async () => {
  const list = { default: null, current: null, models: [{ id: 'preset-1', label: 'Deep' }] };
  const o = office('agent-zero', { list, config: { enhanced: 'on' } });
  assert.deepEqual((await o.read()).can, { model: true, effort: false });
  await o.save({ model: 'preset-1' }); assert.deepEqual(o.a.ext.defaults, { model: 'preset-1', effort: null });
  assert.deepEqual((await office('agent-zero', { list, config: {} }).read()).why, 'none');
});
test('a provider that keeps it gets exactly what changed; a change meanwhile is never written over', async () => {
  const got = { ...copy(LIST), model: 'big', fallback: 'big', inherit: true, effort: 'low', effortNow: 'low' };
  const o = office('openclaw', { got });
  await o.save({ model: 'big', effort: 'high' }); assert.deepEqual(o.sent.map(({ model, effort }) => ({ model, effort })), [{ model: undefined, effort: 'high' }]); assert.equal(o.synced.length, 0);
  const seen = await o.read(); got.effort = 'low';
  await assert.rejects(o.d.save(P, { agent: 5, model: 'small', revision: seen.revision }), { code: 'conflict' });
  await o.save({ model: 'small', effort: 'low' }); assert.deepEqual([o.sent[1].model, o.sent[1].effort], ['small', undefined]); assert.equal(o.synced.length, 1);
  await o.save({ model: 'small', effort: null }); assert.equal(o.sent[2].effort, null);
  assert.ok(!('defaults' in o.a.ext)); assert.equal((await o.save({})).defaults.model, 'small');
});
test('an OpenClaw that has no place for the level: the provider keeps the model, the office the level', async () => {
  const got = { ...copy(LIST), model: 'big', fallback: 'big', inherit: true, effort: null, effortNow: 'low', officeEffort: true };
  const o = office('openclaw', { got });
  const { defaults: d } = await o.save({ model: 'big', effort: 'high' });
  assert.deepEqual([d.by, d.effortBy, d.effort], ['provider', 'office', 'high']); assert.deepEqual(o.a.ext.defaults, { model: null, effort: 'high' }); assert.equal(o.sent.length, 0);
  assert.deepEqual(o.d.forNew(o.a, {}, { ...LIST }), { model: null, effort: 'high' });
});
test('nanobot: the office keeps the preset for new chats, the level goes into that preset', async () => {
  const link = nano(), o = office('nanobot', { link });
  await o.save({ model: 'deep%20one', effort: 'high' });
  assert.deepEqual(o.a.ext.defaults, { model: 'deep%20one', effort: null }); assert.equal(link.data.model_presets[1].reasoning_effort, 'high'); assert.equal(link.data.model_presets[0].reasoning_effort, 'low');
  const d = await o.read(); assert.deepEqual([d.model, d.effort, d.by], ['deep%20one', 'high', 'office']);
  const chat = office('nanobot', { link: Object.assign(nano(), { config: { access: 'chat' } }), config: { access: 'chat' } });
  assert.deepEqual((await chat.read()).can, { model: true, effort: false });
});
test('who may not change it: read only with the reason, and refused by the server', async () => {
  const got = { ...copy(LIST), model: 'big', effort: 'low' };
  for (const [kind, more, why] of [['codex', { level: 'use' }, 'manager'], ['openclaw', { state: 'offline' }, 'offline'], ['letta', { config: { access: 'chat' } }, 'access'], ['paperclip', { config: {} }, 'access'],
    ['openclaw', { config: { access: 'chat' } }, 'access'], ['hermes', { config: { access: 'chat' } }, 'access']]) {
    const o = office(kind, { got: copy(got), list: LIST, ...more }), d = await o.read();
    assert.deepEqual([d.why, d.can], [why, { model: false, effort: false }], kind + ' ' + why);
    const status = why === 'offline' ? 503 : 403;
    await assert.rejects(o.save({ model: 'small' }), { status }); await assert.rejects(o.save({ effort: 'high' }), { status }); assert.equal(o.sent.length, 0);
  }
  const o = office('codex', { list: LIST });
  for (const bad of [{ model: 5 }, { model: 'a b' }, { effort: 'HIGH' }, { effort: {} }]) await assert.rejects(o.save(bad), { status: 400 });
  await assert.rejects(o.d.read(P, 77), { status: 404 });
});

test('a new chat: the default unless the person chose; its level only with its model and only where it is offered', () => {
  const o = office('codex', { list: LIST }), f = (chosen, list = LIST) => { const r = o.d.forNew(o.a, chosen, list); return [r.model, r.effort]; };
  assert.deepEqual(f({}), [null, null], 'nothing is set: as before'); assert.equal(o.d.shown(o.a, LIST), LIST);
  o.a.ext.defaults = { model: 'big', effort: 'high' };
  assert.deepEqual(f({}), ['big', 'high']); assert.deepEqual(f({ effort: 'low' }), ['big', 'low']); assert.deepEqual(f({ model: 'big' }), ['big', 'high']);
  assert.deepEqual(f({ model: 'small' }), ['small', null]); assert.deepEqual(f({}, null), ['big', 'high'], 'no list: the provider says itself what it does not have');
  const s = o.d.shown(o.a, LIST); assert.deepEqual([s.default, s.models[0].effortDefault, s.models[0].effortFrom, s.models[1].effortFrom], ['big', 'high', 'agent', undefined]); assert.equal(LIST.models[0].effortDefault, 'low');
  o.a.ext.defaults = { model: 'small', effort: 'high' }; assert.deepEqual(f({}), ['small', null]);
  o.a.ext.defaults = { model: 'retired', effort: 'high' }; assert.deepEqual(f({}), [null, null], 'a model that is gone is not used');
  o.a.ext.defaults = { model: { x: 1 }, effort: 'NO' }; assert.deepEqual(f({}), [null, null], 'nothing odd leaves the record');
});
test('a default that is no longer offered is said, not hidden', async () => {
  const o = office('codex', { list: LIST }); o.a.ext.defaults = { model: 'retired', effort: 'high' };
  const d = await o.read(); assert.deepEqual([d.gone, d.model, d.models[0].id], [true, 'retired', 'retired']);
  await o.save({ model: 'big', effort: 'high' }); assert.equal((await o.read()).gone, undefined);
});
