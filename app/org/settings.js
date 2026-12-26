/* Organization layer: Settings > Organization (contract section 10).
 *
 * window.VOOrg.settings: mount(host) when the category opens, dirty(), reset() - the calls ui-modern.js already makes
 * for Office life. Who is in the company, the office-wide limits, notes that did not arrive, the Practice company, and
 * how far the office can protect all this. It always shows the real company, never the practice one. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var OWN = { turnsAtOnce: 1, fileMb: 1, quietMinutes: 1, writesPerHour: 1 };    // (settings that are not under "limits")
  var LIMITS = ['wakesPerHour', 'wakesPerDay', 'openJobs', 'turnsPerThread', 'maxMinutesPerTurn'], MB = 1024 * 1024;
  var host = null, ui = null, release = null, off = null;

  function app() {
    var c = Org.client('office');
    var self = { client: c, words: Org.words, failed: Org.failed, tell: function (key, vars) { Org.toast(D.t(key, vars), 'success'); }, draft: function (k) { return 'office:' + k; }, can: function () { return c.state.canManage === true; },
      person: function (key) { var m = c.member(key), b = m && c.branch(m.branch); return m ? { key: key, name: m.name, emoji: m.emoji, color: b ? b.color : '' } : { key: key, name: key, emoji: '' }; },
      confirm: function (o) { return root.VOUI.confirm({ title: D.t(o.title, o.vars), body: [].concat(o.body).map(function (k) { return D.t(k, o.vars); }).join('\n\n'), check: o.check ? D.t(o.check) : '', icon: o.icon, okLabel: D.t(o.ok), cancelLabel: D.t('never'), danger: !!o.danger }); } };
    return self;
  }

  function build() {
    var a = app(), S = a.client.state, node = el('div', 'vo-org-settings'), state = el('div'), rest = el('div', 'vo-org-settings-cards');
    function card(title, hint) { var c = el('section', 'vo-org-card'); add(c, el('h3', 'mm-section-title', title), hint ? el('p', 'vo-org-hint', hint) : null); rest.appendChild(c); return c; }
    node.setAttribute('data-i18n-skip', '');

    // ---- who is in the company
    var who = card('setPeople', 'setPeopleHint'), tools = el('div', 'vo-org-find'), find = D.input('search', 80), rows = el('ul', 'vo-org-rows vo-org-invites'), picked = new Set(), none = D.empty('agents', 'welcomeNobody', 'welcomeNobodyHint');
    var send = D.button('inviteChosen', 'wave', function () { return Org.invite(a, Array.from(picked)).then(function () { picked.clear(); paint(); }); }, 'primary'), every = el('button', 'vo-link', 'inviteSelectAll');
    every.type = 'button';
    D.sayAttr(find, 'placeholder', 'findPerson'); D.sayAttr(find, 'aria-label', 'findPerson'); D.sayAttr(rows, 'aria-label', 'setPeople');
    find.addEventListener('input', people);
    every.addEventListener('click', function () { shownPeople().forEach(function (m) { if (!m.invited) picked.add(m.key); }); people(); });
    add(tools, find, every);
    add(who, tools, rows, none, add(el('div', 'vo-org-actions'), send));
    function shownPeople() { var q = find.value.trim().toLocaleLowerCase(); return a.client.members().filter(function (m) { return !q || (m.name + ' ' + m.role).toLocaleLowerCase().indexOf(q) >= 0; }).sort(function (x, y) { return x.invited - y.invited || x.name.localeCompare(y.name); }); }
    function people() {
      var list = shownPeople();
      none.hidden = a.client.members().length > 0; tools.hidden = !none.hidden;
      D.list(rows, list, function (m) { return m.key; }, function (m) {
        var li = el('li', 'vo-org-row'), label = el('label', 'vo-org-row-main'), box = el('input'), words = el('span', 'vo-org-row-words'), again = D.button('inviteAgain', 'refresh', function () { return a.client.post('invites/' + encodeURIComponent(m.key) + '/resend', {}, { rid: false }).then(function () { return a.client.refresh(); }); });
        box.type = 'checkbox';
        box.addEventListener('change', function () { if (box.checked) picked.add(m.key); else picked.delete(m.key); sync(); });
        return add(li, add(label, box, D.face(), add(words, el('strong'), el('span', 'vo-org-row-line')), D.chip(M.MEMBER_LOOK.ready)), again);
      }, function (li, m) {
        var label = li.firstChild, box = label.children[0], b = a.client.branch(m.branch);
        box.checked = m.invited || picked.has(m.key); box.disabled = m.invited || !a.can();
        D.setFace(label.children[1], a.person(m.key));
        D.data(label.children[2].children[0], m.name);
        D.runsOn(label.children[2].children[1], m.key, m.why && m.state === 'needs_attention' ? m.why : b ? b.name : D.t('noBranch'));
        D.setChip(label.children[3], M.look(M.MEMBER_LOOK, m.state));
        li.lastChild.hidden = !a.can() || !(m.state === 'needs_attention' || m.state === 'invited');
      });
      every.hidden = !a.can() || !list.some(function (m) { return !m.invited; });
      sync();
    }
    function sync() { send.hidden = !a.can(); send.disabled = !picked.size; D.sayButton(send, !picked.size ? 'invite' : picked.size === 1 ? 'inviteChosenOne' : 'inviteChosen', { n: D.number(picked.size) }); }

    // ---- the branches: what they are is the office's (branch-window.js); here is where one is deleted
    var teams = card('setBranches', 'setBranchesHint'), teamRows = el('ul', 'vo-org-rows vo-org-teams'), teamNone = el('p', 'vo-org-hint', 'setBranchesNone'), teamAdd = D.button('setBranchAdd', 'plus', function () { root.VOBranches.open(null); });
    D.sayAttr(teamRows, 'aria-label', 'setBranches');
    add(teams, teamRows, teamNone, add(el('div', 'vo-org-actions'), teamAdd));
    function branches() {
      var B = root.officeBranches, list = B && root.VOBranches ? B.list() : [], can = a.can();
      teams.hidden = !(B && root.VOBranches);
      teamNone.hidden = list.length > 0; teamAdd.disabled = !can;
      D.list(teamRows, list, function (b) { return b.id; }, function (b) {
        var li = el('li', 'vo-org-row'), words = el('span', 'vo-org-row-words'), acts = el('div', 'vo-org-actions');
        add(acts, D.button('setBranchEdit', 'edit', function () { root.VOBranches.open(b.id); }), D.button('setBranchDelete', 'trash', function () { return root.VOBranches.remove(b.id).then(function () { setTimeout(branches, 60); }); }, 'ghost'));
        return add(li, D.face(), add(words, el('strong'), el('span', 'vo-org-row-line')), acts);
      }, function (li, b) {
        D.setFace(li.firstChild, { name: b.name, emoji: b.emoji, color: B.colorOf(b) });
        D.data(li.children[1].children[0], b.name);
        D.say(li.children[1].children[1], 'branchPeople', { people: D.count(B.people().filter(function (p) { return p.branch === b.id; }).length, 'personOne', 'personMany') });
        Array.prototype.forEach.call(li.lastChild.children, function (x) { x.disabled = !can; });
      });
    }
    root.addEventListener('vo:branches-changed', function () { if (host && host.isConnected) branches(); });

    // ---- the brakes
    var limits = card('setLimits', 'setLimitsHint'), paused = D.toggle('setPaused', 'setPausedHint', false, function (on, box) {
      box.disabled = true;
      a.client.post('pause', { paused: on, stop_running: false }, { rid: false }).then(function () { return a.client.load(); }).catch(function (e) { box.checked = !on; Org.failed(e); }).then(function () { box.disabled = !a.can(); });
    }), grid = el('div', 'vo-org-numbers'), numbers = {};
    var form = Org.draftForm(a, 'settings', function (c) {
      var body = {};
      if (c.limits) body.limits = c.limits;
      if (c.turnsAtOnce) body.turnsAtOnce = c.turnsAtOnce;
      // (sent back to where the office keeps it)
      if (c.quietMinutes && S.settings.quietMinutes != null) body.quietMinutes = c.quietMinutes;
      else if (c.quietMinutes) body.limits = Object.assign({}, body.limits, { quietMinutes: c.quietMinutes });
      if (c.writesPerHour) body.writesPerHour = c.writesPerHour;
      if (c.fileMb) body.files = { maxBytes: Math.round(c.fileMb * MB) };
      return a.client.post('settings', body, { rid: false }).then(function () { return a.client.load(); });
    }, function (v) {
      Object.keys(numbers).forEach(function (k) { var now = OWN[k] ? v[k] : (v.limits || {})[k]; numbers[k].closest('.vo-org-field').hidden = now == null; if (document.activeElement !== numbers[k]) numbers[k].value = now == null ? '' : now; numbers[k].disabled = !a.can(); });
      root.dispatchEvent(new CustomEvent('vo:org-settings-dirty', { detail: { dirty: form ? form.dirty : false } }));
    });
    LIMITS.concat(['quietMinutes', 'writesPerHour', 'turnsAtOnce', 'fileMb']).forEach(function (k) {
      var n = D.input('number');
      n.min = 1; n.inputMode = 'numeric';
      n.addEventListener('input', function () {
        var v = Math.round(Number(n.value));
        if (!(v >= 1)) return;
        if (OWN[k]) form.edit(k, v); else { var next = Object.assign({}, form.value.limits); next[k] = v; form.edit('limits', next); }
      });
      numbers[k] = n;
      grid.appendChild(D.field('limit_' + k, n));
    });
    // (off: these no longer count; how large a file may be and when you are told of silence are no limits on work)
    var free = Org.limitSwitch(a, { numbers: function (count) { LIMITS.concat(['writesPerHour', 'turnsAtOnce']).forEach(function (k) { numbers[k].closest('.vo-org-field').classList.toggle('is-off', !count); }); } });
    add(limits, paused, free.nodes[0], free.nodes[1], grid, form.bar);

    // ---- notes that did not arrive
    var notes = card('setNotes', 'setNotesHint'), noteRows = el('ul', 'vo-org-rows'), load = a.client.loader(function () { return Promise.all(['uncertain', 'failed'].map(function (s) { return a.client.get('deliveries?state=' + s); })); }, function (all) {
      var list = all[0].deliveries.concat(all[1].deliveries).map(M.normalize.delivery);
      notes.hidden = !list.length;
      D.list(noteRows, list, function (x) { return x.id + x.state; }, function (x) {
        var li = el('li', 'vo-org-row'), words = el('div', 'vo-org-row-words'), acts = el('div', 'vo-org-actions');
        ['delivered', 'resend', 'cancel'].forEach(function (how) { if (x.state === 'failed' && how === 'delivered') return; acts.appendChild(D.button('deliver_' + how, null, function () { return a.client.post('deliveries/' + encodeURIComponent(x.id) + '/resolve', { action: how }, { rid: false }).then(function () { return load.run(); }); })); });
        return add(li, add(words, el('strong'), el('span', 'vo-org-row-line'), D.time('vo-org-meta')), acts);
      }, function (li, x) {
        var w = li.firstChild;
        D.say(w.children[0], 'delivery_' + x.state, { name: a.person(x.agent).name });
        if (x.error) D.data(w.children[1], x.error); else D.say(w.children[1], 'needs_delivery');
        D.setTime(w.children[2], x.updated); li.lastChild.hidden = !a.can();
      });
    }, function (e) { notes.hidden = false; D.data(notes.querySelector('.vo-org-hint'), a.words(e)); });
    notes.hidden = true;
    notes.appendChild(noteRows);

    // ---- practice, and what the office can and cannot protect
    var practice = card('practiceTitle', 'practiceText'), enter = D.button('practiceTry', 'sparkle', function () { return Org.enterPractice(); }), leave = D.button('practiceRemove', 'trash', function () { return Org.removePractice().then(paint); });
    practice.appendChild(add(el('div', 'vo-org-actions'), enter, leave));
    var safe = card('setSafe', null), locked = el('p', 'vo-org-hint', 'setSafeLocked'), open = Org.openOfficeNote(a.client, 'settings');
    add(safe, open.node, el('p', 'vo-org-hint', 'setSafeRules'), locked, el('p', 'vo-org-hint', 'setSafeFiles'));
    add(node, state, rest);

    function paint() {
      var ok = S.status === 'ready' || (S.status === 'offline' && S.members.size);
      rest.hidden = !ok;
      if (!ok) {
        var mark = S.status + (S.error ? S.error.message : '');
        if (state.dataset.is !== mark) {
          state.dataset.is = mark;
          var again = D.button('tryAgain', 'refresh', function () { return a.client.load(); });
          state.replaceChildren(S.status === 'loading' || S.status === 'boot' ? el('p', 'vo-org-loading', 'loading') : S.status === 'signin' ? Org.signIn() : S.status === 'missing' ? D.empty('office', 'missingTitle', 'missingText', again) : D.empty('warn', S.status === 'offline' ? 'offlineTitle' : 'unavailableTitle', S.status === 'offline' ? 'offlineNote' : 'unavailableText', again));
          if (S.status === 'unavailable' && S.error && S.error.message) D.data(state.querySelector('.vo-empty-text'), S.error.message);
        }
        return;
      }
      state.dataset.is = ''; state.replaceChildren();
      if (!S.canManage) state.appendChild(el('p', 'vo-org-note', 'readOnly'));
      people(); branches();
      var set = S.settings || {};
      paused.box.checked = !!(set.company && set.company.paused); paused.box.disabled = !a.can();
      form.base({ limits: set.limits || {}, turnsAtOnce: set.turnsAtOnce, writesPerHour: set.writesPerHour, quietMinutes: set.quietMinutes != null ? set.quietMinutes : (set.limits || {}).quietMinutes, fileMb: set.files && set.files.maxBytes ? Math.max(1, Math.round(set.files.maxBytes / MB)) : undefined });
      free.paint(set.limitsOff && set.limitsOff.office ? set.limitsOff.office.at : 0);
      leave.hidden = !S.practice.exists; enter.disabled = leave.disabled = !a.can();
      D.sayButton(enter, S.practice.exists ? 'practiceOpen' : 'practiceTry');
      locked.hidden = S.passcode !== true; open.paint(true);
    }
    return { node: node, paint: paint, load: function () { load.run(); }, stop: load.stop, form: form, change: function (c) {
      if (c.type === 'overview' && document.hidden) return;
      paint();
      if (c.type === 'org.delivery' || c.type === 'reload') load.soon();
    } };
  }

  function mount(where) {
    host = where;
    if (!host) return null;
    if (!ui) { ui = build(); off = Org.client('office').on(function (c) { if (host && host.isConnected && host.getClientRects().length) ui.change(c); else idle(); }); }
    host.replaceChildren(ui.node);
    if (!release) release = Org.client('office').hold();
    ui.paint();
    if (Org.client('office').state.status === 'ready') ui.load();
    return host;
  }
  // (Settings closed or on another category: the stream is given back)
  function idle() { if (release && !(host && host.isConnected && host.getClientRects().length)) { release(); release = null; } }
  setInterval(idle, 5000);

  root.addEventListener('vo:languagechange', function () { if (ui) { D.repaint(ui.node); ui.paint(); } });
  Org.settings = { mount: mount, dirty: function () { return !!(ui && ui.form.dirty); }, reset: function () { if (ui) ui.form.discard(); }, stop: function () { if (off) off(); if (ui) ui.stop(); ui = null; idle(); } };
})(window);
