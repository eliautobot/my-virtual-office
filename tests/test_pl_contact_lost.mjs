// What a provider's adapter says when there is no contact: node tests/test_pl_contact_lost.mjs
//
// Never connected: nothing was sent ('not_sent'), so the office may try again by itself. Contact lost during a turn: nobody
// knows how it went ('interrupted'), so it must not. provider_layer_turns.run_turn goes by exactly these two words.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RunTranslator } from '../app/provider-layer/server/providers/openclaw/translate.js';

const dir = new URL('../app/provider-layer/server/providers/', import.meta.url);
let passed = 0;
const pass = t => { passed += 1; console.log('ok - ' + t); };

for (const kind of ['openclaw', 'hermes', 'codex']) {
  const chat = Object.values(await import(new URL(kind + '/chat.js', dir))).find(x => typeof x === 'function' && x.prototype && x.prototype.run);
  assert.ok(chat, kind + ' has a chat with run()');
  for (const code of ['timeout', 'not_connected', 'pairing']) {
    const link = { whenConnected: () => Promise.reject(Object.assign(new Error('No answer'), { code, fix: 'Start it' })) };
    await assert.rejects(chat.prototype.run.call({ link }, { runId: 'r1', input: 'hello' }), e => e.code === 'not_sent' && e.message === 'No answer' && e.fix === 'Start it');
  }
}
pass('OpenClaw, Hermes and Codex: a provider that cannot be reached got nothing, and says so');

const said = [], tr = new RunTranslator({ emit: e => said.push(e) });
tr.feed({ event: 'chat', payload: { state: 'delta', deltaText: 'Half of' } });
tr.feed({ event: 'chat', payload: { state: 'interrupted', errorMessage: 'The connection to OpenClaw was lost' } });
const end = said.at(-1);
assert.deepEqual([end.type, end.status, end.error], ['run.end', 'interrupted', 'The connection to OpenClaw was lost']);
assert.equal(tr.ended, true);
const source = fs.readFileSync(new URL('openclaw/chat.js', dir), 'utf8');
assert.equal((source.match(/state: 'error', errorMessage: (why|'The connection)/g) || []).length, 0, 'a lost connection is never an error of the agent');
pass('OpenClaw: contact lost during an answer ends it as interrupted, like the other providers');
console.log(passed + ' passed');
