// Organization visuals, the logic (app/office-life/teamwork.js) in a vm with the real director and sprites registry, a
// fake office and a fake clock: what each event leaves standing, what ends it, the snapshot after a reload, clicks,
// Calm and reduced motion, and that nothing is worked out while nothing changes. No browser.
// Run: node tests/test_org_visuals_units.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), APP = path.resolve(here, '..', 'app');
const require = createRequire(import.meta.url);
const Director = require(path.join(APP, 'office-life', 'director.js'));
const M = require(path.join(APP, 'org', 'model.js'));      // the organization windows' own model: it makes the replay's steps
const SRC = fs.readFileSync(path.join(APP, 'office-life', 'teamwork.js'), 'utf8');
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };
const plain = o => JSON.parse(JSON.stringify(o));

async function world({ snapshot = null, org = true, layer = { ok: true, available: true, can_manage: true, sign_in: false } } = {}) {
  const W = { clock: 5_000_000, planes: [], drawn: [], labels: [], opened: [], calls: {}, statics: 0, layout: 1, fetches: 0, asked: [], layer,
    flags: { calm: false, reduced: false, hidden: false, edit: false }, on: { teamwork: true, handoffs: true } };
  const count = n => { W.calls[n] = (W.calls[n] || 0) + 1; };
  const agents = {};
  ['ada', 'bo', 'cy', 'dee'].forEach((k, i) => { agents[k] = { id: k, statusKey: k, name: k[0].toUpperCase() + k.slice(1), x: 100 + i * 200, y: 300, desk: { x: 100 + i * 200, y: 300 }, branch: i < 2 ? 'ENG' : 'OPS', isSitting: true, state: 'idle', _statusState: 'idle', faceDir: 1 }; });
  const furn = [{ type: 'branchSign', branchId: 'ENG', x: 200, y: 42 }, { type: 'branchBoard', branchId: 'ENG', x: 170, y: 96 }];
  const BR = { ENG: { id: 'ENG', name: 'Engineering', tint: '#b35c1e' }, OPS: { id: 'OPS', name: 'Operations', tint: '#2b67a8' } };
  const host = {
    agent: k => agents[k] || null, agents: () => Object.values(agents), branch: id => BR[id] || null, branches: () => Object.keys(BR),
    furniture: t => furn.filter(f => f.type === t), layoutVersion: () => W.layout, invalidateStatic() { W.statics++; }, markDirty() {}, editMode: () => W.flags.edit,
    deskPlaces(k, side) { count('deskPlaces'); const a = agents[k]; return a ? { item: null, top: 21, work: { x: a.desk.x - 24, y: a.desk.y + 10, z: 21 }, mark: { x: a.desk.x + side * 29, y: a.desk.y - 5, z: 36 } } : null; },
    circleSpot: (x, y, n) => ({ x: Math.round(x), y: Math.round(y) + 80, r: 21 + n * 5 }), signRect: s => ({ x: s.x - 40, y: s.y - 9, w: 80, h: 18 }),
    viewRect: o => Object.assign(o, { x0: 0, y0: 0, x1: 1000, y1: 700 }), view: () => ({ w: 1000, h: 700, worldW: 1000, worldH: 700 }), scale: () => 1, worldToCanvas: (x, y) => ({ x, y }), agentAt: (x, y) => W.body ? W.body(x, y) : false,
    nearestWalkable: (x, y) => ({ x: Math.round(x), y: Math.round(y) }), walkable: () => true, planes: () => W.planes, planesInFlight: () => W.planes.length,
    plane(from, to, sprite, o) { count('plane'); if (W.planes.length >= 3) return false; W.planes.push({ from, to, sprite, job: o.job, caught: false, onCatch: o.onCatch, progress: 0, x: 0, startY: 0, endY: 0 }); return true; },
    hold(k, kind, o) { agents[k]._lifeHold = { kind, ...o }; return true; }, release(k) { agents[k]._lifeHold = null; agents[k]._lifePose = null; agents[k]._lifeCarry = null; return true; },
    walkTo(k, x, y) { count('walkTo'); agents[k]._walk = { x, y, st: 'walking' }; agents[k].isSitting = false; return true; }, walkStatus: k => agents[k]._walk ? agents[k]._walk.st : 'idle', arrived: () => false,
    place() { return true; }, pose(k, p) { agents[k]._lifePose = p; return true; }, carry(k, i) { agents[k]._lifeCarry = i; return true; }, face: () => true
  };
  const director = Director.create(host, { now: () => W.clock, hidden: () => W.flags.hidden, atDesk: () => W.flags.calm || W.flags.reduced });
  const defs = {};
  const sprites = { register: (n, d) => { defs[n] = d; }, has: n => !!defs[n], size: n => ({ w: defs[n].w, h: defs[n].h }), draw(ctx, n, x, y, o) { assert.ok(defs[n], 'unknown sprite ' + n); W.drawn.push({ n, x, y, alpha: o && o.alpha }); return true; },
    label(ctx, text) { W.labels.push(text); return { x: 0, y: 0, w: 10, h: 10 }; }, bitmap() {} };
  const text = { holdHandoff: 'handing off work' };
  const life = { host: () => host, director: () => director, sprites: () => sprites, isOn: n => W.on[n] !== false, enabled: () => true, atDesk: () => W.flags.calm || W.flags.reduced, clip: s => String(s),
    t: (k, v) => { assert.ok(text[k], 'no text ' + k); return text[k].replace(/\{(\w+)\}/g, (m, n) => v && v[n] != null ? v[n] : ''); }, addText: o => Object.assign(text, o), feature(n, d) { d.name = n; W.f = d; return d; } };
  const listeners = {};
  const box = { VOLife: life, console, Date: { now: () => W.clock }, document: { get hidden() { return W.flags.hidden; }, createElement: () => ({ getContext: () => null }) }, Float32Array, Math,
    ORG_HEALTH: { calm: { glyph: 'check', color: '#43a047' }, busy: { glyph: 'bolt', color: '#1e88e5' }, stuck: { glyph: 'cone', color: '#f57c00' }, needs: { glyph: 'bang', color: '#d81b60' } }, ORG_GLYPHS: {},
    addEventListener: (n, fn) => { listeners[n] = fn; }, fetch: url => {
      W.asked.push(url);
      if (url === '/api/org/state') return W.layer ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(W.layer) }) : Promise.resolve({ ok: false, status: 404 });
      W.fetches++; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, open: W.serverOpen || {} }) }); } };
  if (org) box.VOOrg = { openJob: id => W.opened.push('job:' + id), openBranch: id => W.opened.push('branch:' + id) };
  vm.createContext(box); vm.runInContext('var window = globalThis;' + SRC, box, { filename: 'teamwork.js' });
  Object.assign(W, { agents, host, director, furn, box, api: box.VOTeamwork, live: on => listeners['vo:life-live']({ detail: { live: on } }), replay: detail => listeners['vo:org-replay']({ detail }) });
  W.ev = (type, o) => W.f.onEvent({ type, at: W.clock, ...o });
  W.tick = (ms = 100) => { for (let t = 0; t < ms; t += 50) { W.clock += 50; director.update(); W.f.update(W.clock); } };
  W.land = () => { for (const p of W.planes.splice(0)) { p.caught = true; p.onCatch(); } };
  W.arrive = () => Object.values(agents).forEach(a => { if (a._walk && a._walk.st === 'walking') a._walk.st = 'arrived'; });
  W.s = () => plain(W.f._debug());
  W.desk = k => { const d = W.s().desks.find(x => x.key === k); return d ? { work: d.work && d.work.kind + (d.work.state ? ':' + d.work.state : ''), mark: d.mark && d.mark.kind } : null; };
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  W.draw = () => { W.drawn = []; W.f.drawStatic(ctx); W.f.drawDesk(ctx, Object.values(agents)); W.api.drawFloor(ctx); W.f.drawWorld(ctx); W.f.drawScreen(ctx); return W.drawn.map(d => d.n); };
  W.answered = () => new Promise(r => setTimeout(r, 2));
  W.f.onSettings();
  if (layer) { W.f.onState({ open: { health: { ENG: { branch: 'ENG', level: 'calm' } } } }); await W.answered(); }   // the page has asked and may see it
  W.f.onState({ open: snapshot || {} }); await W.answered(); W.statics = 0; W.asked.length = 0; W.calls = {};
  return W;
}

{ // without the organization layer: nothing
  const W = await world({ layer: null });
  W.tick(2000);
  assert.deepEqual(W.draw(), []); assert.equal(W.api.scene(), null); assert.equal(W.statics, 0, 'the still layer is not drawn again');
  assert.equal(W.f.isBusy(), false); assert.equal(W.calls.deskPlaces || 0, 0); assert.equal(W.f.click(100, 280, false), false); assert.deepEqual(W.asked, [], 'and no request is made');
  pass('no job events: nothing drawn, nothing worked out, clicks pass through');
}
{ // request, accept, decline, question
  const W = await world(), J = { job: 'job_1', number: 12, branch: 'ENG' };
  W.agents.ada._statusState = W.agents.ada.state = 'working';
  W.ev('work.request', { agent: 'ada', to: 'bo', ...J });
  assert.equal(W.planes.length, 1, 'a working sender: the folder flies'); assert.equal(W.planes[0].job.look.tint, '#b35c1e', 'in the branch colour');
  assert.equal(W.desk('bo'), null, 'not on the desk before it lands');
  W.land(); W.tick(100);
  assert.deepEqual(W.desk('bo'), { work: 'folder:fresh', mark: null });
  W.ev('work.question', { agent: 'bo', to: 'ada', ...J });
  assert.deepEqual(W.desk('bo'), { work: 'folder:ask', mark: 'ask' });
  W.ev('work.accept', { agent: 'bo', to: 'ada', ...J });
  assert.deepEqual(W.desk('bo'), { work: 'folder:ok', mark: null });
  assert.equal(W.f.isBusy(), true, 'the stamp comes down at full frame rate'); assert.ok(W.draw().includes('jobStamp'));
  W.tick(1000); assert.equal(W.f.isBusy(), false); assert.ok(!W.draw().includes('jobStamp'));
  W.tick(9000); assert.equal(W.desk('bo'), null, 'the accepted folder leaves the desk');
  W.ev('work.request', { agent: 'ada', to: 'cy', ...J, job: 'job_2' }); W.land();
  W.ev('work.decline', { agent: 'cy', to: 'ada', ...J, job: 'job_2' });
  assert.equal(W.desk('cy').work, 'folder:no'); assert.equal(W.planes.length, 0);
  W.tick(1700); assert.equal(W.planes.length, 1, 'then it flies back'); assert.equal(W.planes[0].to, 'ada'); assert.equal(W.desk('cy'), null);
  W.land(); assert.equal(W.desk('ada').work, 'folder:no');
  W.tick(9500); assert.equal(W.desk('ada'), null);
  pass('request flies and lands, question sign, accept stamp, declined folder goes back');
}
{ // an idle sender walks; cut short by real work the folder still flies
  const W = await world(), J = { job: 'job_1', branch: 'OPS' };
  W.ev('work.handoff', { agent: 'ada', to: 'bo', ...J });
  assert.equal(W.planes.length, 0); assert.equal(W.director.current('ada').kind, 'handoff'); assert.ok(String(W.agents.ada._lifeCarry).startsWith('jobFolder#2b67a8'));
  W.arrive(); W.tick(100); assert.equal(W.agents.ada._lifePose, 'give');
  W.tick(1200); assert.equal(W.desk('bo').work, 'folder:fresh'); assert.equal(W.director.current('ada'), null);
  W.ev('work.handoff', { agent: 'ada', to: 'cy', ...J, job: 'job_2' });
  W.director.onStatus('ada', { state: 'working' });
  assert.equal(W.planes.length, 1, 'work wins, the folder flies the rest'); W.land(); assert.equal(W.desk('cy').work, 'folder:fresh');
  W.ev('work.request', { to: 'dee', ...J, job: 'job_3' });
  assert.equal(W.desk('dee').work, 'folder:fresh', 'a person asked: it is on the desk at once'); assert.equal(W.planes.length, 0);
  pass('idle sender walks it over, work interrupts without losing the folder, a person\'s request lands at once');
}
{ // waits, blocked, review, done
  const W = await world(), J = { job: 'job_1', number: 3, branch: 'ENG' };
  W.ev('work.wait', { agent: 'ada', on: 'cy', onKind: 'agent', ...J });
  let s = W.s(); assert.deepEqual(s.links.map(l => [l.from, l.to]), [['ada', 'cy']]); assert.equal(W.desk('ada').mark, 'wait');
  W.ev('work.wait', { agent: 'ada', on: 'ENG', onKind: 'branch', ...J }); s = W.s(); assert.deepEqual(s.links.map(l => l.to), ['ENG'], 'to the branch board');
  W.ev('work.wait', { agent: 'ada', onKind: 'human', ...J }); s = W.s(); assert.equal(s.links.length, 0); assert.equal(W.desk('ada').mark, 'wait', 'a person: an hourglass, no string');
  W.ev('work.blocked', { agent: 'ada', ...J }); assert.equal(W.desk('ada').mark, 'cone');
  W.ev('work.wait.end', { agent: 'ada', ...J }); assert.equal(W.desk('ada'), null);
  W.agents.bo._statusState = 'working';
  W.ev('work.review', { agent: 'ada', to: 'bo', ...J }); assert.equal(W.desk('bo').work, 'review', 'on the reviewer\'s desk'); assert.equal(W.director.current('bo'), null, 'a working reviewer stays');
  W.ev('work.review', { agent: 'ada', to: 'cy', ...J }); assert.equal(W.desk('bo'), null); assert.equal(W.director.current('cy').kind, 'review', 'an idle one walks over');
  W.arrive(); W.tick(100); assert.equal(W.agents.cy._lifePose, 'clipboard');
  W.ev('work.done', { agent: 'ada', to: 'dee', ...J }); W.tick(100);
  assert.equal(W.director.current('cy'), null); assert.equal(W.desk('cy'), null); assert.equal(W.desk('ada').work, 'tray');
  W.ev('work.done', { agent: 'ada', ...J, job: 'job_2' }); assert.equal(W.s().desks.find(d => d.key === 'ada').work.others, 1, 'two in the tray');
  W.tick(1000); W.arrive(); W.tick(2000); W.land(); assert.equal(W.desk('dee').work, 'folder:done', 'the result goes to who asked');
  W.tick(10 * 60000 + 1000); assert.equal(W.s().any, false, 'all of it leaves by itself');
  pass('wait (coworker, branch, person), blocked, review desk-check, done tray and the result back');
}
{ // huddle and health
  const W = await world();
  W.ev('huddle.start', { agents: ['ada', 'cy', 'ghost'], job: 'job_1', number: 4, branch: 'OPS' });
  assert.deepEqual(W.s().rings[0].keys, ['ada', 'cy']); assert.equal(W.director.current('ada').kind, 'huddle'); assert.equal(W.director.current('cy').kind, 'huddle');
  W.arrive(); W.tick(25000); assert.equal(W.director.current('ada'), null, 'back to the desk after a while'); assert.equal(W.s().rings.length, 1, 'the ring stays while the huddle is open');
  W.ev('huddle.end', { job: 'job_1' }); assert.equal(W.s().rings.length, 0);
  W.statics = 0;
  W.ev('branch.health', { branch: 'ENG', level: 'stuck', open: 4 }); W.tick(100);
  assert.deepEqual(W.s().plates, [{ branch: 'ENG', level: 'stuck' }]); assert.equal(W.s().areas[0].n, 2); assert.equal(W.statics, 1); assert.equal(W.api.branch('ENG').open, 4);
  for (let i = 0; i < 20; i++) { W.ev('branch.health', { branch: 'ENG', level: 'stuck', open: 5 + i }); W.tick(100); }
  assert.ok(W.statics <= 2, 'at most one still layer per 2 s, got ' + W.statics); W.tick(2500); assert.equal(W.statics <= 3 && W.api.branch('ENG').open, 24);
  W.ev('branch.health', { branch: 'ENG', level: 'calm' }); assert.equal(W.s().areas.length, 0, 'calm leaves the floor plain'); assert.equal(W.s().plates[0].level, 'calm');
  W.ev('branch.health', { branch: 'NOPE', level: 'stuck' }); assert.equal(W.s().plates.length, 1, 'a branch the office does not have');
  pass('huddle ring and people, health plate and glow, the still layer is refreshed at most every 2 s');
}
{ // a page opened later
  const open = { waits: [{ type: 'work.wait', agent: 'ada', on: 'cy', onKind: 'agent', job: 'job_1' }], blocked: [{ type: 'work.blocked', agent: 'bo', job: 'job_2' }], reviews: [{ type: 'work.review', agent: 'bo', to: 'dee', job: 'job_3' }],
    health: { ENG: { branch: 'ENG', level: 'needs', open: 2 } }, huddles: [{ type: 'huddle.start', agents: ['cy', 'dee'], job: 'job_4' }] };
  const W = await world({ snapshot: open }), s = W.s();
  assert.deepEqual([s.links.length, s.rings.length, s.plates.length], [1, 1, 1]); assert.equal(W.desk('ada').mark, 'wait'); assert.equal(W.desk('bo').mark, 'cone'); assert.equal(W.desk('dee').work, 'review');
  W.tick(500); assert.deepEqual(W.director.runningKeys(), [], 'nobody walks for something that happened before');
  W.f.onState({ open: {} }); assert.equal(W.s().any, false, 'a later snapshot without them clears them');
  pass('the snapshot shows the same waits, blocked and reviewed jobs, health and huddles, without walks');
}
{ // a long gap in the stream: what stands is read again (events older than 30 s are not replayed)
  const W = await world({ snapshot: { waits: [{ agent: 'ada', on: 'cy', onKind: 'agent', job: 'job_1' }] } });
  W.live(true); W.live(false); W.clock += 5000; W.live(true); assert.equal(W.fetches, 0, 'a short break: the stream catches up itself');
  W.serverOpen = { blocked: [{ agent: 'cy', job: 'job_9' }] };
  W.live(false); W.clock += 60000; W.live(true); assert.equal(W.fetches, 1);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(W.desk('ada'), null); assert.equal(W.desk('cy').mark, 'cone');
  pass('after a long gap the state is read again');
}
{ // Calm and reduced motion
  for (const flag of ['calm', 'reduced']) {
    const W = await world(); W.flags[flag] = true;
    W.ev('work.request', { agent: 'ada', to: 'bo', job: 'job_1' }); assert.equal(W.desk('bo').work, 'folder:fresh');
    W.ev('work.accept', { agent: 'bo', job: 'job_1' }); assert.ok(!W.draw().includes('jobStamp')); assert.equal(W.f.isBusy(), false);
    W.ev('work.review', { agent: 'ada', to: 'cy', job: 'job_2' }); W.ev('huddle.start', { agents: ['ada', 'cy'], job: 'job_3' });
    W.ev('work.wait', { agent: 'dee', on: 'bo', onKind: 'agent', job: 'job_4' });
    const a = W.draw(), first = plain(W.drawn); W.clock += 700; W.draw(); assert.deepEqual(plain(W.drawn), first, 'nothing moves'); assert.ok(a.includes('jobBead') && a.includes('jobRing31'));
    assert.equal((W.calls.walkTo || 0) + (W.calls.plane || 0), 0);
  }
  const W = await world(); W.agents.ada._statusState = 'working';
  for (let i = 0; i < 6; i++) W.ev('work.request', { agent: 'ada', to: 'bo', job: 'job_' + i });
  assert.equal(W.planes.length, 3); W.flags.calm = true; W.f.reset('calm'); assert.equal(W.s().flights, 0); assert.equal(W.s().desks.find(d => d.key === 'bo').work.others, 2, 'the waiting folders are on the desk at once');
  pass('Calm and reduced motion: everything is there, nothing walks, flies or pulses');
}
{ // many at once: bounded, nothing lost
  const W = await world(); W.agents.ada._statusState = 'working';
  for (let i = 0; i < 30; i++) W.ev('work.request', { agent: 'ada', to: ['bo', 'cy', 'dee'][i % 3], job: 'job_' + i });
  assert.equal(W.planes.length, 3); assert.ok(W.s().flights <= 12);
  W.tick(7000); W.land(); assert.equal(W.s().flights, 0);
  const on = W.s().desks.reduce((n, d) => n + 1 + d.work.others, 0); assert.equal(on, 24, 'eight a desk, the rest is in the job list');
  for (let i = 0; i < 40; i++) W.ev('work.wait', { agent: ['ada', 'bo', 'cy', 'dee'][i % 4], on: ['bo', 'cy', 'dee', 'ada'][(i >> 2) % 4], onKind: 'agent', job: 'w' + i });
  assert.ok(W.s().links.length <= 10); pass('a burst: three flights, a bounded queue, eight folders a desk, ten strings');
}
{ // nothing is worked out again while nothing changes
  const W = await world(); W.ev('work.wait', { agent: 'ada', on: 'cy', onKind: 'agent', job: 'job_1' }); W.ev('branch.health', { branch: 'ENG', level: 'busy' }); W.tick(3000);
  const v = W.s().version, n = W.calls.deskPlaces, scene = W.api.scene(), st = W.statics;
  for (let i = 0; i < 300; i++) { W.tick(50); W.draw(); assert.equal(W.api.scene(), scene); }
  assert.equal(W.s().version, v); assert.equal(W.calls.deskPlaces, n); assert.equal(W.statics, st);
  W.layout++; W.tick(700); assert.ok(W.s().version > v, 'a moved desk is noticed'); pass('300 idle frames: the same scene object, no geometry, no still layer');
}
{ // clicking and pointing
  const W = await world();
  W.ev('work.wait', { agent: 'ada', on: 'cy', onKind: 'agent', job: 'job_1', number: 12 }); W.ev('work.blocked', { agent: 'bo', job: 'job_2' }); W.ev('huddle.start', { agents: ['cy', 'dee'], job: 'job_3' }); W.ev('branch.health', { branch: 'ENG', level: 'needs', open: 4, needs: 2, done: 1 }); W.ev('work.request', { to: 'dee', job: 'job_4', branch: 'OPS' });
  const at = [[W.f._canvasOf('ada', 'mark'), 'job:job_1'], [W.f._canvasOf('bo', 'mark'), 'job:job_2'], [W.f._canvasOf('dee', 'work'), 'job:job_4'], [W.f._find('rings'), 'job:job_3'], [W.f._find('links'), 'job:job_1'], [W.f._find('plates'), 'branch:ENG']];
  for (const [p, want] of at) { W.opened = []; assert.equal(W.f.click(p.x, p.y, false), true, want); assert.deepEqual(W.opened, [want]); assert.equal(W.f.hover(p.x, p.y), true); W.labels = []; W.draw(); assert.equal(W.labels.length, 1); }
  W.f.hover(at[0][0].x, at[0][0].y); assert.equal(W.s().label, 'Ada waits for Cy: job #12'); W.f.hover(at[5][0].x, at[5][0].y); assert.equal(W.s().label, 'Engineering: needs a person · 4 open · 2 for a person · 1 done in 24 h');
  assert.equal(W.f.click(900, 650, false), false, 'the bare floor');
  const p = at[1][0]; W.body = () => true; assert.equal(W.f.click(p.x + 15, p.y, true), false, 'a tap on a person beside it is the person\'s'); W.body = null; assert.equal(W.f.click(p.x + 15, p.y, true), true, 'a finger beside it is close enough');
  W.flags.edit = true; assert.equal(W.f.click(p.x, p.y, false), false); W.flags.edit = false;
  const N = await world({ org: false }); N.ev('work.blocked', { agent: 'bo', job: 'job_2' }); assert.equal(N.f.click(p.x, p.y, false), false, 'no organization windows: the click goes on'); assert.equal(N.f.hover(p.x, p.y), false); assert.equal(N.api.openBranch('ENG'), false);
  pass('every visual opens its job or branch, and does nothing without VOOrg');
}
{ // an office with a passcode: this page is not signed in
  const shut = { ok: true, available: true, can_manage: false, sign_in: true, passcode: true };
  const W = await world({ layer: shut, snapshot: { blocked: [{ agent: 'bo', job: 'job_1' }], health: { ENG: { branch: 'ENG', level: 'needs', open: 3 } }, huddles: [{ agents: ['ada', 'cy'], job: 'job_2' }] } });
  const nothing = why => { assert.deepEqual(W.draw(), [], why); assert.equal(W.api.scene(), null); assert.equal(W.api.branch('ENG'), null); assert.equal(W.api.groundVersion('soft'), 0); assert.equal(W.f.click(329, 290, false), false); assert.equal(W.api.openBranch('ENG'), false); };
  nothing('sign in: nothing is drawn');
  W.agents.ada._statusState = 'working'; W.ev('work.request', { agent: 'ada', to: 'dee', job: 'job_3' }); W.ev('work.review', { agent: 'ada', to: 'cy', job: 'job_4' }); W.ev('work.accept', { agent: 'dee', job: 'job_3' }); W.tick(500);
  nothing('nor for what happens meanwhile'); assert.equal((W.calls.plane || 0) + (W.calls.walkTo || 0), 0); assert.deepEqual(W.director.runningKeys(), []); assert.equal(W.f.isBusy(), false); assert.equal(W.statics, 0);
  W.asked.length = 0; W.tick(65000); await W.answered(); assert.ok(W.asked.length >= 1 && W.asked.length <= 3, 'asked again now and then, got ' + W.asked.length); nothing('still not');
  W.layer = { ok: true, available: true, can_manage: true, sign_in: false }; W.f.onVisibility(true); await W.answered();
  assert.equal(W.desk('bo').mark, 'cone', 'signed in: what stands is there'); assert.equal(W.desk('cy').work, 'review'); assert.equal(W.s().rings.length, 1); assert.equal(W.api.branch('ENG').open, 3); assert.equal(W.statics, 1);
  W.layer = shut; W.f.onState({ open: { blocked: [{ agent: 'bo', job: 'job_1' }] } }); await W.answered(); nothing('a passcode set later closes it again');
  W.layer = { ok: true, available: false }; W.f.onVisibility(true); await W.answered(); nothing('not available');
  W.layer = null; W.f.onVisibility(true); await W.answered(); nothing('no such layer');
  assert.ok(W.asked.every(u => u === '/api/org/state'), 'and its stream is never opened');
  const F = await world({ layer: shut }); F.layer = { ok: true, sign_in: false }; F.agents.ada._statusState = 'working'; F.clock += 31000; F.ev('work.request', { agent: 'ada', to: 'dee', job: 'job_9' });
  assert.equal(F.planes.length, 0); await F.answered(); F.tick(400); assert.equal(F.planes.length, 1, 'the first folder waits for the answer, then flies');
  pass('a page that has to sign in shows nothing, and everything once it may');
}
{ // a slow computer makes few of the office's steps: a live folder lands by the clock too, once
  const W = await world(); W.agents.ada._statusState = 'working'; W.ev('work.request', { agent: 'ada', to: 'dee', job: 'job_1', branch: 'OPS' });
  W.tick(7900); assert.equal(W.planes[0].caught, false); assert.equal(W.desk('dee'), null); W.tick(200); assert.equal(W.planes[0].caught, true); assert.equal(W.planes[0].onCatch, null); assert.equal(W.desk('dee').work, 'folder:fresh');
  pass('a folder in the air lands after eight seconds at the latest');
}
{ // a replay, told as app/org/replay.js tells it, from recorded events through the windows' own model
  let seq = 0;
  const ev = (type, actor, data, more = {}) => M.normalize.event({ seq: ++seq, at: seq * 60000, type, actor_kind: actor ? 'agent' : 'human', actor: actor || 'office', job: 'job_7', branch: 'OPS', data, ...more });
  const job = (actor, change, from, to, owner, more) => ev('org.job', actor, { change, from, to, owner_kind: 'agent', owner, ...more });
  const events = [job('ada', 'requested', null, 'requested', 'bo'), job('bo', 'moved', 'requested', 'accepted', 'bo'), job('bo', 'moved', 'accepted', 'working', 'bo'),
    job('bo', 'moved', 'working', 'waiting', 'bo', { waiting_kind: 'agent', waiting_on: 'cy' }), job('bo', 'wait_ended', 'waiting', 'working', 'bo'), ev('org.handoff', 'bo', { state: 'offered', to: 'dee', by: 'bo' }), ev('org.handoff', 'dee', { state: 'declined', to: 'dee', by: 'bo' }),
    job('bo', 'moved', 'working', 'blocked', 'bo'), job('bo', 'moved', 'blocked', 'review', 'bo', { reviewer_kind: 'agent', reviewer: 'cy' }), job('cy', 'moved', 'review', 'done', 'bo')];
  const steps = M.replay(events, M.normalize.job({ id: 'job_7', number: 7, to_branch: 'OPS', from_kind: 'agent', from_id: 'ada', owner_kind: 'agent', owner: 'bo', state: 'done', reviewer_kind: 'agent', reviewer: 'cy' }));
  assert.equal(steps.length, 10); assert.deepEqual(steps.map(s => s.life && s.life.type), ['work.request', 'work.accept', null, 'work.wait', 'work.wait.end', 'work.handoff', 'work.decline', 'work.blocked', 'work.review', 'work.done']);
  const player = (W, practice = false) => {
    const tell = (phase, i, jump) => { const s = steps[i]; W.replay({ phase, job: 'job_7', number: 7, practice, index: i, total: steps.length, jump: !!jump, at: s ? s.event.at : 0, event: phase === 'step' ? s.life : null, after: s ? s.after : null }); };
    return { start: (i = 0) => { tell('start', i); tell('step', i, true); }, step: i => tell('step', i), jump: i => tell('step', i, true), stop: () => tell('stop', 9) };
  };
  const stands = W => { const s = W.s(); return { desks: Object.fromEntries(s.desks.filter(d => (d.work && d.work.replay) || (d.mark && d.mark.replay)).map(d => [d.key, [d.work && d.work.replay ? d.work.kind + (d.work.state ? ':' + d.work.state : '') : '', d.mark && d.mark.replay ? d.mark.kind : '']])), links: s.links.length, text: s.replay && s.replay.text }; };
  const WANT = [[{ bo: ['folder:fresh', ''] }, 0, 'Replay 1/10: New work for Bo: job #7'], [{ bo: ['folder:ok', ''] }, 0, 'Replay 2/10: Bo accepted job #7'], [{ bo: ['folder:ok', ''] }, 0, 'Replay 3/10: Bo works on job #7'],
    [{ bo: ['folder:ok', 'wait'] }, 1, 'Replay 4/10: Bo waits for Cy: job #7'], [{ bo: ['folder:ok', ''] }, 0, 'Replay 5/10: Bo works on job #7'], [{ dee: ['folder:fresh', ''] }, 0, 'Replay 6/10: New work for Dee: job #7'], [{ bo: ['folder:ok', ''], dee: ['folder:no', ''] }, 0, 'Replay 7/10: Dee declined job #7'],
    [{ bo: ['folder:ok', 'cone'] }, 0, 'Replay 8/10: Bo is blocked: job #7'], [{ cy: ['review', ''] }, 0, 'Replay 9/10: Cy reviews job #7 by Bo'], [{ bo: ['tray', ''], ada: ['folder:done', ''] }, 0, 'Replay 10/10: Bo finished job #7']];

  // step by step, by leaps, backwards: always the same picture; and the live tables are what they were
  const live = { waits: [{ type: 'work.wait', agent: 'cy', on: 'dee', onKind: 'agent', job: 'job_1' }], blocked: [{ type: 'work.blocked', agent: 'bo', job: 'job_2' }], reviews: [{ type: 'work.review', agent: 'bo', to: 'cy', job: 'job_7' }] };
  const W = await world({ snapshot: live }), P = player(W), before = plain(W.s().desks), beforeLinks = plain(W.s().links);
  W.tick(2500); W.statics = 0;                               // (the still layer has caught up with the snapshot)
  P.start();
  for (let i = 0; i < steps.length; i++) {
    if (i) P.step(i);
    W.land(); W.tick(300); const s = stands(W);
    assert.deepEqual([s.desks, s.links - 1, s.text], WANT[i], 'played: step ' + (i + 1));
  }
  for (const i of [3, 8, 0, 5, 9]) { P.jump(i); assert.equal(W.planes.length, 0, 'a leap acts nothing out'); const s = stands(W); assert.deepEqual([s.desks, s.links - 1, s.text], WANT[i], 'by a leap: step ' + (i + 1)); }
  P.jump(8); assert.equal(W.s().desks.filter(d => d.work && d.work.kind === 'review').length, 1, 'the job stands once, as it was then'); assert.equal(W.desk('bo').mark, 'cone', 'what other jobs left is still there');
  assert.equal(W.f.click(700 - 200 - 24, 310 - 21, false), true); assert.deepEqual(W.opened, ['job:job_7'], 'a click opens the replayed job');
  P.stop(); W.tick(100); assert.deepEqual(plain(W.s().desks), before); assert.deepEqual(plain(W.s().links), beforeLinks); assert.equal(W.s().replay, null); assert.deepEqual(W.director.runningKeys(), []); assert.equal(W.statics, 0, 'the still layer is never drawn again for it');

  // acted out: the folder flies as a replay, the stamp comes down, a gesture; only the newest step is in the air
  P.start(1); W.agents.ada.isSitting = W.agents.bo.isSitting = true; P.step(0); assert.equal(W.planes.length, 1); assert.ok(W.planes[0].job.replay, 'marked for game.js: no live place in the air, no note on the people'); assert.deepEqual(stands(W).desks, {}, 'on its way');
  assert.equal(W.agents.ada._lifePose, 'give'); const first = W.planes[0]; P.step(1); assert.equal(first.caught, true, 'the next step does not wait for it'); assert.equal(first.onCatch, null); assert.deepEqual(stands(W).desks, WANT[1][0]);
  W.planes.length = 0; assert.ok(W.f.isBusy()); W.draw(); assert.ok(W.drawn.some(d => d.n === 'jobStamp') && W.drawn.some(d => d.n === 'jobAgain'), 'stamp and badge'); assert.ok(W.labels.at(-1).startsWith('Replay 2/10'), 'in words');
  P.start(1); P.step(0); W.tick(1400); assert.ok(W.s().replay.air); W.tick(200); assert.ok(W.planes.at(-1).caught, 'a slow computer: it lands by the clock'); assert.deepEqual(stands(W).desks, WANT[0][0]); W.planes.length = 0;
  P.stop(); W.tick(200); assert.deepEqual(W.director.runningKeys(), [], 'a gesture ends with it'); assert.ok(!W.draw().includes('jobAgain'));
  W.agents.bo._statusState = 'working'; P.start(); P.step(1); assert.ok(!W.agents.bo._lifePose, 'real work is not disturbed'); P.stop(); W.agents.bo._statusState = 'idle';

  // live news for the same people end it; the rest of that run stays away until the person moves it
  P.start(); P.step(1); W.ev('work.request', { agent: 'dee', to: 'cy', job: 'job_8', branch: 'OPS' }); assert.ok(W.s().replay, 'news for others do not');
  W.ev('branch.health', { branch: 'OPS', level: 'busy', open: 1 }); assert.ok(W.s().replay);
  W.ev('work.blocked', { agent: 'ada', job: 'job_9' }); assert.equal(W.s().replay, null); assert.equal(W.desk('ada').mark, 'cone', 'and are shown themselves'); P.step(2); assert.equal(W.s().replay, null); P.jump(3); assert.ok(W.s().replay); P.stop();
  P.start(8); W.ev('huddle.start', { agents: ['cy', 'dee'], job: 'job_5', branch: 'OPS' }); assert.equal(W.s().replay, null, 'a huddle with one of them too');

  // played to the end: gone after a moment; the practice company never shows; Calm and reduced motion
  P.start(9); W.tick(5000); assert.ok(W.s().replay); W.tick(1500); assert.equal(W.s().replay, null, 'over');
  player(W, true).start(3); assert.equal(W.s().replay, null, 'practice');
  for (const flag of ['calm', 'reduced']) {
    const C = await world(), Q = player(C); C.flags[flag] = true; Q.start();
    for (let i = 1; i < steps.length; i++) { Q.step(i); const s = stands(C); assert.deepEqual([s.desks, s.links, s.text], WANT[i], flag); C.draw(); assert.ok(!C.drawn.some(d => d.n === 'jobStamp')); }
    assert.equal((C.calls.plane || 0) + (C.calls.walkTo || 0), 0); assert.deepEqual(C.director.runningKeys(), []); assert.ok(C.labels.some(l => l.startsWith('Replay 10/10')));
  }
  { const C = await world(), Q = player(C); Q.start(1); Q.step(0); assert.equal(C.planes.length, 1); C.flags.calm = true; C.f.reset('calm'); assert.equal(C.planes[0].caught, true); assert.deepEqual(stands(C).desks, WANT[0][0], 'Calm in the middle of a flight: it lies there'); }
  // a page that has to sign in, and one that was never asked for anything
  { const C = await world({ layer: { ok: true, available: true, sign_in: true } }), Q = player(C); Q.start(3); await C.answered(); assert.equal(C.s().any, false); assert.deepEqual(C.draw(), []); }
  { const C = await world({ layer: null }); C.layer = { ok: true, sign_in: false }; C.asked.length = 0; const Q = player(C); Q.start(3); assert.equal(C.s().any, false); await C.answered(); assert.deepEqual(C.asked, ['/api/org/state']); assert.deepEqual(stands(C).desks, WANT[3][0]); }
  pass('replay: each recorded step on top of what stands, marked as a replay, gone when it stops, ends or news come');
}
{ // switched off, agents that leave
  const W = await world(); W.ev('work.blocked', { agent: 'bo', job: 'job_2' }); W.ev('work.request', { to: 'bo', job: 'job_3' }); W.ev('branch.health', { branch: 'ENG', level: 'busy' });
  W.on.teamwork = false; W.f.onSettings(); assert.deepEqual(W.draw(), []); assert.equal(W.api.scene(), null); assert.equal(W.api.branch('ENG'), null); W.ev('work.wait', { agent: 'ada', on: 'bo', onKind: 'agent', job: 'job_5' });
  W.on.teamwork = true; W.f.onSettings(); assert.equal(W.desk('bo').mark, 'cone', 'what stood still stands'); assert.equal(W.desk('ada').mark, 'wait');
  delete W.agents.bo; W.f.onRoster(); assert.equal(W.desk('bo'), null); W.draw(); W.f.reset('disabled'); assert.equal(W.s().any, false);
  pass('switched off and on again, and an agent that leaves the office');
}
console.log(passed + '/15 passed');
