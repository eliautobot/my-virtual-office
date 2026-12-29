// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files an Antigravity agent works on: read where its program runs, on this computer or, over the connection's own SSH, on another.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { chatOnly, fail, LocalSource } from '../pc-files.js';
import { sftpArg, sftpPath } from './link.js';

const RUN_MS = 60000;
const LINE = /^([dl-])[rwxsStT-]{9}\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\S+\s+\S+\s+\S+)\s+(.+?)\s*$/;
export class SshSource {
  label = 'Antigravity';
  pace = 5000;      // (every look is a new connection)
  coarse = true;    // (its times are in minutes: after a step that wrote it, the file is fetched again whatever they say)
  constructor(link, { config }) { Object.assign(this, { link, root: link.folder, locked: chatOnly(config) }); }
  async sftp(commands, ms = RUN_MS) {
    const r = await this.link.ssh.sftp(commands, ms), wrong = this.link.ssh.problem(r);
    if (r.code === 0) return r.stdout;
    if (/no such file|not found/i.test(r.stderr + r.stdout)) throw fail('not_found', 'This file is no longer there.');
    if (/permission denied/i.test(r.stderr + r.stdout) && !/publickey/i.test(r.stderr)) throw fail('forbidden', 'Antigravity does not let the office open this file.');
    throw wrong || fail('unavailable', 'Antigravity did not send the file.');
  }
  rows(text) { return text.split('\n').map(l => LINE.exec(l)).filter(Boolean).map(m => ({ kind: m[1], size: Number(m[2]), time: m[3], name: m[4] })); }
  async stat(file) {
    const row = this.rows(await this.sftp(['ls -ln ' + sftpArg(sftpPath(file))]))[0];
    if (!row) throw fail('no_stat', 'unknown');
    if (row.kind === 'd') return { dir: true };
    return { size: row.size, modified: null, mark: row.size + ':' + row.time };
  }
  async read(file, ctx, max) {
    const s = await this.stat(file).catch(e => { if (e.code === 'no_stat') return null; throw e; });
    if (s?.size > max) throw fail('too_large', 'This file is too large to open here.', { size: s.size });
    const { keyFile } = await this.link.ssh.files(), copy = path.join(path.dirname(keyFile), 'open-' + randomBytes(8).toString('hex'));
    await this.sftp(['get -p ' + sftpArg(sftpPath(file)) + ' ' + sftpArg(copy)], RUN_MS + Math.ceil((s?.size || 0) / 100)).catch(async e => { await fs.rm(copy, { force: true }); throw e; });
    const st = await fs.stat(copy), stream = createReadStream(copy);
    stream.once('close', () => fs.rm(copy, { force: true }).catch(() => {}));
    return { stream, size: st.size, modified: Math.round(st.mtimeMs) };
  }
  async write(file, bytes) {
    const { keyFile } = await this.link.ssh.files(), copy = path.join(path.dirname(keyFile), 'save-' + randomBytes(8).toString('hex'));
    try { await fs.writeFile(copy, bytes, { mode: 0o600 }); await this.sftp(['put ' + sftpArg(copy) + ' ' + sftpArg(sftpPath(file))], RUN_MS); }
    finally { await fs.rm(copy, { force: true }).catch(() => {}); }
  }
  async list(dir) {
    const at = dir || this.root, win = /^[A-Za-z]:/.test(at), end = win ? '\\' : '/';
    const rows = this.rows(await this.sftp(['ls -lna ' + sftpArg(sftpPath(at) + '/')])).map(r => ({ ...r, name: r.name.split('/').pop() })).filter(r => r.name && r.name !== '.' && r.name !== '..');
    return { path: at, entries: rows.map(r => ({ name: r.name.replace(/ -> .*$/, ''), dir: r.kind === 'd', size: r.kind === 'd' ? null : r.size, modified: null })).map(e => ({ ...e, path: at.replace(/[\\/]+$/, '') + end + e.name })) };
  }
}
export const sourceOf = (link, config) => (link.remote ? new SshSource(link, { config }) : Object.assign(new LocalSource({ label: 'Antigravity', root: link.folder, folders: [link.inbox] }), { locked: chatOnly(config) }));
