/* Native providers in the copied chat window and the Agent Providers window (the provider layer).
 * The office asks the server whether it runs the copied provider layer; only then it loads /pl/js/vo-mount.mjs
 * (the copied modules, their styles and window.voPL). While the layer is not running nothing else is fetched.
 * window.voPLReady resolves window.voPL, or null when the layer could not start.
 * Agent Providers is the one place for every provider's connection and settings: a link with data-ap-manage (a
 * provider kind, or empty) and data-ap-connection opens it in place, and the office's address
 * /?agent-providers=<kind>&connection=<id> (where the retired providers.html and models.html now lead) opens it at load. */
(function () {
  'use strict';
  if (window.voPLReady) return;
  window.voPLReady = fetch('/api/office/provider-layer', { cache: 'no-store', credentials: 'same-origin' })
    .then(r => (r.ok ? r.json() : null))
    .then(s => {
      if (!s || !s.enabled) return null;
      if (s.nodeOk === false) {
        // no Node.js (or too old): the layer's providers are off, every other provider works; say how to fix it, once
        const text = 'Native agent providers are off: ' + (s.message || 'Node.js is missing.');
        console.warn('[provider layer]', text);
        if (window.VOUI && typeof window.VOUI.toast === 'function') window.VOUI.toast(text, { kind: 'warning', duration: 12000 });
        return null;
      }
      if (!s.running && s.message) console.warn('[provider layer]', s.message);
      // (v0.17: with the layer's content token the browser keeps the chat modules until they change)
      const tok = s.assetToken && /^[a-f0-9]{6,40}$/.test(s.assetToken) ? '?v=' + s.assetToken : '';
      return import('/pl/js/vo-mount.mjs' + tok).then(m => m.mount({ page: 'office' }));
    })
    .catch(e => { console.warn('[provider layer] not loaded:', e && e.message ? e.message : e); return null; });

  const unavailable = () => {
    const text = 'Agent Providers needs the provider layer, and it is not running on this office (Node.js is missing or it could not start: see the office log).';
    if (window.VOUI && typeof window.VOUI.toast === 'function') window.VOUI.toast(text, { kind: 'warning', duration: 9000 });
    else console.warn('[provider layer]', text);
  };
  document.addEventListener('click', e => {
    const a = e.target && e.target.closest ? e.target.closest('[data-ap-manage]') : null;
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (!window.voPL) { unavailable(); return; }
    window.voPL.openProviders(a.dataset.apManage || null, a.dataset.apConnection || null);
  }, true);

  // /?agent-providers=<kind>&connection=<id>: the window opens once the layer is up; the address loses those two
  const params = new URLSearchParams(location.search);
  if (!params.has('agent-providers')) return;
  const kind = params.get('agent-providers') || '', connection = params.get('connection') || '';
  params.delete('agent-providers'); params.delete('connection');
  try { history.replaceState(history.state, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash); } catch (_) { /* kept */ }
  window.voPLReady.then(api => (api ? api.openProviders(kind || null, connection || null) : unavailable()));
})();
