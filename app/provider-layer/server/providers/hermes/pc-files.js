// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files a Hermes agent works on, through Hermes' own file calls (/api/fs/*: what its own app opens, edits and lists files with),
// for the agent's profile and, where it works in a sandbox of its own, for the chat. What Hermes keeps to itself stays closed here.
import { chatOnly, fail, httpFile } from '../pc-files.js';

const BY = { 400: 'bad_request', 401: 'forbidden', 403: 'forbidden', 404: 'not_found', 405: 'unsupported', 409: 'busy', 413: 'too_large', 415: 'unsupported', 503: 'unavailable' };
const SAID = { forbidden: 'Hermes does not let the office open this file.', not_found: 'This file is no longer there.', too_large: 'Hermes does not send files this large.', busy: 'Hermes is using this file right now.' };
export class HermesSource {
  label = 'Hermes';
  constructor(link, { profile, sessionKey, config }) { Object.assign(this, { link, profile: profile || undefined, chat: sessionKey || undefined, locked: chatOnly(config) }); }
  async open() {
    const r = await this.link.rest('GET', '/api/fs/default-cwd', { query: { profile: this.profile }, timeoutMs: 10000 }).catch(() => null);
    this.root = typeof r?.cwd === 'string' ? r.cwd : typeof r?.path === 'string' ? r.path : '';
    return this;
  }
  /** A call about a file, for the agent's profile; a file only the chat's own sandbox has is asked for in its name. */
  async ask(method, route, file, timeoutMs) {
    for (const session of this.chat ? [undefined, this.chat] : [undefined]) {
      const res = await this.link.rest(method, route, { query: { path: file, profile: this.profile, session_id: session }, raw: true, timeoutMs });
      if (res.ok) { this.used = session; return res; }
      const said = method === 'HEAD' ? '' : await res.text().catch(() => '');
      res.body?.cancel?.().catch(() => {});
      if (res.status === 404 && session === undefined && this.chat) continue;
      const code = BY[res.status] || 'unavailable';
      throw fail(/^\s*\{"detail":"(Not Found|Method Not Allowed)"\}/.test(said) ? 'no_route' : code, SAID[code] || 'Hermes did not send the file.');
    }
    throw fail('not_found', SAID.not_found);
  }
  async stat(file) {
    const res = await this.ask('HEAD', '/api/fs/download', file, 20000).catch(e => { throw e; });
    res.body?.cancel?.().catch(() => {});
    return httpFile(res.headers);
  }
  async read(file) {
    // (an older Hermes: its other download, which has no way to ask about a file first)
    const res = await this.ask('GET', '/api/fs/download', file, 300000).catch(e => { if (e.code !== 'no_route') throw e; return this.ask('GET', '/api/files/download', file, 300000); });
    const h = httpFile(res.headers);
    return { stream: res.body, size: res.headers.get('content-encoding') ? null : h.size, modified: h.modified, mime: h.mime };
  }
  async write(file, bytes) {
    const r = await this.link.rest('POST', '/api/fs/write-text', { query: { profile: this.profile }, body: { path: file, content: bytes.toString('utf8'), ...(this.used ? { session_id: this.used } : {}) }, timeoutMs: 60000 })
      .catch(e => { const code = BY[e.httpStatus]; throw e.httpStatus === 404 && /^not found$/i.test(e.message) ? fail('unsupported', 'Hermes does not take files back.') : code ? fail(code, code === 'forbidden' ? 'Hermes does not let the office change this file.' : SAID[code] || e.message) : e; });
    if (r?.ok !== true) throw fail('unavailable', 'The file was sent, but could not be read back. Open it again and check it.');
  }
  async list(dir) {
    const at = dir || this.root || '~', r = await this.link.rest('GET', '/api/fs/list', { query: { path: at, profile: this.profile }, timeoutMs: 20000 }).catch(e => { throw BY[e.httpStatus] ? fail(BY[e.httpStatus], SAID[BY[e.httpStatus]] || e.message) : e; });
    const rows = r?.entries || [];
    return { path: r?.path || at, entries: rows.map(e => ({ name: e.name, path: e.path, dir: !!(e.isDirectory ?? e.is_directory), size: e.size ?? null, modified: e.mtimeMs ?? (e.mtime ? Math.round(e.mtime * 1000) : null) })) };
  }
}
