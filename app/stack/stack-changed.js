// What changed between two pictures of the office (used by stack-gl.js, 3D Retro, and stack-hi.js, 3D High).
//
// Both keep their last picture and draw again only the rectangles a changed piece can reach. Here is what they share:
// lists of rectangles, a turned box seen through a projection, and the comparison of two lists of pieces.
// README.md, "Only what changed".
(function () {
    'use strict';
    var S = window.VOStack = window.VOStack || {};

    // Rectangles [x0, y0, x1, y1]: joined where one round both is hardly larger, never more than a dozen.
    function area(r) { return (r[2] - r[0]) * (r[3] - r[1]); }
    function union(a, b) { return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]; }
    // Adds one, cut to w x h (and to what lies above low). false: nothing of it is inside.
    function add(list, x0, y0, x1, y1, w, h, low) {
        x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(low || 0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
        if (!(x1 > x0 && y1 > y0)) return false;
        var r = [x0, y0, x1, y1], i, u;
        for (i = 0; i < list.length; i++) {
            u = union(list[i], r);
            if (area(u) <= (area(list[i]) + area(r)) * 1.2 + 2048) { r = u; list.splice(i, 1); i = -1; }
        }
        list.push(r);
        while (list.length > 12) {
            var best = 1, less = Infinity;
            for (i = 1; i < list.length; i++) { var grow = area(union(list[0], list[i])) - area(list[i]); if (grow < less) { less = grow; best = i; } }
            u = union(list[0], list[best]); list.splice(best, 1); list.shift(); add(list, u[0], u[1], u[2], u[3], w, h, low);
        }
        return true;
    }
    // The rectangles to draw: all of the picture above low when everything changed or most of it did.
    function regions(list, all, w, h, low) {
        var sum = 0;
        for (var i = 0; i < list.length; i++) sum += area(list[i]);
        if (!all && sum <= w * (h - low) * 0.7) return list;
        return low < h ? [[0, low, w, h]] : [];
    }
    function sameList(a, b) {
        if (!a || a.length !== b.length) return false;
        for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
    }

    // Every projection used is a plain sum: f(world) = a x + b y + c z + d. Its smallest and largest value (lo, hi) on a
    // piece's box: r.g.box in its own measure, turned (cs, sn), moved (x, y, z) and swaying by up to r.reach.
    function span(r, a, b, c, d) {
        var B = r.g.box, cs = r.cs, sn = r.sn, e = r.reach, u = a * cs + b * sn, v = b * cs - a * sn, k = a * r.x + b * r.y + c * r.z + d;
        var u0 = u * (B[0] - e), u1 = u * (B[3] + e), v0 = v * (B[1] - e), v1 = v * (B[4] + e), w0 = c * B[2], w1 = c * B[5];
        O.lo = k + (u0 < u1 ? u0 : u1) + (v0 < v1 ? v0 : v1) + (w0 < w1 ? w0 : w1);
        O.hi = k + (u0 < u1 ? u1 : u0) + (v0 < v1 ? v1 : v0) + (w0 < w1 ? w1 : w0);
    }

    // The pieces of this picture and of the last one. They come in the same order every time: compared one by one, or from
    // both ends when one came or went. each(piece, its last self or null, differs(piece, last)) for every piece of now,
    // gone(piece) for what is no longer there. differs: 0 the same, 1 other colours in the same place, 2 another shape or place.
    function compare(items, old, differs, each, gone) {
        var n = items.length, m = old.length, head = 0, tail = 0, i;
        if (n === m) {
            for (i = 0; i < n; i++) each(items[i], old[i], differs(items[i], old[i]));
            return;
        }
        while (head < n && head < m && !differs(items[head], old[head])) head++;
        while (tail < n - head && tail < m - head && !differs(items[n - 1 - tail], old[m - 1 - tail])) tail++;
        for (i = 0; i < n; i++) { var o = i < head ? old[i] : i >= n - tail ? old[m - n + i] : null; each(items[i], o, o ? 0 : 2); }
        for (i = head; i < m - tail; i++) gone(old[i]);
    }

    // When a screen's picture moves on, in whole steps: a line of code now and then (each desk at its own moment), the slow
    // colours of a TV and the faint shimmer of an idle display. (Fractions of the plants' 15 steps a second.)
    var TV_HZ = 7.5, DISPLAY_HZ = 3.75;
    function screenStep(state, id, time) {
        return state < 1.5 ? Math.floor(time * 0.9 + (id * 0.61803398875 % 1) * 10) : Math.floor(time * (state < 2.5 ? DISPLAY_HZ : TV_HZ));
    }

    var O = S.changed = { area: area, union: union, add: add, regions: regions, sameList: sameList, span: span, lo: 0, hi: 0, compare: compare, screenStep: screenStep, TV_HZ: TV_HZ, DISPLAY_HZ: DISPLAY_HZ };
})();
