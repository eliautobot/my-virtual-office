// Hand-built stack model (v0.16 modules): the Radio Studio. See stack/README.md and app/radio/radio-studio.js (the
// classic art, the same plan: FURNITURE_MANIFEST.radioStudio). Built at rotation 0 in the piece's own space: origin =
// the plan's top-left, x right, y south (the room), z up; the hosts sit behind the desk facing +y.
//
// The piece's own model is the still part (backdrop with its foam, the ON AIR box, the floor speakers' cabinets, the
// console desk with the mixer and the ticker's panel on its front, the four boom mics). What moves with the music
// rides on it as extra stacks of the same item (same id: it picks and selects as one piece), pushed through the scene's
// S.extraFor hook: the rug, the ON AIR light, the speakers' cones (pushed forward on the kick), the two platters (turned
// at the tempo), the VU meters, the now-playing ticker, the DJ headphones on the desk at an empty seat, the spot lenses
// lit in the mood colour and the floor pools sweeping on the beat (radio/radio-office.js: VORadioOffice.studioLive()).
(function () {
    'use strict';
    var S = window.VOStack;
    if (!S || !S.def) return;
    var C = S.color, MAT = S.MAT;
    function tone(c, k) { return C.tone(c, k); }

    var K = {
        frame: '#2f313b', foam: '#46405c', foamLo: '#383349', foamHi: '#5a5374', back: '#3a3b44', backHi: '#4a4b55',
        top: '#4b4754', edge: '#6b4f43', front: '#35323d', cloth: '#2b2932', spk: '#2a2a31', spkHi: '#3d3d47', cone: '#16161b',
        rim: '#55555f', metal: '#9aa3ad', mic: '#22252b', micHi: '#5f6670', mixer: '#25272d', rug: '#2e3140', rugEdge: '#b03a3a'
    };
    var SEAT_X = [40, 74, 126, 160], MIC_DX = 8;

    // A disc facing +y (axis along y), centred on (cx, cz), radius r, y0 .. y0 + d. col: colour or fn(dx, dz, rho).
    function discY(m, cx, cz, y0, d, r, col, mat) {
        var R = Math.ceil(r);
        for (var iz = -R; iz < R; iz++) for (var ix = -R; ix < R; ix++) {
            var dx = ix + 0.5, dz = iz + 0.5, rho = Math.sqrt(dx * dx + dz * dz);
            if (rho > r) continue;
            var c = typeof col === 'function' ? col(dx, dz, rho) : col;
            if (c == null) continue;
            for (var k = 0; k < d; k++) m.set(cx + ix, y0 + k, cz + iz, c, mat);
        }
        return m;
    }

    function buildStudio() {
        var m = S.model(0, 0, 200, 74, 66);
        // ---- the backdrop: a framed panel of foam wedges (a basket weave of 10 px tiles) on the room side
        m.box(8, 0, 0, 184, 5, 54, K.frame);
        m.box(11, 4, 3, 178, 2, 48, function (x, y, z) {
            var tx = Math.floor((x - 11) / 10), tz = Math.floor((z - 3) / 10), vert = (tx + tz) % 2 === 0;
            var u = (x - 11) % 10, w = (z - 3) % 10;
            if (vert ? u === 0 : w === 9) return K.foamHi;
            return (vert ? u % 3 === 1 : w % 3 === 1) ? K.foamLo : K.foam;
        }, MAT.SOFT);
        // the wedges stand a voxel proud: their ridges
        m.box(11, 6, 3, 178, 1, 48, function (x, y, z) {
            var tx = Math.floor((x - 11) / 10), tz = Math.floor((z - 3) / 10), vert = (tx + tz) % 2 === 0;
            var u = (x - 11) % 10, w = (z - 3) % 10;
            return (vert ? u % 3 === 2 : w % 3 === 2) ? K.foam : null;
        }, MAT.SOFT);
        // the back: plain panel with struts
        m.paint(8, 0, 0, 184, 2, 54, K.back);
        [28, 74, 120, 166].forEach(function (x) { m.box(x, -1, 2, 2, 1, 50, K.backHi); });
        // two little spots on the top corners (the beams' sources), looking into the room
        [14, 186].forEach(function (x) {
            m.box(x - 2, 1, 54, 5, 4, 3, '#1c1d23');
            discY(m, x + 0.5, 55.5, 5, 2, 1.6, '#cfd8dc', MAT.EMIT);
        });
        // ---- the ON AIR box on top of the backdrop, on a bracket
        m.box(98, 1, 54, 4, 3, 2, '#5a5d66');
        m.rbox(80, 0, 56, 40, 5, 10, 1, '#1d1e24');
        // ---- the floor speakers: cabinets with their cones' rims (the cones are extras)
        [0, 184].forEach(function (x0) {
            m.rbox(x0, 8, 0, 16, 12, 31, 1, function (x, y, z) { return z >= 30 ? K.spkHi : K.spk; });   // 1.1 m
            m.box(x0 + 1, 8, 0, 14, 12, 2, '#1b1b20');                                       // plinth
            discY(m, x0 + 8, 12, 19, 2, 6.2, K.rim);
            discY(m, x0 + 8, 12, 19, 2, 5.2, K.cone);
            discY(m, x0 + 8, 24, 19, 2, 3.2, K.rim);
            discY(m, x0 + 8, 24, 19, 2, 2.2, K.cone);
            m.box(x0 + 7, 20, 3, 2, 1, 1, '#4fc3f7', MAT.EMIT);                               // power LED
        });
        // ---- the console desk: closed front with a speaker cloth and an LED strip, the knee space behind
        m.box(22, 69, 2, 156, 2, 14, function (x, y, z) { return (x - 22) % 4 === 0 ? K.cloth : K.front; }, MAT.SOFT);
        m.box(22, 69, 0, 156, 2, 2, '#1f1d24');
        m.box(23, 70, 14, 154, 1, 1, '#b71c1c', MAT.EMIT);
        // the ticker's dark LED panel across the middle of the front (the lit text, or the word RADIO, is an extra)
        m.box(48, 70, 3, 104, 2, 10, '#0e0f13');
        m.paint(49, 71, 4, 102, 1, 8, '#16171d');
        m.box(22, 45, 0, 2, 26, 16, K.front); m.box(176, 45, 0, 2, 26, 16, K.front);           // ends
        m.box(22, 45, 12, 156, 2, 4, K.front);                                                  // back rail under the top
        m.rbox(22, 45, 16, 156, 26, 5, 1, function (x, y, z) { return y >= 69 ? K.edge : C.hash(x, y, z) > 0.85 ? tone(K.top, 1.06) : K.top; });
        // the console on the top: plinths of the two turntables, the mixer between them
        m.box(84, 48, 21, 32, 17, 2, K.mixer);
        m.paint(84, 48, 22, 32, 1, 1, '#353841');
        m.box(85, 49, 23, 12, 14, 1, '#3d4049');                                               // left plinth (the platter is an extra)
        m.box(103, 49, 23, 12, 14, 1, '#3d4049');                                              // right plinth
        m.box(97, 50, 23, 6, 13, 1, '#2c2f36');                                                // mixer strip
        m.box(98, 58, 24, 1, 2, 1, '#cfd8dc', MAT.SHINY); m.box(101, 56, 24, 1, 2, 1, '#cfd8dc', MAT.SHINY);  // faders
        m.box(99, 61, 24, 2, 1, 1, '#ffb300');                                                 // the crossfader
        // ---- the boom mics: a clamp on the desk's back edge, a post, the capsule at mouth height
        SEAT_X.forEach(function (sx) {
            var x = sx + MIC_DX;
            m.cyl(x + 0.5, 49.5, 21, 2.5, 2.5, 1, K.mic);                                     // the stand's foot
            m.line([x + 0.5, 49.5, 21], [x + 0.5, 49.5, 31], 1, K.metal, MAT.SHINY);           // the post
            m.rbox(x - 1, 48, 31, 4, 4, 6, 1, K.mic);                                         // the capsule
            m.box(x - 1, 48, 36, 4, 4, 1, K.micHi);
            m.paint(x, 51, 32, 2, 1, 4, K.micHi);
        });
        return m;
    }

    // ---------- the live extras ----------
    function rug() {
        var m = S.model(4, 2, 196, 72, 1);
        m.box(4, 2, 0, 192, 68, 1, function (x, y) {
            var e = x === 7 || x === 192 || y === 5 || y === 66;
            return e && x >= 7 && x <= 192 && y >= 5 && y <= 66 ? K.rugEdge : (y % 4 === 0 ? tone(K.rug, 1.05) : K.rug);
        }, MAT.SOFT);
        return m;
    }
    function signFace(on) {
        var m = S.model(80, 4, 120, 7, 66, 56);
        m.box(82, 5, 58, 36, 1, 6, on ? '#ff3b30' : '#4a1d1d', on ? MAT.EMIT : MAT.SOLID);
        var w = S.textWidth('ON AIR', 1);
        m.text('ON AIR', 100 - Math.round(w / 2), 6, 57, 'south', on ? '#fff4f2' : '#7a3a3a', { depth: 1, mat: on ? MAT.EMIT : MAT.SOLID });
        return m;
    }
    function cone(r) {   // a woofer / tweeter cone, centred on the origin, facing +y (pushed forward on the kick)
        var m = S.model(-r - 1, 0, r + 1, 2, r + 1, -r - 1);
        discY(m, 0, 0, 0, 1, r, function (dx, dz, rho) { return rho < r * 0.35 ? '#3a3a45' : rho < r * 0.7 ? '#2b2b33' : '#20202a'; }, MAT.SHINY);
        return m;
    }
    function platter() {   // a turntable platter with its record, label and a marker (the sprite turns at the tempo)
        var m = S.model(-6, -6, 6, 6, 2);
        m.cyl(0, 0, 0, 5.5, 5.5, 1, '#1a1a1f');
        m.cyl(0, 0, 1, 5, 5, 1, '#0d0d10', MAT.SHINY);
        m.cyl(0, 0, 1, 1.5, 1.5, 1, '#e53935');
        m.box(3, -1, 1, 2, 1, 1, '#fafafa');
        return m;
    }
    function vu(level) {   // one LED column of 5 (green, amber, red), `level` lit
        var m = S.model(0, 0, 1, 2, 6);
        for (var k = 0; k < 5; k++) {
            var on = k < level, col = !on ? '#1a1c20' : k >= 4 ? '#ff5252' : k >= 3 ? '#ffca28' : '#66bb6a';
            m.box(0, 0, k, 1, 2, 1, col, on ? MAT.EMIT : MAT.SOLID);
        }
        return m;
    }
    function tickerMesh(text, playing) {
        var m = S.model(0, 0, 100, 1, 7);
        m.text(text, 0, 0, 0, 'south', playing ? '#ffb74d' : '#8a7058', { depth: 1, mat: MAT.EMIT });
        return m;
    }
    function radioLabel(on) {
        var m = S.model(0, 0, 32, 1, 7);
        m.text('RADIO', 16 - Math.round(S.textWidth('RADIO', 1) / 2), 0, 0, 'south', on ? '#ffccbc' : '#8d6e63', { depth: 1, mat: MAT.EMIT });
        return m;
    }
    function phones() {   // DJ headphones lying on the desk
        var m = S.model(-8, -3, 8, 3, 3);
        m.box(-5, -2, 1, 10, 1, 1, '#1f1f25'); m.box(-6, -1, 1, 1, 2, 1, '#1f1f25'); m.box(5, -1, 1, 1, 2, 1, '#1f1f25');
        m.rbox(-8, -1, 0, 3, 4, 2, 1, '#e53935'); m.rbox(5, -1, 0, 3, 4, 2, 1, '#e53935');
        return m;
    }
    function lens() {   // the spot's lens lit in the mood colour (tinted per sprite)
        var m = S.model(-3, 0, 3, 2, 4);
        discY(m, 0.5, 2, 0, 1, 1.7, '#ffffff', MAT.EMIT);
        return m;
    }
    function pool() {
        var m = S.model(-26, -16, 26, 16, 1);
        m.cyl(0, 0, 0, 25, 15, 1, '#ffffff', MAT.EMIT);
        return m;
    }

    function hexOf(css) {   // 'rgba(r,g,b,a)' or '#rrggbb' -> the renderer's colour
        var m = /rgba?\(([^)]*)\)/.exec(String(css || ''));
        if (!m) return C.rgb(String(css || '#ffffff'));
        return C.rgb('#' + m[1].split(',').slice(0, 3).map(function (v) { return ('0' + ((+v | 0) & 255).toString(16)).slice(-2); }).join(''));
    }
    var T_TICK = 0;
    function studioExtras(item, i, spec, out, t) {
        if (!S.mesh || !spec || !spec.mesh) return;
        var turn = spec.turn || 0, c = Math.cos(turn), s = Math.sin(turn);
        var put = function (key, build, lx, ly, z, o) {
            var mesh = S.mesh('studio|' + key, build, o && o.pool);
            if (!mesh || !mesh.alive) return null;
            var sp = { mesh: mesh, x: spec.x + lx * c - ly * s, y: spec.y + lx * s + ly * c, z: (spec.z || 0) + (z || 0), turn: turn + ((o && o.spin) || 0), id: spec.id, screen: 0 };
            if (spec.tint) { sp.tint = spec.tint; sp.tintAmt = spec.tintAmt; }
            if (spec.alpha != null) sp.alpha = spec.alpha;
            if (o && o.shadow === false) sp.shadow = false;
            if (o && o.alpha != null) sp.alpha = (sp.alpha == null ? 1 : sp.alpha) * o.alpha;
            if (o && o.tint) { sp.tint = o.tint; sp.tintAmt = o.tintAmt; }
            out.push(sp);
            return sp;
        };
        var live = window.VORadioOffice && typeof window.VORadioOffice.studioLive === 'function' ? window.VORadioOffice.studioLive(item) : null;
        var playing = !!(live && live.playing), pump = live ? live.pump || 0 : 0;
        put('rug', rug, 0, 0, 0, { shadow: false });
        put('sign|' + (live && live.onAir ? 1 : 0), function () { return signFace(!!(live && live.onAir)); }, 0, 0, 0);
        // the cones: forward on the kick (a fraction of a pixel to 1.5 px)
        [8, 192].forEach(function (x) {
            put('woofer', function () { return cone(5.2); }, x, 19.6 + pump * 1.5, 12);
            put('tweeter', function () { return cone(2.2); }, x, 19.6 + pump * 0.7, 24);
        });
        // the platters: one turn every two beats while music plays
        var spin = live && live.spin != null ? live.spin * Math.PI * 2 : 0;
        put('platter', platter, 91, 56, 24, { spin: spin });
        put('platter', platter, 109, 56, 24, { spin: spin + 1.1 });
        // the VU meters
        var lv = live && live.vu ? live.vu : [0, 0];
        put('vu|' + Math.round(lv[0] * 5), function () { return vu(Math.round(lv[0] * 5)); }, 99, 49, 24, { pool: 'dynamic' });
        put('vu|' + Math.round(lv[1] * 5), function () { return vu(Math.round(lv[1] * 5)); }, 101, 49, 24, { pool: 'dynamic' });
        // the ticker across the desk's front: 16 characters of the title scrolling (a character at a time; the panel is
        // 104 wide), the station's name when quiet, the word RADIO when there is nothing to show
        var text = live ? live.ticker || '' : '';
        if (text) {
            var loop = text + '   ', n = loop.length, off = playing && !live.still ? Math.floor((live.scroll || 0) / 6) % n : 0;
            var win = (playing && !live.still) || text.length > 16 ? (loop + loop).slice(off, off + 16) : text;
            var lx = win === text ? 100 - Math.round(S.textWidth(text, 1) / 2) : 52;
            put('ticker|' + (playing ? 1 : 0) + '|' + win, function () { return tickerMesh(win, playing); }, lx, 72, 5, { pool: 'dynamic' });
        } else put('label|' + (playing ? 1 : 0), function () { return radioLabel(playing); }, 84, 72, 5);
        // the DJ headphones on the desk at the empty seats
        var taken = live ? live.taken : null;
        SEAT_X.forEach(function (x, k) { if (!taken || !taken[k]) put('phones', phones, x - 4, 54, 21); });
        // light. A see-through cone would come out of the stack renderer as a dithered tent, so in 3D the "beams" are
        // the two spot lenses lit in the mood colour plus their floor pools sweeping on the beat (the same beamAngle
        // the 2D beams use). Never with reduced motion or Calm (studioLive() turns beams off then; pools stay still).
        var sweep = [0, 0];
        if (live && live.beams) {
            [[14, 0], [186, 1]].forEach(function (b) {
                put('lens', lens, b[0], 6.4, 53.5, { shadow: false, tint: hexOf(live.beamColors[b[1]]), tintAmt: 0.9 });
                sweep[b[1]] = Math.sin(live.beamAngle[b[1]] || 0) * 22;
            });
        }
        if (live && live.pools) {
            [[66, 0], [134, 1]].forEach(function (p) {
                put('pool', pool, p[0] + sweep[p[1]], 96, 0, { pool: 'dynamic', shadow: false, alpha: Math.max(0.05, Math.min(0.24, (live.poolAlpha || 0.1) * 1.4)), tint: C.rgb(live.colors[p[1]]), tintAmt: 0.95 });
            });
        }
        T_TICK = t;
    }
    // Chain onto S.extraFor (whatever else uses it keeps working); re-checked from the piece's animate, which the scene
    // calls just before S.extraFor for the same item.
    var hookTries = 0;
    function ensureHook() {
        if (S.extraFor && S.extraFor.__radioStudio) return;
        if (hookTries++ > 20) return;
        var prev = S.extraFor;
        var hook = function (item, i, spec, out, t) {
            if (typeof prev === 'function') prev.apply(this, arguments);
            if (item && item.type === 'radioStudio') studioExtras(item, i, spec, out, t);
        };
        hook.__radioStudio = true;
        S.extraFor = hook;
    }
    ensureHook();
    S.radioStudioExtras = studioExtras;   // (gallery / tests)
    S.def('radioStudio', buildStudio, null, { animate: function () { ensureHook(); } });
})();
