/* Organization layer: the branches. A branch's chat, its people, jobs, shared memory, recipes and rules.
 *
 * A person changes one thing at a time and it is saved when they press Save; what they typed is a draft until then and
 * is never overwritten by a live update. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var LIMITS = ['openJobs', 'turnsPerThread', 'wakesPerHour', 'wakesPerDay', 'maxMinutesPerTurn'];
  var MEMORY = ['decision', 'fact', 'howto'];
  Org.views = Org.views || {};

  // ---------------------------------------------------------------- editing with a draft
  /** A form whose values are a draft under key: { bar, value, dirty, edit(k, v), base(v), discard() }. save(changes) -> promise.
   *  Live values come in through base(v): fields the person did not touch follow, the ones they did stay. */
  Org.draftForm = function (app, key, save, painted) {
    var base = {}, mine = {}, bar = el('div', 'vo-org-savebar'), said = el('p', 'vo-org-hint'), ok = D.button('save', 'save', function () { return submit(); }, 'primary'), undo = D.button('discard', 'undo', function () { discard(); });
    said.setAttribute('role', 'status');
    add(bar, said, undo, ok);
    var saved = D.drafts.get(app.draft(key));
    if (saved) mine = saved.value;
    function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
    function changed() {
      Object.keys(mine).forEach(function (k) { if (same(mine[k], base[k])) delete mine[k]; });
      if (Object.keys(mine).length) D.drafts.set(app.draft(key), mine); else D.drafts.clear(app.draft(key));
      bar.classList.toggle('is-on', !!Object.keys(mine).length);
      painted(Object.assign({}, base, mine));
    }
    function discard() { mine = {}; D.text(said, ''); changed(); }
    function submit() {
      var sent = Object.assign({}, mine);
      if (!Object.keys(sent).length) return null;
      D.text(said, '');
      return save(sent).then(function () {
        Object.keys(sent).forEach(function (k) { base[k] = sent[k]; if (same(mine[k], sent[k])) delete mine[k]; });
        changed();
        app.tell('saved');
      }, function (e) { D.data(said, app.words(e)); });
    }
    return { bar: bar, submit: submit, discard: discard, get value() { return Object.assign({}, base, mine); }, get dirty() { return !!Object.keys(mine).length; },
      base: function (v) { base = v; changed(); }, edit: function (k, v) { mine[k] = v; D.text(said, ''); changed(); } };
  };
  /** The switch that turns limits off, for a branch (branch() -> it) or for the whole office. Off needs a person who reads what
   *  it can cost and agrees to carry it (the server refuses it without). numbers: what is put away while they are off. */
  Org.limitSwitch = function (app, o) {
    var since = 0, note = el('p', 'vo-org-note vo-org-nolimits');
    note.setAttribute('role', 'status');
    var row = D.toggle('noLimits', o.branch ? 'noLimitsHint' : 'noLimitsHintOffice', false, function (on, box) {
      var b = o.branch ? o.branch() : null;
      box.disabled = true;
      (on ? app.confirm({ title: b ? 'noLimitsAsk' : 'noLimitsAskOffice', vars: { name: b ? b.name : '' }, body: ['noLimitsRisk', 'noLimitsLiable', 'noLimitsStop'], check: 'noLimitsAccept', ok: 'noLimitsOk', danger: true, icon: 'warn' }) : Promise.resolve(true)).then(function (yes) {
        if (!yes) return null;
        return app.client.post('limits', { branch: b ? b.id : null, off: on, accepted: on }, { rid: false }).then(function () { return app.client.load(); }).then(function () { app.tell(on ? 'noLimitsDone' : 'limitsBack'); });
      }).catch(function (e) { Org.failed(e); }).then(function () { paint(since); });
    });
    function paint(at) {
      since = at || 0;
      row.box.checked = !!since; row.box.disabled = !app.can();
      note.hidden = !since;
      if (since) D.say(note, 'noLimitsOn', { date: D.date(since) });
      o.numbers(!since);
    }
    row.classList.add('vo-org-nolimits-switch');
    return { nodes: [row, note], paint: paint };
  };
  /** Short labels a person writes (what a branch or a person takes care of): type, Enter, and remove with the cross. */
  Org.labels = function (name, hint, onChange) {
    var box = el('div', 'vo-org-labels'), rows = el('ul', 'vo-org-tags'), inp = D.input('text', 60), values = [];
    D.sayAttr(inp, 'placeholder', 'labelAdd');
    function put(next) { values = next; paint(); onChange(values.slice()); }
    function take() { var v = inp.value.trim().replace(/\s+/g, ' '); inp.value = ''; if (v && values.indexOf(v) < 0) put(values.concat([v])); }
    inp.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); take(); } });
    inp.addEventListener('blur', take);
    function paint() {
      D.list(rows, values, function (v) { return v; }, function (v) {
        var li = el('li', 'vo-org-tag'), t = el('span');
        D.data(t, v);
        return add(li, t, D.iconButton('close', 'labelRemove', function () { put(values.filter(function (x) { return x !== v; })); inp.focus(); }, { name: v }));
      });
      rows.hidden = !values.length;
    }
    add(box, rows, inp);
    return { field: D.field(name, { node: box, input: inp }, hint), set: function (v) { values = (v || []).slice(); paint(); }, disabled: function (off) { inp.disabled = off; rows.querySelectorAll('button').forEach(function (b) { b.disabled = off; }); } };
  };

  // ---------------------------------------------------------------- the people of a branch
  /** One person of the company: their state, and what to do about it. Used by a branch and by Settings. */
  Org.invite = function (app, keys) {
    var names = keys.map(function (k) { return app.person(k).name; });
    return app.confirm({ title: keys.length === 1 ? 'inviteTitle' : 'inviteTitleMany', vars: { name: names[0], n: D.number(keys.length) }, body: 'inviteBody', ok: 'inviteOk' }).then(function (yes) {
      return yes ? app.client.post('invites', { agents: keys }, { rid: false }).then(function () { return app.client.refresh(); }) : null;
    });
  };
  /** The agent as the office has it (Agent Studio opens those), null for one that is not there. */
  function officeAgent(key) { return (root.agents || []).find(function (a) { return a.statusKey === key || a.id === key; }) || null; }
  function people(app) {
    var node = el('section', 'vo-org-block'), rows = el('ul', 'vo-org-rows'), none = D.empty('agents', 'peopleNone', 'peopleNoneHint', app.client.kind === 'office' && root.VOBranches ? D.button('tabEdit', 'edit', function () { app.go({ tab: 'branches', branch: app.route().branch, part: 'edit' }); }) : null);
    var all = D.button('inviteAll', 'wave', function () { return Org.invite(app, outside().map(function (m) { return m.key; })); }, 'primary'), b = null, open = '';
    function mine() { return app.client.members().filter(function (m) { return b && (m.branch || NONE) === b.id; }).sort(function (x, y) { return (y.key === b.lead) - (x.key === b.lead) || x.name.localeCompare(y.name); }); }
    function outside() { return mine().filter(function (m) { return !m.invited; }); }
    add(node, add(el('div', 'vo-org-actions'), all), rows, none);
    function row(m) {
      // (one button lies over the whole row and opens it; Agent Studio's own lies on top of that)
      var li = el('li', 'vo-org-row vo-org-person'), head = el('div', 'vo-org-row-main'), words = el('span', 'vo-org-row-words'), top = el('span', 'vo-org-row-top'), body = el('div', 'vo-org-person-body'), more = add(el('button', 'vo-org-person-open'), el('span'));
      more.type = 'button';
      more.addEventListener('click', function () { open = open === m.key ? '' : m.key; paint(); });
      body.id = D.uid('person'); more.setAttribute('aria-controls', body.id);
      var studio = D.button('openStudio', 'agents', function () { root.VOAgentHub.open(officeAgent(m.key)); }, 'ghost');
      studio.classList.add('vo-org-person-studio');
      add(top, el('strong'), studio, el('span', 'vo-org-meta', 'leadTag'));
      add(head, D.face(), add(words, top, el('span', 'vo-org-row-line')), D.chip(M.MEMBER_LOOK.ready), more);
      return add(li, head, body);
    }
    function fill(li, m) {
      var head = li.firstChild, words = head.children[1], body = li.lastChild, on = open === m.key;
      D.setFace(head.children[0], app.person(m.key));
      var top = words.children[0], studio = top.children[1];
      D.data(top.children[0], m.name); D.data(head.children[3].firstChild, m.name);
      studio.hidden = !root.VOAgentHub || app.client.kind !== 'office' || !officeAgent(m.key);
      D.sayAttr(studio, 'aria-label', 'openStudioOf', { name: m.name }); D.sayAttr(studio, 'title', 'openStudioOf', { name: m.name });
      top.children[2].hidden = m.key !== b.lead;
      D.runsOn(words.children[1], m.key, m.why && m.state === 'needs_attention' ? m.why : [m.role].concat(m.duties).filter(Boolean).join(' · ') || D.t('noRole'));
      D.setChip(head.children[2], M.look(M.MEMBER_LOOK, m.state));
      head.children[3].setAttribute('aria-expanded', String(on));
      body.hidden = !on;
      if (on && !body.__panel) { body.__panel = personPanel(app, m.key); body.appendChild(body.__panel.node); }
      if (body.__panel) body.__panel.paint(m, b);
    }
    function paint() {
      var list = mine(), out = outside().length;
      none.hidden = !!list.length;
      all.hidden = !out || !app.can();
      D.sayButton(all, out === 1 ? 'inviteOne' : 'inviteAll', { n: D.number(out) });
      D.list(rows, list, function (m) { return m.key; }, row, fill);
    }
    return { node: node, paint: function (branch) { b = branch; paint(); } };
  }
  function personPanel(app, key) {
    var node = el('div', 'vo-org-person-panel'), role = D.input('text', 160), acts = el('div', 'vo-org-actions'), b = null, m = null;
    var form = Org.draftForm(app, 'member:' + key, function (c) { return app.client.post('members/' + encodeURIComponent(key), c, { rid: false }).then(function () { return app.client.refresh(); }); }, function (v) {
      if (document.activeElement !== role) role.value = v.role || '';
      duties.set(v.duties);
    });
    var duties = Org.labels('duties', 'dutiesHint', function (v) { form.edit('duties', v); });
    role.addEventListener('input', function () { form.edit('role', role.value); });
    function post(path, body) { return app.client.post(path, body, { rid: false }).then(function () { return app.client.refresh(); }); }
    var list = [
      { id: 'invite', text: 'invite', icon: 'wave', main: true, when: function () { return !m.invited; }, run: function () { return Org.invite(app, [key]); } },
      { id: 'again', text: 'inviteAgain', icon: 'refresh', main: true, when: function () { return m.state === 'needs_attention' || m.state === 'invited'; }, run: function () { return post('invites/' + encodeURIComponent(key) + '/resend', {}); } },
      { id: 'write', text: 'personWrite', icon: 'chat', when: function () { return m.invited; }, run: function () { app.go({ tab: 'inbox', to: 'agent:' + key }); } },
      { id: 'job', text: 'personJob', icon: 'plus', when: function () { return m.state === 'ready'; }, run: function () { app.go({ tab: 'jobs', compose: true, to: 'agent:' + key }); } },
      { id: 'lead', text: 'makeLead', icon: 'trophy', when: function () { return b.lead !== key && !!m.branch; }, run: function () { return post('branches/' + encodeURIComponent(b.id), { lead: key }); } },
      { id: 'pause', text: 'pauseOne', icon: 'pause', when: function () { return m.invited && !m.paused; }, run: function () { return post('members/' + encodeURIComponent(key), { paused: true }); } },
      { id: 'resume', text: 'resumeOne', icon: 'play', main: true, when: function () { return m.paused; }, run: function () { return post('members/' + encodeURIComponent(key), { paused: false }); } },
      { id: 'leave', text: 'takeOut', icon: 'close', when: function () { return m.invited; }, run: function () {
        return app.confirm({ title: 'takeOutTitle', vars: { name: m.name }, body: 'takeOutBody', ok: 'takeOut', danger: true }).then(function (yes) { return yes ? post('members/' + encodeURIComponent(key), { invited: false }) : null; });
      } }
    ];
    // An agent whose own software can call tools gets a key of its own. Shown once: the office keeps only its fingerprint.
    var keyBox = el('details', 'vo-org-extra'), keyText = el('div', 'vo-org-key'), keyNew = D.button('keyNew', 'key', function () {
      return app.client.post('members/' + encodeURIComponent(key) + '/key', { action: 'issue' }, { rid: false }).then(function (d) {
        var line = el('pre', 'vo-org-code'), code = el('code'), copy = D.button('keyCopy', 'copy', function () { return root.navigator.clipboard.writeText(code.textContent).then(function () { app.tell('copied'); }, function () { throw Org.error(0, 'copy', D.t('copyFailed')); }); });
        code.textContent = root.location.origin + '/api/org/mcp\nAuthorization: Bearer ' + d.key.key;
        keyText.replaceChildren(el('p', 'vo-org-hint', 'keyOnce'), add(line, code), copy);
      });
    }), keyDrop = D.button('keyDrop', 'trash', function () { return app.client.post('members/' + encodeURIComponent(key) + '/key', { action: 'revoke' }, { rid: false }).then(function () { keyText.replaceChildren(); app.tell('keyGone'); }); }, 'ghost');
    add(keyBox, el('summary', '', 'keyTitle'), el('p', 'vo-org-hint', 'keyHint'), keyText, add(el('div', 'vo-org-actions'), keyNew, keyDrop));
    var single = el('p', 'vo-org-hint');
    add(node, acts, single, D.field('role', role, 'roleHint'), duties.field, form.bar, keyBox);
    return { node: node, paint: function (member, branch) {
      m = member; b = branch;
      form.base({ role: m.role, duties: m.duties });
      role.disabled = !app.can(); duties.disabled(!app.can());
      single.hidden = !m.oneChat;
      if (m.oneChat) D.say(single, 'memberOneChat', { name: m.name });
      keyBox.hidden = !app.can() || !m.invited || app.client.kind === 'practice';
      D.list(acts, app.can() ? list.filter(function (a) { return a.when(); }) : [], function (a) { return a.id; }, function (a) { return D.button(a.text, a.icon, a.run); }, function (btn, a) { btn.classList.toggle('vo-btn--primary', !!a.main); });
    } };
  }

  // ---------------------------------------------------------------- what a branch knows
  function memory(app) {
    var node = el('section', 'vo-org-block'), form = el('form', 'vo-org-form'), text = D.area(2, 2000), sort = D.select(MEMORY.map(function (k) { return { id: k, text: 'memory_' + k }; })), ok = D.button('memoryAdd', 'plus', null, 'primary'), alert = el('p', 'vo-org-error');
    var rows = el('ul', 'vo-org-memory'), none = D.empty('note', 'memoryNone', 'memoryNoneHint'), b = null, load = null, items = [];
    ok.type = 'submit'; alert.setAttribute('role', 'alert');
    none.hidden = true;
    add(form, D.field('memoryText', text, 'memoryHint'), D.field('memoryKind', sort), add(el('div', 'vo-org-actions'), ok), alert);
    add(node, form, rows, none);
    function key() { return app.draft('memory:' + b.id); }
    function keep() { if (text.value.trim()) return D.drafts.set(key(), { text: text.value, kind: sort.value }); D.drafts.clear(key()); return null; }
    form.addEventListener('input', function () { D.grow(text); keep(); });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var saved = keep();
      if (!saved) { D.say(alert, 'needText'); text.focus(); return; }
      D.text(alert, '');
      D.busy(ok, app.client.post('memory', { branch: b.id, kind: sort.value, text: text.value.trim() }, { rid: saved.rid }).then(function () { D.drafts.clear(key()); text.value = ''; D.grow(text); return load.run(); }, function (e) { D.data(alert, app.words(e)); }));
    });
    function paint() {
      form.hidden = !app.can();
      none.hidden = !!items.length;
      D.list(rows, items, function (m) { return m.id; }, function (m) {
        var li = el('li', 'vo-org-know'), kind = el('span', 'vo-org-chip'), foot = el('p', 'vo-org-meta'), from = el('span'), when = D.time('');
        var drop = D.iconButton('trash', 'memoryDrop', function () {
          return app.confirm({ title: 'memoryDropTitle', body: 'memoryDropBody', ok: 'memoryDrop', danger: true }).then(function (yes) { return yes ? app.client.post('memory/' + encodeURIComponent(m.id) + '/retire', {}, { rid: false }).then(function () { return load.run(); }) : null; });
        });
        add(foot, from, document.createTextNode(' · '), when);
        return add(li, add(el('div', 'vo-org-know-top'), kind, drop), el('p', 'vo-org-text'), foot);
      }, function (li, m) {
        D.say(li.firstChild.firstChild, 'memory_' + m.kind);
        li.firstChild.lastChild.hidden = !app.can();
        D.rich(li.children[1], m.text);
        app.putName(li.lastChild.firstChild, m.byKind, m.by);
        D.setTime(li.lastChild.lastChild, m.created);
      });
    }
    return { node: node, open: function (branch) {
      if (!b || b.id !== branch.id) {
        b = branch; items = []; none.hidden = true;
        if (load) load.stop();
        load = app.client.loader(function () { return app.client.get('memory?branch=' + encodeURIComponent(b.id)); }, function (d) { items = d.memory.map(M.normalize.memory); paint(); }, app.failed);
        var saved = D.drafts.get(key());
        text.value = saved ? saved.value.text : ''; sort.value = saved ? saved.value.kind : 'fact';
      }
      form.hidden = !app.can();
      load.run(); D.grow(text);
    }, close: function () { if (load) load.stop(); load = null; b = null; }, change: function (c) { if (load && c.type === 'org.memory') load.soon(); if (load && c.type === 'access') paint(); } };
  }

  // ---------------------------------------------------------------- recipes: steps that always go the same way
  function playbooks(app) {
    var node = el('section', 'vo-org-block'), intro = el('p', 'vo-org-hint', 'playbooksHint'), create = D.button('playbookNew', 'plus', function () { edit(null); }, 'primary'), rows = el('ul', 'vo-org-rows'), none = D.empty('log', 'playbooksNone', 'playbooksNoneHint'), host = el('div'), b = null, load = null, items = [], editing = null;
    none.hidden = true;
    add(node, intro, add(el('div', 'vo-org-actions'), create), host, rows, none);
    function key() { return app.draft('playbook:' + b.id); }
    function paint() {
      create.hidden = !app.can() || !!editing;
      none.hidden = !!items.length || !!editing;
      D.list(rows, items, function (p) { return p.id; }, function (p) {
        var li = el('li', 'vo-org-row vo-org-recipe'), words = el('div', 'vo-org-row-words'), acts = el('div', 'vo-org-actions');
        function now() { return items.find(function (x) { return x.id === p.id; }); }
        add(acts, D.button('playbookRun', 'play', function () { return run(now()); }, 'primary'), D.button('playbookEdit', 'edit', function () { edit(now()); }), D.button('playbookDelete', 'trash', function () {
          return app.confirm({ title: 'playbookDeleteTitle', vars: { name: now().name }, body: 'playbookDeleteBody', ok: 'playbookDelete', danger: true }).then(function (yes) { return yes ? app.client.post('playbooks/' + encodeURIComponent(p.id) + '/delete', {}, { rid: false }).then(function () { return load.run(); }) : null; });
        }, 'ghost'));
        return add(li, add(words, el('strong'), el('ol', 'vo-org-steps')), acts);
      }, function (li, p) {
        D.data(li.firstChild.firstChild, p.name);
        D.list(li.firstChild.lastChild, p.steps.map(function (s, i) { return { i: i, s: s }; }), function (x) { return x.i; }, function () { return el('li'); }, function (n, x) { D.data(n, x.s.title); });
        li.lastChild.hidden = !app.can();
      });
    }
    function run(p) {
      return app.confirm({ title: 'playbookRunTitle', vars: { name: p.name }, body: 'playbookRunBody', ok: 'playbookRun' }).then(function (yes) {
        return yes ? app.client.post('playbooks/' + encodeURIComponent(p.id) + '/run', {}).then(function (d) { app.go({ tab: 'jobs', job: d.job.id }); }) : null;
      });
    }
    function edit(p) {
      var v = p ? { id: p.id, version: p.version, name: p.name, steps: p.steps.map(function (s) { return { title: s.title, goal: s.goal, to: s.agent ? 'agent:' + s.agent : 'branch:' + s.branch, doneWhen: s.doneWhen, duty: s.duty, priority: s.priority }; }) } : { id: '', name: '', steps: [{ title: '', goal: '', to: 'branch:' + b.id }] };
      show(v);
      editing.name.focus();
    }
    function show(v) {
      var form = el('form', 'vo-org-form'), name = D.input('text', 120), list = el('ol', 'vo-org-step-forms'), alert = el('p', 'vo-org-error'), ok = D.button('save', 'save', null, 'primary');
      editing = { name: name };
      ok.type = 'submit'; alert.setAttribute('role', 'alert'); name.value = v.name;
      function keep() { v.name = name.value; return D.drafts.set(key(), v); }
      function steps() {
        D.list(list, v.steps.map(function (s) { if (!s.k) s.k = D.uid('step'); return s; }), function (s) { return s.k; }, function (s) {
          var li = el('li', 'vo-org-step-form'), t = D.input('text', 160), g = D.area(2, 20000), team = D.picker({ label: 'stepWho', placeholder: 'pickWho', required: true, value: s.to, options: function () { return Org.receivers(app); }, onPick: function (id) { s.to = id; s.duty = ''; keep(); } });
          t.value = s.title; g.value = s.goal || '';
          t.addEventListener('input', function () { s.title = t.value; keep(); }); g.addEventListener('input', function () { s.goal = g.value; D.grow(g); keep(); });
          return add(li, D.field('stepTitle', t), D.field('stepWho', team), D.field('stepGoal', g), D.iconButton('trash', 'stepRemove', function () { v.steps.splice(v.steps.indexOf(s), 1); keep(); steps(); }));
        }, function (li) { li.lastChild.hidden = v.steps.length < 2; });
      }
      name.addEventListener('input', keep);
      add(form, D.field('playbookName', name), list, add(el('div', 'vo-org-actions'), ok, D.button('stepAdd', 'plus', function () { v.steps.push({ title: '', goal: '', to: 'branch:' + b.id }); keep(); steps(); list.lastChild.querySelector('input').focus(); }), D.button('never', null, function () { D.drafts.clear(key()); done(); }, 'ghost')), alert);
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!v.name.trim() || v.steps.some(function (s) { return !s.title.trim(); })) { D.say(alert, 'playbookNeed'); return; }
        keep();
        var body = { name: v.name.trim(), steps: v.steps.map(function (s) {
          var out = { title: s.title.trim(), goal: (s.goal || '').trim() };
          out[s.to.indexOf('agent:') === 0 ? 'to_agent' : 'to_branch'] = s.to.slice(s.to.indexOf(':') + 1);
          if (s.doneWhen) out.done_when = s.doneWhen;
          if (s.duty) out.duty = s.duty;
          if (s.priority) out.priority = s.priority;
          return out;
        }) };
        if (v.id) body.version = v.version; else body.branch = b.id;
        D.busy(ok, app.client.post('playbooks' + (v.id ? '/' + encodeURIComponent(v.id) : ''), body, { rid: false }).then(function () { D.drafts.clear(key()); done(); return load.run(); }, function (e) { D.data(alert, app.words(e)); }));
      });
      steps();
      host.replaceChildren(form);
      paint();
    }
    function done() { editing = null; host.replaceChildren(); paint(); if (!create.hidden) create.focus({ preventScroll: true }); }
    return { node: node, open: function (branch) {
      if (!b || b.id !== branch.id) {
        b = branch; items = []; editing = null; host.replaceChildren(); none.hidden = true;
        if (load) load.stop();
        load = app.client.loader(function () { return app.client.get('playbooks'); }, function (d) { items = d.playbooks.map(M.normalize.playbook).filter(function (p) { return p.branch === b.id; }); paint(); }, app.failed);
        var saved = D.drafts.get(key());
        if (saved && app.can()) show(saved.value);
      }
      load.run();
    }, close: function () { if (load) load.stop(); load = null; b = null; }, change: function (c) { if (load && c.type === 'org.playbook') load.soon(); if (load && c.type === 'access') paint(); } };
  }

  // ---------------------------------------------------------------- rules
  function rules(app) {
    var node = el('section', 'vo-org-block vo-org-rules'), b = null, form = null, host = el('div'), numbers = {};
    var purpose, duties, accepts, listed, autonomy, review, strict, free;
    add(node, host);
    function build() {
      purpose = D.area(2, 2000); numbers = {};
      form = Org.draftForm(app, 'branch:' + b.id, function (c) { return app.client.post('branches/' + encodeURIComponent(b.id), c, { rid: false }).then(function () { return app.client.refresh(); }); }, paint);
      purpose.addEventListener('input', function () { D.grow(purpose); form.edit('purpose', purpose.value); });
      duties = Org.labels('branchDuties', 'branchDutiesHint', function (v) { form.edit('duties', v); });
      accepts = D.choices('acceptsTitle', [{ id: 'anyone', text: 'accepts_anyone', hint: 'acceptsHint_anyone' }, { id: 'members', text: 'accepts_members', hint: 'acceptsHint_members' }, { id: 'listed', text: 'accepts_listed', hint: 'acceptsHint_listed' }], '', function (v) { form.edit('accepts', v); });
      listed = el('div', 'vo-org-checks');
      autonomy = D.choices('autonomyTitle', [{ id: 'ask', text: 'autonomy_ask', hint: 'autonomyHint_ask' }, { id: 'limits', text: 'autonomy_limits', hint: 'autonomyHint_limits' }, { id: 'free', text: 'autonomy_free', hint: 'autonomyHint_free' }], '', function (v) { form.edit('autonomy', v); });
      review = D.choices('reviewTitle', [{ id: 'none', text: 'review_none', hint: 'reviewHint_none' }, { id: 'other', text: 'review_other', hint: 'reviewHint_other' }, { id: 'human', text: 'review_human', hint: 'reviewHint_human' }], '', function (v) { form.edit('review', v); });
      strict = D.toggle('strictTitle', 'strictHint', false, function (on) { form.edit('duty_rule', on ? 'strict' : 'inform'); });
      var limits = el('fieldset', 'vo-org-choices'), grid = el('div', 'vo-org-numbers');
      limits.appendChild(el('legend', 'vo-org-label', 'limitsTitle'));
      LIMITS.forEach(function (k) {
        var n = D.input('number');
        n.min = 1; n.inputMode = 'numeric';
        n.addEventListener('input', function () { var v = Math.round(Number(n.value)); if (v >= 1) form.edit('limits', Object.assign({}, form.value.limits, (function (o) { o[k] = v; return o; })({}))); });
        numbers[k] = n;
        grid.appendChild(D.field('limit_' + k, n));
      });
      var hint = el('p', 'vo-org-hint', 'limitsHint');
      free = Org.limitSwitch(app, { branch: function () { return b; }, numbers: function (count) { grid.hidden = hint.hidden = !count; } });
      add(limits, hint, free.nodes[0], free.nodes[1], grid);
      host.replaceChildren();
      add(host, D.field('purpose', purpose, 'purposeHint'), duties.field, strict, accepts.node, listed, autonomy.node, review.node, limits, form.bar);
    }
    function paint(v) {
      if (document.activeElement !== purpose) { purpose.value = v.purpose || ''; D.grow(purpose); }
      duties.set(v.duties); accepts.set(v.accepts); autonomy.set(v.autonomy); review.set(v.review); strict.box.checked = v.duty_rule === 'strict';
      listed.hidden = v.accepts !== 'listed';
      D.list(listed, app.client.branches().filter(function (x) { return x.id !== b.id; }), function (x) { return x.id; }, function (x) {
        return D.toggle('', null, false, function (on) { var now = form.value.accepts_list || []; form.edit('accepts_list', on ? now.concat([x.id]) : now.filter(function (i) { return i !== x.id; })); }, x.name);
      }, function (row, x) { row.box.checked = (v.accepts_list || []).indexOf(x.id) >= 0; });
      LIMITS.forEach(function (k) { if (document.activeElement !== numbers[k]) numbers[k].value = (v.limits || {})[k] || ''; });
      host.querySelectorAll('input, textarea').forEach(function (n) { n.disabled = !app.can(); });
      duties.disabled(!app.can());
      free.paint(b.noLimits);
    }
    return { node: node, paint: function (branch) {
      if (!b || b.id !== branch.id) { b = branch; build(); }
      b = branch;
      form.base({ purpose: b.purpose, duties: b.duties, accepts: b.accepts, accepts_list: b.listed, autonomy: b.autonomy, review: b.review, duty_rule: b.strict ? 'strict' : 'inform', limits: b.limits });
    } };
  }

  // ---------------------------------------------------------------- the Branches tab
  var NONE = 'none:';     // the people without a branch, shown like one
  Org.views.branches = function (app) {
    var node = el('div', 'vo-org-split'), side = el('div', 'vo-org-side'), main = el('div', 'vo-org-main'), rows = el('ul', 'vo-org-rows'), find = D.input('search', 80), route = {}, current = null;
    var none = D.empty('branch', 'branchesNone', 'branchesNoneHint', root.branchCreatePrompt ? D.button('branchNew', 'plus', function () { return root.branchCreatePrompt(); }, 'primary') : null), idle = D.empty('branch', 'branchesPick', 'branchesPickHint');
    var page = el('article', 'vo-org-page'), face = D.face('is-large'), title = el('h2', 'vo-org-title'), chip = D.chip(M.HEALTH_LOOK.calm), unlimited = D.chip(M.NO_LIMITS_LOOK), why = el('p', 'vo-org-purpose'), back = D.iconButton('chev', 'back', function () { app.back({ tab: 'branches' }); }), give = D.button('newJobHere', 'plus', function () { app.go({ tab: 'jobs', compose: true, to: 'branch:' + route.branch }); }, 'primary');
    back.classList.add('vo-org-back'); title.tabIndex = -1;
    D.sayAttr(find, 'placeholder', 'branchesFind'); D.sayAttr(find, 'aria-label', 'branchesFind'); D.sayAttr(rows, 'aria-label', 'tabBranches');
    find.addEventListener('input', paint);
    var talk = Org.thread(app, { placeholder: 'branchWrite', hint: 'branchWriteHint', empty: 'branchTalkEmpty', onThread: function (id) { readChats(id); } }), chats = chatBar(), folk = people(app), know = memory(app), recipes = playbooks(app), policy = rules(app), looks = editor();
    var jobs = Org.jobList(app, { read: function (before) { return Org.readJobs(app, { branch: current }, before); }, empty: function () { return D.empty('list', 'branchJobsNone', 'branchJobsNoneHint'); } });
    var parts = { talk: { text: 'tabTalk', icon: 'chat', node: add(el('div', 'vo-org-chats'), chats.node, talk.node) }, people: { text: 'tabPeople', icon: 'agents', node: folk.node }, jobs: { text: 'tabJobs', icon: 'list', node: jobs.node }, memory: { text: 'tabMemory', icon: 'note', node: know.node },
      playbooks: { text: 'tabPlaybooks', icon: 'log', node: recipes.node }, rules: { text: 'tabRules', icon: 'shield', node: policy.node }, edit: { text: 'tabEdit', icon: 'edit', node: looks.node } };
    var tabs = D.tabs('vo-org-subtabs', 'branchParts', Object.keys(parts).map(function (k) { return { id: k, text: parts[k].text, icon: parts[k].icon }; }), function (k) { app.go({ tab: 'branches', branch: route.branch, part: k }, true); }), host = el('div', 'vo-org-section-host');
    Object.keys(parts).forEach(function (k) { parts[k].node.id = D.uid('part'); host.appendChild(parts[k].node); });
    add(side, add(el('div', 'vo-org-side-head'), find), rows, none);
    add(page, add(el('header', 'vo-org-page-head'), back, face, add(el('div', 'vo-org-page-titles'), title, add(el('div', 'vo-org-page-sub'), chip, unlimited)), give), why, tabs.bar, host);
    add(main, idle, page);
    add(node, side, main);

    function team(id) {
      if (id !== NONE) return app.client.branch(id);
      return app.client.members().some(function (m) { return !m.branch; }) ? { id: NONE, name: D.t('noBranch'), emoji: '', color: '', purpose: D.t('noBranchText'), duties: [], lead: '', health: '', open: 0 } : null;
    }
    function paint() {
      var all = app.client.branches().concat(team(NONE) || []), q = find.value.trim().toLocaleLowerCase(), list = all.filter(function (b) { return !q || (b.name + ' ' + b.purpose).toLocaleLowerCase().indexOf(q) >= 0; });
      find.parentNode.hidden = all.length < 8;
      none.hidden = all.length > 0;
      D.list(rows, list, function (b) { return b.id; }, function (b) {
        var li = el('li', 'vo-org-row'), n = el('button', 'vo-org-row-main'), words = el('span', 'vo-org-row-words'), top = el('span', 'vo-org-row-top');
        n.type = 'button';
        n.addEventListener('click', function () { app.go({ tab: 'branches', branch: b.id }); });
        add(top, el('strong'));
        return add(li, add(n, D.face(), add(words, top, el('span', 'vo-org-row-line')), D.chip(M.HEALTH_LOOK.calm, 'is-small')));
      }, function (li, b) {
        var n = li.firstChild, words = n.children[1];
        D.setFace(n.children[0], b);
        D.data(words.children[0].children[0], b.name);
        D.say(words.children[1], 'branchLine', { people: Org.peopleCount(app, b.id), jobs: D.count(b.open, 'jobOne', 'jobMany') });
        n.children[2].hidden = !b.health;
        if (b.health) D.setChip(n.children[2], M.HEALTH_LOOK[b.health]);
        if (route.branch === b.id) n.setAttribute('aria-current', 'true'); else n.removeAttribute('aria-current');
      });
      var b = route.branch ? team(route.branch) : null;
      D.only(main, b ? page : idle);
      node.classList.toggle('has-main', !!b);
      if (!b) return null;
      D.setFace(face, b); D.data(title, b.name);
      chip.hidden = !b.health;
      if (b.health) D.setChip(chip, M.HEALTH_LOOK[b.health]);
      unlimited.hidden = !b.noLimits;
      if (b.purpose) D.data(why, b.purpose); else D.say(why, 'purposeNone');
      give.hidden = !app.can() || b.id === NONE;
      Object.keys(parts).forEach(function (k) { tabs.tab[k].hidden = b.id === NONE && k !== 'people' || k === 'edit' && !looks.can(b.id); });
      if (route.part === 'people' || !route.part) folk.paint(b);
      if (route.part === 'rules') policy.paint(b);
      if (route.part === 'edit') looks.paint(b);
      return b;
    }
    function leave() { talk.close(); chats.close(); jobs.stop(); know.close(); recipes.close(); }
    var view = { node: node,
      show: function (r) {
        var other = r.branch !== route.branch;
        route = Object.assign({}, r);
        // (a branch nobody was invited to yet opens on its people: that is the next thing to do)
        if (route.branch === NONE || route.part === 'edit' && !looks.can(route.branch)) route.part = 'people';
        if (other || route.part !== 'edit') looks.leave();
        if (!route.part) route.part = app.client.members().some(function (m) { return m.branch === route.branch && m.invited; }) ? 'talk' : 'people';
        var b = paint();
        if (!b) { leave(); return; }
        tabs.pick(route.part, parts[route.part].node);
        D.only(host, parts[route.part].node);
        page.dataset.section = route.part;
        if (other) leave();
        current = b.id;
        if (route.part === 'talk') openTalk(b); else { talk.close(); chats.close(); }
        if (route.part === 'jobs') jobs.run(other); else jobs.stop();
        if (route.part === 'memory') know.open(b); if (route.part === 'playbooks') recipes.open(b);
        if (other && !tabs.bar.contains(document.activeElement)) title.focus({ preventScroll: true });
      },
      hide: function () { leave(); looks.leave(); },
      change: function (c) {
        if (/^(directory|overview|access)$/.test(c.type)) { if (route.branch && route.branch !== current && team(route.branch)) view.show(route); else paint(); }   // (one that was made a moment ago)
        if (c.type === 'reload' && route.part === 'talk' && current) readChats();
        if (c.type === 'org.session' && route.part === 'talk' && c.raw.data && (c.raw.data.group === 'branch:' + current || !c.raw.data.group)) readChats();
        talk.change(c); jobs.change(c); know.change(c); recipes.change(c);
      } };
    return view;
    // What a branch is called, how it looks and who works there is the office's (branch-window.js): its form, as a page here.
    function editor() {
      var host = el('div', 'vo-org-edit'), all = new Map(), open = null;
      return { node: host,
        can: function (id) { return app.can() && app.client.kind === 'office' && !!(root.VOBranches && root.VOBranches.panel && root.officeBranches) && root.officeBranches.list().some(function (b) { return b.id === id; }); },
        paint: function (b) {
          if (!this.can(b.id)) return;
          all.forEach(function (p, id) { if (id !== b.id && !p.dirty()) all.delete(id); });
          if (!all.has(b.id)) all.set(b.id, root.VOBranches.panel(b.id));
          var p = all.get(b.id);
          p.fresh();
          if (p.node.parentNode !== host) host.replaceChildren(p.node);
          open = { panel: p, name: b.name };
        },
        /** Nothing is asked and nothing is lost: what was not saved is still there, and that is said once. */
        leave: function () { var was = open; open = null; if (was && was.panel.dirty()) Org.toast(D.t('editKept', { name: was.name }), 'warning'); } };
    }
    // The chats of a branch are its group chat in the chat window (group-chat.js): the same ones, the one used last first.
    function chatBar() {
      var bar = el('div', 'vo-org-chatbar'), pick = el('select', 'vo-input'), fresh = D.button('branchChatNew', 'plus', function () { open(''); }), out = D.button('branchChatOpen', 'chat', function () {
        app.close();
        if (root.voPL && root.voPL.openGroup) root.voPL.openGroup('branch:' + current, { session: pick.value || null });
      }, 'ghost'), list = [], opened = '';
      D.sayAttr(pick, 'aria-label', 'branchChats');
      pick.addEventListener('change', function () { open(pick.value); });
      add(bar, pick, fresh, out);
      function show(id) { pick.value = id; fresh.disabled = !id || !app.can(); }
      function open(id) { show(id); opened = current; talk.open(id ? { thread: id } : { to: 'branch:' + current, begin: begin(current) }); }
      function begin(branch) {
        return function (rid) { return app.client.post('groups/' + encodeURIComponent('branch:' + branch) + '/sessions', {}, { rid: rid }).then(function (d) { return d.session.id; }); };
      }
      return { node: bar, paint: function (rows, want) {
        list = rows.filter(function (s) { return s.messages || s.id === want; });
        var now = want != null ? want : pick.value;
        pick.replaceChildren();
        var none = el('option', '', 'branchChatNew'); none.value = ''; pick.appendChild(none);
        list.forEach(function (s) { var o = el('option'); o.value = s.id; D.data(o, D.t('branchChatLine', { title: s.title || D.t('branchChatNew'), when: D.when(s.last) })); pick.appendChild(o); });
        if (!list.some(function (s) { return s.id === now; })) now = want === undefined && now ? null : now;
        out.hidden = !(root.voPL && root.voPL.openGroup);
        fresh.hidden = !app.can();
        return now;
      }, open: open, show: show, opened: function () { return opened === current; }, close: function () { opened = ''; }, list: function () { return list; } };
    }
    function readChats(want) {
      var id = current;
      app.client.get('groups/' + encodeURIComponent('branch:' + id) + '/sessions').then(function (d) {
        if (current !== id || route.part !== 'talk') return;
        var now = chats.opened() ? chats.paint(d.sessions, want) : (chats.paint(d.sessions, ''), null);
        // (the one that was open is gone: the one used last)
        if (now === null) chats.open(chats.list().length ? chats.list()[0].id : ''); else chats.show(now);
      }, function (e) { if (!chats.opened()) talk.trouble(e); });
    }
    function openTalk(b) {
      app.client.get('groups/' + encodeURIComponent('branch:' + b.id) + '/sessions').then(function (d) {
        if (route.branch !== b.id || route.part !== 'talk') return;
        chats.paint(d.sessions, '');
        chats.open(chats.list().length ? chats.list()[0].id : '');
      }, function (e) { if (route.branch === b.id && route.part === 'talk') talk.trouble(e); });
    }
  };
  Org.peopleCount = function (app, id) { return D.count(app.client.members().filter(function (m) { return (m.branch || NONE) === id; }).length, 'personOne', 'personMany'); };
})(window);
