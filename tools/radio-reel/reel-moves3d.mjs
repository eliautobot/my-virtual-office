// Review reel, 3D look: every dance move for three bars at 120 BPM by three dancers in step (two builds of figure),
// while the diorama turns once around them, so every move is seen from the front, both sides and the back. The office's
// own 3D renderer on the fixture office, stepped frame by frame on an exact beat grid, with a drum click.
//   PLAYWRIGHT_CORE_PATH=... node tools/radio-reel/reel-moves3d.mjs <out.mp4> [moves=id,id] [fps=20]
// YAWS=-30,60 (env): instead of turning, each move once per fixed view (a close look); ZOOM=1 (env) closer
import fs from 'node:fs';
import { loadPlaywright, findChrome, openOffice } from '../../tests/radio/lib.mjs';
import { gpuArgs } from './gpu.mjs';
import { Encoder } from './encode.mjs';
import { clickTrack } from './click.mjs';

const [out, movesArg, fpsArg] = process.argv.slice(2);
const FPS = Number(fpsArg || 20), BPM = 120, N = 3;
const FIXED = process.env.YAWS ? process.env.YAWS.split(',').map(Number) : null, BEATS = FIXED ? 8 : 12, ZOOM = process.env.ZOOM ? 0.9 : 0.66;
const pw = loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'].concat(gpuArgs()) });
try {
  const { page, errors } = await openOffice(browser, { agents: N, studio: false, graphics: '3d', viewport: { width: 1280, height: 800 }, dpr: 2 });
  await page.waitForFunction(() => window.VOStack && window.VOStack.on && window.VOStack.on(), null, { timeout: 30000 });
  const ids = movesArg ? movesArg.split(',') : await page.evaluate(() => window.VORadioMoves.MOVES.map((m) => m.id));
  await page.evaluate(async ([n, zk]) => {
    officeConfig.furniture = officeConfig.furniture.filter((f) => f.type !== 'desk');
    _invalidateStaticLayer(); buildCollisionGrid();
    agents.forEach((a, i) => {
      a.update = function () {};
      const x = 560 + i * 48, y = 470;
      Object.assign(a, { x, y, targetX: x, targetY: y, _prevTargetX: x, _prevTargetY: y, isSitting: false, state: 'idle', idleAction: null,
        desk: { x: -999, y: -999 }, faceDir: 1, carryItem: null, _path: null });
    });
    window.__stage = { x: 560 + (n - 1) * 24, y: 452 };
    window.__zoomK = zk;
    // the caption and the bar's four beat lamps, over the picture
    const box = document.createElement('div');
    box.id = 'reel-cap';
    box.style.cssText = 'position:fixed;left:0;top:0;width:640px;box-sizing:border-box;padding:9px 14px 18px;z-index:99999;pointer-events:none;font-family:sans-serif;color:#fff;background:linear-gradient(rgba(20,22,28,.85),rgba(20,22,28,0))';
    box.innerHTML = '<div style="font:8px monospace;color:#cfd8dc">Radio Studio · dance moves · 3D · 120 BPM</div><div id="rc-t" style="font:bold 16px sans-serif;margin-top:3px"></div><div id="rc-m" style="font:8.5px monospace;color:#cfd8dc;margin-top:2px"></div>';
    const lamps = document.createElement('div');
    lamps.id = 'reel-lamps';
    lamps.style.cssText = 'position:fixed;left:0;top:0;display:flex;gap:8px;align-items:center;z-index:99999;pointer-events:none;background:rgba(20,22,28,.7);padding:5px 9px;border-radius:12px';
    lamps.innerHTML = [0, 1, 2, 3].map((k) => `<div class="rl" style="width:11px;height:11px;border-radius:50%;background:#3a3f4a"></div>`).join('') + '<div id="rc-b" style="font:8px monospace;color:#cfd8dc;margin-left:5px;width:56px"></div>';
    document.body.appendChild(box); document.body.appendChild(lamps);
    window.__reel3 = (id, idx, total, t, yawDeg) => {
      const m = window.VORadioMoves.spec(id);
      agents.forEach((a) => { a._dancePreview = { move: id, t, still: false, amp: 0.9 }; a.isSitting = m.seated === 'only'; });
      window.VOStack.setYaw(yawDeg * Math.PI / 180);
      camera.zoom = getMaxZoom() * window.__zoomK; camera.x = window.__stage.x - W / 2; camera.y = window.__stage.y - H / 2; _cameraUserMoved(); clampCamera(); _markSceneDirty();
      document.getElementById('rc-t').textContent = idx + '/' + total + '  ' + m.label;
      const meta = ['tier ' + m.tier, (m.styles || ['any']).join(' / '), m.beats + '-beat loop'];
      if (m.silly) meta.push('silly'); if (m.seated === 'only') meta.push('seated only (on the spot here)'); if (m.special) meta.push('special');
      document.getElementById('rc-m').textContent = meta.join('  ·  ');
      const b = Math.floor(t + 1e-6), fr = t - b, inBar = ((b % 4) + 4) % 4;
      document.querySelectorAll('.rl').forEach((el, k) => {
        el.style.background = k === inBar ? `rgba(255, ${k === 0 ? 82 : 196}, ${k === 0 ? 82 : 64}, ${0.35 + 0.65 * Math.max(0, 1 - fr * 2.2)})` : '#3a3f4a';
      });
      document.getElementById('rc-b').textContent = 'beat ' + (t + 1).toFixed(2);
      // the shot: 640 x 360 CSS px around the dancers (2x device pixels: 1280 x 720), inside the office's canvas
      const p = _worldToScreen(window.__stage.x, window.__stage.y + 6, 12), cr = canvas.getBoundingClientRect();
      const cw = 640, ch = 360;
      const clip = { x: Math.round(Math.max(cr.left, Math.min(cr.right - cw, p.x - cw / 2))), y: Math.round(Math.max(cr.top, Math.min(cr.bottom - ch, p.y - ch / 2))), width: cw, height: ch };
      box.style.left = clip.x + 'px'; box.style.top = clip.y + 'px';
      lamps.style.left = (clip.x + cw / 2 - 80) + 'px'; lamps.style.top = (clip.y + ch - 34) + 'px';
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(clip))));
    };
  }, [N, ZOOM]);
  const enc = new Encoder(out, FPS);
  const perMove = Math.round(BEATS * 60 / BPM * FPS);
  let shots = 0;
  for (let i = 0; i < ids.length; i++) {
    for (const fixed of FIXED || [null]) {
      // (the view settles before the first frame: a new yaw takes a frame or two)
      await page.evaluate(([id, y]) => window.__reel3(id, 1, 1, 0, y), [ids[i], fixed != null ? fixed : -30]);
      await page.waitForTimeout(400);
      for (let f = 0; f < perMove; f++) {
        const t = f / FPS * BPM / 60;
        const yaw = fixed != null ? fixed : -30 + 360 * f / perMove;   // a fixed view, or one full turn of the diorama per move
        const clip = await page.evaluate(([id, i, n, t, y]) => window.__reel3(id, i, n, t, y), [ids[i], i + 1, ids.length, t, yaw]);
        await enc.push(await page.screenshot({ type: 'png', clip }));
      }
      shots++;
    }
    process.stdout.write(ids[i] + ' ');
  }
  const secs = await enc.finish(clickTrack([{ dur: shots * BEATS * 60 / BPM, bpm: BPM, style: 'dance' }]));
  console.log('\nwrote', out, secs.toFixed(1) + 's', fs.statSync(out).size, 'bytes; errors:', JSON.stringify(errors.slice(0, 5)));
} finally { await browser.close(); }
