// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One Antigravity, reached the way editors reach it: its own Agent Client Protocol server (agy acp, documented by Google),
// JSON-RPC over the program's stdin and stdout, on this computer or on another one over SSH. Each chat has a process of its own
// there (--process-per-session, as its published editor packages run it), open only while the office uses it: so what the person
// does in the same chat with another program is seen, and never written over. The program itself rests when nobody needs it.
import { execFile, spawn } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { SshHost, quoteArg } from '../ssh.js';
import { list, offersOf, str } from './translate.js';

export const KIND = 'antigravity';
/** The oldest Antigravity this adapter was tested with; it updates itself. */
export const MIN_VERSION = '1.6.3';
export const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const FIRST_MS = 30000, CALL_MS = 60000, RUN_MS = 60000, REST_MS = 10 * 60000, LINE_MAX = 128 * 1024 * 1024;
const OWN = '.my-virtual-office';         // the office's own folder in the account's home there: sent files, and a workspace where none is named
const AUTH = -32000, GONE = -32002;
const signIn = home => 'Sign in once on that computer: ' + (home ? 'env ' + APART.join(' ') + ' HOME=' + quoteArg(home) + ' ' : '') + 'agy login. Or enter a Gemini API key (Edit).';
// (another home folder is another account: the desktop's key store, one for all homes of a person, is left out)
const APART = ['-u DBUS_SESSION_BUS_ADDRESS', '-u XDG_RUNTIME_DIR'];
export const older = (a, b) => { const x = String(a).split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== y[i]) return (x[i] || 0) < y[i]; return false; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// (sftp writes a Windows path as /C:/Users/x; Antigravity there wants C:\Users\x)
export const native = p => /^\/[A-Za-z]:/.test(p) ? p.slice(1).replaceAll('/', '\\') : p;
export const sftpPath = p => { const s = p.replaceAll('\\', '/'); return /^[A-Za-z]:/.test(p) ? '/' + s : /^[A-Za-z]:|\\/.test(p) ? s : p; };
export const fileUri = p => { const s = p.replaceAll('\\', '/'); return 'file://' + (s.startsWith('/') ? '' : '/') + s.split('/').map(x => encodeURIComponent(x).replaceAll('%3A', ':')).join('/'); };
const placesIn = out => [...out.matchAll(/^Remote working directory: (.+?)\r?$/gm)].map(m => m[1]);
const noSftp = () => fail('no_sftp', 'That computer does not let this key work with files (sftp).', { retry: false, fix: 'Switch on the sftp subsystem of its SSH server.' });
export const sftpArg = p => '"' + p.replace(/(["\\])/g, '\\$1') + '"';

export class AntigravityLink {
  constructor({ connectionId, config, secrets, emit, persist, env = process.env }) {
    Object.assign(this, { connectionId, config, secrets: { ...secrets }, emit, persist, env, status: { state: 'offline' }, attempts: 0, nextId: 1, pending: new Map(), stopped: false, inUse: 0 });
    this.key = AntigravityLink.keyOf({ config, secrets });
    this.remote = config.mode === 'ssh';
    this.full = config.access !== 'chat';
    if (this.remote) this.ssh = new SshHost({ config, secrets: this.secrets, persist, env });
  }
  static keyOf({ config = {}, secrets = {} }) { return JSON.stringify([config.mode || 'local', config.home || '', config.binary || '', config.host || '', config.user || '', config.port || 22, config.remoteBinary || '', config.folder || '', config.access || '', secrets.key || '', secrets.apiKey || '']); }
  get connected() { return this.status.state === 'connected' && !this.stopped; }
  get place() { return this.remote ? this.ssh.name : 'this computer'; }

  notify(status) {
    if (this.stopped) return;
    this.status = status;
    this.emit({ type: 'provider.status', kind: KIND, connectionId: this.connectionId, ...status });
  }
  start() {
    this.notify({ state: 'connecting', detail: 'Starting Antigravity…' });
    this.opening = this.open();
  }
  async ready() {
    if (!this.connected) await this.opening;
    if (!this.connected) throw fail(this.status.code || 'not_connected', this.status.detail || 'Antigravity is not connected.', { fix: this.status.fix });
    return this;
  }
  /** Finds the program and the folder, and asks it once what it offers: a chat that is never written to leaves no trace there. */
  async open() {
    try {
      const why = this.missing();
      if (why) throw why;
      await (this.remote ? this.findThere() : this.findHere());
      await this.launch();
      const made = await this.rpc('session/new', { cwd: this.folder, mcpServers: [] });
      if (!str(made?.sessionId)) throw fail('incompatible', 'Antigravity did not open a chat.', { retry: false });
      for (let i = 0; i < 10 && !this.commands; i++) await sleep(50);
      this.offers = offersOf(made);
      await this.rpc('session/close', { sessionId: made.sessionId }).catch(() => {});
      if (this.stopped) return;
      this.attempts = 0;
      this.notify({ state: 'connected', version: this.version, detail: 'Works in ' + this.folder + (this.remote ? ' on ' + this.ssh.name : '') });
      this.rest();
    } catch (e) { this.down(e); }
  }
  missing() {
    if (/[\r\n\0]/.test(str(this.secrets.apiKey).trim())) return fail('not_configured', 'That is not a Gemini API key.', { retry: false, fix: 'Enter the key without line breaks (Edit).' });
    if (!this.remote) return null;
    if (!this.ssh.name) return fail('not_configured', 'The computer\'s address is not set.', { retry: false, fix: 'Edit the connection and enter the computer\'s SSH address.' });
    if (!str(this.secrets.key).includes('PRIVATE KEY')) return fail('not_configured', 'The SSH key is not set.', { retry: false, fix: 'Edit the connection and paste a private key that computer accepts (its public half in ~/.ssh/authorized_keys there).' });
    return null;
  }

  // ── where it is ──
  async findHere() {
    const home = this.home = path.resolve(str(this.config.home).trim().replace(/^~(?=\/|$)/, os.homedir()) || this.env.HOME || os.homedir());
    const own = str(this.config.binary).trim().replace(/^~(?=\/|$)/, home);
    const places = own ? [own] : [...str(this.env.PATH).split(path.delimiter).filter(Boolean).map(d => path.join(d, 'agy')), path.join(home, '.local', 'bin', 'agy')];
    this.program = null;
    for (const p of places) if (await fs.access(p, constants.X_OK).then(() => true, () => false)) { this.program = p; break; }
    if (!this.program) throw fail('agy_missing', own ? 'There is no program at ' + own + '.' : 'The agy program was not found where the office runs.', { retry: false, fix: 'Install the Antigravity CLI there, or enter the path to its agy program (Edit). An office in Docker reaches this computer\'s own over SSH.' });
    const version = await new Promise(r => execFile(this.program, ['--version'], { env: this.childEnv(), timeout: FIRST_MS }, (e, out) => r(e ? '' : str(out))));
    this.checkVersion(version);
    const folder = str(this.config.folder).trim().replace(/^~(?=\/|$)/, home);
    if (!folder) await fs.mkdir(path.join(home, OWN, 'antigravity'), { recursive: true, mode: 0o700 }).catch(e => { throw fail('bad_folder', 'The office cannot write to ' + home + ' (' + e.code + ').', { retry: false, fix: 'Enter a project folder, or the home folder of the account Antigravity is signed in with (Edit).' }); });
    this.folder = folder ? path.resolve(home, folder) : path.join(home, OWN, 'antigravity');
    if (!(await fs.stat(this.folder).catch(() => null))?.isDirectory()) throw this.noFolder(this.folder);
  }
  /** The home folder named in the connection, as that computer writes it; '' for the account's own. */
  async homeThere() {
    const named = str(this.config.home).trim();
    if (!named) return '';
    const r = await this.ssh.sftp(['pwd', 'cd ' + sftpArg(sftpPath(named.replace(/^~[/\\]?/, '') || '.')), 'pwd'], RUN_MS), said = placesIn(r.stdout), wrong = this.ssh.problem(r);
    if (wrong && !said.length) throw wrong;
    if (!said.length) throw noSftp();
    if (r.code !== 0 || said.length < 2) throw this.noFolder(named);
    if (/^\/[A-Za-z]:/.test(said[1])) throw fail('bad_folder', 'A home folder of its own works on Linux and macOS computers, not on Windows.', { retry: false, fix: 'Leave the home folder empty (Edit).' });
    return said[1];
  }
  async findThere() {
    const own = str(this.config.remoteBinary).trim();
    this.program = null; this.apart = '';
    const home = await this.homeThere();
    if (home) this.apart = 'env ' + APART.join(' ') + ' HOME=' + quoteArg(home) + ' ';
    for (const p of own ? [own] : ['agy', '~/.local/bin/agy']) {
      const r = await this.ssh.run(this.apart + quoteArg(p) + ' --version', RUN_MS), wrong = this.ssh.problem(r);
      if (wrong) throw wrong;
      if (r.code !== 0) continue;
      this.checkVersion(r.stdout);
      this.program = p; break;
    }
    if (!this.program) throw fail('agy_missing', 'Antigravity is not installed for that account on ' + this.ssh.name + ' (or not on its PATH).', { retry: false, fix: 'Install the Antigravity CLI there, or enter the path to its agy program (Edit).' });
    await this.ssh.learn();
    const folder = str(this.config.folder).trim(), dir = folder.replace(/^~[/\\]?/, '') || '.';
    const r = await this.ssh.sftp([...this.fromHome(home), 'pwd', '-mkdir ' + OWN, '-mkdir ' + OWN + '/files', ...(folder ? [] : ['-mkdir ' + OWN + '/antigravity']), 'cd ' + sftpArg(folder ? sftpPath(dir) : OWN + '/antigravity'), 'pwd'], RUN_MS), wrong = this.ssh.problem(r);
    const said = placesIn(r.stdout);
    if (wrong && !said.length) throw wrong;
    if (!said.length) throw noSftp();
    this.home = said[0];
    if (r.code !== 0 || said.length < 2) throw this.noFolder(folder);
    this.folder = native(said[1]);
  }
  fromHome(home) { return home ? ['cd ' + sftpArg(home)] : []; }
  noFolder(folder) { return fail('bad_folder', 'There is no folder ' + folder + ' on ' + this.place + '.', { retry: false, fix: 'Enter a folder that exists on the computer Antigravity runs on (Edit).' }); }
  checkVersion(text) {
    this.version = /\d+\.\d+\.\d+/.exec(text)?.[0] || '';
    if (this.version && older(this.version, MIN_VERSION)) throw fail('update_needed', 'Antigravity ' + this.version + ' is too old for this office: it needs ' + MIN_VERSION + ' or newer.', { retry: false, fix: 'Update it there: agy update.' });
  }
  childEnv() {
    const run = typeof process.getuid === 'function' ? '/run/user/' + process.getuid() : '';
    // (where its person's sign-in may be kept: the desktop's key store)
    return { ...Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'].filter(k => this.env[k]).map(k => [k, this.env[k]])), HOME: this.home,
      ...(run && !this.config.home ? { XDG_RUNTIME_DIR: this.env.XDG_RUNTIME_DIR || run, DBUS_SESSION_BUS_ADDRESS: this.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=' + run + '/bus' } : {}) };
  }

  // ── the program ──
  async launch() {
    clearTimeout(this.resting);
    const args = ['acp', '--process-per-session'], key = str(this.secrets.apiKey).trim(), windows = this.remote && /^\/[A-Za-z]:/.test(this.home);
    // (a key is given in the program's environment, as Google documents it: one given with the sign-in makes it keep the instructions
    // of earlier turns. There, it goes first through the program's input, never in a command line; Windows has no way for that)
    const line = (this.apart || '') + [this.program, ...args].map(quoteArg).join(' '), first = key && this.remote && !windows;
    const child = this.remote ? await this.ssh.open(first ? 'sh -c ' + quoteArg('IFS= read -r GEMINI_API_KEY; export GEMINI_API_KEY; exec "$0" "$@"') + ' ' + line : line)
      : spawn(this.program, args, { cwd: this.folder, env: { ...this.childEnv(), ...(key ? { GEMINI_API_KEY: key } : {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
    if (first) child.stdin.write(key + '\n');
    if (this.stopped) { child.kill(); throw fail('not_connected', 'The connection was closed.'); }
    this.child = child;
    let rest = '', said = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = chunk.split('\n');
      rest += lines[0];
      if (rest.length > LINE_MAX) { child.kill('SIGKILL'); return; }
      for (const next of lines.slice(1)) { const line = rest; rest = next; if (line.trim()) this.heard(child, line); }
    });
    child.stderr.on('data', d => { said = (said + d).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', e => this.ended(child, e.code === 'ENOENT' && this.remote ? { code: 'ENOENT', stderr: '' } : { code: 1, stderr: e.message }));
    child.on('close', code => this.ended(child, { code, stderr: said }));
    const hello = await this.rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'my-virtual-office', title: 'My Virtual Office', version: '1' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } } }, FIRST_MS);
    if (hello?.protocolVersion !== 1 || !hello.agentCapabilities?.loadSession) throw fail('incompatible', 'This program does not speak the Agent Client Protocol this office knows.', { retry: false, fix: 'Update Antigravity there: agy update.' });
    if (str(hello.agentInfo?.version)) this.checkVersion(hello.agentInfo.version);
    if (key) await this.rpc('authenticate', { methodId: 'gemini-api-key', ...(windows ? { _meta: { apiKey: key } } : {}) });
  }
  /** Runs work with the program up; between two uses it may have gone to rest. */
  async use(work) {
    await this.ready();
    this.inUse++;
    try {
      clearTimeout(this.resting);
      if (!this.child) await (this.waking ??= this.launch().catch(e => { this.down(e); throw e; }).finally(() => { this.waking = null; }));
      return await work();
    } finally { this.inUse--; this.rest(); }
  }
  rest() {
    clearTimeout(this.resting);
    if (this.inUse || !this.child) return;
    this.resting = setTimeout(() => { if (!this.inUse) this.end(); }, REST_MS);
    this.resting.unref?.();
  }
  end() { const child = this.child; this.child = null; if (!child) return; child.stdin.end(); setTimeout(() => child.kill('SIGTERM'), 2000).unref?.(); setTimeout(() => child.kill('SIGKILL'), 6000).unref?.(); }
  ended(child, how) {
    if (this.child !== child) return;
    this.child = null;
    const wrong = this.remote ? this.ssh.problem(how) : null, last = str(how.stderr).trim().split('\n').at(-1).slice(0, 300);
    const e = wrong || fail('ended', 'Antigravity ended by itself' + (last ? ': ' + last : '.'));
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); }
    this.pending.clear();
    this.chat.onDown();
    if (this.connected) this.down(e);
  }
  heard(child, line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (this.child !== child || !m || typeof m !== 'object') return;
    if (m.method === undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id); clearTimeout(p.timer);
      if (!m.error) return p.resolve(m.result);
      const said = str(m.error.message) || 'Antigravity refused this.';
      return p.reject(m.error.code === AUTH ? fail('auth_required', 'Antigravity is not signed in on ' + this.place + '.', { retry: false, fix: signIn(str(this.config.home).trim() && this.home) }) : fail(m.error.code === GONE ? 'not_found' : m.error.code === -32602 ? 'refused' : 'provider_error', said.slice(0, 1000), { rpc: m.error.code }));
    }
    const params = m.params && typeof m.params === 'object' ? m.params : {};
    if (m.method === 'session/update' && params.update?.sessionUpdate === 'available_commands_update') this.commands = list(params.update.availableCommands);
    try {
      if (m.id === undefined) this.chat.onNote(m.method, params);
      else if (!this.chat.onRequest(m.id, m.method, params)) this.send({ id: m.id, error: { code: -32601, message: 'Not supported here' } });
    } catch { /* one message never ends the connection */ }
  }
  send(message) { if (!this.child?.stdin.writable) return false; this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); return true; }
  /** ms 0: as long as it takes (an answer). */
  rpc(method, params, ms = CALL_MS) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++, timer = ms ? setTimeout(() => { this.pending.delete(id); reject(fail('timeout', 'Antigravity did not answer in time.')); }, ms) : null;
      this.pending.set(id, { resolve, reject, timer });
      if (!this.send({ id, method, params })) { this.pending.delete(id); clearTimeout(timer); reject(fail('not_connected', 'Antigravity is not running.')); }
    });
  }
  down(error) {
    if (this.stopped || this.retry) return;
    this.end();
    const again = error.retry !== false && error.code !== 'auth_required';
    this.notify({ state: again ? 'offline' : 'error', code: error.code || 'unreachable', detail: error.message, fix: error.fix || (again ? 'It is tried again by itself.' : undefined) });
    if (!again) return;
    this.retry = setTimeout(() => { this.retry = null; this.start(); }, Math.min(60000, 1000 * 2 ** Math.min(this.attempts++, 6)) * (1 + Math.random() / 4));
    this.retry.unref?.();
  }

  // ── files for its agent ──
  /** Writes one file into the office's own folder there and returns its path. */
  async write({ path: name, size, stream }) {
    const rel = OWN + '/files/' + name;
    if (!this.remote) {
      const dest = path.join(this.home, rel);
      await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      await pipeline(stream(), createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
      return dest;
    }
    const { keyFile } = await this.ssh.files(), copy = path.join(path.dirname(keyFile), 'upload-' + this.nextId++);
    try {
      await pipeline(stream(), createWriteStream(copy, { flags: 'wx', mode: 0o600 }));
      const r = await this.ssh.sftp([...this.fromHome(this.apart && this.home), '-mkdir ' + path.posix.dirname(rel), 'put ' + sftpArg(copy) + ' ' + rel], RUN_MS + Math.ceil(size / 100));
      if (r.code !== 0) throw this.ssh.problem(r) || fail('unavailable', 'the file did not arrive on ' + this.ssh.name);
    } finally { await fs.rm(copy, { force: true }); }
    return native(this.home.replace(/\/$/, '') + '/' + rel);
  }
  get inbox() { return this.remote ? native(this.home.replace(/\/$/, '') + '/' + OWN + '/files') : path.join(this.home, OWN, 'files'); }

  async stop(reason) {
    this.chat?.end(reason);
    this.stopped = true;
    clearTimeout(this.retry); clearTimeout(this.resting);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(fail('not_connected', reason)); }
    this.pending.clear();
    this.end();
    await this.ssh?.close();
  }
}
