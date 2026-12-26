// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Agent Studio > Brain in Chrome, desktop and phone: the default model and thinking level are chosen side by side and saved
// together, for every way a provider can keep them. Behind the page is the server's own class (server/agent-defaults.js) with
// made-up providers; the office's own Claude Code agents go through their route. Pictures: VO_DEFAULTS_SHOTS.
// Run: node tests/test_agent_defaults_ui.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, openStudio, fixtures, sleep } from './test_v10_studio_lib.mjs';
import { AgentDefaults } from '../app/provider-layer/server/agent-defaults.js';
import { BUILTIN_MANIFESTS } from '../app/provider-layer/server/providers/manifest.js';

const browser = await launch('test_agent_defaults_ui'), SHOTS = process.env.VO_DEFAULTS_SHOTS || '';
let passed = 0; const pass = name => { passed++; console.log('[PASS] ' + name); };
const copy = v => JSON.parse(JSON.stringify(v)), L = (...ids) => ids.map(id => ({ id, label: id }));
const LIST = { default: 'big', models: [{ id: 'big', label: 'Big model', effort: L('low', 'medium', 'high', 'xhigh'), effortDefault: 'medium' }, { id: 'small', label: 'Small model', effort: L('low', 'medium') }, { id: 'plain', label: 'Plain model' }] };
const P = { account: { id: 1, login: 'owner' } };

/** One made-up connection: kind, what its provider answers, who looks at it. */
function lab(kind, { got = null, list = LIST, config = { access: 'full' }, level = 'manage', reply = null } = {}) {
  const a = { id: 5, name: 'Alpha', nativeId: 'main', connectionId: 9, enabled: true, ext: {} }, c = { id: 9, kind, enabled: true, config, status: { state: 'connected' } }, saves = [];
  const d = new AgentDefaults({ agents: { get: () => a, canUse: () => true, level: () => level, setExt: (id, k, v) => { if (v) a.ext[k] = v; else delete a.ext[k]; } }, connections: { get: () => c, level: () => level },
    registry: { manifest: k => BUILTIN_MANIFESTS.find(m => m.id === k), implemented: () => true }, agentProviders: { params: (x, more = {}) => ({ config: x.config, ...more }), syncAfter() {}, async call(k, op, p) {
      if (op === 'models') return copy(list);
      if (op === 'defaults') return copy(got);
      saves.push(copy(p)); const r = reply && reply(p); if (r) return r;
      if (p.model !== undefined) { got.model = p.model; if (got.later) got.models = got.models.map(m => ({ id: m.id, label: m.label, ...(m.id === p.model ? { effort: L('low', 'max') } : {}) })); }
      if (p.effort !== undefined) got.effort = p.effort;
      return {};
    } } });
  return { a, got, saves, level, kind, read: () => d.read(P, 5), save: b => d.save(P, { ...b, agent: 5 }) };
}
let now = null;
const fx = fixtures(); fx['/api/agent-workspace/gamma'] = { ok: true, agent: {}, workspace: { settings: {} }, settings: { modelEditable: true }, score: {} };
fx['/api/agent-run-options'] = { ok: true, kind: 'claude-code', agent: 'gamma', model: '', effort: '', agentModel: '', canChange: true, models: [{ id: 'opus', label: 'Opus', isDefault: true, effort: L('low', 'high') }, { id: 'haiku', label: 'Haiku', effort: [] }] };
async function open(phone) {
  const run = await openStudio(browser, { phone, fx, writeReply: (p, body) => (p === '/api/agent-run-options' ? { body: Object.assign(fx['/api/agent-run-options'], { model: body.model, effort: body.effort }) } : null) });
  const plain = e => { throw Object.assign(new Error(JSON.stringify({ message: e.message, code: e.code })), {}); };
  await run.page.exposeFunction('labRead', () => now.read().catch(plain)); await run.page.exposeFunction('labSave', b => now.save(b).catch(plain));
  await run.page.evaluate(() => {
    const call = fn => (...a) => fn(...a).catch(e => { const m = /\{.*\}/s.exec(e.message); throw m ? Object.assign(new Error(JSON.parse(m[0]).message), { code: JSON.parse(m[0]).code }) : e; });
    const own = { studioFor: id => (id === 'alpha' ? { id: 5, level: 'manage', native: 'main', provider: { kind: window.labKind, connection: 'Lab', connectionId: 9 }, connection: async () => ({ id: 9, kind: window.labKind, level: 'manage', config: {}, status: { state: 'connected' } }),
      defaults: call(window.labRead), setDefaults: call(window.labSave), voice: async () => ({}), menu: async () => ({}) } : null) };
    window.voPL = Object.assign(window.voPL || {}, own); window.voPLReady = Promise.resolve();
  });
  return run;
}
const block = '.ah-page .ah-block:has(.ah-fields)', model = block + ' .ah-field:nth-child(1) select', effort = block + ' .ah-field:nth-child(2) select', save = block + ' button:has-text("Save defaults")';
async function show(page, l, id = 'alpha') {
  now = l; if (l) await page.evaluate(k => { window.labKind = k; }, l.kind);
  await page.evaluate(i => { VOAgentHub.open(agents.find(a => a.id === i), 'overview'); VOAgentHub.open(agents.find(a => a.id === i), 'brain'); }, id);
  await page.waitForFunction(() => { const p = document.querySelector('.ah-page'); return p && p.querySelectorAll('.ah-block').length >= 3 && !/Reading model/.test(p.textContent); });
}
const choices = (page, sel) => page.$$eval(sel + ' option', l => l.map(o => o.textContent)), value = (page, sel) => page.$eval(sel, n => n.value);
const text = page => page.$eval('.ah-page', n => n.innerText);
async function confirm(page, yes = true) {
  // (one dialog, by its own name: a second question may come right after it)
  await page.waitForSelector('.vo-dialog'); const box = page.locator('.vo-dialog[aria-labelledby="' + await page.getAttribute('.vo-dialog', 'aria-labelledby') + '"]'), said = await box.innerText();
  await box.locator('button', { hasText: yes ? 'Save defaults' : 'Cancel' }).click(); await box.waitFor({ state: 'detached' }); return said;
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await sleep(250); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
const saved = page => page.waitForFunction(s => { const b = document.querySelector(s.split(' button')[0]); return b && !document.querySelector('.vo-dialog'); }, save);

try {
  for (const phone of [false, true]) {
    const { page, context, errors } = await open(phone), at = phone ? 'phone' : 'desktop';
    page.setDefaultTimeout(8000);
    // ---- the provider keeps both
    let l = lab('openclaw', { got: { ...copy(LIST), model: null, fallback: 'big', inherit: true, effort: null, effortNow: 'medium' } });
    await show(page, l);
    assert.deepEqual(await choices(page, model), ['Use provider default: Big model', 'Big model', 'Small model', 'Plain model']);
    assert.deepEqual(await choices(page, effort), ['The model\'s own: Medium', 'Low', 'Medium', 'High', 'Extra high']);
    assert.ok(await page.isDisabled(save)); assert.match(await text(page), /In use now: Medium/); assert.match(await text(page), /also outside this office/);
    const size = await page.evaluate(s => { const p = document.querySelector('.ah-page'); return { wide: p.scrollWidth - p.clientWidth, h: [...document.querySelectorAll(s)].map(n => n.getBoundingClientRect().height) }; }, block + ' select');
    assert.ok(size.wide <= 1 && size.h.every(h => h >= 40), JSON.stringify(size));
    await page.selectOption(model, 'small'); assert.deepEqual(await choices(page, effort), ['The model\'s own level', 'Low', 'Medium']);
    await page.selectOption(model, 'big'); await page.selectOption(effort, 'high'); await shot(page, at + '-openclaw');
    await page.click(save); assert.match(await confirm(page, false), /Model: Provider default: Big model → Big model\s+Thinking level: The model's own level → High/); assert.equal(l.saves.length, 0); assert.equal(await value(page, effort), 'high', 'what was chosen stays');
    await page.click(save); await confirm(page); await page.waitForFunction(s => document.querySelector(s)?.disabled, block + ' button'); await sleep(80);
    assert.deepEqual([l.got.model, l.got.effort, await value(page, model), await value(page, effort)], ['big', 'high', 'big', 'high']);
    // (a level goes along to a model that has it, and is dropped, visibly, for one that has not)
    await page.selectOption(effort, 'low'); await page.selectOption(model, 'small'); assert.equal(await value(page, effort), 'low');
    await page.selectOption(model, 'plain'); assert.equal(await value(page, effort), ''); assert.ok(await page.isDisabled(effort)); assert.match(await text(page), /no thinking levels to choose from/);
    await page.click(save); await confirm(page); await sleep(150); assert.deepEqual([l.got.model, l.got.effort], ['plain', null]);
    // ---- changed elsewhere while the page was open: nothing is written over, the page shows what is true now
    await show(page, l); l.got.model = 'small'; l.got.effort = 'low'; await page.selectOption(model, 'big'); await page.click(save); await confirm(page);
    await page.waitForFunction(s => document.querySelector(s)?.value === 'small', model); assert.equal(l.got.model, 'small');
    // ---- a dear model asks once more
    let asked = 0; l = lab('hermes', { got: { ...copy(LIST), model: 'big', fallback: null, inherit: false, effort: 'low', effortNow: null }, reply: p => (p.model === 'small' && !p.confirm ? (asked++, { confirm: 'This model costs a lot.' }) : null) });
    await show(page, l); assert.ok(!(await choices(page, model)).some(t => /provider default/.test(t))); await page.selectOption(model, 'small'); await page.click(save); await confirm(page);
    await page.waitForSelector('.vo-dialog:has-text("This model costs a lot.")'); await confirm(page); await sleep(150); assert.deepEqual([asked, l.got.model], [1, 'small']);
    // ---- the office keeps it
    for (const kind of ['codex', 'claude-code', 'opencode', 'antigravity']) {
      l = lab(kind, { config: {} }); await show(page, l); assert.match(await text(page), /This office keeps these defaults/); await page.selectOption(effort, 'xhigh'); await page.click(save); await confirm(page); await sleep(150);
      assert.deepEqual(l.a.ext.defaults, { model: null, effort: 'xhigh' }, kind); assert.equal(await value(page, effort), 'xhigh');
    }
    // ---- a default that is gone, levels known only after the model, a preset's own level
    l.a.ext.defaults = { model: 'retired', effort: 'high' }; await show(page, l); assert.match(await text(page), /no longer offered/); await shot(page, at + '-gone');
    l = lab('letta', { got: { models: [{ id: 'one', label: 'one', effort: L('none', 'high') }, { id: 'two', label: 'two' }], model: 'one', inherit: false, effort: 'high', effortNow: null, later: true } });
    await show(page, l); assert.equal((await choices(page, effort))[1], 'Off'); await page.selectOption(model, 'two'); assert.match(await text(page), /Save the model first/); assert.ok(await page.isDisabled(effort));
    await page.click(save); await confirm(page); await page.waitForFunction(s => document.querySelector(s)?.textContent.includes('Max'), effort);
    l = lab('nanobot', { got: { models: [{ id: 'fast', label: 'Fast', effort: L('low', 'high'), effortSet: 'low' }, { id: 'deep', label: 'Deep', effort: L('low', 'high'), effortSet: 'high', fixed: true }], model: null, fallback: 'fast', inherit: true, officeModel: true, effort: 'low', effortNow: null } });
    await show(page, l); assert.equal(await value(page, effort), 'low'); await page.selectOption(model, 'deep'); assert.equal(await value(page, effort), 'high'); assert.ok(!(await choices(page, effort)).includes('The model\'s own level')); assert.match(await text(page), /belongs to the model preset/);
    l = lab('agent-zero', { config: { enhanced: 'on' }, list: { default: null, models: [{ id: 'p1', label: 'Deep' }] } }); await show(page, l); assert.match(await text(page), /a part of the model preset/); assert.ok(await page.isDisabled(effort));
    // ---- looking only
    for (const [kind, more, why] of [['openclaw', { config: { access: 'chat' }, got: { ...copy(LIST), model: 'big', effort: 'high' } }, /may only chat/], ['paperclip', { config: { access: 'chat' } }, /may only chat/], ['codex', { level: 'use' }, /Only a manager/], ['agent-zero', { config: {} }, /offers no models/]]) {
      await show(page, lab(kind, more)); assert.match(await text(page), why, kind); assert.equal(await page.locator('.ah-page select').count(), 0);
    }
    assert.match(await text(page), /Default model and thinking level/);
    pass(at + ': every provider\'s way: chosen side by side, saved together after one question, nothing lost or written over');

    // ---- the overview says it in one line; the office's own Claude Code agents
    now = lab('openclaw', { got: { ...copy(LIST), model: 'big', fallback: 'big', inherit: true, effort: 'high' } });
    await page.evaluate(() => { window.labKind = 'openclaw'; VOAgentHub.open(agents.find(a => a.id === 'alpha'), 'overview'); }); await page.waitForSelector('.ah-tile:has-text("Big model · High")');
    await page.evaluate(() => { agents.find(a => a.id === 'gamma').providerKind = 'claude-code'; }); Object.assign(fx['/api/agent-run-options'], { model: '', effort: '' });
    await show(page, null, 'gamma'); assert.deepEqual(await choices(page, model), ['Use provider default: Opus', 'Opus', 'Haiku']);
    await page.selectOption(model, 'opus'); await page.selectOption(effort, 'high'); await page.click(save); await confirm(page); await page.waitForFunction(s => document.querySelector(s)?.value === 'high', effort); await sleep(150);
    assert.deepEqual([fx['/api/agent-run-options'].model, fx['/api/agent-run-options'].effort], ['opus', 'high']);
    assert.deepEqual(errors, []);
    pass(at + ': the overview shows both in one line; the office\'s own Claude Code agents have the same two choices');
    await context.close();
  }
  console.log('ALL ' + passed + ' agent default CHECKS PASSED');
} finally { await browser.close(); }
