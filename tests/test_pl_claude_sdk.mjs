// End-to-end against the real optional Agent SDK + Claude Code binary, not an account.
// A separate test-only adapter points only the disposable CLI at this loopback stub. No user credentials or prompts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHost } from '../app/provider-layer/vo-host.mjs';
import { signPrincipal, principalOf } from '../app/provider-layer/vo-router.mjs';
const mod = new URL('../app/provider-layer/server/providers/claude-code/', import.meta.url);
const sdk = fs.existsSync(new URL('node_modules/@anthropic-ai/claude-agent-sdk', mod));
const secret = randomUUID(), token = 'synthetic-' + randomUUID();
const owner = signPrincipal(secret, { role: 'owner', via: 'loopback', authAt: Date.now(), csrf: null });
const until = async (f, reason) => {
  for (let i=0; i<350; i++) { const value = await f(); if (value) return value; await sleep(30); }
  assert.fail('Timed out waiting for ' + reason);
};
const listen = async s => { await new Promise(r => s.listen(0, '127.0.0.1', r)); return 'http://127.0.0.1:' + s.address().port; };

function stub(requests) {
  return http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (!req.url.startsWith('/v1/messages') || req.headers['x-api-key'] !== token) { res.writeHead(404); res.end(); return; }
    const m = JSON.parse(body);
    requests.push(m);
    const id = 'msg_' + requests.length;
    const last = JSON.stringify(m.messages.at(-1).content);
    if (last.includes('hold-open')) return;
    const ask = /want-(read|write|outside)/.exec(last)?.[1];
    const input = ask === 'write' ? { file_path: 'state.txt', content: 'approved edit' } :
      { file_path: ask === 'outside' ? '../secret.txt' : 'state.txt' };
    const text = 'Local response ' + id;
    const block = ask ? { type: 'tool_use', id: 'toolu_' + id, name: ask === 'write' ? 'Write' : 'Read', input }
      : { type: 'text', text };
    const usage = { input_tokens: 20, output_tokens: 4 };
    const full = { id, type: 'message', role: 'assistant', content: [block], model: m.model, stop_reason: ask ? 'tool_use' : 'end_turn', stop_sequence: null, usage };
    if (!m.stream) { res.setHeader('content-type','application/json'); res.end(JSON.stringify(full)); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, rest) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...rest }) + '\n\n');
    send('message_start', { message: { ...full, stop_reason: null, content: [], usage: { input_tokens: 20, output_tokens: 0 } } });
    send('content_block_start', { index: 0, content_block: ask ? { ...block, input: {} } : { type: 'text', text: '' } });
    if (ask) send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    else for (const word of ['Local ', 'response ', id]) send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: full.stop_reason, stop_sequence: null }, usage });
    send('message_stop', {}); res.end();
  });
}

test('Claude Code: real SDK, isolated provider helper, office account, streaming, resume, scope, approvals and stop',
  { skip: !sdk && 'Install the optional Claude Code packages to run the SDK integration test', timeout: 60000 }, async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-cc-test-'));
    const project = path.join(tmp, 'project'), file = path.join(project, 'state.txt');
    fs.mkdirSync(project); fs.writeFileSync(file, 'before'); fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside');
    const requests = [], stubApi = stub(requests), endpoint = await listen(stubApi);
    const worker = path.join(tmp, 'worker.mjs');
    fs.writeFileSync(worker, `import { createClaudeAdapter } from '${mod}adapter.js';
      import { loadRuntime } from '${mod}runtime.js';
      export default createClaudeAdapter({
        account: async () => [{id:'claude-local'}],
        runtime: async () => {
          const sdk = await loadRuntime();
          return {query: ({prompt, options}) => {
            options.env.ANTHROPIC_BASE_URL = '${endpoint}';
            return sdk.query({prompt, options});
          }};
        }
      });`);
    const opts = { data: path.join(tmp, 'layer'), officeDir: tmp, secret, adapters: [worker] };
    let h, url;
    const events = [];
    async function open() {
      h = await createHost(opts); url = await listen(h.server);
      await until(() => h.host.status().running, 'helper');
      h.providerBus.on(e => events.push(e));
    }
    async function api(p, body, expected = 200) {
      const r = await fetch(url + '/api/' + p, { method: body ? 'POST' : 'GET',
        headers: { 'x-vo-principal': owner, 'content-type':'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const data = await r.json();
      assert.ok(!JSON.stringify(data).includes(token), 'no credential in responses');
      assert.equal(r.status, expected, JSON.stringify(data).slice(0, 250));
      return data;
    }
    t.after(async () => {
      await h?.close(); stubApi.closeAllConnections(); stubApi.close();
      fs.rmSync(tmp, { force: true, recursive: true });
    });
    await open();
    const kind = 'claude-code';
    assert.ok((await api('agent-providers')).kinds.some(k => k.id === kind && k.menu === kind && k.addable));
    const fields = { kind, label: 'Project', scope: 'installation', config: { agentName: 'Ada', access: 'edit', folder: project }, secrets: { apiKey: token } };
    await api('connections', { ...fields, scope: 'account' }, 403);
    await api('connections', { ...fields, secrets: {} }, 400);
    const { id } = await api('connections', fields);
    const lookup = async () => (await api('agent-providers')).providers.find(x => x.id === id);
    const waitReady = async () => until(async () => {
      const p = await lookup();
      if (p?.status?.state === 'error') assert.fail(JSON.stringify(p.status));
      return p?.status?.state === 'connected' && p.agents[0];
    }, 'agent');
    const desk = await waitReady();
    assert.equal(desk.name,'Ada');
    const agent = desk.id;
    const guest = principalOf({role:'member',via:'token'});
    h.agents.share(agent,'role','member','use');
    assert.equal(h.chat.canChat(guest,agent).reason,'forbidden');
    const guestSession = h.chat.createSession(guest,agent,'guest').id;
    await assert.rejects(h.chat.startRun(guest,{agent,session:guestSession,input:'not allowed'}),{code:'forbidden'});
    assert.ok(!JSON.stringify(h.connections.get(id).config).includes(token));
    await api('connections/update',{id,config:{agentName:'Ada 2'}});
    await until(async()=>(await lookup()).agents[0]?.name === 'Ada 2','desk rename');
    assert.equal((await lookup()).agents[0].id,agent);
    const info = await api('agent-providers/call', { id, method:'workspace.info' });
    assert.deepEqual(info.tools, ['Read','Glob','Grep','Edit','Write']);
    assert.ok(info.version);
    assert.ok((await api('providers/models?agent=' + agent)).models.some(m => m.id === 'claude-local'));
    assert.equal(requests.length,0, 'setup sent no model prompts');
    const session = (await api('chat-sessions/create', { agent })).session.id;
    const run = async input => (await api('providers/runs', { agent, session, input, model: 'claude-local' })).runId;
    const ev = (rid, type) => events.filter(x => x.runId === rid && x.type === type);
    const wait = (rid, type) => until(() => {
      if (type !== 'run.end' && ev(rid,'run.end').length) assert.fail('Ended before ' + type + ': ' + JSON.stringify(events.filter(x => x.runId === rid).map(x => [x.type,x.error,x.status])).slice(0,400));
      return ev(rid, type)[0];
    }, type);
    let rid = await run('first-turn');
    const result = await wait(rid, 'run.end');
    assert.equal(result.status,'ok',result.error);
    assert.equal(ev(rid,'run.delta').map(x => x.text).join(''), result.text);
    assert.match(result.text,/^Local response msg_\d+$/);
    assert.equal(result.tokensOut,4);
    t.diagnostic('Claude Code ' + info.version + ' · streamed API reply arrived once');
    await h.close(); h = null;
    await open(); assert.equal((await waitReady()).id,agent);
    rid = await run('second-turn');
    const next = await wait(rid,'run.end');
    assert.equal(next.status,'ok',next.error);
    assert.equal(next.sessionKey,result.sessionKey);
    assert.ok(requests.some(m => /first-turn/.test(JSON.stringify(m.messages)) && /second-turn/.test(JSON.stringify(m.messages))));
    const history = await api('providers/history?agent=' + agent + '&session=' + session + '&limit=100');
    assert.deepEqual(history.messages.map(x=>x.text), ['first-turn',result.text,'second-turn',next.text]);
    const feed = 'providers/history?agent=' + agent + '&session=' + session + '&limit=2';
    const tail = await api(feed);
    assert.ok(tail.before); assert.equal(tail.historySource,'mirror');
    const first = await api(feed + '&before=' + encodeURIComponent(tail.before));
    assert.deepEqual([...first.messages,...tail.messages].map(x=>x.text),history.messages.map(x=>x.text));
    t.diagnostic('Same desk, paged history and same conversation after a full helper/DB restart');
    for (const [message, decision] of [['want-read','allow-once'],['want-write','deny'],['want-write','allow-once']]) {
      rid = await run(message);
      const a = await wait(rid,'approval.requested');
      assert.deepEqual(a.options, ['allow-once','deny']);
      assert.match(a.command,/state\.txt/);
      assert.equal(fs.readFileSync(file,'utf8'),'before');
      await api('providers/approvals', { run: rid, approval: a.approvalId, decision });
      assert.equal((await wait(rid,'run.end')).status,'ok');
      assert.equal(ev(rid,'approval.resolved').length,1);
      assert.equal(fs.readFileSync(file,'utf8'), message === 'want-write' && decision !== 'deny' ? 'approved edit' : 'before');
    }
    rid = await run('want-outside');
    await wait(rid,'run.end');
    assert.equal(ev(rid,'approval.requested').length,0);
    assert.ok(!JSON.stringify(requests.at(-1).messages).includes('"outside"'));
    t.diagnostic('Read approval, declined edit, approved edit and out-of-folder rejection');
    rid = await run('hold-open');
    await until(() => JSON.stringify(requests.at(-1)).includes('hold-open'),'active prompt');
    await api('providers/interrupt',{run:rid});
    assert.equal((await wait(rid,'run.end')).status, 'stopped');
    await sleep(80); assert.equal(ev(rid,'run.end').length,1);
    const second = await api('connections',{ ...fields, config: { access: 'chat' } });
    const other = await until(async () => (await api('agent-providers')).providers.find(p => p.id === second.id)?.agents?.[0], 'other desk');
    assert.notEqual(other.id,agent);
    const sid = (await api('chat-sessions/create',{agent:other.id})).session.id;
    const reply = await api('providers/runs',{agent:other.id,session:sid,input:'clean-chat'});
    assert.equal((await wait(reply.runId,'run.end')).status,'ok');
    const otherAsk = requests.find(q => JSON.stringify(q).includes('clean-chat'));
    assert.equal(otherAsk.tools.length,0); assert.ok(!JSON.stringify(otherAsk).includes('first-turn'));
    assert.ok(!JSON.stringify(events).includes(token));
    await api('agent-providers/remove',{id:second.id});
    assert.equal((await lookup()).agents[0].id,agent);
    t.diagnostic('Stop, independent second desk, tool-free chat and removal');
    await api('connections/update',{id,config:{access:'chat'}});
    await waitReady();
    await until(async () => (await api('agent-providers/call',{id,method:'workspace.info'})).access === 'chat','tool-free switch');
    rid = await run('next-chat-after-switch');
    const end = await wait(rid,'run.end');
    assert.equal(end.status,'ok',end.error);
    const switched = requests.find(q => JSON.stringify(q).includes('next-chat-after-switch'));
    assert.equal(switched.tools.length,0); assert.match(JSON.stringify(switched.messages),/first-turn/);
    t.diagnostic('Switch to chat only while retaining the thread');
  });
