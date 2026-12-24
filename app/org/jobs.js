/* Organization layer: the jobs of the company, one job beside its list, and asking for a new one.
 *
 * The list reads a page at a time (thousands of jobs stay quick) and never reorders under the reader: a job that
 * changes is updated where it stands, a new one appears on top. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var PAGE = 50, TYPING_MS = 250;
  var SHOWS = [{ id: 'you', text: 'showYou' }, { id: 'open', text: 'showOpen' }, { id: 'done', text: 'showDone' }, { id: 'all', text: 'showAllJobs' }];
  Org.views = Org.views || {};

  // ---------------------------------------------------------------- one job in a list
  Org.jobRow = {
    make: function (app) {
      return function (j) {
        var li = el('li', 'vo-org-row'), b = el('button', 'vo-org-row-main'), words = el('span', 'vo-org-row-words'), top = el('span', 'vo-org-row-top');
        b.type = 'button';
        b.addEventListener('click', function () { app.go({ tab: 'jobs', job: li.dataset.job }); });
        li.dataset.job = j.id;
        add(top, el('strong'), el('span', 'vo-org-meta'));
        return add(li, add(b, D.face(), add(words, top, add(el('span', 'vo-org-row-line'), el('span', 'vo-org-row-mark'), el('span'))), D.chip(M.STATE_LOOK.requested)));
      };
    },
    fill: function (app, current) {
      return function (li, j) {
        var b = li.firstChild, words = b.children[1], who = j.owner ? app.author(j.ownerKind, j.owner) : { name: '?' };
        li.classList.toggle('needs-you', M.needsYou(j));
        if (current && current() === j.id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
        D.setFace(b.children[0], who);
        D.data(words.children[0].children[0], j.title);
        D.data(words.children[0].children[1], '#' + j.number);
        var mark = words.children[1].firstChild;
        mark.hidden = !M.isQuiet(j);
        if (!mark.hidden) D.setIcon(mark, M.QUIET_LOOK.icon);
        D.say(words.children[1].lastChild, M.jobLine(j, app.ctx));
        D.setChip(b.children[2], M.look(M.STATE_LOOK, j.state));
      };
    }
  };

  /** The jobs of the company, a page at a time: opts = { state: 'open' | 'closed' | '', branch }. */
  Org.readJobs = function (app, opts, before) {
    var q = 'jobs?limit=' + PAGE + (opts.state ? '&state=' + opts.state : '') + (opts.branch ? '&branch=' + encodeURIComponent(opts.branch) : '') + (before ? '&before=' + before : '');
    return app.client.get(q).then(function (d) {
      var jobs = d.jobs.map(M.normalize.job), counts = app.client.state.counts, total = null;
      if (!opts.branch) total = M.STATES.filter(function (s) { return !opts.state || (opts.state === 'closed') === !!M.FINAL[s]; }).reduce(function (n, s) { return n + (counts[s] || 0); }, 0);
      return { jobs: jobs, next: d.more ? jobs[jobs.length - 1].number : null, total: total };
    });
  };
  /** A list of jobs. read(before) -> { jobs, next, total, whole }: whole says this is all there is, in this order; else
   *  more pages follow. Returns { node, run(reset), change(c) }. */
  Org.jobList = function (app, o) {
    var node = el('div', 'vo-org-list'), rows = el('ul', 'vo-org-rows'), more = D.button('jobsMore', 'chev', function () { return page(); }, 'ghost'), total = el('p', 'vo-org-meta vo-org-total'), state = el('p', 'vo-org-loading', 'loading');
    var items = [], next = null, load = null, ticket = 0, count = null, none = null;
    D.sayAttr(rows, 'aria-label', 'tabJobs');
    more.hidden = total.hidden = true;
    add(node, total, state, rows, more);
    function run(reset) {
      if (reset || !load) {
        ticket += 1;
        if (load) load.stop();
        items = []; next = null; count = null; state.hidden = false; D.say(state, 'loading');
        if (none) { none.remove(); none = null; }
        load = app.client.loader(function () { return o.read(null); }, function (d) {
          state.hidden = true;
          count = d.total;
          if (d.whole || !items.length) { items = d.jobs; next = d.next; } else merge(d.jobs);
          paint();
        }, function (e) { if (!items.length) { state.hidden = false; D.data(state, app.words(e)); } });
        paint();
      }
      return load.run();
    }
    function merge(got) {
      var fresh = [];
      got.forEach(function (j) { var i = items.findIndex(function (x) { return x.id === j.id; }); if (i >= 0) items[i] = j; else if (j.number > items[0].number) fresh.push(j); });
      items = fresh.concat(items);
    }
    function page() {
      if (!next) return null;
      var mine = ticket;
      return o.read(next).then(function (d) {
        if (mine !== ticket) return;
        var known = new Set(items.map(function (j) { return j.id; }));
        items = items.concat(d.jobs.filter(function (j) { return !known.has(j.id); }));
        next = d.next;
        var at = rows.children.length;
        paint();
        if (rows.children[at]) rows.children[at].querySelector('button').focus({ preventScroll: true });
      });
    }
    function paint() {
      D.list(rows, items, function (j) { return j.id; }, Org.jobRow.make(app), Org.jobRow.fill(app, o.current));
      more.hidden = !next;
      total.hidden = count == null || !items.length || count < items.length;   // (jobs that just finished still stand in the list)
      if (count != null) D.say(total, 'jobsShown', { n: D.number(items.length), total: D.number(count) });
      if (none && (items.length || !state.hidden)) { none.remove(); none = null; }
      if (!none && !items.length && state.hidden) { none = o.empty(); node.appendChild(none); }
    }
    return { node: node, run: run, paint: paint, get items() { return items; }, stop: function () { if (load) load.stop(); load = null; },
      change: function (c) {
        if (!load) return;
        if (c.type === 'directory' || c.type === 'access') paint();
        else if (c.type === 'overview') {
          // (a job goes quiet because time passes: nothing happens to it, so no event of its own says so)
          items.forEach(function (j) { var now = app.client.state.jobs.find(function (x) { return x.id === j.id && x.version === j.version; }); if (now) { j.quiet = now.quiet; j.quietSince = now.quietSince; } });
          if (o.follows) load.soon(0); else paint();
        }
        else if (c.type === 'org.job') {
          var i = c.job ? items.findIndex(function (j) { return j.id === c.job.id; }) : -1;
          if (i >= 0 && c.job.version >= items[i].version) { items[i] = c.job; paint(); }
          if (i < 0) load.soon(400);
        }
      } };
  };

  // ---------------------------------------------------------------- the Jobs tab
  Org.views.jobs = function (app) {
    var node = el('div', 'vo-org-split'), side = el('div', 'vo-org-side'), main = el('div', 'vo-org-main'), route = {}, show = 'open', words = '', branch = '', timer = 0;
    var ask = D.button('newJob', 'plus', function () { app.go({ tab: 'jobs', compose: true }); }, 'primary'), chips = el('div', 'vo-org-filters'), find = D.input('search', 200), team = D.select([]), idle = D.empty('list', 'jobsPick', 'jobsPickHint');
    D.sayAttr(find, 'placeholder', 'jobsFind'); D.sayAttr(find, 'aria-label', 'jobsFind'); D.sayAttr(team, 'aria-label', 'jobsBranch');
    chips.setAttribute('role', 'group'); D.sayAttr(chips, 'aria-label', 'jobsShow');
    SHOWS.forEach(function (s) {
      var b = el('button', 'vo-org-filter', s.text);
      b.type = 'button'; b.dataset.show = s.id;
      b.addEventListener('click', function () { show = s.id; sync(); list.run(true); });
      chips.appendChild(b);
    });
    /** What waits for the person: the office's list of needs names the jobs, most of them are at hand already. */
    function mine() {
      var S = app.client.state, ids = Array.from(new Set(S.needs.map(function (n) { return n.job; }).filter(Boolean)));
      return Promise.all(ids.map(function (id) { return S.jobs.find(function (j) { return j.id === id; }) || app.client.get('jobs/' + encodeURIComponent(id)).then(function (d) { return M.normalize.job(d.job); }); }));
    }
    function fits(j) { return (!branch || j.toBranch === branch) && (show === 'all' || (show === 'done' ? !M.isOpen(j) : show === 'open' ? M.isOpen(j) : M.needsYou(j))); }
    function read(before) {
      if (words) return app.client.get('search?limit=50&q=' + encodeURIComponent(words)).then(function (d) { return { jobs: d.jobs.map(M.normalize.job).filter(fits), next: null, total: null, whole: true }; });
      if (show === 'you') return mine().then(function (jobs) { return { jobs: jobs.filter(function (j) { return !branch || j.toBranch === branch; }), next: null, total: null, whole: true }; });
      return Org.readJobs(app, { state: { open: 'open', done: 'closed' }[show] || '', branch: branch }, before);
    }
    var list = Org.jobList(app, { read: read, get follows() { return show === 'you' && !words; }, current: function () { return route.job; }, empty: function () {
      if (words || branch) return D.empty('search', 'jobsNoneFound', 'jobsNoneFoundHint', D.button('clearSearch', 'close', function () { words = ''; branch = ''; find.value = ''; team.value = ''; list.run(true); }));
      if (show === 'you') return D.empty('check', 'jobsNoneYou', 'jobsNoneYouHint');
      return D.empty('list', 'jobsNone', 'jobsNoneHint', app.can() ? D.button('newJob', 'plus', function () { app.go({ tab: 'jobs', compose: true }); }) : null);
    } });
    var page = Org.jobPage(app, { onBack: function () { app.back({ tab: 'jobs' }); } }), form = Org.jobForm(app);
    find.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { words = find.value.trim(); list.run(true); }, TYPING_MS); });
    team.addEventListener('change', function () { branch = team.value; list.run(true); });
    add(side, add(el('div', 'vo-org-side-head'), ask, chips, add(el('div', 'vo-org-find'), find, team)), list.node);
    add(main, idle, page.node, form.node);
    add(node, side, main);
    function sync() {
      Array.prototype.forEach.call(chips.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.show === show)); });
      ask.hidden = !app.can();
      D.list(team, [{ id: '', all: true }].concat(app.client.branches()), function (b) { return b.id; }, function () { return el('option'); }, function (o, b) { o.value = b.id; if (b.all) D.say(o, 'everyBranch'); else D.data(o, b.name); });
      team.value = branch;
      team.hidden = app.client.branches().length < 2;
    }
    return { node: node,
      show: function (r) {
        var other = r.job !== route.job;
        route = r;
        if (r.show && r.show !== show) { show = r.show; list.stop(); }
        sync();
        list.run(); list.paint();
        node.classList.toggle('has-main', !!(r.job || r.compose));
        D.only(main, r.job ? page.node : r.compose ? form.node : idle);
        if (r.job) { page.show(r.job, r.section, r.act); if (other) page.focus(); } else page.hide();
        if (r.compose) form.show(r);
      },
      hide: function () { page.hide(); list.stop(); },
      change: function (c) { if (c.type === 'directory' || c.type === 'access') { sync(); form.change(c); } list.change(c); page.change(c); } };
  };

  // ---------------------------------------------------------------- asking for work
  /** Who can be asked for work, for a picker: every branch, then everybody who is ready ('branch:<id>', 'agent:<key>'). */
  Org.receivers = function (app) {
    return app.client.branches().map(function (b) { return { id: 'branch:' + b.id, name: b.name, emoji: b.emoji, color: b.color, hint: b.purpose || D.t('aBranch') }; })
      .concat(app.workers('', true).map(function (p) { return Object.assign({}, p, { id: 'agent:' + p.id }); }));
  };
  /** "What do you need, who should do it, how will you know it is done": the text is a draft until it is sent. */
  Org.jobForm = function (app) {
    var node = el('form', 'vo-org-page vo-org-new'), v = {}, title = D.input('text', 160), goal = D.area(4, 20000), doneWhen = D.area(2, 20000), duty = D.select([]), priority = D.select([]), due = D.input('datetime-local');
    var alert = el('p', 'vo-org-error'), ok = D.button('newJobSend', 'paper', null, 'primary'), hint = el('p', 'vo-org-hint'), more = el('details', 'vo-org-extra');
    var who = D.picker({ label: 'newJobWho', placeholder: 'pickWho', options: function () { return Org.receivers(app); }, onPick: function (id) { v.to = id; v.duty = ''; keep(); sync(); } });
    var back = D.iconButton('chev', 'back', function () { app.back({ tab: 'jobs' }); }), head = el('h2', 'vo-org-title', 'newJob');
    var dutyField = D.field('newJobDuty', duty, 'newJobDutyHint');
    back.classList.add('vo-org-back');
    ok.type = 'submit'; alert.setAttribute('role', 'alert');
    node.noValidate = true;                       // (what is missing is said by the form, in the interface language)
    title.setAttribute('aria-required', 'true'); who.input.setAttribute('aria-required', 'true');
    D.sayAttr(title, 'placeholder', 'newJobTitleHint');
    [['', 'priority_normal'], ['low', 'priority_low'], ['high', 'priority_high'], ['urgent', 'priority_urgent']].forEach(function (p) { var o = el('option', '', p[1]); o.value = p[0]; priority.appendChild(o); });
    add(more, el('summary', '', 'moreOptions'), D.field('detailPriority', priority), D.field('detailDue', due));
    add(node, add(el('header', 'vo-org-page-head'), back, head), D.field('newJobTitle', title), D.field('newJobWho', who), hint, dutyField, D.field('newJobGoal', goal, 'newJobGoalHint'), D.field('newJobDone', doneWhen, 'newJobDoneHint'), more, add(el('div', 'vo-org-actions'), ok), alert);

    function key() { return app.draft('new-job'); }
    function read() { return { title: title.value, to: v.to || '', duty: duty.value, goal: goal.value, done: doneWhen.value, priority: priority.value, due: due.value }; }
    function keep() { v = Object.assign(v, read()); if (v.title || v.goal || v.done || v.to) D.drafts.set(key(), read()); else D.drafts.clear(key()); }
    function sync() {
      var b = v.to && v.to.indexOf('branch:') === 0 ? app.client.branch(v.to.slice(7)) : null, can = app.can();
      dutyField.hidden = !b || !b.duties.length;
      D.list(duty, b ? [''].concat(b.duties) : [''], function (d) { return d; }, function () { return el('option'); }, function (o, d) { o.value = d; if (d) D.data(o, d); else D.say(o, 'dutyUnsure'); });
      duty.value = v.duty || '';
      hint.hidden = !v.to;
      if (b) { if (b.lead) D.say(hint, 'newJobToBranch', { branch: b.name, name: app.person(b.lead).name }); else D.say(hint, 'newJobToBranchNoLead', { branch: b.name }); }
      else if (v.to) D.say(hint, 'newJobToAgent', { name: app.person(v.to.slice(6)).name });
      ok.disabled = !can;
    }
    node.addEventListener('input', function () { keep(); D.grow(goal); D.grow(doneWhen); });
    node.addEventListener('submit', function (ev) {
      ev.preventDefault();
      keep();
      D.text(alert, '');
      if (!v.title.trim()) { D.say(alert, 'needTitle'); title.focus(); return; }
      if (!v.to) { D.say(alert, 'needWho'); who.input.focus(); return; }
      var body = { title: v.title.trim(), goal: v.goal.trim() || v.title.trim() }, at = v.due ? new Date(v.due).getTime() : 0;
      if (v.done.trim()) body.done_when = v.done.trim();
      body[v.to.indexOf('branch:') === 0 ? 'to_branch' : 'to_agent'] = v.to.slice(v.to.indexOf(':') + 1);
      if (v.duty) body.duty = v.duty;
      if (v.priority) body.priority = v.priority;
      if (at) body.due = at;
      D.busy(ok, app.client.post('jobs', body, { rid: D.drafts.get(key()).rid }).then(function (d) {
        D.drafts.clear(key());
        reset({});
        if (d.job.notices.length) Org.toast(d.job.notices.join(' '), 'info');
        app.go({ tab: 'jobs', job: d.job.id });
      }, function (e) { D.data(alert, app.words(e)); alert.scrollIntoView({ block: 'nearest' }); }));
    });
    function reset(d) {
      v = { to: d.to || '', duty: d.duty || '' };
      title.value = d.title || ''; goal.value = d.goal || ''; doneWhen.value = d.done || ''; priority.value = d.priority || ''; due.value = d.due || '';
      if (d.priority || d.due) more.open = true;
      who.set(v.to); sync();
    }
    var filled = false;
    return { node: node,
      show: function (r) {
        if (!filled) { filled = true; var saved = D.drafts.get(key()); reset(saved ? saved.value : {}); }
        if (r.to) { v.to = r.to; who.set(r.to); keep(); }
        sync(); D.grow(goal); D.grow(doneWhen);
        if (!node.contains(document.activeElement)) title.focus({ preventScroll: true });
      },
      change: function () { if (filled) { who.set(v.to); sync(); } } };
  };
})(window);
