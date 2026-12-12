// The Radio Studio with a REAL Host-Caster account, end to end: an office server from this tree, the real Host-Caster
// office copy (app/apps/hostcaster/bundle) in it, signed in to a Host-Caster lab server with a lab account
// (tests/radio/labs.mjs: the Host-Caster server of HC_REPO with its own test fakes, self-hosted, the browser sending
// https://app.host-caster.com there), playing short generated songs from the office's music folder.
// Driven through Host-Caster's own screens, the way a person does it. Checks, in classic 2D or 3D:
//   - no hosts before sign-in (Host-Caster on its own: account none)
//   - after sign-in the lab station's line-up appears (names, colours, lead first), idle while nothing plays
//   - Go on air: the hosts sit at the studio desk in line-up order with headphones; the real groove locks at 120 BPM
//     and the free agents dance on its beat (a working agent nods)
//   - a break (Host-Caster's scripted lines, no AI): the speaking host's line in a bubble, the glow round its name tag,
//     the lean to the mic, one host at a time
//   - an office agent speaks: Host-Caster's music level drops to the set level (its master gain and the level measured
//     on its audio graph), and comes back after
//   - pause: the hosts get up and are idle; play: back at the desk
//   - a new station with another line-up on air: the leaver walks out, the newcomer walks in, the seats follow the order
//   - sign out: the hosts leave
// The office's agents are a fixture (the browser answers /api/agents and /status: idle people to dance, one working);
// everything else is the real office. Lab ports are free loopback ports, never a live office.
//   PLAYWRIGHT_CORE_PATH=... node tests/radio/real-account.mjs [2d|3d]
// Skips without playwright-core, Chrome, ffmpeg, the bundle or the Host-Caster checkout (HC_REPO).
import fs from 'node:fs';
import path from 'node:path';
import { loadPlaywright, findChrome, makeWorld, testLayout, checker, APP } from './lib.mjs';
import { startOffice, startHostCaster, makeMusic, routeHostCaster, HC_REPO } from './labs.mjs';
import { gpuArgs } from '../../tools/radio-reel/gpu.mjs';
import { FFMPEG } from '../../tools/radio-reel/encode.mjs';

const MODE = process.argv[2] === '3d' ? '3d' : '2d';
const NAME = 'tests/radio/real-account.mjs [' + MODE + ']';
const pw = loadPlaywright();
const skip = (why) => { console.log('SKIP ' + NAME + ': ' + why); process.exit(0); };
if (!pw) skip('playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
const chrome = findChrome();
if (!chrome) skip('Chrome was not found');
if (!fs.existsSync(path.join(APP, 'apps', 'hostcaster', 'bundle', 'index.html'))) skip('no Host-Caster bundle');
if (!fs.existsSync(path.join(HC_REPO, 'server', 'src', 'index.js'))) skip('no Host-Caster checkout at ' + HC_REPO + ' (set HC_REPO)');
if (!FFMPEG || (FFMPEG !== 'ffmpeg' && !fs.existsSync(FFMPEG))) skip('no ffmpeg');

const OUT = process.env.OUT || '/tmp';
const { check, done } = checker(NAME);
const tag = '[' + MODE + '] ';
const SEAT_ORDER = [1, 2, 0, 3];   // line-up position -> studio seat (radio-studio.js)

const office = await startOffice();
let hc = null, browser = null;
try {
  hc = await startHostCaster();
  if (!hc) { await office.stop(); skip('the Host-Caster lab could not start (no server/node_modules in ' + HC_REPO + ')'); }
  const titles = makeMusic(path.join(office.root, 'music'));
  // the office: the fixture layout (desks, a meeting table, the Radio Studio), its agents answered by the browser
  const world = makeWorld({ agents: 6 });
  world.status.a0 = { state: 'working', task: 'Writing the report' };
  const layout = Object.assign(testLayout({ studioAt: [880, 190] }), { agents: world.layout.agents });
  const post = async (p, body, method = 'POST') => { const r = await fetch(office.url + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.text()]; };
  check(tag + 'lab office: the layout with the Radio Studio saved', (await post('/api/office-config', layout))[0] === 200);
  check(tag + 'lab office: its music folder added', (await post('/api/apps/hostcaster/music/folders', { path: path.join(office.root, 'music') }))[0] === 201);
  // Office life > Dancing to the radio: Party (the floor dances at once; the default, Now and then, is measured in
  // tests/radio/dance-sim.mjs), saved on the lab office like the page's settings form does, and kept
  const life0 = await (await fetch(office.url + '/api/office-life/state')).json();
  check(tag + 'Office life: Dancing to the radio defaults to Now and then', life0.settings && life0.settings.radio && life0.settings.radio.dancing === 'sometimes', JSON.stringify(life0.settings && life0.settings.radio));
  check(tag + 'Office life: Dancing to the radio set to Party', (await post('/api/office-life/settings', { radio: { dancing: 'party' } }))[0] === 200);
  const life1 = await (await fetch(office.url + '/api/office-life/state')).json();
  check(tag + '… and kept by the office', life1.settings.radio.dancing === 'party');

  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'].concat(MODE === '3d' ? gpuArgs() : []) });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addInitScript((g) => { try { localStorage.setItem('vo-display-prefs', JSON.stringify({ graphics: g })); localStorage.setItem('vo-onboarding-done', '1'); } catch (e) { /* storage */ } }, MODE);
  await routeHostCaster(ctx, hc.url, hc.fake);
  await ctx.route(/\/(api\/agents|status)(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== office.url) return r.continue();
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(u.pathname === '/status' ? world.status : { agents: world.agents }) });
  });
  const page = await ctx.newPage();
  const errors = [], hcErrors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() !== 'error' || /Failed to load resource|ERR_|net::|favicon/.test(m.text())) return;
    (/\/apps\/hostcaster\//.test((m.location() || {}).url || '') ? hcErrors : errors).push(m.text().slice(0, 300));
  });
  const wait = (fn, arg, ms = 20000) => page.waitForFunction(fn, arg, { timeout: ms, polling: 150 }).then(() => true, () => false);
  const insp = () => page.evaluate(() => window.VORadioOffice.inspect());
  const st = () => page.evaluate(() => { const s = window.VORadioOffice.inspect().status || {}; return s; });
  // a review picture of the studio: Host-Caster's window out of the way for the shot, the camera on the studio
  const shot = async (name) => {
    try {
      const clip = await page.evaluate(() => {
        const w = document.querySelector('.vo-app-window');
        if (w) w.style.visibility = 'hidden';
        const s = window.VORadioStudio.studioItem(), r = _furnitureRect(s);
        window.__cam = { x: camera.x, y: camera.y, zoom: camera.zoom };
        camera.zoom = Math.min(getMaxZoom(), 2.2 / getBaseScale()); camera.x = r.x + r.w / 2 - W / 2; camera.y = r.y + r.h / 2 + 40 - H / 2;
        _cameraUserMoved(); clampCamera(); _markSceneDirty();
        const p = _worldToScreen(r.x + r.w / 2, r.y + r.h / 2 + 40, 0);
        return { x: Math.max(0, Math.round(p.x - 450)), y: Math.max(0, Math.round(p.y - 300)), width: 900, height: 600 };
      });
      await page.waitForTimeout(450);
      await page.screenshot({ path: `${OUT}/radio-real-${MODE}-${name}.png`, clip });
    } catch (e) { /* a picture only */ }
    await page.evaluate(() => { const w = document.querySelector('.vo-app-window'); if (w) w.style.visibility = ''; }).catch(() => {});
  };

  await page.goto(office.url + '/' + (MODE === '3d' ? '?stack=1' : '?classic=1'), { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.agents && window.agents.length >= 6 && window.VORadioOffice && window.VOApps, null, { timeout: 60000 });
  await page.evaluate(() => { window._timeOverride = 12; if (typeof _timeOverride !== 'undefined') _timeOverride = 12; });
  await page.locator('button:has-text("Got it")').first().click({ timeout: 1500 }).catch(() => {});
  if (MODE === '3d') check(tag + '3D on', await wait(() => window.VOStack && window.VOStack.on && window.VOStack.on(), null, 30000));

  // ---- before sign-in: Host-Caster loads in the background on its own (account none): no hosts
  check(tag + 'the studio loads the real copy in the background', await wait(() => { const s = window.VOApps.status(); return s.loaded && s.ready && s.background && !s.open; }, null, 30000));
  check(tag + 'its status arrives (caps)', await wait(() => { const s = window.VORadioOffice.inspect().status; return !!(s && s.hostsKnown); }, null, 30000));
  await page.waitForTimeout(2500);
  let s = await st();
  check(tag + 'before sign-in: account none, no line-up sent', s.account === 'none' && s.hosts.length === 0, JSON.stringify({ account: s.account, hosts: s.hosts }));
  check(tag + 'before sign-in: no hosts in the office', await page.evaluate(() => window._radioHosts.length === 0 && /account/.test(window.VORadioOffice.inspect().plan.reason)));

  // ---- sign up with a lab account, in Host-Caster's own window (opened from the studio)
  await page.evaluate(() => window.VORadioOffice.clickStudio(window.VORadioStudio.studioItem()));
  check(tag + 'a click on the studio opens Host-Caster', await wait(() => window.VOApps.status().open, null, 10000));
  const f = page.frames().find((x) => x.url().includes('/apps/hostcaster/'));
  await f.locator('text=I have an account').first().click({ timeout: 15000 });
  // With no social sign-in configured the same button reads "Sign in with email".
  await f.getByRole('button', { name: /^(Use email and password|Sign in with email)$/ }).click({ timeout: 15000 });
  await f.locator('text=New here? Create an account').click({ timeout: 10000 });
  await f.locator('input[autocomplete=name]').fill('Lab Listener').catch(() => {});
  await f.locator('input[type=email]').fill(`radio-${MODE}-${Date.now()}@lab.test`);
  await f.locator('input[type=password]').fill('studio-lab-pass-1');
  await f.locator('button:has-text("Create account")').click();
  check(tag + 'signed in: account ok', await wait(() => { const s = window.VORadioOffice.inspect().status; return !!(s && s.account === 'ok' && s.hosts.length); }, null, 30000), JSON.stringify(await st()));
  s = await st();
  await page.waitForTimeout(1500);
  let i = await insp();
  const lineup = s.hosts.map((h) => h.name).join(',');
  check(tag + 'after sign-in: the lab station\'s line-up (the starter station: Maya leads, then Jules)', lineup === 'Maya,Jules' && s.hosts[0].lead && s.station && s.station.name, JSON.stringify({ hosts: s.hosts, station: s.station }));
  check(tag + 'the hosts appear in the office in that order, in Host-Caster\'s colours',
    i.hosts.length === s.hosts.length && i.hosts.every((h, k) => h.id === s.hosts[k].id && h.name === s.hosts[k].name && h.color === s.hosts[k].color && /^#[0-9a-f]{6}$/.test(h.color)) && i.hosts[0].lead,
    JSON.stringify({ office: i.hosts.map((h) => [h.id, h.name, h.color, h.lead]), status: s.hosts }));
  check(tag + 'nothing plays: the hosts are idle (not at the desk, no headphones, not dancing)',
    i.hosts.every((h) => h.state === 'idle' && !h.sitting && h.seat === -1 && !h.phones && !h.dance), JSON.stringify(i.hosts));
  check(tag + 'their name tags in the office', await page.evaluate(() => _radioHosts.every((h) => (window.VOStack && window.VOStack.on() ? !!window.VOStack.personAt(h) : h._tagFrame != null))));
  // Host-Caster's first-run steps, then the office's music into its library
  for (let k = 0; k < 8 && /welcome/.test(f.url()); k++) { await f.locator('button:has-text("Skip"), button:has-text("Later, take me home")').first().click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(700); }
  await f.evaluate(() => { location.hash = '#/library'; });
  await f.locator('text=Music of the office computer').first().click({ timeout: 15000 });
  await f.getByRole('button', { name: /^Add \d+ songs?$/ }).first().click({ timeout: 15000 });
  check(tag + 'the office\'s songs in Host-Caster\'s library', await f.waitForFunction((n) => new Promise((res) => {
    const o = indexedDB.open('hostcaster');
    o.onsuccess = () => { const c = o.result.transaction('tracks', 'readonly').objectStore('tracks').count(); c.onsuccess = () => { o.result.close(); res(c.result >= n); }; c.onerror = () => res(false); };
    o.onerror = () => res(false);
  }), titles.length, { timeout: 30000, polling: 500 }).then(() => true, () => false));

  // ---- on air: seated in line-up order, the real groove, the floor dances
  await f.evaluate(() => { location.hash = '#/'; });
  await f.locator('button:has-text("Go on air")').first().click({ timeout: 15000 });
  check(tag + 'Go on air: Host-Caster plays, on air', await wait(() => { const s = window.VORadioOffice.inspect().status; return !!(s && s.playing && s.onAir); }, null, 20000), JSON.stringify(await st()));
  const seatedInOrder = (order) => page.evaluate((order) => {
    const S = window.VORadioStudio, item = S.studioItem(), seats = S.seats(item), s = window.VORadioOffice.inspect().status;
    const ids = s.hosts.map((h) => h.id);
    return _radioHosts.filter((h) => !h._radioLeaving).length === ids.length && ids.every((id, pos) => {
      const h = _radioHosts.find((x) => x._radioHost.id === id), seat = seats[order[pos]];
      return h && h.isSitting && h._radioSeat === order[pos] && seat && Math.abs(seat.x - h.x) <= 3 && Math.abs(seat.y - h.y) <= 3 && h._lifeDecorLayers && h._lifeDecorLayers.djphones;
    });
  }, order);
  check(tag + 'the hosts sit at the studio desk in line-up order (the lead by the console), headphones on',
    await (async () => { for (let k = 0; k < 120; k++) { if (await seatedInOrder(SEAT_ORDER)) return true; await page.waitForTimeout(250); } return false; })(), JSON.stringify((await insp()).hosts));
  await shot('on-air');
  check(tag + 'the real groove: locked at 120 BPM, dance', await wait(() => { const g = window.VORadioOffice.inspect().groove; return !!(g && g.playing && g.locked && Math.abs(g.bpm - 120) < 2.5 && g.style === 'dance'); }, null, 25000),
    JSON.stringify((await insp()).groove));
  const beats = await page.evaluate(() => new Promise((res) => { const R = window.VORadioOffice._R, a = R.clock.at(Date.now()).beat; setTimeout(() => res([a, R.clock.at(Date.now()).beat]), 3000); }));
  check(tag + 'the office\'s beat runs at the music\'s tempo (6 beats in 3 s)', Math.abs((beats[1] - beats[0]) - 6) < 0.35, JSON.stringify(beats));
  check(tag + 'the free agents dance to it (moves of the music, not just nods)', await wait(() => window.VORadioOffice.inspect().dancers.some((d) => !d.host && !d.work && d.move !== 'worknod'), null, 20000),
    JSON.stringify((await insp()).dancers));
  i = await insp();
  const a0 = i.dancers.find((d) => d.id === 'a0');
  check(tag + 'the working agent only nods; the hosts on air nod', a0 && a0.move === 'worknod' && i.dancers.filter((d) => d.host).every((d) => d.move === 'worknod'), JSON.stringify(i.dancers));
  const onBeat = await page.evaluate(() => {
    const R = window.VORadioOffice._R, a = agents.find((x) => x._dance && !x._dance.work);
    if (!a) return null;
    const d = window.VORadioOffice.danceNow(a, false), b = R.clock.at(Date.now()).beat;
    return { t: d && d.t, beat: b, start: a._dance.start };
  });
  check(tag + 'a dancer\'s move runs on the office beat clock', onBeat && Math.abs(onBeat.t - (onBeat.beat - onBeat.start)) < 0.1, JSON.stringify(onBeat));

  // ---- a break: Host-Caster's scripted lines (no AI)
  const speakers = new Set();
  const caught = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      const r = await page.evaluate(() => {
        const i = window.VORadioOffice.inspect(), s = i.status || {}, sp = i.hosts.filter((h) => h.speaking);
        if (!s.speaking || sp.length !== 1) return null;
        const h = sp[0], b = h.bubble, c = typeof canvas !== 'undefined' ? canvas : document.querySelector('canvas');
        let fill = null;
        try {
          const dpr = window.DPR || window.devicePixelRatio || 1, g = c.getContext('2d');
          if (b && g) { const d = g.getImageData(Math.round((b.x + 10) * dpr), Math.round((b.y + b.h - 6) * dpr), 1, 1).data; fill = [d[0], d[1], d[2]]; }
        } catch (e) { fill = null; }
        return { id: h.id, statusId: s.speaking.hostId, text: h.text, statusText: s.speaking.text, glowAgo: h.glowAgo, bubbleAgo: h.bubbleAgo, leanAgo: h.leanAgo, bubble: b, fill, sitting: h.sitting, phase: s.phase };
      });
      if (r) speakers.add(r.id);
      if (r && r.bubbleAgo != null && r.bubbleAgo < 600 && r.leanAgo != null && r.leanAgo < 600) return r;
      await page.waitForTimeout(120);
    }
    return null;
  })();
  if (caught) await shot('break');
  check(tag + 'a break: the speaking host (Host-Caster\'s) has the line', caught && caught.id === caught.statusId && caught.text && caught.text === caught.statusText.slice(0, caught.text.length) && caught.phase === 'talking', JSON.stringify(caught));
  check(tag + '… in a bubble over the desk (drawn this frame)', caught && caught.bubble && caught.bubble.w > 50 && caught.bubbleAgo < 600 && (!caught.fill || (caught.fill[0] > 235 && caught.fill[1] > 235 && caught.fill[2] > 210)), JSON.stringify(caught && { bubble: caught.bubble, fill: caught.fill, ago: caught.bubbleAgo }));
  check(tag + '… with the glow round its name tag and the lean to its mic, seated', caught && caught.glowAgo < 600 && caught.leanAgo < 600 && caught.sitting, JSON.stringify(caught && { glow: caught.glowAgo, lean: caught.leanAgo }));
  const turn = await (async () => { const seen = speakers; const t0 = Date.now(); while (Date.now() - t0 < 100000) { if (seen.size >= 2) break; const id = await page.evaluate(() => { const h = window.VORadioOffice.inspect().hosts.filter((x) => x.speaking); return h.length === 1 ? h[0].id : h.length ? 'many' : null; }); if (id) seen.add(id); await page.waitForTimeout(150); } return [...seen]; })();
  check(tag + 'the hosts take turns, one at a time', turn.length >= 2 && !turn.includes('many'), JSON.stringify(turn));

  // ---- an office agent speaks: Host-Caster plays quieter (measured on its audio graph), then as before
  await wait(() => { const s = window.VORadioOffice.inspect().status; return s && s.phase === 'music' && s.playing; }, null, 40000);
  await f.evaluate(() => {
    const p = window.__hostcaster.player, g = p.audioGraph, an = g.ctx.createAnalyser();
    an.fftSize = 2048; g.master.connect(an);
    window.__level = (ms) => new Promise((res) => {
      const buf = new Float32Array(an.fftSize); let sum = 0, n = 0;
      const t0 = performance.now();
      const tick = () => { an.getFloatTimeDomainData(buf); for (const v of buf) { sum += v * v; n++; } if (performance.now() - t0 < ms) setTimeout(tick, 40); else res({ rms: Math.sqrt(sum / Math.max(1, n)), master: p.levels().master, volume: p.levels().volume }); };
      tick();
    });
  });
  const before = await f.evaluate(() => window.__level(1500));
  const duckLevel = await page.evaluate(() => { try { const p = JSON.parse(localStorage.getItem('vo.apps.hostcaster.v1') || '{}'); return typeof p.duckLevel === 'number' ? p.duckLevel : 0.15; } catch (e) { return 0.15; } });
  await page.evaluate(() => { window.__stopVoice = window.voTrackOfficeSpeech('a1', () => 0.2); });
  check(tag + 'an agent speaks: the office asks Host-Caster to play quieter', await wait(() => window.VOApps.status().ducked, null, 3000));
  await page.waitForTimeout(700);
  const during = await f.evaluate(() => window.__level(1500));
  await page.evaluate(() => { window.__stopVoice(); });
  await page.waitForTimeout(1400);
  const after = await f.evaluate(() => window.__level(1500));
  const want = before.volume * duckLevel;
  check(tag + `the music drops to the set level (${Math.round(duckLevel * 100)} % of its volume): master gain`, Math.abs(during.master - want) < 0.02 && Math.abs(before.master - before.volume) < 0.02,
    JSON.stringify({ before: before.master, during: during.master, want, volume: before.volume }));
  check(tag + '… and what plays is that much quieter (level on the graph)', before.rms > 0.01 && during.rms / before.rms < duckLevel * 1.8 && during.rms / before.rms > duckLevel * 0.4,
    JSON.stringify({ before: before.rms, during: during.rms, ratio: during.rms / before.rms }));
  check(tag + 'the agent done: back to its level', !(await page.evaluate(() => window.VOApps.status().ducked)) && Math.abs(after.master - before.volume) < 0.02 && after.rms / before.rms > 0.6,
    JSON.stringify({ master: after.master, ratio: after.rms / before.rms }));

  // ---- pause: up from the desk, idle; play: back
  await f.locator('button[aria-label^="Pause"]').first().click({ timeout: 10000 });
  check(tag + 'pause: Host-Caster says nothing plays', await wait(() => { const s = window.VORadioOffice.inspect().status; return s && !s.playing; }, null, 10000));
  check(tag + 'paused: the hosts get up and are idle', await wait(() => window.VORadioOffice.inspect().hosts.every((h) => h.state === 'idle' && !h.sitting && h.seat === -1 && !h.phones), null, 30000), JSON.stringify((await insp()).hosts));
  check(tag + 'paused: nobody dances', await wait(() => window.VORadioOffice.inspect().dancers.length === 0, null, 8000));
  await shot('paused');
  await f.locator('button[aria-label^="Play"]').first().click({ timeout: 10000 });
  check(tag + 'play again: back at the desk in order', await (async () => { for (let k = 0; k < 120; k++) { if (await seatedInOrder(SEAT_ORDER)) return true; await page.waitForTimeout(250); } return false; })());

  // ---- a station with another line-up: Rex leads, Jules stays, Maya is off
  await f.evaluate(() => { location.hash = '#/stations/new'; });
  await f.getByRole('button', { name: 'Take Maya off the mic' }).click({ timeout: 15000 });
  await f.locator('button:has-text("Rex")').first().click({ timeout: 10000 });
  await f.getByRole('button', { name: 'Make Rex the lead' }).click({ timeout: 10000 });
  await f.getByLabel('Name').first().fill('Lab Night').catch(() => {});
  await f.locator('button:has-text("Go on air")').first().click({ timeout: 10000 });
  check(tag + 'the new station on air: its line-up sent (Rex leads, then Jules)', await wait(() => { const s = window.VORadioOffice.inspect().status; return !!(s && s.hosts.map((h) => h.name).join(',') === 'Rex,Jules'); }, null, 20000),
    JSON.stringify((await st()).hosts));
  i = await insp();
  check(tag + 'the line-up changes: Maya walks out, Rex walks in, Jules stays', i.hosts.some((h) => h.name === 'Maya' && h.leaving) && i.hosts.some((h) => h.name === 'Rex' && !h.leaving) && i.hosts.some((h) => h.name === 'Jules' && !h.leaving),
    JSON.stringify(i.hosts.map((h) => [h.name, h.leaving])));
  check(tag + 'Maya is gone after her walk', await wait(() => !window.VORadioOffice.inspect().hosts.some((h) => h.name === 'Maya'), null, MODE === '3d' ? 60000 : 40000));
  check(tag + 'Rex and Jules at the desk in the new order', await (async () => { for (let k = 0; k < 160; k++) { if (await seatedInOrder(SEAT_ORDER)) return true; await page.waitForTimeout(250); } return false; })(), JSON.stringify((await insp()).hosts));
  await shot('new-lineup');

  // ---- sign out: the hosts leave
  await f.evaluate(() => { location.hash = '#/settings/account'; });
  await f.getByRole('button', { name: 'Sign out', exact: true }).click({ timeout: 15000 });
  await f.locator('button:has-text("Sign out anyway")').click({ timeout: 4000 }).catch(() => {});
  check(tag + 'signed out: Host-Caster says so', await wait(() => { const s = window.VORadioOffice.inspect().status; return !!(s && s.account === 'signed-out' && !s.hosts.length); }, null, 30000), JSON.stringify(await st().catch(() => null)));
  check(tag + 'signed out: the hosts leave the office', await wait(() => window._radioHosts.length === 0, null, MODE === '3d' ? 60000 : 40000), JSON.stringify((await insp()).hosts));
  check(tag + 'no page errors (office)', errors.length === 0, errors.join(' | '));
  check(tag + 'no errors from Host-Caster', hcErrors.length === 0, hcErrors.join(' | '));
  await ctx.close();
} catch (e) {
  check(tag + 'the run finished', false, String(e && e.stack || e).slice(0, 600));
} finally {
  if (browser) await browser.close();
  if (hc) await hc.stop();
  await office.stop();
  fs.rmSync(office.root, { recursive: true, force: true });
}
process.exit(done() ? 0 : 1);
