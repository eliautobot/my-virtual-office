// One office, shared placement and animation. Classic is flat, Retro uses sprite
// stacks, and both High styles use the same lit 3D renderer. Only Smooth needs
// stack-forms.js. The original High preference ('3dhi') always means Voxel.
//
//   Settings > Display > Graphics: Auto | High – Voxel | High – Smooth | Retro | Classic
//   saved per browser in localStorage 'vo-display-prefs'.graphics
//   and .hiDof (depth of field in 3D High, default on)
//   Auto: Retro with hardware WebGL 2, otherwise Classic.
//   One visit only: ?classic=1 / ?stack=1 / ?hi=1 (Voxel) / ?smooth=1.
//
// window.VOGraphics: pref(), set(pref), resolved() ('3d' | '2d'), style() ('high' | 'retro'), dof(), setDof(on),
//   capability(), apply(), status(), loaded()
// game.js reads window.VOStack.on() (stack-scene.js), which follows VOGraphics.resolved().
(function () {
    'use strict';
    var VERSION = '0.23.5';
    var FORMS = 'stack/stack-forms.js';
    var FILES = [
        'stack/stack-core.js', 'stack/stack-changed.js', 'stack/stack-gl.js', 'stack/stack-hi.js', 'stack/stack-scene.js', 'stack/stack-overlay.js',
        'stack/stack-legacy.js', 'stack/stack-walls.js', 'stack/stack-people.js',
        'stack/models/models-desks.js', 'stack/models/models-lounge.js', 'stack/models/models-kitchen.js',
        'stack/models/models-misc.js', 'stack/models/models-variants.js', 'stack/models/models-studio.js', 'stack/models/models-org.js', 'stack/stack-chars.js'
    ];
    var PREFS = 'vo-display-prefs';
    var LABELS = { auto: 'Auto', '3dhi': '3D High – Voxel', '3dhi-smooth': '3D High – Smooth', '3d': '3D Retro', '2d': 'Classic 2D' };
    function valid(p) { return typeof p === 'string' && Object.prototype.hasOwnProperty.call(LABELS, p); }
    function normalize(p) { return valid(p) ? p : 'auto'; }

    function readPrefs() {
        try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch (e) { return {}; }
    }
    function pref() {
        var p = readPrefs().graphics;
        if (valid(p)) return p;
        try { if (localStorage.getItem('vo-stack-classic') === '1') return '2d'; } catch (e) { /* storage off */ }
        return 'auto';
    }
    function forced() {
        try {
            if (/[?&]classic=1\b/.test(location.search)) return '2d';
            if (/[?&]smooth=1\b/.test(location.search)) return '3dhi-smooth';
            if (/[?&]hi=1\b/.test(location.search)) return '3dhi';
            if (/[?&]stack=1\b/.test(location.search)) return '3d';
        } catch (e) { /* no location */ }
        return null;
    }

    // What this browser can do (checked once): WebGL 2, and whether it runs on a
    // graphics card or in software (SwiftShader, llvmpipe, Microsoft Basic Render).
    // v0.17 perf: creating a throw-away WebGL context to ask costs ~100 ms on every load; the answer is kept per
    // browser (vo-gfx-cap, same user agent) and checked again in idle time after the office is up.
    var cap = null, CAP_KEY = 'vo-gfx-cap';
    function capability() {
        if (cap) return cap;
        try {
            var kept = JSON.parse(localStorage.getItem(CAP_KEY) || 'null');
            if (kept && kept.ua === navigator.userAgent && typeof kept.webgl2 === 'boolean') {
                cap = { webgl2: kept.webgl2, software: !!kept.software, renderer: kept.renderer || '' };
                var later = window.requestIdleCallback || function (f) { return setTimeout(f, 1); };
                setTimeout(function () { later(function () { var keep = cap; probe(); cap = keep; }); }, 20000);   // (updates the kept answer for next time; this visit keeps its look)
                return cap;
            }
        } catch (e) { /* storage off: probe */ }
        return probe();
    }
    function probe() {
        cap = { webgl2: false, software: false, renderer: '' };
        try {
            var c = document.createElement('canvas'), gl = c.getContext('webgl2');
            if (gl) {
                cap.webgl2 = true;
                var dbg = gl.getExtension('WEBGL_debug_renderer_info');
                var name = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
                cap.renderer = name;
                cap.software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
                var lose = gl.getExtension('WEBGL_lose_context');
                if (lose) lose.loseContext();
            }
        } catch (e) { cap.webgl2 = false; }
        try { localStorage.setItem(CAP_KEY, JSON.stringify({ ua: navigator.userAgent, webgl2: cap.webgl2, software: cap.software, renderer: cap.renderer })); } catch (e) { /* storage off */ }
        return cap;
    }
    // The look in use: '3d' or '2d'.
    var failed = false;   // the 3D renderer could not start here: 2D until reload
    function resolved() {
        if (failed) return '2d';
        var p = forced() || pref();
        if (p === '2d') return '2d';
        var c = capability();
        if (!c.webgl2) return '2d';
        return p === 'auto' && c.software ? '2d' : '3d';
    }
    // Keep the renderer API stable for callers that only distinguish High from Retro.
    function highModel() {
        var p = forced() || pref();
        return p === '3dhi-smooth' ? 'smooth' : p === '3dhi' ? 'voxel' : null;
    }
    function style() { return highModel() ? 'high' : 'retro'; }
    function dof() { var v = readPrefs().hiDof; return v !== false; }
    function setDof(on) {
        var prefs = readPrefs();
        prefs.hiDof = !!on;
        try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* storage off */ }
        markDirty();
    }
    function markDirty() { try { if (typeof window._markSceneDirty === 'function') window._markSceneDirty(); } catch (e) { /* not yet */ } }

    // ---------- loading the 3D files (once, in order) ----------
    var state = 'idle', forms = 'idle', waiting = [];
    function loaded() { return state === 'done' && !(forms === 'loading' && highModel() === 'smooth'); }
    function script(src, done, fail) {
        var s = document.createElement('script');
        // (index.html names the file with the server's cache token: then the browser need not ask for it again)
        var link = document.querySelector('link[data-part="stack"][href^="' + src + '?"]');
        s.src = link ? link.getAttribute('href') : src + '?v=' + VERSION;
        s.async = false;  // execute in insertion order, including the optional shapes after core
        s.onload = done;
        s.onerror = fail;
        (document.head || document.documentElement).appendChild(s);
    }
    function formsFinished() {
        forms = window.VOStack && typeof window.VOStack.highForm === 'function' ? 'done' : 'error';
        if (forms === 'error') console.warn('[graphics] Smooth models unavailable, using Voxel for Smooth.');
        if (loaded()) flush();
        markDirty();
    }
    function load(cb) {
        if (cb) waiting.push(cb);
        if (state === 'idle') {
            state = 'loading';
            var left = FILES.length;
            FILES.forEach(function (src) {
                script(src, function () {
                    if (--left === 0) { state = 'done'; if (loaded()) flush(); }
                }, function () {
                    state = 'error'; failed = true;
                    console.warn('[graphics] the 3D files did not load: ' + src);
                    flush();
                });
            });
        }
        if (highModel() === 'smooth' && forms === 'idle') {
            forms = 'loading';
            script(FORMS, formsFinished, formsFinished);
        }
        if (loaded()) flush();
    }
    function flush() { var w = waiting; waiting = []; w.forEach(function (f) { try { f(); } catch (e) { console.warn('[graphics]', e); } }); }

    // ---------- switching ----------
    function emit() {
        try { window.dispatchEvent(new CustomEvent('vo:graphics-change', { detail: status() })); } catch (e) { /* old browser */ }
    }
    function apply() {
        if (resolved() === '3d') {
            load(function () {
                if (resolved() !== '3d') { emit(); return; } // preference changed during the download
                var ok = window.VOStack && typeof window.VOStack.activate === 'function' && window.VOStack.activate(true);
                if (!ok && window.VOStack && window.VOStack.state && window.VOStack.state.error) failed = true;
                emit();
            });
        } else {
            if (window.VOStack && typeof window.VOStack.activate === 'function') window.VOStack.activate(false);
            emit();
        }
    }
    function set(p) {
        p = normalize(p);
        var prefs = readPrefs();
        prefs.graphics = p;
        try { localStorage.setItem(PREFS, JSON.stringify(prefs)); localStorage.removeItem('vo-stack-classic'); } catch (e) { /* storage off */ }
        apply();
        markDirty();
    }
    function status() {
        var c = capability();
        return { pref: pref(), forced: forced(), resolved: resolved(), style: style(), highModel: highModel(), webgl2: c.webgl2, software: c.software,
            active: !!(window.VOStack && window.VOStack.on && loaded() && window.VOStack.on()), failed: failed };
    }
    // A sentence for the Settings hint.
    function describe() {
        var s = status(), p = s.forced || s.pref;
        if (s.failed) return '3D could not start in this browser, so the classic 2D look is used.';
        if (p !== '2d' && !s.webgl2) return 'This browser lacks WebGL 2, so it uses Classic 2D.';
        var hiErr = window.VOStack && window.VOStack.state && window.VOStack.state.hiError;
        if (s.highModel && hiErr) return '3D High could not start in this browser, so 3D Retro is used.';
        if (s.highModel === 'smooth' && forms === 'error') return 'Smooth models could not load. Using 3D High – Voxel until you reload.';
        if (s.highModel === 'smooth' && forms === 'loading') return 'Loading Smooth models…';
        if (s.forced) return 'This visit uses ' + LABELS[p] + ' (set in the address).';
        if (p === 'auto') return s.software ? 'Auto is using Classic 2D without graphics acceleration.' : 'Auto is using 3D Retro on this device.';
        var slow = s.software && p !== '2d' ? ' Without graphics acceleration this may be slow.' : '';
        return LABELS[p] + ' is on.' + slow;
    }
    function markFailed() { failed = true; emit(); }

    window.VOGraphics = { pref: pref, set: set, normalize: normalize, resolved: resolved, style: style, highModel: highModel, dof: dof, setDof: setDof, capability: capability, apply: apply,
        status: status, describe: describe, loaded: loaded, markFailed: markFailed, files: FILES.concat(FORMS) };

    // At start: the 3D files load now when 3D will be used (the office waits for them behind its curtain: game.js _bootWait).
    if (resolved() === '3d') load();
})();
