/* The Radio Studio module (v0.16): the piece's geometry, its four seats and its classic art.

   One big radio host desk for up to four hosts, facing the room: a curved console desk with a DJ mixer and two
   turntables in the middle and a now-playing ticker across its front, four boom microphones, DJ headphones, a
   backdrop of acoustic foam with an ON AIR light on top, a floor speaker at each end and a rug. Placed from Edit office > Modules (one per
   office), turned like the other pieces (the classic redraws every turn with the office's 3/4 camera; the 3D model is
   stack/models/models-studio.js). Its manifest entry (FURNITURE_MANIFEST.radioStudio) is in game.js; this file has
   what the classic needs: the seats (the meeting table's far-side seat geometry, so a host sits at the desk exactly
   like at a table), the art, and the live parts that follow the music (radio-office.js: VORadioOffice.studioLive()).

   Loaded before game.js: the functions read game.js's globals when they run. */
(function () {
  'use strict';

  // ---------------------------------------------------------------- geometry (rotation 0, the piece's own space)
  // origin = the plan's top-left (like the meeting table); x right, y south (toward the room), the hosts face south
  var STUDIO = window.RADIO_STUDIO = {
    W: 200, D: 72,
    plan: {
      rug: [4, 2, 192, 34], backdrop: [8, 0, 184, 6], sign: [80, 1, 40, 4], spkL: [0, 8, 16, 12], spkR: [184, 8, 16, 12],
      top: [22, 45, 156, 26], console: [84, 48, 32, 17]
    },
    backH: 54, signZ: 54, signH: 10, spkH: 31, topZ: 16, topH: 5,
    seatX: [40, 74, 126, 160],          // the four seats along the desk
    seatOrder: [1, 2, 0, 3],            // line-up position -> seat: the lead right by the console, then out from it
    micDx: 8, micH: 16, micY: 49,       // a mic stand per seat on the desk, at the image right of the host's head (rotation 0)
    tickerW: 104
  };
  var C = {
    frame: '#2f313b', foam: '#46405c', foamHi: '#5a5374', foamLo: '#383349', back: '#3a3b44', backHi: '#4a4b55',
    deskTop: '#4b4754', deskEdge: '#6b4f43', deskFront: '#35323d', deskLed: '#e53935', spk: '#2a2a31', spkHi: '#3d3d47',
    cone: '#16161b', coneRim: '#55555f', rug: '#2e3140', rugEdge: '#b03a3a', metal: '#9aa3ad', mic: '#22252b', micHi: '#5f6670',
    platter: '#1a1a1f', vinyl: '#0d0d10', label: '#e53935', mixer: '#2c2f36', fader: '#cfd8dc', signOff: '#4a1d1d', signOn: '#ff3b30'
  };

  // ---------------------------------------------------------------- seats
  function deskT(item) {
    var rot = item.rotation || 0, pl = _projTurn(STUDIO.plan.top, rot);
    return { x: item.x + pl[0], y: item.y + pl[1] - 22, w: pl[2], h: pl[3] + 18, rot: rot, pl: pl };
  }
  /** The four seats of a studio in world coordinates, in the meeting table's seat format: x/y = where the host stops
   *  (behind the chair), hx/hy = the hips, kind 'top' (behind the desk facing the room, rotation 0) | 'near' (180,
   *  the back to the room) | 'left' | 'right' (90 / 270, in profile), cut = the desk top in front of the hips, i =
   *  the seat (0..3 along the desk). */
  function seats(item) {
    var L = FURNITURE_MANIFEST.meetingTable.seatLayout, rot = item.rotation || 0, t = deskT(item), out = [];
    STUDIO.seatX.forEach(function (lx, i) {
      var q = _rotXY(lx, 30, rot), wx = Math.round(item.x + q[0]), wy = Math.round(item.y + q[1]), s;
      if (rot === 180) { var hy = t.y + t.h + L.near.hip; s = { x: wx, y: hy + L.near.stop, hx: wx, hy: hy, kind: 'near', cut: null }; }
      else if (rot === 90 || rot === 270) {
        var right = rot === 90, ex = right ? t.x + t.w + L.end.out : t.x - L.end.out;
        s = { x: ex, y: wy + L.end.stop, hx: ex, hy: wy, kind: right ? 'right' : 'left', cut: [t.x - ex, L.end.cutY, t.w, L.end.cutH] };
      } else {
        var sy = t.y + L.top.dy;
        s = { x: wx, y: sy, hx: wx, hy: t.y + L.top.hip, kind: 'top', cut: [t.x - L.top.cutPad - wx, t.y - sy, t.w + 2 * L.top.cutPad, L.top.cutH] };
      }
      s.i = i; s.item = item; s.approach = approach(item, s, lx);
      out.push(s);
    });
    return out;
  }
  // The way to a seat (the seats are inside the piece's footprint, the hosts' area): from the door, free floor at the
  // nearer desk end below its speaker, along the lane (between the speakers and the desk, inside the hosts' area) to the
  // seat's line, then to the seat. Leaving: the reverse. World points, for the piece's turn.
  var LANE_Y = 33, DOOR_X = [8, 192];
  function approach(item, s, lx) {
    var rot = item.rotation || 0, at = function (x, y) { var q = _rotXY(x, y, rot); return { x: Math.round(item.x + q[0]), y: Math.round(item.y + q[1]) }; };
    var door = at(lx < STUDIO.W / 2 ? DOOR_X[0] : DOOR_X[1], LANE_Y), on = at(lx, LANE_Y);
    var across = rot === 90 || rot === 270;   // the lane runs up and down the screen: the seat's line is its y
    return { door: door, lane: across ? { x: on.x, y: s.y } : { x: s.x, y: on.y } };
  }
  var memo = { list: null, n: -1, key: '', items: [], seats: [] };
  /** Every studio seat in the office (one studio per office, but a hand-made layout may hold more). */
  function seatsNow() {
    var list = (typeof officeConfig !== 'undefined' && officeConfig && officeConfig.furniture) || [];
    if (memo.list !== list || memo.n !== list.length) {
      memo.list = list; memo.n = list.length; memo.key = null;
      memo.items = list.filter(function (f) { return f && f.type === 'radioStudio'; });
    }
    var key = memo.items.map(function (f) { return f.x + ',' + f.y + ',' + (f.rotation || 0); }).join(';');
    if (key !== memo.key) { memo.key = key; memo.seats = []; memo.items.forEach(function (f) { memo.seats = memo.seats.concat(seats(f)); }); }
    return memo.seats;
  }
  /** The seated pose for someone stopped on a studio seat (Agent._seatPose), or null. */
  function seatAt(x, y) {
    var list = seatsNow();
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (Math.abs(s.x - x) > 3 || Math.abs(s.y - y) > 3) continue;
      var near = s.kind === 'near', view = s.kind === 'top' ? 'down' : near ? 'up' : (s.kind === 'left' ? 'right' : 'left');
      return s.pose || (s.pose = { dx: s.hx - s.x, dy: s.hy - s.y - 1, view: view, kind: 'studio', item: s.item, seat: s.i,
        legs: s.kind === 'top' ? 'hidden' : near ? 'rear' : 'side', food: null, tagDy: near ? 9 : null, cut: s.cut, feet: 3,
        over: 'studioMic', mic: micAt(s.item, s.i),
        chair: s.kind === 'top' ? null : near ? { t: 'rear', x: s.hx - s.x, y: s.hy - s.y, tall: true } :
          { t: 'side', x: s.hx - s.x, y: s.hy - s.y, dir: view === 'left' ? -1 : 1 } });
    }
    return null;
  }
  /** The first studio in the office, or null. */
  function studioItem() { seatsNow(); return memo.items[0] || null; }

  // ---------------------------------------------------------------- the art
  // turned local point / rect (relative to the item origin)
  function P(x, y, rot) { return _rotXY(x, y, rot); }
  function R(r, rot) { return _projTurn(r, rot); }
  // which local face looks at the camera at this turn
  var FACE = { 0: 'S', 90: 'E', 180: 'N', 270: 'W' };

  /** A seat's microphone: its base on the desk top's back edge and where its head is (world), turned. */
  function micAt(item, i) {
    var rot = item.rotation || 0, lx = STUDIO.seatX[i] + STUDIO.micDx, ly = STUDIO.micY;
    var b = P(lx, ly, rot), arm = P(0, -6, rot);
    return { x: item.x + b[0], y: item.y + b[1], ax: arm[0], ay: arm[1], z: STUDIO.topZ + STUDIO.topH, h: STUDIO.micH, rot: rot };
  }
  // A boom mic standing on the desk top (world x/y of its base on the plan, z = the top): the post, an elbow toward the
  // host and the capsule with its pop filter ring.
  function drawMic(m, live) {
    var x = Math.round(m.x), base = Math.round(m.y - m.z), top = base - m.h;
    var dir = m.rot === 90 ? 1 : m.rot === 270 ? -1 : 0;           // in profile the capsule leans toward the host
    ctx.fillStyle = C.mic; ctx.fillRect(x - 2, base - 1, 5, 2);       // clamp on the desk edge
    ctx.fillStyle = C.metal; ctx.fillRect(x, top + 4, 1, m.h - 4);    // post
    ctx.fillStyle = '#c3cad2'; ctx.fillRect(x, top + 4, 1, 2);
    var cx = x + dir * 2;
    ctx.fillStyle = C.mic; ctx.fillRect(cx - 2, top - 1, 5, 6);       // capsule
    ctx.fillStyle = C.micHi; ctx.fillRect(cx - 1, top, 1, 4);
    ctx.fillStyle = '#121418'; ctx.fillRect(cx - 2, top + 5, 5, 1);
    if (live) { ctx.fillStyle = 'rgba(255,59,48,0.85)'; ctx.fillRect(cx + 1, top + 1, 1, 1); }  // the tally dot of the live mic
  }
  // DJ headphones lying on the desk top (an empty seat's): the band and two cups, flat on the plan.
  function drawPhonesFlat(x, y) {
    ctx.fillStyle = '#1f1f25'; ctx.fillRect(x - 5, y - 1, 10, 1); ctx.fillRect(x - 6, y, 1, 2); ctx.fillRect(x + 5, y, 1, 2);
    ctx.fillStyle = '#e53935'; ctx.fillRect(x - 7, y + 1, 3, 3); ctx.fillRect(x + 4, y + 1, 3, 3);
    ctx.fillStyle = '#2b2b33'; ctx.fillRect(x - 6, y + 2, 1, 1); ctx.fillRect(x + 5, y + 2, 1, 1);
  }

  // The rug in the hosts' half, under the chairs (flat, drawn first; the desk stands on the bare floor).
  function drawRug(rot) {
    var r = R(STUDIO.plan.rug, rot);
    ctx.fillStyle = C.rug; ctx.fillRect(r[0] + 2, r[1], r[2] - 4, r[3]); ctx.fillRect(r[0], r[1] + 2, r[2], r[3] - 4);
    ctx.fillStyle = C.rugEdge; ctx.fillRect(r[0] + 4, r[1] + 3, r[2] - 8, 1); ctx.fillRect(r[0] + 4, r[1] + r[3] - 4, r[2] - 8, 1);
    ctx.fillRect(r[0] + 3, r[1] + 4, 1, r[3] - 8); ctx.fillRect(r[0] + r[2] - 4, r[1] + 4, 1, r[3] - 8);
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    for (var k = r[1] + 6; k < r[1] + r[3] - 6; k += 4) ctx.fillRect(r[0] + 6, k, r[2] - 12, 1);
  }
  // The backdrop: foam wedges on the room side in a frame; plain panel at the back, its edge in profile.
  function drawBackdrop(rot, S) {
    var r = R(STUDIO.plan.backdrop, rot), face = FACE[rot], h = STUDIO.backH;
    var fy = _camBox(r[0], r[1], r[2], r[3], 0, h, C.frame, { front: face === 'S' ? C.foam : face === 'N' ? C.back : C.frame });
    if (face === 'S') {
      // foam: wedge tiles in a basket weave (dark/light stripes alternate per tile), inside a frame
      var x0 = r[0] + 3, x1 = r[0] + r[2] - 3, y0 = fy + 3, y1 = fy + h - 3, ts = 10;
      for (var ty = y0, row = 0; ty < y1; ty += ts, row++) {
        for (var tx = x0, col = 0; tx < x1; tx += ts, col++) {
          var w = Math.min(ts, x1 - tx), hh = Math.min(ts, y1 - ty), vert = (row + col) % 2 === 0;
          ctx.fillStyle = C.foamLo;
          if (vert) for (var k = 1; k < w; k += 3) ctx.fillRect(tx + k, ty, 1, hh);
          else for (var k2 = 1; k2 < hh; k2 += 3) ctx.fillRect(tx, ty + k2, w, 1);
          ctx.fillStyle = C.foamHi;
          if (vert) ctx.fillRect(tx, ty, 1, hh); else ctx.fillRect(tx, ty, w, 1);
        }
      }
      ctx.fillStyle = C.frame; ctx.fillRect(r[0], fy, 3, h); ctx.fillRect(r[0] + r[2] - 3, fy, 3, h); ctx.fillRect(r[0], fy, r[2], 3);
      // two little wall spots on the top corners (the lights' sources)
      ctx.fillStyle = '#1c1d23'; ctx.fillRect(r[0] + 6, fy - 2, 5, 4); ctx.fillRect(r[0] + r[2] - 11, fy - 2, 5, 4);
      ctx.fillStyle = '#6b7079'; ctx.fillRect(r[0] + 7, fy + 1, 3, 1); ctx.fillRect(r[0] + r[2] - 10, fy + 1, 3, 1);
    } else if (face === 'N') {
      ctx.fillStyle = C.backHi;
      for (var bx = r[0] + 20; bx < r[0] + r[2] - 4; bx += 46) ctx.fillRect(bx, fy + 2, 2, h - 4);   // struts
      ctx.fillRect(r[0] + 2, fy + Math.round(h / 2), r[2] - 4, 1);
    }
    return fy;
  }
  // The now-playing ticker's LED band, across the middle of the desk's front (r: the turned desk top, body: the front's
  // top edge on screen). On the desk, not the backdrop: the seated hosts' name tags would cover a band up there.
  function ticker(r, body) { var w = STUDIO.tickerW, x = Math.round(r[0] + (r[2] - w) / 2); return { x: x, y: body + 4, w: w, h: 8 }; }
  // The ON AIR sign on the backdrop's top (lit while a host talks: the live layer).
  function drawSign(rot, lit) {
    var r = R(STUDIO.plan.sign, rot), face = FACE[rot];
    var side = face === 'E' || face === 'W';
    var bx = side ? r[0] : r[0], bw = side ? r[2] : r[2], top = r[1] + r[3] - STUDIO.signZ - STUDIO.signH;
    ctx.fillStyle = '#1d1e24'; ctx.fillRect(bx, top, bw, STUDIO.signH);
    if (face === 'S') {
      ctx.fillStyle = lit ? C.signOn : C.signOff; ctx.fillRect(bx + 2, top + 2, bw - 4, STUDIO.signH - 4);
      _drawPixelText('ON AIR', bx + bw / 2, top + 3, lit ? '#fff4f2' : '#7a3a3a', 1, 'center');
      if (lit) { ctx.fillStyle = 'rgba(255,80,60,0.28)'; ctx.fillRect(bx - 2, top - 2, bw + 4, STUDIO.signH + 4); }
    } else if (side) {
      ctx.fillStyle = lit ? C.signOn : C.signOff; ctx.fillRect(bx + 1, top + 2, Math.max(1, bw - 2), STUDIO.signH - 4);
    } else {
      ctx.fillStyle = '#2a2b31'; ctx.fillRect(bx + 2, top + 2, bw - 4, STUDIO.signH - 4);
    }
    ctx.fillStyle = '#5a5d66'; ctx.fillRect(bx + Math.floor(bw / 2) - 1, top + STUDIO.signH, 2, 2);   // the bracket
  }
  // A floor speaker: the cabinet, its cones on the room side (the woofer's ring pushes out on the kick: pump 0..1).
  function drawSpeaker(rect, rot, pump) {
    var r = R(rect, rot), face = FACE[rot], h = STUDIO.spkH;
    var fy = _camBox(r[0], r[1], r[2], r[3], 0, h, C.spkHi, { front: C.spk });
    if (face === 'S') {
      var cx = r[0] + Math.floor(r[2] / 2), wy = fy + h - 12, ty = fy + 8;
      coneArt(cx, wy, 6, pump || 0); coneArt(cx, ty, 3, (pump || 0) * 0.5);
      ctx.fillStyle = '#4fc3f7'; ctx.fillRect(cx - 1, fy + h - 3, 2, 1);   // the power LED
      ctx.fillStyle = '#1b1b20'; ctx.fillRect(r[0] + 1, fy + h - 1, r[2] - 2, 1);
    } else if (face === 'N') {
      ctx.fillStyle = '#3a3a42'; ctx.fillRect(r[0] + 4, fy + h - 12, r[2] - 8, 6);   // the back plate
      ctx.fillStyle = '#9aa3ad'; ctx.fillRect(r[0] + 6, fy + h - 10, 2, 2);
    } else {
      ctx.fillStyle = '#34343c'; ctx.fillRect(r[0] + 1, fy + 3, r[2] - 2, 1); ctx.fillRect(r[0] + 1, fy + h - 4, r[2] - 2, 1);
    }
    return fy;
  }
  function coneArt(cx, cy, rad, pump) {
    var p = Math.round(pump * Math.max(1, rad / 3));
    ctx.fillStyle = C.coneRim; _pixelDisc(cx, cy, rad + 1);
    ctx.fillStyle = C.cone; _pixelDisc(cx, cy, rad + p * 0);
    ctx.fillStyle = '#2b2b33'; _pixelDisc(cx, cy, Math.max(1, rad - 2 + p));
    ctx.fillStyle = '#3a3a45'; _pixelDisc(cx, cy, Math.max(1, Math.round(rad / 3)));
    if (p > 0) { ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(cx - rad, cy - rad - 1, rad * 2 + 1, 1); }
  }
  // The console desk: front panel with its LED strip, the top, the mixer and turntables, the mics and headphones.
  function drawDesk(item, rot, live, taken) {
    var r = R(STUDIO.plan.top, rot), face = FACE[rot];
    // the body under the top (a closed front on the room side; the knee space on the hosts' side)
    var body = _camBox(r[0], r[1], r[2], r[3], 0, STUDIO.topZ, C.deskFront, { front: face === 'N' ? '#26242c' : C.deskFront, noTop: true });
    if (face === 'S') {
      ctx.fillStyle = '#2b2932'; for (var gx = r[0] + 6; gx < r[0] + r[2] - 4; gx += 4) ctx.fillRect(gx, body + 4, 1, STUDIO.topZ - 7);  // speaker cloth
      ctx.fillStyle = live && live.playing ? live.accent : '#5a2a2a';
      ctx.fillRect(r[0] + 3, body + 1, r[2] - 6, 1);                                                  // the LED strip
      // the ticker band: the title scrolling while music plays, the station's name when quiet, else the word RADIO
      var tk = ticker(r, body);
      ctx.fillStyle = '#0e0f13'; ctx.fillRect(tk.x - 1, tk.y - 1, tk.w + 2, tk.h + 2);
      ctx.fillStyle = '#16171d'; ctx.fillRect(tk.x, tk.y, tk.w, tk.h);
      if (live && live.ticker) tickerLive(tk, live);
      else _drawPixelText('RADIO', r[0] + Math.floor(r[2] / 2), tk.y + 2, live && live.playing ? '#ffccbc' : '#8d6e63', 1, 'center');
    } else if (face === 'N') {
      ctx.fillStyle = '#1c1b21'; ctx.fillRect(r[0] + 4, body + 2, r[2] - 8, STUDIO.topZ - 2);       // the knee space
      ctx.fillStyle = '#2d2b33'; ctx.fillRect(r[0] + 4, body + 2, r[2] - 8, 1);
    } else {
      ctx.fillStyle = '#2b2932'; ctx.fillRect(r[0] + 2, body + 3, Math.max(1, r[2] - 4), 1);
    }
    var fy = _camBox(r[0], r[1], r[2], r[3], STUDIO.topZ, STUDIO.topH, C.deskTop, { front: C.deskEdge });
    var lift = STUDIO.topZ + STUDIO.topH;
    // the console: mixer between two turntables, flat on the top (plan drawing, any turn)
    var c = R(STUDIO.plan.console, rot), cy0 = c[1] - lift;
    ctx.fillStyle = '#25272d'; ctx.fillRect(c[0], cy0, c[2], c[3]);
    ctx.fillStyle = '#353841'; ctx.fillRect(c[0], cy0, c[2], 1); ctx.fillRect(c[0], cy0, 1, c[3]);
    var wide = c[2] >= c[3];
    var tA = wide ? [c[0] + 8, cy0 + Math.floor(c[3] / 2)] : [c[0] + Math.floor(c[2] / 2), cy0 + 8];
    var tB = wide ? [c[0] + c[2] - 9, tA[1]] : [tA[0], cy0 + c[3] - 9];
    [tA, tB].forEach(function (p, k) { platterArt(p[0], p[1], live ? live.spin + k * 0.37 : null, live && live.playing); });
    // the mixer strip between them: faders and the VU meters
    var mx = wide ? c[0] + Math.floor(c[2] / 2) - 3 : c[0] + 3, my = wide ? cy0 + 2 : cy0 + Math.floor(c[3] / 2) - 3;
    var mw = wide ? 7 : c[2] - 6, mh = wide ? c[3] - 4 : 7;
    ctx.fillStyle = C.mixer; ctx.fillRect(mx, my, mw, mh);
    ctx.fillStyle = C.fader;
    if (wide) { ctx.fillRect(mx + 1, my + mh - 4, 2, 1); ctx.fillRect(mx + 4, my + mh - 6, 2, 1); }
    else { ctx.fillRect(mx + mw - 4, my + 1, 1, 2); ctx.fillRect(mx + mw - 6, my + 4, 1, 2); }
    vuArt(mx, my, wide, live);
    // headphones on the desk at the empty seats, the mics at every seat
    var list = seats(item);
    list.forEach(function (s, i) {
      if (!taken || !taken[i]) {
        var hp = P(STUDIO.seatX[i] - 4, STUDIO.plan.top[1] + 9, rot);
        drawPhonesFlat(Math.round(item.x + hp[0] - item.x), Math.round(item.y + hp[1] - lift - item.y));
      }
    });
    return fy;
  }
  function platterArt(cx, cy, spin, on) {
    ctx.fillStyle = '#3d4049'; _pixelDisc(cx, cy, 6);
    ctx.fillStyle = C.vinyl; _pixelDisc(cx, cy, 5);
    ctx.fillStyle = '#1e1e24'; ctx.fillRect(cx - 3, cy, 7, 1);           // a groove highlight
    ctx.fillStyle = C.label; ctx.fillRect(cx - 1, cy - 1, 3, 3);
    if (spin != null) {
      // the marker on the label edge goes round with the platter (radio-office.js: one turn per two beats)
      var a = spin * Math.PI * 2, mx = Math.round(cx + Math.cos(a) * 3.5), my = Math.round(cy + Math.sin(a) * 3.5);
      ctx.fillStyle = on ? '#fafafa' : '#9e9e9e'; ctx.fillRect(mx, my, 1, 1);
    } else { ctx.fillStyle = '#9e9e9e'; ctx.fillRect(cx + 3, cy, 1, 1); }
    ctx.fillStyle = '#8d939c'; ctx.fillRect(cx + 5, cy - 5, 1, 4); ctx.fillRect(cx + 4, cy - 1, 2, 1);   // the tone arm
  }
  // Two LED columns (left/right) on the mixer: green, amber, red from the music's level (live) or dark.
  function vuArt(mx, my, wide, live) {
    var n = 5;
    for (var ch = 0; ch < 2; ch++) {
      var lvl = live && live.playing ? live.vu[ch] : 0, lit = Math.round(lvl * n);
      for (var k = 0; k < n; k++) {
        var on = k < lit;
        ctx.fillStyle = !on ? '#1a1c20' : k >= n - 1 ? '#ff5252' : k >= n - 2 ? '#ffca28' : '#66bb6a';
        if (wide) ctx.fillRect(mx + 1 + ch * 4, my + 1 + (n - 1 - k) * 1, 1, 1);
        else ctx.fillRect(mx + 1 + (n - 1 - k), my + 1 + ch * 4, 1, 1);
      }
    }
  }
  // Chairs of the studio (from the art): the desk chair behind a host facing the room, side chairs in profile; the
  // chairs of the hosts with their backs to the room are drawn every frame (drawNearChairs).
  function drawChairs(item) {
    seats(item).forEach(function (s) {
      if (s.kind === 'top') _drawSeatChair(s.hx, s.hy, false, true);
      else if (s.kind === 'left' || s.kind === 'right') _drawSideChair(s.hx, s.hy, s.kind === 'left' ? 1 : -1);
    });
  }
  /** Chairs with their backs to the room (a studio turned 180): tucked when free, pulled out under a sitter. */
  function drawNearChairs(view) {
    var list = seatsNow();
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (s.kind !== 'near' || (view && !editMode && _offView(s.hx, s.hy, view))) continue;
      if (seatTaken(s)) _drawChairRearBack(s.hx, s.hy, false);
      else _drawTuckedChair(s.hx, s.hy - 14);
    }
  }
  function seatTaken(s) {
    var people = typeof _worldPeople === 'function' ? _worldPeople() : [];
    for (var i = 0; i < people.length; i++) {
      var a = people[i];
      if (a && Math.abs(a.x - s.x) <= 3 && Math.abs(a.y - s.y) <= 3 && Math.abs(a.targetX - a.x) <= (a.speed || 1) && Math.abs(a.targetY - a.y) <= (a.speed || 1)) return true;
    }
    return false;
  }

  /** The whole piece (drawFurnitureItem): back to front for its turn; the live parts with the music when not static. */
  function draw(item, staticOnly) {
    var rot = item.rotation || 0, face = FACE[rot];
    var live = !staticOnly && window.VORadioOffice && typeof window.VORadioOffice.studioLive === 'function' ? window.VORadioOffice.studioLive(item) : null;
    var taken = live ? live.taken : null;
    ctx.save(); ctx.translate(item.x, item.y);
    try {
      drawRug(rot);
      if (live && live.pools) pools(rot, live);
      // back to front by the turned plan's front edge: backdrop (+ sign), speakers, chairs, desk
      var parts = [
        { k: R(STUDIO.plan.backdrop, rot), fn: function () { drawBackdrop(rot, live); drawSign(rot, !!(live && live.onAir)); } },
        { k: R(STUDIO.plan.spkL, rot), fn: function () { drawSpeaker(STUDIO.plan.spkL, rot, live ? live.pump : 0); } },
        { k: R(STUDIO.plan.spkR, rot), fn: function () { drawSpeaker(STUDIO.plan.spkR, rot, live ? live.pump : 0); } },
        { k: rot === 180 ? null : [0, (rot === 0 ? STUDIO.plan.top[1] - 2 : 0), 0, 0], chairs: true, fn: function () { ctx.save(); ctx.translate(-item.x, -item.y); try { drawChairs(item); } finally { ctx.restore(); } } },
        { k: R(STUDIO.plan.top, rot), fn: function () { drawDesk(item, rot, live, taken); } }
      ];
      parts.forEach(function (p) { p.y = p.k ? p.k[1] + p.k[3] : -1; });
      // the chairs of a turned studio sit beside the desk: right before it (its top covers their seats)
      if (rot === 90 || rot === 270) parts[3].y = parts[4].y - 0.5;
      parts.sort(function (a, b) { return a.y - b.y; });
      parts.forEach(function (p) { p.fn(); });
      // the mics stand on the desk's back edge: last (their capsules over the desk top)
      for (var i = 0; i < 4; i++) {
        ctx.save(); ctx.translate(-item.x, -item.y);
        try { drawMic(micAt(item, i), !!(live && live.talkingSeat === i)); } finally { ctx.restore(); }
      }
      if (live && live.beams) beams(rot, live);
    } finally { ctx.restore(); }
  }
  // The now-playing ticker: the title and the artist scrolling on the LED band (the station's name when quiet).
  function tickerLive(tk, live) {
    var text = live.ticker || '';
    if (!text) return;
    ctx.save(); ctx.beginPath(); ctx.rect(tk.x + 1, tk.y, tk.w - 2, tk.h); ctx.clip();
    var w = _pixelTextWidth(text, 1) + 24, off = live.playing && !live.still ? Math.floor(live.scroll % w) : 0;
    var col = live.playing ? '#ffb74d' : '#8a7058';
    if (!live.playing || live.still) {   // still: centred when it fits, else from its start
      var tw = _pixelTextWidth(text, 1);
      _drawPixelText(text, tw <= tk.w - 6 ? tk.x + Math.round((tk.w - tw) / 2) : tk.x + 3, tk.y + 2, col, 1, 'left');
    } else for (var x = tk.x + 3 - off; x < tk.x + tk.w; x += w) _drawPixelText(text, x, tk.y + 2, col, 1, 'left');
    ctx.restore();
  }
  // Light: pools on the floor in front of the desk (the mood's colours) and, for dance music, two beams from the
  // backdrop's corner spots crossing over the floor. No sweeps, flashes or strobes with reduced motion or Calm mode.
  function pools(rot, live) {
    var front = R([30, 74, 140, 40], rot);
    ctx.save();
    ctx.globalAlpha = live.poolAlpha;
    ctx.fillStyle = live.colors[0];
    ctx.beginPath(); ctx.ellipse(front[0] + front[2] * 0.33, front[1] + front[3] * 0.45, Math.max(10, front[2] * 0.22), Math.max(8, front[3] * 0.3), 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = live.colors[1];
    ctx.beginPath(); ctx.ellipse(front[0] + front[2] * 0.67, front[1] + front[3] * 0.45, Math.max(10, front[2] * 0.22), Math.max(8, front[3] * 0.3), 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  function beams(rot, live) {
    if (FACE[rot] !== 'S') return;   // the spots point into the room: drawn when the studio faces it
    var r = R(STUDIO.plan.backdrop, rot), top = r[1] + r[3] - STUDIO.backH;
    var srcs = [[r[0] + 8, top + 1], [r[0] + r[2] - 8, top + 1]];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    srcs.forEach(function (s, k) {
      var a = live.beamAngle[k], len = 95, spread = 10;
      var tx = s[0] + Math.sin(a) * len, ty = s[1] + Math.cos(a) * len * 0.9;
      var g = ctx.createLinearGradient(s[0], s[1], tx, ty);
      g.addColorStop(0, live.beamColors[k]); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = live.beamAlpha;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(s[0] - 1, s[1]); ctx.lineTo(tx - spread, ty); ctx.lineTo(tx + spread, ty); ctx.lineTo(s[0] + 1, s[1]); ctx.closePath(); ctx.fill();
    });
    ctx.restore();
  }
  /** Over a seated host (Agent._drawSeatFront, seat.over 'studioMic'): its microphone, in front of the face. */
  function drawSeatFront(agent, seat) {
    if (!seat || !seat.mic) return;
    var live = window.VORadioOffice && typeof window.VORadioOffice.studioLive === 'function' ? window.VORadioOffice.studioLive(seat.item) : null;
    drawMic(seat.mic, !!(live && live.talkingSeat === seat.seat));
  }

  window.VORadioStudio = {
    STUDIO: STUDIO, seats: seats, seatsNow: seatsNow, seatAt: seatAt, studioItem: studioItem, draw: draw,
    drawNearChairs: drawNearChairs, drawSeatFront: drawSeatFront, micAt: micAt, deskT: deskT, ticker: ticker, approach: approach
  };
})();
