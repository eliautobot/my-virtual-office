// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Scrolling back up reaches the top. A list that scrolls inside a page that scrolls made the page jump down again (Settings >
// Organization, 0.23.2): with a finger on a phone and with the wheel on a computer, on every settings page and in the Edit page
// of a branch. The test shows the fault first with the old styles, so that it is known to see it. And every height-limited scroll
// box in the stylesheets has to be decided: inside a page (no place to hold the page by) or a window or list of its own.
// Run: node tests/test_scroll_back.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from './test_v10_studio_lib.mjs';
import { launch, reporter, startOffice, openOffice, openCompany, settle, dayCompany } from './test_org_ui_lib.mjs';

const { pass, done } = reporter();

// ---------------------------------------------------------------- the stylesheets
{
    const files = [APP, path.join(APP, 'org'), path.join(APP, 'provider-layer/client/css')].flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.css')).map(f => path.join(d, f)));
    const css = files.map(f => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n'), parts = sel => sel.split(/,(?![^(]*\))/).map(x => x.trim().replace(/\s+/g, ' '));
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [parts(m[1]), m[2]]);
    const held = new Set(rules.filter(([, b]) => /overflow-anchor:\s*none/.test(b)).flatMap(([s]) => s));
    // (windows, menus and dialogs lie over the page; the last ones grow at their top or are the page itself)
    const OWN = /modal|menu|popup|dialog|confirm-card|rail-pop|hv-gd|cw-vq|hp-fl-text|cg-ms|cg-at-menu|vo-editor-keys|agent-preview-source|agent-pc-sidebar|proj-form-box|cw-oc-inputs|office-reference-body|chat-input|\.agent-list|activity-feed|\.scroll-box|\.io-box|#log-list|chat-system-events-list/;
    const open = rules.filter(([, b]) => /overflow(-y)?\s*:\s*(hidden\s+)?(auto|scroll)/.test(b) && /max-height\s*:/.test(b)).flatMap(([s]) => s).filter(s => !held.has(s) && !OWN.test(s));
    assert.deepEqual(open, [], 'a scroll box nobody decided about: add it to "Scroll boxes inside a page that scrolls" in ui-modern.css, or to OWN here');
    assert.ok(held.size > 25);
    pass(held.size + ' scroll boxes inside a page are no place to hold the page by');
}

// ---------------------------------------------------------------- with a finger and with the wheel
const browser = await launch('test_scroll_back');
let office = null;
const TARGET = 'window.__page', wheel = 160;
/** The page that scrolls behind what is seen: its largest scroll box. */
const mark = (page, root) => page.evaluate(r => { const all = [...document.querySelectorAll(r + ', ' + r + ' *')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20 && e.clientHeight > 150);
    const outer = all.filter(e => !all.some(o => o !== e && o.contains(e))).sort((a, b) => b.clientHeight - a.clientHeight)[0]; window.__page = outer || null; return outer ? outer.scrollHeight - outer.clientHeight : 0; }, root);
async function move(page, cdp, phone, down) {
    const b = await page.evaluate(() => { const r = __page.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; });
    if (!phone) { await page.mouse.move(b.x, b.y); await page.mouse.wheel(0, down ? wheel : -wheel); await page.waitForTimeout(60); return; }
    const reach = Math.min(170, b.h * 0.35), y0 = b.y + (down ? reach : -reach), touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x: b.x, y }] });
    await touch('touchStart', y0); for (let k = 1; k <= 8; k++) { await touch('touchMove', y0 + (down ? -1 : 1) * reach * 2 * k / 8); await page.waitForTimeout(12); } await touch('touchEnd', null); await page.waitForTimeout(120);
}
/** Down to the end and back up; { top: where it ends, back: how far the page went down by itself on the way up }. */
async function thereAndBack(page, cdp, phone) {
    const far = await page.evaluate(() => __page.scrollHeight), tries = Math.ceil(far / 100) + 12;
    for (let k = 0, last = -1, same = 0; k < tries && same < 3; k++) { await move(page, cdp, phone, true); const t = await page.evaluate(() => __page.scrollTop + [...__page.querySelectorAll('*')].reduce((n, e) => n + e.scrollTop, 0)); same = t === last ? same + 1 : 0; last = t; }
    await page.evaluate(() => { let was = __page.scrollTop; window.__back = 0; window.__see = () => { const t = __page.scrollTop; if (t > was + 1) window.__back += t - was; was = t; }; __page.addEventListener('scroll', __see); });
    let still = 0, last = -1; for (let k = 0; k < tries * 2 && still < 4; k++) { await move(page, cdp, phone, false); const t = await page.evaluate(() => __page.scrollTop); still = t === last ? still + 1 : 0; last = t; }
    await page.waitForTimeout(500);
    return page.evaluate(() => { __page.removeEventListener('scroll', __see); return { top: Math.round(__page.scrollTop), back: Math.round(window.__back) }; });
}
try {
    for (const phone of [true, false]) {
        const at = phone ? 'phone' : 'desktop', o = dayCompany();
        for (let n = 1; n <= 30; n++) o.addMember('extra' + n, 'Extra ' + n, 'HQ', { state: n % 3 ? 'ready' : 'not_invited' });
        office = await startOffice(o);
        const { context, page, errors } = await openOffice(browser, office, phone ? { phone: true, viewport: { width: 412, height: 830 } } : {});
        page.setDefaultTimeout(10000);
        const cdp = await context.newCDPSession(page);
        await page.evaluate(() => VOUI.openSettings('organization')); await page.waitForSelector('.vo-org-settings .vo-org-invites li'); await settle(page);
        assert.ok(await page.evaluate(() => { const l = document.querySelector('.vo-org-invites'); return l.scrollHeight > l.clientHeight + 200; }), 'the list is long enough');
        // the fault, with the old styles: it must be seen, or this test proves nothing
        await page.addStyleTag({ content: '.vo-org-invites.vo-org-invites { overflow-anchor: auto !important; }' }).then(h => h.evaluate(n => { n.id = 'old-style'; }));
        assert.ok(await mark(page, '#main-menu-panel') > 300); const old = await thereAndBack(page, cdp, phone);
        await page.evaluate(() => { document.getElementById('old-style').remove(); __page.scrollTop = 0; document.querySelector('.vo-org-invites').scrollTop = 0; });
        const seen = old.top > 0 || old.back > 0;
        const cats = await page.$$eval('#main-menu-panel .settings-nav button[data-category]', l => l.map(b => b.dataset.category)); let long = 0;
        for (const cat of cats) {
            await page.evaluate(c => document.querySelector('#main-menu-panel .settings-nav button[data-category="' + c + '"]').click(), cat); await page.waitForTimeout(350);
            if (!(await mark(page, '#main-menu-panel'))) continue;
            long++; const r = await thereAndBack(page, cdp, phone); assert.deepEqual(r, { top: 0, back: 0 }, at + ' settings: ' + cat);
        }
        assert.ok(long >= 3); await page.evaluate(() => toggleMainMenu());
        await openCompany(page, { tab: 'branches', branch: 'HQ', part: 'edit' }); await page.waitForTimeout(500);
        if (await mark(page, '.vo-org-window')) assert.deepEqual(await thereAndBack(page, cdp, phone), { top: 0, back: 0 }, at + ' branch: Edit');
        await openCompany(page, { tab: 'branches', branch: 'HQ', part: 'rules' }); await page.waitForTimeout(400);
        if (await mark(page, '.vo-org-window')) assert.deepEqual(await thereAndBack(page, cdp, phone), { top: 0, back: 0 }, at + ' branch: Rules');
        assert.deepEqual(errors, []);
        assert.ok(seen, at + ': the old styles did not show the fault: this test sees nothing (' + JSON.stringify(old) + ')');
        pass(at + ': ' + long + ' settings pages and a branch, down to the end and back up to the top without a jump (the old styles: ' + JSON.stringify(old) + ')');
        await context.close(); office.close?.(); office = null;
    }
    done('scroll');
} finally { office?.close?.(); await browser.close(); }
