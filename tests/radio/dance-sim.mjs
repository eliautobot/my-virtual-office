// How much the office dances (Office life > Dancing to the radio), measured: the office's own simulation stepped on a
// virtual clock (60 steps a second, no drawing) with 20 idle agents, dance music fed as Host-Caster's status and groove
// messages (120 BPM, a drop now and then), sampled once a virtual second. Checks:
//   Now and then (the default): over 30 virtual minutes the average share of the free people dancing a real dance
//     (not the background nods) is 10-20 %; never more than the cap (about 1 in 5) but for a drop's jump (4 beats);
//     after a dance a person waits its cooldown (3+ min) before the next; a dance lasts a song or less; the circle
//     at most once every 10 minutes, a few people; the background nods stay subtle (head nod / foot tap / chair).
//   Off: nobody dances (not even a nod), at once.  Party: most of the free people dance most of the time.
//   PLAYWRIGHT_CORE_PATH=... node tests/radio/dance-sim.mjs [minutes=30]
import { loadPlaywright, findChrome, openOffice, makeWorld, checker } from './lib.mjs';

const pw = loadPlaywright();
if (!pw) { console.log('SKIP tests/radio/dance-sim.mjs: playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)'); process.exit(0); }
const chrome = findChrome();
if (!chrome) { console.log('SKIP tests/radio/dance-sim.mjs: Chrome was not found'); process.exit(0); }
const MINUTES = Number(process.argv[2] || 30);
const { check, done } = checker('tests/radio/dance-sim.mjs');
const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
try {
  // no Host-Caster window (its own status would stop the fed music): the messages go straight in
  const { page, errors, ctx } = await openOffice(browser, { world: makeWorld({ agents: 20, apps: false }), graphics: '2d' });
  try {
    await page.waitForFunction(() => window.agents.length >= 20 && window.VORadioOffice && window.VORadioOffice._sim, null, { timeout: 30000 });
    // the virtual clock: no drawing, the simulation stepped by hand
    await page.evaluate(() => {
      window.requestAnimationFrame = function () { return 0; };
      const t0 = Date.now(), p0 = performance.now();
      window.__V = t0;
      Date.now = function () { return window.__V; };
      performance.now = function () { return p0 + (window.__V - t0); };
      window.__T0 = t0;
      agents.forEach((a) => { a.state = 'idle'; a.task = ''; });
      window.__music = (on, opts) => {
        const V = window.__V;
        window.VORadioOffice._sim.feed('status', { type: 'status', playing: on, talking: false, title: on ? 'Sim Song' : '', artist: '', caps: { hosts: 1, groove: 1 }, account: 'none', station: null, phase: on ? 'music' : 'off', onAir: on, hosts: [], speaking: null });
        if (on) window.VORadioOffice._sim.feed('groove', Object.assign({ type: 'groove', at: V, bpm: 120, period: 500, lastBeat: V - ((V - window.__T0) % 500), energy: 0.75, bass: 0.7, brightness: 0.5, section: 'steady', style: 'dance', locked: true, confidence: 0.9 }, opts || {}));
        else window.VORadioOffice._sim.feed('groove', { type: 'groove', at: V, bpm: null, period: null, lastBeat: null, energy: 0, bass: 0, brightness: 0, section: 'calm', style: 'dance', locked: false, confidence: 0 });
      };
      window.__setMode = (m) => { const L = window.VOLife, s = L.settings(); s.radio = { dancing: m }; L.applySettings(s); };
      // run `secs` virtual seconds; sample once a second
      window.__run = (secs, opts) => {
        const out = [];
        for (let s = 0; s < secs; s++) {
          const el = (window.__V - window.__T0) / 1000;
          const drop = opts && opts.drops && el % 300 >= 150 && el % 300 < 158;   // a drop every 5 minutes, 8 s of it
          window.__music(true, drop ? { section: 'drop', energy: 0.95 } : null);
          for (let k = 0; k < 60; k++) { window.__V += 1000 / 60; _simulationStep(); }
          const i = window.VORadioOffice.inspect();
          const real = i.dancers.filter((d) => !d.host && (d.session || d.circle) && !d.work);
          const burst = i.dancers.filter((d) => !d.host && d.drop && !d.session && !d.circle);
          const bg = i.dancers.filter((d) => !d.host && d.bg);
          out.push({ t: Math.round(el), free: i.free, real: real.map((d) => d.id), burst: burst.length, bg: bg.map((d) => d.move), any: i.dancers.length,
            circle: i.circle ? i.circle.n : 0, mode: i.mode, sessions: i.sessions.filter((x) => !x.circle).map((x) => x.id) });
        }
        return out;
      };
    });
    const run = async (secs, opts) => { let all = []; for (let k = 0; k < secs; k += 60) all = all.concat(await page.evaluate(([n, o]) => window.__run(n, o), [Math.min(60, secs - k), opts || null])); return all; };

    // ---- Now and then (the default)
    check('the default is Now and then', (await page.evaluate(() => window.VORadioOffice.inspect().mode)) === 'sometimes');
    const t0 = Date.now();
    const S = await run(MINUTES * 60, { drops: true });
    console.log(`(${MINUTES} virtual minutes in ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    const freeAvg = S.reduce((a, s) => a + s.free, 0) / S.length;
    const share = S.reduce((a, s) => a + (s.free ? s.real.length / s.free : 0), 0) / S.length;
    check(`Now and then: on average ${(share * 100).toFixed(1)} % of the free people dance (10-20 %)`, share >= 0.10 && share <= 0.20, JSON.stringify({ share, freeAvg }));
    const capOf = (free) => Math.max(1, Math.round(free * 0.2));
    const over = S.filter((s) => s.real.length > capOf(s.free));
    check('never more than the cap (about 1 in 5 of the free people) dancing a real dance', over.length === 0, JSON.stringify(over.slice(0, 3)));
    const maxShare = Math.max(...S.map((s) => (s.free ? (s.real.length + s.burst) / s.free : 0)));
    let burstRun = 0, longest = 0; S.forEach((s) => { burstRun = s.burst ? burstRun + 1 : 0; longest = Math.max(longest, burstRun); });
    check(`more only for a moment on a drop (the jump: ${longest} s at most, up to ${(maxShare * 100).toFixed(0)} %)`, longest <= 3 && S.some((s) => s.burst > 0), JSON.stringify({ longest, maxShare }));
    // sessions per person: lengths and the cooldown between them
    const per = {};
    S.forEach((s, k) => {   // a dance session: from the moment it is chosen (the walk to the floor included) to its end
      const prev = k ? new Set(S[k - 1].sessions) : new Set(), cur = new Set(s.sessions);
      s.sessions.forEach((id) => { if (!prev.has(id)) (per[id] = per[id] || []).push({ start: s.t, end: null }); });
      prev.forEach((id) => { if (!cur.has(id)) { const l = per[id]; if (l && l.length && l[l.length - 1].end == null) l[l.length - 1].end = s.t; } });
    });
    const sessions = Object.values(per).flat().filter((x) => x.end != null);
    const gaps = []; Object.values(per).forEach((l) => { for (let k = 1; k < l.length; k++) if (l[k - 1].end != null) gaps.push(l[k].start - l[k - 1].end); });
    const circleStarts = S.filter((s, k) => s.circle && !(k && S[k - 1].circle)).map((s) => s.t);
    const lens = sessions.map((x) => x.end - x.start).sort((a, b) => a - b);
    // (a circle member's dance is part of the circle; the circle lasts 48-80 beats)
    check(`a dance lasts a song or less (longest ${lens[lens.length - 1]} s, median ${lens[Math.floor(lens.length / 2)]} s, ${sessions.length} dances)`, sessions.length >= 10 && lens[lens.length - 1] <= 150, JSON.stringify(lens.slice(-5)));
    check(`a cooldown of minutes after a dance (shortest wait ${Math.min(...gaps)} s, ${gaps.length} repeat dancers)`, gaps.length >= 3 && Math.min(...gaps) >= 175, JSON.stringify(gaps.slice(0, 10)));
    const spacing = circleStarts.slice(1).map((t, k) => t - circleStarts[k]);
    check(`the dance circle rarely (${circleStarts.length} in ${MINUTES} min, at least ${spacing.length ? Math.min(...spacing) : '-'} s apart, at most ${Math.max(0, ...S.map((s) => s.circle))} people)`,
      circleStarts.length <= Math.ceil(MINUTES / 10) && spacing.every((d) => d >= 590) && S.every((s) => s.circle <= 4), JSON.stringify({ circleStarts }));
    const bgMoves = new Set(S.flatMap((s) => s.bg));
    const bgShare = S.reduce((a, s) => a + (s.free ? s.bg.length / s.free : 0), 0) / S.length;
    check(`the background is subtle: ${[...bgMoves].join(', ')} (${(bgShare * 100).toFixed(0)} % at a time)`, [...bgMoves].every((m) => ['headnod', 'foottap', 'chairgroove'].includes(m)) && bgShare < 0.4);
    console.log(`  Now and then: free ${freeAvg.toFixed(1)}, dancing ${(share * 100).toFixed(1)} %, background ${(bgShare * 100).toFixed(1)} %, ${sessions.length} dances, ${circleStarts.length} circles`);

    // ---- Off: nobody, at once
    await page.evaluate(() => window.__setMode('off'));
    const O = await run(5 * 60);
    check('Off: honoured at once, nobody dances (not even a nod) for 5 minutes', O.slice(1).every((s) => s.any === 0) && O[0].mode === 'off', JSON.stringify(O.filter((s) => s.any).slice(0, 2)));

    // ---- Party: the club
    await page.evaluate(() => window.__setMode('party'));
    const P = await run(10 * 60);
    const pShare = P.slice(30).reduce((a, s) => a + (s.free ? (s.real.length + P.length * 0) / s.free : 0), 0) / (P.length - 30);
    const pAny = P.slice(30).reduce((a, s) => a + (s.free ? (s.any) / s.free : 0), 0) / (P.length - 30);
    check(`Party: most of the free people dance (${(pAny * 100).toFixed(0)} % moving to it)`, pAny >= 0.5, JSON.stringify({ pShare, pAny }));
    // ---- back to Now and then: the cap again at once
    await page.evaluate(() => window.__setMode('sometimes'));
    const B = await run(60);
    check('back to Now and then: within the cap again at once', B.slice(1).every((s) => s.real.length <= capOf(s.free)), JSON.stringify(B.slice(0, 3)));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
} finally { await browser.close(); }
process.exit(done() ? 0 : 1);
