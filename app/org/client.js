/* Organization layer: the one data client (contract section 7).
 *
 * One client is one company: the real one, or the Practice company (the same routes with ?space=practice, a record of
 * its own on the server). Everything a screen knows comes from its client, so practice and real data never meet.
 *
 * - The stream (GET /api/org/stream, SSE read with fetch so 404 and 429 can be told apart) is open only while a screen
 *   holds it (hold()): a page has few connections to spare. It resumes with ?since=, and a "resync" frame, a server
 *   restart or a lost place starts over from /state: every open screen then reads its own data again, keeping its
 *   elements, texts and scroll. Tabs of one browser share a few connections, so only one of them holds this stream; the
 *   others get the same events from the same address a few seconds apart (frame "later").
 * - Without a holder the badge follows Office life's own events and a slow poll (watch()).
 * - With an office passcode only a signed-in page sees the company (contract section 7). /state then says sign_in: the
 *   client forgets what it knew, holds no stream and reads nothing else until somebody signed in.
 * - Reads never overlap: loader() runs one at a time and once more when something changed meanwhile.
 * - Writes carry a requestId: a request whose answer was lost is repeated under the same id, so it happens once.
 *   A 409 is an answer, not a failure of the page: err.code is 'stale' or 'bad_move' and the caller keeps the text. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  if (Org.createClient) return;
  var M = Org.model, N = M.normalize;
  var BASE = '/api/org/';
  var RETRY_MS = [1500, 3000, 6000, 12000, 20000, 30000];
  var SILENCE_MS = 45000;        // (the server sends a heartbeat every 15 s)
  var HIDDEN_CLOSE_MS = 60000;   // a hidden tab gives its stream back after a minute
  var WATCH_MS = 60000;          // what changes only because time passes (late, quiet), and the badge while nothing is open
  var MISSING_MS = 5 * 60000;    // an office without the feature is asked again later
  var FRESH_MS = 15000;
  var OVERVIEW_GAP_MS = 2000;    // it holds every open job: the first change is read at once, a busy hour every two seconds
  // (what a branch's health says: it travels apart from its rules)
  var COUNTED = ['health', 'open', 'working', 'waiting', 'stuck', 'quiet', 'done'];
  var SIGN_IN = 'sign_in_needed', REFUSED_MS = 5000;
  var skew = 0;                  // this browser's clock minus the server's
  var pageId = (root.VOSave && root.VOSave.pageId) || 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  Org.now = function () { return Date.now() - skew; };

  function OrgError(status, code, message, data) {
    var e = new Error(message || '');
    e.name = 'OrgError'; e.status = status; e.code = code; e.data = data || null;
    return e;
  }
  Org.error = OrgError;

  // ---------------------------------------------------------------- the office's routes
  function httpSource(space) {
    function url(path) { return BASE + path + (space === 'practice' ? (path.indexOf('?') < 0 ? '?' : '&') + 'space=practice' : ''); }
    function answer(res) {
      var date = Date.parse(res.headers.get('Date') || '');
      if (date) skew = Math.abs(Date.now() - date) > 2000 ? Date.now() - date : 0;
      return res.text().then(function (raw) {
        var body = null;
        try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = null; }
        if (res.ok && body && body.ok !== false) return body;
        throw OrgError(res.status, (body && body.error) || (res.status === 404 ? 'not_found' : 'http_' + res.status), body && body.message, body);
      });
    }
    function call(path, init) {
      return root.fetch(url(path), Object.assign({ cache: 'no-store', credentials: 'same-origin' }, init)).then(answer, function (e) {
        throw e && e.name === 'AbortError' ? e : OrgError(0, 'offline', '');
      });
    }
    return {
      get: function (path) { return call(path, { headers: { Accept: 'application/json' } }); },
      post: function (path, body) { return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) }); },
      upload: function (path, file) { return call(path, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' }, body: file }); },
      fileUrl: function (id) { return url('files/' + encodeURIComponent(id)); },
      stream: function (since, on) {
        var ctrl = new AbortController(), over = false, last = Date.now(), guard = 0;
        function end(why, wait) { if (over) return; over = true; clearInterval(guard); ctrl.abort(); on.end(why, wait); }
        guard = setInterval(function () { if (Date.now() - last > SILENCE_MS) end('silent'); }, 5000);
        root.fetch(url('stream' + (since != null ? '?since=' + encodeURIComponent(since) : '')), { cache: 'no-store', credentials: 'same-origin', signal: ctrl.signal,
          headers: root.VOSave && root.VOSave.streamHeaders ? root.VOSave.streamHeaders() : { Accept: 'text/event-stream', 'X-VO-Client': pageId } }).then(function (res) {
          if (over) return null;
          if (res.status === 429) return end('busy', Number(res.headers.get('Retry-After')) || 2);
          if (!res.ok || !res.body || (res.headers.get('Content-Type') || '').indexOf('text/event-stream') < 0) return end(res.status === 404 ? 'missing' : 'refused');
          on.open();
          var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
          function pump() {
            return reader.read().then(function (r) {
              if (over) return null;
              if (r.done) return end('closed');
              last = Date.now();
              buf += dec.decode(r.value, { stream: true }).replace(/\r\n?/g, '\n');
              var i;
              while (!over && (i = buf.indexOf('\n\n')) >= 0) { block(buf.slice(0, i)); buf = buf.slice(i + 2); }
              return over ? null : pump();
            });
          }
          return pump();
        }).catch(function () { end('lost'); });
        function block(raw) {
          var data = [], id = null;
          raw.split('\n').forEach(function (line) {
            if (line.indexOf('data:') === 0) data.push(line.slice(5).replace(/^ /, ''));
            else if (line.indexOf('id:') === 0) id = line.slice(3).trim();
          });
          if (!data.length) return;
          var frame;
          try { frame = JSON.parse(data.join('\n')); } catch (e) { end('garbled'); return; }   // (a cut frame: read again from the last good one)
          if (frame.type === 'later') { end('later', Number(frame.retry) || 3); return; }
          on.frame(frame, id);
        }
        return function () { if (over) return; over = true; clearInterval(guard); ctrl.abort(); };
      }
    };
  }

  // ---------------------------------------------------------------- a client
  /** space: 'office' (the real company) or 'practice'. */
  function createClient(space) {
    var source = httpSource(space);
    var S = { status: 'boot', live: false, error: null, seq: null, readAt: 0, settings: {}, members: new Map(), branches: new Map(), needs: [], needsTotal: 0, jobs: [], counts: {}, practice: { exists: false }, started: false, canManage: null, passcode: null };
    var listeners = new Set(), holders = 0, close = null, timers = {}, tries = 0, dead = false, loading = null, watching = false, ticking = false, askedAt = 0, overviewAt = 0;

    function emit(change) { Array.from(listeners).forEach(function (fn) { fn(change); }); }
    function later(name, ms, fn) { clearTimeout(timers[name]); timers[name] = setTimeout(function () { timers[name] = 0; if (!dead) fn(); }, ms); }
    function stop(name) { clearTimeout(timers[name]); timers[name] = 0; }
    function set(status, error) {
      if (S.status === status && !error && !S.error) return;
      S.status = status; S.error = error || null;
      emit({ type: 'status' });
    }
    function setLive(on) { if (S.live !== on) { S.live = on; emit({ type: 'live' }); } }

    // ---- reading the company
    // /state is everything a page needs when it opens; /overview is the part that changes as people work.
    function readOverview(d) {
      (d.branches || []).map(N.branch).forEach(function (b) { S.branches.set(b.id, b); });
      S.needs = (d.needs || []).map(N.need); S.needsTotal = Math.max(S.needs.length, Number(d.needs_total) || 0);     // (the list holds 200 at most)
      S.jobs = (d.jobs || []).map(N.job);
      S.counts = d.counts || {};
      if (d.company) S.settings = Object.assign({}, S.settings, { company: Object.assign({}, S.settings.company, { paused: !!d.company.paused }) });
    }
    function readState(d) {
      if (d.available === false) throw OrgError(503, 'unavailable', d.reason, d);
      // (true, false, or null when the office does not say: then nothing is claimed about it)
      S.passcode = typeof d.passcode === 'boolean' ? d.passcode : null;
      if (d.sign_in) throw OrgError(403, SIGN_IN, '', d);
      S.settings = d.settings || {};
      S.canManage = d.can_manage !== false;
      S.practice = d.practice || { exists: false };
      if (d.seq != null) S.seq = d.seq;
      S.branches = new Map(); S.members = new Map();
      (d.members || []).map(N.member).forEach(function (m) { S.members.set(m.key, m); });
      readOverview(d);
      S.readAt = Date.now();
      invited();
    }
    function invited() { S.started = Array.from(S.members.values()).some(function (m) { return m.invited; }); }
    function load() {
      if (loading) return loading;
      stop('load');
      if (S.status === 'boot') set('loading');
      loading = source.get('state').then(function (d) {
        readState(d);
        tries = 0;
        S.status = 'ready'; S.error = null;
        emit({ type: 'reload' });
        if (holders) open();
      }).catch(function (e) {
        shut();
        if (e.code === 'offline') { set('offline'); retry(); }
        else if (e.code === SIGN_IN) { forget(); set('signin'); }
        else if (e.status === 404) { set('missing'); later('load', MISSING_MS, load); }
        else { set('unavailable', e); retry(); }
      }).then(function () { loading = null; });
      return loading;
    }
    function forget() {
      S.seq = null; S.readAt = 0; S.settings = {}; S.members = new Map(); S.branches = new Map(); S.needs = []; S.needsTotal = 0; S.jobs = []; S.counts = {}; S.practice = { exists: false }; S.started = false; S.canManage = false;
    }
    /** The office refused: the session may be over, or a passcode was set meanwhile. /state knows. */
    function refused(e) {
      if (e.status !== 403 || S.status !== 'ready' || Date.now() - askedAt < REFUSED_MS) return;   // (a refusal for another reason is not asked about again and again)
      askedAt = Date.now();
      load();
    }
    function retry() { later('load', RETRY_MS[Math.min(tries, RETRY_MS.length - 1)] + Math.random() * 400, load); tries += 1; }

    // ---- the stream
    function open() {
      if (close || dead || !holders || S.status !== 'ready' || document.hidden) return;
      close = source.stream(S.seq, {
        open: function () { tries = 0; setLive(true); },
        frame: function (frame, id) {
          if (frame.type === 'resync') { S.seq = null; shut(); load(); return; }
          var seq = id != null && id !== '' ? Number(id) : frame.seq;
          if (seq != null && isFinite(seq)) S.seq = seq;
          receive(frame.event && typeof frame.event === 'object' ? frame.event : frame);
        },
        end: function (why, wait) {
          close = null;
          // ('later': another tab of this browser holds the live stream; this one asks for its news every few seconds)
          if (why !== 'later') setLive(false);
          if (dead || !holders) return;
          if (why === 'missing') { load(); return; }
          if (S.status !== 'ready') return;
          var ms = why === 'busy' || why === 'later' ? wait * 1000 : RETRY_MS[Math.min(tries, RETRY_MS.length - 1)];
          tries += 1;
          if (why === 'busy') overview.soon();
          later('stream', ms + Math.random() * 400, function () { if (why === 'lost' || why === 'refused') load(); else open(); });
        }
      });
    }
    function shut() { stop('stream'); if (close) { close(); close = null; } setLive(false); }

    /** One event of the stream. What it carries is shown at once; what needs a person is read again. */
    function receive(raw) {
      var type = String(raw.type || ''), change = { type: type, event: N.event(raw), raw: raw, jobId: '', threadId: '' };
      if (type === 'org.settings' && raw.settings) S.settings = raw.settings;
      if (type === 'org.member' && raw.member) { var m = N.member(raw.member); S.members.set(m.key, m); invited(); }
      if (type === 'org.branch' && raw.branch) { var b = N.branch(raw.branch), known = S.branches.get(b.id); if (known) COUNTED.forEach(function (k) { b[k] = known[k]; }); S.branches.set(b.id, b); lead(b); }
      if (raw.health) Object.keys(raw.health).forEach(function (id) { var now = S.branches.get(id); if (now) { var h = N.branch({ health: raw.health[id] }); COUNTED.forEach(function (k) { now[k] = h[k]; }); } });
      var full = type === 'org.job' ? raw.job : raw.handoff;
      if (full && typeof full === 'object' && full.state) { change.full = full; change.job = N.job(full); }
      if (type === 'org.message' && raw.message && typeof raw.message === 'object') change.message = N.message(raw.message);
      change.jobId = change.job ? change.job.id : change.event.job;
      change.threadId = change.event.thread;
      emit(change);
      if (type === 'org.member' || type === 'org.branch' || raw.health) emit({ type: 'directory' });
      if (/^org\.(job|approval|delivery|handoff|member|message|settings)$/.test(type)) overview.soon(holders ? Math.max(300, OVERVIEW_GAP_MS - (Date.now() - overviewAt)) : 1500);
    }
    function lead(b) { S.members.forEach(function (m) { if (m.branch === b.id) m.lead = m.key === b.lead; }); }
    // (a read that failed on the network means the same for every screen: the connection is gone)
    function lost(e) { refused(e); if (e.status === 403) return; if (e.code === 'offline' && S.status === 'ready') { shut(); set('offline'); retry(); } else if (e.code !== 'offline') set(S.status, e); }

    /** One read at a time, once more when it was asked for meanwhile: { run(), soon(ms), stop() }. */
    function loader(read, done, failed) {
      var running = null, again = false, over = false, timer = 0;
      function run() {
        if (over) return Promise.resolve();
        if (running) { again = true; return running; }
        clearTimeout(timer); timer = 0; again = false;
        running = Promise.resolve().then(read).then(function (d) { if (!over) done(d); }, function (e) { if (over) return; if (e.code === 'offline') lost(e); refused(e); if (failed) failed(e); })
          .then(function () { running = null; if (again) soon(); });
        return running;
      }
      function soon(ms) { if (over || timer) return; timer = setTimeout(function () { timer = 0; run(); }, ms == null ? 120 : ms); }
      return { run: run, soon: soon, stop: function () { over = true; clearTimeout(timer); } };
    }
    var overview = loader(function () { return source.get('overview'); }, function (d) { overviewAt = Date.now(); var before = S.needsTotal; readOverview(d); emit({ type: 'overview', more: S.needsTotal > before }); }, lost);

    // ---- writing
    /** POST path. opts.rid: the request id of the draft being sent (false: this call takes none). A lost answer is asked
     *  for once more under the same id; after that the error is 'unsure' and the same id is used on the next press. */
    function post(path, body, opts) {
      opts = opts || {};
      var full = Object.assign({}, body);
      if (opts.rid !== false) full.requestId = opts.rid || Org.dom.requestId();
      function once() { return source.post(path, full); }
      return once().catch(function (e) {
        if (e.code !== 'offline' || opts.rid === false) throw e;
        return new Promise(function (ok) { setTimeout(ok, 900); }).then(once);
      }).catch(function (e) {
        if (e.code === 'offline') { lost(e); throw OrgError(0, 'unsure', ''); }
        refused(e);
        throw e;
      });
    }

    // ---- who holds the stream
    function hold() {
      var mine = true;
      holders += 1;
      everyMinute();
      // (the office's branches and people can change without an event: an old reading is taken again)
      if (S.status === 'ready' && Date.now() - S.readAt < FRESH_MS) open(); else load();
      return function () { if (!mine) return; mine = false; holders -= 1; if (!holders) shut(); };
    }
    /** The badge while no screen is open. */
    function watch() {
      if (watching) return;
      watching = true;
      if (S.status === 'boot') load();
      // (with a screen open the stream tells about work itself; a branch's health also changes because time passes)
      if (root.VOLife && root.VOLife.feature) root.VOLife.feature('org-badge', { onEvent: function (ev) { var type = String(ev && ev.type); if (S.status === 'ready' && (type === 'branch.health' || (!holders && type.indexOf('work.') === 0))) overview.soon(1500); } });
      everyMinute();
    }
    function everyMinute() {
      if (ticking) return;
      ticking = true;
      (function tick() { later('watch', WATCH_MS, function () { if (!document.hidden && S.status === 'ready' && S.started) overview.run(); tick(); }); })();
    }
    function onVisible() {
      if (document.hidden) { later('hidden', HIDDEN_CLOSE_MS, shut); return; }
      stop('hidden');
      if (S.status === 'signin') load();           // (signed in on another tab)
      else if (holders && S.status === 'ready') { stop('stream'); open(); }
    }
    function onOnline() { if (S.status === 'offline' || S.status === 'unavailable') { tries = 0; load(); } }
    /** A branch was changed in the office: read again, once the server has looked at it (it does once a second). */
    function onBranches() { later('branches', 1300, function () { if (S.status === 'ready') load(); }); }
    if (space === 'office') root.addEventListener('vo:branches-changed', onBranches);
    document.addEventListener('visibilitychange', onVisible);
    root.addEventListener('vo:online', onOnline);
    root.addEventListener('online', onOnline);

    return {
      kind: space, state: S, load: load, refresh: function () { return load(); }, get: source.get, post: post, upload: source.upload, fileUrl: source.fileUrl, loader: loader, hold: hold, watch: watch,
      on: function (fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
      member: function (key) { return S.members.get(key) || null; },
      branch: function (id) { return S.branches.get(id) || null; },
      members: function () { return Array.from(S.members.values()); },
      branches: function () { return Array.from(S.branches.values()); },
      stop: function () { dead = true; shut(); overview.stop(); Object.keys(timers).forEach(stop); listeners.clear(); document.removeEventListener('visibilitychange', onVisible); root.removeEventListener('vo:branches-changed', onBranches); root.removeEventListener('vo:online', onOnline); root.removeEventListener('online', onOnline); }
    };
  }
  Org.createClient = createClient;
})(window);
