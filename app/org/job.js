/* Organization layer: one job (contract sections 4 and 10).
 *
 * The top of the page answers four questions without scrolling: who has it, why, what it waits on and what happens
 * next (model.js facts). Under it stands what a person can do about it now, the most useful first, then the
 * conversation, the files, the timeline with its replay, and the details.
 * Every change is sent with the version on screen: when somebody else changed the job first (409 stale) the page shows
 * the job as it is now, keeps what was typed and asks to look again. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var TRACK = [['requested', 'trackAsked'], ['accepted', 'trackAccepted'], ['working', 'trackWorking'], ['review', 'trackChecked'], ['done', 'trackDone']];
  var EVENTS_PAGE = 200, ME = 'me:';

  /** opts.onBack: shown as a Back button when the page covers its list. Returns { node, show(id, section, act), change(c), hide() }. act: what to
   *  begin with, the name of one of its buttons ('give'). */
  Org.jobPage = function (app, opts) {
    var node = el('article', 'vo-org-page vo-org-job'), id = '', job = null, files = [], load = null, section = 'talk', form = null;
    var state = el('p', 'vo-org-loading', 'loading'), body = el('div', 'vo-org-job-body');
    // ---- the head
    var back = D.iconButton('chev', 'back', opts.onBack), title = el('h2', 'vo-org-title'), num = el('span', 'vo-org-meta'), chip = D.chip(M.STATE_LOOK.requested), urgent = D.chip({ text: 'priorityHigh', icon: 'warn', tone: 'bad' }), quiet = D.chip(M.QUIET_LOOK), wanted = '';
    var track = el('ol', 'vo-org-track'), facts = el('dl', 'vo-org-facts'), asked = el('section', 'vo-org-ask'), acts = el('div', 'vo-org-actions'), panel = el('div', 'vo-org-panel'), stale = el('p', 'vo-org-note');
    var result = el('section', 'vo-org-result'), resultText = el('div', 'vo-org-text');
    back.classList.add('vo-org-back');
    title.tabIndex = -1;
    D.sayAttr(track, 'aria-label', 'trackLabel');
    stale.setAttribute('role', 'alert'); stale.hidden = asked.hidden = result.hidden = panel.hidden = true;
    TRACK.forEach(function (s) { var li = el('li'); li.dataset.step = s[0]; track.appendChild(add(li, el('span', '', s[1]))); });
    ['who', 'why', 'waiting', 'next'].forEach(function (f) {
      var row = el('div', 'vo-org-fact'), value = el('dd'), note = el('p', 'vo-org-fact-note'), open = el('button', 'vo-link vo-org-more', 'showAll');
      row.dataset.fact = f;
      open.type = 'button'; open.hidden = true;
      open.setAttribute('aria-expanded', 'false');
      open.addEventListener('click', function () { var on = note.classList.toggle('is-open'); open.setAttribute('aria-expanded', String(on)); D.say(open, on ? 'showLess' : 'showAll'); });
      facts.appendChild(add(row, el('dt', '', 'fact_' + f), add(value, el('strong'), note, open)));
    });
    add(result, el('h3', '', 'result'), resultText);
    // ---- the sections
    var sections = {
      talk: { text: 'tabTalk', icon: 'chat' }, files: { text: 'tabFiles', icon: 'file' }, story: { text: 'tabStory', icon: 'clock' }, details: { text: 'tabDetails', icon: 'info' }
    };
    var tabs = D.tabs('vo-org-subtabs', 'jobParts', Object.keys(sections).map(function (k) { return Object.assign({ id: k }, sections[k]); }), function (k) { pick(k); reveal(); });
    var host = el('div', 'vo-org-section-host');
    var talk = Org.thread(app, { placeholder: 'jobWrite', hint: 'hintJob', empty: 'jobTalkEmpty', onThread: function (t) { if (job) job.thread = t; } });
    var fileBox = filesSection(), story = Org.replay(app), details = el('dl', 'vo-org-details');
    sections.talk.node = talk.node; sections.files.node = fileBox.node; sections.story.node = story.node; sections.details.node = details;
    Object.keys(sections).forEach(function (k) { var n = sections[k].node; n.id = D.uid('part'); host.appendChild(n); });
    add(body, stale, track, facts, asked, acts, panel, result, tabs.bar, host);
    add(node, add(el('header', 'vo-org-page-head'), back, add(el('div', 'vo-org-page-titles'), title, add(el('div', 'vo-org-page-sub'), num, chip, quiet, urgent))), state, body);

    // ---------------------------------------------------------------- reading
    function show(next, part, act) {
      wanted = act || '';
      if (next !== id) {
        hide();
        id = next; job = null; files = [];
        closeForm(); stale.hidden = true;
        body.hidden = true; state.hidden = false; D.say(state, 'loading');
        section = part || 'talk';
        facts.querySelectorAll('.vo-org-fact-note.is-open').forEach(function (n) { n.nextSibling.click(); });
        load = app.client.loader(function () { return app.client.get('jobs/' + encodeURIComponent(id)); }, function (d) { take(d.job); }, function (e) { if (!job) { state.hidden = false; D.data(state, app.words(e)); } });
      } else if (part) section = part;
      load.run();
      if (job) { pick(section); begin(); }
    }
    function begin() { var name = wanted; wanted = ''; if (name) act(name); }
    function hide() { if (load) load.stop(); talk.close(); story.close(); id = ''; load = null; }
    function take(raw) {
      var first = !job, next = M.normalize.job(raw);
      if (job && next.version < job.version) return;       // (an answer that was overtaken by a newer event)
      // (an event or an answer carries the job alone; what else belongs to it stays until it is read again)
      if (raw.approvals === undefined && job) { next.ownerGone = job.ownerGone; next.children = job.children; next.remarks = job.remarks; next.approval = next.state === job.state ? job.approval : null; }
      if (raw.files) files = raw.files.map(M.normalize.file);
      job = next;
      state.hidden = true; body.hidden = false;
      paint();
      if (first) { restoreForm(); pick(section); if (section !== 'talk') reveal(); begin(); } else if (section === 'story') story.sync(job);
      if (section === 'talk' && !first) openTalk();
    }

    // ---------------------------------------------------------------- the four answers
    function paint() {
      D.data(title, job.title);
      D.data(num, '#' + job.number);
      D.setChip(chip, M.look(M.STATE_LOOK, job.state));
      quiet.hidden = !M.isQuiet(job);
      urgent.hidden = !(job.priority === 'high' || job.priority === 'urgent') || !M.isOpen(job);
      if (!urgent.hidden) D.say(urgent.lastChild, job.priority === 'urgent' ? 'priorityUrgent' : 'priorityHigh');
      var order = ['requested', 'accepted', 'working', 'review', 'done'], at = order.indexOf({ waiting: 'working', blocked: 'working', failed: 'working' }[job.state] || job.state);
      track.hidden = at < 0;
      Array.prototype.forEach.call(track.children, function (li, i) {
        li.className = i < at || job.state === 'done' ? 'is-over' : i === at ? 'is-now' : '';
        li.hidden = li.dataset.step === 'review' && job.state !== 'review' && (job.review || app.ctx.review(job.toBranch)) === 'none';
        if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      M.facts(job, app.ctx).forEach(function (f) {
        var row = facts.querySelector('[data-fact="' + f.id + '"]'), value = row.lastChild;
        row.dataset.tone = f.tone || '';
        D.say(value.children[0], f.text);
        D.data(value.children[1], f.note || '');
        value.children[1].hidden = !f.note;
        clampButton(value.children[1], value.children[2]);
      });
      paintAsk(); paintActions(); paintDetails();
      result.hidden = !job.result;
      D.rich(resultText, job.result);
      fileBox.paint();
      tabs.badge('files', files.length, 'filesCount');
    }
    // ("Show all" only when something is cut)
    function clampButton(note, button) {
      requestAnimationFrame(function () { if (!note.classList.contains('is-open')) button.hidden = note.hidden || note.scrollHeight <= note.clientHeight + 2; });
    }

    // ---------------------------------------------------------------- an OK somebody asked for
    var askTitle = el('h3'), askWho = el('p', 'vo-org-meta'), askDetail = el('div', 'vo-org-text'), askNote = D.area(1, 2000), askYes = D.button('yes_question', 'check', function () { return answer(true); }, 'primary'), askNo = D.button('no_question', 'close', function () { return answer(false); });
    var askError = el('p', 'vo-org-error'), openNote = Org.openOfficeNote(app.client, 'answers');
    askError.setAttribute('role', 'alert');
    askNote.addEventListener('input', function () { var key = app.draft('answer:' + asked.dataset.id); D.grow(askNote); if (askNote.value.trim()) D.drafts.set(key, askNote.value); else D.drafts.clear(key); });
    add(asked, openNote.node, askTitle, askWho, askDetail, D.field('answerNote', askNote), add(el('div', 'vo-org-actions'), askYes, askNo), askError);
    function paintAsk() {
      var a = job.approval;
      var fresh = !!a && asked.dataset.id !== a.id;
      asked.hidden = !a; openNote.paint(!!a);
      asked.dataset.id = a ? a.id : '';
      if (!a) return;
      D.data(askTitle, a.title || job.title);
      D.say(askWho, 'askedBy', { name: app.name(a.byKind, a.by, true) });
      D.sayButton(askYes, 'yes_' + a.kind); D.sayButton(askNo, 'no_' + a.kind);
      D.rich(askDetail, a.detail); askDetail.hidden = !a.detail;
      if (fresh) { var saved = D.drafts.get(app.draft('answer:' + a.id)); askNote.value = saved ? saved.value : ''; D.text(askError, ''); }
      askYes.disabled = askNo.disabled = askNote.disabled = !app.can();
    }
    function answer(yes) {
      var a = job.approval, note = askNote.value.trim();
      D.text(askError, '');
      return app.client.post('approvals/' + encodeURIComponent(a.id), note ? { approved: yes, note: note } : { approved: yes }).then(function () {
        D.drafts.clear(app.draft('answer:' + a.id));
        app.tell(yes ? 'saidYes' : 'saidNo');
        if (!job || job.id !== a.job) return null;
        title.focus({ preventScroll: true });
        return load.run();
      }, function (e) { D.data(askError, app.words(e)); load.run(); });
    }

    // ---------------------------------------------------------------- what a person can do now
    function actions() {
      var out = [], s = job.state, mine = job.ownerKind === 'human' && !!job.owner, can = function (to) { return M.canMove(s, to); };
      if (!M.isOpen(job)) { if (can('requested')) out.push({ id: 'reopen', text: s === 'done' ? 'actReopen' : 'actAskAgain', icon: 'undo', form: 'reopen' }); return out; }
      if (M.unassigned(job) || job.ownerGone) out.push({ id: 'assign', text: 'actAssign', icon: 'agents', form: 'give', main: true });
      if (job.handoff) out.push({ id: 'takeback', text: 'actTakeBack', icon: 'undo', run: function () { return send('handoff', { to: null }).catch(said); } });
      if (s === 'waiting' && job.waiting.kind === 'human') out.push({ id: 'answer', text: 'actAnswer', icon: 'chat', form: 'answer', main: true });
      else if (s === 'waiting' && !job.approval) out.push({ id: 'unwait', text: 'actContinue', icon: 'play', form: 'unblock' });
      if (s === 'review' && !(job.approval && job.approval.kind === 'review')) { out.push({ id: 'finish', text: 'actFinish', icon: 'check', move: 'done', main: true }); out.push({ id: 'sendback', text: 'actSendBack', icon: 'undo', form: 'sendback' }); }
      if (s === 'blocked') out.push({ id: 'unblock', text: 'actUnblock', icon: 'play', form: 'unblock', main: true });
      if (s === 'failed') out.push({ id: 'retry', text: 'actRetry', icon: 'refresh', form: 'unblock', main: true });
      if (mine && s === 'requested') out.push({ id: 'accept', text: 'actAccept', icon: 'apply', move: 'accepted', main: true });
      if (mine && s === 'accepted') out.push({ id: 'start', text: 'actStart', icon: 'play', move: 'working', main: true });
      if (mine && s === 'working') out.push({ id: 'done', text: 'actDone', icon: 'check', form: 'done', main: true });
      var still = M.isQuiet(job);
      if (!mine && job.owner && (s !== 'review' || still)) out.push({ id: 'nudge', text: 'actNudge', icon: 'wave', run: nudge, main: still && s !== 'blocked' });
      if (!M.unassigned(job) && !job.ownerGone) out.push({ id: 'give', text: 'actGive', icon: 'agents', form: 'give' });
      if (!mine && s === 'working') out.push({ id: 'done', text: 'actDone', icon: 'check', form: 'done', more: true });
      if (can('declined') && !(mine && s === 'accepted')) out.push({ id: 'decline', text: 'actDecline', icon: 'close', form: 'decline', more: !mine });
      if (can('cancelled')) out.push({ id: 'cancel', text: 'actCancel', icon: 'stop', run: cancel, more: true });
      return out;
    }
    var more = el('details', 'vo-org-more-acts'), moreList = el('div', 'vo-org-more-list'), summary = el('summary', 'vo-btn', 'actMore'), shownActs = el('div', 'vo-org-actions-row');
    add(more, summary, moreList);
    more.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && more.open) { ev.preventDefault(); ev.stopPropagation(); more.open = false; summary.focus(); } });
    more.addEventListener('focusout', function (ev) { if (more.open && ev.relatedTarget && !more.contains(ev.relatedTarget)) more.open = false; });
    add(acts, shownActs, more);
    function paintActions() {
      var all = app.can() ? actions() : [];
      function make(a) { var b = D.button(a.text, a.icon, function () { more.open = false; return act(b.dataset.act); }); b.dataset.act = a.id; return b; }
      function fill(b, a) { b.classList.toggle('vo-btn--primary', !!a.main && !job.approval); D.sayButton(b, a.text); }
      D.list(shownActs, all.filter(function (a) { return !a.more; }), function (a) { return a.id; }, make, fill);
      var rest = all.filter(function (a) { return a.more; });
      D.list(moreList, rest, function (a) { return a.id; }, make, fill);
      more.hidden = !rest.length;
      acts.hidden = !all.length;
      // (the job moved on while somebody was writing: their words stay to be read or copied, only sending is off)
      if (form) {
        var gone = !all.some(function (a) { return a.id === form.act; });
        form.ok.disabled = gone;
        if (gone) D.say(form.alert, 'formGone'); else if (form.gone) D.text(form.alert, '');
        form.gone = gone;
      }
    }
    function act(name) {
      var a = actions().find(function (x) { return x.id === name; });
      if (!a) return null;
      stale.hidden = true;
      if (a.form) { openForm(a.form, a.id); return null; }
      if (a.run) return a.run();
      return move(a.move, {}).catch(said);
    }
    function said() { /* send() put the reason on the page */ }
    function send(path, extra, rid) {
      var on = job.id;
      return app.client.post('jobs/' + encodeURIComponent(on) + '/' + path, Object.assign({ version: job.version }, extra), { rid: rid }).then(function (d) {
        if (job && job.id === on) { stale.hidden = true; take(d.job); load.run(); }
        return d;
      }, function (e) {
        if (job && job.id === on) {
          // (somebody was faster: the job as it is now, the person's words untouched)
          if (e.status === 409) load.run();
          if (e.code === 'stale' || e.code === 'bad_move') D.say(stale, 'staleNote'); else D.data(stale, app.words(e));
          stale.hidden = false;
          stale.scrollIntoView({ block: 'nearest' });
        }
        throw e;
      });
    }
    function move(to, extra, rid) { return send('move', Object.assign({ to: to }, extra), rid); }
    function nudge() {
      return app.client.post('jobs/' + encodeURIComponent(job.id) + '/nudge', { note: D.t('nudgeText') }).then(function (d) {
        pick('talk');
        app.tell(d.message.woke.length ? 'nudged' : 'nudgedLater', { name: app.name('agent', job.owner) });
      });
    }
    function cancel() {
      return app.confirm({ title: 'cancelTitle', vars: { title: job.title }, body: 'cancelBody', ok: 'actCancel', danger: true }).then(function (yes) { return yes ? move('cancelled', {}).catch(said) : null; });
    }

    // ---- one small form at a time, under the buttons; its text is a draft of this job
    var FORMS = {
      decline: { title: 'declineTitle', label: 'reason', need: true, ok: 'actDecline', send: function (v, rid) { return move('declined', { reason: v.text }, rid); } },
      sendback: { title: 'sendbackTitle', label: 'sendbackLabel', need: true, ok: 'actSendBack', send: function (v, rid) { return move('working', { reason: v.text }, rid); } },
      unblock: { title: 'unblockTitle', label: 'unblockLabel', ok: 'actContinue', send: function (v, rid) { return move('working', v.text ? { reason: v.text } : {}, rid); } },
      reopen: { title: 'reopenTitle', label: 'reopenLabel', ok: 'actReopen', send: function (v, rid) { return move('requested', v.text ? { reason: v.text } : {}, rid); } },
      done: { title: 'doneTitle', label: 'doneLabel', need: true, ok: 'actDone', send: function (v, rid) { return move('done', { result: v.text }, rid); } },
      // (the answer is a message on the job; hearing it ends the wait)
      answer: { title: 'answerTitle', label: 'answerLabel', need: true, ok: 'answerSend', send: function (v, rid) { return app.client.post('messages', { to: id, text: v.text }, { rid: rid }).then(function () { return load.run(); }); } },
      give: { title: 'giveTitle', label: 'giveLabel', who: true, ok: 'giveSend', send: function (v, rid) { var to = v.to === ME ? null : v.to; return send('takeover', v.text ? { to: to, note: v.text } : { to: to }, rid); } }
    };
    function formKey() { return app.draft('job:' + id); }
    function openForm(kind, actId) {
      closeForm(true);
      var f = FORMS[kind], saved = D.drafts.get(formKey()), value = saved && saved.value.kind === kind ? saved.value : { kind: kind, act: actId, text: '', to: '' };
      var node2 = el('form', 'vo-org-form'), text = D.area(2, 2000), who = null, alert = el('p', 'vo-org-error'), ok = D.button(f.ok, null, null, 'primary');
      form = { kind: kind, act: actId, ok: ok, alert: alert, gone: false };
      ok.type = 'submit';
      alert.setAttribute('role', 'alert');
      text.value = value.text;
      function keep() { value.text = text.value; D.drafts.set(formKey(), Object.assign({}, value)); }
      text.addEventListener('input', function () { D.grow(text); keep(); });
      add(node2, el('h3', '', f.title));
      if (f.who) {
        who = D.picker({ label: 'giveWho', placeholder: 'pickPerson', value: value.to, options: function () {
          var mine = job.ownerKind === 'human' && job.owner ? [] : [{ id: ME, name: D.t('myself'), emoji: '🧑', hint: D.t('myselfHint') }];
          return app.workers(job.toBranch, true).filter(function (p) { return p.id !== job.owner; }).concat(mine);
        }, onPick: function (v) { value.to = v; keep(); } });
        node2.appendChild(D.field('giveWho', who));
      }
      add(node2, D.field(f.label, text), add(el('div', 'vo-org-actions'), ok, D.button('never', null, function () { closeForm(); summaryFocus(); })), alert);
      node2.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var v = { text: text.value.trim(), to: value.to };
        if (f.need && !v.text) { D.say(alert, 'needText'); text.focus(); return; }
        if (f.who && !v.to) { D.say(alert, 'needPerson'); who.input.focus(); return; }
        D.text(alert, '');
        keep();
        var rid = D.drafts.get(formKey()).rid, on = id;
        D.busy(ok, f.send(v, rid).then(function () { D.drafts.clear(app.draft('job:' + on)); if (id === on) { closeForm(); title.focus({ preventScroll: true }); } }, function (e) { if (id === on && form) D.data(alert, app.words(e)); }));
      });
      panel.replaceChildren(node2);
      panel.hidden = false;
      D.grow(text);
      return { focus: function () { (who ? who.input : text).focus({ preventScroll: true }); panel.scrollIntoView({ block: 'nearest' }); } }.focus();
    }
    function summaryFocus() { var b = shownActs.querySelector('button'); if (b) b.focus(); }
    function closeForm(keepDraft) { if (form && !keepDraft) D.drafts.clear(formKey()); form = null; panel.hidden = true; panel.replaceChildren(); }
    function restoreForm() {
      var saved = D.drafts.get(formKey());
      if (saved && saved.value && FORMS[saved.value.kind] && (saved.value.text || saved.value.to) && actions().some(function (a) { return a.id === saved.value.act; })) { openForm(saved.value.kind, saved.value.act); }
    }

    // ---------------------------------------------------------------- files
    function filesSection() {
      var box = el('section', 'vo-org-files'), rows = el('ul', 'vo-org-rows'), none = D.empty('file', 'filesNone', 'filesNoneHint'), pickFile = el('input'), choose = D.button('fileAdd', 'attach', function () { pickFile.click(); }), said = el('p', 'vo-org-error');
      pickFile.type = 'file'; pickFile.hidden = true; pickFile.multiple = true;
      said.setAttribute('role', 'alert');
      pickFile.addEventListener('change', function () {
        var list2 = Array.from(pickFile.files), on = id;
        pickFile.value = '';
        D.text(said, '');
        // (one after the other: a slow line is not split between them)
        D.busy(choose, list2.reduce(function (p, f) {
          return p.then(function () { return app.client.upload('files?job=' + encodeURIComponent(on) + '&name=' + encodeURIComponent(f.name), f); });
        }, Promise.resolve()).then(function () { if (id === on) load.run(); }, function (e) { D.data(said, app.words(e)); if (id === on) load.run(); }));
      });
      add(box, add(el('div', 'vo-org-actions'), choose, pickFile), said, rows, none);
      return { node: box, paint: function () {
        choose.disabled = !app.can();
        none.hidden = files.length > 0;
        D.list(rows, files, function (f) { return f.id; }, function () {
          var li = el('li', 'vo-org-row'), a = el('a', 'vo-org-row-main'), words = el('span', 'vo-org-row-words');
          return add(li, add(a, D.icon('file'), add(words, el('strong'), el('span', 'vo-org-meta')), D.icon('chev')));
        }, function (li, f) {
          var a = li.firstChild, words = a.children[1];
          a.href = app.client.fileUrl(f.id); a.setAttribute('download', f.name);
          D.data(words.children[0], f.name);
          D.say(words.children[1], 'fileLine', { size: D.size(f.size), name: app.name(f.byKind, f.by, true) });
        });
      } };
    }

    // ---------------------------------------------------------------- details
    function paintDetails() {
      var rows = [['detailGoal', job.goal, 'rich'], ['detailDone', job.doneWhen, 'rich'], ['detailPriority', job.priority && D.t('priority_' + job.priority)], ['detailDue', job.due && D.clock(job.due)],
        ['detailDuty', job.duty], ['detailBranch', job.toBranch && app.branchName(job.toBranch)], ['detailParent', job.parent, 'job'], ['detailChildren', job.children.length && job.children, 'jobs'], ['detailCreated', D.clock(job.created)], ['detailChanged', D.clock(job.updated)]].filter(function (r) { return r[1]; });
      D.list(details, rows, function (r) { return r[0]; }, function (r) { return add(el('div', 'vo-org-detail'), el('dt', '', r[0]), el('dd')); }, function (row, r) {
        var dd = row.lastChild;
        if (r[2] === 'rich') { D.rich(dd, r[1]); dd.classList.add('vo-org-text'); }
        else if (r[2]) D.list(dd, r[2] === 'job' ? [{ id: job.parent }] : r[1], function (c) { return c.id; }, function (c) { var b = el('button', 'vo-link'); b.type = 'button'; b.style.display = 'block'; b.addEventListener('click', function () { app.go({ tab: 'jobs', job: c.id }); }); return b; },
          function (b, c) { if (c.title) D.say(b, 'childLine', { title: c.title, state: [M.look(M.STATE_LOOK, c.state).text] }); else D.say(b, 'openJob'); });
        else D.data(dd, r[1]);
      });
    }

    function openTalk() { talk.open(job.thread ? { thread: job.thread } : { to: job.id }); }
    /** On a small screen a section starts under the fold: its tabs come up so that it can be seen. */
    function reveal() { if (host.getBoundingClientRect().top > node.getBoundingClientRect().bottom - 160) tabs.bar.scrollIntoView({ block: 'start', behavior: Org.calm() ? 'auto' : 'smooth' }); }
    function pick(k) {
      section = k;
      tabs.pick(k, sections[k].node);
      D.only(host, sections[k].node);
      node.dataset.section = k;
      if (!job) return;
      if (k === 'talk') openTalk(); else talk.close();
      if (k === 'story') story.open(job, EVENTS_PAGE); else story.close();
    }

    return {
      node: node, show: show, hide: hide, focus: function () { title.focus({ preventScroll: true }); }, get id() { return id; },
      change: function (c) {
        if (!id) return;
        talk.change(c);
        if (c.type === 'access' && job) { paintAsk(); paintActions(); fileBox.paint(); }
        else if (c.type === 'directory' && job) paint();
        else if (c.type === 'overview' && job) { var now = app.client.state.jobs.find(function (j) { return j.id === id; }); if (now && now.quiet !== job.quiet) load.soon(0); }
        else if (c.jobId === id && c.type !== 'org.message') { if (c.full) take(c.full); load.soon(); if (section === 'story') story.more(); }
        else if (c.jobId === id && section === 'story') story.more();
      }
    };
  };
})(window);
