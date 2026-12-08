/* The office hears Host-Caster (v0.16): the pure part, with no page and no canvas, so node tests run it as it is.

   - normStatus / normGroove: Host-Caster's office protocol messages (docs/APPS.md, protocol 1 with the additive
     fields of the radio studio) checked and cut to size. A field an older copy does not send is "unknown": no hosts.
   - presence: who of the station's line-up is in the office and what they do (at the studio desk on air, idle
     otherwise; the speaking host and the line), from one status.
   - GrooveClock: the beat between Host-Caster's ~10 groove messages a second (extrapolated from lastBeat and the
     period, eased onto each new measurement so a beat never jumps), with a plain medium groove for a copy that only
     says "playing".
   - level: the music's style and how big the dancing gets (energy, the section, a drop), Calm / reduced motion.
   - personality: each dancer's own way (stable per id; Agent Studio can set it; hosts take it from their energy
     and humour) and the move a dancer picks for a phrase.

   window.VORadioCore (browser) / module.exports (node). */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VORadioCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ACCOUNTS = { ok: 1, none: 1, 'signed-out': 1, expired: 1, error: 1 };
  var PHASES = { off: 1, music: 1, preparing: 1, talking: 1 };
  var SECTIONS = { calm: 1, steady: 1, build: 1, drop: 1, 'break': 1 };
  var STYLES = ['mellow', 'groove', 'dance', 'rock', 'latin', 'other'];
  var MAX_HOSTS = 4;
  var TEXT_MAX = 240;

  function str(v, max) { return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''; }
  function num(v, lo, hi, dflt) { return typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt; }
  function hex(v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null; }
  // FNV-1a: the same small hash the office uses for signature moves (stable in every browser)
  function hash(s) { s = String(s == null ? '' : s); var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function idOk(v) { var s = str(v, 80); return /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,79}$/.test(s) ? s : ''; }

  // A colour for a host that sent none (or a broken one): from its id, never random.
  var FALLBACK_COLORS = ['#e53935', '#8e24aa', '#3949ab', '#039be5', '#00897b', '#7cb342', '#fdd835', '#fb8c00', '#6d4c41', '#546e7a'];
  function hostColor(id, c) { return hex(c) || FALLBACK_COLORS[hash(id) % FALLBACK_COLORS.length]; }

  // ---------------------------------------------------------------- the status message
  /** Host-Caster's status, checked. hostsKnown: the copy reports hosts (caps.hosts); without it the office shows none. */
  function normStatus(d) {
    d = d && typeof d === 'object' ? d : {};
    var caps = d.caps && typeof d.caps === 'object' ? d.caps : {};
    var s = {
      playing: !!d.playing, talking: !!d.talking,
      title: str(d.title, 120), artist: str(d.artist, 120), version: str(d.version, 40),
      hostsKnown: caps.hosts === 1 || caps.hosts === true || (typeof caps.hosts === 'number' && caps.hosts >= 1),
      grooveKnown: caps.groove === 1 || caps.groove === true || (typeof caps.groove === 'number' && caps.groove >= 1),
      account: ACCOUNTS[d.account] ? d.account : 'unknown',
      station: null, phase: PHASES[d.phase] ? d.phase : 'unknown',
      onAir: typeof d.onAir === 'boolean' ? d.onAir : null,
      hosts: [], speaking: null, genre: str(d.genre, 60)
    };
    if (d.station && typeof d.station === 'object') {
      var sid = idOk(d.station.id);
      if (sid) s.station = { id: sid, name: str(d.station.name, 60) };
    }
    if (s.hostsKnown && s.account === 'ok' && Array.isArray(d.hosts)) {
      var seen = {};
      for (var i = 0; i < d.hosts.length && s.hosts.length < MAX_HOSTS; i++) {
        var h = d.hosts[i];
        if (!h || typeof h !== 'object') continue;
        var id = idOk(h.id);
        if (!id || seen[id]) continue;
        seen[id] = 1;
        s.hosts.push({
          id: id, name: str(h.name, 40) || 'Host', color: hostColor(id, h.color),
          energy: Math.round(num(h.energy, 1, 5, 3)), humor: Math.round(num(h.humor, 1, 5, 3)), lead: !!h.lead
        });
      }
      // the lead first (the first one marked lead), the rest in the line-up's order
      var li = -1;
      for (var k = 0; k < s.hosts.length; k++) if (s.hosts[k].lead) { li = k; break; }
      if (li > 0) s.hosts.unshift(s.hosts.splice(li, 1)[0]);
      s.hosts.forEach(function (x, n) { x.lead = n === 0 && (li >= 0 || s.hosts.length === 1); });
    }
    if (d.speaking && typeof d.speaking === 'object') {
      var hid = idOk(d.speaking.hostId);
      if (hid) s.speaking = { hostId: hid, text: clipLine(d.speaking.text) };
    }
    return s;
  }
  /** A spoken line for a bubble: one line of plain text, cut at a word near TEXT_MAX with an ellipsis. */
  function clipLine(t) {
    var s = typeof t === 'string' ? t.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    if (s.length <= TEXT_MAX) return s;
    var cut = s.lastIndexOf(' ', TEXT_MAX - 1);
    return s.slice(0, cut > TEXT_MAX * 0.6 ? cut : TEXT_MAX - 1).replace(/[\s,.;:!?-]+$/, '') + '…';
  }

  // ---------------------------------------------------------------- presence: who is in the office, doing what
  /** From a status (normStatus) and whether the office has a studio: { show, reason, onAir, talking, hosts: [{ ...host,
   *  seat (0..3 at the desk while on air, else -1), speaking, text }], speakingId, station }. Hosts show only when the
   *  copy reports them, its account is 'ok' (signed in and answering), there is a line-up, and the office has a
   *  Radio Studio (the hosts' place). */
  function presence(s, hasStudio) {
    s = s || normStatus(null);
    var out = { show: false, reason: '', onAir: false, stationOnAir: false, talking: false, hosts: [], speakingId: null, station: s.station };
    if (!s.hostsKnown) { out.reason = 'old-copy'; return out; }
    if (s.account !== 'ok') { out.reason = 'account-' + s.account; return out; }
    if (!hasStudio) { out.reason = 'no-studio'; return out; }
    if (!s.hosts.length) { out.reason = 'no-hosts'; return out; }
    // the station is on air (Host-Caster's radio), and live: music heard or a break on air. Paused (the station still
    // on air, nothing heard) the hosts are off the desk: they sit at it only while the show is actually going.
    var stationOnAir = s.onAir != null ? s.onAir : s.phase === 'music' || s.phase === 'preparing' || s.phase === 'talking' || s.playing || s.talking;
    var onAir = !!stationOnAir && (!!s.playing || !!s.talking || s.phase === 'talking' || s.phase === 'preparing');
    var talking = onAir && (s.phase === 'talking' || (s.phase === 'unknown' && s.talking));
    var sp = talking && s.speaking && s.hosts.some(function (h) { return h.id === s.speaking.hostId; }) ? s.speaking : null;
    out.show = true; out.reason = 'ok'; out.onAir = !!onAir; out.stationOnAir = !!stationOnAir; out.talking = !!talking; out.speakingId = sp ? sp.hostId : null;
    out.hosts = s.hosts.map(function (h, i) {
      return { id: h.id, name: h.name, color: h.color, energy: h.energy, humor: h.humor, lead: h.lead,
        seat: onAir ? i : -1, speaking: !!(sp && sp.hostId === h.id), text: sp && sp.hostId === h.id ? sp.text : '' };
    });
    return out;
  }
  /** What changed between two presence plans: { joined: [ids], left: [ids], stayed: [ids] } (line-up order). */
  function lineupDiff(prev, next) {
    var a = (prev && prev.show ? prev.hosts : []).map(function (h) { return h.id; });
    var b = (next && next.show ? next.hosts : []).map(function (h) { return h.id; });
    return {
      joined: b.filter(function (id) { return a.indexOf(id) < 0; }),
      left: a.filter(function (id) { return b.indexOf(id) < 0; }),
      stayed: b.filter(function (id) { return a.indexOf(id) >= 0; })
    };
  }

  // ---------------------------------------------------------------- the groove message
  function normGroove(d) {
    d = d && typeof d === 'object' ? d : {};
    var bpm = num(d.bpm, 40, 240, null), period = num(d.period, 250, 1500, null);
    if (bpm && !period) period = 60000 / bpm;
    if (period && !bpm) bpm = 60000 / period;
    var g = {
      at: num(d.at, 0, 1e15, 0), bpm: bpm, period: period, lastBeat: num(d.lastBeat, 0, 1e15, null),
      energy: num(d.energy, 0, 1, 0), bass: num(d.bass, 0, 1, 0), brightness: num(d.brightness, 0, 1, 0),
      section: SECTIONS[d.section] ? d.section : 'steady',
      style: STYLES.indexOf(d.style) >= 0 ? d.style : null,
      locked: !!d.locked, confidence: num(d.confidence, 0, 1, 0)
    };
    g.stopped = !g.bpm && !g.energy;
    return g;
  }

  // A genre tag -> a style (the groove message's own style wins; this is for a copy without groove, or none yet).
  var GENRE_STYLES = [
    [/metal|punk|rock|grunge|emo|hardcore|garage|indie rock|alt/i, 'rock'],
    [/house|techno|trance|edm|electro|dance|disco|dubstep|drum ?(and|&|n) ?bass|dnb|club|eurobeat|hardstyle|rave|synthwave/i, 'dance'],
    [/latin|salsa|reggaeton|bachata|samba|cumbia|merengue|bossa|tango|flamenco|mambo/i, 'latin'],
    [/ambient|classical|piano|acoustic|folk|lo-?fi|chill|jazz|blues|ballad|soundtrack|new age|sleep|meditation|singer/i, 'mellow'],
    [/funk|soul|hip ?hop|rap|r&b|rnb|pop|reggae|afro|groove|motown|k-?pop|trap/i, 'groove']
  ];
  function styleOfGenre(genre) {
    var g = str(genre, 60);
    if (!g) return null;
    for (var i = 0; i < GENRE_STYLES.length; i++) if (GENRE_STYLES[i][0].test(g)) return GENRE_STYLES[i][1];
    return 'other';
  }

  // ---------------------------------------------------------------- the beat clock
  // A beat count that runs on between messages: beat(t) = anchorBeat + (t - anchorAt) / period, plus a correction
  // that eases out over EASE_MS so a new measurement never makes the dancers jump. A measurement more than a quarter
  // beat off the clock (a new song, a tempo change) re-anchors at once, keeping the beat count (bar phase) going.
  var EASE_MS = 600, STALE_MS = 3000, DEFAULT_BPM = 112;
  function GrooveClock() { this.reset(); }
  GrooveClock.prototype.reset = function () {
    this.playing = false; this.since = 0; this.known = false;
    this.period = 60000 / DEFAULT_BPM; this.anchorAt = 0; this.anchorBeat = 0;
    this.corr = 0; this.corrAt = 0;
    this.energy = 0.5; this.bass = 0.5; this.brightness = 0.5; this.section = 'steady'; this.sectionSince = 0;
    this.style = null; this.locked = false; this.confidence = 0; this.lastMsg = 0; this.genre = null;
    this.dropAt = -Infinity; this.prevSection = 'steady';
  };
  GrooveClock.prototype._raw = function (t) { return this.anchorBeat + (t - this.anchorAt) / this.period; };
  GrooveClock.prototype._corrNow = function (t) {
    if (!this.corr) return 0;
    var k = (t - this.corrAt) / EASE_MS;
    if (k >= 1) { this.corr = 0; return 0; }
    return this.corr * (1 - k) * (1 - k);
  };
  /** The beat count at t (ms, Date.now() clock): a real number, whole on the beat. */
  GrooveClock.prototype.beatAt = function (t) { return this._raw(t) + this._corrNow(t); };
  /** Status said playing / not playing (a copy without groove messages runs on this alone). */
  GrooveClock.prototype.setPlaying = function (on, t, genre) {
    t = t || Date.now();
    if (genre !== undefined) this.genre = genre || null;
    if (on && !this.playing) {
      this.playing = true; this.since = t;
      if (!this.known || t - this.lastMsg > STALE_MS) { this.anchorBeat = this.anchorAt ? Math.ceil(this.beatAt(t)) : 0; this.anchorAt = t; this.corr = 0; }
    } else if (!on && this.playing) {
      this.playing = false; this.energy = 0;
    }
  };
  /** A groove message (normGroove). */
  GrooveClock.prototype.update = function (g, t) {
    t = t || Date.now();
    this.lastMsg = t;
    if (g.stopped) { this.known = true; this.energy = 0; this.playing = false; return; }
    this.known = true;
    if (!this.playing) { this.playing = true; this.since = t; }
    var k = this.locked === g.locked ? 0.35 : 1;  // energy and colour: smoothed (a 10 Hz feed jitters)
    this.energy += (g.energy - this.energy) * k; this.bass += (g.bass - this.bass) * k; this.brightness += (g.brightness - this.brightness) * k;
    if (g.section !== this.section) {
      if (g.section === 'drop' && this.section !== 'drop') this.dropAt = t;
      this.prevSection = this.section; this.section = g.section; this.sectionSince = t;
    }
    if (g.style) this.style = g.style;
    this.locked = g.locked; this.confidence = g.confidence;
    if (g.period && g.lastBeat && !this.anchorAt) {
      // the first beat ever: the count starts here (0 on that beat)
      this.period = g.period; this.anchorAt = g.lastBeat; this.anchorBeat = 0; this.corr = 0;
    } else if (g.period && g.lastBeat) {
      var before = this.beatAt(t);
      var period = g.period;
      // the measured beat: lastBeat is a whole beat; which one is the clock's nearest
      var nb = Math.round(this.beatAt(g.lastBeat));
      var tempoChange = Math.abs(period - this.period) / this.period > 0.04;
      this.period = period;
      this.anchorAt = g.lastBeat; this.anchorBeat = nb;
      var after = this._raw(t);
      var err = before - after;
      // a big jump (a new song): straight onto the new grid; a small one: eased out
      if (Math.abs(err) > 0.25 || tempoChange || !isFinite(err)) { this.corr = 0; }
      else { this.corr = err; this.corrAt = t; }
    } else if (g.period) {
      // a tempo without a beat (an estimate): keep the phase, change the speed
      var b = this.anchorAt ? this.beatAt(t) : 0;
      this.period = g.period; this.anchorAt = t; this.anchorBeat = b; this.corr = 0;
    }
  };
  /** The groove now: { playing, known (a copy that sends groove), bpm, period, beat (count), phase (0..1 in the
   *  beat), bar (0..4 in the bar), energy, bass, brightness, section, style, locked, confidence, drop (0..1 just after a
   *  drop starts, else 0), stale }. */
  GrooveClock.prototype.at = function (t) {
    t = t || Date.now();
    var stale = this.known && t - this.lastMsg > STALE_MS;
    var playing = this.playing && !(stale && this.known && t - this.lastMsg > STALE_MS * 4);
    var beat = this.beatAt(t), whole = Math.floor(beat);
    var style = this.style || styleOfGenre(this.genre) || 'other';
    var energy = this.known && !stale ? this.energy : 0.5;
    return {
      playing: playing, known: this.known, bpm: Math.round(60000 / this.period), period: this.period,
      beat: beat, phase: beat - whole, bar: ((beat % 4) + 4) % 4,
      energy: playing ? energy : 0, bass: playing ? (this.known && !stale ? this.bass : 0.5) : 0,
      brightness: playing ? (this.known && !stale ? this.brightness : 0.5) : 0,
      section: this.known && !stale ? this.section : 'steady', style: style,
      locked: this.known && !stale && this.locked, confidence: this.known && !stale ? this.confidence : 0,
      drop: playing && t - this.dropAt < 4 * this.period ? 1 - (t - this.dropAt) / (4 * this.period) : 0,
      dropAt: this.dropAt, stale: stale
    };
  };

  // ---------------------------------------------------------------- how big the dancing gets
  /** From the groove now: { style, intensity 0..1, tier (biggest move tier allowed, 1..4), still (Calm / reduced
   *  motion: subtle only), drop, mellow }. */
  function level(g, opts) {
    opts = opts || {};
    if (!g || !g.playing) return { style: 'other', intensity: 0, tier: 0, still: !!opts.still, drop: 0, playing: false };
    var e = g.energy;
    var sec = g.section, boost = sec === 'drop' ? 0.35 : sec === 'build' ? 0.12 : sec === 'calm' ? -0.25 : sec === 'break' ? -0.3 : 0;
    var intensity = Math.max(0.05, Math.min(1, 0.15 + e * 0.75 + boost));
    var style = g.style || 'other';
    // slow mellow songs: subtle, whatever the loudness; a fast song pushes a little
    if (style === 'mellow') intensity = Math.min(intensity, 0.42);
    else if (g.bpm && g.bpm < 88) intensity = Math.min(intensity, 0.55);
    else if (g.bpm && g.bpm >= 124 && style !== 'mellow') intensity = Math.min(1, intensity + 0.05);
    var tier = intensity < 0.3 ? 1 : intensity < 0.55 ? 2 : intensity < 0.8 ? 3 : 4;
    if (opts.still) { tier = 1; intensity = Math.min(intensity, 0.25); }
    return { style: style, intensity: intensity, tier: tier, still: !!opts.still, drop: opts.still ? 0 : g.drop || 0, playing: true, mellow: style === 'mellow' };
  }

  // ---------------------------------------------------------------- dance personalities
  var PERSONALITIES = [
    { id: 'shy', label: 'Shy', energy: 1, silly: 1, hint: 'Nods along, a sway at most.' },
    { id: 'chill', label: 'Chill', energy: 2, silly: 2, hint: 'Small, easy moves.' },
    { id: 'groovy', label: 'Groovy', energy: 3, silly: 3, hint: 'Into the music.' },
    { id: 'party', label: 'Party animal', energy: 5, silly: 3, hint: 'Big moves, first on the floor.' },
    { id: 'showoff', label: 'Show-off', energy: 4, silly: 5, hint: 'The silly moves: sprinkler, floss, the moonwalk.' }
  ];
  var AUTO_PICK = ['chill', 'groovy', 'groovy', 'party', 'showoff', 'chill', 'groovy', 'shy', 'party', 'groovy'];
  function personalitySpec(id) { for (var i = 0; i < PERSONALITIES.length; i++) if (PERSONALITIES[i].id === id) return PERSONALITIES[i]; return null; }
  /** A dancer's way: { preset, energy 1..5, silly 1..5, fav (a move id or null) }. saved = appearance.dance
   *  ({ personality: 'auto' | id, favorite: 'auto' | move id }); host = the Host-Caster host ({energy, humor}) for a
   *  host on 'auto'. */
  function personality(id, saved, host, moveIds) {
    saved = saved && typeof saved === 'object' ? saved : {};
    var p = personalitySpec(saved.personality);
    var out;
    if (p) out = { preset: p.id, energy: p.energy, silly: p.silly };
    else if (host) out = { preset: 'auto', energy: Math.round(num(host.energy, 1, 5, 3)), silly: Math.round(num(host.humor, 1, 5, 3)) };
    else { var q = personalitySpec(AUTO_PICK[hash('dance:' + id) % AUTO_PICK.length]); out = { preset: 'auto', energy: q.energy, silly: q.silly }; }
    out.fav = typeof saved.favorite === 'string' && saved.favorite !== 'auto' && (!moveIds || moveIds.indexOf(saved.favorite) >= 0) ? saved.favorite : null;
    if (!out.fav && moveIds && moveIds.length) {
      // an auto favourite, from the id: a move that suits the dancer's energy (chosen among the ones it may do)
      out.autoFav = moveIds[hash('fav:' + id) % moveIds.length];
    }
    return out;
  }
  // ---------------------------------------------------------------- how much the office dances (Office life setting)
  // radio.dancing: 'off' (nobody), 'sometimes' (Now and then, the default: dancing is one idle activity among the others,
  // now and then, for a song or less, a cooldown of minutes after; at most about 1 in 5 of the free people at once, more
  // only for a moment on a drop; the circle rarely; a nod or a foot tap in between as the background), 'party' (the club).
  var DANCE_MODES = {
    off: { id: 'off', on: false },
    sometimes: { id: 'sometimes', on: true, party: false, sessionS: [50, 140], coolS: [180, 360], cap: 0.2, background: 0.3,
      dropShare: 0.4, circleS: [600, 900], circleFirstS: [300, 600], circleMax: 4 },
    party: { id: 'party', on: true, party: true, circleS: [120, 240], circleFirstS: [40, 100], circleMax: 7 }
  };
  function danceMode(id) { return DANCE_MODES[id] || DANCE_MODES.sometimes; }
  /** At most this many free people dancing at once (Now and then): about 1 in 5, at least one. */
  function danceCap(mode, nFree) { var m = danceMode(mode); return m.party ? Infinity : m.on ? Math.max(1, Math.round(nFree * m.cap)) : 0; }
  /** The chance an idle person picks dancing when it picks its next idle activity (Now and then): by its energy and
   *  the music's (mellow and quiet music: less). */
  function sessionChance(p, lv) {
    if (!lv || !lv.playing || lv.still) return 0;
    var e = [0, 0.22, 0.36, 0.5, 0.64, 0.78][p.energy] || 0.5;
    return Math.max(0, Math.min(1, e * (0.55 + 0.6 * lv.intensity)));
  }
  /** How likely a free dancer is up for dancing in a phrase (0..1). */
  function danciness(p, lv) {
    if (!lv || !lv.playing) return 0;
    var base = [0, 0.22, 0.42, 0.6, 0.78, 0.92][p.energy] || 0.5;
    return Math.max(0, Math.min(1, base * (0.55 + lv.intensity * 0.6)));
  }

  /** The move for one dancer in one phrase: deterministic for (dancer, phrase), so every frame (and every tab with
   *  the same music) agrees. moves = the library (radio-moves.js MOVES); opts: { seated, standingOnly, still,
   *  avoid: id }. Returns a move or null (nothing fits). */
  function pickMove(moves, p, lv, dancerId, phrase, opts) {
    opts = opts || {};
    if (!lv || !lv.playing) return null;
    var tierCap = Math.max(1, Math.min(4, lv.tier + (p.energy >= 4 ? 1 : 0) - (p.energy <= 1 ? 2 : p.energy === 2 ? 1 : 0)));
    if (lv.still) tierCap = 1;
    var style = lv.style;
    var list = [], total = 0;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      if (m.special) continue;                                    // the drop jump, the circle's spotlight: asked for by name
      if (opts.seated ? m.seated === 'no' : m.seated === 'only') continue;
      if (lv.still && !m.still) continue;
      if (m.tier > tierCap) continue;
      if (m.styles.indexOf(style) < 0 && m.styles.indexOf('any') < 0) continue;
      if (m.silly && p.silly < 3) continue;
      var w = m.weight || 1;
      if (m.silly) w *= p.silly >= 5 ? 2.2 : p.silly >= 4 ? 1.4 : 0.6;
      if (m.id === p.fav) w *= 4; else if (m.id === p.autoFav) w *= 1.8;
      w *= 1 + Math.max(0, 1.5 - Math.abs(m.tier - tierCap)) * 0.5;  // moves near the dancer's top size
      if (m.id === opts.avoid) w *= 0.25;
      list.push([m, w]); total += w;
    }
    if (!list.length) return null;
    var r = (hash(dancerId + '|' + phrase + '|' + style) % 100000) / 100000 * total;
    for (var j = 0; j < list.length; j++) { r -= list[j][1]; if (r <= 0) return list[j][0]; }
    return list[list.length - 1][0];
  }
  /** Phrase length in beats for a dancer (how often it changes moves): 8 or 16 beats. */
  function phraseBeats(p, dancerId) { return (hash('phrase:' + dancerId) % 3 === 0 || p.energy <= 2) ? 16 : 8; }

  return {
    normStatus: normStatus, normGroove: normGroove, presence: presence, lineupDiff: lineupDiff, clipLine: clipLine,
    styleOfGenre: styleOfGenre, GrooveClock: GrooveClock, level: level,
    PERSONALITIES: PERSONALITIES, personality: personality, personalitySpec: personalitySpec, danciness: danciness,
    DANCE_MODES: DANCE_MODES, danceMode: danceMode, danceCap: danceCap, sessionChance: sessionChance,
    pickMove: pickMove, phraseBeats: phraseBeats, hash: hash, hostColor: hostColor, STYLES: STYLES, MAX_HOSTS: MAX_HOSTS,
    _consts: { EASE_MS: EASE_MS, STALE_MS: STALE_MS, DEFAULT_BPM: DEFAULT_BPM, TEXT_MAX: TEXT_MAX }
  };
});
