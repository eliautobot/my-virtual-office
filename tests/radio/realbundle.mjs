// The Radio Studio with the REAL Host-Caster office copy (app/apps/hostcaster/bundle), not the test double, in real
// Chrome on the fixture office (tests/radio/lib.mjs, realBundle: the bundle's files at /apps/hostcaster/, its config
// at /api/apps/hostcaster/config, every other address refused, so it runs as Host-Caster on its own: account 'none').
// It proves the office and the copy agree on the protocol end to end:
//   the studio loads the copy in the background and its status arrives (caps hosts + groove, account, station, phase,
//   onAir, hosts [] and no hosts in the office without an account); a song from this computer played in the copy
//   (a 128 BPM four-on-the-floor WAV made here) reaches the office as groove: the office's beat clock locks at 128,
//   the style is dance, idle people dance on the beat, the studio's speakers pump and the ticker shows the title;
//   pausing sends the stop message and the dancing ends; a click on the studio opens the copy (its Home: 'open'
//   station; a first run stays on its Welcome) and 'open' hosts shows its Hosts; no page errors in either.
//   PLAYWRIGHT_CORE_PATH=... node tests/radio/realbundle.mjs [2d|3d]
// Skips without playwright-core, Chrome or the bundle.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPlaywright, findChrome, openOffice, makeWorld, checker, APP } from './lib.mjs';
import { gpuArgs } from '../../tools/radio-reel/gpu.mjs';

const pw = loadPlaywright();
if (!pw) { console.log('SKIP tests/radio/realbundle.mjs: playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)'); process.exit(0); }
const chrome = findChrome();
if (!chrome) { console.log('SKIP tests/radio/realbundle.mjs: Chrome was not found'); process.exit(0); }
if (!fs.existsSync(path.join(APP, 'apps', 'hostcaster', 'bundle', 'index.html'))) { console.log('SKIP tests/radio/realbundle.mjs: no Host-Caster bundle'); process.exit(0); }
const MODE = process.argv[2] === '3d' ? '3d' : '2d';
const BPM = 128;
const { check, done } = checker('tests/radio/realbundle.mjs [' + MODE + ']');

// a test song: four on the floor at 128 BPM (kick, clap on 2 and 4, hats on the off-beats), 16-bit mono WAV
function song(seconds = 45, rate = 44100) {
  const n = seconds * rate, x = new Float32Array(n), p = 60 / BPM;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
  const add = (at, len, f) => { const s = Math.round(at * rate); for (let i = 0; i < len * rate && s + i < n; i++) x[s + i] += f(i / rate); };
  for (let b = 0; b * p < seconds; b++) {
    const t = b * p;
    add(t, 0.25, (u) => 0.9 * Math.sin(2 * Math.PI * (50 * u + 3 * (1 - Math.exp(-u * 30)))) * Math.exp(-u * 10));
    if (b % 2 === 1) add(t, 0.15, (u) => 0.35 * rnd() * Math.exp(-u * 25));
    add(t + p / 2, 0.06, (u) => 0.18 * rnd() * Math.exp(-u * 60));
  }
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Math.tanh(x[i]) * 30000))), 44 + i * 2);
  return buf;
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-radio-real-'));
const songFile = path.join(dir, 'Office Groove 128.wav');
fs.writeFileSync(songFile, song());

const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'].concat(MODE === '3d' ? gpuArgs() : []) });
const wait = (page, fn, arg, ms = 20000) => page.waitForFunction(fn, arg, { timeout: ms, polling: 100 }).then(() => true, () => false);
const insp = (page) => page.evaluate(() => window.VORadioOffice.inspect());
const hcFrameReal = async (page, timeout = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const f = page.frames().find((fr) => fr.url().includes('/apps/hostcaster/'));
    if (f) return f;
    await page.waitForTimeout(100);
  }
  return null;
};

try {
  const world = makeWorld({ agents: 6, realBundle: true, dancing: 'party' });   // (the club: the floor dances at once)
  const { page, errors, ctx } = await openOffice(browser, { world, graphics: MODE, serviceWorkers: 'block' });
  const hcErrors = [];
  page.on('console', (m) => { if (m.type() === 'error' && /hostcaster/.test(m.location().url || '') && !/Failed to load resource|ERR_|net::/.test(m.text())) hcErrors.push(m.text().slice(0, 300)); });
  try {
    if (MODE === '3d') check('3D on', await wait(page, () => window.VOStack && window.VOStack.on && window.VOStack.on(), null, 30000));
    const f = await hcFrameReal(page);
    check('the studio loads the real copy in the background', !!f && await page.evaluate(() => { const s = window.VOApps.status(); return s.loaded && !s.open && s.background; }));
    // its status
    check('its status reaches the office', await wait(page, () => { const s = window.VORadioOffice.inspect().status; return !!(s && s.hostsKnown); }, null, 30000));
    await page.waitForTimeout(2500);   // past the account's start-up ('error' for about a second)
    let s = (await insp(page)).status;
    check('status: caps (hosts and groove), account none here', s && s.hostsKnown && s.account === 'none', JSON.stringify(s && { account: s.account, hostsKnown: s.hostsKnown }));
    check('status: no hosts without an account, and none in the office', s && s.hosts.length === 0 && await page.evaluate(() => window._radioHosts.length === 0));
    check('status: phase, onAir, station', s && typeof s.phase === 'string' && s.onAir === false && (s.station === null || typeof s.station.name === 'string'), JSON.stringify(s && { phase: s.phase, onAir: s.onAir, station: s.station }));
    const plan = (await insp(page)).plan;
    check('the office shows no hosts (the account says why)', plan && !plan.show && /account/.test(plan.reason), JSON.stringify(plan));
    // a song from this computer in the copy (its window opened by a click on the studio: 'open' station = Home)
    await page.evaluate(() => window.VORadioOffice.clickStudio(window.VORadioStudio.studioItem()));
    check('a click on the studio opens Host-Caster', await wait(page, () => window.VOApps.status().open, null, 10000));
    // (a first run of the copy shows its Welcome; 'open' is checked further down, once it has been used)
    await f.evaluate(() => { location.hash = '#/library'; });
    const picked = await f.locator('[data-testid=pick-files]').setInputFiles([songFile]).then(() => true, (e) => String(e).slice(0, 200));
    check('the song goes into its library', picked === true && await f.locator('.aw-track').first().waitFor({ timeout: 20000 }).then(() => true, () => false), picked);
    await f.locator('.aw-track__main').first().click();
    check('it plays (status playing)', await wait(page, () => { const s = window.VORadioOffice.inspect().status; return !!(s && s.playing); }, null, 15000));
    // the groove: the office's clock locks to 128 and the floor dances
    check('groove reaches the office and locks near 128 BPM', await wait(page, (bpm) => { const g = window.VORadioOffice.inspect().groove; return !!(g && g.playing && g.locked && Math.abs(g.bpm - bpm) < 2.5); }, BPM, 25000),
      JSON.stringify((await insp(page)).groove));
    // (the copy settles the style from the sound over its first seconds: 'other' until then)
    await wait(page, () => { const g = window.VORadioOffice.inspect().groove; return !!(g && g.style === 'dance'); }, null, 20000);
    const g = (await insp(page)).groove;
    check('the music is dance (style) with energy', g && g.style === 'dance' && g.energy > 0.4, JSON.stringify(g && { style: g.style, energy: g.energy, section: g.section }));
    check('… and the office dances to dance music', await wait(page, () => window.VORadioOffice.inspect().level.style === 'dance', null, 5000), JSON.stringify((await insp(page)).level));
    // the beat the office extrapolates agrees with the copy's latest beat
    const beatCheck = await page.evaluate(() => { const R = window.VORadioOffice._R, a = R.clock.at(Date.now()); return { phase: a.phase, period: a.period, bpm: a.bpm }; });
    check('the office\'s beat clock runs at the copy\'s tempo', Math.abs(beatCheck.bpm - BPM) < 2.5, JSON.stringify(beatCheck));
    check('idle people dance', await wait(page, () => window.VORadioOffice.inspect().dancers.some((d) => !d.work), null, 20000), JSON.stringify((await insp(page)).dancers));
    const live = await page.evaluate(() => { const v = window.VORadioOffice.studioLive(window.VORadioStudio.studioItem()); return { playing: v.playing, ticker: v.ticker, spin: v.spin }; });
    check('the studio plays along (ticker shows the title)', live.playing && /OFFICE GROOVE/.test(live.ticker), JSON.stringify(live));
    // pause: one stop message, no more dancing
    await f.evaluate(() => window.__hostcaster.player.pause());
    check('pause: the office hears the stop', await wait(page, () => { const g = window.VORadioOffice.inspect().groove; return !!g && !g.playing; }, null, 8000), JSON.stringify((await insp(page)).groove));
    check('… and the dancing ends', await wait(page, () => window.VORadioOffice.inspect().dancers.length === 0, null, 8000));
    // 'open' hosts from the office
    await page.evaluate(() => window.VOApps.openView('hosts'));
    check('open hosts: the copy shows its Hosts', await f.waitForFunction(() => location.hash.startsWith('#/hosts'), undefined, { timeout: 8000 }).then(() => true, () => false));
    await page.evaluate(() => window.VORadioOffice.clickStudio(window.VORadioStudio.studioItem()));
    check('a click on the studio: the copy shows its Home (open station)', await f.waitForFunction(() => location.hash === '#/' || location.hash === '', undefined, { timeout: 8000 }).then(() => true, () => false),
      await f.evaluate(() => location.href).catch((e) => String(e)));
    s = (await insp(page)).status;
    check('still no hosts in the office', s.hosts.length === 0 && await page.evaluate(() => window._radioHosts.length === 0));
    check('no page errors (office)', errors.length === 0, errors.join(' | '));
    check('no errors from the copy', hcErrors.length === 0, hcErrors.join(' | '));
  } finally { await ctx.close(); }
} finally {
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(done() ? 0 : 1);
