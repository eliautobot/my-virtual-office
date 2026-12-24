/* Organization layer: an agent's place in the company, for the agent card and Agent Studio (contract section 10).
 *
 * window.VOOrg.card(host, agentKey, { onOpen }) puts one line into host: role, branch and state, kept up to date while
 * it is on the page. Pressing it opens the agent's branch on its people. An office without the organization layer, or
 * an agent it does not know, shows nothing. Returns { node, update(agentKey), stop() }. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var lines = new Set(), listening = false;

  function listen() {
    if (listening) return;
    listening = true;
    Org.client('office').on(function (c) { if (/^(reload|status|directory|org\.member|org\.branch)$/.test(c.type)) lines.forEach(function (l) { l.paint(); }); });
    root.addEventListener('vo:languagechange', function () { lines.forEach(function (l) { l.paint(); }); });
  }
  Org.card = function (host, key, opts) {
    if (!host) return null;
    var node = el('button', 'vo-org-cardline'), words = el('span', 'vo-org-cardline-text'), chip = D.chip(M.MEMBER_LOOK.ready, 'is-small'), seen = false;
    node.type = 'button';
    node.setAttribute('data-i18n-skip', '');
    add(node, D.icon('office'), words, chip);
    node.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var m = Org.client('office').member(key);
      if (!m) return;
      if (opts && opts.onOpen) opts.onOpen();
      Org.openBranch(m.branch || 'none:', 'people');
    });
    var line = { node: node,
      paint: function () {
        if (node.isConnected) seen = true; else if (seen) { line.stop(); return; }   // (its card was closed)
        var c = Org.client('office'), m = c.state.status === 'ready' || c.state.status === 'offline' ? c.member(key) : null, b = m && c.branch(m.branch);
        node.hidden = !m;
        if (node.hidden) return;
        var where = b ? b.name : D.t('noBranch'), job = b && m.key === b.lead ? D.t('leads', { branch: where }) : m.role ? m.role + ' · ' + where : where;
        D.data(words, job);
        D.setChip(chip, M.look(M.MEMBER_LOOK, m.state));
        D.sayAttr(node, 'aria-label', 'cardLabel', { place: job, state: [M.look(M.MEMBER_LOOK, m.state).text] });
        D.sayAttr(node, 'title', 'cardTitle');
      },
      update: function (next) { key = next; line.paint(); },
      stop: function () { lines.delete(line); node.remove(); } };
    host.appendChild(node);
    lines.add(line);
    listen();
    Org.client('office').watch();
    line.paint();
    return line;
  };
})(window);
