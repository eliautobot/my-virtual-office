// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Antigravity as a native agent provider: one connection is one project folder of one Antigravity, on this computer or another.
import { BUILTIN_MANIFESTS } from '../manifest.js';
import { AntigravityLink, KIND, fail } from './link.js';
import { AGENT, LinkChat } from './chat.js';
import { Notes } from './notes.js';
import { str } from './translate.js';
import { pcFiles } from '../pc-files.js';
import { sourceOf } from './pc-files.js';

const manifest = BUILTIN_MANIFESTS.find(m => m.id === KIND);
const defaults = Object.fromEntries(manifest.fields.filter(f => f.default !== undefined).map(f => [f.key, f.default]));

export function createAntigravityAdapter({ root = process.env.VO_PROVIDER_DATA, env = process.env } = {}) {
  const links = new Map();
  let host = { emit() {}, persist() {} };
  function linkFor(p) {
    if (!p.connectionId) throw fail('bad_request', 'Which connection?');
    const id = String(p.connectionId), settings = { connectionId: id, config: { ...defaults, ...p.config }, secrets: p.secrets || {} }, old = links.get(id);
    if (old && old.key === AntigravityLink.keyOf(settings)) { Object.assign(old.config, settings.config); if (p.label && !p.sessionKey) old.label = p.label; return old; }
    if (old) { links.delete(id); void old.stop('The Antigravity connection changed.'); }
    const link = new AntigravityLink({ ...settings, env, emit: e => host.emit(e), persist: (field, value) => host.persist(id, field, value) });
    link.label = p.label || manifest.label;
    link.chat = new LinkChat(link, { emit: e => host.emit(e), notes: old?.chat.notes || new Notes(root, id) });
    links.set(id, link);
    link.start();
    return link;
  }
  const close = id => { const link = links.get(String(id)); links.delete(String(id)); void link?.stop('The Antigravity connection was closed.'); return { ok: true }; };
  const adapter = {
    manifest,
    attach(h) { host = h; },
    async shutdown() { await Promise.all([...links.keys()].map(id => { const l = links.get(id); links.delete(id); return l.stop('The office is closing.'); })); },
    async connect(p) { const link = linkFor(p); await link.opening; return link.status; },
    async disconnect(p) { return close(p.connectionId); },
    async forget(p) { const id = String(p.connectionId); (links.get(id)?.chat.notes || new Notes(root, id)).forget(); return close(id); },
    async status(p) { return links.get(String(p.connectionId))?.status || { state: 'offline' }; },
    async test(p) {
      try {
        let link = linkFor(p);
        // (a person asks again after they set something right there: it is looked at anew, unless it is at work)
        if (link.status.state === 'error' || link.status.state === 'offline') { close(p.connectionId); link = linkFor(p); }
        await link.use(() => link.rpc('session/list', { cwd: link.folder }));
        return { ok: true, ...link.status };
      } catch (e) { return { ok: false, state: 'error', error: e.message, code: e.code, fix: e.fix }; }
    },
    async refresh(p) { return adapter.test(p); },
    async agents(p) {
      const link = await linkFor(p).ready(), own = str(link.config.agentName).trim() || (/^antigravity$/i.test(link.label) ? 'Antigravity' : 'Antigravity · ' + link.label);
      return { defaultId: AGENT, agents: [{ id: AGENT, name: own.slice(0, 60), role: 'Antigravity agent', emoji: '🌌' }] };
    },
    async discover(p) { const { agents } = await adapter.agents(p); return { ok: true, agents: agents.map(a => ({ nativeId: a.id, name: a.name })) }; },
    /** The files its agent works on, for the office's Agent PC (../pc-files.js, ./pc-files.js): { op, params, sessionKey }. */
    async pcFiles(p) {
      const link = await linkFor(p).ready();
      return pcFiles().call(p.connectionId, sourceOf(link, link.config), String(p.op || ''), p.params || {});
    },
    /** Its page in Agent Providers. */
    async menu(p) {
      if (p.method === 'ssh.forgetHostKey') { host.persist(String(p.connectionId), 'hostKey', null); close(p.connectionId); return { ok: true }; }
      const link = await linkFor(p).ready();
      if (p.method === 'server.info') return { version: link.version, folder: link.folder, where: link.place, remote: link.remote, program: link.program, signIn: str(link.secrets.apiKey) ? 'key' : 'account', access: link.full ? 'full' : 'chat', inbox: link.full ? link.inbox : null };
      if (p.method === 'models.list') return link.chat.models();
      if (p.method === 'modes.list') return { modes: link.chat.modes() };
      throw fail('unsupported', 'Unknown Antigravity operation.');
    },
    limits() { return {}; },
  };
  for (const op of ['run', 'stop', 'approve', 'answer', 'history', 'models', 'sessions', 'patchSession', 'deleteSession', 'branch', 'commands', 'permissions', 'media'])
    adapter[op] = async p => (await linkFor(p).ready()).chat[op](p);
  return adapter;
}
export default createAntigravityAdapter();
