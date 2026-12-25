// No flicker in 3D High: two faces of different colours never share a plane where they can be seen. The graphics card would
// pick the front one pixel by pixel, anew for every view (z-fighting: the monitor stands had it).
//
// An office with every piece, every desk variant, walls that meet in every way and a few people is opened in the real page,
// in Smooth and in Voxel. All triangles are read from the page and measured: inside one piece every pair of faces, between
// pieces those that touch. Two pieces are settled when the renderer gives them different depth steps (stack-hi.js stepOf).
// Whether a spot can be seen is asked by looking at it from nine sides at the camera's own angle.
// Skips without a browser. Run: PLAYWRIGHT_CORE_PATH=... node tests/test_stack_planes.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { APP, findChrome, launch, loadPlaywright, makeOffice, openPage, skip, startOffice } from './test_org_visuals_lib.mjs';

const NAME = 'test_stack_planes', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

const box = { window: {} };
vm.createContext(box);
for (const f of ['desk', 'boss-desk']) vm.runInContext(fs.readFileSync(APP + '/furniture-variants/' + f + '.js', 'utf8'), box);
const defs = new Set(['desk', 'bossDesk', 'couch', 'engLounge', 'plant', 'tallPlant', 'floorLamp', 'tv', 'bookshelf', 'coffeeTable', 'endTable', 'trashCan', 'petBed', 'petBowl']);
for (const f of fs.readdirSync(APP + '/stack/models')) for (const m of fs.readFileSync(APP + '/stack/models/' + f, 'utf8').matchAll(/S\.def\('([a-zA-Z]+)'/g)) defs.add(m[1]);
const pieces = [...[...defs].sort().map(t => [t]), ...box.window.VO_FURNITURE_VARIANTS.map(v => [v.type, v.id])];
const WALL = new Set(['clock', 'interactiveWindow', 'window', 'noticeBoard', 'branchSign', 'textLabel', 'whiteboard', 'dartBoard', 'branchBoard']);

function everything() {
  const furniture = [], cols = 9; let k = 0, w = 0;
  for (const [type, variant] of pieces) {
    const wall = WALL.has(type), n = wall ? w++ : k++;
    furniture.push({ id: 'z' + furniture.length, type, ...(variant ? { variant } : {}), x: wall ? 90 + n * 150 : 130 + (n % cols) * 230, y: wall ? 34 : 300 + Math.floor(n / cols) * 210,
      ...(type === 'textLabel' ? { text: 'Label' } : {}), ...(/^branch/.test(type) ? { branchId: 'ENG' } : {}) });
  }
  const top = 380 + Math.ceil(k / cols) * 210, office = makeOffice({ n: 6, boards: false });
  // the people sit under everything else; then two rooms of different colours that share walls, with T joints and a crossing
  office.agents.forEach((a, i) => { a.desk = { x: 120 + i * 110, y: top }; furniture.push({ id: 'd' + i, type: 'desk', x: 120 + i * 110, y: top, assignedTo: a.id }); });
  const T = Math.ceil((top + 80) / 40), wall = (x1, y1, x2, y2, color) => ({ x1, y1, x2, y2, color, trimColor: '#d2d4da', trim2Color: '#2e3e6b' });
  const interior = [wall(2, T, 14, T, '#5a73b9'), wall(2, T, 2, T + 8, '#8a4197'), wall(14, T, 14, T + 8, '#987041'), wall(2, T + 8, 20, T + 8, '#5c8238'), wall(8, T, 8, T + 8, '#b3a24d'),
    wall(5, T + 4, 11, T + 4, '#6f326f'), wall(20, T + 2, 20, T + 8, '#5a73b9'), wall(17, 1, 17, 5, '#726a31')];
  return { ...office, canvasWidth: 130 + cols * 230, canvasHeight: (T + 10) * 40, furniture, walls: { ...office.walls, sections: [{ x: 0, w: 130 + cols * 230, color: '#55606a', accentColor: '#3b444c' }], interior } };
}

// Runs in the page. -> { pieces, triangles, found: [[seen px, what, where in the piece]] }
const measure = ({ smooth }) => {
  const S = window.VOStack, now = performance.now(), list = S.collect(now, S.lightEnv(now)), R = S.state.renderer, EPS = 0.004, LEAST = 0.4;
  const T = [], from = [], name = [];
  list.forEach((it, i) => {
    const m = it.mesh, kind = m ? String(m.owner || '').split('|')[0] : '';
    from[i] = [T.length, T.length];
    if (!m || !m.alive || it.alpha === 0) return;
    const lim = it.maxZ != null ? Math.max(0, Math.min(m.n, Math.floor(it.maxZ - m.oz))) : m.n;
    if (!lim) return;
    const d = (smooth && (lim === m.n || kind === 'wall') && S.highForm(m, lim, 2048)) || S._meshVoxels(R.atlas, m, lim, false);
    if (!d) return;
    name[i] = String(m.owner);
    const c = Math.cos(it.turn || 0), s = Math.sin(it.turn || 0), P = d.pos, C = d.col, z0 = it.z || 0;
    const at = k => { const x = P[k * 4], y = P[k * 4 + 1]; return [it.x + x * c - y * s, it.y + x * s + y * c, z0 + P[k * 4 + 2]]; };
    for (let j = 0; j < d.idx.length; j += 3) {
      const p = [at(d.idx[j]), at(d.idx[j + 1]), at(d.idx[j + 2])], u = [0, 1, 2].map(k => p[1][k] - p[0][k]), v = [0, 1, 2].map(k => p[2][k] - p[0][k]);
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...n);
      if (l < 0.02) continue;
      n = n.map(q => q / l);
      const lead = n.find(q => Math.abs(q) > 1e-4);
      if (lead < 0) n = n.map(q => -q);
      const q = d.idx[j] * 4;
      T.push({ p, n, d: n[0] * p[0][0] + n[1] * p[0][1] + n[2] * p[0][2], c: [C[q], C[q + 1], C[q + 2]], mat: Math.round(P[q + 3]) >> 3, i });
    }
    from[i][1] = T.length;
  });
  const hull = list.map((_, i) => { const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (let k = from[i][0]; k < from[i][1]; k++) for (const v of T[k].p) for (let a = 0; a < 3; a++) { b[a] = Math.min(b[a], v[a]); b[a + 3] = Math.max(b[a + 3], v[a]); } return b; });
  const planes = list.map((_, i) => { const m = new Map(); for (let k = from[i][0]; k < from[i][1]; k++) { const t = T[k], key = t.n.map(v => Math.round(v * 100)).join() + ',' + Math.round(t.d / 0.05); m.has(key) ? m.get(key).push(k) : m.set(key, [k]); } return m; });
  // the common part of two triangles in one plane: its size and middle
  const common = (a, b) => {
    const D = [0, 1, 2].reduce((m, k) => (Math.abs(a.n[k]) > Math.abs(a.n[m]) ? k : m), 0), u = (D + 1) % 3, v = (D + 2) % 3;
    let poly = a.p.map(p => [p[u], p[v]]), Q = b.p.map(p => [p[u], p[v]]);
    const size = p => { let s = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; s += p[i][0] * q[1] - q[0] * p[i][1]; } return s / 2; };
    if (size(Q) < 0) Q.reverse();
    for (let i = 0; i < 3 && poly.length; i++) {
      const p = Q[i], q = Q[(i + 1) % 3], side = r => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), out = [];
      poly.forEach((r, j) => { const t = poly[(j + 1) % poly.length], sr = side(r), st = side(t); if (sr >= 0) out.push(r); if ((sr > 0 && st < 0) || (sr < 0 && st > 0)) { const k = sr / (sr - st); out.push([r[0] + (t[0] - r[0]) * k, r[1] + (t[1] - r[1]) * k]); } });
      poly = out;
    }
    if (poly.length < 3) return null;
    const m = [0, 1].map(k => poly.reduce((s, p) => s + p[k], 0) / poly.length), P = [];
    P[u] = m[0]; P[v] = m[1]; P[D] = (a.d - a.n[u] * m[0] - a.n[v] * m[1]) / a.n[D];
    return { area: Math.abs(size(poly)) / Math.abs(a.n[D]), P };
  };
  const step = list.map(it => (it.mesh ? R && S.state.hi.stepOf(it, it.mesh) : 0)), found = new Map();
  const pair = (x, y) => {
    const a = T[x], b = T[y];
    if (Math.abs(a.d - b.d) > EPS || (a.i !== b.i && step[a.i] !== step[b.i])) return;
    if (a.mat === b.mat && a.c.every((v, k) => Math.abs(v - b.c[k]) < 9)) return;
    if (a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2] < 0.9999) return;
    const r = common(a, b);
    if (!r || r.area < LEAST) return;
    const key = [...new Set([name[a.i], name[b.i]])].sort().join(' + ') + ' ' + [a.c.join(), b.c.join()].sort().join(' / ');
    if (!found.has(key)) found.set(key, []);
    found.get(key).push([r, a.i, b.i, a.n]);
  };
  const touch = (t, b) => [0, 1, 2].every(a => Math.max(t.p[0][a], t.p[1][a], t.p[2][a]) >= b[a] - 0.01 && Math.min(t.p[0][a], t.p[1][a], t.p[2][a]) <= b[a + 3] + 0.01);
  const each = (i, j) => { for (const [key, l] of planes[i]) { const h = key.split(','), n = +h[3]; for (const m of i === j ? [n] : [n - 1, n, n + 1]) { const q = planes[j].get(h[0] + ',' + h[1] + ',' + h[2] + ',' + m); if (!q) continue; if (i === j) l.forEach((x, k) => { for (let o = k + 1; o < l.length; o++) pair(x, l[o]); }); else { const Q = q.filter(k => touch(T[k], hull[i])); l.filter(k => touch(T[k], hull[j])).forEach(x => Q.forEach(y => pair(x, y))); } } } };
  const order = list.map((_, i) => i).filter(i => from[i][1] > from[i][0]).sort((a, b) => hull[a][0] - hull[b][0]);
  order.forEach((i, k) => { if (smooth) each(i, i); for (let o = k + 1; o < order.length && hull[order[o]][0] <= hull[i][3] + 0.01; o++) { const a = hull[i], b = hull[order[o]]; if (a[1] <= b[4] + 0.01 && b[1] <= a[4] + 0.01 && a[2] <= b[5] + 0.01 && b[2] <= a[5] + 0.01) each(i, order[o]); } });
  const cam = S.cam(), views = [-30, 0, 45, 90, 135, 180, 225, 270, 315].map(g => { const y = g * Math.PI / 180, v = [cam.spacing * Math.sin(y), cam.spacing * Math.cos(y), cam.squash], l = Math.hypot(...v); return v.map(q => q / l); });
  const covered = (O, D, near) => near.some(i => { for (let k = from[i][0]; k < from[i][1]; k++) { const [a, b, c] = T[k].p, e = [0, 1, 2].map(q => b[q] - a[q]), f = [0, 1, 2].map(q => c[q] - a[q]), h = [D[1] * f[2] - D[2] * f[1], D[2] * f[0] - D[0] * f[2], D[0] * f[1] - D[1] * f[0]], det = e[0] * h[0] + e[1] * h[1] + e[2] * h[2]; if (Math.abs(det) < 1e-9) continue; const s = [0, 1, 2].map(q => O[q] - a[q]), u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det; if (u < 0 || u > 1) continue; const q = [s[1] * e[2] - s[2] * e[1], s[2] * e[0] - s[0] * e[2], s[0] * e[1] - s[1] * e[0]], v = (D[0] * q[0] + D[1] * q[1] + D[2] * q[2]) / det; if (v < 0 || u + v > 1) continue; const t = (f[0] * q[0] + f[1] * q[1] + f[2] * q[2]) / det; if (t > 0.03 && t < 260) return true; } return false; });
  const out = [];
  for (const [key, spots] of found) {
    let seen = 0, where = null;
    for (const [r, i, j, n] of spots.slice(0, 60)) {
      const near = order.filter(k => k === i || k === j || [0, 1, 2].every(a => r.P[a] > hull[k][a] - 1 && r.P[a] < hull[k][a + 3] + 1));
      // (a face looked at along its own plane is not seen)
      if (views.some(v => Math.abs(v[0] * n[0] + v[1] * n[1] + v[2] * n[2]) > 0.02 && !covered(r.P.map((p, a) => p + v[a] * 0.02), v, near))) { seen += r.area; where = where || r.P.map((p, a) => +(p - [list[i].x, list[i].y, list[i].z || 0][a]).toFixed(1)); }
    }
    if (seen > LEAST) out.push([+seen.toFixed(1), key.slice(0, 160), where]);
  }
  return { pieces: order.length, triangles: T.length, found: out.sort((a, b) => b[0] - a[0]) };
};

const server = await startOffice(everything()), browser = await launch(playwright);
try {
  for (const [mode, smooth] of [['3dhi-smooth', true], ['3dhi', false]]) {
    const { page, context, errors } = await openPage(browser, server, { mode });
    const missing = await page.evaluate(() => officeConfig.furniture.filter(f => !VOStack.defOf(f)).map(f => f.type));
    assert.deepEqual(missing, [], 'every piece has a 3D model');
    const r = await page.evaluate(measure, { smooth });
    assert.ok(r.pieces > 150 && r.triangles > 60000, 'the whole office was measured: ' + r.pieces + ' / ' + r.triangles);
    assert.deepEqual(r.found, [], mode + ': [px that can be seen, the two faces, where]');
    pass(mode + ': ' + r.triangles + ' faces of ' + r.pieces + ' parts, none shares a plane with another where it can be seen');

    // seen from behind the back wall is cut down: what hangs on it is not left in the air
    const hung = y => page.evaluate(async y => { VOStack.setYaw(y * Math.PI / 180); VOStack.snapCam(); const now = performance.now(), wall = VOStack.wallFace(), l = VOStack.collect(now, VOStack.lightEnv(now)); return { cut: VOStack.backCut(), hung: l.filter(i => /^f\|(clock|window|interactiveWindow|noticeBoard|branchSign|textLabel)\|/.test(i.mesh && i.mesh.owner) && i.y === wall).length, posts: l.filter(i => /^wall\|post/.test(i.mesh && i.mesh.owner)).length }; }, y);
    const front = await hung(-30), back = await hung(150);
    assert.ok(front.cut === null && front.hung >= 6, JSON.stringify(front)); assert.ok(back.cut > 0 && back.hung === 0, JSON.stringify(back));
    assert.equal(front.posts, 8, 'a post where two walls meet: four corners, three T joints and a crossing, one each');
    pass(mode + ': nothing hangs in the air when the wall behind it is cut down; every joint of two walls has its post');
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); await server.close(); }
console.log(passed + ' passed');
