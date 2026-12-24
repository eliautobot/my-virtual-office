// What Antigravity says over its Agent Client Protocol, in the office's words (app/provider-layer/server/providers/antigravity/
// translate.js). The messages are the real program's, recorded from 1.6.3. Run: node tests/test_pl_antigravity_translate.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Turn, answerOf, approvalOf, historyOf, noticeOf, offersOf, questionOf, stepOf } from '../app/provider-layer/server/providers/antigravity/translate.js';
import { fileUri, native, sftpPath } from '../app/provider-layer/server/providers/antigravity/link.js';
import { Notes } from '../app/provider-layer/server/providers/antigravity/notes.js';
import { BUILTIN_MANIFESTS, validateManifest } from '../app/provider-layer/server/providers/manifest.js';

const said = (kind, text, id) => ({ sessionUpdate: kind, content: { type: 'text', text }, ...(id ? { messageId: id } : {}) });
const cmd = { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'run_command', status: 'in_progress', kind: 'execute', title: 'cat hello.txt', rawInput: { CommandLine: 'cat hello.txt', WaitMsBeforeAsync: 3000, toolSummary: 'Shows the file' } };
const done = { ...cmd, sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: { output: 'hello there', exit_code: 0 }, content: [{ type: 'content', content: { type: 'text', text: 'hello there' } }] };

test('manifest: a program here or over SSH, its own modes, nothing it cannot do', () => {
  const m = BUILTIN_MANIFESTS.find(x => x.id === 'antigravity');
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual([m.connectionKind, m.live, m.capabilities.permissions, m.capabilities.archive, m.erases], ['host-process', true, true, undefined, undefined]);
  assert.ok(m.fields.find(f => f.key === 'hostKey').system);
});

test('models: each with its own thinking levels, a longer name never mixed up with a shorter one', () => {
  const o = offersOf({ models: { availableModels: ['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-4-neon-pro-xhigh', 'gemini-4-neon-pro-medium', 'plain'].map(modelId => ({ modelId })) },
    modes: { availableModes: [{ id: 'plan', description: 'Plan first.' }] },
    configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Neon' }, { value: 'gemini-4-neon-pro', name: 'Neon Pro' }, { value: 'plain', name: 'Plain' }] }, { id: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] }] });
  assert.deepEqual([...o.models.values()].map(m => [m.id, m.effort?.map(e => e.id).join()]), [['gemini-4-neon', 'low,high'], ['gemini-4-neon-pro', 'medium,xhigh'], ['plain', undefined]]);
  assert.deepEqual([o.model, o.modes], ['gemini-4-neon', [{ id: 'default', label: 'Default', hint: '' }, { id: 'plan', label: 'Plan', hint: 'Plan first.' }]]);
});

test('the record: questions without an answer, a command and its words, attached files, a failure, times only where they fit', () => {
  const updates = [said('user_message_chunk', 'Fail'), said('agent_message_chunk', '\n⚠ agent executor error: generating and executing: Error 401, Message: bad key, Status: UNAUTHENTICATED, Details: []\n', 'step-1'),
    said('user_message_chunk', 'Nobody answered'), said('user_message_chunk', 'Look'), { sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: 'file:///a/plan%201.zip', name: 'plan 1.zip' } }, said('user_message_chunk', '\nContent of attachment:///note.csv:\ngate;eight\n'),
    said('agent_thought_chunk', 'Hm.', 'step-3'), { ...cmd, status: 'completed', rawOutput: done.rawOutput, content: done.content }, said('agent_message_chunk', 'Seen', 'step-5'), said('agent_message_chunk', ' it.', 'step-5'), said('agent_message_chunk', '\n\nAnd more.', 'step-7'),
    said('user_message_chunk', '/plan'), said('user_message_chunk', ' the week'), { sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png' } }];
  const { messages: h, turns } = historyOf(updates, (n, words) => n === 2 && (words === undefined || words === 'Look') ? { sent: 5, done: 6 } : null);
  assert.deepEqual(h.map(m => [m.role, m.text, m.ts, m.status || '']), [['user', 'Fail', undefined, ''], ['assistant', 'Google refused the sign-in: bad key', undefined, 'error'], ['user', 'Nobody answered', undefined, ''], ['user', 'Look', 5, ''], ['assistant', 'Seen it.\n\nAnd more.', 6, ''], ['user', '/plan the week', undefined, '']]);
  assert.equal(turns, 4); assert.equal(h[4].meta.thinking, 'Hm.'); assert.equal(h[4].meta.steps[0].output, 'hello there');
  assert.equal(historyOf([{ sessionUpdate: 'user_message_chunk', content: { type: 'image' } }]).messages[0].text, '(picture)');
});

test('failures: the program\'s own line is one, words that only look like it are not', () => {
  assert.equal(noticeOf('\n⚠ agent executor error: generating and executing: Error 429, Message: try later, Status: RESOURCE_EXHAUSTED, Details: []\n'), 'The account\'s limit is reached: try later');
  assert.equal(noticeOf('⚠ agent executor error: something   odd'), 'something odd');
  assert.equal(noticeOf('Look: ⚠ agent executor error: x'), ''); assert.equal(noticeOf('⚠ Careful'), '');
});

test('steps: a command, a changed file, one that failed', () => {
  assert.deepEqual([stepOf(done).input, stepOf(done).output, stepOf(done).exitCode, stepOf(done).kind], ['cat hello.txt', 'hello there', 0, 'execute']);
  const edit = stepOf({ toolCallId: 't', name: 'edit_file', kind: 'edit', status: 'completed', title: 'File a.txt', rawInput: { Path: '/w/a.txt' }, rawOutput: {}, content: [{ type: 'diff', path: '/w/a.txt', oldText: 'old\n', newText: 'new\n' }] });
  assert.equal(edit.output, '/w/a.txt\n- old\n+ new');
  assert.deepEqual([stepOf({ toolCallId: 't', name: 'ask_question', kind: 'other', title: 'Run ask_question', status: 'failed', rawOutput: 'no' })].map(s => [s.title, s.kind, s.ok, s.output]), [['Ask question', 'think', false, 'no']]);
});

test('approvals: its own options in the office\'s words', () => {
  const { ask, choices } = approvalOf('k', { toolCall: cmd, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'ever', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }, { optionId: 'x', kind: 'odd' }] });
  assert.deepEqual([ask.approvalId, ask.command, ask.summary, ask.options, choices], ['k', 'cat hello.txt', 'Shows the file', ['allow-once', 'allow-always', 'deny'], { 'allow-once': 'allow', 'allow-always': 'ever', deny: 'no' }]);
  assert.deepEqual(approvalOf('k', { toolCall: cmd, options: [] }).choices, { deny: null }, 'nothing can be allowed that was not offered');
});

test('questions: choices with a free answer beside them; what cannot be shown is not asked', () => {
  const p = { message: 'The agent has 2 questions.', requestedSchema: { type: 'object', properties: { q1: { type: 'string', title: 'Which?', oneOf: [{ const: '1', title: 'Red' }, { const: '2', title: 'Blue' }] }, q1_other: { type: 'string', title: 'Other' },
    q2: { type: 'array', title: 'Many?', items: { anyOf: [{ const: '1', title: 'A' }, { const: '2', title: 'B' }] } }, q2_other: { type: 'string', title: 'Other' } } } };
  assert.deepEqual(questionOf('k', p).questions.map(q => [q.questionId, q.question, q.multiSelect, q.other, q.options.map(o => o.label).join()]), [['q1', 'Which?', false, true, 'Red,Blue'], ['q2', 'Many?', true, true, 'A,B']]);
  assert.deepEqual(answerOf(p, { q1: ['Blue'], q2: ['A', 'Green'] }), { q1: '2', q2: ['1'], q2_other: 'Green' });
  assert.deepEqual(answerOf(p, { q1: 'Teal', q2: ['B'] }), { q1_other: 'Teal', q2: ['2'] });
  assert.equal(answerOf(p, { q1: ['Blue'] }), null); assert.equal(answerOf(p, { q1: ['Red', 'Blue'], q2: ['A'] }), null);
  assert.equal(questionOf('k', { ...p, mode: 'url' }), null); assert.equal(questionOf('k', { requestedSchema: { properties: { a: { type: 'object' } } } }), null);
});

test('live: a step told once and ended once, its plan, a failure that is no word of the answer', () => {
  const out = [], t = new Turn(e => out.push(e));
  t.update(said('agent_thought_chunk', 'Hm.', 'step-1')); t.update(cmd); t.update({ ...cmd, sessionUpdate: 'tool_call_update', status: 'pending' }); t.update(done); t.update(done);
  t.update(said('agent_message_chunk', '\n\nIt says', 'step-3')); t.update(said('agent_message_chunk', ' hello.', 'step-3'));
  t.update({ sessionUpdate: 'tool_call', toolCallId: 't2', name: 'update_steps', status: 'completed', rawInput: { steps: [{ title: 'Measure', status: 'done' }, { title: 'Skip', status: 'skipped' }, { title: 'Cut', status: 'pending' }] } });
  assert.deepEqual(out.filter(e => e.toolId === 't1').map(e => e.type), ['tool.start', 'tool.end']);
  assert.equal(t.text, 'It says hello.');
  assert.deepEqual(out.find(e => e.type === 'plan.update').steps, [{ step: 'Measure', status: 'completed' }, { step: 'Cut', status: 'pending' }]);
  t.update(said('agent_message_chunk', '\n⚠ agent executor error: x', 'step-9'));
  assert.equal(t.error, 'x'); assert.equal(t.text, 'It says hello.');
});

test('paths: this system\'s, Windows\', with a space', () => {
  assert.equal(native('/C:/Users/el i'), 'C:\\Users\\el i'); assert.equal(native('/srv/x'), '/srv/x');
  assert.equal(sftpPath('C:\\Work\\one'), '/C:/Work/one'); assert.equal(sftpPath('site one'), 'site one');
  assert.equal(fileUri('/srv/x/my file.zip'), 'file:///srv/x/my%20file.zip'); assert.equal(fileUri('C:\\Users\\a b\\c.zip'), 'file:///C:/Users/a%20b/c.zip');
});

test('what the office keeps for a chat outlives a start, and is gone with the connection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-agy-notes-'));
  try {
    const n = new Notes(root, '7'); n.set('a', { title: 'Mine', model: 'x' }); n.set('a', { model: null, mode: 'plan' });
    assert.deepEqual(new Notes(root, '7').of('a'), { title: 'Mine', mode: 'plan' }); assert.deepEqual(new Notes(root, '8').of('a'), {});
    assert.equal(fs.statSync(path.join(root, 'antigravity', '7.json')).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(root, 'antigravity', '7.json'), '{broken'); assert.deepEqual(new Notes(root, '7').of('a'), {});
    n.forget(); assert.ok(!fs.existsSync(path.join(root, 'antigravity', '7.json')));
    assert.equal(new Notes(root, '../x').file, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
