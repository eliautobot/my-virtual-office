// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Exercise the actual routes and provider helper; the peer holds a reply until the test releases it.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { remoteOffice } from './remote-office.mjs';

const agent = { id: 'agent-' + randomUUID(), name: 'Desk', agent_type: 'letta_v1_agent', model: 'lab/model' };
const chat = { id: 'conv-' + randomUUID(), agent_id: agent.id, created_at: new Date().toISOString() };
let deny = false, writes = 0, release;
const pending = new Promise(done => { release = done; });
await remoteOffice('letta', {}, async ({ key, req }) => {
  assert.equal(req.headers.authorization, 'Bearer ' + key);
  if (deny) return [401, {error:'PRIVATE-UPSTREAM'}];
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/v1/agents/') return [200, [agent]];
  if (path === '/v1/agents/' + agent.id) return [200, agent];
  if (path === '/v1/conversations/') return [200, req.method === 'POST' ? chat : []];
  if (path === '/v1/conversations/' + chat.id) return [200, chat];
  assert.equal(path, '/v1/conversations/' + chat.id + '/messages');
  if (req.method === 'GET') return [200, []];
  writes++;
  await pending;
  return [200, {messages: [{id: 'message-' + randomUUID(), message_type: 'assistant_message',
    agent_id: agent.id, conversation_id: chat.id, content: 'Only once'}], stop_reason: {stop_reason: 'end_turn'}}];
}, async ({ id, call, send, finish, list, until }) => {
  const reconnect = status => call('agent-providers/reconnect', {id}, status);
  const state = async () => (await list()).providers.find(p => p.id === id).status;
  const run = await send('Hold');
  try {
    await until(() => writes === 1, 'first write');
    assert.equal((await reconnect(409)).code, 'busy');
    for (const path of ['connections/update','connections/test','connections/remove','agent-providers/remove'])
      assert.equal((await call(path,{id,enabled:false},409)).code,'busy');
    assert.equal((await state()).state, 'connected');
  } finally { release(); }
  assert.equal((await finish(run)).text, 'Only once');
  deny = true;
  const refusal = await reconnect(502);
  assert.equal(refusal.code, 'unauthorized');
  assert.notEqual(refusal.ok, true);
  assert(!JSON.stringify(refusal).includes('PRIVATE-UPSTREAM'));
  assert.equal((await state()).state, 'error');
  deny = false;
  assert.deepEqual(await reconnect(), {ok:true, state:'connected', agents:1});
  assert.equal((await state()).state, 'connected');
  assert.equal(writes, 1);
  await call('connections/update', {id, enabled:false});
  assert.equal((await reconnect(409)).code, 'switched_off');
  for (const action of ['test','refresh','discover'])
    assert.equal((await call('connections/'+action,{id},409)).code,'switched_off');
  assert.equal((await state()).state, 'offline');
});
console.log('PASS idle-only reconnect, failed credential, verified recovery, disabled desk and no duplicate sends');
