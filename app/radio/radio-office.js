/* The office hears Host-Caster (v0.16): the hosts in the office, the dancing, the studio's live parts.

   Reads Host-Caster's status and groove (VOApps.radio, vo-apps.js) in THIS browser only: each person runs their own
   Host-Caster, account, station and music, so what happens here is never sent anywhere (the hosts' looks set in
   Agent Studio are the one thing saved, in the office: /api/apps/hostcaster/hosts).

   - Hosts: the station's line-up (1-4) appears when Host-Caster reports hosts, its account is 'ok' and the office has a
     Radio Studio. Characters of their own (window._radioHosts, never in `agents`, agentMap, the roster, chat,
     meetings, XP, licences, presence or Office life): they walk, take seats, do the office's idle life and dance.
     While the station is on air they sit at the studio desk in line-up order (lead first) with DJ headphones; the
     speaking host leans to the mic, glows and has a bubble with the line. Off air they are idle like any agent. A new
     line-up walks the leavers out and the newcomers in.
   - Dancing: while music plays, free people (idle agents and hosts) may dance in place, at their desk (in the chair) or
     at a dance spot; sometimes a dance circle forms near the studio. The music decides the style and size (radio-core
     level), each dancer's personality how much and how silly, the move is keyed to the beat (radio-moves). Working
     agents only nod; nobody in a meeting moves; Calm mode and reduced motion keep it to the subtle moves.
   - The studio: speakers pump to the kick, lights by mood, VU meters, the ON AIR light while a host talks, platters at
     the tempo, the now-playing ticker; quiet when nothing plays.

   window.VORadioOffice */
(function () {
  'use strict';
  var Core = window.VORadioCore, Moves = window.VORadioMoves;
  if (!Core || !Moves) return;

  var HOST_PREFIX = 'radio-';
  var LOOKS_URL = '/api/apps/hostcaster/hosts';
  var DESK_GRACE_MS = 4000;   // paused (the station on air, nothing heard) this long: the hosts leave the desk
  var R = {
    status: null, plan: null, clock: new Core.GrooveClock(), hosts: {}, looks: {}, looksLoaded: false, looksLoading: false,
    studio: null, circle: null, g: null, lv: null, still: false, frame: 0, lastPlanAt: 0, unsub: null, lastPlaying: false,
    nextCircleAt: 0, lastDropSeen: -Infinity, events: []
  };
  window._radioHosts = window._radioHosts || [];

  function now() { return R.nowFn ? R.nowFn() : Date.now(); }
  function hosts() { return window._radioHosts; }
  function life() { return window.VOLife; }
  function still() {
    var rm = typeof _lifeReducedMotion === 'function' && _lifeReducedMotion();
    var calm = !!(window.VOLife && typeof window.VOLife.calm === 'function' && window.VOLife.calm());
    return rm || calm;
  }
  function log(kind, data) { R.events.push({ t: now(), kind: kind, data: data || null }); if (R.events.length > 200) R.events.shift(); }
  // How much the office dances: Office life > Dancing to the radio (radio.dancing: off | sometimes | party; Core.DANCE_MODES).
  // Read twice a second and at once when the settings change (vo:life-settings): a change is honoured immediately.
  function danceMode() {
    if (R.mode && R.frame - R.modeFrame < 30) return R.mode;
    R.modeFrame = R.frame;
    var id = 'sometimes';
    try {
      var s = window.VOLife && typeof window.VOLife.settings === 'function' ? window.VOLife.settings() : null;
      if (s && s.radio && typeof s.radio.dancing === 'string') id = s.radio.dancing;
    } catch (e) { /* the default */ }
    var m = Core.danceMode(id), was = R.mode;
    R.mode = m;
    if (was && was.id !== m.id) modeChanged(was, m);
    return m;
  }
  if (typeof window.addEventListener === 'function') window.addEventListener('vo:life-settings', function () { R.modeFrame = -1e9; });

  // ---------------------------------------------------------------- the studio in the layout
  function studioItem() { return window.VORadioStudio ? window.VORadioStudio.studioItem() : null; }
  var wantSent = null;
  function syncWant() {
    var has = !!studioItem();
    if (has === wantSent) return;
    wantSent = has;
    if (window.VOApps && window.VOApps.radio) window.VOApps.radio.want('studio', has);
  }

  // ---------------------------------------------------------------- Host-Caster's messages
  function subscribe() {
    if (R.unsub || !window.VOApps || !window.VOApps.radio) return false;
    R.unsub = window.VOApps.radio.subscribe(function (kind, data) {
      if (kind === 'status') onStatus(data);
      else if (kind === 'groove') onGroove(data);
    });
    var s = window.VOApps.radio.status();
    if (s) onStatus(s);
    return true;
  }
  function onStatus(s) {
    R.status = s;
    var t = now();
    if (s) R.clock.setPlaying(!!s.playing, t, s.genre || null);
    else R.clock.setPlaying(false, t);
    reconcile();
  }
  function onGroove(d) {
    var g = Core.normGroove(d);
    R.clock.update(g, now());
  }

  // ---------------------------------------------------------------- the hosts
  function hostSeed(id) { return 'radio:' + id; }
  /** A host's look: the one saved in Agent Studio, else made from its colour (stable per host id). */
  function hostLook(h) {
    var saved = R.looks[h.id];
    var hh = Core.hash(hostSeed(h.id));
    var gender = saved && (saved.gender === 'F' || saved.gender === 'M') ? saved.gender : (hh & 1 ? 'F' : 'M');
    if (saved && saved.appearance && typeof saved.appearance === 'object') return { gender: gender, appearance: Object.assign({}, saved.appearance) };
    var app = Object.assign({}, typeof getDefaultAppearance === 'function' ? getDefaultAppearance(hostSeed(h.id), gender) : {});
    var tops = ['hoodie', 'tee', 'sweater', 'vest', 'tee', 'hoodie'];
    app.shirtStyle = tops[(hh >> 4) % tops.length];
    app.deskItem = null; app.heldItem = null; app.costume = null; app.headwear = null;
    app.pantsColor = ['#263238', '#37474f', '#1a1a2e', '#3e2723', '#455a64'][(hh >> 7) % 5];
    app.shoeColor = ['#212121', '#ececec', '#5d4037', '#37474f'][(hh >> 10) % 4];
    return { gender: gender, appearance: app };
  }
  function hostDance(h) { var saved = R.looks[h.id]; return (saved && saved.dance) || (saved && saved.appearance && saved.appearance.dance) || null; }
  function loadLooks(force) {
    if ((R.looksLoaded && !force) || R.looksLoading) return;
    R.looksLoading = true;
    fetch(LOOKS_URL, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      return r.ok ? r.json() : { hosts: {} };
    }).then(function (data) {
      R.looks = (data && data.hosts && typeof data.hosts === 'object') ? data.hosts : {};
      R.looksLoaded = true; R.looksLoading = false;
      Object.keys(R.hosts).forEach(function (id) { applyLook(R.hosts[id]); });
    }).catch(function () { R.looksLoaded = true; R.looksLoading = false; });
  }
  function shirtOf(h, look) { var c = look && look.appearance && look.appearance.shirtColor; return /^#[0-9a-f]{6}$/i.test(c || '') ? c : h.color; }
  function applyLook(ch) {
    if (!ch || !ch._radioHost) return;
    var L = hostLook(ch._radioHost);
    ch.gender = L.gender; ch.appearance = L.appearance; ch.color = shirtOf(ch._radioHost, L);
    ch._tagPill = null; ch._stkParts = null;
    if (typeof _markSceneDirty === 'function') _markSceneDirty();
  }
  function frontSpot() { return typeof _lifeFrontSpot === 'function' ? _lifeFrontSpot() : { x: W / 2, y: H - 40 }; }
  /** Where an idle host hangs out between its idle trips: free floor in front of the studio, spaced apart. */
  function homeSpot(i, item) {
    item = item || studioItem();
    if (!item) return frontSpot();
    var rot = item.rotation || 0, xs = [60, 140, 30, 170];
    var q = _rotXY(xs[i % 4], 104 + (i >= 2 ? 22 : 0), rot);
    var p = { x: item.x + q[0], y: item.y + q[1] };
    var f = typeof _worldNearestFree === 'function' ? _worldNearestFree(p.x, p.y, 160) : null;
    return f || p;
  }
  function seatStop(item, pos) {
    var S = window.VORadioStudio;
    if (!S || !item) return null;
    var seats = S.seats(item), idx = S.STUDIO.seatOrder[pos] != null ? S.STUDIO.seatOrder[pos] : pos;
    var s = seats[idx];
    return s ? { x: s.x, y: s.y, idx: idx } : null;
  }
  function makeHost(h, pos) {
    var item = studioItem(), L = hostLook(h), home = homeSpot(pos, item);
    var id = HOST_PREFIX + h.id;
    var ch = new Agent({ id: id, statusKey: id, name: h.name, role: 'Radio host', emoji: '', color: shirtOf(h, L), gender: L.gender,
      appearance: L.appearance, _autoDesk: { x: home.x, y: home.y } });
    ch._radioHost = { id: h.id, name: h.name, color: h.color, energy: h.energy, humor: h.humor, lead: h.lead, pos: pos };
    ch.isSitting = false;
    ch.state = 'idle';
    ch._lifeDecorate = drawDjPhones;
    ch._lifeDecorLayers = {};
    var f = frontSpot();
    if (still()) { ch.x = ch.targetX = ch._prevTargetX = home.x; ch.y = ch.targetY = ch._prevTargetY = home.y; ch._lifeAlpha = 0; ch._radioFade = 1; }
    else { ch.x = f.x; ch.y = f.y; ch.targetX = home.x; ch.targetY = home.y; ch._prevTargetX = undefined; ch._radioFade = 0; ch._lifeAlpha = 1; }
    if (typeof _worldInside === 'function' && _worldInside(ch) && typeof _worldPlace === 'function') _worldPlace(ch);
    hosts().push(ch);
    R.hosts[h.id] = ch;
    log('join', h.id);
    return ch;
  }
  function removeHost(ch, walk) {
    if (!ch) return;
    var id = ch._radioHost.id;
    delete R.hosts[id];
    leaveCircle(ch);
    ch._radioLeaving = true; ch._radioSpeak = null; ch._dance = null; ch._danceSeat = false;
    ch._lifeDecorLayers = {};
    if (walk && !still()) {
      var f = frontSpot();
      if (typeof _worldStandUp === 'function') _worldStandUp(ch);
      ch.idleAction = null; ch.meetingId = null; ch.state = 'leaving';
      ch.targetX = f.x; ch.targetY = f.y; ch._prevTargetX = NaN;
      ch._radioLeaveAt = now();
    } else { ch._radioLeaveAt = now(); ch._radioFadeOut = true; }
    log('leave', id);
  }
  function dropHost(ch) {
    var list = hosts(), i = list.indexOf(ch);
    if (i >= 0) list.splice(i, 1);
    if (typeof _markSceneDirty === 'function') _markSceneDirty();
  }

  /** Brings the characters in line with the presence plan (on every status, and once a second). */
  function reconcile() {
    var item = studioItem();
    var plan = Core.presence(R.status || Core.normStatus(null), !!item);
    var prev = R.plan;
    R.plan = plan; R.lastPlanAt = now();
    if (plan.show && !R.looksLoaded) loadLooks(false);
    // at the desk while the show is live; a short gap (between songs, the player loading the next) keeps them seated:
    // they get up only once the station has been quiet for DESK_GRACE_MS (paused), at once when it goes off air
    var desk = plan.onAir;
    if (desk || !plan.show || !plan.stationOnAir) R.deskOffSince = 0;
    else if (R.deskOn) {
      if (!R.deskOffSince) R.deskOffSince = now();
      if (now() - R.deskOffSince < DESK_GRACE_MS) desk = true;
    }
    R.deskOn = desk;
    var want = {};
    plan.hosts.forEach(function (h, pos) { want[h.id] = { h: h, pos: pos }; });
    // leavers walk out (a new station's line-up, the account gone, Host-Caster stopped)
    Object.keys(R.hosts).forEach(function (id) { if (!want[id]) removeHost(R.hosts[id], true); });
    plan.hosts.forEach(function (h, pos) {
      var ch = R.hosts[h.id] || makeHost(h, pos);
      var info = ch._radioHost;
      if (info.name !== h.name || info.color !== h.color) { ch.name = h.name; info.name = h.name; info.color = h.color; ch.color = shirtOf(h, hostLook(h)); ch._tagPill = null; }
      info.energy = h.energy; info.humor = h.humor; info.lead = h.lead; info.pos = pos;
      setDuty(ch, item, desk, pos);
      var sp = h.speaking ? { text: h.text, since: (ch._radioSpeak && ch._radioSpeak.text === h.text) ? ch._radioSpeak.since : now() } : null;
      ch._radioSpeak = sp;
    });
    if (prev && (prev.onAir !== plan.onAir || prev.speakingId !== plan.speakingId)) log('plan', { onAir: plan.onAir, speaking: plan.speakingId });
    if (R.deskLogged !== desk) { R.deskLogged = desk; log('desk', desk); }
    if (typeof _markSceneDirty === 'function') _markSceneDirty();
  }
  /** On air: to its seat at the studio desk (state working). Off air: idle, its home near the studio. */
  function setDuty(ch, item, onAir, pos) {
    if (ch._radioLeaving) return;
    var seat = onAir && item ? seatStop(item, pos) : null;
    if (seat) {
      ch._lifeDecorLayers = { djphones: 1 };
      var already = ch.state === 'working' && ch.desk && ch.desk.x === seat.x && ch.desk.y === seat.y;
      if (!already) {
        leaveCircle(ch);
        ch._dance = null; ch._danceSeat = false;
        ch.desk = { x: seat.x, y: seat.y };
        if (still() && ch._radioFade !== 0) { ch.x = ch.targetX = ch._prevTargetX = seat.x; ch.y = ch.targetY = ch._prevTargetY = seat.y; ch.isSitting = true; ch.state = 'working'; ch.idleAction = null; }
        else ch.moveTo('working');
        ch.task = 'On air';
      }
      ch._radioSeat = seat.idx;
    } else {
      ch._lifeDecorLayers = {};
      ch._radioSeat = -1;
      var home = homeSpot(pos, item);
      var wasWorking = ch.state === 'working';
      ch.desk = { x: Math.round(home.x), y: Math.round(home.y) };
      ch.task = '';
      if (wasWorking) {
        if (typeof _worldStandUp === 'function') _worldStandUp(ch);
        ch.moveTo('idle');
      } else if (ch.state !== 'idle') ch.state = 'idle';
    }
  }

  // ---------------------------------------------------------------- the DJ headphones (on air)
  // Over the hair like the Office life headphones (the highest thing on the head in that view), bigger cups with a red
  // ring, the band moving with the head (agent._drawHeadDy / _drawHeadDx).
  function phonesTop(ch, view) {
    var app = typeof ch.getAppearance === 'function' ? ch.getAppearance() : (ch.appearance || {});
    if (!app || app.costume) return null;
    var side = view === 'left' || view === 'right';
    var top = typeof _hairTopY === 'function' ? _hairTopY(app.hairStyle, side ? 'side' : view === 'up' ? 'back' : 'front') : -46;
    var hw = app.headwear, row = null;
    (window.HEADWEAR_STYLES || []).forEach(function (h) { if (h.id === hw) row = h; });
    if (row) {
      if (row.phones === false) return null;
      var cut = window.HAIR_HAT_CUT ? window.HAIR_HAT_CUT[hw] : undefined;
      if (cut !== undefined && top < cut) top = cut;
      var crown = typeof _headCrownY === 'function' ? _headCrownY(app, view) : null;
      var ht = typeof _headwearTopY === 'function' ? _headwearTopY(hw, view, crown) : null;
      if (ht != null && ht < top) top = ht;
    }
    return top;
  }
  function drawDjPhones(g, ch) {
    if (!ch._lifeDecorLayers || !ch._lifeDecorLayers.djphones) return;
    var view = ch._drawView || 'down', top = phonesTop(ch, view);
    if (top == null) return;
    var dx = ch._drawHeadDx || 0, dy = ch._drawHeadDy || 0;
    var y0 = Math.min(top - 2, -38) + dy, cupY = -36 + dy;
    var cup = '#e53935', cupHi = '#ff8a80', band = '#1c1d22';
    g.save(); g.translate(dx, 0);
    try {
      if (view === 'left' || view === 'right') {
        var dir = view === 'left' ? -1 : 1, f = function (x, y, w, h) { g.fillRect(dir > 0 ? x : -x - w, y, w, h); };
        g.fillStyle = band; f(-5, y0, 5, 2); if (cupY - y0 - 2 > 0) f(-4, y0 + 2, 3, cupY - y0 - 2);
        g.fillStyle = '#1c1d22'; f(-7, cupY - 1, 9, 11);
        g.fillStyle = cup; f(-6, cupY, 7, 9);
        g.fillStyle = cupHi; f(-5, cupY + 1, 1, 7);
        return;
      }
      var post = cupY + 1 - (y0 + 4);
      g.fillStyle = band;
      g.fillRect(-9, y0, 18, 2); g.fillRect(-12, y0 + 2, 3, 2); g.fillRect(9, y0 + 2, 3, 2);
      if (post > 0) { g.fillRect(-14, y0 + 4, 2, post); g.fillRect(12, y0 + 4, 2, post); }
      g.fillStyle = '#1c1d22'; g.fillRect(-17, cupY - 1, 7, 11); g.fillRect(10, cupY - 1, 7, 11);
      g.fillStyle = cup; g.fillRect(-16, cupY, 5, 9); g.fillRect(11, cupY, 5, 9);
      g.fillStyle = cupHi; g.fillRect(-15, cupY + 1, 1, 7); g.fillRect(15, cupY + 1, 1, 7);
    } finally { g.restore(); }
  }

  // ---------------------------------------------------------------- who dances (and how)
  var MOVE_IDS = Moves.pickable().map(function (m) { return m.id; });
  function danceOf(p) {
    if (p._radioHost) return Core.personality(p._radioHost.id, hostDance(p._radioHost), p._radioHost, MOVE_IDS);
    var app = typeof p.getAppearance === 'function' ? p.getAppearance() : null;
    return Core.personality(p.id, app && app.dance, null, MOVE_IDS);
  }
  function moving(p) { return Math.abs(p.targetX - p.x) > p.speed || Math.abs(p.targetY - p.y) > p.speed; }
  var FREE_ACTIONS = { wander: 1, stretch: 1, dance: 1, couch: 1, lounge: 1, pong_spectator: 1 };
  /** 'free' (may dance), 'work' (nods only), or '' (keeps still: a meeting, offline, held by Office life, walking...). */
  function kindOf(p) {
    if (!p || p._lifeExtra || p._radioLeaving) return '';
    if (p.state === 'offline' || p.meetingId || p.state === 'meeting' || p.state === 'visiting') return '';
    if (p._lifeHold || p._lifeFood || p._lifePose || p._lifeCarry || p.notify || p.waitingApprovalCount > 0) return '';
    if (p._sigMove || p._react) return '';
    if (p.state === 'working' || p.state === 'finishing') return moving(p) ? '' : 'work';
    if (p.state !== 'idle') return '';
    if (moving(p)) return '';
    if (p.idleAction && !FREE_ACTIONS[p.idleAction]) return '';
    if (p.carryItem && p.isSitting) return '';
    return 'free';
  }
  function people() {
    var list = (typeof agents !== 'undefined' ? agents : []).slice();
    hosts().forEach(function (h) { if (!h._radioLeaving) list.push(h); });
    return list;
  }

  /** The dance of a person this frame for the drawing (Agent.draw, the 3D figure): { id, t (beats in the move),
   *  rig (solved), seated, view (the dancer's base view, standing), still } or null. */
  function danceNow(p, isMoving) {
    if (p._dancePreview) {   // Agent Studio's stage: a move on its own beat (no music needed)
      var pv = p._dancePreview, pm = Moves.spec(pv.move);
      if (!pm) return null;
      var ps = pm.seated === 'only' || (!!p.isSitting && pm.seated !== 'no');
      return { id: pv.move, t: pv.t, rig: Moves.pose(pv.move, pv.t, { amp: pv.amp || 0.8, sx: p.gender === 'F' ? 10 : 12, seated: ps, still: !!pv.still, mirror: false }), seated: ps, view: null, still: !!pv.still };
    }
    var d = p._dance;
    if (!d || isMoving || !R.g || !R.g.playing) return null;
    var t = R.clock.beatAt(now()) - d.start;
    if (t < 0) return null;
    var m = Moves.spec(d.move);
    if (!m) return null;
    var fem = p.gender === 'F';
    var amp = d.amp;
    var rig = Moves.pose(d.move, t, { amp: amp, sx: fem ? 10 : 12, seated: d.seated, still: d.still, mirror: d.mirror });
    return { id: d.move, t: t, rig: rig, seated: d.seated, view: d.view || null, still: d.still, face: d.face || null, work: d.work };
  }
  /** The classic frame of a dance for a view (radio-moves frame2d), cached per person and frame. */
  function dance2d(p, dn, view) {
    var key = R.frame + '|' + view + '|' + dn.id + '|' + dn.t.toFixed(3);
    if (p._dance2dKey === key) return p._dance2d;
    p._dance2dKey = key;
    p._dance2d = Moves.frame2d(dn.rig, view, p.gender === 'F');
    return p._dance2d;
  }

  // The choice for one person in one phrase (every frame agrees: a hash of the person and the phrase index).
  function decide(p, kind, lv, beat) {
    var pers = danceOf(p);
    var seated = !!p.isSitting || !!p._lastSeat;
    if (kind === 'work') {
      if (lv.still) return null;
      return { move: 'worknod', start: 0, amp: 0.5, seated: true, still: false, mirror: false, work: true };
    }
    var circle = p._radioCircle && R.circle, mode = danceMode();
    var pb = circle ? 16 : Core.phraseBeats(pers, p.id);
    var phrase = Math.floor(beat / pb);
    var dancing = mode.party || circle || inSession(p);   // Now and then: a real dance only in a dance session or the circle
    // the drop: everyone dancing jumps on it together (4 beats), then the phrase goes on; Now and then a share of the
    // others jumps along too, for those 4 beats only (the moment the share may go over the cap)
    if (lv.drop > 0 && !lv.still && R.g && R.g.dropAt > -Infinity) {
      var dropBeat = Math.round(R.clock.beatAt(R.g.dropAt));
      if (beat >= dropBeat && beat < dropBeat + 4 && (dancing || Core.hash('drop|' + p.id + '|' + dropBeat) % 100 < mode.dropShare * 100))
        return { move: 'dropjump', start: dropBeat, amp: Math.min(1, 0.6 + lv.intensity * 0.4), seated: seated, still: false, mirror: false, drop: true };
    }
    if (!dancing) {
      // the background: now and then a nod or a foot tap along while doing something else (the subtle moves only)
      var bgRoll = (Core.hash('bg|' + p.id + '|' + phrase) % 1000) / 1000;
      if (bgRoll >= mode.background || lv.still && bgRoll >= mode.background * 0.6) return null;
      var bgMove = seated ? (bgRoll < mode.background / 2 ? 'chairgroove' : 'headnod') : (bgRoll < mode.background / 2 ? 'foottap' : 'headnod');
      return { move: bgMove, start: phrase * pb, amp: 0.35, seated: seated, still: lv.still, mirror: false, view: p._danceView, bg: true };
    }
    if (circle && R.circle.center === p) {
      // the dancer in the middle shows off: the biggest, silliest move that fits
      var showy = Core.pickMove(Moves.pickable().filter(function (m) { return m.tier >= 3; }), { energy: 5, silly: Math.max(3, pers.silly), fav: pers.fav, autoFav: pers.autoFav }, Object.assign({}, lv, { tier: 4 }), p.id, phrase, { seated: false });
      if (showy) return { move: showy.id, start: phrase * pb, amp: 1, seated: false, still: false, mirror: (Core.hash(p.id + phrase) & 1) === 1, view: p._danceView };
    }
    var chance = circle ? 1 : mode.party ? Core.danciness(pers, lv) : 0.95;
    if (p.idleAction === 'dance') chance = Math.max(chance, 0.9);
    var roll = (Core.hash('dance|' + p.id + '|' + phrase) % 1000) / 1000;
    if (roll >= chance) {
      // sitting this phrase out: a nod along now and then (the subtle ones)
      if (roll < chance + 0.25 && !lv.still) return { move: seated ? 'chairgroove' : 'headnod', start: phrase * pb, amp: 0.4, seated: seated, still: false, mirror: false, view: p._danceView };
      return null;
    }
    var prevMove = p._dance && p._dance.move;
    var m = Core.pickMove(Moves.MOVES, pers, lv, p.id, phrase, { seated: seated, avoid: prevMove });
    if (!m) return null;
    var amp = Math.max(0.15, Math.min(1, lv.intensity * (0.55 + pers.energy * 0.11)));
    return { move: m.id, start: phrase * pb, amp: amp, seated: seated, still: lv.still, mirror: (Core.hash('m|' + p.id + '|' + phrase) & 1) === 1, view: p._danceView };
  }
  function stepDancers() {
    var lv = R.lv, beat = R.g ? Math.floor(R.g.beat) : 0, mode = danceMode();
    people().forEach(function (p) {
      var kind = lv && lv.playing && mode.on ? kindOf(p) : '';
      if (p._radioHost && p.state === 'working') kind = lv && lv.playing && mode.on && !p._radioSpeak ? 'work' : '';
      if (!kind) { if (p._dance) { p._dance = null; p._danceSeat = false; } return; }
      var d = p._dance;
      // a new choice at the start of each phrase (or when the person's situation changed)
      var key = kind + '|' + (p.isSitting ? 1 : 0) + '|' + (p._radioCircle ? 'c' : '') + '|' + (lv.still ? 's' : '') + '|' + Math.floor(beat / 8) + '|' + (lv.drop > 0 ? 'd' : '') + '|' + lv.style + '|' + lv.tier +
        '|' + mode.id + '|' + (inSession(p) ? 'S' : '');
      if (p._danceKey !== key) {
        p._danceKey = key;
        var nd = decide(p, kind, lv, R.g.beat);
        // keep a move going within its phrase (no restarts mid-move)
        if (nd && d && d.move === nd.move && d.start === nd.start) nd = d;
        p._dance = nd;
        p._danceSeat = !!(nd && nd.seated && !nd.work && kind === 'free' && p.isSitting);
      }
    });
  }

  // ---------------------------------------------------------------- dancing trips and the dance circle
  /** Agent.startIdleAction asks first: while music plays an idle person may go and dance (true = a trip started). */
  function idleAction(p) {
    var mode = danceMode();
    if (!mode.on || !R.lv || !R.lv.playing || R.lv.still || p._lifeExtra) return false;
    if (kindOfTrip(p) !== 'free') return false;
    var pers = danceOf(p), t = now(), len;
    if (mode.party) {
      if (Math.random() >= Core.danciness(pers, R.lv) * 0.45) return false;
      len = 30 + Math.random() * 40;                                // 30-70 s at the spot
    } else {
      // Now and then: one idle activity among the others, not again for some minutes, and only while fewer than about
      // 1 in 5 of the free people are dancing (no new one while a circle is on)
      if (p._danceCoolUntil && t < p._danceCoolUntil) return false;
      if (R.circle || dancingNow() >= Core.danceCap(mode.id, freeNow())) return false;
      if (Math.random() >= Core.sessionChance(pers, R.lv)) return false;
      len = mode.sessionS[0] + Math.random() * (mode.sessionS[1] - mode.sessionS[0]);   // a song or less
    }
    var spot = danceSpot(p);
    if (!spot) return false;
    p.targetX = spot.x; p.targetY = spot.y;
    p.idleAction = 'dance';
    p.idleReturnTimer = Math.round(len * 60);
    p.isSitting = false;
    p._danceView = null;
    p._radioSession = { at: t, len: len };
    if (typeof p.addIntent === 'function') p.addIntent('Dancing to the music');
    log('trip', p.id);
    return true;
  }
  function inSession(p) { return !!(p._radioSession && p.idleAction === 'dance'); }
  /** Free people dancing a real dance now (a session or the circle; not the background nods). */
  function dancingNow() { var n = 0; people().forEach(function (p) { if (inSession(p) || p._radioCircle) n++; }); return n; }
  /** Free people now: idle, not held, not in a meeting (dancers included). */
  function freeNow() { var n = 0; people().forEach(function (p) { if (kindOfTrip(p) === 'free') n++; }); return n; }
  /** A session over (back to the desk, the music stopped, the setting changed): the cooldown starts. */
  function endSession(p, why) {
    if (!p._radioSession) return;
    var mode = danceMode(), t = now();
    p._radioSession = null;
    p._danceCoolUntil = mode.on && !mode.party ? t + (mode.coolS[0] + Math.random() * (mode.coolS[1] - mode.coolS[0])) * 1000 : 0;
    if (p.idleAction === 'dance' && !p._radioCircle && typeof p.returnToDesk === 'function') p.returnToDesk();
    log('dance-end', { id: p.id, why: why || '' });
  }
  function modeChanged(was, m) {
    log('dance-mode', m.id);
    if (!m.on) { endCircle(); people().forEach(function (p) { endSession(p, 'off'); p._dance = null; p._danceSeat = false; }); return; }
    if (!m.party) {
      // to Now and then: over the cap, the longest dancing stop first; a club-sized circle ends
      if (R.circle && R.circle.members.length > m.circleMax) endCircle();
      var on = people().filter(inSession).sort(function (a, b) { return a._radioSession.at - b._radioSession.at; });
      var over = on.length - Core.danceCap(m.id, freeNow());
      for (var i = 0; i < over; i++) endSession(on[i], 'cap');
      R.nextCircleAt = now() + (m.circleFirstS[0] + Math.random() * (m.circleFirstS[1] - m.circleFirstS[0])) * 1000;
    }
  }
  function kindOfTrip(p) {
    if (!p || p._radioLeaving || p.state !== 'idle' || p.meetingId || p._lifeHold || p._lifeFood || p.notify) return '';
    return 'free';
  }
  // A free spot to dance: near the studio when there is one (and the music is not mellow), else near the dancer.
  // (a few tries on the floor by the studio, then near where the dancer is: a crowded floor is no reason to sit out)
  function danceSpot(p) {
    var item = studioItem(), rot = item ? item.rotation || 0 : 0;
    for (var k = 0; k < 10; k++) {
      var base;
      if (k < 6 && item && R.lv && !R.lv.mellow) { var q = _rotXY(30 + Math.random() * 140, 96 + Math.random() * 70, rot); base = { x: item.x + q[0], y: item.y + q[1] }; }
      else if (k >= 6 || !item || !R.lv || R.lv.mellow) base = { x: p.x + (Math.random() - 0.5) * 120, y: p.y + (Math.random() - 0.5) * 80 };
      else continue;
      var sp = typeof _worldNear === 'function' ? _worldNear(base.x, base.y, 30, 20) : base;
      if (!sp || typeof _worldFloorOk === 'function' && !_worldFloorOk(sp.x, sp.y)) continue;
      if (people().some(function (o) { return o !== p && Math.hypot(o.targetX - sp.x, o.targetY - sp.y) < 26; })) continue;
      return sp;
    }
    return null;
  }
  // The dance circle: now and then (more often in loud dance music), up to 7 free people gather in a ring near the
  // studio, facing in; one at a time steps into the middle for a phrase with a big move. Not with Calm / reduced motion
  // or mellow music; ends after 48-80 beats, when the music stops, or when fewer than 3 are left.
  function maybeCircle() {
    var lv = R.lv, t = now(), mode = danceMode();
    if (R.circle) return stepCircle();
    if (!mode.on || !lv || !lv.playing || lv.still || lv.mellow || lv.intensity < 0.45) return;
    var span = function (r) { return (r[0] + Math.random() * (r[1] - r[0])) * 1000; };
    if (!R.nextCircleAt) { R.nextCircleAt = t + span(mode.circleFirstS); return; }
    if (t < R.nextCircleAt) return;
    R.nextCircleAt = t + (mode.party ? 120000 + Math.random() * 120000 * (1.2 - lv.intensity) : span(mode.circleS));
    var item = studioItem();
    var free = people().filter(function (p) { return kindOfTrip(p) === 'free' && !p.idleAction && !p._radioCircle && !moving(p) && !(p._danceCoolUntil && t < p._danceCoolUntil && !mode.party); });
    if (free.length < 3) return;
    free.sort(function (a, b) { return danceOf(b).energy - danceOf(a).energy || Core.hash(a.id) - Core.hash(b.id); });
    // (Now and then: the circle and the dancers already on the floor stay within the cap; too few: next time)
    var room = mode.party ? Infinity : Core.danceCap(mode.id, freeNow()) - dancingNow();
    var n = Math.min(mode.circleMax, free.length, room);
    if (n < 3) { if (!mode.party) R.nextCircleAt = t + 60000; return; }
    var members = free.slice(0, n);
    var center = circleSpot(item, n);
    if (!center) return;
    R.circle = { center: null, spot: center, members: members, startBeat: Math.ceil(R.g.beat / 8) * 8 + 8, endBeat: 0, phase: 'gather', since: t };
    R.circle.endBeat = R.circle.startBeat + 48 + 8 * Math.floor(Math.random() * 5);
    positionCircle();
    members.forEach(function (p) { p._radioSession = { at: t, len: 0, circle: true }; });
    log('circle', { n: n, spot: center });
  }
  function circleSpot(item, n) {
    var r = (typeof _gatheringRadius === 'function' ? _gatheringRadius(n) : 30 + n * 5) + 6;
    var cands = [];
    if (item) {
      var rot = item.rotation || 0;
      [[100, 120], [100, 140], [60, 130], [140, 130], [100, 165]].forEach(function (c) { var q = _rotXY(c[0], c[1], rot); cands.push({ x: item.x + q[0], y: item.y + q[1] }); });
    }
    cands.push({ x: W / 2, y: H / 2 });
    for (var i = 0; i < cands.length; i++) {
      var s = cands[i];
      if (typeof _isGatheringSpotClear === 'function' ? _isGatheringSpotClear(s, n) : true) {
        var ok = 0;
        for (var k = 0; k < n; k++) { var a = (k / n) * Math.PI * 2 - Math.PI / 2; if (typeof _worldFloorOk !== 'function' || _worldFloorOk(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r * 0.8)) ok++; }
        if (ok >= n - 1) return { x: Math.round(s.x), y: Math.round(s.y), r: r };
      }
    }
    return null;
  }
  function positionCircle() {
    var c = R.circle, n = c.members.length;
    c.members.forEach(function (p, k) {
      var a = (k / n) * Math.PI * 2 - Math.PI / 2;
      var at = typeof _worldNear === 'function' ? _worldNear(c.spot.x + Math.cos(a) * c.spot.r, c.spot.y + Math.sin(a) * c.spot.r * 0.8, 0, 0) : { x: c.spot.x, y: c.spot.y };
      p._radioCircle = c; p.idleAction = 'dance'; p.idleReturnTimer = 0; p.isSitting = false;
      if (typeof _worldStandUp === 'function') _worldStandUp(p);
      p.targetX = Math.round(at.x); p.targetY = Math.round(at.y);
      p._circleAt = { x: p.targetX, y: p.targetY };
      // face the middle: the view nearest the direction to the centre
      var dx = c.spot.x - at.x, dy = c.spot.y - at.y;
      p._danceView = Math.abs(dx) > Math.abs(dy) * 1.2 ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
      p._danceFace = { x: c.spot.x, y: c.spot.y };
      if (typeof p.addIntent === 'function') p.addIntent('Dance circle');
    });
  }
  function stepCircle() {
    var c = R.circle, lv = R.lv, beat = R.g ? R.g.beat : 0;
    var keep = [];
    c.members.forEach(function (p) {
      if (p._radioCircle === c && kindOfTrip(p) === 'free' && p.idleAction === 'dance') keep.push(p);
      else if (p._radioCircle === c) { p._radioCircle = null; p._danceView = null; p._danceFace = null; p._circleAt = null; if (c.center === p) c.center = null; }
    });
    c.members = keep;
    if (!lv || !lv.playing || lv.still || c.members.length < 3 || beat >= c.endBeat) { endCircle(); return; }
    // the one in the middle: a member at a time for 8 beats once everyone is there
    var arrived = c.members.every(function (p) { return !moving(p); });
    if (arrived && beat >= c.startBeat) {
      var slot = Math.floor((beat - c.startBeat) / 8), who = slot % 2 === 1 ? c.members[Math.floor(slot / 2) % c.members.length] : null;
      if (who !== c.center) {
        var was = c.center;
        if (was && was._circleAt) { was.targetX = was._circleAt.x; was.targetY = was._circleAt.y; }
        c.center = who;
        if (who) { var m = typeof _worldNear === 'function' ? _worldNear(c.spot.x, c.spot.y + 4, 0, 0) : c.spot; who.targetX = Math.round(m.x); who.targetY = Math.round(m.y); }
      }
    }
  }
  function endCircle() {
    var c = R.circle;
    if (!c) return;
    R.circle = null;
    c.members.forEach(function (p) { leaveCircle(p, true); });
    log('circle-end');
  }
  function leaveCircle(p, done) {
    if (!p || !p._radioCircle) return;
    var c = p._radioCircle;
    p._radioCircle = null; p._danceView = null; p._danceFace = null; p._circleAt = null;
    if (c && c.center === p) c.center = null;
    if (p.idleAction === 'dance' && typeof p.returnToDesk === 'function') p.returnToDesk();
    if (!done && c && R.circle === c) c.members = c.members.filter(function (m) { return m !== p; });
  }

  // ---------------------------------------------------------------- the step (60 a second, game.js _simulationStep)
  function step() {
    R.frame++;
    if (!R.unsub) subscribe();
    if (R.frame % 30 === 1) { syncWant(); if (R.status || hosts().length) reconcile(); }
    var t = now();
    R.g = R.clock.at(t);
    R.still = still();
    R.lv = Core.level(R.g, { still: R.still });
    if (R.g.playing !== R.lastPlaying) { R.lastPlaying = R.g.playing; log(R.g.playing ? 'music' : 'quiet'); if (!R.g.playing) endCircle(); }
    // hosts: fades, leavers out of the office; one sent to its seat while it stood on it (up and straight back down:
    // a station change, a moment off air) has no walk to finish: it sits down where it is
    hosts().slice().forEach(function (ch) {
      if (!ch._radioLeaving && ch._radioSeat >= 0 && ch.state === 'working' && !ch.isSitting && !moving(ch) && ch.desk &&
          Math.abs(ch.x - ch.desk.x) < 5 && Math.abs(ch.y - ch.desk.y) < 5 && !(ch._path && ch._path.length) && typeof ch.onArrive === 'function') ch.onArrive();
      if (ch._radioFade != null && ch._radioFade < 1 && !ch._radioLeaving) { ch._radioFade = Math.min(1, ch._radioFade + 0.04); ch._lifeAlpha = ch._radioFade >= 1 ? null : ch._radioFade; }
      if (ch._radioLeaving) {
        var gone = ch._radioFadeOut || (!moving(ch) && (Math.abs(ch.x - ch.targetX) < 3 && Math.abs(ch.y - ch.targetY) < 3)) || t - ch._radioLeaveAt > 20000;
        if (gone) {
          ch._radioFadeOut = true;
          ch._lifeAlpha = Math.max(0, (ch._lifeAlpha == null ? 1 : ch._lifeAlpha) - 0.06);
          if (ch._lifeAlpha <= 0) dropHost(ch);
        }
      }
    });
    // dance sessions: over when the person is back to something else (the cooldown starts), or the music stops
    var mode = danceMode();
    people().forEach(function (p) {
      if (!p._radioSession) return;
      if (p.idleAction !== 'dance' && !p._radioCircle) endSession(p, 'done');
      else if (!R.g.playing && p.idleAction === 'dance' && !p._radioCircle && p.idleReturnTimer > 120) p.idleReturnTimer = 120;   // back in 2 s
    });
    maybeCircle();
    stepDancers();
  }
  /** Something moves (the scene draws at full rate): music with dancers, hosts walking or fading, a speaking host. */
  function busy() {
    if (R.g && R.g.playing && !R.still) {
      var list = people();
      for (var i = 0; i < list.length; i++) if (list[i]._dance) return true;
      if (studioItem()) return true;
    }
    var hs = hosts();
    for (var j = 0; j < hs.length; j++) { var h = hs[j]; if (h._radioLeaving || (h._lifeAlpha != null && h._lifeAlpha < 1) || moving(h) || h._radioSpeak) return true; }
    return false;
  }

  // ---------------------------------------------------------------- the studio's live state (radio-studio.js reads it)
  var MOODS = {
    mellow: { colors: ['#ffb74d', '#ff8a65'], beams: ['rgba(255,183,77,0.5)', 'rgba(255,138,101,0.5)'] },
    groove: { colors: ['#ba68c8', '#4fc3f7'], beams: ['rgba(186,104,200,0.55)', 'rgba(79,195,247,0.55)'] },
    dance: { colors: ['#ff4081', '#00e5ff'], beams: ['rgba(255,64,129,0.6)', 'rgba(0,229,255,0.6)'], alt: [['#7c4dff', '#76ff03'], ['#ffea00', '#ff4081']] },
    rock: { colors: ['#ff5252', '#fff3e0'], beams: ['rgba(255,82,82,0.6)', 'rgba(255,243,224,0.45)'] },
    latin: { colors: ['#ff9100', '#ff4081'], beams: ['rgba(255,145,0,0.55)', 'rgba(255,64,129,0.55)'] },
    other: { colors: ['#90caf9', '#ce93d8'], beams: ['rgba(144,202,249,0.5)', 'rgba(206,147,216,0.5)'] }
  };
  var liveMemo = { frame: -1, item: null, val: null };
  /** The studio's live parts now (null: quiet, nothing plays and nobody is on air). */
  function studioLive(item) {
    var fr = typeof _voStats !== 'undefined' ? _voStats.draws : R.frame;
    if (liveMemo.frame === fr && liveMemo.item === item) return liveMemo.val;
    liveMemo.frame = fr; liveMemo.item = item;
    var g = R.g || R.clock.at(now()), s = R.status, plan = R.plan;
    var playing = !!(g && g.playing), onAir = !!(plan && plan.show && plan.talking) || !!(s && s.talking && s.phase !== 'off');
    var taken = [false, false, false, false];
    hosts().forEach(function (h) { if (h._radioSeat >= 0 && h.isSitting && !moving(h)) taken[h._radioSeat] = true; });
    if (!playing && !onAir) { liveMemo.val = { playing: false, onAir: false, taken: taken, ticker: tickerText(), scroll: 0, vu: [0, 0], pump: 0, spin: null, talkingSeat: -1, accent: '#e53935' }; return liveMemo.val; }
    var stillM = R.still;
    var style = R.lv ? R.lv.style : 'other', mood = MOODS[style] || MOODS.other;
    var beat = g.beat, ph = g.phase, k = Math.max(0, 1 - ph * 3);               // the kick: on the beat, gone by a third
    var bass = g.known ? g.bass : 0.6, energy = g.known ? g.energy : 0.5;
    var colors = mood.colors;
    // (the beat count can be below 0 for a moment, before the first beat of a song: wrap, never index past the list)
    if (mood.alt && !stillM) { var bar = ((Math.floor(beat / 4) % 3) + 3) % 3; colors = bar === 0 ? mood.colors : mood.alt[bar - 1]; }
    var speaking = plan && plan.speakingId ? R.hosts[plan.speakingId] : null;
    var v = {
      playing: playing, onAir: onAir, still: stillM, taken: taken, accent: colors[0],
      pump: playing && !stillM ? k * Math.min(1, 0.3 + bass * 0.9) : 0,
      vu: playing ? [Math.min(1, energy * 0.8 + (stillM ? 0 : k * 0.25)), Math.min(1, energy * 0.75 + (stillM ? 0 : Math.max(0, 1 - ((ph + 0.5) % 1) * 3) * 0.25))] : [0, 0],
      spin: playing && !stillM ? (((beat / 2) % 1) + 1) % 1 : 0,
      ticker: tickerText(), scroll: playing ? now() / 40 : 0,
      colors: colors, pools: playing, poolAlpha: playing ? (stillM ? 0.1 : 0.1 + 0.08 * k * (style === 'mellow' ? 0.3 : 1)) : 0,
      beams: playing && !stillM && (style === 'dance' || style === 'groove' || style === 'rock' || style === 'latin') && energy > 0.35,
      beamColors: mood.beams, beamAlpha: 0.22 + 0.2 * k * energy,
      beamAngle: [0.35 + Math.sin(beat * Math.PI / 4) * 0.35, -0.35 - Math.sin(beat * Math.PI / 4 + 1) * 0.35],
      talkingSeat: speaking && speaking._radioSeat >= 0 ? speaking._radioSeat : -1
    };
    // a drop: the beams flash white on the beat for its first bar (never with reduced motion or Calm)
    if (g.drop > 0.75 && !stillM) v.beamColors = ['rgba(255,255,255,' + (0.35 + 0.4 * k) + ')', 'rgba(255,255,255,' + (0.35 + 0.4 * k) + ')'];
    liveMemo.val = v;
    return v;
  }
  function tickerText() {
    var s = R.status;
    if (!s) return '';
    var t = s.playing && s.title ? s.title + (s.artist ? ' - ' + s.artist : '') : s.station && s.station.name ? s.station.name : '';
    return String(t).toUpperCase().replace(/[^A-Z0-9 :.!?+/()'#%,-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  // ---------------------------------------------------------------- clicks
  function hostAt(wx, wy, minCss) {
    var list = hosts().filter(function (h) { return !h._radioLeaving && (h._lifeAlpha == null || h._lifeAlpha > 0.3); });
    if (!list.length) return null;
    if (typeof _stackTurned === 'function' && _stackTurned() && typeof _stackEntityAt === 'function') return _stackEntityAt(list, wx, wy, minCss, 15);
    list.sort(function (a, b) { return b.y - a.y; });
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (_rectHit(h.characterRect, wx, wy, minCss) || _rectHit(h.nameTagRect, wx, wy, minCss)) return h;
    }
    return null;
  }
  function clickHost(h) {
    if (!h || !h._radioHost) return false;
    if (window.VOApps && typeof window.VOApps.openView === 'function') window.VOApps.openView('host', h._radioHost.id);
    log('click-host', h._radioHost.id);
    return true;
  }
  function studioAt(wx, wy, touch) {
    var item = studioItem();
    if (!item) return null;
    if (typeof _stackOn === 'function' && _stackOn() && window.VOStack && window.VOStack.pickNear) {
      var cp = window.VOStack.project(wx, wy, 0);
      var h = window.VOStack.pickNear(cp.x, cp.y, touch ? 22 : 0, function (x) { return x.kind === 'furniture' && x.ref && x.ref.type === 'radioStudio'; });
      return h ? h.ref : null;
    }
    var r = _furnitureRect(item);
    return wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h ? item : null;
  }
  function clickStudio(item) {
    if (!item) return false;
    if (!window.VOApps || typeof window.VOApps.installed !== 'function' || !window.VOApps.installed()) {
      if (typeof _voNotify === 'function') _voNotify('Host-Caster is not shown in this office (Settings > Apps).', 'info');
      return true;
    }
    window.VOApps.openView('station');
    log('click-studio');
    return true;
  }

  // ---------------------------------------------------------------- screen pass: name tags, the speaking glow, the line
  function drawScreen() {
    var list = hosts();
    if (!list.length || typeof _layoutAgentControls !== 'function') return;
    var m = _agentCtlMetrics(), frame = typeof _agentCtlFrame !== 'undefined' ? _agentCtlFrame - 1 : 0, shown = [];
    list.forEach(function (h) {
      h._ctl = null;
      if (h._tagFrame !== frame) return;   // not drawn this frame
      var c = _layoutAgentControls(h, m);
      var t = c.tag;
      if (t.x + t.w < -40 || t.x > displayW + 40 || t.y + t.h < -60 || t.y > displayH + 40) return;
      h._ctl = c;
      shown.push(h);
    });
    // hosts side by side at the desk: their tags step apart like crowded agents' (game.js _nudgeCrowdedControls)
    if (shown.length > 1 && typeof _nudgeCrowdedControls === 'function') _nudgeCrowdedControls(shown, m);
    shown.slice().sort(function (a, b) { return a.y - b.y; }).forEach(function (h) {
      var t = h._ctl.tag;
      ctx.save();
      if (h._lifeAlpha != null) ctx.globalAlpha *= Math.max(0, Math.min(1, h._lifeAlpha));
      if (h._radioSpeak) speakingGlow(t, h);
      _blitChip(t.bmp, t.x, t.y);
      // a small ON AIR dot by the tag while seated on air
      if (h.state === 'working' && h._radioSeat >= 0) { ctx.fillStyle = '#ff3b30'; ctx.fillRect(Math.round(t.x - 6), Math.round(t.y + t.h / 2 - 2), 4, 4); }
      ctx.restore();
    });
    list.forEach(function (h) { if (h._radioSpeak && h._ctl) speechBubble(h); });
  }
  function speakingGlow(tag, h) {
    h._radioGlowAt = performance.now();   // (inspect / tests: drawn this frame)
    var st = R.still, lv = st ? 0.55 : 0.55 + 0.45 * Math.abs(Math.sin(now() / 180));
    ctx.save();
    ctx.strokeStyle = h.color || '#ff3b30'; ctx.shadowColor = h.color || '#ff3b30';
    ctx.shadowBlur = (5 + 12 * lv) * (typeof DPR !== 'undefined' ? DPR : 1);
    ctx.globalAlpha *= 0.78 + 0.22 * lv; ctx.lineWidth = 1.5 + 1.5 * lv; ctx.lineJoin = 'round';
    ctx.strokeRect(tag.x - 1, tag.y - 1, tag.w + 2, tag.h + 2);
    ctx.restore();
  }
  var bubbleMemo = new WeakMap();
  // The line in the office's bubble style (cream body, the host's colour as border and header, the UI font), above the
  // host's tag, kept on screen; a long line wraps to 4 lines and ends with an ellipsis.
  function speechBubble(h) {
    var text = h._radioSpeak.text;
    if (!text) return;
    var font = typeof CHAT_FONT !== 'undefined' ? CHAT_FONT : '11px Inter, system-ui, sans-serif';
    var compact = typeof _isCompactViewport === 'function' && _isCompactViewport();
    var bw = compact ? 170 : 210, tw = bw - 14;
    var memo = bubbleMemo.get(h);
    if (!memo || memo.text !== text || memo.bw !== bw) {
      ctx.save(); ctx.font = font;
      var lines = typeof wrapChatText === 'function' ? wrapChatText(text, tw, font) : [text];
      ctx.restore();
      if (lines.length > 4) { lines = lines.slice(0, 4); lines[3] = String(lines[3]).replace(/\s*\S*$/, '') + '…'; }
      memo = { text: text, bw: bw, lines: lines };
      bubbleMemo.set(h, memo);
    }
    var head = 14, lh = typeof CHAT_LINE_H !== 'undefined' ? CHAT_LINE_H : 14, bh = head + 6 + memo.lines.length * lh + 4;
    var t = h._ctl.tag, ax = t.x + t.w / 2, ay = t.y - 3;
    var x = Math.round(Math.max(4, Math.min(displayW - bw - 4, ax - bw / 2))), y = Math.round(ay - 10 - bh);
    if (y < 4) y = 4;
    var accent = h.color || '#ff3b30', r = 8;
    ctx.save();
    if (h._lifeAlpha != null) ctx.globalAlpha *= Math.max(0, Math.min(1, h._lifeAlpha));
    ctx.fillStyle = 'rgba(255,253,236,0.97)'; ctx.strokeStyle = accent; ctx.lineWidth = 1.5;
    if (y + bh < ay) {
      var ex = Math.max(x + 12, Math.min(x + bw - 12, ax));
      ctx.beginPath(); ctx.moveTo(ex - 6, y + bh); ctx.lineTo(ax, ay); ctx.lineTo(ex + 6, y + bh); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    drawRoundRect(x, y, bw, bh, r); ctx.fill(); ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, bw, head); ctx.clip();
    ctx.fillStyle = accent; drawRoundRect(x, y, bw, head + r, r); ctx.fill(); ctx.restore();
    var fg = typeof _readableTextOn === 'function' ? _readableTextOn(accent) : '#fff';
    _canvasText(String(h.name || '').slice(0, 24), x + 6, y + 3, fg, 1, 'left', 'top');
    _canvasText('ON AIR', x + bw - 6, y + 3, fg, 1, 'right', 'top');
    ctx.font = font; ctx.fillStyle = '#2b2b2b'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    memo.lines.forEach(function (ln, i) { ctx.fillText(ln, x + 7, y + head + 5 + i * lh); });
    ctx.restore();
    h._bubbleRect = { x: x, y: y, w: bw, h: bh }; h._bubbleAt = performance.now();
  }

  // ---------------------------------------------------------------- the minimap
  function miniDots() {
    return hosts().filter(function (h) { return !h._radioLeaving; }).map(function (h) { return { x: h.x, y: h.y, color: h.color || '#ff3b30' }; });
  }

  // ---------------------------------------------------------------- Agent Studio: the hosts' looks
  function studioList() {
    return hosts().filter(function (h) { return !h._radioLeaving; }).map(function (h) {
      return { id: h.id, hostId: h._radioHost.id, name: h.name, color: h.color, gender: h.gender, appearance: JSON.parse(JSON.stringify(h.appearance || {})), dance: hostDance(h._radioHost) || { personality: 'auto', favorite: 'auto' }, character: h, energy: h._radioHost.energy, humor: h._radioHost.humor, saved: !!R.looks[h._radioHost.id] };
    });
  }
  /** Saves a host's look (Agent Studio): { appearance, gender, dance } -> the office (people only). */
  function saveLook(hostId, look) {
    var body = { appearance: look.appearance || {}, gender: look.gender === 'F' ? 'F' : 'M', dance: look.dance || null };
    return fetch(LOOKS_URL + '/' + encodeURIComponent(hostId), {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error((data && data.error && data.error.message) || ('The office answered ' + r.status));
        R.looks[hostId] = data.host || body;
        var ch = R.hosts[hostId]; if (ch) applyLook(ch);
        return data;
      });
    });
  }
  function resetLook(hostId) {
    return fetch(LOOKS_URL + '/' + encodeURIComponent(hostId), { method: 'DELETE', credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok && r.status !== 404) throw new Error('The office answered ' + r.status);
      delete R.looks[hostId];
      var ch = R.hosts[hostId]; if (ch) applyLook(ch);
      return true;
    });
  }
  /** Preview a look on the character (Agent Studio while editing; not saved). */
  function previewLook(hostId, look) {
    var ch = R.hosts[hostId];
    if (!ch) return false;
    if (look.appearance) ch.appearance = look.appearance;
    if (look.gender) ch.gender = look.gender;
    ch._tagPill = null; ch._stkParts = null;
    if (typeof _markSceneDirty === 'function') _markSceneDirty();
    return true;
  }

  window.VORadioOffice = {
    step: step, busy: busy, danceNow: danceNow, dance2d: dance2d, studioLive: studioLive, idleAction: idleAction,
    hostAt: hostAt, clickHost: clickHost, studioAt: studioAt, clickStudio: clickStudio, drawScreen: drawScreen, miniDots: miniDots,
    hosts: function () { return hosts().slice(); }, isHost: function (p) { return !!(p && p._radioHost); },
    studioList: studioList, saveLook: saveLook, resetLook: resetLook, previewLook: previewLook, reloadLooks: function () { loadLooks(true); },
    personality: function (p) { return danceOf(p); }, kindOf: kindOf,
    // tests / tools: the state the office reads (never written from outside but by Host-Caster's messages)
    inspect: function () {
      return { status: R.status, plan: R.plan, groove: R.g, level: R.lv, still: R.still,
        hosts: hosts().map(function (h) {
          var ago = function (t) { return t ? Math.round(performance.now() - t) : null; };
          return { id: h._radioHost.id, name: h.name, color: h._radioHost.color, lead: !!h._radioHost.lead, pos: h._radioHost.pos, state: h.state, x: Math.round(h.x), y: Math.round(h.y),
            sitting: !!h.isSitting, seat: h._radioSeat, speaking: !!h._radioSpeak, text: h._radioSpeak ? h._radioSpeak.text : '', leaving: !!h._radioLeaving,
            idleAction: h.idleAction || null, dance: h._dance ? h._dance.move : null, phones: !!(h._lifeDecorLayers && h._lifeDecorLayers.djphones),
            glowAgo: ago(h._radioGlowAt), bubbleAgo: ago(h._bubbleAt), leanAgo: ago(h._radioLeanAt), bubble: h._bubbleRect || null };
        }),
        desk: !!R.deskOn,
        dancers: people().filter(function (p) { return p._dance; }).map(function (p) { return { id: p.id, move: p._dance.move, work: !!p._dance.work, seated: !!p._dance.seated, host: !!p._radioHost, bg: !!p._dance.bg, session: inSession(p), circle: !!p._radioCircle, drop: !!p._dance.drop }; }),
        mode: danceMode().id, free: freeNow(), dancing: dancingNow(),
        sessions: people().filter(function (p) { return !!p._radioSession; }).map(function (p) { return { id: p.id, circle: !!p._radioSession.circle, at: p._radioSession.at }; }),
        circle: R.circle ? { n: R.circle.members.length, center: R.circle.center ? R.circle.center.id : null, spot: R.circle.spot } : null,
        events: R.events.slice(-40) };
    },
    _R: R,
    // tests: a virtual clock and Host-Caster's messages fed directly (tests/radio/dance-sim.mjs)
    _sim: { setNow: function (fn) { R.nowFn = typeof fn === 'function' ? fn : null; }, feed: function (kind, data) { if (kind === 'status') onStatus(data); else if (kind === 'groove') onGroove(data); } }
  };
})();
