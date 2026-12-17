// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Paperclip Agent Chat: one board user's conversation with each agent in a company.
// No "ensure", wake, or other write when someone is browsing Agent Providers.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'team', label: 'Team', icon: '👥' },
  { id: 'chats', label: 'Chats', icon: '💬' },
]);
const selection = new WeakMap();
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const name = a => a.name || a.id;
const button = (action, label, primary = false) =>
  `<button type="button" class="btn small${primary ? ' primary' : ''}" data-action="${action}">${esc(label)}</button>`;
const hint = text => `<p class="hint">${esc(text)}</p>`;
function status(agent) {
  const value = typeof agent.status === 'string' && agent.status ? agent.status : 'unknown';
  const tone = ['idle','active','running'].includes(value) ? ' set' :
    ['paused','error','terminated','pending_approval'].includes(value) ? ' warn' : '';
  return `<span class="tag${tone}" style="max-width:100%;white-space:normal">${esc(value.replaceAll('_',' '))}</span>`;
}

function team(body, agents, choose) {
  const people = new Map(agents.map(a => [a.id, name(a)]));
  const manager = a => a.reportsTo ? people.get(a.reportsTo) || 'Not visible' : '';
  body.innerHTML = `<div class="ap-cmd">
    <input type="search" class="input" style="min-width:0;flex:1 1 170px" aria-label="Search team" placeholder="Search by name, role, manager or ID">
    <small role="status"></small></div>
    <div class="op-list"></div>
    ${hint('Access follows the Paperclip board key, not an individual agent key. Manage roles, budgets and permissions in Paperclip.')}`;
  const input = body.querySelector('input'), list = body.querySelector('.op-list');
  function paint() {
    const query = input.value.trim().toLowerCase();
    const rows = [];
    agents.forEach((agent, i) => {
      const lead = manager(agent);
      if (![agent.id,agent.name,agent.title,agent.role,agent.adapterType,agent.status,lead].join(' ').toLowerCase().includes(query)) return;
      const role = [...new Set([agent.title,agent.role,agent.adapterType].filter(Boolean))].join(' · ');
      rows.push(`<section class="op-row" data-index="${i}">
        <div class="op-main">
          <b>${esc(name(agent))}</b>
          ${role ? `<small>${esc(role)}</small>` : ''}
          ${lead ? `<small>Reports to ${esc(lead)}</small>` : ''}
          <small>${esc(agent.id)}</small>
          ${status(agent)}
        </div>${button('inspect', 'View chat')}
      </section>`);
    });
    body.querySelector('[role="status"]').textContent = rows.length + ' of ' + agents.length;
    list.innerHTML = rows.join('') || hint('No matching agents. Try another search.');
  }
  input.oninput = paint;
  list.onclick = ev => {
    const b = ev.target.closest('[data-action="inspect"]');
    if (b && body.isConnected) choose(agents[b.closest('[data-index]').dataset.index].id);
  };
  paint();
}

function chats(body, agents, previous, remember, ctx, error) {
  body.innerHTML = `<label class="ap-cmd">Agent
      <select class="input" style="min-width:0;max-width:100%;flex:1 1 170px">
        ${agents.map((a,i) => `<option value="${i}">${esc(name(a))} · ${esc(a.id)}</option>`).join('')}
      </select></label>
    ${hint('Each agent has one ongoing chat with this board user. Other clients and colleagues can participate. This is not a new task or a private thread.')}
    <div class="pc-thread"></div>`;
  const select = body.querySelector('select'), result = body.querySelector('.pc-thread');
  let ticket = 0;
  async function read() {
    const agent = agents[select.selectedIndex], generation = ++ticket;
    const active = () => body.isConnected && generation === ticket;
    remember(agent.id);
    result.innerHTML = '<p class="hint" role="status">Checking Paperclip chat…</p>';
    try {
      const data = await ctx.call('chat.inspect', {agentId:agent.id});
      if (!active()) return;
      const s = data?.session;
      if (s !== null && !valid(s?.key)) throw new Error('Paperclip did not confirm this conversation.');
      const date = s?.updatedAt > 0 ? new Date(s.updatedAt) : null;
      const updated = date && Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
      result.innerHTML = `<section class="ap-card">
          <div class="ap-cmd"><b>${esc(name(agent))}</b> ${status(agent)}</div>
          <h4>${esc(s ? s.title || 'Existing conversation' : 'No conversation yet')}</h4>
          ${updated ? hint('Last updated ' + updated) : ''}
          ${s ? `<small class="hint">${esc(s.key)}</small>` : hint('Your first message will create the chat in Paperclip.')}
          ${hint('Sending a message can wake the agent and incur usage charges. Opening the desk sends nothing.')}
          <div class="ap-cmd">${button('open', s ? 'Open conversation' : 'Open desk', true)}</div>
        </section>`;
      const open = result.querySelector('button');
      open.onclick = async () => {
        if (!active() || open.disabled) return;
        select.disabled = open.disabled = true;
        try { await ctx.openChat(agent.id, s?.key ?? null); }
        catch (e) { if (active()) ctx.toast(e.message, 'bad'); }
        finally { if (active()) select.disabled = open.disabled = false; }
      };
    } catch (e) { if (active()) error(result, e, read); }
  }
  select.selectedIndex = previous ? agents.findIndex(a => a.id === previous) : 0;
  select.onchange = read;
  // If a refresh removed the chosen desk, don't quietly inspect another person's chat.
  if (select.selectedIndex < 0) {
    result.innerHTML = hint('That agent is no longer visible. Choose another agent.');
    return;
  }
  return read();
}

export async function render(tab, el, ctx) {
  const root = document.createElement('div'), panel = el.closest('.ap') || el;
  root.className = 'paperclip-menu';
  root.style.overflowWrap = 'anywhere';
  const connection = el.dataset.for?.split(':')[0], selected = selection.get(panel);
  const reload = () => render(tab, el, ctx);
  const error = (target, e, retry) => {
    target.innerHTML = `<section class="ap-card bad" role="alert">
      <h4>Could not read Paperclip</h4>${hint(e.message)}${button('retry','Retry')}</section>`;
    target.querySelector('button').onclick = retry;
  };
  root.innerHTML = `<div class="ap-cmd">
      <h3 style="flex:1 1 130px;margin:0">${tab === 'team' ? 'Company team' : 'Agent chat'}</h3>
      ${button('refresh', 'Refresh')}</div>
    <small class="hint"></small><div class="pc-body"><p class="hint" role="status">Loading team…</p></div>`;
  root.querySelector('button').onclick = reload;
  el.replaceChildren(root);
  const body = root.querySelector('.pc-body');
  try {
    const {companyId, agents} = await ctx.call('team.list', {});
    if (!root.isConnected) return;
    if (!valid(companyId) || !Array.isArray(agents) || agents.some(a => !valid(a?.id)) ||
        new Set(agents.map(a => a.id)).size !== agents.length)
      throw new Error('Paperclip did not confirm the company team.');
    root.querySelector('small').textContent = 'Company · ' + companyId;
    if (!agents.length) {
      body.innerHTML = hint('No agents found. Check the company ID and board key permissions or add agents in Paperclip, then refresh.');
      return;
    }
    const remember = id => selection.set(panel, {connection, companyId, id});
    if (tab === 'team') {
      team(body, agents, id => { remember(id); ctx.navigate('chats'); });
    } else {
      const previous = selected?.connection === connection && selected?.companyId === companyId ? selected.id : null;
      await chats(body, agents, previous, remember, ctx, error);
    }
  } catch (e) { if (root.isConnected) error(body, e, reload); }
}
