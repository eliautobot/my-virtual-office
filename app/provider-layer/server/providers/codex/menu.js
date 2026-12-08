// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Codex's sub-menu in Agent Providers (docs/CODEX_PROVIDER.md): what Codex's own settings offer, through its app server —
// its account (sign in with ChatGPT by a device code, or an API key; sign out; its usage limits), its default model,
// thinking level, approvals and sandbox, its projects (the office's Codex agents), MCP servers and skills. A fixed list
// of calls, each mapped to Codex's own method; the server allows a changing one (the manifest's menuWrite) only to the
// connection's managers with Full access, records it, and lists the agents again after a change to them.
import crypto from 'node:crypto';
import { modelsOf } from './translate.js';

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
/** The settings the Settings tab may change, by Codex's own config key, with the values Codex takes. */
export const SETTINGS = Object.freeze({
  model: { label: 'Default model', type: 'model' },
  model_reasoning_effort: { label: 'Default thinking level', type: 'select', options: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  approval_policy: { label: 'When to ask before acting', type: 'select', options: ['untrusted', 'on-request', 'never'] },
  sandbox_mode: { label: 'What it may touch', type: 'select', options: ['read-only', 'workspace-write', 'danger-full-access'] },
  model_reasoning_summary: { label: 'Reasoning summaries', type: 'select', options: ['auto', 'concise', 'detailed', 'none'] },
  web_search: { label: 'Web search', type: 'select', options: ['disabled', 'cached', 'live'] },
});
export const MAIN_AGENT = 'main';
export const projectAgentId = id => `project-${id}`;
export const projectIdOf = agentId => (str(agentId).startsWith('project-') ? str(agentId).slice('project-'.length) : null);

/** The connection's agents: the general Codex agent (its chats outside any project) and each Codex project. */
export async function listAgents(link) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < 10; i++) {
    const r = await link.request('project/list', { limit: 100, ...(cursor ? { cursor } : {}) });
    for (const p of (r && Array.isArray(r.data) ? r.data : [])) out.push(p);
    cursor = r && r.nextCursor;
    if (!cursor) break;
  }
  return out;
}

/** One sub-menu call: { method, params } → its answer. */
export async function menuCall(link, method, params = {}, { forgetHostKey = null } = {}) {
  switch (method) {
    case 'overview': {
      const [account, limits] = await Promise.all([link.request('account/read', {}).catch(e => ({ error: e.message })), link.request('account/rateLimits/read', {}).catch(() => null)]);
      return { version: link.info?.version || null, codexHome: link.info?.codexHome || null, platform: link.info?.platformOs || null, mode: link.config.mode,
        host: link.config.mode === 'ssh' ? str(link.config.host) : link.config.mode === 'websocket' ? str(link.config.url) : null, account, limits };
    }
    case 'account.read': return await link.request('account/read', { refreshToken: false });
    case 'account.limits': return await link.request('account/rateLimits/read', {});
    case 'account.login': {
      const type = str(params.type);
      if (type === 'apiKey') {
        if (!str(params.apiKey).trim()) throw fail('bad_request', 'Enter the API key');
        return await link.request('account/login/start', { type: 'apiKey', apiKey: str(params.apiKey).trim() });
      }
      // (ChatGPT by a device code: works wherever Codex runs — its browser sign-in only returns to the machine Codex is on)
      if (type === 'chatgptDeviceCode') return await link.request('account/login/start', { type: 'chatgptDeviceCode' }, { timeoutMs: 60000 });
      throw fail('bad_request', 'Sign in with a ChatGPT device code or an API key');
    }
    case 'account.loginCancel': return await link.request('account/login/cancel', { loginId: str(params.loginId) });
    case 'account.logout': return await link.request('account/logout', {});
    case 'models.list': {
      const [list, cfg] = await Promise.all([link.request('model/list', {}), link.request('config/read', {}).catch(() => null)]);
      return modelsOf(list, cfg && cfg.config ? cfg.config.model : null);
    }
    case 'config.read': {
      const r = await link.request('config/read', {});
      const c = (r && r.config) || {};
      return { settings: Object.fromEntries(Object.keys(SETTINGS).map(k => [k, c[k] ?? null])), schema: SETTINGS };
    }
    case 'config.set': {
      const key = str(params.key), def = SETTINGS[key];
      if (!def) throw fail('bad_request', 'Codex has no such setting here');
      const value = params.value === null || params.value === '' ? null : str(params.value);
      if (value !== null && def.type === 'select' && !def.options.includes(value)) throw fail('bad_request', `${def.label}: not one of Codex's choices`);
      if (value !== null && def.type === 'model' && !/^[\w.:/-]{1,120}$/.test(value)) throw fail('bad_request', 'That is not a model name');
      return await link.request('config/value/write', { keyPath: key, value, mergeStrategy: 'replace' });
    }
    case 'agents.list': {
      const projects = await listAgents(link);
      return { agents: [{ id: MAIN_AGENT, name: 'Codex', roots: [] }, ...projects.map(p => ({ id: projectAgentId(p.id), name: str(p.name), roots: (p.roots || []).map(x => str(x && (x.path || x))) }))] };
    }
    case 'agents.create': {
      const name = str(params.name).trim().slice(0, 80), folder = str(params.folder).trim();
      if (!name) throw fail('bad_request', 'Give the agent a name');
      if (!folder || !(folder.startsWith('/') || /^[A-Za-z]:[\\/]/.test(folder))) throw fail('bad_request', 'Enter the agent\'s folder on the Codex computer, as a full path');
      const r = await link.request('project/create', { idempotencyKey: crypto.randomUUID(), name, roots: [{ path: folder }] });
      if (!r || !r.project || !r.project.id) throw fail('provider_error', 'Codex did not make the project');
      return { agentId: projectAgentId(r.project.id), project: r.project };
    }
    case 'agents.update': {
      const projectId = projectIdOf(params.agentId);
      if (!projectId) throw fail('bad_request', 'The general Codex agent is Codex itself: rename it in the office');
      const upd = { projectId };
      if (params.name !== undefined) upd.name = str(params.name).trim().slice(0, 80);
      if (params.folder !== undefined) upd.roots = [{ path: str(params.folder).trim() }];
      const r = await link.request('project/update', upd);
      return { agentId: params.agentId, project: r && r.project };
    }
    case 'agents.delete': {
      const projectId = projectIdOf(params.agentId);
      if (!projectId) throw fail('bad_request', 'The general Codex agent can\'t be removed; remove the connection instead');
      await link.request('project/delete', { projectId });
      return { agentId: params.agentId };
    }
    case 'mcp.list': {
      const r = await link.request('mcpServerStatus/list', { limit: 100 });
      return { servers: (r && Array.isArray(r.data) ? r.data : []).map(s => ({ name: str(s.name), status: str(s.runtimeStatus) || null, auth: str(s.authStatus) || null,
        tools: Object.keys(s.tools || {}).length, error: str(s.toolsError) || null, origin: str(s.httpOrigin) || null })) };
    }
    case 'mcp.reload': return await link.request('config/mcpServer/reload', {});
    case 'skills.list': {
      const r = await link.request('skills/list', { forceReload: !!params.reload });
      const skills = [], errors = [];
      for (const e of (r && Array.isArray(r.data) ? r.data : [])) {
        for (const s of e.skills || []) skills.push({ name: str(s.name), description: str(s.shortDescription || s.description).slice(0, 300), scope: str(s.scope), enabled: s.enabled !== false, path: str(s.path) });
        for (const x of e.errors || []) errors.push(str(x.message || x.path).slice(0, 300));
      }
      return { skills, errors };
    }
    case 'ssh.forgetHostKey': {
      if (link.config.mode !== 'ssh') throw fail('bad_request', 'This connection does not use SSH');
      if (forgetHostKey) forgetHostKey();
      return { ok: true };
    }
    default: throw fail('unsupported', `Codex's sub-menu has no call ${method}`);
  }
}
