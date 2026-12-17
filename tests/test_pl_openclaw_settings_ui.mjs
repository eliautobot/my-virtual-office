// Hermetic browser regression: typed drafts, review, gateway readback and responsive rendering.
// Optional OPENCLAW_SCHEMA_FIXTURE is a static config.schema response (not a config snapshot).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ORIGIN, skip, loadPlaywright, findChrome } from './test_v10_studio_lib.mjs';
import { menuCall } from '../app/provider-layer/server/providers/openclaw/menu.js';

const pw = loadPlaywright(), chrome = findChrome();
if (!pw || !chrome) skip('test_pl_openclaw_settings_ui', 'playwright-core and Chrome required');
const obj = properties => ({ type: 'object', properties });
const demo = {
  schema: obj({
    agents: obj({ defaults: obj({ timeoutSeconds: { type: 'integer', minimum: 1 }, fastModeDefault: { anyOf: [{ type: 'boolean' }, { const: 'auto' }, { const: 'ultrafast' }] },
      model: { anyOf: [{ type: 'string' }, obj({ primary: { type: 'string' }, fallbacks: { type: 'array', items: { type: 'string' } } })] } }) }),
    browser: obj({ enabled: { type: 'boolean' } }),
    gateway: obj({ auth: obj({ token: { type: 'string' } }) }),
    env: obj({ vars: { type: 'object', additionalProperties: { type: 'string' } } }),
  }), uiHints: { 'gateway.auth.token': { sensitive: true, label: 'Gateway token' }, gateway: { label: 'Gateway' } },
};
const languages = ['es', 'pt-BR', 'zh-Hans', 'ja', 'hi', 'de', 'ko', 'ru', 'fr', 'id', 'th'];
const schema = process.env.OPENCLAW_SCHEMA_FIXTURE ? JSON.parse(fs.readFileSync(process.env.OPENCLAW_SCHEMA_FIXTURE, 'utf8')) : demo;
const config = { gateway: { auth: { token: 'secret-fixture' } }, agents: { defaults: { timeoutSeconds: 30, fastModeDefault: 'auto',
  model: { primary: 'vendor/key', fallbacks: ['other/one', 'other/two'] } } }, browser: { enabled: false } };
const link = { hello: {}, async request(m) { return m === 'config.schema' ? schema : { config, hash: 'h1', valid: true }; } };
const payload = JSON.stringify({ outline: await menuCall(link, 'settings.outline'), cfg: await menuCall(link, 'config.get') });
assert.ok(!payload.includes('secret-fixture'));
const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
  + ['ui-tokens', 'style', 'ui-modern', 'ui-themes', 'pl/css/agent-providers', 'pl/css/pl-office', 'pl/css/oc-office', 'pl/css/oc-settings']
    .map(f => '<link rel="stylesheet" href="/' + f + '.css">').join('')
  + '<body><div class="ap-back" style="display:block;position:static;height:100vh"><div class="ap-pane oc-console" style="height:100%"><div class="ap-tabs">Provider</div><div class="ap-tabbody" id="mount"></div></div></div>'
  + '<script src="/vo-i18n.js"></script><script type="module" src="/test.js"></script>';
const script = [
  "import { render } from '/pl/js/ui/providers/openclaw.js';",
  "const { outline, cfg } = await (await fetch('/fixture')).json();",
  "window.calls = []; window.confirms = []; window.mode = 'cancel';",
  "window.mountSettings = (access, scopes = ['operator.admin']) => render('settings', document.querySelector('#mount'), {",
  "  access, gateway: { scopes, available: ['config.get', 'config.schema', 'config.patch', 'config.schema.lookup'] }, confirm: async x => (confirms.push(x), mode !== 'cancel'),",
  "  call: async (method, params) => {",
  "    calls.push({ method, params });",
  "    if (method === 'settings.outline') return outline;",
  "    if (method === 'config.get') return structuredClone(cfg);",
  "    if (method === 'config.schema.lookup') return { reloadKind: params.path === 'gateway.auth.token' ? 'restart' : 'hot' };",
  "    if (method === 'config.patch') {",
  "      if (mode === 'stale') throw new Error('Settings changed elsewhere.');",
  "      if (mode === 'drop') throw new Error('Connection lost');",
  "      cfg.hash = 'h2'; cfg.config.browser.enabled = true;",
  "      return { ok: true, hash: mode === 'mismatch' ? 'h3' : 'h2' };",
  "    }",
  "    throw new Error('Unexpected method');",
  "  }",
  "});",
  "await mountSettings('full');",
].join('\n');
const browser = await pw.chromium.launch({ executablePath: chrome, headless: true, args: ['--disable-background-networking'] });
try {
  for (const width of [1200, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 810 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const u = new URL(route.request().url()), name = u.pathname;
      if (u.origin !== ORIGIN) return route.abort();
      if (name === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (languages.some(lang => name === '/locales/' + lang + '.json') || name === '/vo-i18n.js') {
        return route.fulfill({ path: path.join(APP, name) });
      }
      if (name === '/fixture') return route.fulfill({ contentType: 'application/json', body: payload });
      if (name === '/test.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (name.startsWith('/pl/') || /^\/[\w-]+\.css$/.test(name)) {
        const file = path.join(APP, name.replace(/^\/pl\//, 'provider-layer/client/'));
        if (!file.startsWith(APP + path.sep) || !fs.existsSync(file)) return route.abort();
        return route.fulfill({ body: fs.readFileSync(file), contentType: name.endsWith('css') ? 'text/css' : 'text/javascript' });
      }
      return route.abort();
    });
    await page.goto(ORIGIN);
    const q = sel => page.locator(sel);
    const action = a => q('[data-action="' + a + '"]');
    const field = key => q('[data-field="' + key + '"]');
    const input = key => field(key).locator('[data-control]');
    const search = q('[type="search"]');
    const writes = () => page.evaluate(() => calls.filter(c => c.method === 'config.patch'));
    const fits = async () => assert.ok(await q('.oc-settings').evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
    const idle = () => q('.oc-settings[aria-busy=false]').waitFor();
    await idle();
    await fits();
    assert.ok(!await q('.ocs-header').isVisible());
    assert.equal(await q('.ocs-sections').isVisible(), width < 650);
    assert.deepEqual(await page.evaluate(() => calls.map(c => c.method)), ['settings.outline', 'config.get']);
    if (process.env.OC_TEST_SHOTS) await page.screenshot({ path: process.env.OC_TEST_SHOTS + '/settings-' + width + '.png' });
    // Exercise every category's controls, including the compact picker and a second theme.
    const broken = await page.evaluate(() => {
      const root = document.querySelector('.oc-settings');
      const picker = root.querySelector('.ocs-sections');
      const links = [...root.querySelectorAll('nav [data-section]')];
      document.documentElement.dataset.uiTheme = 'light';
      const visit = b => {
        if (picker.offsetWidth) {
          picker.value = b.dataset.section;
          picker.dispatchEvent(new Event('change', { bubbles: true }));
        } else b.click();
        return !root.querySelector('.ocs-item') || root.scrollWidth > root.clientWidth + 1;
      };
      const failures = links.filter(visit).map(b => b.dataset.section);
      document.documentElement.dataset.uiTheme = 'dark';
      visit(links[0]);
      return failures;
    });
    assert.deepEqual(broken, [], 'all schema sections render without overflow');
    const timeout = 'agents.defaults.timeoutSeconds', fast = 'agents.defaults.fastModeDefault', fallback = 'agents.defaults.model.fallbacks';
    if (!process.env.OPENCLAW_SCHEMA_FIXTURE) {
      for (const lang of languages) {
        const title = JSON.parse(fs.readFileSync(path.join(APP, 'locales', lang + '.json'), 'utf8'))['Timeout Seconds'];
        await page.evaluate(code => VOI18n.setLanguage(code), lang);
        for (const term of [lang === 'es' ? 'tiempo de espera' : title, timeout]) {
          await search.fill(term);
          await field(timeout).waitFor();
          assert.equal(await field(timeout).locator('strong').innerText(), title);
          assert.equal(await input(timeout).inputValue(), '30');
          await fits();
        }
        await search.fill('');
        await input(fast).waitFor();
      }
      await page.evaluate(() => VOI18n.setLanguage('en'));
      assert.deepEqual(await writes(), []);
    }
    await input(timeout).fill('-2');
    assert.ok(await action('review').isDisabled()); assert.ok(await field(timeout).locator('.ocs-error').textContent());
    await input(timeout).fill('45');
    await input(fast).selectOption({ label: 'false' });
    await input('browser.enabled').check();
    await input(fallback).fill('other/one');
    await search.fill('gateway.auth.token');
    await input('gateway.auth.token').fill('replacement-fixture');
    assert.ok(!await page.evaluate(() => document.body.innerHTML.includes('replacement-fixture')));
    await fits();
    await action('changed').click(); assert.equal(await q('.ocs-item').count(), 5);
    await action('review').click(); await idle();
    assert.equal((await writes()).length, 0, 'confirmation cancelled');
    const preview = await page.evaluate(() => confirms.at(-1));
    assert.ok(!JSON.stringify(preview).includes('replacement-fixture'));
    assert.ok(preview.rows.find(r => r.label === 'gateway.auth.token').restart);
    await page.evaluate(() => { window.mode = 'save'; });
    await action('review').click(); await idle();
    assert.match(await q('.ocs-message').textContent(), /verified/);
    const [{ params }] = await writes();
    assert.equal(params.baseHash, 'h1'); assert.deepEqual(params.replacePaths, [fallback]);
    const patch = JSON.parse(params.raw);
    assert.deepEqual(patch.agents.defaults, { timeoutSeconds: 45, fastModeDefault: false, model: { fallbacks: ['other/one'] } });
    assert.equal(patch.gateway.auth.token, 'replacement-fixture'); assert.equal(patch.browser.enabled, true);
    assert.equal(await action('review').isVisible(), false);
    await search.fill('env.vars');
    await field('env.vars').locator('[data-key]').fill('TEST_ONE');
    await field('env.vars').locator('button[data-action=add]').click();
    assert.equal(await input('env.vars.TEST_ONE').getAttribute('type'), 'password');
    await search.fill('');
    await field(timeout).locator('[data-action=reset]').click();
    await field(timeout).locator('[data-action=undo]').click();
    assert.equal(await action('review').isVisible(), false);
    for (const mode of ['stale', 'drop', 'mismatch']) {
      await page.evaluate(m => { window.mode = m; }, mode);
      await input(timeout).fill('72');
      const before = (await writes()).length;
      await action('review').click(); await idle();
      assert.equal((await writes()).length, before + 1, 'no replay');
      assert.equal(await q('.oc-settings').getAttribute('data-dirty'), 'true');
      assert.ok(await action('review').isDisabled()); assert.match(await q('.ocs-message').textContent(), /reload/i);
      await q('.oc-refresh').click(); await idle(); assert.equal(await q('.oc-settings').getAttribute('data-dirty'), 'false');
    }
    await page.evaluate(() => mountSettings('full', ['operator.read']));
    assert.ok(await input(timeout).isDisabled());
    const callsBefore = await page.evaluate(() => calls.length);
    await page.evaluate(() => mountSettings('chat'));
    assert.match(await q('.ocs-notice').textContent(), /Chat only/);
    assert.equal(await page.evaluate(() => calls.length), callsBefore);
    assert.deepEqual(errors, []);
    console.log('PASS gateway settings browser', width, Object.keys(schema.schema.properties).length, 'schema sections');
    await page.close();
  }
} finally { await browser.close(); }
