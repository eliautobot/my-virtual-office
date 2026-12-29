// Which files a step works on (app/provider-layer/server/providers/step-files.js), and that every provider's adapter says it, in
// each one's own words, from the whole arguments: also where the words shown in the chat are cut.
// Run: node tests/test_pl_step_files.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const at = f => import(new URL('../app/provider-layer/server/providers/' + f, import.meta.url).href);
const { stepFiles, commandFiles, patchFiles, cleanPath, joinPath, tidy } = await at('step-files.js');
const { EventBus, TEXT_MAX } = await at('bus.js');
const short = list => list.map(f => (f.guess ? '?' : '') + f.op[0] + ' ' + joinPath(f.cwd || '', f.path));
const files = (...a) => short(stepFiles(...a));

test('tools that name a file', () => {
  assert.deepEqual(files('Read', { file_path: '/a/b.txt' }), ['r /a/b.txt']);
  assert.deepEqual(files('functions.write', { path: 'x.md', content: '/not/a/file' }, { cwd: '/w' }), ['w /w/x.md']);
  assert.deepEqual(files('MultiEdit', { file_path: '/x.py', edits: [{ old_string: '/no/a', new_string: '/no/b' }] }), ['w /x.py']);
  assert.deepEqual(files('NotebookEdit', { notebook_path: '/n.ipynb' }), ['w /n.ipynb']);
  assert.deepEqual(files('write_to_file', { TargetFile: 'C:\\w\\a.md' }), ['w C:\\w\\a.md']);
  assert.deepEqual(files('mcp__files__read_multiple_files', { paths: ['/a', '/b'] }), ['r /a', 'r /b']);
  assert.deepEqual(files('read', '{"path":"/a b/ü.txt"}'), ['r /a b/ü.txt']);
  assert.deepEqual(files('delete_file', { path: '/a.txt' }), ['d /a.txt']);
  assert.deepEqual(files('apply_patch', { input: '*** Begin Patch\n*** Update File: a.js\n*** Move to: b.js\n*** Add File: c.js\n*** Delete File: d.js' }, { cwd: '/r' }), ['w /r/a.js', 'w /r/c.js', 'd /r/d.js', 'w /r/b.js']);
  assert.deepEqual(short(patchFiles('--- a/x.c\n+++ b/x.c\n@@ -1 +1 @@\n--- a/gone.c\n+++ /dev/null\n')), ['w x.c', 'd gone.c']);
  assert.deepEqual(files('image_generate', { prompt: 'a /b/c.png' }, { result: { path: '/out/i.png' } }), ['?w /out/i.png']);
});
test('what is no file is not taken for one', () => {
  for (const [name, args] of [['Grep', { pattern: 'x', path: '/src' }], ['Glob', { pattern: '**/*.js' }], ['list_dir', { path: '/src' }], ['web_fetch', { url: 'https://x.y/a.txt' }], ['memory_search', { path: 'q' }],
    ['message', { text: 'saved to /a/b.txt' }], ['browser', { url: 'https://x' }], ['read', { path: 'https://x.y/z.md' }], ['read', { path: 'a\nb' }], ['read', {}], ['read', null], ['skill_view', { name: 'x' }], ['write', { path: '/a/' }]])
    assert.deepEqual(files(name, args), [], name);
  for (const v of ['', ' ', 'data:text/plain,x', 'mcp:thing', '.', '~', 'x/', 'a*.txt', '$HOME/x']) assert.equal(cleanPath(v), '', v);
  assert.equal(cleanPath('file:///a%20b.txt'), '/a b.txt'); assert.equal(cleanPath('C:\\a.txt'), 'C:\\a.txt');
});
test('a shell command: only what it plainly reads and writes, and only as a guess', () => {
  const said = (c, cwd = '/w') => short(commandFiles(c, cwd));
  assert.deepEqual(said("cd sub && sed -n '1,20p' a.py | head -3; cat 'my file' > out.log 2>&1"), ['?r /w/sub/a.py', '?w /w/sub/out.log', '?r /w/sub/my file']);
  assert.deepEqual(said("cat <<'EOF' > gen.py\ncat /not/me\nEOF\ncat /yes"), ['?w /w/gen.py', '?r /yes']);
  assert.deepEqual(said('sed -i s/a/b/ z.txt; jq .a a.json; tail -n 20 /l.log; echo hi | tee t.txt; ls 2>/dev/null; X=1 cat e'), ['?w /w/z.txt', '?r /w/a.json', '?r /l.log', '?w /w/t.txt', '?r /w/e']);
  for (const c of ['cat $FILE', 'cat *.py', 'for f in *; do cat "$f"; done', 'python3 - <<X\nopen("a")\nX', 'cat "unclosed', 'sed s/a/b/ x', 'rm -rf x', 'cat $(which a)']) assert.deepEqual(said(c), [], c);
  assert.deepEqual(said(['bash', '-lc', 'cat q.txt']), ['?r /w/q.txt']);
  assert.deepEqual(files('exec', { command: 'cat a', workdir: '/z' }), ['?r /z/a']);
  const big = 'cat ' + 'x'.repeat(70000); assert.deepEqual(said(big), []);
});
test('one row for a file, bounded, on the bus as the office server gets it', () => {
  assert.deepEqual(tidy([{ path: '/a', op: 'read', guess: true }, { path: '/a', op: 'write' }, { path: 'a', op: 'x', cwd: '/' }, null, { path: 5 }]), [{ path: '/a', op: 'write' }]);
  assert.equal(tidy(Array.from({ length: 50 }, (_, i) => ({ path: '/f' + i, op: 'read' }))).length, 20);
  const bus = new EventBus(); let got; bus.on(e => { got = e; });
  bus.emit({ type: 'tool.start', kind: 'x', connectionId: '1', runId: 'r', toolId: 't', name: 'n', files: [{ path: '/a', op: 'read', secret: 'x' }] }); assert.deepEqual(got.files, [{ path: '/a', op: 'read' }]);
  bus.emit({ type: 'tool.end', kind: 'x', connectionId: '1', runId: 'r', toolId: 't', files: [] }); assert.equal('files' in got, false);
});

const long = 'y'.repeat(3 * TEXT_MAX);
const events = () => { const out = []; return { out, emit: (...a) => out.push(a.at(-1)) }; };
const told = out => out.filter(e => e.files?.length).map(e => e.type + ': ' + short(tidy(e.files)).join(', '));   // (as the bus sends them on)
test('OpenClaw', async () => {
  const { RunTranslator } = await at('openclaw/translate.js'), { out, emit } = events(), t = new RunTranslator({ emit }), tool = data => t.feed({ event: 'agent', payload: { stream: 'tool', data } });
  tool({ phase: 'start', toolCallId: '1', name: 'write', args: { content: long, path: '/w/a.md' } }); tool({ phase: 'result', toolCallId: '1', name: 'write', result: { content: [] } });
  tool({ phase: 'start', toolCallId: '2', name: 'image_generate', args: { prompt: 'x' } }); tool({ phase: 'result', toolCallId: '2', name: 'image_generate', result: { content: [], details: { media: { mediaUrls: ['/m/i.png'] } } } });
  tool({ phase: 'start', toolCallId: '3', name: 'read', args: { path: '/gone' } }); tool({ phase: 'result', toolCallId: '3', name: 'read', isError: true, result: { content: [] } });
  assert.deepEqual(told(out), ['tool.start: w /w/a.md', 'tool.end: w /w/a.md', 'tool.end: ?w /m/i.png', 'tool.start: r /gone']);
});
test('Hermes', async () => {
  const { TurnTranslator, ...m } = await at('hermes/translate.js'), T = TurnTranslator || m.RunTranslator, { out, emit } = events(), t = new T({ emit, native: () => {} });
  t.toolStart({ tool_id: 'a', name: 'write_file', args: { content: long, path: '/h/a.py' } }); t.toolEnd({ tool_id: 'a', name: 'write_file', args: { path: '/h/a.py' }, result: 'ok' });
  assert.equal(told(out)[0], 'tool.start: w /h/a.py');
});
test('Codex', async () => {
  const { filesOf } = await at('codex/translate.js'), f = item => short(tidy(filesOf(item)));
  assert.deepEqual(f({ type: 'fileChange', changes: [{ path: '/c/a.js', kind: { type: 'add' }, diff: long }, { path: '/c/b.js', kind: { type: 'update', move_path: '/c/z.js' } }, { path: '/c/c.js', kind: { type: 'delete' } }] }), ['w /c/a.js', 'w /c/b.js', 'w /c/z.js', 'd /c/c.js']);
  assert.deepEqual(f({ type: 'commandExecution', cwd: '/c', command: "/bin/bash -lc 'cat notes.txt > o.txt'", commandActions: [{ type: 'read', path: 'notes.txt', name: 'notes.txt' }] }), ['?r /c/notes.txt', '?w /c/o.txt']);
  assert.deepEqual(f({ type: 'imageGeneration', savedPath: '/c/i.png' }), ['w /c/i.png']); assert.deepEqual(f({ type: 'imageView', path: '/c/i.png' }), ['r /c/i.png']); assert.deepEqual(f({ type: 'webSearch' }), []);
});
test('OpenCode and Antigravity', async () => {
  { const { Turn } = await at('opencode/translate.js'), { out, emit } = events(), t = Object.assign(new Turn(emit), { folder: '/p' });
    t.tool('m', { id: 'c', type: 'tool', name: 'write', state: { status: 'running', input: { content: long, filePath: 'src/a.ts' } } }); t.tool('m', { id: 'c', type: 'tool', name: 'write', state: { status: 'completed', input: { content: long, filePath: 'src/a.ts' } } });
    assert.deepEqual(told(out), ['tool.start: w /p/src/a.ts', 'tool.end: w /p/src/a.ts']); }
  { const { Turn } = await at('antigravity/translate.js'), { out, emit } = events(), t = Object.assign(new Turn(emit), { folder: '/p' });
    t.update({ sessionUpdate: 'tool_call', toolCallId: 'x', name: 'write_to_file', kind: 'edit', status: 'pending', rawInput: { TargetFile: '/p/n.md', CodeContent: long }, locations: [{ path: '/p/n.md' }] }); t.update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed', content: [{ type: 'diff', path: '/p/n.md', newText: 'x' }] });
    assert.deepEqual(told(out), ['tool.start: w /p/n.md', 'tool.end: w /p/n.md']); }
});
test('Claude Code, MausBot, Agent Zero', async () => {
  const { Turn } = await at('claude-code/turn.js'), { out, emit } = events(), t = Object.assign(Object.create(Turn.prototype), { emit, tools: new Map(), link: { work: { cwd: '/c' } }, pending: new Map() });
  t.accept({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Edit', input: { file_path: 'a.md', old_string: long } }] } }); assert.deepEqual(told(out), ['tool.start: w /c/a.md']);
  const { answerFiles } = await at('agent-zero/pc-files.js');
  assert.deepEqual(answerFiles('Saved to `/a0/usr/x.md`, see [it](img:///a0/usr/p.png). Not /etc/passwd nor /a0/folder/.').map(f => f.path), ['/a0/usr/x.md', '/a0/usr/p.png']);
});
