/* Organization layer: the Inbox. What waits for a person comes first, then every conversation of the company. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  Org.views = Org.views || {};

  /** The things only a person can settle, one row each with what to do about it. Used here and on the Company tab.
   *  most: how many to show. Returns { node, paint(), count }. */
  var ICON = { approval: 'shield', assign: 'agents', owner_gone: 'agents', waiting: 'chat', delivery: 'help', onboarding: 'agents', quiet: 'clock' };
  var SETTLE = { uncertain: ['delivered', 'resend', 'cancel'], failed: ['resend', 'cancel'] };
  Org.needsList = function (app, most) {
    var rows = el('ul', 'vo-org-needs'), S = app.client.state;
    D.sayAttr(rows, 'aria-label', 'needsTitle');
    function refresh() { return app.client.refresh(); }
    function post(path, body, rid) { return app.client.post(path, body, { rid: rid }).then(refresh); }
    function look(n) { app.go(n.job ? { tab: 'jobs', job: n.job } : n.thread ? { tab: 'inbox', thread: n.thread } : { tab: 'branches', branch: n.branch, part: 'people' }); }
    function make(n) {
      var li = el('li', 'vo-org-need'), words = el('div', 'vo-org-need-words'), acts = el('div', 'vo-org-actions');
      function change(b) { b.classList.add('is-change'); acts.appendChild(b); }
      add(words, el('strong'), el('p', 'vo-org-need-line'), el('p', 'vo-org-need-detail'));
      if (n.kind === 'approval') {
        [true, false].forEach(function (yes) {
          change(D.button((yes ? 'yes_' : 'no_') + n.ask, yes ? 'check' : 'close', function () {
            return app.client.post('approvals/' + encodeURIComponent(n.id), { approved: yes }).then(function () { app.tell(yes ? 'saidYes' : 'saidNo'); return refresh(); });
          }, yes ? 'primary' : ''));
        });
        if (n.job || n.thread) acts.appendChild(D.button('lookCloser', null, function () { look(n); }, 'ghost'));
      } else if (n.kind === 'delivery') {
        (SETTLE[n.delivery] || []).forEach(function (how, i) { change(D.button('deliver_' + how, null, function () { return post('deliveries/' + encodeURIComponent(n.id) + '/resolve', { action: how }, false); }, i ? '' : 'primary')); });
      } else if (n.kind === 'onboarding') {
        change(D.button('inviteAgain', 'refresh', function () { return post('invites/' + encodeURIComponent(n.id) + '/resend', {}, false); }, 'primary'));
        acts.appendChild(D.button('open', null, function () { look(n); }, 'ghost'));
      } else if (n.kind === 'quiet') {
        change(D.button('actNudge', 'wave', function () { return app.client.post('jobs/' + encodeURIComponent(n.job) + '/nudge', { note: D.t('nudgeText') }).then(function () { app.tell('nudged', { name: app.name('agent', li.__need.agent) }); return refresh(); }); }, 'primary'));
        change(D.button('actGive', 'agents', function () { app.go({ tab: 'jobs', job: n.job, act: 'give' }); }));
        acts.appendChild(D.button('lookCloser', null, function () { look(n); }, 'ghost'));
      } else acts.appendChild(D.button(n.kind === 'waiting' ? 'actAnswer' : 'actAssign', 'chev', function () { look(n); }, 'primary'));
      return add(li, el('span', 'vo-org-need-icon'), words, acts);
    }
    function fill(li, n) {
      li.__need = n;
      var words = li.children[1], name = words.children[0], line = words.children[1], detail = words.children[2], who = { name: n.agent ? app.person(n.agent).name : '' };
      D.setIcon(li.firstChild, ICON[n.kind] || 'info');
      if (n.kind === 'delivery') D.say(name, 'delivery_' + n.delivery, who); else if (n.kind === 'onboarding') D.say(name, 'memberStuckTitle', who); else D.data(name, n.title);
      D.say(line, n.kind === 'approval' ? 'needs_' + n.ask : 'needs_' + n.kind, { name: n.agent ? who.name : ['theOffice'] });
      var text = n.kind === 'delivery' ? n.title : n.detail;
      D.data(detail, text); detail.hidden = !text;
      li.querySelectorAll('.is-change').forEach(function (b) { b.hidden = !app.can(); });
    }
    var api = { node: rows, count: 0, paint: function () { api.count = S.needsTotal; D.list(rows, most ? S.needs.slice(0, most) : S.needs, function (n) { return n.kind + ':' + n.id + ':' + n.delivery; }, make, fill); rows.hidden = !S.needs.length; } };
    return api;
  };

  /** What a conversation is called. */
  function title(app, t) {
    if (t.kind === 'company') return D.t('threadCompany');
    if (t.kind === 'branch') return app.branchName(t.branch) + (t.session ? ' · ' + t.session : '');
    if (t.kind === 'job') return '#' + t.number + ' ' + t.title;
    return t.people.map(function (k) { return app.person(k).name; }).join(' · ');
  }

  Org.views.inbox = function (app) {
    var node = el('div', 'vo-org-split'), side = el('div', 'vo-org-side'), main = el('div', 'vo-org-main'), route = {}, threads = [], load = null;
    var needs = Org.needsList(app), show = '', calm = D.empty('check', 'inboxCalm', 'inboxCalmHint'), openNote = Org.openOfficeNote(app.client, 'answers'), needsBox = el('section', 'vo-org-block'), talks = el('section', 'vo-org-block'), rows = el('ul', 'vo-org-rows'), none = D.empty('chat', 'inboxNone', 'inboxNoneHint'), idle = D.empty('chat', 'inboxPick', 'inboxPickHint');
    var write = D.picker({ label: 'inboxWrite', placeholder: 'inboxWrite', options: function () {
      return app.client.branches().map(function (b) { return { id: 'branch:' + b.id, name: b.name, emoji: b.emoji, color: b.color, hint: D.t('aBranch') }; }).concat(app.workers('', false).filter(function (p) { return app.client.member(p.id).invited; }).map(function (p) { return Object.assign({}, p, { id: 'agent:' + p.id }); }));
    }, onPick: function (id) {
      if (!id) return;
      write.set('');
      app.go({ tab: 'inbox', to: id });
    } });
    /** The conversation an address already has: with a branch, or between the person and an agent. */
    function known(to) {
      var k = to.slice(to.indexOf(':') + 1), team = to.indexOf('branch:') === 0;
      return threads.find(function (t) { return team ? t.kind === 'branch' && t.branch === k : t.kind === 'direct' && t.mine && t.people[0] === k; });
    }
    var talk = Org.thread(app, { onThread: function (id) { app.go({ tab: 'inbox', thread: id }, true); if (load) load.soon(); } }), page = el('article', 'vo-org-page'), head = el('h2', 'vo-org-title'), link = D.button('open', 'chev', function () {
      var t = threads.find(function (x) { return x.id === route.thread; });
      if (t) app.go(t.job ? { tab: 'jobs', job: t.job } : { tab: 'branches', branch: t.branch });
    }, 'ghost'), back = D.iconButton('chev', 'back', function () { app.back({ tab: 'inbox' }); });
    back.classList.add('vo-org-back');
    D.sayAttr(rows, 'aria-label', 'inboxThreads');
    var tabs = D.tabs('vo-org-switch', 'tabInbox', [{ id: 'needs', text: 'inboxNeeds' }, { id: 'talks', text: 'inboxThreads' }], function (id) { show = id; paint(); });
    needsBox.id = D.uid('part'); talks.id = D.uid('part');
    add(needsBox, openNote.node, needs.node, calm);
    add(talks, D.field('inboxWrite', write), rows, none);
    add(side, tabs.bar, needsBox, talks);
    side.querySelector('.vo-org-field > label').classList.add('vo-visually-hidden');
    add(page, add(el('header', 'vo-org-page-head'), back, head, link), talk.node);
    add(main, idle, page);
    add(node, side, main);

    function paint() {
      needs.paint(); calm.hidden = needs.count > 0; openNote.paint(needs.count);
      if (!show) show = needs.count && !route.thread && !route.to ? 'needs' : 'talks';
      tabs.pick(show, show === 'needs' ? needsBox : talks);
      tabs.badge('needs', needs.count, 'needsCount');
      needsBox.hidden = show !== 'needs'; talks.hidden = show !== 'talks';
      none.hidden = !!threads.length || !load;
      D.list(rows, threads, function (t) { return t.id; }, function (t) {
        var li = el('li', 'vo-org-row'), b = el('button', 'vo-org-row-main'), words = el('span', 'vo-org-row-words'), top = el('span', 'vo-org-row-top');
        b.type = 'button';
        b.addEventListener('click', function () { app.go({ tab: 'inbox', thread: t.id }); });
        add(top, el('strong'), D.time('vo-org-meta'));
        return add(li, add(b, D.face(), add(words, top, el('span', 'vo-org-row-line'))));
      }, function (li, t) {
        var b = li.firstChild, words = b.children[1], br = t.kind === 'branch' ? app.client.branch(t.branch) : null, name = title(app, t);
        D.setFace(b.children[0], t.kind === 'branch' ? { name: name, emoji: br && br.emoji, color: br && br.color } : t.kind === 'job' ? { name: name, emoji: '📁' } : t.kind === 'company' ? { name: name, emoji: '🏢' } : { name: name, emoji: app.person(t.people[0]).emoji });
        D.data(words.children[0].children[0], name);
        D.setTime(words.children[0].children[1], t.last);
        if (t.preview) D.data(words.children[1], t.preview); else D.say(words.children[1], 'threadKind_' + t.kind);
        if (route.thread === t.id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      });
      var open = threads.find(function (t) { return t.id === route.thread; });
      if (open) D.data(head, title(app, open)); else if (route.to) D.data(head, route.to.indexOf('branch:') === 0 ? app.branchName(route.to.slice(7)) : app.person(route.to.slice(6)).name); else D.say(head, 'inboxThreads');
      link.hidden = !open || !(open.job || open.branch);
      if (open && open.kind === 'direct' && !open.mine) talk.hint('hintPair');
      else if (open ? open.kind === 'direct' : route.to && route.to.indexOf('agent:') === 0) talk.hint('hintDirect', { name: app.person(open ? open.people[0] : route.to.slice(6)).name });
      else talk.hint(open && open.kind === 'job' ? 'hintJob' : open && open.kind === 'company' ? 'hintCompany' : (open ? open.kind === 'branch' : String(route.to || '').indexOf('branch:') === 0) ? 'branchWriteHint' : '');
    }
    function run() {
      if (!load) load = app.client.loader(function () { return app.client.get('threads'); }, function (d) {
        threads = d.threads.map(M.normalize.thread);
        var t = route.to && known(route.to);
        if (t) app.go({ tab: 'inbox', thread: t.id }, true); else paint();
      }, app.failed);
      return load.run();
    }
    return { node: node,
      show: function (r) {
        var t = r.to && known(r.to);
        route = t ? { tab: 'inbox', thread: t.id } : r;
        if (r.thread || r.to) show = 'talks';
        run(); paint();
        r = route;
        var on = !!(r.thread || r.to);
        node.classList.toggle('has-main', on);
        D.only(main, on ? page : idle);
        if (on) talk.open(r.thread ? { thread: r.thread } : { to: r.to }); else talk.close();
      },
      hide: function () { talk.close(); if (load) { load.stop(); load = null; } },
      change: function (c) {
        talk.change(c);
        if (/^(overview|directory|access|org\.approval)$/.test(c.type)) paint();
        if (load && c.type === 'org.message') load.soon(300);
      } };
  };
})(window);
