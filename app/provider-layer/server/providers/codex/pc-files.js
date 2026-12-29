// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files a Codex agent works on, through Codex's own file service (its app server's fs/*, as ./files.js): any file of the
// computer Codex runs on, this one or another.
import { chatOnly, fail } from '../pc-files.js';
import { filesCall } from './files.js';

const FRAME_MAX = 34 * 1024 * 1024;   // (a file travels inside one message of Codex's own protocol)
const problem = e => (/no such file|not found|os error 2\b|enoent/i.test(String(e?.message)) ? fail('not_found', 'This file is no longer there.')
  : /permission denied|os error 13\b/i.test(String(e?.message)) ? fail('forbidden', 'Codex does not let the office open this file.') : e);
export class CodexSource {
  label = 'Codex';
  constructor(link, { root, config }) { Object.assign(this, { link, root: root || '', locked: chatOnly(config) }); }
  async stat(file) {
    const m = await this.link.request('fs/getMetadata', { path: file }).catch(e => { throw problem(e); });
    return { dir: !!m?.isDirectory, size: m?.sizeBytes ?? m?.size, modified: m?.modifiedAtMs };
  }
  async read(file, ctx, max) {
    const s = await this.stat(file);
    if (s.size > Math.min(FRAME_MAX, max)) throw fail('too_large', 'Codex does not send files this large.', { size: s.size });
    const r = await this.link.request('fs/readFile', { path: file }, { timeoutMs: 120000 }).catch(e => { throw problem(e); });
    if (typeof r?.dataBase64 !== 'string') throw fail('unavailable', 'Codex did not send the file.');
    return { data: Buffer.from(r.dataBase64, 'base64'), modified: s.modified };
  }
  async write(file, bytes) { await this.link.request('fs/writeFile', { path: file, dataBase64: bytes.toString('base64') }, { timeoutMs: 120000 }).catch(e => { throw problem(e); }); }
  async list(dir) { return filesCall(this.link, 'list', { path: dir }, { root: this.root }).catch(e => { throw problem(e); }); }
}
