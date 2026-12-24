// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A provider's program on another computer, reached as its person reaches it: with OpenSSH, a key of its own and nothing of this
// machine's SSH settings. The host's key is learnt on the first connection and checked on every later one.
import { spawn, execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'IdentitiesOnly=yes', '-o', 'LogLevel=ERROR'];
export const quoteArg = s => (/^[A-Za-z0-9_./~:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export class SshHost {
  /** config: host, user, port; secrets: key, hostKey; persist: keeps the learnt host key. */
  constructor({ config, secrets, persist = () => {}, env = process.env }) { Object.assign(this, { config, secrets, persist, env, tmp: null }); }
  get name() { return str(this.config.host).trim(); }
  get childEnv() { return { PATH: this.env.PATH, HOME: this.env.HOME, LANG: this.env.LANG }; }
  async files() {
    if (!this.tmp) this.tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'vo-ssh-'));
    await fsp.chmod(this.tmp, 0o700);
    const keyFile = path.join(this.tmp, 'key'), known = path.join(this.tmp, 'known_hosts');
    await fsp.writeFile(keyFile, str(this.secrets.key).replace(/\r\n/g, '\n').trim() + '\n', { mode: 0o600 });
    await fsp.writeFile(known, str(this.secrets.hostKey) ? `${str(this.secrets.hostKey).trim()}\n` : '', { mode: 0o600 });
    return { keyFile, known, pinned: !!str(this.secrets.hostKey).trim() };
  }
  options(f) { return [...OPTS, '-o', `UserKnownHostsFile=${f.known}`, '-o', `StrictHostKeyChecking=${f.pinned ? 'yes' : 'accept-new'}`, '-i', f.keyFile]; }
  get target() { const user = str(this.config.user).trim(); return (user ? user + '@' : '') + this.name; }
  get port() { return String(Number(this.config.port) || 22); }
  args(f) { return ['-T', ...this.options(f), '-p', this.port, this.target]; }
  exec(program, args, ms, input = null) {
    return new Promise(resolve => {
      const child = execFile(program, args, { timeout: ms, maxBuffer: 1024 * 1024, env: this.childEnv },
        (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : err.code === 'ENOENT' ? 'ENOENT' : 1) : 0, stdout: str(stdout), stderr: str(stderr) }));
      if (input !== null) { child.stdin?.on('error', () => {}); child.stdin?.end(input); }
    });
  }
  /** One command line there. */
  async run(line, ms) { return this.exec('ssh', [...this.args(await this.files()), line], ms); }
  /** File work there, as sftp's own commands: it stops at the first that fails, except one that begins with "-". */
  async sftp(commands, ms) { const f = await this.files(); return this.exec('sftp', ['-q', '-b', '-', ...this.options(f), '-P', this.port, this.target], ms, commands.join('\n') + '\n'); }
  /** A program there that stays: its stdin, stdout and stderr. */
  async open(line) { return spawn('ssh', [...this.args(await this.files()), line], { stdio: ['pipe', 'pipe', 'pipe'], env: this.childEnv }); }
  /** What went wrong with the way there, or null (then the command itself said something). */
  problem(r) {
    const e = str(r.stderr);
    if (r.code === 'ENOENT') return fail('ssh_missing', 'The ssh program is not installed where the office runs.', { retry: false, fix: 'Install the OpenSSH client there (Debian/Ubuntu: apt install openssh-client), or use the office image that includes it.' });
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(e)) return fail('host_key_changed', 'That computer\'s SSH host key is not the one this connection saw before.', { retry: false, fix: 'If the computer was reinstalled or its SSH server changed, open the connection\'s Settings tab and forget the saved host key; otherwise do not connect.' });
    if (/Permission denied|publickey/i.test(e)) return fail('auth_rejected', 'The computer refused the SSH key.', { retry: false, fix: 'Add the key\'s public half to ~/.ssh/authorized_keys of that account there, and check the user name (Edit).' });
    if (/Could not resolve|Name or service not known/i.test(e)) return fail('unreachable', `Can't find ${this.name}.`, { fix: 'Check the address (Edit).' });
    if (/Connection refused|timed out|No route|Network is unreachable/i.test(e)) return fail('unreachable', `${this.name} is not answering on SSH.`, { fix: 'Check that the computer is on and its SSH server runs; it is tried again by itself.' });
    return null;
  }
  /** After a first connection: the host key it showed is the one kept, and required from now on. */
  async learn() {
    if (str(this.secrets.hostKey).trim() || !this.tmp) return;
    const learnt = (await fsp.readFile(path.join(this.tmp, 'known_hosts'), 'utf8').catch(() => '')).trim();
    if (!learnt) return;
    this.secrets.hostKey = learnt;
    try { this.persist('hostKey', learnt); } catch { /* kept for this run only */ }
  }
  async close() { const t = this.tmp; this.tmp = null; if (t) await fsp.rm(t, { recursive: true, force: true }).catch(() => {}); }
}
