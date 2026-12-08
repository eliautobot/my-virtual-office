// The dance moves, classic look: a contact sheet of every move at beat phases in the front, side and back views (and
// seated), drawn by the office's own Agent.draw on the fixture office (tests/radio/lib.mjs). For reviewing the moves.
//   PLAYWRIGHT_CORE_PATH=... node tools/radio-reel/sheet2d.mjs <out.png | outdir/> [moves=id,id] [phases=8] [scale=3]
// An out path ending in / writes one sheet per move into that folder.
import fs from 'node:fs';
import { loadPlaywright, findChrome, openOffice } from '../../tests/radio/lib.mjs';

const [out, movesArg, phasesArg, scaleArg, viewsArg] = process.argv.slice(2);
const pw = loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
try {
  const { page, errors } = await openOffice(browser, { agents: 2, studio: false, graphics: '2d' });
  const perMove = out.endsWith('/');
  const ids = movesArg ? movesArg.split(',') : await page.evaluate(() => window.VORadioMoves.MOVES.map((m) => m.id));
  const group = Number(process.env.GROUP || 1);
  const jobs = [];
  if (perMove) for (let i = 0; i < ids.length; i += group) jobs.push([ids.slice(i, i + group).join(','), out + 'move-' + ids.slice(i, i + group).join('+') + '.png']);
  else jobs.push([ids.join(','), out]);
  if (perMove) fs.mkdirSync(out, { recursive: true });
  for (const [list, file] of jobs) {
  const url = await page.evaluate(([moveList, nPh, S, viewList]) => {
    const M = window.VORadioMoves;
    const moves = (moveList ? moveList.split(',') : M.MOVES.map((m) => m.id)).map((id) => M.spec(id)).filter(Boolean);
    const a = agents[0];
    a.update = function () {};
    const views = viewList ? viewList.split(',').filter((v) => v !== 'seated') : ['down', 'right', 'up', 'left'];
    const withSeat = !viewList || viewList.split(',').indexOf('seated') >= 0;
    const TW = 56, TH = 76, PAD = 4, LW = 92;
    const cols = [];
    const tile = (m, t, view, seated, mirror) => {
      Object.assign(a, { isSitting: false, state: 'idle', idleAction: null, meetingId: null, carryItem: null, _lifePose: null, _lifeCarry: null,
        _sigMove: null, _react: null, _dIdle: null, tick: 10, faceDir: 1, blinkTimer: 0, _forceView: null, _lastSeat: null, _seatT: 1, _seatFrom: null,
        x: 300, y: 300, targetX: 300, targetY: 300, _prevTargetX: 300, _prevTargetY: 300, _walkFace: null, _pvx: 300, _pvy: 300 });
      a._dance = null;
      a._dancePreview = { move: m.id, t: t, still: false };
      a._danceView = null;
      let item = null;
      if (seated) { item = { id: 'dk', type: 'desk', x: 300, y: 300, rotation: 0 }; officeConfig.furniture = [item]; a.isSitting = true; a.desk = { x: 300, y: 300 }; a._danceSeat = true; }
      else { officeConfig.furniture = []; a.desk = { x: -999, y: -999 }; a._forceView = view; a._danceSeat = false; }
      if (mirror) a._dancePreview.mirror = true;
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
    const rows = [];
    moves.forEach((m) => {
      const n = nPh, ts = []; for (let i = 0; i < n; i++) ts.push(i * m.beats / n);
      if (m.seated !== 'only') views.forEach((v) => rows.push([m.label + ' ' + v + ' (' + m.beats + 'b)', ts.map((t) => tile(m, t, v, false))]));
      if (m.seated !== 'no' && withSeat) rows.push([m.label + ' seated', ts.map((t) => tile(m, t, 'down', true))]);
    });
    const ncols = Math.max(...rows.map((r) => r[1].length));
    const sheet = document.createElement('canvas');
    sheet.width = LW + ncols * (TW * S + PAD); sheet.height = rows.length * (TH * S + PAD);
    const sg = sheet.getContext('2d'); sg.fillStyle = '#20232a'; sg.fillRect(0, 0, sheet.width, sheet.height); sg.imageSmoothingEnabled = false; sg.font = '11px monospace';
    rows.forEach(([label, tiles], r) => {
      const y = r * (TH * S + PAD);
      sg.fillStyle = '#eee';
      label.split(' ').reduce((acc, w) => { if ((acc[acc.length - 1] + ' ' + w).length > 12) acc.push(w); else acc[acc.length - 1] += ' ' + w; return acc; }, ['']).forEach((ln, i) => sg.fillText(ln.trim(), 4, y + 16 + i * 13));
      tiles.forEach((cv, c) => sg.drawImage(cv, LW + c * (TW * S + PAD), y, TW * S, TH * S));
    });
    return sheet.toDataURL('image/png');
  }, [list, Number(phasesArg || 8), Number(scaleArg || 3), viewsArg || '']);
  fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  console.log('wrote', file, fs.statSync(file).size, 'bytes');
  }
  console.log('errors:', JSON.stringify(errors.slice(0, 5)));
} finally { await browser.close(); }
