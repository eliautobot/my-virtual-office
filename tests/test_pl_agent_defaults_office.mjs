// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// An agent's default through a whole office (its server, the provider layer, the helper process and a stand-in provider):
// Agent Zero, where the office keeps it and a new chat starts with it, and Letta, which keeps it itself.
// Run: node tests/test_pl_agent_defaults_office.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { remoteOffice } from './remote-office.mjs';

const child = spawn('python3', ['-B', '-u', fileURLToPath(new URL('fixtures/agent-zero/extension.py', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = [];
createInterface({ input: child.stdout }).on('line', s => waiting.shift()(JSON.parse(s)));
const zero = data => new Promise(resolve => { waiting.push(resolve); child.stdin.write(JSON.stringify(data) + '\n'); });
const starts = [];
const defaultsAt = call => async agent => (await call('providers/agent-defaults?agent=' + agent)).defaults;
try {
  await remoteOffice('agent-zero', { enhanced: 'on', profile: 'developer', project: 'studio' }, async ({ req, data }) => {
    if (req.url === '/api/api_log_get') return data.context_id ? zero({ ...data, op: 'log' }) : [400, { error: 'context_id is required' }];
    if (data.op === 'start') starts.push(data);
    return zero(data);
  }, async ({ call, agent, session, finish }) => {
    const read = defaultsAt(call), models = s => call('providers/models?agent=' + agent + '&session=' + s), chat = async () => (await call('chat-sessions/create', { agent, label: 'New' })).session.id;
    const say = (s, more) => call('providers/runs', { agent, session: s, input: 'Test', ...more });
    await finish(await say(session));
    assert.ok(!starts.at(-1).model, 'nothing set: Agent Zero decides, as before');
    const d = await read(agent), [first, second] = d.models.map(m => m.id);
    assert.deepEqual([d.by, d.model, d.can], ['office', null, { model: true, effort: false }]);
    await call('providers/agent-defaults', { agent, model: second, revision: 'old' }, 409);
    const saved = await call('providers/agent-defaults', { agent, model: second, effort: null, revision: d.revision });
    assert.equal(saved.defaults.model, second); assert.equal((await read(agent)).model, second);
    const a = await chat();
    assert.equal((await models(a)).default, second, 'the picker of a new chat shows it before the first message');
    assert.notEqual((await models(session)).default, second, 'a chat under way does not change');
    const live = await say(a); await finish(live);
    assert.equal(starts.at(-1).model, second); assert.equal((await call('chat-sessions?agent=' + agent)).sessions.find(s => s.id === a).model, second, 'the chat has it from then on');
    const b = await chat(); await finish(await say(b, { model: first })); assert.equal(starts.at(-1).model, first, 'what the person chooses counts');
    await call('providers/agent-defaults', { agent, model: null, revision: (await read(agent)).revision });
    const c = await chat(); await finish(await say(c)); assert.ok(!starts.at(-1).model);
  });
  console.log('[PASS] kept by the office: every new chat starts with it, a chosen model counts more, a chat under way stays');

  const id = 'agent-one', a = { id, name: 'Ada', model: 'openai/x', model_settings: { provider_type: 'openai', reasoning: { reasoning_effort: 'high' } } }, writes = [];
  const letta = async ({ req, data }) => {
    const path = req.url.replace(/^\/v1/, '');
    if (path.startsWith('/agents/?')) return [200, [a]];
    if (path.startsWith('/agents/' + id)) { if (req.method === 'PATCH') { writes.push(data); Object.assign(a, data); } return [200, a]; }
    if (path.startsWith('/models/')) return [200, [{ handle: 'openai/x' }, { handle: 'openai/y' }]];
    return [200, []];
  };
  await remoteOffice('letta', { access: 'full' }, letta, async ({ call, agent }) => {
    const read = defaultsAt(call), d = await read(agent);
    assert.deepEqual([d.by, d.model, d.effort, d.later], ['provider', 'openai/x', 'high', true]);
    const { defaults } = await call('providers/agent-defaults', { agent, model: 'openai/x', effort: 'low', revision: d.revision });
    assert.equal(defaults.effort, 'low'); assert.deepEqual(writes, [{ model_settings: { provider_type: 'openai', reasoning: { reasoning_effort: 'low' } } }]);
    await call('providers/agent-defaults', { agent, effort: 'enormous', revision: defaults.revision }, 400); assert.equal(writes.length, 1);
  });
  await remoteOffice('letta', { access: 'chat' }, letta, async ({ call, agent }) => {
    const d = await defaultsAt(call)(agent);
    assert.deepEqual([d.why, d.model, d.can], ['access', null, { model: false, effort: false }]);
    await call('providers/agent-defaults', { agent, effort: 'low', revision: 'x' }, 403); assert.equal(writes.length, 1);
  });
  console.log('[PASS] kept by the provider: read and saved there, only the setting that changed, never through a chat-only connection');
} finally { child.kill(); }
