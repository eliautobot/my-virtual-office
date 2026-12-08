// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// (VO) The office's own provider settings, inside Agent Providers (one place for every provider's settings):
//  - a provider built into the office (Claude Code, OpenCode, Antigravity, any other in its registry): its page;
//  - OpenClaw's and Hermes' office-wide settings (home folder, timeouts, session sync): folded under their connections;
//  - an older Hermes API-server connection: its row of Hermes' list, edited or removed on its own page.
// What is drawn comes from the office's schema (GET /api/provider-settings): sections, fields, labels, help. Saving
// sends only what was changed (POST /api/provider-settings/save); a test checks the form's values, unsaved ones too,
// and saves nothing (POST /api/provider-test). A field marked perConnection belongs to each connection's own page.
import { esc } from '../core/util.js';
import { auth } from '../core/auth.js';

// ------------------------------------------------------------------ the office's settings routes
async function office(url, body) {
  const opts = body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json', ...(auth.csrf ? { 'x-csrf-token': auth.csrf } : {}) }, body: JSON.stringify(body) };
  let r;
  try { r = await fetch(url, { credentials: 'same-origin', ...opts }); } catch { throw new Error('Could not reach the office.'); }
  let j = null; try { j = await r.json(); } catch { /* not JSON */ }
  if (!r.ok || !j || j.ok === false) {
    const e = j && (typeof j.error === 'object' ? (j.error.message || j.error.code) : j.error);
    throw Object.assign(new Error(e || `The request failed (HTTP ${r.status}).`), { status: r.status });
  }
  return j;
}
/** The office's providers and their settings (one of them: id). */
export async function loadOfficeProviders(id = '') {
  const r = await office(`/api/provider-settings${id ? `?providerId=${encodeURIComponent(id)}` : ''}`);
  return Array.isArray(r.providers) ? r.providers : [];
}
export const healthOf = p => {
  const hl = p && p.health;
  if (!hl || typeof hl !== 'object' || hl.pending || !Object.keys(hl).length) return { cls: 'busy', word: 'Checking…', detail: '' };
  return hl.ok ? { cls: 'ok', word: 'Ready', detail: '' } : { cls: 'bad', word: 'Needs attention', detail: hl.error || 'Not ready.' };
};

// ------------------------------------------------------------------ fields
const sectionsOf = p => (p && p.settingsSchema && Array.isArray(p.settingsSchema.sections) ? p.settingsSchema.sections : []);
const fieldsOf = p => sectionsOf(p).flatMap(s => s.fields || []);
const optVal = o => (o && typeof o === 'object' ? String(o.value) : String(o));
const optLabel = o => (o && typeof o === 'object' ? (o.label || o.value) : o);

function inputHtml(f, v, attrs) {
  const req = f.required ? ' required' : '';
  if (f.type === 'boolean') return `<input type="checkbox" ${attrs}${v ? ' checked' : ''}>`;
  if (f.type === 'select') {
    const cur = v === null || v === undefined ? '' : String(v), opts = f.options || [];
    const extra = cur && !opts.some(o => optVal(o) === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)} (current)</option>` : '';
    return `<select class="input" ${attrs}>${extra}${opts.map(o => `<option value="${esc(optVal(o))}"${optVal(o) === cur ? ' selected' : ''}>${esc(optLabel(o))}</option>`).join('')}</select>`;
  }
  if (f.type === 'secret') {
    const set = v && typeof v === 'object' ? !!v.configured : !!v;
    return `<input class="input" type="password" autocomplete="new-password" spellcheck="false" maxlength="4000" ${attrs} placeholder="${esc(set ? 'Saved. Leave blank to keep it' : (f.placeholder || ''))}">`;
  }
  const num = f.type === 'number';
  const lim = ['min', 'max', 'step'].map(k => (f[k] != null ? ` ${k}="${esc(f[k])}"` : '')).join('');
  const ph = f.placeholder || (num && f.default != null ? `Default ${f.default}` : '');
  return `<input class="input" type="${num ? 'number' : 'text'}" spellcheck="false" maxlength="2000"${lim}${req} ${attrs} value="${esc(v ?? '')}" placeholder="${esc(ph)}">`;
}
function fieldHtml(f, v, key) {
  const help = f.help ? `<small class="hint">${esc(f.help)}</small>` : '';
  const attrs = `data-os="${esc(key)}" data-type="${esc(f.type)}"`;
  if (f.type === 'boolean') return `<label class="check os-f">${inputHtml(f, v, attrs)} ${esc(f.label || f.key)}${help}</label>`;
  return `<label class="os-f">${esc(f.label || f.key)}${inputHtml(f, v, attrs)}${help}</label>`;
}
/** A link the schema names: inside this office, or a normal web page. */
function safeHref(raw) {
  const v = String(raw || '').trim();
  if (v.startsWith('/') && !v.startsWith('//')) return v;
  try { const u = new URL(v, location.href); if (u.protocol === 'http:' || u.protocol === 'https:') return u.href; } catch { /* not a link */ }
  return '';
}
function readInput(el) {
  if (el.dataset.type === 'boolean') return el.checked;
  if (el.dataset.type === 'number') { const t = el.value.trim(); return t === '' ? null : Number(t); }
  return el.value;
}
const savedOf = (p, f) => { const v = p.values ? p.values[f.key] : undefined; return v ?? f.default ?? (f.type === 'boolean' ? false : ''); };
const rawOf = el => (el.dataset.type === 'boolean' ? String(el.checked) : el.value);
const rawAll = root => Object.fromEntries([...root.querySelectorAll('[data-os]')].map(el => [el.dataset.os, rawOf(el)]));
/** The changed fields of a form (a secret left blank, a number left blank: unchanged). */
function changed(p, root, forTest) {
  const out = {};
  for (const el of root.querySelectorAll('[data-os]')) {
    const f = fieldsOf(p).find(x => x.key === el.dataset.os);
    if (!f) continue;
    const v = readInput(el);
    if (f.type === 'secret') { if (v) out[f.key] = v; continue; }
    if (f.type === 'number' && (v === null || Number.isNaN(v))) continue;
    const saved = savedOf(p, f);
    if (forTest || String(v) !== String(saved)) out[f.key] = v;
  }
  return out;
}

// ------------------------------------------------------------------ a settings form
/** Draws provider `p`'s office settings into `el`. opts.skipPerConnection: leave out the fields each connection owns;
 *  opts.test: a Test button; opts.onSaved(provider) / opts.onHealth(provider): after a save / a test; ctx: { toast }.
 *  A save never redraws the form: it shows what was saved, and a field typed while the save was on its way keeps what
 *  was typed (the next Save sends it). */
export function renderSettings(el, p, ctx, opts = {}) {
  const may = auth.can('connections.manage');
  const cards = sectionsOf(p).map(s => {
    const fields = (s.fields || []).filter(f => f.type !== 'connection-list' && !(opts.skipPerConnection && f.perConnection));
    const rows = fields.map(f => {
      if (f.type === 'link') { const href = safeHref(f.href); return href ? `<p><a class="btn small" href="${esc(href)}" target="_blank" rel="noopener">${esc(f.actionLabel || f.label || 'Open')}</a></p>` : ''; }
      return fieldHtml(f, savedOf(p, f), f.key);
    }).join('');
    return rows ? `<fieldset class="os-sec"${may ? '' : ' disabled'}><legend>${esc(s.label || s.id)}</legend>${s.description ? `<p class="hint">${esc(s.description)}</p>` : ''}${rows}</fieldset>` : '';
  }).join('');
  if (!cards) { el.innerHTML = '<p class="hint">Nothing to set here.</p>'; return; }
  el.innerHTML = `<form class="os-form" novalidate autocomplete="off">${cards}
    <p class="os-msg hint" role="status" aria-live="polite"></p>
    ${may ? `<div class="row end">${opts.test ? '<button type="button" class="btn os-test">Test connection</button>' : ''}<button type="submit" class="btn primary os-save" disabled>Save</button></div>`
      : '<p class="hint">Only the office\'s owner changes these settings.</p>'}</form>`;
  const form = el.querySelector('form'), msg = form.querySelector('.os-msg'), save = form.querySelector('.os-save');
  const say = (text, kind = '') => { msg.textContent = text || ''; msg.className = `os-msg hint${kind ? ` ${kind}` : ''}`; };
  const dirty = () => { if (save) save.disabled = !Object.keys(changed(p, form)).length; };
  form.addEventListener('input', dirty);
  form.addEventListener('change', dirty);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const values = changed(p, form);
    if (!Object.keys(values).length || save.disabled) return;
    const sent = rawAll(form);
    save.disabled = true; say('Saving…');
    try {
      const r = await office('/api/provider-settings/save', { providerId: p.id, values });
      if (r.provider && r.provider.id === p.id) Object.assign(p, r.provider);
      else p.values = { ...(p.values || {}), ...Object.fromEntries(Object.entries(values).filter(([k]) => fieldsOf(p).find(f => f.key === k)?.type !== 'secret')) };
      // the form shows what was saved; a field typed since Save keeps what was typed
      for (const input of form.querySelectorAll('[data-os]')) {
        const f = fieldsOf(p).find(x => x.key === input.dataset.os);
        if (!f || rawOf(input) !== sent[f.key]) continue;
        if (f.type === 'secret') { if (input.value) { input.value = ''; input.placeholder = 'Saved. Leave blank to keep it'; } continue; }
        const v = savedOf(p, f);
        if (f.type === 'boolean') input.checked = !!v; else input.value = v === null || v === undefined ? '' : String(v);
      }
      say('');
      ctx.toast?.(`${p.name || p.id}: settings saved`, 'good');
      opts.onSaved?.(p);
    } catch (x) { say(x.message, 'bad'); }
    finally { dirty(); }
  });
  form.querySelector('.os-test')?.addEventListener('click', async e => {
    const b = e.currentTarget, edits = Object.keys(changed(p, form)).length > 0;
    b.disabled = true; say(edits ? 'Testing the values in this form (not saved)…' : 'Testing…');
    try {
      const r = await office('/api/provider-test', { providerId: p.id, values: changed(p, form, true), draft: edits });
      say(edits ? (r.draftTested === false ? 'The saved settings work. This office tested those, not your unsaved changes.' : 'It works with the values in this form. Nothing was saved.') : 'It works.', 'good');
      if (!edits) { p.health = { ...r, ok: true }; opts.onHealth?.(p); }
    } catch (x) { say(x.message, 'bad'); }
    finally { b.disabled = false; }
  });
}

// ------------------------------------------------------------------ an older Hermes API-server connection
/** The row `rowId` of Hermes' list of API-server connections (p: the office's Hermes settings), edited in `el`;
 *  done(): after it was saved or removed. The other rows are sent back as they are (their keys stay saved). */
export function renderConnectionRow(el, p, rowId, ctx, done) {
  const f = fieldsOf(p).find(x => x.type === 'connection-list');
  const rows = f && Array.isArray(p.values && p.values[f.key]) ? p.values[f.key] : [];
  const row = rows.find(r => String(r.id) === String(rowId));
  if (!row) { el.innerHTML = '<p class="hint">This connection is no longer in the office\'s settings.</p>'; return; }
  const items = f.itemFields || [];
  const valueOf = c => (c.type === 'secret' ? { configured: !!row[`${c.key}Configured`] } : (row[c.key] ?? c.default ?? (c.type === 'boolean' ? false : '')));
  el.innerHTML = `<form class="os-form" novalidate autocomplete="off"><fieldset class="os-sec"><legend>${esc(f.itemLabel || 'Connection')}</legend>
    ${items.map(c => fieldHtml(c, valueOf(c), c.key)).join('')}</fieldset>
    <p class="os-msg hint" role="status" aria-live="polite"></p>
    <div class="row end"><button type="button" class="btn danger os-remove">Remove</button><button type="button" class="btn os-cancel">Cancel</button><button type="submit" class="btn primary os-save">Save</button></div></form>`;
  const form = el.querySelector('form'), msg = form.querySelector('.os-msg');
  const say = (text, kind = '') => { msg.textContent = text || ''; msg.className = `os-msg hint${kind ? ` ${kind}` : ''}`; };
  // a row as the office takes it: its fields, a secret only when typed, and the id it was saved under (a rename keeps its key)
  const asSent = (r, edits = null) => {
    const out = {};
    for (const c of items) {
      const v = edits && c.key in edits ? edits[c.key] : r[c.key];
      if (v === undefined || (c.type === 'secret' && (v === '' || typeof v === 'object')) || (c.type === 'number' && (v === null || v === '' || Number.isNaN(v)))) continue;
      out[c.key] = v;
    }
    if (r.id !== undefined && r.id !== '') out.originalId = r.id;
    return out;
  };
  const send = async (list, word) => {
    const lock = on => { form.querySelector('fieldset').disabled = on; for (const b of form.querySelectorAll('button')) b.disabled = on; };
    lock(true); say(`${word}…`);
    try { await office('/api/provider-settings/save', { providerId: p.id, values: { [f.key]: list } }); done(word); }
    catch (x) { say(x.message, 'bad'); lock(false); }
  };
  form.addEventListener('submit', e => {
    e.preventDefault();
    const edits = {};
    for (const input of form.querySelectorAll('[data-os]')) edits[input.dataset.os] = readInput(input);
    send(rows.map(r => (r === row ? asSent(r, edits) : asSent(r))), 'Saving');
  });
  form.querySelector('.os-cancel').onclick = () => done(null);
  form.querySelector('.os-remove').onclick = async () => {
    const ok = await ctx.confirm({ title: `Remove "${row.name || row.id}"?`, rows: [{ label: 'Hermes API server connection', from: row.name || row.id, to: 'removed' }],
      note: 'Its agents leave the office; their chats are kept. Hermes itself is not changed.', danger: true, yes: 'Remove' });
    if (ok) send(rows.filter(r => r !== row).map(r => asSent(r)), 'Removing');
  };
}
