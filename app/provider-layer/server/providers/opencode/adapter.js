// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// OpenCode as a native agent provider: one connection is one project folder of one OpenCode 2 server (opencode serve).
import { BUILTIN_MANIFESTS } from '../manifest.js';
import { fail } from '../remote.js';
import { KIND, OpenCodeLink } from './link.js';
import { LinkChat } from './chat.js';
import { list, str } from './translate.js';
import { pcFiles } from '../pc-files.js';
import { OpenCodeSource } from './pc-files.js';

const manifest = BUILTIN_MANIFESTS.find(m => m.id === KIND);
const defaults = Object.fromEntries(manifest.fields.filter(f => f.default !== undefined).map(f => [f.key, f.default]));
const links = new Map();
let host = { emit() {} };

function linkFor(p) {
  if (!p.connectionId) throw fail('bad_request', 'Which connection?');
  const id = String(p.connectionId), settings = { connectionId: id, config: { ...defaults, ...p.config }, secrets: p.secrets || {}, allowPrivate: p.allowPrivate === true }, old = links.get(id);
  if (old && old.key === OpenCodeLink.keyOf(settings)) { Object.assign(old.config, settings.config); if (p.label && !p.sessionKey) old.label = p.label; return old; }
  if (old) { links.delete(id); old.stop('The OpenCode connection changed.'); }
  const link = new OpenCodeLink({ ...settings, emit: e => host.emit(e) });
  link.label = p.label || manifest.label;
  link.chat = new LinkChat(link, { emit: e => host.emit(e) });
  links.set(id, link);
  link.start();
  return link;
}
const close = id => { const link = links.get(String(id)); links.delete(String(id)); link?.stop('The OpenCode connection was closed.'); return { ok: true }; };
const title = name => name.split(/[-_/ ]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

const adapter = {
  manifest,
  attach(h) { host = h; },
  async shutdown() { for (const id of [...links.keys()]) close(id); },
  async connect(p) { const link = linkFor(p); await link.opening; return link.status; },
  async disconnect(p) { return close(p.connectionId); },
  async forget(p) { return close(p.connectionId); },
  async status(p) { return links.get(String(p.connectionId))?.status || { state: 'offline' }; },
  async test(p) {
    try { const link = await linkFor(p).ready(); await link.request('GET', '/api/session/active'); return { ok: true, ...link.status }; }
    catch (e) { return { ok: false, state: 'error', error: e.message, code: e.code, fix: e.fix }; }
  },
  async refresh(p) { return adapter.test(p); },
  async agents(p) {
    const link = await linkFor(p).ready(), rows = await link.chat.roster();
    const own = str(link.config.agentName).trim() || (/^opencode$/i.test(link.label) ? 'OpenCode' : 'OpenCode · ' + link.label);
    return { defaultId: link.chat.first, agents: rows.map(a => ({ id: a.id, name: a.id === link.chat.first ? own.slice(0, 60) : title(str(a.name) || a.id).slice(0, 60), role: str(a.description).slice(0, 120) || 'OpenCode agent', emoji: '⚡' })) };
  },
  async discover(p) { const { agents } = await adapter.agents(p); return { ok: true, agents: agents.map(a => ({ nativeId: a.id, name: a.name })) }; },
  /** The files its agent works on, for the office's Agent PC (../pc-files.js, ./pc-files.js): { op, params, sessionKey }. */
  async pcFiles(p) {
    const link = await linkFor(p).ready();
    return pcFiles().call(p.connectionId, new OpenCodeSource(link, { config: link.config }), String(p.op || ''), p.params || {});
  },
  /** Its page in Agent Providers: what this connection reaches. Nothing there is changed from the office. */
  async menu(p) {
    const link = await linkFor(p).ready();
    if (p.method === 'server.info') return { version: link.version, folder: link.directory, address: link.base.origin, password: !!link.auth.Authorization, access: link.full ? 'full' : 'chat' };
    if (p.method === 'agents.list') return { agents: list((await link.request('GET', '/api/agent', { here: true }))?.data).filter(a => a?.hidden !== true).map(a => ({ id: str(a.id), name: str(a.name) || str(a.id), description: str(a.description).slice(0, 300), mode: str(a.mode), inOffice: a.mode !== 'subagent' })) };
    if (p.method === 'models.list') return link.chat.models();
    if (p.method === 'mcp.status') return { servers: list((await link.request('GET', '/api/mcp', { here: true }))?.data).slice(0, 100).map(s => ({ name: str(s?.name), state: str(s?.status?.status), error: str(s?.status?.error).slice(0, 300) })) };
    throw fail('unsupported', 'Unknown OpenCode operation.');
  },
};
for (const op of ['run', 'stop', 'approve', 'answer', 'history', 'models', 'sessions', 'patchSession', 'deleteSession', 'archive', 'branch', 'commands', 'watch', 'unwatch', 'media'])
  adapter[op] = async p => (await linkFor(p).ready()).chat[op](p);
export default adapter;
