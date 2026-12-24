// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'workspace', label: 'Workspace', icon: '▤' },
  { id: 'models', label: 'Models', icon: '◇' },
]);

const row = (key, value) => `<div class="kv2"><span>${esc(key)}</span><b>${esc(value)}</b></div>`;
const access = { chat: 'Chat only', read: 'Review each read', edit: 'Review each read or edit' };

export async function render(tab, el, ctx) {
  el.innerHTML = '<p class="hint" role="status">Reading Claude Code settings…</p>';
  try {
    const info = await ctx.call('workspace.info');
    el.innerHTML = tab === 'models' ? `<h4 class="ap-h">Models for this connection</h4>
      <p class="hint">Choose a model and its available effort levels in each chat. Reconnect to refresh this list.</p>
      ${info.models.map(m => `<div class="ap-card"><h4>${esc(m.label)}${m.isDefault ? ' · Default' : ''}</h4>
        ${m.description ? `<p>${esc(m.description)}</p>` : ''}${row('Model', m.id)}
        ${m.effort?.length ? row('Effort', m.effort.map(x => x.label).join(' · ')) : ''}</div>`).join('')}`
      : `<div class="ap-card"><h4>Claude Code${info.version ? ' · ' + esc(info.version) : ''}</h4>
        ${row('Project', info.folder || 'Private workspace')}
        ${row('Access', access[info.access] || access.chat)}
        ${row('Tools', info.tools.join(' · ') || 'Off')}
        ${row('Active turns', String(info.active))}
        <p>${info.tools.length ? 'Review each operation in your chat. Approvals expire after three minutes. Claude Code runs no commands here.' : 'Claude sees your messages and attachments. It cannot use file tools or run commands.'}</p>
        <div class="row"><button type="button" class="btn primary small" data-claude-chat>Open chat</button></div></div>
        <h4 class="ap-h">How this desk works</h4>
        <p class="hint">Each chat resumes its own Claude Code session. The office keeps your scrollback. Terminal sessions and legacy Claude Code desks stay separate.</p>
        <p class="hint">Model access was checked without sending a prompt. Messages use your Anthropic API credits. Change the key or file access on the Connection tab.</p>`;
    el.querySelector('[data-claude-chat]')?.addEventListener('click', () => ctx.openChat('main'));
  } catch (e) { el.innerHTML = `<p class="hint bad" role="alert">${esc(e.message)}</p>`; }
}
