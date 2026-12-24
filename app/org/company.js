/* Organization layer: the Company tab. What needs you, what happened while you were away, and how each branch is doing.
 * Before anybody was invited it explains itself and offers one next step. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var SEEN = 'vo-org-seen:', CATCH_MAX = 6, AWAY_MS = 10 * 60000, INVITE_SHOWN = 60, NEEDS_SHOWN = 3;
  Org.views = Org.views || {};

  // ---------------------------------------------------------------- first run
  function welcome(app) {
    var node = el('section', 'vo-org-welcome'), title = el('h2', '', 'welcomeTitle'), steps = el('ol', 'vo-org-welcome-steps'), people = el('div', 'vo-org-welcome-people'), rows = el('div', 'vo-org-checks vo-org-join'), picked = new Set();
    var go = D.button('inviteChosen', 'wave', function () { return Org.invite(app, Array.from(picked)); }, 'primary'), all = el('p', 'vo-org-hint'), practice = D.button('practiceTry', 'sparkle', function () { return Org.enterPractice(); }), none = D.empty('agents', 'welcomeNobody', 'welcomeNobodyHint', D.button('welcomeConnect', 'plug', function () { root.location.assign('/?agent-providers='); }));
    title.tabIndex = -1;
    [['agents', 'welcomeStep1', 'welcomeStep1Text'], ['paper', 'welcomeStep2', 'welcomeStep2Text'], ['shield', 'welcomeStep3', 'welcomeStep3Text']].forEach(function (s) {
      steps.appendChild(add(el('li'), add(el('span', 'vo-org-need-icon'), D.icon(s[0])), add(el('div'), el('strong', '', s[1]), el('p', '', s[2]))));
    });
    add(people, el('h3', '', 'welcomeWho'), el('p', 'vo-org-hint', 'welcomeQuiet'), rows, all, add(el('div', 'vo-org-actions'), go));
    add(node, title, el('p', 'vo-org-lead', 'welcomeText'), steps, people, none);
    if (app.client.kind === 'office') add(node, add(el('div', 'vo-org-practice-offer'), add(el('div'), el('strong', '', 'practiceTitle'), el('p', '', 'practiceText')), practice));
    return { node: node, paint: function () {
      var list = app.client.members().sort(function (a, b) { return a.name.localeCompare(b.name); }), shown = list.slice(0, INVITE_SHOWN);
      people.hidden = !list.length || !app.can(); none.hidden = !!list.length;
      D.list(rows, shown, function (m) { return m.key; }, function (m) {
        var row = D.toggle('', null, false, function (on) { if (on) picked.add(m.key); else picked.delete(m.key); sync(); }, m.name);
        row.runs = el('span'); row.lastChild.appendChild(row.runs);
        return row;
      }, function (row, m) { var b = app.client.branch(m.branch); row.box.checked = picked.has(m.key); D.runsOn(row.runs, m.key, b ? b.name : D.t('noBranch')); });
      all.hidden = list.length <= shown.length;
      D.say(all, 'welcomeMore', { n: D.number(list.length - shown.length) });
      function sync() { go.disabled = !picked.size; D.sayButton(go, !picked.size ? 'invite' : picked.size === 1 ? 'inviteChosenOne' : 'inviteChosen', { n: D.number(picked.size) }); }
      sync();
    } };
  }

  // ---------------------------------------------------------------- while you were away
  function catchUp(app) {
    var node = el('section', 'vo-org-block vo-org-catch'), head = el('h2', 'vo-org-heading', 'catchTitle'), since = el('p', 'vo-org-hint'), rows = el('ul', 'vo-org-catch-list'), got = D.button('catchDone', 'check', function () { seen(Org.now()); node.hidden = true; }, 'ghost'), more = el('p', 'vo-org-meta');
    var key = SEEN + app.client.kind, load = null, items = [];
    function last() { var v = 0; try { v = Number(root.localStorage.getItem(key)); } catch (e) { v = 0; } return v || 0; }
    function seen(at) { try { root.localStorage.setItem(key, String(at)); } catch (e) { /* asked again next time */ } }
    add(node, add(el('div', 'vo-org-block-head'), head, got), since, rows, more);
    node.hidden = true;
    function take(d) {
      items = d.jobs.map(M.normalize.job);
      node.hidden = !items.length;
      D.say(since, 'catchSince', { time: D.clock(last()) });
      D.list(rows, items.slice(0, CATCH_MAX), function (j) { return j.id; }, function (j) {
        var li = el('li'), b = el('button', 'vo-org-catch-row'), words = el('span', 'vo-org-row-words');
        b.type = 'button';
        b.addEventListener('click', function () { app.go({ tab: 'jobs', job: j.id }); });
        return add(li, add(b, el('span', 'vo-org-event-icon'), add(words, el('strong'), el('span', 'vo-org-row-line')), D.time('vo-org-meta')));
      }, function (li, j) {
        var b = li.firstChild, l = M.look(M.STATE_LOOK, j.state);
        li.dataset.tone = l.tone;
        D.setIcon(b.children[0], l.icon);
        D.data(b.children[1].children[0], j.title);
        D.say(b.children[1].children[1], 'catch_' + j.state, { name: j.owner ? app.name(j.ownerKind, j.owner, j.state === 'requested') : app.branchName(j.toBranch) });
        D.setTime(b.children[2], j.updated);
      });
      more.hidden = items.length <= CATCH_MAX;
      D.say(more, 'catchMore', { n: D.number(items.length - CATCH_MAX) });
    }
    return { node: node, open: function () {
      if (!last()) { seen(Org.now()); return; }       // (a first visit: nothing was missed)
      if (Org.now() - last() < AWAY_MS && !items.length) return;
      if (!load) load = app.client.loader(function () { return app.client.get('catchup?since=' + last()); }, take, app.failed);
      load.run();
    }, close: function () { if (node.hidden) seen(Org.now()); if (load) load.stop(); load = null; } };   // (nothing left to catch up on: up to now)
  }

  // ---------------------------------------------------------------- searching everything
  function search(app) {
    var node = el('section', 'vo-org-search'), find = D.input('search', 200), rows = el('ul', 'vo-org-rows'), said = el('p', 'vo-org-hint'), timer = 0, ticket = 0;
    D.sayAttr(find, 'placeholder', 'searchAll'); D.sayAttr(find, 'aria-label', 'searchAll'); D.sayAttr(rows, 'aria-label', 'searchFound');
    said.setAttribute('role', 'status');
    add(node, find, said, rows);
    function clear() { rows.hidden = said.hidden = true; D.list(rows, [], String, null); }
    clear();
    function run() {
      var q = find.value.trim(), mine = ++ticket;
      if (q.length < 2) { clear(); return; }
      app.client.get('search?q=' + encodeURIComponent(q)).then(function (d) {
        if (mine !== ticket) return;
        var folded = q.toLocaleLowerCase();
        var found = d.members.map(M.normalize.member).map(function (m) { return { id: 'p' + m.key, face: app.person(m.key), name: m.name, line: app.branchName(m.branch), go: { tab: 'branches', branch: m.branch, part: 'people' } }; })
          .concat(app.client.branches().filter(function (b) { return b.name.toLocaleLowerCase().indexOf(folded) >= 0; }).slice(0, 5).map(function (b) { return { id: 'b' + b.id, face: b, name: b.name, line: b.purpose, go: { tab: 'branches', branch: b.id } }; }))
          .concat(d.jobs.map(M.normalize.job).map(function (j) { return { id: j.id, face: { emoji: '📁' }, name: j.title, say: M.jobLine(j, app.ctx), go: { tab: 'jobs', job: j.id } }; }))
          .concat(d.files.map(M.normalize.file).map(function (f) { return { id: f.id, face: { emoji: '📄' }, name: f.name, line: D.size(f.size), go: { tab: 'jobs', job: f.job, section: 'files' } }; }))
          .concat(d.messages.map(M.normalize.message).map(function (m) { return { id: m.id, face: app.author(m.kind, m.author), name: m.text, line: D.clock(m.at), go: { tab: 'inbox', thread: m.thread } }; }))
          .concat(d.memory.map(M.normalize.memory).filter(function (m) { return m.branch; }).map(function (m) { return { id: m.id, face: { emoji: '📌' }, name: m.text, line: app.branchName(m.branch), go: { tab: 'branches', branch: m.branch, part: 'memory' } }; }));
        rows.hidden = !found.length; said.hidden = false;
        D.say(said, found.length ? 'searchCount' : 'searchNone', { n: D.number(found.length) });
        D.list(rows, found, function (f) { return f.id; }, function (f) {
          var li = el('li', 'vo-org-row'), b = el('button', 'vo-org-row-main'), words = el('span', 'vo-org-row-words');
          b.type = 'button';
          b.addEventListener('click', function () { app.go(f.go); });
          return add(li, add(b, D.face(), add(words, el('strong'), el('span', 'vo-org-row-line'))));
        }, function (li, f) { var b = li.firstChild; D.setFace(b.children[0], f.face); D.data(b.children[1].children[0], f.name); if (f.say) D.say(b.children[1].children[1], f.say); else D.data(b.children[1].children[1], f.line || ''); });
      }, function (e) { if (mine === ticket) { said.hidden = false; D.data(said, app.words(e)); } });
    }
    find.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 250); });
    find.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && find.value) { ev.preventDefault(); ev.stopPropagation(); find.value = ''; ticket += 1; clear(); } });
    return node;
  }

  // ---------------------------------------------------------------- the Company tab
  Org.views.company = function (app) {
    var node = el('div', 'vo-org-scroll'), S = app.client.state, first = welcome(app), home = el('div', 'vo-org-home'), title = el('h2', 'vo-org-mood'), mood = el('span', 'vo-org-mood-icon');
    var ask = D.button('newJob', 'plus', function () { app.go({ tab: 'jobs', compose: true }); }, 'primary'), needs = Org.needsList(app, NEEDS_SHOWN), allNeeds = el('button', 'vo-link'), needsBox = el('section', 'vo-org-block'), openNote = Org.openOfficeNote(app.client, 'answers'), away = catchUp(app), team = el('section', 'vo-org-block'), grid = el('ul', 'vo-org-branches');
    var pause = D.button('pauseAll', 'pause', function () {
      return root.VOUI.choose({ title: D.t('pauseTitle'), body: D.t('pauseBody'), icon: 'pause', alert: true, actions: [{ id: 'no', label: D.t('never') }, { id: 'soft', label: D.t('pauseSoft') }, { id: 'hard', label: D.t('pauseHard'), primary: true }] }).then(function (how) {
        return how === 'soft' || how === 'hard' ? app.client.post('pause', { paused: true, stop_running: how === 'hard' }, { rid: false }).then(function () { return app.client.load(); }) : null;
      });
    }, 'ghost');
    var outside = el('p', 'vo-org-hint'), invite = el('button', 'vo-link', 'inviteMore');
    title.tabIndex = -1;
    invite.type = 'button';
    invite.addEventListener('click', function () { app.settings(); });
    D.sayAttr(grid, 'aria-label', 'tabBranches');
    allNeeds.type = 'button';
    allNeeds.addEventListener('click', function () { app.go({ tab: 'inbox' }); });
    add(needsBox, el('h2', 'vo-org-heading', 'needsTitle'), openNote.node, needs.node, allNeeds);
    add(team, el('h2', 'vo-org-heading', 'tabBranches'), grid, add(el('p', 'vo-org-foot'), outside, invite));
    add(home, add(el('div', 'vo-org-top'), mood, title, ask, pause), search(app), needsBox, away.node, team);
    add(node, first.node, home);

    function paint() {
      var started = S.started;
      var arrived = started && !first.node.hidden && home.hidden && document.activeElement === document.body;
      first.node.hidden = started; home.hidden = !started;
      if (arrived) title.focus({ preventScroll: true });      // (the button that invited is gone with the first page)
      if (!started) { first.paint(); return; }
      needs.paint(); needsBox.hidden = !needs.count; openNote.paint(needs.count);
      allNeeds.hidden = needs.count <= NEEDS_SHOWN; D.say(allNeeds, 'needsMore', { n: D.number(needs.count) });
      var all = app.client.branches(), busy = all.some(function (b) { return b.health === 'busy'; }), stuck = all.filter(function (b) { return b.health === 'stuck'; }).length;
      var look = needs.count ? 'needs' : stuck ? 'stuck' : busy ? 'busy' : 'calm';
      mood.dataset.tone = M.HEALTH_LOOK[look].tone;
      D.setIcon(mood, M.HEALTH_LOOK[look].icon);
      if (needs.count) D.say(title, D.count(needs.count, 'moodNeedsOne', 'moodNeeds')); else D.say(title, look === 'stuck' ? 'moodStuck' : look === 'busy' ? 'moodBusy' : 'moodCalm');
      ask.hidden = pause.hidden = !app.can();
      if (S.settings.company && S.settings.company.paused) pause.hidden = true;
      D.list(grid, all, function (b) { return b.id; }, function (b) {
        var li = el('li'), card = el('button', 'vo-org-branch'), words = el('span', 'vo-org-row-words'), stats = el('span', 'vo-org-stats');
        card.type = 'button';
        card.addEventListener('click', function () { app.go({ tab: 'branches', branch: b.id }); });
        ['open', 'waiting', 'stuck', 'quiet'].forEach(function (k) { stats.appendChild(add(el('span'), k === 'quiet' ? D.icon(M.QUIET_LOOK.icon) : null, el('b'), el('span'))); });
        return add(li, add(card, add(el('span', 'vo-org-branch-top'), D.face('is-large'), add(words, el('strong'), el('span', 'vo-org-row-line')), D.chip(M.HEALTH_LOOK.calm)), stats));
      }, function (li, b) {
        var top = li.firstChild.firstChild, stats = li.firstChild.lastChild, words = top.children[1];
        D.setFace(top.children[0], b);
        D.data(words.children[0], b.name);
        D.say(words.children[1], b.lead ? 'branchLed' : 'branchNoLead', { people: Org.peopleCount(app, b.id), name: b.lead ? app.person(b.lead).name : '' });
        top.children[2].hidden = !b.health;
        if (b.health) D.setChip(top.children[2], M.HEALTH_LOOK[b.health]);
        [['open', 'statOpen'], ['waiting', 'statWaiting'], ['stuck', 'statStuck'], ['quiet', 'statQuiet']].forEach(function (s, i) { var one = stats.children[i]; D.data(one.querySelector('b'), D.number(b[s[0]])); D.say(one.lastChild, s[1]); one.classList.toggle('is-none', !b[s[0]]); });
        stats.children[3].hidden = !b.quiet;
      });
      var left = app.client.members().filter(function (m) { return !m.invited; }).length;
      outside.hidden = invite.hidden = !left;
      D.say(outside, D.count(left, 'outsideOne', 'outsideMany'));
    }
    return { node: node, show: function () { paint(); if (S.started) away.open(); }, hide: function () { away.close(); }, change: function (c) { if (/^(directory|overview|access|reload|org\.settings)$/.test(c.type)) paint(); } };
  };
})(window);
