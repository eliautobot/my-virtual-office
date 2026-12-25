// Hand-built stack models (organization layer): the Branch Board and what a job leaves in the office. See
// stack/README.md for the conventions and office-life/teamwork.js for what stands where.
//
// The board: its frame is the piece's model; its face is a stack of its own (the classic drawing of game.js, one voxel
// per pixel), so a new number builds a thin panel and not the whole easel. Everything else is pushed by S.orgItems
// (called from stack-overlay.js) out of VOTeamwork.scene(): folders, trays, stamps, signs, the beads of a wait, huddle
// rings and the health plates by the signs. Each model carries a `form` for 3D High – Smooth (stack-forms.js: org).
(function () {
    'use strict';
    var S = window.VOStack;
    if (!S || !S.def) return;
    var C = S.color, MAT = S.MAT;
    function tone(c, k) { return C.tone(c, k); }
    // A 7x7 sign standing on a face looking +y, its lower left corner at (x, z), n voxels deep going back from y.
    function sign(m, name, x, y, z, color, n, mat) {
        var rows = window.ORG_GLYPHS && window.ORG_GLYPHS[name];
        for (var r = 0; rows && r < rows.length; r++) for (var c = 0; c < rows[r].length; c++) if (rows[r].charAt(c) === '#') for (var k = 0; k < (n || 1); k++) m.set(x + c, y - k, z + rows.length - 1 - r, color, mat);
    }
    // The same lying on a top face (read from the south).
    function signTop(m, name, x, y, z, color) {
        var rows = window.ORG_GLYPHS && window.ORG_GLYPHS[name];
        for (var r = 0; rows && r < rows.length; r++) for (var c = 0; c < rows[r].length; c++) if (rows[r].charAt(c) === '#') m.set(x + c, y + r, z, color);
    }

    // =====================================================================
    // BRANCH BOARD  board plan [0, 44, 60, 2] z 8..46, legs [0, 34, 60, 16] (or the screen's foot).
    // =====================================================================
    function tones(item) { return typeof _branchBoardTones === 'function' ? _branchBoardTones(item) : { frame: '#9eaab2', hi: '#cfd8dc', lo: '#7f8d95', leg: '#90a4ae', foot: '#78909c', back: '#b8c3c9', brace: '#a3afb6' }; }
    S.def('branchBoard', function (item) {
        var T = tones(item), look = item.variant || 'classic', screen = look === 'screen', m = S.model(-1, 33, 61, 52, 47);
        var metal = screen || (item.color || 'grey') === 'grey' ? MAT.SHINY : MAT.SOLID;
        if (screen) {
            m.rbox(2, 38, 0, 56, 12, 2, 1, T.foot, metal);
            m.box(26, 41, 2, 8, 4, 10, T.leg, metal);
        } else {
            [6, 53].forEach(function (x) {
                m.line([x, 46.5, 12], [x, 48.5, 2], 1.5, T.leg, metal);
                m.line([x, 44, 14], [x, 36, 2], 1.5, T.leg, metal);
                m.box(x - 2, 47, 0, 5, 3, 2, T.foot); m.box(x - 2, 34, 0, 5, 3, 2, T.foot);
            });
            m.box(8, 45, 5, 44, 2, 2, T.lo, metal);                                   // spreader bar
        }
        // the frame, standing 1 px proud of the face; the face itself is its own stack (S.extraFor below)
        m.box(0, 42, 8, 60, 6, 38, T.frame, metal);
        m.paint(0, 42, 45, 60, 6, 1, T.hi); m.paint(0, 42, 8, 60, 6, 1, T.lo);
        m.carve(2, 45, 10, 56, 3, 34);
        m.paint(2, 42, 10, 56, 2, 34, T.back);                                        // the plain back (seen at 180)
        m.paint(2, 42, 26, 56, 2, 2, T.brace);
        if (screen) { for (var v = 0; v < 4; v++) m.paint(20, 42, 34 + v * 2, 20, 2, 1, T.lo); }
        else {
            m.paint(20, 42, 10, 2, 2, 34, T.brace); m.paint(38, 42, 10, 2, 2, 34, T.brace);
            m.box(8, 47, 4, 44, 4, 2, T.lo, metal);                                   // the tray, low enough to keep the last row in view
            if (look === 'classic') [[14, '#d32f2f'], [22, '#1976d2'], [30, '#388e3c']].forEach(function (k) { m.box(k[0], 48, 6, 5, 2, 2, k[1]); });
            else { m.box(14, 48, 6, 7, 2, 2, '#fdf6df'); [26, 30, 34].forEach(function (x, i) { m.box(x, 48, 6, 2, 2, 2, ['#e53935', '#1e88e5', '#fdd835'][i]); }); }
        }
        return m;
    }, null);

    var DUSK = [38, 40, 62];
    // The face as the classic draws it: 56 x 34 px, two voxels deep (seen a little from the side a face needs its depth).
    var paper = null;
    function faceModel(info, look) {
        if (!paper) paper = document.createElement('canvas');
        paper.width = 56; paper.height = 34;
        var g = paper.getContext('2d', { willReadFrequently: true });
        S.withCtx(g, function () { _drawBranchBoardFace(0, 0, info, look); });
        var d = g.getImageData(0, 0, 56, 34).data, m = S.model(0, 0, 56, 2, 34), lit = look === 'screen';
        for (var y = 0; y < 34; y++) for (var x = 0; x < 56; x++) {
            // on the screen the signs and numbers shine (a little darker, they glow twice as bright at night), the rest is glass
            var o = (y * 56 + x) * 4, c, shine = lit && y > 8 && d[o] + d[o + 1] + d[o + 2] > 200;
            c = shine ? C.pack([d[o] * 0.7 | 0, d[o + 1] * 0.7 | 0, d[o + 2] * 0.7 | 0], MAT.EMIT) : C.pack([d[o], d[o + 1], d[o + 2]], MAT.SOLID);
            m.set(x, 1, 33 - y, c); m.set(x, 0, 33 - y, c);
        }
        m.form = { org: 'face', info: info, look: look };
        return m;
    }
    function faceKey(info, look) { return 'org|face|' + look + '|' + [info.name, info.tint, info.level, info.open, info.waiting, info.blocked, info.done].join('/').replace(/\|/g, ' '); }
    // A board's old numbers are let go (as the clock's old hands in stack-scene.js), unless another board shows the same.
    var faces = new Map();
    function keepFace(item, key) {
        var id = item.id != null ? item.id : item, was = faces.get(id), shared = false;
        if (was === key) return;
        faces.set(id, key);
        if (!was) return;
        faces.forEach(function (k) { if (k === was) shared = true; });
        if (!shared && S.state) delete S.state.meshes[was];
    }
    function boardFace(item, spec, out) {
        if (typeof _branchBoardInfo !== 'function' || typeof _drawBranchBoardFace !== 'function') return;
        var info = _branchBoardInfo(item), look = item.variant || 'classic', key = faceKey(info, look);
        keepFace(item, key);
        var mesh = S.mesh(key, function () { return faceModel(info, look); }, 'dynamic');
        if (!mesh || !mesh.alive) return;
        var c = Math.cos(spec.turn || 0), s = Math.sin(spec.turn || 0), f = { mesh: mesh, x: spec.x + 2 * c - 45 * s, y: spec.y + 2 * s + 45 * c, z: spec.z + 10, turn: spec.turn, id: spec.id, shadow: false };
        if (spec.tint) { f.tint = spec.tint; f.tintAmt = spec.tintAmt; }
        // the typeset face of 3D High – Smooth is a picture the lamps do not light: paper and marker go dim with the room
        else if (look !== 'screen' && S.smoothOn && S.smoothOn() && typeof _nightLevel === 'function') { f.tint = DUSK; f.tintAmt = _nightLevel() * 0.62; }
        if (spec.alpha != null) f.alpha = spec.alpha;
        out.push(f);
    }
    // Chained onto S.extraFor, as models-studio.js does (whatever else uses it keeps working, and its mark too).
    var prev = S.extraFor;
    S.extraFor = function (item, i, spec, out) {
        if (typeof prev === 'function') prev.apply(this, arguments);
        if (item && item.type === 'branchBoard') boardFace(item, spec, out);
    };
    if (prev) Object.keys(prev).forEach(function (k) { S.extraFor[k] = prev[k]; });

    // =====================================================================
    // WHAT A JOB LEAVES IN THE OFFICE. Origin = the middle of the thing's foot; the things on a desk look at the camera.
    // =====================================================================
    var SEAL = { ok: ['#2e7d32', ['.....', '....#', '#..#.', '.##..', '.....']], no: ['#c62828', ['#...#', '.#.#.', '..#..', '.#.#.', '#...#']] };
    var BUILD = {
        // lying on a desk: two covers with the paper between them, the tab, a label, the stamp it got
        folder: function (k) {
            var m = S.model(-9, -7, 9, 7, 5), dark = tone(k.tint, 0.72);
            m.box(-7, -7, 0, 6, 3, 3, dark);
            m.box(-8, -5, 0, 15, 11, 1, dark);
            m.box(-7, -4, 1, 15, 11, 1, '#fafafa');
            m.box(-8, -5, 2, 15, 11, 1, k.tint);
            m.paint(-8, -5, 2, 15, 1, 1, tone(k.tint, 1.15)); m.paint(-8, 5, 2, 15, 1, 1, dark);
            m.paint(-6, -3, 2, 7, 6, 1, '#fafafa'); m.paint(-5, -2, 2, 4, 1, 1, '#90a4ae'); m.paint(-5, 0, 2, 5, 1, 1, '#90a4ae');
            var s = SEAL[k.seal];
            if (s) {
                m.cyl(3.5, 1.5, 3, 3.5, 3.5, 1, s[0]);
                s[1].forEach(function (row, y) { for (var x = 0; x < 5; x++) if (row.charAt(x) === '#') m.set(1 + x, -1 + y, 3, '#ffffff'); });
            }
            return m;
        },
        // the same folder held upright: in flight, in somebody's hands
        upright: function (k) {
            var m = S.model(-9, -2, 9, 3, 13), dark = tone(k.tint, 0.72);
            m.box(-7, -2, 0, 15, 2, 11, dark); m.box(-7, -2, 11, 6, 2, 2, dark);
            m.box(-6, -1, 1, 15, 2, 11, '#fafafa');
            m.box(-7, 0, 0, 15, 2, 11, k.tint); m.paint(-7, 0, 10, 15, 2, 1, tone(k.tint, 1.15));
            m.paint(-5, 0, 3, 7, 2, 6, '#fafafa'); m.paint(-4, 0, 7, 4, 2, 1, '#90a4ae'); m.paint(-4, 0, 5, 5, 2, 1, '#90a4ae');
            var s = SEAL[k.seal];
            if (s) {
                for (var z = -4; z < 4; z++) for (var x = -4; x < 4; x++) if ((x + 0.5) * (x + 0.5) + (z + 0.5) * (z + 0.5) <= 13) m.set(4 + x, 2, 5 + z, s[0]);
                s[1].forEach(function (row, y) { for (var c = 0; c < 5; c++) if (row.charAt(c) === '#') m.set(1 + c, 2, 7 - y, '#ffffff'); });
            }
            return m;
        },
        stamp: function () {
            var m = S.model(-5, -4, 5, 4, 13);
            m.rbox(-4, -3, 0, 8, 6, 1, 1, '#2e7d32'); m.rbox(-4, -3, 1, 8, 6, 3, 1, '#455a64', MAT.SHINY);
            m.cyl(0, 0, 4, 1.6, 1.6, 4, '#6d4c41'); m.ellipsoid(0, 0, 10, 3.2, 3.2, 2.8, '#8d6e63');
            return m;
        },
        ask: function () {
            var m = S.model(-8, -3, 8, 4, 18);
            m.cyl(0, 0, 0, 4.5, 3, 2, '#6d4c41'); m.box(-1, -1, 2, 2, 2, 3, '#6d4c41');
            m.box(-7, -2, 4, 14, 4, 13, function (x, y, z) {
                var cx = Math.max(0, Math.abs(x + 0.5) - 5), cz = Math.max(0, Math.abs(z - 10) - 4.5), edge = Math.abs(x + 0.5) > 6 || Math.abs(z - 10) > 5.5;
                return cx * cx + cz * cz > 3 ? null : edge ? '#8d5f00' : '#ffc107';
            });
            sign(m, 'ask', -3, 1, 7, '#3e2723', 2);
            return m;
        },
        wait: function () {
            var m = S.model(-6, -6, 6, 6, 16), wood = '#8d6e63', dark = '#6d4c41';
            m.cyl(0, 0, 0, 5, 5, 2, function (x, y, z) { return z ? wood : dark; }); m.cyl(0, 0, 13, 5, 5, 2, function (x, y, z) { return z > 13 ? tone(wood, 1.12) : dark; });
            m.cone(0, 0, 2, 4, 1.2, 6, function (x, y, z) { return z < 5 ? '#ffb300' : '#d6ecf7'; }, MAT.SHINY);
            m.cone(0, 0, 8, 1.2, 4, 5, function (x, y, z) { return z > 8 && z < 11 ? '#ffb300' : '#d6ecf7'; }, MAT.SHINY);
            [[-5, -1], [3, -1]].forEach(function (p) { m.box(p[0], p[1], 2, 2, 2, 11, dark); });
            return m;
        },
        cone: function () {
            var m = S.model(-7, -7, 7, 7, 16);
            m.rbox(-6, -6, 0, 12, 12, 2, 1, function (x, y, z) { return z ? '#455a64' : '#37474f'; });
            m.cone(0, 0, 2, 4.6, 1.1, 13, function (x, y, z) { return (z >= 5 && z < 8) || (z >= 10 && z < 12) ? '#fafafa' : z > 13 ? '#ff8a50' : '#f4641e'; });
            return m;
        },
        // the reviewer's clipboard: the work under a magnifier
        review: function (k) {
            var m = S.model(-10, -7, 11, 8, 6);
            m.box(-9, -6, 0, 14, 12, 1, '#795548'); m.box(-8, -5, 1, 12, 10, 1, '#fafafa');
            m.paint(-8, -5, 1, 12, 2, 1, k.tint);
            [[-2, 8], [0, 6], [2, 9]].forEach(function (l) { m.paint(-7, l[0], 1, l[1], 1, 1, '#90a4ae'); });
            m.box(-4, -7, 1, 5, 2, 3, '#90a4ae', MAT.SHINY);
            for (var y = -5; y < 5; y++) for (var x = -5; x < 5; x++) {
                var r = (x + 0.5) * (x + 0.5) + (y + 0.5) * (y + 0.5);
                if (r <= 22) for (var z = 3; z < 5; z++) m.set(3 + x, 0 + y, z, r > 11 ? '#263238' : z < 4 ? '#b3e5fc' : null, r > 11 ? MAT.SOLID : MAT.SHINY);
            }
            m.line([6, 4, 4], [9, 7, 4], 1.2, '#6d4c41');
            return m;
        },
        // a letter tray with the finished folders and a green check
        tray: function (k) {
            var m = S.model(-10, -7, 11, 7, 18), rim = '#78909c';
            m.box(-9, -6, 0, 17, 12, 2, '#546e7a', MAT.SHINY);
            m.box(-9, -6, 2, 2, 12, 5, rim, MAT.SHINY); m.box(6, -6, 2, 2, 12, 5, rim, MAT.SHINY); m.box(-9, -6, 2, 17, 2, 5, rim, MAT.SHINY);
            for (var i = 0; i < k.n; i++) { m.box(-7, -4, 2 + i * 2, 13, 9, 1, '#fafafa'); m.box(-7, -4, 3 + i * 2, 13, 9, 1, i % 2 ? tone(k.tint, 0.86) : k.tint); }
            m.paint(-5, -2, 1 + k.n * 2, 6, 4, 1, '#fafafa');
            m.box(6, -6, 7, 2, 2, 4, '#37474f');
            for (var z = -4; z < 4; z++) for (var x = -4; x < 4; x++) if ((x + 0.5) * (x + 0.5) + (z + 0.5) * (z + 0.5) <= 15) { m.set(6 + x, -5, 13 + z, '#2e7d32'); m.set(6 + x, -6, 13 + z, '#2e7d32'); }
            SEAL.ok[1].forEach(function (row, y) { for (var c = 0; c < 5; c++) if (row.charAt(c) === '#') { m.set(3 + c, -5, 15 - y, '#ffffff'); m.set(3 + c, -6, 15 - y, '#ffffff'); } });
            return m;
        },
        bead: function (k) { var m = S.model(-3, -3, 3, 3, 3, -3); m.ellipsoid(0, 0, 0, 2.2, 2.2, 2.2, k.tint, k.lit ? MAT.EMIT : MAT.SHINY); return m; },
        arrow: function (k) { var m = S.model(-5, -5, 5, 5, 7); m.cone(0, 0, 0, 0.8, 4, 6, k.tint, MAT.SHINY); m.cyl(0, 0, 5, 4, 4, 1, tone(k.tint, 1.15)); return m; },
        // a huddle's ring on the floor, dashed; its sign in the middle turns with the camera
        ring: function (k) {
            var r = k.r, m = S.model(-r - 1, -r - 1, r + 1, r + 1, 2), n = Math.round(r * 0.45) * 2;
            m.box(-r - 1, -r - 1, 0, 2 * r + 2, 2 * r + 2, 2, function (x, y, z) {
                var dx = x + 0.5, dy = y + 0.5, rho = Math.sqrt(dx * dx + dy * dy);
                if (rho > r || rho < r - 3) return null;
                var a = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) * n % 2;
                return a < 1.35 ? (z ? k.tint : tone(k.tint, 0.7)) : null;
            });
            return m;
        },
        people: function (k) {
            var m = S.model(-9, -9, 9, 9, 3);
            m.rbox(-8, -8, 0, 16, 16, 1, 1, tone(k.tint, 0.7)); m.cyl(0, 0, 1, 7.5, 7.5, 1, k.tint);
            signTop(m, 'people', -5, -4, 1, '#ffffff');
            return m;
        },
        // "again": a round badge on everything a replay shows, upright, towards the viewer
        again: function (k) {
            var m = S.model(-7, -2, 7, 3, 7, -7);
            for (var z = -6; z < 6; z++) for (var x = -6; x < 6; x++) {
                var rho = (x + 0.5) * (x + 0.5) + (z + 0.5) * (z + 0.5);
                if (rho > 34) continue;
                m.set(x, -1, z, tone(k.tint, 0.7)); m.set(x, 0, z, rho > 24 ? '#ffffff' : k.tint);
            }
            sign(m, 'replay', -4, 1, -4, '#ffffff', 1);
            return m;
        },
        // the mark by a branch's sign, on the wall: how the branch is doing
        plate: function (k) {
            var L = (window.ORG_HEALTH || {})[k.level] || { glyph: 'bang', color: '#90a4ae' }, m = S.model(-7, 0, 7, 4, 7, -7);
            for (var z = -6; z < 6; z++) for (var x = -6; x < 6; x++) {
                var edge = Math.max(Math.abs(x + 0.5), Math.abs(z + 0.5)), corner = Math.abs(x + 0.5) > 5 && Math.abs(z + 0.5) > 5;
                if (corner) continue;
                for (var y = 0; y < (edge > 5 ? 3 : 2); y++) m.set(x, y, z, edge > 5 ? L.color : '#ffffff');
            }
            sign(m, L.glyph, -3, 2, -3, L.color, 2);
            return m;
        }
    };
    // The fields of a look that change its model (teamwork.js also keeps drawing state on it).
    var FIELDS = ['tint', 'seal', 'n', 'r', 'level', 'lit'];
    // The model of a look; kept on the look, so a thing that stands asks for its key once and not every frame.
    function meshOf(kind, k) {
        var m = k.mesh, R = S.state && S.state.renderer;
        if (m && m.alive && k.meshKind === kind && R && (!m.light || S.hiOn())) { R.atlas.touch(m, R.stamp); return m; }
        var form = { org: kind }, key = 'org|' + kind;
        FIELDS.forEach(function (f) { if (k[f] != null) { form[f] = k[f]; key += '|' + f + k[f]; } });
        m = S.mesh(key, function () { var b = BUILD[kind](k); b.form = form; return b; }, 'dynamic');
        k.mesh = m; k.meshKind = kind;
        return m;
    }
    S.orgModels = { kinds: Object.keys(BUILD), build: function (kind, k) { return BUILD[kind](k || {}); }, face: faceModel };   // (gallery / tests)

    // ---------- where they stand ----------
    // A spec per thing is made once and kept on it (teamwork.js keeps the thing until something changes).
    var PLAIN = { cone: {}, ask: {}, wait: {}, stamp: {}, again: { tint: '#7e57c2' } }, LIT = { tint: '#ffe082', lit: 1 }, ids = 0;
    var THING = { kind: 'job', ref: null }, ID0 = 165000;   // (pick ids: over the Office life extras, under the radio hosts)
    function put(out, spec, mesh, x, y, z, turn, alpha, shadow) {
        if (!mesh || !mesh.alive) return;
        spec.mesh = mesh; spec.x = x; spec.y = y; spec.z = z; spec.turn = turn; spec.alpha = alpha; spec.shadow = shadow;
        spec.id = ID0 + (ids++ % 4000);
        if (S.state) S.state.ids[spec.id] = THING;
        out.push(spec);
    }
    // A desk pushed off the wall takes its things along (S.nudgeOf).
    function nudge(o) { return o.item && S.nudgeOf ? S.nudgeOf(o.item) : 0; }
    function thing(out, T, o, face, L) {
        var y = o.y + nudge(o), a = L.still ? 1 : T.fade(o, L.now);
        put(out, o.spec || (o.spec = {}), meshOf(o.kind, o.look || PLAIN[o.kind]), o.x, y, o.z + T.bob(o, L.now), face, a, true);
        if (o.replay) put(out, o.spec3 || (o.spec3 = {}), meshOf('again', PLAIN.again), o.x + 9 * Math.cos(face), y + 9 * Math.sin(face), o.z + T.bob(o, L.now) + (o.kind === 'folder' || o.kind === 'review' ? 13 : 21), face, a, false);
        var up = T.stampLift(o, L.now);
        if (up >= 0) put(out, o.spec2 || (o.spec2 = {}), meshOf('stamp', PLAIN.stamp), o.x + 3.5 * Math.cos(face), y + 3.5 * Math.sin(face) + 1.5, o.z + 4 + up, face, 1, true);
    }
    var hands = {}, ARROW = {};
    function arrowOf(l) { return ARROW[l.look.tint] || (ARROW[l.look.tint] = { tint: l.look.tint }); }   // (its own look: meshOf keeps one model per look)
    S.orgItems = function (out) {
        var T = window.VOTeamwork;
        if (!T || (typeof editMode !== 'undefined' && editMode)) return;
        ids = 0;
        var L = T.look(), face = -(S.cam().yaw || 0), v = T.scene(), i, k;
        // folders in the air and in somebody's hands (they may fly while nothing stands anywhere)
        var air = typeof paperAirplanes !== 'undefined' ? paperAirplanes : [];
        for (i = 0; i < air.length; i++) {
            var p = air[i];
            if (!p.job || p.caught) continue;
            put(out, p.spec || (p.spec = {}), meshOf('upright', p.job.look), p.x, p.startY + 30 + (p.endY - p.startY) * p.progress, 26 + 60 * Math.sin(p.progress * Math.PI) + Math.sin(p.wobble) * 1.5, face, 1, true);
            if (p.job.replay) put(out, p.spec2 || (p.spec2 = {}), meshOf('again', PLAIN.again), p.x + 9 * Math.cos(face), p.startY + 30 + (p.endY - p.startY) * p.progress + 9 * Math.sin(face), p.spec.z + 15, face, 1, false);
        }
        var held = typeof agents !== 'undefined' ? agents : [];
        for (i = 0; i < held.length; i++) {
            var a = held[i];
            if (a._lifeCarry !== 'folder' || !a._lifeHold) continue;
            var f = T.carrying(a.statusKey || a.id), q = f && S.personAt ? S.personAt(a) : null;
            if (!q) continue;
            var h = hands[a.id] || (hands[a.id] = {}), cs = Math.cos(q.turn || 0), sn = Math.sin(q.turn || 0);
            put(out, h, meshOf('upright', f.held || (f.held = T.folderLook(f))), q.x - 10 * sn, q.y + 10 * cs, (q.z || 0) + 14, q.turn || 0, 1, true);
        }
        if (!v) return;
        for (i = 0; i < v.desks.length; i++) {
            if (v.desks[i].work) thing(out, T, v.desks[i].work, face, L);
            if (v.desks[i].mark) thing(out, T, v.desks[i].mark, face, L);
        }
        for (i = 0; i < v.links.length; i++) {
            var l = v.links[i], at = T.pulseAt(l, L.now);
            if (!l.specs) { l.specs = []; for (k = 0; k <= l.n; k++) l.specs.push({}); }
            var bead = meshOf('bead', l.look), lit = at >= 0 && at < l.n ? meshOf('bead', LIT) : null;
            for (k = 0; k < l.n; k++) put(out, l.specs[k], k === at && lit ? lit : bead, l.x[k], l.y[k], l.z[k], 0, 1, false);
            put(out, l.specs[l.n], meshOf('arrow', arrowOf(l)), l.end.x, l.end.y, l.end.z, 0, 1, false);
        }
        for (i = 0; i < v.rings.length; i++) {
            var r = v.rings[i], ring = r.ringLook || (r.ringLook = { tint: r.look.tint, r: r.r });
            put(out, r.spec || (r.spec = {}), meshOf('ring', ring), r.x, r.y, 0, 0, 1, false);
            put(out, r.spec2 || (r.spec2 = {}), meshOf('people', r.look), r.x, r.y, 0, face, 1, false);
        }
        for (i = 0; i < v.plates.length; i++) {
            var pl = v.plates[i], w = S.placeOf(pl.item), t = w.turn || 0;
            if (w.wall) put(out, pl.spec || (pl.spec = {}), meshOf('plate', pl.look), w.x + pl.dx * Math.cos(t), w.y + pl.dx * Math.sin(t), w.z, t, 1, false);
        }
    };
})();
