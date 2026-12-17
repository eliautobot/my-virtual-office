// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Only keep the last selected agent for this dialog and connection, never memory contents or chats.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'agents', label: 'Agents', icon: '🤖' },
  { id: 'conversations', label: 'Conversations', icon: '💬' },
  { id: 'memory', label: 'Memory', icon: '🧠' },
]);
const selection = new WeakMap();
const button = (action, label, primary = false) =>
  `<button type="button" class="btn small${primary ? ' primary' : ''}" data-action="${action}">${esc(label)}</button>`;
const hint = text => `<p class="hint">${esc(text)}</p>`;
const name = a => a.name || a.id;
const validId = id => typeof id === 'string' && !!id.trim() && id !== '@new' && id.length <= 300;
function agentRow(agent, i) {
  return `<section class="ap-card" data-index="${i}">
    <h4>${esc(name(agent))}</h4>
    <small class="hint">${esc(agent.id)}</small>
    ${agent.model ? `<p><b>Model:</b> ${esc(agent.model)}</p>` : ''}
    ${agent.description ? hint(agent.description) : ''}
    <div class="ap-cmd">${button('chat', 'Open chat', true)}${button('conversations', 'Conversations')}${button('memory', 'Memory')}
      <button type="button" class="btn small" data-action="details" aria-expanded="false">Model &amp; tools</button></div>
    <div class="letta-details" hidden></div>
  </section>`;
}
async function toggleDetails(b, id, ctx) {
  const box = b.closest('[data-index]').querySelector('.letta-details');
  box.hidden = !box.hidden;
  b.setAttribute('aria-expanded', String(!box.hidden));
  if (box.hidden) { box.replaceChildren(); return; }
  b.disabled = true;
  box.innerHTML = '<p class="hint" role="status">Reading model and tools…</p>';
  try {
    const data = await ctx.call('agents.details', { agentId:id });
    if (!b.isConnected) return;
    if (data?.id !== id || !Array.isArray(data.tools))
      throw new Error('Letta did not confirm the settings for this agent.');
    const fields = [
      ['Agent type',data.agentType], ['Model',data.model],
      ['Context window',data.contextWindow?.toLocaleString()], ['Max output tokens',data.maxTokens?.toLocaleString()],
      ['Temperature',data.temperature],
    ];
    const tools = data.toolCount == null ? 'Tools not reported' :
      data.toolCount === 0 ? 'No attached tools' :
      'Attached tools (' + data.toolCount + ')' + (data.tools.length < data.toolCount ? ' · showing ' + data.tools.length + ' names' : '');
    box.innerHTML = fields.filter(([,value]) => value != null && value !== '')
      .map(([label,value]) => `<div><b>${label}:</b> ${esc(String(value))}</div>`).join('') +
      `<p><b>${esc(tools)}</b></p>` + (data.tools.length ? '<ul>' + data.tools.map(t => '<li>'+esc(t)+'</li>').join('') + '</ul>' : '') +
      hint('Read-only. Manage the model and tools in Letta.');
  } catch (e) {
    if (b.isConnected) box.innerHTML = `<p role="alert">${esc(e.message)} Close and reopen to retry.</p>`;
  } finally { b.disabled = false; }
}
function sessionRow(session, i) {
  const date = session.updatedAt > 0 ? new Date(session.updatedAt) : null;
  const when = date && Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
  return `<div class="op-row" data-index="${i}">
    <div class="op-main"><b>${esc(session.title || 'Untitled conversation')}</b>
      <small>${esc([when, session.key].filter(Boolean).join(' · '))}</small></div>
    ${button('resume', 'Open')}
  </div>`;
}
function blockRow(block) {
  // Explicit fields only: neither the block body nor the complete Letta response belongs in this view.
  const used = Number.isSafeInteger(block.length) && block.length >= 0 ? block.length : null;
  const limit = Number.isSafeInteger(block.limit) && block.limit > 0 ? block.limit : null;
  const size = used === null ? 'Size unavailable' : used.toLocaleString() +
    (limit ? ' of ' + limit.toLocaleString() : '') + ' characters';
  const meter = used !== null && limit ? `<div class="op-bar" aria-hidden="true"><i style="width:${Math.min(100, 100 * used / limit)}%"></i></div>` : '';
  return `<section class="ap-card">
    <h4>${esc(block.label || 'Unnamed block')}</h4>
    ${block.description ? hint(block.description) : ''}
    <div class="ap-cmd"><small>${esc(size)}</small>${block.readOnly ? '<span class="tag">Read-only in Letta</span>' : ''}</div>
    ${meter}
  </section>`;
}

function searchable(el, label, items, fields, row) {
  el.innerHTML = `<div class="ap-cmd"><input class="input" type="search" aria-label="Search ${label}"
    style="flex:1 1 160px;min-width:0" placeholder="Search ${label}"><small role="status"></small></div>
    <div class="op-list"></div>`;
  const input = el.querySelector('input');
  function filter() {
    const query = input.value.trim().toLowerCase();
    let count = 0, html = '';
    items.forEach((item, i) => {
      if (!fields(item).join(' ').toLowerCase().includes(query)) return;
      html += row(item, i);
      count++;
    });
    el.querySelector('[role="status"]').textContent = count + ' of ' + items.length;
    el.querySelector('.op-list').innerHTML = html || hint('No matches. Try another search.');
  }
  input.oninput = filter;
  filter();
}

export async function render(tab, el, ctx) {
  const root = document.createElement('div');
  root.className = 'letta-menu';
  root.style.overflowWrap = 'anywhere';
  const panel = el.closest('.ap') || el;
  const connection = el.dataset.for?.split(':')[0];
  const selected = selection.get(panel);
  const previous = selected?.connection === connection ? selected.id : null;
  const remember = id => selection.set(panel, { connection, id });
  const more = tab !== 'agents', memory = tab === 'memory';
  const heading = TABS.find(t => t.id === tab).label;
  root.innerHTML = `<div class="ap-cmd"><h3 style="flex:1 1 140px;margin:0">${heading}</h3>
    ${button('refresh', 'Refresh')}</div><div class="letta-body"><p class="hint" role="status">Reading Letta agents…</p></div>`;
  el.replaceChildren(root);
  const body = root.querySelector('.letta-body');
  const reload = () => render(tab, el, ctx);
  root.querySelector('button').onclick = reload;
  const error = (target, message) => {
    target.innerHTML = `<div class="ap-card bad" role="alert"><h4>Could not load ${heading.toLowerCase()}</h4>
      <p>${esc(message)}</p>${button('retry','Retry')}</div>`;
    target.querySelector('button').onclick = reload;
  };
  try {
    const { agents } = await ctx.call('agents.list', {});
    if (!root.isConnected) return;
    if (!Array.isArray(agents) || agents.some(a => !validId(a?.id)))
      throw new Error('Letta did not return a valid agent list.');
    if (!agents.length) {
      body.innerHTML = hint('No agents found. Create an agent in Letta or check the API key’s access, then refresh.');
      return;
    }
    let sessions = [], current, generation = 0, opening = false;
    if (!more) {
      body.innerHTML = hint('Your Letta agents have their own desks. New chats start separate conversations but share the agent’s memory. MVO never approves tool requests automatically.') +
        '<div class="letta-results"></div>';
      searchable(body.querySelector('.letta-results'), 'agents', agents, a => [a.name, a.id, a.model, a.description], agentRow);
    } else {
      body.innerHTML = `<label class="ap-cmd">Agent<select class="input" style="min-width:0;max-width:100%;flex:1 1 170px">
        ${agents.map((a, i) => `<option value="${i}">${esc(name(a))} · ${esc(a.id)}</option>`).join('')}</select></label>
        ${hint(memory ? 'Agent memory blocks in Letta. This view shows usage and descriptions only. Manage their contents in Letta.' :
          'Open an existing conversation or use New chat on this desk. Separate conversations share the agent’s memory.')}
        <div class="letta-results"></div>`;
      const select = body.querySelector('select'), results = body.querySelector('.letta-results');
      async function read() {
        const id = agents[select.selectedIndex].id, ticket = ++generation;
        const active = () => root.isConnected && ticket === generation;
        remember(id);
        current = id;
        sessions = [];
        results.innerHTML = '<p class="hint" role="status">Reading Letta…</p>';
        try {
          const data = await ctx.call(memory ? 'memory.list' : 'conversations.list', { agentId: id });
          if (!active()) return;
          const rows = memory ? data?.blocks : data?.sessions;
          if (!Array.isArray(rows) || rows.some(r => !r || (!memory && !validId(r.key))))
            throw new Error('Letta did not confirm this list.');
          if (memory) {
            results.innerHTML = rows.map(blockRow).join('') || hint('No memory blocks reported for this agent.');
          } else if (rows.length) {
            sessions = rows;
            searchable(results, 'conversations', rows, s => [s.title, s.key], sessionRow);
          } else results.innerHTML = hint('No conversations found for this agent.') + button('chat', 'Open chat', true);
        } catch (e) { if (active()) error(results, e.message); }
      }
      select.selectedIndex = Math.max(0, agents.findIndex(a => a.id === previous));
      select.onchange = read;
      void read();
    }
    body.onclick = async event => {
      const b = event.target.closest('button[data-action]');
      if (!b || !root.isConnected || opening || b.disabled) return;
      const action = b.dataset.action;
      if (action === 'retry') return;
      const i = b.closest('[data-index]')?.dataset.index;
      const id = more ? current : agents[i]?.id;
      if (!id) return;
      if (action === 'details') return toggleDetails(b, id, ctx);
      remember(id);
      if (['conversations','memory'].includes(action)) return ctx.navigate(action);
      const key = action === 'resume' ? sessions[i]?.key : null;
      if (action === 'resume' && !key) return;
      opening = b.disabled = true;
      try { await ctx.openChat(id, key); }
      catch (e) { if (root.isConnected) ctx.toast(e.message, 'bad'); }
      finally { opening = b.disabled = false; }
    };
  } catch (e) { if (root.isConnected) error(body, e.message); }
}
