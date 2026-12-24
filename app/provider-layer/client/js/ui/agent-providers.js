// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Agent Providers (docs/features/agent-providers.md): the top bar's button and its window. The left column lists the
// agent platforms this account may see (OpenClaw first), each with its live state; ➕ Add provider connects a new one;
// the right side is the chosen provider's own page: its state, what to do when it waits for approval or something is
// wrong, its agents (Chat opens the chat window with one) — and, for whoever manages it once it is connected, the
// provider's own sub-menu: the module its manifest names (menu: client/js/ui/providers/<menu>.js), drawn in tabs, each of
// its changes shown in a confirmation (what changes, from what to what) before it is sent.
// Everything shown comes from the server: the kinds and their fields, hints and labels (GET /api/agent-providers — no
// provider is described here), each provider's state as it changes (the socket's 'provider' frames), and who may do what.
import { bus } from '../core/state.js';
import { auth } from '../core/auth.js';
import { getJSON, post } from '../core/net.js';
import { h, esc } from '../core/util.js';
import { providerMark } from './agent-directory.js';
import { loadOfficeProviders, renderSettings, renderConnectionRow, healthOf } from './office-settings.js';

let app = null, btn = null, W = null;            // W: the open window's state, or null
// the last lists from the server (hapi: see hapiHtml; office: the office's own providers and settings, see loadOffice)
const D = { providers: [], kinds: [], at: 0, hapi: [], office: null };

const STATE = {
  connected: { cls: 'ok', word: 'Connected' }, connecting: { cls: 'busy', word: 'Connecting…' }, pairing: { cls: 'wait', word: 'Waiting for approval' },
  error: { cls: 'bad', word: 'Needs attention' }, offline: { cls: 'off', word: 'Offline' },
};
const stateOf = p => (p.enabled ? (p.status && STATE[p.status.state] ? p.status.state : p.status?.ok === false ? 'error' : 'offline') : 'offline');

/** Remove's texts, true to the device: only a connection whose device was paired (a stored device token, p.paired) has
 *  one listed in the provider; a token connection on the same machine never paired and has nothing there to revoke.
 *  note: the confirmation's line; toast(r): after POST /api/agent-providers/remove ({ unpaired }). */
export function removeTexts(p, k, full) {
  const label = p.label, device = !!(k.pairs && p.paired);
  return {
    note: `Its agents leave the chat window; their chats here are kept.${device && !full && !k.selfRevoke ? ' Its device stays listed in the provider until you revoke it there.' : ''}`,
    toast: r => (k.pairs && r && r.unpaired ? `Removed "${label}" and took it off the provider's devices`
      : device ? `Removed "${label}". Its device is still listed in the provider: revoke it there (${k.label}: its list of devices) if you won't use it again.`
        : `Removed "${label}"`),
  };
}

export function init(a) {
  app = a;
  app.providers = { open, close, isOpen: () => !!W };
  bus.on('auth', paintButton);
  bus.on('msg:provider', onFrame);
  bus.on('msg:agents', () => { if (W) load().then(paint, () => {}); });
  bus.on('openproviders', id => open(id));
  paintButton();
}

// ------------------------------------------------------------------ the top bar's button
const may = () => !!auth.account && auth.can('connections.use');
function paintButton() {
  const bar = document.getElementById('topbar');
  if (!bar) return;
  if (!btn) {
    btn = h(`<button type="button" class="btn provb" title="Agent Providers: every provider's connection and settings" aria-label="Agent Providers">
      <span class="pv-ic" aria-hidden="true">🧩</span><span class="pv-l">Agent Providers</span><i class="pv-dot" aria-hidden="true"></i></button>`);
    btn.onclick = () => (W ? close() : open());
    bar.insertBefore(btn, bar.querySelector('.helpb'));
  }
  btn.classList.toggle('hidden', !may());
  if (may()) load().then(paintDot, () => {}); else { D.providers = []; paintDot(); }
}
/** The button's dot: the worst state among the providers (red: something to fix; amber: waiting for approval; green: all up). */
function paintDot() {
  if (!btn) return;
  const states = D.providers.filter(p => p.enabled).map(stateOf);
  const cls = !states.length ? '' : states.includes('error') ? 'bad' : states.includes('pairing') ? 'wait' : states.every(s => s === 'connected') ? 'ok' : 'busy';
  const dot = btn.querySelector('.pv-dot');
  dot.className = `pv-dot ${cls}`;
  btn.title = states.length ? `Agent Providers: ${D.providers.map(p => `${p.label} — ${STATE[stateOf(p)].word.toLowerCase()}`).join('; ')}` : 'Agent Providers: every provider\'s connection and settings';
}

async function load() {
  const r = await getJSON('/api/agent-providers');
  D.providers = r.providers || []; D.kinds = r.kinds || []; D.host = r.host || null; D.at = Date.now();
  // (VO) the office's older Hermes API-server connections, still on its own path (GET /api/office/hermes-api)
  D.hapi = await getJSON('/api/office/hermes-api').then(hapiRows, () => []);
  hapiRecheck(0);
  return D;
}
const hapiRows = x => (x.providers || []).filter(q => q && q.id && !(q.legacy && q.legacy.replacedBy));
/** (VO) an older API-server row says "Checking the API server..." until the office's background probe answers (a moment
 *  after the office starts): while the window is open, ask again a few times (backing off), then the last answer stays. */
let hapiTimer = 0;
function hapiRecheck(n) {
  clearTimeout(hapiTimer); hapiTimer = 0;
  if (!W || n >= 8 || !D.hapi.some(q => q.enabled && q.status && q.status.state === 'connecting')) return;
  hapiTimer = setTimeout(() => {
    hapiTimer = 0;
    if (!W) return;
    getJSON('/api/office/hermes-api').then(x => { D.hapi = hapiRows(x); if (W) paint(); hapiRecheck(n + 1); }, () => hapiRecheck(n + 1));
  }, Math.min(8000, Math.round(1200 * 1.5 ** n)));
}
// The first status frame can beat the save response or be missed during a socket
// reconnect. Re-read the selected row for a bounded time; never retry sign-in,
// change the selected desk, or replace a newer status or an unfinished form.
const watching = new WeakSet();
function followConnection(p) {
  const win = W, status = p.status;
  const pending = q => stateOf(q) === 'connecting' || (stateOf(q) === 'connected' && !q.agents?.length);
  if (!pending(p) || watching.has(p)) return;
  const current = () => W === win && win.view === 'provider' && win.sel === p.id &&
    p.status === status && D.providers.includes(p) && may();
  watching.add(p);
  async function read(n) {
    if (!current() || n >= 9) { watching.delete(p); return; }
    try {
      const r = await getJSON('/api/agent-providers');
      if (!current()) { watching.delete(p); return; }
      const row = r.providers?.find(x => x.id === p.id && x.kind === p.kind);
      if (row && (stateOf(row) !== stateOf(p) || !pending(row)) &&
          !(status?.checkedAt && row.status?.checkedAt < status.checkedAt)) {
        D.providers[D.providers.indexOf(p)] = row;
        watching.delete(p);
        paintDot(); paint();
        return;
      }
    } catch { /* a transient read failure isn't a failed handshake */ }
    setTimeout(() => read(n + 1), Math.min(5000, 700 * 1.5 ** n));
  }
  setTimeout(() => read(0), 500);
}
function onFrame(m) {
  const p = D.providers.find(x => x.id === m.id);
  if (!p) { if (may()) load().then(() => { paintDot(); paint(); }, () => {}); return; }
  const was = p.status && p.status.state;
  p.status = m.status;
  paintDot();
  if (!W) return;
  // connected now: its agents are listed a moment later (the server lists them as it connects)
  if (m.status.state === 'connected' && was !== 'connected') setTimeout(() => { if (W) load().then(paint, () => {}); }, 900);
  paint();
}

// ------------------------------------------------------------------ the window
/** target: a connection's id, or { id } / { kind, connection } (a kind the layer connects: that connection or its
 *  first one, else adding one; a provider built into the office: its settings page), or nothing (where it was). */
function leaveDraft() {
  if (W?.el.querySelector('.oc-editor[data-busy="true"]')) return false;
  if (W?.el.querySelector('.oc-editor[data-dirty="true"]')) return window.confirm('Discard unsaved file edits?');
  if (!W?.el.querySelector('.oc-settings[data-dirty="true"]')) return true;
  return window.confirm('Discard unsaved OpenClaw changes?');
}
export async function open(target = null) {
  if (W && !leaveDraft()) return;
  if (!may()) { app.toast?.('Sign in to connect agent providers', 'bad'); return; }
  if (!W) {
    const el = (document.getElementById('ui') || document.body).appendChild(h(`<div class="modal-back ap-back"><div class="ap panel" data-i18n-context="providers" role="dialog" aria-modal="true" aria-label="Agent Providers" tabindex="-1">
      <div class="ap-head"><span class="ap-mark" aria-hidden="true">🧩</span><div class="ap-id"><span class="ap-kicker">Agent Providers</span><h2>Your agent platforms</h2>
        <div class="ap-sub">Connect OpenClaw, Hermes, MausBot, nanobot, Agent Zero, Paperclip, Letta, Codex, Claude Code, OpenCode or Antigravity. Manage existing desks and built-in providers here.</div></div>
        <span class="spacer"></span><button type="button" class="btn icon ap-x" title="Close (Esc)" aria-label="Close">✕</button></div>
      <div class="ap-main"><nav class="ap-side" aria-label="Providers"></nav><section class="ap-pane" aria-live="polite"></section>
        <button type="button" class="ap-more l" tabindex="-1" aria-hidden="true" title="More providers">‹</button><button type="button" class="ap-more r" tabindex="-1" aria-hidden="true" title="More providers">›</button></div></div></div>`));
    // (VO) back: what had focus before it opened (focus returns there when it is dismissed)
    const back = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    W = { el, sel: null, view: 'provider', busy: false, tab: 'connection', menus: new Map(), back };
    // (VO) on a phone the providers are a sideways strip: its edges show where more of them are (edgeHints)
    el.querySelector('.ap-side').addEventListener('scroll', edgeHints, { passive: true });
    W.ro = typeof ResizeObserver === 'function' ? new ResizeObserver(edgeHints) : null;
    W.ro?.observe(el.querySelector('.ap-side'));
    el.querySelector('.ap-x').onclick = () => close({ restore: true });
    el.addEventListener('pointerdown', e => { if (e.target === el) close({ restore: true }); });
    el.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close({ restore: true }); } });
    // (VO) Escape also closes it while nothing has focus (the office opens it at load for /?agent-providers=); focus
    // moves into the window so Tab and Escape start inside it
    document.addEventListener('keydown', onDocKey);
    if (!el.contains(document.activeElement)) el.querySelector('.ap').focus({ preventScroll: true });
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('submit', onSubmit);
    el.addEventListener('toggle', onToggle, true);
    W.el.querySelector('.ap-pane').innerHTML = '<p class="hint">Loading…</p>';
  }
  try { await load(); } catch (e) { if (W) W.el.querySelector('.ap-pane').innerHTML = `<p class="hint bad">Could not read the providers: ${esc(e.message)}</p>`; return; }
  if (!W) return;   // (closed while it read)
  const t = target !== null && typeof target === 'object' ? target : { id: target };
  const to = where(t);
  W.el.querySelector('.ap-pane').innerHTML = '';
  if (to) { W.tab = 'connection'; W.hapiEdit = false; Object.assign(W, to); }
  else {
    W.sel = W.sel !== null && D.providers.some(p => p.id === W.sel) ? W.sel : (D.providers[0] ? D.providers[0].id : null);
    if (W.view !== 'office' && W.view !== 'hapi') W.view = W.sel === null ? 'add' : 'provider';
  }
  paint();
  paintDot();
  loadOffice();
}
/** Where open(target) goes: { view, sel | hapi | office | kind }, or null (where it was). */
function where(t) {
  if (t.id !== null && t.id !== undefined && t.id !== '' && D.providers.some(p => p.id === Number(t.id))) return { view: 'provider', sel: Number(t.id) };
  const kind = String(t.kind || ''), conn = String(t.connection || '');
  if (!kind) return null;
  if (D.kinds.some(k => k.id === kind)) {
    if (/^\d+$/.test(conn) && D.providers.some(p => p.id === Number(conn))) return { view: 'provider', sel: Number(conn) };
    if (conn && D.hapi.some(q => q.id === conn)) return { view: 'hapi', hapi: conn };
    const first = D.providers.find(p => p.kind === kind);
    if (first) return { view: 'provider', sel: first.id };
    return D.kinds.some(k => k.id === kind && k.addable) ? { view: 'add', kind } : null;
  }
  return /^[a-z0-9][a-z0-9_-]{0,40}$/.test(kind) && auth.can('connections.manage') ? { view: 'office', office: kind } : null;
}

// ------------------------------------------------------------------ (VO) the providers built into the office
/** The office's own providers and their settings (GET /api/provider-settings: it checks each, a few seconds), read
 *  when the window opens; for whoever manages connections (the office says who may save). */
let officeLoading = null;
function loadOffice() {
  if (!auth.can('connections.manage')) { D.office = null; return Promise.resolve(); }
  if (!officeLoading) {
    officeLoading = loadOfficeProviders().then(rows => { D.office = rows; }, () => { /* the last list stays */ })
      .finally(() => { officeLoading = null; if (W) paint(); });
  }
  return officeLoading;
}
/** Keep the earlier Claude Code desk settings reachable alongside the new, independent connections. */
const builtins = () => (D.office || []).filter(q => q && q.id && (q.id === 'claude-code' || !D.kinds.some(k => k.id === q.id)));
const officeCtx = () => ({ toast: (m, kind = '') => app.toast?.(m, kind, kind === 'bad' ? 6000 : 3000), confirm: confirmChange });
function keepOffice(p) {
  if (!D.office) return;
  const i = D.office.findIndex(x => x.id === p.id);
  if (i >= 0) D.office[i] = p; else D.office.push(p);
}
/** A built-in provider's page: its state, what it is, and its settings (Save, Test). */
function paintOffice(pane) {
  const id = W.office, known = (D.office || []).find(x => x.id === id);
  pane.innerHTML = `<div class="ap-office-page" data-builtin="${esc(id)}"><div class="ap-ph"><div><span class="ap-kicker ap-platform">${providerMark(id)} Built into the office</span>
    <h3>${esc(known ? known.name || id : id)}</h3><span class="ap-pill busy"><i></i>Checking…</span></div></div><div class="ap-office-body"><p class="hint">Loading…</p></div></div>`;
  const page = pane.firstElementChild;
  const head = p => {
    const hl = healthOf(p), off = p.values && p.values.enabled === false;
    page.querySelector('h3').textContent = (p.name || p.id) + (id === 'claude-code' ? ' (legacy)' : '');
    page.querySelector('.ap-pill').className = `ap-pill ${off ? 'off' : hl.cls}`;
    page.querySelector('.ap-pill').innerHTML = `<i></i>${esc(off ? 'Switched off' : hl.word)}`;
    const card = page.querySelector('.ap-office-card');
    card.className = `ap-office-card${!off && hl.cls === 'bad' ? ' ap-card bad' : ''}`;
    card.innerHTML = !off && hl.cls === 'bad' ? `<h4>⚠️ Needs attention</h4><p>${esc(hl.detail)}</p>` : '';
  };
  const draw = p => {
    page.querySelector('.ap-office-body').innerHTML = `${p.description ? `<p class="hint">${esc(p.description)}</p>` : ''}<div class="ap-office-card"></div><div class="ap-office-form"></div>
      <p class="hint">Its agents are in the chat window, with the office's own controls for this provider.</p>`;
    head(p);
    renderSettings(page.querySelector('.ap-office-form'), p, officeCtx(), {
      test: true,
      onSaved: q => { keepOffice(q); head(q); paintSide(); },
      onHealth: q => { keepOffice(q); head(q); paintSide(); },
    });
  };
  loadOfficeProviders(id).then(rows => {
    if (!W || W.view !== 'office' || W.office !== id || !page.isConnected) return;
    if (!rows[0]) { page.querySelector('.ap-office-body').innerHTML = '<p class="hint bad">This provider is not installed in the office.</p>'; return; }
    keepOffice(rows[0]); draw(rows[0]); paintSide();
  }, e => { if (page.isConnected) page.querySelector('.ap-office-body').innerHTML = `<p class="hint bad">Could not read its settings: ${esc(e.message)}</p>`; });
}
/** (VO) Under a connection of OpenClaw or Hermes: the office's settings for all of that kind's connections (its home
 *  folder, timeouts, session following), folded; drawn when opened (onToggle) and kept open as the page redraws. */
function officeFoldHtml(kind) {
  if (kind === 'claude-code') return '';   // the earlier provider does not configure an SDK connection
  const k = D.kinds.find(x => x.id === kind);
  if (!auth.can('connections.manage') || !(D.office || []).some(q => q.id === kind)) return '';
  return `<details class="ap-office-fold" data-kind="${esc(kind)}"><summary>Office settings for every ${esc(k ? k.label : kind)} connection</summary>
    <div class="ap-office-host"><p class="hint">Loading…</p></div></details>`;
}
function onToggle(e) {
  const d = e.target;
  if (!d.matches || !d.matches('details.ap-office-fold') || !d.open || d.dataset.drawn) return;
  d.dataset.drawn = '1';
  const host = d.querySelector('.ap-office-host');
  const draw = p => renderSettings(host, p, officeCtx(), { skipPerConnection: true, onSaved: keepOffice });
  loadOfficeProviders(d.dataset.kind).then(rows => { if (rows[0]) { keepOffice(rows[0]); draw(rows[0]); } else host.innerHTML = '<p class="hint">Nothing to set here.</p>'; },
    x => { delete d.dataset.drawn; host.innerHTML = `<p class="hint bad">${esc(x.message)}</p>`; });
}
/** Redraws `root` by draw(), an open office-settings fold kept as it was (its unsaved edits too). */
function keepFolds(root, draw) {
  const kept = new Map([...root.querySelectorAll('details.ap-office-fold[open]')].map(d => [d.dataset.kind, d]));
  draw();
  for (const d of root.querySelectorAll('details.ap-office-fold')) { const old = kept.get(d.dataset.kind); if (old) d.replaceWith(old); }
}
/** opts.restore (Escape, ✕, a click beside it): focus goes back to what had it before the window opened (on
 *  the office's page, when it opened by itself: nothing). */
export function close(opts) {
  if (!W) return;
  if (opts?.restore && !leaveDraft()) return;
  const back = W.back;
  W.ro?.disconnect(); W.el.remove(); W = null;
  document.removeEventListener('keydown', onDocKey);
  if (!opts || opts.restore !== true) return;
  const to = back && back.isConnected && !back.disabled ? back : document.querySelector('.pl-ap-open');
  if (to && typeof to.focus === 'function') to.focus({ preventScroll: true });
}
function onDocKey(e) {
  const t = e.target;
  if (e.key !== 'Escape' || !W || e.defaultPrevented || (t && t !== document.body && t !== document.documentElement)) return;
  e.preventDefault(); close({ restore: true });
}

function paint() {
  if (!W) return;
  paintSide();
  const pane = W.el.querySelector('.ap-pane');
  const active = W.view === 'provider' && D.providers.find(x => x.id === W.sel);
  const native = active && active.kind === 'openclaw' && active.level === 'manage';
  const dirty = pane.querySelector('.oc-settings[data-dirty="true"],.oc-editor[data-dirty="true"]');
  if (native && dirty && stateOf(active) !== 'connected') {
    pane.classList.add('oc-disconnected');
    return;
  }
  pane.classList.remove('oc-disconnected');
  pane.classList.toggle('oc-console', !!native && stateOf(active) === 'connected');
  if (W.view === 'office') { if (!pane.querySelector(`.ap-office-page[data-builtin="${CSS.escape(W.office)}"]`)) paintOffice(pane); return; }
  if (W.view === 'hapi') {
    const q = D.hapi.find(x => x.id === W.hapi);
    // (its row being edited is never redrawn under the person)
    if (q) { if (!(W.hapiEdit && pane.querySelector('.ap-hapi-page .os-form'))) keepFolds(pane, () => { pane.innerHTML = hapiHtml(q); }); return; }
    W.view = 'provider'; W.hapiEdit = false;
  }
  // (a form being filled in is never redrawn by a state change under it)
  if (W.view === 'add' || W.view === 'edit') { if (!pane.querySelector('form.ap-form')) paintForm(pane); return; }
  const p = D.providers.find(x => x.id === W.sel);
  if (!p) { W.view = 'add'; paintForm(pane); return; }
  const k = D.kinds.find(x => x.id === p.kind);
  if (k?.verifyReconnect) followConnection(p);
  const menu = k && k.menu && p.level === 'manage' && stateOf(p) === 'connected' ? k.menu : null;
  if (!menu && W.tab !== 'connection') W.tab = 'connection';
  // (the sub-menu's own page is drawn by its module, and kept while the provider's state changes under it)
  if (menu && W.tab !== 'connection' && pane.querySelector(`.ap-tabbody[data-for="${p.id}:${W.tab}"]`)) { paintTabs(pane, p, menu); return; }
  keepFolds(pane, () => {
    pane.innerHTML = `${menu ? '<div class="ap-tabs" role="tablist"></div>' : ''}<div class="ap-tabbody" data-for="${p.id}:${W.tab}"></div>`;
    if (menu) paintTabs(pane, p, menu);
    const body = pane.querySelector('.ap-tabbody');
    if (W.tab === 'connection') body.innerHTML = providerHtml(p);
    else loadMenu(menu).then(mod => {
      if (W && body.isConnected && p.id === W.sel) return mod.render(W.tab, body, ctxFor(p));
    }, e => { body.innerHTML = `<p class="hint bad">${esc(e.message)}</p>`; });
  });
}
/** The provider's tabs: its connection, then its sub-menu's pages. */
function paintTabs(pane, p, menu) {
  const bar = pane.querySelector('.ap-tabs');
  if (!bar) return;
  if (!W || !bar.isConnected || W.sel !== p.id) return;
  const mod = W.menus.get(menu);
  const tabs = [{ id: 'connection', label: 'Connection', icon: '🔌' }, ...(mod ? mod.TABS : [])];
  if (menu === 'openclaw') {
    tabs[0].group = 'Gateway';
    const scroll = bar.scrollTop;
    bar.setAttribute('aria-label', 'OpenClaw sections');
    bar.innerHTML = `<div class="oc-brand"><strong>OpenClaw</strong><small>${esc(p.label)}</small></div>
      <select class="input oc-jump" aria-label="OpenClaw section">${tabs.map(t => `<option value="${t.id}"${W.tab === t.id ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
      ${tabs.map((t,i) => `${tabs[i-1]?.group !== t.group ? `<small class="oc-group">${esc(t.group)}</small>` : ''}
      <button type="button" class="btn tab${W.tab === t.id ? ' on' : ''}" role="tab" aria-selected="${W.tab === t.id}" data-tab="${t.id}">${esc(t.label)}</button>`).join('')}`;
    bar.scrollTop = scroll;
    bar.querySelector('select').onchange = e => {
      bar.querySelector(`[data-tab="${e.target.value}"]`)?.click();
      if (W) e.target.value = W.tab;
    };
  } else bar.innerHTML = tabs.map(t => `<button type="button" class="btn tab${W.tab === t.id ? ' on' : ''}" role="tab" data-tab="${esc(t.id)}"><span aria-hidden="true">${esc(t.icon)}</span> ${esc(t.label)}</button>`).join('');
  if (!mod) loadMenu(menu).then(() => paintTabs(pane, p, menu), () => {});
}
async function loadMenu(name) {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new Error('No such sub-menu');
  const menus = W.menus;
  if (!menus.has(name)) menus.set(name, name === 'openclaw' ? await import('./providers/openclaw.js') : await import(`./providers/${name}.js`));
  return menus.get(name);
}
/** What a sub-menu's page may do: call its provider (through the server), ask the person's OK for a change, tell them
 *  how it went, open the chat with one of the provider's agents. */
/** What a provider's sub-menu reaches it with. A read the provider answers "busy" (503: OpenClaw while it applies a plugin
 *  or settings change; its documented answer is to retry shortly) is asked again a few times; a change never is — it is
 *  the person's to send again (it may have been applied: the provider's base-hash guard and its reply say so). */
const BUSY_RETRY_MS = [500, 1000, 2000, 4000];
function ctxFor(p) {
  const kind = D.kinds.find(k => k.id === p.kind), writes = new Set((kind && kind.menuWrite) || []);
  const call = async (method, params = {}) => {
    for (let i = 0; ; i++) {
      try { return await post('/api/agent-providers/call', { id: p.id, method, params }); }
      catch (e) { if (e.status !== 503 || writes.has(method) || i >= BUSY_RETRY_MS.length) throw e; await new Promise(r => setTimeout(r, BUSY_RETRY_MS[i])); }
    }
  };
  return {
    call,
    access: ['letta','paperclip','nanobot'].includes(p.kind) ? (p.config?.access === 'full' ? 'full' : 'chat')
      : p.config?.access === 'chat' ? 'chat' : 'full',
    defaults: p.kind === 'agent-zero' ? { profile: p.config?.profile, project: p.config?.project, lifetime: p.config?.lifetime, enhanced: p.config?.enhanced || 'off' }
      : ['letta','paperclip'].includes(p.kind) ? {agentId:p.config?.agentId || ''} : undefined,
    gateway: p.status?.gateway, connectionLabel: p.label,
    navigate: tab => { if (W?.sel === p.id) W.el.querySelector(`.ap-tabs [data-tab="${tab}"]`)?.click(); },
    confirm: opts => W?.sel === p.id ? confirmChange(opts) : Promise.resolve(false),
    toast: (m, kind = '') => app.toast?.(m, kind, kind === 'bad' ? 6000 : 3000),
    openChat: async (nativeId, sessionKey = null) => {
      let a = (p.agents || []).find(x => x.nativeId === nativeId);
      if (!a) {
        try {
          const updated = await post('/api/agent-providers/sync', { id: p.id });
          Object.assign(p, updated);
          a = (p.agents || []).find(x => x.nativeId === nativeId);
        } catch { /* give the person a retry below */ }
      }
      if (!a) return app.toast?.('That agent is not in the chat yet: List its agents again on the Connection tab', 'bad');
      if (['openclaw','agent-zero', 'letta', 'paperclip', 'nanobot'].includes(p.kind) && sessionKey) {
        if (!app.chat) return app.toast?.('The chat window is unavailable. Please reload.', 'bad');
        close();
        return app.chat.open(a.id, { session: { nativeKey: sessionKey } });
      }
      let session = null;
      if (sessionKey) { try { session = ((await getJSON(`/api/chat/recent?agent=${a.id}`)).sessions || []).find(x => x.key === sessionKey)?.id || null; } catch { /* its latest */ } }
      close();
      if (app.chat) app.chat.open(a.id, session ? { session } : {}); else bus.emit('openagent', a.id);
    },
  };
}
/** The confirmation of a change: what changes, from what to what (and which need a restart); resolves true on OK. */
/** Shows a change and waits for the person's OK. details: lists to read before agreeing ({ label, items }: what a plugin
 *  declares, say), the first dozen of each shown. */
function confirmChange({ title, rows = [], details = [], note = '', danger = false, yes = '' }) {
  return new Promise(resolve => {
    const box = W.el.querySelector('.ap').appendChild(h(`<div class="ap-confirm" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="ap-confirm-card panel">
      <h3>${esc(title)}</h3>
      <table class="ap-diff"><thead><tr><th>Setting</th><th>Now</th><th>After</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.label)}${r.restart ? ' <span class="tag">restart</span>' : ''}</td>
        <td class="was">${esc(String(r.from ?? ''))}</td><td class="now">${esc(String(r.to ?? ''))}</td></tr>`).join('')}</tbody></table>
      ${details.length ? `<div class="ap-decl">${details.map(d => `<p><b>${esc(d.label)} · ${d.items.length}</b>${esc(d.items.slice(0, 12).join(', '))}${d.items.length > 12 ? ` and ${d.items.length - 12} more` : ''}</p>`).join('')}</div>` : ''}
      ${note ? `<p class="hint">${esc(note)}</p>` : ''}
      <div class="row end"><button type="button" class="btn ap-no">Cancel</button><button type="button" class="btn ${danger ? 'danger' : 'primary'} ap-yes">${esc(yes || (danger ? 'Yes, do it' : 'Save'))}</button></div></div></div>`));
    const done = v => { box.remove(); resolve(v); };
    box.querySelector('.ap-no').onclick = () => done(false);
    box.querySelector('.ap-yes').onclick = () => done(true);
    box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } });
    box.querySelector('.ap-yes').focus();
  });
}
const providerBadge = (kind, status) => `<span class="ap-provider-badge" aria-hidden="true">${providerMark(kind)}<i class="ap-dot ${status}"></i></span>`;
function paintSide() {
  const side = W.el.querySelector('.ap-side');
  const addable = D.kinds.filter(k => k.addable);
  side.innerHTML = `${D.providers.map(p => {
    const s = stateOf(p), k = D.kinds.find(x => x.id === p.kind);
    return `<button type="button" class="ap-prov${W.view === 'provider' && W.sel === p.id ? ' on' : ''}" data-id="${p.id}">
      ${providerBadge(p.kind, STATE[s].cls)}<span class="ap-pl"><b>${esc(p.label)}</b>
      <small>${p.label === k?.label ? '' : esc(k?.label || p.kind) + ' · '}<span data-i18n>${esc(p.enabled ? STATE[s].word : 'Switched off')}</span>${p.agents && p.agents.length ? ` · <span data-i18n>${p.agents.length} agent${p.agents.length === 1 ? '' : 's'}</span>` : ''}</small></span></button>`;
  }).join('')}
    ${D.hapi.length ? `<div class="ap-hapi" role="group" aria-label="Hermes API server (older connection)"><div class="ap-hapi-t">Hermes API server (older connection)</div>${D.hapi.map(q => {
      const s = stateOf(q), n = (q.agents || []).filter(a => !a.hidden).length;
      return `<button type="button" class="ap-prov ap-hapi-row${W.view === 'hapi' && W.hapi === q.id ? ' on' : ''}" data-hapi="${esc(q.id)}">
      ${providerBadge('hermes', STATE[s].cls)}<span class="ap-pl"><b>${esc(q.name || q.id)}</b>
      <small><span data-i18n>Older API server</span> · <span data-i18n>${esc(q.enabled ? STATE[s].word : 'Switched off')}</span>${n ? ` · <span data-i18n>${n} agent${n === 1 ? '' : 's'}</span>` : ''}</small></span></button>`;
    }).join('')}</div>` : ''}
    ${builtins().length ? `<div class="ap-hapi ap-builtin" role="group" aria-label="Built into the office"><div class="ap-hapi-t">Built into the office</div>${builtins().map(q => {
      const hl = healthOf(q), off = q.values && q.values.enabled === false;
      return `<button type="button" class="ap-prov ap-builtin-row${W.view === 'office' && W.office === q.id ? ' on' : ''}" data-builtin="${esc(q.id)}">
      ${providerBadge(q.id, off ? 'off' : hl.cls)}<span class="ap-pl"><b>${esc(q.name || q.id)}</b>
      <small><span data-i18n>${q.id === 'claude-code' ? 'Legacy CLI' : 'Built in'}</span> · <span data-i18n>${esc(off ? 'Switched off' : hl.word)}</span></small></span></button>`;
    }).join('')}</div>` : ''}
    ${addable.length ? `<button type="button" class="btn ap-add${W.view === 'add' ? ' on' : ''}">➕ Add provider</button>` : ''}
    ${!D.providers.length && !addable.length ? '<p class="hint">No agent providers are shared with you yet.</p>' : ''}`;
  const on = side.querySelector('.ap-prov.on, .ap-add.on');
  if (on && side.scrollWidth > side.clientWidth + 1 && getComputedStyle(side).flexDirection === 'row') {
    // (VO) the chosen one in view and clear of a faded edge (64 px, agent-providers.css); only the strip scrolls,
    // never the window behind it; at either end the browser stops it (and that edge has no fade then)
    const s = side.getBoundingClientRect(), r = on.getBoundingClientRect(), pad = 64;
    if (r.left < s.left + pad) side.scrollLeft -= s.left + pad - r.left;
    else if (r.right > s.right - pad) side.scrollLeft += r.right - (s.right - pad);
  }
  edgeHints();
}
/** (VO) The phone's sideways strip of providers fades out at an edge where more of them are hidden, with a small
 *  arrow there that scrolls it (classes more-l / more-r on .ap-main; desktop's column never overflows sideways). */
function edgeHints() {
  if (!W) return;
  const side = W.el.querySelector('.ap-side'), main = W.el.querySelector('.ap-main');
  const row = side.scrollWidth > side.clientWidth + 1;
  main.classList.toggle('more-l', row && side.scrollLeft > 2);
  main.classList.toggle('more-r', row && side.scrollLeft + side.clientWidth < side.scrollWidth - 2);
  main.style.setProperty('--ap-side-h', `${side.offsetHeight}px`);
}

// ------------------------------------------------------------------ (VO) an older Hermes API-server connection
/** Hermes API-server connections (0.7.x) are not the layer's (it speaks only `hermes serve`): they keep working as
 *  before in the office's own chat window; their row of the office's Hermes settings is edited here (Edit). */
function hapiHtml(q) {
  const s = stateOf(q), url = (q.fields && q.fields.apiUrl) || '', agents = (q.agents || []).filter(a => !a.hidden);
  const fix = q.enabled && q.status && q.status.state !== 'connected' ? (q.status.detail || '') : '';
  return `<div class="ap-hapi-page"><span class="ap-kicker ap-platform">${providerMark('hermes')} Hermes API server (older connection)</span><h3>${esc(q.name || q.id)}</h3>
    <p><i class="ap-dot ${STATE[s].cls}" aria-hidden="true"></i> ${esc(q.enabled ? STATE[s].word : 'Switched off')}${url ? ` · <code>${esc(url)}</code>` : ''}</p>
    ${fix ? `<p class="hint bad">${esc(fix)}</p>` : ''}
    <p class="hint">Hermes API server connections keep working as before in the office's own chat window: chat, chats list, approvals and stop.</p>
    <p class="hint">Connect <code>hermes serve</code> (➕ Add provider, Hermes) for the full native window and commands: settings, every approval choice, questions, files and the Bot Desktop.</p>
    ${agents.length ? `<div class="ap-hapi-agents">${agents.map(a => `<div class="ap-hapi-agent"><b>${esc(a.emoji || '')} ${esc(a.name || a.id)}</b>
      <button type="button" class="btn ap-hapi-chat" data-office="${esc(a.id)}">Chat</button></div>`).join('')}</div>` : ''}
    ${auth.can('connections.manage') ? `<div class="row"><button type="button" class="btn ap-hapi-edit"${W.hapiEdit ? ' hidden' : ''}>Edit</button></div><div class="ap-hapi-form"></div>` : ''}
    ${officeFoldHtml('hermes')}</div>`;
}

// ------------------------------------------------------------------ one provider's page
// Setup prerequisites, not promises of provider capabilities or workspace access.
const nativeSetup = {
  nanobot: ['Enable the WebUI and its authenticated WebSocket. Use the address reachable from the office server, not your browser’s localhost. Keep the default client ID unless your gateway restricts it.',
    'Supported documents, images and video. See Assistant for this gateway’s limits. No ZIP or 3D files.'],
  'agent-zero': ['Start Agent Zero, then copy the API key from Settings → External Services. You can leave profile and project blank. The chat lifetime also applies when you resume a chat.',
    'Up to 24 MiB combined per message.'],
  letta: ['For Letta Cloud, keep the server address and enter your project key. Add one agent ID or leave it blank to list the agents available to that key.',
    'Up to four JPEG, PNG or WebP images, 8 MiB combined.'],
  paperclip: ['Use a board operator key and the company UUID. Grant access to agents, chats, comments and run details. Managers use the same board conversations.',
    'Up to ten nonempty files, each under 10 MiB. Requires attachment access.'],
  opencode: ['On the computer with your project, install OpenCode 2, sign in to a model provider there, and start its server with a password: OPENCODE_PASSWORD=… opencode serve --hostname 0.0.0.0 --port 4096',
    'Pictures, PDFs, sound and video go with the message when the chosen model takes them. Any other file is put into the project folder, with full access.'],
  antigravity: ['On the computer with your project, install the Antigravity CLI and sign in once: agy login. An office in Docker reaches this computer’s own over SSH.',
    'Pictures, sound, video and PDFs go with the message, up to 20 MB each. Any other file is put into the office’s own folder on that computer, with full access.'],
};
function deskControls(kind,cfg) {
  const manage = cfg?.access === 'full';
  switch (kind) {
    case 'nanobot': return 'Live replies, chat presets and Stop. ' + (manage ? 'Gateway settings apply to everyone.' : 'Edit the connection to manage the gateway.');
    case 'agent-zero': return cfg?.enhanced === 'on' ? 'Enhanced: live reply snapshots, saved presets and Stop for this turn.' : 'Standard API: existing chat progress only. First-turn updates, presets and Stop need the Agent Zero extension.';
    case 'letta': return 'Live replies and per-message model choice. ' + (manage ? 'If supported, Stop affects every run in the conversation.' : 'Edit the connection to enable approvals, Stop and management.');
    case 'paperclip': return 'Live drafts where the runner shares reply text; otherwise live status. The board confirms the final reply. Stop targets the linked run. ' + (manage ? 'Changing a model affects the entire agent.' : 'Edit the connection to manage agents and tasks.');
    case 'opencode': return 'Live replies, Stop, approvals, questions, models with their thinking levels, and OpenCode’s own commands.';
    case 'antigravity': return 'Live replies, Stop, approvals, questions, models with their thinking levels, permission modes, and Antigravity’s own commands.';
    default: return '';
  }
}
function providerHtml(p) {
  const k = D.kinds.find(x => x.id === p.kind) || { label: p.kind };
  const s = stateOf(p), st = p.status || {}, mgr = p.level === 'manage';
  const card = !p.enabled ? `<div class="ap-card"><b>Switched off.</b> Its agents can't chat until it is switched on again.</div>`
    : s === 'pairing' ? `<div class="ap-card wait"><h4>⏳ Waiting for approval</h4><p>${esc(st.detail || '')}</p>
        ${st.requestId ? `<p class="hint">Approve it in OpenClaw's Control UI → Devices, or on the gateway's machine run:</p>
          <div class="ap-cmd"><code>openclaw devices approve ${esc(st.requestId)}</code><button type="button" class="btn small ap-copy" data-copy="openclaw devices approve ${esc(st.requestId)}">Copy</button></div>` : `<p class="hint">${esc(st.fix || '')}</p>`}
        <p class="hint">It connects by itself as soon as it is approved.</p></div>`
    : s === 'connected' && st.code === 'scope_limited' && k.id === 'mausbot'
      ? '<div class="ap-card wait">This device can chat. To manage the workspace, pair again with full access in MausBot.</div>'
    : s === 'error' ? `<div class="ap-card bad"><h4>⚠️ ${esc(st.detail || st.error || 'Check the connection settings.')}</h4>${st.fix ? `<p>${esc(st.fix)}</p>` : ''}
        ${mgr && /^(repair_needed|not_configured|AUTH_|auth_rejected|unauthorized|signin_needed|bad_credentials|signin_engaged)/.test(st.code || '') ? '<div class="row"><button type="button" class="btn small primary ap-edit">Enter the credentials</button></div>' : ''}
        ${mgr && k.statusActions && st.code && k.statusActions[st.code] ? `<div class="row"><button type="button" class="btn small ap-status-act" data-code="${esc(st.code)}">${esc(k.statusActions[st.code].label)}</button></div>` : ''}</div>`
    : s === 'offline' ? `<div class="ap-card"><h4>Offline</h4><p>${esc(st.detail || st.error || 'Not connected.')}</p>${st.fix ? `<p class="hint">${esc(st.fix)}</p>` : ''}</div>`
    : s === 'connecting' ? '<div class="ap-card"><h4>Connecting…</h4></div>' : '';
  const agents = (p.agents || []).length
    ? `<div class="ap-agents">${p.agents.map(a => `<div class="ap-agent"><span class="ap-av" aria-hidden="true">${esc(a.emoji || '🤖')}</span><span class="ap-an"><b>${esc(a.name)}</b><small>${esc(a.nativeId || '')}</small></span>
        <button type="button" class="btn small primary ap-chat" data-agent="${a.id}"${s === 'connected' ? '' : ' disabled title="Not connected"'}>💬 Chat</button></div>`).join('')}</div>`
    : `<p class="hint">${s === 'connected' ? 'Its agents are being listed…' : 'Its agents appear here once it is connected.'}</p>`;
  const cfg = mgr && p.config ? p.config : null;
  return `<div class="ap-ph"><div><span class="ap-kicker ap-platform">${providerMark(p.kind)} ${esc(k.label)}</span><h3>${esc(p.label)}</h3>
      <span class="ap-pill ${STATE[s].cls}"><i></i>${esc(p.enabled ? (s === 'connected' && st.version ? `Connected · ${k.label} ${st.version}` : STATE[s].word) : 'Switched off')}</span>
      ${k.managerRuns ? '<span class="tag">Manager only</span>' : p.scope === 'installation' ? '<span class="tag">Shared</span>' : '<span class="tag">Only you</span>'}</div>
    ${mgr ? `<div class="ap-acts">${k.verifyReconnect && p.enabled ? '<button type="button" class="btn small ap-test">Test connection</button>' : ''}<button type="button" class="btn small ap-reconnect"${p.enabled ? '' : ' disabled'}>↻ Reconnect</button><button type="button" class="btn small ap-edit">Edit</button>
      <button type="button" class="btn small ap-toggle">${p.enabled ? 'Switch off' : 'Switch on'}</button><button type="button" class="btn small danger ap-remove">Remove</button></div>` : ''}</div>
    ${card}
    ${mgr && k.verifyReconnect && s === 'connected' && st.action === 'test' && st.ok ? '<p role="status" class="hint ap-tested">Connection test passed. No message was sent.</p>' : ''}
    ${mgr && nativeSetup[k.id] && s === 'connected' ? `<p class="hint"><b>Chat controls:</b> ${esc(deskControls(k.id,cfg))}</p>` : ''}
    ${mgr && nativeSetup[k.id] ? `<p class="hint"><b>Files:</b> ${esc(nativeSetup[k.id][1])}</p>` : ''}
    <h4 class="ap-h">Agents</h4>${agents}
    ${mgr && s === 'connected' && p.capabilities?.agents ? '<div class="row"><button type="button" class="btn small ap-sync">List its agents again</button></div>' : ''}
    ${cfg ? `<h4 class="ap-h">Connection</h4>${cfg.mode && labelOf(k, 'mode', cfg.mode) !== cfg.mode ? `<div class="kv2"><span>Where</span><b>${esc(labelOf(k, 'mode', cfg.mode))}</b></div>` : ''}<div class="kv2"><span>${k.id === 'claude-code' ? 'Workspace' : 'Address'}</span><b class="mono">${esc(k.id === 'claude-code' ? (!cfg.access || cfg.access === 'chat' || !cfg.folder ? 'Private workspace' : cfg.folder) : addressOf(cfg, k))}</b></div>
      ${['opencode', 'antigravity'].includes(k.id) ? `<div class="kv2"><span>Project folder</span><b${cfg.folder ? ' class="mono"' : ''}>${esc(cfg.folder || (k.id === 'opencode' ? 'Where its server was started' : 'A folder of its own'))}</b></div>` : ''}
      <div class="kv2"><span>Access</span><b>${esc(labelOf(k, 'access', cfg.access) || (k.managerRuns ? 'Managers only' : 'Provider default'))}</b></div>
      <div class="kv2"><span>Signs in</span><b>${esc(signsIn(k, p, cfg))}</b></div>` : ''}
    ${mgr ? '' : '<p class="hint">Shared with you to chat with its agents. Its owner manages the connection.</p>'}
    <div class="err hidden" role="alert"></div>
    ${mgr ? officeFoldHtml(p.kind) : ''}`;
}
/** How a connection signs in, in words: a provider that pairs devices (k.pairs: OpenClaw) as a paired device or still to
 *  pair; otherwise how its form says it signs in (a token, a username…). */
/** Where a connection reaches its provider, in one line: its address, the SSH machine, or this computer's home folder. */
function addressOf(cfg, k) {
  if (cfg.mode === 'ssh' || (!cfg.url && cfg.host)) return `${cfg.user ? `${cfg.user}@` : ''}${cfg.host || ''}${cfg.port && Number(cfg.port) !== 22 ? `:${cfg.port}` : ''}`;
  if (cfg.url && cfg.mode !== 'local') return cfg.url;
  return cfg.home || (cfg.mode === 'local' ? (k.id !== 'codex' ? 'This computer' : 'Codex\'s own home here (CODEX_HOME, else ~/.codex)') : cfg.url || '');
}
function signsIn(k, p, cfg) {
  if (k.id === 'claude-code') return 'Anthropic API key';
  if (k.id === 'agent-zero') return 'External API · contexts and files';
  if (k.id === 'letta') return 'Native agents · conversations and memory';
  if (k.id === 'paperclip') return 'Board API · company team and agent chats';
  if (k.id === 'nanobot') return 'WebUI secret · short-lived sessions';
  if (k.id === 'opencode') return 'With the server\'s password';
  if (k.id === 'antigravity') return 'With the Google account signed in there, or a Gemini API key';
  if (k.id === 'mausbot') return p.paired ? 'Paired device · revoke in MausBot → Settings → Devices' : 'One-time pairing code';
  if (k.pairs) return p.paired ? 'As a paired device, with its own key' : 'With the gateway\'s token, to pair';
  if (!(k.fields || []).some(f => f.key === 'auth')) return cfg.mode === 'ssh' ? 'With an SSH key, the computer\'s host key checked' : cfg.mode === 'websocket' ? 'With the app server\'s capability token' : cfg.mode === 'local' ? 'As this computer\'s user' : '';
  const how = labelOf(k, 'auth', cfg.auth) || '';
  return cfg.username && cfg.auth === 'password' ? `${how}: ${cfg.username}` : how;
}
const labelOf = (k, key, v) => { const f = (k.fields || []).find(x => x.key === key); return f ? ((f.labels && f.labels[v ?? f.default]) || (v ?? f.default)) : v; };

// ------------------------------------------------------------------ adding and editing
function paintForm(pane) {
  const edit = W.view === 'edit' ? D.providers.find(x => x.id === W.sel) : null;
  const kinds = edit ? [D.kinds.find(k => k.id === edit.kind)].filter(Boolean) : D.kinds.filter(k => k.addable);
  if (!kinds.length) { pane.innerHTML = '<p class="hint">There is nothing you can add.</p>'; return; }
  const k = kinds.find(x => x.id === W.kind) || kinds[0];
  W.kind = k.id;
  const admin = auth.can('connections.manage');
  pane.innerHTML = `<form class="ap-form aform" autocomplete="off">
    <div class="ap-ph"><div><span class="ap-kicker ap-platform">${edit ? providerMark(k.id)+' Edit' : 'Add provider'}</span><h3${edit ? '' : ' data-i18n'}>${edit ? esc(edit.label) : 'Connect an agent platform'}</h3></div></div>
    ${edit ? '' : `<div class="ap-kinds" role="radiogroup" aria-label="Provider">${kinds.map(x => `<button type="button" class="ap-kind${x.id === k.id ? ' on' : ''}" role="radio" aria-checked="${x.id === k.id}" data-kind="${esc(x.id)}">
      ${providerMark(x.id)}<b>${esc(x.label)}</b></button>`).join('')}</div>`}
    ${k.setup ? `<div class="ap-card wait" role="status"><h4>Set up ${esc(k.label)}</h4><p>${esc(k.setup)}</p></div>` : ''}
    ${nativeSetup[k.id] ? `<div class="ap-card ap-setup"><h4>Connect ${esc(k.label)}</h4><p>${esc(nativeSetup[k.id][0])}</p>
      <small class="hint">Saving checks access without sending a chat. Computers on a private network require an administrator and “This installation”.</small></div>` : ''}
    <label>Name<input class="input ap-label" maxlength="60" placeholder="${esc(k.label)}" value="${esc(edit ? edit.label : '')}"></label>
    ${k.managerRuns && !['agent-zero', 'letta', 'paperclip', 'nanobot'].includes(k.id) ? '<input type="hidden" class="ap-scope" value="installation"><small class="hint">Only the connection manager can send messages from this desk.</small>' : !edit && admin ? `<label>For<select class="input ap-scope"><option value="installation">This installation (shared with whom you choose)</option><option value="account">Only me</option></select>
      <small class="hint">A provider on this machine or your local network must be the installation's.</small></label>` : ''}
    ${k.managerRuns && k.connectionKind === 'remote' && k.id !== 'nanobot' ? '<small class="hint">Managers only. This API key may grant access to tools and private work. Connect only a server you trust.</small>' : ''}
    ${k.id === 'nanobot' ? '<small class="hint">One gateway adds one manager-only desk. It shares the assistant’s tools and memory. Connect only your own trusted gateway.</small>' : ''}
    <div class="ap-fields${k.managerRuns ? ' ap-managed-fields' : ''}">${k.setup && !edit ? '' : k.fields.map(f => fieldHtml(f, edit)).join('')}</div>
    <div class="err hidden" role="alert"></div>
    <div class="row end">${edit || D.providers.length ? '<button type="button" class="btn ap-cancel">Cancel</button>' : ''}<button class="btn primary" type="submit"${k.setup && !edit ? ' disabled' : ''}>${edit ? 'Save' : `Connect ${esc(k.label)}`}</button></div>
  </form>`;
  showFields(pane);
  if (k.id === 'mausbot') {
    // Keep the credential out of the ordinary (unsealed) address field, including when pasting a full pairing link.
    const url = pane.querySelector('#apf-url'), code = pane.querySelector('#apf-pairCode');
    pane.querySelector('form').classList.add('ap-mausbot');
    const assign = pair => {
      url.value = pair.url;
      code.value = pair.code;
      code.focus();
    };
    for (const input of [url, code]) input.addEventListener('input', () => {
      const pair = mausPairLink(input.value);
      if (pair) assign(pair);
    });
    for (const input of [url, code]) input.addEventListener('paste', e => {
      const pair = mausPairLink(e.clipboardData?.getData('text/plain'));
      if (!pair) return;
      e.preventDefault();
      assign(pair);
    });
  }
}
export function mausPairLink(value) {
  try {
    const u = new URL(String(value).trim());
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !/^\/pair\/?$/.test(u.pathname) || u.search) return null;
    const code = new URLSearchParams(u.hash.slice(1)).get('code');
    return code ? { url: u.origin, code } : null;
  } catch { return null; }
}
function fieldHtml(f, edit) {
  const v = edit && edit.config ? edit.config[f.key] : undefined, id = `apf-${f.key}`;
  const hint = f.hint ? `<small class="hint">${esc(f.hint)}</small>` : '';
  const show = f.showIf ? ` data-show-if='${esc(JSON.stringify(f.showIf))}'` : '';
  if (f.type === 'secret') {
    const set = edit && edit.secrets && edit.secrets[f.key];
    // (a credential handed off once paired: not needed while the device is paired; typed again, it pairs again)
    const ph = set ? 'Set — leave blank to keep it' : f.handoff && edit && edit.paired ? 'Not needed: it is paired. Type it only to pair again.' : '';
    return `<label class="ap-f"${show}>${esc(f.label)}<input class="input apf" id="${id}" data-key="${esc(f.key)}" data-secret="1" type="password" autocomplete="new-password" spellcheck="false" maxlength="4000" placeholder="${esc(ph)}">${hint}</label>`;
  }
  if (f.type === 'select') {
    return `<label class="ap-f"${show}>${esc(f.label)}<select class="input apf" id="${id}" data-key="${esc(f.key)}">${f.options.map(o => `<option value="${esc(o)}"${(v ?? f.default) === o ? ' selected' : ''}>${esc((f.labels && f.labels[o]) || o)}</option>`).join('')}</select>${hint}</label>`;
  }
  if (f.type === 'boolean') return `<label class="check ap-f"${show}><input class="apf" id="${id}" data-key="${esc(f.key)}" data-bool="1" type="checkbox"${(v ?? f.default) ? ' checked' : ''}> ${esc(f.label)}${hint}</label>`;
  const find = f.type === 'url' && f.key === 'url' && !['agent-zero', 'letta', 'paperclip', 'nanobot'].includes(W.kind) && auth.can('connections.manage') ? '<button type="button" class="btn small ap-find" title="Look for one on this machine">🔎 Find</button>' : '';
  return `<label class="ap-f"${show}>${esc(f.label)}<span class="ap-inrow"><input class="input apf" id="${id}" data-key="${esc(f.key)}" type="${f.type === 'number' ? 'number' : 'text'}" maxlength="500" spellcheck="false" value="${esc(v ?? f.default ?? '')}">${find}</span><span class="ap-found"></span>${hint}</label>`;
}
/** A field shown only with another field's value (showIf: { auth: 'token' }). */
function showFields(root) {
  const val = key => { const el = root.querySelector(`.apf[data-key="${key}"]`); return el ? (el.dataset.bool ? el.checked : el.value) : undefined; };
  for (const el of root.querySelectorAll('[data-show-if]')) {
    let cond = {}; try { cond = JSON.parse(el.dataset.showIf); } catch { /* shown */ }
    el.classList.toggle('hidden', !Object.entries(cond).every(([k, v]) => (Array.isArray(v) ? v.includes(val(k)) : val(k) === v)));
  }
}
function formValues(form) {
  const config = {}, secrets = {};
  for (const el of form.querySelectorAll('.apf')) {
    if (el.closest('.hidden')) continue;
    const key = el.dataset.key;
    if (el.dataset.secret) { if (el.value) secrets[key] = el.value; }
    else if (el.dataset.bool) config[key] = el.checked;
    else if (el.type === 'number') { if (el.value !== '') config[key] = Number(el.value); }
    else config[key] = el.value.trim();
  }
  return { config, secrets };
}

// ------------------------------------------------------------------ what a click does
const err = m => { const e = W && W.el.querySelector('.ap-pane .err'); if (e) { e.textContent = m || ''; e.classList.toggle('hidden', !m); } };
async function onClick(e) {
  if (!W) return;   // (its close button closed it before this click reached the window)
  const t = e.target;
  if (t.closest('.ap-side .ap-prov, .ap-hapi-row, .ap-builtin-row, .ap-tabs [data-tab], .ap-add, .ap-edit') && !leaveDraft()) return;
  const more = t.closest('.ap-more');
  if (more) { const side = W.el.querySelector('.ap-side'); side.scrollBy({ left: (more.classList.contains('l') ? -0.75 : 0.75) * side.clientWidth, behavior: 'smooth' }); return; }
  const hapi = t.closest('.ap-hapi-row');
  if (hapi) { W.view = 'hapi'; W.hapi = hapi.dataset.hapi; W.hapiEdit = false; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  const builtin = t.closest('.ap-builtin-row');
  if (builtin) { W.view = 'office'; W.office = builtin.dataset.builtin; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  if (t.closest('.ap-hapi-edit')) { editHapi(t.closest('.ap-hapi-page')); return; }
  if (t.closest('.os-form, .ap-office-page, .ap-office-fold')) return;   // (the office's settings handle their own clicks)
  const hchat = t.closest('.ap-hapi-chat');
  if (hchat) { close(); window.dispatchEvent(new CustomEvent('vo:open-agent-chat', { detail: { agentId: hchat.dataset.office } })); return; }   // (the office's own window)
  const prov = t.closest('.ap-prov');
  if (prov) { const id = Number(prov.dataset.id); if (id !== W.sel) W.tab = 'connection'; W.sel = id; W.view = 'provider'; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  const tab = t.closest('.ap-tabs [data-tab]');
  if (tab) { W.tab = tab.dataset.tab; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  if (t.closest('.ap-tabbody') && W.tab !== 'connection') return;   // (the sub-menu's page handles its own clicks)
  if (t.closest('.ap-add')) { W.view = 'add'; W.kind = null; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  const kind = t.closest('.ap-kind');
  if (kind) { W.kind = kind.dataset.kind; paintForm(W.el.querySelector('.ap-pane')); return; }
  if (t.closest('.ap-cancel')) { W.view = W.sel !== null ? 'provider' : 'add'; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  const copy = t.closest('.ap-copy');
  if (copy) { copyText(copy.dataset.copy, copy); return; }
  const chat = t.closest('.ap-chat');
  if (chat) { const id = Number(chat.dataset.agent); close(); bus.emit('openagent', id); return; }
  if (t.closest('.ap-find')) { find(t.closest('.ap-f')); return; }
  const use = t.closest('.ap-use');
  if (use) { const input = use.closest('.ap-f').querySelector('.apf'); input.value = use.dataset.url; use.closest('.ap-found').innerHTML = ''; return; }
  const p = D.providers.find(x => x.id === W.sel);
  if (!p) return;
  if (t.closest('.ap-edit')) { W.view = 'edit'; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); return; }
  if (t.closest('.ap-test')) return act(t, () => post('/api/connections/test', { id: p.id }));
  if (t.closest('.ap-reconnect')) return act(t, () => post('/api/agent-providers/reconnect', { id: p.id }));
  if (t.closest('.ap-status-act')) {
    const kind = D.kinds.find(x => x.id === p.kind), a = kind && kind.statusActions && kind.statusActions[t.closest('.ap-status-act').dataset.code];
    if (!a) return;
    if (a.confirm && !(await confirmChange({ title: a.label, note: a.confirm, danger: true, yes: a.label }))) return;
    return act(t, async () => { await post('/api/agent-providers/call', { id: p.id, method: a.method, params: {} }); await post('/api/agent-providers/reconnect', { id: p.id }).catch(() => {}); });
  }
  if (t.closest('.ap-sync')) return act(t, async () => { const v = await post('/api/agent-providers/sync', { id: p.id }); Object.assign(p, v); });
  if (t.closest('.ap-toggle')) return act(t, () => post('/api/connections/update', { id: p.id, enabled: !p.enabled }));
  if (t.closest('.ap-remove')) {
    const k = D.kinds.find(x => x.id === p.kind) || {}, full = p.config && p.config.access !== 'chat';
    return confirmChange({ title: `Remove "${p.label}"?`, rows: [{ label: 'Provider', from: p.label, to: 'removed' }], danger: true,
      note: removeTexts(p, k, full).note }).then(ok => ok && act(t, async () => {
      const r = await post('/api/agent-providers/remove', { id: p.id });
      app.toast?.(removeTexts(p, k, full).toast(r), 'good', 6000);
      W.sel = null;
    }));
  }
}
/** (VO) An older Hermes API-server connection's row, edited on its page; saved or removed, the lists are read again. */
function editHapi(page) {
  const id = W.hapi, host = page.querySelector('.ap-hapi-form');
  W.hapiEdit = true;
  page.querySelector('.ap-hapi-edit').hidden = true;
  host.innerHTML = '<p class="hint">Loading…</p>';
  const done = async word => {
    if (!W) return;
    W.hapiEdit = false;
    if (word) app.toast?.(word === 'Removing' ? 'Removed the Hermes API server connection' : 'Saved', 'good');
    await load().catch(() => {});
    if (!W) return;
    if (!D.hapi.some(q => q.id === id)) { W.view = 'provider'; W.sel = W.sel ?? (D.providers[0] ? D.providers[0].id : null); }
    W.el.querySelector('.ap-pane').innerHTML = ''; paint();
  };
  loadOfficeProviders('hermes').then(rows => {
    if (!W || W.view !== 'hapi' || W.hapi !== id || !host.isConnected) return;
    if (!rows[0]) { host.innerHTML = '<p class="hint bad">The office has no Hermes settings.</p>'; return; }
    renderConnectionRow(host, rows[0], id, officeCtx(), done);
  }, e => { host.innerHTML = `<p class="hint bad">${esc(e.message)}</p>`; W.hapiEdit = false; page.querySelector('.ap-hapi-edit').hidden = false; });
}
async function act(button, fn) {
  if (W.busy) return;
  const win = W, selected = W.sel, view = W.view;
  win.busy = true; button.disabled = true; err('');
  try { await fn(); await load(); if (W === win) paint(); paintDot(); }
  catch (x) {
    // Failed handshakes also change the saved status. Refresh even without a socket.
    if (button.closest('.ap-reconnect, .ap-test')) {
      try { await load(); if (W === win) paint(); paintDot(); } catch { /* show the original failure */ }
    }
    if (W === win && W.sel === selected && W.view === view && !x.quiet) err(x.message);
    button.disabled = false;
  }
  finally { win.busy = false; }
}
function onChange(e) {
  if (e.target.closest('.ap-form')) showFields(e.target.closest('.ap-form'));
}
async function onSubmit(e) {
  const form = e.target.closest('.ap-form');
  if (!form) return;
  e.preventDefault();
  if (W.busy || form.querySelector('[type=submit]')?.disabled) return;
  const { config, secrets } = formValues(form);
  const label = form.querySelector('.ap-label').value.trim();
  const submit = form.querySelector('[type=submit]');
  W.busy = true; submit.disabled = true; err('');
  try {
    let id;
    if (W.view === 'edit') { await post('/api/connections/update', { id: W.sel, label, config, secrets }); id = W.sel; }
    else {
      const scope = form.querySelector('.ap-scope') ? form.querySelector('.ap-scope').value : 'account';
      const c = await post('/api/connections', { kind: W.kind, label, scope, config, secrets });
      id = c.id;
    }
    if (!W) return;   // (closed while it saved)
    W.sel = id; W.view = 'provider';
    await load(); if (!W) return; W.el.querySelector('.ap-pane').innerHTML = ''; paint(); paintDot();
  } catch (x) { if (!x.quiet && W) err(x.message); submit.disabled = false; }
  finally { if (W) W.busy = false; }
}
async function find(field) {
  const out = field.querySelector('.ap-found');
  out.innerHTML = '<small class="hint">Looking…</small>';
  try {
    const r = await post('/api/agent-providers/detect', { kind: W.kind });
    out.innerHTML = r.found.length ? `<small class="hint">Found:</small> ${r.found.map(u => `<button type="button" class="btn small ap-use" data-url="${esc(u)}">${esc(u)}</button>`).join(' ')}`
      : '<small class="hint">None found on this machine. Type its address.</small>';
  } catch (x) { out.innerHTML = `<small class="hint bad">${esc(x.message)}</small>`; }
}
async function copyText(text, b) {
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1600); }
  catch { const code = b.parentElement.querySelector('code'); const r = document.createRange(); r.selectNodeContents(code); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
}
