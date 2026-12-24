// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Choosing voices (docs/features/CHAT.md §9.4), on the server's voice (§9.3):
// - Settings → Voice: the account's own listening (who hears it, its language) and speaking (its agents' default voice,
//   the speed, the browser's voice), with a preview; its voice minutes; adding its own voice service (a 'voice'
//   connection); for administrators the installation's voice services and
//   limits (the voice.* settings) and today's use.
// - Agent Studio → Brain → "Its voice": the agent's own voice — one of the voices of whichever service speaks for it
//   (2026-10-08: every agent a voice of its own; one is picked for it until one is chosen), or a service of its own,
//   the speed, or the browser's voice — with a preview; only for whoever manages the agent (the server checks).
// What may be chosen comes from the server (GET /api/voice/options); nothing about a service is decided here.
import { tHtml } from '../core/i18n.js';
import { PATIENCE } from './voice-core.js';
import { policy, savePolicy, validLimit } from './office-voice-policy.js';
import { auth } from '../core/auth.js';
import { getJSON, post } from '../core/net.js';
import { esc } from '../core/util.js';
import { can, options, forget, forgetPauses, speak, unlock, Player, browserSay, voicesReady, VoiceFail } from './voice.js';

const LANGS = [['', 'Automatic'], ['en', 'English'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'],
  ['pt', 'Portuguese'], ['pt-BR', 'Portuguese (Brazil)'], ['nl', 'Dutch'], ['pl', 'Polish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['he', 'Hebrew'],
  ['hi', 'Hindi'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['sv', 'Swedish'], ['el', 'Greek'], ['id', 'Indonesian'], ['vi', 'Vietnamese']];
const player = new Player();
/** How loud a preview playing here is now (0: none) — the Agent Studio shows it at the agent's throat. */
export const previewLevel = () => (player.busy ? Math.max(0.04, player.level()) : 0);
const minutes = s => Math.floor((Number(s) || 0) / 60);

/** The <option>s of a voice-service choice: automatic, the browser's own, then each service that can do `what`. */
function serviceOptions(o, what, cur, autoText) {
  const sel = v => (String(cur ?? 'auto') === v ? ' selected' : '');
  const list = (o.services || []).filter(s => s[what]);
  return `<option value="auto"${sel('auto')}>${esc(autoText)}</option><option value="browser"${sel('browser')}>The browser's own (free${what === 'listen' ? '; Chrome and Edge send it to Google' : ''})</option>
    ${list.map(s => `<option value="${s.id}"${sel(String(s.id))}>${esc(s.label)} — ${esc(s.mine ? `your own ${s.service}` : s.installation ? `the office's (${s.service})` : `shared (${s.service})`)}</option>`).join('')}`;
}
/** (the office) GET /api/voice/settings' values as My Virtual World's settings list (path, value, values). */
const officeSettings = v => [
  { path: 'voice.enabled', value: v.enabled !== false }, { path: 'voice.listenConnection', value: v.listenConnection || '' }, { path: 'voice.speakConnection', value: v.speakConnection || '' },
  { path: 'voice.perMinute', value: v.perMinute, values: ['20', '40', '60', '120', '240'] }, { path: 'voice.dailyUsd', value: v.dailyUsd, values: ['1', '5', '20', '100', '500', '0'] }];
/** (the office) its own question dialog, never the browser's confirm. */
const ask = text => (window.VOUI?.confirm ? Promise.resolve(window.VOUI.confirm({ title: 'Remove the voice service', body: text, okLabel: 'Remove', danger: true })) : Promise.resolve(window.confirm(text)));
/** The world's service for this (its name as the administrators gave it), or null. */
const platformOf = (o, what) => (o.services || []).find(s => s.id === o.installation?.[`${what}Id`]) || null;
const toChoice = v => (v === 'auto' ? null : v === 'browser' ? 'browser' : Number(v));
const describe = (d, what) => (!d ? '' : d.source === 'browser' ? (what === 'listen' ? 'the browser listens' : 'the browser\'s own voice') : `${d.service?.label || 'a voice service'}${d.voice ? ` (${d.voice})` : ''}`);
const REASON = { none: 'no voice service is set up', voice_daily: 'today\'s limit was reached', choice: 'your choice' };

/** A service's voices for a <select> (the service's own list, kept a few minutes by the server). */
async function voiceOptions(sel, connection, cur, fallback, first = null) {
  sel.innerHTML = '<option value="">Loading the voices…</option>'; sel.disabled = true;
  let list = [];
  try { list = (await getJSON(`/api/voice/voices?connection=${connection}`)).voices || []; } catch (e) { sel.innerHTML = `<option value="">Its usual voice (${esc(e.message)})</option>`; sel.disabled = false; return; }
  if (cur && !list.some(v => v.id === cur)) list.unshift({ id: cur, label: cur });
  if (first !== null) { sel.innerHTML = groupedVoices(list, cur, first); sel.disabled = false; return; }
  sel.innerHTML = `<option value="">Its usual voice${fallback ? ` (${esc(fallback)})` : ''}</option>${list.map(v => `<option value="${esc(v.id)}"${v.id === cur ? ' selected' : ''}>${esc(v.label || v.id)}${v.lang ? ` · ${esc(v.lang)}` : ''}${v.gender ? ` · ${esc(v.gender)}` : ''}</option>`).join('')}`;
  sel.disabled = false;
}
/** A service's voices as <option>s under their language (when the service says), after a first option of its own. */
function groupedVoices(list, cur, first) {
  const groups = new Map();
  for (const v of list) { const k = v.lang || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(v); }
  const opt = v => `<option value="${esc(v.id)}"${v.id === cur ? ' selected' : ''}>${esc(v.label || v.id)}</option>`;
  const name = k => { try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(k) || k; } catch { return k; } };
  return first + (groups.size > 1 ? [...groups].map(([k, vs]) => (k ? `<optgroup label="${esc(name(k))}">${vs.map(opt).join('')}</optgroup>` : vs.map(opt).join(''))).join('') : list.map(opt).join(''));
}
/** The browser's voices for a <select>. */
async function browserVoiceOptions(sel, cur) {
  const list = await voicesReady();
  sel.innerHTML = `<option value="">This device's default</option>${list.map(v => `<option value="${esc(v.name)}"${v.name === cur ? ' selected' : ''}>${esc(v.name)} · ${esc(v.lang)}</option>`).join('')}`;
  if (cur && !list.some(v => v.name === cur)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}" selected>${esc(cur)} (not on this device)</option>`);
}

/** Plays a preview: a service and voice named outright, or whatever speaks for `agent` (or the account) now. */
async function preview(out, { service, voice, speed, browserVoice, agent, text }) {
  unlock({ synth: true });
  player.stop();
  const stage = out.closest('.ah-voice-layout')?.querySelector('.ah-sound');
  const play = async data => {
    stage?.classList.add('is-playing');
    try { await player.play(data); }
    finally { stage?.classList.remove('is-playing'); }
  };
  out.textContent = 'Fetching…';
  try {
    if (service === 'browser') {
      if (!can.synth()) throw new Error('This browser can\'t speak');
      out.textContent = 'The browser\'s voice…';
      await play({ text, browserVoice, rate: speed });
      out.textContent = '';
      return;
    }
    const body = typeof service === 'number' ? { connection: service, voice: voice || '', speed, text, plain: true } : { ...(agent ? { agent } : {}), text, plain: true };
    const r = await speak(body);
    if (r.browser) { out.textContent = `${r.note || 'The browser\'s own voice'}`; await play({ text: r.text, browserVoice: r.browserVoice || browserVoice, rate: speed }); return; }
    out.textContent = '▶ Playing';
    await play(r);
    out.textContent = '';
  } catch (e) { out.textContent = e instanceof VoiceFail || e.message ? `✗ ${e.message}` : '✗ It couldn\'t speak'; }
}

// ------------------------------------------------------------------------------------------------ Settings → Voice
export async function voiceTab(d, body, app) {
  body.innerHTML = '<p class="hint">Loading…</p>';
  const err = m => { const e = d.q('.err'); e.textContent = m || ''; e.classList.toggle('hidden', !m); };
  let o, conns = [], kinds = [], adm = null;
  // (the office: its owners manage the office's voice — settings.secrets; My Virtual World: freewill.admin)
  const admin = auth.can('settings.secrets'), mayAdd = auth.can('connections.use'), manager = auth.can('connections.manage');
  const load = async () => {
    forget();
    const [a, c, p, s, ov] = await Promise.all([options(null, true), mayAdd ? getJSON('/api/connections') : null, mayAdd ? getJSON('/api/providers') : null,
      admin ? getJSON('/api/voice/settings') : null, admin ? getJSON('/api/voice/overview') : null]);
    o = a; conns = (c?.connections || []).filter(x => x.kind === 'voice'); kinds = p?.kinds || [];
    adm = admin ? { settings: officeSettings(s.values), overview: ov } : null;
  };
  try { await load(); } catch (e) { body.innerHTML = `<p class="hint">Couldn't read the voice settings: ${esc(e.message)}</p>`; return; }
  const kind = kinds.find(k => k.id === 'voice'), provs = kind?.providers || {};
  const form = { provider: 'openai', open: false };

  function render() {
    const p = o.prefs, sp = p.speak, li = p.listen;
    const mine = conns.filter(c => c.level === 'manage');
    body.innerHTML = `<div class="aform vs">
      <div class="tier-head">🎙️ Listening — your voice to text</div>
      <p class="hint">For 🎤 dictation and 🎧 voice mode in the chat. Now: <b${o.listen?.source === 'browser' ? ' data-i18n' : ''}>${esc(describe(o.listen, 'listen'))}</b>${o.listen.reason && o.listen.reason !== 'choice' ? ` (${esc(REASON[o.listen.reason] || o.listen.reason)})` : ''}.</p>
      <label>Who listens<span class="row"><select class="input vs-listen">${serviceOptions(o, 'listen', li.connection, `Automatic — ${platformOf(o, 'listen') ? `the office's (${platformOf(o, 'listen').label})` : 'the browser'}`)}</select></span></label>
      <label>The language you speak<span class="row"><select class="input vs-lang">${LANGS.map(([v, t]) => `<option value="${v}"${(li.language || '') === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></span></label>
      ${can.recognize() ? '' : '<p class="hint warn">This browser has no speech recognition of its own: choose a voice service to dictate and talk here (Chrome, Edge and Safari have one).</p>'}
      <div class="tier-head">🔊 Speaking — your agents' voice</div>
      <p class="hint">For 🔊 read aloud and 🎧 voice mode. An agent with a voice of its own (Agent Studio → Voice) speaks with it; the others with this. Now: <b${o.speak?.source === 'browser' ? ' data-i18n' : ''}>${esc(describe(o.speak, 'speak'))}</b>${o.speak.reason && o.speak.reason !== 'choice' ? ` (${esc(REASON[o.speak.reason] || o.speak.reason)})` : ''}.</p>
      <label>Who speaks<span class="row"><select class="input vs-speak">${serviceOptions(o, 'speak', sp.connection, `Automatic — ${platformOf(o, 'speak') ? `the office's (${platformOf(o, 'speak').label})` : 'the browser\'s own voice'}`)}</select></span></label>
      <label class="vs-voice-l${typeof sp.connection === 'number' ? '' : ' hidden'}">Its voice<span class="row"><select class="input vs-voice"></select></span></label>
      <label class="check"><input type="checkbox" class="vs-unique"${sp.unique === false ? '' : ' checked'}> Every agent its own voice — one is picked for each (its character's, none the same while there are enough); change it in its Agent Studio</label>
      <label>Speed<span class="row"><input type="range" class="vs-speed" min="0.5" max="2" step="0.05" value="${sp.speed || 1}" aria-label="Speed"><b class="vs-speed-v">${(sp.speed || 1).toFixed(2).replace(/0$/, '')}×</b></span></label>
      ${can.synth() ? `<label>The browser's own voice (when the browser speaks)<span class="row"><select class="input vs-bvoice"><option>Loading…</option></select></span></label>` : '<p class="hint">This browser can\'t speak by itself: with no voice service, answers are shown, not read.</p>'}
      <fieldset><legend>Speech behavior on this device</legend>
      ${Object.entries({controls:'Enable voice controls and playback',dictate:'Show dictation',read:'Enable Read Aloud (whole selected message)',live:'Enable live conversation',barge:'Interrupt by speaking (requires a listening service; headphones recommended). Tap to interrupt is always available.',ambient:'Hear nearby agents in the office, even without their chat open'}).map(([k,label])=>`<label class="check"><input type="checkbox" data-behavior="${k}"${policy()[k]?' checked':''}> ${label}</label>`).join('')}
      <label>When nearby agents reply<span class="row"><select class="input vs-ambient-mode">
        <option value="queue">Hear agents one at a time</option>
        <option value="overlap"${policy().overlap?' selected':''}>Let agents speak over each other</option>
      </select></span></label>
      <p class="hint">With overlap on, each agent starts when their audio is ready. The same agent still finishes one reply before starting another. Browser-only voices share one speaker and play one at a time.</p>
      <label>Live Voice: pause before sending <select class="input vs-patience">${Object.entries(PATIENCE).map(([k,ms])=>`<option value="${k}"${policy().patience===k?' selected':''}>${k[0].toUpperCase()+k.slice(1)} — ${ms/1000} s</option>`).join('')}</select></label>
      <p class="hint">The blue bar fills while you pause. Keep talking to continue the same message, or tap the listening badge to send now.</p>
      <label class="check"><input type="checkbox" data-behavior="smart"${policy().smart?' checked':''}> Wait longer for unfinished thoughts</label>
      <p class="hint">With a listening service, this can use extra transcription during pauses. Only the finished message goes to the agent.</p>
      <label class="check"><input type="checkbox" data-behavior="learn"${policy().learn?' checked':''}> Learn my usual pauses on this device</label>
      <button type="button" class="btn small vs-reset-pauses">Forget learned pauses</button>
      <label>Maximum characters per nearby reply <input class="input vs-ambient-limit" type="number" min="0" step="1" value="${policy().limit}"></label>
      <p class="hint">0 = no cutoff. Applies only to nearby speech, not Read Aloud or live conversations. Pan toward an agent to hear them. Turn nearby speech off to stop it.</p></fieldset>
      <label class="check"><input type="checkbox" class="vs-auto"${p.autoRead ? ' checked' : ''}> Read every answer aloud as it ends (in the chat window; 🔊 under an answer stops it)</label>
      <div class="row"><button type="button" class="btn small vs-try">▶ Hear it</button><span class="hint vs-try-out" aria-live="polite"></span></div>
      ${mayAdd ? `<div class="tier-head">🔌 Voice services</div>
        <p class="hint">Add any: OpenAI, OpenRouter, ElevenLabs, Groq, Google Cloud, Deepgram, xAI, Qwen, any OpenAI-compatible server (Kokoro, Speaches, LocalAI…) or a Whisper server on this network. Its key stays sealed on the office\'s server and is never shown again.</p>
        ${mine.length ? `<div class="conn-list">${mine.map(c => `<div class="conn" data-id="${c.id}"><div class="conn-head"><span class="dot ${!c.status ? 'idle' : c.status.ok ? 'ok' : 'bad'}" aria-hidden="true"></span><b>${esc(c.label)}</b>
          <span class="tag">${esc(provs[c.config?.provider]?.label || c.config?.provider || '')}</span><span class="tag">${c.scope === 'installation' ? 'Shared' : 'Yours'}</span>${c.enabled ? '' : '<span class="tag">Off</span>'}</div>
          ${c.status && !c.status.ok && c.status.error ? `<div class="hint">${esc(c.status.error)}</div>` : ''}
          ${modelsHtml(c)}
          <div class="row wrap"><button type="button" class="btn small vs-c-test">Test</button><button type="button" class="btn small danger vs-c-del">Remove</button></div><div class="hint vs-c-out hidden" aria-live="polite"></div></div>`).join('')}</div>` : ''}
        <details class="vs-add"${form.open ? ' open' : ''}><summary>➕ Add a voice service</summary><form class="aform vs-form" autocomplete="off">
          <label>Service<span class="row"><select class="input vs-f-prov">${Object.entries(provs).map(([k, v]) => `<option value="${k}"${form.provider === k ? ' selected' : ''}>${esc(v.label)}</option>`).join('')}</select></span></label>
          <p class="hint vs-f-hint"></p>
          <label><span class="vs-f-key-l">API key</span><input class="input mono vs-f-key" type="password" autocomplete="new-password" spellcheck="false" maxlength="4000" placeholder="paste it — it is never shown again"></label>
          <label class="vs-f-url-l">${manager ? 'Address (https, or http for a server on this network)' : 'Address (https)'}<input class="input mono vs-f-url" maxlength="300" spellcheck="false" placeholder="https://my-voice-server.example.com/v1"></label>
          <label class="vs-f-does-l">What it does<span class="row"><select class="input vs-f-does"><option value="both">Listens and speaks</option><option value="speak">Speaks only (text to speech, like Kokoro)</option><option value="listen">Listens only (speech to text, like Whisper)</option></select></span></label>
          <label>Name<input class="input vs-f-label" maxlength="60" placeholder="My voice"></label>
          <details><summary class="hint">Models and voice (optional: each service has good defaults)</summary>
            <label>Speaking model<input class="input mono vs-f-sm" maxlength="200" spellcheck="false"></label>
            <label>Voice<input class="input mono vs-f-voice" maxlength="200" spellcheck="false"></label>
            <label>Listening model<input class="input mono vs-f-lm" maxlength="200" spellcheck="false"></label></details>
          ${manager ? '<label>For<span class="row"><select class="input vs-f-scope"><option value="account">Only me</option><option value="installation">Everyone here (to choose as the office\'s voice below)</option></select></span></label>' : ''}
          <label class="check"><input type="checkbox" class="vs-f-use" checked> Use it to listen and speak for me</label>
          <div class="row end"><button type="submit" class="btn primary">🔌 Add and test it</button></div><p class="hint vs-f-out" aria-live="polite"></p></form></details>` : ''}
      ${adm ? adminHtml() : ''}</div>`;
    wire();
  }

  /** (the office) A service's models — picked from its own list where it has one, or typed — and a new key. */
  function modelsHtml(c) {
    const v = provs[c.config?.provider] || {}, speaks = c.voice ? c.voice.speak : v.speak, listens = c.voice ? c.voice.listen : v.listen;
    const key = c.config?.provider !== 'whisper';
    return `<details class="vs-c-models"><summary class="hint">Models${key ? ' and key' : ''}</summary><form class="aform vs-c-mform" autocomplete="off">
      ${speaks ? `<label>Speaking model<input class="input mono vs-c-sm" list="vs-dl-s-${c.id}" maxlength="200" spellcheck="false" value="${esc(c.config?.speakModel || '')}" placeholder="${esc(v.speakModel || 'its usual one')}"><datalist id="vs-dl-s-${c.id}"></datalist></label>` : ''}
      ${listens ? `<label>Listening model<input class="input mono vs-c-lm" list="vs-dl-l-${c.id}" maxlength="200" spellcheck="false" value="${esc(c.config?.listenModel || '')}" placeholder="${esc(v.listenModel || 'its usual one')}"><datalist id="vs-dl-l-${c.id}"></datalist></label>` : ''}
      ${key ? '<label>New API key (empty: keep the one it has)<input class="input mono vs-c-key" type="password" autocomplete="new-password" spellcheck="false" maxlength="4000"></label>' : ''}
      <p class="hint vs-c-mhint">Its models are asked from the service…</p>
      <div class="row end"><button type="submit" class="btn small primary">Save</button></div></form></details>`;
  }

  function adminHtml() {
    const S = p => adm.settings.find(x => x.path === p), ov = adm.overview;
    const inst = conns.filter(c => c.scope === 'installation' && c.enabled);
    const pick = (cls, path, what) => `<select class="input ${cls}"><option value="">None (the browser's own)</option>${inst.filter(c => (c.voice ? c.voice[what] : provs[c.config?.provider]?.[what])).map(c => `<option value="${c.id}"${String(S(path)?.value || '') === String(c.id) ? ' selected' : ''}>${esc(c.label)} (${esc(provs[c.config?.provider]?.label || '')})</option>`).join('')}</select>`;
    const on = S('voice.enabled')?.value !== false;
    const sel = (cls, path, fmt = x => x) => { const s = S(path); return `<select class="input ${cls}">${s.values.map(v => `<option value="${v}"${String(v) === String(s.value) ? ' selected' : ''}>${fmt(v)}</option>`).join('')}</select>`; };
    return `<div class="tier-head">🏢 The office's voice — everyone without their own</div>
      <p class="hint">One service listens and one speaks for everyone who hasn't chosen their own (people chatting with your agents through a shared link too). Add services above with For: Everyone here.</p>
      <p><span class="tag${on ? ' set' : ''}">${on ? 'On' : 'Off'}</span> <span class="tag">Listens: ${esc(ov.installation.listen || 'the browser')}</span> <span class="tag">Speaks: ${esc(ov.installation.speak || 'the browser')}</span></p>
      <div class="row wrap"><button type="button" class="btn small${on ? '' : ' primary'} vs-a-switch">${on ? 'Switch the office\'s voice off' : 'Switch the office\'s voice on'}</button></div>
      <label>The service that listens (speech to text)<span class="row">${pick('vs-a-listen', 'voice.listenConnection', 'listen')}</span></label>
      <label>The service that speaks (text to speech)<span class="row">${pick('vs-a-speak', 'voice.speakConnection', 'speak')}</span></label>
      <label>Most voice requests one account makes in a minute<span class="row">${sel('vs-a-min', 'voice.perMinute')}</span></label>
      <label>Most the office's voice spends in a day (US$)<span class="row">${sel('vs-a-day', 'voice.dailyUsd', x => (x === '0' ? 'No limit' : `$${x}`))}</span></label>
      <div class="tier-head">Today (UTC)</div>
      <div class="kv"><span class="k">Requests</span><span>${ov.calls} · ${ov.cached} replayed · ${ov.failed} failed</span>
        <span class="k">Talked and heard</span><span>${minutes(ov.seconds)} min ${Math.round(ov.seconds % 60)} s</span>
        <span class="k">Cost</span><span>$${(ov.micro / 1e6).toFixed(ov.micro < 1e6 ? 4 : 2)} of $${(ov.dailyLimitMicro / 1e6).toFixed(0)}</span>
        <span class="k">The browser instead</span><span>${ov.browser}</span>
        <span class="k">Now</span><span>${ov.inFlight} in progress${ov.waiting ? ` · ${ov.waiting} waiting` : ''}</span></div>
      <div class="row"><button type="button" class="btn small vs-a-refresh">Refresh</button></div>`;
  }

  function wire() {
    const q = s => body.querySelector(s);
    const save = async (patch, msg) => {
      err('');
      try { o.prefs = await post('/api/voice/prefs', patch); forget(); app?.toast?.(msg, 'good'); o = await options(null, true); render(); }
      catch (e) { if (!e.quiet) err(e.message); }
    };
    q('.vs-listen').onchange = e => save({ listen: { connection: toChoice(e.target.value) } }, 'Listening saved');
    q('.vs-lang').onchange = e => save({ listen: { language: e.target.value } }, 'Language saved');
    q('.vs-speak').onchange = e => save({ speak: { connection: toChoice(e.target.value), voice: '' } }, 'Speaking saved');
    for(const input of body.querySelectorAll('[data-behavior]'))input.onchange=()=>{try{savePolicy(input.dataset.behavior,input.checked);}catch(e){input.checked=policy()[input.dataset.behavior];err(e.message);}};
    const mode=q('.vs-ambient-mode');
    mode.disabled=!policy().controls||!policy().ambient;
    for(const k of ['ambient','controls']) body.querySelector('[data-behavior="'+k+'"]').addEventListener('change',()=>{mode.disabled=!policy().controls||!policy().ambient;});
    mode.onchange=()=>{try{savePolicy('overlap',mode.value==='overlap');err('');}catch(e){mode.value=policy().overlap?'overlap':'queue';err(e.message);}};
    q('.vs-reset-pauses').onclick=()=>{forgetPauses();app?.toast?.('Learned pauses cleared on this device');};
    q('.vs-patience').onchange=e=>{try{savePolicy('patience',e.target.value);err('');}catch(x){e.target.value=policy().patience;err(x.message);}};
    q('.vs-ambient-limit').onchange=e=>{const n=e.target.valueAsNumber;try{if(!validLimit(n))throw Error('Enter a whole number, or 0 for no cutoff.');savePolicy('limit',n);err('');}catch(x){err(x.message);e.target.value=policy().limit;}};
    q('.vs-auto').onchange = e => save({ autoRead: e.target.checked }, e.target.checked ? 'Answers are read aloud as they end' : 'Answers are no longer read aloud by themselves');
    q('.vs-unique').onchange = e => save({ speak: { unique: e.target.checked } }, e.target.checked ? 'Every agent speaks with its own voice' : 'Your agents speak with your voice');
    const sp = o.prefs.speak;
    if (typeof sp.connection === 'number') { const v = q('.vs-voice'); voiceOptions(v, sp.connection, sp.voice, o.services.find(s => s.id === sp.connection)?.voice); v.onchange = () => save({ speak: { voice: v.value } }, 'Voice saved'); }
    const sr = q('.vs-speed'), sv = q('.vs-speed-v');
    let st = null;
    sr.oninput = () => { sv.textContent = `${Number(sr.value).toFixed(2).replace(/0$/, '')}×`; clearTimeout(st); st = setTimeout(() => save({ speak: { speed: Number(sr.value) } }, 'Speed saved'), 600); };
    const bv = q('.vs-bvoice');
    if (bv) { browserVoiceOptions(bv, o.prefs.browserVoice); bv.onchange = () => save({ browserVoice: bv.value }, 'The browser\'s voice saved'); }
    q('.vs-try').onclick = () => preview(q('.vs-try-out'), { service: toChoice(q('.vs-speak').value) ?? 'auto', voice: q('.vs-voice')?.value || sp.voice, speed: Number(sr.value), browserVoice: bv?.value || '',
      text: 'Hi! This is how your agents sound when they read aloud and talk with you.' });
    // your own services
    body.querySelectorAll('.vs .conn').forEach(el => {
      const id = Number(el.dataset.id), out = el.querySelector('.vs-c-out');
      el.querySelector('.vs-c-test').onclick = async () => {
        out.classList.remove('hidden'); out.textContent = 'Testing…';
        try { const r = await post('/api/connections/test', { id }); out.textContent = r.ok === false ? `✗ ${r.error || 'Not working'}` : `✓ ${r.detail || 'Working'}`; } catch (e) { out.textContent = `✗ ${e.message}`; }
      };
      const md = el.querySelector('.vs-c-models');
      if (md) {
        md.ontoggle = async () => {
          if (!md.open || md.dataset.asked) return;
          md.dataset.asked = '1';
          const h = md.querySelector('.vs-c-mhint');
          try {
            const r = await getJSON(`/api/voice/models?connection=${id}`);
            const fill = (dl, list) => { if (dl) dl.innerHTML = list.map(m => `<option value="${esc(m)}"></option>`).join(''); };
            fill(md.querySelector(`#vs-dl-s-${id}`), r.speak || []); fill(md.querySelector(`#vs-dl-l-${id}`), r.listen || []);
            const n = (r.speak || []).length + (r.listen || []).length;
            h.textContent = n ? 'Pick one of its models (start typing), or type any model name it takes.' : 'It names no models: type any model name it takes, or leave it empty for its usual one.';
          } catch (e) { h.textContent = `Its models could not be listed (${e.message}): type any model name it takes.`; }
        };
        md.querySelector('.vs-c-mform').onsubmit = async e => {
          e.preventDefault();
          const config = {}, sm = md.querySelector('.vs-c-sm'), lm = md.querySelector('.vs-c-lm'), k = md.querySelector('.vs-c-key');
          if (sm) config.speakModel = sm.value.trim(); if (lm) config.listenModel = lm.value.trim();
          const body = { id, config, ...(k && k.value.trim() ? { secrets: { apiKey: k.value.trim() } } : {}) };
          try { await post('/api/connections/update', body); forget(); app?.toast?.('Saved', 'good'); await load(); render(); } catch (x) { if (!x.quiet) err(x.message); }
        };
      }
      el.querySelector('.vs-c-del').onclick = async () => {
        if (!(await ask('Remove this voice service? Whatever used it goes back to automatic.'))) return;
        try { await post('/api/connections/remove', { id }); await load(); render(); } catch (e) { if (!e.quiet) err(e.message); }
      };
    });
    const f = q('.vs-form');
    if (f) {
      const prov = f.querySelector('.vs-f-prov');
      const hint = () => {
        const v = provs[prov.value] || {}, own = prov.value === 'custom', whisper = prov.value === 'whisper';
        f.querySelector('.vs-f-hint').innerHTML = whisper ? 'A Whisper server on this network that answers POST /transcribe — the office\'s own speech-to-text helper (whisper-server.py, port 8087). It only listens.'
          : own ? `A server with OpenAI's audio API (Kokoro, Speaches, vLLM, LocalAI…): its address ends in /v1; say below what it does${manager ? '' : '. Yours must be a public https address'}`
          : `${v.speak && v.listen ? 'Listens and speaks' : v.speak ? 'Speaks only' : 'Listens only'}${v.voice ? ` · its usual voice: ${esc(v.voice)}` : ''}${v.docs ? ` · <a href="${esc(v.docs)}" target="_blank" rel="noopener">its documentation</a>` : ''}`;
        f.querySelector('.vs-f-url-l').classList.toggle('hidden', !(own || whisper || prov.value === 'qwen'));
        // (a server of one's own: what it does, and maybe no key; an administrator's may be on this network)
        f.querySelector('.vs-f-does-l').classList.toggle('hidden', !own);
        f.querySelector('.vs-f-key-l').textContent = own || whisper ? 'API key (leave it empty if the server has none)' : 'API key';
        f.querySelector('.vs-f-url').placeholder = whisper ? 'http://127.0.0.1:8087' : prov.value === 'qwen' ? 'https://dashscope-intl.aliyuncs.com (your region\'s address)' : manager ? 'https://… or http://my-pc:8880/v1' : 'https://my-voice-server.example.com/v1';
        f.querySelector('.vs-f-label').placeholder = `My ${v.label || 'voice'}`;
        form.provider = prov.value;
      };
      prov.onchange = hint; hint();
      q('.vs-add').ontoggle = e => { form.open = e.target.open; };
      f.onsubmit = async e => {
        e.preventDefault(); err('');
        const out = f.querySelector('.vs-f-out'), key = f.querySelector('.vs-f-key').value.trim(), v = provs[prov.value] || {};
        if (!key && prov.value !== 'custom' && prov.value !== 'whisper') { out.textContent = 'Paste the API key from the service.'; return; }
        const config = { provider: prov.value };
        for (const [cls, k] of [['.vs-f-url', 'baseUrl'], ['.vs-f-sm', 'speakModel'], ['.vs-f-voice', 'voice'], ['.vs-f-lm', 'listenModel']]) { const x = f.querySelector(cls).value.trim(); if (x) config[k] = x; }
        if (prov.value === 'custom') config.does = f.querySelector('.vs-f-does').value;
        const speaks = !!v.speak && (config.does || 'both') !== 'listen', listens = !!v.listen && (config.does || 'both') !== 'speak';
        const label = f.querySelector('.vs-f-label').value.trim() || `My ${v.label || 'voice'}`;
        const scope = f.querySelector('.vs-f-scope')?.value || 'account';
        out.textContent = 'Adding…';
        let id;
        try { id = (await post('/api/connections', { kind: 'voice', label, scope, config, secrets: key ? { apiKey: key } : {} })).id; }
        catch (x) { out.textContent = `✗ ${x.message}`; return; }
        out.textContent = 'Testing it (it says "Hello." and hears half a second of silence)…';
        let ok = false;
        try { const r = await post('/api/connections/test', { id }); ok = r.ok !== false; out.textContent = ok ? `✓ ${r.detail || 'It works'}` : `✗ ${r.error || 'It doesn\'t work yet'}${r.fix ? ` — ${r.fix}` : ''}`; }
        catch (x) { out.textContent = `✗ ${x.message}`; }
        if (ok && f.querySelector('.vs-f-use').checked) {   // (the office: a service for everyone here is its owner's to use too)
          try { await post('/api/voice/prefs', { ...(listens ? { listen: { connection: id } } : {}), ...(speaks ? { speak: { connection: id, voice: '' } } : {}) }); } catch (x) { err(x.message); }
        }
        form.open = !ok;
        await load(); render();
        app?.toast?.(ok ? `${label} added${f.querySelector('.vs-f-use')?.checked ? ` — it ${listens && speaks ? 'listens and speaks' : speaks ? 'speaks' : 'listens'} for you now` : ''}` : `${label} added, but its test failed`, ok ? 'good' : 'bad', 4200);
      };
    }
    // the world's voice (administrators)
    if (adm) {
      const change = async (values, msg) => {
        try { await post('/api/voice/settings', { values: Object.fromEntries(Object.entries(values).map(([k, x]) => [k.replace(/^voice\./, ''), x])) }); app?.toast?.(msg, 'good'); forget(); await load(); render(); }
        catch (e) { if (e.code !== 'reauth_required') err(e.message); }
      };
      const on = adm.settings.find(x => x.path === 'voice.enabled')?.value !== false;
      q('.vs-a-switch').onclick = () => change({ 'voice.enabled': !on }, on ? 'The office\'s voice is off' : 'The office\'s voice is on');
      q('.vs-a-listen').onchange = e => change({ 'voice.listenConnection': e.target.value || null }, 'The listening service saved');
      q('.vs-a-speak').onchange = e => change({ 'voice.speakConnection': e.target.value || null }, 'The speaking service saved');
      q('.vs-a-min').onchange = e => change({ 'voice.perMinute': e.target.value }, 'Limit saved');
      q('.vs-a-day').onchange = e => change({ 'voice.dailyUsd': e.target.value }, 'Limit saved');
      q('.vs-a-refresh').onclick = async () => { await load(); render(); };
    }
  }
  render();
}

// ------------------------------------------------------------------------------------------------ Agent Studio: its voice
// Studio and Settings share this editor. Preserve edit order even if the user
// switches panels right after changing a field; never block a different agent.
const pendingVoice = new Map();
export async function agentVoiceSection(C, el) {
  if (pendingVoice.has(C.id)) await pendingVoice.get(C.id);
  if (!el.isConnected) return;
  let o;
  try { o = await options(C.id, true); } catch (e) { el.innerHTML = `<div class="st-sec-h"><h4>🔊 Its voice</h4></div><p class="hint">${esc(e.message)}</p>`; return; }
  if (!el.isConnected) return;
  if (!o.agent?.manage) { el.remove(); return; }
  const v = o.agent.voice, cur = v.connection === null || v.connection === undefined ? 'auto' : String(v.connection);
  const now = o.speak;
  // its voice on whichever service speaks for it now (its own, its owner's default, the world's): chosen here, else
  // one picked for it (the server: of its character's gender, the least used by the other agents)
  const svcId = now.source !== 'browser' ? now.service?.id : null;
  const how = now.auto ? ' (automatic)' : '';
  el.innerHTML = `<div class="st-sec-h"><h4>🔊 Its voice</h4><small class="dim">read aloud and voice mode</small></div>
    <p class="hint">${tHtml('{name} speaks with {voice}', { name: esc(C.name), voice: `<b${now?.source === 'browser' ? ' data-i18n' : ''}>${esc(describe(now, 'speak'))}</b>` })}${esc(how)}${now.reason && now.reason !== 'choice' ? ` — ${tHtml(REASON[now.reason] || now.reason)}` : ''}.</p>
    <div class="sv-grid">
      ${svcId ? `<label>Voice<select class="input sv-vsel"></select></label>` : ''}
      <label>Voice service<select class="input sv-svc">${serviceOptions(o, 'speak', cur, 'Its owner\'s default (Settings → Voice)')}</select></label>
      <div><label>Speed <b class="sv-speed-v">${(now.speed || 1).toFixed(2).replace(/0$/, '')}×</b><input type="range" class="sv-speed" min="0.5" max="2" step="0.05" value="${now.speed || 1}" aria-label="Speed"></label>
        <button class="btn small sv-reset-speed" type="button"${v.speedOverride || v.speed !== 1 ? '' : ' hidden'}>Use default speed</button></div>
      ${can.synth() ? '<label>Browser voice (fallback)<select class="input sv-bvoice"><option>Loading…</option></select></label>' : ''}
    </div>
    <div class="row"><button type="button" class="btn small sv-try">▶ ${tHtml('Hear {name}', { name: esc(C.name) })}</button><span class="hint sv-out" aria-live="polite"></span></div>`;
  const q = s => el.querySelector(s);
  const save = async (patch, msg, refresh = true) => {
    const pending = (pendingVoice.get(C.id) || Promise.resolve()).then(() => C.call('/api/voice/agent', { agent: C.id, ...patch }, msg));
    pendingVoice.set(C.id, pending);
    let r;
    try { r = await pending; }
    finally { if (pendingVoice.get(C.id) === pending) pendingVoice.delete(C.id); }
    if (r) forget();
    if ((!r || refresh) && el.isConnected) agentVoiceSection(C, el);
  };
  q('.sv-svc').onchange = e => save({ connection: toChoice(e.target.value), voice: '' }, `${C.name}’s voice service saved`);
  if (svcId) {
    const s = q('.sv-vsel'), chosen = (v.voices || {})[svcId] && !(v.auto || {})[svcId] ? v.voices[svcId] : (v.connection === svcId ? v.voice : '');
    const picked = now.chosen ? '' : now.voice || '';
    voiceOptions(s, svcId, chosen || '', null, `<option value=""${chosen ? '' : ' selected'}>${esc(picked ? `Picked for it: ${picked}` : 'Picked for it')}</option>`)
      .then(() => {
        // the voice by its name a person reads (Heart — American English, female), in the list and in the line above it
        const lv = picked && [...s.options].find(x => x.value === picked); if (lv && s.options[0]) s.options[0].textContent = `Picked for it: ${lv.textContent}`;
        const cv = [...s.options].find(x => x.value && x.value === (now.voice || '')), b = el.querySelector('p.hint b');
        if (cv && b && now.service) b.textContent = `${now.service.label} — ${cv.textContent}`;
      });
    s.onchange = () => save({ for: svcId, voice: s.value }, s.value ? `${C.name}'s voice saved` : `A voice will be picked for ${C.name}`);
  }
  const sr = q('.sv-speed');
  sr.oninput = () => { q('.sv-speed-v').textContent = `${Number(sr.value).toFixed(2).replace(/0$/, '')}×`; };
  sr.onchange = () => {
    q('.sv-reset-speed').hidden = false;
    save({ speed: Number(sr.value) }, `${C.name}’s speed saved`, false);
  };
  q('.sv-reset-speed').onclick = () => save({ inheritSpeed: true }, `${C.name} uses the default speed`);
  const bv = q('.sv-bvoice');
  if (bv) { browserVoiceOptions(bv, v.browserVoice); bv.onchange = () => save({ browserVoice: bv.value }, `${C.name}’s browser voice saved`); }
  q('.sv-try').onclick = async () => {
    if (pendingVoice.has(C.id)) await pendingVoice.get(C.id);
    if (!el.isConnected) return;
    const svc = q('.sv-svc').value;
    preview(q('.sv-out'), { service: svc === 'auto' ? 'auto' : toChoice(svc), voice: q('.sv-vsel')?.value || now.voice || v.voice, speed: Number(sr.value), browserVoice: bv?.value || v.browserVoice,
      agent: C.id, text: `Hi, I'm ${C.name}. This is how I sound when we talk.` });
  };
}
