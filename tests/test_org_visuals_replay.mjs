// The replay of a job in the real page, all four looks: the steps come from recorded events through the organization
// windows' own model (app/org/model.js) and are told as app/org/replay.js tells them. Each step is painted, wears the
// "again" badge and says so in words, leaves the live state and the people's notes alone, and goes when it stops.
// Headless Chrome on a loopback fixture office (test_org_visuals_lib.mjs). Skips without a browser or without app/org.
// ORG_VISUALS_SHOTS=<folder> also saves pictures; ORG_VISUALS_MODES=2d,3d runs some looks only.
// Run: PLAYWRIGHT_CORE_PATH=... node tests/test_org_visuals_replay.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, MODES, findChrome, grab, hue, launch, loadPlaywright, look, makeOffice, openPage, shot, skip, sleep, startOffice, tell } from './test_org_visuals_lib.mjs';

const NAME = 'test_org_visuals_replay', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
if (!fs.existsSync(path.join(APP, 'org', 'model.js'))) skip(NAME, 'this tree has no organization windows (app/org)');
const only = (process.env.ORG_VISUALS_MODES || '').split(',').filter(Boolean), modes = MODES.filter(m => !only.length || only.includes(m.id));
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

// a0 asks a1; a1 waits for a3, offers it to a4 who declines, is blocked; a5 checks; done.
const job = (seq, actor, change, from, to, more) => ({ seq, at: seq * 60000, type: 'org.job', actor_kind: 'agent', actor, job: 'job_7', branch: 'BIZ', data: { change, from, to, owner_kind: 'agent', owner: 'a1', ...more } });
const hand = (seq, actor, state) => ({ seq, at: seq * 60000, type: 'org.handoff', actor_kind: 'agent', actor, job: 'job_7', branch: 'BIZ', data: { state, to: 'a4', by: 'a1' } });
const EVENTS = [job(1, 'a0', 'requested', null, 'requested'), job(2, 'a1', 'moved', 'requested', 'accepted'), job(3, 'a1', 'moved', 'accepted', 'waiting', { waiting_kind: 'agent', waiting_on: 'a3' }), job(4, 'a1', 'wait_ended', 'waiting', 'working'),
  hand(5, 'a1', 'offered'), hand(6, 'a4', 'declined'), job(7, 'a1', 'moved', 'working', 'blocked'), job(8, 'a1', 'moved', 'blocked', 'review', { reviewer_kind: 'agent', reviewer: 'a5' }), job(9, 'a5', 'moved', 'review', 'done')];
const JOB = { id: 'job_7', number: 7, to_branch: 'BIZ', from_kind: 'agent', from_id: 'a0', owner_kind: 'agent', owner: 'a1', state: 'done', reviewer_kind: 'agent', reviewer: 'a5' };
const install = page => page.evaluate(([events, job]) => {
  const M = VOOrg.model, steps = M.replay(events.map(M.normalize.event), M.normalize.job(job));
  window.__tell = (phase, i, jump) => { const s = steps[i]; window.dispatchEvent(new CustomEvent('vo:org-replay', { detail: { phase, job: 'job_7', number: 7, practice: false, index: i, total: steps.length, jump: !!jump, at: s ? s.event.at : 0, event: phase === 'step' && s ? s.life : null, after: s ? s.after : null } })); };
  return steps.length;
}, [EVENTS, JOB]);
const say = (page, phase, i = 0, jump = false) => page.evaluate(([p, i, j]) => window.__tell(p, i, j), [phase, i, jump]);
// How often somebody was noted to have sent or got a folder of work.
const notes = page => page.evaluate(() => agents.reduce((n, a) => n + a.intentHistory.filter(s => /Sent work to|Got a folder of work/.test(s)).length, 0));
const purple = (page, key, which) => page.evaluate(([k, w]) => VOTeamwork.feature._canvasOf(k, w), [key, which]).then(async p => { assert.ok(p, key + ' ' + which); const r = 22 * await page.evaluate(() => VOLifeHost.scale()); return hue(await grab(page, { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 }), 245, 280); });

const browser = await launch(playwright);
try {
  for (const mode of modes) {
    const server = await startOffice(makeOffice({ n: 12 }));
    try {
      const { context, page, errors, state } = await openPage(browser, server, { mode: mode.id });
      assert.equal(await install(page), EVENTS.length);
      await tell(server, page, { type: 'work.blocked', agent: 'a2', branch: 'ENG', job: 'job_1', number: 1 }, { type: 'work.wait', agent: 'a8', on: 'a9', onKind: 'agent', branch: 'OPS', job: 'job_2', number: 2 });
      await look(page, 330, 300, 1.7); await sleep(500);
      // (a live folder does leave notes: the count below means something)
      await page.evaluate(() => VOLifeHost.plane('a10', 'a11', 'folder', {})); assert.equal(await notes(page), 1); await page.evaluate(() => { paperAirplanes.length = 0; });
      const strip = s => JSON.stringify([s.desks.map(d => [d.key, d.work && d.work.kind, d.mark && d.mark.kind]), s.links, s.rings]), before = strip(await state()), said = await notes(page);

      // every step by a leap: painted with its badge
      await say(page, 'start'); await say(page, 'step', 0, true); await sleep(400);
      for (const [i, key, which] of [[0, 'a1', 'work'], [1, 'a1', 'work'], [2, 'a1', 'mark'], [4, 'a4', 'work'], [5, 'a4', 'work'], [6, 'a1', 'mark'], [7, 'a5', 'work'], [8, 'a1', 'work']]) {
        await say(page, 'step', i, true); await sleep(mode.id === '2d' ? 60 : 250);
        const got = await purple(page, key, which); if (i === 0) await shot(page, 'replay-first-' + mode.id); assert.ok(got > 0.005, `${mode.name}: step ${i + 1} wears the badge (${got.toFixed(3)})`);
        assert.ok((await state()).replay.text.startsWith(`Replay ${i + 1}/9: `));
        if (i === 2 || i === 5) await shot(page, `replay-${i === 2 ? 'wait' : 'declined'}-${mode.id}`);
      }
      assert.equal((await state()).desks.find(d => d.key === 'a2').mark.kind, 'cone', 'other jobs stand as they did');
      pass(mode.name + ': every step is painted, with its badge and in words');

      // acted out: a folder flies as a replay, lands, is stamped
      await say(page, 'step', 0, true); await say(page, 'step', 0);
      // (looked at as soon as it is drawn: on a slow computer it lands by the clock, however far it came)
      const air = await (await page.waitForFunction(solid => { const p = paperAirplanes.find(q => q.job && q.job.replay && !q.caught && q.progress > 0), up = s => !!(s && s.mesh && s.mesh.alive); return p && (!solid || up(p.spec)) ? { life: p.life, model: up(p.spec), badge: up(p.spec2) } : null; }, mode.id !== '2d')).jsonValue();
      assert.deepEqual(air, { life: false, model: mode.id !== '2d', badge: mode.id !== '2d' }); await shot(page, 'replay-flight-' + mode.id);
      await page.waitForFunction(() => { const d = VOTeamwork.feature._debug().desks.find(x => x.key === 'a1'); return d && d.work && d.work.replay && d.work.state === 'fresh'; }, null, { timeout: 8000 });
      await say(page, 'step', 1); await sleep(250); await shot(page, 'replay-stamp-' + mode.id);
      assert.equal(await notes(page), said, 'nobody is noted to have sent or got work now');
      pass(mode.name + ': a step is acted out, without a note on the people');

      // stopped: as before. News for one of them: the replay gives way
      await say(page, 'stop', 8); await sleep(200); const after = await state(); assert.equal(after.replay, null); assert.equal(strip(after), before); assert.equal(await page.evaluate(() => paperAirplanes.filter(p => p.job && !p.caught).length), 0);
      await say(page, 'start'); await say(page, 'step', 3, true); assert.ok((await state()).replay);
      await tell(server, page, { type: 'work.blocked', agent: 'a1', branch: 'ENG', job: 'job_3', number: 3 }); assert.equal((await state()).replay, null); await say(page, 'step', 4); assert.equal((await state()).replay, null);
      assert.equal((await state()).desks.find(d => d.key === 'a1').mark.replay, false);
      assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => _loopErrorCount), 0); await context.close();
      pass(mode.name + ': stops cleanly, and gives way to live news for the same people');
    } finally { await server.close(); }
  }
  { // reduced motion: quietly
    const server = await startOffice(makeOffice({ n: 12 }));
    try {
      const { context, page, errors, state } = await openPage(browser, server, { mode: '2d', reduced: true }); await install(page);
      await say(page, 'start'); await say(page, 'step', 0, true); await page.waitForFunction(() => VOTeamwork.feature._debug().open);
      for (let i = 1; i < EVENTS.length; i++) { await say(page, 'step', i); assert.equal(await page.evaluate(() => paperAirplanes.length + agents.filter(a => a._lifePose || a._lifeHold).length), 0, 'nothing flies, nobody moves'); }
      const s = await state(); assert.deepEqual([s.desks.map(d => [d.key, d.work.kind]).sort(), s.replay.air], [[['a0', 'folder'], ['a1', 'tray']], false]); assert.deepEqual(errors, []); await context.close();
      pass('reduced motion: each step just stands there');
    } finally { await server.close(); }
  }
} finally { await browser.close(); }
console.log(passed + ' passed');
