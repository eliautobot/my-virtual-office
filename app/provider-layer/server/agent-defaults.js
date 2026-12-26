// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The default model and thinking level of an agent (Agent Studio > Brain), for every kind of provider.
// A provider that has such a setting keeps it itself (./providers/defaults.js): it counts wherever the agent works. For the
// others the office keeps it in the agent's record (ext.defaults) and starts every new chat with it: a chat has its model and
// level from then on, so a changed default never changes a conversation under way.
import { createHash } from 'node:crypto';
import { ProviderError } from './agent-providers.js';

/** Kinds whose provider keeps the default; the others that offer models get the office's. */
export const NATIVE_KINDS = Object.freeze(['openclaw', 'hermes', 'mausbot', 'letta', 'paperclip', 'nanobot']);
const PRIVATE_READ = new Set(['letta', 'paperclip']);        // (its agents' settings are read with management access only)
const MODEL = /^[^\s\u0000-\u001f]{1,300}$/, EFFORT = /^[a-z][a-z0-9_-]{0,23}$/;
const rowOf = (view, id) => view.models.find(m => m.id === id) || null;
const offers = (row, effort) => !row || !Array.isArray(row.effort) || row.effort.some(e => e.id === effort);
const EMPTY = Object.freeze({ models: [], model: null, fallback: null, inherit: true, effort: null, effortNow: null });

export class AgentDefaults {
  constructor({ agents, connections, registry, agentProviders, audit = null, log = null }) { Object.assign(this, { agents, connections, registry, agentProviders, audit, log }); }

  // ---------------------------------------------------------------- what the office keeps
  kept(a) {
    const d = a?.ext?.defaults;
    return { model: typeof d?.model === 'string' && MODEL.test(d.model) ? d.model : null, effort: typeof d?.effort === 'string' && EFFORT.test(d.effort) ? d.effort : null };
  }
  keep(a, d) { this.agents.setExt(a.id, 'defaults', d.model || d.effort ? { model: d.model || null, effort: d.effort || null } : null); }
  /**
   * What a new chat starts with: { model, effort }, null where the provider decides. chosen: what the person already chose for
   * this chat; another model than the default takes no level of the default's. models: the provider's list, to leave out
   * what it no longer offers (it may be missing: then the provider says so itself).
   */
  forNew(a, chosen = {}, models = null) {
    const d = this.kept(a), out = { model: chosen.model ?? null, effort: chosen.effort ?? null };
    if (!d.model && !d.effort) return out;
    const list = Array.isArray(models?.models) && models.models.length ? models : null, there = id => !list || !!rowOf(list, id);
    if (d.model && !there(d.model)) return out;
    if (!out.model) out.model = d.model;
    if (out.model === d.model && !out.effort && d.effort) {
      const ref = out.model || list?.default;
      if (!list || rowOf(list, ref)?.effort?.some(e => e.id === d.effort)) out.effort = d.effort;
    }
    return out;
  }
  /** A model list as a chat that has not begun shows it: the agent's default is the default there. */
  shown(a, models) {
    const d = this.kept(a), first = this.forNew(a, {}, models);
    if (!Array.isArray(models?.models) || (!first.model && !first.effort)) return models;
    const ref = first.model || models.default;
    return { ...models, default: ref, models: models.models.map(m => (m.id === ref && first.effort ? { ...m, effortDefault: first.effort, effortFrom: 'agent' } : m)), ...(d.model ? { agentDefault: true } : {}) };
  }

  // ---------------------------------------------------------------- Agent Studio
  target(P, agentId) {
    const a = this.agents.get(Number(agentId));
    if (!a || !a.enabled || !this.agents.canUse(P, a)) throw new ProviderError(404, 'not_found', 'No such agent');
    const c = a.connectionId ? this.connections.get(a.connectionId) : null, m = c && this.registry.manifest(c.kind);
    if (!c || !m || m.internal || !this.registry.implemented(c.kind)) throw new ProviderError(400, 'unsupported', 'This agent has no provider with models here');
    return { a, c, m, manage: this.connections.level(P, c) === 'manage' && this.agents.level(P, a) === 'manage', native: NATIVE_KINDS.includes(c.kind) };
  }
  call(c, op, params) { return this.agentProviders.call(c.kind, op, this.agentProviders.params(c, params), { timeoutMs: 60000 }); }
  /**
   * { kind, by: 'provider' | 'office', model, effort (null: not set), fallback (the model that counts then), effortNow, inherit,
   *   models: [{ id, label, effort: [{ id, label }], effortDefault, effortSet }], can: { model, effort }, why, revision, … }
   * why: 'manager' | 'offline' | 'access' | 'pairing' | 'none' (this connection offers no models), when nothing can be set.
   */
  async read(P, agentId) {
    const { a, c, m, manage, native } = this.target(P, agentId), base = { ...EMPTY, kind: c.kind, by: native ? 'provider' : 'office', can: { model: false, effort: false } };
    if (!manage) return { ...base, why: 'manager' };
    if (!c.enabled || (c.status && c.status.state !== 'connected')) return { ...base, why: 'offline' };
    const access = this.agentProviders.params(c).config.access, full = access === 'full';
    if (!full && PRIVATE_READ.has(c.kind)) return { ...base, why: 'access' };
    if (c.kind === 'agent-zero' && c.config?.enhanced !== 'on') return { ...base, why: 'none' };
    const got = await this.call(c, native ? 'defaults' : 'models', { agentKey: a.nativeId || a.key }), kept = this.kept(a);
    const v = native ? { ...base, ...got } : { ...base, models: got.models || [], fallback: got.default || null };
    v.models = v.models.filter(x => x && x.id !== '@inherit' && !x.unavailable).map(x => ({ id: x.id, label: x.label || x.id, ...(Array.isArray(x.effort) ? { effort: x.effort.map(({ id, label }) => ({ id, label: label || id })) } : v.later ? {} : { effort: [] }),
      ...(x.effortDefault ? { effortDefault: x.effortDefault } : {}), ...('effortSet' in x ? { effortSet: x.effortSet || null } : {}), ...(x.fixed ? { fixed: true } : {}) }));
    const officeModel = !native || got.officeModel === true, officeEffort = !native || got.officeEffort === true;
    if (officeModel) v.model = kept.model;
    if (officeEffort && !(native && !kept.effort)) v.effort = kept.effort;
    if (native && got.officeModel && kept.model) v.effort = rowOf(v, kept.model)?.effortSet || null;
    if (v.model && !rowOf(v, v.model)) {
      if (officeModel) v.gone = true;                 // (a default the provider no longer offers is not used: said, never hidden)
      v.models.unshift({ id: v.model, label: v.model, effort: [] });
    }
    v.can = { model: (officeModel || full) && !got.locked && v.models.length > 0, effort: (officeEffort || full) && !got.locked && v.models.some(x => x.effort?.length) };
    if (got.locked) v.why = got.locked; else if (!v.can.model) v.why = v.models.length ? 'access' : 'none';
    if (officeEffort && native) v.effortBy = 'office';
    if (got.officeModel) v.by = 'office';
    v.revision = createHash('sha256').update(JSON.stringify([c.id, v.model, v.effort, v.models.map(x => x.effortSet || '')])).digest('hex').slice(0, 24);
    for (const k of ['officeModel', 'officeEffort', 'version', 'field', 'locked', 'anyEffort', 'busy']) delete v[k];
    return v;
  }
  /** { agent, model?, effort?, revision, confirm? } -> { confirm: 'question' } or { defaults, warnings }. null: the provider's own. */
  async save(P, body, actor = null) {
    const { a, c, manage, native } = this.target(P, body?.agent);
    if (!manage) throw new ProviderError(403, 'forbidden', 'Only a manager of this agent and its connection changes its defaults');
    for (const [k, re] of [['model', MODEL], ['effort', EFFORT]]) if (body[k] !== undefined && body[k] !== null && (typeof body[k] !== 'string' || !re.test(body[k]))) throw new ProviderError(400, 'bad_request', 'Choose a model and a thinking level from the list');
    const now = await this.read(P, a.id);
    if (now.why === 'offline') throw new ProviderError(503, 'unavailable', 'This connection is offline. Connect it, then save again.');
    if (!now.can.model && !now.can.effort) throw new ProviderError(403, 'forbidden', 'The defaults of this agent cannot be changed through this connection');
    if (typeof body.revision !== 'string' || body.revision !== now.revision) throw new ProviderError(409, 'conflict', 'These defaults changed in the meantime. Look at them again before you save.');
    const model = body.model !== undefined && body.model !== now.model ? body.model : undefined;
    const ref = (model === undefined ? now.model : model) || now.fallback, row = rowOf(now, ref);
    // (a level that belongs to the model itself is measured against that model's; any other goes along to a new model)
    const was = row && 'effortSet' in row ? row.effortSet : now.effort;
    let effort = body.effort !== undefined && (body.effort || null) !== was ? body.effort || null : undefined;
    if (model === undefined && effort === undefined) return { defaults: now, warnings: [] };
    if (model !== undefined && (!now.can.model || (model === null ? !now.inherit : !rowOf(now, model)))) throw new ProviderError(now.can.model ? 400 : 403, now.can.model ? 'bad_model' : 'forbidden', 'This model cannot be the default here');
    if (effort && (!now.can.effort || !offers(row, effort) || (row && !row.effort))) throw new ProviderError(400, 'bad_effort', 'This model has no such thinking level');
    if (effort === null && row?.fixed) throw new ProviderError(400, 'bad_effort', 'Choose one of the thinking levels of this preset');
    // (a new model without a level named: the old model's level does not go along where it is not offered)
    const oldEffort = now.effortBy === 'office' || now.by === 'office' ? this.kept(a).effort : now.effort;
    if (model !== undefined && effort === undefined && !(row && 'effortSet' in row) && oldEffort && row?.effort && !offers(row, oldEffort)) effort = null;
    let out = {};
    const officeModel = now.by === 'office', officeEffort = !native || now.effortBy === 'office', to = {};
    if (model !== undefined && !officeModel) to.model = model;
    if (effort !== undefined && !officeEffort) to.effort = effort;
    if (Object.keys(to).length) {
      out = await this.call(c, 'setDefaults', { agentKey: a.nativeId || a.key, ...to, ...(ref ? { target: ref } : {}), ...(body.confirm === true ? { confirm: true } : {}) }) || {};
      if (out.confirm) return { confirm: String(out.confirm).slice(0, 1000) };
    }
    const kept = this.kept(a);
    if (officeModel && model !== undefined) kept.model = model;
    if (officeEffort && effort !== undefined) kept.effort = effort;
    this.keep(a, { model: officeModel ? kept.model : null, effort: officeEffort ? kept.effort : null });
    this.audit?.log('provider.change', { actor, detail: { id: c.id, kind: c.kind, agent: a.id, method: 'agent.defaults', by: Object.keys(to).length ? 'provider' : 'office' } });
    if (native && to.model !== undefined) this.agentProviders.syncAfter(c.id, 'agents.update', {}, { agentId: a.nativeId });
    return { defaults: await this.read(P, a.id), warnings: Array.isArray(out.warnings) ? out.warnings.slice(0, 5) : [] };
  }
}
