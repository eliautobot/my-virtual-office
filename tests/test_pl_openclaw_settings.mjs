// Hermetic native Settings contract. No live connections, config reads or writes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MENU_READ, MENU_WRITE, menuCall, OFFICE_CALLS } from '../app/provider-layer/server/providers/openclaw/menu.js';
import { indexFields, patchFor } from '../app/provider-layer/client/js/ui/providers/openclaw-settings.js';

const schema = {
  uiHints: { 'providers.*.auth': { sensitive: true }, 'routes[].custom': { sensitive: true }, 'providers.*.access': { label: 'Access' } },
  schema: { properties: {
    providers: { type: 'object', additionalProperties: { type: 'object', properties: {
      auth: { type: 'string', default: 'private:default', examples: ['private:example'] }, access: { anyOf: [{ type: 'boolean' }, { const: 'auto' }, { const: 'ultrafast' }] },
      list: { type: 'array', items: { type: 'string' } },
    } } },
    routes: { type: 'array', items: { type: 'object' } },
    model: { anyOf: [{ type: 'string' }, { type: 'object', properties: { primary: { type: 'string' } } }] },
  } },
};
const config = {
  providers: { 'test.example': { auth: 'private:a', access: 'auto', list: ['x', 'y'] } }, routes: [{ custom: 'private:b' }],
  env: { vars: { SIMPLE: 'private:c' } }, custom: '__OPENCLAW_REDACTED__', test: { headers: { 'x-test': 'private:d' } },
};
function link(extra = {}, admin = true) {
  const answers = {
    'config.schema': schema, 'config.get': { config, hash: 'h1', valid: true, raw: 'private:e', issues: [{ path: 'x', message: 'private:f' }],
      configRevisionHash: 'cfg1', appliedConfigHash: 'cfg0', sourceConfig: { providers: config.providers } },
    'config.patch': { ok: true, hash: 'h2', changedPaths: ['model.primary'], config: { custom: 'private:g' } }, ...extra,
  };
  return { hello: {}, grants: () => admin, requests: [], async request(method, params) {
    this.requests.push({ method, params });
    assert.ok(Object.hasOwn(answers, method), 'unexpected RPC: ' + method);
    const v = answers[method]; return typeof v === 'function' ? v(params) : v;
  } };
}
test('menu reads are bounded to the operator panel and plugin approval is a write', () => {
  assert.equal(new Set(MENU_READ).size, MENU_READ.length);
  for (const key of ['cron.status', 'cron.runs', 'approval.history', 'plugin.approval.list', 'sessions.describe', 'sessions.search',
    'usage.status', 'usage.cost', 'node.list', 'device.pair.list', 'diagnostics.capabilities', 'memory.status']) {
    assert.ok(MENU_READ.includes(key)); assert.ok(!OFFICE_CALLS.includes(key));
  }
  assert.ok(MENU_WRITE.includes('plugin.approval.resolve') && !MENU_READ.includes('plugin.approval.resolve'));
});
test('one schema read per connection; a refresh, reconnect or plugin reload invalidates the cached schema', async () => {
  const l = link({ 'plugins.setEnabled': {} });
  await Promise.all([menuCall(l, 'settings.outline'), menuCall(l, 'config.get')]);
  const reads = () => l.requests.filter(r => r.method === 'config.schema').length;
  assert.equal(reads(), 1);
  await menuCall(l, 'settings.outline', { refresh: true }); assert.equal(reads(), 2);
  l.hello = {};
  await menuCall(l, 'settings.outline'); assert.equal(reads(), 3);
  await menuCall(l, 'plugins.setEnabled');
  await menuCall(l, 'settings.outline'); assert.equal(reads(), 4);
});
test('a failed schema read does not poison a later retry or allow an unredacted config through', async () => {
  let n = 0;
  const l = link({ 'config.schema': () => ++n === 1 ? null : schema });
  await assert.rejects(menuCall(l, 'config.get'), /schema/);
  assert.equal((await menuCall(l, 'config.get')).hash, 'h1');
});
test('redacts wildcard hints, dotted keys, arrays, headers, environment and raw source; retains revision metadata', async () => {
  const cfg = await menuCall(link(), 'config.get');
  assert.doesNotMatch(JSON.stringify(cfg), /private:|__OPENCLAW_REDACTED__/);
  for (const v of [cfg.config.providers['test.example'].auth, cfg.config.routes[0].custom, cfg.config.custom, cfg.config.env.vars.SIMPLE]) {
    assert.deepEqual(v, { secret: true, set: true });
  }
  assert.equal(cfg.configRevisionHash, 'cfg1'); assert.equal(cfg.appliedConfigHash, 'cfg0');
  assert.deepEqual(cfg.issues, [{ path: 'x' }]);
  const all = Array.from({ length: 550 }, (_, i) => String(i));
  assert.equal((await menuCall(link({ 'config.get': { config: { all } } }), 'config.get')).config.all.length, all.length);
});
test('schema index keeps typed alternatives, masked arrays locked, model unions and literal keys in revision-guarded patches', async () => {
  const l = link();
  const outline = await menuCall(l, 'settings.outline'), cfg = await menuCall(l, 'config.get');
  assert.doesNotMatch(JSON.stringify(outline), /private:/);
  const fields = indexFields(outline, cfg), find = key => fields.find(f => f.parts.at(-1) === key);
  assert.ok(find('routes').locked); assert.ok(find('auth').secret);
  assert.equal(find('primary').kind, 'string'); assert.equal(find('access').label, 'Access');
  assert.deepEqual(find('access').choices, [true, false, 'auto', 'ultrafast']);
  assert.equal(find('list').kind, 'lines'); assert.equal(find('list').configured, true);
  const draft = new Map([['a', { field: find('access'), value: false }], ['b', { field: find('list'), value: null }]]);
  const params = patchFor(draft, cfg.hash);
  assert.deepEqual(JSON.parse(params.raw), { providers: { 'test.example': { access: false, list: null } } });
  assert.deepEqual(params.replacePaths, ['providers.test.example.list']); assert.equal(params.baseHash, 'h1');
  const out = await menuCall(l, 'config.patch', params);
  assert.equal(out.hash, 'h2'); assert.equal(out.config, undefined); assert.deepEqual(l.requests.at(-1).params, params);
  draft.set('c', { field: find('routes'), value: [] });
  assert.throws(() => patchFor(draft, cfg.hash));
  assert.equal(indexFields(outline, { config: { model: 'provider/id' } }).find(f => f.path === 'model').kind, 'string');
});
test('reject unsafe, unversioned, malformed and overbroad patches before dispatch', async () => {
  const l = link();
  for (const raw of ['{}', 'null', '{bad', '[1]', '{"x":1e400}', '{"x":"__OPENCLAW_REDACTED__"}',
    '{"x":{"secret":true,"set":true}}', '{"a":{"__proto__":1}}', '{"constructor":{"prototype":true}}']) {
    await assert.rejects(menuCall(l, 'config.patch', { raw, baseHash: 'h' }));
  }
  await assert.rejects(menuCall(l, 'config.patch', { raw: '{"a":2}' }));
  await assert.rejects(menuCall(l, 'config.patch', { raw: '{"a":[]}', baseHash: 'h', replacePaths: ['other'] }));
  await assert.rejects(menuCall(l, 'config.apply', {}));
  assert.deepEqual(l.requests, []);
  const denied = link({}, false);
  await assert.rejects(menuCall(denied, 'config.patch', { raw: '{"a":2}', baseHash: 'h' }), /Full access/);
  await assert.rejects(menuCall(denied, 'device.pair.list'), /Pairing/);
  assert.deepEqual(denied.requests, []);
});
test('no replay or echo of rejected config; pairing inventory omits all key material', async () => {
  for (const [reason, code] of [['changed since last read', 'conflict'], ['invalid value', 'invalid'], ['connection lost', 'unconfirmed']]) {
    const l = link({ 'config.patch': () => { throw new Error(reason + ': private:a'); } });
    await assert.rejects(menuCall(l, 'config.patch', { raw: '{"x":"private:a"}', baseHash: 'h1' }), e => e.code === code && !e.message.includes('private:'));
    assert.equal(l.requests.length, 1);
  }
  const inventory = await menuCall(link({ 'device.pair.list': { paired: [{ deviceId: 'd1', token: 'private:a', publicKey: 'private:b' }] } }), 'device.pair.list');
  assert.equal(inventory.paired[0].deviceId, 'd1'); assert.doesNotMatch(JSON.stringify(inventory), /private:/);
});
