// Apps built into the office (docs/APPS.md), in a real browser against a running, disposable office:
//   PLAYWRIGHT_CORE_PATH=... node tests/apps/browser.mjs http://127.0.0.1:8090 ui
// Phases by argv[3]: first (open the window, screenshot what Host-Caster shows) or ui (icon, glow from Host-Caster's
// status, the dip while an agent speaks and its slider, office music held, close/reopen, move/resize, Stop, Settings >
// Apps, sliders' knobs at their track's ends, the phone's full-screen window). Screenshots go to $OUT (default /tmp).
// Read-only for the office except: per-browser prefs in this test browser's own storage.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE_PATH);
const URL = process.argv[2] || process.env.VO_TEST_URL || 'http://127.0.0.1:8090', PHASE = process.argv[3] || 'ui';
const OUT = process.env.OUT || '/tmp';
const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const results = [];
const check = (name, ok, detail = '') => { results.push({ ok: !!ok, name, detail: String(detail).slice(0, 200) }); };

async function office(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
  await page.goto(URL + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  await page.locator('button:has-text("Got it")').first().click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1200);
  return { ctx, page, errors };
}
const hcFrame = (page) => page.frames().find((f) => f.url().includes('/apps/hostcaster/'));

try {
  const { ctx, page, errors } = await office({ viewport: { width: 1400, height: 900 } });
  const tray = page.locator('.vo-app-launch[data-app="hostcaster"]');
  await tray.waitFor({ state: 'visible', timeout: 15000 });
  const box = await tray.boundingBox();
  const stage = await page.locator('.game-wrapper').boundingBox();
  check('icon in the office corner', box && stage && box.x - stage.x < 40 && box.y - stage.y < 40, JSON.stringify({ box, stage }));
  await tray.click();
  await page.waitForFunction(() => window.VOApps && window.VOApps.status().ready, null, { timeout: 30000 }).catch(() => {});
  check('window opens and Host-Caster says ready', await page.evaluate(() => window.VOApps.status().ready && window.VOApps.status().open));
  await page.waitForTimeout(4000);
  const frame = hcFrame(page);
  check('frame is the office copy', !!frame, frame && frame.url());
  const text = frame ? (await frame.evaluate(() => document.body.innerText)).slice(0, 400) : '';
  check('Host-Caster renders', /Host-Caster|station|radio|Sign in|Welcome/i.test(text), text.replace(/\s+/g, ' '));
  const winBox = await page.locator('.vo-app-window').boundingBox();
  await page.screenshot({ path: `${OUT}/apps-e2e-window.png`, clip: winBox ? { x: Math.max(0, winBox.x - 4), y: Math.max(0, winBox.y - 4), width: Math.min(1400, winBox.width + 8), height: Math.min(900, winBox.height + 8) } : undefined });
  await page.screenshot({ path: `${OUT}/apps-e2e-page.png` });

  if (PHASE === 'ui') {
    // glow from Host-Caster's own status messages (sent from its frame, as its shell does)
    const say = (s) => frame.evaluate((st) => window.parent.postMessage({ source: 'hostcaster', protocol: 1, type: 'status', version: 'x', ...st }, location.origin), s);
    await say({ playing: true, talking: false, title: 'Blue Hour', artist: 'The Test Trio' });
    await page.waitForTimeout(300);
    check('playing: soft glow', await tray.evaluate((b) => b.classList.contains('is-playing') && !b.classList.contains('is-talking')));
    check('label says what plays', /Blue Hour by The Test Trio/.test(await tray.getAttribute('aria-label')), await tray.getAttribute('aria-label'));
    check('office music held while it plays', await page.evaluate(() => (window.VOSound.inspect().musicHolds || []).includes('hostcaster')));
    const glowColor = await tray.evaluate((b) => getComputedStyle(b).getPropertyValue('--vo-app-glow').trim());
    check('default glow is red', glowColor.toLowerCase() === '#ff2d2d', glowColor);
    await tray.screenshot({ path: `${OUT}/apps-e2e-glow-playing.png` });
    await say({ playing: true, talking: true });
    await page.waitForTimeout(500);
    check('talking: brighter glow', await tray.evaluate((b) => b.classList.contains('is-talking')));
    await tray.screenshot({ path: `${OUT}/apps-e2e-glow-talking.png` });
    // an office agent speaks: Host-Caster is asked to play quieter (its frame hears 'duck')
    await frame.evaluate(() => { window.__ducks = []; window.addEventListener('message', (e) => { if (e.data && e.data.type === 'duck') window.__ducks.push(e.data.level); }); });
    await page.evaluate(() => { window.__speaking = true; window.__realSpeaking = window.officeSoundSpeaking; window.officeSoundSpeaking = () => window.__speaking; });
    await page.waitForTimeout(700);
    check('agent speaks: duck asked (15% by default)', (await frame.evaluate(() => window.__ducks)).includes(0.15), JSON.stringify(await frame.evaluate(() => window.__ducks)));
    // how quiet is a setting (Settings > Apps > Host-Caster): a new level is sent at once while an agent talks
    await page.evaluate(() => { const d = document.createElement('div'); d.id = '__duckSettings'; document.body.appendChild(d); window.VOApps.mountSettings(d); });
    const setDuck = (v) => page.evaluate((v) => { const r = document.querySelector('#__duckSettings #vo-apps-duck-level'); r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true })); return r.closest('.vo-apps-range').innerText; }, v);
    const shown = await setDuck(25);
    await page.waitForTimeout(400);
    check('duck slider: 25% sent while talking', (await frame.evaluate(() => window.__ducks)).at(-1) === 0.25 && /25%/.test(shown), JSON.stringify({ shown, ducks: await frame.evaluate(() => window.__ducks) }));
    await setDuck(15);
    await page.waitForTimeout(400);
    check('duck slider: back to 15%', (await frame.evaluate(() => window.__ducks)).at(-1) === 0.15);
    await page.evaluate(() => document.getElementById('__duckSettings').remove());
    // Settings > Sound > Host-Caster (with General volume and Mute) sets its outside level; the dip applies on top
    const setSound = (k, v) => page.evaluate(([k, v]) => { const e = document.querySelector('#voSoundSettings [data-sound="' + k + '"]'); if (e.type === 'checkbox') e.checked = v; else e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, [k, v]);
    const lastDuck = async () => { await page.waitForTimeout(400); return (await frame.evaluate(() => window.__ducks)).at(-1); };
    check('Sound: Host-Caster slider shown while Host-Caster is in the office', await page.evaluate(() => !document.getElementById('vo-snd-hostcaster-row').hidden));
    await setSound('hostcaster', 50);
    check('Sound: Host-Caster 50% while an agent talks = 50% x 15%', Math.abs((await lastDuck()) - 0.075) < 1e-6, JSON.stringify(await frame.evaluate(() => window.__ducks.slice(-3))));
    await page.evaluate(() => { window.__speaking = false; });
    check('Sound: Host-Caster 50% with nobody talking', (await lastDuck()) === 0.5);
    await setSound('master', 40);
    check('Sound: General volume applies too (40% x 50%)', Math.abs((await lastDuck()) - 0.2) < 1e-6);
    await setSound('mute', true);
    check('Sound: Mute all office audio silences Host-Caster', (await lastDuck()) === 0);
    await setSound('mute', false); await setSound('master', 100); await setSound('hostcaster', 100);
    check('Sound: back to full', (await lastDuck()) === 1);
    await page.evaluate(() => { window.__speaking = true; });
    await page.evaluate(() => { window.__speaking = false; });
    await page.waitForTimeout(700);
    check('agent done: back to full', (await frame.evaluate(() => window.__ducks)).at(-1) === 1);
    await page.evaluate(() => { window.officeSoundSpeaking = window.__realSpeaking; });
    // close keeps it playing; the icon opens it again
    await page.locator('.vo-app-window button[aria-label^="Close"]').click();
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => window.VOApps.status());
    check('close hides, keeps it loaded and glowing', !st.open && st.loaded && (await tray.evaluate((b) => b.classList.contains('is-talking') || b.classList.contains('is-playing'))), JSON.stringify(st));
    await tray.click();
    await page.waitForTimeout(400);
    check('icon opens it again', await page.evaluate(() => window.VOApps.status().open));
    // move and resize, remembered
    const head = page.locator('.vo-app-window-head');
    const hb = await head.boundingBox();
    await page.mouse.move(hb.x + 200, hb.y + 15);
    await page.mouse.down();
    await page.mouse.move(hb.x + 300, hb.y + 75, { steps: 6 });
    await page.mouse.up();
    const after = await page.locator('.vo-app-window').boundingBox();
    check('moves by its title bar', Math.abs(after.x - (hb.x + 100)) < 4 && Math.abs(after.y - (hb.y + 60)) < 4, JSON.stringify({ hb, after }));
    // (its corner's grab zone reaches outside the border: vo-window-frame.js; every window: tests/apps/window-ux.mjs)
    const sx = after.x + after.width + 6, sy = after.y + after.height + 6;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx - 120, sy - 80, { steps: 6 });
    await page.mouse.up();
    const sized = await page.locator('.vo-app-window').boundingBox();
    check('resizes from a corner', Math.abs(sized.width - (after.width - 120)) < 4 && Math.abs(sized.height - (after.height - 80)) < 4, JSON.stringify({ after, sized }));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vo.apps.hostcaster.window.v1') || 'null'));
    check('position and size remembered', saved && Math.abs(saved.w - sized.width) < 3, JSON.stringify(saved));
    // the menu stops it
    await tray.click({ button: 'right' });
    await page.locator('.vo-app-menu-item:has-text("Stop Host-Caster")').click();
    await page.waitForTimeout(300);
    const stopped = await page.evaluate(() => window.VOApps.status());
    check('Stop unloads it and the glow ends', !stopped.loaded && !stopped.open && !(await tray.evaluate((b) => b.classList.contains('is-playing'))), JSON.stringify(stopped));
    check('office music free again', !(await page.evaluate(() => (window.VOSound.inspect().musicHolds || []).includes('hostcaster'))));
    // the office's mini-map (map button) and the icon share the top-left corner: the icon moves under the map while
    // it shows, and back when it hides
    const corner = async () => page.evaluate(() => {
      const t = document.querySelector('.vo-app-tray').getBoundingClientRect(), cv = document.getElementById('officeCanvas').getBoundingClientRect(), r = window._miniMapRect;
      return { top: Math.round(t.top), mapBottom: r ? Math.round(cv.top + r.y + r.h + 4) : null };
    });
    const before = await corner();
    await page.evaluate(() => { toggleMiniMap(true); camera.zoom = Math.min(getMaxZoom(), 2.6); clampCamera(); });
    await page.waitForTimeout(900);
    const withMap = await corner();
    check('mini-map on: the icon sits under it', withMap.mapBottom != null && withMap.top >= withMap.mapBottom + 4, JSON.stringify({ before, withMap }));
    await page.evaluate(() => { toggleMiniMap(false); });
    await page.waitForTimeout(900);
    const noMap = await corner();
    check('mini-map off: the icon is back in the corner', noMap.mapBottom == null && noMap.top === before.top, JSON.stringify({ before, noMap }));
    // Settings > Apps
    await page.evaluate(() => window.VOUI.openSettings('apps'));
    await page.waitForTimeout(1500);
    const sect = page.locator('#voAppsSettings');
    check('Settings > Apps shows Host-Caster', /Host-Caster/.test(await sect.innerText()) && /Music of this computer/.test(await sect.innerText()));
    await page.locator('#voAppsSettings .vo-apps-swatch[aria-label="Blue"]').click();
    await page.waitForTimeout(200);
    check('glow colour changes (this browser)', (await tray.evaluate((b) => getComputedStyle(b).getPropertyValue('--vo-app-glow').trim())).toLowerCase() === '#3b82f6');
    check('music folders section answers', /No music folders yet\.|Remove/.test(await sect.innerText()), (await sect.innerText()).slice(0, 300));
    // sliders are not text boxes: no padding or border shifting the knob off the track's ends
    const ranges = await page.evaluate(() => [...document.querySelectorAll('#voAppsSettings input[type=range]')].map((r) => { const c = getComputedStyle(r); return [c.paddingLeft, c.borderLeftWidth, c.minHeight]; }));
    check('sliders: no box padding/border', ranges.length && ranges.every((r) => r[0] === '0px' && r[1] === '0px' && r[2] === '0px'), JSON.stringify(ranges));
    await page.screenshot({ path: `${OUT}/apps-e2e-settings.png` });
    await page.evaluate(() => localStorage.removeItem('vo.apps.hostcaster.v1'));
  }
  check('no page errors (office)', errors.filter((e) => !/favicon|ERR_|Failed to load resource/.test(e)).length === 0, errors.join(' | '));
  await ctx.close();

  if (PHASE === 'ui') {
    const p = await office({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const t = p.page.locator('.vo-app-launch[data-app="hostcaster"]');
    await t.waitFor({ state: 'visible', timeout: 15000 });
    await t.tap();
    await p.page.waitForTimeout(3000);
    const wb = await p.page.locator('.vo-app-window').boundingBox();
    check('phone: full screen window', wb && wb.x === 0 && wb.y === 0 && Math.abs(wb.width - 412) < 2 && Math.abs(wb.height - 915) < 2, JSON.stringify(wb));
    await p.page.screenshot({ path: `${OUT}/apps-e2e-phone.png` });
    check('no page errors (phone)', p.errors.filter((e) => !/favicon|ERR_|Failed to load resource/.test(e)).length === 0, p.errors.join(' | '));
    await p.ctx.close();
  }
} finally {
  await browser.close();
}
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ' :: ' + r.detail}`);
console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
