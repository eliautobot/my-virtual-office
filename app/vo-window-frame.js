/* One way to move and size the office's floating windows (v0.16.1): the grab zones and the gesture, shared.

   Every movable window (the Host-Caster window, the chat windows, the Agent Browser, the Agent PC, the agent
   workspace, SMS) attaches here and keeps only what is its own: its geometry rules (docked, snapped, floating,
   maximized), as callbacks. This file owns the rest, the same for all of them:
   - the grab zones: four edges and four corners, mostly OUTSIDE the window's border so they never take a click from
     what is inside it (a few px reach in), generous with a mouse (edges ~11 px, corners ~20 px) and larger with a
     finger (edges ~24 px, corners ~42 px: (pointer: coarse)); a corner reaches far out but only the edge's thin band
     in, so a button in a corner of the title bar keeps its clicks. A side with no room outside it (the window against
     the screen's edge) grows inward instead, so it can still be grabbed. vo-window-frame.css;
   - the gesture: Pointer Events (mouse, pen and touch alike) with pointer capture, touch-action none (a finger drag
     never scrolls the page), a small move threshold on the title bar (a tap or a double-click stays one), the cursor
     held for the whole gesture, the window's iframes deaf while it lasts (they would swallow the pointer), one update
     per frame; Escape (or the browser taking the pointer) puts the window back where it started, a lost pointer
     ends it where it is.
   window.VOWindowFrame:
     attach(win, opts) -> { update(), detach(), host }   win: the window element (positioned; not clipping: overflow
       visible, see vo-window-frame.css); opts:
         head       the element(s) a press on moves the window (its title bar), or a function returning them
         noDrag     what in the head never starts a move (buttons, inputs, links...: a default list)
         grips      the edges and corners to offer (default all eight: 'n','e','s','w','ne','nw','se','sw'); false: none
         zones()    -> the ones of those shown now (a layout where some edges don't size it); null/absent: all
         can(kind, dir, ev) -> false: not now (a maximized or phone-layout window), the press goes to the page
         start(kind, dir, p) -> false cancels; p = { x, y, type }
         move(dx, dy, p, kind, dir)   from where the gesture started
         end(p, kind, dir)            p.cancelled when it was not finished
         dblclick(ev)                 on the head (maximize...)
         frames: true                 the window's iframes take no pointer events during a gesture
         hostIn: element | 'after'    a window that clips its content (overflow hidden, rounded corners): its zones go
                                      in this element instead (not clipping), or right after the window ('after'), kept
                                      over the window's rect (fixed), at its z-index, gone while it is hidden
     moved(rect, dx, dy, bounds, keep) / resized(rect, dir, dx, dy, opts) -> rect: the common geometry, for windows
       without rules of their own ({ left, top, width, height }; bounds { left, top, right, bottom })
     metrics() -> the grab zone sizes in use now (tests, docs) */
(function (root) {
  'use strict';

  var DIRS = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'];
  var NO_DRAG = 'button, a, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="slider"], [role="menuitem"], [data-no-drag], .vo-wf';
  var CURSOR = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', move: 'grabbing' };
  var attached = typeof WeakMap === 'function' ? new WeakMap() : null;
  var active = null;   // the gesture going on (one at a time)

  function coarse() { try { return root.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } }
  /** The zone sizes (px): outside / inside the border for edges and corners. Mirrors vo-window-frame.css. */
  function metrics() {
    return coarse() ? { out: 18, in: 6, cornerOut: 30, cornerIn: 12 } : { out: 8, in: 3, cornerOut: 13, cornerIn: 7 };
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function viewport() { return { left: 0, top: 0, right: root.innerWidth, bottom: root.innerHeight }; }

  /** A rect moved by (dx, dy), at least `keep` px of it (default 48) left on screen and its top never above bounds. */
  function moved(r, dx, dy, bounds, keep) {
    var b = bounds || viewport(), k = keep == null ? 48 : keep;
    return { left: clamp(r.left + dx, b.left - r.width + k, b.right - k), top: clamp(r.top + dy, b.top, b.bottom - Math.min(k, r.height)), width: r.width, height: r.height };
  }
  /** A rect sized from one edge or corner: the opposite edges stay put; o = { min: {width, height}, max: {width,
   *  height}, bounds } (the edge held never goes past bounds, the size never under min nor over max). */
  function resized(r, dir, dx, dy, o) {
    o = o || {};
    var b = o.bounds || viewport(), min = o.min || { width: 200, height: 160 }, max = o.max || { width: Infinity, height: Infinity };
    var left = r.left, top = r.top, right = r.left + r.width, bottom = r.top + r.height;
    if (dir.indexOf('w') >= 0) left = clamp(r.left + dx, Math.max(b.left, right - max.width), right - min.width);
    else if (dir.indexOf('e') >= 0) right = clamp(right + dx, left + min.width, Math.min(b.right, left + max.width));
    if (dir.indexOf('n') >= 0) top = clamp(r.top + dy, Math.max(b.top, bottom - max.height), bottom - min.height);
    else if (dir.indexOf('s') >= 0) bottom = clamp(bottom + dy, top + min.height, Math.min(b.bottom, top + max.height));
    return { left: left, top: top, width: right - left, height: bottom - top };
  }

  function heads(o) {
    var h = typeof o.head === 'function' ? o.head() : o.head;
    if (!h) return [];
    return h.length != null && !h.nodeType ? Array.prototype.slice.call(h) : [h];
  }

  function attach(win, opts) {
    if (!win || win.nodeType !== 1) return null;
    if (attached && attached.has(win)) { var prev = attached.get(win); prev.detach(); }
    var o = Object.assign({ grips: DIRS, frames: true, noDrag: NO_DRAG }, opts || {});
    var host = document.createElement('div');
    host.className = 'vo-wf';
    host.setAttribute('aria-hidden', 'true');
    (o.grips || []).forEach(function (d) {
      if (DIRS.indexOf(d) < 0) return;
      var g = document.createElement('div');
      g.className = 'vo-wf-g vo-wf-' + d;
      g.dataset.wf = d;
      host.appendChild(g);
    });
    win.classList.add('vo-wf-win');
    function place() {
      // (never while a gesture holds one of its zones: moving it in the page would drop the pointer)
      if (active && active.win === win) return;
      if (!o.hostIn) { if (host.parentNode !== win) win.appendChild(host); return; }
      if (o.hostIn === 'after') {
        // beside the window, after it (the same z-index paints it on top)
        var p = win.parentNode;
        if (p && (host.parentNode !== p || !(win.compareDocumentPosition(host) & 4))) p.insertBefore(host, win.nextSibling);
      } else if (host.parentNode !== o.hostIn) o.hostIn.appendChild(host);
    }
    if (o.hostIn) host.classList.add('vo-wf-fixed');
    place();

    // ---- the gesture
    function begin(ev, kind, dir, target) {
      if (active || ev.isPrimary === false) return false;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return false;
      if (o.can && o.can(kind, dir, ev) === false) return false;
      var g = { win: win, kind: kind, dir: dir, id: ev.pointerId, target: target, x0: ev.clientX, y0: ev.clientY,
        type: ev.pointerType || 'mouse', started: false, pending: null, raf: 0, frames: [], ended: false };
      active = g;
      try { target.setPointerCapture(ev.pointerId); } catch (e) { /* a synthetic event: listen on the document */ }
      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onCancel);
      target.addEventListener('lostpointercapture', onLost);
      document.addEventListener('keydown', onKey, true);
      // (a resize starts at once; a move once the pointer has gone a few px: onMove)
      if (kind !== 'move' && !startNow(g, ev)) { finish(g, true, true); return false; }
      return true;
    }
    function startNow(g, ev) {
      var p = { x: ev.clientX, y: ev.clientY, type: g.type };
      if (o.start && o.start(g.kind, g.dir, p) === false) return false;
      g.started = true;
      win.classList.add('vo-wf-active', g.kind === 'move' ? 'vo-wf-moving' : 'vo-wf-sizing');
      document.documentElement.classList.add('vo-wf-busy');
      document.documentElement.style.setProperty('--vo-wf-cursor', CURSOR[g.kind === 'move' ? 'move' : g.dir]);
      if (o.frames) win.querySelectorAll('iframe, embed, object').forEach(function (f) { g.frames.push([f, f.style.pointerEvents]); f.style.pointerEvents = 'none'; });
      // (the keys come back to the office for the gesture: a page inside the window would keep Escape to itself)
      var ae = document.activeElement;
      if (ae && /^(IFRAME|EMBED|OBJECT)$/.test(ae.tagName) && win.contains(ae)) { try { ae.blur(); } catch (e) { /* fine */ } }
      return true;
    }
    function onMove(ev) {
      var g = active;
      if (!g || ev.pointerId !== g.id) return;
      if (!g.started) {
        var t = g.type === 'mouse' ? 4 : 8;
        if (Math.abs(ev.clientX - g.x0) < t && Math.abs(ev.clientY - g.y0) < t) return;
        if (!startNow(g, ev)) { finish(g, true, true); return; }
      }
      if (ev.cancelable) ev.preventDefault();
      g.pending = { x: ev.clientX, y: ev.clientY };
      if (!g.raf) g.raf = requestAnimationFrame(function () { flush(g); });
    }
    function flush(g) {
      g.raf = 0;
      if (!g.pending || g.ended) return;
      var p = { x: g.pending.x, y: g.pending.y, type: g.type };
      if (o.move) o.move(p.x - g.x0, p.y - g.y0, p, g.kind, g.dir);
      if (o.hostIn) update();
    }
    function onUp(ev) { var g = active; if (!g || ev.pointerId !== g.id) return; g.pending = { x: ev.clientX, y: ev.clientY }; finish(g, false); }
    function onCancel(ev) { var g = active; if (g && ev.pointerId === g.id) finish(g, true); }
    function onLost(ev) { var g = active; if (g && ev.pointerId === g.id && !g.ended) finish(g, false); }
    // (Escape cancels the gesture and nothing else: not the window's own Escape, closing it)
    function onKey(ev) { if (ev.key === 'Escape' && active) { ev.preventDefault(); ev.stopPropagation(); finish(active, true); } }
    function finish(g, cancelled, quiet) {
      if (g.ended) return;
      if (g.raf) { cancelAnimationFrame(g.raf); g.raf = 0; }
      if (g.started && !cancelled) flush(g);   // (the last position, still waiting for its frame)
      // cancelled (Escape, the browser took the pointer): back where it started, then the window's own end
      else if (g.started && o.move) { try { o.move(0, 0, { x: g.x0, y: g.y0, type: g.type }, g.kind, g.dir); } catch (e) { /* its own */ } }
      g.ended = true;
      g.target.removeEventListener('pointermove', onMove);
      g.target.removeEventListener('pointerup', onUp);
      g.target.removeEventListener('pointercancel', onCancel);
      g.target.removeEventListener('lostpointercapture', onLost);
      document.removeEventListener('keydown', onKey, true);
      try { if (g.target.hasPointerCapture && g.target.hasPointerCapture(g.id)) g.target.releasePointerCapture(g.id); } catch (e) { /* gone */ }
      g.frames.forEach(function (f) { f[0].style.pointerEvents = f[1]; });
      win.classList.remove('vo-wf-active', 'vo-wf-moving', 'vo-wf-sizing');
      document.documentElement.classList.remove('vo-wf-busy');
      document.documentElement.style.removeProperty('--vo-wf-cursor');
      if (active === g) active = null;
      if (g.started && !quiet && o.end) {
        var p = g.pending || { x: g.x0, y: g.y0 };
        o.end({ x: p.x, y: p.y, type: g.type, cancelled: !!cancelled }, g.kind, g.dir);
      }
      update();
    }

    function onGrip(ev) {
      var d = ev.currentTarget.dataset.wf;
      if (begin(ev, 'resize', d, ev.currentTarget)) { ev.preventDefault(); ev.stopPropagation(); }
    }
    function onHead(ev) {
      if (win.closest?.(".ah-page")) return;
      if (ev.target.closest && ev.target.closest(o.noDrag)) return;
      var target = ev.currentTarget;
      if (begin(ev, 'move', null, target) && ev.pointerType !== 'mouse') ev.preventDefault();
      // (a mouse press is left alone until it moves: a click or a double-click on the title stays one)
    }
    function onHeadMouse(ev) {   // the press itself: no text selection, no native drag of an image in the title
      if (ev.target.closest && ev.target.closest(o.noDrag)) return;
      if (o.can && o.can('move', null, ev) === false) return;
      ev.preventDefault();
    }
    function onDbl(ev) { if (o.dblclick && !(ev.target.closest && ev.target.closest(o.noDrag))) o.dblclick(ev); }
    // (mousedown too: no text selected from a zone; and it makes a zone a tap target for the browser's touch
    // adjustment, which otherwise hands a finger on a zone to a button nearby)
    function onGripMouse(ev) { ev.preventDefault(); }
    var grips = Array.prototype.slice.call(host.children);
    grips.forEach(function (g) { g.addEventListener('pointerdown', onGrip); g.addEventListener('mousedown', onGripMouse); });
    var headEls = [];
    function bindHeads() {
      headEls.forEach(function (h) { h.removeEventListener('pointerdown', onHead); h.removeEventListener('mousedown', onHeadMouse); h.removeEventListener('dblclick', onDbl); h.classList.remove('vo-wf-head'); });
      headEls = heads(o);
      headEls.forEach(function (h) { h.addEventListener('pointerdown', onHead); h.addEventListener('mousedown', onHeadMouse); h.addEventListener('dblclick', onDbl); h.classList.add('vo-wf-head'); });
    }
    bindHeads();

    // ---- a side against the screen's edge grows its zone inward (nothing can be grabbed outside the screen)
    var last = '', lastGeo = '';
    function update() {
      if (!win.isConnected) return;
      // No zones while the window can't be sized (maximized, the phone layout) or isn't there to see: closed, faded
      // out, click-through, inert or parked off the screen (a zone takes the pointer on its own: it would catch presses
      // over an empty spot, or peek in at the screen's edge over the office's own buttons).
      var r = win.getBoundingClientRect(), m = metrics(), vw = root.innerWidth, vh = root.innerHeight;
      var cs = root.getComputedStyle(win);
      var gone = !r.width || !r.height || cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none' ||
        Number(cs.opacity) < 0.05 || !!(win.closest && win.closest('[inert]')) ||
        r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw;
      var off = gone || !!(o.can && o.can('resize', null, null) === false);
      if (host.hidden !== off) host.hidden = off;
      if (typeof o.zones === 'function') {
        var now = o.zones();
        grips.forEach(function (g) { var h = !!now && now.indexOf(g.dataset.wf) < 0; if (g.hidden !== h) g.hidden = h; });
      }
      if (o.hostIn) {   // (over the window, which clips: kept on its rect and its z-index)
        place();
        var z = cs.zIndex, geo = [r.left, r.top, r.width, r.height, z].join(',');
        if (geo !== lastGeo) {
          lastGeo = geo;
          host.style.left = r.left + 'px'; host.style.top = r.top + 'px'; host.style.width = r.width + 'px'; host.style.height = r.height + 'px';
          host.style.zIndex = z && z !== 'auto' ? z : '';
        }
      }
      var room = { n: r.top, s: vh - r.bottom, w: r.left, e: vw - r.right }, sides = {}, key = '';
      ['n', 'e', 's', 'w'].forEach(function (s) {
        var out = clamp(Math.floor(room[s]), 0, m.out), cout = clamp(Math.floor(room[s]), 0, m.cornerOut);
        sides[s] = [out, m.in + (m.out - out), cout, m.cornerIn + (m.cornerOut - cout)];
        key += s + sides[s].join(',') + ';';
      });
      if (key === last) return key;   // (called often: a style written only when it changes)
      last = key;
      ['n', 'e', 's', 'w'].forEach(function (s) {
        host.style.setProperty('--wf-o-' + s, sides[s][0] + 'px');
        host.style.setProperty('--wf-i-' + s, sides[s][1] + 'px');
        host.style.setProperty('--wf-co-' + s, sides[s][2] + 'px');
        host.style.setProperty('--wf-ci-' + s, sides[s][3] + 'px');
      });
      return key;
    }
    var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(function () { update(); }) : null;
    if (ro) ro.observe(win);
    var mo = typeof MutationObserver === 'function' ? new MutationObserver(function () { if (!active) update(); }) : null;
    if (mo) mo.observe(win, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-hidden'] });
    var onWin = function () { update(); };
    root.addEventListener('resize', onWin);
    win.addEventListener('pointerenter', onWin);
    win.addEventListener('transitionend', onWin);   // (a window that glides or pops to its place: its zones follow)
    win.addEventListener('animationend', onWin);
    update();

    var api = {
      host: host,
      update: update,
      rebind: bindHeads,
      detach: function () {
        if (active && active.win === win) finish(active, true);
        grips.forEach(function (g) { g.removeEventListener('pointerdown', onGrip); g.removeEventListener('mousedown', onGripMouse); });
        headEls.forEach(function (h) { h.removeEventListener('pointerdown', onHead); h.removeEventListener('mousedown', onHeadMouse); h.removeEventListener('dblclick', onDbl); h.classList.remove('vo-wf-head'); });
        if (ro) ro.disconnect();
        if (mo) mo.disconnect();
        root.removeEventListener('resize', onWin);
        win.removeEventListener('pointerenter', onWin);
        win.removeEventListener('transitionend', onWin);
        win.removeEventListener('animationend', onWin);
        host.remove();
        win.classList.remove('vo-wf-win');
        if (attached) attached.delete(win);
      }
    };
    if (attached) attached.set(win, api);
    return api;
  }

  root.VOWindowFrame = {
    attach: attach, moved: moved, resized: resized, metrics: metrics, DIRS: DIRS.slice(), NO_DRAG: NO_DRAG,
    of: function (win) { return attached && attached.get(win) || null; },
    busy: function () { return !!active; }
  };
})(typeof window !== 'undefined' ? window : this);
