// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Codex's sub-menu in Agent Providers (docs/CODEX_PROVIDER.md): what Codex's own settings offer, through its app server —
// its account (sign in with ChatGPT by a device code or an API key, sign out, usage limits), its agents (the general Codex
// agent and its projects: made, renamed and removed here as in Codex's own app), its defaults (model, thinking level, when
// it asks, what it may touch, reasoning summaries, web search), its MCP servers and its skills. Every call goes through the
// server (POST /api/agent-providers/call: the connection's managers only, a fixed list of calls); every change is shown
// first and waits for the person's OK.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'overview', label: 'Overview', icon: '📊' }, { id: 'agents', label: 'Agents', icon: '🤖' }, { id: 'settings', label: 'Settings', icon: '⚙️' },
  { id: 'mcp', label: 'MCP servers', icon: '🔌' }, { id: 'skills', label: 'Skills', icon: '🧩' },
]);
const PAGES = { overview, agents, settings, mcp, skills };

/** Draws page `tab` into `el`. ctx: { call(method, params), confirm({ title, rows, note, yes }), toast(text, kind), openChat(nativeId, sessionKey) }. */
export async function render(tab, el, ctx) {
  el.innerHTML = '<p class="hint">Loading…</p>';
  try { await PAGES[tab](el, ctx); }
  catch (e) { el.innerHTML = `<div class="ap-card bad"><h4 data-i18n>Could not read it</h4><p>${esc(e.message)}</p></div>`; }
}

// ------------------------------------------------------------------ small helpers
const kv = (k, v) => (v === undefined || v === null || v === '' ? '' : `<div class="kv2"><span>${esc(k)}</span><b>${esc(String(v))}</b></div>`);
function wire(el, map) { el.onclick = e => { const b = e.target.closest('[data-do]'); if (b && map[b.dataset.do]) map[b.dataset.do](b, e); }; }
async function act(ctx, b, fn, done = 'Done') {
  if (b) b.disabled = true;
  try { await fn(); if (done) ctx.toast(done, 'good'); return true; }
  catch (e) { ctx.toast(e.message, 'bad'); return false; }
  finally { if (b) b.disabled = false; }
}
const when = s => { if (!Number.isFinite(s)) return ''; const d = new Date(s * 1000); return d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }); };
const window_ = mins => (!Number.isFinite(mins) ? '' : mins >= 10080 ? 'week' : mins >= 1440 ? `${Math.round(mins / 1440)} days` : mins >= 60 ? `${Math.round(mins / 60)} h` : `${mins} min`);
function limitRow(label, w) {
  if (!w || !Number.isFinite(w.usedPercent)) return '';
  const pct = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
  return `<div class="kv2"><span>${esc(label)}${w.windowDurationMins ? ` (${esc(window_(w.windowDurationMins))})` : ''}</span><b>${pct}% used${w.resetsAt ? ` · resets ${esc(when(w.resetsAt))}` : ''}</b></div>
    <div class="op-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`;
}

// ------------------------------------------------------------------ Overview: Codex, where it runs, its account
async function overview(el, ctx) {
  const o = await ctx.call('overview');
  const acct = o.account && o.account.account, needs = o.account && o.account.requiresOpenaiAuth !== false && !acct;
  const lim = o.limits && o.limits.rateLimits;
  const where = o.mode === 'ssh' ? `Over SSH: ${o.host}` : o.mode === 'websocket' ? `App server: ${o.host}` : 'This computer (its background service)';
  el.innerHTML = `<div class="op-grid">
    <div class="ap-card"><h4 data-i18n>🧠 Codex</h4>${kv('Version', o.version)}${kv('Where', where)}${kv('Codex home there', o.codexHome)}${kv('System', o.platform)}
      <p class="hint">Chats here and Codex in a terminal on that computer share its background service: the same chats, live in both.</p></div>
    <div class="ap-card"><h4 data-i18n>👤 Account</h4>${acct ? `${kv('Signed in', acct.type === 'chatgpt' ? `ChatGPT${acct.email ? ` · ${acct.email}` : ''}` : acct.type === 'apiKey' ? 'API key' : acct.type)}${kv('Plan', acct.planType)}${kv('Workspace', acct.workspaceName)}` : `<p>${needs ? 'Codex is not signed in: its agents can\'t answer until it is.' : 'No account needed for this Codex\'s model provider.'}</p>`}
      <div class="row wrap">${acct ? '<button type="button" class="btn small danger" data-do="logout">Sign out</button>' : ''}
        <button type="button" class="btn small primary" data-do="device">${acct ? 'Sign in again with ChatGPT' : 'Sign in with ChatGPT'}</button><button type="button" class="btn small" data-do="key">Use an API key</button></div>
      <div class="op-login"></div></div>
    ${lim ? `<div class="ap-card"><h4 data-i18n>📈 Usage</h4>${limitRow('Limit', lim.primary)}${limitRow('Second limit', lim.secondary)}
      ${lim.credits && lim.credits.hasCredits ? kv('Credits', lim.credits.unlimited ? 'Unlimited' : `${Math.round(Number(lim.credits.balance) || 0)} left`) : ''}
      ${o.limits.ordinaryUsageAllowed === false ? '<p class="hint op-err">Its plan limit is reached: turns now use its credits, if it has any.</p>' : ''}</div>` : ''}
  </div>`;
  const box = el.querySelector('.op-login');
  wire(el, {
    logout: async b => {
      if (!await ctx.confirm({ title: 'Sign Codex out', rows: [{ label: 'Account', from: acct && (acct.email || acct.type), to: 'signed out' }], note: 'On that computer, every Codex app signs out with it (they share its sign-in).', danger: true })) return;
      if (await act(ctx, b, () => ctx.call('account.logout'), 'Signed out')) render('overview', el, ctx);
    },
    device: async b => act(ctx, b, async () => {
      const r = await ctx.call('account.login', { type: 'chatgptDeviceCode' });
      box.innerHTML = `<div class="ap-card"><p>On any device, open <a href="${esc(r.verificationUrl)}" target="_blank" rel="noopener noreferrer">${esc(r.verificationUrl)}</a> and enter this code:</p>
        <p class="op-code"><b>${esc(r.userCode)}</b></p><p class="hint">Codex signs in by itself once you have; this page then shows the account.</p>
        <div class="row"><button type="button" class="btn small" data-do="cancel" data-login="${esc(r.loginId)}">Cancel</button><button type="button" class="btn small" data-do="refresh">I have signed in</button></div></div>`;
    }, ''),
    key: async b => {
      box.innerHTML = `<form class="row wrap op-keyform"><input class="input op-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…" required>
        <button class="btn small primary" type="submit">Sign in</button></form><p class="hint">The key goes to Codex on that computer, which keeps it as its own; it is not stored here.</p>`;
      box.querySelector('.op-keyform').onsubmit = async e => {
        e.preventDefault();
        const k = box.querySelector('.op-key').value.trim();
        if (!k) return;
        if (!await ctx.confirm({ title: 'Sign Codex in with an API key', rows: [{ label: 'Account', from: acct ? (acct.email || acct.type) : 'not signed in', to: 'API key' }] })) return;
        if (await act(ctx, null, () => ctx.call('account.login', { type: 'apiKey', apiKey: k }), 'Signed in')) render('overview', el, ctx);
      };
    },
    cancel: async b => { await act(ctx, b, () => ctx.call('account.loginCancel', { loginId: b.dataset.login }), 'Cancelled'); box.innerHTML = ''; },
    refresh: () => render('overview', el, ctx),
  });
}

// ------------------------------------------------------------------ Agents: the general agent and Codex's projects
async function agents(el, ctx) {
  const r = await ctx.call('agents.list');
  const list = r.agents || [];
  el.innerHTML = `<p class="hint">The general Codex agent works on chats outside any project. Each Codex project is an agent of its own: its folder, its chats — the same projects Codex's own app shows.</p>
    <div class="op-list">${list.map(a => `<div class="op-row" data-id="${esc(a.id)}"><span class="ap-av" aria-hidden="true">${a.id === 'main' ? '🧠' : '📁'}</span>
      <span class="op-main"><b>${esc(a.name)}</b>${a.id === 'main' ? ' <span class="tag">General</span>' : ''}<small>${esc((a.roots || []).join(' · ') || 'Codex\'s default folder')}</small></span>
      <span class="op-acts"><button type="button" class="btn small" data-do="chat">💬 Chat</button>${a.id === 'main' ? '' : '<button type="button" class="btn small" data-do="rename">Rename</button><button type="button" class="btn small danger" data-do="remove">Remove</button>'}</span></div>`).join('')}</div>
    <h4 class="ap-h">New project agent</h4>
    <form class="op-form row wrap"><input class="input op-name" maxlength="80" placeholder="Name" required>
      <input class="input op-folder" maxlength="1000" placeholder="Its folder on the Codex computer (a full path)" required>
      <button class="btn primary" type="submit">Create</button></form>
    <p class="hint">The folder must already exist there. Codex works in it for this agent's chats.</p>`;
  const row = b => list.find(a => a.id === b.closest('.op-row').dataset.id);
  wire(el, {
    chat: b => ctx.openChat(row(b).id),
    rename: async b => {
      const a = row(b), name = (prompt('New name', a.name) || '').trim();
      if (!name || name === a.name) return;
      if (!await ctx.confirm({ title: 'Rename a Codex project', rows: [{ label: 'Name', from: a.name, to: name }] })) return;
      if (await act(ctx, b, () => ctx.call('agents.update', { agentId: a.id, name }), 'Renamed')) render('agents', el, ctx);
    },
    remove: async b => {
      const a = row(b);
      if (!await ctx.confirm({ title: `Remove ${a.name}`, rows: [{ label: 'Codex project', from: a.name, to: 'removed' }], note: 'Codex removes the project. Its folder and files stay where they are.', danger: true })) return;
      if (await act(ctx, b, () => ctx.call('agents.delete', { agentId: a.id }), 'Removed')) render('agents', el, ctx);
    },
  });
  el.querySelector('.op-form').onsubmit = async e => {
    e.preventDefault();
    const name = el.querySelector('.op-name').value.trim(), folder = el.querySelector('.op-folder').value.trim();
    if (!name || !folder) return;
    if (!await ctx.confirm({ title: 'Create a project agent', rows: [{ label: 'Codex project', from: '', to: name }, { label: 'Folder', from: '', to: folder }] })) return;
    if (await act(ctx, null, () => ctx.call('agents.create', { name, folder }), 'Created')) render('agents', el, ctx);
  };
}

// ------------------------------------------------------------------ Settings: Codex's defaults
const WORDS = {
  approval_policy: { 'on-request': 'Asks when it needs more than it has', never: 'Never asks (it does what it may, no more)', untrusted: 'Asks before anything not known to be safe' },
  sandbox_mode: { 'read-only': 'Read only', 'workspace-write': 'Its folder (and asks for the rest)', 'danger-full-access': 'The whole computer and the network' },
  model_reasoning_summary: { auto: 'Automatic', concise: 'Concise', detailed: 'Detailed', none: 'None' },
  web_search: { disabled: 'Off', cached: 'Cached results', live: 'Live' },
};
async function settings(el, ctx) {
  const [cfg, models] = await Promise.all([ctx.call('config.read'), ctx.call('models.list').catch(() => ({ models: [] }))]);
  const S = cfg.settings || {}, schema = cfg.schema || {};
  const opt = (key, v) => (WORDS[key] && WORDS[key][v]) || v;
  el.innerHTML = `<p class="hint">Codex's own defaults on that computer: every new chat starts with them, in Codex's own apps too. A chat's own model, thinking level and permissions are picked in the chat window.</p>
    <div class="op-list">${Object.entries(schema).map(([key, d]) => {
      const choices = d.type === 'model' ? (models.models || []).map(m => [m.id, m.label]) : d.options.map(o => [o, opt(key, o)]);
      return `<div class="op-row"><span class="op-main"><b>${esc(d.label)}</b><small>${esc(key)}</small></span>
        <select class="input op-cfg" data-key="${esc(key)}"><option value="">Codex's default</option>${choices.map(([v, l]) => `<option value="${esc(v)}"${S[key] === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
    }).join('')}</div>`;
  el.onchange = async e => {
    const s = e.target.closest(".op-cfg");
    if (!s) return;
    const key = s.dataset.key, value = s.value || null, was = S[key] ?? null;
    const label = v => (v === null ? 'Codex\'s default' : schema[key].type === 'model' ? ((models.models || []).find(m => m.id === v)?.label || v) : opt(key, v));
    if (!await ctx.confirm({ title: `Change ${schema[key].label.toLowerCase()}`, rows: [{ label: schema[key].label, from: label(was), to: label(value) }],
      note: key === 'sandbox_mode' && value === 'danger-full-access' ? 'New chats then act on the whole computer and the network without its sandbox.' : 'New chats use it; chats already open keep theirs.', danger: value === 'danger-full-access' || value === 'never' })) { s.value = was || ''; return; }
    if (await act(ctx, null, () => ctx.call('config.set', { key, value }), 'Saved')) S[key] = value; else s.value = was || '';
  };
}

// ------------------------------------------------------------------ MCP servers and skills: what Codex has
async function mcp(el, ctx) {
  const r = await ctx.call('mcp.list');
  const list = r.servers || [];
  el.innerHTML = `<p class="hint">The MCP servers in Codex's config on that computer, and how each stands. They are configured in Codex itself (codex mcp add, or its config.toml).</p>
    <div class="op-list">${list.map(s => `<div class="op-row"><span class="ap-av" aria-hidden="true">🔌</span><span class="op-main"><b>${esc(s.name)}</b>
      <small>${esc([s.status, s.auth && s.auth !== 'unsupported' ? `sign-in: ${s.auth}` : '', Number.isFinite(s.tools) ? `${s.tools} tools` : '', s.origin].filter(Boolean).join(' · '))}</small>
      ${s.error ? `<small class="op-err">${esc(s.error)}</small>` : ''}</span></div>`).join('') || '<p class="hint">No MCP servers.</p>'}</div>
    <div class="row"><button type="button" class="btn small" data-do="reload">Read Codex's MCP config again</button></div>`;
  wire(el, { reload: async b => { if (await act(ctx, b, () => ctx.call('mcp.reload'), 'Read again')) render('mcp', el, ctx); } });
}
async function skills(el, ctx) {
  const r = await ctx.call('skills.list');
  const list = r.skills || [];
  el.innerHTML = `<p class="hint">Codex's skills on that computer. In a chat, name one with $ (like $${esc(list[0] ? list[0].name : 'skill-name')}) to use it, as in Codex's own app.</p>
    ${(r.errors || []).length ? `<div class="ap-card bad">${r.errors.map(x => `<p>${esc(x)}</p>`).join('')}</div>` : ''}
    <div class="op-list">${list.map(s => `<div class="op-row"><span class="ap-av" aria-hidden="true">🧩</span><span class="op-main"><b>$${esc(s.name)}</b>${s.enabled ? '' : ' <span class="tag">Off</span>'}
      <small>${esc(s.description)}</small><small>${esc(s.scope)}</small></span></div>`).join('') || '<p class="hint">No skills.</p>'}</div>
    <div class="row"><button type="button" class="btn small" data-do="reload">Look for skills again</button></div>`;
  wire(el, { reload: async b => { const x = await ctx.call('skills.list', { reload: true }).catch(e => { ctx.toast(e.message, 'bad'); return null; }); if (x) render('skills', el, ctx); } });
}
