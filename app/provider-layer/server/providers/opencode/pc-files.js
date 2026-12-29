// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files an OpenCode agent works on, through the server's own file calls (/api/fs/*). OpenCode sends files of its project folder;
// it lists and takes back files anywhere on its computer. A file outside the folder is read by the office itself where it sees the
// same computer: shown by the project folder's own details and by OpenCode's own list of the folder the file is in.
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { chatOnly, dirName, fail, httpFile } from '../pc-files.js';
import { isAbs, joinPath } from '../step-files.js';
import { raw } from '../remote.js';

const seg = p => p.split('/').map(encodeURIComponent).join('/');
export class OpenCodeSource {
  label = 'OpenCode';
  constructor(link, { config }) { Object.assign(this, { link, root: link.directory, locked: chatOnly(config) }); }
  rel(file) {
    const n = x => x.replace(/\\/g, '/').replace(/\/+$/, ''), root = n(this.root), f = n(file);
    return f.startsWith(root + '/') ? f.slice(root.length + 1) : null;
  }
  async ask(method, rel, timeoutMs) {
    const res = await raw(this.link.base, '/api/fs/read/' + seg(rel) + '?location%5Bdirectory%5D=' + encodeURIComponent(this.root), this.link.auth, { method, signal: this.link.stopper.signal, timeoutMs });
    return res;
  }
  need(file) { const rel = this.rel(file); if (rel === null) throw fail('outside', 'OpenCode does not show files outside its workspace.'); return rel; }
  async stat(file) {
    if (this.rel(file) === null) throw fail('no_stat', 'outside');
    const res = await this.ask('HEAD', this.need(file), 20000);
    res.resume();
    return httpFile(res.headers);
  }
  async read(file) {
    const res = await this.ask('GET', this.need(file), 300000), h = httpFile(res.headers);
    return { stream: res, size: h.size, modified: h.modified, mime: h.mime };
  }
  async write(file, bytes) {
    await this.link.request('POST', '/api/experimental/fs/write', { here: true, query: { path: file }, upload: { size: bytes.length, stream: () => streamOf(bytes) }, timeoutMs: 60000 });
  }
  async rows(dir) {
    const r = await this.link.request('GET', '/api/fs/list', { here: true, query: { path: dir }, timeoutMs: 20000 });
    return (Array.isArray(r?.data) ? r.data : []).filter(e => typeof e?.path === 'string').map(e => ({ name: joinPath(this.root, e.path.replace(/[\\/]+$/, '')).split(/[\\/]/).pop(), dir: e.type === 'directory' }));   // (told relative to the project: "./" is the project itself)
  }
  async list(dir) {
    const at = dir || this.root, rows = await this.rows(at);
    // (its list has no sizes: they are asked for the files that are shown first)
    const entries = await Promise.all(rows.map(async (e, i) => { const p = joinPath(at, e.name), s = !e.dir && i < 200 && this.rel(p) !== null ? await this.stat(p).catch(() => null) : null; return { ...e, path: p, size: s?.size ?? null, modified: s?.modified ?? null }; }));
    return { path: at, entries };
  }
  /** Whether a place of this computer is the file OpenCode means, for one it does not send itself. */
  async same(file, here) {
    if (!isAbs(file) || path.basename(here) !== path.basename(file)) return false;
    const names = async (there, mine) => {
      const [a, b] = await Promise.all([this.rows(there), fs.readdir(mine, { withFileTypes: true })]);
      const [x, y] = [a.map(e => e.name + (e.dir ? '/' : '')), b.filter(e => !e.isSymbolicLink()).map(e => e.name + (e.isDirectory() ? '/' : ''))].map(l => l.sort());
      return { same: x.length === y.length && x.every((n, i) => n === y[i]), rows: a };
    };
    // a file of the project, down to the third folder, whose size and time are the same on both sides (true), or not (false);
    // null: the project has no file yet
    const project = async () => {
      for (let dirs = [''], depth = 0; depth < 3 && dirs.length; depth++) {
        const next = [];
        for (const d of dirs.slice(0, 12)) for (const e of (await this.rows(joinPath(this.root, d || '.')).catch(() => [])).slice(0, 60)) {
          const rel = d ? d + '/' + e.name : e.name;
          if (e.dir) { next.push(rel); continue; }
          const s = await this.stat(joinPath(this.root, rel)).catch(() => null), l = await fs.stat(path.join(this.root, rel)).catch(() => null);
          if (s && l) return s.size === l.size && Math.abs(s.modified - l.mtimeMs) < 1000;
        }
        dirs = next;
      }
      return null;
    };
    const near = await names(dirName(file), path.dirname(here));
    if (!near.same || !near.rows.some(e => !e.dir && e.name === path.basename(file))) return false;
    const known = await project();
    if (known !== null) return known;
    // (an empty project: the folders around it and around the file's own have the same names, too)
    return (await names(this.root, this.root)).same && (await names(dirName(this.root), path.dirname(this.root))).same && (await names(dirName(dirName(file)), path.dirname(path.dirname(here)))).same;
  }
}
const streamOf = b => Readable.from((async function* () { yield b; })());
