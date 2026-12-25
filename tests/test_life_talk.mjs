// Conversation lines (app/office-life/talk.js). First the logic in a vm with a fake office, a fake clock and a canvas that
// writes down what is painted: who is joined, which way the arrows run, colours, bowing round what is in the way, groups,
// fading, Calm, and what it costs. Then the real page in all four looks (skipped without a browser).
// Run: PLAYWRIGHT_CORE_PATH=... node tests/test_life_talk.mjs      ORG_VISUALS_SHOTS=<folder> also saves pictures
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { APP, MODES, findChrome, launch, loadPlaywright, makeOffice, openPage, sleep, startOffice } from './test_org_visuals_lib.mjs';

const SRC = fs.readFileSync(APP + '/office-life/talk.js', 'utf8');
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

// ---------------------------------------------------------------- the logic
function world() {
  const W = { clock: 5_000_000, dirty: 0, on: true, calm: false, edit: false, way: [], warned: [] };
  const A = {};
  const put = (key, x, y, branch, color) => { A[key] = { statusKey: key, name: key, branch, color, tag: { x: x - 20, y: y - 8, w: 40, h: 16 } }; };
  put('ada', 100, 300, 'ENG', '#7e57c2'); put('bo', 500, 300, 'ENG', '#1e88e5'); put('cy', 900, 300, 'OPS', '#d81b60'); put('dee', 500, 600, 'OPS', '#43a047'); put('eve', 700, 600, '', '#ffffff');
  const BR = { ENG: { id: 'ENG', name: 'Engineering', tint: '#b35c1e' }, OPS: { id: 'OPS', name: 'Operations', tint: '#2b67a8' } };
  const host = { agent: k => A[k] || null, tagOf: a => a.tag, inTheWay: () => W.way, scale: () => 1, branch: id => BR[id] || null, markDirty() { W.dirty++; }, editMode: () => W.edit,
    nameTag: (o, name, color) => (Object.assign(o, { name, color }), { w: 20 + name.length * 6, h: 16, name, color }), drawTag: (t, x, y) => W.P.dots.push({ x: x + t.w / 2, y: y + t.h / 2, name: t.name, color: t.color, glow: W.glow }), tagGlow: (r, c, k) => { W.P.glows.push({ x: r.x, c, k }); }, agentAt: () => W.body };
  const life = { addText: o => (W.text = o), t: k => W.text[k], host: () => host, atDesk: () => W.calm, isOn: n => n === 'talkLines' && W.on, feature: (n, d) => (W.f = d) };
  const box = { VOLife: life, console: { warn: (...a) => W.warned.push(a) }, Date: { now: () => W.clock }, Math, Object, Float64Array, String, Infinity, isFinite, parseInt };
  vm.createContext(box); vm.runInContext('var window = globalThis;' + SRC, box, { filename: 'talk.js' });
  W.T = box.VOTalk; W.A = A; W.box = box;
  W.ev = (phase, agent, to, more) => W.f.onEvent({ type: 'talk', phase, ...(agent ? { agent } : {}), ...(to ? { to } : {}), at: W.clock, ...more });
  W.group = (phase, agent, agents, more) => W.ev(phase, agent, null, { chat: 'thr1', agents, ...more });
  // a frame: strokes {width, style, from, to}, heads {x, y (the tip), color}, dots
  W.draw = () => {
    const P = W.P = { lines: [], heads: [], dots: [], glows: [] }; let pts = [], closed = false;
    const ctx = { save() {}, restore() {}, beginPath() { pts = []; closed = false; }, moveTo(x, y) { pts.push([x, y]); }, lineTo(x, y) { pts.push([x, y]); }, closePath() { closed = true; },
      createLinearGradient: (x0, y0, x1, y1) => ({ x0, y0, x1, y1, stops: [], addColorStop(k, c) { this.stops.push([k, c]); } }),
      fill() { if (pts && closed) P.heads.push({ x: pts[0][0], y: pts[0][1], color: this.fillStyle }); }, stroke() { if (pts && !closed) P.lines.push({ w: this.lineWidth, style: this.strokeStyle, pts }); } };
    W.T.draw(ctx, 1200, 800); return P;
  };
  W.tick = (ms, step = 33) => { let P; for (let t = 0; t < ms; t += step) { W.clock += step; W.f.update(W.clock); P = W.draw(); } return P; };
  W.s = () => JSON.parse(JSON.stringify(W.f._debug()));
  return W;
}
const rgb = c => /rgba?\((\d+),(\d+),(\d+)/.exec(typeof c === 'string' ? c : c.stops.at(-1)[1]).slice(1).map(Number);
const near = (a, b, d = 3) => a.every((v, i) => Math.abs(v - b[i]) <= d);
const ENG = [0xb3, 0x5c, 0x1e];

{ const W = world();
  assert.deepEqual([W.draw().lines.length, W.dirty], [0, 0]);
  W.ev('say', 'ada', 'bo'); assert.ok(W.dirty > 0, 'the office is told to draw');
  let a = W.tick(700), b = W.tick(200);
  assert.ok(a.heads.length >= 3 && b.heads.length >= 3); assert.ok(W.f.isBusy());
  assert.ok(Math.max(...b.heads.map(h => h.x)) > Math.max(...a.heads.map(h => h.x)) + 20, 'the arrows run from the speaker');
  assert.ok(b.heads.every(h => near(rgb(h.color), ENG)), 'one branch: its colour');
  assert.ok(b.lines.every(l => l.pts.every(p => Math.abs(p[1] - 300) < 0.01)), 'nothing in the way: a straight line');
  const ends = b.lines.flatMap(l => l.pts.map(p => p[0])); assert.ok(Math.min(...ends) >= 99.9 && Math.max(...ends) <= 500.1 && Math.max(...ends) - Math.min(...ends) > 390);
  W.ev('think', 'bo', 'ada'); a = W.tick(7000);
  assert.equal(a.heads.length, 0, 'thinking: no arrows'); assert.ok(a.lines.length, 'but the line stays'); assert.equal(W.f.isBusy(), false, 'and nothing has to be painted again');
  W.ev('write', 'bo', 'ada'); a = W.tick(600); b = W.tick(200);
  assert.ok(Math.min(...b.heads.map(h => h.x)) < Math.min(...a.heads.map(h => h.x)) - 20, 'the answer runs back');
  W.tick(60000); assert.ok(W.draw().heads.length, 'as long as it writes'); W.ev('say', 'bo', 'ada'); W.ev('end', 'bo', 'ada');
  W.tick(8000); assert.equal(W.draw().heads.length, 0);
  pass('the arrows run from who speaks to who listens, rest while one thinks, and turn round for the answer'); }

{ const W = world(); W.ev('say', 'ada', 'bo'); W.tick(3000); W.tick(22000, 100); assert.equal(W.s().talks[0].alpha, 1, 'quiet for 20 s: still there');
  W.tick(3200); const x = W.s().talks[0]; assert.ok(x && x.over && x.alpha < 1 && x.alpha > 0, 'then it fades, not at once'); W.tick(2500); assert.deepEqual(W.s().talks, []); assert.equal(W.f.isBusy(), false);
  W.ev('say', 'ada', 'bo'); W.tick(27700, 100); assert.ok(W.s().talks[0].over); W.ev('say', 'bo', 'ada'); W.tick(600); assert.equal(W.s().talks[0].alpha, 1, 'back when they go on');
  W.ev('write', 'cy', 'dee'); W.clock += 2 * 3600000 + 1000; W.f.update(); W.tick(30000, 100); assert.deepEqual(W.s().talks, [], 'an answer that lost its end does not stay for ever');
  pass('a line fades about 25 seconds after both went quiet, and comes back when they go on'); }

{ const W = world(); W.ev('say', 'ada', 'cy'); W.A.bo.tag.y = 700; let P = W.tick(900); const own = rgb('rgba(126,87,194,1)');
  assert.ok(P.heads.every(h => near(rgb(h.color), own)), "two branches: the speaker's colour");
  const g = P.lines.find(l => l.style.stops && l.pts.at(-1)[0] - l.pts[0][0] > 700).style; assert.ok(rgb(g.stops[0][1])[2] > 180 && rgb(g.stops[1][1])[0] > 200, "the line goes from one name's colour to the other's");
  W.ev('write', 'cy', 'ada'); W.tick(9000); P = W.draw(); assert.ok(P.heads.length && P.heads.every(h => near(rgb(h.color), [216, 27, 96])));
  assert.ok(near([...W.T._paint('#ffffff')], [173, 173, 173], 2) && W.T._paint('#000000')[0] > 90, 'white and black names stay visible on every floor');
  W.ev('say', 'eve', 'ada'); W.tick(900); assert.equal(W.s().errors, 0);
  pass('colours: the branch inside a branch, else name tag to name tag with the arrows of who speaks'); }

{ const W = world(), wall = { key: 'bo', x: 470, y: 270, w: 60, h: 90, face: false }; W.way = [wall, { key: 'ada', x: 80, y: 292, w: 40, h: 16, face: false }];
  W.ev('say', 'ada', 'cy'); W.tick(900); const s = W.s().talks[0].bows[0], P = W.draw(); assert.ok(s.off > 30 && s.off < 70, 'just far enough: ' + s.off);
  assert.ok(P.lines.flatMap(l => l.pts).every(([x, y]) => !(x > wall.x && x < wall.x + wall.w && y > wall.y && y < wall.y + wall.h)), 'the line goes round it');
  wall.y = 292; wall.h = 200; W.tick(1500); assert.ok(W.s().talks[0].bows[0].off > 0, 'over it, not under it');
  W.way = []; let last = W.s().talks[0].bows[0].off, jump = 0; for (let i = 0; i < 60; i++) { W.tick(33); const o = W.s().talks[0].bows[0].off; jump = Math.max(jump, Math.abs(o - last)); last = o; }
  assert.equal(last, 0); assert.ok(jump < 25, 'it glides back: ' + jump);
  // something close to one end: it bends there, and is nearly straight for the rest of the way
  W.f.reset('off'); const post = { key: 'bo', x: 180, y: 270, w: 40, h: 90, face: false }; W.way = [post]; W.ev('say', 'ada', 'cy'); W.tick(900); const z = W.s().talks[0].bows[0], pts = W.draw().lines.flatMap(l => l.pts);
  assert.equal(z.peak, 0.25); assert.ok(z.off < 60, 'and less far: ' + z.off); assert.ok(pts.every(([x, y]) => !(x > post.x && x < post.x + post.w && y > post.y && y < post.y + post.h)));
  assert.ok(pts.filter(([x]) => x > 700).every(([, y]) => y > 300 - z.off * 0.62), 'the far end hardly bends');
  // brushing a corner is not worth a wide detour, and a line does not leave the picture to get round something
  W.f.reset('off'); W.way = [{ key: 'bo', x: 497, y: 296, w: 6, h: 400, face: false }, { key: 'bo', x: 497, y: 40, w: 6, h: 250, face: false }]; W.ev('say', 'ada', 'cy'); W.tick(900); assert.ok(Math.abs(W.s().talks[0].bows[0].off) <= 24, 'a thin pole: straight on');
  W.f.reset('off'); W.A.ada.tag.y = W.A.cy.tag.y = 30; W.way = [{ key: 'bo', x: 420, y: 6, w: 160, h: 58, face: false }]; W.ev('say', 'ada', 'cy'); W.tick(900); assert.ok(W.draw().lines.flatMap(l => l.pts).every(([, y]) => y > 0) && W.s().talks[0].bows[0].off < 0, 'close to the top it goes round below');
  W.A.ada.tag.y = W.A.cy.tag.y = 292;
  // desks one behind the other: round the face between the two names
  W.f.reset('off'); W.A.ada.tag = { x: 480, y: 200, w: 40, h: 16 }; W.A.dee.tag = { x: 482, y: 330, w: 40, h: 16 }; const face = { key: 'ada', x: 485, y: 216, w: 30, h: 46, face: true }; W.way = [face];
  W.ev('say', 'ada', 'dee'); W.tick(900); const Q = W.draw().lines.flatMap(l => l.pts); assert.ok(Q.length && Q.every(([x, y]) => !(x > face.x && x < face.x + face.w && y > face.y + 2 && y < face.y + face.h)), 'not across a face');
  pass('straight, unless a name, a sign or a face is in the way: then it bows just far enough'); }

{ const W = world(), all = ['ada', 'bo', 'cy', 'dee']; W.group('say', null, all); let P = W.tick(500);
  assert.equal(P.dots.length, 1); assert.equal(W.s().talks[0].bows.length, 4, 'four lines, not six'); const hub = P.dots[0]; assert.ok(hub.y < 292 && hub.y > 200);
  const far = h => Math.hypot(h.x - hub.x, h.y - hub.y); P = W.tick(300); assert.ok(P.heads.length >= 4, "a person's words go to everybody");
  W.tick(9000); W.group('write', 'ada', all); P = W.tick(500); assert.ok(P.heads.length && P.heads.every(h => h.x < hub.x), 'first from who speaks to the point');
  P = W.tick(3000); assert.ok(P.heads.some(h => h.x > hub.x + 40), 'then on to the others'); assert.ok(near(rgb(P.heads[0].color), [126, 87, 194]), 'branches mixed: the colour of who speaks'); assert.ok(far(P.heads[0]) >= 0);
  W.group('end', 'ada', all); W.f.reset('off'); W.group('say', 'ada', ['ada', 'bo', 'dee'], { branch: 'ENG' }); P = W.tick(900); assert.ok(P.heads.every(h => near(rgb(h.color), ENG)), "a branch's own chat has its colour");
  W.f.reset('off'); W.group('say', null, ['ada', 'bo']); W.group('say', 'ada', ['ada', 'bo']); P = W.tick(700); assert.equal(P.dots.length, 0); assert.deepEqual(W.s().talks.map(t => t.id), ['p:ada|bo'], 'a group of two is two agents talking');
  W.f.reset('off'); W.group('say', 'ada', ['ada', 'bo', 'gone']); P = W.tick(300); assert.equal(P.dots.length, 1); W.group('say', 'ada', ['ada', 'gone', 'away']); assert.equal(W.s().errors, 0);
  pass('a group chat joins everybody to its name; the words run to it and on to the others'); }

{ const W = world(), eng = ['ada', 'bo', 'dee'], opened = []; W.group('say', 'ada', eng, { branch: 'ENG' }); let P = W.tick(900), d = P.dots[0];
  assert.deepEqual([d.name, d.color], ['Engineering', '#b35c1e'], "a branch's chat: its name in its colour"); assert.deepEqual(P.glows, [], 'no glow by itself');
  assert.ok(eng.every(k => { const t = W.A[k].tag, x = t.x + t.w / 2, y = t.y + t.h / 2; return P.lines.some(l => Math.hypot(l.pts[0][0] - x, l.pts[0][1] - y) < 1 && Math.hypot(l.pts.at(-1)[0] - d.x, l.pts.at(-1)[1] - d.y) < 1); }), 'a line from everybody ends at the name');
  W.tick(9000); assert.equal(W.f.isBusy(), false); assert.equal(W.f.hover(d.x, d.y) || W.f.click(d.x, d.y, false), false, 'nothing to open it with: it does not pretend');
  W.box.voPL = { openGroup: (key, o) => opened.push([key, o.session]) }; W.dirty = 0;
  assert.equal(W.f.hover(d.x + 30, d.y + 5), true, 'the pointer is on it'); assert.ok(W.dirty > 0); P = W.tick(300); assert.ok(P.glows.length === 1 && P.glows[0].k === 1 && near(rgb(P.glows[0].c), ENG), 'it glows in its colour');
  assert.equal(W.f.isBusy(), false, 'a steady glow has not to be painted again'); assert.equal(W.f.hover(20, 20), false); P = W.tick(300); assert.deepEqual(P.glows, []); assert.equal(W.f.isBusy(), false);
  assert.equal(W.f.click(d.x, d.y + 60, false), false); assert.equal(W.f.click(d.x, d.y, false), true); assert.deepEqual(opened.map(x => [...x]), [['branch:ENG', 'thr1']], 'a click opens the chat that is going on');
  assert.equal(W.f.click(d.x, d.y + 18, false), false, 'a mouse has to hit it'); W.body = true; assert.equal(W.f.click(d.x, d.y + 18, true), false, 'a finger beside it does not take the click of an agent'); W.body = false; assert.equal(W.f.click(d.x, d.y + 18, true), true, 'else it has 44 px');
  // no place for its whole width: the next one up
  W.f.reset('off'); W.way = [{ key: 'bo', x: d.x + 40, y: d.y - 10, w: 30, h: 20 }]; W.group('say', 'ada', eng, { branch: 'ENG' }); P = W.tick(900); assert.ok(P.dots[0].y < d.y - 20, 'it keeps clear of the names beside it'); W.way = [];
  // a group of your own: its name for those who may see it, else just what it is
  W.f.reset('off'); W.group('say', 'ada', ['ada', 'bo', 'cy'], { room: 'r7' }); assert.equal(W.tick(300).dots[0].name, 'Group chat'); W.box.voPL.group = key => (key === 'group:r7' ? { name: 'Launch', color: '#00897b' } : null);
  P = W.tick(300); assert.deepEqual([P.dots[0].name, P.dots[0].color], ['Launch', '#00897b']); W.f.click(P.dots[0].x, P.dots[0].y, false); assert.deepEqual([...opened.at(-1)], ['group:r7', 'thr1']);
  // two chats of one branch: two names, not one over the other
  W.f.reset('off'); W.group('say', 'ada', eng, { branch: 'ENG' }); W.group('say', 'ada', eng, { branch: 'ENG', chat: 'thr2' }); P = W.tick(900); assert.equal(P.dots.length, 2); assert.ok(Math.abs(P.dots[0].y - P.dots[1].y) >= 16 || Math.abs(P.dots[0].x - P.dots[1].x) > 80, 'side by side ' + JSON.stringify(P.dots));
  const at = JSON.stringify(P.dots.map(q => [q.x, q.y])); for (let i = 0; i < 40; i++) assert.equal(JSON.stringify(W.tick(33).dots.map(q => [q.x, q.y])), at, 'and they stay there');
  W.calm = true; W.f.hover(P.dots[0].x, P.dots[0].y); assert.equal(W.draw().glows[0].k, 1, 'Calm: the glow is there at once'); W.on = false; assert.equal(W.f.hover(P.dots[0].x, P.dots[0].y), false); assert.equal(W.s().errors, 0, String(W.warned[0]));
  pass("the name of a group chat: its branch's or its own, kept clear, glows under the pointer, a click opens it"); }

{ const W = world(); W.f.onEvent({ type: 'talk', phase: 'say', agent: 'ada', to: 'bo', _stale: true }); assert.deepEqual(W.s().talks, [], 'old words are not said again');
  W.f.onEvent({ type: 'work.request', agent: 'ada', to: 'bo', job: 'j' }); W.f.onEvent({ type: 'work.request', to: 'dee', job: 'k' }); W.f.onEvent({ type: 'handoff', agent: 'cy', to: 'dee' }); assert.deepEqual(W.s().talks.map(t => t.id), ['p:ada|bo'], 'work between two agents counts, a job from a person does not');
  W.f.onState({ open: { talks: [{ type: 'talk', phase: 'write', agent: 'cy', to: 'dee' }] } }); W.tick(300); assert.deepEqual(W.s().talks.find(t => t.id === 'p:cy|dee').open, { cy: 'write' }, 'a page opened in the middle shows it');
  W.f.onState({ open: {} }); assert.deepEqual(W.s().talks.map(t => t.open), [{}, {}], 'what ended while the page was away has ended');
  W.edit = true; assert.equal(W.draw().lines.length, 0, 'not in the editor'); W.edit = false; W.on = false; assert.equal(W.draw().lines.length, 0, 'not when it is switched off'); W.on = true; W.f.reset('disabled'); assert.deepEqual(W.s().talks, []);
  pass('late events, a page opened in the middle, the editor and the switch'); }

{ const W = world(); W.calm = true; W.ev('write', 'ada', 'bo'); W.tick(100); const a = JSON.stringify(W.draw()), b = JSON.stringify(W.tick(700)); assert.equal(a, b, 'nothing moves'); assert.equal(W.f.isBusy(), false);
  const h = JSON.parse(a).heads; assert.equal(h.length, 3); assert.ok(h[0].x > h[1].x && h[1].x > h[2].x, 'three still arrows show the way'); W.ev('end', 'ada', 'bo'); W.tick(27000, 200); assert.deepEqual(W.s().talks, []);
  pass('Calm mode and reduced motion: nothing moves, the direction still shows'); }

{ const W = world(); W.A.ada.tag = { x: NaN, y: 0, w: 0, h: 0 }; W.ev('say', 'ada', 'bo'); W.ev('say', 'ada', 'nobody'); W.tick(500); assert.equal(W.s().errors, 0);
  const real = W.f; W.A.ada.tag = null; for (let i = 0; i < 9; i++) W.tick(33); assert.equal(W.s().errors, 5, 'after five failures it stays away'); assert.equal(W.warned.length, 1); assert.ok(real);
  pass('what is not there is left out, and a fault never reaches the name tags'); }

{ const W = world(); for (let i = 0; i < 40; i++) { W.A['p' + i] = { statusKey: 'p' + i, branch: i % 3 ? 'ENG' : 'OPS', color: '#1e88e5', tag: { x: 40 + (i % 8) * 140, y: 60 + Math.floor(i / 8) * 140, w: 50, h: 18 } }; W.way.push({ key: 'p' + i, ...W.A['p' + i].tag, face: false }, { key: 'p' + i, x: 50 + (i % 8) * 140, y: 78 + Math.floor(i / 8) * 140, w: 30, h: 40, face: true }); }
  for (let i = 0; i < 40; i++) W.ev('write', 'p' + i, 'p' + (i * 7 + 3) % 40); W.tick(500);
  const cost = (move) => { let worst = 0, all = 0; for (let i = 0; i < 200; i++) { if (move) for (const k in W.A) W.A[k].tag.x += Math.sin(i / 9 + k.length) * 2; const t0 = performance.now(); W.tick(33); const ms = performance.now() - t0; all += ms; if (i > 20) worst = Math.max(worst, ms); } return [all / 200, worst]; };
  const [rest, r1] = cost(false), [busy, b1] = cost(true); assert.ok(rest < 4 && busy < 8, 'a frame with 40 talks costs ' + rest.toFixed(2) + ' / ' + busy.toFixed(2) + ' ms');
  pass('40 conversations at once among 40 people: ' + rest.toFixed(1) + ' ms a frame (worst ' + r1.toFixed(1) + '), with everybody walking ' + busy.toFixed(1) + ' (worst ' + b1.toFixed(1) + ')'); }

// ---------------------------------------------------------------- the real page
const playwright = loadPlaywright();
if (!playwright || !findChrome()) { console.log(passed + ' passed (no browser: the page was not looked at)'); process.exit(0); }
const config = makeOffice({ n: 12, boards: false }), server = await startOffice(config), browser = await launch(playwright), SHOTS = process.env.ORG_VISUALS_SHOTS;
try {
  const talk = (phase, agent, to, more) => ({ type: 'talk', phase, agent, to, ...more }), dbg = page => page.evaluate(() => VOTalk.feature._debug());
  for (const mode of MODES) {
    server.office.open = { talks: [talk('write', 'a3', 'a4', { at: Date.now() })] };
    const { page, context, errors } = await openPage(browser, server, { mode: mode.id });
    await page.waitForFunction(() => VOTalk.feature._debug().talks.some(t => t.id === 'p:a3|a4' && t.open.a3 === 'write'));
    server.push(talk('say', 'a0', 'a2'), talk('write', 'a1', 'a7'), { type: 'talk', phase: 'write', agent: 'a5', chat: 'g1', agents: ['a5', 'a8', 'a9', 'a10'] });
    await page.waitForFunction(() => { const d = VOTalk.feature._debug(); return d.talks.length === 4 && d.talks.every(t => t.alpha === 1); }, null, { timeout: 30000 });
    // the line from a0 to a2 has a1's name in its way: painted, clear of it, and under every name tag
    const seen = await page.evaluate(async () => {
      const log = [], lines = VOTalk.draw, blit = window._blitChip, T = CanvasRenderingContext2D.prototype, stroke = T.stroke; let mine = 0;
      VOTalk.draw = function (...a) { log.push('lines'); T.stroke = function (...b) { mine++; return stroke.apply(this, b); }; try { return lines.apply(this, a); } finally { T.stroke = stroke; } };
      window._blitChip = function (...a) { log.push('tag'); return blit.apply(this, a); };
      try { while (!log.length) { _markSceneDirty(); await new Promise(requestAnimationFrame); } } finally { VOTalk.draw = lines; window._blitChip = blit; }
      const d = VOTalk.feature._debug();
      return { mine, log: log.slice(0, 3).join(), tags: agents.filter(a => a._ctl).length, bow: d.talks.find(t => t.id === 'p:a0|a2').bows[0], errors: d.errors };
    });
    assert.ok(seen.mine > 8 && seen.tags === 12 && seen.log === 'lines,tag,tag', mode.name + ': the lines are painted before the first name tag ' + JSON.stringify(seen));
    assert.equal(seen.errors, 0); assert.ok(Math.abs(seen.bow.off) > 6, mode.name + ': round the name in between');
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: SHOTS + '/talk-' + mode.id + '.png' }); }
    // the name of a branch's chat: a real pointer makes it glow, a real click opens that chat
    server.push({ type: 'talk', phase: 'write', agent: 'a6', chat: 'g2', agents: ['a4', 'a6', 'a11'], branch: config.branches[0].id });
    await page.evaluate(() => { window.__opened = []; window.voPL = Object.assign({}, window.voPL, { openGroup: (k, o) => { __opened.push([k, o.session]); } }); });
    const named = () => page.evaluate(() => { const t = VOTalk.feature._debug().talks.find(x => x.id === 'g:g2'), c = canvas.getBoundingClientRect(); return t && t.alpha === 1 && t.tag ? { ...t.tag, cx: c.left + t.tag.x + t.tag.w / 2, cy: c.top + t.tag.y + t.tag.h / 2, glow: t.glow, cursor: canvas.style.cursor, agent: agents.find(a => a._ctl)._ctl.tag.h } : null; });
    await page.waitForFunction(() => { const t = VOTalk.feature._debug().talks.find(x => x.id === 'g:g2'); return t && t.alpha === 1 && t.tag; }, null, { timeout: 30000 }); let n = await named();
    assert.equal(n.name, config.branches[0].name); assert.equal(n.h, n.agent, mode.name + ': as high as the name tags of the agents'); assert.equal(n.glow, 0);
    await page.mouse.move(n.cx, n.cy); await page.waitForFunction(() => VOTalk.feature._debug().talks.find(x => x.id === 'g:g2').glow === 1); assert.equal((await named()).cursor, 'pointer');
    if (SHOTS) await page.screenshot({ path: SHOTS + '/name-' + mode.id + '.png' });
    n = await named(); await page.mouse.click(n.cx, n.cy); assert.deepEqual(await page.evaluate(() => __opened), [['branch:' + config.branches[0].id, 'g2']], mode.name + ': a click opens the chat');
    await page.mouse.move(2, 2); await page.waitForFunction(() => VOTalk.feature._debug().talks.find(x => x.id === 'g:g2').glow === 0); server.push({ type: 'talk', phase: 'end', agent: 'a6', chat: 'g2', agents: ['a4', 'a6', 'a11'] });
    server.push(talk('end', 'a1', 'a7'), talk('end', 'a3', 'a4'), { type: 'talk', phase: 'end', agent: 'a5', chat: 'g1', agents: ['a5', 'a8', 'a9', 'a10'] });
    await page.waitForFunction(() => VOTalk.feature._debug().talks.every(t => !Object.keys(t.open).length));
    // moving and zooming the view: the lines go with the names
    await page.evaluate(() => { VOOffice.zoomIn(); }); await sleep(700); assert.equal((await dbg(page)).errors, 0);
    server.push({ type: 'settings', settings: { ...server.office.settings, features: { ...server.office.settings.features, talkLines: false } }, tz: 'UTC' });
    await page.waitForFunction(() => !VOLife.isOn('talkLines')); assert.equal(await page.evaluate(() => { const T = CanvasRenderingContext2D.prototype, real = T.stroke; let n = 0; T.stroke = function () { n++; }; try { VOTalk.draw(ctx, displayW, displayH); } finally { T.stroke = real; } return n; }), 0);
    assert.deepEqual(errors, []); await context.close();
    pass(mode.name + ': painted under the name tags, round a name in between, gone when switched off');
  }
  server.office.open = {};
  const { page, context, errors } = await openPage(browser, server, { mode: '2d', width: 390, height: 780, dpr: 3, mobile: true, reduced: true });
  server.push(talk('write', 'a0', 'a2')); await page.waitForFunction(() => VOTalk.feature._debug().talks.length === 1); await sleep(300);
  const d = await dbg(page); assert.equal(d.moving, false); assert.equal(d.errors, 0); assert.deepEqual(errors, []);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/talk-phone.png' });
  await context.close(); pass('a phone with reduced motion: a still line');
  assert.deepEqual(server.stats.writes.filter(p => !/office-config|viewer|presence/.test(p)), [], 'nothing was written');
} finally { await browser.close(); await server.close(); }
console.log(passed + ' passed');
