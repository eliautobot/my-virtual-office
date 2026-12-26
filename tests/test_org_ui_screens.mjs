// Organization screens, what a person does with them: tests/test_org_ui_screens.mjs
//
// In Chrome on the offline office of test_org_ui_lib.mjs: the first run (nobody is contacted before Invite), asking for
// a job, answering, giving work to somebody else, people, notes, recipes and rules of a branch, the inbox, Settings >
// Organization, the agent card and Agent Studio, the practice company beside the real one, the replay and what it tells
// the office, signing in when the office has a passcode and the notice when it has none. Pictures: VO_ORG_UI_SHOTS.
import assert from 'node:assert/strict';
import { launch, reporter, startOffice, breakGroups, LAYOUT, openOffice, openCompany, settle, shot, dayCompany, newCompany, agent, PERSON } from './test_org_ui_lib.mjs';

const { pass, done } = reporter();
const browser = await launch('test_org_ui_screens');
let office = null;
const job = '.vo-org-job', part = '.vo-org-section-host:visible > :not([hidden])';
const last = path => office.company.log.filter(l => l.path === path).pop()?.body;
try {
    // ---------------------------------------------------------------- first run
    {
        const o = newCompany(); office = await startOffice(o);
        const { context, page, errors } = await openOffice(browser, office);
        page.setDefaultTimeout(10000);
        await page.keyboard.press('o');
        await page.waitForSelector('.vo-org-welcome'); await settle(page); await shot(page, 'first-run');
        assert.ok(await page.isDisabled('.vo-org-welcome button:has-text("Invite")'));
        assert.deepEqual(o.log, [], 'looking around contacts nobody');
        await page.click('.vo-org-welcome label:has-text("Alpha")'); await page.click('.vo-org-welcome label:has-text("Beta")');
        await page.click('.vo-org-welcome button:has-text("Invite 2 agents")');
        await page.click('.vo-dialog button:has-text("Not now")');
        assert.deepEqual(o.log, [], 'the question before it can be answered with no');
        await page.click('.vo-org-welcome button:has-text("Invite 2 agents")'); await page.click('.vo-dialog button:has-text("Invite")');
        await page.waitForSelector('.vo-org-home:not([hidden])');
        assert.deepEqual(last('invites'), { agents: ['alpha', 'beta'] }); assert.equal(o.members.get('gamma').state, 'not_invited');
        await page.keyboard.press('Escape');
        assert.ok(!(await page.evaluate(() => VOOrg.isOpen)));
        assert.deepEqual(errors, []); await context.close(); await office.close();
        pass('first run: explains itself, one next step, nobody is contacted before the person says yes; O opens, Escape closes');
    }
    const o = dayCompany(), J = o.named; office = await startOffice(o, { fixtures: { '/api/office-config': LAYOUT } });
    const { context, page, errors } = await openOffice(browser, office);
    page.setDefaultTimeout(10000);

    // ---------------------------------------------------------------- asking for something
    await openCompany(page, { tab: 'jobs', compose: true });
    await page.click('button:has-text("Ask for it")');
    await page.waitForSelector('.vo-org-new .vo-org-error:has-text("Please say what you need.")');
    await page.fill('.vo-org-new input >> nth=0', 'Compare three printers');
    await page.fill('.vo-org-new [role=combobox]', 'lab'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.waitForSelector('.vo-org-new .vo-org-hint:has-text("Beta takes care of it")');
    await page.selectOption('.vo-org-new select >> nth=0', 'fact checking');
    await page.fill('.vo-org-new textarea >> nth=0', 'Price and noise matter.');
    await page.click('button:has-text("Ask for it")');
    await page.waitForSelector(job + ' .vo-org-title:has-text("Compare three printers")');
    const { requestId, ...asked } = last('jobs');
    assert.deepEqual(asked, { title: 'Compare three printers', goal: 'Price and noise matter.', to_branch: 'LAB', duty: 'fact checking' }); assert.ok(requestId);
    assert.match(await page.textContent(job + ' [data-fact=who]'), /Gamma, in Research Lab/); assert.match(await page.textContent(job + ' [data-fact=next]'), /Gamma says yes, says no, or asks a question/);
    pass('a new job in plain words: missing parts are asked for, the kind of work decides who gets it');

    // ---------------------------------------------------------------- answering
    await openCompany(page, { tab: 'jobs', job: J.asks.id });
    await page.fill('.vo-org-ask textarea', 'Two samples, not more.'); await page.click('.vo-org-ask button:has-text("Yes")');
    await page.waitForSelector(job + ' .vo-org-chip:has-text("Working")');
    assert.deepEqual([J.pay.state, J.pay.answer], ['approved', 'Two samples, not more.']); assert.equal(J.asks.state, 'working');
    await openCompany(page, { tab: 'jobs', job: J.person.id });
    await page.click(job + ' [data-act=answer]'); await page.fill(job + ' .vo-org-form textarea', 'Tuesday at ten.'); await page.click('button:has-text("Send the answer")');
    await page.waitForSelector(job + ' .vo-org-chip:has-text("Working")'); assert.equal(o.messages.at(-1).text, 'Tuesday at ten.');
    await openCompany(page, { tab: 'jobs', job: J.review.id });
    await page.fill('.vo-org-ask textarea', 'The hours on Sunday are missing.'); await page.click('.vo-org-ask button:has-text("Send it back")');
    await page.waitForSelector(job + ' .vo-org-chip:has-text("Working")'); assert.equal(J.review.reason, 'The hours on Sunday are missing.');
    pass('answers: yes with a word, an answer in own words, a result sent back with the reason');

    // ---------------------------------------------------------------- who has it
    await openCompany(page, { tab: 'jobs', job: J.nobody.id });
    await page.click(job + ' button:has-text("Choose who does it")'); await page.fill(job + ' .vo-org-form [role=combobox]', 'myself'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.click(job + ' .vo-org-form button[type=submit]');
    await page.waitForSelector(job + ' [data-fact=who]:has-text("You")'); assert.deepEqual([J.nobody.owner_kind, last('jobs/' + J.nobody.id + '/takeover').to], ['human', null]);
    for (const act of ['accept', 'start']) await page.click(job + ' [data-act=' + act + ']');
    await page.click(job + ' [data-act=done]'); await page.click(job + ' .vo-org-form button[type=submit]'); await page.waitForSelector(job + ' .vo-org-form .vo-org-error:has-text("Please write something first.")');
    await page.fill(job + ' .vo-org-form textarea', 'Watered.'); await page.click(job + ' .vo-org-form button[type=submit]'); await page.waitForSelector('.vo-org-result:visible:has-text("Watered.")');
    await openCompany(page, { tab: 'jobs', job: J.offered.id }); await page.click(job + ' button:has-text("Take the offer back")'); await page.waitForFunction(() => !document.querySelector('[data-act=takeback]')); assert.equal(J.offered.offer, null);
    await page.click(job + ' button:has-text("Ask for news")'); await page.waitForSelector('.vo-org-message:has-text("How is this going?")');
    await page.click(job + ' summary:has-text("More")'); await page.click(job + ' [data-act=cancel]'); await page.click('.vo-dialog button:has-text("Cancel the job")'); await page.waitForSelector(job + ' .vo-org-chip:has-text("Cancelled")');
    await page.click(job + ' [role=tab]:has-text("Files")'); await page.setInputFiles('.vo-org-files input[type=file]', { name: 'staff <b>list</b>.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') });
    await page.waitForSelector('.vo-org-files li:has-text("staff <b>list</b>.csv")'); assert.equal(await page.locator('.vo-org-window b b, .vo-org-files b').count(), 0);
    pass('choose who does it, do it yourself to the end, take an offer back, ask for news, cancel, add a file');

    // ---------------------------------------------------------------- nobody is moving it
    J.working.quiet_since = Date.now() - 40 * 60000; await page.evaluate(() => VOOrg.client('office').load());
    await openCompany(page, { tab: 'inbox' }); await page.click('.vo-org-switch [role=tab]:has-text("Waiting for you")');
    const quiet = '.vo-org-need:visible:has-text("Nobody is moving this")'; await page.waitForSelector(quiet); assert.match(await page.textContent(quiet), /Delta has it/); assert.equal(await page.locator(quiet + ' .vo-org-need-icon svg').count(), 1); await shot(page, 'quiet-inbox');
    await page.click(quiet + ' button:has-text("Look closer")'); await page.waitForSelector(job + ' .vo-org-chip:visible:has-text("Nobody is moving this")'); await settle(page); await shot(page, 'quiet-job');
    assert.match(await page.textContent(job + ' [data-fact=waiting]'), /Nobody has moved this since/); assert.ok(await page.isVisible('.vo-org-row:has-text("Write the newsletter") .vo-org-row-mark svg'), 'an icon in the list too');
    await openCompany(page, { tab: 'inbox' }); await page.click('.vo-org-switch [role=tab]:has-text("Waiting for you")'); await page.click(quiet + ' button:has-text("Give it to somebody else")'); await page.waitForSelector(job + ' .vo-org-form [role=combobox]:visible'); await page.click(job + ' .vo-org-form button:has-text("Not now")');
    await openCompany(page, { tab: 'inbox' }); await page.click('.vo-org-switch [role=tab]:has-text("Waiting for you")'); await page.click(quiet + ' button:has-text("Ask for news")'); await page.waitForFunction(() => ![...document.querySelectorAll('.vo-org-need')].some(n => /Nobody is moving/.test(n.textContent) && n.getClientRects().length));
    assert.equal(o.messages.at(-1).meta.nudge, true);
    pass('nobody is moving it: said in words with an icon in inbox, list and job; ask for news or give it away from there');

    // ---------------------------------------------------------------- a branch
    await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'people' });
    // each agent has a button of its own to Agent Studio; the row itself still opens and closes
    const studio = await page.evaluate(() => { const real = VOAgentHub.open, opened = []; VOAgentHub.open = a => opened.push(a.statusKey); const rows = [...document.querySelectorAll('.vo-org-person')].map(r => { const b = r.querySelector('.vo-org-person-studio'), k = r.querySelector('strong').textContent.toLowerCase(); if (!b.hidden) b.click(); return { k, shown: !b.hidden, label: b.getAttribute('aria-label'), here: agents.some(x => x.statusKey === k) }; }); VOAgentHub.open = real; return { rows, opened, open: document.querySelectorAll('.vo-org-person-body:not([hidden])').length }; });
    assert.ok(studio.opened.length && studio.rows.every(r => r.shown === r.here && r.label.toLowerCase() === 'open ' + r.k + ' in agent studio'), JSON.stringify(studio)); assert.deepEqual(studio.opened, studio.rows.filter(r => r.here).map(r => r.k)); assert.equal(studio.open, 0);
    await openCompany(page, { tab: 'branches', branch: 'PRESS', part: 'people' });
    await page.click('.vo-org-person button:has-text("Delta")'); await page.click('.vo-org-person-panel:visible button:has-text("Make lead")'); await page.waitForFunction(() => [...document.querySelectorAll('.vo-org-person .vo-org-meta')].some(n => n.textContent === 'Lead' && n.getClientRects().length)); assert.equal(o.branches.get('PRESS').lead, 'delta');
    await page.click('.vo-org-person-panel:visible button:has-text("Pause")'); await page.waitForSelector('.vo-org-person .vo-org-chip:has-text("Paused")'); assert.equal(o.members.get('delta').paused, true);
    await page.click('.vo-org-person-panel:visible button:has-text("Go on")'); await page.waitForSelector('.vo-org-person .vo-org-chip:has-text("Ready")');
    await page.click('.vo-org-person-panel:visible summary'); await page.click('button:has-text("Make a new key")'); await page.waitForSelector('.vo-org-key code:has-text("Bearer mvo_agent_")');
    assert.ok(!(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).includes('mvo_agent_'), 'a key is shown, never stored');
    await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'memory' });
    await page.fill(part + ' textarea', 'Mill Street delivers on Mondays.'); await page.click('button:has-text("Write it down")'); await page.waitForSelector('.vo-org-know:has-text("Mill Street")');
    await page.click('.vo-org-know:has-text("Mill Street") button'); await page.click('.vo-dialog button:has-text("Remove")'); await page.waitForFunction(() => !document.querySelector('.vo-org-memory').textContent.includes('Mill Street'));
    await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'playbooks' });
    await page.click('.vo-org-recipe button:has-text("Change")'); await page.fill(part + ' .vo-org-step-form input >> nth=0', 'Collect all numbers'); await page.click(part + ' .vo-org-form button:has-text("Save")'); await page.waitForSelector('.vo-org-recipe:has-text("Collect all numbers")');
    assert.deepEqual(o.playbooks[0].steps.map(s => [s.title, s.to_branch || s.to_agent]), [['Collect all numbers', 'LAB'], ['Check them', 'gamma'], ['Print the report', 'PRESS']]); assert.equal(o.playbooks[0].version, 2);
    await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'rules' });
    await page.click('.vo-org-rules label:has-text("Only these teams")'); await page.click('.vo-org-checks label:has-text("Headquarters")'); await page.click('.vo-org-rules label:has-text("Ask me every time")'); await page.fill('.vo-org-rules .vo-org-numbers input >> nth=0', '7');
    await page.click('.vo-org-rules button:has-text("Save")'); await page.waitForFunction(() => !document.querySelector('.vo-org-rules .vo-org-savebar.is-on'));
    const { limits, ...rules } = last('branches/LAB'); assert.deepEqual(rules, { accepts: 'listed', accepts_list: ['HQ'], autonomy: 'ask' }, 'only what was changed is sent'); assert.equal(limits.openJobs, 7);
    pass('a branch: lead, pause, a key shown once, notes, recipes and rules; only what changed is sent');

    // ---------------------------------------------------------------- no limits
    const free = '.vo-org-rules .vo-org-nolimits-switch input', agree = '.vo-dialog .vo-dialog-check input', off = '.vo-dialog button:has-text("Turn limits off")', limitCalls = () => o.log.filter(l => l.path === 'limits').length;
    assert.ok(!(await page.isChecked(free)) && await page.isVisible('.vo-org-rules .vo-org-numbers') && !(await page.isVisible('.vo-org-rules .vo-org-nolimits')));
    await page.click(free); await page.waitForSelector(off); await settle(page); await shot(page, 'no-limits-question');
    const words = await page.textContent('.vo-dialog'); for (const part of ['your own accounts', 'high bill', 'are not liable', 'do not pay, refund or credit any usage', 'Pause everyone']) assert.ok(words.includes(part), part);
    assert.ok(await page.isDisabled(off), 'not without agreeing'); await page.click('.vo-dialog button:has-text("Not now")'); await page.waitForSelector(off, { state: 'detached' });
    await page.waitForFunction(s => !document.querySelector(s).checked, free); assert.equal(limitCalls(), 0, 'a no changes nothing');
    await page.click(free); await page.check(agree); await page.uncheck(agree); assert.ok(await page.isDisabled(off)); await page.check(agree); await page.click(off);
    await page.waitForSelector('.vo-org-rules .vo-org-nolimits:has-text("You carry all usage and costs")'); assert.deepEqual(last('limits'), { branch: 'LAB', off: true, accepted: true });
    assert.ok(await page.isChecked(free) && !(await page.isVisible('.vo-org-rules .vo-org-numbers')), 'numbers that do not count are not shown'); await page.waitForSelector('.vo-org-page-head .vo-org-chip:has-text("No limits"), .vo-org-chip:visible:has-text("No limits")');
    await settle(page); await shot(page, 'no-limits-on');
    await page.click(free); await page.waitForSelector('.vo-org-rules .vo-org-numbers'); assert.deepEqual(last('limits'), { branch: 'LAB', off: false, accepted: false }); assert.equal(await page.inputValue('.vo-org-rules .vo-org-numbers input >> nth=0'), '7', 'the old numbers are back');
    pass('no limits: the risk and who pays are read and agreed to first, a no changes nothing, the branch shows it, the old numbers come back');

    // ---------------------------------------------------------------- the chats of a branch
    await openCompany(page, { tab: 'branches', branch: 'HQ', part: 'talk' });
    const chats = () => page.$$eval('.vo-org-chatbar option', l => l.map(n => n.textContent.replace(/, .*/, ''))), chosen = () => page.$eval('.vo-org-chatbar select', n => n.selectedOptions[0].textContent.replace(/, .*/, ''));
    assert.deepEqual([await chats(), await chosen()], [['New chat', 'Good morning everybody!'], 'Good morning everybody!']); await page.waitForSelector(part + ' .vo-org-message:has-text("newsletter goes out")');
    await page.click('.vo-org-chatbar button:has-text("New chat")'); await page.waitForFunction(() => !document.querySelector('.vo-org-chats .vo-org-message')); assert.ok(await page.isDisabled('.vo-org-chatbar button:has-text("New chat")'));
    assert.equal(o.sessions('HQ').length, 1, 'nothing is made before somebody writes');
    await page.fill('.vo-org-composer textarea:visible', 'Who waters the plants?'); await page.keyboard.press('Enter'); await page.waitForSelector(part + ' .vo-org-message:has-text("waters the plants")');
    assert.equal(o.sessions('HQ').length, 2); assert.equal(last('messages').thread, o.sessions('HQ')[0].id, 'it went into the new chat, not into the one used last');
    await page.waitForFunction(() => document.querySelectorAll('.vo-org-chatbar option').length === 3); assert.equal(await chosen(), 'Who waters the plants?'); assert.ok(await page.isEnabled('.vo-org-chatbar button:has-text("New chat")'));
    await page.selectOption('.vo-org-chatbar select', { index: 2 }); await page.waitForSelector(part + ' .vo-org-message:has-text("newsletter goes out")'); assert.equal(await page.locator(part + ' .vo-org-message:has-text("waters the plants")').count(), 0);
    o.say(o.session('HQ', PERSON), PERSON, 'Written in the chat window'); await page.waitForFunction(() => document.querySelectorAll('.vo-org-chatbar option').length === 4); assert.equal(await chosen(), 'Good morning everybody!', 'the reader stays where they are');
    breakGroups(true); await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'talk' }).catch(() => {}); await page.waitForSelector('.vo-org-chats:visible :text("The chats cannot be read right now.")');
    breakGroups(false); await page.evaluate(() => VOOrg.client('office').load()); await page.waitForFunction(() => !document.querySelector('.vo-org-chats').textContent.includes('cannot be read')); errors.splice(0, errors.length, ...errors.filter(e => !/503/.test(e)));
    pass('a branch has chats: a new one is made with its first message, any is opened again, news moves nobody, a failure is said and passes');

    // ---------------------------------------------------------------- a branch is changed on its own page
    {
        const people = () => page.evaluate(() => Object.fromEntries(officeBranches.people().map(p => [p.key, p.branch]))), title = () => page.textContent('.vo-org-page:visible .vo-org-title'), row = n => page.locator('.vo-bp .vo-bw-row', { has: page.locator('strong', { hasText: new RegExp('^' + n + '$') }) });
        await page.evaluate(() => { VOOrg.close(); document.querySelector('[data-vo-view=widgets]').click(); const h = document.querySelector('[data-vo-card=branches] .vo-card-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); });
        await page.click('.vo-bc[data-branch-id=LAB] [aria-label="Edit team"]'); await page.waitForSelector('.vo-bp .vo-bw-row');
        assert.equal(await title(), 'Research Lab'); assert.equal(await page.getAttribute('.vo-org-page:visible .vo-org-tab:has-text("Edit")', 'aria-selected'), 'true'); assert.equal(await page.locator('#vo-branch-window').count(), 0, 'no second window');
        assert.ok(await page.isDisabled('.vo-bp .vo-btn--primary')); assert.ok(!(await page.isVisible('.vo-bp button:has-text("Discard")')));
        const was = await people(); assert.deepEqual(was, { alpha: 'HQ', beta: 'LAB', gamma: 'LAB' });
        await page.fill('#vo-bp-name', 'Test Lab'); await row('Alpha').click(); await shot(page, 'branch-edit');
        assert.equal(await page.textContent('.vo-bp .vo-bw-sum'), '1 moves here from another team'); assert.deepEqual(await people(), was, 'nothing changed yet');
        // it stays while something else is opened, and is said
        await page.click('.vo-org-page:visible .vo-org-tab:has-text("Agents")'); await page.waitForSelector('text=Your changes to Research Lab are not saved yet.');
        await openCompany(page, { tab: 'branches', branch: 'PRESS', part: 'edit' }); assert.notEqual(await page.inputValue('#vo-bp-name'), 'Test Lab'); await page.evaluate(() => VOOrg.close());
        // meanwhile somebody else moves: the choice made here stays, theirs too
        await page.evaluate(() => officeBranches.move('gamma', 'PRESS')); await page.click('.vo-bc[data-branch-id=LAB] [aria-label="Edit team"]'); await page.waitForSelector('.vo-bp .vo-bw-row');
        assert.equal(await page.inputValue('#vo-bp-name'), 'Test Lab'); assert.equal(await row('Alpha').locator('.vo-bw-place').textContent(), 'Moves from Headquarters'); assert.equal(await row('Gamma').locator('.vo-bw-place').textContent(), 'Print and Publishing');
        await page.click('.vo-bp .vo-btn--primary'); await page.waitForFunction(() => document.querySelector('.vo-bp .vo-btn--primary').disabled);
        assert.deepEqual(await people(), { alpha: 'LAB', beta: 'LAB', gamma: 'PRESS' }); assert.equal(await page.evaluate(() => officeBranches.list().find(b => b.id === 'LAB').name), 'Test Lab'); assert.ok(await page.isVisible('.vo-org-window'), 'the page stays open');
        await row('Beta').click(); assert.equal(await page.textContent('.vo-bp .vo-bw-sum'), '1 leaves'); await page.fill('#vo-bp-name', 'print and publishing');
        await page.focus('#vo-bp-name'); await page.keyboard.press('Enter'); await page.waitForSelector('.vo-bp .vo-bw-wrong:has-text("There is a team with this name already.")');
        await page.click('.vo-bp button:has-text("Discard")'); assert.equal(await page.inputValue('#vo-bp-name'), 'Test Lab');
        // back as it was, for what follows
        await page.evaluate(() => { officeBranches.move('alpha', 'HQ'); const b = officeBranches.list().find(x => x.id === 'LAB'); officeBranches.save('LAB', { name: 'Research Lab', emoji: b.emoji, color: officeBranches.colorOf(b), people: ['beta', 'gamma'] }); VOOrg.close(); });
        await page.click('#vo-bc-company button:has-text("Open Teams")'); await page.waitForSelector('.vo-org-window:visible .vo-org-tabs [aria-selected=true]:has-text("Teams")'); await page.evaluate(() => VOOrg.close());
        await page.click('#vo-bc-company [aria-label="Teams settings"]'); await page.waitForSelector('.vo-org-settings .vo-org-teams li'); await page.evaluate(() => toggleMainMenu());
        pass('a branch: the pencil in the dashboard opens its Edit page; unsaved changes wait, others\' moves stay, only Save changes the office; the way to the company and its settings');
    }

    // ---------------------------------------------------------------- inbox
    await openCompany(page, { tab: 'inbox' });
    await page.click('.vo-org-switch [role=tab]:has-text("Conversations")');
    await page.fill('.vo-org-side [role=combobox]:visible', 'Print'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.fill('.vo-org-composer textarea:visible', 'Hello @Del'); await page.waitForSelector('.vo-org-mentions:visible:has-text("Delta")'); await page.keyboard.press('Enter'); await page.keyboard.type('are you there?'); await page.keyboard.press('Enter');
    await page.waitForSelector('.vo-org-message:has-text("Hello @Delta are you there?")'); assert.deepEqual(o.messages.at(-1).mentions, ['delta']); await page.waitForSelector('.vo-org-told:visible:has-text("Delta is told")');
    await page.hover('.vo-org-message:has-text("are you there?")'); await page.click('.vo-org-message:has-text("are you there?") .vo-org-reply'); await page.fill('.vo-org-composer textarea:visible', 'Hello?'); await page.keyboard.press('Enter'); await page.waitForFunction(() => [...document.querySelectorAll('.vo-org-quote')].some(n => n.getClientRects().length));
    assert.ok(o.messages.at(-1).reply_to);
    pass('inbox: write to a branch, @name tells somebody and says so, a reply shows what it answers');

    // ---------------------------------------------------------------- the replay
    await page.evaluate(() => { window.__told = []; window.addEventListener('vo:org-replay', e => window.__told.push(e.detail)); });
    await openCompany(page, { tab: 'jobs', job: J.done.id, section: 'story' }); await shot(page, 'job-story');
    await page.click('.vo-org-player [aria-label="Speed: 1 times"]'); await page.click('.vo-org-player [aria-label="Speed: 2 times"]');
    await page.click('.vo-org-player button:has-text("Watch in the office")');
    assert.ok(await page.isHidden('.vo-org-window')); await shot(page, 'replay-in-the-office');
    await page.waitForFunction(() => window.__told.length && window.__told.at(-1).index === window.__told.at(-1).total - 1, null, { timeout: 30000 });
    const told = await page.evaluate(() => window.__told), types = told.filter(t => t.event).map(t => t.event.type);
    assert.deepEqual([told[0].phase, told[1].phase, told[1].index, told[1].jump], ['start', 'step', 0, true]); assert.deepEqual(told.slice(1).map(t => t.index), told.slice(1).map((t, i) => i), 'every step once, in order');
    assert.deepEqual(types, ['work.request', 'work.question', 'work.accept', 'work.wait', 'work.wait.end', 'work.review', 'work.wait.end', 'work.review', 'work.done']);
    assert.ok(told.every(t => t.job === J.done.id && t.number === 1 && t.practice === false)); assert.equal(told.at(-1).after.state, 'done');
    await page.click('.vo-org-fold button:has-text("Back to the job")'); await page.waitForSelector('.vo-org-window:visible');
    await page.click('.vo-org-player [aria-label="One step back"]'); assert.deepEqual(await page.evaluate(() => { const t = window.__told.at(-1); return [t.jump, t.after.state]; }), [true, 'review']);
    await page.click('.vo-org-player [aria-label="End the replay"]'); assert.equal((await page.evaluate(() => window.__told.at(-1))).phase, 'stop');
    pass('replay: plays the recorded events in the office, steps back with the state of that moment, ends cleanly');

    // ---------------------------------------------------------------- settings, card, studio
    await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('.vo-org-settings .vo-org-invites li');
    await page.click('.vo-org-invites label:has-text("Echo")'); await page.click('.vo-org-settings button:has-text("Invite 1 agent")'); await page.click('.vo-dialog button:has-text("Invite")'); await page.waitForSelector('.vo-org-invites li:has-text("Echo") .vo-org-chip:has-text("Invited")');
    await page.click('.vo-org-settings label:has-text("Pause everyone")'); await page.waitForFunction(() => VOOrg.client('office').state.settings.company.paused); assert.equal(o.settings.company.paused, true); await page.click('.vo-org-settings label:has-text("Pause everyone")'); await page.waitForFunction(() => !VOOrg.client('office').state.settings.company.paused);
    await page.click('.vo-org-card:has-text("Notes that need a look") button:has-text("Send it again")'); await page.waitForFunction(() => ![...document.querySelectorAll('.vo-org-card')].some(n => /Notes that need a look/.test(n.textContent) && n.getClientRects().length)); assert.equal(o.deliveries[0].state, 'queued');
    const teams = () => page.$$eval('.vo-org-teams li', l => l.map(n => n.querySelector('strong').textContent)), before = await teams();
    assert.deepEqual(before, await page.evaluate(() => officeBranches.list().map(b => b.name))); assert.ok(before.length);
    await page.click('.vo-org-teams li >> nth=0 >> button:has-text("Delete")'); await page.click('.vo-dialog button:has-text("Cancel")'); assert.deepEqual(await teams(), before, 'asked first');
    await page.click('.vo-org-teams li >> nth=0 >> button:has-text("Delete")'); await page.click('.vo-dialog button:has-text("Delete team")'); await page.waitForFunction(n => document.querySelectorAll('.vo-org-teams li').length === n, before.length - 1); assert.deepEqual(await teams(), before.slice(1));
    await page.click('.vo-org-settings button:has-text("Add team")'); await page.waitForSelector('#vo-branch-window .vo-bw-foot'); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('vo-branch-window'));
    await page.evaluate(() => toggleMainMenu());
    await page.evaluate(() => _openAgentMenu(agents.find(a => a.name === 'Beta'))); await page.waitForSelector('#vo-agent-menu .vo-org-cardline:has-text("Leads Research Lab"):has-text("Ready")');
    o.members.get('beta').paused = true; await page.evaluate(() => VOOrg.client('office').load()); await page.waitForSelector('#vo-agent-menu .vo-org-cardline:has-text("Paused")');
    await page.click('#vo-agent-menu .vo-org-cardline'); await page.waitForSelector('.vo-org-page .vo-org-title:has-text("Research Lab")'); await page.evaluate(() => VOOrg.close());
    await page.evaluate(() => VOAgentHub.open(agents.find(a => a.name === 'Gamma'))); await page.waitForSelector('.ah-bio .vo-org-cardline:has-text("Fact checker")'); await shot(page, 'agent-studio'); await page.evaluate(() => toggleAgentPanel());
    pass('Settings > Organization: invite, pause, delete a branch after a question, settle a lost note; the card and Agent Studio show role, branch and state, live');

    // ---------------------------------------------------------------- practice beside the real company
    const real = JSON.stringify([o.seq, o.log.length]);
    await page.evaluate(() => VOOrg.enterPractice()); await page.waitForSelector('.vo-org-notice-row[data-tone=practice]'); await settle(page);
    const seen = await page.innerText('.vo-org-window'); assert.ok(seen.includes('Studio') && !/Headquarters|Research Lab/.test(seen), 'nothing of the real company in sight');
    for (let i = 0; i < 4; i += 1) { await page.click('button:has-text("Next step")'); await page.waitForFunction(() => !document.querySelector('.vo-org-notice-row [aria-busy]')); }
    await page.waitForSelector('.vo-org-need:has-text("gold ink")'); assert.ok(await page.isDisabled('button:has-text("Next step")')); await shot(page, 'practice');
    await page.click('.vo-org-need:has-text("gold ink") button:has-text("Yes")'); await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Next step').disabled);
    for (let i = 0; i < 2; i += 1) { await page.click('button:has-text("Next step")'); await page.waitForFunction(() => !document.querySelector('.vo-org-notice-row [aria-busy]')); }
    await page.waitForSelector('button:has-text("Start over"):visible');
    assert.equal(JSON.stringify([o.seq, o.log.length]), real, 'the real company heard nothing of it');
    await page.click('[aria-label="Remove the practice teams"]'); await page.waitForFunction(() => VOOrg.kind === 'office'); await page.waitForSelector('.vo-org-branch:has-text("Headquarters")'); assert.equal(office.practice, null);
    pass('practice: clearly marked, step by step, waits for an answer, removed with one click, never touches the real company');

    // ---------------------------------------------------------------- no passcode: said where answers are given and in Settings
    o.ask('question', agent('beta'), 'May I buy <img src=x onerror=alert(1)> stamps?', '**Only** two', J.asks);
    await openCompany(page, { tab: 'inbox' }); await page.click('.vo-org-switch [role=tab]:has-text("Waiting for you")'); await page.waitForSelector('.vo-org-need:visible:has-text("May I buy <img src=x onerror=alert(1)> stamps?")');
    assert.equal(await page.locator('.vo-org-window img').count(), 0, 'text of an agent is text');
    await openCompany(page, { tab: 'company' });
    const note = '.vo-org-open:visible';
    assert.equal(await page.locator(note).count(), 1); assert.match(await page.textContent(note), /agents included, can answer approvals until a passcode is set/); await shot(page, 'no-passcode');
    await page.click(note + ' [aria-label="Do not show this again"]'); await openCompany(page, { tab: 'inbox' }); assert.equal(await page.locator(note).count(), 0, 'closed once, closed everywhere answers are given');
    await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('.vo-org-settings ' + note); assert.ok(!(await page.isVisible('text=This office has a passcode.'))); await page.click('.vo-org-settings ' + note + ' button:has-text("Set a passcode")'); assert.equal(await page.getAttribute('#main-menu-panel', 'data-settings-category'), 'security');
    await page.evaluate(() => toggleMainMenu());
    pass('no passcode: one plain notice where approvals are answered and one in Settings, each can be closed');

    // ---------------------------------------------------------------- a passcode is set, and this page is not signed in
    await openCompany(page, { tab: 'jobs', job: J.working.id }); await page.fill('.vo-org-composer textarea:visible', 'Kept while signing in');
    office.passcode = true; office.signedIn = false; const from = office.requests.length;
    await page.click('.vo-org-composer:visible button:has-text("Send")');
    await page.waitForSelector('.vo-org-signin'); await shot(page, 'sign-in');
    assert.ok(await page.evaluate(() => { const h = document.querySelector('.vo-org-head').getBoundingClientRect(), b = [...document.querySelectorAll('.vo-org-head button')].at(-1).getBoundingClientRect(); return h.right - b.right < 40; }), 'the window buttons stay on their side');
    assert.ok(!(await page.textContent('.vo-org-window')).includes(J.working.title), 'what was on the screens is gone from the page');
    assert.deepEqual(await page.evaluate(() => { const S = VOOrg.client('office').state; return [S.members.size, S.branches.size, S.needs.length, S.jobs.length, S.live, S.canManage]; }), [0, 0, 0, 0, false, false]);
    await page.waitForTimeout(2500);
    const after = office.requests.slice(from); assert.deepEqual([...new Set(after.slice(after.findIndex(r => r.startsWith('GET state'))).map(r => r.split('?')[0]))], ['GET state'], 'nothing else is asked for: ' + after.join(' | '));
    assert.equal(o.streams.size, 0); assert.equal(await page.locator('.vo-org-badge:visible').count(), 0);
    await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('.vo-org-settings .vo-org-signin'); await page.evaluate(() => toggleMainMenu());
    await openCompanySigned();
    async function openCompanySigned() {
        await page.evaluate(() => VOOrg.open()); await page.waitForSelector('.vo-org-window .vo-org-signin');
        const href = await page.getAttribute('.vo-org-window .vo-org-signin a', 'href'); assert.equal(href, '/login.html?next=' + encodeURIComponent('/'));
        await Promise.all([page.waitForURL('**/login.html?next=%2F'), page.click('.vo-org-window .vo-org-signin a')]);
        // (back without having signed in: asked again, and the wish to come back here is not forgotten)
        await page.goto(office.url + '/', { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.VOOrg && VOOrg.client('office').state.status === 'signin', null, { timeout: 30000 }); assert.ok(!(await page.evaluate(() => VOOrg.isOpen)));
        office.signedIn = true; await page.goto(office.url + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector(job + ' .vo-org-title:has-text("' + J.working.title + '")', { timeout: 30000 }); await settle(page);
    }
    assert.equal(await page.inputValue('.vo-org-composer textarea:visible'), 'Kept while signing in'); assert.ok(!o.messages.some(m => m.text === 'Kept while signing in'));
    assert.equal(await page.locator(note).count(), 0);
    await page.evaluate(() => { VOOrg.close(); VOUI.openSettings('organization'); }); await page.waitForSelector('text=This office has a passcode.'); assert.equal(await page.locator(note).count(), 0); await page.evaluate(() => toggleMainMenu());
    pass('a passcode: a calm way to sign in, no other request and no stream, nothing private left, back to the same place with the text');

    // ---------------------------------------------------------------- looking only
    o.canManage = false; await page.evaluate(() => VOOrg.client('office').load()); await openCompany(page, { tab: 'jobs', job: J.asks.id });
    await page.waitForSelector('.vo-org-notice-row:has-text("only the office owner can change things")'); assert.ok(await page.isDisabled('.vo-org-composer textarea:visible')); assert.equal(await page.locator(job + ' .vo-org-actions-row button').count(), 0); assert.ok(await page.isDisabled('.vo-org-ask button >> nth=2'));
    assert.deepEqual(errors, []); assert.deepEqual(office.refused, []);
    pass('looking only: everything can be read, nothing can be pressed; no page error in the whole walk');
    await context.close();
} finally { await browser.close(); await office?.close(); }
done('organization screens');
