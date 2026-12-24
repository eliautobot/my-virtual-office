// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Antigravity's page in Agent Providers: what a connection reaches. Its settings and sign-in stay in Antigravity.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'overview', label: 'Overview', icon: '▤' },
  { id: 'models', label: 'Models', icon: '◇' },
]);
const row = (key, value) => `<div class="kv2"><span>${esc(key)}</span><b>${esc(value)}</b></div>`;
/** A fixed word of the office: translated, unlike what the provider itself says. */
const word = (key, value) => `<div class="kv2"><span>${esc(key)}</span><b data-i18n>${esc(value)}</b></div>`;

const pages = {
  async overview(ctx) {
    const x = await ctx.call('server.info'), { modes } = await ctx.call('modes.list');
    return `<div class="ap-card"><h4>Antigravity ${esc(x.version)}</h4>
      ${row('Project folder', x.folder)}${x.remote ? row('Runs on', x.where) : word('Runs on', 'This computer')}${word('Signs in', x.signIn === 'key' ? 'With this connection’s Gemini API key' : 'With the Google account signed in there')}
      ${word('Access', x.access === 'full' ? 'Full access' : 'Chat only')}${x.inbox ? row('Files sent to it', x.inbox) : ''}</div>
      <h4 class="ap-h">What it may do without asking</h4><p class="hint">Choose one for each chat, with Permissions in the chat window.</p>
      ${modes.map(m => `<div class="ap-card"><h4>${esc(m.label)}</h4>${m.hint ? `<p>${esc(m.hint)}</p>` : ''}</div>`).join('')}
      <h4 class="ap-h">How this connection works</h4>
      <p class="hint">Its chats are Antigravity’s own conversations of this folder: go on with one in its terminal program, and what was said there is in the chat here. Use a chat in one place at a time.</p>
      <p class="hint">Antigravity cannot rename or delete a conversation for others: a name given here and a chat removed here change only this office.</p>`;
  },
  async models(ctx) {
    const { models, default: first } = await ctx.call('models.list');
    return `<h4 class="ap-h">Models</h4><p class="hint">The models this account may use. Choose one and its thinking level in each chat.</p>
      ${models.map(m => `<div class="ap-card"><h4>${esc(m.label)}${m.id === first ? ' · <span data-i18n>Default</span>' : ''}</h4>${m.effort?.length ? row('Thinking levels', m.effort.map(e => e.label).join(' · ')) : ''}</div>`).join('')}`;
  },
};

export async function render(tab, el, ctx) {
  el.innerHTML = '<p class="hint" role="status">Asking Antigravity…</p>';
  try { el.innerHTML = await (pages[tab] || pages.overview)(ctx); }
  catch (e) { el.innerHTML = `<p class="hint bad" role="alert">${esc(e.message)}</p>`; }
}
