// Review reel: the Radio Studio and the floor in front of it through a show: nothing playing, mellow, dance (a build
// and a drop), rock, a talk break (ON AIR, the speaking host leaning in) and dance music with reduced motion on.
// The fixture office with the test double of Host-Caster (tests/radio/fake-hostcaster.html) feeding status and groove,
// on a fake clock (Playwright's clock) stepped frame by frame, so the picture is exactly on the soundtrack's beats.
//   PLAYWRIGHT_CORE_PATH=... node tools/radio-reel/reel-studio.mjs <out.mp4> [2d|3d] [fps=20]
import fs from 'node:fs';
import { loadPlaywright, findChrome, openOffice, hcFrame, onAir, HOSTS } from '../../tests/radio/lib.mjs';
import { gpuArgs } from './gpu.mjs';
import { Encoder } from './encode.mjs';
import { clickTrack } from './click.mjs';

const [out, modeArg, fpsArg] = process.argv.slice(2);
const MODE = modeArg === '3d' ? '3d' : '2d', FPS = Number(fpsArg || 20);
const T0 = Date.parse('2026-12-07T12:00:00Z');
// the show; `at` (seconds into the segment) cues fire on the fake clock
const SEGMENTS = [
  { name: 'Nothing playing', sub: 'the station is on, no music yet: the hosts idle by the studio, the studio quiet (no pump, no lights)', dur: 4, bpm: null },
  { name: 'Mellow · 84 BPM', sub: 'the hosts take their seats · amber pools · speakers breathe on the kick · platters at tempo · the floor sways', dur: 11, bpm: 84, style: 'mellow', energy: 0.38, genre: 'lofi', title: 'Slow Rain', artist: 'Lo Fi Lab' },
  { name: 'Dance · 124 BPM · build, then the drop', sub: 'pink / cyan lights sweep on the beat · the drop: a white flash and everyone jumps on the one', dur: 13, bpm: 124, style: 'dance', energy: 0.82, genre: 'house', title: 'Night Shift', artist: 'Club Desk',
    cues: [{ at: 0, section: 'build' }, { at: 4 * 60 / 124 * 4, section: 'drop', energy: 0.96 }, { at: 8 * 60 / 124 * 4, section: 'steady', energy: 0.85 }] },
  { name: 'Rock · 140 BPM', sub: 'red and white · head-bangs, air guitar, air drums', dur: 9, bpm: 140, style: 'rock', energy: 0.8, genre: 'rock', title: 'Overdrive', artist: 'The Staplers' },
  { name: 'Talk break · ON AIR', sub: 'the music stops, ON AIR lights up, the speaking host leans to the mic with a glow and a bubble', dur: 6, bpm: null, talk: true },
  { name: 'Dance music, reduced motion on', sub: 'only the subtle moves; no light sweep, no flash, no pump', dur: 7, bpm: 124, style: 'dance', energy: 0.85, genre: 'house', title: 'Night Shift', artist: 'Club Desk', reduced: true }
];

// a seeded Math.random for every frame (the same reel each run)
const SEED = `(() => { let s = 0x2f6e2b1; Math.random = function () { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; })();`;

const pw = loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'].concat(MODE === '3d' ? gpuArgs() : []) });
try {
  // (Office life > Dancing to the radio: Party, the floor dancing for the show; the default dances now and then)
  const { page, errors, ctx } = await openOffice(browser, { agents: 9, dancing: 'party', studioAt: [760, 330], graphics: MODE, viewport: { width: 1600, height: 1000 }, dpr: 2, initScript: SEED, clock: T0 });
  if (MODE === '3d') await page.waitForFunction(() => window.VOStack && window.VOStack.on && window.VOStack.on(), null, { timeout: 30000 });
  const f = await hcFrame(page);
  // the line-up on the station, music stopped: the four hosts in the office, idle by the studio (they take their seats
  // when the music starts: the reel shows them walking in)
  await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 4), playing: false, phase: 'music', onAir: true, title: '', artist: '' }));
  await page.waitForFunction(() => { const h = window.VORadioOffice.inspect().hosts; return h.length === 4 && h.every((x) => !x.leaving); }, null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  // the floor in front of the studio: six people standing about (free to dance), one working at a desk moved close by
  await page.evaluate(() => {
    const s = officeConfig.furniture.find((x) => x.type === 'radioStudio');
    const spots = [[24, 160], [76, 172], [126, 162], [178, 176], [50, 206], [150, 210]];
    agents.slice(0, 6).forEach((a, i) => {
      const x = s.x + spots[i][0], y = s.y + spots[i][1];
      Object.assign(a, { x, y, targetX: x, targetY: y, _prevTargetX: x, _prevTargetY: y, isSitting: false, idleAction: 'dance', idleReturnTimer: 1e9, _path: null, state: 'idle' });
    });
    window.__studio = s;
  });
  // the shot: 960 x 540 CSS px (1920 x 1080) on the studio and the floor before it
  await page.evaluate((mode) => {
    const s = window.__studio, r = _furnitureRect(s);
    if (mode === '3d') window.VOStack.setYaw(-18 * Math.PI / 180);
    const CY = mode === '3d' ? 84 : 96;
    camera.zoom = Math.min(getMaxZoom(), (mode === '3d' ? 1.5 : 1.4) / getBaseScale());
    camera.x = r.x + r.w / 2 - W / 2; camera.y = r.y + CY - H / 2; _cameraUserMoved(); clampCamera(); _markSceneDirty();
    window.__cy = CY;
    // the caption along the bottom, the bar's four beat lamps at its right
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:58px;box-sizing:border-box;padding:7px 14px;z-index:99999;pointer-events:none;font-family:sans-serif;color:#fff;background:rgba(20,22,28,.8);display:flex;align-items:center;gap:14px';
    box.innerHTML = '<div style="flex:1;min-width:0"><div style="font:9px monospace;color:#90a4ae">Radio Studio · the studio reacting · ' + mode.toUpperCase() + '</div><div id="rs-t" style="font:bold 17px sans-serif;margin-top:2px"></div><div id="rs-m" style="font:9.5px monospace;color:#cfd8dc;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div></div>'
      + '<div style="display:flex;gap:7px;align-items:center">' + [0, 1, 2, 3].map(() => '<div class="rl" style="width:12px;height:12px;border-radius:50%;background:#3a3f4a"></div>').join('') + '<div id="rs-b" style="font:9px monospace;color:#cfd8dc;margin-left:4px;width:52px"></div></div>';
    document.body.appendChild(box);
    window.__shot = (title, sub, beat) => {
      document.getElementById('rs-t').textContent = title; document.getElementById('rs-m').textContent = sub;
      const b = beat == null ? -1 : Math.floor(beat + 1e-6), fr = beat == null ? 1 : beat - b, inBar = ((b % 4) + 4) % 4;
      document.querySelectorAll('.rl').forEach((el, k) => {
        el.style.background = beat != null && k === inBar ? `rgba(255, ${k === 0 ? 82 : 196}, ${k === 0 ? 82 : 64}, ${0.35 + 0.65 * Math.max(0, 1 - fr * 2.2)})` : '#3a3f4a';
      });
      document.getElementById('rs-b').textContent = beat == null ? 'no beat' : 'beat ' + (b + 1);
      const p = _worldToScreen(r.x + r.w / 2, r.y + window.__cy, 0), cr = canvas.getBoundingClientRect(), cw = 960, ch = 540;
      const clip = { x: Math.round(Math.max(cr.left, Math.min(cr.right - cw, p.x - cw / 2))), y: Math.round(Math.max(cr.top, Math.min(cr.bottom - ch, p.y - ch / 2))), width: cw, height: ch };
      box.style.left = clip.x + 'px'; box.style.top = (clip.y + ch - 58) + 'px';
      return clip;
    };
  }, MODE);
  // stop the clock and run the show
  let t = await page.evaluate(() => Date.now());
  t = Math.ceil(t / 1000) * 1000 + 1000;
  await page.clock.pauseAt(t);
  const enc = new Encoder(out, FPS);
  const audio = [];
  const step = 1000 / FPS;
  for (const seg of SEGMENTS) {
    const segStart = await page.evaluate(() => Date.now());
    // the segment's state
    if (seg.reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    if (seg.bpm) {
      await f.evaluate(([s, g]) => { window.__hc.set(s); window.__hc.groove(g); },
        [onAir({ hosts: HOSTS.slice(0, 4), playing: true, phase: 'music', onAir: true, talking: false, speaking: null, genre: seg.genre, title: seg.title, artist: seg.artist }),
          { bpm: seg.bpm, style: seg.style, energy: seg.energy, section: 'steady', start: segStart }]);
    } else {
      await f.evaluate(() => window.__hc.grooveOff());
      if (seg.talk) await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 4), playing: false, phase: 'talking', onAir: true, talking: true,
        speaking: { hostId: 'host-cleo', text: "That was Overdrive by The Staplers. Coming up after the news: more from the Club Desk, and Ben's got the weather." } }));
      else await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 4), playing: false, phase: 'music', onAir: true, talking: false, speaking: null, title: '', artist: '' }));
    }
    const cues = (seg.cues || []).slice();
    const n = Math.round(seg.dur * FPS);
    for (let i = 0; i < n; i++) {
      const ms = i * step;
      while (cues.length && cues[0].at * 1000 <= ms + 1e-6) {
        const c = cues.shift();
        await f.evaluate((c) => { const st = window.__hc.state().groove; if (st && c.energy != null) st.energy = c.energy; window.__hc.section(c.section); }, c);
      }
      const beat = seg.bpm ? ms / (60000 / seg.bpm) : null;
      const clip = await page.evaluate(([a, b, c]) => window.__shot(a, b, c), [seg.name, seg.sub, beat]);
      await enc.push(await page.screenshot({ type: 'png', clip }));
      await page.clock.runFor(step);
    }
    if (seg.reduced) await page.emulateMedia({ reducedMotion: 'no-preference' });
    audio.push({ dur: n / FPS, bpm: seg.bpm, style: seg.style, first: 0, level: seg.reduced ? 0.8 : 1 });
    process.stdout.write(seg.name + ' | ');
  }
  const ev = await page.evaluate(() => window.VORadioOffice.inspect().events.slice(-12));
  const secs = await enc.finish(clickTrack(audio));
  console.log('\nwrote', out, secs.toFixed(1) + 's', fs.statSync(out).size, 'bytes; errors:', JSON.stringify(errors.slice(0, 5)));
  console.log('last events', JSON.stringify(ev).slice(0, 600));
  await ctx.close();
} finally { await browser.close(); }
