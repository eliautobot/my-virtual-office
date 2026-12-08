// Review reel, classic look: every dance move for two bars at 120 BPM, seen from the front, both sides and the back
// (and seated where the move has a seated form), drawn by the office's own Agent.draw on the fixture office, frame by
// frame on an exact beat grid, with a drum click on the soundtrack.
//   PLAYWRIGHT_CORE_PATH=... node tools/radio-reel/reel-moves2d.mjs <out.mp4> [moves=id,id] [fps=24]
import fs from 'node:fs';
import { loadPlaywright, findChrome, openOffice } from '../../tests/radio/lib.mjs';
import { Encoder } from './encode.mjs';
import { clickTrack } from './click.mjs';

const [out, movesArg, fpsArg] = process.argv.slice(2);
const FPS = Number(fpsArg || 24), BPM = 120, BEATS = 8;
const pw = loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
try {
  const { page, errors } = await openOffice(browser, { agents: 2, studio: false, graphics: '2d' });
  const ids = movesArg ? movesArg.split(',') : await page.evaluate(() => window.VORadioMoves.MOVES.map((m) => m.id));
  await page.evaluate(() => {
    const a = agents[0];
    a.update = function () {};
    const TW = 56, TH = 76, S = 4, W0 = 1280, H0 = 720;
    const out = document.createElement('canvas'); out.width = W0; out.height = H0;
    const og = out.getContext('2d');
    const tile = (m, t, view, seated) => {
      Object.assign(a, { isSitting: false, state: 'idle', idleAction: null, meetingId: null, carryItem: null, _lifePose: null, _lifeCarry: null,
        _sigMove: null, _react: null, _dIdle: null, tick: 10, faceDir: 1, blinkTimer: 0, _forceView: null, _lastSeat: null, _seatT: 1, _seatFrom: null,
        x: 300, y: 300, targetX: 300, targetY: 300, _prevTargetX: 300, _prevTargetY: 300, _walkFace: null, _pvx: 300, _pvy: 300 });
      a._dance = null;
      a._dancePreview = { move: m.id, t: t, still: false, amp: 0.9 };
      a._danceView = null;
      let item = null;
      if (seated) { item = { id: 'dk', type: 'desk', x: 300, y: 300, rotation: 0 }; officeConfig.furniture = [item]; a.isSitting = true; a.desk = { x: 300, y: 300 }; a._danceSeat = true; }
      else { officeConfig.furniture = []; a.desk = { x: -999, y: -999 }; a._forceView = view; a._danceSeat = false; }
      const cv = document.createElement('canvas'); cv.width = TW; cv.height = TH;
      const g = cv.getContext('2d'), s = window.ctx; window.ctx = g;
      try {
        g.setTransform(1, 0, 0, 1, -(300 - TW / 2), -(300 - (TH - 14)));
        g.fillStyle = '#d3c8b8'; g.fillRect(300 - TW / 2, 300 - TH, TW, TH + 20);
        if (item) drawFurnitureItem(item, { staticOnly: true });
        const ents = [a].concat(item ? _tallFurnitureEntries() : []); ents.sort(_entitySortCompare); _drawSortedGroup(ents);
      } finally { window.ctx = s; }
      return cv;
    };
    window.__reel = (id, idx, total, t) => {
      const M = window.VORadioMoves, m = M.spec(id);
      og.imageSmoothingEnabled = false;
      og.fillStyle = '#20232a'; og.fillRect(0, 0, W0, H0);
      og.fillStyle = '#9aa0ab'; og.font = '16px monospace';
      og.fillText('Radio Studio · dance moves · classic 2D · 120 BPM', 32, 36);
      og.fillStyle = '#ffffff'; og.font = 'bold 34px sans-serif';
      og.fillText(idx + '/' + total + '  ' + m.label, 32, 84);
      og.fillStyle = '#b0bec5'; og.font = '17px monospace';
      const meta = ['tier ' + m.tier, (m.styles || ['any']).join(' / '), m.beats + '-beat loop'];
      if (m.silly) meta.push('silly'); if (m.seated === 'only') meta.push('seated only'); if (m.seated === 'yes') meta.push('also seated');
      if (m.still) meta.push('reduced-motion safe'); if (m.special) meta.push('special: ' + (id === 'dropjump' ? 'the drop' : 'working agents'));
      og.fillText(meta.join('  ·  '), 32, 114);
      const tiles = [];
      if (m.seated !== 'only') [['down', 'front'], ['right', 'right side'], ['up', 'back'], ['left', 'left side']].forEach(([v, l]) => tiles.push([tile(m, t, v, false), l]));
      if (m.seated !== 'no') tiles.push([tile(m, t, 'down', true), 'seated']);
      const tw = TW * S, gap = 18, x0 = Math.round((W0 - tiles.length * tw - (tiles.length - 1) * gap) / 2), y0 = 160;
      tiles.forEach(([cv, l], i) => {
        const x = x0 + i * (tw + gap);
        og.drawImage(cv, x, y0, tw, TH * S);
        og.fillStyle = '#9aa0ab'; og.font = '15px monospace'; og.textAlign = 'center'; og.fillText(l, x + tw / 2, y0 + TH * S + 24); og.textAlign = 'left';
      });
      // the beat: four lamps (the bar), the lit one flashing on its downbeat, and the count
      const b = Math.floor(t + 1e-6), fr = t - b, inBar = ((b % 4) + 4) % 4;
      for (let k = 0; k < 4; k++) {
        const on = k === inBar, cx = W0 / 2 - 66 + k * 44, cy = 650;
        og.beginPath(); og.arc(cx, cy, on ? 14 : 11, 0, Math.PI * 2);
        og.fillStyle = on ? `rgba(255, ${k === 0 ? 82 : 196}, ${k === 0 ? 82 : 64}, ${0.35 + 0.65 * Math.max(0, 1 - fr * 2.2)})` : '#3a3f4a';
        og.fill();
      }
      og.fillStyle = '#9aa0ab'; og.font = '15px monospace'; og.fillText('beat ' + (t + 1).toFixed(2), W0 / 2 + 120, 656);
      return out.toDataURL('image/png');
    };
  });
  const enc = new Encoder(out, FPS);
  const perMove = Math.round(BEATS * 60 / BPM * FPS);
  for (let i = 0; i < ids.length; i++) {
    for (let f = 0; f < perMove; f++) {
      const t = f / FPS * BPM / 60;
      const url = await page.evaluate(([id, i, n, t]) => window.__reel(id, i, n, t), [ids[i], i + 1, ids.length, t]);
      await enc.push(Buffer.from(url.split(',')[1], 'base64'));
    }
    process.stdout.write(ids[i] + ' ');
  }
  const secs = await enc.finish(clickTrack([{ dur: ids.length * BEATS * 60 / BPM, bpm: BPM, style: 'dance' }]));
  console.log('\nwrote', out, secs.toFixed(1) + 's', fs.statSync(out).size, 'bytes; errors:', JSON.stringify(errors.slice(0, 5)));
} finally { await browser.close(); }
