// Sprite-stack overlay (v0.13): the classic world-space extras (desk items,
// paper planes, rock-paper-scissors, social icons, darts, pong, Office life
// props and decor) drawn over the turned diorama.
//
// Their drawing code is the classic one, written for the straight camera: a
// spot `h` px above a floor point (x, y) is drawn at (x, y - h). The overlay
// runs it against a context that re-anchors every primitive: the primitive's
// own anchor point is found in 3D (the back wall above the floor line, a
// person under it, the face of a piece of furniture it sits on, else the
// floor) and projected, and the primitive is drawn there, upright and at the
// view's scale (a billboard), so small sprites keep their pixel art.
(function () {
    'use strict';
    var S = window.VOStack = window.VOStack || {};

    function mul(m, n) {
        return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
            m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    }
    function apply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
    function scaleNow() { return getBaseScale() * camera.zoom; }

    // ---------- classic plane -> 3D, on furniture ----------
    // The pieces' 3D parts as the classic camera draws them (manifest
    // projection: plan [x, y, w, d], z, h, turned like the piece); a point on a
    // part's top face or front face is lifted back onto that face.
    var partCache = { sig: '', list: [] };
    function partsNow() {
        var furn = (typeof officeConfig !== 'undefined' && officeConfig.furniture) || [];
        // the layout version (bumped by the once-a-second layout check), or a cheap
        // signature while editing (pieces move between checks)
        var sig = furn.length + '|' + (typeof _staticContentVersion !== 'undefined' ? _staticContentVersion : '');
        if (typeof editMode !== 'undefined' && editMode) sig += '|' + furn.map(function (f) { return f.x + ',' + f.y + ',' + (f.rotation || 0); }).join(';');
        if (sig === partCache.sig) return partCache.list;
        var list = [];
        for (var i = 0; i < furn.length; i++) {
            var item = furn[i];
            if (item.type === 'wall' || item.type === 'door') continue;
            var key = typeof _mk === 'function' ? _mk(item) : item.type;
            var man = (typeof FURNITURE_MANIFEST !== 'undefined' && (FURNITURE_MANIFEST[key] || FURNITURE_MANIFEST[item.type])) || null;
            var parts = man && man.projection && man.projection.parts;
            if (!parts || !parts.length || man.mount === 'wall') continue;
            var pl = S.placementOf ? S.placementOf(item) : { z: 0 };
            var base = pl.surface ? pl.z || 0 : 0, ny = pl.nudge || 0;
            for (var k = 0; k < parts.length; k++) {
                var p = parts[k];
                if (!p.plan) continue;
                var r = item.rotation && typeof _projTurn === 'function' ? _projTurn(typeof _planAt === 'function' ? _planAt(p, item.rotation) : p.plan, item.rotation) : p.plan;
                var z0 = (p.z || 0) + base, top = z0 + (p.h || 0);
                list.push({ x0: item.x + r[0], x1: item.x + r[0] + r[2], y0: item.y + r[1], y1: item.y + r[1] + r[3], z0: z0, top: top, ny: ny });
            }
        }
        partCache = { sig: sig, list: list };
        return list;
    }
    S.furniturePoint = furniturePoint;
    function furniturePoint(x, y) {
        var list = partsNow(), best = null;
        for (var i = 0; i < list.length; i++) {
            var p = list[i];
            if (x < p.x0 - 1 || x > p.x1 + 1) continue;
            var cand = null;
            // matched on the classic art (drawn where the piece is saved), placed where the piece stands (+ny)
            if (y >= p.y0 - p.top - 1 && y <= p.y1 - p.top) cand = { x: x, y: y + p.top + p.ny, z: p.top, front: p.y1, face: 1 };
            else if (y > p.y1 - p.top && y <= p.y1 - p.z0) cand = { x: x, y: p.y1 + p.ny, z: p.y1 - y, front: p.y1, face: 0 };
            if (!cand) continue;
            if (!best || cand.front > best.front || (cand.front === best.front && cand.face > best.face)) best = cand;
        }
        return best;
    }

    function wallH() { return S.wallFace ? S.wallFace() : ((officeConfig && officeConfig.walls && officeConfig.walls.height) || 90); }
    // A classic-plane point -> canvas px: the wall, then a person under it
    // (signs over heads, things in hands), then furniture, then the floor.
    S.overlayPoint = function (x, y) {
        if (y >= wallH() - 2) {
            var q = S.classicToCanvas(x, y);
            if (q.__entity) return q;
            var f = furniturePoint(x, y);
            if (f) return S.project(f.x, f.y, f.z);
            return q;
        }
        return S.classicToCanvas(x, y);
    };
    // The same with furniture before people (things on desks, next to their sitters).
    S.surfacePoint = function (x, y) {
        if (y >= wallH() - 2) {
            var f = furniturePoint(x, y);
            if (f) return S.project(f.x, f.y, f.z);
        }
        return S.classicToCanvas(x, y);
    };
    // The classic once-a-second layout check (desk owners, collision grid) runs
    // in the stack frame too.
    S.houseKeeping = function (now) { if (typeof _staticHousekeeping === 'function') _staticHousekeeping(now); };

    // ---------- the re-anchoring context ----------
    // A path keeps one anchor (its first point): its shape stays rigid even where its
    // points would land on different things (a paper plane's wing over a desk edge);
    // a point far from that anchor (a long line) is placed on its own.
    var PATH_RIGID = 32;
    S.billboardCtx = function (g, map) {
        var dpr = DPR || 1, M = [1, 0, 0, 1, 0, 0], stack = [], raw = null, path = null, pin = null, groupDepth = 0;
        map = map || S.overlayPoint;
        function setA(P, Q) {
            var s = scaleNow(), A = mul([s, 0, 0, s, Q.x - s * P[0], Q.y - s * P[1]], M);
            g.setTransform(dpr * A[0], dpr * A[1], dpr * A[2], dpr * A[3], dpr * A[4], dpr * A[5]);
        }
        function place(x, y) {
            if (raw) { g.setTransform(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5]); return; }
            if (pin) { setA(pin.P, pin.Q); return; }
            var P = apply(M, x, y);
            setA(P, map(P[0], P[1]));
        }
        function vertex(x, y) {
            if (raw || pin) { place(x, y); return; }
            var P = apply(M, x, y);
            if (path && Math.abs(P[0] - path.P[0]) + Math.abs(P[1] - path.P[1]) <= PATH_RIGID) { setA(path.P, path.Q); return; }
            var Q = map(P[0], P[1]);
            if (!path) path = { P: P, Q: Q };
            setA(P, Q);
        }
        function xf(n) { if (raw) raw = mul(raw, n); else M = mul(M, n); }
        var o = {
            __billboard: true,
            // Pin everything drawn until __unpin to one 3D point: the classic point (px, py)
            // is drawn at the world point (wx, wy, wz), the drawing rigid around it (things
            // in the air, whose classic spot is not a point on anything).
            __pin: function (px, py, wx, wy, wz) { pin = { P: [px, py], Q: S.project(wx, wy, wz || 0) }; },
            __unpin: function () { pin = null; },
            // One anchor for a group of primitives (a line of pixel text: one rect per run):
            // the group is drawn rigid where its first point lands. Inside a pin: the pin holds.
            __group: function (x, y) {
                if (groupDepth++ || pin || raw) return;
                var P = apply(M, x, y);
                pin = { P: P, Q: map(P[0], P[1]), group: true };
            },
            __ungroup: function () {
                if (groupDepth > 0 && --groupDepth === 0 && pin && pin.group) pin = null;
            },
            beginPath: function () { path = null; g.beginPath(); },
            save: function () { stack.push([M.slice(), raw ? raw.slice() : null]); g.save(); },
            restore: function () { var s = stack.pop(); if (s) { M = s[0]; raw = s[1]; } g.restore(); },
            translate: function (x, y) { xf([1, 0, 0, 1, x, y]); },
            scale: function (x, y) { xf([x, 0, 0, y == null ? x : y, 0, 0]); },
            rotate: function (a) { var c = Math.cos(a), s = Math.sin(a); xf([c, s, -s, c, 0, 0]); },
            transform: function (a, b, c, d, e, f) { xf([a, b, c, d, e, f]); },
            setTransform: function (a, b, c, d, e, f) {
                if (a && typeof a === 'object') raw = [a.a, a.b, a.c, a.d, a.e, a.f];
                else raw = [a, b, c, d, e, f];
            },
            resetTransform: function () { raw = [1, 0, 0, 1, 0, 0]; },
            getTransform: function () {
                if (raw) return new DOMMatrix(raw);
                var s = scaleNow() * dpr;
                return new DOMMatrix([s * M[0], s * M[1], s * M[2], s * M[3], 0, 0]);
            },
            clearRect: function () { /* never erase the diorama */ },
            putImageData: function () { /* device-pixel copies of the classic camera: skipped */ },
            fillRect: function (x, y, w, h) { place(x + w / 2, y + h / 2); g.fillRect(x, y, w, h); },
            strokeRect: function (x, y, w, h) { place(x + w / 2, y + h / 2); g.strokeRect(x, y, w, h); },
            fillText: function (t, x, y, mw) { place(x, y); if (mw == null) g.fillText(t, x, y); else g.fillText(t, x, y, mw); },
            strokeText: function (t, x, y, mw) { place(x, y); if (mw == null) g.strokeText(t, x, y); else g.strokeText(t, x, y, mw); },
            drawImage: function (img) {
                var a = Array.prototype.slice.call(arguments, 1);
                if (a.length >= 8) place(a[4] + a[6] / 2, a[5] + a[7] / 2);
                else if (a.length >= 4) place(a[0] + a[2] / 2, a[1] + a[3] / 2);
                else place(a[0] + (img && img.width || 0) / 2, a[1] + (img && img.height || 0) / 2);
                g.drawImage.apply(g, arguments);
            },
            moveTo: function (x, y) { vertex(x, y); g.moveTo(x, y); },
            lineTo: function (x, y) { vertex(x, y); g.lineTo(x, y); },
            arc: function (x, y, r, a0, a1, ccw) { vertex(x, y); g.arc(x, y, r, a0, a1, ccw); },
            ellipse: function (x, y, rx, ry, rot, a0, a1, ccw) { vertex(x, y); g.ellipse(x, y, rx, ry, rot, a0, a1, ccw); },
            rect: function (x, y, w, h) { vertex(x + w / 2, y + h / 2); g.rect(x, y, w, h); },
            roundRect: function (x, y, w, h, r) { vertex(x + w / 2, y + h / 2); g.roundRect(x, y, w, h, r); },
            quadraticCurveTo: function (cx, cy, x, y) { vertex(x, y); g.quadraticCurveTo(cx, cy, x, y); },
            bezierCurveTo: function (a, b, c, d, x, y) { vertex(x, y); g.bezierCurveTo(a, b, c, d, x, y); },
            arcTo: function (x1, y1, x2, y2, r) { vertex(x1, y1); g.arcTo(x1, y1, x2, y2, r); }
        };
        return new Proxy(o, {
            get: function (t, k) {
                if (k in t) return t[k];
                var v = g[k];
                return typeof v === 'function' ? v.bind(g) : v;
            },
            set: function (t, k, v) { g[k] = v; return true; }
        });
    };

    function safe(fn) { try { fn(); } catch (e) { if (!safe.warned) { safe.warned = true; console.warn('[stack] overlay', e); } } }

    // ---------- the frame's extras ----------
    // Things on desks: the owners' own desk items are 3D (stack-chars.js), so only
    // the Office life desk props are drawn here (and the desk item of an agent
    // whose desk spot has no desk piece, as the classic does).
    function deskThings() {
        var furn = officeConfig.furniture || [], owners = [];
        for (var i = 0; i < furn.length; i++) {
            if (typeof _isDeskItem === 'function' && _isDeskItem(furn[i])) owners = owners.concat(_deskOwners(furn[i]));
        }
        if (owners.length && window.VOLife && typeof window.VOLife.drawDesk === 'function') window.VOLife.drawDesk(ctx, owners);
        // (the whole office: the turned view has no classic cull rectangle)
        if (typeof _drawOrphanDeskProps === 'function') _drawOrphanDeskProps({ x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity });
    }
    // ---------- Office life decor on the wall pieces: in the scene ----------
    // The decor on a piece on the back wall (snow on a window's sill, lights over it, the banner over the notice
    // board) is part of the diorama, not of this overlay: drawn once with its classic drawing into a small canvas,
    // made a 2 px deep voxel layer lying on the piece's front (each pixel just in front of the piece's own model
    // there: snow on the sill's edge, lights on the wall over the frame) and depth-sorted with everything else. A person walking past stands in front of it; drawn
    // over the scene it covered their head. The decor hands each piece's drawing to
    // S.decorSink while the extras draw (a piece it does not take, it draws itself); the next frame's scene
    // (S.collect -> S.decorItems) adds the layers, one mesh per look, shared by the pieces that look alike.
    var DECOR_D = 2, DECOR_FREE = 7, decorList = [], decorCanvas = null;
    S.decorSink = null;
    function takeDecor(e, into) {
        if (!e || typeof e.draw !== 'function' || !e.box || !e.key) return false;
        var p;
        if (e.item) {
            p = S.placeOf ? S.placeOf(e.item) : null;
            if (!p || !p.wall) return false;   // (a whiteboard standing in the room: an overlay as before)
            p = { x: p.x, y: p.y, z: p.z, ax: e.item.x, ay: e.item.y };
        } else if (e.anchor && S.wallFace) {
            var f = S.wallFace();
            if (e.box.y + e.box.h > f) return false;   // not on the back wall's face
            p = { x: e.anchor.x, y: f, z: f - e.anchor.y, ax: e.anchor.x, ay: e.anchor.y };
        } else return false;
        into.push({ e: e, p: p });
        return true;
    }
    // How far the piece's own model stands out of the wall at local (x, z): 1 + its front-most voxel's y (0: bare
    // wall). A piece without a model of its own: DECOR_FREE (in front of every wall model).
    function frontOf(item) {
        var d = item && S.defOf ? S.defOf(item) : null, m = null;
        try { m = d ? d.build(item, S.ctxFor(item)) : null; } catch (err) { m = null; }
        if (!m || !m.v) return function () { return item ? DECOR_FREE : 0; };
        return function (x, z) {
            for (var y = m.oy + m.d - 1; y >= m.oy; y--) if (m.has(x, y, z)) return y + 1;
            return 0;
        };
    }
    // The voxel layer of a drawing: a classic pixel (x, y) is at local (x - ax, front.., -(y - ay)), as a wall
    // model's art (README: wall pieces). Pixels under half opacity are left out.
    function decorModel(e, ax, ay) {
        var x0 = Math.floor(e.box.x), y0 = Math.floor(e.box.y), w = Math.ceil(e.box.w), h = Math.ceil(e.box.h);
        if (!(w > 0 && h > 0 && w <= 1024 && h <= 512)) return null;
        if (!decorCanvas) decorCanvas = document.createElement('canvas');
        decorCanvas.width = w; decorCanvas.height = h;   // (also clears it)
        var g = decorCanvas.getContext('2d', { willReadFrequently: true });
        g.setTransform(1, 0, 0, 1, -x0, -y0);
        g.imageSmoothingEnabled = false;
        S.withCtx(g, function () { e.draw(g); });
        var d = g.getImageData(0, 0, w, h).data, lx0 = x0 - ax, top = ay - y0;
        var front = frontOf(e.item), at = new Int16Array(w * h).fill(-1), deep = 0, x, y, o;
        for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
            o = y * w + x;
            if (d[o * 4 + 3] < 128) continue;
            at[o] = front(lx0 + x, top - y);
            if (at[o] > deep) deep = at[o];
        }
        var m = S.model(lx0, 0, lx0 + w, deep + DECOR_D, top + 1, top - h + 1), any = false;
        for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
            o = y * w + x;
            if (at[o] < 0) continue;
            var c = S.color.pack([d[o * 4], d[o * 4 + 1], d[o * 4 + 2]], S.MAT.SOLID);
            for (var k = 0; k < DECOR_D; k++) m.set(lx0 + x, at[o] + k, top - y, c);
            any = true;
        }
        return any ? m : null;
    }
    S.decorItems = function (out, idFor) {
        if (S.orgItems) S.orgItems(out, idFor);   // organization layer: folders, trays, waits, huddles (models/models-org.js)
        if (!decorList.length || !S.mesh) return;
        var furn = (typeof officeConfig !== 'undefined' && officeConfig.furniture) || [];
        for (var i = 0; i < decorList.length; i++) {
            var e = decorList[i].e, p = decorList[i].p;
            if (S.backCut && S.backCut()) continue;              // (the wall it hangs on is cut down in this view)
            var mesh = S.mesh('decor|' + e.key + '|' + (e.item && e.item.variant || ''), (function (e, p) { return function () { return decorModel(e, p.ax, p.ay); }; })(e, p));
            if (!mesh || !mesh.alive) continue;
            var fi = e.item ? furn.indexOf(e.item) : -1;
            // (a click on the decor is a click on its piece)
            out.push({ mesh: mesh, x: p.x, y: p.y, z: p.z, turn: 0, id: fi >= 0 ? idFor('furniture', fi, e.item) : 0, shadow: false });
        }
    };
    S.decorInspect = function () { return decorList.map(function (q) { return { key: q.e.key, item: q.e.item ? q.e.item.type : null, x: q.p.x, y: q.p.y, z: q.p.z }; }); };

    function extras(c) {
        var editing = typeof editMode !== 'undefined' && editMode;
        // Office life decor (seasons, the cake, the newspaper, the bracket sheet); the wall pieces' decor goes to the
        // scene (above)
        var took = [];
        if (!editing && window.VOLife && typeof window.VOLife.drawStatic === 'function') safe(function () {
            S.decorSink = function (e) { return takeDecor(e, took); };
            try { window.VOLife.drawStatic(c, 'all'); } finally { S.decorSink = null; }
        });
        decorList = took;
        // things in the air and the minigames
        safe(drawAirplanes); safe(drawRPS); safe(drawSocialInteractions); safe(drawGatherings); safe(drawDartGames); safe(drawPongGames);
        if (window.VOLife && typeof window.VOLife.drawWorld === 'function') safe(function () { window.VOLife.drawWorld(c); });
    }
    S.drawWorldExtras = function (g, now) {
        g.save();
        if (S.isFlat()) {
            // the plan camera is the classic one: the classic drawing as it is
            applyCameraTransform();
            g.beginPath(); g.rect(0, 0, W, H); g.clip();
            S.withCtx(g, function () { safe(deskThings); extras(g); });
        } else {
            var D = S.billboardCtx(g, S.surfacePoint), P = S.billboardCtx(g, S.overlayPoint);
            S.withCtx(D, function () { safe(deskThings); });
            S.withCtx(P, function () { extras(P); });
        }
        g.restore();
    };

    // ---------- floor decals: the gathering circles, the glow of the branches' areas ----------
    var decalCanvas = null, decalSig = '';
    S.decals = function (R) {
        var list = typeof groupGatherings !== 'undefined' ? groupGatherings : [], sig = '';
        for (var i = 0; i < list.length; i++) {
            var gg = list[i];
            if (gg.phase === 'socializing') sig += Math.round(gg.spot.x) + ',' + Math.round(gg.spot.y) + ',' + gg.members.length + ';';
        }
        var T = window.VOTeamwork, look = S.hiOn && S.hiOn() ? 'soft' : 'pixel', glow = T ? T.groundVersion(look) : 0;
        sig += '|' + W + 'x' + H + '|' + glow;
        if (sig === decalSig) return;
        decalSig = sig;
        if (sig.charAt(0) === '|' && !glow) { R.setDecals(null); return; }
        if (!decalCanvas) decalCanvas = document.createElement('canvas');
        decalCanvas.width = Math.max(1, W); decalCanvas.height = Math.max(1, H);
        var c = decalCanvas.getContext('2d');
        c.clearRect(0, 0, W, H);
        c.globalAlpha = 1;
        if (glow) T.drawGround(c, look);
        for (i = 0; i < list.length; i++) {
            gg = list[i];
            if (gg.phase !== 'socializing') continue;
            c.globalAlpha = 0.16;
            c.fillStyle = '#ffd700';
            c.beginPath();
            c.arc(gg.spot.x, gg.spot.y, 30 + gg.members.length * 5, 0, Math.PI * 2);
            c.fill();
        }
        R.setDecals(decalCanvas);
    };
})();
