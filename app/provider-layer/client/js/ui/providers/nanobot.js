// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One nanobot gateway is one assistant. Names, presets and chat history belong to that gateway.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'assistant', label: 'Assistant', icon: '🐈' }, { id: 'chats', label: 'Chats', icon: '💬' },
  { id: 'models', label: 'Models', icon: '🧠' }, { id: 'skills', label: 'Skills', icon: '🧩' },
]);
const method = { assistant: 'overview', chats: 'sessions', models: 'overview', skills: 'skills' };
const button = (action, label, primary = false) =>
  `<button class="btn small${primary ? ' primary' : ''}" type="button" data-action="${action}">${esc(label)}</button>`;
const tag = (text, on = false) => `<span class="tag${on ? ' set' : ''}">${esc(text)}</span>`;
const fact = (what, value) => `<div class="kv2"><span>${esc(what)}</span><b>${esc(value ?? 'Not reported')}</b></div>`;
const hint = text => `<p class="hint">${esc(text)}</p>`;
const join = (...parts) => parts.filter(Boolean).join(' · ');
const title = chat => chat.title || 'Untitled chat';
// Model IDs are URI-encoded by the adapter, unlike the display label or the underlying model name.
function preset(id) {
  try { return decodeURIComponent(id || ''); } catch { return id; }
}
const switchable = skill => skill.toggle === true && (skill.available || skill.enabled);

const onOff = v => typeof v === 'boolean' ? v ? 'On' : 'Off' : null;
const tokens = v => Number.isInteger(v) ? v.toLocaleString() : null;
function defaults(s) {
  return `<section class="ap-card"><h4>Model defaults</h4>
    ${fact('Context tokens', tokens(s.contextTokens))}${fact('Max output tokens', tokens(s.outputTokens))}
    ${fact('Temperature', s.temperature)}${fact('Image input', onOff(s.supportsImages))}
    ${fact('Image fallback', s.imageFallback == null ? null : s.imageFallback ? 'Configured' : 'Not configured')}
    ${hint('Read only. Change defaults in nanobot, then refresh here. A chat can use a different preset.')}
  </section>
  <section class="ap-card"><h4>Tools and runtime</h4>
    ${fact('Max tool iterations', s.toolIterations)}${fact('Max concurrent subagents', s.concurrentSubagents)}
    ${fact('Web tools', onOff(s.web))}${fact('Shell commands', onOff(s.shell))}
    ${fact('Restrict to workspace', onOff(s.workspaceRestriction))}
    ${fact('MCP servers', s.mcpServers)}${fact('Heartbeat', onOff(s.heartbeat))}
    ${hint('Configured in nanobot. These settings do not verify sandbox isolation.')}
  </section>`;
}

function modelOrder(d) {
  const order = d.settings.order;
  const rows = order?.length ? order.map((index, step) => {
    const model = d.models[index];
    return fact(step ? 'Fallback ' + step : 'Primary', model.label || preset(model.id));
  }).join('') : hint('No named preset order reported. Check nanobot for other fallback settings.');
  return `<section class="ap-card"><h4>Default call order</h4>${rows}</section>`;
}

function assistant(d, full) {
  return `<div class="op-grid">
    <section class="ap-card"><h4>Assistant</h4>
      ${fact('Default model', d.model || null)}
      ${fact('Access', full ? 'Chat and management' : 'Chat and history')}
      ${fact('Current chats', d.sessionCount)}
      ${hint('Open chat to start a conversation, or browse chats to pick up an existing one.')}
      <div class="nb-actions">${button('chats', 'Browse chats')}${button('models', 'View models')}</div>
    </section>
    <section class="ap-card"><h4>Gateway</h4>
      ${fact('Version', d.version || null)}${fact('Client ID', d.clientId || null)}
      ${fact('Streaming', d.streaming == null ? null : d.streaming ? 'On' : 'Off')}
      ${fact('File uploads', d.uploads ? 'Supported' : 'Unavailable')}
    </section>
    ${full && d.settings ? defaults(d.settings) : ''}
  </div>${full ? '' : hint('Model defaults, fallback order and tool settings require Chat and management.')}
  ${hint('This desk shares the assistant’s memory and tools with nanobot. Even with chat access, prompts can ask it to use tools.')}`;
}

function row(tab, item, index, full) {
  let name, status = '', detail, act = '';
  if (tab === 'chats') {
    name = title(item);
    status = item.archived ? tag('Archived') : item.running ? tag('Working', true) : '';
    detail = join(preset(item.model), item.updatedAt && new Date(item.updatedAt).toLocaleString());
    if (!item.archived) act = button('open', 'Open');
    else if (full) act = button('restore', 'Restore');
  } else if (tab === 'skills') {
    name = item.name;
    status = tag(item.enabled ? 'Enabled' : 'Disabled', item.enabled) + (item.available ? '' : tag('Unavailable'));
    detail = join(item.source, item.description);
    if (full && switchable(item)) act = button('toggle', item.enabled ? 'Disable' : 'Enable');
  } else {
    name = item.label || preset(item.id);
    status = item.active ? tag('Default', true) : '';
    detail = join(preset(item.id) !== name && preset(item.id), item.model);
  }
  return `<div class="op-row" data-index="${index}">
    <div class="op-main"><div class="nb-name"><b>${esc(name)}</b>${status}</div><small>${esc(detail)}</small></div>${act}
  </div>`;
}

function list(tab, items, full, root) {
  const filters = {
    chats: ['All chats', 'Current', 'Archived'], skills: ['All skills', 'Enabled', 'Disabled'], models: [],
  }[tab];
  const empty = {
    chats: 'No chats yet. Open chat to start a conversation.', models: 'No model presets reported. Configure them in nanobot.',
    skills: 'No skills reported by nanobot.',
  }[tab];
  const query = root.querySelector('input');
  const select = root.querySelector('select');
  if (filters.length) {
    select.innerHTML = filters.map(name => `<option>${esc(name)}</option>`).join('');
  } else select.remove();
  function filter() {
    const search = query.value.trim().toLowerCase();
    const index = select.selectedIndex;
    let count = 0;
    let html = '';
    items.forEach((item, i) => {
      if (index > 0 && (tab === 'chats' ? item.archived : !item.enabled) !== (index === 2)) return;
      const names = tab === 'chats' ? [title(item), preset(item.model)] : tab === 'skills' ?
        [item.name, item.source, item.description] : [item.model, item.label, preset(item.id)];
      if (search && !names.join(' ').toLowerCase().includes(search)) return;
      html += row(tab, item, i, full);
      count++;
    });
    root.querySelector('.op-list').innerHTML = html || hint(items.length ? 'No matches. Try another search or filter.' : empty);
    root.querySelector('[role="status"]').textContent = `${count} of ${items.length}`;
  }
  query.oninput = select.onchange = filter;
  filter();
}

export async function render(tab, el, ctx) {
  const root = document.createElement('div');
  root.className = 'nb-menu';
  root.innerHTML = '<p role="status" class="hint">Reading nanobot…</p>';
  el.replaceChildren(root);
  const reload = () => render(tab, el, ctx);
  // The host only mounts a provider menu for managers. Also enforce this connection’s access setting.
  const full = ctx.access === 'full';
  try {
    const data = await ctx.call(method[tab]);
    if (!root.isConnected) return;
    const items = tab === 'chats' ? data.sessions : data[tab];
    const heading = tab === 'assistant' ? data.agentName || 'nanobot' : TABS.find(t => t.id === tab).label;
    const intro = {
      models: 'Choose a preset in the chat window for that conversation. Manage defaults in nanobot.',
      skills: full ? 'Changes apply to this assistant across all chats.' : 'Viewing skills only. Changing skills requires Chat and management.',
      chats: full ? 'Open a nanobot conversation or restore an archived chat.' : 'Restoring archived chats requires Chat and management.',
    };
    root.innerHTML = `<div class="nb-heading"><h3>${esc(heading)}</h3>
      ${tab !== 'skills' ? button('chat', 'Open chat', true) : ''}${button('refresh', 'Refresh')}</div>` +
      (tab === 'assistant' ? assistant(data, full) : hint(intro[tab]) +
      (tab === 'models' && full && data.settings ? modelOrder(data) : '') +
      `<div class="nb-filter"><input class="input" type="search" placeholder="Search ${tab}" aria-label="Search ${tab}">
        <select class="input" aria-label="Filter ${tab}"></select><small role="status"></small></div>
      <div class="op-list"></div>`);
    if (tab !== 'assistant') list(tab, items, full, root);
    let pending = false;
    root.onclick = async e => {
      const b = e.target.closest('button[data-action]');
      if (!b || pending) return;
      const action = b.dataset.action;
      const item = items?.[b.closest('[data-index]')?.dataset.index];
      pending = b.disabled = true;
      try {
        if (action === 'refresh') return reload();
        if (action === 'chats' || action === 'models') return ctx.navigate(action);
        if (action === 'chat') return await ctx.openChat('main');
        if (action === 'open' && tab === 'chats' && item?.key && !item.archived) return await ctx.openChat('main', item.key);
        if (!full) return;
        const restore = action === 'restore' && tab === 'chats' && item?.archived && item.key;
        if (!restore && !(action === 'toggle' && tab === 'skills' && item && switchable(item))) return;
        const yes = restore ? 'Restore' : item.enabled ? 'Disable' : 'Enable';
        const accepted = await ctx.confirm({
          title: restore ? 'Restore this chat?' : yes + ' this skill?', yes,
          rows: [restore ? { label: title(item), from: 'Archived', to: 'Current' } :
            { label: item.name, from: item.enabled ? 'Enabled' : 'Disabled', to: item.enabled ? 'Disabled' : 'Enabled' }],
          note: restore ? 'This moves the chat back to the conversation list in nanobot.' :
            'This changes the skill for all chats on this nanobot gateway.',
        });
        if (!accepted || !root.isConnected) return;
        const result = restore ? await ctx.call('sessions.restore', { key: item.key }) :
          await ctx.call('skill.toggle', { name: item.name, enabled: !item.enabled });
        if (!result?.ok) throw new Error('nanobot did not confirm this change. Refresh to check its status.');
        ctx.toast(restore ? 'Chat restored in nanobot.' : 'Skill updated in nanobot.', 'good');
        if (root.isConnected) await reload();
      } catch (err) { ctx.toast(err.message, 'bad'); }
      finally { pending = b.disabled = false; }
    };
  } catch (err) {
    root.innerHTML = `<div role="alert" class="ap-card bad"><h4>Could not read nanobot</h4>${hint(err.message)}${button('retry', 'Retry')}</div>`;
    root.querySelector('button').onclick = reload;
  }
}
