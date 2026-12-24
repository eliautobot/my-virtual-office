// Organization screens, how they look and who can use them: tests/test_org_ui_look.mjs
//
// Measured in Chrome on the offline office of test_org_ui_lib.mjs, with pictures in VO_ORG_UI_SHOTS:
// - every theme preset, dark and light: text on what is really behind it has 4.5:1 (3:1 for large text), and a control's
//   edge or fill is there to see;
// - a phone of 390 px, the desktop, and 200% zoom: nothing runs out sideways, nothing is cut that cannot be scrolled to,
//   the four answers of a job stand on the first screen, a finger has 44 px;
// - keyboard only: from the office into the window, through the tabs, a form, a picker, a menu and out again, always with
//   a focus that shows; a screen reader finds a name for everything that can be pressed and the right roles;
// - the longest names, 200 agents, 40 branches and 5,000 jobs: page by page, quickly, and a live update repaints little;
// - another interface language: every label changes in place, what people wrote does not.
import assert from 'node:assert/strict';
import { launch, reporter, startOffice, openOffice, openCompany, settle, shot, dayCompany, newCompany, bigCompany, PRESETS, PERSON, LAYOUT } from './test_org_ui_lib.mjs';

const { pass, done } = reporter();
const browser = await launch('test_org_ui_look');
let office = null;

// ---------------------------------------------------------------- what is measured, in the page
function contrast(scope) {
    const px = v => { const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d', { willReadFrequently: true }); g.clearRect(0, 0, 1, 1); g.fillStyle = v; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const known = new Map(), rgba = v => { if (!known.has(v)) known.set(v, px(v)); return known.get(v); };
    const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    const behind = n => { const stack = []; for (let e = n; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; } return stack.reverse().reduce((b, t) => over(t, b), [0, 0, 0, 1]); };
    const bad = []; let seen = 0;
    for (const n of document.querySelectorAll(scope + ' *')) {
        if (!n.getClientRects().length || n.closest('[disabled], [aria-disabled="true"], .vo-org-face, svg, .is-ahead') || ![...n.childNodes].some(t => t.nodeType === 3 && t.data.trim())) continue;
        const cs = getComputedStyle(n); if (cs.visibility === 'hidden' || n.closest('.vo-visually-hidden')) continue;
        const bg = behind(n), size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700), r = ratio(over(rgba(cs.color), bg), bg);
        seen += 1;
        if (r < (large ? 3 : 4.5)) bad.push(r.toFixed(2) + ' ' + (n.className?.baseVal ?? n.className) + ' "' + n.textContent.trim().slice(0, 30) + '"');
    }
    return { seen, bad: [...new Set(bad)] };
}
function layout([scope, touch]) {
    const win = document.querySelector(scope), box = win.getBoundingClientRect(), out = { sideways: [], small: [], cut: [], nameless: [] };
    const scrolls = n => { for (let e = n.parentElement; e && win.contains(e); e = e.parentElement) { const s = getComputedStyle(e); if (/(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth) return true; } return false; };
    // (a line that ends in "..." is shortened on purpose: its own box must fit, what stands inside it need not)
    const dotted = n => { for (let e = n.parentElement; e && win.contains(e); e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX === 'hidden' && s.textOverflow === 'ellipsis') return true; } return false; };
    for (const n of win.querySelectorAll('*')) {
        const r = n.getBoundingClientRect();
        if (!r.width || !r.height || n.closest('svg, .vo-wf, .vo-visually-hidden') || getComputedStyle(n).visibility === 'hidden') continue;
        const cs = getComputedStyle(n), what = n.tagName.toLowerCase() + '.' + n.className + ' "' + (n.textContent || '').trim().slice(0, 24) + '"';
        if ((r.right > box.right + 1 || r.left < box.left - 1) && !scrolls(n) && !dotted(n)) out.sideways.push(what + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
        if (cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && !cs.webkitLineClamp.match(/\d/) && n.scrollWidth > n.clientWidth + 1 && n.children.length === 0) out.cut.push(what);
        if (n.matches('button, a[href]:not(.vo-org-text a), input, select, textarea, summary, [role="tab"], [role="option"]')) {
            // (a checkbox is pressed through its label)
            const target = n.matches('input[type="checkbox"], input[type="radio"]') ? n.closest('label').getBoundingClientRect() : r;
            if (touch && (target.height < 43.5 || target.width < 43.5)) out.small.push(what + ' ' + Math.round(target.width) + 'x' + Math.round(target.height));
        }
    }
    for (const k of Object.keys(out)) out[k] = [...new Set(out[k])].slice(0, 12);
    return out;
}
const wrong = [];
const fine = (found, where) => { for (const [k, v] of Object.entries(found)) wrong.push(...v.map(x => where + ', ' + k + ': ' + x)); };
const allFine = () => assert.deepEqual(wrong.splice(0), []);

try {
    let o = dayCompany(); const J = o.named; J.working.quiet_since = Date.now() - 40 * 60000; office = await startOffice(o, { fixtures: { '/api/office-config': LAYOUT } });
    const ROUTES = [['company', { tab: 'company' }], ['branch', { tab: 'branches', branch: 'LAB', part: 'people' }], ['chat', { tab: 'branches', branch: 'HQ', part: 'talk' }], ['notes', { tab: 'branches', branch: 'LAB', part: 'memory' }], ['recipes', { tab: 'branches', branch: 'LAB', part: 'playbooks' }], ['rules', { tab: 'branches', branch: 'LAB', part: 'rules' }],
        ['jobs', { tab: 'jobs' }], ['job-asks', { tab: 'jobs', job: J.asks.id }], ['job-stuck', { tab: 'jobs', job: J.stuck.id }], ['job-quiet', { tab: 'jobs', job: J.working.id }], ['story', { tab: 'jobs', job: J.done.id, section: 'story' }], ['new', { tab: 'jobs', compose: true }], ['inbox', { tab: 'inbox' }], ['talk', { tab: 'inbox', thread: J.direct.id }], ['edit', { tab: 'branches', branch: 'LAB', part: 'edit' }]];

    // ---------------------------------------------------------------- themes
    {
        let seen = 0; const bad = [];
        const { context, page, errors } = await openOffice(browser, office, { viewport: { width: 1200, height: 800 } });
        for (const preset of PRESETS) for (const theme of ['dark', 'light']) {
            await page.evaluate(([p, t]) => { document.documentElement.dataset.uiPreset = p; document.documentElement.dataset.uiTheme = t; }, [preset, theme]);
            for (const [name, route] of ROUTES) { await openCompany(page, route); const r = await page.evaluate(contrast, '.vo-org-window'); seen += r.seen; bad.push(...r.bad.map(b => preset + ' ' + theme + ' ' + name + ' ' + b)); }
            await openCompany(page, ROUTES[7][1]); await shot(page, 'theme-' + preset + '-' + theme);
            await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('.vo-org-invites li'); const s = await page.evaluate(contrast, '.vo-org-settings'); seen += s.seen; bad.push(...s.bad.map(b => preset + ' ' + theme + ' settings ' + b)); await page.evaluate(() => toggleMainMenu());
        }
        assert.deepEqual(bad.slice(0, 40), []); assert.deepEqual(errors, []); await context.close();
        pass(PRESETS.length + ' presets, dark and light: ' + seen + ' texts measured on what is behind them, all readable');
    }

    // ---------------------------------------------------------------- phone, desktop, zoom
    for (const [name, opts, touch] of [['phone', { viewport: { width: 390, height: 844 }, phone: true }, true], ['small-phone', { viewport: { width: 320, height: 640 }, phone: true }, true], ['desktop', { viewport: { width: 1440, height: 900 } }, false], ['zoom', { viewport: { width: 1280, height: 800 }, zoom: 2 }, false]]) {
        const { context, page, errors } = await openOffice(browser, office, opts);
        for (const [route, r] of ROUTES) {
            await openCompany(page, r); fine(await page.evaluate(layout, ['.vo-org-window', touch]), name + ' ' + route);
            if (name !== 'small-phone') await shot(page, name + '-' + route);
        }
        for (const [what, id] of [['asks', J.asks.id], ['stuck', J.stuck.id], ['done', J.done.id], ['quiet', J.working.id]]) {
            await openCompany(page, { tab: 'jobs', job: id }); await page.evaluate(() => { document.querySelector('.vo-org-job').scrollTop = 0; });
            const low = await page.$$eval('.vo-org-fact', n => Math.max(...n.map(x => x.getBoundingClientRect().bottom))), room = await page.evaluate(() => innerHeight);
            if (name === 'phone' || name === 'desktop') { if (low > room) wrong.push(name + ' ' + what + ': the four answers end at ' + Math.round(low) + ' of ' + room); }
        }
        await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('.vo-org-invites li'); await page.waitForTimeout(200);
        fine(await page.evaluate(layout, ['.vo-org-settings', touch]), name + ' settings'); await shot(page, name + '-settings');
        assert.deepEqual(errors, []); await context.close();
    }
    allFine();
    pass('phone 390 and 320 px, desktop and 200% zoom: nothing runs out sideways or is cut, fingers have 44 px, who / why / waiting on / next without scrolling');

    // ---------------------------------------------------------------- keyboard only
    {
        const { context, page, errors } = await openOffice(browser, office);
        const focus = () => page.evaluate(() => { const a = document.activeElement, cs = getComputedStyle(a); return { text: (a.getAttribute('aria-label') || a.textContent || a.value || '').trim().slice(0, 60), tag: a.tagName, role: a.getAttribute('role'), ring: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow !== 'none', inside: !!a.closest('.vo-org-window'), seen: (() => { const r = a.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; })() }; });
        await page.focus('[data-vo-org-open="dock"]'); await page.keyboard.press('Enter'); await page.waitForSelector('.vo-org-window'); await settle(page);
        assert.equal((await focus()).role, 'tab', 'the window takes the focus');
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); assert.match((await focus()).text, /^Jobs/); await page.waitForSelector('.vo-org-side:visible button:has-text("Ask for something")'); await settle(page);
        // every stop of a whole round is visible, shows its focus, and has a name
        for (const route of [{ tab: 'jobs', job: J.asks.id }, { tab: 'branches', branch: 'LAB', part: 'rules' }, { tab: 'inbox' }, { tab: 'company' }]) {
            await openCompany(page, route); await page.focus('.vo-org-tabs [aria-selected="true"]');
            for (let i = 0; i < 45; i += 1) {
                await page.keyboard.press('Tab'); const f = await focus();
                if (!f.inside) break;
                assert.ok(f.ring && f.seen && (f.text || /INPUT|TEXTAREA|SELECT/.test(f.tag)), JSON.stringify(route) + ' stop ' + i + ': ' + JSON.stringify(f));
            }
        }
        // a job asked for with the keyboard alone
        await openCompany(page, { tab: 'jobs' }); await page.focus('.vo-org-side:visible button:has-text("Ask for something")'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.activeElement.closest('.vo-org-new')); await page.keyboard.type('Ask with the keyboard'); await page.keyboard.press('Tab'); await page.keyboard.type('Gam'); await page.keyboard.press('ArrowDown');
        assert.ok(await page.evaluate(() => { const a = document.activeElement, row = document.getElementById(a.getAttribute('aria-activedescendant')); return a.getAttribute('aria-expanded') === 'true' && row.getAttribute('aria-selected') === 'true' && row.textContent.includes('Gamma'); }));
        await page.keyboard.press('Enter'); await page.focus('.vo-org-new button[type=submit]'); await page.keyboard.press('Enter'); await page.waitForSelector('.vo-org-job .vo-org-title:has-text("Ask with the keyboard")');
        // the menu of a job: Escape closes only the menu
        await page.focus('.vo-org-job summary'); await page.keyboard.press('Enter'); await page.waitForSelector('.vo-org-more-list button:visible'); await page.keyboard.press('Tab'); await page.keyboard.press('Escape');
        assert.ok(await page.isVisible('.vo-org-window')); assert.equal((await focus()).tag, 'SUMMARY');
        await page.keyboard.press('Escape'); assert.ok(!(await page.evaluate(() => VOOrg.isOpen))); assert.match((await focus()).text, /^Company/, 'back on the button that opened it');
        await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('o'); await page.waitForFunction(() => VOOrg.isOpen); await page.keyboard.press('o'); assert.ok(!(await page.evaluate(() => VOOrg.isOpen)));
        await page.focus('#vo-find-agent'); await page.keyboard.type('o'); assert.ok(!(await page.evaluate(() => VOOrg.isOpen)), 'an o in a text is an o');
        assert.deepEqual(errors, []);
        pass('keyboard only: in, around, through a form, a picker and a menu, and out again; the focus always shows');

        // ------------------------------------------------------------ names and roles, from Chrome's own accessibility tree
        const cdp = await context.newCDPSession(page); let named = 0;
        for (const [name, route] of ROUTES) {
            await openCompany(page, route);
            const { nodes } = await cdp.send('Accessibility.getFullAXTree'), byId = new Map(nodes.map(n => [n.nodeId, n])), inside = n => { for (let p = n; p; p = byId.get(p.parentId)) if (p.role?.value === 'dialog' && /^company$/i.test(p.name?.value)) return true; return false; };
            const mine = nodes.filter(n => !n.ignored && inside(n)), roles = new Set(mine.map(n => n.role.value));
            for (const n of mine.filter(x => ['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'tab', 'slider', 'spinbutton', 'tablist', 'log', 'listbox'].includes(x.role.value))) { assert.ok(n.name?.value?.trim(), name + ': no name for a ' + n.role.value + ' ' + JSON.stringify(n.properties?.slice(0, 3))); named += 1; }
            assert.ok(roles.has('tab') && roles.has('tabpanel') && roles.has('heading'), name + ' ' + [...roles]);
        }
        await context.close();
        pass('a screen reader: ' + named + ' controls, each with a name; tabs, panels, headings, the conversation as a log');
    }

    // ---------------------------------------------------------------- another language
    {
        const { context, page, errors } = await openOffice(browser, office, { context: {} });
        await page.route('**/locales/de.json*', async route => {
            const { default: words } = await import('../app/org/text.js'); const all = Object.fromEntries(Object.values(words).map(v => [v, '[' + v + ']']));
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(all) });
        });
        await openCompany(page, { tab: 'jobs', job: J.asks.id }); await page.fill('.vo-org-composer textarea:visible', 'Mein Entwurf'); await page.evaluate(() => { window.__t = document.activeElement; });
        await page.evaluate(() => VOI18n.setLanguage('de')); await page.waitForFunction(() => document.documentElement.lang === 'de'); await page.waitForTimeout(400); await shot(page, 'language');
        const plain = await page.evaluate(() => { const own = /^(Find a new supplier for flour|Beta|Gamma|Alpha|Delta|Echo|Fox|Headquarters|Research Lab|Print and Publishing)/, out = []; for (const n of document.querySelectorAll('.vo-org-window *')) { if (!n.getClientRects().length || n.children.length || !n.textContent.trim() || n.closest('svg, .vo-org-face, .vo-org-text, .vo-org-fact-note, time, .vo-org-tab-text ~ .vo-org-count, .vo-org-row-top, .vo-org-meta, option, .vo-org-know')) continue; const t = n.textContent.trim(); if (!t.startsWith('[') && !own.test(t) && /\p{L}{3}/u.test(t)) out.push(n.className + ': ' + t); } return out; });
        assert.deepEqual(plain.filter(t => !J.asks.title.includes(t.split(': ')[1]) && !t.includes('May I order')), []);
        assert.deepEqual(await page.evaluate(() => [window.__t.isConnected, window.__t.value, document.activeElement === window.__t]), [true, 'Mein Entwurf', true]);
        assert.ok((await page.innerText('.vo-org-job')).includes('May I order a sample from two suppliers?'), 'what an agent wrote is not translated');
        await openCompany(page, { tab: 'company' }); assert.match(await page.innerText('.vo-org-mood'), /^\[/); await page.evaluate(() => VOI18n.setLanguage('en')); await page.waitForFunction(() => document.documentElement.lang === 'en'); await page.waitForTimeout(200); assert.match(await page.innerText('.vo-org-mood'), /^\d+ things? need/);
        assert.deepEqual(errors, []); await context.close();
        pass('another language: every label changes in place and back, names and what people wrote stay');
    }
    await office.close();

    // ---------------------------------------------------------------- 200 agents, 40 branches, 5,000 jobs
    {
        o = bigCompany(); office = await startOffice(o);
        const { context, page, errors } = await openOffice(browser, office);
        const open = await page.evaluate(async () => { const t = performance.now(); VOOrg.open({ tab: 'company' }); while (!document.querySelector('.vo-org-branch')) await new Promise(r => setTimeout(r, 10)); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))); return performance.now() - t; });
        assert.ok(open < 4000, 'open in ' + Math.round(open) + ' ms'); await settle(page); await shot(page, 'big-company');
        assert.equal(await page.locator('.vo-org-branches > li').count(), 40); fine(await page.evaluate(layout, ['.vo-org-window', false]), 'big company');
        await openCompany(page, { tab: 'jobs' }); await page.click('.vo-org-filter:has-text("All")'); await page.waitForSelector('.vo-org-total:has-text("50 of 5,000")');
        for (let i = 2; i <= 5; i += 1) { await page.click('button:has-text("Show more"):visible'); await page.waitForSelector('.vo-org-total:has-text("' + i * 50 + ' of 5,000")'); }
        const numbers = await page.$$eval('.vo-org-side .vo-org-rows .vo-org-row-top .vo-org-meta', n => n.filter(x => x.getClientRects().length || true).map(x => Number(x.textContent.slice(1)))); assert.deepEqual(numbers, Array.from({ length: 250 }, (_, i) => 5000 - i), 'each once, newest first');
        fine(await page.evaluate(layout, ['.vo-org-window', false]), 'big jobs');
        // a busy hour: 200 changes while a list of 250 is open
        const work = await page.evaluate(() => { window.__long = []; new PerformanceObserver(l => l.getEntries().forEach(e => window.__long.push(e.duration))).observe({ entryTypes: ['longtask'] }); window.__rows = [...document.querySelectorAll('.vo-org-side .vo-org-row')]; return window.__rows.length; });
        const list = [...o.jobs.values()].slice(-200); for (const j of list) { if (j.state === 'working') o.move(j, 'done', PERSON, { result: 'R' }); else if (j.state === 'accepted') o.move(j, 'working', PERSON); }
        await page.waitForTimeout(3000); const busy = await page.evaluate(() => ({ kept: window.__rows.every(r => r.isConnected), long: window.__long.reduce((a, b) => a + b, 0), worst: Math.max(0, ...window.__long) }));
        assert.ok(busy.kept, 'no row was built again'); assert.ok(busy.long < 2500, 'blocked for ' + Math.round(busy.long) + ' ms in all, ' + Math.round(busy.worst) + ' at once'); assert.equal(work, 250);
        await page.fill('.vo-org-side input[type=search]:visible', 'number 4321'); await page.waitForSelector('.vo-org-row:has-text("Job number 4321")'); await page.waitForFunction(() => document.querySelectorAll('.vo-org-side .vo-org-list .vo-org-row').length === 1);
        await openCompany(page, { tab: 'jobs', compose: true }); await page.fill('.vo-org-new [role=combobox]', 'Hohenz'); await page.waitForSelector('.vo-org-pick-row:has-text("Maximiliane")'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
        await openCompany(page, { tab: 'branches', branch: 'b0', part: 'people' }); fine(await page.evaluate(layout, ['.vo-org-window', false]), 'long names'); await shot(page, 'long-names');
        await openCompany(page, { tab: 'jobs', job: 'job_big' + String(4851).padStart(6, '0') }); fine(await page.evaluate(layout, ['.vo-org-window', false]), 'long title'); await shot(page, 'long-title');
        await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForFunction(() => document.querySelectorAll('.vo-org-invites li').length === 200);
        assert.deepEqual(errors, []); await context.close();
        const phone = await openOffice(browser, office, { viewport: { width: 390, height: 844 }, phone: true });
        for (const r of [{ tab: 'company' }, { tab: 'branches', branch: 'b0', part: 'people' }, { tab: 'jobs', job: 'job_big' + String(4851).padStart(6, '0') }]) { await openCompany(phone.page, r); fine(await phone.page.evaluate(layout, ['.vo-org-window', true]), 'big on a phone ' + JSON.stringify(r)); }
        allFine(); await shot(phone.page, 'phone-long-title'); assert.deepEqual(phone.errors, []); await phone.context.close();
        pass('200 agents, 40 branches, 5,000 jobs, long names: open in ' + Math.round(open) + ' ms, 50 at a time, ' + Math.round(busy.long) + ' ms of work for a burst of changes, no row rebuilt');
    }
} finally { await browser.close(); await office?.close(); }
done('organization look');
