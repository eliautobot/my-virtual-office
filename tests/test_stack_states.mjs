// Every look, state and move of a person has its counterpart in 2D and in the 3D styles (Retro and Voxel share one model,
// Smooth builds its own). The lists come from the page itself, so a new hat, costume, move or thing to carry is covered by
// being added. For each list the plain person and every entry are made and compared: no two may look the same in any style.
// (Smooth once gave a crown, a bow and a headband the same round cap, and no 3D style showed the signature moves.)
// Needs a browser, no server of the office. Run: PLAYWRIGHT_CORE_PATH=... node tests/test_stack_states.mjs
import assert from 'node:assert/strict';
import { findChrome, launch, loadPlaywright, makeOffice, openPage, skip, startOffice } from './test_org_visuals_lib.mjs';

const NAME = 'test_stack_states', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

const office = await startOffice(makeOffice({ n: 3, boards: false })), browser = await launch(playwright, { gpu: true });
try {
  const { page, errors } = await openPage(browser, office, { mode: '3dhi-smooth', width: 1000, height: 760, dpr: 1, reduced: false });
  await page.waitForFunction(() => window.VOStack && VOStack.on() && VOStack.chars && VOStack.chars._parts && typeof VOStack.highForm === 'function' && agents.length);
  await page.evaluate(() => {
    const S = VOStack, P = S.chars._parts, plain = { skinTone: '#fddcb5', hairStyle: 'short', hairColor: '#5d4037', eyebrowStyle: 'thick', eyeColor: '#212121', pantsColor: '#37474f', shirtStyle: 'tee' };
    const hash = list => { let h = 2166136261; for (let i = 0; i < list.length; i++) h = Math.imul(h ^ Math.round(list[i] * 8), 16777619); return h >>> 0; };
    const person = (look, more) => { const a = new Agent({ id: 'st', statusKey: 'st', name: 'S', emoji: '', role: '', color: '#1e88e5', gender: 'M', appearance: Object.assign({}, plain, look), _autoDesk: { x: 0, y: 0 } });
      a.x = a.targetX = 60; a.y = a.targetY = 90; a.desk = { x: 900, y: 900 }; a.isSitting = false; a.state = 'idle'; a.blinkTimer = 0; a.tick = 200; return Object.assign(a, more); };
    // the classic picture, from the front
    const flat = a => { const c = document.createElement('canvas'); c.width = 120; c.height = 130; const g = c.getContext('2d', { willReadFrequently: true }), was = window.ctx; window.ctx = g; try { a.draw(); } finally { window.ctx = was; } return hash(g.getImageData(0, 0, 120, 130).data); };
    // one part in the shared model and in Smooth
    const both = (m, owner) => { m.owner = owner; const v = []; m.each((x, y, z, c) => { v.push(x, y, z, c % 16777213); return null; }); const s = S.highForm(m, m.n, 4096); return { voxel: hash(v), smooth: s ? (hash(s.pos) ^ hash(s.col)) >>> 0 : 0, form: s }; };
    const head = (a, expr, closed, mouth) => both(P.buildHead(a, a.getAppearance(), expr || 'neutral', !!closed, mouth || null), 'ph|t');
    const torso = a => both(P.buildTorso(a, a.getAppearance()), 'pt|t');
    const arms = (pose, props) => both(P.buildArms({ sleeve: '#1565c0', fore: '#1565c0', hand: '#fddcb5' }, false, pose, 0, props || []), 'pa|#1565c0|#fddcb5|M|' + pose + '|0|');
    window.__st = { S, P, person, flat, head, torso, arms, plain, ids: l => l.map(o => o.id || o).filter(x => x && x !== 'none') };
  });
  // twins(list): the names in a list that look the same, by style
  const twins = rows => ['flat', 'voxel', 'smooth'].flatMap(k => { const by = new Map(), out = []; for (const r of rows) if (r[k] !== undefined) { if (by.has(r[k])) out.push(k + ': ' + by.get(r[k]) + ' = ' + r.name); else by.set(r[k], r.name); if (!r[k]) out.push(k + ': nothing for ' + r.name); } return out; });

  const looks = await page.evaluate(() => {
    const { person, flat, head, torso, ids } = __st, B = BODY_LOOKS, set = (key, list, part, more) => [null, ...list].map(id => { const a = person(id ? Object.assign({ [key]: id }, more) : {}), r = part(a); return { name: id || 'plain', flat: flat(a), voxel: r.voxel, smooth: r.smooth }; });
    return { headwear: set('headwear', ids(HEADWEAR_STYLES), head, { headwearColor: '#c62828' }), costumes: set('costume', ids(B.costumes), head), hair: set('hairStyle', ids(HAIR_STYLE_TABLE).filter(h => h !== 'short'), head),
      glasses: set('glasses', ['round', 'square', 'sunglasses'], head, { glassesColor: '#c62828' }), beards: set('facialHair', ['stubble', 'beard', 'goatee', 'mustache'], head, { facialHairColor: '#5d4037' }),
      neckwear: set('neckwear', ids(B.neckwear), torso, { neckwearColor: '#ffca28' }), tops: set('shirtStyle', ids(B.tops).filter(t => t !== 'tee'), torso) };
  });
  const SAME_IN_SMOOTH = { hair: 1, tops: 1 }; // small cuts may round to one shape in Smooth; the plain one must still differ from most
  for (const [k, rows] of Object.entries(looks)) {
    assert.ok(rows.length > 3, k + ': the list was read from the page');
    const bad = twins(rows).filter(t => !(SAME_IN_SMOOTH[k] && t.startsWith('smooth')));
    assert.deepEqual(bad, [], k + ': entries that look the same');
    if (SAME_IN_SMOOTH[k]) assert.ok(new Set(rows.map(r => r.smooth)).size >= rows.length * 0.7, k + ': Smooth tells them apart');
  }
  pass('looks: ' + Object.entries(looks).map(([k, r]) => (r.length - 1) + ' ' + k).join(', ') + ' are each their own in 2D, Voxel / Retro and Smooth');

  const faces = await page.evaluate(() => {
    const { person, head } = __st, a = person({}), rows = ['neutral', 'focused', 'stuck', 'happy', 'surprised', 'waiting'].map(e => ({ name: e, ...head(a, e) })); rows.push({ name: 'eyes closed', ...head(a, 'neutral', true) }, { name: 'talks', ...head(a, 'neutral', false, 'talk') });
    return { known: AGENT_EXPRESSIONS.slice(), rows: rows.map(({ name, voxel, smooth }) => ({ name, voxel, smooth })) };
  });
  assert.deepEqual(faces.known.filter(e => e !== 'sleepy' && !faces.rows.some(r => r.name === e)), [], 'every expression is in this test');
  assert.deepEqual(twins(faces.rows), [], 'faces that look the same');
  pass('faces: ' + faces.rows.length + ' expressions, closed eyes and talking differ in every 3D style');

  const things = await page.evaluate(() => {
    const { arms } = __st, S = window.VOLifeSprites, made = n => arms('hold', n ? [{ name: n, hand: 'both' }] : []);
    const all = ['folder', 'envelope', 'cake', 'cakeSlice', 'donut', 'donutBox', 'newspaper', 'trophy', 'balloon', 'flag', 'clipboard', 'phone', 'sign', 'mug', 'water', 'snack', 'food', 'book', 'remote', 'tablet', 'wrench', 'hammer', 'pen', 'testTube', 'dart', 'paddleR', 'paddleB', 'package'];
    return { rows: ['', 'something unknown', ...all].map(n => { const r = made(n); return { name: n || 'empty hands', voxel: r.voxel, smooth: r.smooth }; }), sprites: S ? all.filter(n => S.has(n)).length : 0 };
  });
  assert.deepEqual(twins(things.rows), [], 'things to carry that look the same (or like an unknown one)');
  pass('things in the hands: ' + (things.rows.length - 2) + ' are each their own in every 3D style');

  // headphones: on every head, in every style, the cups at the ears; no icon anywhere else
  const phones = await page.evaluate(() => {
    const { person, flat, head, ids } = __st, bad = [], cases = [{}, ...ids(HEADWEAR_STYLES).map(h => ({ headwear: h, headwearColor: '#c62828' })), ...ids(BODY_LOOKS.costumes).map(c => ({ costume: c })), ...ids(HAIR_STYLE_TABLE).map(h => ({ hairStyle: h }))];
    for (const look of cases) {
      const name = JSON.stringify(look), bare = person(look), a = person(look); VOLifeDecor.add(a, 'moods', (g, ch) => VOLifeMoods.headphones(g, ch));
      if (flat(bare) === flat(a)) bad.push('2d ' + name); const h0 = head(bare), h1 = head(a); if (h0.voxel === h1.voxel) bad.push('voxel ' + name);
      const p = h1.form.pos, c = h1.form.col, side = [0, 0]; for (let i = 0; i < c.length; i += 4) if (Math.abs(c[i] - 0x7e) < 3 && Math.abs(c[i + 1] - 0x57) < 3 && Math.abs(c[i + 2] - 0xc2) < 3) side[p[i] > 0 ? 1 : 0] = Math.max(side[p[i] > 0 ? 1 : 0], Math.abs(p[i]));
      if (side[0] < 9 || side[1] < 9) bad.push('smooth ' + name + ' ' + side); }
    return { n: cases.length, bad };
  });
  assert.deepEqual(phones.bad, [], 'heads without headphones');
  pass('headphones: on ' + phones.n + ' heads (every hat, costume and hair) in 2D, Voxel / Retro and Smooth');

  // poses and moves of a whole person, as the 3D office puts them into a frame
  const moves = await page.evaluate(async () => {
    const { S } = __st, a = agents[0], roster = agents.slice(); window._runSimulation = () => 0; Object.assign(a, { x: 640, y: 560, targetX: 640, targetY: 560, _path: null, isSitting: false, _lastSeat: null, state: 'idle', _statusState: 'idle', idleAction: null, carryItem: null, blinkTimer: 0, tick: 200, _lifePose: null, _lifeCarry: null, _dIdle: null, _react: null });
    const shape = () => { agents.splice(0, agents.length, ...roster); const out = []; // (a roster refresh makes new people)
      S.peopleItems(out, (k, i, ref) => (ref === a ? 7 : 1), performance.now()); return out.filter(o => o.id === 7 && o.mesh).map(o => [String(o.mesh.owner || o.mesh.key || ''), (o.x - a.x).toFixed(1), (o.y - a.y).toFixed(1), o.z.toFixed(1), (((o.turn || 0) % 6.2832 + 6.2832) % 6.2832).toFixed(1)].join('@')).join(' '); };
    // real frames: a turn is eased over time, and the office frees and fills its pose memory between frames
    const frame = () => new Promise(r => requestAnimationFrame(r)), settle = async f => { let s = '', was; for (let i = 0; i < 90; i++) { f(); was = s; s = shape(); if (i > 12 && s && s === was) break; _sceneDirty = true; await frame(); } return s; };
    const rows = [{ name: 'stands', voxel: await settle(() => 0) }];
    for (const m of SIGNATURE_MOVES) { const at = p => settle(() => { a._sigMove = { id: m.id, at: performance.now() - m.ms * p, ms: m.ms, still: false, until: performance.now() + 9e5, preview: true }; }); rows.push({ name: m.id, voxel: await at(m.id === 'spin' ? 0.4 : m.id === 'fistpump' ? 0.17 : 0.45) }); }
    a._sigMove = { id: 'jump', at: performance.now() - 1e6, ms: 1400, still: false, until: 0, preview: true }; shape(); const ended = a._sigMove === null;
    for (const p of ['sign', 'give', 'highfive', 'cheer', 'fistpump', 'headscratch', 'stretch', 'watch', 'clipboard']) { a._lifePose = p; a._lifePoseData = { still: true }; a._lifeCarry = p === 'give' ? 'folder' : null; rows.push({ name: 'pose ' + p, voxel: await settle(() => 0) }); }
    a._lifePose = a._lifeCarry = null; for (const [i, t] of [['pong'], ['darts'], ['read_book'], ['watch_tv'], ['look_window'], ['petting'], ['get_snack', 100], ['make_coffee', 100], ['get_water', 100], ['make_food', 100]]) { a.idleAction = i; a.interactTimer = t || 30; rows.push({ name: 'does ' + i, voxel: await settle(() => 0) }); }
    a.idleAction = null; for (const k of ['coffee', 'water', 'snack', 'food']) { a.carryItem = k; rows.push({ name: 'has ' + k, voxel: await settle(() => 0) }); } a.carryItem = null;
    rows.push({ name: 'waves', voxel: await settle(() => { a._react = { kind: 'wave', at: performance.now() - 600 }; }) }); a._react = null; return { rows, ended, empty: rows.filter(r => !r.voxel).map(r => r.name), sign: /pwave/.test(rows.at(-1).voxel) };
  });
  assert.deepEqual(moves.empty, [], 'nothing drawn');
  assert.deepEqual(twins(moves.rows), [], 'moves, poses and actions that look the same in 3D');
  assert.ok(moves.ended, 'a move ends after its time'); assert.ok(moves.sign, 'the big wave has its hand sign');
  pass('moves and actions: ' + (moves.rows.length - 1) + ' (all signature moves, Office life poses, idle actions, drinks) are each their own in 3D');
  assert.deepEqual(errors, [], 'page errors'); pass('no page errors');
} finally { await browser.close(); await office.close(); }
console.log(passed + ' passed');
