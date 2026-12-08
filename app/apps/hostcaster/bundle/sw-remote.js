// Host-Caster service worker, "Your devices" bridge (contract: .work/device-share.md, "Bridges").
// A media element asks for /_hc_remote/<deviceId>/<songId>, usually with a Range. The worker posts
// {type: 'hc-remote', req, song, start, end} with a MessageChannel port to the page that asked; the page reads the song
// from that device and answers on the port: {head: {total, start, end, mime}}, {chunk: Uint8Array}, {end: true} or
// {fail: {code, message}}. The worker answers 206 (200 without a Range) with a body stream that tells the page
// {consumed: bytes} only for bytes handed to the media element (credit), and {cancel: true} when it stops reading.
// The page may ask {ping: n} on the port (its watchdog: no credit for a while); a live worker answers {pong: n}, so
// a page whose worker was stopped or crashed cancels the read instead of holding the other device's stream.
// opts.onSettled runs once when the request is over (body read to the end, failed, cancelled, aborted): sw.js keeps
// the worker alive until then (event.waitUntil), so a browser does not stop it under an open body.
// Classic script, no modules: sw.js loads it with importScripts('sw-remote.js'); the tests load it with a fake self.
(function (scope) {
  'use strict';

  // the folder this worker serves + _hc_remote/: '/' on the web, '/apps/hostcaster/' in My Virtual Office (sw-office.js)
  const BASE = scope.registration && scope.registration.scope ? new URL(scope.registration.scope).pathname : '/';
  const PREFIX = `${BASE.endsWith('/') ? BASE : `${BASE}/`}_hc_remote/`;
  /** bridge protocol version; the page checks it with {type: 'hc-remote-ping'} */
  const VERSION = 2; // sw.js imports sw-remote.js?v=<VERSION>: change both together
  // the last word for a page that stopped answering: the page's own limits (8 s link check, 20 s file limit on the
  // serving device, 25 s slow_read) and the player's (20 s for a song that shows nothing) come first
  const HEAD_TIMEOUT_MS = 30000;
  const RANGE = /^bytes\s*=\s*(\d+)\s*-\s*(\d*)$/i;

  const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

  /** '/_hc_remote/<deviceId>/<songId>' -> {device, song} (decoded), else null */
  function parseRemotePath(pathname) {
    if (typeof pathname !== 'string' || !pathname.startsWith(PREFIX)) return null;
    const parts = pathname.slice(PREFIX.length).split('/');
    if (parts.length !== 2) return null;
    const out = [];
    for (const part of parts) {
      let text;
      try {
        text = decodeURIComponent(part);
      } catch {
        return null;
      }
      if (!text || text === '.' || text === '..' || /[/\\]/.test(text)) return null;
      out.push(text);
    }
    return { device: out[0], song: out[1] };
  }

  /** 'bytes=a-b' / 'bytes=a-' -> {start, end?}; suffix ranges, several ranges and junk -> null (= no Range) */
  function parseRange(header) {
    if (typeof header !== 'string') return null;
    const m = RANGE.exec(header.trim());
    if (!m) return null;
    const start = Number(m[1]);
    if (!isCount(start)) return null;
    if (m[2] === '') return { start };
    const end = Number(m[2]);
    if (!isCount(end) || end < start) return null;
    return { start, end };
  }

  /** response headers for a head from the page; Content-Range only for a 206 */
  function headers(head, ranged) {
    const out = {
      'Content-Type': typeof head.mime === 'string' && head.mime ? head.mime : 'application/octet-stream',
      'Content-Length': String(Math.max(0, head.end - head.start + 1)),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    if (ranged) out['Content-Range'] = 'bytes ' + head.start + '-' + head.end + '/' + head.total;
    return out;
  }

  /**
   * HTTP status for a {fail: {code}} that came before the head. The player says why from the page's own note of the
   * code (core/devices/remoteInfo.ts); the status is for the network log.
   */
  function statusForFail(code) {
    if (code === 'not_found') return 404;
    if (code === 'bad_range') return 416;
    if (code === 'busy' || code === 'offline' || code === 'unreachable' || code === 'not_sharing') return 503;
    // the serving device's music folder, or the device itself, took too long to read the song
    if (code === 'read_timeout' || code === 'slow_read') return 504;
    return 502;
  }

  function failResponse(status, message) {
    return new Response(String(message || ''), {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  function isHead(h) {
    return (
      !!h &&
      isCount(h.total) &&
      isCount(h.start) &&
      Number.isSafeInteger(h.end) &&
      h.end >= h.start - 1 &&
      h.end < h.total
    );
  }

  /** a chunk from the page as a Uint8Array (the page sends Uint8Array; tolerate a bare buffer or another view) */
  function asBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  }

  let lastId = 0;
  function newId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    lastId += 1;
    return 'r' + Date.now().toString(36) + '-' + lastId;
  }

  /**
   * Answers one GET /_hc_remote/... through `client` (the page). Resolves once the page sent the head (206/200 with a
   * streamed body), failed (statusForFail), went quiet for opts.headTimeoutMs (504) or the request was aborted.
   * Never rejects.
   */
  function respond(request, client, opts) {
    const headTimeoutMs = (opts && opts.headTimeoutMs) || HEAD_TIMEOUT_MS;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (opts && typeof opts.onSettled === 'function') {
        try {
          opts.onSettled();
        } catch {
          // the caller's business
        }
      }
    };
    let target = null;
    try {
      target = parseRemotePath(new URL(request.url).pathname);
    } catch {
      target = null;
    }
    if (!target) {
      settle();
      return Promise.resolve(failResponse(404, 'Not a song on your devices'));
    }
    const range = parseRange(request.headers.get('Range'));
    const signal = request.signal;
    if (signal && signal.aborted) {
      settle();
      return Promise.resolve(Response.error());
    }

    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const port = channel.port1;
      const queue = []; // chunks from the page not handed to the reader yet
      let answered = false; // the Response (or an error status) is out
      let closed = false; // the port is closed: nothing more to or from the page
      let gone = false; // the reader cancelled the body
      let ended = false;
      let failure = null;
      let wake = null; // a pull waiting for the next chunk, end or fail
      let expected = 0; // body bytes the head announced
      let received = 0;
      let timer = null; // the head timeout

      const answer = (res) => {
        if (answered) return;
        answered = true;
        resolve(res);
      };
      const post = (msg) => {
        if (closed) return;
        try {
          port.postMessage(msg);
        } catch {
          // the page is gone
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        port.onmessage = null;
        port.close();
        settle();
      };
      const cancelPage = () => {
        post({ cancel: true });
        close();
      };
      const wakeUp = () => {
        const w = wake;
        wake = null;
        if (w) w();
      };
      // after the head: the reader gets this error once the queued chunks are read
      const stop = (err) => {
        if (!failure) failure = err;
        wakeUp();
      };

      function onAbort() {
        cancelPage();
        stop(new Error('Aborted'));
        answer(Response.error());
      }

      // one chunk per read; credit goes back only for bytes handed to the reader (highWaterMark 0)
      function pull(controller) {
        if (gone) return undefined;
        if (queue.length) {
          const bytes = queue.shift();
          controller.enqueue(bytes);
          post({ consumed: bytes.byteLength });
          return undefined;
        }
        if (failure) {
          controller.error(failure);
          close();
          return undefined;
        }
        if (ended) {
          if (received < expected) {
            controller.error(new Error('The song ended early'));
            cancelPage();
          } else {
            controller.close();
            close();
          }
          return undefined;
        }
        return new Promise((r) => {
          wake = r;
        }).then(() => pull(controller));
      }

      function onHead(head) {
        if (!isHead(head)) {
          cancelPage();
          answer(failResponse(502, 'The device sent a bad answer'));
          return;
        }
        if (range && head.end < head.start) {
          cancelPage();
          answer(failResponse(416, 'Range not satisfiable'));
          return;
        }
        clearTimeout(timer);
        expected = head.end - head.start + 1;
        const body = new ReadableStream(
          {
            pull,
            cancel() {
              gone = true;
              queue.length = 0;
              cancelPage();
            },
          },
          { highWaterMark: 0 },
        );
        answer(new Response(body, { status: range ? 206 : 200, headers: headers(head, !!range) }));
      }

      function onChunk(data) {
        const bytes = asBytes(data);
        if (!bytes) {
          cancelPage();
          stop(new Error('The device sent a bad chunk'));
          return;
        }
        if (!bytes.byteLength) return;
        received += bytes.byteLength;
        if (received > expected) {
          cancelPage();
          stop(new Error('The device sent more than it announced'));
          return;
        }
        queue.push(bytes);
        wakeUp();
      }

      function onMessage(msg) {
        if (isCount(msg.ping)) {
          post({ pong: msg.ping });
          return;
        }
        if (!answered) {
          if (msg.head) onHead(msg.head);
          else if (msg.fail) {
            close();
            answer(failResponse(statusForFail(msg.fail.code), msg.fail.message));
          } else if (msg.chunk || msg.end) {
            cancelPage();
            answer(failResponse(502, 'The device answered out of order'));
          }
          return;
        }
        if (msg.chunk) onChunk(msg.chunk);
        else if (msg.end) {
          ended = true;
          wakeUp();
        } else if (msg.fail) {
          close();
          stop(new Error(String(msg.fail.message || msg.fail.code || 'The song stopped')));
        }
      }

      port.onmessage = (event) => {
        try {
          onMessage(event.data || {});
        } catch (err) {
          cancelPage();
          stop(err instanceof Error ? err : new Error(String(err)));
          answer(failResponse(502, 'The device sent a bad answer'));
        }
      };
      timer = setTimeout(() => {
        cancelPage();
        answer(failResponse(504, 'The device did not answer in time'));
      }, headTimeoutMs);
      if (signal) signal.addEventListener('abort', onAbort);

      const ask = {
        type: 'hc-remote',
        req: newId(),
        song: target.device + '/' + target.song,
        start: range ? range.start : 0,
        end: range ? range.end : undefined,
      };
      try {
        client.postMessage(ask, [channel.port2]);
      } catch {
        close();
        answer(failResponse(503, 'The page that plays the song is gone'));
      }
    });
  }

  /** The page that asked (event.clientId), else the focused window, else the first window; null when none. */
  async function findClient(clientsApi, clientId) {
    if (clientId) {
      try {
        const own = await clientsApi.get(clientId);
        if (own) return own;
      } catch {
        // gone: fall back to a window
      }
    }
    const windows = await clientsApi.matchAll({ type: 'window', includeUncontrolled: false });
    return windows.find((c) => c.focused) || windows[0] || null;
  }

  /** {type: 'hc-remote-ping'} with a port -> {type: 'hc-remote-pong', v} on that port. True when it was a ping. */
  function answerPing(event) {
    const data = event && event.data;
    const port = event && event.ports && event.ports[0];
    if (!data || data.type !== 'hc-remote-ping' || !port) return false;
    port.postMessage({ type: 'hc-remote-pong', v: VERSION });
    return true;
  }

  scope.hcRemote = {
    PREFIX,
    VERSION,
    parseRemotePath,
    parseRange,
    headers,
    statusForFail,
    failResponse,
    respond,
    findClient,
    answerPing,
  };
})(typeof self !== 'undefined' ? self : globalThis);
