// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Browser → account library only. A stored attachment is not a provider delivery receipt.
import { auth } from '../core/auth.js';
import { post } from '../core/net.js';

export const CHUNK = 4 * 1024 * 1024;
const base = '/api/chat/attachments';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function binary(url, blob, signal, progress) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const x = new XMLHttpRequest();
    const abort = () => x.abort();
    x.open('POST', url);
    x.timeout = 180000;
    x.setRequestHeader('content-type', 'application/octet-stream');
    if (auth.csrf) x.setRequestHeader('x-csrf-token', auth.csrf);
    x.upload.onprogress = e => { if (e.lengthComputable && !signal.aborted) progress(e.loaded); };
    x.onload = () => {
      let j; try { j = JSON.parse(x.responseText); } catch { /* proxy error */ }
      if (x.status >= 200 && x.status < 300 && j) return resolve(j);
      reject(Object.assign(new Error(j?.error || 'MVO did not confirm the upload.'), { status:x.status, code:j?.code }));
    };
    x.onabort = () => reject(signal.reason);
    x.onerror = x.ontimeout = () => reject(Object.assign(new Error('Upload interrupted. Check your connection and retry.'), { status:0 }));
    x.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once:true });
    x.send(blob);
  });
}

// Retry only requests with a server-side replay check: the exact same offset and bytes,
// or finish with the same upload ID. Never guess the next offset or re-submit a chat.
async function replayable(operation, signal, report) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (e) {
      signal.throwIfAborted();
      if (attempt === 0 && e.code === 'csrf') { await auth.refresh(); continue; }
      if (attempt >= 3 || !(e instanceof TypeError || e.code === 'upload_busy' ||
          [0,408,429,500,502,503,504].includes(e.status))) throw e;
      report('Retrying…');
      await pause(Math.max(400 * (2 ** attempt), Math.min(e.retryAfter || 0, 10) * 1000));
    }
  }
}

export async function storeAttachment(file, signal, report) {
  const name = file.name || 'file', size = file.size;
  const receipt = r => {
    const f = r?.attachment;
    if (!Number.isSafeInteger(f?.id) || f.id <= 0 || f.size !== size || typeof f.mime !== 'string')
      throw new Error('MVO did not verify this upload. Check your Library.');
    return f;
  };
  const progress = offset => bytes => report('Uploading', Math.min(1,(offset + bytes) / (size || 1)));
  signal.throwIfAborted();
  report('Uploading', 0);
  if (size <= CHUNK) {
    return receipt(await binary(base + '?name=' + encodeURIComponent(name), file, signal, progress(0)));
  }
  const { uploadId, offset } = await post(base + '/start', { name, size });
  if (typeof uploadId !== 'string' || !uploadId) throw new Error('MVO could not start the upload.');
  try {
    if (offset !== 0) throw new Error('Unexpected starting point. Retry this upload.');
    for (let pos = 0; pos < size;) {
      const end = Math.min(pos + CHUNK, size);
      const blob = file.slice(pos,end);
      const url = base + '/chunk?uploadId=' + encodeURIComponent(uploadId) + '&offset=' + pos;
      const r = await replayable(() => binary(url, blob, signal, progress(pos)), signal, report);
      if (r.offset !== end) throw new Error('MVO did not confirm this part. Retry this upload.');
      pos = end;
      report('Uploading', pos/size);
    }
    report('Verifying…',1);
    return receipt(await replayable(() => post(base + '/finish',{uploadId}), signal, report));
  } catch (e) {
    // Discard only this pending upload. A committed library item belongs to the account.
    post(base + '/cancel',{uploadId}).catch(() => {}); // server expiry covers disconnects
    throw e;
  }
}
