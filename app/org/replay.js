/* Organization layer: a job's timeline and its replay (contract sections 9 and 10).
 *
 * The timeline is the job's recorded events, oldest first. The replay walks through exactly those: step by step or on
 * its own, at the pace things really happened (squeezed: model.js stepMs). Each step is told to the office as a
 * 'vo:org-replay' event on window, so the people involved can act it out again:
 *   detail = { phase: 'start' | 'step' | 'stop', job, number, practice, index, total, jump, at,
 *              event: what Office life would have shown (contract 9: { type: 'work.handoff', agent, to, job, ... }) or null,
 *              after: { state, owner, reviewer, branch, waiting } the job as it stood after this step }
 * jump is true when the step was reached backwards or by a leap: show 'after' at once instead of acting 'event' out.
 * "Watch in the office" folds the window into a small bar, so the office behind it is free to see. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var SPEEDS = [1, 2, 4];

  Org.replay = function (app) {
    var node = el('section', 'vo-org-story'), rows = el('ol', 'vo-org-timeline'), none = D.empty('clock', 'storyNone'), older = D.button('storyMore', 'chev', function () { return next(); }, 'ghost');
    var bar = el('div', 'vo-org-player'), job = null, events = [], steps = [], cursor = 0, hasMore = false, load = null, page = 200;
    var at = -1, playing = false, timer = 0, speed = 1, started = false;
    bar.setAttribute('role', 'group');
    D.sayAttr(bar, 'aria-label', 'replay');
    var play = D.iconButton('play', 'replayPlay', function () { if (playing) pause(); else start(); }), prev = D.iconButton('chev', 'replayBack', function () { pause(); go(at - 1, true); }), fwd = D.iconButton('chev', 'replayNext', function () { pause(); go(at + 1, false); });
    var slide = el('input', 'vo-org-slide'), pace = el('button', 'vo-btn vo-btn--ghost vo-org-pace'), watch = D.button('replayWatch', 'office', function () { app.fold(bar); if (!playing && at >= steps.length - 1) { go(0, true); } start(); }), leave = D.iconButton('close', 'replayStop', function () { stop(); });
    var line = el('p', 'vo-org-player-line');
    watch.classList.add('vo-org-watch');
    watch.hidden = app.client.kind === 'practice';     // (practice workers have no desk in the office)
    prev.classList.add('is-prev'); fwd.classList.add('is-next');
    play.classList.replace('vo-btn--ghost', 'vo-btn--primary');
    slide.type = 'range'; slide.min = 0; slide.step = 1;
    D.sayAttr(slide, 'aria-label', 'replaySlide');
    slide.addEventListener('input', function () { pause(); go(Number(slide.value), true); });
    pace.type = 'button';
    pace.addEventListener('click', function () { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; sync(); if (playing) plan(); });
    line.setAttribute('aria-live', 'polite');
    leave.hidden = true;
    add(bar, line, add(el('div', 'vo-org-player-row'), prev, play, fwd, slide, pace, watch, leave));
    older.hidden = none.hidden = true;
    add(node, bar, rows, older, none);

    // ---------------------------------------------------------------- the recorded events
    function open(j, size) {
      if (job && job.id === j.id) { job = j; if (load) load.run(); return; }
      close();
      job = j; page = size || page; events = []; steps = []; cursor = 0; hasMore = false; at = -1; started = false;
      load = app.client.loader(function () { return app.client.get('jobs/' + encodeURIComponent(job.id) + '/events?after=' + cursor + '&limit=' + page); }, function (d) {
        var got = (d.events || []).map(M.normalize.event).filter(function (e) { return e.seq > cursor; });
        events = events.concat(got);
        if (got.length) cursor = got[got.length - 1].seq;
        hasMore = d.next != null;
        var atEnd = at < 0 || at === steps.length - 1;
        steps = M.replay(events, job);
        if (!started && atEnd) at = steps.length - 1;
        paint();
      }, function (e) { app.failed(e); });
      load.run();
    }
    function next() { return load ? load.run() : null; }
    function close() { if (started) stop(); if (load) load.stop(); load = null; job = null; }

    function paint() {
      none.hidden = steps.length > 0;
      bar.hidden = steps.length < 2;
      older.hidden = !hasMore;
      D.list(rows, steps, function (s) { return s.event.seq; }, function () {
        var li = el('li', 'vo-org-event'), b = el('button', 'vo-org-event-main'), mark = el('span', 'vo-org-event-icon'), words = el('span', 'vo-org-event-words');
        b.type = 'button';
        b.addEventListener('click', function () { pause(); go(steps.findIndex(function (s) { return String(s.event.seq) === li.dataset.seq; }), true); });
        return add(li, add(b, mark, add(words, el('span', 'vo-org-event-text'), el('span', 'vo-org-event-note')), D.time('vo-org-meta')));
      }, function (li, s, i) {
        var l = M.eventLine(s.event, app.ctx, job.remarks), b = li.firstChild, words = b.children[1];
        li.dataset.seq = s.event.seq; li.dataset.tone = l.tone;
        li.classList.toggle('is-ahead', started && i > at);
        li.classList.toggle('is-now', started && i === at);
        if (started && i === at) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
        D.setIcon(b.children[0], l.icon);
        D.say(words.children[0], l.text);
        D.data(words.children[1], l.note || ''); words.children[1].hidden = !l.note;
        D.setTime(b.children[2], s.event.at);
      });
      sync();
    }
    function sync() {
      slide.max = Math.max(0, steps.length - 1);
      slide.value = Math.max(0, at);
      prev.disabled = at <= 0; fwd.disabled = at >= steps.length - 1;
      D.setIcon(play, playing ? 'pause' : 'play');
      D.sayAttr(play, 'aria-label', playing ? 'replayPause' : 'replayPlay'); D.sayAttr(play, 'title', playing ? 'replayPause' : 'replayPlay');
      D.say(pace, 'replaySpeed', { n: speed }); D.sayAttr(pace, 'aria-label', 'replaySpeedLabel', { n: speed });
      leave.hidden = !started;
      if (started && steps[at]) {
        var l = M.eventLine(steps[at].event, app.ctx);
        D.say(line, 'replayLine', { n: D.number(at + 1), total: D.number(steps.length), text: l.text, time: D.clock(steps[at].event.at) });
        slide.setAttribute('aria-valuetext', D.t(l.text[0], l.text[1]));
      } else { D.say(line, 'replayIdle'); slide.removeAttribute('aria-valuetext'); }
    }

    // ---------------------------------------------------------------- the replay
    function tell(phase, jump) {
      var s = steps[at];
      root.dispatchEvent(new CustomEvent('vo:org-replay', { detail: { phase: phase, job: job.id, number: job.number, practice: app.client.kind === 'practice', index: at, total: steps.length, jump: !!jump,
        at: s ? s.event.at : 0, event: phase === 'step' && s ? s.life : null, after: s ? s.after : null } }));
    }
    function begin() { if (started) return; started = true; tell('start'); }
    function go(i, jump) {
      if (i < 0 || i >= steps.length) return;
      begin();
      at = i;
      tell('step', jump);
      paint();
      var row = rows.children[at];
      if (row && row.getClientRects().length) row.scrollIntoView({ block: 'nearest' });
    }
    function start() {
      if (steps.length < 2) return;
      playing = true;
      if (!started || at >= steps.length - 1) go(0, true); else sync();
      plan();
    }
    function plan() {
      clearTimeout(timer);
      if (!playing) return;
      if (at >= steps.length - 1) { pause(); return; }
      timer = setTimeout(function () { go(at + 1, false); plan(); }, M.stepMs(steps[at + 1].event.at - steps[at].event.at, speed));
    }
    function pause() { if (!playing) return; playing = false; clearTimeout(timer); sync(); }
    function stop() {
      playing = false; clearTimeout(timer);
      if (started) { tell('stop'); started = false; }
      app.unfold();
      if (bar.parentNode !== node) node.insertBefore(bar, node.firstChild);
      at = steps.length - 1;
      if (job) paint();
    }

    return { node: node, open: open, close: close, sync: function (j) { job = j; if (steps.length) paint(); }, more: function () { if (load) load.soon(); }, stop: stop };
  };
})(window);
