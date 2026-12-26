// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// An agent's own default model and thinking level at the providers that keep them (Agent Studio > Brain): one read and one
// save each, through the provider's documented settings. Providers without such a setting are not here: the office keeps
// the default for them (../agent-defaults.js).
//
// read(link, { agentKey }) -> {
//   models: [{ id, label, effort: [{ id, label }], effortSet? }],   (effortSet: the level belongs to the model itself)
//   model: the agent's own choice or null, fallback: the model that counts without one, inherit: may the choice be taken back
//   effort: the level that is set or null, effortNow: the level in use where the provider says it
//   later: the levels of another model are known only once it is saved
//   locked: why nothing can be saved ('pairing'), officeEffort / officeModel: the provider has no place for it }
// save(link, { agentKey, model?, effort?, confirm }, now) -> { confirm: 'question' } or { warnings: [] }
//   (only what changes is passed; now: what read() just gave, so that nothing is written over somebody else's change)
import { modelsOf as openclawModels } from './openclaw/translate.js';
import { menuCall as openclawMenu } from './openclaw/menu.js';
import { modelsOf as hermesModels, parseModelRef } from './hermes/translate.js';
import { busy, catalog as mausCatalog, effortOf, list, modelRef, str, valid } from './mausbot/translate.js';
import { modelList } from './letta/management.js';
import { agentId as lettaId } from './letta/sessions.js';
import { catalog as paperModels, configuration as paperConfig, write as paperWrite } from './paperclip/manage.js';
import { catalog as nanoPresets } from './nanobot/sessions.js';
import { settingsMenu as nanoMenu } from './nanobot/settings.js';
import { effortLabel } from './live-turn.js';

const fail = (code, message) => Object.assign(new Error(message), { code });
const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
const levels = ids => ids.map(id => ({ id, label: effortLabel(id) }));
const unconfirmed = name => fail('unconfirmed', name + ' did not confirm the change. Look at it again before you save once more.');
/** The thinking level failed after the model was saved: said as it is, never as if nothing had happened. */
const afterModel = async (saved, fn) => {
  try { return await fn(); }
  catch (e) { throw saved ? fail(e.code || 'provider_error', 'The model is saved, the thinking level is not. ' + e.message) : e; }
};

// ------------------------------------------------------------------ OpenClaw: agents.update; agents.entries.<id>.thinkingDefault
const primary = m => (typeof m === 'string' ? m : str(m?.primary)) || null;
const openclaw = {
  async read(link, { agentKey: id }) {
    // (the settings need more rights than the lists: without them the level in use is still shown)
    const [agents, offers, cfg] = await Promise.all([link.request('agents.list', {}), link.request('models.list', { agentId: id }),
      link.request('config.get', {}).catch(() => null)]);
    const row = list(agents?.agents).find(a => a?.id === id);
    if (!row) throw fail('not_found', 'This agent is no longer listed by OpenClaw.');
    const section = own(cfg?.config, 'agents'), entry = own(own(section, 'entries'), id);
    // (before 2026.11 the agents were a list: one entry of it cannot be changed without writing all of them)
    const older = Array.isArray(own(section, 'list')) || !cfg?.hash;
    const { models, default: tagged } = openclawModels(offers);
    return { models: models.filter(m => !m.unavailable).map(({ id: ref, label, effort }) => ({ id: ref, label: label === ref ? ref : label + ' · ' + ref, effort: effort || [] })),
      // (the list names the general model too, as if it were the agent's own: its own is what its entry says)
      model: older ? primary(row.model) : primary(entry?.model), fallback: primary(own(own(section, 'defaults'), 'model')) || primary(row.effectiveModel) || tagged, inherit: true,
      effort: str(entry?.thinkingDefault) || (older ? str(list(own(section, 'list')).find(a => a?.id === id)?.thinkingDefault) : '') || null,
      effortNow: str(row.thinkingDefault) || null, ...(older ? { officeEffort: true } : {}) };
  },
  async save(link, { agentKey: id, model, effort }) {
    const warnings = [];
    if (model !== undefined) await link.request('agents.update', { agentId: id, model }, { timeoutMs: 30000, againMs: 0 });
    if (effort !== undefined) {
      await afterModel(model !== undefined, async () => {
        const { hash } = await link.request('config.get', {}) || {};
        const out = await openclawMenu(link, 'config.patch', { baseHash: hash, raw: JSON.stringify({ agents: { entries: { [id]: { thinkingDefault: effort } } } }) });
        for (const w of list(out.billingRouteWarnings)) warnings.push(str(w?.message || w).slice(0, 400));
      });
    }
    return { warnings: warnings.filter(Boolean) };
  },
};

// ------------------------------------------------------------------ Hermes: a profile's model.default, agent.reasoning_effort
// (agent.reasoning_overrides, a level for one model, counts more than the profile's: the one that is in the way changes too)
const bare = m => str(m).split('/').pop().toLowerCase().replace(/(\d)\.(?=\d)/g, '$1-');
const hermesLevel = v => (v === false ? 'none' : v && typeof v === 'object' ? (v.enabled === false ? 'none' : str(v.effort)) : str(v)).trim().toLowerCase() || null;
const overridesFor = (agent, model) => Object.keys(own(agent, 'reasoning_overrides') || {}).filter(k => bare(k) === bare(model) && hermesLevel(agent.reasoning_overrides[k]));
const hermes = {
  async read(link, { agentKey: profile }) {
    const [options, config] = await Promise.all([link.request('model.options', { profile }, { timeoutMs: 45000 }), link.rest('GET', '/api/config', { query: { profile } })]);
    const { models, default: current, fallbackEffort } = hermesModels(options, { version: link.info?.version });
    const agent = own(config, 'agent') || {}, general = hermesLevel(agent.reasoning_effort);
    const special = model => { const k = overridesFor(agent, model)[0]; return k === undefined ? null : hermesLevel(agent.reasoning_overrides[k]); };
    // (an address typed in as "custom endpoint" is no provider with a name: Hermes wants the address again with every model of it)
    const endpoint = str(list(options?.providers).find(p => p?.slug === 'custom')?.api_url);
    const rows = models.map(m => ({ id: m.id, label: m.label, effort: m.effort, effortSet: special(m.model) || general, ...(m.provider === 'custom' && endpoint ? { endpoint } : {}) }));
    // (a model the catalog does not list: Hermes assumes that it thinks)
    if (current && !rows.some(m => m.id === current)) rows.unshift({ id: current, label: parseModelRef(current).model, effort: fallbackEffort, effortSet: special(parseModelRef(current).model) || general });
    return { models: rows, model: current, fallback: null, inherit: false, effort: rows.find(m => m.id === current)?.effortSet ?? general, effortNow: null };
  },
  async save(link, { agentKey: profile, model, effort, confirm }, now) {
    const ref = model || now.model;
    if (model) {
      const endpoint = now.models.find(m => m.id === model)?.endpoint;
      const out = await link.rest('POST', '/api/model/set', { query: { profile }, body: { scope: 'main', profile, ...parseModelRef(model), ...(endpoint ? { base_url: endpoint } : {}), ...(confirm ? { confirm_expensive_model: true } : {}) } });
      if (out?.confirm_required) return { confirm: str(out.confirm_message).slice(0, 1000) || 'This model is expensive.' };
    }
    if (effort !== undefined) {
      await afterModel(!!model, async () => {
        const agent = own(await link.rest('GET', '/api/config', { query: { profile } }), 'agent') || {};
        const special = overridesFor(agent, parseModelRef(ref).model);
        await link.rest('PUT', '/api/config', { query: { profile }, body: { profile, config: { agent: { reasoning_effort: effort || '',
          ...(special.length ? { reasoning_overrides: Object.fromEntries(special.map(k => [k, effort || ''])) } : {}) } } } });
        if ((await hermes.read(link, { agentKey: profile })).effort !== effort) throw unconfirmed('Hermes');
      });
    }
    return {};
  },
};

// ------------------------------------------------------------------ MausBot: a bot's modelSelection
const mausbot = {
  async read(link, { agentKey: id }) {
    const [{ bot } = {}, data] = await Promise.all([link.request('GET', '/api/bots/' + encodeURIComponent(id) + '?messages=0'), link.request('GET', '/api/instances')]);
    if (!valid(id) || bot?.id !== id || bot.hidden) throw fail('not_found', 'This bot is no longer available to this device.');
    return { models: [...mausCatalog(data?.instances).values()].map(({ view }) => ({ id: view.id, label: view.label, effort: view.effort || [] })),
      model: modelRef(bot.modelSelection), fallback: null, inherit: false, effort: effortOf(bot.modelSelection), effortNow: null,
      ...(link.admin && link.full ? {} : { locked: 'pairing' }), ...(busy(bot) ? { busy: true } : {}) };
  },
  async save(link, { agentKey: id, model, effort }, now) {
    if (now.busy) throw fail('conflict', 'Wait for this bot to finish before you change its model.');
    const ref = model || now.model, row = mausCatalog((await link.request('GET', '/api/instances'))?.instances).get(ref);
    if (!row) throw fail('bad_request', 'This model is not available right now. Look at the list again.');
    // (the whole selection is replaced: a level that is not named here is the model's own again)
    const level = effort !== undefined ? effort : row.view.effort?.some(e => e.id === now.effort) ? now.effort : null;
    const out = await link.request('PATCH', '/api/bots/' + id, { modelSelection: { ...row.selection, ...(level ? { [row.field]: level } : {}) }, requireAvailableModel: true });
    if (out?.bot?.id !== id || modelRef(out.bot.modelSelection) !== ref || effortOf(out.bot.modelSelection) !== (level || null)) throw unconfirmed('MausBot');
    return {};
  },
};

// ------------------------------------------------------------------ Letta: an agent's model and what its model_settings declare
const LETTA = {      // (the levels of Letta's own schema, by the kind of settings the agent's model has)
  openai: { levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'], at: s => own(s.reasoning, 'reasoning_effort'), put: (s, v) => ({ ...s, reasoning: { ...s.reasoning, reasoning_effort: v } }) },
  anthropic: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], at: s => own(s, 'effort'), put: (s, v) => ({ ...s, effort: v }) },
};
const lettaAgent = async (link, id) => {
  if (!lettaId(id) || !link.allowed.has(id)) throw fail('not_found', 'No such Letta agent.');
  const a = await link.request('/agents/' + id);
  if (a?.id !== id) throw fail('incompatible', 'Letta answered with another agent.');
  const settings = a.model_settings && typeof a.model_settings === 'object' ? a.model_settings : {}, kind = own(LETTA, settings.provider_type);
  return { model: str(a.model) || null, settings, kind: kind && kind.at(settings) !== undefined ? kind : null };
};
const letta = {
  async read(link, { agentKey: id }) {
    const [a, models] = await Promise.all([lettaAgent(link, id), modelList(link)]);
    const rows = models.map(m => ({ id: m.id, label: m.label, ...(m.id === a.model ? { effort: a.kind ? levels(a.kind.levels) : [] } : {}) }));
    if (a.model && !rows.some(m => m.id === a.model)) rows.unshift({ id: a.model, label: a.model, effort: a.kind ? levels(a.kind.levels) : [] });
    return { models: rows, model: a.model, fallback: null, inherit: false, effort: a.kind ? a.kind.at(a.settings) || null : null, effortNow: null, later: true };
  },
  async save(link, { agentKey: id, model, effort }) {
    if (model) {
      await link.request('/agents/' + id, { method: 'PATCH', body: { model } });
      if ((await lettaAgent(link, id)).model !== model) throw unconfirmed('Letta');
    }
    if (effort !== undefined) {
      await afterModel(!!model, async () => {
        const a = await lettaAgent(link, id);
        if (!a.kind) throw fail('bad_effort', 'This model has no thinking levels in Letta.');
        await link.request('/agents/' + id, { method: 'PATCH', body: { model_settings: a.kind.put(a.settings, effort) } });
        const after = await lettaAgent(link, id);
        if ((after.kind?.at(after.settings) || null) !== effort) throw unconfirmed('Letta');
      });
    }
    return {};
  },
};

// ------------------------------------------------------------------ Paperclip: an agent's adapterConfig
// (each of its runners has a field of its own. Paperclip does not say which levels a model takes and does not check them:
// offered are those that every thinking model of the runner takes, and the one that is set)
const PAPER = { codex_local: ['modelReasoningEffort', ['low', 'medium', 'high', 'xhigh']], claude_local: ['effort', ['low', 'medium', 'high']], opencode_local: ['variant', ['low', 'medium', 'high']] };
const paperclip = {
  async read(link, { agentKey: id }) {
    if (!link.allowed.has(id)) throw fail('not_found', 'No such Paperclip agent.');
    const c = await paperConfig(link, id), offered = await paperModels(link, c), [field, known] = own(PAPER, c.adapterType) || [];
    const model = str(c.adapterConfig?.model) || null, effort = field ? str(c.adapterConfig?.[field]) || null : null;
    const effortRows = levels([...(known || []), ...(effort && !known.includes(effort) ? [effort] : [])]);
    return { models: [...new Set([...(model ? [model] : []), ...offered])].map(m => ({ id: m, label: m, effort: effortRows })),
      model, fallback: null, inherit: !model, anyEffort: effortRows, effort, effortNow: null, version: c.configurationRevision, field: field || null };
  },
  async save(link, { agentKey: id, model, effort }, now) {
    // (Paperclip merges adapterConfig; the revision refuses a change over somebody else's)
    await paperWrite(link, '/agents/' + id, { expectedConfigurationRevision: now.version, adapterConfig: { ...(model ? { model } : {}), ...(effort !== undefined ? { [now.field]: effort || '' } : {}) } }, 'PATCH');
    const after = await paperclip.read(link, { agentKey: id });
    if ((model && after.model !== model) || (effort !== undefined && after.effort !== effort)) throw unconfirmed('Paperclip');
    return {};
  },
};

// ------------------------------------------------------------------ nanobot: the level is a part of the model preset
const nanobot = {
  async read(link) {
    const [presets, data] = await Promise.all([nanoPresets(link), link.read('/api/settings')]);
    const full = link.config.access === 'full';
    const rows = presets.map(m => {
      const p = list(data.model_presets).find(x => encodeURIComponent(str(x?.name)) === m.id) || {};
      // (its built-in preset follows nanobot's own settings file and is not edited here)
      const offered = full && p.name !== 'default' && !p.is_default ? list(p.reasoning_effort_values).filter(x => typeof x === 'string') : [];
      return { id: m.id, label: m.label + ' · ' + m.model, effort: levels(offered.filter(Boolean)), effortSet: str(p.reasoning_effort) || null, ...(offered.length && !offered.includes('') ? { fixed: true } : {}) };
    });
    const active = presets.find(m => m.active)?.id || null;
    return { models: rows, model: null, fallback: active, inherit: true, officeModel: true, effort: rows.find(m => m.id === active)?.effortSet || null, effortNow: null };
  },
  async save(link, { effort, target }) {
    const key = 'model:' + decodeURIComponent(target);
    const section = (await nanoMenu(link, 'settings.read')).sections.find(s => s.key === key);
    if (!section) throw fail('not_found', 'This preset is gone. Look at the list again.');
    await nanoMenu(link, 'settings.update', { key, revision: section.revision, values: { reasoning_effort: effort || '' } });
    return {};
  },
};

export const NATIVE = Object.freeze({ openclaw, hermes, mausbot, letta, paperclip, nanobot });
/** The two operations of an adapter: defaults (read) and setDefaults (save). ready: the adapter's own way to its open link. */
export const defaultsOps = kind => ({
  defaults: (link, p) => NATIVE[kind].read(link, p),
  async setDefaults(link, p) {
    const now = await NATIVE[kind].read(link, p);
    if (now.locked) throw fail('forbidden', 'This connection may not change its agents.');
    return NATIVE[kind].save(link, p, now);
  },
});
