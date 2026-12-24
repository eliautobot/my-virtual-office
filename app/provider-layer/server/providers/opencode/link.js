// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One live connection to an OpenCode 2 server (opencode serve; its own specification is at /openapi.json there), inside the
// provider helper. HTTP with the server's password, and its event stream. After a drop it connects again by itself and the chats
// read again what they missed. One connection is one project folder: what other folders of that server do is not looked at.
import { endpoint, fail, json } from '../remote.js';
import { list } from './translate.js';

export const KIND = 'opencode';
/** The oldest OpenCode this adapter was tested with: an older one is refused with the update it needs. */
export const MIN_VERSION = '2.3.0';
const BEAT_MS = 60000;                    // (the server sends a heartbeat every few seconds)
const LOADED_MS = 90000;                  // longest wait for a folder to be loaded (its plugins may have to be installed first)
const FRAME_MAX = 64 * 1024 * 1024;       // (a message's own files are in its events)
const LOADS = /^(agent|model|provider|plugin|command|integration)\.updated$/;
const offline = () => fail('not_connected', 'OpenCode is not connected.');
const lasting = e => ['unauthorized', 'forbidden', 'bad_url', 'address_not_public', 'incompatible', 'update_needed', 'bad_folder'].includes(e.code);
/** A path or value in a request's address, as the address is written once it is parsed. */
export const part = s => encodeURIComponent(String(s)).replaceAll("'", '%27');
export const older = (a, b) => { const x = String(a).split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== y[i]) return (x[i] || 0) < y[i]; return false; };
const UPDATE = 'Install OpenCode 2 there (npm install -g @opencode/cli, or its installer) and start opencode serve again.';

export class OpenCodeLink {
  constructor({ connectionId, config, secrets, allowPrivate, emit }) {
    Object.assign(this, { connectionId, config, secrets, allowPrivate, emit });
    this.key = OpenCodeLink.keyOf({ config, secrets, allowPrivate });
    this.full = config.access === 'full';
    this.base = endpoint(config.url, allowPrivate);
    const password = String(secrets.secret || '');
    if (/[\0-\x1f]/.test(password)) throw fail('unauthorized', 'Enter the password of the OpenCode server.');
    this.auth = password ? { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') } : {};      // (its user is always "opencode")
    this.stopper = new AbortController();
    this.status = { state: 'offline' };
    this.attempts = 0;
  }
  static keyOf({ config = {}, secrets = {}, allowPrivate }) { return JSON.stringify([config.url, config.folder || '', config.access || '', secrets.secret || '', allowPrivate === true]); }
  get connected() { return this.status.state === 'connected' && !this.stopper.signal.aborted; }

  notify(status) {
    if (this.stopper.signal.aborted) return;
    this.status = status;
    this.emit({ type: 'provider.status', kind: KIND, connectionId: this.connectionId, ...status });
  }
  async ready() {
    if (!this.connected) await this.opening;
    if (!this.connected) throw fail(this.status.code || 'not_connected', this.status.detail || 'OpenCode is not connected.', { fix: this.status.fix });
    return this;
  }
  request(method, path, options) {
    if (!this.connected) throw offline();
    return this.call(method, path, options);
  }
  /** here: about this connection's folder (its agents, models, files); a chat's own address needs no folder. */
  call(method, path, { here = false, query = {}, timeoutMs = 30000, ...options } = {}) {
    const all = { ...(here && this.directory ? { 'location[directory]': this.directory } : {}), ...query };
    const search = Object.entries(all).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => part(k) + '=' + part(v)).join('&');
    return json(this.base, path + (search ? '?' + search : ''), this.auth, { method, signal: this.stopper.signal, timeoutMs, ...options });
  }

  start() {
    this.notify({ state: 'connecting', detail: 'Connecting to OpenCode…' });
    this.opening = this.open();
  }
  async open() {
    try {
      this.version = await this.identify();
      if (older(this.version, MIN_VERSION)) throw fail('update_needed', 'OpenCode ' + this.version + ' is too old for this office: it needs OpenCode ' + MIN_VERSION + ' or newer.', { fix: UPDATE });
      await this.listen();
      this.directory = String(this.config.folder || '').trim() || null;
      const asked = this.directory;
      const where = await this.call('GET', '/api/location', { here: true }).catch(e => { throw e.status >= 400 && e.status !== 401 && e.status < 500 ? fail('bad_folder', 'OpenCode cannot open the folder ' + (asked || 'it was started in') + '.', { fix: 'Enter a folder that exists on the computer OpenCode runs on (Edit).' }) : e; });
      if (typeof where?.directory !== 'string' || !where.directory) throw fail('incompatible', 'OpenCode did not say where it works.');
      this.directory = where.directory;
      await this.loaded();
      if (this.stopper.signal.aborted || !this.feed) return;
      this.attempts = 0;
      this.notify({ state: 'connected', version: this.version, detail: 'Works in ' + this.directory + (this.auth.Authorization ? '' : ' · this server has no password') });
      Promise.resolve(this.chat.onReady()).catch(() => {});
    } catch (e) { this.down(e); }
  }
  /** Its version. OpenCode 1 answers this address with its web page: what it is, is asked in its own words then. */
  async identify() {
    let info = null, refused;
    try { info = await this.call('GET', '/api/info', { timeoutMs: 10000 }); } catch (e) { if (!['incompatible', 'not_found'].includes(e.code)) throw e; refused = e; }
    const version = str => /^\d+\.\d+\.\d+/.test(String(str)) ? String(str).slice(0, 40) : null;
    if (version(info?.version)) return version(info.version);
    const old = refused && await this.call('GET', '/global/health', { timeoutMs: 10000 }).catch(() => null);
    if (old?.healthy === true && version(old.version)) return version(old.version);
    throw fail('incompatible', 'This address did not identify itself as an OpenCode server.', { fix: 'Start one there: opencode serve.' });
  }
  /** OpenCode loads a folder when it is first asked for it. Until its plugins have settled its agents and models are not all there,
   *  nor is the model it would answer with the right one; the list of its plugins stays empty until then. */
  async loaded() {
    for (const until = Date.now() + LOADED_MS; ;) {
      if (list((await this.call('GET', '/api/plugin', { here: true }))?.data).length) return;
      if (Date.now() > until) throw fail('unavailable', 'OpenCode is still loading ' + this.directory + '.');
      await new Promise(r => setTimeout(r, 150));
      if (this.stopper.signal.aborted || !this.feed) throw offline();
    }
  }
  /** Opens the event stream; resolved with its first event. */
  listen() {
    return new Promise((resolve, reject) => {
      const u = new URL('/api/event', this.base.origin);
      const req = this.feed = this.base.lib.request(u, { headers: { Accept: 'text/event-stream', ...this.auth }, lookup: this.base.lookup, agent: false, signal: this.stopper.signal });
      let opened = false, pending = '', data = [], beat;
      const lost = e => { clearTimeout(beat); req.destroy(); if (!opened) { opened = true; if (this.feed === req) this.feed = null; reject(e); } else if (this.feed === req) this.down(e); };
      const gone = () => fail('unreachable', 'The connection to OpenCode was lost.');
      const alive = () => { clearTimeout(beat); beat = setTimeout(() => lost(gone()), BEAT_MS); };
      alive();
      req.on('error', () => lost(gone()));
      req.on('response', res => {
        if (res.statusCode !== 200 || !/^text\/event-stream/.test(res.headers['content-type'] || '')) return lost(res.statusCode === 401 ? fail('unauthorized', 'OpenCode refused the password.') : fail('incompatible', 'OpenCode did not open its event stream.'));
        res.setEncoding('utf8');
        res.on('data', chunk => {
          alive();
          const lines = chunk.split('\n');
          pending += lines[0];
          if (pending.length > FRAME_MAX) return lost(fail('too_large', 'OpenCode sent an event that is too large.'));
          for (const next of lines.slice(1)) {
            const line = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
            pending = next;
            if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
            else if (!line && data.length) {
              let e = null; try { e = JSON.parse(data.join('\n')); } catch { /* not an event */ }
              data = [];
              if (!opened) { opened = true; resolve(); }
              if (typeof e?.type === 'string') this.event(e);
            }
          }
        });
        res.on('error', () => lost(gone())); res.on('end', () => lost(gone())); res.on('close', () => lost(gone()));
      });
      req.end();
    });
  }
  event({ type, location, data, created }) {
    if (location?.directory && this.directory && location.directory !== this.directory) return;       // (another folder of this server)
    if (LOADS.test(type)) { this.chat.changed(); return; }
    if (!data || typeof data !== 'object') return;
    try { this.chat.onEvent(type, data, created); } catch { /* one event never ends the connection */ }
  }
  down(error) {
    if (this.stopper.signal.aborted || this.retry) return;
    const feed = this.feed; this.feed = null; feed?.destroy();
    const was = this.connected, again = !lasting(error);
    this.notify({ state: again ? 'offline' : 'error', code: error.code || 'unreachable',
      detail: error.code === 'unauthorized' ? 'OpenCode refused the password.' : error.message,
      fix: error.fix || (error.code === 'unauthorized' ? 'Enter the password the server was started with (OPENCODE_PASSWORD).' : again ? 'It connects by itself once opencode serve runs there.' : undefined) });
    if (was) this.chat.onDown();
    if (!again) return;
    this.retry = setTimeout(() => { this.retry = null; this.start(); }, Math.min(30000, 500 * 2 ** Math.min(this.attempts++, 6)) * (1 + Math.random() / 4));
  }
  stop(reason) {
    this.stopper.abort();
    clearTimeout(this.retry);
    this.chat?.close(reason);
  }
}
