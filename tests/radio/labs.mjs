// Private labs for tests/radio/real-account.mjs, all on loopback, all in a temp folder, never a real office or the
// real Host-Caster service:
//   startOffice()   an office server from THIS tree (app/server.py) with a scratch data folder and HOME, every socket
//                   on 127.0.0.1 (the same wrapper as tests/tools/life-e2e.sh), on its own free port;
//   startHostCaster()  the Host-Caster lab: the server of a Host-Caster checkout (HC_REPO, default the office-radio
//                   worktree Projects/Airwave-office) with its own test fakes (server/test/fake-providers.js),
//                   self-hosted, PUBLIC_URL=https://app.host-caster.com (the browser sends that host here), local
//                   accounts and sign-ups on, data in a temp folder;
//   makeMusic()     a folder of short generated songs (120 BPM drums plus a held chord, tagged mp3: no recorded audio);
//   routeHostCaster()  a browser context's https://app.host-caster.com requests to the lab (redirects followed here,
//                   so a sign-in chain keeps going to the lab, with its cookies).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clickTrack } from '../../tools/radio-reel/click.mjs';
import { FFMPEG } from '../../tools/radio-reel/encode.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const TREE = path.resolve(here, '..', '..');
// (a Host-Caster checkout with its office shell; default: a `host-caster` folder next to this repository)
export const HC_REPO = process.env.HC_REPO || path.resolve(TREE, '..', 'host-caster');
export const HC_PUBLIC = 'https://app.host-caster.com';
// ports the labs must never take (your running offices, gateways ...): VO_TEST_AVOID_PORTS=8090,18789 (only probed
// for "is it taken"); every lab port is checked free before use anyway
const FORBIDDEN = new Set(String(process.env.VO_TEST_AVOID_PORTS || '').split(',').map((p) => Number(p.trim())).filter((p) => p > 0));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
/** A free loopback port from `from` up (and port + 1 free too when `pair`). */
export async function freePort(from, pair = false) {
  for (let p = from; p < from + 400; p += pair ? 2 : 1) {
    if (FORBIDDEN.has(p) || (pair && FORBIDDEN.has(p + 1))) continue;
    if (await portFree(p) && (!pair || await portFree(p + 1))) return p;
  }
  throw new Error('no free port near ' + from);
}
async function waitHttp(url, ms, ok = (r) => r.ok) {
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); if (ok(r)) return true; last = 'status ' + r.status; } catch (e) { last = String(e.message || e); }
    await sleep(300);
  }
  throw new Error(`${url} did not answer (${last})`);
}
function stopper(child, extra) {
  let done = false;
  return async () => {
    if (done) return;
    done = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(4000)]);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    if (extra) await extra();
  };
}

/** The office server from this tree. Returns { url, port, root, log, stop }. */
export async function startOffice({ root, port } = {}) {
  root = root || fs.mkdtempSync(path.join(os.tmpdir(), 'vo-radio-office-'));
  port = port || await freePort(18471, true);
  for (const d of ['home/.openclaw', 'data', 'run', 'logs']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'vo-config.json'), JSON.stringify({ codex: { enabled: false }, claudeCode: { enabled: false },
    openCode: { enabled: false }, antigravity: { enabled: false }, hermes: { enabled: false }, officeLife: { enabled: true } }));
  const serve = path.join(root, 'run', 'serve.py');
  fs.writeFileSync(serve, [
    'import os, runpy, socketserver, sys',
    'import websockets',
    '_orig_bind = socketserver.TCPServer.server_bind',
    'def _bind(self):',
    '    host, port = self.server_address[:2]',
    '    if host in ("0.0.0.0", "", "::"):',
    '        self.server_address = ("127.0.0.1", port)',
    '    return _orig_bind(self)',
    'socketserver.TCPServer.server_bind = _bind',
    '_orig_serve = websockets.serve',
    'def _serve(handler, host=None, port=None, *a, **kw):',
    '    return _orig_serve(handler, "127.0.0.1" if host in ("0.0.0.0", "", None) else host, port, *a, **kw)',
    'websockets.serve = _serve',
    'app = sys.argv[1]',
    'sys.path.insert(0, app)',
    'os.chdir(app)',
    'sys.argv = [os.path.join(app, "server.py")]',
    'runpy.run_path(os.path.join(app, "server.py"), run_name="__main__")', ''].join('\n'));
  const py = spawnSync('python3', ['-c', 'import os, websockets; print(os.path.dirname(os.path.dirname(websockets.__file__)))'], { encoding: 'utf8' });
  const log = path.join(root, 'logs', 'office.log');
  const out = fs.openSync(log, 'a');
  const child = spawn('python3', ['-u', serve, path.join(TREE, 'app')], {
    detached: true, stdio: ['ignore', out, out],
    env: { HOME: path.join(root, 'home'), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: (py.stdout || '').trim(), VO_PORT: String(port), VO_WS_PORT: String(port + 1), VO_STATUS_DIR: path.join(root, 'data'),
      VO_CONFIG: path.join(root, 'data', 'vo-config.json'), OPENCLAW_HOME: path.join(root, 'home', '.openclaw'), VO_PROVIDER_LAYER: '0',
      VO_UPDATE_CHECK: '0', VO_HOSTCASTER_UPDATE_URL: 'http://127.0.0.1:9/none', VO_CLAUDE_CODE_INCLUDE_NATIVE_AGENTS: '0' }
  });
  const stop = stopper(child);
  try { await waitHttp(`http://127.0.0.1:${port}/vo-config`, 60000); } catch (e) { await stop(); throw new Error(e.message + '; see ' + log); }
  return { url: `http://127.0.0.1:${port}`, port, root, log, stop };
}

/** The Host-Caster lab. Returns { url, port, fake, data, log, stop } or null when HC_REPO has no server. */
export async function startHostCaster({ port } = {}) {
  const entry = path.join(HC_REPO, 'server', 'src', 'index.js'), fakes = path.join(HC_REPO, 'server', 'test', 'fake-providers.js');
  if (!fs.existsSync(entry) || !fs.existsSync(fakes) || !fs.existsSync(path.join(HC_REPO, 'server', 'node_modules'))) return null;
  port = port || await freePort(8711);
  const { startFakeProviders } = await import(fakes);
  const closers = [];
  const fake = await startFakeProviders({ after: (fn) => closers.push(fn) });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-radio-lab-'));
  const log = path.join(data, 'server.log');
  const out = fs.openSync(log, 'a');
  const child = spawn(process.execPath, [entry], {
    detached: true, stdio: ['ignore', out, out],
    env: { ...process.env, ...fake.env, PUBLIC_URL: HC_PUBLIC, COOKIE_SECURE: 'true', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data,
      ALLOW_LOCAL_ACCOUNTS: 'true', ALLOW_SIGNUPS: 'true', LOG_LEVEL: 'warn', UPDATE_CHECK: 'off' }
  });
  const stop = stopper(child, async () => {
    for (const fn of closers) { try { await fn(); } catch { /* closed */ } }
    fs.rmSync(data, { recursive: true, force: true });
  });
  try { await waitHttp(`http://127.0.0.1:${port}/api/config`, 60000, (r) => r.status < 500); } catch (e) { await stop(); throw new Error(e.message + '; see ' + log); }
  return { url: `http://127.0.0.1:${port}`, port, fake: fake.base, data, log, stop };
}

/** Short songs in `dir`: 120 BPM drums (kick on every beat) with a held chord, tagged. Returns their titles. */
export function makeMusic(dir, songs = [
  { file: 'Office Groove.mp3', title: 'Office Groove', artist: 'The Lab Band', genre: 'House', secs: 34, chord: [220, 277.18, 329.63] },
  { file: 'Desk Party.mp3', title: 'Desk Party', artist: 'The Lab Band', genre: 'House', secs: 34, chord: [196, 246.94, 293.66] },
  { file: 'Night Shift.mp3', title: 'Night Shift', artist: 'The Lab Band', genre: 'Dance', secs: 34, chord: [174.61, 220, 261.63] },
  { file: 'Coffee Run.mp3', title: 'Coffee Run', artist: 'The Lab Band', genre: 'House', secs: 34, chord: [233.08, 293.66, 349.23] }
]) {
  fs.mkdirSync(dir, { recursive: true });
  for (const s of songs) {
    const wav = clickTrack([{ dur: s.secs, bpm: 120, style: 'dance' }]);
    // the chord under the drums (in the same 16-bit buffer: samples from byte 44)
    const n = (wav.length - 44) / 2;
    for (let i = 0; i < n; i++) {
      const t = i / 44100, env = Math.min(1, t * 4, (s.secs - t) * 4);
      let v = 0; for (const f of s.chord) v += Math.sin(2 * Math.PI * f * t);
      const x = wav.readInt16LE(44 + i * 2) + Math.round(v / s.chord.length * 5200 * env);
      wav.writeInt16LE(Math.max(-32767, Math.min(32767, x)), 44 + i * 2);
    }
    const tmp = path.join(dir, '.' + s.file + '.wav');
    fs.writeFileSync(tmp, wav);
    const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', tmp, '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3',
      '-metadata', `title=${s.title}`, '-metadata', `artist=${s.artist}`, '-metadata', `genre=${s.genre}`, '-metadata', 'album=Radio Studio Lab',
      path.join(dir, s.file)], { encoding: 'utf8' });
    fs.rmSync(tmp, { force: true });
    if (r.status !== 0) throw new Error('ffmpeg: ' + r.stderr);
  }
  return songs.map((s) => s.title);
}

/** Sends a context's https://app.host-caster.com requests to the lab, following a navigation's redirects here. */
export async function routeHostCaster(ctx, lab, fakeBase, seen = []) {
  await ctx.route(/^https:\/\/app\.host-caster\.com\//, async (route) => {
    const req = route.request();
    let url = req.url().replace(HC_PUBLIC, lab);
    let method = req.method();
    let postData = req.postDataBuffer() || undefined;
    const headers = await req.allHeaders();
    const jar = new Map(String(headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => [c.split('=')[0], c.slice(c.indexOf('=') + 1)]));
    for (let hop = 0; hop < 8; hop++) {
      seen.push(`${method} ${new URL(url).pathname}`);
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let resp;
      try { resp = await route.fetch({ url, method, headers: { ...headers, ...(cookie ? { cookie } : {}) }, postData, maxRedirects: 0 }); } catch { return route.abort(); }
      for (const h of resp.headersArray()) {
        if (h.name.toLowerCase() !== 'set-cookie') continue;
        const [pair] = h.value.split(';');
        const name = pair.slice(0, pair.indexOf('=')), value = pair.slice(pair.indexOf('=') + 1);
        jar.set(name, value);
        await ctx.addCookies([{ name, value, domain: 'app.host-caster.com', path: '/', secure: true, httpOnly: true, sameSite: 'None' }]);
      }
      const loc = resp.headers()['location'];
      if (resp.status() >= 300 && resp.status() < 400 && loc && req.isNavigationRequest()) {
        const from = url.startsWith(lab) ? url.replace(lab, HC_PUBLIC) : url;
        const next = new URL(loc, from).href;
        if (next.startsWith(HC_PUBLIC + '/') && !next.startsWith(HC_PUBLIC + '/#')) { url = next.replace(HC_PUBLIC, lab); method = 'GET'; postData = undefined; continue; }
        if (fakeBase && next.startsWith(fakeBase)) { url = next; method = 'GET'; postData = undefined; continue; }
      }
      return route.fulfill({ response: resp });
    }
    return route.abort();
  });
}
