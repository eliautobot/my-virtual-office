// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The Codex adapter (docs/CODEX_PROVIDER.md): runs in the provider helper process (../host-main.mjs) and keeps one live
// connection per Codex connection (./link.js) — to a Codex app server: this computer's or another's background service,
// or one listening on an address — as Codex's own apps connect to it. Its agents are the general Codex agent (its chats
// outside any project) and each Codex project (its folder, its chats). The calls are the same as every live provider's
// (../hermes/adapter.js): the universal chat window and Agent Providers know nothing of which provider answers them.
import dns from 'node:dns/promises';
import net from 'node:net';
import { BUILTIN_MANIFESTS } from '../manifest.js';
import { privateAddress } from '../models.js';
import { CodexLink, KIND } from './link.js';
import { CodexChat, LAZY } from './chat.js';
import { CodexActivity } from './activity.js';
import { menuCall, listAgents, MAIN_AGENT, projectAgentId, projectIdOf } from './menu.js';
import { filesCall } from './files.js';
import { dirName, pcFiles } from '../pc-files.js';
import { CodexSource } from './pc-files.js';
import { modelsOf } from './translate.js';

const manifest = BUILTIN_MANIFESTS.find(m => m.id === KIND);
const DEFAULTS = Object.fromEntries(manifest.fields.filter(f => f.type !== 'secret' && f.default !== undefined).map(f => [f.key, f.default]));
const MODELS_MS = 60000;
const links = new Map();   // connectionId → CodexLink (with .chat, .activity, .projects)
let host = { emit: () => {}, persist: () => {} };
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** The live connection for a call's connection, (re)built for its settings. A person's own connection reaches only a
 *  public address (an administrator's may reach this machine and the local network; this computer's Codex and SSH are an
 *  administrator's alone — the server allows nobody else to add them). */
async function linkFor({ connectionId, config = {}, secrets = {}, allowPrivate = false }) {
  if (!connectionId) throw fail('bad_request', 'Which connection?');
  const id = String(connectionId), cfg = { ...DEFAULTS, ...config };
  let l = links.get(id);
  if (!l) {
    l = new CodexLink({ connectionId: id, emit: e => host.emit(e), persist: (field, value) => host.persist(id, field, value),
      onNotify: (m, p) => { l.chat.onNotify(m, p); l.activity.onNotify(m); if (m === 'account/updated' || m === 'account/login/completed') l.account = null; },
      onRequest: rq => { l.chat.onRequest(rq); },
      onReady: () => { l.projects = null; l.chat.onReady(); l.activity.onReady(); },
      onDown: () => { l.chat.onDown(); l.activity.onDown(); } });
    l.projects = null;
    l.chat = new CodexChat(l, { emit: e => host.emit(e), kind: KIND, agentOf: key => whereOf(l, key) });
    l.activity = new CodexActivity(l, { emit: e => host.emit(e), kind: KIND, agentOfThread: t => (t && t.projectId ? projectAgentId(t.projectId) : MAIN_AGENT) });
    links.set(id, l);
  }
  if (cfg.mode === 'websocket') {
    const where = JSON.stringify([cfg.url, allowPrivate === true]);
    if (l.checked !== where) {
      if (!(await publicOrAllowed(cfg.url, allowPrivate === true))) {
        await l.stop();
        throw fail('address_not_public', 'Your own provider connection must use a public address', { fix: 'A Codex on this machine or the local network is added by an administrator for the whole installation.' });
      }
      l.checked = where;
    }
  }
  l.configure(cfg, secrets);
  return l;
}
async function publicOrAllowed(url, allowPrivate) {
  if (allowPrivate) return true;
  let u; try { u = new URL(url); } catch { return false; }
  const h = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return !privateAddress(h);
  try { const list = await dns.lookup(h, { all: true }); return list.length > 0 && list.every(x => !privateAddress(x.address)); } catch { return false; }
}
/** Codex's projects on this connection (read once per connection, again when one is not known yet). */
async function projectsOf(l, fresh = false) {
  if (!fresh && l.projects && Date.now() - l.projects.at < 30000) return l.projects.list;
  const list = await listAgents(l);
  l.projects = { at: Date.now(), list };
  return list;
}
/** Where an agent's chats are: its project (and the project's first folder), or none for the general Codex agent (its
 *  folder: the connection's own, else Codex's default). */
async function whereOf(l, agentKey) {
  const pid = projectIdOf(agentKey);
  if (!pid) return { projectId: null, cwd: str(l.config.folder).trim() || null };
  let p = (await projectsOf(l)).find(x => x.id === pid);
  if (!p) p = (await projectsOf(l, true)).find(x => x.id === pid);
  if (!p) throw fail('not_found', 'Codex no longer has this agent\'s project');
  const root = Array.isArray(p.roots) && p.roots[0];
  return { projectId: pid, cwd: str(root && (root.path || root)) || null };
}
function chatOnly(p, what) {
  if ((p.config || {}).access === 'chat') throw fail('forbidden', `This connection has Chat only access: ${what} not changed from here`, { fix: 'Edit the connection and choose Full access.' });
}

const adapter = {
  manifest,
  attach(h) { host = h; },
  async shutdown() { await Promise.all([...links.values()].map(l => { l.chat.close('My Virtual Office\'s provider helper stopped'); return l.stop(); })); links.clear(); },

  async connect(p) { const l = await linkFor(p); return l.snapshot(); },
  async disconnect({ connectionId }) {
    const l = links.get(String(connectionId));
    if (l) { links.delete(String(connectionId)); l.chat.close('The connection to Codex was closed here (reconnected, switched off or changed)'); await l.stop(); }
    return { ok: true };
  },
  /** The connection is being removed: Codex keeps no record of this client; the link closes (and its SSH files go). */
  async forget({ connectionId }) {
    const l = links.get(String(connectionId));
    if (l) { links.delete(String(connectionId)); l.chat.close('The Codex connection was removed'); await l.stop(); }
    return { unpaired: false };
  },
  async status({ connectionId }) { const l = links.get(String(connectionId)); return l ? l.snapshot() : { state: 'offline' }; },
  async test(p) {
    const l = await linkFor(p);
    const s = await l.settle(p.config && p.config.mode === 'ssh' ? 90000 : 30000);
    if (s.state !== 'connected') return { ok: false, error: s.detail || 'Not connected', fix: s.fix, state: s.state, code: s.code };
    // (connected — and signed in? Codex answers without an account, its turns would not)
    const acct = await l.request('account/read', {}).catch(() => null);
    const signedIn = !!(acct && (acct.account || acct.requiresOpenaiAuth === false));
    return { ok: true, detail: signedIn ? s.detail : `${s.detail} Codex is not signed in yet: sign in from its Account tab.`, state: s.state, version: s.version, signedIn };
  },
  async refresh(p) { return adapter.test(p); },

  /** Codex's agents: the general one, then each of its projects (named as Codex names them). */
  async agents(p) {
    const l = await linkFor(p);
    await l.whenConnected();
    const projects = await projectsOf(l, true);
    // (its name: the connection's own setting, else after the connection — "Codex · Windows PC" — so several Codex
    // connections' general agents are told apart; a connection simply called Codex keeps the plain name)
    const label = str(p.label).trim();
    const main = { id: MAIN_AGENT, name: (str((p.config || {}).agentName).trim() || (label && !/^codex$/i.test(label) ? `Codex · ${label}` : 'Codex')).slice(0, 32), emoji: '', role: 'Codex agent' };
    return { defaultId: MAIN_AGENT, agents: [main, ...projects.filter(x => x && x.id).slice(0, 200).map(x => ({ id: projectAgentId(x.id), name: str(x.name).slice(0, 60) || 'Codex project', emoji: '',
      role: `Codex · ${str((x.roots && x.roots[0] && (x.roots[0].path || x.roots[0])) || '').split(/[\\/]/).filter(Boolean).pop() || 'project'}`.slice(0, 60) }))] };
  },
  async discover(p) {
    try { const r = await adapter.agents(p); return { ok: true, agents: r.agents.map(a => ({ nativeId: a.id, name: a.name })) }; }
    catch (e) { return { ok: false, error: e.message, fix: e.fix }; }
  },

  // ---------------------------------------------------------------- the chat (./chat.js)
  async run(p) { return (await linkFor(p)).chat.run(p); },
  async stop(p) { return (await linkFor(p)).chat.stop(p); },
  async approve(p) { return (await linkFor(p)).chat.approve(p); },
  async answer(p) { return (await linkFor(p)).chat.answer(p); },
  async history(p) { return (await linkFor(p)).chat.history(p); },
  async sessions(p) { return (await linkFor(p)).chat.sessions(p); },
  async patchSession(p) {
    if (p.permissions === 'full') chatOnly(p, 'full access is');
    return (await linkFor(p)).chat.patchSession(p);
  },
  async deleteSession(p) { return (await linkFor(p)).chat.deleteSession(p); },
  async branch(p) { return (await linkFor(p)).chat.branch(p); },
  async archive(p) { return (await linkFor(p)).chat.archive(p); },
  async watch(p) { return (await linkFor(p)).chat.watch(p); },
  async unwatch(p) { return (await linkFor(p)).chat.unwatch(p); },
  async commands(p) { return (await linkFor(p)).chat.commands(p); },
  async permissions(p) { return (await linkFor(p)).chat.permissions(p); },
  async models(p) {
    const l = await linkFor(p);
    if (l.models && Date.now() - l.models.at < MODELS_MS) return l.models.value;
    const [list, cfg] = await Promise.all([l.request('model/list', {}), l.request('config/read', {}).catch(() => null)]);
    const value = modelsOf(list, cfg && cfg.config ? cfg.config.model : null);
    l.models = { at: Date.now(), value };
    return value;
  },
  /** Codex takes the person's files as files on its own machine (written there first): this installation's limit applies. */
  async limits() { return {}; },

  // ---------------------------------------------------------------- the sub-menu (./menu.js)
  async menu(p) {
    const method = String(p.method || '');
    if ((p.config || {}).access === 'chat' && manifest.menuWrite.includes(method)) throw fail('forbidden', 'This connection has Chat only access: Codex\'s settings are not changed from here', { fix: 'Edit the connection and choose Full access.' });
    const l = await linkFor(p);
    // (forgetting the SSH host key needs no connection: it is what lets a changed computer be reached again)
    if (method === 'ssh.forgetHostKey') return menuCall(l, method, p.params || {}, { forgetHostKey: () => { host.persist(String(p.connectionId), 'hostKey', null); l.secrets.hostKey = ''; l.key = null; l.configure(l.config, l.secrets); } });
    await l.whenConnected();
    const out = await menuCall(l, method, p.params || {});
    if (/^agents\./.test(method)) l.projects = null;
    if (method === 'config.set') l.models = null;
    return out;
  },

  /** Its agent's own computer in the owner's PC (./files.js): { op, … }; a change needs Full access. */
  async files(p) {
    const op = String(p.op || '');
    if (!manifest.computer.ops.includes(op)) throw fail('unsupported', `There is no file call ${op}`);
    if ((p.config || {}).access === 'chat' && manifest.computer.writes.includes(op)) throw fail('forbidden', 'This connection has Chat only access: files on Codex\'s computer are not changed from here');
    const l = await linkFor(p);
    const where = p.agentKey ? await whereOf(l, String(p.agentKey)).catch(() => ({})) : {};
    return filesCall(l, op, p.params || {}, { root: where.cwd || null });
  },
  /** The files its agent works on, for the office's Agent PC (../pc-files.js, ./pc-files.js): { op, params, sessionKey }. */
  async pcFiles(p) {
    const l = await linkFor(p);
    await l.whenConnected();
    const where = p.agentKey ? await whereOf(l, String(p.agentKey)).catch(() => ({})) : {}, home = String(l.info?.codexHome || '');
    return pcFiles().call(p.connectionId, new CodexSource(l, { root: where.cwd || dirName(home), config: p.config }), String(p.op || ''), p.params || {});
  },
};

export default adapter;
export { LAZY };
