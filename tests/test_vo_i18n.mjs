// Hermetic UI language checks. Fixture routes refuse writes and real connections.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, launch, openPage, reporter } from './test_v10_ui_lib.mjs';

const name = 'test_vo_i18n';
const r = reporter();
const es = JSON.parse(fs.readFileSync(path.join(APP, 'locales/es.json'), 'utf8'));
const packs = { es };
const regions = {
    es: 'es-MX', 'pt-BR': 'pt-BR', 'zh-Hans': 'zh-CN', ja: 'ja-JP', hi: 'hi-IN',
    de: 'de-AT', ko: 'ko-KR', ru: 'ru-RU', fr: 'fr-CA', id: 'id-ID', th: 'th-TH',
};
for (const lang of Object.keys(regions)) {
    const pack = packs[lang] ??= JSON.parse(fs.readFileSync(path.join(APP, 'locales', lang + '.json'), 'utf8'));
    for (const key of Object.keys(es)) assert.ok(Object.hasOwn(pack, key), lang + ' missing: ' + key);
    for (const [key, value] of Object.entries(pack)) {
        assert.ok(key.trim() && typeof value === 'string' && value.trim());
        const vars = s => (s.match(/\{\w+\}/g) || []).sort();
        assert.deepEqual(vars(key), vars(value), lang + ': ' + key);
        const syntax = /--[a-z][a-z0-9-]+|<[a-zA-Z_-]+>|\b(?:agentTurn|systemEvent|allowFrom|openclaw config get|codex mcp add|RESET|[A-Z]{2,}_[A-Z_]{2,})\b/g;
        for (const literal of key.match(syntax) || []) {
            assert.ok(value.includes(literal), lang + ' lost ' + literal + ' in: ' + key);
        }
    }
}
r.pass('all translations preserve their named placeholders');
const browser = await launch(name);
const uiLanguage = (page, lang) => page.waitForFunction(v => document.documentElement.lang === v, lang);
const spanish = () => Object.defineProperty(navigator, 'languages', { value: ['es-MX', 'en'] });
const settings = ['General', 'Themes', 'Office life', 'Organization', 'Voice', 'Sound', 'Apps', 'Connections', 'Usage', 'Integrations', 'Security', 'Data', 'Help'];
const labels = ['Agent Studio', 'Edit office', 'Projects', 'Meetings'];
const day = new Date().toISOString().slice(0, 10);
const fixtures = { '/api/office-life/state': { ok: true, seq: 1, day, tz: 'UTC',
    settings: { enabled: true, calm: false, timeZone: 'UTC', features: {} },
    open: { needs: [], interns: {}, moods: {} }, today: { birthdays: [], cake: false }, paper: { day, ready: false } } };
try {
    for (const [lang, pack] of Object.entries(packs)) for (const phone of [false, true]) {
        const { page, context, errors, blocked } = await openPage(browser, {
            phone, fixtures, viewport: { width: phone ? 390 : 1360, height: 844 },
        });
        page.setDefaultTimeout(6000);
        await page.evaluate(() => toggleMainMenu());
        await page.waitForTimeout(500);
        const select = page.locator('#mm-language');
        const dirty = () => page.locator('#main-menu-panel').evaluate(el => el.classList.contains('ui-settings-dirty'));
        assert.equal(await select.inputValue(), 'auto');
        const buttons = page.locator('#btn-agent-settings,#btn-edit-office,#btn-projects,#btn-meetings');
        const switchTo = async lang => {
            await select.selectOption(lang);
            await uiLanguage(page, lang);
        };
        await switchTo(lang);
        assert.deepEqual(await select.locator('option').evaluateAll(options => options.map(o => o.value)),
            ['auto', 'en', ...Object.keys(packs)]);
        assert.ok(await select.locator('option[lang]').evaluateAll(options => options.every(o =>
            o.getAttribute('lang') === o.value && !o.translate && o.textContent.trim())));
        assert.equal(await dirty(), false);
        assert.ok((await page.locator('label[for=mm-language]').innerText()).includes(pack['Interface language']));
        assert.deepEqual(await buttons.allTextContents().then(a => a.map(v => v.trim())), labels.map(k => pack[k]));
        const tabs = page.locator('#main-menu-panel .settings-nav button');
        assert.deepEqual(await tabs.allTextContents(), settings.map(k => pack[k] || k));
        for (let i = 0; i < settings.length; i++) {
            await tabs.nth(i).click();
            await page.waitForTimeout(65);
            const over = await page.evaluate(() => {
                const all = document.querySelectorAll('#main-menu-panel .settings-content,#main-menu-panel .main-menu-body,#main-menu-panel .mm-section,' +
                    '#ui-theme-suite .theme-card-state,#voAppsSettings .vo-apps-card .vo-btn,#voVoiceSettings .kv > span');
                return [...all].filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 3).map(e => e.className);
            });
            assert.deepEqual(over, [], settings[i]);
            if (settings[i] === 'Themes') assert.ok((await page.locator('#ui-theme-suite').innerText()).includes(pack.Appearance));
            if (settings[i] === 'Office life') {
                await page.waitForSelector('#voLifeSettings .vo-ls-toggle');
                assert.ok((await page.locator('#voLifeSettings').textContent()).includes(pack['Calm mode']));
            }
        }
        await tabs.first().click();
        const user = page.locator('#mm-office-name');
        await user.fill('Projects');
        assert.equal(await dirty(), true);
        assert.equal(await page.locator('.mm-save-all').textContent(), pack['Save changes']);
        await switchTo('en');
        assert.deepEqual(await tabs.allTextContents(), settings);
        assert.deepEqual(await buttons.allTextContents().then(a => a.map(v => v.trim())), labels);
        assert.equal(await user.inputValue(), 'Projects');
        assert.equal(await dirty(), true);
        await switchTo(lang);
        assert.equal(await user.inputValue(), 'Projects');
        assert.equal(await dirty(), true);
        assert.deepEqual(blocked, []);
        assert.deepEqual(errors, []);
        await context.close();
        r.pass(lang + ' ' + (phone ? 'phone' : 'desktop') + ': all twelve tabs, translated controls, layout, no writes or lost drafts');
    }
    {
        const { page, context, errors } = await openPage(browser);
        const detect = async (tags, expected) => {
            await page.evaluate(list => {
                Object.defineProperty(navigator, 'languages', { configurable: true, value: list });
                window.dispatchEvent(new Event('languagechange'));
            }, tags);
            await uiLanguage(page, expected);
        };
        for (const [lang, tag] of Object.entries(regions)) {
            await detect(['xx', tag, 'en-US'], lang);
            assert.equal(await page.evaluate(() => VOI18n.preference), 'auto');
            await page.evaluate(code => VOI18n.setLanguage(code), lang);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await uiLanguage(page, lang);
            assert.equal(await page.evaluate(() => VOI18n.preference), lang);
            await page.evaluate(() => VOI18n.setLanguage('auto'));
        }
        await detect(['in-ID'], 'id'); // Legacy Indonesian language tag.
        await detect(['ru-Latn', 'de-CH'], 'de');
        await detect(['zh-SG'], 'zh-Hans');
        await detect(['zh-TW', 'ja-JP'], 'ja');
        await detect(['zh-Hant', 'hi-Latn', 'en-US'], 'en');
        assert.deepEqual(errors, []);
        await context.close();
        r.pass('regional language matching, script fallback, browser language changes and saved overrides');
    }
    {
        const { page, context, errors } = await openPage(browser, { init: spanish });
        await uiLanguage(page, 'es');
        assert.equal(await page.evaluate(() => VOI18n.preference), 'auto');
        await page.evaluate(() => {
            const box = document.body.appendChild(document.createElement('aside'));
            box.id = 'i18n-test';
            box.innerHTML = '<b data-i18n>Save</b><p>Save</p><span class="cw-msg">Save</span><code data-i18n>Save</code><textarea>Save</textarea><div translate="no"><span data-i18n>Save</span></div><select><option data-i18n>Save</option><option data-i18n value="save">Save</option></select><span data-i18n>3 agents</span><span data-i18n-context="providers"><span data-i18n>Branches</span></span>';
        });
        const box = page.locator('#i18n-test');
        assert.deepEqual(await box.locator('b,p,.cw-msg,code,textarea,span,option').allTextContents(),
            [es.Save,'Save','Save','Save','Save','Save','Save',es.Save,'3 agentes','Ramas','Ramas']);
        assert.deepEqual(await box.locator('option').evaluateAll(els => els.map(e => e.value)), ['Save','save']);
        await box.locator('b').evaluate(node => { node.firstChild.data = 'Discard'; });
        assert.equal(await box.locator('b').textContent(), es.Discard);
        await page.evaluate(() => VOI18n.setLanguage('en'));
        assert.equal(await box.locator('b').textContent(), 'Discard');
        await page.reload({ waitUntil: 'domcontentloaded' });
        assert.equal(await page.evaluate(() => VOI18n.ready.then(() => VOI18n.preference)), 'en');
        const second = await context.newPage();
        await second.goto('http://office.test/login.html');
        await second.evaluate(() => VOI18n.setLanguage('es'));
        await uiLanguage(page, 'es');
        assert.equal(await second.locator('#submit').textContent(), es['Enter the office']);
        assert.deepEqual(errors, []);
        await context.close();
        r.pass('browser detection, user text, dynamic elements, explicit option values, reload, login and tab sync');
    }
    {
        const { page, context, errors } = await openPage(browser, { init: spanish, fixtures: { '/locales/es.json': { __status: 404 } } });
        await page.evaluate(() => VOI18n.ready);
        assert.equal(await page.evaluate(() => VOI18n.language), 'en');
        assert.equal(await page.locator('#mm-language-error').evaluate(e => e.hidden), false);
        let release;
        const wait = new Promise(resolve => { release = resolve; });
        await page.route('**/locales/es.json', async route => {
            await wait;
            await route.fulfill({ json: { Settings: '<b>not markup</b>' } });
        });
        await page.evaluate(() => { window.pending = VOI18n.setLanguage('es'); return VOI18n.setLanguage('en'); });
        release();
        await page.evaluate(() => window.pending);
        assert.equal(await page.evaluate(() => VOI18n.language), 'en');
        await page.evaluate(() => VOI18n.setLanguage('es'));
        assert.equal(await page.locator('[data-vo-open-settings]').first().getAttribute('aria-label'), '<b>not markup</b>');
        assert.equal(await page.locator('#btn-projects').textContent().then(s => s.trim()), 'Projects');
        assert.equal(await page.locator('#main-menu-panel b').filter({ hasText: 'not markup' }).count(), 0);
        assert.deepEqual(errors, []);
        await context.close();
        r.pass('missing pack, out-of-order loads, plain text only and per-key fallback');
    }
    for (const [lang, pack] of Object.entries(packs)) {
        const { page, context, errors, blocked } = await openPage(browser, {
            pagePath: '/setup.html', phone: true, viewport: { width: 390, height: 844 },
            fixtures: {
                '/vo-config': { office: { name: 'Settings' } },
                '/api/agents': { agents: [{ name: 'Office', id: 'test' }] },
                '/api/access/status': { protected: false, canManage: true },
            },
        });
        await page.waitForFunction(() => window.VOSetup?.prefill.ok);
        const titles = page.locator('h2.step-title');
        const english = await titles.allTextContents();
        assert.equal(english.length, 8);
        const before = await page.evaluate(() => VOSetup.buildPayload());
        await page.evaluate(code => VOI18n.setLanguage(code), lang);
        assert.deepEqual(await titles.allTextContents(), english.map(k => pack[k]));
        assert.equal(await page.locator('#s-name').inputValue(), 'Settings');
        assert.deepEqual(await page.evaluate(() => VOSetup.buildPayload()), before);
        await page.goto('http://office.test/login.html');
        await uiLanguage(page, lang);
        assert.equal(await page.locator('#submit').textContent(), pack['Enter the office']);
        assert.deepEqual(errors, []);
        assert.deepEqual(blocked, []);
        await context.close();
        r.pass(lang + ': all setup titles, payload integrity and login');
    }
    r.done(name);
} finally { await browser.close(); }
