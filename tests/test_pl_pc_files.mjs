// The Agent PC's file service (app/provider-layer/server/providers/pc-files.js): what it keeps, what it never opens, when the office may
// use the file it sees itself, and that a save never loses anybody's work. The real programs: tests/test_pl_pc_files_lab.mjs.
// Run: node tests/test_pl_pc_files.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const LAB = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vo-pcfiles-')); after(() => fs.rmSync(LAB, { recursive: true, force: true }));
const at = f => import(new URL('../app/provider-layer/server/providers/' + f, import.meta.url).href);
const { PcFiles, LocalSource, isProtected, likeBefore, fail, replaceHere } = await at('pc-files.js');
const code = c => e => { assert.equal(e.code, c, e.code + ': ' + e.message); return true; }, sha = b => createHash('sha256').update(b).digest('hex');
let n = 0;
/** A service with a small provider: files is what the agent's computer holds (path → bytes); more: how that provider differs. */
function setup(files = {}, more = {}, options = {}) {
  const dir = path.join(LAB, 's' + ++n), calls = [], times = {}; let now = 1e6;
  const service = new PcFiles({ dir: path.join(dir, 'kept'), now: () => now, ...options }), touch = p => { times[p] = (times[p] || 1000) + 5000; };
  const need = p => { if (!(p in files)) throw fail('not_found', 'gone'); return Buffer.from(files[p]); };
  const source = { label: 'Lab', root: '/w', async stat(p) { calls.push('stat ' + p); const b = need(p); return { size: b.length, modified: times[p] || 1000 }; },
    async read(p) { calls.push('read ' + p); return { data: need(p) }; }, async write(p, b) { calls.push('write ' + p); files[p] = b.toString(); touch(p); }, ...more };
  return { files, calls, touch, source, dir, service, call: (op, p, extra) => service.call('1', source, op, { path: p, ...extra }), wait: ms => { now += ms; }, office: (name, b) => { const f = path.join(dir, 'office', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return f; } };
}

test('a file is fetched once, kept private, and fetched again when it changed', async () => {
  const s = setup({ '/w/a.txt': 'one' }), a = await s.call('open', 'a.txt');
  assert.equal(fs.readFileSync(a.file, 'utf8'), 'one'); assert.equal(fs.statSync(a.file).mode & 0o777, 0o600); assert.equal(a.version, sha('one')); assert.equal(a.writable, true);
  s.wait(5000); await s.call('open', '/w/a.txt'); await Promise.all([1, 2, 3].map(() => s.call('open', '/w/a.txt')));
  assert.equal(s.calls.filter(c => c.startsWith('read')).length, 1);
  s.files['/w/a.txt'] = 'two!'; s.touch('/w/a.txt'); s.wait(5000); const b = await s.call('open', '/w/a.txt');
  assert.equal(fs.readFileSync(b.file, 'utf8'), 'two!'); assert.equal(fs.existsSync(a.file), false);
  delete s.files['/w/a.txt']; s.wait(5000); const c = await s.call('open', '/w/a.txt'); assert.equal(c.gone, true); assert.equal(c.writable, false);
  await assert.rejects(s.call('open', '/w/never'), code('not_found'));
});
test('two connections never share a file, and what is kept stays within bounds', async () => {
  const s = setup({ '/w/a': 'x'.repeat(600), '/w/b': 'y'.repeat(600), '/w/c': 'z'.repeat(600) }, {}, { keepMax: 1300, openMax: 1000 });
  const a = await s.call('open', '/w/a'), other = await s.service.call('2', { ...s.source, read: async () => ({ data: Buffer.from('other') }), stat: async () => ({ size: 5, modified: 1 }) }, 'open', { path: '/w/a' });
  assert.equal(fs.readFileSync(other.file, 'utf8'), 'other'); assert.ok(fs.existsSync(a.file));
  await s.call('open', '/w/b'); await s.call('open', '/w/c'); assert.equal(fs.existsSync(a.file), false, 'the oldest goes first'); assert.ok(fs.readdirSync(path.join(s.dir, 'kept')).length <= 3);
  s.files['/w/big'] = 'q'.repeat(1001); await assert.rejects(s.call('open', '/w/big'), code('too_large'));
  s.files['/w/liar'] = 'q'.repeat(5000); await assert.rejects(s.service.call('1', { ...s.source, stat: async () => ({ size: 10, modified: 1 }) }, 'open', { path: '/w/liar' }), code('too_large'));
  assert.ok(fs.readdirSync(path.join(s.dir, 'kept')).length <= 3, 'nothing half fetched is left');
});
test('credentials stay closed: by name, by where a link leads, by what is in them', async () => {
  const s = setup({ '/w/.env': 'x', '/w/k.txt': '-----BEGIN OPENSSH PRIVATE KEY-----\n', '/w/link.txt': 'x' });
  await assert.rejects(s.call('open', '/w/.env'), code('protected')); await assert.rejects(s.call('stat', '/w/.ssh/id'), code('protected')); await assert.rejects(s.call('save', '/w/x.pem', { content: 'x', version: 'y' }), code('protected'));
  assert.deepEqual(s.calls, [], 'the provider is not even asked'); await assert.rejects(s.call('open', '/w/k.txt'), code('protected'));
  await assert.rejects(s.service.call('9', { ...s.source, stat: async () => ({ size: 1, modified: 1, path: '/h/.ssh/id_rsa' }) }, 'open', { path: '/w/link.txt' }), code('protected'));
  assert.equal(isProtected('/w/.env.example'), false);
});
test('the office uses the file it sees itself only when the provider shows it is the same one', async () => {
  const no = { read: async () => { throw fail('unsupported', 'only texts'); } }, s = setup({ '/w/r.docx': 'PK..' }, no), f = s.office('r.docx', 'PK..'), open = here => s.call('open', '/w/r.docx', { here });
  await assert.rejects(open([]), code('unsupported')); await assert.rejects(open([f]), code('unsupported'), 'the same size at another time is another file');
  fs.utimesSync(f, 1, 1); const r = await open([f]); assert.equal(r.via, 'office'); assert.equal(fs.readFileSync(r.file, 'utf8'), 'PK..');
  const anew = (id, here) => s.service.call(id, s.source, 'open', { path: '/w/r.docx', here, deny: [path.dirname(f)] });
  await assert.rejects(anew('a', [f]), code('unsupported'), 'never from the office\'s own data');
  const link = path.join(s.dir, 'way'); fs.symlinkSync(f, link); await assert.rejects(anew('b', [link]), code('unsupported'));
  const kept = setup({ '/w/x': 'x' }, { read: async () => { throw fail('forbidden', 'no'); } }), g = kept.office('x', 'x'); fs.utimesSync(g, 1, 1); await assert.rejects(kept.call('open', '/w/x', { here: [g] }), code('forbidden'), 'what a provider refuses stays refused');
});
test('a save: over the opened version only, read back, line ends kept', async () => {
  const s = setup({ '/w/a.txt': 'a\r\nb\r\n' }), o = await s.call('open', '/w/a.txt'), r = await s.call('save', '/w/a.txt', { content: 'a\nc\n', version: o.version });
  assert.equal(s.files['/w/a.txt'], 'a\r\nc\r\n'); assert.equal(r.version, sha('a\r\nc\r\n'));
  s.files['/w/a.txt'] = 'agent'; s.touch('/w/a.txt'); await assert.rejects(s.call('save', '/w/a.txt', { content: 'me', version: r.version }), code('conflict')); assert.equal(s.files['/w/a.txt'], 'agent');
  const v = sha('agent'); await assert.rejects(s.call('save', '/w/a.txt', { content: 'a\0', version: v }), code('bad_request')); await assert.rejects(s.call('save', '/w/a.txt', { content: 'x' }), code('bad_request')); await assert.rejects(s.call('save', '/w/a.txt', { content: 'x'.repeat(3e6), version: v }), code('too_large'));
  s.files['/w/bin'] = Buffer.from([255, 0]).toString('latin1'); delete s.files['/w/a.txt']; await assert.rejects(s.call('save', '/w/a.txt', { content: 'x', version: v }), code('not_found'));
  const deaf = setup({ '/w/a': 'x' }, { write: async () => {} }); await assert.rejects(deaf.call('save', '/w/a', { content: 'y', version: sha('x') }), code('unconfirmed'));
  const chat = setup({ '/w/a': 'x' }, { locked: 'Chat only.' }), h = chat.office('a', 'x'); assert.equal((await chat.call('open', '/w/a', { here: [h] })).writable, false); await assert.rejects(chat.call('save', '/w/a', { content: 'y', version: sha('x'), here: [h] }), code('read_only')); assert.equal(fs.readFileSync(h, 'utf8'), 'x');
});
test('a save through the office\'s own sight of the file is taken back when it was another file', async () => {
  const none = { write: undefined }, s = setup({ '/w/a': 'same' }, none), other = s.office('a', 'same');
  assert.equal((await s.service.call('0', s.source, 'open', { path: '/w/a' })).writable, false); assert.equal((await s.call('open', '/w/a', { here: [other] })).writable, true);
  await assert.rejects(s.call('save', '/w/a', { content: 'mine', version: sha('same'), here: [other] }), code('read_only')); assert.equal(fs.readFileSync(other, 'utf8'), 'same', 'put back'); assert.equal(s.files['/w/a'], 'same');
  const real = path.join(s.dir, 'shared.txt'); fs.writeFileSync(real, 'same'); const seen = setup({}, { write: undefined, stat: async () => ({ size: fs.statSync(real).size, modified: fs.statSync(real).mtimeMs }), read: async () => ({ data: fs.readFileSync(real) }) });
  await seen.call('save', '/w/a', { content: 'mine', version: sha('same'), here: [real] }); assert.equal(fs.readFileSync(real, 'utf8'), 'mine');
});
test('files of this computer: an agent kept to its folder, links out of it, folders and special files', async () => {
  const root = path.join(LAB, 'own'), out = path.join(LAB, 'out'); for (const d of [root, out]) fs.mkdirSync(d); fs.writeFileSync(root + '/a.txt', 'a'); fs.writeFileSync(out + '/b.txt', 'b'); fs.symlinkSync(out + '/b.txt', root + '/way.txt');
  const service = new PcFiles({ dir: path.join(LAB, 'kept-local') }), kept = new LocalSource({ label: 'Claude Code', root, only: true }), free = new LocalSource({ label: 'Antigravity', root });
  assert.equal((await service.call('1', kept, 'open', { path: 'a.txt' })).size, 1); await assert.rejects(service.call('1', kept, 'open', { path: 'way.txt' }), code('outside')); await assert.rejects(service.call('1', kept, 'open', { path: out + '/b.txt' }), code('outside'));
  assert.equal((await service.call('2', free, 'open', { path: 'way.txt' })).size, 1); await assert.rejects(service.call('2', free, 'open', { path: 'way.txt', deny: [out], fresh: true }), code('protected')); await assert.rejects(service.call('2', free, 'open', { path: root }), code('is_folder'));
  assert.deepEqual((await service.call('2', free, 'list', { path: '' })).entries.map(e => e.name).sort(), ['a.txt', 'way.txt']);
});
test('a text keeps its line ends and mark; a file its mode', async () => {
  assert.equal(likeBefore('a\r\nb', 'x\ny\r\nz'), 'x\r\ny\r\nz'); assert.equal(likeBefore('a\nb\r\n', 'x\ny'), 'x\ny'); assert.equal(likeBefore('\uFEFFa', 'b'), '\uFEFFb');
  const f = path.join(LAB, 'mode'); fs.writeFileSync(f, 'x'); fs.chmodSync(f, 0o751); await replaceHere(f, Buffer.from('y')); assert.equal(fs.statSync(f).mode & 0o777, 0o751); assert.equal(fs.readFileSync(f, 'utf8'), 'y');
});
test('nanobot and Agent Zero: their own calls, and what they cannot do is said', async () => {
  const { NanobotSource } = await at('nanobot/pc-files.js'), { ZeroSource } = await at('agent-zero/pc-files.js'), service = new PcFiles({ dir: path.join(LAB, 'kept-far') });
  const nano = answer => new NanobotSource(async () => { if (answer.status) throw Object.assign(new Error('x'), answer); return answer; }, { config: {} }), open = (s, id = 'n' + ++n, more = {}) => service.call(id, s, 'open', { path: '/n/a.txt', ...more });
  const r = await open(nano({ path: '/n/a.txt', kind: 'text', content: 'hé', size: 3 })); assert.equal(fs.readFileSync(r.file, 'utf8'), 'hé'); assert.equal(r.writable, false); assert.match(r.why, /nanobot/);
  assert.equal((await open(nano({ path: '/n/a.txt', kind: 'image', data_url: 'data:image/png;base64,iVBORw==' }))).mime, 'image/png'); await assert.rejects(open(nano({ status: 415 })), code('unsupported')); await assert.rejects(open(nano({ status: 403 })), code('outside'));
  const text = 'line\n'.repeat(1000), whole = path.join(LAB, 'long.txt'); fs.writeFileSync(whole, text); const cut = () => nano({ path: '/n/a.txt', kind: 'text', content: text.slice(0, 3000), truncated: true, size: text.length });
  await assert.rejects(open(cut()), code('too_large')); assert.equal((await open(cut(), 'here', { here: [whole] })).size, text.length); fs.writeFileSync(whole, 'x' + text.slice(1)); await assert.rejects(open(cut(), 'here2', { here: [whole] }), code('too_large'));
  const zero = new ZeroSource({ config: {}, request: async (_p, o) => (o.body.paths[0] === '/a0/x.md' ? { 'x.md': Buffer.from('z').toString('base64') } : {}) });
  assert.equal((await service.call('z', zero, 'open', { path: '/a0/x.md' })).size, 1); assert.equal((await service.call('z', zero, 'stat', { path: '/a0/x.md' })).size, 1); await assert.rejects(service.call('z', zero, 'open', { path: '/a0/no.md' }), code('not_found')); await assert.rejects(service.call('z', zero, 'list', { path: '' }), code('unsupported'));
});
test('no provider, no path, an odd path', async () => {
  const s = setup({}); await assert.rejects(s.service.call('1', null, 'open', { path: '/a' }), code('unsupported')); await assert.rejects(s.call('open', ''), code('bad_request')); await assert.rejects(s.call('open', '/a\nb'), code('bad_request')); await assert.rejects(s.call('erase', '/w/a'), code('unsupported'));
  await assert.rejects(new PcFiles({ dir: null }).call('1', s.source, 'open', { path: '/w/a' }), code('no_storage'));
});
