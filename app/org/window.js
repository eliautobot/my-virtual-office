/* Organization layer: the Company window (contract section 10).
 *
 * A floating window like the office's others (vo-window-frame.js moves and sizes it, vo-window-stack.js keeps its place
 * among them), so the office stays in sight while you work; on a phone it fills the screen. Tabs: Company, Branches,
 * Jobs, Inbox. Key O opens and closes it.
 * Only this file, the card line and the client are on the page from the start; the screens load when they are first
 * needed (index.html's x-vo-lazy links, part "org").
 * window.VOOrg:
 *   open(route)   { tab, branch, part, job, section, thread, to, compose } ; toggle() ; close()
 *   mountSettings(host)        Settings > Organization (settings.js) in host; settingsDirty(), resetSettings()
 *   mountLauncher(host, kind, before)  the button that opens it: 'dock' | 'menu' | 'bar'. It hides itself in an office without
 *                              the organization layer and carries the number of things that need a person
 *   openJob(id), openBranch(id)  the same, for a click on something in the office
 *   enterPractice(), removePractice(), use('office' | 'practice')  which company the window shows. The two have a client
 *                 and screens of their own, so nothing of one can show up in the other */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  if (Org.open) return;
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var REOPEN = 'vo-org-reopen', GEOM = 'vo-org-window', ROUTE = 'vo-org-route', MIN_W = 360, MIN_H = 380, PHONE = '(max-width: 640px)', TICK_MS = 30000;
  var TABS = [{ id: 'company', text: 'tabCompany', icon: 'office' }, { id: 'branches', text: 'tabBranches', icon: 'teams' }, { id: 'jobs', text: 'tabJobs', icon: 'list' }, { id: 'inbox', text: 'tabInbox', icon: 'chat' }];
  var win = null, parts = {}, frame = null, opener = null, release = null, tick = 0, full = false, folded = null, launchers = [];
  var clients = {}, apps = {}, kind = 'office', closedNotes = {};

  Org.calm = function () { return !!(document.documentElement.dataset.voMotion === 'reduced' || document.body.classList.contains('vo-calm') || root.matchMedia('(prefers-reduced-motion: reduce)').matches); };
  // (a lost connection is said once, in the window, not by everything that wanted to read)
  Org.failed = function (e) { if (e && e.code === 'offline') return; toast(words(e), 'error'); };
  function toast(text, tone) { if (root.VOUI && root.VOUI.toast) root.VOUI.toast(text, { kind: tone || 'info' }); }
  function phone() { return root.matchMedia(PHONE).matches; }
  function client(which) {
    if (!clients[which]) {
      clients[which] = Org.createClient(which);
      clients[which].on(function (c) { heard(which, c); });
    }
    return clients[which];
  }
  Org.client = client;

  /** The screens, loaded once. */
  function whenLoaded(then) {
    function here() { return !!(Org.views && Org.views.company && Org.views.branches && Org.views.jobs && Org.views.inbox && Org.jobPage && Org.replay && Org.thread && Org.settings); }
    if (here()) { then(); return; }
    if (typeof root._voLazyLoad !== 'function') { toast(D.t('errParts'), 'error'); return; }
    root._voLazyLoad('org', function () { if (here()) then(); else toast(D.t('errParts'), 'error'); });
  }

  // ---------------------------------------------------------------- signing in, and an office without a passcode
  /** Only a signed-in page sees the company: where to sign in. The way back leads to this page and opens the window. */
  Org.signIn = function () {
    var a = el('a', 'vo-btn vo-btn--primary'), box;
    a.href = '/login.html?next=' + encodeURIComponent(root.location.pathname + root.location.search + root.location.hash);
    a.addEventListener('click', function () { try { root.sessionStorage.setItem(REOPEN, '1'); } catch (e) { /* the window is only not opened by itself */ } });
    add(a, D.icon('key'), el('span', '', 'signIn'));
    box = D.empty('lock', 'signInTitle', 'signInText', a);
    box.classList.add('vo-org-signin');
    return box;
  };
  /** Without a passcode the office cannot tell who answers. Said once in each place ('answers', 'settings') until it is
   *  closed there. Returns { node, paint(shown) }. */
  Org.openOfficeNote = function (c, where) {
    var node = el('div', 'vo-org-note vo-org-open'), key = 'vo-org-open-office:' + where;
    node.setAttribute('role', 'note');
    add(node, D.icon('warn'), el('span', '', 'openOffice'), D.button('openOfficeSet', 'lock', function () { if (phone()) close(); root.VOUI.openSettings('security'); }), D.iconButton('close', 'openOfficeClose', function () {
      closedNotes[where] = true;
      try { root.localStorage.setItem(key, '1'); } catch (e) { /* it comes back with the next page */ }
      paint();
    }));
    var wanted = false;
    function seen() { try { return root.localStorage.getItem(key) === '1'; } catch (e) { return false; } }
    function paint() { node.hidden = !wanted || closedNotes[where] || seen() || c.kind === 'practice' || c.state.passcode !== false; }
    paint();
    return { node: node, paint: function (shown) { wanted = !!shown; paint(); } };
  };

  // ---------------------------------------------------------------- words for errors
  function words(e) {
    if (!e) return '';
    if (e.code === 'unsure') return D.t('errUnsure');
    if (e.code === 'offline') return D.t('errOffline');
    if (e.code === 'stale') return D.t('staleNote');
    return (e.message && root.VOI18n && root.VOI18n.said ? root.VOI18n.said(e.message) : e.message) || D.t('errOther', { code: e.code || e.status || '?' });
  }

  // ---------------------------------------------------------------- what every screen gets
  function makeApp(which) {
    var c = client(which), S = c.state, stack = [], app, views = {}, shown = null;
    var bar = D.tabs('vo-org-tabs', 'companyParts', TABS, function (id) { go({ tab: id }); });
    var body = el('div', 'vo-org-views');
    function person(key) {
      var m = c.member(key), b = m && m.branch ? c.branch(m.branch) : null;
      return m ? { key: key, name: m.name, emoji: m.emoji, color: b ? b.color : '', branch: m.branch } : { key: key, name: key, emoji: '', color: '', branch: '' };
    }
    // (a name to put into a sentence; mid: inside it, not at its start)
    function name(k, id, mid) { return k === 'human' ? [mid ? 'youMid' : 'you'] : k === 'system' || !id ? [mid ? 'theOfficeMid' : 'theOffice'] : person(id).name; }
    app = {
      client: c, node: el('div', 'vo-org-app'), words: words, person: person, name: name,
      branchName: function (id) { var b = c.branch(id); return b ? b.name : id === 'UNASSIGNED' ? D.t('noBranch') : id || ''; },
      author: function (k, id) { return k === 'human' ? { name: D.t('you'), emoji: '🧑' } : k === 'system' ? { name: D.t('theOffice'), emoji: '🏢' } : person(id); },
      putName: function (node, k, id) { var n = name(k, id); return Array.isArray(n) ? D.say(node, n) : D.data(node, n); },
      can: function () { return S.canManage === true && S.status !== 'missing' && S.status !== 'unavailable'; },
      draft: function (key) { return which + ':' + key; },
      failed: Org.failed, tell: function (key, vars) { toast(D.t(key, vars), 'success'); },
      confirm: function (o) { return root.VOUI.confirm({ title: D.t(o.title, o.vars), body: [].concat(o.body).map(function (k) { return D.t(k, o.vars); }).join('\n\n'), check: o.check ? D.t(o.check) : '', icon: o.icon, okLabel: D.t(o.ok), cancelLabel: D.t('never'), danger: !!o.danger }); },
      /** People for a picker, whoever can start at once first. */
      workers: function (branch, ready) {
        return c.members().filter(function (m) { return !ready || m.state === 'ready'; }).sort(function (a, b) { return (b.branch === branch) - (a.branch === branch) || a.name.localeCompare(b.name); })
          .map(function (m) { var p = person(m.key); return { id: m.key, name: m.name, emoji: p.emoji, color: p.color, hint: [app.branchName(m.branch), m.role].filter(Boolean).join(' · ') }; });
      },
      go: go, back: back, fold: fold, unfold: unfold, close: close,
      settings: function () { if (root.VOUI && root.VOUI.openSettings) { if (phone()) close(); root.VOUI.openSettings('organization'); } }
    };
    app.ctx = { name: name, branch: app.branchName, when: D.when, review: function (id) { var b = c.branch(id); return b ? b.review : 'none'; } };
    add(app.node, bar.bar, body);

    function view(id) { if (!views[id]) { views[id] = Org.views[id](app); views[id].node.id = D.uid('view'); body.appendChild(views[id].node); } return views[id]; }
    function go(route, keep) {
      var tab = route.tab || 'company', v = view(tab);
      if (!keep && shown && JSON.stringify(shown) !== JSON.stringify(route)) stack.push(shown);
      if (stack.length > 30) stack.shift();
      if (shown && shown.tab !== tab && views[shown.tab].hide) views[shown.tab].hide();
      shown = Object.assign({}, route, { tab: tab });
      bar.pick(tab, v.node);
      D.only(body, v.node);
      try { root.sessionStorage.setItem(ROUTE + ':' + which, JSON.stringify(shown)); } catch (e) { /* the place is only not remembered */ }
      if (S.members.size || S.branches.size || S.status === 'ready') v.show(shown);
    }
    /** One step back; a page that covers its list goes back to the list. */
    function back(list) { var last = stack.pop(); go(last || list || { tab: shown.tab }, true); }
    app.start = function (route) {
      if (route) go(route); else if (shown) go(shown, true); else {
        var saved = null;
        try { saved = JSON.parse(root.sessionStorage.getItem(ROUTE + ':' + which)); } catch (e) { saved = null; }
        go(saved && Org.views[saved.tab] ? saved : { tab: 'company' }, true);
      }
    };
    app.stop = function () { if (shown && views[shown.tab].hide) views[shown.tab].hide(); };
    app.change = function (ch) {
      bar.badge('inbox', S.needsTotal, 'needsCount');
      if (!shown) return;
      // (everything was read again: the screen in sight reads its own part again, showing it once more does that)
      if (ch.type === 'reload') views[shown.tab].show(shown); else views[shown.tab].change(ch);
    };
    app.route = function () { return shown; };
    app.change({ type: 'start' });
    return app;
  }

  // ---------------------------------------------------------------- the frame
  function build() {
    win = el('section', 'vo-org-window');
    win.setAttribute('role', 'dialog');
    win.setAttribute('data-i18n-skip', '');
    win.hidden = true;
    var head = el('header', 'vo-org-head'), title = el('h1', 'vo-window-title', 'companyTitle'), live = el('span', 'vo-org-live');
    title.id = D.uid('title');
    win.setAttribute('aria-labelledby', title.id);
    live.setAttribute('role', 'status');
    parts.live = live;
    parts.max = D.iconButton('maximize', 'windowFull', function () { full = !full; place(); });
    parts.max.classList.add('vo-org-max');
    add(head, D.icon('teams', 'vo-window-icon'), title, live, D.iconButton('gear', 'openSettings', function () { app().settings(); }), parts.max, D.iconButton('close', 'windowClose', function () { close(); }));
    parts.notice = el('div', 'vo-org-notice'); parts.notes = el('div'); parts.practice = practiceBar();
    add(parts.notice, parts.practice.node, parts.notes);
    parts.problem = el('div', 'vo-org-problem');
    parts.host = el('div', 'vo-org-host');
    add(win, head, parts.notice, parts.problem, parts.host);
    document.body.appendChild(win);
    if (root.VOWindowFrame) {
      var from = null;
      frame = root.VOWindowFrame.attach(win, {
        head: head,
        can: function () { return !phone() && !full; },
        start: function () { from = rect(); },
        move: function (dx, dy, p, how, dir) {
          var b = { left: 8, top: 8, right: root.innerWidth - 8, bottom: root.innerHeight - 8 };
          put(how === 'move' ? root.VOWindowFrame.moved(from, dx, dy, b, 120) : root.VOWindowFrame.resized(from, dir, dx, dy, { min: { width: MIN_W, height: MIN_H }, bounds: b }));
        },
        end: function () { try { root.localStorage.setItem(GEOM, JSON.stringify(rect())); } catch (e) { /* the place is only not remembered */ } },
        dblclick: function () { full = !full; place(); }
      });
      head.addEventListener('dblclick', function (ev) { if (full && !phone() && !ev.target.closest('button')) { full = false; place(); } });
    }
    win.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !ev.defaultPrevented) { ev.preventDefault(); ev.stopPropagation(); close(); } });
    win.addEventListener('pointerdown', raise, true);
    win.addEventListener('focusin', raise);
    root.addEventListener('resize', function () { if (shown()) place(); });
    root.matchMedia(PHONE).addEventListener('change', function () { if (shown()) { trap(false); trap(true); } });
  }
  function raise() { if (root.VOWindowStack && root.VOWindowStack.raise) root.VOWindowStack.raise(win); }
  function rect() { var r = win.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; }
  function put(r) { ['left', 'top', 'width', 'height'].forEach(function (k) { win.style[k] = Math.round(r[k]) + 'px'; }); }
  function place() {
    var vw = root.innerWidth, vh = root.innerHeight, saved = null;
    win.classList.toggle('is-full', full);
    D.sayAttr(parts.max, 'aria-label', full ? 'windowSmall' : 'windowFull'); D.sayAttr(parts.max, 'title', full ? 'windowSmall' : 'windowFull');
    D.setIcon(parts.max, full ? 'restore' : 'maximize');
    if (phone()) { ['left', 'top', 'width', 'height'].forEach(function (k) { win.style[k] = ''; }); return; }
    if (full) { put({ left: 8, top: 8, width: vw - 16, height: vh - 16 }); return; }
    try { saved = JSON.parse(root.localStorage.getItem(GEOM)); } catch (e) { saved = null; }
    if (!saved || ![saved.left, saved.top, saved.width, saved.height].every(isFinite)) {
      var w = Math.min(1040, vw - 48), h = Math.min(760, vh - 48);
      saved = { left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h };
    }
    var width = Math.max(Math.min(MIN_W, vw - 16), Math.min(saved.width, vw - 16)), height = Math.max(Math.min(MIN_H, vh - 16), Math.min(saved.height, vh - 16));
    put({ width: width, height: height, left: Math.max(8 - width + 120, Math.min(saved.left, vw - 120)), top: Math.max(8, Math.min(saved.top, vh - 56)) });
  }
  function shown() { return !!win && !win.hidden; }
  // (a phone: the window is the whole screen, so Tab stays inside like in the office's other full windows)
  function trap(on) {
    if (!root.VOUI || !root.VOUI.openWindow) return;
    if (on && phone()) { root.VOUI.openWindow(win, { opener: opener, scrim: false, onClose: close }); win.setAttribute('aria-modal', 'true'); parts.trapped = true; }
    else if (!on && parts.trapped) { root.VOUI.closeWindow(win); parts.trapped = false; win.setAttribute('aria-modal', 'false'); }
  }

  // ---------------------------------------------------------------- opening and closing
  function app() { if (!apps[kind]) { apps[kind] = makeApp(kind); parts.host.appendChild(apps[kind].node); } return apps[kind]; }
  function open(route) { whenLoaded(function () { show(route); }); }
  function show(route) {
    if (!win) build();
    if (folded) unfold();
    var was = shown();
    if (!was) { var a = document.activeElement; opener = a && a !== document.body ? a : null; }
    win.hidden = false;
    win.setAttribute('aria-modal', 'false');
    if (!was) { place(); trap(true); }
    raise();
    var mine = app();
    D.only(parts.host, mine.node);
    if (!release) release = mine.client.hold();
    mine.start(route && Object.keys(route).length ? route : null);
    paintFrame();
    clearInterval(tick);
    tick = setInterval(function () { if (shown() && !document.hidden) win.querySelectorAll('time[datetime]').forEach(function (n) { if (n.getClientRects().length) D.repaint(n); }); }, TICK_MS);
    if (!was || (route && !win.contains(document.activeElement))) requestAnimationFrame(function () { if (shown() && !win.contains(document.activeElement)) { var t = win.querySelector('.vo-org-tabs [aria-selected="true"]'); if (t) t.focus({ preventScroll: true }); } });
    emit(true);
  }
  function close() {
    if (!shown() && !folded) return;
    if (folded) unfold(true);
    var had = win.contains(document.activeElement);
    if (apps[kind]) apps[kind].stop();
    trap(false);
    win.hidden = true;
    clearInterval(tick);
    if (release) { release(); release = null; }
    if (had && opener && opener.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
    else if (had && document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    emit(false);
  }
  function emit(on) { launchers.forEach(function (l) { l.button.classList.toggle('is-active', on); l.button.setAttribute('aria-expanded', String(on)); }); root.dispatchEvent(new CustomEvent('vo:org-window', { detail: { open: on } })); }
  function use(next) {
    if (next === kind) return;
    if (apps[kind]) apps[kind].stop();
    if (release) { release(); release = null; }
    if (kind === 'practice') { clients.practice.stop(); if (apps.practice) apps.practice.node.remove(); delete clients.practice; delete apps.practice; }
    kind = next;
    if (shown()) open({ tab: 'company' });
  }

  /** The replay's bar stands alone at the edge of the office; the window waits behind its Back button. */
  function fold(bar) {
    if (folded) return;
    folded = el('div', 'vo-org-fold');
    folded.setAttribute('data-i18n-skip', '');
    folded.setAttribute('role', 'region');
    D.sayAttr(folded, 'aria-label', 'replay');
    folded.home = bar.parentNode;
    add(folded, D.button('foldBack', 'restore', function () { unfold(); }), bar);
    document.body.appendChild(folded);
    trap(false);
    win.hidden = true;
    var b = folded.querySelector('button');
    b.focus({ preventScroll: true });
  }
  function unfold(quiet) {
    if (!folded) return;
    var bar = folded.querySelector('.vo-org-player'), home = folded.home, old = folded;
    folded = null;
    if (bar) home.insertBefore(bar, home.firstChild);
    old.remove();
    if (quiet) return;
    win.hidden = false; place(); trap(true); raise();
    var back = bar && bar.querySelector('.vo-org-player-row button:not([disabled])');
    if (back) back.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- what the frame says
  function paintFrame() {
    if (!win) return;
    var c = client(kind), S = c.state, ok = S.status === 'ready';
    parts.live.hidden = S.status === 'signin' || S.status === 'missing';
    parts.live.dataset.state = kind === 'practice' ? 'practice' : ok && S.live ? 'live' : S.status === 'offline' ? 'off' : 'wait';
    D.say(parts.live, kind === 'practice' ? 'livePractice' : ok && S.live ? 'liveOn' : S.status === 'offline' ? 'liveOff' : 'liveWait');
    var notes = [];
    if (S.status === 'offline') notes.push({ id: 'offline', tone: 'bad', icon: 'warn', text: 'offlineNote', button: 'tryAgain', run: function () { return c.load(); } });
    if (ok && !S.canManage) notes.push({ id: 'readonly', tone: 'info', icon: 'lock', text: 'readOnly' });
    if (ok && S.settings.company && S.settings.company.paused) notes.push({ id: 'paused', tone: 'wait', icon: 'pause', text: 'pausedNote', button: S.canManage ? 'resumeAll' : '', run: function () { return c.post('pause', { paused: false }, { rid: false }).then(function () { return c.load(); }); } });
    paintPractice(c);
    D.list(parts.notes, notes, function (n) { return n.id; }, function (n) {
      var row = el('p', 'vo-org-notice-row');
      add(row, D.icon(n.icon), el('span', '', n.text), n.button ? D.button(n.button, null, n.run) : null);
      return row;
    }, function (row, n) { row.dataset.tone = n.tone; });
    // (nothing was read yet: the whole window says why)
    var stuck = !ok && S.status !== 'offline' ? S.status : S.status === 'offline' && !S.members.size && !S.branches.size ? 'offline' : '';
    parts.problem.hidden = !stuck;
    parts.host.hidden = !!stuck;
    var mark = stuck + (S.error ? S.error.message : '');
    if (stuck && parts.problem.dataset.is !== mark) {
      var again = D.button('tryAgain', 'refresh', function () { return c.load(); });
      var box = stuck === 'boot' || stuck === 'loading' ? el('p', 'vo-org-loading', 'loading') : stuck === 'signin' ? Org.signIn() : stuck === 'missing' ? D.empty('office', 'missingTitle', 'missingText', again) : stuck === 'offline' ? D.empty('warn', 'offlineTitle', 'offlineNote', again) : D.empty('warn', 'unavailableTitle', 'unavailableText', again);
      if (stuck === 'unavailable' && S.error && S.error.message) D.data(box.querySelector('.vo-empty-text'), S.error.message);
      parts.problem.replaceChildren(box);
    }
    parts.problem.dataset.is = mark;
  }
  // ---------------------------------------------------------------- the Practice company
  /** A recording the person plays step by step; it waits when it needs their answer (office_org PracticeCompany). */
  function practiceBar() {
    var node = el('div', 'vo-org-notice-row'), text = el('span'), next = D.button('practiceNext', 'play', function () {
      var c = client('practice');
      function step() { return c.post('practice', { action: 'next' }, { rid: false }); }
      // (a question and the wait it causes are one step for the person: answered in between, the recording would not fit)
      return step().then(function (d) { return d.practice.waiting_for || d.practice.finished ? d : c.get('approvals').then(function (open) { return open.approvals.length ? step() : d; }); })
        .then(function (d) { c.state.practice = d.practice; paintFrame(); });
    }, 'primary'), again = D.button('practiceAgain', 'refresh', function () { return removePractice().then(enterPractice); });
    node.dataset.tone = 'practice';
    text.setAttribute('role', 'status');
    add(node, D.icon('sparkle'), text, next, again, D.button('practiceBack', null, function () { use('office'); }), D.iconButton('trash', 'practiceRemove', function () { return removePractice(); }));
    return { node: node, text: text, next: next, again: again };
  }
  function paintPractice(c) {
    var P = parts.practice, now = c.state.practice;
    P.node.hidden = kind !== 'practice';
    if (P.node.hidden) return;
    var wait = now.waiting_for;
    if (now.ended) D.data(P.text, now.ended);
    else if (now.finished) D.say(P.text, 'practiceOver');
    else if (wait) D.say(P.text, 'practiceWaits');
    else D.say(P.text, 'practiceNote', { n: D.number(now.step || 0), total: D.number(now.steps || 0) });
    P.next.hidden = !!now.finished; P.next.disabled = !!wait;
    P.again.hidden = !now.finished;
  }
  function enterPractice() {
    var c = client('office');
    return (c.state.practice.exists ? Promise.resolve() : c.post('practice', { action: 'start' }, { rid: false })).then(function (d) {
      if (d) c.state.practice = d.practice;
      if (root.VOUI && document.getElementById('main-menu-panel') && document.getElementById('main-menu-panel').classList.contains('open')) root.toggleMainMenu();
      use('practice');
      open({ tab: 'company' });
    });
  }
  function removePractice() {
    var c = client('office');
    return c.post('practice', { action: 'remove' }, { rid: false }).then(function (d) { c.state.practice = d.practice; D.drafts.clearAll('practice:'); use('office'); });
  }

  function heard(which, c) {
    if (which === 'office') { paintLaunchers(c); if (c.type === 'reload') reopen(); }
    // (removed in another tab: back to the real company)
    if (which === 'practice' && kind === 'practice' && c.type === 'status' && clients.practice.state.status === 'missing') { setTimeout(function () { use('office'); }, 0); return; }
    // (answering the question it waited for lets the recording go on)
    if (which === 'practice' && c.type === 'org.approval') clients.practice.load();
    // (signed out: what was on the screens leaves the page with them; the person's own drafts stay)
    if (c.type === 'status' && clients[which].state.status === 'signin' && apps[which]) { if (which === kind && folded) unfold(); apps[which].stop(); apps[which].node.remove(); delete apps[which]; }
    if (which !== kind) return;
    if (c.type === 'reload' && !apps[kind] && shown()) { D.only(parts.host, app().node); apps[kind].start(null); }
    if (!apps[kind]) { paintFrame(); return; }
    if (/^(status|live|access|reload|overview|org\.settings)$/.test(c.type)) paintFrame();
    if (shown() || folded) apps[kind].change(c);
  }

  // ---------------------------------------------------------------- the buttons that open it
  /** Signed in: the window opens where it was. (Asked once the company can be read: until then the wish is kept.) */
  function reopen() {
    var back = false;
    try { back = root.sessionStorage.getItem(REOPEN) === '1'; root.sessionStorage.removeItem(REOPEN); } catch (e) { back = false; }
    if (back && !shown()) open();
  }
  // (the page's own start comes first: what the badge says is asked for when the browser has time)
  function later(fn) { if (root.requestIdleCallback) root.requestIdleCallback(fn, { timeout: 4000 }); else setTimeout(fn, 1500); }
  function mountLauncher(host, how, before) {
    if (!host) return null;
    var inMenu = how === 'menu', bare = how === 'bar', b = el('button', inMenu ? 'vo-menu-item' : 'vo-btn' + (bare ? ' vo-btn--icon vo-btn--ghost' : ''));
    b.type = 'button';
    b.dataset.voOrgOpen = how || 'dock';
    b.setAttribute('data-i18n-skip', '');
    b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
    if (inMenu) b.setAttribute('role', 'menuitem');
    var badge = el('span', 'vo-badge vo-badge--count vo-org-badge');
    badge.hidden = true;
    add(b, D.icon('teams'), bare ? null : el('span', inMenu ? '' : 'vo-btn-label', 'companyTitle'), badge);
    b.hidden = true;
    b.addEventListener('click', function () { if (inMenu) open(); else toggle(); });
    host.insertBefore(b, before || null);
    launchers.push({ button: b, badge: badge });
    later(function () { client('office').watch(); });
    paintLaunchers({ type: 'start' });
    return b;
  }
  function paintLaunchers(c) {
    var S = client('office').state, n = S.needsTotal, gone = S.status === 'missing' || S.status === 'boot' || S.status === 'loading';
    launchers.forEach(function (l) {
      l.button.hidden = gone;
      l.badge.hidden = !n;
      D.data(l.badge, n > 99 ? '99+' : String(n));
      D.sayAttr(l.button, 'aria-label', n ? 'launcherNeeds' : 'companyTitle', { n: D.number(n) });
      D.sayAttr(l.button, 'title', 'launcherTitle');
    });
    if (c.type === 'overview' && c.more && !(shown() && kind === 'office')) toast(D.t('needsToast'), 'warning');
  }
  function toggle() { if (shown()) close(); else open(); }

  // Escape also closes it when the focus is nowhere (what was focused has just left the screen), if it is the front one
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || ev.defaultPrevented || !shown() || document.activeElement !== document.body || document.body.classList.contains('vo-modal-open')) return;
    if (root.VOWindowStack && root.VOWindowStack.top && root.VOWindowStack.top('window') && root.VOWindowStack.top('window') !== win) return;
    ev.preventDefault();
    close();
  });
  // O opens and closes it, by the rules of the office's other keys (ui-modern.js initKeyboard)
  document.addEventListener('keydown', function (ev) {
    if ((ev.key !== 'o' && ev.key !== 'O') || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat || root.editMode) return;
    var t = ev.target, typing = t && t.nodeType === 1 && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|submit|reset|file)$/.test(t.type)));
    if (typing || (document.body.classList.contains('vo-modal-open') && !shown()) || !clients.office || clients.office.state.status === 'missing') return;
    ev.preventDefault();
    toggle();
  });
  // the interface language changed: every label in place
  root.addEventListener('vo:languagechange', function () {
    [win, folded].concat(launchers.map(function (l) { return l.button; })).forEach(function (n) { if (n) D.repaint(n); });
    if (win && apps[kind]) apps[kind].change({ type: 'directory' });
  });

  Object.assign(Org, {
    mountSettings: function (host) { whenLoaded(function () { Org.settings.mount(host); }); },
    settingsDirty: function () { return !!(Org.settings && Org.settings.dirty()); },
    resetSettings: function () { if (Org.settings) Org.settings.reset(); },
    openJob: function (id) { use('office'); open({ tab: 'jobs', job: id }); }, openBranch: function (id, part) { use('office'); open(part ? { tab: 'branches', branch: id, part: part } : { tab: 'branches', branch: id }); },
    enterPractice: enterPractice, removePractice: removePractice, open: open, close: close, toggle: toggle, use: use, mountLauncher: mountLauncher, fold: fold, unfold: unfold, words: words, toast: toast });
  Object.defineProperty(Org, 'kind', { get: function () { return kind; } });
  Object.defineProperty(Org, 'isOpen', { get: shown });
})(window);
