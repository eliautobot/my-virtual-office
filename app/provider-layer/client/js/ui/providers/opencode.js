// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// OpenCode's page in Agent Providers: what a connection reaches. Everything there is set in OpenCode itself.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'overview', label: 'Overview', icon: '▤' },
  { id: 'agents', label: 'Agents', icon: '☺' },
  { id: 'models', label: 'Models', icon: '◇' },
  { id: 'mcp', label: 'MCP servers', icon: '⧉' },
]);
const row = (key, value) => `<div class="kv2"><span>${esc(key)}</span><b>${esc(value)}</b></div>`;
/** A fixed word of the office: translated, unlike what the provider itself says. */
const word = (key, value) => `<div class="kv2"><span>${esc(key)}</span><b data-i18n>${esc(value)}</b></div>`;
const MODES = { primary: 'For chats', all: 'For chats and as a helper', subagent: 'Helper of other agents' };
const STATES = { connected: 'Connected', pending: 'Connecting…', disabled: 'Switched off', failed: 'Not connected', needs_auth: 'Needs a sign-in' };

const pages = {
  async overview(ctx) {
    const x = await ctx.call('server.info');
    return `<div class="ap-card"><h4>OpenCode ${esc(x.version)}</h4>
      ${row('Project folder', x.folder)}${row('Server', x.address)}${word('Password', x.password ? 'Yes' : 'No')}${word('Access', x.access === 'full' ? 'Full access' : 'Chat only')}
      ${x.password ? '' : '<p class="hint bad">This server has no password: anybody who reaches that address can use it. Start it with OPENCODE_PASSWORD set.</p>'}</div>
      <h4 class="ap-h">How this connection works</h4>
      <p class="hint">Its chats are OpenCode’s own: they are also in its terminal, desktop and web apps, and a chat open here follows what is sent there.</p>
      <p class="hint">Agents, models, sign-ins and permissions are set in OpenCode. An approval given with “always” is kept by OpenCode for this project.</p>`;
  },
  async agents(ctx) {
    const { agents } = await ctx.call('agents.list');
    return `<h4 class="ap-h">Agents of this project</h4><p class="hint">Agents for chats have a desk here. Make more in OpenCode, then list its agents again on the Connection tab.</p>
      ${agents.map(a => `<div class="ap-card"><h4>${esc(a.name)}</h4>${a.description ? `<p>${esc(a.description)}</p>` : ''}${(MODES[a.mode] ? word : row)('Used', MODES[a.mode] || a.mode)}</div>`).join('')}`;
  },
  async models(ctx) {
    const { models, default: first } = await ctx.call('models.list');
    return `<h4 class="ap-h">Models</h4><p class="hint">Choose a model and its thinking level in each chat. Without a choice OpenCode takes the agent’s own model, else its default.</p>
      ${models.length ? models.map(m => `<div class="ap-card"><h4>${esc(m.label)}${m.id === first ? ' · <span data-i18n>Default</span>' : ''}</h4>${row('Model', m.id)}${m.effort?.length ? row('Thinking levels', m.effort.map(e => e.label).join(' · ')) : ''}</div>`).join('') : '<p class="hint bad">OpenCode has no model yet. Sign in to a model provider there.</p>'}`;
  },
  async mcp(ctx) {
    const { servers } = await ctx.call('mcp.status');
    return `<h4 class="ap-h">MCP servers</h4>${servers.length ? servers.map(s => `<div class="ap-card"><h4>${esc(s.name)}</h4>${(STATES[s.state] ? word : row)('State', STATES[s.state] || s.state)}${s.error ? `<p class="hint bad">${esc(s.error)}</p>` : ''}</div>`).join('') : '<p class="hint">None are set up in OpenCode for this project.</p>'}`;
  },
};

export async function render(tab, el, ctx) {
  el.innerHTML = '<p class="hint" role="status">Asking OpenCode…</p>';
  try { el.innerHTML = await (pages[tab] || pages.overview)(ctx); }
  catch (e) { el.innerHTML = `<p class="hint bad" role="alert">${esc(e.message)}</p>`; }
}
