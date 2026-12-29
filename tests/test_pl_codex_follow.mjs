// A turn another Codex client has going on, followed for the office floor from its middle: the steps it took before that are told once,
// with their files, and its end when it was over by then. No Codex, no account.  Usage: node tests/test_pl_codex_follow.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodexChat } from '../app/provider-layer/server/providers/codex/chat.js';

const thread = 'th-1', item = (id, more = {}) => ({ id, type: 'fileChange', status: 'completed', changes: [{ path: '/far/' + id + '.md', kind: { type: 'add' }, diff: 'x' }], ...more });
const said = { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'write them' }] };
const turn = (id, status, ...items) => ({ id, status, items: [said, ...items] });
function rig(turns) {
  const events = [], calls = [], link = { connectionId: '4', config: {}, ready: true, info: {}, whenConnected: async () => {},
    async request(method, args) { calls.push(method); if (method === 'thread/read') { if (!turns) throw new Error('no'); return { thread: { id: thread, turns: typeof turns === 'function' ? await turns() : turns } }; } return { thread: { id: thread, turns: [] } }; } };
  const c = new CodexChat(link, { emit: e => events.push(e), kind: 'codex', agentOf: () => 'codex' });
  return { c, events, calls, of: t => events.filter(e => e.type === t), watch: async () => { await c.watch({ agentKey: 'codex', agent: 'dex', sessionKey: thread, midway: true }); await new Promise(r => setTimeout(r, 20)); } };
}
const files = list => list.flatMap(e => (e.files || []).map(f => f.op + ' ' + f.path));

test('the steps before it was followed are told once, the later ones as they come', async () => {
  const { c, of, watch } = rig([turn('old', 'completed', item('before')), turn('now', 'inProgress', item('one'), item('two', { status: 'inProgress' }))]);
  await watch();
  assert.deepEqual(of('run.start').map(e => [e.agentKey, e.sessionKey, e.outside, e.input]), [['dex', thread, true, 'write them']]);
  assert.deepEqual(files(of('tool.end')), ['write /far/one.md']); assert.equal(of('tool.start').length, 2);
  c.onNotify('item/completed', { threadId: thread, turnId: 'now', item: item('one') });
  c.onNotify('item/completed', { threadId: thread, turnId: 'now', item: item('two') });
  assert.deepEqual(files(of('tool.end')), ['write /far/one.md', 'write /far/two.md']);
  c.onNotify('turn/completed', { threadId: thread, turn: { id: 'now', status: 'completed' } });
  assert.equal(of('run.end').length, 1); assert.equal(of('run.start').length, 1);
});
test('a turn that was over by then has its end; followed again, it is not told a second time', async () => {
  const { c, of, watch } = rig([turn('now', 'completed', item('one'), { id: 'a', type: 'agentMessage', text: 'Written.' })]);
  await watch();
  assert.deepEqual(of('run.end').map(e => [e.status, e.text]), [['ok', 'Written.']]); assert.deepEqual(files(of('tool.end')), ['write /far/one.md']);
  await c.unwatch({ sessionKey: thread }); await watch();
  assert.equal(of('run.start').length, 1); assert.equal(of('run.end').length, 1);
});
test('events that come while the thread is read are neither lost nor doubled; a thread that cannot be read is followed all the same', async () => {
  let open; const { c, of, watch } = rig(() => new Promise(r => { open = () => r([turn('now', 'inProgress', item('one'))]); }));
  await watch();
  c.onNotify('item/started', { threadId: thread, turnId: 'now', item: item('two', { status: 'inProgress' }) });
  c.onNotify('item/completed', { threadId: thread, turnId: 'now', item: item('two') });
  open(); await new Promise(r => setTimeout(r, 20));
  assert.equal(of('run.start').length, 1); assert.deepEqual(files(of('tool.end')).sort(), ['write /far/one.md', 'write /far/two.md']);
  const none = rig(null); await none.watch();
  none.c.onNotify('item/started', { threadId: thread, turnId: 'n', item: item('three', { status: 'inProgress' }) });
  assert.equal(none.of('run.start').length, 1); assert.deepEqual(files(none.of('tool.start')), ['write /far/three.md']);
});
