// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files of the computer an agent works on, for the office's Agent PC (docs/AGENT-PC-ARCHITECTURE.md): one contract for every
// provider. A provider's adapter gives a "source", how its own files are looked up, read, listed and saved (its own service, the one
// its own app uses); this keeps the rules that are the same for all of them:
// - credentials are never opened, whoever asks and whatever the provider would allow;
// - a file is fetched once and kept as a private copy in the office's data folder until it changes (bounded, emptied at start);
// - a file is saved only over the version that was opened, and read back afterwards; never on a connection for chat only;
// - where a provider has a file but will not hand it over, or not take it back, the office may use the copy of it that it sees
//   itself, but only once the provider's own answer shows that both are the same file.
import fs from 'node:fs/promises';
import { constants, createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { isAbs, joinPath } from './step-files.js';

export const OPEN_MAX = 100 * 1024 * 1024;         // the largest file that is opened
export const EDIT_MAX = 2 * 1024 * 1024;           // the largest text that is edited
const KEEP_MAX = 512 * 1024 * 1024, KEEP_FILES = 400;
const FRESH_MS = 2000;                             // (asked again within this time: the answer just given)
export const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
export const sha = b => createHash('sha256').update(b).digest('hex');

const RULES = JSON.parse(readFileSync(new URL('./protected-files.json', import.meta.url), 'utf8'));
const [FOLDERS, NAMES, ALLOWED] = [RULES.folders, RULES.names, RULES.allowed].map(x => new Set(x));
/** Whether a path names a credential (protected-files.json; app/agent_pc_paths.py keeps the same rule). */
export function isProtected(p) {
  const parts = String(p || '').replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean), name = parts.pop() || '';
  if (parts.some(x => FOLDERS.has(x))) return true;
  if (ALLOWED.has(name)) return false;
  return NAMES.has(name) || FOLDERS.has(name) || RULES.starts.some(x => name.startsWith(x)) || RULES.ends.some(x => name.endsWith(x));
}
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const denied = () => fail('protected', 'This file can hold passwords or keys. The office never opens it.');
const baseName = p => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p);
export const dirName = p => { const s = String(p).replace(/[\\/]+$/, ''), i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i > 0 ? (/^[A-Za-z]:$/.test(s.slice(0, i)) ? s.slice(0, i + 1) : s.slice(0, i)) : i === 0 ? '/' : ''; };
export const inside = (root, p) => { if (!root) return false; const r = path.relative(root, p); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };

/** Whether bytes are text the office can edit: UTF-8, no control bytes a text has not. */
export function textOf(bytes) {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

// ── files of this computer ──
/** Opens a regular file for reading without ever following a link that was put in its place meanwhile. */
async function openHere(file) {
  const h = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  const st = await h.stat().catch(e => { h.close(); throw e; });
  if (!st.isFile()) { await h.close(); throw fail(st.isDirectory() ? 'is_folder' : 'unsupported', st.isDirectory() ? 'That is a folder.' : 'That is not a regular file.'); }
  return { h, st };
}
const osError = e => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? fail('not_found', 'This file is no longer there.') : ['EACCES', 'EPERM', 'ELOOP'].includes(e.code) ? fail('forbidden', 'The office may not read this file.') : e);
/** Writes a file of this computer in one step, with its owner's rights and mode kept. */
export async function replaceHere(file, bytes) {
  const real = await fs.realpath(file), st = await fs.stat(real), dir = path.dirname(real);
  const temp = path.join(dir, '.' + path.basename(real) + '.' + randomBytes(6).toString('hex') + '.tmp');
  try {
    const h = await fs.open(temp, 'wx', st.mode & 0o777);
    try { await h.writeFile(bytes); await h.chmod(st.mode & 0o7777).catch(() => {}); await h.sync().catch(() => {}); } finally { await h.close(); }
    if (typeof process.getuid === 'function' && process.getuid() === 0) await fs.chown(temp, st.uid, st.gid).catch(() => {});
    else if (st.uid !== process.getuid?.() && process.getuid) throw Object.assign(new Error('not its owner'), { code: 'EXDEV' });
    await fs.rename(temp, real);
  } catch (e) {
    await fs.rm(temp, { force: true }).catch(() => {});
    // (a folder where no new file may be made, or a file of someone else's that may still be written: written in place)
    if (!['EACCES', 'EPERM', 'EXDEV', 'EROFS'].includes(e.code)) throw e;
    const h = await fs.open(real, constants.O_WRONLY | (constants.O_NOFOLLOW || 0)).catch(() => { throw fail('read_only', 'The office may read this file but not change it.'); });
    try { await h.truncate(0); await h.writeFile(bytes); } finally { await h.close(); }
  }
}
/** Where the office may look for itself: never in its own data, never through a link into it, never at a credential. */
async function real(file, deny = [], allow = []) {
  const r = await fs.realpath(file).catch(e => { throw osError(e); });
  if (isProtected(r)) throw denied();
  if (!allow.some(a => inside(a, r)) && await within(deny, r)) throw fail('protected', 'This is the office\'s own data.');
  return r;
}
/** Whether a file lies in one of these folders, by whatever way either is reached (a second mount of the same folder counts). */
async function within(folders, file) {
  const ids = (await Promise.all(folders.map(f => fs.stat(f).catch(() => null)))).filter(Boolean).map(s => s.dev + ':' + s.ino);
  if (!ids.length) return false;
  for (let at = file, up; ; at = up) {
    const s = await fs.stat(at).catch(() => null);
    if (s && ids.includes(s.dev + ':' + s.ino)) return true;
    if ((up = path.dirname(at)) === at) return false;
  }
}

/**
 * The files of the computer the office itself runs on, for a provider whose program runs right here (Claude Code, a local
 * Antigravity). root: the agent's folder; only: it may never look outside its own folders.
 */
export class LocalSource {
  constructor({ label, root, folders = [], only = false, write = true }) { Object.assign(this, { label, root, folders: [root, ...folders].filter(Boolean), only, mayWrite: write }); }
  async at(p, ctx) {
    const file = path.resolve(this.root || '/', p.replace(/^~(?=$|[\\/])/, process.env.HOME || '~'));
    const own = await Promise.all(this.folders.map(f => fs.realpath(f).catch(() => f)));
    const r = await real(file, ctx.deny, own);
    if (this.only && !own.some(f => inside(f, r))) throw fail('outside', this.label + ' does not show files outside its workspace.');
    return r;
  }
  async stat(p, ctx) { const st = await fs.stat(await this.at(p, ctx)).catch(e => { throw osError(e); }); return { size: st.size, modified: Math.round(st.mtimeMs), dir: st.isDirectory() }; }
  async read(p, ctx) {
    const { h, st } = await openHere(await this.at(p, ctx)).catch(e => { throw osError(e); });
    return { size: st.size, modified: Math.round(st.mtimeMs), stream: h.createReadStream() };
  }
  async list(p, ctx) {
    const dir = await this.at(p || this.root, ctx), rows = await fs.readdir(dir, { withFileTypes: true }).catch(e => { throw osError(e); });
    const entries = await Promise.all(rows.slice(0, 2000).map(async e => { const f = path.join(dir, e.name), st = await fs.stat(f).catch(() => null); return st && { name: e.name, path: f, dir: st.isDirectory(), size: st.size, modified: Math.round(st.mtimeMs) }; }));
    return { path: dir, entries: entries.filter(Boolean) };
  }
  async write(p, bytes, ctx) { if (!this.mayWrite) throw fail('read_only', CHAT_ONLY); await replaceHere(await this.at(p, ctx), bytes); }
}

// ── the service ──
export class PcFiles {
  constructor({ dir = process.env.VO_PROVIDER_DATA ? path.join(process.env.VO_PROVIDER_DATA, 'pc-files') : null, openMax = OPEN_MAX, keepMax = KEEP_MAX, now = Date.now } = {}) {
    Object.assign(this, { dir, openMax, keepMax, now, kept: new Map(), busy: new Map(), seq: 0 });
    // (what an earlier run kept is of no use: nobody knows any more what it is a copy of)
    this.ready = dir ? fs.rm(dir, { recursive: true, force: true }).then(() => fs.mkdir(dir, { recursive: true, mode: 0o700 })) : Promise.reject(fail('no_storage', 'This file cannot be opened right now.'));
    this.ready.catch(() => {});
  }
  /**
   * One call: { op, path, cwd, … } about a source's files. ctx: what the source needs to know (whose agent, which chat), here:
   * the places the office sees that path at, deny: folders the office never reads from.
   */
  async call(id, source, op, p = {}, ctx = {}) {
    if (!source) throw fail('unsupported', 'This provider does not share files with the office.');
    const file = this.path(source, p);
    const context = { ...ctx, here: (Array.isArray(p.here) ? p.here : []).filter(x => typeof x === 'string' && path.isAbsolute(x)).slice(0, 6), deny: (Array.isArray(p.deny) ? p.deny : []).filter(x => typeof x === 'string' && path.isAbsolute(x)) };
    if (op === 'list') return this.list(source, file, context);
    if (!file || !String(p.path ?? '').trim()) throw fail('bad_request', 'This file is no longer there.');
    if (isProtected(file)) throw denied();
    const key = id + '\n' + file;
    if (op === 'stat') return this.line(key, () => this.stat(source, file, context, key));
    if (op === 'open') return this.line(key, () => this.open(source, file, context, key, { fresh: p.fresh === true }));
    if (op === 'save') return this.line(key, () => this.save(source, file, context, key, p));
    throw fail('unsupported', 'There is no file call ' + op);
  }
  path(source, p) {
    const v = String(p.path ?? '').trim();
    if (v.length > 4096 || /[\0\n\r]/.test(v)) throw fail('bad_request', 'This file is no longer there.');
    const cwd = String(p.cwd ?? '');
    const at = joinPath(isAbs(cwd) ? cwd : joinPath(source.root || '', cwd), v);
    return source.canonical ? source.canonical(at) : at;
  }
  /** One call after another for the same file: two pages looking at it fetch it once. */
  async line(key, fn) {
    const before = this.busy.get(key) || Promise.resolve(), mine = before.catch(() => {}).then(fn);
    this.busy.set(key, mine);
    try { return await mine; } finally { if (this.busy.get(key) === mine) this.busy.delete(key); }
  }

  /** What the provider says of a file, without fetching it where it can tell: { size, modified, mark }. */
  async look(source, file, ctx) {
    if (!source.stat) return null;
    const s = await source.stat(file, ctx);
    if (!s) return null;
    if (s.dir) throw fail('is_folder', 'That is a folder.');
    return { size: num(s.size), modified: num(s.modified), mark: s.mark || (num(s.size) !== null && num(s.modified) !== null ? s.size + ':' + s.modified : null), path: s.path };
  }
  async stat(source, file, ctx, key) {
    const seen = await this.look(source, file, ctx).catch(async e => { if (e.code === 'no_stat') return null; throw e; });
    // (no way to ask about a file: it is opened, which also says whether it is there)
    if (!seen) { const o = await this.open(source, file, ctx, key, {}); return { path: o.path, name: o.name, size: o.size, modified: o.modified }; }
    if (seen.path && isProtected(seen.path)) throw denied();
    return { path: seen.path || file, name: baseName(file), size: seen.size, modified: seen.modified };
  }

  /** fresh: ask the provider again whether it changed; whole: fetch it again whatever it says (before and after a save). */
  async open(source, file, ctx, key, { fresh = false, whole = false } = {}) {
    await this.ready;
    const was = this.kept.get(key);
    if (was && !fresh && !whole && this.now() - was.checked < (source.pace || FRESH_MS) && await there(was.file)) return this.view(source, was);
    let seen = null, got;
    try {
      seen = await this.look(source, file, ctx).catch(e => { if (e.code === 'no_stat') return null; throw e; });
      if (was && seen?.mark && seen.mark === was.mark && !whole && !(fresh && source.coarse) && await there(was.file)) { was.checked = this.now(); return this.view(source, was); }
      if (seen?.path && isProtected(seen.path)) throw denied();
      if (seen?.size > this.openMax) throw this.tooLarge(seen.size);
      got = await this.fetch(source, file, ctx, seen);
    } catch (e) {
      // (deleted since: the copy the office still has, and that the file is gone)
      if (e.code === 'not_found' && was && await there(was.file)) { was.checked = this.now(); return { ...this.view(source, was), gone: true, writable: false }; }
      throw e;
    }
    const entry = { ...got, path: got.path || file, checked: this.now(), used: ++this.seq };
    if (was && was.file !== entry.file) await fs.rm(was.file, { force: true }).catch(() => {});
    this.kept.delete(key); this.kept.set(key, entry);
    await this.trim(key);
    return this.view(source, entry);
  }
  view(source, k) {
    k.used = ++this.seq;
    const no = source.locked || source.noWrite?.(k.path) || (source.write ? '' : source.label + ' does not take files back.'), can = !no || (!!k.here && !source.locked);
    return { path: k.path, name: baseName(k.path), size: k.size, modified: k.modified, mime: k.mime || null, version: k.version, file: k.file, via: k.via, writable: can, ...(can ? {} : { why: no }) };
  }
  tooLarge(size) { return fail('too_large', 'This file is too large to open here.', { size }); }

  /** Fetches a file into the office's copy: from the provider, else from where the office demonstrably sees the same file. */
  async fetch(source, file, ctx, seen) {
    try {
      const got = await source.read(file, ctx, this.openMax);
      const kept = await this.keep(got.stream || Readable.from([got.data]));
      if (num(got.size) !== null && got.size !== kept.size && !got.loose) { await fs.rm(kept.file, { force: true }); throw fail('changed', 'This file changed while it was read. Try again.'); }
      const size = kept.size, modified = num(got.modified) ?? seen?.modified ?? null;
      return { ...kept, path: got.path || seen?.path || file, modified, mark: seen?.mark || (modified !== null ? size + ':' + modified : null), mime: got.mime || null, via: 'provider', here: source.write && !source.noWrite?.(file) ? null : await this.same(source, file, ctx, seen, kept.version) };
    } catch (e) {
      // (what the provider refuses to show stays refused: only what it cannot hand over is looked up here)
      if (!['unsupported', 'too_large', 'outside'].includes(e.code) || e.size > this.openMax) throw e;
      const here = await this.same(source, file, ctx, seen, null);
      if (!here) throw e;
      const { h, st } = await openHere(here);
      if (st.size > this.openMax) { await h.close(); throw this.tooLarge(st.size); }
      return { ...await this.keep(h.createReadStream()), path: file, modified: Math.round(st.mtimeMs), mark: seen?.mark || st.size + ':' + Math.round(st.mtimeMs), via: 'office', here };
    }
  }
  /**
   * Where the office sees this very file, or null. Shown by the provider itself, never assumed: the bytes it handed over are the
   * same, or the size and time it gives are, or (source.same) it proves it another way.
   */
  async same(source, file, ctx, seen, version) {
    for (const place of ctx.here) {
      try {
        const at = await real(place, ctx.deny), { h, st } = await openHere(at);
        try {
          if (version) { if (st.size <= this.openMax && await digest(h) === version) return at; continue; }
          if (seen && seen.size === st.size && seen.modified !== null && Math.abs(seen.modified - st.mtimeMs) < 1000) return at;
          if (await source.same?.(file, at, ctx)) return at;
        } finally { await h.close().catch(() => {}); }
      } catch { /* not there, or not for the office */ }
    }
    return null;
  }
  async keep(stream) {
    const file = path.join(this.dir, randomBytes(16).toString('hex')), hash = createHash('sha256');
    let size = 0, head = '';
    const max = this.openMax, meter = new Transform({ transform: (chunk, _e, next) => {
      size += chunk.length; hash.update(chunk);
      if (head.length < 4096) { head += chunk.toString('latin1', 0, 4096); if (PRIVATE_KEY.test(head)) return next(denied()); }
      next(size > max ? this.tooLarge(size) : null, chunk);
    } });
    try { await pipeline(stream, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 })); }
    catch (e) { await fs.rm(file, { force: true }).catch(() => {}); throw osError(e); }
    return { file, size, version: hash.digest('hex') };
  }
  async trim(but) {
    let total = [...this.kept.values()].reduce((n, k) => n + k.size, 0);
    for (const [key, k] of [...this.kept].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= this.keepMax && this.kept.size <= KEEP_FILES) return;
      if (key === but) continue;
      this.kept.delete(key); total -= k.size;
      await fs.rm(k.file, { force: true }).catch(() => {});
    }
  }

  async save(source, file, ctx, key, { content, version }) {
    if (typeof content !== 'string' || !version) throw fail('bad_request', 'Open the file again before saving it.');
    if (Buffer.byteLength(content) > EDIT_MAX) throw fail('too_large', 'Only texts of up to 2 MB are edited here.');
    if (content.includes('\0') || Buffer.from(content).toString('utf8') !== content) throw fail('bad_request', 'That is not plain text.');
    if (PRIVATE_KEY.test(content.slice(0, 4096))) throw denied();
    const now = await this.open(source, file, ctx, key, { whole: true });
    if (now.gone) throw fail('not_found', 'This file is no longer there. Your text was not saved.');
    if (!now.writable) throw fail('read_only', now.why || 'This file cannot be changed from here.');
    if (now.version !== version) throw fail('conflict', 'This file was changed since you opened it. Your text was not saved.');
    const before = await fs.readFile(now.file), was = textOf(before);
    if (was === null) throw fail('unsupported', 'That is not plain text.');
    const bytes = Buffer.from(likeBefore(was, content));
    if (bytes.equals(before)) return { ...now, saved: true, unchanged: true };
    const kept = this.kept.get(key), native = source.write && !source.noWrite?.(file);
    let done = false;
    if (native) {
      try { await source.write(file, bytes, { ...ctx, was: before, version }); done = true; }
      catch (e) { if (!['unsupported', 'outside'].includes(e.code)) throw e; }
    }
    // (the provider does not take it back: the office saves the file it sees itself, once more shown to be the same one)
    const here = !done && (kept?.here || await this.same(source, file, ctx, null, version));
    if (here) { await replaceHere(here, bytes).catch(e => { throw osError(e); }); done = true; }
    if (!done) throw fail('read_only', now.why || source.label + ' does not take files back.');
    const after = await this.open(source, file, ctx, key, { whole: true }).catch(() => null);
    if (after && !after.gone && after.version === sha(bytes)) return { ...after, saved: true };
    if (here && after && after.version === version) {
      // (the agent does not see the change: that was another file. It is put back as it was.)
      await replaceHere(here, before).catch(() => {});
      throw fail('read_only', source.label + ' does not take files back.');
    }
    throw fail('unconfirmed', 'The file was sent, but could not be read back. Open it again and check it.');
  }

  async list(source, dir, ctx) {
    if (!source.list) throw fail('unsupported', source.label + ' does not list its files.');
    if (dir && isProtected(dir + '/x')) throw denied();
    const r = await source.list(dir, ctx);
    return { path: r.path || dir, root: source.root || null, parent: r.parent === undefined ? dirName(r.path || dir) || null : r.parent, more: r.entries.length > 1000,
      entries: r.entries.filter(e => e && e.name && !isProtected(e.path + (e.dir ? '/x' : ''))).slice(0, 1000).map(e => ({ name: String(e.name), path: String(e.path), dir: !!e.dir, size: num(e.size), modified: num(e.modified) })) };
  }
}
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const there = f => fs.access(f).then(() => true, () => false);
async function digest(h) { const x = createHash('sha256'); for await (const c of h.createReadStream({ autoClose: false, start: 0 })) x.update(c); return x.digest('hex'); }
/** The new text with the file's own line ends and byte order mark (a page's text box knows neither). */
export function likeBefore(was, text) {
  const crlf = /\r\n/.test(was) && !/(^|[^\r])\n/.test(was);
  let out = text.replace(/^\uFEFF/, '');
  if (crlf) out = out.replace(/\r?\n/g, '\r\n');
  return (was.startsWith('\uFEFF') ? '\uFEFF' : '') + out;
}
/** Why nothing is saved on a connection its person keeps to chatting; '' on any other. */
export const CHAT_ONLY = 'This connection has Chat only access: its files are not changed from here.';
export const chatOnly = config => ((config || {}).access === 'chat' ? CHAT_ONLY : '');
/** What an HTTP answer says of a file: its size, time, kind and mark. */
export const httpFile = h => { const get = k => (typeof h.get === 'function' ? h.get(k) : h[k]) || '', size = Number(get('content-length') || NaN), time = Date.parse(get('last-modified'));
  return { size: Number.isSafeInteger(size) ? size : null, modified: Number.isFinite(time) ? time : null, mime: get('content-type').split(';')[0].trim().toLowerCase() || null, ...(get('etag') ? { mark: get('etag') + ':' + size } : {}) }; };
export { createReadStream };
let shared = null;
/** The one service of the provider helper: every adapter's files go through it. */
export const pcFiles = () => (shared ||= new PcFiles());
