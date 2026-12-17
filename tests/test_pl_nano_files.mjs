// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { typeOf } from '../app/provider-layer/server/chat/attachments.js';
import { uploadFiles, validateFiles } from '../app/provider-layer/server/providers/nanobot/files.js';

const MiB = 1024 * 1024;
const spec = (name, size = 1) => ({ name, size, mime: typeOf(name) });
const ready = () => ({ upload: { path: '/api/attachments', token: 'one-socket' } });
function link(http) { return { readyFrame: ready(), http }; }
async function fixture(t, bytes = Buffer.from('meeting notes\r\n')) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nano-upload-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = { ...spec('背景 notes 100%.md', bytes.length), path: path.join(dir, 'content'),
    sha256: createHash('sha256').update(bytes).digest('hex') };
  await fs.writeFile(file.path, bytes);
  return file;
}

test('nanobot: upload original raw bytes under a socket capability; the chat gets only opaque references', async t => {
  const data = Buffer.alloc(4 * MiB + 21, 0xc7);
  const f = await fixture(t, data);
  let posted = 0;
  const conn = link(async (url, options) => {
    posted++;
    assert.equal(url, '/api/attachments');
    assert.equal(options.method, 'POST');
    assert.deepEqual(options.body, data);
    assert.ok(!options.signal.aborted && options.timeout > 0 && options.timeout < 150000);
    assert.deepEqual(options.headers, {
      Authorization: 'Bearer one-socket', 'Content-Type': 'text/markdown',
      'Content-Length': String(data.length), 'X-Attachment-Name': encodeURIComponent(f.name),
    });
    return { reference: 'unique-' + posted, token: 'not-for-chat', path: '/ignored' };
  });
  assert.deepEqual(await uploadFiles(conn, [f, f]), {
    media: [{ reference: 'unique-1', name: f.name }, { reference: 'unique-2', name: f.name }],
    delivery: { native: 2, shared: 0 },
  });
  assert.equal(posted, 2);
});

test('nanobot: supported documents, pictures and videos retain their MIME types', async t => {
  for (const ext of ['png','jpg','jpeg','gif','webp','pdf','txt','docx','pptx','xlsx','csv','json','md','xml','mp4','webm','mov'])
    validateFiles([spec('sample.' + ext)]);
  const f = await fixture(t);
  const seen = [];
  await uploadFiles(link(async (_, {headers}) => {
    seen.push(headers['Content-Type']);
    return { reference: String(seen.length) };
  }), ['x.yaml','x.toml','x.xhtml','x.HTML'].map(name => ({ ...f, ...spec(name, f.size) })));
  assert.deepEqual(seen, ['application/yaml','application/toml','application/xhtml+xml','text/html']);
});

test('nanobot: apply the independent video allowance and preflight the entire batch before uploading', async t => {
  const one = spec('scan.pdf', 6 * MiB);
  const video = spec('clip.mp4', 20 * MiB);
  validateFiles([one, video, one, one, one]);
  let calls = 0;
  const conn = link(async () => { calls++; return { reference: 'id' }; });
  const f = await fixture(t);
  for (const group of [[one,one,one,one,one], [one,video,video], [f,spec('x.mov',video.size + 1)], [f,spec('x.jpg',one.size + 1)]])
    await assert.rejects(uploadFiles(conn, group), { code: 'too_large' });
  for (const unsupported of [spec('x.txt',0),spec('x.zip'),spec('x.glb'),spec('x.mp3'),spec('x.avi'),spec('x.doc'),spec('x')])
    await assert.rejects(uploadFiles(conn, [f, unsupported]), { code: 'attachment_refused' });
  assert.equal(calls, 0);
});

test('nanobot: malformed metadata, stale bytes and symbolic links never reach the network', async t => {
  const f = await fixture(t);
  const symlink = f.path + '-link';
  await fs.symlink(f.path, symlink);
  let calls = 0;
  const conn = link(async () => { calls++; return { reference: 'id' }; });
  for (const override of [{path: symlink},{size: f.size + 1},{size: NaN},{size: -1},{sha256:'wrong'},
    {name:'../note'},{name:'x\r\nX-Extra: header'},{name:'\ud800'},{name:'x'.repeat(256)}])
    await assert.rejects(uploadFiles(conn, [{ ...f, ...override }]), { code: 'bad_attachment' });
  assert.equal(calls, 0);
});

test('nanobot: never forward a capability to an alternate path or fall back to text', async t => {
  const f = await fixture(t);
  let calls = 0;
  const conn = link(async () => { calls++; return { reference: 'id' }; });
  for (const upload of [undefined, {}, {path:'/api/attachments',token:'x\nunsafe'},
    {path:'//untrusted.invalid/upload',token:'secret'}, {path:'/api/attachments?token=x',token:'secret'}]) {
    conn.readyFrame = { upload };
    await assert.rejects(uploadFiles(conn,[f]), { code:'attachment_refused' });
  }
  assert.deepEqual(await uploadFiles(conn), { media:[], delivery:null });
  assert.equal(calls,0);
});

test('nanobot: reject invalid or duplicate references and do not replay or disclose a failed upload', async t => {
  const f = await fixture(t);
  for (const reference of [null, '', '../local', 'x'.repeat(65), ['file'], 'duplicate'])
    await assert.rejects(uploadFiles(link(async () => ({reference})), [f,f]), { code:'attachment_refused' });
  let calls = 0;
  const conn = link(async () => {
    if (++calls === 1) return { reference: 'first' };
    throw new Error('leaky-server token=hidden');
  });
  await assert.rejects(uploadFiles(conn,[f,f,f]), err =>
    err.code === 'attachment_refused' && !/leaky-server|hidden/.test(err.message));
  assert.equal(calls, 2);
});

test('nanobot: cancellation or a socket change invalidates staged references', async t => {
  const f = await fixture(t);
  for (const mode of ['before','interrupt','reconnect']) {
    let calls = 0;
    const action = new AbortController();
    const conn = link(async () => {
      calls++;
      if (mode === 'reconnect') conn.readyFrame = ready();
      else action.abort();
      return { reference: 'obsolete' };
    });
    if (mode === 'before') action.abort();
    await assert.rejects(uploadFiles(conn,[f,f],action.signal), { code:'attachment_refused' });
    assert.equal(calls, mode === 'before' ? 0 : 1);
  }
});

test('nanobot: bootstrap policy governs HTTP file count, individual and total bytes independently from video', async () => {
  const limits={attachments:{max_count:2,max_file_bytes:5,max_total_bytes:7}};
  const conn={...link(()=>assert.fail('preflight must precede uploads')),limits};
  for (const batch of [[6],[4,4],[1,1,1]]) {
    await assert.rejects(uploadFiles(conn,batch.map(n=>spec('tiny.pdf',n))),{code:'too_large'});
  }
  validateFiles([spec('tiny.pdf',5),spec('two.pdf',2),spec('video.mp4',30)],limits);
  validateFiles(Array(5).fill(spec('larger.pdf',7*MiB)),{attachments:{max_count:5,max_file_bytes:7*MiB,max_total_bytes:35*MiB}});
  assert.throws(()=>validateFiles([spec('a.pdf')],{attachments:{max_count:'bad'}}));
  await assert.rejects(uploadFiles({...conn,caps:['webui.core.v1']},[spec('a.pdf')]),{code:'attachment_refused'});
});
