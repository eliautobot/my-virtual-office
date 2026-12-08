// Office life decor on wall pieces (decor.js): the 3D view takes each wall piece's decor into its scene
// (window.VOStack.decorSink) so people walking past stand in front of it; without a sink (classic view), or for a piece
// the sink refuses, the decor is drawn on the static layer as before. Also: a plain window's snow stays on its sill
// (it ran 22 px past the frame when the decor still thought a window was 60 px wide).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.resolve(here, '..', 'app', 'office-life', 'decor.js'), 'utf8');
const P = (y, m, d) => ({ year: y, month: m, day: d, hour: 12, minute: 0, weekday: 3 });
let passed = 0;
const pass = (name) => { passed++; console.log(`[PASS] ${name}`); };

function world(parts, { board = true, sink } = {}) {
  const plain = { type: 'window', x: 100, y: 20 }, weather = { type: 'interactiveWindow', x: 300, y: 20 };
  const nb = { type: 'noticeBoard', x: 500, y: 30 };
  const furn = { window: [plain], interactiveWindow: [weather], noticeBoard: board ? [nb] : [], plant: [], tallPlant: [], desk: [], bossDesk: [], whiteboard: [] };
  const host = {
    agents: () => [], agent: () => null, weather: () => ({ condition: 'sunny', lat: 40.7 }), invalidateStatic() {},
    spots: () => (board ? { noticeBoard: { x: nb.x, y: nb.y, w: 40, h: 30, item: nb, kind: 'noticeBoard' } } : {}),
    furniture: (t) => furn[t] || [], editMode: () => false, view: () => ({ worldW: 1000 }), wallHeight: () => 90,
  };
  const sprites = [];
  const sp = { draw: (ctx, name, x, y) => { sprites.push({ ctx, name, x, y }); if (ctx) ctx.fillRect(x, y, 1, 1); }, label: () => null };
  const defs = {};
  const life = {
    host: () => host, sprites: () => sp, settings: () => ({ enabled: true, features: { seasons: true }, seasons: {} }),
    isOn: () => true, officeParts: () => Object.assign({}, parts), day: () => '2026-12-24', t: (k) => k, ordinal: () => 'th',
    clip: (s) => s, addText() {}, feature(name, def) { defs[name] = def; if (def.init) def.init(life); return def; },
  };
  const glow = {};
  const win = { VOLife: life, VOOfficeGlow: { set: (k, v) => { glow[k] = v; }, clear() {} } };
  if (sink) win.VOStack = { decorSink: sink };
  const ctx = vm.createContext({ window: win, console, JSON, Date });
  vm.runInContext(SRC, ctx, { filename: 'decor.js' });
  defs.decor.onState({ today: {} });
  const rects = [];
  const g = { fillStyle: '', fillRect(x, y, w, h) { rects.push({ c: this.fillStyle, x, y, w, h }); } };
  defs.decor.drawStatic(g, 'all');
  return { rects, sprites, glow, plain, weather, nb };
}
const white = (r) => r.c === '#ffffff';
const within = (rs, x0, x1) => rs.filter((r) => r.x >= x0 && r.x + r.w <= x1);

// 1. classic view (no sink): the snow is drawn, on the sill of each window
{
  const w = world(P(2026, 12, 10));
  const snowPlain = within(w.rects.filter(white), 0, 250), snowWeather = within(w.rects.filter(white), 250, 450);
  assert.ok(snowPlain.length && snowWeather.length, 'snow on both windows');
  const right = Math.max(...snowPlain.map((r) => r.x + r.w)), left = Math.min(...snowPlain.map((r) => r.x));
  assert.ok(left >= w.plain.x - 6 && right <= w.plain.x + 44, `plain window snow ${left}..${right} stays on its sill (x-4..x+40, a 2-4 px overhang)`);
  const band = snowPlain.find((r) => r.w >= 40);
  assert.equal(band.y, w.plain.y + 41, 'the snow band lies on the sill top (y + 41)');
  pass('classic view: winter snow drawn on each window, the plain window\'s within its sill');
}

// 2. 3D view: the sink takes every wall piece's decor; nothing of it is drawn on the overlay
{
  const got = [];
  const w = world(P(2026, 12, 24), { sink: (e) => { got.push(e); return true; } });
  assert.equal(w.rects.filter(white).filter((r) => r.y < 90).length, 0, 'no snow drawn over the scene');
  const byType = Object.fromEntries(got.map((e) => [e.item ? e.item.type : 'wall', e]));
  assert.deepEqual(Object.keys(byType).sort(), ['interactiveWindow', 'noticeBoard', 'window'], 'one entry per wall piece');
  assert.equal(byType.window.item, w.plain);
  assert.equal(byType.window.key, 'window|snow:-4,-4,44,46|lights:-4,-4,44,46', 'the key names what is drawn, relative to the piece');
  assert.ok(/^noticeBoard\|lights:0,0,40,30\|ribbon#/.test(byType.noticeBoard.key), byType.noticeBoard.key);
  for (const e of got) {
    const r = [], g = { fillStyle: '', fillRect(x, y, ww, h) { r.push({ c: this.fillStyle, x, y, w: ww, h }); } };
    e.draw(g);
    assert.ok(r.length, `${e.key}: its drawing draws`);
    for (const q of r) assert.ok(q.x >= e.box.x && q.y >= e.box.y && q.x + q.w <= e.box.x + e.box.w && q.y + q.h <= e.box.y + e.box.h, `${e.key}: inside its box`);
  }
  assert.ok((w.glow.decor || []).length >= 3, 'the year-end bulbs still glow (glow points kept when the scene draws them)');
  pass('3D view: the sink gets one entry per wall piece (item, key, box, draw), the overlay draws none of it, glow kept');
}

// 3. a piece the sink refuses (a whiteboard standing in the room) is drawn on the overlay as before
{
  const w = world(P(2026, 12, 10), { sink: (e) => e.item && e.item.type !== 'window' });
  assert.ok(within(w.rects.filter(white), 0, 250).length, 'refused: drawn here');
  assert.equal(within(w.rects.filter(white), 250, 450).length, 0, 'taken: not drawn here');
  pass('a piece the sink refuses is drawn on the overlay');
}

// 4. the banner with no notice board: an entry without a piece, anchored on the top wall strip
{
  const got = [];
  world(P(2026, 12, 24), { board: false, sink: (e) => { got.push(e); return true; } });
  const banner = got.find((e) => !e.item);
  assert.ok(banner && banner.anchor && /^wall\|ribbon#/.test(banner.key), JSON.stringify(banner && banner.key));
  pass('the banner without a board: an entry anchored on the top wall');
}
console.log(`${passed}/4 passed`);
