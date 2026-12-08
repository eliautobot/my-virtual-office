/* Agent Providers' Hermes and OpenClaw connection forms and status for the setup wizard (setup.html: mountForm,
 * mountStatus); the office itself uses the provider layer's Agent Providers window (Hermes port, design 3.1-3.6).
 * Talks only to the provider layer's /api/agent-providers routes. Secrets never reach this page: the server sends
 * `secrets: {field: true}` flags and this file never puts a secret value into the page, not even one a server
 * sent by mistake (secret keys are blanked by name, see isSecretKey).
 * Public API: window.VOAgentProviders = { load, mountForm, mountStatus }. */
(() => {
  'use strict';
  const API_DEFAULT = '/api/agent-providers';
  const API = API_DEFAULT;
  const STATE_WORDS = { connected: 'Connected', connecting: 'Connecting...', pairing: 'Waiting for approval', error: 'Needs attention', offline: 'Offline', off: 'Switched off' };
  const STATE_CLS = { connected: 'ok', connecting: 'wait', pairing: 'wait', error: 'bad', offline: 'off', off: 'off' };
  const CREDENTIAL_CODES = /^(repair_needed|not_configured|AUTH_|auth_rejected|signin_needed|bad_credentials|signin_engaged|signin_not_engaged)/;
  // Words for a code when the server sent none (the server's detail and fix always win).
  const CODE_TEXTS = {
    signin_not_engaged: { detail: 'This Hermes only accepts its session token on this address.',
      fix: 'Use Session token mode, or start Hermes with a public address and a password.' },
  };
  // Same rule as the server's redaction (mvw-spec 1.9): any key that looks like a credential is never shown.
  const SECRET_KEY = /(^|[._-])(api[_-]?key|key|token|secret|password|passwd|credential|auth[_-]?token|private[_-]?key|client[_-]?secret|cookie|bearer)s?$/i;
  const isSecretKey = key => SECRET_KEY.test(String(key || '')) || /^(apiKey|gatewayToken|tokens)$/.test(String(key || ''));

  const accessField = hint => ({ key: 'access', label: 'Access', type: 'select', options: ['full', 'chat'], default: 'full',
    labels: { full: 'Full access: chat and settings', chat: 'Chat only' }, hint });

  // The form as design 3.3 / 3.4 words it. Server manifests (GET /api/agent-providers `manifests`) win field by field.
  const FALLBACK = {
    'hermes:serve': {
      kind: 'hermes', transport: 'serve', label: 'Hermes', named: true, addable: true, removable: true,
      typeLabel: 'Hermes', typeHint: 'Hermes: connects to `hermes serve`. Every profile becomes an agent, with settings, approvals, questions, files and the Bot Desktop.',
      fields: [
        { key: 'url', label: 'Hermes address', type: 'url', default: 'http://127.0.0.1:9119', required: true, schemes: ['http', 'https'], find: true,
          hint: 'The address `hermes serve` (or `hermes dashboard`) listens on: http://127.0.0.1:9119 by default. From another machine use its address (https:// through a secure proxy).' },
        { key: 'auth', label: 'Sign in with', type: 'select', options: ['token', 'password'], default: 'token', labels: { token: 'Session token', password: 'Username and password' },
          hint: 'A Hermes bound to its own machine takes a session token; one listening beyond it asks for its username and password.' },
        { key: 'token', label: 'Session token', type: 'secret', showIf: { auth: 'token' }, requiredIf: { auth: 'token' }, error: 'Enter the session token.',
          hint: 'Hermes makes a new one every time it starts, unless it is started with a token of your own: HERMES_DASHBOARD_SESSION_TOKEN=<token> hermes serve. Enter the same token here.' },
        { key: 'username', label: 'Username', type: 'text', showIf: { auth: 'password' }, requiredIf: { auth: 'password' }, error: 'Enter the username of Hermes\' sign-in.' },
        { key: 'password', label: 'Password', type: 'secret', showIf: { auth: 'password' }, requiredIf: { auth: 'password' }, unlessSet: 'tokens', handoff: true, error: 'Enter the password.',
          hint: 'Hermes\' own sign-in (HERMES_DASHBOARD_BASIC_AUTH_USERNAME and _PASSWORD). It is used once, to sign in; the office then keeps the sign-in Hermes issues and forgets the password.' },
        accessField('Full access lets Hermes\' settings, the agent\'s files and its Bot Desktop be changed from the office (each change is shown to you first). Chat only never changes them; chat, approvals and questions work the same.'),
      ],
    },
    'hermes:api': {
      kind: 'hermes', transport: 'api', label: 'Hermes API server', legacy: true, named: true, addable: true, removable: true,
      typeLabel: 'Older API server (legacy)', typeHint: 'Older API server (legacy): one profile per API server (/v1/runs), chat and approvals only.',
      fields: [
        { key: 'apiUrl', label: 'API URL', type: 'url', default: '', placeholder: 'http://127.0.0.1:8642', required: true, schemes: ['http', 'https'],
          hint: 'The address of the Hermes API server this agent runs on, for example http://127.0.0.1:8642.' },
        { key: 'apiKey', label: 'API key', type: 'secret', hint: 'The API server\'s key (API_SERVER_KEY), if it has one.' },
        accessField('Full access lets this agent\'s settings be changed from the office (each change is shown to you first). Chat only never changes them; chat and approvals work the same.'),
        { key: 'profile', label: 'Hermes profile', type: 'profile', hint: 'Which Hermes profile this API server runs. Used to avoid showing the same agent twice.' },
      ],
    },
    'openclaw:gateway': {
      kind: 'openclaw', transport: 'gateway', label: 'OpenClaw', named: false, addable: false, removable: false,
      fields: [
        { key: 'url', label: 'Gateway address', type: 'url', default: 'ws://127.0.0.1:18789', required: true, schemes: ['ws', 'wss'],
          hint: 'OpenClaw\'s gateway listens on ws://127.0.0.1:18789 by default. From another machine use its address (wss:// through a secure proxy).' },
        { key: 'token', label: 'Gateway token', type: 'secret',
          hint: 'On the gateway\'s machine: openclaw config get gateway.auth.token. The office keeps it on its server and never shows it to the browser.' },
        accessField('Full access lets OpenClaw\'s settings, agents, automations and the agents\' browser be changed from the office (each change is shown to you first). Chat only never asks for that; chat, approvals and questions work the same.'),
      ],
    },
  };

  const S = { providers: [], manifests: normalizeManifests(null), loaded: false, ok: false, loading: null, kind: 'hermes' };

  // ------------------------------------------------------------------ small helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') el.className = value;
      else if (key === 'dataset') Object.entries(value).forEach(([k, v]) => { el.dataset[k] = String(v); });
      else if (key === 'text') el.textContent = String(value);
      else if (/^on/i.test(key)) continue; // never inline handlers
      else el.setAttribute(key, value === true ? '' : String(value));
      if (key === 'checked') el.checked = true; // the live state, not only the default
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(typeof kid === 'object' ? kid : String(kid));
    return el;
  }
  const btn = (text, act, extra = {}) => h('button', Object.assign({ type: 'button', className: 'ps-button' + (extra.cls ? ' ' + extra.cls : ''), dataset: Object.assign({ act }, extra.data || {}), disabled: extra.disabled, title: extra.title }), text);
  const show = (el, on) => { if (!el) return; if (on) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // A <select>'s value in browsers and in DOM shims without HTMLSelectElement.value.
  function valueOf(el) {
    if (!el) return undefined;
    if (el.tagName === 'SELECT') {
      if (typeof el.value === 'string') return el.value;
      const opts = Array.from(el.querySelectorAll('option'));
      const on = opts.find(o => o.selected === true || o.hasAttribute('selected')) || opts[0];
      return on ? on.getAttribute('value') : '';
    }
    if (el.type === 'checkbox') return !!el.checked;
    return typeof el.value === 'string' ? el.value : (el.getAttribute('value') || '');
  }
  function setSelect(el, value) {
    for (const o of el.querySelectorAll('option')) { const on = o.getAttribute('value') === value; o.selected = on; if (on) o.setAttribute('selected', ''); else o.removeAttribute('selected'); }
    try { el.value = value; } catch (_) { /* shim */ }
  }

  function normalizeField(f, fb) {
    const out = Object.assign({}, fb || {}, f || {});
    if (Array.isArray(out.options) && out.options.some(o => o && typeof o === 'object')) {
      out.labels = Object.assign({}, out.labels || {});
      out.options = out.options.map(o => { if (o && typeof o === 'object') { if (o.label) out.labels[o.value] = o.label; return String(o.value); } return String(o); });
    }
    return out;
  }
  function mergeManifest(server, fb) {
    const out = Object.assign({}, fb || {}, server || {});
    const fbFields = (fb && fb.fields) || [];
    if (server && Array.isArray(server.fields) && server.fields.length) {
      out.fields = server.fields.map(f => normalizeField(f, fbFields.find(x => x.key === f.key)));
    } else out.fields = fbFields.map(f => normalizeField(f));
    return out;
  }
  // Accepts {"hermes:serve": {...}}, {hermes: {serve: {...}}}, {hermes: {transport, ...}} or [{kind, transport, ...}].
  function normalizeManifests(raw) {
    const found = {};
    const put = (m, kind, transport) => { if (m && typeof m === 'object' && kind) found[`${kind}:${transport || m.transport || ''}`] = Object.assign({ kind, transport: transport || m.transport }, m); };
    if (Array.isArray(raw)) raw.forEach(m => put(m, m && m.kind, m && m.transport));
    else if (raw && typeof raw === 'object') {
      for (const [key, m] of Object.entries(raw)) {
        if (!m || typeof m !== 'object') continue;
        if (key.includes(':')) { const [k, t] = key.split(':'); put(m, k, t); }
        else if (m.transport || Array.isArray(m.fields)) put(m, m.kind || key, m.transport);
        else Object.entries(m).forEach(([t, mm]) => put(mm, key, t));
      }
    }
    const out = {};
    for (const key of new Set([...Object.keys(FALLBACK), ...Object.keys(found)])) out[key] = mergeManifest(found[key], FALLBACK[key]);
    return out;
  }

  const manifestOf = p => S.manifests[`${p.kind}:${p.transport}`] || S.manifests[`${p.kind}:`] || FALLBACK[`${p.kind}:${p.transport}`] || { kind: p.kind, transport: p.transport, label: p.kind, fields: [] };
  const fieldsOf = p => (p && p.fields && typeof p.fields === 'object' ? p.fields : (p && (p.values || p.config)) || {});
  // A connection's saved, non-secret value. Secret keys always read as '' here.
  const savedValue = (p, key) => { if (!p || isSecretKey(key)) return undefined; const v = fieldsOf(p)[key]; return v === undefined && key === 'access' ? p.access : v; };
  const secretSet = (p, key) => !!(p && p.secrets && p.secrets[key]);
  const isLegacy = p => p && p.kind === 'hermes' && p.transport === 'api';
  const stateOf = p => { if (!p.enabled) return 'off'; const s = p.status && p.status.state; return s === 'checking' ? 'connecting' : STATE_WORDS[s] && s !== 'off' ? s : 'offline'; };
  const visibleAgents = p => (Array.isArray(p.agents) ? p.agents : []).filter(a => a && !a.hidden);
  const ofKind = () => S.providers.filter(p => p && p.kind === S.kind);

  // ------------------------------------------------------------------ talking to the office server
  function apiError(data, status, layer = false) {
    // `error` is a code (design 2.6); only `message` is meant for people.
    // (the provider layer answers { error: its sentence, code } instead; its router's bare "Not found" says nothing more
    //  than the status does)
    if (data && typeof data.error === 'string' && typeof data.message !== 'string' && (layer || typeof data.code === 'string')) {
      data = { error: data.code || '', message: data.code === 'not_found' && data.error === 'Not found' ? '' : data.error, fix: data.fix, field: data.field };
    }
    // A refusal without a message of its own (a proxy page, a crash) still reads as a plain sentence. (404: the request
    // was not recognised; that alone does not show the office is out of date, so it never says to update it)
    const fallback = status === 404 ? 'The office server did not recognise that request (not found). Reload the page and try again; if it keeps happening, this page and the office server may be from different versions.'
      : status === 403 ? 'The office did not allow that.'
      : status === 409 ? 'That was changed elsewhere meanwhile. Reload and try again.'
      : status >= 500 ? 'The office server ran into a problem. Try again in a moment.'
      : 'The office could not do that. Try again.';
    const err = new Error((data && typeof data.message === 'string' && data.message) || fallback);
    err.code = (data && data.error) || ''; err.fix = (data && data.fix) || ''; err.field = (data && data.field) || ''; err.status = status || 0;
    return err;
  }
  async function call(path, body, opts = {}) {
    const init = { cache: 'no-store', credentials: 'same-origin' };
    if (body !== undefined) Object.assign(init, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {}), body: JSON.stringify(body) });
    let res;
    try { res = await fetch(path, init); } catch (_) { throw apiError({ message: 'The office server is not answering. Check that it is running, then try again.' }); }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.status === 401 && !(data && data.error === 'bad_passcode')) throw apiError({ error: 'signed_out', message: 'Your sign-in to the office has ended. Reload the page to sign in again.' }, 401);
    if (!res.ok || (data && data.ok === false)) {
      const err = apiError(data, res.status, !!opts.layer);
      // Design 3.8: a write that needs the office passcode asks for it once, then retries once. Never otherwise.
      if (err.code === 'reauth_required' && body !== undefined && !opts.retried) {
        if (await askPasscode()) return call(path, body, Object.assign({}, opts, { retried: true }));
      }
      throw err;
    }
    return data || {};
  }

  // ------------------------------------------------------------------ the provider layer
  // GET /api/agent-providers is the layer's ({ providers, kinds, host }; no `manifests`) and it has no
  // /test or /save: Hermes is connected the way Settings > Connections > Add provider does it, POST /api/connections,
  // then the layer's own test of that saved connection (POST /api/connections/test). The layer cannot test values that
  // are not saved. Its POSTs carry the browser session's CSRF token (GET /api/pl/me).
  const isLayerAnswer = data => !!data && Array.isArray(data.kinds) && !('manifests' in data);
  function layerManifests(kinds) {
    const out = {}, base = FALLBACK['hermes:serve'];
    const own = new Map(base.fields.map(f => [f.key, f]));
    for (const k of kinds) {
      if (!k || k.id !== 'hermes') continue;   // (this form is Hermes'; OpenClaw has its own step and card)
      // the layer's fields as it serves them; this page's extras (Find, the accepted schemes, the sentence for an empty
      // field) kept where the layer has the same field
      const fields = (k.fields || []).filter(f => f && f.key && !f.system).map(f => Object.assign({}, own.get(f.key) || {}, f));
      out['hermes:serve'] = Object.assign({}, base, { label: k.label || base.label, addable: k.addable !== false, fields, layer: true });
    }
    return out;
  }
  let layerSession = null;
  function layerMe(fresh = false) {
    if (!layerSession || fresh) layerSession = call('/api/pl/me').catch(err => { layerSession = null; throw err; });
    return layerSession;
  }
  async function layerCall(path, body, opts = {}) {
    const me = await layerMe(!!opts.freshToken);
    try { return await call(path, body, Object.assign({}, opts, { layer: true, headers: me && me.csrf ? { 'X-CSRF-Token': me.csrf } : {} })); }
    catch (err) {
      // (a token gone stale — the session renewed meanwhile — is read again once)
      if (err.code === 'csrf' && !opts.freshToken) return layerCall(path, body, Object.assign({}, opts, { freshToken: true }));
      throw err;
    }
  }
  /** Connects Hermes through the layer: makes the connection, tests it, and keeps it only when it connected (a wizard
   *  has no edit view, so a failed attempt leaves nothing behind and the same form can be sent again). */
  async function connectLayer(form, m, { onSaved } = {}) {
    const errors = validate(form, m, null);
    showErrors(form, errors);
    if (errors.length) { formStatus(form, 'Fix the marked fields first.', 'error'); return null; }
    const values = formValues(form, m), config = {}, secrets = {};
    for (const f of formFields(m)) if (Object.prototype.hasOwnProperty.call(values, f.key)) (f.type === 'secret' ? secrets : config)[f.key] = values[f.key];
    const submit = form.querySelector('[data-act="submit"]');
    if (submit) submit.disabled = true;
    formStatus(form, `Connecting to ${m.label}...`);
    let made = null;
    try {
      const me = await layerMe();
      const scope = Array.isArray(me.caps) && me.caps.includes('connections.manage') ? 'installation' : 'account';
      made = await layerCall('/api/connections', { kind: m.kind, label: formName(form, m), scope, config, secrets });
      const t = await layerCall('/api/connections/test', { id: made.id });
      const r = { id: made.id, kind: m.kind, label: made.label, version: t.version || '', detail: t.detail || '' };
      made = null;   // (it connected: kept)
      clearSecrets(form);
      if (onSaved) await onSaved(r);
      return r;
    } catch (err) {
      let kept = '';
      if (made && made.id) {
        try { await layerCall('/api/connections/remove', { id: made.id }); kept = ' Nothing was kept; correct it and connect again.'; }
        catch (_) { kept = ' The connection was saved but is not working: fix or remove it in Agent Providers (Settings > Connections).'; }
      }
      if (err.field) showErrors(form, [{ key: err.field, message: err.message }]);
      formStatus(form, err.message + kept, 'error', err.fix);
      return null;
    } finally { if (submit) submit.disabled = false; }
  }

  async function load() {
    if (S.loading) return S.loading;
    S.loading = (async () => {
      try {
        const data = await call(API);
        S.layer = isLayerAnswer(data);
        S.providers = Array.isArray(data.providers) ? data.providers.filter(p => p && p.id) : [];
        S.manifests = S.layer ? layerManifests(data.kinds) : normalizeManifests(data.manifests);
        S.ok = true;
      } catch (err) { S.ok = false; throw err; }
      finally { S.loaded = true; S.loading = null; }
      return S.providers;
    })();
    return S.loading;
  }

  // ------------------------------------------------------------------ dialogs and toasts (setup.html has no VOUI)
  function modal({ title, body = [], buttons = [], danger = false, onKey }) {
    return new Promise(resolve => {
      const prev = document.activeElement;
      const titleId = 'ap-modal-title-' + Math.random().toString(36).slice(2, 8);
      const box = h('div', { className: 'ap-modal' + (danger ? ' danger' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
        h('h3', { id: titleId, text: title }), h('div', { className: 'ap-modal-body' }, body),
        h('div', { className: 'ap-modal-err', role: 'alert', hidden: true }),
        h('div', { className: 'ap-modal-actions' }, buttons.map(b => h('button', { type: 'button', className: 'ps-button' + (b.cls ? ' ' + b.cls : ''), dataset: { r: b.value } }, b.label))));
      const back = h('div', { className: 'ap-modal-back' }, box);
      const done = value => { document.removeEventListener('keydown', key, true); back.remove(); try { prev && prev.focus && prev.focus(); } catch (_) {} resolve(value); };
      const api = { box, done, error: text => { const e = box.querySelector('.ap-modal-err'); e.textContent = text || ''; show(e, !!text); } };
      const key = e => { if (e.key === 'Escape') { e.preventDefault(); done(undefined); } else if (onKey) onKey(e, api); };
      back.addEventListener('click', async e => {
        if (e.target === back) return done(undefined);
        const b = e.target.closest && e.target.closest('[data-r]');
        if (!b || !box.contains(b)) return;
        const spec = buttons.find(x => x.value === b.dataset.r);
        if (spec && spec.run) { b.disabled = true; try { const r = await spec.run(api); if (r !== false) done(r === undefined ? spec.value : r); } finally { b.disabled = false; } }
        else done(b.dataset.r);
      });
      document.addEventListener('keydown', key, true);
      document.body.append(back);
      const first = box.querySelector('input, select') || box.querySelector('.ps-button.primary, .ps-button.danger') || box.querySelector('button');
      try { first && first.focus && first.focus(); } catch (_) {}
    });
  }
  async function askPasscode() {
    const input = h('input', { type: 'password', className: 'ap-input', autocomplete: 'current-password', 'aria-label': 'Office passcode', maxlength: '200' });
    const r = await modal({ title: 'Confirm the office passcode', body: [h('p', { text: 'Changing the agent platform needs your office passcode.' }), input],
      buttons: [{ label: 'Cancel', value: 'no' }, { label: 'Confirm', value: 'yes', cls: 'primary', run: async ui => {
        try { await call('/api/access/confirm', { passcode: valueOf(input) }, { retried: true }); return 'yes'; }
        catch (err) { ui.error(err.code === 'bad_passcode' ? 'That passcode is not right.' : err.message); return false; }
      } }],
      onKey: (e, ui) => { if (e.key === 'Enter') { e.preventDefault(); ui.box.querySelector('[data-r="yes"]').click(); } } });
    input.value = '';
    return r === 'yes';
  }
  function toast(text, kind = 'ok') {
    let el = document.querySelector('.ap-toast');
    if (!el) { el = h('div', { className: 'ap-toast', role: 'status', 'aria-live': 'polite' }); document.body.append(el); }
    el.textContent = text; el.className = 'ap-toast ' + kind; show(el, true);
    clearTimeout(toast.t); toast.t = setTimeout(() => show(el, false), 4500);
  }

  const limitedOf = p => stateOf(p) === 'connected' && (p.status || {}).code === 'scope_limited';
  function pillText(p) {
    const s = stateOf(p), st = p.status || {};
    if (limitedOf(p)) return 'Connected · limited access';
    if (s === 'connected' && st.version && !isLegacy(p)) return `Connected · ${manifestOf(p).label} ${st.version}`;
    return STATE_WORDS[s];
  }

  function statusCard(p) {
    const s = stateOf(p), st = p.status || {};
    const legacy = p.legacy || {};
    if (isLegacy(p) && legacy.replacedBy) {
      const to = S.providers.find(x => x.id === legacy.replacedBy);
      return h('div', { className: 'ap-card' }, h('h4', { text: 'Switched to the full Hermes connection' }),
        h('p', { text: `Its agent now chats through "${(to && to.name) || legacy.replacedBy}"${legacy.profile ? ` (profile ${legacy.profile})` : ''}. This older connection stays switched off.` }),
        h('div', { className: 'ap-row-btns' }, btn('Switch back', 'switch-back', { data: { id: p.id } })));
    }
    if (s === 'off') return h('div', { className: 'ap-card' }, h('b', { text: 'Switched off.' }), ' Its agents cannot chat until it is switched on again.');
    if (s === 'pairing') return h('div', { className: 'ap-card wait' }, h('h4', { text: 'Waiting for approval' }), st.lead || st.detail ? h('p', { text: st.lead || st.detail }) : null,
      st.requestId ? h('div', { className: 'ap-cmd' }, h('code', { text: `openclaw devices approve ${st.requestId}` }), btn('Copy', 'copy', { data: { copy: `openclaw devices approve ${st.requestId}` } })) : (st.fix ? h('p', { className: 'ap-hint', text: st.fix }) : null),
      h('p', { className: 'ap-hint', text: 'It connects by itself as soon as it is approved.' }));
    const known = CODE_TEXTS[st.code] || {};
    if (s === 'error') return h('div', { className: 'ap-card bad' }, h('h4', { text: st.detail || known.detail || 'Something needs your attention.' }),
      st.fix || known.fix ? h('p', { className: 'ap-hint', text: st.fix || known.fix }) : null,
      CREDENTIAL_CODES.test(st.code || '') ? h('div', { className: 'ap-row-btns' }, btn('Enter the credentials', 'edit', { cls: 'primary' })) : null);
    if (s === 'offline') return h('div', { className: 'ap-card' }, h('h4', { text: 'Offline' }), h('p', { text: st.detail || 'Not connected.' }), st.fix ? h('p', { className: 'ap-hint', text: st.fix }) : null);
    if (s === 'connecting') return h('div', { className: 'ap-card wait' }, h('h4', { text: 'Connecting...' }));
    if (s === 'connected' && st.code === 'scope_limited') return h('div', { className: 'ap-card wait' }, h('h4', { text: st.detail || 'Connected with limited access.' }),
      st.fix ? h('p', { className: 'ap-hint', text: st.fix }) : null);
    return null;
  }

  function buildForm(m, edit, { types = [], prefill = null, embedded = false, skipLabel = '', noTest = false } = {}) {
    const pre = prefill || {};
    const form = h('form', { className: 'ap-form', novalidate: true, autocomplete: 'off', dataset: { manifest: `${m.kind}:${m.transport}` } });
    if (!embedded) form.append(h('div', { className: 'ap-head' }, h('div', {}, h('span', { className: 'ap-kicker', text: edit ? 'Edit' : 'Add a connection' }),
      h('h3', { className: 'ap-title', text: edit ? (edit.name || edit.id) : (m.kind === 'openclaw' ? 'Connect OpenClaw' : 'Connect an agent platform') }))));
    if (types.length > 1) {
      form.append(h('div', { className: 'ap-f' }, h('span', { className: 'ap-label', text: 'Connection type' }),
        h('div', { className: 'ap-types', role: 'radiogroup', 'aria-label': 'Connection type' }, types.map(k => {
          const tm = S.manifests[k] || FALLBACK[k], on = k === `${m.kind}:${m.transport}`;
          return h('label', { className: 'ap-type' + (on ? ' on' : '') }, h('input', { type: 'radio', name: 'ap-type', value: k, checked: on, dataset: { act: 'type' } }),
            h('span', {}, h('b', { text: tm.typeLabel || tm.label }), (tm.typeHint || tm.description) ? h('small', { text: tm.typeHint || tm.description }) : null));
        }))));
    }
    const nameField = nameFieldOf(m);
    if (nameField) {
      const name = edit ? (edit.name || '') : (pre.name || '');
      form.append(h('label', { className: 'ap-f', dataset: { key: 'name' } }, h('span', { className: 'ap-label', text: nameField.label || 'Name' }),
        h('input', { className: 'ap-input apf', type: 'text', maxlength: String(nameField.maxLength || 60), placeholder: nameField.placeholder || m.label || 'Hermes', value: name, dataset: { key: 'name', kind: 'name' } }),
        h('small', { className: 'ap-ferr', role: 'alert', hidden: true })));
    }
    for (const f of formFields(m)) form.append(fieldRow(f, m, edit, pre));
    form.append(h('div', { className: 'ap-form-status', role: 'status', 'aria-live': 'polite' }));
    const isAdd = !edit;
    form.append(h('div', { className: 'ap-form-actions' },
      noTest ? null : btn('Test', 'test'),
      h('button', { type: 'submit', className: 'ps-button primary', dataset: { act: 'submit' } }, isAdd ? `Connect ${m.kind === 'openclaw' ? 'OpenClaw' : (m.legacy ? 'API server' : 'Hermes')}` : 'Save'),
      embedded ? (skipLabel ? h('button', { type: 'button', className: 'ap-link', dataset: { act: 'skip' } }, skipLabel) : null)
        : (edit || ofKind().length ? btn('Cancel', 'cancel') : null)));
    return form;
  }

  // The Name field (a manifest field or, without one, the built-in rule) is sent as the top-level `name`.
  function nameFieldOf(m) {
    const f = (m.fields || []).find(x => x.key === 'name');
    return f || (m.named !== false ? { key: 'name', label: 'Name', maxLength: 60 } : null);
  }
  // Fields the person fills in: never `system` ones (the server keeps those itself), never the name.
  const formFields = m => (m.fields || []).filter(f => f && f.key && f.key !== 'name' && !f.system);

  function fieldRow(f, m, edit, pre) {
    const wrap = h('label', { className: 'ap-f', dataset: { key: f.key, showIf: f.showIf ? JSON.stringify(f.showIf) : undefined } });
    wrap.append(h('span', { className: 'ap-label', text: f.label || f.key }));
    const saved = edit ? savedValue(edit, f.key) : undefined;
    const initial = saved ?? (pre[f.key] !== undefined && !isSecretKey(f.key) ? pre[f.key] : f.default);
    let input;
    if (f.type === 'secret' || isSecretKey(f.key)) {
      let ph = '';
      const openclawOwn = edit && ((edit.secrets && edit.secrets[f.key] === 'openclaw') || (edit.kind === 'openclaw' && f.key === 'token' && edit.tokenSource === 'openclaw'));
      if (openclawOwn) ph = f.fromOpenClawPlaceholder || 'Read from OpenClaw\'s own settings';
      else if (f.handoff && edit && f.unlessSet && secretSet(edit, f.unlessSet)) ph = f.handoffPlaceholder || 'Not needed: signed in. Type it only to sign in again.';
      else if (secretSet(edit, f.key)) ph = 'Set: leave blank to keep it';
      // Never a value attribute: the page does not know any secret and never shows one.
      input = h('input', { className: 'ap-input apf', type: 'password', autocomplete: 'new-password', spellcheck: 'false', maxlength: '4000', placeholder: ph, dataset: { key: f.key, kind: 'secret' } });
    } else if (f.type === 'select') {
      const value = String(initial ?? '');
      const options = (f.options || []).slice();
      if (value && !options.includes(value)) options.push(value);
      input = h('select', { className: 'ap-input apf', dataset: { key: f.key, kind: 'select' } }, options.map(o => h('option', { value: o, selected: o === value }, (f.labels && f.labels[o]) || o)));
    } else if (f.type === 'profile' || (m.legacy && f.key === 'profile')) {
      const serve = S.providers.find(p => p.kind === 'hermes' && p.transport === 'serve' && profilesOf(p).length);
      const value = String(initial ?? '');
      if (serve) {
        const options = [''].concat(profilesOf(serve));
        if (value && !options.includes(value)) options.push(value);
        input = h('select', { className: 'ap-input apf', dataset: { key: f.key, kind: 'select' } }, options.map(o => h('option', { value: o, selected: o === value }, o || 'Not set')));
      } else input = h('input', { className: 'ap-input apf', type: 'text', maxlength: '80', spellcheck: 'false', placeholder: 'default', value, dataset: { key: f.key, kind: 'text' } });
    } else if (f.type === 'boolean') {
      input = h('input', { className: 'apf', type: 'checkbox', checked: !!initial, dataset: { key: f.key, kind: 'bool' } });
    } else {
      input = h('input', { className: 'ap-input apf', type: f.type === 'number' ? 'number' : 'text', inputmode: f.type === 'url' ? 'url' : undefined, maxlength: String(f.maxLength || 500), spellcheck: 'false',
        placeholder: f.placeholder || '', value: initial ?? '', dataset: { key: f.key, kind: f.type === 'number' ? 'number' : (f.type === 'url' ? 'url' : 'text') } });
    }
    if ((f.find || f.button === 'find') && f.type === 'url') wrap.append(h('span', { className: 'ap-inrow' }, input, btn('Find', 'find', { title: 'Look for Hermes on the usual addresses' })), h('div', { className: 'ap-found' }));
    else wrap.append(input);
    if (f.hint) wrap.append(h('small', { className: 'ap-hint', text: f.hint }));
    wrap.append(h('small', { className: 'ap-ferr', role: 'alert', hidden: true }));
    return wrap;
  }

  const profilesOf = p => Array.from(new Set([].concat(Array.isArray(p.profiles) ? p.profiles.map(x => (x && x.name) || x) : [],
    (Array.isArray(p.agents) ? p.agents : []).map(a => a && a.nativeId)).filter(x => typeof x === 'string' && x)));

  function formInput(form, key) { return form && form.querySelector(`.apf[data-key="${key}"]`); }
  function showFields(form) {
    if (!form) return;
    for (const el of form.querySelectorAll('[data-show-if]')) {
      let cond = {};
      try { cond = JSON.parse(el.dataset.showIf); } catch (_) { cond = {}; }
      show(el, Object.entries(cond).every(([k, v]) => valueOf(formInput(form, k)) === v));
    }
  }
  const fieldShown = (form, f) => { const wrap = form.querySelector(`.ap-f[data-key="${f.key}"]`); return !!wrap && !wrap.hasAttribute('hidden'); };
  const condMet = (form, cond) => !!cond && Object.entries(cond).every(([k, v]) => valueOf(formInput(form, k)) === v);

  function urlError(f) {
    const schemes = Array.isArray(f.schemes) && f.schemes.length ? f.schemes : (/^wss?:/.test(f.default || '') ? ['ws', 'wss'] : ['http', 'https']);
    return { schemes, message: f.formatError || f.error || `The address starts with ${schemes[0]}:// or ${schemes[1] || schemes[0]}://.` };
  }
  /** The form's errors as [{key, message}] (design 3.3 / 3.4 texts). */
  function validate(form, m, edit) {
    const errors = [];
    const name = formInput(form, 'name'), nameField = nameFieldOf(m) || {};
    if (name && valueOf(name).trim().length > (nameField.maxLength || 60)) errors.push({ key: 'name', message: nameField.error || 'Give the connection a name of up to 60 characters.' });
    for (const f of formFields(m)) {
      if (!fieldShown(form, f)) continue;
      const v = String(valueOf(formInput(form, f.key)) ?? '').trim();
      const required = f.required || condMet(form, f.requiredIf);
      if (f.type === 'url') {
        const { schemes, message } = urlError(f);
        if ((required || v) && !new RegExp(`^(${schemes.join('|')})://[^\\s/?#]+`, 'i').test(v)) errors.push({ key: f.key, message });
        continue;
      }
      if (!required || v) continue;
      if (f.type === 'secret' || isSecretKey(f.key)) {
        if (secretSet(edit, f.key) || (f.unlessSet && secretSet(edit, f.unlessSet))) continue;
      }
      errors.push({ key: f.key, message: f.error || `Enter the ${String(f.label || f.key).toLowerCase()}.` });
    }
    return errors;
  }
  function showErrors(form, errors) {
    for (const el of form.querySelectorAll('.ap-ferr')) { el.textContent = ''; show(el, false); }
    for (const el of form.querySelectorAll('.apf[aria-invalid]')) el.removeAttribute('aria-invalid');
    for (const e of errors) {
      const wrap = form.querySelector(`.ap-f[data-key="${e.key}"]`);
      const box = wrap && wrap.querySelector('.ap-ferr');
      if (box) { box.textContent = e.message; show(box, true); }
      const input = formInput(form, e.key);
      if (input) input.setAttribute('aria-invalid', 'true');
    }
    const first = errors[0] && formInput(form, errors[0].key);
    try { first && first.focus && first.focus(); } catch (_) {}
  }
  function formStatus(form, text, kind = '', fix = '') {
    const el = form.querySelector('.ap-form-status');
    if (!el) return;
    el.className = 'ap-form-status' + (kind ? ' ' + kind : '');
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.replaceChildren(text ? h('span', { text }) : '', fix ? h('small', { className: 'ap-hint', text: fix }) : '');
  }
  /** Values to send: shown fields only, secrets only when typed (blank = keep). */
  function formValues(form, m) {
    const values = {};
    for (const f of formFields(m)) {
      if (!fieldShown(form, f)) continue;
      const input = formInput(form, f.key);
      if (!input) continue;
      const kind = input.dataset.kind, v = valueOf(input);
      if (kind === 'secret') { if (v) values[f.key] = v; }
      else if (kind === 'bool') values[f.key] = !!v;
      else if (kind === 'number') { if (String(v).trim() !== '') values[f.key] = Number(v); }
      else values[f.key] = String(v ?? '').trim();
    }
    return values;
  }
  function formName(form, m) { const f = nameFieldOf(m) || {}, el = formInput(form, 'name'), fallback = f.default || f.placeholder || m.label || ''; return el ? (valueOf(el).trim() || fallback) : fallback; }
  function clearSecrets(form) { for (const el of form.querySelectorAll('.apf[data-kind="secret"]')) el.value = ''; }

  async function find(form) {
    const wrap = form.querySelector('.ap-f[data-key="url"]');
    const out = wrap && wrap.querySelector('.ap-found');
    if (!out) return;
    out.replaceChildren(h('small', { className: 'ap-hint', text: 'Looking for Hermes...' }));
    try {
      const r = S.layer ? await layerCall(API + '/detect', { kind: 'hermes' }) : await call(API + '/detect', { kind: 'hermes' });
      // (the layer finds addresses alone; the office's own path adds the version and whether it asks for a sign-in)
      const found = (Array.isArray(r.found) ? r.found : []).map(x => (typeof x === 'string' ? { url: x } : x)).filter(x => x && typeof x.url === 'string');
      if (!found.length) { out.replaceChildren(h('small', { className: 'ap-hint', text: 'No Hermes answered on the usual addresses. Type its address.' })); return; }
      out.replaceChildren(...found.map(x => h('div', { className: 'ap-found-row' },
        h('span', { className: 'mono', text: x.url }), h('small', { text: [x.version ? 'Hermes ' + x.version : '', x.authRequired ? 'asks for a username and password' : ''].filter(Boolean).join(', ') }),
        btn('Use', 'use-found', { data: { url: x.url, auth: typeof x.authRequired === 'boolean' ? (x.authRequired ? 'password' : 'token') : '' } }))));
    } catch (err) { out.replaceChildren(h('small', { className: 'ap-ferr', text: err.message })); }
  }

  /** The Add form alone (setup wizard): mountForm(el, {kind:'hermes', transport:'serve', onDone, onSkip, skipLabel}). */
  function mountForm(el, { kind = 'hermes', transport = 'serve', onDone, onSkip, skipLabel = 'Skip' } = {}) {
    const key = `${kind}:${transport}`;
    const m = S.manifests[key] || FALLBACK[key];
    // (Connect makes and tests the connection in the provider layer; it has no Test of unsaved values)
    const form = buildForm(m, null, { embedded: true, skipLabel: onSkip ? skipLabel : '', noTest: true });
    el.replaceChildren(form);
    showFields(form);
    form.addEventListener('change', () => showFields(form));
    form.addEventListener('input', () => showFields(form));
    form.addEventListener('submit', e => e.preventDefault());
    form.addEventListener('click', async e => {
      const t = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!t) return;
      e.preventDefault();
      if (t.dataset.act === 'skip') { if (onSkip) onSkip(); return; }
      if (t.dataset.act === 'find') return find(form);
      if (t.dataset.act === 'use-found') { const url = formInput(form, 'url'); if (url) url.value = t.dataset.url; const auth = formInput(form, 'auth'); if (auth && t.dataset.auth) setSelect(auth, t.dataset.auth); showFields(form); return; }
      if (t.dataset.act === 'submit') {
        const onSaved = async r => { formStatus(form, 'Connected. It may take a moment to show its agents.', 'ok'); if (onDone) onDone(r); };
        await connectLayer(form, m, { onSaved });
      }
    });
    return form;
  }

  /** One provider's connection alone (setup wizard, layer on): its state pill, the same card as the page (the
   *  `openclaw devices approve` command with Copy while it waits for approval), its agents and a link to Agent
   *  Providers. Asks again while it is connecting or waiting for approval (every 3 s, at most 15 minutes).
   *  mountStatus(el, {kind:'openclaw', onChange(row|null, error)}) -> {refresh, stop}. */
  const KIND_LABELS = { openclaw: 'OpenClaw', hermes: 'Hermes' };
  function mountStatus(el, { kind = 'openclaw', onChange } = {}) {
    let timer = null, stopped = false;
    const until = Date.now() + 15 * 60 * 1000;
    const link = () => h('a', { className: 'ap-status-link', href: `/?agent-providers=${encodeURIComponent(kind)}`, target: '_blank', rel: 'noopener', text: 'Open Agent Providers' });
    const draw = (p, err) => {
      if (err) return el.replaceChildren(h('div', { className: 'ap-card bad' }, h('h4', { text: err.message || 'Agent Providers is not answering.' }), err.fix ? h('p', { className: 'ap-hint', text: err.fix }) : null, h('p', {}, link())));
      if (!p) return el.replaceChildren(h('div', { className: 'ap-card' }, h('h4', { text: 'No OpenClaw connection yet' }),
        h('p', { className: 'ap-hint', text: 'Enter the gateway token and press Connect, or add the connection in Agent Providers.' }), h('p', {}, link())));
      const s = stateOf(p), n = visibleAgents(p).length, st = p.status || {};
      // (the layer's rows name no transport: the kind's own label, never its id)
      const pill = s === 'connected' && st.version && !limitedOf(p) ? `Connected · ${KIND_LABELS[p.kind] || p.kind} ${st.version}` : pillText(p);
      el.replaceChildren(h('div', { className: 'ap-status' },
        h('div', { className: 'ap-tags' }, h('b', { text: p.name || p.label || p.id }), ' ', h('span', { className: 'ap-pill ' + (limitedOf(p) ? 'wait' : STATE_CLS[s]) }, h('i'), pill)),
        statusCard(p),
        s === 'connected' ? h('p', { className: 'ap-hint', text: n ? `${plural(n, 'agent', 'agents')} connected.` : 'Its agents are being listed...' }) : null,
        h('p', {}, link())));
    };
    async function tick() {
      timer = null;
      if (stopped) return;
      let rows = null, err = null;
      try { rows = await load(); } catch (e) { err = e; }
      if (stopped) return;
      const p = rows ? rows.find(r => r && r.kind === kind && !isLegacy(r)) || null : null;
      draw(p, err);
      if (onChange) onChange(p, err);
      const s = p ? stateOf(p) : '';
      if ((s === 'connecting' || s === 'pairing' || (s === 'connected' && !visibleAgents(p).length)) && Date.now() < until) timer = setTimeout(tick, 3000);
    }
    el.addEventListener('click', async e => {
      const t = e.target && e.target.closest ? e.target.closest('[data-act="copy"]') : null;
      if (!t) return;
      e.preventDefault();
      try { await navigator.clipboard.writeText(t.dataset.copy); toast('Copied.'); } catch (_) { toast('Select the command and copy it.', 'error'); }
    });
    tick();
    return {
      refresh() { if (timer) clearTimeout(timer); timer = null; stopped = false; return tick(); },
      stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
    };
  }

  window.VOAgentProviders = { load, mountForm, mountStatus };

})();
