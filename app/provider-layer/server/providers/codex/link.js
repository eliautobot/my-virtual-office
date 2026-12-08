// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One live connection to a Codex app server (docs/CODEX_PROVIDER.md), inside the provider helper (../host-main.mjs).
// Codex's own clients reach it the same three ways, and so does this:
// - local: this machine's Codex background service — `codex app-server daemon`, the shared server Codex's own terminal
//   app, its desktop app and its other clients join — through its control socket, $CODEX_HOME/app-server-control/
//   app-server-control.sock (a WebSocket over a Unix socket). It is started the way Codex's own app starts it
//   (`codex app-server daemon start`) when it isn't running, unless the connection says not to.
// - ssh: another computer's Codex background service, as Codex's desktop app reaches a remote machine: `ssh <host>
//   codex app-server daemon start`, then `codex app-server proxy` — its stdin and stdout carry the same WebSocket.
//   The host's key is learnt on the first connection and checked on every later one.
// - websocket: a Codex app server listening on an address (`codex app-server --listen ws://IP:PORT --ws-auth
//   capability-token …`), with its capability token as the bearer token (what `codex --remote` sends).
// Then: JSON-RPC 2.0 without the "jsonrpc" field, one message per WebSocket text frame; `initialize` (experimental API,
// for threads and turns), `initialized`; requests, the server's notifications and its requests to this client (approvals,
// questions), each handed to the adapter. It reconnects by itself, with backoff; every state change is reported.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import WebSocket from 'ws';

export const KIND = 'codex';
export const CLIENT_NAME = 'my_virtual_office';
const CLIENT_VERSION = '0.16.1';
const WAIT_MS = 10000;                 // a request made while (re)connecting waits this long for the connection
const CALL_MS = 30000;                 // a request's own answer
const INIT_MS = 15000;
const PING_MS = 15000, PONG_DEADLINE_MS = 45000;
const BACKOFF_BASE_MS = 500, BACKOFF_CAP_MS = 15000, STABLE_OPEN_MS = 5000;
const START_MS = 90000;                // `codex app-server daemon start` waits for the server's own handshake
const MAX_FRAME = 64 * 1024 * 1024;
/** The oldest Codex this adapter speaks to: the shared background service and its control socket (0.157: started by Codex's
 *  own terminal app by default; 0.163: interactive sessions share it). An older Codex is refused with the update it needs. */
export const MIN_VERSION = '0.163.0';

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** A version in a Codex user agent ("my_virtual_office/0.174.0 (Ubuntu …)") or a bare one. */
export function versionOf(s) { const m = /(\d+)\.(\d+)\.(\d+)/.exec(str(s)); return m ? `${m[1]}.${m[2]}.${m[3]}` : null; }
export function olderThan(a, b) {
  const x = str(a).split('.').map(Number), y = str(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); }
  return false;
}
/** ~ and ~/… as this machine's home. */
export function expandHome(p, home = os.homedir()) {
  const s = str(p).trim();
  if (s === '~') return home;
  if (s.startsWith('~/')) return path.join(home, s.slice(2));
  return s;
}
/** The Codex home a local connection uses: its own setting, else Codex's (CODEX_HOME), else ~/.codex. */
export function codexHome(config = {}, env = process.env) {
  return path.resolve(expandHome(str(config.home).trim() || str(env.CODEX_HOME).trim() || '~/.codex'));
}
/** Where Codex's background service listens for a Codex home, and whether it is there. The control socket is usually a
 *  link to a short path Codex keeps outside the home (Unix socket paths are short): `dangling` — the link is there, its
 *  socket is not reachable from here (a container without that folder), `absent` — no service has run with this home. */
export function controlSocket(home) {
  const link = path.join(home, 'app-server-control', 'app-server-control.sock');
  let st;
  try { st = fs.lstatSync(link); } catch { return { state: 'absent', link }; }
  if (st.isSymbolicLink()) {
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    try { return fs.statSync(target).isSocket() ? { state: 'ok', path: target, link, target } : { state: 'bad', link, target }; }
    catch { return { state: 'dangling', link, target }; }
  }
  return st.isSocket() ? { state: 'ok', path: link, link } : { state: 'bad', link };
}
/** Whether this process runs in a container (Docker, Podman): a service it starts would run there too. */
export function inContainer() { try { return fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv'); } catch { return false; } }
/** The `codex` program for a local connection: its own setting, else the one on PATH, else Codex's standalone install in
 *  the Codex home (what Codex's installer puts there). */
export function codexBinary(config = {}, home, env = process.env) {
  const own = expandHome(str(config.binary).trim());
  if (own) return own;
  for (const dir of str(env.PATH).split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, 'codex');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  const standalone = path.join(home, 'packages', 'standalone', 'current', 'bin', 'codex');
  try { fs.accessSync(standalone, fs.constants.X_OK); return standalone; } catch { /* none */ }
  return null;
}
/** The last JSON object a Codex lifecycle command printed ({ status, socketPath, appServerVersion … }). */
export function lastJson(text) {
  const lines = str(text).split('\n').map(l => l.trim()).filter(l => l.startsWith('{')).reverse();
  for (const l of lines) { try { const j = JSON.parse(l); if (j && typeof j === 'object' && (j.status || j.appServerVersion || j.cliVersion)) return j; } catch { /* next */ } }
  return null;
}
/** A child process's stdin and stdout as the socket a WebSocket client is opened over (`codex app-server proxy`). */
function pipeSocket(child) {
  const d = Duplex.from({ readable: child.stdout, writable: child.stdin });
  for (const fn of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) d[fn] = () => d;
  d.remoteAddress = 'codex-app-server-proxy';
  return d;
}
const SSH_OPTS = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
  '-o', 'IdentitiesOnly=yes', '-o', 'LogLevel=ERROR'];
/** The remote command lines to try for `codex …` over SSH: the connection's own program, else `codex` on that machine's
 *  PATH, then Codex's standalone install (~/.local/bin, the place its installer links it; non-interactive shells often
 *  lack it on PATH). */
export function remotePrograms(config = {}) {
  const own = str(config.remoteBinary).trim();
  return own ? [own] : ['codex', '~/.local/bin/codex', '~/.codex/packages/standalone/current/bin/codex'];
}
const quoteArg = s => (/^[A-Za-z0-9_./~:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export class CodexLink {
  /**
   * @param {{ connectionId: string, emit: (e: object) => void, persist: (field: string, value: string|null) => void,
   *   onNotify?: (method: string, params: object) => void, onRequest?: (rq: { id, method, params }) => void,
   *   onReady?: () => void, onDown?: () => void, WS?: typeof WebSocket, env?: object }} o
   */
  constructor({ connectionId, emit, persist, onNotify = null, onRequest = null, onReady = null, onDown = null, WS = WebSocket, env = process.env }) {
    Object.assign(this, { connectionId, emit, persist, onNotify, onRequest, onReady, onDown, WS, env });
    this.status = { state: 'offline' }; this.key = null; this.ws = null; this.ready = false; this.gen = 0;
    this.nextId = 1; this.pending = new Map(); this.waiters = []; this.attempt = 0; this.timer = null; this.active = false;
    this.info = null; this.child = null; this.tmp = null; this.config = {}; this.secrets = {};
  }

  // ---------------------------------------------------------------- settings
  /** Takes the connection's settings and credentials; a change of where or how it connects starts over. */
  configure(config = {}, secrets = {}) {
    const mode = ['local', 'ssh', 'websocket'].includes(config.mode) ? config.mode : 'local';
    const key = JSON.stringify([mode, mode === 'local' ? [str(config.home), str(config.binary), config.start !== false] : null,
      mode === 'ssh' ? [str(config.host), str(config.user), Number(config.port) || 22, str(config.remoteBinary), str(config.remoteHome), config.start !== false, str(secrets.key), str(secrets.hostKey)] : null,
      mode === 'websocket' ? [str(config.url), str(secrets.token)] : null]);
    this.config = { ...config, mode }; this.secrets = { ...secrets };
    if (key === this.key && this.active) return false;
    this.key = key; this.active = true;
    this.restart();
    return true;
  }
  restart() {
    this.stopSocket();
    clearTimeout(this.timer); this.timer = null; this.attempt = 0;
    const why = this.misconfigured();
    if (why) { this.setStatus({ state: 'error', ...why }); return; }
    this.setStatus({ state: 'connecting', detail: 'Connecting to Codex…' });
    this.open();
  }
  /** What a person must set before this can connect, or null. */
  misconfigured() {
    const c = this.config;
    if (c.mode === 'ssh') {
      if (!str(c.host).trim()) return { code: 'not_configured', detail: 'The computer\'s address is not set.', fix: 'Edit the connection and enter the computer\'s SSH address.' };
      if (!str(this.secrets.key).includes('PRIVATE KEY')) return { code: 'not_configured', detail: 'The SSH key is not set.', fix: 'Edit the connection and paste a private key that computer accepts (its public half in ~/.ssh/authorized_keys there).' };
    }
    if (c.mode === 'websocket') {
      let u; try { u = new URL(str(c.url)); } catch { return { code: 'not_configured', detail: 'The Codex app server address is not set.', fix: 'Edit the connection and enter its address, like ws://100.64.0.5:4500.' }; }
      if (!['ws:', 'wss:'].includes(u.protocol)) return { code: 'not_configured', detail: 'The address must start with ws:// or wss://.', fix: 'Edit the connection.' };
    }
    return null;
  }
  setStatus(s) {
    const next = { state: s.state };
    for (const k of ['detail', 'fix', 'code', 'version']) if (s[k]) next[k] = str(s[k]).slice(0, 400);
    if (next.state === 'connected' && !next.version && this.info?.version) next.version = this.info.version;
    const same = JSON.stringify(next) === JSON.stringify(this.status);
    this.status = next;
    if (!same) { try { this.emit({ type: 'provider.status', kind: KIND, connectionId: this.connectionId, ...next }); } catch { /* the bus refused it */ } }
    if (next.state === 'error' || next.state === 'offline') this.failWaiters();
  }
  failWaiters() {
    const w = this.waiters; this.waiters = [];
    for (const x of w) { clearTimeout(x.t); x.reject(fail(this.status.code || 'not_connected', this.status.detail || 'Codex is not connected', { fix: this.status.fix })); }
  }
  whenConnected(ms = WAIT_MS) {
    if (this.ready) return Promise.resolve();
    if (!this.active) return Promise.reject(fail('not_connected', 'This Codex connection is closed'));
    if (this.status.state === 'error') return Promise.reject(fail(this.status.code || 'provider_error', this.status.detail || 'Codex is not connected', { fix: this.status.fix }));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiters = this.waiters.filter(w => w.t !== t); reject(fail('not_connected', this.status.detail || 'Codex is not answering', { fix: this.status.fix })); }, ms);
      t.unref?.();
      this.waiters.push({ t, resolve: () => { clearTimeout(t); resolve(); }, reject });
    });
  }
  /** Waits for the first outcome of a (re)connect: connected or a reason it is not. */
  async settle(ms = WAIT_MS) {
    try { await this.whenConnected(ms); } catch { /* the state says why */ }
    return this.snapshot();
  }
  snapshot() { return { ...this.status, ...(this.info ? { codexHome: this.info.codexHome, platform: this.info.platformOs } : {}) }; }

  // ---------------------------------------------------------------- opening
  async open() {
    const key = this.key, gen = ++this.gen;
    let ws;
    try {
      ws = this.config.mode === 'ssh' ? await this.openSsh(gen) : this.config.mode === 'websocket' ? this.openNetwork() : await this.openLocal(gen);
    } catch (e) {
      if (key !== this.key || gen !== this.gen) return;
      const retry = e.retry !== false;
      this.setStatus({ state: retry ? 'offline' : 'error', code: e.code || 'unreachable', detail: e.message, fix: e.fix });
      if (retry) this.later();
      return;
    }
    if (!ws || key !== this.key || gen !== this.gen) { try { ws?.terminate(); } catch { /* gone */ } return; }
    this.ws = ws;
    let opened = false;
    ws.on('open', () => { opened = true; this.onOpen(ws, gen).catch(e => { if (gen === this.gen) { this.setStatus({ state: e.retry === false ? 'error' : 'offline', code: e.code || 'handshake_failed', detail: e.message, fix: e.fix }); try { ws.terminate(); } catch { /* gone */ } } }); });
    ws.on('message', (d, binary) => { if (gen === this.gen && !binary) this.onData(String(d)); });
    ws.on('pong', () => { this.lastPong = Date.now(); });
    ws.on('unexpected-response', (req, res) => {
      if (gen !== this.gen) return;
      const auth = res.statusCode === 401 || res.statusCode === 403;
      this.setStatus({ state: 'error', code: auth ? 'auth_rejected' : 'handshake_failed', detail: auth ? 'Codex refused the token.' : `Codex answered ${res.statusCode} instead of opening the connection.`,
        fix: auth ? 'Check the capability token (the contents of the file given to --ws-token-file there) and enter it again (Edit).' : 'Check that the address is a Codex app server (codex app-server --listen ws://…).' });
      try { req.destroy(); } catch { /* gone */ }
    });
    ws.on('error', e => { if (gen === this.gen && !opened) this.openError = e; });
    ws.on('close', (code, reason) => this.onClose(gen, code, str(reason), opened));
  }
  async openLocal(gen) {
    const home = codexHome(this.config, this.env);
    let sock = controlSocket(home);
    if (sock.state === 'dangling') {
      throw fail('socket_not_reachable', `Codex's background service for ${home} listens at ${sock.target}, which this office can't reach.`,
        { retry: true, fix: inContainer() ? `The office runs in a container: mount that folder into it too (add "${path.dirname(sock.target)}:${path.dirname(sock.target)}" to its volumes, with ${home} at the same path), or connect over SSH to this computer instead.` : 'Start Codex\'s background service again: codex app-server daemon restart.' });
    }
    if (sock.state === 'bad') throw fail('socket_bad', `${sock.link} is not Codex's control socket.`, { retry: false, fix: 'Check the Codex home of this connection (Edit).' });
    if (sock.state === 'absent') {
      if (this.config.start === false) throw fail('not_running', `Codex's background service is not running for ${home}.`, { fix: 'Start it on this computer: codex app-server daemon start (or open Codex once). It connects by itself once it runs.' });
      const bin = codexBinary(this.config, home, this.env);
      if (!bin) throw fail('codex_missing', 'The codex program was not found here.', { retry: false, fix: 'Install Codex on the computer the office runs on (curl -fsSL https://chatgpt.com/codex/install.sh | sh), or enter the path to its codex program (Edit).' });
      this.setStatus({ state: 'connecting', detail: 'Starting Codex\'s background service…' });
      const out = await this.runLocal(bin, ['app-server', 'daemon', 'start'], { CODEX_HOME: home });
      if (gen !== this.gen) return null;
      const j = lastJson(out.stdout);
      if (out.code !== 0 && !(j && /started|running/.test(str(j.status)))) {
        const why = str(out.stderr).split('\n').map(s => s.trim()).filter(s => s && !/stale arg0/.test(s)).slice(-2).join(' ') || `exit ${out.code}`;
        throw fail('start_failed', `Codex's background service did not start: ${why.slice(0, 300)}`, { fix: 'Start it on this computer: codex app-server daemon start, and see what it says.' });
      }
      sock = controlSocket(home);
      if (sock.state !== 'ok') throw fail('not_running', 'Codex\'s background service started but its control socket is not there yet.', { fix: 'It is tried again by itself.' });
    }
    return new this.WS(`ws+unix://${sock.path}:/`, { perMessageDeflate: false, maxPayload: MAX_FRAME, handshakeTimeout: 10000 });
  }
  runLocal(bin, args, extraEnv = {}) {
    return new Promise(resolve => {
      const env = { PATH: this.env.PATH, HOME: this.env.HOME, LANG: this.env.LANG, ...extraEnv };
      execFile(bin, args, { env, timeout: START_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: str(stdout), stderr: str(stderr) }));
    });
  }
  openNetwork() {
    const headers = {};
    if (str(this.secrets.token).trim()) headers.Authorization = `Bearer ${str(this.secrets.token).trim()}`;
    return new this.WS(str(this.config.url), { headers, perMessageDeflate: false, maxPayload: MAX_FRAME, handshakeTimeout: 10000 });
  }

  // ---------------------------------------------------------------- over SSH
  async sshFiles() {
    if (!this.tmp) this.tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'vo-codex-ssh-'));
    await fsp.chmod(this.tmp, 0o700);
    const keyFile = path.join(this.tmp, 'key'), known = path.join(this.tmp, 'known_hosts');
    const key = str(this.secrets.key).replace(/\r\n/g, '\n').trim() + '\n';
    await fsp.writeFile(keyFile, key, { mode: 0o600 });
    await fsp.writeFile(known, str(this.secrets.hostKey) ? `${str(this.secrets.hostKey).trim()}\n` : '', { mode: 0o600 });
    return { keyFile, known, pinned: !!str(this.secrets.hostKey).trim() };
  }
  sshArgs(f) {
    const c = this.config, target = `${str(c.user).trim() ? `${str(c.user).trim()}@` : ''}${str(c.host).trim()}`;
    return [...SSH_OPTS, '-o', `UserKnownHostsFile=${f.known}`, '-o', `StrictHostKeyChecking=${f.pinned ? 'yes' : 'accept-new'}`, '-i', f.keyFile, '-p', String(Number(c.port) || 22), target];
  }
  remoteLine(program, args) {
    const home = str(this.config.remoteHome).trim();
    const line = [program, ...args].map(quoteArg).join(' ');
    return home ? `CODEX_HOME=${quoteArg(home)} ${line}` : line;
  }
  runSsh(f, line, ms = START_MS) {
    return new Promise(resolve => {
      execFile('ssh', [...this.sshArgs(f), line], { timeout: ms, maxBuffer: 1024 * 1024, env: { PATH: this.env.PATH, HOME: this.env.HOME, LANG: this.env.LANG } },
        (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : err.code === 'ENOENT' ? 'ENOENT' : 1) : 0, stdout: str(stdout), stderr: str(stderr) }));
    });
  }
  sshProblem(r) {
    const e = str(r.stderr);
    if (r.code === 'ENOENT') return fail('ssh_missing', 'The ssh program is not installed where the office runs.', { retry: false, fix: 'Install the OpenSSH client there (Debian/Ubuntu: apt install openssh-client), or use the office image that includes it.' });
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(e)) return fail('host_key_changed', 'That computer\'s SSH host key is not the one this connection saw before.', { retry: false, fix: 'If the computer was reinstalled or its SSH server changed, open the connection\'s Settings tab and forget the saved host key; otherwise do not connect.' });
    if (/Permission denied|publickey/i.test(e)) return fail('auth_rejected', 'The computer refused the SSH key.', { retry: false, fix: 'Add the key\'s public half to ~/.ssh/authorized_keys of that account there, and check the user name (Edit).' });
    if (/Could not resolve|Name or service not known/i.test(e)) return fail('unreachable', `Can't find ${str(this.config.host)}.`, { fix: 'Check the address (Edit).' });
    if (/Connection refused|timed out|No route|Network is unreachable/i.test(e)) return fail('unreachable', `${str(this.config.host)} is not answering on SSH.`, { fix: 'Check that the computer is on and its SSH server runs; it is tried again by itself.' });
    return null;
  }
  async openSsh(gen) {
    const f = await this.sshFiles();
    // (the background service there, started the way Codex's desktop app starts a remote one — the same command finds
    // which of the programs to try is installed)
    let program = null, startOut = null;
    for (const p of remotePrograms(this.config)) {
      const r = await this.runSsh(f, this.remoteLine(p, this.config.start === false ? ['app-server', 'daemon', 'version'] : ['app-server', 'daemon', 'start']));
      if (gen !== this.gen) return null;
      const problem = this.sshProblem(r);
      if (problem) throw problem;
      if (r.code === 127 || /not found|not recognized|No such file/i.test(r.stderr) && !lastJson(r.stdout)) continue;
      program = p; startOut = r;
      break;
    }
    if (!program) throw fail('codex_missing', `Codex is not installed for that account on ${str(this.config.host)} (or not on its PATH).`, { retry: false,
      fix: 'Install Codex there (curl -fsSL https://chatgpt.com/codex/install.sh | sh), or enter the path to its codex program (Edit).' });
    const j = lastJson(startOut.stdout);
    if (startOut.code !== 0 && !(j && /started|running/.test(str(j.status)))) {
      const why = str(startOut.stderr).split('\n').map(s => s.trim()).filter(Boolean).slice(-2).join(' ') || `exit ${startOut.code}`;
      throw fail(this.config.start === false ? 'not_running' : 'start_failed', this.config.start === false ? `Codex's background service is not running on ${str(this.config.host)}.` : `Codex's background service did not start there: ${why.slice(0, 300)}`,
        { fix: `On that computer: ${program} app-server daemon start, and see what it says.` });
    }
    if (j && j.appServerVersion) this.remoteVersion = str(j.appServerVersion);
    // (first connection: the host key it showed is the one kept and required from now on)
    if (!f.pinned) {
      const learnt = (await fsp.readFile(f.known, 'utf8').catch(() => '')).trim();
      if (learnt) { this.secrets.hostKey = learnt; try { this.persist('hostKey', learnt); } catch { /* kept for this run only */ } }
    }
    const f2 = await this.sshFiles();
    const child = spawn('ssh', [...this.sshArgs(f2), this.remoteLine(program, ['app-server', 'proxy'])], { stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: this.env.PATH, HOME: this.env.HOME, LANG: this.env.LANG } });
    this.child = child;
    let err = '';
    child.stderr.on('data', d => { err = (err + d).slice(-2000); });
    child.on('exit', () => { if (this.child === child) this.child = null; if (gen === this.gen && this.ws) { this.sshErr = err; try { this.ws.terminate(); } catch { /* gone */ } } });
    const sock = pipeSocket(child);
    return new this.WS('ws://codex-app-server/', { createConnection: () => sock, perMessageDeflate: false, maxPayload: MAX_FRAME, handshakeTimeout: 15000 });
  }

  // ---------------------------------------------------------------- the conversation
  async onOpen(ws, gen) {
    this.lastPong = Date.now();
    const init = await this.rpc('initialize', { clientInfo: { name: CLIENT_NAME, title: 'My Virtual Office', version: CLIENT_VERSION },
      capabilities: { experimentalApi: true } }, { timeoutMs: INIT_MS, ws });
    if (gen !== this.gen) return;
    this.send({ method: 'initialized' }, ws);
    const version = versionOf(init && init.userAgent) || this.remoteVersion || null;
    this.info = { version, codexHome: str(init && init.codexHome) || null, platformOs: str(init && init.platformOs) || null, userAgent: str(init && init.userAgent) };
    if (version && olderThan(version, MIN_VERSION)) {
      const e = fail('version_too_old', `This Codex is ${version}; My Virtual Office needs ${MIN_VERSION} or newer (its shared background service).`, { retry: false, fix: 'Update Codex on that computer: codex update.' });
      throw e;
    }
    this.ready = true;
    this.attempt = 0;
    clearTimeout(this.stableTimer);
    this.startHeartbeat(ws, gen);
    this.setStatus({ state: 'connected', version: version || undefined, detail: `Connected${version ? ` to Codex ${version}` : ''}${this.config.mode === 'ssh' ? ` on ${str(this.config.host)}` : ''}.` });
    const w = this.waiters; this.waiters = []; for (const x of w) x.resolve();
    try { this.onReady?.(); } catch { /* the adapter's own problem */ }
  }
  onData(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.method && m.id !== undefined && m.id !== null) { try { this.onRequest?.({ id: m.id, method: str(m.method), params: m.params || {} }); } catch { /* answered as unsupported below if nobody took it */ } return; }
    if (m.method) { try { this.onNotify?.(str(m.method), m.params || {}); } catch { /* one bad event never stops the rest */ } return; }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id); clearTimeout(p.t);
    if (m.error) {
      const msg = str(m.error.message) || 'Codex refused it';
      p.reject(Object.assign(fail(m.error.code === -32001 ? 'busy' : /not found|no such|unknown thread/i.test(msg) ? 'not_found' : 'provider_error', msg), { rpcCode: m.error.code, data: m.error.data }));
    } else p.resolve(m.result);
  }
  send(obj, ws = this.ws) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
  }
  rpc(method, params = {}, { timeoutMs = CALL_MS, ws = this.ws } = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const t = setTimeout(() => { this.pending.delete(id); reject(fail('timeout', `Codex did not answer ${method} in time`)); }, timeoutMs);
      t.unref?.();
      this.pending.set(id, { resolve, reject, t, method });
      if (!this.send({ id, method, params }, ws)) { this.pending.delete(id); clearTimeout(t); reject(fail('not_connected', 'Codex is not connected')); }
    });
  }
  /** A request once connected (waits for a reconnect in progress). */
  async request(method, params = {}, opts = {}) {
    await this.whenConnected(opts.waitMs);
    return this.rpc(method, params, opts);
  }
  /** Answers one of Codex's requests to this client. Returns whether it went (the socket that brought it is still open). */
  respond(id, result, viaGen = null) {
    if (viaGen !== null && viaGen !== this.gen) return false;
    return this.send({ id, result });
  }
  respondError(id, message, code = -32601, viaGen = null) {
    if (viaGen !== null && viaGen !== this.gen) return false;
    return this.send({ id, error: { code, message: str(message).slice(0, 300) } });
  }
  startHeartbeat(ws, gen) {
    clearInterval(this.pinger);
    this.pinger = setInterval(() => {
      if (gen !== this.gen || ws.readyState !== 1) { clearInterval(this.pinger); return; }
      if (Date.now() - this.lastPong > PONG_DEADLINE_MS) { try { ws.terminate(); } catch { /* gone */ } return; }
      try { ws.ping(); } catch { /* closing */ }
    }, PING_MS);
    this.pinger.unref?.();
  }
  onClose(gen, code, reason, opened) {
    if (gen !== this.gen) return;
    const was = this.ready;
    this.ready = false; this.ws = null; clearInterval(this.pinger);
    for (const [id, p] of this.pending) { clearTimeout(p.t); p.reject(fail('not_connected', 'The connection to Codex was lost')); this.pending.delete(id); }
    if (was) { try { this.onDown?.(); } catch { /* the adapter's own problem */ } }
    if (!this.active) return;
    if (this.status.state === 'error') return;   // (a reason a person must fix: not retried by itself)
    if (this.config.mode === 'ssh' && this.sshErr) {
      const problem = this.sshProblem({ code: 1, stderr: this.sshErr });
      this.sshErr = null;
      if (problem && problem.retry === false) { this.setStatus({ state: 'error', code: problem.code, detail: problem.message, fix: problem.fix }); return; }
    }
    const e = this.openError; this.openError = null;
    const detail = was ? 'The connection to Codex was lost; reconnecting…' : e && /ENOENT|ECONNREFUSED/.test(str(e.code) + str(e.message)) ? 'Codex\'s background service is not answering; trying again…' : `Codex is not answering${e ? ` (${str(e.message).slice(0, 120)})` : ''}; trying again…`;
    this.setStatus({ state: 'offline', code: was ? 'closed' : 'unreachable', detail });
    this.later();
  }
  later() {
    if (!this.active || this.timer) return;
    const delay = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.attempt++, 10)) + Math.floor(Math.random() * 250);
    this.timer = setTimeout(() => { this.timer = null; if (this.active) this.open(); }, delay);
    this.timer.unref?.();
  }
  stopSocket() {
    this.gen++;
    this.ready = false; clearInterval(this.pinger);
    const ws = this.ws; this.ws = null;
    if (ws) { try { ws.close(1000); } catch { /* gone */ } setTimeout(() => { try { ws.terminate(); } catch { /* gone */ } }, 1000).unref?.(); }
    const child = this.child; this.child = null;
    if (child) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    for (const [id, p] of this.pending) { clearTimeout(p.t); p.reject(fail('not_connected', 'The connection to Codex was closed')); this.pending.delete(id); }
  }
  async stop() {
    this.active = false; this.key = null;
    clearTimeout(this.timer); this.timer = null;
    this.stopSocket();
    this.status = { state: 'offline' };
    this.failWaiters();
    if (this.tmp) { const t = this.tmp; this.tmp = null; await fsp.rm(t, { recursive: true, force: true }).catch(() => {}); }
  }
}
