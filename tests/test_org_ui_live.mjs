// Organization screens and live data: tests/test_org_ui_live.mjs
//
// The Company window in Chrome on the offline office of test_org_ui_lib.mjs (a real HTTP server and stream on this
// machine). The page follows the stream, goes on where it was after a cut, starts over when the office says so, says
// when it is offline and comes back by itself. A live update never takes away the text, the selection, the focus or the
// place of whoever is reading or writing; drafts survive a reload. An answer that got lost is asked for under the same
// request id and happens once; a job somebody else changed first (409) is shown as it is and the text stays.
import assert from 'node:assert/strict';
import { launch, reporter, startOffice, openOffice, openCompany, settle, dayCompany, agent, PERSON } from './test_org_ui_lib.mjs';

const { pass, done } = reporter();
const browser = await launch('test_org_ui_live');
const o = dayCompany(), office = await startOffice(o), J = o.named;
const gets = what => office.requests.filter(r => r.startsWith('GET ' + what)).length;
try {
    const { context, page, errors } = await openOffice(browser, office);
    page.setDefaultTimeout(10000);
    const job = '.vo-org-job', box = '.vo-org-composer textarea:visible', state = () => page.evaluate(() => { const S = VOOrg.client('office').state; return { status: S.status, live: S.live, seq: S.seq }; });

    // ---- closed: no stream; open: one
    assert.equal(o.streams.size, 0, 'a page with the window closed holds no stream');
    await openCompany(page, { tab: 'jobs', job: J.working.id });
    await page.waitForFunction(() => VOOrg.client('office').state.live);
    assert.equal(o.streams.size, 1);
    pass('the stream is open only while the window is');

    // ---- an update under the hands of somebody who writes
    await page.fill(box, 'Please add the opening hours and');
    await page.evaluate(() => { const t = [...document.querySelectorAll('.vo-org-composer textarea')].find(n => n.getClientRects().length); t.setSelectionRange(7, 10); window.__t = t; window.__row = document.querySelector('.vo-org-row [aria-current="true"]'); window.__tabs = document.querySelector('.vo-org-job .vo-org-subtabs'); });
    o.say(J.talk && o.thread('job', { job: J.working.id }), agent('delta'), 'The names are checked.');
    o.move(J.working, 'blocked', agent('delta'), { reason: 'The printer is out of paper.' });
    await page.waitForSelector(job + ' .vo-org-chip:has-text("Stuck")'); await page.waitForSelector('.vo-org-message:has-text("The names are checked.")');
    assert.deepEqual(await page.evaluate(() => { const t = window.__t; return [document.activeElement === t, t.value, t.selectionStart, t.selectionEnd, t.isConnected, window.__row.isConnected, window.__tabs.isConnected]; }), [true, 'Please add the opening hours and', 7, 10, true, true, true]);
    assert.match(await page.textContent(job + ' [data-fact=waiting]'), /The printer is out of paper/);
    pass('a live update: new state and message are there, text, selection, focus and elements stay');

    // ---- reading further up
    for (let i = 0; i < 60; i += 1) o.say(J.direct, i % 2 ? PERSON : agent('beta'), 'Line ' + i + ' of a long talk.');
    await openCompany(page, { tab: 'inbox', thread: J.direct.id });
    const list = '.vo-org-page:visible .vo-org-messages';
    await page.waitForFunction(s => { const n = [...document.querySelectorAll('.vo-org-messages')].find(x => x.getClientRects().length); return n && n.scrollHeight > n.clientHeight && n.scrollHeight - n.scrollTop - n.clientHeight < 5; }, list);
    await page.click('button:has-text("Show earlier messages"):visible');
    await page.waitForSelector('.vo-org-message:has-text("How is the lab today?")');
    await page.$eval(list, n => { n.scrollTop = 200; });
    const before = await page.$eval(list, n => n.scrollTop);
    o.say(J.direct, agent('beta'), 'Something new at the end.');
    await page.waitForSelector('.vo-org-fresh:not([hidden]):visible');
    assert.ok(Math.abs(await page.$eval(list, n => n.scrollTop) - before) < 2, 'the reader stays where they read');
    await page.click('.vo-org-fresh:visible');
    await page.waitForFunction(() => { const n = [...document.querySelectorAll('.vo-org-messages')].find(x => x.getClientRects().length); return n.scrollHeight - n.scrollTop - n.clientHeight < 60; });
    pass('earlier messages load in place, a new one never pulls a reader away and says that it is there');

    // ---- the stream is cut: it goes on from the last event, nothing is read twice
    let states = gets('state'), last = (await state()).seq;
    office.dropStreams();
    o.say(J.direct, agent('beta'), 'Said while the line was cut.');
    await page.waitForSelector('.vo-org-message:has-text("Said while the line was cut.")', { timeout: 15000 });
    assert.ok(office.requests.some(r => r.startsWith('GET stream?since=' + last)), 'resumed with since=' + last);
    assert.equal(gets('state'), states, 'a cut line needs no new reading of everything');
    // ---- the office lost the place: everything is read again, the page keeps its elements
    await page.fill(box, 'Half a sentence'); await page.evaluate(() => { window.__t = document.activeElement; });
    states = gets('state');
    office.dropStreams(true);
    o.streams.clear(); o.event('org.settings', PERSON, { changed: [] }, {}, { settings: o.settings }); o.base = o.seq; o.ring = [];
    await page.waitForFunction(n => VOOrg.client('office').state.live && VOOrg.client('office').state.seq >= n, o.seq, { timeout: 20000 });
    assert.ok(gets('state') > states);
    assert.deepEqual(await page.evaluate(() => [window.__t.isConnected, window.__t.value, document.activeElement === window.__t]), [true, 'Half a sentence', true]);
    pass('a cut stream resumes with since, a lost place starts over from the state, the text stays both times');

    // ---- offline and back
    office.goDown();
    await page.waitForSelector('.vo-org-notice-row:has-text("No connection to the office")', { timeout: 20000 });
    assert.equal(await page.inputValue(box), 'Half a sentence');
    assert.equal(await page.textContent('.vo-org-live'), 'Not connected');
    assert.ok(await page.locator('.vo-org-message:has-text("Said while the line was cut.")').isVisible(), 'what was loaded stays readable');
    await page.click('.vo-org-composer:visible button:has-text("Send")');
    await page.waitForSelector('.vo-org-error:visible:has-text("not certain that this arrived")', { timeout: 15000 });
    assert.equal(await page.inputValue(box), 'Half a sentence');
    office.comeUp();
    await page.waitForFunction(() => VOOrg.client('office').state.live, null, { timeout: 40000 });
    await page.waitForFunction(() => ![...document.querySelectorAll('.vo-org-notice-row')].some(n => n.getClientRects().length));
    await page.click('.vo-org-composer:visible button:has-text("Send")');
    await page.waitForSelector('.vo-org-message:has-text("Half a sentence")');
    assert.equal(o.messages.filter(m => m.text === 'Half a sentence').length, 1);
    assert.equal(await page.inputValue(box), '');
    pass('offline: said once, everything stays readable, the text is kept, and it comes back by itself');

    // ---- the message arrived, its answer did not: pressed or repeated, it is said once
    // (Chrome itself repeats a request when a kept connection breaks, so answers are lost until the page says so)
    office.loseNext = Infinity;
    await page.fill(box, 'Only once, please'); await page.keyboard.press('Enter');
    await page.waitForSelector('.vo-org-error:visible:has-text("not certain that this arrived")', { timeout: 15000 });
    office.loseNext = 0;
    await page.waitForFunction(() => VOOrg.client('office').state.live, null, { timeout: 40000 });
    await page.click('.vo-org-composer:visible button:has-text("Send")');
    await page.waitForFunction(() => ![...document.querySelectorAll('.vo-org-composer textarea')].some(n => n.getClientRects().length && n.value));
    const sent = o.log.filter(l => l.body.text === 'Only once, please');
    assert.ok(sent.length >= 3); assert.equal(new Set(sent.map(l => l.body.requestId)).size, 1); assert.deepEqual(sent.map(l => l.repeated), sent.map((l, i) => i > 0));
    assert.equal(o.messages.filter(m => m.text === 'Only once, please').length, 1);
    pass('a lost answer: the same request id until it is answered, the message exists once');

    // ---- 409: somebody else was faster
    await openCompany(page, { tab: 'jobs', job: J.person.id });
    await page.click(job + ' button:has-text("Give it to somebody else")');
    await page.fill(job + ' .vo-org-form [role=combobox]', 'Gam'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.fill(job + ' .vo-org-form textarea', 'You know the city best.');
    await page.route('**/api/org/jobs/*/takeover', async route => { o.streams.forEach(s => s.end()); o.streams.clear(); J.person.version += 1; J.person.title = 'Answer the letter from the mayor'; await route.continue(); }, { times: 1 });
    await page.click(job + ' .vo-org-form button[type=submit]');
    await page.waitForSelector(job + ' .vo-org-note:has-text("changed in the meantime")');
    await page.waitForSelector(job + ' .vo-org-title:has-text("mayor")');
    assert.equal(await page.inputValue(job + ' .vo-org-form textarea'), 'You know the city best.');
    assert.equal(J.person.owner, 'alpha', 'nothing happened yet');
    await page.click(job + ' .vo-org-form button[type=submit]');
    await page.waitForSelector(job + ' [data-fact=who]:has-text("Gamma")');
    assert.equal(J.person.owner, 'gamma');
    pass('409: the job as it is now, the text kept, nothing changed until the person decides again');

    // ---- the job moves on while somebody writes the form for it
    await openCompany(page, { tab: 'jobs', job: J.stuck.id });
    await page.click(job + ' button:has-text("The problem is gone")');
    await page.fill(job + ' .vo-org-form textarea', 'I unlocked the folder.');
    o.move(J.stuck, 'working', agent('gamma'));
    await page.waitForSelector(job + ' .vo-org-form .vo-org-error:has-text("no longer possible")');
    assert.equal(await page.inputValue(job + ' .vo-org-form textarea'), 'I unlocked the folder.');
    assert.ok(await page.isDisabled(job + ' .vo-org-form button[type=submit]'));
    o.move(J.stuck, 'blocked', agent('gamma'), { reason: 'Locked again.' });
    await page.waitForFunction(() => !document.querySelector('.vo-org-job .vo-org-form button[type=submit]').disabled);
    pass('a form whose job moved on keeps the words and only stops sending');

    // ---- reload: every draft and the place are back
    await page.fill(box, 'A thought for later');
    await openCompany(page, { tab: 'jobs', compose: true });
    await page.fill('.vo-org-new input >> nth=0', 'Order new chairs'); await page.fill('.vo-org-new textarea >> nth=0', 'Six, with arms.');
    await openCompany(page, { tab: 'branches', branch: 'LAB', part: 'rules' });
    await page.fill('.vo-org-rules textarea', 'Finds things out, quickly.');
    o.branches.get('LAB').duties = ['research']; o.event('org.branch', PERSON, { changed: ['duties'] }, { branch: 'LAB' }, { branch: o.branches.get('LAB') });
    await page.waitForFunction(() => document.querySelectorAll('.vo-org-rules .vo-org-tag').length === 1);
    assert.equal(await page.inputValue('.vo-org-rules textarea'), 'Finds things out, quickly.', 'a live change of another field leaves the one being written alone');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.VOOrg && VOOrg.client('office').state.status === 'ready', null, { timeout: 30000 });
    await page.evaluate(() => VOOrg.open()); await settle(page);
    assert.equal(await page.inputValue('.vo-org-rules textarea'), 'Finds things out, quickly.', 'back at the same place with the same text');
    await openCompany(page, { tab: 'jobs', compose: true });
    assert.deepEqual([await page.inputValue('.vo-org-new input >> nth=0'), await page.inputValue('.vo-org-new textarea >> nth=0')], ['Order new chairs', 'Six, with arms.']);
    await openCompany(page, { tab: 'jobs', job: J.stuck.id });
    assert.equal(await page.inputValue(box), 'A thought for later');
    assert.equal(await page.inputValue(job + ' .vo-org-form textarea'), 'I unlocked the folder.');
    pass('a reload brings back the place and every draft: message, form, new job, rules');

    // ---- closing gives the stream back; the badge goes on without it
    await page.evaluate(() => VOOrg.close());
    await page.waitForFunction(() => !VOOrg.client('office').state.live);
    for (let i = 0; i < 20 && o.streams.size; i += 1) await page.waitForTimeout(100);
    assert.equal(o.streams.size, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(office.refused, [], 'no other change request left the page');
    await context.close();
    pass('closing the window gives the stream back; no page error, no request to anything else');

    // ---- an office without the organization layer, and one whose record cannot be opened
    office.organization = false;
    const old = await openOffice(browser, office, { wait: false });
    await old.page.waitForFunction(() => window.agents && window.agents.length > 0, null, { timeout: 30000 });
    assert.deepEqual(old.errors, []); await old.context.close();
    office.organization = true;
    office.failNext = { method: 'GET', status: 503, error: 'unavailable', message: 'The organization’s record was written by a newer version of the office.' };
    const bad = await openOffice(browser, office);
    await bad.page.evaluate(() => VOOrg.open()); await bad.page.waitForSelector('.vo-org-window');
    await bad.page.waitForFunction(() => VOOrg.client('office').state.status === 'ready', null, { timeout: 20000 });
    assert.deepEqual(bad.errors, []); await bad.context.close();
    pass('an older office shows nothing of it, a record that cannot be opened is tried again');
} finally { await browser.close(); await office.close(); }
done('organization live data');
