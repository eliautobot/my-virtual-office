// Branches: the window that makes and edits one, and the card in the dashboard (app/branch-window.js, window.officeBranches
// in app/game.js). Everybody shows what they run on and where they belong now; a choice that takes somebody out of another
// branch says so before it is saved; nothing is made or saved until the person says so; and an agent the saved layout does
// not hold yet keeps its branch.
import assert from 'node:assert/strict';
import { launch, openPage, reporter, FIXTURES } from './test_v10_ui_lib.mjs';

const NAME = 'test_branch_window';
const browser = await launch(NAME), r = reporter();
const layout = () => Object.assign(structuredClone(FIXTURES['/api/office-config']), {
    branches: [{ id: 'HQ', name: 'Headquarters', emoji: '⚡', theme: 'branch-gold' }, { id: 'LAB', name: 'Lab', emoji: '🧪', color: '#2e9e5b' }],
    agents: [{ id: 'alpha', statusKey: 'alpha', name: 'Alpha', branch: 'HQ' }, { id: 'away', name: 'Away', branch: 'LAB' }],
});
async function office(more = {}) {
    const o = await openPage(browser, { fixtures: { '/api/office-config': layout() }, ...more });
    o.saves = [];
    await o.page.route('**/api/office-config', route => {
        if (route.request().method() !== 'POST') return route.fallback();
        o.saves.push(JSON.parse(route.request().postData()));
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'X-VO-Rev': 'r' + o.saves.length }, body: JSON.stringify({ ok: true, rev: 'r' + o.saves.length }) });
    });
    o.saved = async test => { for (let i = 0; i < 60; i++) { const last = o.saves.at(-1); if (last && (!test || test(last))) return last; await o.page.waitForTimeout(100); } assert.fail('not saved: ' + JSON.stringify(o.saves.at(-1)?.branches)); };
    o.row = name => o.page.locator('.vo-bw-row', { has: o.page.locator('strong', { hasText: new RegExp('^' + name + '$') }) });
    o.look = name => o.row(name).evaluate(n => ({ on: n.querySelector('input').checked, provider: n.querySelector('.vo-bw-provider').textContent, place: n.querySelector('.vo-bw-place').textContent, kind: n.querySelector('.vo-bw-place').className.replace('vo-bw-place', '').trim() }));
    o.dialog = () => o.page.locator('#vo-branch-window');
    return o;
}
const branchOf = (config, id) => config.agents.find(a => a.id === id)?.branch;

try {
    {
        const o = await office(), p = o.page;
        await p.evaluate(() => branchEditPrompt('LAB'));
        assert.deepEqual(await o.look('Alpha'), { on: false, provider: 'OpenClaw', place: 'Headquarters', kind: '' });
        assert.deepEqual(await o.look('Beta'), { on: false, provider: 'Hermes', place: 'No branch yet', kind: '' });
        assert.equal((await o.look('Gamma')).provider, 'OpenCode');
        assert.equal(await o.dialog().locator('.vo-btn--primary').isDisabled(), true, 'nothing to save yet');
        r.pass('every row says what the agent runs on and where it belongs now');

        await o.row('Alpha').click(); await o.row('Beta').click();
        assert.deepEqual(await o.look('Alpha'), { on: true, provider: 'OpenClaw', place: 'Moves from Headquarters', kind: 'is-move' });
        assert.deepEqual(await o.look('Beta'), { on: true, provider: 'Hermes', place: 'Joins', kind: 'is-join' });
        assert.equal(await o.dialog().locator('.vo-bw-sum').textContent(), '1 joins, 1 moves here from another branch');
        await o.row('Alpha').click();
        assert.equal((await o.look('Alpha')).place, 'Headquarters', 'taken back');
        await o.row('Alpha').click();
        assert.equal(o.saves.length, 0);
        assert.equal(await p.evaluate(() => agents.find(a => a.id === 'alpha').branch), 'HQ', 'nobody moved before Save');
        r.pass('a choice that takes somebody out of another branch says so, and changes nothing yet');

        await o.dialog().locator('.vo-btn--primary').click();
        const c = await o.saved(x => branchOf(x, 'alpha') === 'LAB');
        assert.equal(branchOf(c, 'beta'), 'LAB', 'an agent without an entry in the layout gets one');
        assert.equal(branchOf(c, 'gamma'), undefined, 'somebody nobody touched does not');
        assert.equal(branchOf(c, 'away'), 'LAB', 'an agent that is away stays in its branch');
        assert.deepEqual(c.branches.map(b => b.id), ['HQ', 'LAB']);
        assert.equal(await o.dialog().count(), 0);
        await o.context.close();

        const again = await openPage(browser, { fixtures: { '/api/office-config': c } });
        assert.deepEqual(await again.page.evaluate(() => agents.map(a => a.id + ':' + a.branch).sort()), ['alpha:LAB', 'beta:LAB', 'gamma:UNASSIGNED']);
        assert.equal(await again.page.evaluate(() => agents.find(a => a.id === 'beta').name), 'Beta', 'the short entry hides nothing the provider says');
        await again.context.close();
        assert.deepEqual(o.errors.concat(again.errors), []);
        r.pass('saved, and still so after a reload, also for an agent the layout did not hold');
    }
    {
        const o = await office(), p = o.page;
        await p.evaluate(() => branchCreatePrompt());
        await p.fill('#vo-bw-name', 'Support'); await o.row('Gamma').click();
        await p.keyboard.press('Escape'); await p.waitForSelector('.vo-dialog >> text=Discard this branch?');
        await p.keyboard.press('Escape'); await p.waitForTimeout(200);
        assert.equal(await o.dialog().count(), 1, 'Escape in the question goes back to the window');
        await o.dialog().getByRole('button', { name: 'Cancel' }).click(); await p.getByRole('button', { name: 'Discard' }).click(); await p.waitForTimeout(900);
        assert.equal(await o.dialog().count(), 0); assert.equal(o.saves.length, 0);
        assert.equal(await p.evaluate(() => officeConfig.branches.length), 2);
        r.pass('a new branch that is given up was never made');

        await p.evaluate(() => branchCreatePrompt());
        const create = o.dialog().locator('.vo-btn--primary'), wrong = o.dialog().locator('.vo-bw-wrong');
        await create.click(); assert.equal(await wrong.textContent(), 'Give the branch a name.');
        await p.fill('#vo-bw-name', '  lab '); await create.click(); assert.equal(await wrong.textContent(), 'There is a branch with this name already.'); assert.ok(await wrong.isVisible());
        await p.fill('#vo-bw-name', 'Lab?'); assert.equal(await wrong.textContent(), ''); await o.row('Gamma').click(); await o.dialog().locator('.vo-bw-emoji').nth(3).click(); await o.dialog().locator('.vo-bw-color').nth(4).click();
        await create.click();
        const c = await o.saved(x => x.branches.length === 3), made = c.branches[2];
        assert.deepEqual([made.id, made.name, made.emoji, made.color], ['LAB_2', 'Lab?', '🛠️', '#d99a00'], 'its own id, though the names look alike');
        assert.equal(branchOf(c, 'gamma'), 'LAB_2');
        r.pass('no name and a name that is taken are told; a branch is made once, with everything chosen');

        await p.evaluate(() => branchEditPrompt('LAB_2')); await o.dialog().getByRole('button', { name: 'Delete branch' }).click();
        await p.locator('.vo-dialog', { hasText: 'Its agent stays in the office' }).getByRole('button', { name: 'Delete branch' }).click();
        const d = await o.saved(x => x.branches.length === 2);
        assert.equal(branchOf(d, 'gamma'), 'UNASSIGNED'); assert.equal(await o.dialog().count(), 0);
        assert.deepEqual(o.errors, []); await o.context.close();
        r.pass('deleting asks, and its agents stay without a branch');
    }
    {
        const o = await office(), p = o.page;
        await p.evaluate(() => branchEditPrompt('HQ'));
        const names = () => p.locator('.vo-bw-row strong').allTextContents(), heads = () => p.locator('.vo-bw-group-head').evaluateAll(a => a.map(n => n.textContent));
        assert.deepEqual(await heads(), ['In this branch1', 'No branch yet2']);
        await o.dialog().getByRole('button', { name: 'Provider' }).click(); assert.deepEqual(await heads(), ['Hermes1', 'OpenClaw1', 'OpenCode1']);
        await o.row('Beta').click();
        await p.fill('.vo-bw input[type=search]', 'hermes'); assert.deepEqual(await names(), ['Beta']); assert.equal((await o.look('Beta')).on, true, 'searching keeps the choice');
        await p.fill('.vo-bw input[type=search]', 'headquarters'); assert.deepEqual(await names(), ['Alpha']);
        await p.fill('.vo-bw input[type=search]', 'zzz'); assert.ok(await p.isVisible('.vo-bw-none'));
        await p.focus('.vo-bw input[type=search]'); await p.keyboard.press('Escape'); assert.equal((await names()).length, 3, 'Escape clears the search first');
        assert.equal(await o.dialog().count(), 1);
        for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab'); assert.ok(await p.evaluate(() => document.getElementById('vo-branch-window').contains(document.activeElement)), 'the keyboard stays in the window'); }
        assert.deepEqual(o.errors, []); await o.context.close();
        r.pass('found by name, provider or branch; grouped as wished; the keyboard stays inside');
    }
    {
        const o = await office(), p = o.page;
        await p.evaluate(() => { document.querySelector('[data-vo-view=widgets]').click(); const h = document.querySelector('[data-vo-card=branches] .vo-card-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); });
        const card = () => p.locator('.vo-bc').evaluateAll(a => a.map(n => [n.querySelector('.vo-bc-toggle strong').textContent, n.querySelector('.vo-bc-sub').textContent, [...n.querySelectorAll('.vo-bc-row')].map(x => x.querySelector('strong').textContent + '/' + x.querySelector('.vo-bw-provider').textContent)]));
        await p.waitForSelector('.vo-bc');
        const first = await card();
        assert.deepEqual(first.map(x => [x[0], x[2]]), [['Headquarters', ['Alpha/OpenClaw']], ['Lab', []], ['No branch yet', ['Beta/Hermes', 'Gamma/OpenCode']]]);
        assert.match(first[2][1], /^2 agents/); assert.equal(first[1][1], 'Nobody yet');
        await p.locator('.vo-bc-row', { hasText: 'Beta' }).locator('select').selectOption('LAB');
        const c = await o.saved(x => branchOf(x, 'beta') === 'LAB'); assert.equal(branchOf(c, 'alpha'), 'HQ');
        await p.waitForFunction(() => document.querySelector('.vo-bc[data-branch-id=LAB] .vo-bc-row'));
        assert.deepEqual((await card()).map(x => x[2].length), [1, 1, 1]);
        const kept = await p.locator('.vo-bc-row', { hasText: 'Beta' }).elementHandle(); await p.waitForTimeout(2300);
        assert.ok(await kept.evaluate(n => n.isConnected), 'a row stays the same element while nothing changed');
        await p.locator('.vo-bc[data-branch-id=LAB] .vo-bc-toggle').click(); await p.waitForTimeout(1300);
        assert.equal(await p.locator('.vo-bc[data-branch-id=LAB] .vo-bc-row').isVisible(), false);
        await p.reload(); await p.waitForSelector('.vo-bc[data-branch-id=LAB] .vo-bc-toggle[aria-expanded=false]', { state: 'attached' });
        assert.deepEqual(o.errors, []); await o.context.close();
        r.pass('the card shows everybody with their provider, moves somebody with one choice, and remembers what is folded');
    }
    {
        const o = await office({ phone: true, viewport: { width: 390, height: 844 } }), p = o.page;
        await p.evaluate(() => branchEditPrompt('HQ')); await p.waitForTimeout(300);
        const box = await p.evaluate(() => { const w = document.getElementById('vo-branch-window').getBoundingClientRect(), save = document.querySelector('.vo-bw-foot .vo-btn--primary').getBoundingClientRect(); return { w: w.width, h: w.height, right: document.documentElement.scrollWidth, save: save.bottom, tall: save.height, typing: document.activeElement.id }; });
        assert.equal(box.w, 390); assert.ok(box.right <= 390); assert.ok(box.save <= 844 && box.tall >= 44, JSON.stringify(box)); assert.notEqual(box.typing, 'vo-bw-name', 'no keyboard over the window');
        await o.context.close();
        r.pass('a phone gets the whole screen, with Save in reach');
    }
    {
        // a group chat: an agent whose provider gives it one single chat cannot join; one that is in it from before can leave
        const o = await office(), p = o.page;
        await p.evaluate(() => { window.saved = []; window.again = group => { VOBranches.room({ group, others: [], unable: { beta: 'one_chat' }, save: v => { saved.push(v); return Promise.resolve(v); }, words: String }); }; again(null); });
        await o.row('Beta').click({ force: true }); await o.row('Alpha').click();
        assert.deepEqual([(await o.look('Beta')).on, (await o.look('Beta')).place, (await o.look('Alpha')).on], [false, 'Keeps one single chat', true]);
        assert.equal(await o.row('Beta').locator('input').isDisabled(), true);
        assert.match(await o.row('Beta').locator('.vo-bw-place').getAttribute('title'), /cannot be in a group chat/);
        await p.fill('#vo-bw-name', 'Art'); await o.dialog().locator('.vo-btn--primary').click();
        assert.deepEqual(await p.evaluate(() => saved[0].members), ['alpha']);
        await p.waitForFunction(() => !document.getElementById('vo-branch-window'));
        await p.evaluate(() => again({ key: 'group:1', id: '1', name: 'Art', emoji: '', color: '#2e9e5b', members: [{ agent: 'alpha' }, { agent: 'beta' }] }));
        assert.deepEqual([(await o.look('Beta')).on, await o.row('Beta').locator('input').isDisabled()], [true, false]);
        await o.row('Beta').click();
        assert.deepEqual([(await o.look('Beta')).on, await o.row('Beta').locator('input').isDisabled()], [false, true]);
        await o.dialog().locator('.vo-btn--primary').click();
        assert.deepEqual(await p.evaluate(() => saved[1].members), ['alpha']);
        assert.deepEqual(o.errors, []);
        await o.context.close();
        r.pass('a group chat shows who cannot join and why, and lets somebody who is in it leave');
    }
} finally {
    await browser.close();
}
r.done(NAME);
