// The Radio Studio, Host-Caster's hosts and the dancing (v0.16) in real Chrome, classic 2D and 3D, on the fixture office
// (tests/radio/lib.mjs: the office's app/ on a fake origin, the APIs answered by the test) with Host-Caster replaced by
// tests/radio/fake-hostcaster.html, which talks the office protocol of the radio studio contract (status with caps,
// account, station, phase, onAir, hosts, speaking, genre; groove ~10 a second). It proves the behaviour:
//   the studio loads Host-Caster in the background; hosts only with account 'ok' (none / signed-out / expired / error /
//   an older copy: none); on air at the desk in line-up order with headphones, idle otherwise; the speaking host leans
//   to the mic with a bubble; a station change walks the line-up out and in; hosts never in the roster, sidebar,
//   dashboard count, Office life or agentMap; dancing only while music plays and by style; working agents only nod;
//   nobody in a meeting; Calm / reduced motion subtle only; one studio per office (placed in the editor, refused twice,
//   saved and reloaded, refused from a layout); clicks open Host-Caster (station / host); Agent Studio saves a host's
//   look; no page errors; frame time with 25 dancers; the same in 3D (figures, bones, the studio model, clicks).
//   PLAYWRIGHT_CORE_PATH=... node tests/radio/browser.mjs [2d|3d|all|path]
// Skips without playwright-core or Chrome.
import { loadPlaywright, findChrome, openOffice, hcFrame, makeWorld, testLayout, onAir, HOSTS, STATION, checker } from './lib.mjs';
import { gpuArgs } from '../../tools/radio-reel/gpu.mjs';

const pw = loadPlaywright();
if (!pw) { console.log('SKIP tests/radio/browser.mjs: playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)'); process.exit(0); }
const chrome = findChrome();
if (!chrome) { console.log('SKIP tests/radio/browser.mjs: Chrome was not found'); process.exit(0); }
const MODE = process.argv[2] || 'all';
const { check, done } = checker('tests/radio/browser.mjs');
const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'].concat(gpuArgs()) });
const wait = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const insp = (page) => page.evaluate(() => window.VORadioOffice.inspect());

async function hostsFlow(graphics) {
  const tag = '[' + graphics + '] ';
  const world = makeWorld({ agents: 6 });
  world.status.a0 = { state: 'working', task: 'Writing the report' };
  const { page, errors, ctx } = await openOffice(browser, { world, graphics });
  try {
    if (graphics === '3d') check(tag + '3D on', await wait(page, () => window.VOStack && window.VOStack.on && window.VOStack.on(), null, 30000));
    // a studio in the layout: Host-Caster loads in the background (hidden), never shown
    const f = await hcFrame(page);
    const st = await page.evaluate(() => window.VOApps.status());
    check(tag + 'the studio loads Host-Caster in the background', st.loaded && !st.open && st.background, JSON.stringify(st));
    check(tag + 'its hello says background', await f.evaluate(() => window.__hc.inbox.some((m) => m.type === 'hello' && m.background === true)));
    const rosterBefore = await page.evaluate(() => ({ n: agents.length, ids: agents.map((a) => a.id).join(','), defs: AGENT_DEFS.length, life: VOLifeHost.agents().length }));
    // an older Host-Caster: no caps, no hosts
    await f.evaluate(() => window.__hc.old());
    await f.evaluate((s) => window.__hc.set(s), onAir());
    await page.waitForTimeout(900);
    check(tag + 'an older copy (no caps): no hosts', (await insp(page)).hosts.length === 0);
    await f.evaluate(() => window.__hc.modern());
    for (const acc of ['none', 'signed-out', 'expired', 'error']) {
      await f.evaluate((s) => window.__hc.set(s), onAir({ account: acc }));
      await page.waitForTimeout(500);
      const i = await insp(page);
      check(tag + `account ${acc}: no hosts`, i.hosts.length === 0 && i.plan && !i.plan.show, JSON.stringify(i.plan && i.plan.reason));
    }
    // signed in and answering: the line-up walks in and sits at the desk, lead first
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 3) }));
    const seated = await wait(page, () => { const i = window.VORadioOffice.inspect(); return i.hosts.length === 3 && i.hosts.every((h) => h.sitting && h.state === 'working'); }, null, graphics === '3d' ? 45000 : 25000);
    let i = await insp(page);
    check(tag + 'account ok, on air: 3 hosts seated at the studio', seated, JSON.stringify(i.hosts));
    const order = await page.evaluate(() => { const S = window.VORadioStudio, st = S.studioItem(), seats = S.seats(st); return _radioHosts.map((h) => ({ id: h._radioHost.id, seat: h._radioSeat, atSeat: seats[h._radioSeat] && Math.abs(seats[h._radioSeat].x - h.x) <= 3 && Math.abs(seats[h._radioSeat].y - h.y) <= 3, phones: !!(h._lifeDecorLayers && h._lifeDecorLayers.djphones) })); });
    check(tag + 'seats in line-up order (the lead by the console), on the studio seats, headphones on',
      order[0].id === 'host-ana' && order[0].seat === 1 && order[1].seat === 2 && order[2].seat === 0 && order.every((o) => o.atSeat && o.phones), JSON.stringify(order));
    // not agents
    const after = await page.evaluate(() => ({ n: agents.length, ids: agents.map((a) => a.id).join(','), defs: AGENT_DEFS.length, life: VOLifeHost.agents().length,
      map: Object.keys(agentMap).filter((k) => /radio/.test(k)).length, side: (document.querySelector('.vo-sidebar, #sidebar, .sidebar') || document.body).innerText,
      online: (document.querySelector('.vo-dash-online, [data-dash-online]') || {}).textContent || '' }));
    check(tag + 'hosts are not agents (roster, agentMap, AGENT_DEFS, Office life unchanged)', after.n === rosterBefore.n && after.ids === rosterBefore.ids &&
      after.defs === rosterBefore.defs && after.life === rosterBefore.life && after.map === 0, JSON.stringify({ rosterBefore, after: Object.assign({}, after, { side: undefined }) }));
    check(tag + 'no host in the sidebar', !/\bAna\b|\bBen\b|\bCleo\b/.test(after.side));
    // drawn: classic (a tag this frame) or 3D (a figure)
    const drawn = await page.evaluate(() => _radioHosts.map((h) => window.VOStack && window.VOStack.on() ? !!window.VOStack.personAt(h) : h._tagFrame != null));
    check(tag + 'hosts drawn', drawn.every(Boolean), JSON.stringify(drawn));
    // the music: the speakers pump, the platters turn, the ticker; working agents nod
    await f.evaluate(() => window.__hc.groove({ bpm: 120, style: 'dance', energy: 0.8 }));
    await page.waitForTimeout(1600);
    const live = await page.evaluate(() => { const s = window.VORadioStudio.studioItem(), v = window.VORadioOffice.studioLive(s); return { playing: v.playing, ticker: v.ticker, beams: v.beams, spin: v.spin }; });
    check(tag + 'the studio plays: ticker, beams for dance music, platters at the tempo', live.playing && /BLUE HOUR/.test(live.ticker) && live.beams && live.spin != null, JSON.stringify(live));
    // before a song's first beat the beat count is below 0 for a moment: the studio still has its colours (no throw)
    const early = await page.evaluate(() => {
      const s = window.VORadioStudio.studioItem(), out = [];
      try {
        for (let back = 500; back <= 12000; back += 700) {
          window.VORadioOffice._sim.setNow(() => Date.now() - back);
          const v = window.VORadioOffice.studioLive(s);
          out.push(!!(v && v.colors && v.colors.length && v.spin >= 0 && v.spin < 1));
        }
      } catch (e) { out.push('threw: ' + e.message); } finally { window.VORadioOffice._sim.setNow(null); }
      return out;
    });
    check(tag + 'before the first beat (beat count below 0): colours and platters still fine', early.every((x) => x === true), JSON.stringify(early));
    i = await insp(page);
    const a0 = i.dancers.find((d) => d.id === 'a0');
    check(tag + 'a working agent only nods', a0 && a0.move === 'worknod' && a0.work, JSON.stringify(a0));
    check(tag + 'hosts on air nod too (working)', i.dancers.filter((d) => d.host).every((d) => d.move === 'worknod'), JSON.stringify(i.dancers.filter((d) => d.host)));
    // a break: the speaking host, its line in a bubble, the ON AIR light
    const line = 'That was Blue Hour by The Test Trio. Coming up: the news and the weather.';
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 3), phase: 'talking', talking: true, speaking: { hostId: 'host-ben', text: line } }));
    await page.waitForTimeout(900);
    const sp = await page.evaluate(() => { const h = _radioHosts.find((x) => x._radioHost.id === 'host-ben'), s = window.VORadioStudio.studioItem(), v = window.VORadioOffice.studioLive(s);
      return { text: h._radioSpeak && h._radioSpeak.text, bubble: h._bubbleRect || null, onAir: v.onAir, seat: v.talkingSeat, hs: h._radioSeat, others: _radioHosts.filter((x) => x._radioSpeak).length }; });
    check(tag + 'the speaking host: its line, a bubble, the ON AIR light, its mic live', sp.text === line && sp.bubble && sp.bubble.w > 50 && sp.onAir && sp.seat === sp.hs && sp.others === 1, JSON.stringify(sp));
    await page.screenshot({ path: (process.env.OUT || '/tmp') + `/radio-${graphics}-break.png` });
    // paused (the station on air, nothing heard): a gap between songs keeps them seated, a pause gets them up
    await f.evaluate(() => window.__hc.grooveOff());
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 3), playing: false, talking: false, onAir: true, phase: 'music', speaking: null }));
    await page.waitForTimeout(1500);
    check(tag + 'a gap of a moment (between songs): still seated', (await insp(page)).hosts.every((h) => h.sitting && h.seat >= 0), JSON.stringify((await insp(page)).hosts));
    check(tag + 'paused: the hosts get up and are idle', await wait(page, () => window.VORadioOffice.inspect().hosts.every((h) => h.state === 'idle' && !h.sitting && h.seat === -1), null, 20000),
      JSON.stringify((await insp(page)).hosts));
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 3) }));
    check(tag + 'playing again: back at the desk', await wait(page, () => window.VORadioOffice.inspect().hosts.every((h) => h.sitting && h.seat >= 0), null, 30000),
      JSON.stringify(await page.evaluate(() => { const i = window.VORadioOffice.inspect(); return { desk: i.desk, plan: [i.plan.onAir, i.plan.stationOnAir], status: [i.status.playing, i.status.phase, i.status.onAir], hosts: i.hosts.map((h) => [h.name, h.state, h.sitting, h.seat, h.idleAction, h.x, h.y]) }; })));
    // off air: hosts idle (up from the desk, their idle life), back when it plays again
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 3), playing: false, onAir: false, phase: 'off' }));
    const idle = await wait(page, () => window.VORadioOffice.inspect().hosts.every((h) => h.state === 'idle' && !h.sitting), null, 20000);
    check(tag + 'off air: hosts idle, up from the desk', idle, JSON.stringify((await insp(page)).hosts));
    check(tag + 'no music: nobody dances, the studio is quiet', await wait(page, () => window.VORadioOffice.inspect().dancers.length === 0 && !window.VORadioOffice.studioLive(window.VORadioStudio.studioItem()).playing, null, 5000));
    // a station change: the line-up changes, leavers walk out, newcomers walk in
    await f.evaluate((s) => window.__hc.set(s), onAir({ station: { id: 'st-2', name: 'Night Shift' }, hosts: [HOSTS[2], HOSTS[3]], playing: false, onAir: false, phase: 'off' }));
    await page.waitForTimeout(400);
    i = await insp(page);
    const leaving = i.hosts.filter((h) => h.leaving).map((h) => h.id).sort().join(','), staying = i.hosts.filter((h) => !h.leaving).map((h) => h.id).sort().join(',');
    check(tag + 'line-up change: Ana and Ben walk out, Cleo stays, Dev walks in', leaving === 'host-ana,host-ben' && staying === 'host-cleo,host-dev', JSON.stringify(i.hosts));
    check(tag + 'the leavers are gone after their walk', await wait(page, () => window.VORadioOffice.inspect().hosts.length === 2, null, graphics === '3d' ? 60000 : 30000));
    // the account goes: everyone leaves
    await f.evaluate((s) => window.__hc.set(s), onAir({ account: 'signed-out' }));
    check(tag + 'signed out: the hosts leave', await wait(page, () => window.VORadioOffice.inspect().hosts.every((h) => h.leaving) || window.VORadioOffice.inspect().hosts.length === 0, null, 3000));
    // clicks: the studio opens Host-Caster at the station
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 1) }));
    await wait(page, () => window.VORadioOffice.inspect().hosts.some((h) => h.sitting), null, graphics === '3d' ? 45000 : 25000);
    const pt = await page.evaluate(() => {
      const s = window.VORadioStudio.studioItem(), wx = s.x + 100, wy = s.y + 60;   // the desk's front
      const p = window.VOStack && window.VOStack.on() && !window.VOStack.isFlat() ? window.VOStack.classicToCanvas(wx, wy) : _worldToCanvas(wx, wy);
      const r = canvas.getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y };
    });
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(700);
    const opened = await page.evaluate(() => window.VOApps.status().open);
    const msgs = await f.evaluate(() => window.__hc.inbox.filter((m) => m.type === 'open'));
    check(tag + 'a click on the studio opens Host-Caster at the station', opened && msgs.some((m) => m.view === 'station'), JSON.stringify({ opened, msgs }));
    await page.evaluate(() => window.VOApps.close());
    // a click on a host opens it at that host
    const hp = await page.evaluate(() => { const h = _radioHosts.find((x) => !x._radioLeaving); const p = _entityCanvasAt(h, 30); const r = canvas.getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; });
    await page.mouse.click(hp.x, hp.y);
    await page.waitForTimeout(700);
    const hmsg = await f.evaluate(() => window.__hc.inbox.filter((m) => m.type === 'open' && m.view === 'host'));
    check(tag + 'a click on a host opens Host-Caster at that host', hmsg.some((m) => m.hostId === 'host-ana'), JSON.stringify(hmsg));
    check(tag + 'no page errors', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
}

async function danceFlow(graphics) {
  const tag = '[' + graphics + '] ';
  // the club (Office life > Dancing to the radio: Party): every free person dances, so the styles, the drop and the
  // frame time can be seen; the default (Now and then) is measured by tests/radio/dance-sim.mjs
  const world = makeWorld({ agents: 25, dancing: 'party' });
  ['a0', 'a1', 'a2'].forEach((k) => { world.status[k] = { state: 'working', task: 'Busy' }; });
  const { page, errors, ctx } = await openOffice(browser, { world, graphics });
  try {
    if (graphics === '3d') await wait(page, () => window.VOStack && window.VOStack.on && window.VOStack.on(), null, 30000);
    const f = await hcFrame(page);
    await page.evaluate(() => { agents[3].joinMeeting('m-test', { x: agents[3].x, y: agents[3].y }, 'Planning'); });
    // the music off: nobody dances
    await page.waitForTimeout(1500);
    check(tag + 'no music, no dancing', (await insp(page)).dancers.length === 0);
    // dance music, loud: most free agents dance, big moves; working agents nod; the one in the meeting keeps still
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: [], account: 'ok', genre: 'house' }));
    await f.evaluate(() => window.__hc.groove({ bpm: 126, style: 'dance', energy: 0.9 }));
    await page.waitForTimeout(2500);
    let i = await insp(page);
    const free = i.dancers.filter((d) => !d.work && !d.host);
    check(tag + 'dance music: the free agents dance', free.length >= 10, i.dancers.length + ' dancers');
    check(tag + 'working agents only nod', ['a0', 'a1', 'a2'].every((k) => { const d = i.dancers.find((x) => x.id === k); return d && d.move === 'worknod'; }), JSON.stringify(i.dancers.filter((d) => /^a[012]$/.test(d.id))));
    check(tag + 'nobody dances in a meeting', !i.dancers.some((d) => d.id === 'a3'));
    const moves = new Set(i.dancers.map((d) => d.move));
    check(tag + 'several moves at once', moves.size >= 4, [...moves].join(','));
    // rock: headbanging and air guitar come up, no salsa
    const seenStyle = async (style, genre, bpm, energy, beats) => {
      await f.evaluate((g) => window.__hc.groove(g), { bpm, style, energy });
      await page.waitForTimeout(700);   // the new song's groove reaches the office (10 a second); then what everyone dances
      const seen = new Set();
      const t0 = Date.now();
      while (Date.now() - t0 < beats * 60000 / bpm) {
        (await insp(page)).dancers.forEach((d) => seen.add(d.move));
        await page.waitForTimeout(400);
      }
      return seen;
    };
    const rock = await seenStyle('rock', 'rock', 140, 0.9, 20);
    check(tag + 'rock: headbanging / air guitar / air drums, no salsa or rave hands', ['headbang', 'airguitar', 'airdrums', 'pogo'].some((m) => rock.has(m)) && !rock.has('salsa') && !rock.has('ravehands'), [...rock].join(','));
    const mellow = await seenStyle('mellow', 'jazz', 76, 0.5, 12);
    const MOVES = await page.evaluate(() => Object.fromEntries(window.VORadioMoves.MOVES.map((m) => [m.id, m.tier])));
    check(tag + 'mellow: only subtle moves', [...mellow].every((m) => MOVES[m] <= 2), [...mellow].join(','));
    // frame time with ~25 dancers: everyone a party animal (Agent Studio's personality), dance music
    await page.evaluate(() => agents.forEach((a) => { a.appearance = Object.assign({}, a.getAppearance(), { dance: { personality: 'party', favorite: 'auto' } }); a._danceKey = null; }));
    await f.evaluate((g) => window.__hc.groove(g), { bpm: 126, style: 'dance', energy: 0.9 });
    await page.waitForTimeout(1500);
    const ft = await page.evaluate(() => new Promise((res) => {
      const ts = []; let last = performance.now();
      const step = (now) => { ts.push(now - last); last = now; if (ts.length < 180) requestAnimationFrame(step); else res(ts.slice(10)); };
      requestAnimationFrame(step);
    }));
    ft.sort((a, b) => a - b);
    const p50 = ft[Math.floor(ft.length * 0.5)], p95 = ft[Math.floor(ft.length * 0.95)];
    const nd = (await insp(page)).dancers.length;
    check(tag + `frame time with ${nd} dancers (p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms)`, nd >= 20 && p95 < (graphics === '3d' ? 60 : 45), JSON.stringify({ p50, p95 }));
    // the drop: the crowd jumps together
    await f.evaluate(() => window.__hc.section('drop'));
    await page.waitForTimeout(500);
    i = await insp(page);
    const jumping = i.dancers.filter((d) => d.move === 'dropjump').length, freeN = i.dancers.filter((d) => !d.work).length;
    check(tag + 'a drop: the free dancers jump together', jumping >= Math.min(8, freeN) && jumping >= freeN * 0.8, jumping + '/' + freeN);
    // the music stops: everyone stops
    await f.evaluate(() => window.__hc.grooveOff());
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: [], playing: false, onAir: false, phase: 'off' }));
    check(tag + 'the music stops: nobody dances', await wait(page, () => window.VORadioOffice.inspect().dancers.length === 0, null, 4000));
    check(tag + 'no page errors (25 dancers)', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
}

async function stillFlow() {
  // reduced motion: subtle moves only, no circle, no trips, no drop jumps
  const world = makeWorld({ agents: 12, dancing: 'party' });
  const { page, errors, ctx } = await openOffice(browser, { world, graphics: '2d', reducedMotion: true });
  try {
    const f = await hcFrame(page);
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: [], genre: 'house' }));
    await f.evaluate(() => window.__hc.groove({ bpm: 128, style: 'dance', energy: 1, section: 'drop' }));
    const seen = new Set();
    for (let k = 0; k < 12; k++) { (await insp(page)).dancers.forEach((d) => seen.add(d.move)); await page.waitForTimeout(400); }
    const still = await page.evaluate(() => Object.fromEntries(window.VORadioMoves.MOVES.map((m) => [m.id, !!m.still])));
    check('[reduced motion] subtle moves only (no jumps, no drop)', seen.size > 0 && [...seen].every((m) => still[m]) && !seen.has('dropjump'), [...seen].join(','));
    const lv = await page.evaluate(() => window.VORadioOffice.inspect().level);
    check('[reduced motion] the level is still', lv.still && lv.tier === 1, JSON.stringify(lv));
    const live = await page.evaluate(() => window.VORadioOffice.studioLive(window.VORadioStudio.studioItem()));
    check('[reduced motion] no light beams, no pumping, no scrolling', !live.beams && live.pump === 0 && live.still, JSON.stringify({ beams: live.beams, pump: live.pump }));
    check('[reduced motion] no page errors', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
}

async function editorFlow() {
  // one studio per office: placed in Edit office > Modules, refused a second time, saved and reloaded
  const world = makeWorld({ agents: 2, studio: false });
  let { page, errors, ctx } = await openOffice(browser, { world, graphics: '2d' });
  try {
    check('[editor] no studio: Host-Caster not loaded in the background', !(await page.evaluate(() => window.VOApps.status().loaded)));
    await page.evaluate(() => toggleEditMode());
    await page.waitForTimeout(800);
    const tile = await page.evaluate(() => {
      const t = document.querySelector('.catalog-item[data-type="radioStudio"]'), sec = t && t.closest('.catalog-section');
      const names = [...document.querySelectorAll('#furniture-catalog .catalog-section .catalog-cat-header')].map((h) => h.childNodes[1] ? h.childNodes[1].textContent.trim() : h.textContent.trim());
      return t ? { label: t.innerText, section: sec && sec.innerText.slice(0, 160), order: names, tiles: sec.querySelectorAll('.catalog-item').length, h: Math.round(sec.getBoundingClientRect().height) } : null;
    });
    check('[editor] Edit office > Modules (after Office, compact: one row) has the Radio Studio, one per office',
      tile && /Modules/.test(tile.section) && /One of each per office/i.test(tile.section) && tile.order[0] === 'Office' && tile.order[1] === 'Modules' && tile.tiles === 1 && tile.h < 170, JSON.stringify(tile));
    const placed = await page.evaluate(() => {
      _selectCatalogItem('radioStudio');
      const cand = _placementCandidate('radioStudio', 1000, 300);
      if (!cand.valid) return { why: cand.reason };
      handleEditClick(cand.x, cand.y, 0, 0, {});
      return { n: officeConfig.furniture.filter((f) => f.type === 'radioStudio').length, placing: placingType, sel: selectedItemId };
    });
    check('[editor] the studio is placed (and selected, placement ends)', placed.n === 1 && !placed.placing, JSON.stringify(placed));
    const second = await page.evaluate(() => {
      const why = _placementProblem('radioStudio', 300, 700, 0, null, 0);
      _selectCatalogItem('radioStudio');
      const placing = placingType;
      const copy = duplicateEditSelection();
      return { why, placing, copy, n: officeConfig.furniture.filter((f) => f.type === 'radioStudio').length, badge: document.querySelector('.catalog-item[data-type="radioStudio"] .catalog-unique').textContent };
    });
    check('[editor] a second studio is refused (place, tile, duplicate)', second.why === 'One Radio Studio per office' && !second.placing && second.copy === null && second.n === 1 && /Placed/.test(second.badge), JSON.stringify(second));
    const turned = await page.evaluate(() => { const s = officeConfig.furniture.find((f) => f.type === 'radioStudio'); selectedItemId = s.id; _rotateFurnitureItem(s); return s.rotation || 0; });
    check('[editor] the studio turns like the other pieces', turned === 90 || turned === 270, String(turned));
    await page.evaluate(() => { saveEdits && saveEdits(); toggleEditMode(); });
    await page.waitForTimeout(2500);
    check('[editor] the layout was saved with the studio', world.saves.length > 0 && world.layout.furniture.some((f) => f.type === 'radioStudio'), world.saves.length + ' saves');
    check('[editor] now Host-Caster loads in the background', await wait(page, () => window.VOApps.status().loaded, null, 8000));
    check('[editor] no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
    // reload: the studio is there, still one per office, a layout with a studio is refused
    ({ page, errors, ctx } = await openOffice(browser, { world, graphics: '2d' }));
    const back = await page.evaluate(() => officeConfig.furniture.filter((f) => f.type === 'radioStudio').map((f) => ({ r: f.rotation || 0 })));
    check('[editor] reloaded: the studio is in the layout (turned)', back.length === 1 && back[0].r === turned, JSON.stringify(back));
    const lay = await page.evaluate(() => {
      const asset = { name: 'Two studios', bounds: { width: 280, height: 240 }, objects: { furniture: [{ type: 'radioStudio', x: 40, y: 72 }], walls: [] } };
      return typeof _uniqueProblem === 'function' ? _uniqueProblem('radioStudio', null, null) : 'missing';
    });
    check('[editor] a layout with a second studio is refused', lay === 'One Radio Studio per office', lay);
    check('[editor] no page errors after reload', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
}

// The studio is an obstacle like any furniture (desk, backdrop, speakers and the hosts' area between them): at every
// turn, planned walks across the office never cross it, no goal (idle, wander, dance, circle, pets, Office life) lands
// in it, the seats are reached only by their approach round a desk end, and live agents walking past go round it
// (every simulation step recorded) while a host walks to its seat.
async function pathFlow(graphics) {
  const tag = '[' + graphics + '] ';
  const PLACES = { 0: [880, 190], 90: [980, 300], 180: [980, 360], 270: [880, 520] };
  for (const rot of [0, 90, 180, 270]) {
    const world = makeWorld({ agents: 6, studioAt: PLACES[rot], studioRot: rot });
    const { page, errors, ctx } = await openOffice(browser, { world, graphics });
    try {
      if (graphics === '3d') await wait(page, () => window.VOStack && window.VOStack.on && window.VOStack.on(), null, 30000);
      const r = await page.evaluate(() => {
        const it = window.VORadioStudio.studioItem(), fps = _itemFootprints(it), out = { fps: fps.length };
        const plan = fps.reduce((u, f) => ({ x0: Math.min(u.x0, f.x), y0: Math.min(u.y0, f.y), x1: Math.max(u.x1, f.x + f.w), y1: Math.max(u.y1, f.y + f.h) }), { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 });
        const cross = (ax, ay, bx, by, list) => list.some((f) => _segHitsRect(ax, ay, bx, by, f.x + 1, f.y + 1, f.w - 2, f.h - 2));
        const inside = (x, y) => fps.some((f) => x > f.x + 1 && x < f.x + f.w - 1 && y > f.y + 1 && y < f.y + f.h - 1);
        let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
        const near = () => { for (let t = 0; t < 60; t++) { const x = plan.x0 - 160 + rnd() * (plan.x1 - plan.x0 + 320), y = plan.y0 - 120 + rnd() * (plan.y1 - plan.y0 + 240); if (_worldFloorOk(x, y)) return { x: Math.round(x), y: Math.round(y) }; } return null; };
        out.walks = 0; out.crossing = 0;
        for (let i = 0; i < 300; i++) {
          const a = near(), b = near(); if (!a || !b) continue;
          for (const p of [planWalk(a.x, a.y, b.x, b.y), _fineWalk(a.x, a.y, b.x, b.y)]) {
            if (!p || !p.length || p.partial) continue;
            out.walks++;
            let x = a.x, y = a.y; for (const q of p) { if (cross(x, y, q.x, q.y, fps)) { out.crossing++; break; } x = q.x; y = q.y; }
          }
        }
        // goals of every kind near it: never inside
        out.goals = 0; out.goalsInside = 0;
        for (let i = 0; i < 300; i++) {
          const gx = plan.x0 + rnd() * (plan.x1 - plan.x0), gy = plan.y0 + rnd() * (plan.y1 - plan.y0);
          const gs = [_worldNear(gx, gy, 40, 30), _worldGoal(gx, gy) || { x: gx, y: gy, keep: true }, _petFreeSpot(gx, gy), typeof _lifeWalkable === 'function' && _lifeWalkable(gx, gy) ? { x: gx, y: gy } : null];
          gs.forEach((g) => { if (!g || g.keep) return; out.goals++; if (inside(g.x, g.y)) out.goalsInside++; });
        }
        let freeIn = 0; for (let y = plan.y0; y < plan.y1; y += 4) for (let x = plan.x0; x < plan.x1; x += 4) if (inside(x, y) && _worldFloorOk(x, y, 0)) freeIn++;
        out.freeInside = freeIn;
        // the seats: reached (strict) from far away and left again, never across the solid parts, into the hosts' area
        // only by the approach (door, lane, seat)
        const solid = fps.slice(0, 4), seats = _itemSeatsWorld(it);
        out.seats = seats.map((s) => {
          const res = [];
          for (const f of [{ x: 80, y: H - 60 }, { x: W - 80, y: 160 }]) {
            const pin = planWalk(f.x, f.y, s.x, s.y, { strict: true }), pout = planWalk(s.x, s.y, f.x, f.y);
            const okIn = pin && pin.length && !pin.partial && (() => { let x = f.x, y = f.y; for (const q of pin) { if (cross(x, y, q.x, q.y, solid)) return false; x = q.x; y = q.y; } const n = pin.length;
              const last3 = pin.slice(-3); return n >= 3 && last3[0].x === s.approach.door.x && last3[0].y === s.approach.door.y && last3[1].x === s.approach.lane.x && last3[1].y === s.approach.lane.y; })();
            const okOut = pout && pout.length && !pout.partial && (() => { let x = s.x, y = s.y; for (const q of pout) { if (cross(x, y, q.x, q.y, solid)) return false; x = q.x; y = q.y; } return true; })();
            res.push((okIn ? 'in' : 'IN?') + '/' + (okOut ? 'out' : 'OUT?'));
          }
          return res.join(',');
        });
        return out;
      });
      check(tag + `studio at ${rot}°: ${r.walks} planned walks around it, none through it (desk, backdrop, speakers, hosts' area)`, r.walks >= 300 && r.crossing === 0, JSON.stringify(r));
      check(tag + `studio at ${rot}°: no goal inside it (${r.goals} idle / wander / pet / Office life goals), no free floor in it`, r.goals >= 300 && r.goalsInside === 0 && r.freeInside === 0, JSON.stringify(r));
      check(tag + `studio at ${rot}°: every seat reached by its approach round a desk end, and left again, never across the desk`, r.seats.length === 4 && r.seats.every((x) => x === 'in/out,in/out'), JSON.stringify(r.seats));
      // live: four agents walking back and forth across where the studio is, a host walking to its seat; every
      // simulation step recorded
      const f = await hcFrame(page);
      await page.evaluate(() => {
        const it = window.VORadioStudio.studioItem(), fps = _itemFootprints(it), solid = fps.slice(0, 4);
        const plan = fps.reduce((u, f) => ({ x0: Math.min(u.x0, f.x), y0: Math.min(u.y0, f.y), x1: Math.max(u.x1, f.x + f.w), y1: Math.max(u.y1, f.y + f.h) }), { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 });
        const cx = (plan.x0 + plan.x1) / 2, cy = (plan.y0 + plan.y1) / 2;
        const ends = [[plan.x0 - 70, cy, plan.x1 + 70, cy], [cx, plan.y0 - 60, cx, plan.y1 + 60], [plan.x0 - 70, plan.y0 + 10, plan.x1 + 70, plan.y1 - 10], [plan.x1 + 70, plan.y0 + 10, plan.x0 - 70, plan.y1 - 10]]
          .map((e) => { const a = _worldNearestFree(e[0], e[1], 200), b = _worldNearestFree(e[2], e[3], 200); return [a, b]; });
        window.__walk = { bad: [], hostBad: [], steps: 0, legs: 0 };
        agents.slice(1, 5).forEach((a, k) => {
          const [A, B] = ends[k]; a.state = 'idle'; a.task = ''; a.idleTimer = 1e9; a.idleAction = 'wander'; a.idleReturnTimer = 1e9;
          a.x = a.targetX = a._prevTargetX = A.x; a.y = a.targetY = a._prevTargetY = A.y; a._path = null; a.__legs = [A, B]; a.__leg = 1;
          a.targetX = B.x; a.targetY = B.y;
        });
        const inside = (p, list) => list.find((f) => p.x > f.x + 1 && p.x < f.x + f.w - 1 && p.y > f.y + 1 && p.y < f.y + f.h - 1);
        const orig = window._simulationStep;
        window._simulationStep = function () {
          orig();
          const W8 = window.__walk; W8.steps++;
          agents.slice(1, 5).forEach((a) => {
            const hit = inside(a, fps); if (hit && W8.bad.length < 5) W8.bad.push([a.id, Math.round(a.x), Math.round(a.y)]);
            if (Math.abs(a.x - a.targetX) < 3 && Math.abs(a.y - a.targetY) < 3) { W8.legs++; a.__leg = 1 - a.__leg; const T = a.__legs[a.__leg]; a.targetX = T.x; a.targetY = T.y; }
          });
          _radioHosts.forEach((h) => { const hit = inside(h, solid); if (hit && W8.hostBad.length < 5) W8.hostBad.push([h.id, Math.round(h.x), Math.round(h.y)]); });
        };
      });
      await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 2) }));
      await page.waitForTimeout(graphics === '3d' ? 14000 : 11000);
      const w = await page.evaluate(() => Object.assign({}, window.__walk, { seated: _radioHosts.filter((h) => h.isSitting).length }));
      check(tag + `studio at ${rot}°: agents walking past go round it (${w.legs} walks, ${w.steps} steps, never inside)`, w.legs >= 6 && w.bad.length === 0, JSON.stringify(w));
      check(tag + `studio at ${rot}°: the hosts reach their seats round a desk end, never through the desk, backdrop or speakers`, w.seated === 2 && w.hostBad.length === 0, JSON.stringify(w));
      check(tag + `studio at ${rot}°: no page errors`, errors.length === 0, errors.join(' | '));
    } finally { await ctx.close(); }
  }
}

async function studioLooksFlow() {
  // the same gate as an agent's look: Agent Studio is a licensed feature (the demo shows the licence notice instead)
  {
    const { page, ctx } = await openOffice(browser, { world: makeWorld({ agents: 2, demo: true }), graphics: '2d' });
    try {
      const f = await hcFrame(page);
      await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 2), playing: false, onAir: false, phase: 'off' }));
      await wait(page, () => window._radioHosts.length === 2 && window._voLicense && window._voLicense.demo, null, 8000);
      await page.evaluate(() => { window.__ups = []; const o = window._voShowUpsell; window._voShowUpsell = function (f, t) { window.__ups.push(t); return o.apply(this, arguments); }; toggleAgentPanel(); });
      await page.waitForTimeout(1200);
      const g = await page.evaluate(() => ({ studio: !!document.querySelector('#agent-creator-panel.visible'), hostCards: document.querySelectorAll('.agent-card--host').length,
        upsell: window.__ups.some((t) => /Agent Studio is a licensed feature/.test(t)) }));
      check('[studio] demo office: no Agent Studio for hosts either (the licence notice, as for an agent)', !g.studio && !g.hostCards && g.upsell, JSON.stringify(g));
    } finally { await ctx.close(); }
  }
  // Agent Studio: a host is listed apart, its look saved in the office (the rule of an agent's look), its dance too
  const world = makeWorld({ agents: 2 });
  const { page, errors, ctx } = await openOffice(browser, { world, graphics: '2d' });
  try {
    const f = await hcFrame(page);
    await f.evaluate((s) => window.__hc.set(s), onAir({ hosts: HOSTS.slice(0, 2), playing: false, onAir: false, phase: 'off' }));
    await wait(page, () => window._radioHosts.length === 2, null, 5000);
    await page.evaluate(() => toggleAgentPanel());
    await wait(page, () => !!document.querySelector('.agent-card--host'), null, 15000);
    const list = await page.evaluate(() => ({ hosts: [...document.querySelectorAll('.agent-card--host .agent-card-name')].map((e) => e.textContent), group: (document.querySelector('.agent-card-group') || {}).textContent }));
    check('[studio] hosts listed apart in Agent Studio', list.hosts.join(',') === 'Ana,Ben' && /Radio hosts/.test(list.group), JSON.stringify(list));
    await page.click('.agent-card--host[data-host-id="host-ana"]');
    await page.waitForTimeout(900);
    const ui = await page.evaluate(() => ({ cats: [...document.querySelectorAll('.st-cat')].map((t) => t.dataset.cat), id: (document.querySelector('.st-identity--host') || {}).innerText || '' }));
    check('[studio] a host: no voice / details / advanced; its identity is Host-Caster\'s', !ui.cats.includes('voice') && !ui.cats.includes('advanced') && /Host-Caster host/.test(ui.id), JSON.stringify(ui));
    await page.evaluate(() => { const es = _agentPanelEditState; es.appearance.hairStyle = 'bob'; _acpAutoSave('test'); es.appearance.dance = { personality: 'showoff', favorite: 'moonwalk' }; _acpAutoSave('test2'); });
    const preview = await page.evaluate(() => _radioHosts.find((h) => h._radioHost.id === 'host-ana').appearance.hairStyle);
    check('[studio] an edit shows on the host at once', preview === 'bob');
    check('[studio] not written to the layout\'s agents', await page.evaluate(() => !(officeConfig.agents || []).some((a) => /radio/.test(a.id))));
    await page.evaluate(() => _acpSave());
    await page.waitForTimeout(1200);
    const rec = world.looks['host-ana'];
    check('[studio] Save: the look and the dancing kept in the office by host id', rec && rec.appearance.hairStyle === 'bob' && rec.appearance.dance && rec.appearance.dance.favorite === 'moonwalk', JSON.stringify(rec));
    const pers = await page.evaluate(() => window.VORadioOffice.personality(_radioHosts.find((h) => h._radioHost.id === 'host-ana')));
    check('[studio] the host dances its new way', pers.preset === 'showoff' && pers.fav === 'moonwalk', JSON.stringify(pers));
    check('[studio] no page errors', errors.length === 0, errors.join(' | '));
  } finally { await ctx.close(); }
}

try {
  if (MODE === 'all' || MODE === '2d') {
    await hostsFlow('2d');
    await pathFlow('2d');
    await danceFlow('2d');
    await stillFlow();
    await editorFlow();
    await studioLooksFlow();
  }
  if (MODE === 'path') { await pathFlow('2d'); await pathFlow('3d'); }
  if (MODE === 'all' || MODE === '3d') {
    await hostsFlow('3d');
    await pathFlow('3d');
    await danceFlow('3d');
  }
} finally { await browser.close(); }
process.exit(done() ? 0 : 1);
