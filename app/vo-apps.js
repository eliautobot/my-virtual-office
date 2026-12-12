/* Apps built into the office (v0.15; the server side is vo_apps.py). Each app has an icon in the office's top-left
   corner and opens in a window of its own that moves and resizes like the office's other windows (full screen on a
   phone). The first app is Host-Caster, the AI radio: its icon glows while music plays and brighter while a host
   talks; closing its window keeps the music going (the icon's menu stops it). While it plays, the office's own
   background music pauses, and while one of the office's agents speaks Host-Caster plays quieter (both can be
   switched off in Settings > Apps, per browser).

   Host-Caster runs in a frame on this page (same origin, served by the office at /apps/hostcaster/). The two talk
   with postMessage, checked both ways (this origin, that window, `source` 'vo' or 'hostcaster'); Host-Caster's side is
   its core/native/office.ts. Host-Caster's account, plans and settings are its own: the office only shows it.

   The radio studio (v0.16): Host-Caster's status also says whether its account works, the station's line-up of hosts,
   who is speaking and the radio's phase, and while music plays a groove message (~10 a second: tempo, the last beat,
   loudness, the section, the style). The office reads them through VOApps.radio (radio/radio-office.js: the hosts in
   the office, the dancing, the studio's lights). With a Radio Studio in the office, Host-Caster loads in the
   background (hidden, its hello says background: true) so the office knows the account and the line-up without the
   window open; it never starts playing by itself.

   window.VOApps = { open(id), close(id), stop(id), toggle(id), mountSettings(host), status(id), openView(view, hostId),
     radio: { status(), subscribe(fn), want(reason, on) } } */
(function () {
  'use strict';
  var APP = 'hostcaster';
  var NAME = 'Host-Caster';
  var PROTOCOL = 1;
  var PREFS_KEY = 'vo.apps.hostcaster.v1';
  var GEOM_KEY = 'vo.apps.hostcaster.window.v1';
  // duckLevel: how loud Host-Caster plays while an agent talks, a share of its own volume (0-0.5; 0.15 by default: low
  // enough that the agent is heard clearly over music and the host)
  var DEFAULT_PREFS = { glow: '#ff2d2d', pauseOfficeMusic: true, duckForAgents: true, duckLevel: 0.15 };
  var DUCK_MAX = 0.5;
  var GLOWS = [['Red', '#ff2d2d'], ['Orange', '#ff7a1a'], ['Gold', '#ffc400'], ['Green', '#22c55e'], ['Blue', '#3b82f6'], ['Purple', '#a855f7'], ['White', '#f4f4f5']];
  var MIN_W = 360, MIN_H = 320;

  var info = null;          // GET /api/apps entry
  var prefs = readPrefs();
  var status = { playing: false, talking: false, title: '', artist: '' };
  var full = null;            // the whole status, checked (VORadioCore.normStatus); null while no frame answers
  var radioSubs = [], wants = {}, pendingOpen = null;
  var tray = null, button = null, live = null, menu = null;
  var win = null, frame = null, ready = false, pendingHash = '', background = false;
  var wf = null;              // the shared move / size gesture of the window (vo-window-frame.js)
  var vol = null;             // the volume pill on the window (Settings > Sound > Host-Caster, the same setting)
  var ducked = false, duckSent = 1, holding = false;
  var listeners = [];

  function readPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return {
        glow: /^#[0-9a-f]{6}$/i.test(p.glow || '') ? p.glow : DEFAULT_PREFS.glow,
        pauseOfficeMusic: p.pauseOfficeMusic !== false,
        duckForAgents: p.duckForAgents !== false,
        duckLevel: typeof p.duckLevel === 'number' && isFinite(p.duckLevel) ? Math.max(0, Math.min(DUCK_MAX, p.duckLevel)) : DEFAULT_PREFS.duckLevel
      };
    } catch (e) { return Object.assign({}, DEFAULT_PREFS); }
  }
  function savePrefs(delta) {
    prefs = Object.assign({}, prefs, delta);
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* private mode */ }
    paintTray();
    syncSound();
    emit();
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svgIcon(name) {
    if (window.VOUI && typeof window.VOUI.icon === 'function') return window.VOUI.icon(name);
    var s = el('span', '', '');
    return s;
  }
  function toast(text, kind) {
    if (window.VOUI && typeof window.VOUI.toast === 'function') window.VOUI.toast(text, { kind: kind || 'info', duration: 6000 });
  }
  function api(method, path, body) {
    var opts = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error && data.error.message) || ('The office answered ' + res.status));
          err.code = data && data.error && data.error.code;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }
  function emit() { listeners.forEach(function (cb) { try { cb(); } catch (e) { /* a settings page that closed */ } }); }

  // ---------------------------------------------------------------- the icon in the corner
  function buildTray() {
    if (tray) return;
    var stage = document.querySelector('.game-wrapper');
    if (!stage) return;
    tray = el('div', 'vo-app-tray');
    tray.setAttribute('role', 'toolbar');
    tray.setAttribute('aria-label', 'Apps');
    button = el('button', 'vo-app-launch');
    button.type = 'button';
    button.dataset.app = APP;
    button.setAttribute('aria-haspopup', 'dialog');
    var img = el('img', 'vo-app-launch-icon');
    img.alt = '';
    img.src = (info && info.icon) || '/apps/hostcaster/logo.svg';
    img.draggable = false;
    button.appendChild(img);
    button.appendChild(el('span', 'vo-app-launch-badge'));
    live = el('span', 'vo-app-sr');
    live.setAttribute('aria-live', 'polite');
    button.appendChild(live);
    button.addEventListener('click', function () { toggle(); });
    button.addEventListener('contextmenu', function (e) { e.preventDefault(); openMenu(button); });
    // a long press opens the menu on touch screens
    var pressTimer = null;
    button.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'touch') return;
      pressTimer = setTimeout(function () { pressTimer = null; button.dataset.longPress = '1'; openMenu(button); }, 550);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
      button.addEventListener(t, function () { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } });
    });
    button.addEventListener('click', function (e) {
      if (button.dataset.longPress) { delete button.dataset.longPress; e.stopImmediatePropagation(); }
    }, true);
    tray.appendChild(button);
    stage.appendChild(tray);
    paintTray();
    followMiniMap();
  }

  // The office's mini-map is drawn in the canvas's top-left corner while the office is zoomed in past its whole size
  // (game.js _miniMapRect: canvas px, null when hidden). The icon sits just under it then, and back in the corner when
  // it hides (gliding: vo-apps.css), so neither covers the other.
  var mapSig = null;
  function placeTray() {
    var r = window._miniMapRect, cv = document.getElementById('officeCanvas');
    var sig = r && cv ? r.x + ',' + r.y + ',' + r.w + ',' + r.h + '|' + window.innerWidth + 'x' + window.innerHeight : '';
    if (sig === mapSig) return;
    mapSig = sig;
    if (!sig || !tray.parentNode) { tray.style.top = ''; return; }
    var a = cv.getBoundingClientRect(), b = tray.parentNode.getBoundingClientRect();
    // (the map's frame reaches 4 px past it; 8 px of air under the frame)
    tray.style.top = Math.round(a.top - b.top + r.y + r.h + 4 + 8) + 'px';
  }
  function followMiniMap() {
    if (!tray) return;
    placeTray();
    requestAnimationFrame(followMiniMap);
  }

  // Settings > Sound's Host-Caster slider: only while Host-Caster is in the office
  function paintSoundRow() {
    var row = document.getElementById('vo-snd-hostcaster-row');
    if (row) row.hidden = !(info && info.installed && info.shown);
  }

  function paintTray() {
    paintSoundRow();
    if (!button) return;
    var shown = !!(info && info.installed && info.shown);
    tray.hidden = !shown;
    button.style.setProperty('--vo-app-glow', prefs.glow);
    button.classList.toggle('is-playing', status.playing && !status.talking);
    button.classList.toggle('is-talking', status.talking);
    button.classList.toggle('is-open', isShown());
    button.classList.toggle('has-update', !!(info && info.update && info.update.available));
    button.setAttribute('aria-pressed', isShown() ? 'true' : 'false');
    var what = status.talking ? 'a host is talking' : status.playing ? 'playing' + (status.title ? ': ' + status.title + (status.artist ? ' by ' + status.artist : '') : '') : '';
    var label = NAME + (what ? ', ' + what : '') + (frame && !isShown() ? ' (open in the background)' : '');
    button.setAttribute('aria-label', label);
    button.title = label + '. Right-click or long-press for more.';
  }

  function openMenu(anchor) {
    closeMenu();
    menu = el('div', 'vo-app-menu');
    menu.setAttribute('role', 'menu');
    var items = [
      [isShown() ? 'Hide ' + NAME : 'Open ' + NAME, function () { toggle(); }],
      ['Stop ' + NAME, function () { stop(); }, !frame],
      [NAME + ' settings', function () { openSettings(); }]
    ];
    items.forEach(function (it) {
      var b = el('button', 'vo-app-menu-item', it[0]);
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.disabled = !!it[2];
      b.addEventListener('click', function () { closeMenu(); it[1](); });
      menu.appendChild(b);
    });
    document.body.appendChild(menu);
    var r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.left)) + 'px';
    menu.style.top = Math.min(window.innerHeight - menu.offsetHeight - 8, r.bottom + 6) + 'px';
    var first = menu.querySelector('button:not([disabled])');
    if (first) first.focus();
    setTimeout(function () {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', escMenu, true);
    }, 0);
  }
  function outside(e) { if (menu && !menu.contains(e.target)) closeMenu(); }
  function escMenu(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); if (button) button.focus(); } }
  function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escMenu, true);
  }

  // ---------------------------------------------------------------- the window
  function phone() { return window.matchMedia('(max-width: 640px)').matches; }
  function raise() {
    var S = window.VOWindowStack;
    if (win && S && typeof S.raise === 'function') S.raise(win);
  }
  // a click inside Host-Caster's frame never reaches this page: its focus brings the window to the front
  window.addEventListener('blur', function () {
    setTimeout(function () { if (frame && document.activeElement === frame) raise(); }, 0);
  });
  function isShown() { return !!(win && !win.hidden); }

  function readGeom() {
    try {
      var g = JSON.parse(localStorage.getItem(GEOM_KEY) || 'null');
      if (g && [g.x, g.y, g.w, g.h].every(function (n) { return typeof n === 'number' && isFinite(n); })) return g;
    } catch (e) { /* default */ }
    var w = Math.min(1000, window.innerWidth - 80), h = Math.min(700, window.innerHeight - 120);
    return { x: Math.max(16, Math.round((window.innerWidth - w) / 2)), y: Math.max(16, Math.round((window.innerHeight - h) / 2) - 20), w: w, h: h };
  }
  function clampGeom(g) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = Math.max(MIN_W, Math.min(g.w, vw - 16)), h = Math.max(MIN_H, Math.min(g.h, vh - 16));
    return { w: w, h: h, x: Math.max(8 - w + 120, Math.min(g.x, vw - 120)), y: Math.max(8, Math.min(g.y, vh - 48)) };
  }
  function applyGeom(g, save) {
    if (!win) return;
    if (phone()) { win.style.left = win.style.top = win.style.width = win.style.height = ''; return; }
    g = clampGeom(g);
    win.style.left = g.x + 'px';
    win.style.top = g.y + 'px';
    win.style.width = g.w + 'px';
    win.style.height = g.h + 'px';
    if (save) { try { localStorage.setItem(GEOM_KEY, JSON.stringify(g)); } catch (e) { /* private mode */ } }
  }
  function currentGeom() {
    var r = win.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  }

  function buildWindow() {
    if (win) return;
    win = el('section', 'vo-app-window');
    win.dataset.app = APP;
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', NAME);
    win.hidden = true;
    var head = el('div', 'vo-app-window-head');
    var icon = el('img', 'vo-app-window-icon');
    icon.alt = '';
    icon.src = (info && info.icon) || '/apps/hostcaster/logo.svg';
    icon.draggable = false;
    head.appendChild(icon);
    head.appendChild(el('span', 'vo-app-window-title', NAME));
    var now = el('span', 'vo-app-window-now', '');
    head.appendChild(now);
    var more = el('button', 'vo-btn vo-btn--icon vo-btn--ghost vo-app-window-btn');
    more.type = 'button';
    more.setAttribute('aria-label', 'More');
    more.title = 'More';
    more.appendChild(svgIcon('more'));
    more.addEventListener('click', function () { openMenu(more); });
    var close = el('button', 'vo-btn vo-btn--icon vo-btn--ghost vo-app-window-btn');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close (' + NAME + ' keeps playing)');
    close.title = 'Close (' + NAME + ' keeps playing; its menu stops it)';
    close.appendChild(svgIcon('close'));
    close.addEventListener('click', function () { hide(); });
    // (a phone: the window fills the screen, there is no outside for the volume pill: a speaker in the title bar
    // shows it there instead)
    var volBtn = el('button', 'vo-btn vo-btn--icon vo-btn--ghost vo-app-window-btn vo-app-window-vol');
    volBtn.type = 'button';
    volBtn.setAttribute('aria-label', NAME + ' volume');
    volBtn.setAttribute('aria-expanded', 'false');
    volBtn.title = NAME + ' volume';
    volBtn.appendChild(speakerIcon(false));
    volBtn.addEventListener('click', function () { if (vol && vol.on && vol.side === 'head') hideVolume(); else showVolume('button'); });
    head.appendChild(volBtn);
    head.appendChild(more);
    head.appendChild(close);
    win.appendChild(head);
    buildVolume(volBtn);
    var body = el('div', 'vo-app-window-body');
    win.appendChild(body);
    document.body.appendChild(win);
    // moving (the title bar) and sizing (every edge and corner, mostly outside the border): the office's one way
    // (vo-window-frame.js); not on a phone (the whole screen)
    var g0 = null;
    if (window.VOWindowFrame) {
      wf = window.VOWindowFrame.attach(win, {
        head: head,
        can: function () { return !phone(); },
        start: function () { g0 = currentGeom(); guard(true); showVolume('gesture'); },
        move: function (dx, dy, p, kind, dir) {
          var r = { left: g0.x, top: g0.y, width: g0.w, height: g0.h }, vw = window.innerWidth, vh = window.innerHeight;
          var n = kind === 'move' ? window.VOWindowFrame.moved(r, dx, dy, { left: 8, top: 8, right: vw - 8, bottom: vh - 8 }, 120)
            : window.VOWindowFrame.resized(r, dir, dx, dy, { min: { width: MIN_W, height: MIN_H }, bounds: { left: 8, top: 8, right: vw - 8, bottom: vh - 8 } });
          applyGeom({ x: n.left, y: n.top, w: n.width, h: n.height }, false);
          placeVolume();
        },
        end: function () { guard(false); applyGeom(currentGeom(), true); placeVolume(); volumeLater(); },
        dblclick: function () {
          if (phone()) return;
          var g = currentGeom(), fullNow = g.w >= window.innerWidth - 40 && g.h >= window.innerHeight - 40;
          applyGeom(fullNow ? { x: 80, y: 60, w: window.innerWidth - 160, h: window.innerHeight - 140 } : { x: 8, y: 8, w: window.innerWidth - 16, h: window.innerHeight - 16 }, true);
          placeVolume();
        }
      });
    }
    win.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu) { e.preventDefault(); hide(); }
    });
    window.addEventListener('resize', function () { if (isShown()) { applyGeom(readGeom(), false); placeVolume(); } });
  }

  // ---------------------------------------------------------------- the volume pill on the window
  // Host-Caster's level in the office's mix, the same setting as Settings > Sound > Host-Caster (VOSound.appLevel /
  // setAppLevel / toggleAppMute: saved, both sliders repaint at once, vo:office-volume tells Host-Caster: syncSound).
  // A slim pill just outside the window's bottom edge (the right, the left or above it when the screen's edge is there;
  // in the title bar when there is no room around it at all), never over Host-Caster's page. It fades in when the
  // pointer comes into the window or a finger touches it, it is focused, moved or sized, and out 3 s after the pointer
  // left (it stays while hovered, focused or held). On a phone (the window is the whole screen) it shows in the title
  // bar, from the speaker button there. Keyboard: Tab reaches it (it shows), the slider takes the arrow keys, the
  // speaker button mutes (0) and unmutes (back to the last level). Reduced motion: no fade.
  var VOL_HIDE_MS = 3000;
  function speakerIcon(muted) {
    var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'vo-icon vo-app-vol-icon'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    var body = document.createElementNS(ns, 'path');
    body.setAttribute('d', 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z'); body.setAttribute('fill', 'currentColor');
    svg.appendChild(body);
    var waves = document.createElementNS(ns, 'path');
    waves.setAttribute('d', muted ? 'M15.5 9.5l5 5m0-5l-5 5' : 'M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.6 7.6 0 0 1 0 11');
    waves.setAttribute('fill', 'none'); waves.setAttribute('stroke', 'currentColor'); waves.setAttribute('stroke-width', '2'); waves.setAttribute('stroke-linecap', 'round');
    svg.appendChild(waves);
    return svg;
  }
  function soundApi() { var S = window.VOSound; return S && typeof S.appLevel === 'function' ? S : null; }
  function buildVolume(headBtn) {
    var box = el('div', 'vo-app-vol');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', NAME + ' volume');
    box.dataset.side = 'bottom';
    var mute = el('button', 'vo-app-vol-mute');
    mute.type = 'button';
    mute.appendChild(speakerIcon(false));
    var range = el('input', 'vo-app-vol-range');
    range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1';
    range.setAttribute('aria-label', NAME + ' volume');
    var out = el('output', 'vo-app-vol-value', '');
    box.appendChild(mute); box.appendChild(range); box.appendChild(out);
    win.appendChild(box);
    vol = { box: box, mute: mute, range: range, out: out, headBtn: headBtn, on: false, side: 'bottom', timer: 0, inside: false, holding: false };
    range.addEventListener('input', function () { var S = soundApi(); if (S) S.setAppLevel(APP, range.value); paintVolume(); });
    range.addEventListener('pointerdown', function () { vol.holding = true; showVolume('slider'); });
    document.addEventListener('pointerup', function () { if (vol && vol.holding) { vol.holding = false; volumeLater(); } }, true);
    mute.addEventListener('click', function () { var S = soundApi(); if (S) S.toggleAppMute(APP); paintVolume(); showVolume('mute'); });
    // when it shows: the pointer in the window (the pill is in it too), a touch, focus, a move or a resize
    win.addEventListener('pointerenter', function (e) { vol.inside = true; if (e.pointerType === 'mouse' || e.pointerType === 'pen') showVolume('hover'); });
    win.addEventListener('pointerleave', function () { vol.inside = false; volumeLater(); });
    // (a phone: only its speaker button shows it, in the title bar)
    win.addEventListener('pointerdown', function (e) { if (e.pointerType !== 'mouse' && !phone()) showVolume('touch'); }, true);
    win.addEventListener('focusin', function (e) { if (box.contains(e.target) || (e.target === frame && !phone())) showVolume('focus'); });
    win.addEventListener('focusout', function () { setTimeout(volumeLater, 0); });
    window.addEventListener('vo:office-volume', paintVolume);
    document.addEventListener('pointerdown', function (e) {   // a phone: a tap outside the title bar's slider closes it
      if (vol && vol.on && vol.side === 'head' && phone() && !box.contains(e.target) && !headBtn.contains(e.target)) hideVolume();
    }, true);
    window.addEventListener('blur', function () {   // (a tap in Host-Caster's own page: its frame takes the focus)
      setTimeout(function () { if (vol && vol.on && vol.side === 'head' && phone() && frame && document.activeElement === frame) hideVolume(); }, 0);
    });
    paintVolume();
  }
  function paintVolume() {
    if (!vol) return;
    var S = soundApi(), level = S ? S.appLevel(APP) : 100, silent = !!(S && S.officeSilent && S.officeSilent());
    if (document.activeElement !== vol.range || String(vol.range.value) !== String(level)) vol.range.value = String(level);
    vol.out.textContent = level + '%';
    vol.range.setAttribute('aria-valuetext', level + '%' + (silent ? ' (office sound is off)' : ''));
    var muted = level === 0;
    vol.mute.replaceChildren(speakerIcon(muted || silent));
    vol.mute.setAttribute('aria-label', muted ? 'Unmute ' + NAME : 'Mute ' + NAME);
    vol.mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    vol.mute.title = silent ? 'The office sound is off (Settings > Sound)' : muted ? 'Unmute ' + NAME : 'Mute ' + NAME;
    vol.box.classList.toggle('is-muted', muted || silent);
    vol.box.style.setProperty('--vo-vol', level + '%');
    if (vol.headBtn) { vol.headBtn.replaceChildren(speakerIcon(muted || silent)); }
  }
  function showVolume(why) {
    if (!vol || !isShown()) return;
    clearTimeout(vol.timer);
    // (placed as it shows, and when the window moved; not under a finger or a pointer already on it)
    if (!vol.on || why === 'gesture' || why === 'open' || why === 'button') placeVolume();
    vol.on = true;
    vol.box.classList.add('is-on');
    if (vol.headBtn) vol.headBtn.setAttribute('aria-expanded', vol.side === 'head' ? 'true' : 'false');
    // (always on its way out: volumeLater keeps it while the pointer is in, the slider held or focused, a gesture on)
    volumeLater(why === 'button' ? 5000 : why === 'touch' ? VOL_HIDE_MS + 1000 : VOL_HIDE_MS);
  }
  function hideVolume() {
    if (!vol) return;
    clearTimeout(vol.timer);
    vol.on = false;
    vol.box.classList.remove('is-on');
    if (vol.headBtn) vol.headBtn.setAttribute('aria-expanded', 'false');
  }
  /** Hide later, unless the pointer is over the window, the slider is held or focused, or the window is moving. */
  function volumeLater(ms) {
    if (!vol) return;
    clearTimeout(vol.timer);
    vol.timer = setTimeout(function () {
      var focused = vol.box.contains(document.activeElement);
      var busy = window.VOWindowFrame && window.VOWindowFrame.busy && window.VOWindowFrame.busy();
      if ((vol.inside && !phone()) || vol.holding || focused || busy) { volumeLater(ms); return; }
      hideVolume();
    }, ms || VOL_HIDE_MS);
  }
  /** Where the pill goes: below the window (centred), else to its right or its left (near its bottom), else above it,
   *  else in its title bar (between the title and the buttons); always on screen (slid along the side it is on), never
   *  over the page inside. A phone: the title bar. */
  function placeVolume() {
    if (!vol || !win || win.hidden) return;
    var box = vol.box, vw = window.innerWidth, vh = window.innerHeight, M = 4;
    var gap = parseFloat(getComputedStyle(box).getPropertyValue('--vo-vol-gap')) || 10;
    var r = win.getBoundingClientRect(), side = 'head', dx = 0, dy = 0;
    // its size outside the window (the same on every outer side; the title bar's is its own): measured as it is, never
    // by switching it over (a press on its slider maps the pointer on the layout of the moment)
    if (box.dataset.side !== 'head' && box.offsetWidth) vol.size = { w: box.offsetWidth, h: box.offsetHeight };
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var w = vol.size ? vol.size.w : coarse ? 260 : 236, h = vol.size ? vol.size.h : coarse ? 44 : 36;
    if (!phone()) {
      // beside it: near its bottom (16 px up), slid up to stay on screen, never past the window's top
      var sideY = r.bottom - 16 - h, okY = Math.min(sideY, vh - M - h);
      var fitsBeside = okY >= Math.max(M, r.top);
      var fits = {
        bottom: r.bottom + gap + h <= vh - M,
        right: r.right + gap + w <= vw - M && fitsBeside,
        left: r.left - gap - w >= M && fitsBeside,
        top: r.top - gap - h >= M
      };
      side = fits.bottom ? 'bottom' : fits.right ? 'right' : fits.left ? 'left' : fits.top ? 'top' : 'head';
      if (side === 'bottom' || side === 'top') {
        // centred under (over) the window, slid sideways to stay on screen
        var want = r.left + r.width / 2 - w / 2;
        dx = Math.max(M, Math.min(vw - M - w, want)) - want;
      } else if (side === 'right' || side === 'left') dy = okY - sideY;
    }
    if (side === 'head') {
      // between the title (the icon on a phone) and the first button shown, inside the title bar
      var head = win.querySelector('.vo-app-window-head');
      var hr = head.getBoundingClientRect();
      var lead = win.querySelector(phone() ? '.vo-app-window-icon' : '.vo-app-window-title');
      var btn = Array.prototype.filter.call(head.querySelectorAll('button'), function (b) { return b.getBoundingClientRect().width > 0; })[0];
      var from = (lead ? lead.getBoundingClientRect().right : hr.left) + 8, to = (btn ? btn.getBoundingClientRect().left : hr.right) - 6;
      box.style.setProperty('--vo-vol-head-max', Math.max(120, Math.round(to - from)) + 'px');
      box.style.setProperty('--vo-vol-head-right', Math.round(r.right - to) + 'px');
      box.style.setProperty('--vo-vol-head-top', Math.round(hr.top - r.top + (hr.height - h) / 2) + 'px');
    }
    box.style.setProperty('--vo-vol-dx', Math.round(dx) + 'px');
    box.style.setProperty('--vo-vol-dy', Math.round(dy) + 'px');
    box.dataset.side = side;
    vol.side = side;
  }

  function guard(on) { if (win) win.classList.toggle('is-moving', on); }


  function loadFrame(inBackground) {
    if (frame) return;
    buildWindow();
    background = !!inBackground;
    frame = el('iframe', 'vo-app-frame');
    frame.title = NAME;
    frame.src = (info && info.url) || '/apps/hostcaster/';
    frame.setAttribute('allow', 'autoplay; microphone; clipboard-read; clipboard-write; fullscreen; encrypted-media; picture-in-picture');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    ready = false;
    win.querySelector('.vo-app-window-body').appendChild(frame);
  }

  function open() {
    if (!info || !info.installed) return;
    buildWindow();
    loadFrame(false);
    background = false;
    if (!isShown()) {
      win.hidden = false;
      applyGeom(readGeom(), false);
      // (the volume pill shows for a moment as the window opens: where it is; then on hover)
      if (!phone()) { showVolume('open'); volumeLater(); }
    }
    // (the window stack brings it to the front when it shows: vo-window-stack.js; again here when it was behind)
    raise();
    setTimeout(function () { try { frame.focus(); } catch (e) { /* not yet */ } }, 50);
    post('hello');
    paintTray();
    emit();
  }
  function hide() {
    if (!win) return;
    win.hidden = true;
    hideVolume();
    closeMenu();
    paintTray();
    emit();
    if (button && !tray.hidden) button.focus();
  }
  /** Opens Host-Caster at one of its own pages (its hash route), once it is ready. */
  function openAt(hash) {
    open();
    if (!frame) return;
    if (ready) go(); else pendingHash = hash;
    function go() { try { frame.contentWindow.location.hash = hash; } catch (e) { /* not loaded yet */ } }
  }
  /** Opens Host-Caster at one of its views ('station' | 'hosts' | 'host' + hostId): the `open` message (a copy that
   *  reports hosts knows it); an older copy just opens. */
  function openView(view, hostId) {
    open();
    if (!frame) return;
    var msg = { view: view === 'hosts' || view === 'host' ? view : 'station' };
    if (msg.view === 'host' && typeof hostId === 'string') msg.hostId = hostId.slice(0, 80);
    if (ready) post('open', msg); else pendingOpen = msg;
  }
  function toggle() {
    if (!isShown()) return open();
    var S = window.VOWindowStack;
    var top = !S || typeof S.top !== 'function' || S.top('window') === win;
    if (top) hide(); else open();
  }
  function stop() {
    if (frame) { frame.src = 'about:blank'; frame.remove(); }
    frame = null;
    ready = false;
    background = false;
    full = null;
    setStatus({ playing: false, talking: false });
    radioEmit('status', null);
    radioEmit('groove', { type: 'groove', bpm: null, energy: 0 });
    hide();
  }
  function reload() {
    if (!frame) return;
    ready = false;
    frame.src = ((info && info.url) || '/apps/hostcaster/') + '?v=' + Date.now();
  }

  // ---------------------------------------------------------------- talking with Host-Caster
  // ---------------------------------------------------------------- the radio: status and groove for the office
  function radioEmit(kind, data) {
    radioSubs.slice().forEach(function (fn) { try { fn(kind, data); } catch (e) { /* a listener's own trouble */ } });
  }
  // The office wants Host-Caster loaded (a Radio Studio is placed): loaded in the background, hidden, once the app is
  // installed and shown; let go again when nobody wants it and it is not playing or open.
  function want(reason, on) {
    if (on) wants[reason] = true; else delete wants[reason];
    syncBackground();
  }
  // v0.17 perf: the hidden background radio (a Radio Studio is placed) waits until the office has opened and
  // settled (~9 s, then an idle moment): its ~40 files no longer compete with the office's first seconds.
  // Opening Host-Caster yourself is never delayed.
  var BG_SETTLE_MS = 9000, bgTimer = null;
  function syncBackground() {
    var any = Object.keys(wants).length > 0;
    var allowed = !!(info && info.installed && info.shown);
    if (any && allowed && !frame && !document.hidden && performance.now() < BG_SETTLE_MS) {
      if (!bgTimer) bgTimer = setTimeout(function () {
        var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 1); };
        idle(function () { bgTimer = null; syncBackground(); }, { timeout: 4000 });
      }, BG_SETTLE_MS - performance.now());
      return;
    }
    if (any && allowed && !frame && !document.hidden) loadFrame(true);
    else if ((!any || !allowed) && frame && background && !isShown() && !status.playing) stop();
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncBackground(); });

  function post(type, data) {
    if (!frame || !frame.contentWindow) return;
    var msg = Object.assign({}, data || {}, { source: 'vo', protocol: PROTOCOL, type: type });
    try { frame.contentWindow.postMessage(msg, location.origin); } catch (e) { /* the frame is loading */ }
  }

  function setStatus(s) {
    if (s && s.type === 'status') {
      full = window.VORadioCore ? window.VORadioCore.normStatus(s) : null;
      radioEmit('status', full);
    }
    status = {
      playing: !!s.playing,
      talking: !!s.talking,
      title: typeof s.title === 'string' ? s.title.slice(0, 120) : '',
      artist: typeof s.artist === 'string' ? s.artist.slice(0, 120) : ''
    };
    if (win) {
      var now = win.querySelector('.vo-app-window-now');
      if (now) now.textContent = status.talking ? 'On air' : status.playing && status.title ? status.title + (status.artist ? ' · ' + status.artist : '') : '';
    }
    if (live) live.textContent = status.talking ? 'A host is talking' : status.playing ? 'Playing' : '';
    paintTray();
    syncSound();
    emit();
  }

  window.addEventListener('message', function (e) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || d.source !== 'hostcaster' || typeof d.type !== 'string') return;
    if (d.type === 'ready') {
      ready = true;
      post('hello', background && !isShown() ? { background: true } : {});
      syncSound(true);
      if (pendingHash) { try { frame.contentWindow.location.hash = pendingHash; } catch (err) { /* reloading */ } pendingHash = ''; }
      if (pendingOpen) { post('open', pendingOpen); pendingOpen = null; }
      return;
    }
    if (d.type === 'status') { setStatus(d); return; }
    if (d.type === 'groove') { radioEmit('groove', d); return; }
    if (d.type === 'open-settings') { openSettings(); return; }
    if (d.type === 'pick-folder') {
      var id = typeof d.id === 'string' ? d.id.slice(0, 64) : '';
      pickFolder().then(function (folder) {
        post('pick-folder:answer', { id: id, folder: folder || null });
      }).catch(function (err) {
        post('pick-folder:answer', { id: id, error: err.message || 'The folder could not be added.', code: err.code || 'refused' });
      });
    }
  });

  // the office's own music pauses while Host-Caster plays; Host-Caster plays quieter while an agent speaks
  function syncSound(force) {
    var hold = !!(frame && status.playing && prefs.pauseOfficeMusic);
    if (hold !== holding && window.VOSound && typeof window.VOSound.holdMusic === 'function') {
      holding = hold;
      window.VOSound.holdMusic(APP, hold);
    }
    var speaking = !!(frame && status.playing && prefs.duckForAgents && typeof window.officeSoundSpeaking === 'function' && window.officeSoundSpeaking());
    // Host-Caster's outside level: its Settings > Sound slider (with General volume and Mute), times the dip while an
    // agent talks. Host-Caster applies it on top of its own volume (its music and its hosts alike).
    var base = window.VOSound && typeof window.VOSound.app === 'function' ? window.VOSound.app(APP) : 1;
    var level = Math.round(Math.max(0, Math.min(1, base)) * (speaking ? prefs.duckLevel : 1) * 1000) / 1000;
    if (level !== duckSent || force) {
      // (an agent starting or stopping: the dip's own ramps; a slider moved: at once)
      var ms = speaking !== ducked ? (speaking ? 250 : 700) : 120;
      ducked = speaking;
      duckSent = level;
      post('duck', { level: level, ms: ms });
    }
  }
  setInterval(function () { if (frame) syncSound(false); }, 250);
  // a Settings > Sound slider moved (Host-Caster, General volume, Mute): heard at once
  window.addEventListener('vo:office-volume', function () { if (frame) syncSound(false); });

  // ---------------------------------------------------------------- music folders: the office's folder chooser
  function pickFolder() {
    if (!info || !info.manage) {
      var e = new Error('Adding a music folder needs Full access in the office.');
      e.code = 'full_access';
      return Promise.reject(e);
    }
    return new Promise(function (resolve, reject) {
      if (!window.VOUI || typeof window.VOUI.openWindow !== 'function') { reject(new Error('The office cannot open its folder chooser.')); return; }
      var opener = document.activeElement;
      var root = el('div', 'vo-dialog vo-window vo-window--md vo-app-folders');
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      root.setAttribute('aria-label', 'Add a music folder');
      var head = el('div', 'vo-window-head');
      head.appendChild(svgIcon('folder'));
      var titles = el('div', 'vo-window-titles');
      titles.appendChild(el('h2', 'vo-window-title', 'Add a music folder'));
      titles.appendChild(el('span', 'vo-window-subtitle', 'A folder of the computer the office runs on'));
      head.appendChild(titles);
      var x = el('button', 'vo-btn vo-btn--icon vo-btn--ghost');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.appendChild(svgIcon('close'));
      head.appendChild(x);
      root.appendChild(head);
      var body = el('div', 'vo-window-body');
      var places = el('div', 'vo-app-folders-places');
      var where = el('div', 'vo-app-folders-path');
      var list = el('div', 'vo-app-folders-list');
      list.setAttribute('role', 'list');
      var note = el('p', 'mm-hint', 'Only the folders the office can see are here. In Docker, share your music folder with the office\'s container first (see Settings > Apps).');
      body.appendChild(places);
      body.appendChild(where);
      body.appendChild(list);
      body.appendChild(note);
      root.appendChild(body);
      var foot = el('div', 'vo-window-foot');
      var cancel = el('button', 'vo-btn', 'Cancel');
      cancel.type = 'button';
      var use = el('button', 'vo-btn vo-btn--primary', 'Use this folder');
      use.type = 'button';
      foot.appendChild(cancel);
      foot.appendChild(use);
      root.appendChild(foot);
      var current = '';
      var done = false;
      function finish(folder, err) {
        if (done) return;
        done = true;
        if (window.VOUI.closeWindow) window.VOUI.closeWindow(root);
        root.remove();
        if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        if (err) reject(err); else resolve(folder);
      }
      function show(path) {
        list.textContent = '';
        list.appendChild(el('p', 'mm-hint', 'Loading...'));
        api('GET', '/api/apps/hostcaster/music/browse?path=' + encodeURIComponent(path || '')).then(function (r) {
          current = r.path;
          where.textContent = r.path;
          places.textContent = '';
          (r.places || []).forEach(function (p) {
            var chip = el('button', 'vo-btn vo-btn--sm' + (p === r.path ? ' is-current' : ''), p);
            chip.type = 'button';
            chip.addEventListener('click', function () { show(p); });
            places.appendChild(chip);
          });
          list.textContent = '';
          if (r.parent) {
            var up = el('button', 'vo-app-folders-item is-up', '.. (up one folder)');
            up.type = 'button';
            up.addEventListener('click', function () { show(r.parent); });
            list.appendChild(up);
          }
          if (!r.dirs.length) list.appendChild(el('p', 'mm-hint', 'No folders in here.'));
          r.dirs.forEach(function (d) {
            var b = el('button', 'vo-app-folders-item');
            b.type = 'button';
            b.setAttribute('role', 'listitem');
            b.appendChild(svgIcon('folder'));
            b.appendChild(el('span', '', d.name));
            b.addEventListener('click', function () { show(d.path); });
            list.appendChild(b);
          });
        }).catch(function (err) {
          list.textContent = '';
          list.appendChild(el('p', 'mm-hint vo-app-error', err.message));
        });
      }
      cancel.addEventListener('click', function () { finish(null); });
      x.addEventListener('click', function () { finish(null); });
      use.addEventListener('click', function () {
        use.disabled = true;
        api('POST', '/api/apps/hostcaster/music/folders', { path: current }).then(function (r) {
          toast('Music folder added: ' + r.folder.path, 'success');
          refresh();
          finish(r.folder);
        }).catch(function (err) {
          use.disabled = false;
          toast(err.message, 'warning');
        });
      });
      document.body.appendChild(root);
      window.VOUI.openWindow(root, { opener: opener, initialFocus: use, onClose: function () { finish(null); } });
      show('');
    });
  }

  // ---------------------------------------------------------------- Settings > Apps
  function openSettings() {
    if (window.VOUI && typeof window.VOUI.openSettings === 'function') window.VOUI.openSettings('apps');
  }

  function mountSettings(host) {
    if (!host) return;
    host.textContent = '';
    var section = el('section', 'vo-apps-settings');
    host.appendChild(section);
    function render() {
      section.textContent = '';
      section.appendChild(el('h3', '', 'Apps'));
      section.appendChild(el('p', 'mm-hint', 'Apps built into the office. Each opens in a window of its own from its icon in the office\'s top-left corner.'));
      var card = el('div', 'vo-apps-card');
      var top = el('div', 'vo-apps-card-head');
      var logo = el('img', 'vo-apps-card-icon');
      logo.alt = '';
      logo.src = (info && info.icon) || '/apps/hostcaster/logo.svg';
      top.appendChild(logo);
      var titles = el('div', '');
      titles.appendChild(el('strong', '', NAME));
      titles.appendChild(el('span', 'mm-hint', ' Your personal AI radio: your music, with AI hosts between the songs. ' + (info && info.version ? 'Version ' + info.version + '.' : '')));
      top.appendChild(titles);
      var openBtn = el('button', 'vo-btn', isShown() ? 'Hide' : 'Open');
      openBtn.type = 'button';
      openBtn.disabled = !(info && info.installed && info.shown);
      openBtn.addEventListener('click', function () { toggle(); });
      top.appendChild(openBtn);
      card.appendChild(top);
      card.appendChild(el('p', 'mm-hint', NAME + ' keeps its own account, plans and settings: sign in to it in its window. Its updates come from host-caster.com.'));
      if (info && info.installed) card.appendChild(devicesNotice());
      if (!info || !info.installed) {
        card.appendChild(el('p', 'mm-hint vo-app-error', NAME + ' is not installed in this office.'));
        section.appendChild(card);
        return;
      }
      var manage = !!info.manage;

      // office-wide: shown
      var shown = checkbox('Show ' + NAME + ' in the office (for everyone)', info.shown, !manage, function (on) {
        api('PUT', '/api/apps/hostcaster', { shown: on }).then(function (r) { info = Object.assign({}, info, r.app); if (!on) stop(); paintTray(); render(); })
          .catch(function (err) { toast(err.message, 'warning'); render(); });
      });
      card.appendChild(shown);
      if (!manage) card.appendChild(el('p', 'mm-hint', 'Changing it for everyone needs Full access.'));

      // this browser: glow, pause, duck
      card.appendChild(el('h4', '', 'In this browser'));
      var glowRow = el('div', 'vo-apps-glows');
      glowRow.appendChild(el('span', 'vo-apps-label', 'Glow colour'));
      GLOWS.forEach(function (g) {
        var sw = el('button', 'vo-apps-swatch' + (prefs.glow.toLowerCase() === g[1] ? ' is-current' : ''));
        sw.type = 'button';
        sw.style.setProperty('--swatch', g[1]);
        sw.setAttribute('aria-label', g[0]);
        sw.setAttribute('aria-pressed', prefs.glow.toLowerCase() === g[1] ? 'true' : 'false');
        sw.title = g[0];
        sw.addEventListener('click', function () { savePrefs({ glow: g[1] }); render(); });
        glowRow.appendChild(sw);
      });
      var custom = el('input', 'vo-apps-custom');
      custom.type = 'color';
      custom.value = prefs.glow;
      custom.setAttribute('aria-label', 'Your own glow colour');
      custom.addEventListener('change', function () { savePrefs({ glow: custom.value }); render(); });
      glowRow.appendChild(custom);
      var preview = el('button', 'vo-btn vo-btn--sm', 'Preview');
      preview.type = 'button';
      preview.addEventListener('click', function () {
        if (!button) return;
        button.classList.add('is-preview');
        setTimeout(function () { button.classList.remove('is-preview'); }, 2500);
      });
      glowRow.appendChild(preview);
      card.appendChild(glowRow);
      card.appendChild(checkbox('Pause the office\'s background music while ' + NAME + ' plays', prefs.pauseOfficeMusic, false, function (on) { savePrefs({ pauseOfficeMusic: on }); }));
      var duckRange = el('input', 'vo-apps-range-input');
      card.appendChild(checkbox('Play ' + NAME + ' quieter while agents talk', prefs.duckForAgents, false, function (on) { savePrefs({ duckForAgents: on }); duckRange.disabled = !on; }));
      // how quiet: a share of Host-Caster's own volume, heard the moment an agent speaks (and while dragging)
      var duckRow = el('div', 'vo-apps-range');
      var duckLabel = el('label', 'vo-apps-label', NAME + ' volume while agents talk');
      duckLabel.htmlFor = 'vo-apps-duck-level';
      duckRange.type = 'range';
      duckRange.id = 'vo-apps-duck-level';
      duckRange.min = '0';
      duckRange.max = String(Math.round(DUCK_MAX * 100));
      duckRange.step = '5';
      duckRange.value = String(Math.round(prefs.duckLevel * 100));
      duckRange.disabled = !prefs.duckForAgents;
      var duckOut = el('output', 'vo-apps-range-value', duckRange.value + '%');
      duckOut.htmlFor = 'vo-apps-duck-level';
      duckRange.addEventListener('input', function () {
        duckOut.textContent = duckRange.value + '%';
        savePrefs({ duckLevel: Math.max(0, Math.min(DUCK_MAX, Number(duckRange.value) / 100)) });
      });
      duckRow.appendChild(duckLabel);
      duckRow.appendChild(duckRange);
      duckRow.appendChild(duckOut);
      card.appendChild(duckRow);
      card.appendChild(el('p', 'mm-hint', 'A share of ' + NAME + '\'s own volume, its host\'s voice included. 0% is silent while an agent talks.'));

      // office-wide: music folders
      card.appendChild(el('h4', '', 'Music of this computer'));
      card.appendChild(el('p', 'mm-hint', 'Folders of the computer the office runs on. ' + NAME + ' plays them on any device you open the office on (Library > Music folders of the office). Nothing is copied or uploaded.'));
      var folders = el('ul', 'vo-apps-folders');
      folders.appendChild(el('li', 'mm-hint', 'Loading...'));
      card.appendChild(folders);
      api('GET', '/api/apps/hostcaster/music/folders').then(function (r) {
        folders.textContent = '';
        if (!r.folders.length) folders.appendChild(el('li', 'mm-hint', 'No music folders yet.'));
        r.folders.forEach(function (f) {
          var li = el('li', '');
          li.appendChild(svgIcon('folder'));
          li.appendChild(el('span', 'vo-apps-folder-path', f.path));
          if (manage) {
            var rm = el('button', 'vo-btn vo-btn--sm vo-btn--ghost', 'Remove');
            rm.type = 'button';
            rm.addEventListener('click', function () {
              api('DELETE', '/api/apps/hostcaster/music/folders/' + encodeURIComponent(f.id)).then(function () { toast('Music folder removed. Its songs leave ' + NAME + '\'s library at its next look.', 'info'); refresh(); render(); })
                .catch(function (err) { toast(err.message, 'warning'); });
            });
            li.appendChild(rm);
          }
          folders.appendChild(li);
        });
      }).catch(function (err) { folders.textContent = ''; folders.appendChild(el('li', 'mm-hint vo-app-error', err.message)); });
      var add = el('button', 'vo-btn', 'Add a music folder...');
      add.type = 'button';
      add.disabled = !manage;
      add.addEventListener('click', function () { pickFolder().then(function (f) { if (f) render(); }).catch(function (err) { toast(err.message, 'warning'); }); });
      card.appendChild(add);
      card.appendChild(el('p', 'mm-hint', manage
        ? 'In Docker, the office only sees folders shared with its container: add a line like  - /path/to/your/Music:/music:ro  under volumes in docker-compose.yml, restart the office, then add /music here.'
        : 'Adding or removing a folder needs Full access.'));

      // updates
      card.appendChild(el('h4', '', 'Updates'));
      var upd = el('p', 'mm-hint', 'Version ' + (info.version || '') + '.');
      card.appendChild(upd);
      var actions = el('div', 'vo-apps-actions');
      var check = el('button', 'vo-btn', 'Check for updates');
      check.type = 'button';
      var install = el('button', 'vo-btn vo-btn--primary', 'Update now');
      install.type = 'button';
      install.hidden = true;
      actions.appendChild(check);
      actions.appendChild(install);
      card.appendChild(actions);
      function showUpdate(u) {
        info.update = u;
        paintTray();
        if (u.available) {
          upd.textContent = NAME + ' ' + u.latest + ' is ready (you have ' + u.current + ').' + (u.notes && u.notes.length ? ' ' + u.notes.join(' ') : '');
          install.hidden = !manage;
        } else {
          var said = u.error ? u.error : u.checkedAt ? 'You have the latest version.' : 'Not checked yet.';
          // (the office's "Tell me when a new version is out" off, or VO_UPDATE_CHECK=0: only Check now looks)
          if (u.autoCheck === false) said += ' Automatic checks are off, as for the office; Check now looks once.';
          upd.textContent = 'Version ' + (u.current || info.version) + '. ' + said;
          install.hidden = true;
        }
      }
      if (info.update) showUpdate(info.update);
      check.addEventListener('click', function () {
        check.disabled = true;
        api('GET', '/api/apps/hostcaster/update' + (manage ? '?now=1' : '')).then(showUpdate).catch(function (err) { toast(err.message, 'warning'); })
          .then(function () { check.disabled = false; });
      });
      install.addEventListener('click', function () {
        install.disabled = true;
        install.textContent = 'Updating...';
        api('POST', '/api/apps/hostcaster/update/install', {}).then(function (r) {
          toast(NAME + ' updated to ' + r.version + '.', 'success');
          return refresh().then(function () { reload(); render(); });
        }).catch(function (err) {
          toast(err.message, 'warning');
          install.disabled = false;
          install.textContent = 'Update now';
        });
      });
      section.appendChild(card);
    }
    render();
    var off = function () { if (!host.isConnected) { listeners = listeners.filter(function (l) { return l !== off; }); return; } };
    listeners.push(off);
  }

  // The office is a browser of its own to Host-Caster: songs added on a phone or computer stay there, so stations are
  // empty here until the office joins Your devices: a bold notice here, in the office's own settings (Host-Caster stays
  // Host-Caster: nothing about the office inside it).
  function devicesNotice() {
    var box = el('div', 'vo-apps-notice');
    box.setAttribute('role', 'note');
    box.appendChild(el('strong', 'vo-apps-notice-title', 'Using Your devices? Approve “My Virtual Office”'));
    var steps = el('p', 'vo-apps-notice-text');
    steps.appendChild(el('strong', '', 'To play the music on your phone and computer here: in ' + NAME + ', open Settings, Your devices, and connect this device. Then approve “My Virtual Office” on your phone or computer (' + NAME + ', Settings, Your devices).'));
    box.appendChild(steps);
    box.appendChild(el('p', 'vo-apps-notice-fine', 'That gives this office access to all your devices and the songs on them; they play here while ' + NAME + ' runs on that device. Until then only YouTube, Spotify and radio stations play here: the songs you add stay on the device you added them on.'));
    var go = el('button', 'vo-btn vo-btn--primary', 'Open ' + NAME + '\'s Your devices');
    go.type = 'button';
    go.disabled = !(info && info.shown);
    go.addEventListener('click', function () {
      if (window.VOUI && typeof window.VOUI.closeWindow === 'function') {
        var panel = document.getElementById('main-menu-panel');
        if (panel && panel.classList.contains('open') && typeof window.toggleMainMenu === 'function') window.toggleMainMenu();
      }
      openAt('#/settings/devices');
    });
    box.appendChild(go);
    return box;
  }

  function checkbox(text, on, disabled, change) {
    var label = el('label', 'vo-apps-check');
    var box = el('input', '');
    box.type = 'checkbox';
    box.checked = !!on;
    box.disabled = !!disabled;
    box.addEventListener('change', function () { change(box.checked); });
    label.appendChild(box);
    label.appendChild(document.createTextNode(' ' + text));
    return label;
  }

  // ---------------------------------------------------------------- start
  function refresh() {
    return api('GET', '/api/apps').then(function (r) {
      var app = (r.apps || []).filter(function (a) { return a.id === APP; })[0] || null;
      var update = info && info.update;
      info = app ? Object.assign({ update: update }, app) : null;
      if (info && info.installed) buildTray();
      paintTray();
      emit();
      syncBackground();
    }).catch(function () { /* the office restarting: the next look tries again */ });
  }
  function checkUpdate() {
    if (!info || !info.installed) return;
    api('GET', '/api/apps/hostcaster/update').then(function (u) { if (info) { info.update = u; paintTray(); emit(); } }).catch(function () {});
  }

  function start() {
    refresh().then(function () { setTimeout(checkUpdate, 30000); });
    setInterval(checkUpdate, 3 * 60 * 60 * 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.VOApps = {
    open: function (id) { if (!id || id === APP) open(); },
    openAt: function (hash) { openAt(String(hash || '#/')); },
    close: function (id) { if (!id || id === APP) hide(); },
    stop: function (id) { if (!id || id === APP) stop(); },
    toggle: function (id) { if (!id || id === APP) toggle(); },
    mountSettings: mountSettings,
    status: function () { return Object.assign({ open: isShown(), loaded: !!frame, ready: ready, ducked: ducked, holdingMusic: holding, background: background && !isShown() }, status); },
    openView: function (view, hostId) { openView(view, hostId); },
    installed: function () { return !!(info && info.installed && info.shown); },
    radio: {
      /** The last status, checked (VORadioCore.normStatus), or null while no Host-Caster frame answers. */
      status: function () { return full; },
      /** fn(kind, data): kind 'status' (the checked status or null when Host-Caster stopped) or 'groove' (the raw
       *  message). Returns a function that unsubscribes. */
      subscribe: function (fn) {
        if (typeof fn !== 'function') return function () {};
        radioSubs.push(fn);
        return function () { radioSubs = radioSubs.filter(function (f) { return f !== fn; }); };
      },
      want: want
    },
    _prefs: function () { return Object.assign({}, prefs); }
  };
})();
