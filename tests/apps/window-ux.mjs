// The office's floating windows, moved and sized (vo-window-frame.js), and the Host-Caster window's volume pill
// (vo-apps.js), in real Chrome on the fixture office (tests/radio/lib.mjs: this tree's app/, every API answered by
// the test; nothing touches a running office):
//   PLAYWRIGHT_CORE_PATH=... node tests/apps/window-ux.mjs        (OUT=<folder> for the screenshots; default /tmp/vo-window-ux)
// Every movable window: Host-Caster, the copied chat window (provider layer, chat-window.js), the office chat window,
// SMS, the Agent Browser, the Agent PC and the agent workspace; with a mouse (1600x1000) and a finger (a 1366x1024
// touchscreen, CDP touch events):
//   - each edge and corner grabbed a few px OUTSIDE the border sizes it (that edge follows, the others stay), out and
//     back in, kept after the release; a side against the screen's edge is grabbed inside it instead;
//   - the title bar moves it; a press on the title bar's buttons doesn't;
//   - a press a few px INSIDE the border reaches the window's content, never a grab zone;
//   - the zone sizes (edges >= 10 px / 24 px with a finger, corners >= 20 px / 42 px), the resize cursors,
//     touch-action none, the least size kept.
// The volume pill: shows on hover, a touch, focus and as the window opens, hides 3 s after the pointer left, stays while
// hovered, held or the window is sized; outside the window (below it; beside or above it near the screen's edges; in
// the title bar when maximized), never over Host-Caster's page, always on screen; the SAME setting as Settings > Sound >
// Host-Caster both ways, saved, heard by Host-Caster (its outside level); the speaker mutes and brings back the last
// level; arrow keys; no fade with reduced motion; on a phone, the title bar's speaker button and the slider there.
import fs from 'node:fs';
import path from 'node:path';
import { loadPlaywright, findChrome, openOffice, makeWorld, hcFrame, checker } from '../radio/lib.mjs';

const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) { console.log('SKIP window-ux: playwright-core (PLAYWRIGHT_CORE_PATH) or Chrome is missing'); process.exit(0); }
const OUT = process.env.OUT || '/tmp/vo-window-ux';
fs.mkdirSync(OUT, { recursive: true });
const { check, done } = checker('window-ux');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;
const R = (r) => r && [r.left, r.top, r.width, r.height].map(Math.round).join(',');

// ---------------------------------------------------------------- the windows
// (in the page: open / close; sel: the window element the frame is attached to)
const WINDOWS = [
  { key: 'hostcaster', name: 'Host-Caster', sel: '.vo-app-window', open: () => window.VOApps.open(), close: () => window.VOApps.close() },
  { key: 'chatwin', name: 'chat window (provider layer)', sel: '.chat-back .chatwin', open: async () => {
    // the copied chat window as the provider layer opens it (vo-mount.mjs), its window manager a stand-in
    if (!document.querySelector('link[data-wux-chat]')) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/provider-layer/client/css/chat.css'; l.dataset.wuxChat = '1';
      document.head.appendChild(l); await new Promise((r) => { l.onload = r; l.onerror = r; });
    }
    const m = await import('/provider-layer/client/js/ui/chat-window.js');
    let layer = document.querySelector('.chat-layer');
    if (!layer) { layer = document.createElement('div'); layer.className = 'chat-layer'; document.body.appendChild(layer); }
    const mgr = { layer: () => layer, front() {}, changed() {}, closed() {}, count: () => 1, rects: () => [], holder: () => null, isFront: () => true, put() {}, claimVoice() {}, open() {} };
    window.__cw = m.create({ toast() {}, hooks: { key: [] } }, mgr, { id: 'wux', mode: 'float', geo: { w: 560, h: 600, r: 380, b: 140 } });
    await window.__cw.show(null);
  }, close: () => window.__cw && window.__cw.close() },
  { key: 'chat', name: 'office chat window', sel: '#chat-panel', open: () => window.VirtualOfficeChat.open(), close: () => window.VirtualOfficeChat.close() },
  { key: 'sms', name: 'SMS', sel: '#sms-panel', open: () => document.getElementById('sms-toggle').click(), close: () => document.getElementById('sms-close').click() },
  { key: 'browser', name: 'Agent Browser', sel: '#browser-panel', open: () => window.openBrowserPanel(), close: () => window.closeBrowserPanel() },
  { key: 'pc', name: 'Agent PC', sel: '#agentPreviewPanel', open: () => window.VirtualOfficePreviews.openPC('a0'), close: () => document.querySelector('#agentPreviewPanel [data-preview-action="close"]').click() },
  { key: 'workspace', name: 'agent workspace', sel: '#agent-workspace-panel', open: () => _openAgentWorkspace(window.agents[0], null), close: () => document.getElementById('agent-workspace-close').click() }
];
const DIRS = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'];

/** A pointer for the page: the mouse, or one finger (CDP touch events: pointerType touch, as a touchscreen sends). */
async function pointer(page, ctx, kind) {
  if (kind === 'mouse') {
    return {
      kind,
      async drag(x0, y0, x1, y1, mid) {
        await page.mouse.move(x0, y0); await page.mouse.down();
        await page.mouse.move(x1, y1, { steps: 8 });
        await sleep(60);
        const m = mid ? await mid() : null;
        await page.mouse.up(); await sleep(80);
        return m;
      },
      async tap(x, y) { await page.mouse.click(x, y); await sleep(60); },
      async hold(x0, y0, x1, y1, ms) { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 6 }); return async () => { await page.mouse.up(); }; }
    };
  }
  const cdp = await ctx.newCDPSession(page);
  const t = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  return {
    kind,
    async drag(x0, y0, x1, y1, mid) {
      await t('touchStart', [{ x: x0, y: y0, id: 1, radiusX: 4, radiusY: 4 }]);
      for (let i = 1; i <= 8; i++) await t('touchMove', [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8, id: 1, radiusX: 4, radiusY: 4 }]);
      await sleep(60);
      const m = mid ? await mid() : null;
      await t('touchEnd', []); await sleep(80);
      return m;
    },
    async tap(x, y) { await t('touchStart', [{ x, y, id: 1 }]); await sleep(40); await t('touchEnd', []); await sleep(80); },
    async hold(x0, y0, x1, y1) {
      await t('touchStart', [{ x: x0, y: y0, id: 1 }]);
      for (let i = 1; i <= 6; i++) await t('touchMove', [{ x: x0 + (x1 - x0) * i / 6, y: y0 + (y1 - y0) * i / 6, id: 1 }]);
      return async () => { await t('touchEnd', []); };
    }
  };
}

const rectOf = (page, sel) => page.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; }, sel);

/** What is under (x, y): a grab zone of this window (its direction), inside the window (content), or else. */
const hitAt = (page, sel, x, y) => page.evaluate(([sel, x, y]) => {
  const win = document.querySelector(sel), e = document.elementFromPoint(x, y), fr = window.VOWindowFrame.of(win);
  if (!e) return { what: 'nothing' };
  const g = e.closest('.vo-wf-g');
  if (g) {
    const own = fr && fr.host.contains(g);
    const of = own ? null : [...document.querySelectorAll('.vo-wf-win')].find((w) => { const f = window.VOWindowFrame.of(w); return f && f.host.contains(g); });
    return { what: own ? 'grip' : 'other-grip', dir: g.dataset.wf, cursor: getComputedStyle(g).cursor, touch: getComputedStyle(g).touchAction, of: of ? (of.id || of.className.split(' ')[0]) : undefined };
  }
  return { what: win.contains(e) ? 'content' : 'outside', tag: e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '') };
}, [sel, x, y]);

/** A point on the window's title bar that moves it: the free spot farthest from its buttons (a finger near a button
 *  is the button's: the browser's touch adjustment), then nearest its middle. */
const headPoint = (page, sel) => page.evaluate((sel) => {
  const win = document.querySelector(sel), heads = [...win.querySelectorAll('.vo-wf-head')];
  const cands = [];
  for (const h of heads) {
    const r = h.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const y = r.top + r.height / 2;
    const ctl = [...h.querySelectorAll(window.VOWindowFrame.NO_DRAG + ', [onclick], .vo-app-vol')].map((c) => c.getBoundingClientRect()).filter((c) => c.width && c.height);
    for (let x = r.left + 12; x < r.right - 12; x += 4) {
      const e = document.elementFromPoint(x, y);
      if (!e || !h.contains(e) || e.closest(window.VOWindowFrame.NO_DRAG)) continue;
      const room = Math.min(40, ...ctl.map((c) => Math.max(c.left - x, x - c.right, c.top - y, y - c.bottom, 0)));
      cands.push({ x, y, room, d: Math.abs(x - (r.left + r.width / 2)) });
    }
  }
  cands.sort((a, b) => b.room - a.room || a.d - b.d);
  return cands[0] || null;
}, sel);

/** Each window, with this pointer: open it, move it, size it from every edge and corner, check its content's border. */
async function windowChecks(page, ctx, kind) {
  const P = await pointer(page, ctx, kind);
  const m = await page.evaluate(() => window.VOWindowFrame.metrics());
  const OUTE = kind === 'mouse' ? 5 : 12;          // grabbed this far outside an edge...
  const OUTC = kind === 'mouse' ? 8 : 20;          // ...and diagonally outside a corner
  const IN = kind === 'mouse' ? 6 : 9;             // content pressed this far inside the border
  const vw = await page.evaluate(() => innerWidth), vh = await page.evaluate(() => innerHeight);
  check(`${kind}: zone sizes (edges ${m.out + m.in} px, corners ${m.cornerOut + m.cornerIn} px)`,
    kind === 'mouse' ? m.out + m.in >= 10 && m.cornerOut + m.cornerIn >= 18 : m.out + m.in >= 24 && m.cornerOut + m.cornerIn >= 36, JSON.stringify(m));
  const liveZones = () => page.evaluate(() => [...document.querySelectorAll('.vo-wf:not([hidden])')].map((h) => {
    const w = [...document.querySelectorAll('.vo-wf-win')].find((x) => window.VOWindowFrame.of(x)?.host === h);
    return w ? w.id || w.className.split(' ')[0] : '?';
  }));
  const closedLive = await liveZones();
  check(`${kind}: no grab zones while every window is closed`, !closedLive.length, closedLive.join(','));
  for (const W of WINDOWS) {
    const tag = `${kind} ${W.name}`;
    let opened = true;
    try { await page.evaluate(W.open); } catch (e) { opened = false; check(`${tag}: opens`, false, e.message); }
    if (!opened) continue;
    await sleep(900);
    const ok = await page.evaluate((sel) => { const w = document.querySelector(sel), fr = w && window.VOWindowFrame.of(w); return !!(w && fr && !fr.host.hidden && w.getBoundingClientRect().width > 0); }, W.sel);
    check(`${tag}: open, its grab zones on`, ok);
    if (!ok) { await page.evaluate(W.close).catch(() => {}); continue; }
    await page.evaluate((sel) => window.VOWindowFrame.of(document.querySelector(sel)).update(), W.sel);

    // ---- the title bar moves it (measured while held: the Agent Browser snaps to a quadrant when let go)
    let r0 = await rectOf(page, W.sel);
    const hp = await headPoint(page, W.sel);
    check(`${tag}: a free spot on the title bar`, !!hp);
    if (hp) {
      const tx = Math.round(vw * 0.4 - (r0.left + r0.width / 2)), ty = Math.round(vh * 0.48 - (r0.top + r0.height / 2));
      const dx = Math.abs(tx) < 30 ? -40 : tx, dy = Math.abs(ty) < 30 ? 30 : ty;
      const mid = await P.drag(hp.x, hp.y, hp.x + dx, hp.y + dy, () => rectOf(page, W.sel));
      check(`${tag}: the title bar moves it`, near(mid.left - r0.left, dx, 4) && near(mid.top - r0.top, dy, 4) && near(mid.width, r0.width, 2) && near(mid.height, r0.height, 2),
        `want ${dx},${dy}: ${R(r0)} -> ${R(mid)}`);
      await sleep(500);   // (a window that glides into a snapped place)
      // a button on the title bar is not a handle
      const btn = await page.evaluate((sel) => { const b = document.querySelector(sel).querySelector('.vo-wf-head button:not([hidden])'); if (!b) return null; const r = b.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; }, W.sel);
      if (btn) {
        const before = await rectOf(page, W.sel);
        const busy = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); const ev = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 77, isPrimary: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' }); e.dispatchEvent(ev); const b = window.VOWindowFrame.busy(); return b; }, [btn.x, btn.y]);
        check(`${tag}: a title-bar button doesn't start a move`, !busy && R(before) === R(await rectOf(page, W.sel)));
      }
    }
    await sleep(500);   // (a window that glides into a snapped place)

    // ---- room around it: a side closer than 70 px to the screen's edge is pulled in (grabbed inside: no room outside)
    r0 = await rectOf(page, W.sel);
    for (const s of ['n', 'w', 'e', 's']) {
      r0 = await rectOf(page, W.sel);
      const room = { n: r0.top, w: r0.left, e: vw - r0.right, s: vh - r0.bottom }[s];
      if (room >= 70) continue;
      const pull = 90 - Math.max(0, room);
      const o = room > 2 ? Math.min(OUTE, Math.floor(room) - 1) : -2;   // how far outside (negative: inside)
      const x = s === 'w' ? r0.left - o : s === 'e' ? r0.right + o : r0.left + r0.width / 2;
      const y = s === 'n' ? r0.top - o : s === 's' ? r0.bottom + o : r0.top + r0.height / 2;
      const hit = await hitAt(page, W.sel, x, y);
      const sx = s === 'w' ? pull : s === 'e' ? -pull : 0, sy = s === 'n' ? pull : s === 's' ? -pull : 0;
      await P.drag(x, y, x + sx, y + sy);
      const r1 = await rectOf(page, W.sel);
      const moved = { n: r1.top - r0.top, w: r1.left - r0.left, e: r0.right - r1.right, s: r0.bottom - r1.bottom }[s];
      check(`${tag}: its ${s} side against the screen's edge is grabbed inside it (${Math.round(room)} px of room)`, hit.what === 'grip' && hit.dir === s && moved > pull - 6, `${JSON.stringify(hit)} moved ${moved}`);
    }

    // ---- every edge and corner, grabbed outside the border: out 30 px, let go, then back in 30 px
    const bad = [];
    for (const d of DIRS) {
      r0 = await rectOf(page, W.sel);
      const ex = d.includes('e') ? 1 : d.includes('w') ? -1 : 0, ey = d.includes('s') ? 1 : d.includes('n') ? -1 : 0;
      const off = d.length === 2 ? OUTC : OUTE;
      const px = ex > 0 ? r0.right + off : ex < 0 ? r0.left - off : r0.left + r0.width / 2;
      const py = ey > 0 ? r0.bottom + off : ey < 0 ? r0.top - off : r0.top + r0.height / 2;
      const hit = await hitAt(page, W.sel, px, py);
      if (hit.what !== 'grip' || hit.dir !== d) { bad.push(`${d}: ${off}px out is ${JSON.stringify(hit)}`); continue; }
      const want = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' }[d];
      if (hit.cursor !== want) bad.push(`${d}: cursor ${hit.cursor}`);
      if (hit.touch !== 'none') bad.push(`${d}: touch-action ${hit.touch}`);
      const D = 30;
      let busyMid = null;
      const mid = await P.drag(px, py, px + ex * D, py + ey * D, async () => { busyMid = await page.evaluate(() => document.documentElement.classList.contains('vo-wf-busy')); return rectOf(page, W.sel); });
      const r1 = await rectOf(page, W.sel);
      const exp = { left: r0.left + (ex < 0 ? -D : 0), right: r0.right + (ex > 0 ? D : 0), top: r0.top + (ey < 0 ? -D : 0), bottom: r0.bottom + (ey > 0 ? D : 0) };
      const okMid = ['left', 'right', 'top', 'bottom'].every((k) => near(mid[k], exp[k], 3));
      const okEnd = ['left', 'right', 'top', 'bottom'].every((k) => near(r1[k], exp[k], 3));
      if (!busyMid) bad.push(`${d}: no gesture while held`);
      if (!okMid || !okEnd) { bad.push(`${d}: out ${R(r0)} -> held ${R(mid)} -> let go ${R(r1)}`); continue; }
      // back in, grabbed outside its new border
      const qx = ex > 0 ? r1.right + off : ex < 0 ? r1.left - off : r1.left + r1.width / 2;
      const qy = ey > 0 ? r1.bottom + off : ey < 0 ? r1.top - off : r1.top + r1.height / 2;
      await P.drag(qx, qy, qx - ex * D, qy - ey * D);
      const r2 = await rectOf(page, W.sel);
      if (!['left', 'right', 'top', 'bottom'].every((k) => near(r2[k], r0[k], 3))) bad.push(`${d}: back ${R(r1)} -> ${R(r2)} (was ${R(r0)})`);
    }
    check(`${tag}: every edge and corner sizes it, grabbed ${OUTE}/${OUTC} px outside (out and back)`, !bad.length, bad.join(' | '));

    // ---- a press just inside the border reaches the content (each side's middle, and inside the bottom corners), on
    // the sides with room outside them (against the screen's edge a side's zone is inside it, on purpose)
    r0 = await rectOf(page, W.sel);
    const roomOf = { n: r0.top, w: r0.left, e: vw - r0.right, s: vh - r0.bottom };
    const pts = [['w', r0.left + IN, r0.top + r0.height / 2], ['e', r0.right - IN, r0.top + r0.height / 2], ['s', r0.left + r0.width / 2, r0.bottom - IN],
      ['n', r0.left + r0.width / 2, r0.top + IN], ['se', r0.right - IN - 6, r0.bottom - IN - 6], ['sw', r0.left + IN + 6, r0.bottom - IN - 6]]
      .filter(([s]) => s.split('').every((c) => roomOf[c] >= m.cornerOut));
    const notContent = [];
    for (const [s, x, y] of pts) { const h = await hitAt(page, W.sel, x, y); if (h.what !== 'content') notContent.push(`${s}: ${JSON.stringify(h)}`); }
    check(`${tag}: ${IN} px inside the border is its content, not a grab zone (${pts.map((p) => p[0]).join(' ')})`, pts.length >= 4 && !notContent.length, notContent.join(' | ') || pts.length);
    // and a real press reaches it: with a mouse just inside the left border; with a finger the control nearest the
    // border (a finger is the nearest tap target's: the browser's touch adjustment)
    let target = null;
    if (kind === 'mouse') {
      const under = await hitAt(page, W.sel, r0.left + IN, r0.top + r0.height / 2);
      if (under.what === 'content' && !/^iframe/.test(under.tag)) target = { x: r0.left + IN, y: r0.top + r0.height / 2, label: `${IN} px inside the left border` };
    } else {
      target = await page.evaluate((sel) => {
        const win = document.querySelector(sel), wr = win.getBoundingClientRect();
        // (an enabled control: a disabled one is no tap target, and a finger near a grab zone is the zone's)
        const ctl = [...win.querySelectorAll('button, input, textarea, select, a[href], [role="button"]')].filter((e) => !e.closest('.vo-wf-head') && !e.closest('.vo-app-vol') && !e.disabled && e.getAttribute('aria-disabled') !== 'true')
          .map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width >= 16 && r.height >= 16 && r.left >= wr.left && r.right <= wr.right && r.bottom <= wr.bottom)
          .map(({ e, r }) => ({ e, r, d: Math.min(r.left - wr.left, wr.right - r.right, wr.bottom - r.bottom) })).sort((a, b) => a.d - b.d)[0];
        if (!ctl) return null;
        const x = ctl.d === ctl.r.left - wr.left ? ctl.r.left + 4 : ctl.d === wr.right - ctl.r.right ? ctl.r.right - 4 : ctl.r.left + ctl.r.width / 2;
        const y = ctl.d === wr.bottom - ctl.r.bottom ? ctl.r.bottom - 4 : ctl.r.top + ctl.r.height / 2;
        const top = document.elementFromPoint(x, y);
        if (!top || !(ctl.e === top || ctl.e.contains(top))) return null;
        window.__wuxWant = ctl.e;
        return { x, y, label: `${Math.round(ctl.d + 4)} px from the border (${ctl.e.tagName.toLowerCase()})` };
      }, W.sel);
    }
    if (target) {
      await page.evaluate(() => {
        window.__wuxHit = null;
        window.__wuxStop = (e) => { if (!window.__wuxHit) window.__wuxHit = e.target; e.stopPropagation(); e.preventDefault(); };
        window.addEventListener('pointerdown', window.__wuxStop, true); window.addEventListener('click', window.__wuxStop, true); window.addEventListener('mousedown', window.__wuxStop, true);
      });
      await P.tap(target.x, target.y);
      const got = await page.evaluate((sel) => {
        ['pointerdown', 'click', 'mousedown'].forEach((t) => window.removeEventListener(t, window.__wuxStop, true));
        const t = window.__wuxHit, win = document.querySelector(sel), want = window.__wuxWant;
        window.__wuxWant = null;
        return t ? { inWin: win.contains(t), grip: !!t.closest('.vo-wf-g'), tag: t.tagName, isWant: want ? want === t || want.contains(t) : null } : null;
      }, W.sel);
      check(`${tag}: a ${kind === 'mouse' ? 'click' : 'tap'} ${target.label} reaches the content`, got && got.inWin && !got.grip && got.isWant !== false, JSON.stringify(got));
    }

    // ---- with a mouse: Escape while sizing puts it back; a release right after a jump lands where the pointer was
    if (kind === 'mouse') {
      r0 = await rectOf(page, W.sel);
      const ex = r0.right + OUTE, ey = r0.top + r0.height / 2;
      await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex + 40, ey, { steps: 4 }); await sleep(60);
      const held = await rectOf(page, W.sel);
      await page.keyboard.press('Escape'); await page.mouse.up(); await sleep(400);   // (some glide back: a transition)
      const back = await rectOf(page, W.sel);
      check(`${tag}: Escape while sizing puts it back`, near(held.width, r0.width + 40, 3) && near(back.width, r0.width, 2) && near(back.left, r0.left, 2), `${R(r0)} held ${R(held)} -> ${R(back)}`);
      await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex + 9, ey); await page.mouse.move(ex + 50, ey); await page.mouse.up(); await sleep(400);
      const quick = await rectOf(page, W.sel);
      check(`${tag}: a release right after a jump lands where the pointer was`, near(quick.right, r0.right + 50, 3), `${R(r0)} -> ${R(quick)}`);
      // (and back)
      await P.drag(quick.right + OUTE, ey, quick.right + OUTE - 50, ey);
    }

    // ---- the least size: a corner dragged far in stops there
    if (W.key === 'hostcaster' || W.key === 'chatwin') {
      r0 = await rectOf(page, W.sel);
      const min = W.key === 'hostcaster' ? { w: 360, h: 320 } : { w: 340, h: 380 };
      const mid = await P.drag(r0.right + OUTC, r0.bottom + OUTC, r0.left - 200, r0.top - 200, () => rectOf(page, W.sel));
      check(`${tag}: never smaller than ${min.w}x${min.h}`, mid.width >= min.w - 1 && mid.height >= min.h - 1 && near(mid.left, r0.left, 2) && near(mid.top, r0.top, 2), R(mid));
    }
    await page.evaluate(W.close).catch(() => {});
    await sleep(600);
    const left = await page.evaluate((sel) => { const w = document.querySelector(sel), f = w && window.VOWindowFrame.of(w); return !f || f.host.hidden || !f.host.isConnected; }, W.sel);
    check(`${tag}: closed, its grab zones are gone`, left);
  }
}

// ---------------------------------------------------------------- the volume pill
const pillState = (page) => page.evaluate(() => {
  const b = document.querySelector('.vo-app-vol'), w = document.querySelector('.vo-app-window'), f = w && w.querySelector('.vo-app-frame');
  if (!b) return null;
  const r = b.getBoundingClientRect(), wr = w.getBoundingClientRect(), fr = f ? f.getBoundingClientRect() : null, cs = getComputedStyle(b);
  const range = b.querySelector('input');
  const overlap = (a, c) => a.left < c.right - 0.5 && a.right > c.left + 0.5 && a.top < c.bottom - 0.5 && a.bottom > c.top + 0.5;
  return { on: b.classList.contains('is-on'), side: b.dataset.side, opacity: Number(cs.opacity), pe: cs.pointerEvents, value: range.value, text: b.querySelector('output').textContent,
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, win: { left: wr.left, top: wr.top, right: wr.right, bottom: wr.bottom },
    overFrame: fr ? overlap(r, fr) : false, overWin: overlap(r, wr), inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    pressed: b.querySelector('.vo-app-vol-mute').getAttribute('aria-pressed'), transition: cs.transitionDuration };
});
const soundRow = (page) => page.evaluate(() => { const e = document.getElementById('vo-snd-hostcaster'); return { value: e.value, out: e.nextElementSibling.textContent, pref: window.VOSound.appLevel('hostcaster'), saved: JSON.parse(localStorage.getItem('vo.office.sound.v1') || '{}').hostcaster }; });
const setSound = (page, k, v) => page.evaluate(([k, v]) => { const e = document.querySelector('#voSoundSettings [data-sound="' + k + '"]'); if (e.type === 'checkbox') e.checked = v; else e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, [k, v]);
const lastDuck = async (frame) => { await sleep(350); return frame.evaluate(() => { const d = window.__hc.inbox.filter((m) => m.type === 'duck'); return d.length ? d[d.length - 1].level : null; }); };

async function pillDesktop(browser) {
  const { ctx, page, errors } = await openOffice(browser, { world: makeWorld({ agents: 2 }), graphics: '2d', viewport: { width: 1600, height: 1000 } });
  await page.mouse.move(4, 500);
  await page.evaluate(() => window.VOApps.open());
  const frame = await hcFrame(page);
  await sleep(400);
  let s = await pillState(page);
  check('pill: shows as the window opens, below it', s.on && s.side === 'bottom', JSON.stringify(s));
  check('pill: outside the window, not over Host-Caster\'s page, on screen', !s.overWin && !s.overFrame && s.inView && s.rect.top >= s.win.bottom + 8, JSON.stringify(s));
  await sleep(3500);
  s = await pillState(page);
  check('pill: hides 3 s after (the pointer elsewhere)', !s.on && s.opacity === 0 && s.pe === 'none', JSON.stringify(s));
  const w = await rectOf(page, '.vo-app-window');
  await page.mouse.move(w.left + w.width / 2, w.top + w.height / 2, { steps: 4 });
  await sleep(350);
  s = await pillState(page);
  check('pill: fades in when the pointer comes into the window', s.on && s.opacity === 1, JSON.stringify(s));
  await page.screenshot({ path: path.join(OUT, '1-volume-pill.png') });
  await sleep(3800);
  check('pill: stays while the pointer is over the window', (await pillState(page)).on);
  await page.mouse.move(4, 500, { steps: 4 });
  await sleep(1500);
  check('pill: still there 1.5 s after the pointer left', (await pillState(page)).on);
  await sleep(2000);
  check('pill: gone 3.5 s after the pointer left', !(await pillState(page)).on);
  // held: sizing from the right edge, the pointer kept still for 4 s
  const P = await pointer(page, ctx, 'mouse');
  const release = await P.hold(w.right + 5, w.top + w.height / 2, w.right + 40, w.top + w.height / 2);
  await sleep(4000);
  s = await pillState(page);
  check('pill: stays while the window is being sized (4 s held)', s.on && !s.overFrame, JSON.stringify(s));
  await release(); await page.mouse.move(4, 500); await sleep(300);
  // the same setting as Settings > Sound > Host-Caster, both ways
  await page.mouse.move(w.left + w.width / 2, w.top + w.height / 2); await sleep(200);
  await page.focus('.vo-app-vol-range');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
  await sleep(200);
  s = await pillState(page);
  let snd = await soundRow(page);
  check('pill: arrow keys move it (100 -> 90)', s.value === '90' && s.text === '90%', JSON.stringify(s));
  check('pill -> Settings > Sound > Host-Caster shows 90%, saved', snd.value === '90' && snd.out === '90%' && snd.pref === 90 && snd.saved === 90, JSON.stringify(snd));
  check('pill -> Host-Caster plays at 0.9 (its outside level)', (await lastDuck(frame)) === 0.9);
  await setSound(page, 'hostcaster', 35);
  await sleep(150);
  s = await pillState(page);
  check('Settings > Sound > Host-Caster 35% -> the pill shows 35%', s.value === '35' && s.text === '35%', JSON.stringify(s));
  check('Settings > Sound -> Host-Caster plays at 0.35', (await lastDuck(frame)) === 0.35);
  // the speaker: mute, and back to the last level
  await page.click('.vo-app-vol-mute');
  await sleep(150);
  s = await pillState(page); snd = await soundRow(page);
  check('speaker: mutes (0%, pressed), Settings shows 0%, Host-Caster silent', s.value === '0' && s.pressed === 'true' && snd.value === '0' && snd.pref === 0, JSON.stringify({ s, snd }));
  check('speaker: Host-Caster gets 0', (await lastDuck(frame)) === 0);
  await page.click('.vo-app-vol-mute');
  await sleep(150);
  s = await pillState(page); snd = await soundRow(page);
  check('speaker again: back to the last level (35%)', s.value === '35' && s.pressed === 'false' && snd.value === '35', JSON.stringify({ s, snd }));
  check('speaker again: Host-Caster back at 0.35', (await lastDuck(frame)) === 0.35);
  // muted from Settings (0), the speaker brings back the pill's last level
  await setSound(page, 'hostcaster', 0); await sleep(100);
  await page.click('.vo-app-vol-mute'); await sleep(150);
  check('Settings at 0, then the speaker: back to 35%', (await pillState(page)).value === '35');
  // General volume and Mute still apply on top (the pill shows its own level, says the office is silent)
  await setSound(page, 'mute', true);
  check('office Mute: Host-Caster silent, the pill says why', (await lastDuck(frame)) === 0 && /office sound is off/.test(await page.getAttribute('.vo-app-vol-range', 'aria-valuetext')));
  await setSound(page, 'mute', false);
  await setSound(page, 'hostcaster', 100);
  check('back to 100%', (await lastDuck(frame)) === 1);
  // focus shows it (keyboard), the range is a labelled slider
  await page.mouse.move(4, 500); await page.evaluate(() => document.activeElement && document.activeElement.blur()); await sleep(3600);
  check('pill: hidden before focus', !(await pillState(page)).on);
  await page.focus('.vo-app-vol-range'); await sleep(250);
  s = await pillState(page);
  check('pill: shows on keyboard focus', s.on && s.opacity === 1, JSON.stringify(s));
  check('pill: a labelled slider', await page.evaluate(() => { const r = document.querySelector('.vo-app-vol-range'); return r.type === 'range' && !!r.getAttribute('aria-label') && /%/.test(r.getAttribute('aria-valuetext') || ''); }));
  check('pill: fades (0.2 s) without reduced motion', s.transition === '0.2s', s.transition);
  // a click on the slider sets the level where it was clicked
  const rr0 = await rectOf(page, '.vo-app-vol-range');
  await page.mouse.click(rr0.left + 8 + (rr0.width - 16) * 0.25, rr0.top + rr0.height / 2); await sleep(150);
  const v25 = Number((await pillState(page)).value);
  check('pill: a click a quarter along the slider sets ~25%', near(v25, 25, 4) && (await soundRow(page)).pref === v25, v25);
  await setSound(page, 'hostcaster', 100);
  await page.evaluate(() => document.activeElement.blur());

  // near the screen's edges: it moves to a side that fits, stays on screen, never over the page
  const head = await headPoint(page, '.vo-app-window');
  const place = async (x, y, label) => {
    const r = await rectOf(page, '.vo-app-window'), hp = await headPoint(page, '.vo-app-window');
    await P.drag(hp.x, hp.y, hp.x + (x - r.left), hp.y + (y - r.top));
    await page.mouse.move(hp.x + (x - r.left), hp.y + (y - r.top)); await sleep(250);
    const st = await pillState(page);
    check(`pill: ${label}: side ${st.side}, on screen, not over Host-Caster's page`, st.on && st.inView && !st.overFrame, JSON.stringify(st));
    return st;
  };
  check('a title-bar spot', !!head);
  const wr = await rectOf(page, '.vo-app-window');
  let st = await place(200, 1000 - 8 - wr.height, 'the window against the bottom edge');
  check('pill: against the bottom edge it goes to the side', st.side === 'right' || st.side === 'left', st.side);
  await page.screenshot({ path: path.join(OUT, '2-volume-pill-side.png') });
  st = await place(1600 - 8 - wr.width, 1000 - 8 - wr.height, 'the window in the bottom-right corner');
  check('pill: in the bottom-right corner it goes left or above', st.side === 'left' || st.side === 'top', st.side);
  st = await place(-700, 100, 'the window half off the left edge');
  check('pill: below it, slid along to stay on screen', st.side === 'bottom' && st.inView && st.rect.left >= 4 && st.rect.left < 12, JSON.stringify(st.rect));
  // maximized (a double-click on the title bar): no room around it, in the title bar
  const hp2 = await headPoint(page, '.vo-app-window');
  await page.mouse.dblclick(hp2.x, hp2.y); await sleep(300);
  await page.mouse.move(800, 500); await sleep(300);
  st = await pillState(page);
  const headR = await rectOf(page, '.vo-app-window-head');
  check('pill: maximized, it sits in the title bar', st.on && st.side === 'head' && st.inView && !st.overFrame && st.rect.top >= headR.top - 1 && st.rect.bottom <= headR.bottom + 1, JSON.stringify({ st, headR }));
  const clash = await page.evaluate(() => { const b = document.querySelector('.vo-app-vol').getBoundingClientRect(); return [...document.querySelectorAll('.vo-app-window-head button')].filter((x) => { const r = x.getBoundingClientRect(); return r.width && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top; }).map((x) => x.getAttribute('aria-label')); });
  check('pill: in the title bar it covers none of its buttons', !clash.length, clash.join(','));
  await page.screenshot({ path: path.join(OUT, '3-volume-pill-maximized.png') });
  check('no page errors (desktop pill)', !errors.filter((e) => !/EventSource/.test(e)).length, errors.join(' | '));
  await ctx.close();

  // reduced motion: no fade
  const rm = await openOffice(browser, { world: makeWorld({ agents: 2 }), graphics: '2d', viewport: { width: 1600, height: 1000 }, reducedMotion: true });
  await rm.page.evaluate(() => window.VOApps.open()); await sleep(300);
  const rs = await pillState(rm.page);
  check('pill: no fade with reduced motion', rs && parseFloat(rs.transition) < 0.02, JSON.stringify(rs));
  await rm.ctx.close();
}

async function pillTouch(browser) {
  const { ctx, page } = await openOffice(browser, { world: makeWorld({ agents: 2 }), graphics: '2d', viewport: { width: 1366, height: 1024 }, touch: true });
  await page.evaluate(() => window.VOApps.open());
  await hcFrame(page);
  await sleep(4600);
  check('touch: pill hidden after the opening', !(await pillState(page)).on);
  const P = await pointer(page, ctx, 'touch');
  const t = await page.evaluate(() => { const r = document.querySelector('.vo-app-window-title').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await P.tap(t.x, t.y); await sleep(300);
  let s = await pillState(page);
  check('touch: a touch on the window shows the pill (44 px tall)', s.on && s.opacity === 1 && s.rect.height >= 43 && !s.overFrame, JSON.stringify(s));
  const winR = await rectOf(page, '.vo-app-window');
  check('touch: the pill clears the bottom grab band (>= 18 px out)', s.side !== 'bottom' || s.rect.top >= winR.bottom + 18, JSON.stringify({ s, winR }));
  await page.screenshot({ path: path.join(OUT, '4-volume-pill-touch.png') });
  await sleep(4600);
  check('touch: hides after a while', !(await pillState(page)).on);
  // grab zones drawn, for the review
  await page.addStyleTag({ content: '.vo-wf-g{background:rgba(255,64,64,.28)!important}.vo-wf-nw,.vo-wf-ne,.vo-wf-sw,.vo-wf-se{background:rgba(64,160,255,.4)!important}' });
  await sleep(100);
  await page.screenshot({ path: path.join(OUT, '5-grab-zones-touch.png') });
  await ctx.close();
}

async function pillPhone(browser) {
  const { ctx, page, errors } = await openOffice(browser, { world: makeWorld({ agents: 2 }), graphics: '2d', viewport: { width: 390, height: 844 }, mobile: true, dpr: 2 });
  await page.evaluate(() => window.VOApps.open());
  const frame = await hcFrame(page);
  await sleep(500);
  const g = await page.evaluate(() => { const w = document.querySelector('.vo-app-window'), fr = window.VOWindowFrame.of(w), b = document.querySelector('.vo-app-window-vol'), r = w.getBoundingClientRect(); return { full: r.width === innerWidth && r.height === innerHeight, zones: fr ? !fr.host.hidden : null, btn: !!b && getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0, expanded: b && b.getAttribute('aria-expanded') }; });
  check('phone: the window fills the screen, no grab zones', g.full && g.zones === false, JSON.stringify(g));
  check('phone: a speaker button in the title bar', g.btn && g.expanded === 'false', JSON.stringify(g));
  check('phone: no pill until asked', !(await pillState(page)).on);
  const P = await pointer(page, ctx, 'touch');
  const b = await page.evaluate(() => { const r = document.querySelector('.vo-app-window-vol').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; });
  check('phone: the speaker button is a 36+ px target', b.w >= 36 && b.h >= 36, JSON.stringify(b));
  await P.tap(b.x, b.y); await sleep(300);
  let s = await pillState(page);
  const clash = await page.evaluate(() => { const v = document.querySelector('.vo-app-vol').getBoundingClientRect(); return [...document.querySelectorAll('.vo-app-window-head button')].filter((x) => { const r = x.getBoundingClientRect(); return r.width && v.left < r.right && v.right > r.left && v.top < r.bottom && v.bottom > r.top; }).map((x) => x.getAttribute('aria-label')); });
  check('phone: the speaker shows the slider in the title bar', s.on && s.side === 'head' && s.inView && !s.overFrame && !clash.length, JSON.stringify({ s, clash }));
  check('phone: aria-expanded', (await page.getAttribute('.vo-app-window-vol', 'aria-expanded')) === 'true');
  await page.screenshot({ path: path.join(OUT, '6-phone-volume.png') });
  // the slider works there: a tap near its left end, then the speaker in the pill mutes
  const rr = await rectOf(page, '.vo-app-vol-range');
  await P.tap(rr.left + 8 + (rr.width - 16) * 0.25, rr.top + rr.height / 2); await sleep(200);
  s = await pillState(page);
  const v = Number(s.value);
  check('phone: a tap a quarter along the slider sets ~25% (same setting)', near(v, 25, 8) && (await soundRow(page)).pref === v, JSON.stringify({ s, rr }));
  check('phone: Host-Caster hears it', near((await lastDuck(frame)) * 100, v, 0.6));
  // a tap elsewhere closes it; the speaker opens it again; a tap in Host-Caster's page closes it
  const title = await page.evaluate(() => { const r = document.querySelector('.vo-app-window-icon').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await P.tap(title.x, title.y); await sleep(250);
  check('phone: a tap elsewhere closes it', !(await pillState(page)).on);
  await P.tap(b.x, b.y); await sleep(250);
  check('phone: the speaker opens it again', (await pillState(page)).on);
  await P.tap(195, 500); await sleep(400);
  check('phone: a tap in Host-Caster\'s page closes it', !(await pillState(page)).on);
  check('no page errors (phone)', !errors.filter((e) => !/EventSource/.test(e)).length, errors.join(' | '));
  await ctx.close();
}

const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
let ok = false;
try {
  for (const kind of ['mouse', 'touch']) {
    const o = kind === 'mouse' ? { viewport: { width: 1600, height: 1000 } } : { viewport: { width: 1366, height: 1024 }, touch: true };
    const { ctx, page, errors } = await openOffice(browser, { world: makeWorld({ agents: 2 }), graphics: '2d', ...o });
    await windowChecks(page, ctx, kind);
    check(`${kind}: no page errors`, !errors.filter((e) => !/EventSource/.test(e)).length, errors.join(' | '));
    await ctx.close();
  }
  await pillDesktop(browser);
  await pillTouch(browser);
  await pillPhone(browser);
  ok = done();
} catch (e) {
  console.log('FAIL window-ux crashed: ' + (e && e.stack || e));
  done();
} finally {
  await browser.close();
}
console.log('screenshots: ' + OUT);
process.exit(ok ? 0 : 1);
