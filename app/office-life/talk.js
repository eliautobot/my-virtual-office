// Office life: lines between agents who talk to each other (the setting "Conversation lines").
//
// A thin line joins the name tags of two agents while they are in a conversation. Small arrows built into it run from who
// speaks to who listens and turn round for the answer. A group chat joins everybody to its name instead of everybody to
// everybody: a tag like the agents' own, with the branch (or the group) on it. It glows in its colour under the pointer, and
// a click opens the chat that is going on. Quiet for QUIET_MS on both sides: the line fades away.
//
// What it shows is what the office knows ('talk' events, office_life/events.py; never a word of what is said):
//   say    a message went out: arrows for a moment         think  an agent is on its answer: the line stays, no arrows
//   write  its words are coming: arrows until it stops      end    it is through
// Job events with two agents (work.*: asked, accepted, handed over, finished ...) count as something said.
//
// Colour: two agents of one branch, and a branch's own chat, have the branch's. Everybody else: the line goes from one name
// tag's colour to the other's, and the arrows have the colour of who speaks.
//
// Shape: straight, unless a name, a sign or a face is in the way. Then it bows round it, but never further than what it
// avoids is worth, and never out of the picture (bowFor()).
//
// game.js draws it (drawAgentActivityChips) in canvas CSS px when the name tags of the frame have their places and before
// they are painted, so the tags lie over the line in Classic 2D and in both 3D looks alike.
// Calm mode / reduced motion: nothing runs or grows; three still arrows show the direction.
(function (root) {
    'use strict';
    var life = root.VOLife;
    if (!life) return;

    var QUIET_MS = 25000, GROW_MS = 450, FADE_MS = 1100;
    var SAY_MS = 2600, FLOW_MIN_MS = 1500;          // arrows of one message; of an answer that was written in no time
    var OPEN_MAX_MS = 2 * 3600000;                  // (the server's TALK_MAX_MS: an answer that lost its end)
    var GAP = 190, SPEED = 210, TRIP_MIN = 700, TRIP_MAX = 2600;   // px between arrows, px/s, ms from tag to tag
    var TALKS_MAX = 60, CLEAR = 7, STEP = 8, PLAN_MS = 220, PLANS = 4, TOUCH = 14, STAY = 20, EASE_MS = 130, POINTS = 48;
    var HUB_UP = [50, 74, 98, 126, 30];             // how far over the highest tag a group's name may sit, the first free one
    var HUB_GAP = 8, GLOW_MS = 140;                 // px a name keeps from the other names; how fast its glow comes and goes
    var LOOK = { flat: { idle: 0.84, talk: 0.92, white: 0.32 }, smooth: { idle: 0.76, talk: 0.86, white: 0.38 } };
    var SAYS = { 'work.request': 1, 'work.accept': 1, 'work.decline': 1, 'work.question': 1, 'work.handoff': 1, 'work.review': 1, 'work.done': 1 };
    var WHITE = [255, 255, 255], DARK = [16, 20, 34], PERSON = '';

    var talks = Object.create(null), count = 0, moving = false, drawnAt = 0, errors = 0, pointed = '';
    life.addText({ talkGroup: 'Group chat' });

    function H() { return life.host(); }
    function now() { return Date.now(); }
    function still() { return life.atDesk(); }
    function on() { return life.isOn('talkLines'); }
    function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
    function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
    function dirty() { var h = H(); if (h && h.markDirty) h.markDirty(); }

    // ================= who talks to whom =================
    function talkOf(ev, t) {
        // (a group of two is two agents talking)
        var keys = ev.chat ? (ev.agents || []).map(String) : [String(ev.agent), String(ev.to)];
        if (keys.length < 2 || keys[0] === keys[1]) return null;
        var pair = keys.length === 2, id = pair ? 'p:' + keys.slice().sort().join('|') : 'g:' + ev.chat, o = talks[id];
        if (!o) {
            if (count >= TALKS_MAX) return null;
            o = talks[id] = { id: id, pair: pair, open: Object.create(null), flows: Object.create(null), shapes: Object.create(null),
                alpha: 0, busy: 0, born: t, last: t, from: ev.agent ? String(ev.agent) : PERSON, hub: -1, glow: 0, tag: null, owner: { name: '', color: '' } };
            count++;
        }
        o.keys = pair ? keys.sort() : keys;
        if (ev.branch) o.branch = String(ev.branch);
        if (ev.room) o.room = String(ev.room);
        if (ev.chat) o.chat = String(ev.chat);
        return o;
    }
    // Arrows from this speaker: for `ms` more, or until closed (ms null).
    function flow(o, who, t, ms) {
        var f = o.flows[who];
        if (!f || (f.until !== null && t > f.until)) f = o.flows[who] = { at: t, until: t, old: f && t - f.until < 2 * TRIP_MAX ? f : null };
        f.until = ms === null || f.until === null ? null : Math.max(f.until, t + ms);
    }
    function close(o, who, t) {
        var f = o.flows[who];
        if (f && f.until === null) f.until = Math.max(t, f.at + FLOW_MIN_MS);
    }
    function hear(ev, t) {
        var phase = ev.type === 'talk' ? ev.phase : 'say', who = ev.agent ? String(ev.agent) : PERSON, o;
        if (phase === 'say' && ev._stale) return;
        if (phase === 'end') {
            // (its group may have other people by now: whatever this agent has open with them is over)
            Object.keys(talks).forEach(function (id) {
                var one = talks[id];
                if (!one.open[who] || (ev.chat ? one.open[who].chat !== String(ev.chat) : one.keys.indexOf(String(ev.to)) < 0)) return;
                delete one.open[who]; close(one, who, t); one.last = t;
            });
            return;
        }
        o = talkOf(ev, t);
        if (!o) return;
        o.last = t;
        if (phase === 'say') {
            if (o.open[who] && o.open[who].phase === 'write') { close(o, who, t); }
            if (who !== PERSON || !o.pair) flow(o, who, t, SAY_MS);       // (a person's words in a group of two have no line of their own)
        } else {
            o.open[who] = { phase: phase, at: t, chat: ev.chat ? String(ev.chat) : '' };
            if (phase === 'write') flow(o, who, t, null); else close(o, who, t);
        }
    }
    function onEvent(ev) {
        if (ev.type !== 'talk' && !(SAYS[ev.type] && ev.agent && ev.to && !ev._stale)) return;
        hear(ev, now());
        dirty();
    }
    // The server's snapshot: who is on an answer right now. What was open and is no longer there has ended meanwhile.
    function onState(snap) {
        var t = now(), open = ((snap && snap.open) || {}).talks || [];
        Object.keys(talks).forEach(function (id) { var o = talks[id]; Object.keys(o.open).forEach(function (who) { delete o.open[who]; close(o, who, t); }); });
        open.forEach(function (ev) { if (ev && ev.type === 'talk' && ev.agent) hear(ev, t); });
        dirty();
    }
    function trip(len) { return clamp(len / SPEED * 1000, TRIP_MIN, TRIP_MAX); }
    function flowing(f, t) { return !!f && (f.until === null || t <= f.until); }
    function update(t) {
        t = now();
        moving = false;
        for (var id in talks) {
            var o = talks[id], open = false, live = false, who, f;
            for (who in o.open) { if (t - o.open[who].at > OPEN_MAX_MS) { delete o.open[who]; close(o, who, t); } else open = true; }
            for (who in o.flows) {
                f = o.flows[who];
                if (f.until !== null && t - f.until > 2 * TRIP_MAX) { delete o.flows[who]; continue; }   // (the last arrow has arrived: a group's way is two trips)
                live = true;
                if (flowing(f, t)) o.last = t;
            }
            o.over = !open && t - o.last > QUIET_MS;
            if (o.over && !live && o.alpha <= 0) { delete talks[id]; count--; continue; }
            if (live || o.unsettled || o.glow !== +(pointed === id) || (o.over ? o.alpha > 0 : o.alpha < 1) || t - o.born < GROW_MS) moving = true;
        }
        if (moving && still()) { moving = false; }
    }

    // ================= colours =================
    var paints = Object.create(null);
    // '#rrggbb' as [r, g, b], never so dark or so light that it is lost on a floor.
    function paint(hex) {
        var c = String(hex || ''), hit = paints[c];
        if (hit) return hit;
        var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim()), s = m ? m[1] : '1e88e5';
        if (s.length === 3) s = s.replace(/./g, '$&$&');
        var rgb = [0, 2, 4].map(function (i) { return parseInt(s.slice(i, i + 2), 16); });
        var hi = Math.max.apply(null, rgb) / 255, lo = Math.min.apply(null, rgb) / 255, l = (hi + lo) / 2;
        if (l > 0.68) rgb = rgb.map(function (v) { return v * 0.68 / l; });
        else if (l < 0.38) rgb = blend(rgb, WHITE, (0.38 - l) / (1 - l));
        return (paints[c] = rgb);
    }
    function blend(a, b, k) { return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }
    function css(c, a) { return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + Math.round(clamp(a, 0, 1) * 1000) / 1000 + ')'; }
    function own(a) { return paint(a.color); }
    // The colour of the branch these agents share, null when they do not share one.
    function shared(list, branch) {
        var h = H(), id = branch;
        if (!id) { id = list[0].branch; for (var i = 1; i < list.length; i++) if (list[i].branch !== id) return null; }
        var b = id && h.branch ? h.branch(id) : null;
        return b ? paint(b.tint) : null;
    }

    // ================= the shape of a line =================
    // s: { x, y: points, at: length up to each, len }. From (x0, y0) to (x1, y1), bowed by off px (up, or to one side when the
    // line is steep), most at `peak` (0 - 1 of the way: it bends where something is in the way and is nearly straight
    // elsewhere). Steep ones bow early, to get round the person sitting between the two names.
    function trace(s, x0, y0, x1, y1, off, peak) {
        var dx = x1 - x0, dy = y1 - y0, d = Math.sqrt(dx * dx + dy * dy) || 1, side = dx >= 0 ? 1 : -1;
        var nx = side * dy / d, ny = -side * dx / d, p = 1 - 0.4 * clamp((Math.abs(dy) / (Math.abs(dx) + 1) - 1.5) / 1.5, 0, 1);
        peak = peak || 0.5;
        var n = off ? POINTS : 1, sum = 0, a = 2 * peak * p, b = 2 * (1 - peak) * p, top = Math.pow(peak, a) * Math.pow(1 - peak, b);
        for (var i = 0; i <= n; i++) {
            var t = i / n, k = off ? off * Math.pow(t, a) * Math.pow(1 - t, b) / top : 0;
            s.x[i] = x0 + dx * t + nx * k; s.y[i] = y0 + dy * t + ny * k;
            if (i) { var ex = s.x[i] - s.x[i - 1], ey = s.y[i] - s.y[i - 1]; sum += Math.sqrt(ex * ex + ey * ey); }
            s.at[i] = sum;
        }
        s.n = n; s.len = sum;
        return s;
    }
    function shape() { return { x: new Float64Array(POINTS + 1), y: new Float64Array(POINTS + 1), at: new Float64Array(POINTS + 1), n: 0, len: 0, off: 0, peak: 0.5, want: 0, wantPeak: 0.5, plannedAt: 0, sig: '', side: 0 }; }
    var spot = { x: 0, y: 0, tx: 1, ty: 0 };
    function pointAt(s, d) {
        var lo = 0, hi = s.n;
        while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.at[m] <= d) lo = m; else hi = m; }
        var ex = s.x[hi] - s.x[lo], ey = s.y[hi] - s.y[lo], l = s.at[hi] - s.at[lo] || 1, f = (d - s.at[lo]) / l;
        spot.x = s.x[lo] + ex * f; spot.y = s.y[lo] + ey * f; spot.tx = ex / l; spot.ty = ey / l;
        return spot;
    }
    // How much of the line (in steps of STEP px) lies on something it should not cross or, when both its ends are in view,
    // out of view; counted no further than "enough".
    var probe = null, sight = { w: 0, h: 0 };
    function inSight(x, y, edge) { return x >= edge && x <= sight.w - edge && y >= edge && y <= sight.h - edge; }
    function covered(x0, y0, x1, y1, off, peak, rects, enough) {
        var s = trace(probe || (probe = shape()), x0, y0, x1, y1, off, peak), n = clamp(Math.ceil(s.len / STEP), 6, 90), hits = 0, stay = inSight(x0, y0, 0) && inSight(x1, y1, 0);
        for (var i = 1; i < n && hits < enough; i++) {
            var p = pointAt(s, s.len * i / n);
            if (stay && !inSight(p.x, p.y, 4)) { hits++; continue; }
            for (var k = 0; k < rects.length; k++) {
                var r = rects[k];
                if (p.x > r.x - CLEAR && p.x < r.x + r.w + CLEAR && p.y > r.y - CLEAR && p.y < r.y + r.h + CLEAR) { hits++; break; }
            }
        }
        return hits;
    }
    // The bow that costs least, written into the shape as what it wants to be (off and peak). A pixel of bow costs 1, a step of
    // the line on something in the way TOUCH: a name is worth going round, brushing a corner is not worth a wide detour.
    var PEAKS = [0.5, 0.25, 0.75];
    function bowFor(s, x0, y0, x1, y1, rects) {
        var len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)), most = clamp(len * 0.5, 40, 220), was = s.want, at = s.wantPeak;
        var ax = Math.min(x0, x1) - most, ay = Math.min(y0, y1) - most, bx = Math.max(x0, x1) + most, by = Math.max(y0, y1) + most;
        rects = rects.filter(function (r) { return r.x < bx && r.x + r.w > ax && r.y < by && r.y + r.h > ay; });
        var best = 0, peak = 0.5, cost = covered(x0, y0, x1, y1, 0, 0.5, rects, Infinity) * TOUCH;
        for (var k = STEP; k <= most && k < cost; k += STEP) {
            for (var i = 0; i < 6 && k < cost; i++) {
                var off = i % 2 ? -k : k, c = k + TOUCH * covered(x0, y0, x1, y1, off, PEAKS[i >> 1], rects, Math.ceil((cost - k) / TOUCH));
                if (c < cost) { cost = c; best = off; peak = PEAKS[i >> 1]; }
            }
        }
        // (somebody walking by must not make it jump to and fro: it stays as it is while that is hardly worse)
        if (was && best && Math.abs(was) <= most && Math.abs(was) + TOUCH * covered(x0, y0, x1, y1, was, at, rects, Math.ceil((cost + STAY) / TOUCH) + 1) <= cost + STAY) return;
        s.want = best; s.wantPeak = peak;
    }
    var plans = 0;                                  // how many lines may be planned again in this frame
    // One number that changes with what is in the way.
    function signature(way) {
        var n = way.length;
        for (var i = 0; i < way.length; i++) { var r = way[i]; n = (n * 31 + Math.round(r.x / 2) * 7 + Math.round(r.y / 2) * 13 + Math.round((r.w + r.h) / 2)) % 1000000007; }
        return n;
    }
    function place(o, key, x0, y0, x1, y1, a, b, way, t, dt) {
        var s = o.shapes[key] || (o.shapes[key] = shape()), side = x1 >= x0 ? 1 : -1;
        if (s.side && side !== s.side) { s.off = -s.off; s.want = -s.want; }     // (one passed over the other: the same bow, seen from the other side)
        s.side = side;
        // (planned again only when it or anything in the office has moved, and a few lines a frame: the others have theirs)
        var first = !s.plannedAt, sig = Math.round(x0 / 2) + ',' + Math.round(y0 / 2) + ',' + Math.round(x1 / 2) + ',' + Math.round(y1 / 2) + ',' + way.sig;
        if (first || (sig !== s.sig && plans > 0 && t - s.plannedAt > PLAN_MS)) {
            s.sig = sig; plans--;
            bowFor(s, x0, y0, x1, y1, way.filter(function (r) { return r.face || (r.key !== a && r.key !== b); }));
            s.plannedAt = t;
            if (first || !s.off) s.peak = s.wantPeak;
            if (first) s.off = s.want;
        }
        if (s.off !== s.want || (s.want && s.peak !== s.wantPeak)) {
            var k = still() ? 1 : 1 - Math.exp(-dt / EASE_MS);
            s.off = Math.abs(s.want - s.off) < 0.4 ? s.want : s.off + (s.want - s.off) * k;
            if (s.want) s.peak = Math.abs(s.wantPeak - s.peak) < 0.004 ? s.wantPeak : s.peak + (s.wantPeak - s.peak) * k;
            if (s.off !== s.want || (s.want && s.peak !== s.wantPeak)) o.unsettled = true;
        }
        return trace(s, x0, y0, x1, y1, s.off, s.peak);
    }

    // ================= drawing =================
    function stroke(ctx, s, from, to, width, style) {
        if (to - from < 0.5) return;
        var p = pointAt(s, from), i = 1;
        ctx.beginPath(); ctx.moveTo(p.x, p.y);
        while (i < s.n && s.at[i] <= from) i++;
        for (; i < s.n && s.at[i] < to; i++) ctx.lineTo(s.x[i], s.y[i]);
        p = pointAt(s, to); ctx.lineTo(p.x, p.y);
        ctx.lineWidth = width; ctx.strokeStyle = style; ctx.stroke();
    }
    // Three small heads at the end of a piece of line that has the speaker's colour. `d`: how far along the first one is.
    function heads(ctx, s, d, dir, from, to, w, c, alpha) {
        var gap = w * 3.1, z = w * 1.3, tail = clamp(d - dir * gap * 4.2, from, to), tip = clamp(d, from, to);
        if (Math.abs(tip - tail) > 1) {
            var p = pointAt(s, tail), px = p.x, py = p.y; p = pointAt(s, tip);
            var g = ctx.createLinearGradient(px, py, p.x, p.y), k0 = clamp(1 - Math.abs(d - tail) / (gap * 4.2), 0, 1), k1 = clamp(1 - Math.abs(d - tip) / (gap * 4.2), 0, 1);
            g.addColorStop(0, css(c, alpha * k0)); g.addColorStop(0.5, css(c, alpha * Math.pow((k0 + k1) / 2, 1.3))); g.addColorStop(1, css(c, alpha * k1));
            stroke(ctx, s, Math.min(tail, tip), Math.max(tail, tip), w, g);
        }
        for (var k = 0; k < 3; k++) {
            var at = d - dir * k * gap;
            if (at < from + 2 || at > to - 2) continue;
            var q = pointAt(s, at), tx = q.tx * dir * z, ty = q.ty * dir * z, x = q.x, y = q.y;
            ctx.beginPath();
            ctx.moveTo(x + tx * 1.25, y + ty * 1.25); ctx.lineTo(x - tx * 0.75 - ty, y - ty * 0.75 + tx);
            ctx.lineTo(x - tx * 0.25, y - ty * 0.25); ctx.lineTo(x - tx * 0.75 + ty, y - ty * 0.75 - tx);
            ctx.closePath();
            ctx.fillStyle = ctx.strokeStyle = css(c, alpha * (1 - 0.17 * k)); ctx.lineWidth = 0.8;
            ctx.fill(); ctx.stroke();
        }
    }
    // The arrows of one speaker on one line. `dir` 1: from its start to its end; `late`: ms the arrows need to get here.
    function run(ctx, s, f, dir, late, from, to, w, c, alpha, t) {
        if (still()) { if (flowing(f, t)) heads(ctx, s, s.len / 2 + dir * w * 3, dir, from, to, w, c, alpha); return; }
        for (; f; f = f.old) {
            var T = trip(s.len), every = GAP / SPEED * 1000, age = t - f.at - late, last = f.until === null ? Infinity : f.until - f.at;
            for (var k = Math.max(0, Math.ceil((age - T * 1.25) / every)); k * every <= Math.min(age, last); k++) {
                var u = (age - k * every) / T;
                heads(ctx, s, dir > 0 ? u * s.len : (1 - u) * s.len, dir, from, to, w, c, alpha);
            }
        }
    }
    function line(ctx, o, s, ca, cb, w, look, alpha, grow, fromStart) {
        var L = s.len * grow, from = fromStart ? 0 : s.len - L, to = fromStart ? L : s.len, a = alpha * (look.idle + (look.talk - look.idle) * o.busy), style;
        stroke(ctx, s, from, to, w + 1, css(DARK, 0.16 * alpha));
        if (ca === cb) style = css(blend(ca, WHITE, look.white), a);
        else {
            style = ctx.createLinearGradient(s.x[0], s.y[0], s.x[s.n], s.y[s.n]);
            style.addColorStop(0.12, css(blend(ca, WHITE, look.white), a)); style.addColorStop(0.88, css(blend(cb, WHITE, look.white), a));
        }
        stroke(ctx, s, from, to, w, style);
        s.from = from; s.to = to;
    }
    function drawPair(ctx, o, way, w, look, t, dt, view) {
        var h = H(), a = h.agent(o.keys[0]), b = h.agent(o.keys[1]);
        if (!a || !b) return false;
        var A = h.tagOf(a), B = h.tagOf(b), x0 = A.x + A.w / 2, y0 = A.y + A.h / 2, x1 = B.x + B.w / 2, y1 = B.y + B.h / 2;
        if (!isFinite(x0 + y0 + x1 + y1) || Math.max(x0, x1) < -20 || Math.min(x0, x1) > view.w + 20 || Math.max(y0, y1) < -20 || Math.min(y0, y1) > view.h + 20) return false;
        var s = place(o, 'line', x0, y0, x1, y1, o.keys[0], o.keys[1], way, t, dt), c = shared([a, b]), ca = c || own(a), cb = c || own(b);
        if (s.len < 12) return false;
        line(ctx, o, s, ca, cb, w, look, o.alpha, o.grow, o.from !== o.keys[1]);
        if (o.flows[o.keys[0]]) run(ctx, s, o.flows[o.keys[0]], 1, 0, s.from, s.to, w, ca, o.alpha, t);
        if (o.flows[o.keys[1]]) run(ctx, s, o.flows[o.keys[1]], -1, 0, s.from, s.to, w, cb, o.alpha, t);
        return true;
    }
    function drawGroup(ctx, o, way, w, look, t, dt, view) {
        var h = H(), list = [], tags = [], keys = [], x = 0, top = Infinity, i;
        o.keys.forEach(function (key) {
            var a = h.agent(key), r = a && h.tagOf(a);
            if (!r || !isFinite(r.x + r.y)) return;
            list.push(a); tags.push(r); keys.push(key); x += r.x + r.w / 2; top = Math.min(top, r.y);
        });
        if (list.length < 2) return false;
        x /= list.length;
        // its name, a tag like the agents' own; the first place over them that is free: it stays there as long as it is
        var c = shared(list, o.branch), called = nameOf(o), tag = h.nameTag(o.owner, called.name, called.color || (c ? css(c, 1) : '#6b7a99')), hw = tag.w / 2 + HUB_GAP, hh = tag.h / 2 + HUB_GAP;
        var free = function (up) { var y = top - up; return !way.names.some(function (r) { return x + hw > r.x && x - hw < r.x + r.w && y + hh > r.y && y - hh < r.y + r.h; }); };
        if (o.hub < 0 || !free(HUB_UP[o.hub])) { for (i = 0; i < HUB_UP.length - 1 && !free(HUB_UP[i]); i++); o.hub = i; }
        var y = top - HUB_UP[o.hub];
        if (y < hh && top > hh) y = hh;
        if (x < -hw || x > view.w + hw || y < -400 || y > view.h + 40) return false;
        var point = c || (called.color ? paint(called.color) : [150, 160, 180]), shapes = [], far = 0;
        for (i = 0; i < list.length; i++) {
            var r = tags[i], s = shapes[i] = place(o, keys[i], r.x + r.w / 2, r.y + r.h / 2, x, y, keys[i], o.id, way, t, dt);
            line(ctx, o, s, c || own(list[i]), point, w, look, o.alpha, o.grow, true);
        }
        for (var who in o.flows) {
            var at = keys.indexOf(who), paintOf = c || (at >= 0 ? own(list[at]) : point);
            if (who !== PERSON && at < 0) continue;
            far = at >= 0 ? trip(shapes[at].len) : 0;
            for (i = 0; i < list.length; i++) run(ctx, shapes[i], o.flows[who], i === at ? 1 : -1, i === at ? 0 : far, shapes[i].from, shapes[i].to, w, paintOf, o.alpha, t);
        }
        way.names.push(o.tag = { key: o.id, x: x - tag.w / 2, y: y - tag.h / 2, w: tag.w, h: tag.h, art: tag, color: point });      // (the next group keeps clear of it)
        return true;
    }
    // What a group chat is called, and its own colour: its branch, or the name a person gave the group (known to those who
    // may see it), else just "Group chat".
    function nameOf(o) {
        var h = H(), b = o.branch && h.branch ? h.branch(o.branch) : null, pl = root.voPL;
        if (b) return { name: b.name || b.id, color: b.tint };
        var g = o.room && pl && pl.group ? pl.group('group:' + o.room, dirty) : null;
        return g ? { name: g.name, color: g.color } : { name: life.t('talkGroup'), color: '' };
    }
    // The names of the groups, over all lines (and under the agents' names, which come after).
    function drawTags(ctx, dt) {
        for (var id in talks) {
            var o = talks[id], r = o.tag;
            if (!r) { o.glow = 0; if (pointed === id) pointed = ''; continue; }
            var to = +(pointed === id);
            if (o.glow !== to) o.glow = still() ? to : clamp(o.glow + (to ? dt : -dt) / GLOW_MS, 0, 1);
            ctx.save();
            ctx.globalAlpha = o.alpha * smooth(o.grow);
            if (o.glow) H().tagGlow(r, css(r.color, 1), smooth(o.glow));
            H().drawTag(r.art, r.x, r.y);
            ctx.restore();
        }
    }
    // The chat behind a name, as the chat window knows it; '' when there is nothing here to open it with.
    function keyOf(o) {
        var pl = root.voPL, org = root.VOOrg;
        if (pl && pl.openGroup) return o.branch ? 'branch:' + o.branch : o.room ? 'group:' + o.room : '';
        return o.branch && org && org.openBranch ? 'branch:' + o.branch : '';
    }
    function within(r, x, y, ex, ey) { return x >= r.x - ex && x <= r.x + r.w + ex && y >= r.y - ey && y <= r.y + r.h + ey; }
    // The name under a point of the canvas. A finger gets 44 px, but never takes what lies squarely under it.
    function tagAt(x, y, touch) {
        var near = '';
        if (!on()) return near;
        for (var id in talks) {
            var o = talks[id], r = o.tag;
            if (!r || o.over || !keyOf(o)) continue;
            if (within(r, x, y, 0, 0)) return id;
            if (touch && within(r, x, y, Math.max(0, (44 - r.w) / 2), Math.max(0, (44 - r.h) / 2))) near = id;
        }
        return near && (H().agentAt(x, y) || H().inTheWay().some(function (r) { return !r.face && within(r, x, y, 0, 0); })) ? '' : near;
    }
    function click(x, y, touch) {
        var o = talks[tagAt(x, y, touch)], pl = root.voPL, org = root.VOOrg;
        if (!o) return false;
        if (pl && pl.openGroup) pl.openGroup(keyOf(o), { session: o.chat }); else org.openBranch(o.branch, 'talk');
        return true;
    }
    function hover(x, y) {
        var id = tagAt(x, y, false);
        if (id !== pointed) { pointed = id; dirty(); }
        return !!id;
    }
    function draw(ctx, viewW, viewH) {
        var h = H(), any = false, id;
        for (id in talks) { any = true; break; }
        if (!any || errors >= 5 || !h || !h.tagOf || !on() || (h.editMode && h.editMode())) { drawnAt = 0; for (id in talks) talks[id].tag = null; return; }
        var t = now(), dt = drawnAt ? Math.min(200, t - drawnAt) : 16, S = root.VOStack, calm = still(), view = { w: viewW, h: viewH };
        drawnAt = t;
        ctx.save();
        try {
            var look = S && S.smoothOn && S.smoothOn() ? LOOK.smooth : LOOK.flat, w = clamp(2.4 + (h.scale() - 0.93) * 0.6, 2, 3.4), names = h.inTheWay().slice(), way = names.slice();
            for (id in talks) if (talks[id].tag) { way.push(talks[id].tag); talks[id].tag = null; }      // (lines go round the groups' names, where they were last)
            way.names = names;
            way.sig = signature(way); plans = PLANS; sight.w = viewW; sight.h = viewH;
            ctx.lineCap = 'round'; ctx.lineJoin = 'round';
            for (id in talks) {
                var o = talks[id], speaks = false;
                for (var who in o.flows) if (flowing(o.flows[who], t)) speaks = true;
                o.alpha = calm ? (o.over ? 0 : 1) : clamp(o.alpha + dt / (o.over ? -FADE_MS : GROW_MS / 2), 0, 1);
                o.busy = calm ? +speaks : clamp(o.busy + (speaks ? dt : -dt) / 300, 0, 1);
                o.grow = calm ? 1 : smooth((t - o.born) / GROW_MS);
                o.unsettled = false;
                if (o.alpha > 0) (o.pair ? drawPair : drawGroup)(ctx, o, way, w, look, t, dt, view);
            }
            drawTags(ctx, dt);
        } catch (e) {
            if (++errors === 1 && root.console) root.console.warn('Office life: the conversation lines failed', e);
        }
        ctx.restore();
    }
    function clear() { talks = Object.create(null); count = 0; moving = false; pointed = ''; dirty(); }

    root.VOTalk = { draw: draw, _paint: paint };
    root.VOTalk.feature = life.feature('talk', {
        setting: 'talkLines',
        order: 26,
        onState: onState,
        onEvent: onEvent,
        update: update,
        isBusy: function () { return moving; },
        onRoster: dirty,
        click: click,
        hover: hover,
        reset: function (reason) { if (reason === 'calm') dirty(); else clear(); },
        // tests and debugging
        _debug: function () {
            var t = now();
            return { moving: moving, errors: errors, talks: Object.keys(talks).map(function (id) {
                var o = talks[id], open = {}, flows = {};
                Object.keys(o.open).forEach(function (who) { open[who] = o.open[who].phase; });
                Object.keys(o.flows).forEach(function (who) { flows[who] = flowing(o.flows[who], t); });
                return { id: id, keys: o.keys.slice(), branch: o.branch || '', open: open, flows: flows, over: !!o.over, alpha: o.alpha, glow: o.glow,
                    tag: o.tag && { name: o.owner.name, color: o.owner.color, x: o.tag.x, y: o.tag.y, w: o.tag.w, h: o.tag.h },
                    bows: Object.keys(o.shapes).map(function (k) { return { key: k, off: Math.round(o.shapes[k].off), peak: o.shapes[k].peak, len: Math.round(o.shapes[k].len) }; }) };
            }) };
        }
    });
})(typeof window !== 'undefined' ? window : globalThis);
