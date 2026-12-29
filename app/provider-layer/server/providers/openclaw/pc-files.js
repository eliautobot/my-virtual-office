// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files an OpenClaw agent works on, through the gateway's own file calls for a chat (sessions.files.*: what OpenClaw's own app
// opens a file with, in the agent's workspace and outside it): a small text comes with its details, anything else as a download
// with its own ticket. A text of its workspace is saved with the hash it was read at, so a change made meanwhile is never lost.
// (Gateways up to 2026.11 also name the workspace they read from, and want it back with a save; later ones go by the hash alone.)
import { CHAT_ONLY, chatOnly, fail, httpFile } from '../pc-files.js';
import { isAbs, joinPath } from '../step-files.js';

const LIMIT = 'OpenClaw takes back only text files of up to 256 KB in the agent\'s workspace.';
const KEEP_MS = 60000, GRANT_MS = 4 * 60000;
const problem = e => {
  const type = e?.details?.type || '', said = String(e?.message || '');
  if (e?.details?.reason === 'outside_session_boundary' || type === 'outside_session_boundary') return fail('outside', 'OpenClaw does not show files outside its workspace.');
  if (type === 'session_file_too_large' || /too large/.test(said)) return fail('too_large', 'OpenClaw does not send files this large.');
  // (a file of its scratch folder that is gone, or was never there, is "expired" to OpenClaw)
  if (/not_found|expired/.test(type) || /not found|file expired/i.test(said)) return fail('not_found', 'This file is no longer there.');
  if (/conflict|stale|changed/.test(type) || /changed since/.test(said)) return fail('conflict', 'This file was changed since you opened it. Your text was not saved.');
  if (/disabled|forbidden|unauthori|permission/i.test(type + ' ' + said)) return fail('forbidden', 'OpenClaw does not let the office open this file.');
  return e?.code ? e : fail('unavailable', said || 'OpenClaw did not answer.');
};
const remember = (map, key, value, max = 300) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); return value; };

export class GatewaySource {
  label = 'OpenClaw';
  constructor(link, { agentId, sessionKey = '', base, bearer, config }) {
    const own = link.pcFiles ||= { seen: new Map(), chats: new Map(), roots: new Map() };
    Object.assign(this, { link, agentId, sessionKey, base, bearer, own, locked: chatOnly(config) });
  }
  /** Its workspace there, as the gateway names it. */
  async open() {
    const was = this.own.roots.get(this.agentId);
    if (was && Date.now() - was.at < KEEP_MS) { this.root = was.root; return this; }
    const r = await this.link.request('agents.files.list', { agentId: this.agentId }, { timeoutMs: 15000 }).catch(() => null);
    this.root = typeof r?.workspace === 'string' ? r.workspace : was?.root || '';
    if (this.root) this.own.roots.set(this.agentId, { root: this.root, at: Date.now() });
    return this;
  }
  /** The chat a file is looked up for: the one it was touched in, else (that one is gone, or none is known) another of the agent's. */
  async chat() {
    const key = this.agentId + '\n' + this.sessionKey, was = this.own.chats.get(key);
    if (was && Date.now() - was.at < KEEP_MS) return was.chat;
    const known = async k => k && !!(await this.link.request('sessions.describe', { key: k, agentId: this.agentId }, { timeoutMs: 10000 }).catch(() => null))?.session;
    let chat = null;
    for (const k of [this.sessionKey, 'agent:' + this.agentId + ':main']) if (await known(k)) { chat = k; break; }
    if (!chat) chat = (await this.link.request('sessions.list', { agentId: this.agentId, limit: 1 }, { timeoutMs: 15000 }).catch(() => null))?.sessions?.[0]?.key || null;
    if (!chat) throw fail('unsupported', 'OpenClaw opens a file for one of the agent\'s chats, and this agent has none yet.');
    return remember(this.own.chats, key, { chat, at: Date.now() }).chat;
  }
  async get(file) {
    const r = await this.link.request('sessions.files.get', { sessionKey: await this.chat(), agentId: this.agentId, path: file }, { timeoutMs: 30000 }).catch(e => { throw problem(e); });
    const f = r?.file;
    if (!f || f.missing) throw fail('not_found', 'This file is no longer there.');
    remember(this.own.seen, this.agentId + '\n' + file, { hash: f.hash || null, source: r.source || null, path: f.workspacePath || f.path || file, text: f.previewKind === 'text' });
    return f;
  }
  grant(file) { const g = this.own.seen.get('grant\n' + this.agentId + '\n' + file); return g && Date.now() - g.at < GRANT_MS ? g : null; }
  async ask(url, method) {
    const res = await fetch(this.base + url, { method, redirect: 'error', headers: this.bearer ? { authorization: 'Bearer ' + this.bearer } : {}, signal: AbortSignal.timeout(method === 'HEAD' ? 15000 : 300000) }).catch(() => { throw fail('unreachable', 'OpenClaw did not send the file.'); });
    if (!res.ok) { res.body?.cancel().catch(() => {}); throw fail(res.status === 404 || res.status === 410 ? 'expired' : res.status === 401 || res.status === 403 ? 'forbidden' : 'unavailable', 'OpenClaw did not send the file.'); }
    return res;
  }
  /** A download of the file: its ticket holds as long as the file stays as it was, so asking it again tells whether it changed. */
  async download(file) {
    if (!this.link.offers('sessions.files.download')) throw fail('unsupported', 'OpenClaw only sends texts and pictures.');
    const r = await this.link.request('sessions.files.download', { sessionKey: await this.chat(), agentId: this.agentId, path: file }, { timeoutMs: 30000 }).catch(e => { throw problem(e); });
    if (typeof r?.url !== 'string' || !r.url.startsWith('/')) throw fail('unsupported', 'OpenClaw did not send the file.');
    return remember(this.own.seen, 'grant\n' + this.agentId + '\n' + file, { url: r.url, mime: r.mimeType || null, at: Date.now() });
  }
  async stat(file) {
    this.last = null;
    try {
      const f = await this.get(file);
      this.last = f;
      return { size: f.size, modified: f.updatedAtMs };
    } catch (e) {
      if (e.code !== 'too_large') throw e;
      let g = this.grant(file), res = g && await this.ask(g.url, 'HEAD').catch(() => null);
      if (!res) { g = await this.download(file); res = await this.ask(g.url, 'HEAD'); }
      const h = httpFile(res.headers);
      return { size: h.size, modified: h.modified, mark: g.url };
    }
  }
  async read(file) {
    const f = this.last;
    if (f && f.content !== undefined && ['utf8', 'base64'].includes(f.contentEncoding)) {
      const data = Buffer.from(f.content, f.contentEncoding);
      if (data.length === f.size) return { data, size: f.size, modified: f.updatedAtMs, mime: f.mimeType || null };
    }
    const g = this.grant(file) || await this.download(file);
    let res = await this.ask(g.url, 'GET').catch(e => { if (e.code !== 'expired') throw e; return null; });
    if (!res) res = await this.ask((await this.download(file)).url, 'GET');
    return { stream: res.body, size: httpFile(res.headers).size, modified: f?.updatedAtMs ?? null, mime: g.mime };
  }
  noWrite(file) {
    if (!this.link.offers('sessions.files.set') || !this.link.grants('operator.admin')) return CHAT_ONLY;
    const s = this.own.seen.get(this.agentId + '\n' + file);
    return s && s.hash && s.text ? '' : LIMIT;
  }
  async write(file, bytes) {
    const s = this.own.seen.get(this.agentId + '\n' + file);
    if (!s?.hash || bytes.length > 256 * 1024) throw fail('unsupported', LIMIT);
    await this.link.request('sessions.files.set', { sessionKey: await this.chat(), agentId: this.agentId, path: s.path, content: bytes.toString('utf8'), expectedHash: s.hash, ...(s.source ? { expectedSource: s.source } : {}) }, { againMs: 0, timeoutMs: 30000 })
      .catch(e => { const p = problem(e); throw p.code === 'too_large' ? fail('unsupported', LIMIT) : p; });
  }
  async list(dir) {
    const rel = this.root && dir ? relative(this.root, dir) : isAbs(dir || '') ? null : dir || '';
    if (rel === null) throw fail('outside', 'OpenClaw does not show files outside its workspace.');
    const r = await this.link.request('agents.workspace.list', { agentId: this.agentId, path: rel, offset: 0, limit: 500 }, { timeoutMs: 20000 }).catch(e => { throw problem(e); });
    const at = p => joinPath(this.root, p || '') || this.root;
    return { path: at(r.path), parent: r.path ? at(r.parentPath) : null, entries: (r.entries || []).map(e => ({ name: e.name, path: at(e.path), dir: e.kind === 'directory', size: e.size ?? null, modified: Number(e.updatedAtMs) || null })) };
  }
  /** The files OpenClaw itself says a chat has touched, for a run whose steps came without their arguments (another channel's). */
  async touched() {
    const r = await this.link.request('sessions.files.list', { sessionKey: await this.chat(), agentId: this.agentId }, { timeoutMs: 20000 }).catch(e => { throw problem(e); });
    return (Array.isArray(r?.files) ? r.files : []).filter(f => f && !f.missing && typeof f.path === 'string').map(f => ({ path: joinPath(this.root, f.path), op: f.kind === 'modified' ? 'write' : 'read', modified: Number(f.updatedAtMs) || null }));
  }
}
function relative(root, p) {
  if (!isAbs(p)) return p;
  const n = x => x.replace(/\\/g, '/').replace(/\/+$/, ''), [a, b] = [n(root), n(p)], win = /^[A-Za-z]:/.test(a);
  if (win ? a.toLowerCase() === b.toLowerCase() : a === b) return '';
  return (win ? b.toLowerCase().startsWith(a.toLowerCase() + '/') : b.startsWith(a + '/')) ? b.slice(a.length + 1) : null;
}
