/* Lost connection to the office (v0.10.1 N1).
 *
 * Watches the page's own requests (state polls, saves, the office life stream): a request that
 * fails at the network level, or a report from a caller (a status poll that timed out or got a
 * proxy's 502/503/504), starts a check of /status. Only when nothing has come through for
 * LOST_AFTER_MS, and at least two checks failed, does one banner say "Lost connection to the
 * office. Retrying...", and the dashboard counts dim as stale with the time they were last seen.
 * While down it checks again every few seconds; the first answer brings a short "Back online"
 * toast and a 'vo:online' event so every part reads its state again. Any answer from the server
 * counts as reachable: a 404 or 409 is the server talking.
 *
 * What is not a lost connection:
 *  - a gap of a moment (a phone changes from Wi-Fi to mobile data or to another mast): the
 *    failed request and its check fail within the same few milliseconds, so failures only count
 *    together with the time they last.
 *  - a slow line that is busy with something big: a voice recording or pictures on their way up,
 *    a long answer on its way down. Everything shares one connection, so a small question waits
 *    behind it, longer than CHECK_TIMEOUT_MS. While such a transfer runs, a check that gets no
 *    answer in time says nothing; how long is allowed goes by its size (SLOW_LINE).
 *  - a phone that slept: requests from before it did are dead, and the time does not count.
 */
(function (root) {
    'use strict';
    if (!root || root.VOConnection) return;
    var FAILS_TO_SHOW = 2;
    var LOST_AFTER_MS = 6000;
    var BIG = 48 * 1024;               // bytes: less than this is not worth waiting for
    var SLOW_LINE = 12 * 1024;         // bytes a second that a transfer is allowed to take at worst
    var MAX_WAIT_MS = 4 * 60 * 1000;
    var UNKNOWN = 512 * 1024;          // taken for an answer that does not say its size
    var CHECK_TIMEOUT_MS = 8000;
    var RETRY_MS = [1500, 2500, 5000, 8000, 10000];
    var PROBE_URL = '/status';

    var baseFetch = typeof root.fetch === 'function' ? root.fetch.bind(root) : null;
    var S = { state: 'online', fails: 0, lastOkAt: Date.now(), tries: 0, checking: false, offlineSince: 0, failingSince: 0 };
    var moving = [];                   // big transfers on their way: { until, url }
    var timer = 0;
    var banner = null;

    function sameOrigin(input) {
        try {
            var url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
            return new URL(url, root.location.href).origin === root.location.origin;
        } catch (e) {
            return false;
        }
    }
    function gatewayError(status) { return status === 502 || status === 503 || status === 504; }
    function hidden() { return typeof document !== 'undefined' && document.hidden; }
    function clock(ms) {
        var d = new Date(ms);
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    // --- big transfers ---
    function sizeOf(body) {
        if (!body) return 0;
        if (typeof body === 'string') return body.length;
        if (typeof body.size === 'number') return body.size;                     // Blob, File
        if (typeof body.byteLength === 'number') return body.byteLength;         // ArrayBuffer, typed array
        var sum = 0;
        if (typeof FormData !== 'undefined' && body instanceof FormData) {
            try { body.forEach(function (v) { sum += typeof v === 'string' ? v.length : (v && v.size) || 0; }); } catch (e) {}
        }
        return sum;
    }
    function track(bytes, url, up) {
        if (!(bytes >= BIG)) return null;
        var t = { until: Date.now() + Math.min(MAX_WAIT_MS, 10000 + bytes / SLOW_LINE * 1000), url: url || '', up: !!up };
        moving.push(t);
        return t;
    }
    // Something big is on its way up. What the page asks by itself (status, previews, the events of a run; not what somebody
    // just tapped on) waits meanwhile: behind it there is no answer anyway, and a browser that hears nothing for ten seconds
    // after asking gives the whole connection up, and the upload with it. The same question asked twice while waiting is one.
    function tapped() { var a = root.navigator && root.navigator.userActivation; return !a || a.isActive; }
    function uploading() { return busyLine() && moving.some(function (t) { return t.up; }); }
    var asked = new Map(), waiting = new Map();
    function regular(url) {
        var path = url.split('?')[0], now = Date.now(), a = asked.get(path);
        if (asked.size > 300) asked.clear();
        if (!a || now - a.last > 120000) { asked.set(path, { n: 1, last: now }); return false; }
        a.n += 1; a.last = now;
        return a.n > 2;
    }
    function afterUpload(url, init) {
        var one = waiting.get(url), signal = init && init.signal;
        if (!one) {
            one = new Promise(function (go) { (function look() { if (uploading()) setTimeout(look, 250); else go(); })(); })
                .then(function () { waiting.delete(url); return root.fetch(url, Object.assign({}, init, { signal: undefined })); });
            one.catch(function () {});
            waiting.set(url, one);
        }
        return new Promise(function (yes, no) {
            var stop = function () { no(new DOMException('The request was cancelled.', 'AbortError')); };
            if (signal) { if (signal.aborted) { stop(); return; } signal.addEventListener('abort', stop, { once: true }); }
            one.then(function (res) { yes(res.clone()); }, no);
        });
    }
    function done(t) { var i = t ? moving.indexOf(t) : -1; if (i >= 0) moving.splice(i, 1); }
    function busyLine() {
        var now = Date.now();
        moving = moving.filter(function (t) { return t.until > now; });
        return moving.length > 0;
    }
    // A long answer has its headers long before its end: the browser's own record of the request says when it is there.
    try {
        new PerformanceObserver(function (list) {
            if (!moving.length) return;
            list.getEntries().forEach(function (e) { moving.filter(function (t) { return t.url && t.url === e.name; }).forEach(done); });
        }).observe({ type: 'resource' });
    } catch (e) { /* (then its time runs out) */ }

    function ensureBanner() {
        if (banner || typeof document === 'undefined' || !document.body) return banner;
        banner = document.createElement('div');
        banner.className = 'vo-conn-banner';
        banner.id = 'voConnBanner';
        banner.setAttribute('role', 'alert');
        banner.hidden = true;
        var ui = root.VOUI;
        if (ui && typeof ui.icon === 'function') {
            try { banner.appendChild(ui.icon('warn')); } catch (e) {}
        }
        var text = document.createElement('span');
        text.className = 'vo-conn-text';
        banner.appendChild(text);
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'vo-btn vo-btn--ghost vo-conn-retry';
        retry.textContent = 'Retry now';
        retry.addEventListener('click', function () { check(true); });
        banner.appendChild(retry);
        document.body.appendChild(banner);
        return banner;
    }

    function markStale(on) {
        if (typeof document === 'undefined') return;
        document.documentElement.classList.toggle('vo-offline', on);
        var seen = 'last seen ' + clock(S.lastOkAt);
        Array.prototype.forEach.call(document.querySelectorAll('[data-vo-online]'), function (el) {
            if (on) {
                el.setAttribute('data-vo-last-seen', seen);
                el.title = 'Not live: ' + seen;
            } else {
                el.removeAttribute('data-vo-last-seen');
                if (el.title.indexOf('Not live') === 0) el.title = '';
            }
        });
    }

    function setOffline() {
        if (S.state === 'offline') return;
        S.state = 'offline';
        S.offlineSince = Date.now();
        var b = ensureBanner();
        if (b) {
            b.querySelector('.vo-conn-text').textContent = 'Lost connection to the office. Retrying...';
            b.hidden = false;
        }
        markStale(true);
        emit('vo:offline', { lastOkAt: S.lastOkAt });
    }

    function emit(name, detail) {
        try { root.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) {}
    }

    function ok() {
        S.lastOkAt = Date.now();
        S.fails = 0;
        S.failingSince = 0;
        S.tries = 0;
        if (timer) { clearTimeout(timer); timer = 0; }
        if (S.state === 'online') return;
        var wasOffline = S.state === 'offline';
        S.state = 'online';
        if (!wasOffline) return;
        if (banner) {
            banner.hidden = true;
            banner.querySelector('.vo-conn-text').textContent = '';
        }
        markStale(false);
        var ui = root.VOUI;
        if (ui && typeof ui.toast === 'function') {
            try { ui.toast('Back online', { kind: 'success', duration: 2500 }); } catch (e) {}
        }
        emit('vo:online', { downMs: Date.now() - S.offlineSince });
    }

    // A failed request only starts a check: the banner needs the check to fail as well.
    function fail() {
        S.fails += 1;
        if (!S.failingSince) S.failingSince = Date.now();
        if (S.state === 'online') S.state = 'checking';
        if (!S.checking && !timer) check(false);
    }

    function later() {
        if (timer) clearTimeout(timer);
        var wait = RETRY_MS[Math.min(S.tries, RETRY_MS.length - 1)];
        S.tries += 1;
        timer = setTimeout(function () { timer = 0; check(false); }, wait);
    }

    // One look at the server; never two at once.
    function check(now) {
        if (S.checking || !baseFetch) return;
        if ((hidden() || uploading()) && !now) { later(); return; }
        if (timer) { clearTimeout(timer); timer = 0; }
        S.checking = true;
        var ctl = typeof AbortController === 'function' ? new AbortController() : null;
        var slow = setTimeout(function () { if (ctl) ctl.abort(); }, CHECK_TIMEOUT_MS);
        baseFetch(PROBE_URL, { cache: 'no-store', credentials: 'same-origin', signal: ctl ? ctl.signal : undefined })
            .then(function (res) { return gatewayError(res.status) ? 'no' : 'yes'; }, function (err) { return err && err.name === 'AbortError' ? 'slow' : 'no'; })
            .then(function (up) {
                clearTimeout(slow);
                S.checking = false;
                if (up === 'yes') { ok(); return; }
                // (no answer in time while something big is on the line: it waits behind that)
                if (up === 'slow' && S.state !== 'offline' && busyLine()) { S.fails = 1; S.failingSince = Date.now(); S.tries = 0; later(); return; }
                S.fails += 1;
                if (!S.failingSince) S.failingSince = Date.now();
                if (S.state !== 'offline' && S.fails >= FAILS_TO_SHOW && Date.now() - S.failingSince >= LOST_AFTER_MS) setOffline();
                later();
            });
    }

    if (baseFetch) {
        root.fetch = function (input, init) {
            if (typeof input === 'string' && sameOrigin(input) && String((init && init.method) || 'GET').toUpperCase() === 'GET'
                && (regular(input) || !tapped()) && uploading()) return afterUpload(input, init);
            var p = baseFetch(input, init);
            if (!sameOrigin(input)) return p;
            var up = track(sizeOf(init && init.body), '', true);
            p.then(function (res) {
                done(up);
                if (!gatewayError(res.status)) ok();
                // (an answer that does not say how long it is may be a long one; a stream of events never ends)
                var type = res.headers.get('content-type') || '', size = res.headers.get('content-length');
                if (res.body && !/event-stream|ndjson/.test(type)) track(size == null ? UNKNOWN : Number(size) || 0, res.url);
            }, function (err) {
                done(up);
                if (err && err.name === 'AbortError') return; // the page cancelled it
                fail();
            });
            return p;
        };
    }
    // Files are sent with XMLHttpRequest (it tells how far they are): the same, and every step is a sign of life.
    if (root.XMLHttpRequest && root.XMLHttpRequest.prototype) {
        var send = root.XMLHttpRequest.prototype.send;
        root.XMLHttpRequest.prototype.send = function (body) {
            var x = this, up = track(sizeOf(body), '', true);
            if (up) {
                try { x.upload.addEventListener('progress', function () { up.until = Math.max(up.until, Date.now() + 20000); }); } catch (e) {}
                x.addEventListener('loadend', function () { done(up); if (x.status && !gatewayError(x.status)) ok(); });
            }
            return send.apply(this, arguments);
        };
    }
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', function () {
            if (hidden() || S.state === 'online') return;
            if (S.state === 'checking') { S.fails = 0; S.failingSince = Date.now(); S.tries = 0; }     // (it slept: count anew)
            check(true);
        });
        // The device has a network again: look at once instead of at the next turn.
        root.addEventListener('online', function () { if (S.state !== 'online') check(true); });
    }

    root.VOConnection = {
        /** A caller saw the server not answer (timeout, proxy 502/503/504). */
        fail: function () { fail(); },
        /** A caller got an answer some other way (not needed for fetch). */
        ok: function () { ok(); },
        online: function () { return S.state !== 'offline'; },
        /** A big upload is running (regular questions wait by themselves; a poll with a time limit should skip its turn). */
        uploading: uploading,
        state: function () { return S.state; },
        lastOkAt: function () { return S.lastOkAt; },
        _debug: function () { return { state: S.state, fails: S.fails, tries: S.tries, checking: S.checking, lastOkAt: S.lastOkAt, moving: moving.length }; }
    };
})(typeof window !== 'undefined' ? window : null);
