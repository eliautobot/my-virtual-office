// The Codex adapter's translation (app/provider-layer/server/providers/codex/translate.js and chat.js's presets): Codex app
// server v2 notifications and records → the universal chat. Pure functions, no Codex needed.
// Run: node tests/test_pl_codex_translate.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const P = f => pathToFileURL(path.join(here, '..', 'app', 'provider-layer', 'server', 'providers', f)).href;
const T = await import(P('codex/translate.js'));
const C = await import(P('codex/chat.js'));
const L = await import(P('codex/link.js'));
const { BUILTIN_MANIFESTS, validateManifest } = await import(P('manifest.js'));
const { EVENT_SPEC } = await import(P('bus.js'));

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test('the manifest is valid, live, and its capabilities are known', () => {
  const m = BUILTIN_MANIFESTS.find(x => x.id === 'codex');
  assert.deepEqual(validateManifest(m), []);
  assert.equal(m.live, true);
  assert.deepEqual(m.modes.map(x => [x.id, x.connectionKind]), [['local', 'host-process'], ['ssh', 'host-process'], ['websocket', 'remote']]);
  assert.ok(m.fields.find(f => f.key === 'hostKey' && f.system && f.perAddress));
  assert.ok(m.capabilities.permissions && m.capabilities.queue && m.capabilities.rewind && m.capabilities.branch);
});

test('a turn: deltas, a command step, reasoning, usage, the end', () => {
  const out = [];
  const tr = new T.RunTranslator({ emit: e => out.push(e) });
  tr.feed('turn/started', { turn: { id: 't1' } });
  tr.feed('item/started', { item: { type: 'reasoning', id: 'r1' } });
  tr.feed('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: 'Thinking hard' });
  tr.feed('item/started', { item: { type: 'agentMessage', id: 'm1', text: '' } });
  tr.feed('item/agentMessage/delta', { itemId: 'm1', delta: 'Let me ' });
  tr.feed('item/agentMessage/delta', { itemId: 'm1', delta: 'check.' });
  tr.feed('item/started', { item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/w', commandActions: [{ type: 'listFiles', command: 'ls', path: '/w' }], status: 'inProgress' } });
  tr.feed('item/commandExecution/outputDelta', { itemId: 'c1', delta: 'a.txt\n' });
  tr.feed('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/w', commandActions: [{ type: 'listFiles', command: 'ls', path: '/w' }], status: 'completed', exitCode: 0, aggregatedOutput: 'a.txt\n', durationMs: 12 } });
  tr.feed('item/started', { item: { type: 'agentMessage', id: 'm2', text: '' } });
  tr.feed('item/agentMessage/delta', { itemId: 'm2', delta: 'Found a.txt' });
  tr.feed('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 900, inputTokens: 800, outputTokens: 100 }, total: {}, modelContextWindow: 258000 } });
  tr.feed('turn/completed', { turn: { id: 't1', status: 'completed', durationMs: 1500 } });
  const types = out.map(e => e.type);
  assert.ok(types.includes('tool.start') && types.includes('tool.update') && types.includes('tool.end') && types.includes('usage.update'));
  const start = out.find(e => e.type === 'tool.start');
  assert.equal(start.toolKind, 'search'); assert.equal(start.title, 'List /w');
  const end = out.find(e => e.type === 'run.end');
  assert.equal(end.status, 'ok'); assert.equal(end.text, 'Let me check.\n\nFound a.txt'); assert.equal(end.thinking, 'Thinking hard');
  assert.equal(end.tokensIn, 800); assert.equal(end.tokensOut, 100); assert.equal(end.ms, 1500);
  // (the second message's first piece starts a paragraph apart)
  assert.ok(out.some(e => e.type === 'run.delta' && e.text === '\n\nFound a.txt'));
  // every event is one the bus takes
  for (const e of out) assert.ok(EVENT_SPEC[e.type], e.type);
});

test('a final text that differs from what streamed replaces it', () => {
  const out = [];
  const tr = new T.RunTranslator({ emit: e => out.push(e) });
  tr.feed('item/agentMessage/delta', { itemId: 'm', delta: 'Helo' });
  tr.feed('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'Hello' } });
  assert.ok(out.some(e => e.type === 'run.delta' && e.replace === true && e.text === 'Hello'));
});

test('interrupted and failed turns', () => {
  const a = []; new T.RunTranslator({ emit: e => a.push(e) }).feed('turn/completed', { turn: { status: 'interrupted' } });
  assert.equal(a.at(-1).status, 'stopped');
  const b = []; const tb = new T.RunTranslator({ emit: e => b.push(e) });
  tb.feed('error', { error: { message: 'Rate limited' }, willRetry: true });
  tb.feed('turn/completed', { turn: { status: 'failed', error: { message: 'Quota exceeded' } } });
  assert.equal(b.find(e => e.type === 'run.status').phase, 'Retrying: Rate limited');
  assert.equal(b.at(-1).status, 'error'); assert.equal(b.at(-1).error, 'Quota exceeded');
});

test('file changes: titles, kinds, diffs', () => {
  const item = { type: 'fileChange', id: 'f', status: 'completed', changes: [{ path: '/w/new.txt', kind: { type: 'add' }, diff: '+hi' }] };
  assert.equal(T.titleOf(item), 'Create new.txt'); assert.equal(T.kindOf(item), 'edit');
  assert.equal(T.resultOf(item).text, '/w/new.txt\n+hi');
  assert.equal(T.kindOf({ type: 'fileChange', changes: [{ path: 'x', kind: { type: 'delete' } }] }), 'delete');
  assert.equal(T.resultOf({ type: 'commandExecution', status: 'declined' }).ok, false);
});

test('Codex\'s goal is the progress card', () => {
  const out = [];
  new T.RunTranslator({ emit: e => out.push(e) }).feed('thread/goal/updated', { goal: { objective: 'Ship it', status: 'active', tokensUsed: 12000, timeUsedSeconds: 180 } });
  const p = out.find(e => e.type === 'plan.update');
  assert.deepEqual(p.steps, [{ step: 'Ship it', status: 'in_progress' }]);
  assert.equal(p.explanation, 'Working on it · 12k tokens · 3 min');
  assert.deepEqual(T.goalCard({ objective: 'x', status: 'complete' }).steps[0].status, 'completed');
});

test('approvals: options from what Codex offers, decisions back in Codex\'s words', () => {
  const p = { itemId: 'c', threadId: 't', turnId: 'u', command: 'rm -rf build', cwd: '/w', reason: 'Clean', availableDecisions: ['accept', 'acceptForSession', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '-rf'] } }, 'decline', 'cancel'] };
  const card = T.approvalOf('item/commandExecution/requestApproval', 7, p);
  assert.deepEqual(card.options, ['allow-once', 'allow-session', 'allow-always', 'deny']);
  assert.equal(card.command, 'rm -rf build'); assert.equal(card.approvalId, 'a7');
  assert.deepEqual(T.decisionFor('item/commandExecution/requestApproval', p, 'allow-session'), { decision: 'acceptForSession' });
  assert.deepEqual(T.decisionFor('item/commandExecution/requestApproval', p, 'allow-always'), { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '-rf'] } } });
  assert.deepEqual(T.decisionFor('item/commandExecution/requestApproval', p, 'deny'), { decision: 'decline' });
  const net = T.approvalOf('item/commandExecution/requestApproval', 8, { networkApprovalContext: { host: 'pypi.org', protocol: 'https' } });
  assert.equal(net.title, 'Allow network access to pypi.org');
  const fc = T.approvalOf('item/fileChange/requestApproval', 9, { itemId: 'f' }, { changes: [{ path: '/w/a.js' }, { path: '/w/b.js' }] });
  assert.equal(fc.title, 'Change 2 files'); assert.deepEqual(fc.options, ['allow-once', 'allow-session', 'deny']);
  const pr = { permissions: { network: { enabled: true } }, cwd: '/w', reason: 'Fetch deps' };
  assert.deepEqual(T.decisionFor('item/permissions/requestApproval', pr, 'allow-session'), { permissions: pr.permissions, scope: 'session' });
  assert.deepEqual(T.decisionFor('item/permissions/requestApproval', pr, 'deny'), { permissions: {}, scope: 'turn' });
});

test('questions and their answers', () => {
  const q = T.questionsOf('item/tool/requestUserInput', { questions: [{ id: 'color', header: 'Color', question: 'Which?', isOther: false, isSecret: false, options: [{ label: 'Red', description: 'warm' }] }] });
  assert.equal(q[0].questionId, 'color'); assert.equal(q[0].options[0].description, 'warm'); assert.equal(q[0].other, false);
  assert.deepEqual(T.answerFor('item/tool/requestUserInput', {}, { color: ['Red'] }), { answers: { color: { answers: ['Red'] } } });
  const form = { mode: 'form', serverName: 'gh', message: 'Need a repo', requestedSchema: { type: 'object', properties: { repo: { type: 'string', title: 'Repository' }, private: { type: 'boolean' } } } };
  const fq = T.questionsOf('mcpServer/elicitation/request', form);
  assert.equal(fq.length, 2); assert.equal(fq[1].options.length, 2);
  assert.deepEqual(T.answerFor('mcpServer/elicitation/request', form, { repo: ['vo'], private: ['true'] }), { action: 'accept', content: { repo: 'vo', private: true }, _meta: null });
  assert.equal(T.answerFor('mcpServer/elicitation/request', form, null, true).action, 'cancel');
});

test('a thread\'s record as the chat window\'s messages (steered message, failure, stop, compaction)', () => {
  const turns = [
    { id: 't1', status: 'completed', startedAt: 10, completedAt: 12, items: [
      { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Fix it' }, { type: 'localImage', path: '/x/shot.png' }] },
      { type: 'reasoning', id: 'r', summary: ['Look first'] },
      { type: 'commandExecution', id: 'c', command: 'make', status: 'completed', exitCode: 2, aggregatedOutput: 'boom' },
      { type: 'agentMessage', id: 'a', text: 'Build fails.' },
      { type: 'userMessage', id: 'u2', content: [{ type: 'text', text: 'try again' }] },
      { type: 'agentMessage', id: 'b', text: 'Fixed.' }] },
    { id: 't2', status: 'failed', error: { message: 'Quota' }, startedAt: 20, items: [{ type: 'userMessage', id: 'u3', content: [{ type: 'text', text: 'more' }] }] },
    { id: 't3', status: 'interrupted', startedAt: 30, items: [{ type: 'userMessage', id: 'u4', content: [{ type: 'text', text: 'stop me' }] }] },
    { id: 't4', status: 'completed', startedAt: 40, items: [{ type: 'contextCompaction', id: 'cc' }] },
  ];
  const m = T.historyOf(turns);
  assert.deepEqual(m.map(x => `${x.role}:${x.text}`), ['user:Fix it', 'assistant:Build fails.', 'user:try again', 'assistant:Fixed.', 'user:more', 'system:Quota',
    'user:stop me', 'system:Stopped before it answered.', 'system:The conversation was compacted here.']);
  assert.equal(m[0].meta.row, 0); assert.equal(m[2].meta.steered, true); assert.equal(m[1].meta.upto, 1);
  assert.equal(m[1].meta.steps[0].exitCode, 2); assert.equal(m[1].meta.steps[0].ok, false); assert.equal(m[1].meta.thinking, 'Look first');
});

test('models, sessions, presets', () => {
  const ml = T.modelsOf({ data: [{ id: 'a', displayName: 'A', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }, { reasoningEffort: 'xhigh', description: 'Deep' }], defaultReasoningEffort: 'low', inputModalities: ['text', 'image'] }, { id: 'h', hidden: true }] }, null);
  assert.equal(ml.default, 'a'); assert.equal(ml.models.length, 1); assert.equal(ml.models[0].effort[1].label, 'Extra high'); assert.equal(ml.models[0].images, true);
  assert.equal(T.modelsOf({ data: [{ id: 'a', isDefault: true }, { id: 'b' }] }, 'b').default, 'b');
  const s = T.sessionOf({ id: 'x', name: null, preview: '[A2A from=user]\nHello there', recencyAt: 100, source: { custom: 'vscode' } });
  assert.equal(s.title, 'Hello there'); assert.equal(s.updatedAt, 100000); assert.equal(s.source, 'vscode');
  assert.equal(T.isConversation({ id: 'y', parentThreadId: 'x' }), false);
  const pr = C.presetsOf({ data: [{ id: ':read-only', allowed: true }, { id: ':workspace', allowed: true }, { id: ':danger-full-access', allowed: true }, { id: 'team-safe', description: 'Team safe', allowed: true }, { id: 'nope', allowed: false }] });
  assert.deepEqual(pr.map(x => x.id), ['read-only', 'workspace', 'full', 'p-team-safe']);
  assert.equal(pr.find(x => x.id === 'full').approvalPolicy, 'never'); assert.equal(pr.find(x => x.id === 'workspace').approvalPolicy, 'on-request');
  assert.equal(C.presetOf(pr, { id: ':workspace' }, 'on-request'), 'workspace');
  assert.equal(C.presetOf(pr, ':danger-full-access', 'never'), 'full');
});

test('link helpers: versions, homes, sockets, remote programs', () => {
  assert.equal(L.versionOf('my_virtual_office/0.174.0 (Ubuntu)'), '0.174.0');
  assert.equal(L.olderThan('0.162.9', L.MIN_VERSION), true); assert.equal(L.olderThan('0.174.0', L.MIN_VERSION), false);
  assert.equal(L.codexHome({ home: '' }, { CODEX_HOME: '/h/.codex' }), '/h/.codex');
  assert.equal(L.codexHome({ home: '/x' }, {}), '/x');
  assert.equal(L.controlSocket('/definitely/not/here').state, 'absent');
  assert.deepEqual(L.remotePrograms({}), ['codex', '~/.local/bin/codex', '~/.codex/packages/standalone/current/bin/codex']);
  assert.deepEqual(L.remotePrograms({ remoteBinary: '/opt/codex' }), ['/opt/codex']);
  assert.equal(L.lastJson('noise\n{"status":"running","socketPath":"/s"}\n').status, 'running');
});

console.log(`\n${n} tests passed`);
