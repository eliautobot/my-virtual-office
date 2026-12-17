// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Agent Zero's external API accepts an exact context ID, not a list of a user's chats.
import { esc } from '../../core/util.js';

export const TABS = Object.freeze([
  { id: 'assistant', label: 'Assistant', icon: '🤖' },
  { id: 'contexts', label: 'Contexts', icon: '💬' },
]);
const button = (action, label, primary = false) =>
  `<button class="btn small${primary ? ' primary' : ''}" type="button" data-action="${action}">${label}</button>`;
const fact = (label, value) => `<div class="kv2"><span>${label}</span><b>${esc(value)}</b></div>`;

function assistant(ctx) {
  const { profile, project, lifetime = 24 } = ctx.defaults || {};
  return `<h3>${esc(ctx.connectionLabel || 'Agent Zero')}</h3>
    <section class="ap-card">
      <h4>Chat with Agent Zero</h4>
      <p class="hint">Open this desk to continue a conversation or start a new chat. Already have an Agent Zero context ID? Look it up to resume that chat here.</p>
      <div class="ap-cmd">${button('chat', 'Open chat', true)}${button('contexts', 'Find a context')}</div>
    </section>
    <section class="ap-card">
      <h4>Connection defaults</h4>
      ${fact('Agent profile', profile || 'Agent Zero default')}
      ${fact('Project', project || 'None selected')}
      ${fact('Context lifetime', lifetime + (Number(lifetime) === 1 ? ' hour' : ' hours'))}
      <p class="hint">Profile and project apply to new contexts only. Each message you send sets the context lifetime in Agent Zero, including in an existing chat.</p>
      <div class="ap-cmd">${button('connection', 'Connection settings')}</div>
    </section>
    <p class="hint">Agent Zero returns the reply when it finishes. Manage running tasks directly in Agent Zero. Its terminate action deletes a chat, so MVO never uses it to stop a reply.</p>`;
}

function summary(data) {
  const activity = data.items.slice().reverse().map(item => {
    const when = Number.isFinite(item.timestamp) ? new Date(item.timestamp * 1000) : null;
    const time = when && Number.isFinite(when.getTime()) ? when.toLocaleString() : '';
    return `<div class="op-row"><div class="op-main"><b>${esc(item.heading || item.type || 'Activity')}</b>
      <small>${esc([item.heading && item.type, time].filter(Boolean).join(' · '))}</small></div></div>`;
  }).join('');
  return `<section class="ap-card">
      <h4>Context found</h4>
      <div class="ap-cmd"><code>${esc(data.id)}</code></div>
      ${fact('Progress', data.active ? 'Active' : 'No active progress reported')}
      ${fact('Log entries', data.total)}
      <div class="ap-cmd">${button('open', 'Open this chat', true)}</div>
    </section>
    <h4>Recent activity</h4>
    <p class="hint">${activity ? 'Showing ' + esc(data.returned) + ' of ' + esc(data.total) + ' entries, newest first.' : 'No activity to show.'}</p>
    <div class="op-list">${activity}</div>`;
}

function contexts(root, ctx) {
  root.innerHTML = `<h3>Find a context</h3>
    <form class="ap-card" novalidate>
      <label for="a0-context"><b>Agent Zero context ID</b></label>
      <p class="hint" id="a0-how">Paste the exact context_id from Agent Zero. Its API cannot list all chats. If the first reply was interrupted, check Agent Zero before sending again. Open the original ID here to resume it, or choose New chat at the desk to start separately.</p>
      <div class="ap-cmd">
        <input id="a0-context" class="input" style="flex:1 1 170px;min-width:0;max-width:100%" autocomplete="off"
          autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="a0-how" required>
        <button type="submit" class="btn small primary">Look up</button>
      </div>
    </form>
    <div role="status" aria-live="polite"></div>`;
  const input = root.querySelector('input'), submit = root.querySelector('button');
  const result = root.querySelector('[role="status"]');
  let generation = 0;
  input.oninput = () => {
    generation++;
    submit.textContent = 'Look up';
    submit.disabled = false;
    result.replaceChildren();
    input.removeAttribute('aria-invalid');
  };
  root.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const id = input.value.trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      input.setAttribute('aria-invalid', 'true');
      result.textContent = 'Use 1–128 letters, numbers, hyphens or underscores. Paste just the ID, not a URL.';
      input.focus();
      return;
    }
    const request = ++generation;
    const current = () => root.isConnected && generation === request && input.value.trim() === id;
    submit.disabled = true;
    result.textContent = 'Checking Agent Zero…';
    try {
      const data = await ctx.call('context.inspect', { id });
      if (!current()) return;
      if (data?.id !== id || !Array.isArray(data.items) || typeof data.active !== 'boolean' ||
          !Number.isSafeInteger(data.total) || data.total < data.items.length || data.returned !== data.items.length)
        throw new Error('Agent Zero did not confirm the requested context.');
      result.innerHTML = summary(data);
      submit.textContent = 'Refresh';
      const open = result.querySelector('button');
      open.onclick = async () => {
        if (!current() || open.disabled) return;
        open.disabled = submit.disabled = true;
        try { await ctx.openChat('main', id); }
        catch (e) { if (current()) ctx.toast(e.message, 'bad'); }
        finally { if (current()) open.disabled = submit.disabled = false; }
      };
    } catch (e) {
      if (!current()) return;
      result.innerHTML = `<div class="ap-card bad" role="alert"><h4>Could not verify this context</h4><p>${esc(e.message)}</p></div>`;
      submit.textContent = 'Retry';
    } finally { if (current()) submit.disabled = false; }
  };
}

export function render(tab, el, ctx) {
  const root = document.createElement('div');
  root.className = 'a0-menu';
  root.style.overflowWrap = 'anywhere';
  el.replaceChildren(root);
  if (tab === 'contexts') return contexts(root, ctx);
  root.innerHTML = assistant(ctx);
  root.onclick = async event => {
    const b = event.target.closest('button[data-action]');
    if (!b || b.disabled) return;
    if (b.dataset.action !== 'chat') return ctx.navigate(b.dataset.action);
    b.disabled = true;
    try { await ctx.openChat('main'); }
    catch (e) { if (root.isConnected) ctx.toast(e.message, 'bad'); }
    finally { b.disabled = false; }
  };
}
