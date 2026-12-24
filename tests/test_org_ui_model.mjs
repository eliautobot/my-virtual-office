// Organization screens, the parts that need no page: tests/test_org_ui_model.mjs
//
// app/org/model.js and text.js in node: the state machine is the contract's (docs/dev/ORGANIZATION-CONTRACT.md 4); a
// job page answers who, why, what it waits on and what happens next for every state a job can be in, always with words
// that exist; the timeline has a line for every event, also for one it does not know; a replay step shows the job as
// it stood and what Office life showed. Then the sources: every word used is in the table and every word in the table
// is used, nothing is ever put into the page as markup, colours come from the tokens, and the list of what the
// integrator adds still fits the files it is for.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { APP, reporter } from './test_v10_ui_lib.mjs';
import { INTEGRATION, integrated } from './test_org_ui_lib.mjs';

const require = createRequire(import.meta.url);
const M = require(path.join(APP, 'org', 'model.js')), TEXT = require(path.join(APP, 'org', 'text.js'));
const { pass, done } = reporter();
const N = M.normalize;
const DIR = path.join(APP, 'org'), files = fs.readdirSync(DIR).filter(f => f.endsWith('.js')), source = Object.fromEntries(files.map(f => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]));

// The words of a [key, values] pair, as dom.js says them; a missing key or value is a failure.
function say(pair) {
    const [key, vars = {}] = pair;
    assert.ok(Object.hasOwn(TEXT, key), 'text.js has no ' + key);
    return TEXT[key].replace(/\{(\w+)\}/g, (all, name) => {
        const v = Array.isArray(vars[name]) ? say(vars[name]) : vars[name];
        assert.ok(v !== undefined && v !== null && v !== '', key + ' needs ' + name + ' and got ' + JSON.stringify(vars[name]));
        return String(v);
    });
}
const ctx = { name: (kind, id, mid) => (kind === 'human' ? [mid ? 'youMid' : 'you'] : kind === 'system' ? ['theOffice'] : 'Agent ' + id), branch: id => 'Branch ' + id, when: ms => new Date(ms).toISOString(), review: () => 'none' };

// ---------------------------------------------------------------- the state machine
{
    const contract = fs.readFileSync(path.join(APP, '..', 'docs', 'dev', 'ORGANIZATION-CONTRACT.md'), 'utf8').split('## 4. Jobs')[1].split('- waiting needs')[0].replace(/\s+/g, ' ');
    let told = 0;
    for (const m of contract.matchAll(/(\w+) -> ([\w, ]+?)[;.]/g)) { assert.deepEqual([...M.MOVES[m[1]]].sort(), m[2].split(',').map(s => s.trim()).sort(), m[1]); told += 1; }
    assert.equal(told, 7, 'every state the contract lists moves for');
    for (const s of ['done', 'declined', 'cancelled']) assert.deepEqual(M.MOVES[s], [], s + ' is final');
    assert.deepEqual(M.STATES.filter(s => M.canMove(s, 'requested')), ['done', 'declined']);
    assert.ok(!M.canMove('requested', 'done') && !M.canMove('done', 'working') && M.canMove('failed', 'working'));
    pass('the moves are the contract\'s, final states stay final, only done and declined can be opened again');
}

// ---------------------------------------------------------------- the four answers
{
    const base = { id: 'job_1', number: 7, title: 'T', goal: 'G', from_kind: 'human', from_id: 'owner', to_branch: 'b', owner_kind: 'agent', owner: 'x', version: 1, created: 1, updated: 1 };
    const waits = [['agent', 'y'], ['branch', 'c'], ['human', 'owner'], ['approval', 'apr_1'], ['time', '1700000000000']];
    const asks = [null, 'question', 'start', 'handoff', 'review'].map(kind => (kind ? [{ id: 'apr_1', job: 'job_1', kind, title: 'May I?', state: 'open', asked_by_kind: 'agent', asked_by: 'x' }] : []));
    let n = 0;
    for (const state of M.STATES) for (const owner of [['agent', 'x'], ['human', 'owner'], [null, null]]) for (const from of [['human', 'owner', null], ['agent', 'z', 'c']]) for (const approvals of asks) for (const offer of [null, { to: 'y', by: 'x' }])
        for (const reviewer of state === 'review' ? [['human', 'owner'], ['agent', 'y']] : [[null, null]]) for (const w of state === 'waiting' ? waits : [[null, null]]) for (const review of ['none', 'other', 'human']) {
            const j = N.job({ ...base, state, owner_kind: owner[0], owner: owner[1], from_kind: from[0], from_id: from[1], from_branch: from[2], approvals, offer, reviewer_kind: reviewer[0], reviewer: reviewer[1], waiting_kind: w[0], waiting_on: w[1], reason: state === 'blocked' ? 'No key.' : '', result: 'R' });
            const facts = M.facts(j, { ...ctx, review: () => review });
            assert.deepEqual(facts.map(f => f.id), ['who', 'why', 'waiting', 'next']);
            const said = facts.map(f => say(f.text)); n += 1;
            said.forEach(s => { assert.ok(s.trim().length > 1); assert.ok(!/undefined|null|\{|\}/.test(s), s); });
            assert.ok(say(M.jobLine(j, ctx)));
            if (M.isOpen(j) && !owner[0]) assert.ok(M.needsYou(j), 'a job nobody has needs a person');
            // what waits for the person is marked, not only worded
            if (M.isOpen(j) && M.needsYou(j) && !offer) assert.equal(facts[2].tone, 'you', state + ' ' + JSON.stringify(said));
        }
    const own = N.job({ ...base, state: 'review', reviewer_kind: 'agent', reviewer: 'y' }), mine = N.job({ ...base, state: 'review', reviewer_kind: 'human', reviewer: 'owner' });
    assert.ok(!M.needsYou(own) && M.needsYou(mine), 'a coworker\'s check is not the person\'s, their own is');
    // nobody is moving it: said, marked, and a question to the person still comes first
    const still = N.job({ ...base, state: 'working', quiet: true, quiet_since: 1700000000000 }), facts = M.facts(still, ctx);
    assert.ok(M.isQuiet(still) && M.needsYou(still)); assert.match(say(facts[2].text), /^Nobody has moved this since 2023/); assert.equal(facts[2].tone, 'you'); assert.match(say(facts[3].text), /Ask Agent x for news/); assert.equal(say(M.jobLine(still, ctx)), 'Nobody is moving this');
    assert.match(say(M.facts(N.job({ ...base, state: 'working', quiet: true }), ctx)[2].text), /^Nobody is moving this$/); assert.ok(!M.isQuiet(N.job({ ...base, state: 'working' })), 'an office that does not say so is not quiet');
    assert.ok(!M.isQuiet(N.job({ ...base, state: 'working', quiet: true, approvals: asks[1] })) && !M.isQuiet(N.job({ ...base, state: 'done', quiet: true })));
    pass('who, why, waiting on and what happens next: ' + n + ' kinds of jobs, each with four full sentences');
}

// ---------------------------------------------------------------- timeline and replay
{
    const ev = (seq, type, actor, data, more = {}) => ({ seq, at: seq * 1000, type, actor_kind: actor === 'owner' ? 'human' : actor === 'office' ? 'system' : 'agent', actor, job: 'job_1', branch: 'b', data, ...more });
    const raw = [
        ev(1, 'org.job', 'z', { change: 'requested', from: null, to: 'requested', owner_kind: 'agent', owner: 'x' }),
        ev(2, 'org.delivery', 'office', { id: 'd', state: 'queued' }, { agent: 'x' }), ev(3, 'org.delivery', 'office', { id: 'd', state: 'delivered' }, { agent: 'x' }),
        ev(4, 'org.job', 'x', { change: 'moved', from: 'requested', to: 'accepted', owner_kind: 'agent', owner: 'x' }),
        ev(5, 'org.message', 'x', { message: 'm' }, { message: { id: 'm', author_kind: 'agent', author: 'x', text: 'Which one?', mentions: ['z'], meta: { question: true } } }),
        ev(6, 'org.job', 'x', { change: 'moved', from: 'accepted', to: 'working', owner_kind: 'agent', owner: 'x' }),
        ev(7, 'org.job', 'x', { change: 'moved', from: 'working', to: 'waiting', owner_kind: 'agent', owner: 'x', waiting_kind: 'agent', waiting_on: 'z' }),
        ev(8, 'org.job', 'office', { change: 'wait_ended', from: 'waiting', to: 'working', owner_kind: 'agent', owner: 'x', waiting_kind: 'agent', waiting_on: 'z' }),
        ev(9, 'org.job', 'x', { change: 'offered', from: 'working', to: 'working', owner_kind: 'agent', owner: 'x' }), ev(10, 'org.handoff', 'x', { state: 'offered', to: 'y', by: 'x' }),
        ev(11, 'org.job', 'y', { change: 'accepted_handoff', from: 'working', to: 'working', owner_kind: 'agent', owner: 'y' }), ev(12, 'org.handoff', 'y', { state: 'accepted', to: 'y', by: 'x' }),
        ev(13, 'org.job', 'y', { change: 'moved', from: 'working', to: 'review', owner_kind: 'agent', owner: 'y' }),
        ev(14, 'org.job', 'x', { change: 'moved', from: 'review', to: 'done', owner_kind: 'agent', owner: 'y', result: 'Fine.' }),
        ev(15, 'org.something_new', 'x', {}),
    ];
    const events = raw.map(N.event), j = N.job({ id: 'job_1', number: 7, state: 'done', to_branch: 'b', from_kind: 'agent', from_id: 'z', owner_kind: 'agent', owner: 'y', reviewer_kind: 'agent', reviewer: 'x' });
    events.forEach(e => { const l = M.eventLine(e, ctx); assert.ok(say(l.text) && l.icon && l.tone, e.type); });
    const steps = M.replay(events.slice().reverse(), j);
    assert.deepEqual(steps.map(s => s.event.seq), [1, 3, 4, 5, 6, 7, 8, 10, 12, 13, 14, 15], 'in order, nothing told twice, a note on its way is not a story');
    assert.deepEqual(steps.map(s => s.life && s.life.type), ['work.request', null, 'work.accept', 'work.question', null, 'work.wait', 'work.wait.end', 'work.handoff', 'work.accept', 'work.review', 'work.done', null]);
    const at = seq => steps.find(s => s.event.seq === seq);
    assert.deepEqual(at(1).life, { type: 'work.request', job: 'job_1', number: 7, branch: 'b', agent: 'z', to: 'x', at: 1000 });
    assert.deepEqual([at(7).life.agent, at(7).life.on, at(7).life.onKind], ['x', 'z', 'agent']); assert.deepEqual(at(7).after.waiting, { kind: 'agent', on: 'z' }); assert.equal(at(8).after.waiting, null);
    assert.equal(at(10).after.owner, 'x', 'an offer moves nothing'); assert.equal(at(12).after.owner, 'y'); assert.deepEqual([at(13).life.agent, at(13).life.to], ['y', 'x']); assert.equal(at(14).after.state, 'done');
    assert.ok(M.stepMs(0) < M.stepMs(60000) && M.stepMs(8 * 3600000) <= 2600 && M.stepMs(8 * 3600000, 4) < 700, 'a night does not take a night');
    // every kind of event the core records, in every state it can have
    for (const to of M.STATES) for (const change of ['requested', 'moved', 'reopened', 'taken_over', 'wait_ended', 'progress']) say(M.eventLine(N.event(ev(1, 'org.job', 'x', { change, from: 'working', to, owner_kind: 'agent', owner: 'x', waiting_kind: 'human', waiting_on: 'owner' })), ctx).text);
    for (const s of ['offered', 'accepted', 'declined', 'withdrawn']) say(M.eventLine(N.event(ev(1, 'org.handoff', 'x', { state: s, to: 'y' })), ctx).text);
    for (const s of ['open', 'approved', 'declined', 'withdrawn']) say(M.eventLine(N.event(ev(1, 'org.approval', 'owner', { state: s, kind: 'question' })), ctx).text);
    for (const s of ['delivered', 'failed', 'uncertain']) say(M.eventLine(N.event(ev(1, 'org.delivery', 'office', { state: s }, { agent: 'x' })), ctx).text);
    // still on it: a line with the owner's note, nothing for the office to act out; a remark on a note that arrived is no failure
    const on = M.eventLine(N.event(ev(1, 'org.job', 'x', { change: 'progress', from: 'working', to: 'working', owner_kind: 'agent', owner: 'x', reason: 'Half of it is done.' })), ctx);
    assert.deepEqual([say(on.text), on.note], ['Agent x is still on it', 'Half of it is done.']);
    const [step] = M.replay([N.event(ev(1, 'org.job', 'x', { change: 'progress', from: 'working', to: 'working', owner_kind: 'agent', owner: 'x' }))], j); assert.equal(step.life, null); assert.equal(step.after.state, 'working');
    const told = M.eventLine(events[2], ctx, N.job({ deliveries: [{ id: 'd', state: 'delivered', error: 'It was asked and closed.' }] }).remarks); assert.deepEqual([say(told.text), told.note, told.tone], ['Agent x got the note', 'It was asked and closed.', 'off']);
    pass('timeline and replay: every event has its line, each step the job as it stood and what the office showed');
}

// ---------------------------------------------------------------- the words
{
    const all = Object.entries(source).filter(([f]) => f !== 'text.js').map(([, s]) => s).join('\n');
    const prefixes = [...all.matchAll(/'([a-zA-Z]+_)' \+/g)].map(m => m[1]);
    const unused = Object.keys(TEXT).filter(k => !all.includes("'" + k + "'") && !prefixes.some(p => k.startsWith(p)));
    assert.deepEqual(unused, [], 'words nobody says');
    // what the screens put together from a prefix and a value of the contract
    const made = { fact_: ['who', 'why', 'waiting', 'next'], priority_: ['low', 'normal', 'high', 'urgent'], catch_: M.STATES, needs_: ['question', 'start', 'handoff', 'review', 'thread', 'pair', 'assign', 'owner_gone', 'waiting', 'delivery', 'onboarding', 'quiet'],
        yes_: ['question', 'start', 'handoff', 'review', 'thread', 'pair'], no_: ['question', 'start', 'handoff', 'review', 'thread', 'pair'], deliver_: ['delivered', 'resend', 'cancel'], delivery_: ['uncertain', 'failed'], notTold_: ['not_invited', 'gone', 'cannot_see', 'practice', 'other'],
        memory_: ['decision', 'fact', 'howto'], limit_: ['wakesPerHour', 'wakesPerDay', 'turnsPerThread', 'openJobs', 'maxMinutesPerTurn', 'turnsAtOnce', 'fileMb', 'quietMinutes', 'writesPerHour'], threadKind_: ['branch', 'job', 'direct', 'company'], nextApproval_: ['question', 'start', 'handoff'] };
    for (const [p, values] of Object.entries(made)) for (const v of values) assert.ok(TEXT[p + v], 'text.js has no ' + p + v);
    for (const looks of [M.STATE_LOOK, M.HEALTH_LOOK, M.MEMBER_LOOK]) { const icons = Object.values(looks).map(l => l.icon); assert.equal(new Set(icons).size, icons.length, 'two states share an icon'); Object.values(looks).forEach(l => assert.ok(TEXT[l.text])); }
    for (const [k, v] of Object.entries(TEXT)) { assert.equal(v, v.trim(), k); assert.ok(!/[<>]|—/.test(v), k + ': ' + v); }
    // Every language pack has every text. vo-i18n.js also tries each phrase with a {value} on the labels of older screens, so
    // one with hardly a word of its own ("{name}", "{title} ({state})") would catch them all: those stay out or are textOwn.
    const own = new Set(globalThis.VOOrg.textOwn), letters = v => (v.replace(/\{\w+\}/g, '').match(/\p{L}/gu) || []).length;
    const wanted = new Set(Object.entries(TEXT).filter(([k, v]) => letters(v) > 1 && !own.has(k)).map(([, v]) => v));
    const loose = v => /\{(?!(n|count|num|total)\})\w+\}/.test(v) && letters(v) < 3;     // (a number only fits a number)
    for (const v of wanted) assert.ok(!loose(v), '"' + v + '" fits labels of other screens: list its key in textOwn');
    for (const f of fs.readdirSync(path.join(APP, 'locales'))) {
        const pack = JSON.parse(fs.readFileSync(path.join(APP, 'locales', f), 'utf8'));
        assert.deepEqual([...wanted].filter(v => !pack[v]), [], f + ' has no translation for');
        assert.deepEqual(Object.keys(pack).filter(k => loose(k) && !k.startsWith('org::') && Object.values(TEXT).includes(k)), [], f);
    }
    pass(Object.keys(TEXT).length + ' words: each one is said somewhere, each one said exists, every state has a word and an icon of its own');
}

// ---------------------------------------------------------------- the sources
{
    for (const [f, s] of Object.entries(source)) assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(s), f + ' writes markup');
    const css = fs.readFileSync(path.join(DIR, 'org.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual([...css.matchAll(/#[0-9a-f]{3,8}\b(?=[^{}]*;)|\brgba?\(|\bhsla?\(/gi)].map(m => m[0]), [], 'a colour that is not a token');
    const tokens = fs.readFileSync(path.join(APP, 'ui-tokens.css'), 'utf8') + fs.readFileSync(path.join(APP, 'v10-ui.css'), 'utf8') + css + source['dom.js'];
    for (const m of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(tokens.includes(m[1] + ':') || tokens.includes("'" + m[1] + "'"), 'no token ' + m[1]);
    const sprite = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
    for (const l of [...Object.values(M.STATE_LOOK), ...Object.values(M.HEALTH_LOOK), ...Object.values(M.MEMBER_LOOK)]) assert.ok(sprite.includes('id="i-' + l.icon + '"'), 'no icon ' + l.icon);
    let icons = 0;
    for (const m of Object.values(source).join('\n').matchAll(/\b(?:D\.icon|iconButton|D\.empty)\('([a-z-]+)'|\bD\.button\('\w+', '([a-z-]+)'|\bicon: '([a-z-]+)'/g)) { icons += 1; assert.ok(sprite.includes('id="i-' + (m[1] || m[2] || m[3]) + '"'), 'no icon ' + m[0]); }
    assert.ok(icons > 80, 'the icons were found in the sources: ' + icons);
    for (const file of new Set(INTEGRATION.map(s => s.file))) { const text = fs.readFileSync(path.join(APP, file), 'utf8'), once = integrated(file, text); assert.equal(integrated(file, once), once, file + ': adding it twice changes nothing'); }
    pass('no markup from data, colours only from the theme tokens, every icon exists, the integration list fits the files');
}
done('organization model');
