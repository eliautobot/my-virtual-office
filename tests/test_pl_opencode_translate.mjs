// What OpenCode 2 says, in the office's words (app/provider-layer/server/providers/opencode/translate.js). The messages are a real
// server's, recorded from 2.6.7. Run: node tests/test_pl_opencode_translate.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Turn, answerOf, approvalOf, catalog, historyOf, mediaOf, owed, questionOf, splitRef, valid } from '../app/provider-layer/server/providers/opencode/translate.js';
import { BUILTIN_MANIFESTS, validateManifest } from '../app/provider-layer/server/providers/manifest.js';

const M = 'msg_2a319f325001p7bWzBsNm7gEVQ', model = { id: 'worker-opal', providerID: 'lab' };
const tool = (id, name, state, time) => ({ type: 'tool', id, name, executed: false, state, time });

test('manifest: a server, one project, nothing changed from the office', () => {
  const m = BUILTIN_MANIFESTS.find(x => x.id === 'opencode');
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual([m.connectionKind, m.live, m.takes, m.erases, m.menuWrite], ['remote', true, 'model', true, []]);
  assert.equal(m.fields.find(f => f.key === 'url').rePairWith, 'secret', 'the password is asked again for another address');
});

test('ids: of a chat, a message, a copied message; nothing else gets into an address', () => {
  for (const id of ['ses_d5ce61249ffetqG2kdcVxWXL5r', M, 'msg_2a32650800020AlPPT5E92tqfH_23', 'per_2a319f336001hQF8Wa0LJLzD1A']) assert.ok(valid(id), id);
  for (const id of ['', '../x', 'ses_a/b', 'ses_abcdefgh?x=1', null, 'x'.repeat(200)]) assert.ok(!valid(id), String(id));
  assert.deepEqual(splitRef('openrouter/z-ai/glm-5'), { providerID: 'openrouter', id: 'z-ai/glm-5' });
  assert.equal(splitRef('nothing'), null);
});

test('models: only those that can chat, with what each takes and its thinking levels', () => {
  const base = { providerID: 'lab', name: 'Opal', enabled: true, status: 'active', limit: { context: 32000 }, capabilities: { input: ['text', 'image'], output: ['text'] } };
  const all = catalog([{ ...base, id: 'a', variants: [{ id: 'high' }] }, { ...base, id: 'b', enabled: false }, { ...base, id: 'c', type: 'embedding' }, { ...base, id: 'd', status: 'deprecated' }, { ...base, id: 'e', capabilities: { input: ['text'], output: ['image'] } }], [{ id: 'lab', name: 'The Lab' }]);
  assert.deepEqual([...all.keys()], ['lab/a']);
  assert.deepEqual(all.get('lab/a'), { view: { id: 'lab/a', label: 'Opal · The Lab', reasoning: true, effort: [{ id: 'high', label: 'High' }] }, takes: { image: true, pdf: false, audio: false, video: false }, context: 32000 });
});

test('the record: one answer for all its steps, a helper\'s result in the same one, what failed and what was stopped', () => {
  const rows = [
    { id: M + 'a', type: 'user', text: 'Read it\n\nMVO file delivery. The following are file references', time: { created: 10 } },
    { id: M + 'b', type: 'assistant', time: { created: 11, completed: 12 }, model, content: [{ type: 'reasoning', text: 'Hm.' }, tool('c1', 'shell', { status: 'completed', input: { command: 'cat a' }, content: [{ type: 'text', text: 'hello\n' }], metadata: { exit: 0 } }, { created: 11, ran: 12, completed: 15 })] },
    { id: M + 'c', type: 'assistant', time: { created: 16, completed: 17 }, model, content: [{ type: 'text', text: 'I sent a helper.' }] }, { id: M + 'd', type: 'idle', outcome: 'succeeded', time: { created: 18 } },
    { id: M + 'e', type: 'synthetic', text: '<background-result>', metadata: { source: 'subagent', childID: 'ses_helper0000' }, time: { created: 19 } },
    { id: M + 'f', type: 'assistant', time: { created: 20, completed: 21 }, model, content: [{ type: 'text', text: 'It says Linux.' }] }, { id: M + 'g', type: 'idle', outcome: 'succeeded', time: { created: 22 } },
    { id: M + 'h', type: 'system', text: '<context key="office-project">', time: { created: 23 } }, { id: M + 'i', type: 'user', text: '', files: [{ name: 'a.png' }], time: { created: 24 } },
    { id: M + 'j', type: 'assistant', time: { created: 25 }, model, content: [], error: { type: 'provider.auth', message: 'no key' } }, { id: M + 'k', type: 'idle', outcome: 'failed', error: { type: 'provider.auth', message: 'no key' }, time: { created: 26 } },
    { id: M + 'l', type: 'user', text: 'Slow', time: { created: 27 } }, { id: M + 'm', type: 'assistant', time: { created: 28 }, model, content: [{ type: 'text', text: 'Half' }] }, { id: M + 'n', type: 'idle', outcome: 'interrupted', time: { created: 29 } },
    { id: M + 'o', type: 'compaction', status: 'completed', summary: 'secret words', time: { created: 30 } },
  ], h = historyOf(rows);
  assert.deepEqual(h.map(x => [x.role, x.text, x.status || '']), [['user', 'Read it', ''], ['assistant', 'I sent a helper.\n\nIt says Linux.', ''], ['user', '(a.png)', ''], ['assistant', 'OpenCode is not signed in to the model provider: sign in there. (no key)', 'error'], ['user', 'Slow', ''], ['assistant', 'Half', 'stopped'], ['system', 'OpenCode shortened this conversation.', 'compaction']]);
  assert.deepEqual(h[1].meta.steps.map(s => [s.name, s.input, s.output, s.ok, s.ms]), [['shell', 'cat a', 'hello\n', true, 3]]);
  assert.equal(h[1].meta.thinking, 'Hm.');
  assert.ok(!JSON.stringify(h).includes('secret words') && !JSON.stringify(h).includes('office-project'));
});

test('a turn is not over while a helper has not come back', () => {
  const sent = id => ({ type: 'assistant', content: [tool('c' + id, 'subagent', { status: 'completed', metadata: { sessionID: 'ses_helper000' + id, status: 'running' } })] }), back = id => ({ type: 'synthetic', metadata: { source: 'subagent', childID: 'ses_helper000' + id } });
  assert.deepEqual(owed([sent(1), sent(2), back(1)]), ['ses_helper0002']);
  assert.deepEqual(owed([sent(1), back(1), sent(1)]), ['ses_helper0001'], 'asked a second time');
  assert.deepEqual(owed([{ type: 'assistant', content: [tool('c', 'subagent', { metadata: { sessionID: 'ses_helper0001', status: 'completed' } })] }]), [], 'one it waited for');
});

test('approvals: what it wants to do, and "always" only where OpenCode can keep it', () => {
  const p = { id: 'per_1234567890', action: 'shell', resources: ['cat hello.txt'], save: ['cat *'] };
  assert.deepEqual(approvalOf(p), { type: 'approval.requested', approvalId: p.id, tool: 'shell', approvalKind: 'execute', title: 'OpenCode · shell', command: 'cat hello.txt', options: ['allow-once', 'allow-always', 'deny'] });
  const edit = approvalOf({ id: p.id, action: 'edit', resources: ['a.txt'], metadata: { files: [{ file: 'a.txt', patch: '-old\n+new' }] } });
  assert.deepEqual([edit.approvalKind, edit.summary, edit.options], ['edit', '-old\n+new', ['allow-once', 'deny']]);
});

test('questions: choices, several, numbers, yes or no; what cannot be asked here is not half asked', () => {
  const form = { id: 'frm_1234567890', title: 'Questions', fields: [{ key: 'q0', title: 'Colour', description: 'Which?', type: 'string', custom: true, options: [{ value: 'r', label: 'Red' }, { value: 'b', label: 'Blue' }] },
    { key: 'q1', type: 'multiselect', title: 'Many', options: [{ value: '1', label: 'A' }, { value: '2', label: 'B' }] }, { key: 'n', type: 'integer', title: 'How many' }, { key: 'y', type: 'boolean', title: 'Sure' }, { key: 'o', type: 'string', title: 'Why', required: false }] };
  const q = questionOf(form);
  assert.deepEqual(q.questions.map(x => [x.questionId, x.question, x.multiSelect, x.other, x.options.length]), [['q0', 'Which?', false, true, 2], ['q1', 'Many', true, false, 2], ['n', 'How many', false, true, 0], ['y', 'Sure', false, false, 2], ['o', 'Why', false, true, 0]]);
  assert.deepEqual(answerOf(form, { q0: ['Blue'], q1: ['A', 'B'], n: ['3'], y: ['No'] }), { q0: 'b', q1: ['1', '2'], n: 3, y: false });
  assert.deepEqual(answerOf(form, { q0: 'Green', q1: ['A'], n: '1', y: 'Yes', o: 'so' }), { q0: 'Green', q1: ['1'], n: 1, y: true, o: 'so' });
  for (const bad of [{ q0: ['Blue'] }, { q0: 'x', q1: ['C'], n: '1', y: 'Yes' }, { q0: 'x', q1: ['A'], n: 'many', y: 'Yes' }, { q0: ['Red', 'Blue'], q1: ['A'], n: '1', y: 'Yes' }]) assert.equal(answerOf(form, bad), null);
  for (const f of [{ key: 'a', type: 'external', url: 'https://x' }, { key: 'a', type: 'string', title: 'x', when: [{ key: 'b' }] }, { key: 'a', type: 'string', title: 'x', options: Array.from({ length: 9 }, (_, i) => ({ value: i + '', label: i + '' })) }]) assert.equal(questionOf({ ...form, fields: [f] }), null);
});

test('files a step gave back; what it read there itself is none', () => {
  const content = [{ type: 'text', text: 'x' }, { type: 'file', uri: 'data:image/png;base64,AA==', mime: 'image/png', name: 'dot.png' }, { type: 'file', uri: 'https://elsewhere/x.png', mime: 'image/png' }];
  assert.deepEqual(mediaOf(M, { id: 'c1', name: 'draw' }, content).map(m => [m.kind, m.name]), [['image', 'dot.png']]);
  assert.deepEqual(mediaOf(M, { id: 'c1', name: 'read' }, content), []);
});

test('live: words and thoughts in pieces, a step, a second try that begins again, and the record fills what was missed', () => {
  const out = [], t = new Turn(e => out.push(e)), at = { sessionID: 'ses_x', assistantMessageID: M, ordinal: 0 };
  t.event('session.step.started', { ...at, model }); t.event('session.reasoning.delta', { ...at, delta: 'Hm.' }); t.event('session.text.started', at); t.event('session.text.delta', { ...at, delta: 'Hel' });
  t.event('session.step.started', { ...at, model }); t.event('session.text.started', at); t.event('session.text.delta', { ...at, delta: 'Hello' }); t.event('session.text.ended', { ...at, text: 'Hello.' });
  t.event('session.tool.input.started', { ...at, id: 'c1', name: 'todowrite' }); t.event('session.tool.called', { ...at, id: 'c1', input: { todos: [{ content: 'Measure', status: 'completed' }, { content: 'No', status: 'cancelled' }] } });
  t.event('session.tool.failed', { ...at, id: 'c1', error: { message: 'no' } }); t.event('session.step.ended', { ...at, tokens: { input: 3, output: 2, cache: { read: 1 } }, cost: 0.5 }, 100);
  assert.equal(t.text, 'Hello.'); assert.equal(t.thinking, 'Hm.');
  assert.ok(out.some(e => e.replace), 'the first try is taken back');
  assert.deepEqual(out.find(e => e.type === 'plan.update').steps, [{ step: 'Measure', status: 'completed' }]);
  assert.deepEqual([out.find(e => e.type === 'tool.end').ok, out.find(e => e.type === 'tool.end').text], [false, 'no']);
  assert.deepEqual([t.meter.model, t.meter.tokensIn, t.meter.tokensOut, t.meter.cost], ['lab/worker-opal', 4, 2, 500000]);
  const n = out.length;
  t.record({ id: M, model, time: { completed: 9 }, tokens: { input: 3, output: 2, cache: { read: 1 } }, content: [{ type: 'reasoning', text: 'Hm.' }, { type: 'text', text: 'Hello.' }, { type: 'text', text: 'And more.' }] });
  assert.equal(t.text, 'Hello.\n\nAnd more.'); assert.equal(out.length, n + 1, 'only what is new is told');
  t.record({ id: M + 'z', time: { created: 1 }, content: [] });
  assert.equal(t.text, 'Hello.\n\nAnd more.', 'an answer still being written takes nothing back');
});
