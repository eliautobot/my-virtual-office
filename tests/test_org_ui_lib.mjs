// The offline office for the organization screens' tests (tests/test_org_ui*.mjs). Not a test itself.
//
// A real HTTP server on this machine only (ports 19840-19849): the office page from this tree, the page's other
// requests from tests/test_v10_ui_lib.mjs FIXTURES, and /api/org/* with its stream answered by OrgFixture, a small
// in-memory company with the rules of docs/dev/ORGANIZATION-CONTRACT.md: the state machine, versions, request ids,
// questions for a person, notes, the practice recording. No agent, provider, model or office is ever contacted; any
// other change request is refused and recorded in office.refused.
//
// Until the integrator adds the screens to the page (index.html, ui-modern.js, vo-window-stack.js, game.js,
// agent-hub.js), INTEGRATION does it while serving. It is the exact list of what has to be added.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { APP, FIXTURES, launch, reporter, skip } from './test_v10_ui_lib.mjs';

export { launch, reporter, skip };
export const SHOTS = process.env.VO_ORG_UI_SHOTS || path.join(os.tmpdir(), 'vo-org-ui-shots');
export const PRESETS = ['classic', 'retro', 'cyberpunk', 'gameboy', 'midnight', 'cozy', 'nord'];
const PORTS = [19840, 19849];
const NOW = Date.now();
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// ---------------------------------------------------------------- what the integrator adds
const V = '?v=1';
export const INTEGRATION = [
    { file: 'index.html', after: '<link rel="stylesheet" href="v10-ui.css?v=20261103-v10">', add: '\n    <link rel="stylesheet" href="org/org.css' + V + '">' },
    { file: 'index.html', after: '<script src="ui-modern.js?v=20261217-v0210"></script>', add: ['text', 'model', 'dom', 'client', 'card', 'window'].map(n => '\n    <script src="org/' + n + '.js' + V + '"></script>').join('') +
        ['thread', 'replay', 'job', 'jobs', 'inbox', 'company', 'branches', 'settings'].map(n => '\n    <link rel="x-vo-lazy" data-part="org" href="org/' + n + '.js' + V + '">').join('') +
        "\n    <script>\n      VOOrg.mountLauncher(document.querySelector('.vo-dock-primary'), 'dock');\n      VOOrg.mountLauncher(document.querySelector('.vo-topbar'), 'bar', document.querySelector('.vo-topbar [data-vo-open-settings]'));\n    </script>" },
    { file: 'index.html', after: '<div class="mm-section" data-category="apps"><section id="voAppsSettings" aria-label="Apps"></section></div>', add: '\n            <div class="mm-section" data-category="organization"><section id="voOrgSettings" aria-label="Teams"></section></div>' },
    { file: 'ui-modern.js', after: "{ id: 'life', label: 'Office life', icon: 'sparkle' },", add: "\n        { id: 'organization', label: 'Teams', icon: 'teams' }," },
    { file: 'ui-modern.js', after: "if (category === 'life') mountLifeSettings();", add: "\n        if (category === 'organization' && window.VOOrg) window.VOOrg.mountSettings(document.getElementById('voOrgSettings'));" },
    { file: 'ui-modern.js', after: "node.id === 'voLifeSettings' ||", add: " node.id === 'voOrgSettings' ||" },
    { file: 'vo-window-stack.js', after: '.chat-back, .vo-app-window', add: ', .vo-org-window' },
    { file: 'game.js', after: "    head.appendChild(close);\n\n    var body = document.createElement('div');\n    body.className = 'vo-agent-menu-body';", add: "\n    var place = document.createDocumentFragment();\n    if (window.VOOrg && window.VOOrg.card) window.VOOrg.card(place, key, { onOpen: function() { _closeAgentMenu(); } });" },
    { file: 'game.js', after: "    el.appendChild(head);\n", add: "    el.appendChild(place);\n" },
    { file: 'agent-hub.js', after: "copy.append(meta,el('h1','',a.name), el('p','',a.role || label(a)),actions);", add: "\n    window.VOOrg?.card?.(copy, key(a), {onOpen:()=>toggleAgentPanel()});" },
];
const bare = s => s.replace(/\?v=[\w.-]+/g, '');   // (which mark a browser refreshes a file by does not matter here)
export function integrated(file, text) {
    for (const step of INTEGRATION.filter(s => s.file === file)) {
        if (bare(text).includes(bare(step.add).trim())) continue;
        const at = text.indexOf(step.after);
        if (at < 0) throw new Error('INTEGRATION: not found in ' + file + ': ' + step.after);
        text = text.slice(0, at + step.after.length) + step.add + text.slice(at + step.after.length);
    }
    return text;
}

// ---------------------------------------------------------------- the company
const MOVES = {
    requested: ['accepted', 'declined', 'cancelled'], accepted: ['working', 'waiting', 'blocked', 'declined', 'cancelled'],
    working: ['waiting', 'review', 'blocked', 'done', 'failed', 'cancelled'], waiting: ['working', 'blocked', 'failed', 'cancelled'],
    review: ['done', 'working', 'cancelled'], blocked: ['working', 'waiting', 'failed', 'cancelled'], failed: ['working', 'cancelled'], done: [], declined: [], cancelled: [],
};
const OPEN = Object.keys(MOVES).filter(s => MOVES[s].length);
export class Refusal extends Error { constructor(status, error, message) { super(message); this.status = status; this.error = error; } }
const LIMITS = { wakesPerHour: 20, wakesPerDay: 120, turnsPerThread: 12, openJobs: 30, maxMinutesPerTurn: 30 };

export class OrgFixture {
    constructor({ practice = false } = {}) {
        Object.assign(this, { practice, seq: 0, ids: 0, events: [], ring: [], streams: new Set(), requests: new Map(), branches: new Map(), members: new Map(), jobs: new Map(), threads: new Map(), messages: [],
            approvals: [], files: [], memory: [], playbooks: [], deliveries: [], canManage: true, log: [], clock: 0, step: 0, base: 0,
            settings: { company: { paused: false }, limits: { wakesPerHour: 120, wakesPerDay: 1000, turnsPerThread: 40, openJobs: 500, maxMinutesPerTurn: 120 }, turnsAtOnce: 4, quietMinutes: 15, writesPerHour: 300, files: { maxBytes: 25 * 1024 * 1024, totalBytes: 5 * 1024 ** 3 }, limitsOff: { office: null, branches: {} } } });
    }
    now() { return this.clock || Date.now(); }
    id(prefix) { this.ids += 1; return prefix + '_' + String(this.ids).padStart(6, '0'); }
    addBranch(id, name, more = {}) { this.branches.set(id, { id, name, emoji: '', color: '', purpose: '', duties: [], lead: null, accepts: 'anyone', accepts_list: [], autonomy: 'limits', review: 'none', duty_rule: 'inform', limits: { ...LIMITS }, limits_off: null, updated: 0, ...more }); }
    addMember(agent, name, branch, more = {}) { this.members.set(agent, { agent, name, branch, emoji: '', providerKind: 'openclaw', role: '', duties: [], state: 'ready', paused: false, in_office: true, orientation: {}, updated: 0, ...more }); }
    party(kind, id) { return kind + ':' + id; }

    // ---- events and the stream
    event(type, actor, data = {}, refs = {}, subject = {}) {
        this.seq += 1;
        const row = { seq: this.seq, at: this.now(), type, actor_kind: actor.kind, actor: actor.id, job: null, thread: null, branch: null, agent: null, ...refs, data };
        this.events.push(row);
        const { seq, ...body } = row;
        const frame = { seq, ts: row.at, scope: 'connection', session: '', event: { ...body, ...(type === 'org.job' ? { change: data.change, from: data.from, to: data.to } : {}), ...subject } };
        if (refs.branch && this.branches.has(refs.branch)) frame.event.health = { [refs.branch]: this.health(refs.branch) };
        this.ring.push(frame);
        if (this.ring.length > 600) this.base = this.ring.shift().seq;
        this.streams.forEach(s => s.write('id: ' + seq + '\ndata: ' + JSON.stringify(frame) + '\n\n'));
        return row;
    }
    health(branch) {
        const out = {}, jobs = this.byBranch.get(branch) || [];
        for (const s of Object.keys(MOVES)) out[s] = 0;
        let free = 0, person = 0;
        for (const j of jobs) { if (!OPEN.includes(j.state)) continue; out[j.state] += 1; if (!j.owner) free += 1; if (j.waiting_kind === 'human') person += 1; }
        out.open = OPEN.reduce((n, s) => n + out[s], 0);
        out.done = jobs.filter(j => j.state === 'done' && j.closed > this.now() - DAY).length;
        out.approvals = this.approvals.filter(a => a.state === 'open' && a.branch === branch).length;
        out.unassigned = free; out.on_person = person; out.overdue = 0; out.quiet = jobs.filter(j => j.quiet_since).length;
        out.uncertain = this.deliveries.filter(d => ['uncertain', 'failed'].includes(d.state) && this.members.get(d.agent)?.branch === branch).length;
        out.needs = out.approvals + free + person + out.uncertain;
        out.level = out.needs ? 'needs' : out.blocked || out.failed || out.quiet ? 'stuck' : out.open ? 'busy' : 'calm';
        return out;
    }
    get byBranch() {
        if (!this._by || this._by.n !== this.jobs.size) { const m = new Map(); for (const j of this.jobs.values()) { if (!m.has(j.to_branch)) m.set(j.to_branch, []); m.get(j.to_branch).push(j); } this._by = { n: this.jobs.size, m }; }
        return this._by.m;
    }

    // ---- views
    jobView(j) {
        const { offer, ...rest } = j;
        return { ...rest, offer: offer || null, thread: [...this.threads.values()].find(t => t.job === j.id)?.id || null, needs_ok: this.approvals.some(a => a.job === j.id && a.state === 'open' && ['start', 'handoff'].includes(a.kind)), needs_person: OPEN.includes(j.state) && !j.owner, quiet: !!j.quiet_since, quiet_since: j.quiet_since || null };
    }
    memberView(m) { return { ...m, is_lead: this.branches.get(m.branch)?.lead === m.agent }; }
    needs() {
        const out = [];
        for (const a of this.approvals) if (a.state === 'open') out.push({ kind: 'approval', id: a.id, title: a.title, since: a.created, job: a.job, thread: a.thread, branch: a.branch, approval: a.kind, detail: a.detail, agent: a.asked_by_kind === 'agent' ? a.asked_by : null });
        for (const j of this.jobs.values()) {
            if (!OPEN.includes(j.state)) continue;
            if (!j.owner) out.push({ kind: 'assign', id: j.id, title: j.title, since: j.updated, job: j.id, branch: j.to_branch });
            else if (j.waiting_kind === 'human') out.push({ kind: 'waiting', id: j.id, title: j.title, since: j.updated, job: j.id, branch: j.to_branch, agent: j.owner, detail: j.waiting_note });
            if (j.quiet_since) out.push({ kind: 'quiet', id: j.id, title: j.title, since: j.quiet_since, job: j.id, branch: j.to_branch, agent: j.owner });
        }
        for (const d of this.deliveries) if (['uncertain', 'failed'].includes(d.state)) out.push({ kind: 'delivery', id: d.id, title: d.error, since: d.updated, job: d.job, thread: d.thread, agent: d.agent, branch: this.members.get(d.agent).branch, delivery: d.state });
        for (const m of this.members.values()) if (m.state === 'needs_attention') out.push({ kind: 'onboarding', id: m.agent, title: m.name, since: m.updated, agent: m.agent, branch: m.branch, detail: m.orientation.reason || '' });
        return out.sort((a, b) => a.since - b.since);
    }
    overview() {
        const counts = Object.fromEntries(Object.keys(MOVES).map(s => [s, 0]));
        const open = [];
        for (const j of this.jobs.values()) { counts[j.state] += 1; if (OPEN.includes(j.state)) open.push(j); }
        return { company: { name: 'Test Office', space: this.practice ? 'practice' : 'real', paused: this.settings.company.paused }, counts, needs: this.needs(),
            branches: [...this.branches.values()].map(b => ({ ...b, exists: true, health: this.health(b.id), members: [...this.members.values()].filter(m => m.branch === b.id).length })),
            jobs: open.sort((a, b) => b.updated - a.updated).slice(0, 500).map(j => this.jobView(j)), deliveries: {} };
    }

    // ---- changes
    /** The chats of a branch, the one used last first (its group chat: a person starts as many as they like). */
    sessions(branch) { return [...this.threads.values()].filter(t => t.kind === 'branch' && t.branch === branch).sort((x, y) => y.last - x.last); }
    session(branch, actor) {
        const t = { key: 'session:' + this.threads.size, id: this.id('thr'), kind: 'branch', branch, job: null, a: null, b: null, created: this.now(), last: this.now(), paused: false, title: '' };
        this.threads.set(t.id, t); this.event('org.session', actor, { change: 'created', session: t.id, group: 'branch:' + branch }, {}, { session: sessionView(this, t) });
        return t;
    }
    thread(kind, at) {
        if (kind === 'branch' && this.sessions(at.branch).length) return this.sessions(at.branch)[0];
        const key = JSON.stringify([kind, at.branch || null, at.job || null, at.a || null, at.b || null]);
        let t = [...this.threads.values()].find(x => x.key === key);
        if (!t) { t = { key, id: this.id('thr'), kind, branch: at.branch || null, job: at.job || null, a: at.a || null, b: at.b || null, created: this.now(), last: this.now(), paused: false }; this.threads.set(t.id, t); }
        return t;
    }
    say(thread, actor, text, more = {}) {
        const m = { id: this.id('msg'), seq: this.messages.length + 1, thread: thread.id, author_kind: actor.kind, author: actor.id, text, mentions: [], reply_to: null, job: thread.job, at: this.now(), meta: {}, ...more };
        this.messages.push(m); thread.last = m.at;
        if (thread.kind === 'branch' && !thread.title) { thread.title = text.slice(0, 60); this.event('org.session', actor, { change: 'renamed', session: thread.id, group: 'branch:' + thread.branch }, {}, { session: sessionView(this, thread) }); }
        if (thread.job) this.jobs.get(thread.job).quiet_since = null;
        this.event('org.message', actor, { message: m.id }, { thread: thread.id, job: thread.job, branch: thread.branch }, { message: m });
        return m;
    }
    create(actor, f) {
        const known = f.to_agent ? this.members.get(f.to_agent) : null;
        if (f.to_agent && (!known || known.state !== 'ready')) throw new Refusal(409, 'agent_not_ready', 'That agent is not ready for work yet.');
        const branch = f.to_branch || known.branch, team = [...this.members.values()].filter(m => m.branch === branch && m.state === 'ready');
        const owner = f.to_agent || (f.duty && team.find(m => m.duties.includes(f.duty))?.agent) || team.find(m => m.agent === this.branches.get(branch).lead)?.agent || null;
        const j = { id: this.id('job'), number: this.jobs.size + 1, title: f.title, goal: f.goal || '', done_when: f.done_when || '', from_kind: actor.kind, from_id: actor.id, from_branch: this.members.get(actor.id)?.branch || null,
            to_branch: branch, owner_kind: owner ? 'agent' : null, owner, reviewer_kind: null, reviewer: null, state: 'requested', waiting_kind: null, waiting_on: null, waiting_note: '', reason: '', duty: f.duty || '', priority: f.priority || 'normal',
            due: f.due || null, parent: f.parent || null, playbook: null, run: null, step: null, result: '', offer: null, version: 1, created: this.now(), updated: this.now(), closed: null };
        this.jobs.set(j.id, j); this._by = null;
        this.thread('job', { job: j.id });
        this.event('org.job', actor, { change: 'requested', from: null, to: 'requested', version: 1, owner_kind: j.owner_kind, owner }, { job: j.id, branch, agent: owner }, { job: this.jobView(j) });
        if (owner && actor.kind === 'agent' && this.branches.get(branch).autonomy === 'ask') this.ask('start', actor, 'May ' + this.members.get(owner).name + ' start this job? ' + j.title, j.goal, j);
        return j;
    }
    ask(kind, actor, title, detail, j) {
        const a = { id: this.id('apr'), kind, job: j?.id || null, thread: null, asked_by_kind: actor.kind, asked_by: actor.id, branch: j?.to_branch || null, title, detail: detail || '', data: {}, state: 'open', answer: '', answered_by: null, created: this.now(), answered: null };
        this.approvals.push(a);
        this.event('org.approval', actor, { id: a.id, kind, state: 'open', answer: '' }, { job: a.job, branch: a.branch }, { approval: a });
        return a;
    }
    save(j, patch, actor, change, data = {}) {
        const from = j.state;
        Object.assign(j, patch, { version: j.version + 1, updated: this.now(), quiet_since: null });
        j.closed = OPEN.includes(j.state) ? null : this.now();
        this.event('org.job', actor, { change, from, to: j.state, version: j.version, owner_kind: j.owner_kind, owner: j.owner, ...data }, { job: j.id, branch: j.to_branch, agent: j.owner }, { job: this.jobView(j) });
        return j;
    }
    fresh(j, version) { if (version != null && version !== j.version) throw new Refusal(409, 'stale', 'This job changed since you looked (version ' + j.version + ' now). Read it again.'); }
    move(j, to, actor, o = {}) {
        const reopen = to === 'requested' && ['done', 'declined'].includes(j.state);
        if (!reopen && !MOVES[j.state].includes(to)) throw new Refusal(409, 'bad_move', 'This job is ' + j.state + ', so it cannot become ' + to + '.');
        if (['blocked', 'declined', 'failed'].includes(to) && !o.reason) throw new Refusal(400, 'reason_needed', 'Say why the job is ' + to + '.');
        if (to === 'done' && !o.result && !j.result) throw new Refusal(400, 'result_needed', 'Say what the result is before the job is done.');
        const w = to === 'waiting' ? o.waiting : null;
        const patch = { state: to, waiting_kind: w?.kind || null, waiting_on: w?.on || null, waiting_note: w?.note || '', reason: o.reason || '' };
        if (o.result) patch.result = o.result;
        if (to === 'review') {
            const other = [...this.members.values()].find(m => m.branch === j.to_branch && m.state === 'ready' && m.agent !== j.owner), person = this.branches.get(j.to_branch).review === 'human' || !other;
            Object.assign(patch, { reviewer_kind: person ? 'human' : 'agent', reviewer: person ? 'owner' : other.agent });
        }
        this.approvals.filter(a => a.job === j.id && a.state === 'open' && (a.kind === 'review' || (a.kind === 'start' && j.state === 'requested'))).forEach(a => { a.state = 'withdrawn'; });
        this.save(j, patch, actor, reopen ? 'reopened' : 'moved', { ...(o.reason ? { reason: o.reason } : {}), ...(o.result ? { result: o.result } : {}), ...(w ? { waiting_kind: w.kind, waiting_on: w.on } : {}) });
        if (to === 'review' && j.reviewer_kind === 'human') this.ask('review', actor, 'Is this finished? ' + j.title, j.result, j);
        return j;
    }
    endWait(j) { return this.save(j, { state: 'working', waiting_kind: null, waiting_on: null, waiting_note: '', reason: '' }, { kind: 'system', id: 'office' }, 'wait_ended', { waiting_kind: j.waiting_kind, waiting_on: j.waiting_on }); }
    answer(a, yes, note) {
        if (a.state !== 'open') throw new Refusal(409, 'already_answered', 'This question is already ' + a.state + '.');
        Object.assign(a, { state: yes ? 'approved' : 'declined', answer: note || '', answered_by: 'owner', answered: this.now() });
        this.event('org.approval', PERSON, { id: a.id, kind: a.kind, state: a.state, answer: a.answer }, { job: a.job, branch: a.branch }, { approval: a });
        const j = this.jobs.get(a.job);
        if (a.kind === 'start' && !yes) this.move(j, 'declined', PERSON, { reason: note || 'A person did not approve this job.' });
        if (a.kind === 'review' && j.state === 'review') this.move(j, yes ? 'done' : 'working', PERSON, { reason: note });
        if (a.kind === 'question' && j?.state === 'waiting' && j.waiting_on === a.id) this.endWait(j);
        return a;
    }
}
export const PERSON = { kind: 'human', id: 'owner' };
export const agent = id => ({ kind: 'agent', id });

// ---------------------------------------------------------------- the routes (office_org/routes.py)
const wrap = (name, value) => ({ [name]: value });
const only = (body, fields) => { const bad = Object.keys(body).filter(k => !fields.includes(k)); if (bad.length) throw new Refusal(400, 'unknown_field', 'Unknown field for this request: ' + bad.join(', ') + '.'); return body; };
const found = (row, what) => { if (!row) throw new Refusal(404, 'not_found', 'There is no such ' + what + ', or you cannot see it.'); return row; };
function read(o, parts, q) {
    const [a, b, c] = parts, limit = Number(q.get('limit') || 50);
    if (a === 'state') return { available: true, can_manage: o.canManage, sign_in: false, passcode: o.office.passcode, ...o.overview(), seq: o.seq, settings: o.settings, members: [...o.members.values()].map(m => o.memberView(m)), approvals: o.approvals.filter(x => x.state === 'open'), practice: o.office.practiceView() };
    if (a === 'overview') return o.overview();
    if (a === 'directory') return { branches: [...o.branches.values()], members: [...o.members.values()].map(m => o.memberView(m)) };
    if (a === 'branches') { const x = found(o.branches.get(b), 'branch'); return wrap('branch', { ...x, health: o.health(b), thread: [...o.threads.values()].find(t => t.kind === 'branch' && t.branch === b)?.id || null }); }
    if (a === 'groups') {
        const group = x => ({ key: 'branch:' + x.id, kind: 'branch', id: x.id, name: x.name, emoji: x.emoji, color: x.color, lead: x.lead || null, sessions: o.sessions(x.id).length, members: [...o.members.values()].filter(m => m.branch === x.id).map(m => ({ agent: m.agent, name: m.name, emoji: m.emoji, role: m.role, providerKind: m.providerKind, lead: x.lead === m.agent, why: m.state === 'ready' ? '' : m.state === 'invited' ? 'not_ready' : m.state })) });
        if (!b) return { groups: [...o.branches.values()].map(group), paused: o.settings.company.paused };
        if (office_.brokenGroups) throw new Refusal(503, 'storage_error', 'The chats cannot be read right now.');
        const x = found(o.branches.get(b.replace(/^branch:/, '')), 'group chat'); return { group: group(x), sessions: o.sessions(x.id).map(t => sessionView(o, t)) };
    }
    if (a === 'threads' && !b) return { threads: [...o.threads.values()].sort((x, y) => y.last - x.last).slice(0, 200).map(t => threadView(o, t)) };
    if (a === 'threads') {
        const t = found(o.threads.get(b), 'conversation'), before = Number(q.get('before') || 2 ** 53), all = o.messages.filter(m => m.thread === b && m.seq < before), page = all.slice(-limit);
        return { thread: threadView(o, t), messages: page, next: all.length > page.length ? page[0].seq : null };
    }
    if (a === 'jobs' && !b) {
        const state = q.get('state'), before = Number(q.get('before') || 2 ** 53);
        let rows = [...o.jobs.values()].filter(j => j.number < before && (!q.get('branch') || j.to_branch === q.get('branch')) && (!state || (state === 'open' ? OPEN.includes(j.state) : state === 'closed' ? !OPEN.includes(j.state) : j.state === state)));
        rows = rows.sort((x, y) => y.number - x.number);
        return { jobs: rows.slice(0, limit).map(j => o.jobView(j)), more: rows.length > limit };
    }
    if (a === 'jobs') {
        const j = found(o.jobs.get(b), 'job');
        if (c === 'events') { const after = Number(q.get('after') || 0), rows = o.events.filter(e => e.job === b && e.seq > after); return { events: rows.slice(0, limit).map(e => e.type === 'org.message' ? { ...e, message: o.messages.find(m => m.id === e.data.message) } : e), next: rows.length > limit ? rows[limit - 1].seq : null }; }
        return wrap('job', { ...o.jobView(j), moves: MOVES[j.state], owner_gone: !!j.owner && j.owner_kind === 'agent' && !o.members.has(j.owner), participants: [], files: o.files.filter(f => f.job === b), approvals: o.approvals.filter(x => x.job === b), children: [...o.jobs.values()].filter(x => x.parent === b).map(x => ({ id: x.id, number: x.number, title: x.title, state: x.state })), deliveries: [] });
    }
    if (a === 'approvals') return { approvals: o.approvals.filter(x => q.get('state') === 'all' || x.state === (q.get('state') || 'open')) };
    if (a === 'memory') return { memory: o.memory.filter(m => !m.retired && m.branch === q.get('branch')).sort((x, y) => y.created - x.created) };
    if (a === 'playbooks') return { playbooks: o.playbooks };
    if (a === 'settings') return { settings: o.settings };
    if (a === 'deliveries') return { deliveries: o.deliveries.filter(d => !q.get('state') || d.state === q.get('state')) };
    if (a === 'catchup') { const since = Number(q.get('since') || 0); return { since: 0, seq: o.seq, jobs: [...o.jobs.values()].filter(j => j.updated > since).sort((x, y) => y.updated - x.updated).slice(0, 100), messages: [], memory: [], needs: o.needs(), more: false }; }
    if (a === 'search') {
        const words = q.get('q').toLowerCase().split(/\s+/), hit = s => words.every(w => s.toLowerCase().includes(w));
        return { query: q.get('q'), jobs: [...o.jobs.values()].filter(j => hit('#' + j.number + ' ' + j.title + ' ' + j.goal)).slice(0, limit).map(j => o.jobView(j)), messages: o.messages.filter(m => hit(m.text)).slice(-20), memory: o.memory.filter(m => hit(m.text)), files: o.files.filter(f => hit(f.name)), members: [...o.members.values()].filter(m => hit(m.name)).slice(0, 20).map(m => o.memberView(m)) };
    }
    throw new Refusal(404, 'not_found', 'There is no such address in Teams.');
}
const office_ = { brokenGroups: false };
/** While on, the list of a branch's chats cannot be read. */
export const breakGroups = on => { office_.brokenGroups = on; };
function sessionView(o, t) {
    const all = o.messages.filter(m => m.thread === t.id), last = all.at(-1);
    return { id: t.id, group: 'branch:' + t.branch, title: t.title || '', created: t.created, last: t.last, messages: all.length, last_message: last ? { id: last.id, author_kind: last.author_kind, author: last.author, at: last.at, text: last.text.slice(0, 200) } : null, paused: t.paused, turns: [] };
}
function threadView(o, t) {
    const last = o.messages.filter(m => m.thread === t.id).pop(), j = o.jobs.get(t.job), { key, ...view } = t;
    return { ...view, parties: [t.a, t.b].filter(Boolean).map(s => ({ kind: s.split(':')[0], id: s.slice(s.indexOf(':') + 1) })), last_message: last ? { id: last.id, author_kind: last.author_kind, author: last.author, at: last.at, text: last.text.slice(0, 200) } : null, ...(j ? { job_title: j.title, job_number: j.number } : {}) };
}
function change(o, parts, body) {
    const [a, b, c] = parts;
    if (a === 'groups' && c === 'sessions') { only(body, ['requestId']); return wrap('session', sessionView(o, o.session(found(o.branches.get(b.replace(/^branch:/, '')), 'group chat').id, PERSON))); }
    if (a === 'messages') {
        only(body, ['to', 'thread', 'text', 'mentions', 'reply_to', 'job', 'requestId']);
        if (!body.text?.trim()) throw new Refusal(400, 'missing', 'The message is missing.');
        const to = body.thread || body.to || '';
        const t = to.startsWith('thr_') ? found(o.threads.get(to), 'conversation') : to.startsWith('job_') ? o.thread('job', { job: found(o.jobs.get(to), 'job').id }) : to.startsWith('branch:') ? o.thread('branch', { branch: found(o.branches.get(to.slice(7)), 'branch').id }) : (() => {
            const m = found(o.members.get(to.replace(/^agent:/, '')), 'agent');
            if (m.state === 'not_invited') throw new Refusal(409, 'not_invited', m.name + ' has not been invited yet.');
            return o.thread('direct', { a: 'agent:' + m.agent, b: 'human:owner' });
        })();
        t.paused = false;
        const m = o.say(t, PERSON, body.text, { mentions: body.mentions || [], reply_to: body.reply_to || null }), j = o.jobs.get(t.job);
        const woke = [...new Set([...(body.mentions || []), ...(t.kind === 'direct' ? [t.a.slice(6)] : []), ...(j?.owner_kind === 'agent' && OPEN.includes(j.state) ? [j.owner] : [])])];
        if (j?.state === 'waiting' && j.waiting_kind === 'human') o.endWait(j);
        return wrap('message', { ...m, woke: o.practice ? [] : woke, not_woken: o.practice ? woke.map(w => ({ agent: w, why: 'practice' })) : [] });
    }
    if (a === 'jobs' && !b) { const { requestId, ...f } = only(body, ['title', 'goal', 'done_when', 'to_branch', 'to_agent', 'duty', 'priority', 'due', 'parent', 'requestId']); return wrap('job', { ...o.jobView(o.create(PERSON, f)), route: {}, notices: [] }); }
    if (a === 'jobs') {
        const j = found(o.jobs.get(b), 'job');
        if (c !== 'nudge' && body.version == null) throw new Refusal(400, 'version_needed', 'Say which version you changed (version).');
        o.fresh(j, c === 'nudge' ? null : body.version);
        if (c === 'move') { only(body, ['to', 'version', 'reason', 'result', 'waiting', 'requestId']); return wrap('job', { ...o.jobView(o.move(j, body.to, PERSON, body)), notices: [] }); }
        if (c === 'takeover') {
            only(body, ['to', 'note', 'version', 'requestId']);
            const m = body.to == null ? null : found(o.members.get(body.to), 'agent');
            o.save(j, { owner_kind: m ? 'agent' : 'human', owner: m ? m.agent : 'owner', to_branch: m ? m.branch : j.to_branch, offer: null }, PERSON, 'taken_over', body.note ? { note: body.note } : {});
            o.say(o.thread('job', { job: j.id }), { kind: 'system', id: 'office' }, (m ? m.name : 'A person') + ' now has this job.' + (body.note ? '\n' + body.note : ''));
            return wrap('job', { ...o.jobView(j), running: [] });
        }
        if (c === 'handoff') { only(body, ['to', 'note', 'version', 'requestId']); const was = j.offer; o.save(j, { offer: body.to ? { to: body.to, by: 'owner', note: body.note || '', at: o.now() } : null }, PERSON, body.to ? 'offered' : 'offer_withdrawn'); o.event('org.handoff', PERSON, { state: body.to ? 'offered' : 'withdrawn', to: body.to || was.to, by: 'owner' }, { job: j.id, branch: j.to_branch }, { handoff: o.jobView(j) }); return wrap('job', o.jobView(j)); }
        if (c === 'nudge') { only(body, ['note', 'requestId']); return wrap('message', { ...o.say(o.thread('job', { job: j.id }), PERSON, body.note, { meta: { nudge: true } }), woke: [j.owner], not_woken: [] }); }
    }
    if (a === 'approvals') { only(body, ['approved', 'note', 'requestId']); return wrap('approval', o.answer(found(o.approvals.find(x => x.id === b), 'question'), body.approved, body.note)); }
    if (a === 'branches') { const x = found(o.branches.get(b), 'branch'); only(body, ['purpose', 'duties', 'lead', 'accepts', 'accepts_list', 'autonomy', 'review', 'duty_rule', 'limits', 'updated']); Object.assign(x, body, { updated: o.now() }); o.event('org.branch', PERSON, { changed: Object.keys(body) }, { branch: b }, { branch: x }); return wrap('branch', x); }
    if (a === 'members' && c === 'key') { only(body, ['action']); return wrap('key', body.action === 'issue' ? { agent: b, key: 'mvo_agent_' + randomUUID(), prefix: 'mvo_agent_', created: o.now() } : { agent: b, revoked: true }); }
    if (a === 'members') { const m = found(o.members.get(b), 'agent'); const { invited, ...rest } = only(body, ['role', 'duties', 'paused', 'invited', 'updated']); Object.assign(m, rest, { updated: o.now() }); if (invited === false) m.state = 'not_invited'; o.event('org.member', PERSON, { changed: Object.keys(body) }, { agent: b, branch: m.branch }, { member: o.memberView(m) }); return wrap('member', o.memberView(m)); }
    if (a === 'invites') {
        const names = b ? [b] : only(body, ['agents']).agents;
        for (const k of names) { const m = found(o.members.get(k), 'agent'); Object.assign(m, { state: 'invited', orientation: {}, updated: o.now() }); o.event('org.member', PERSON, { changed: ['state'], state: 'invited' }, { agent: k, branch: m.branch }, { member: o.memberView(m) }); }
        return { members: names.map(k => o.memberView(o.members.get(k))) };
    }
    if (a === 'memory' && !b) { only(body, ['text', 'kind', 'branch', 'job', 'requestId']); const m = { id: o.id('mem'), branch: body.branch, kind: body.kind, text: body.text, source_job: body.job || null, by_kind: 'human', by: 'owner', created: o.now(), retired: null }; o.memory.push(m); o.event('org.memory', PERSON, { id: m.id, change: 'added', kind: m.kind }, { branch: m.branch }, { memory: m }); return wrap('memory', m); }
    if (a === 'memory') { const m = found(o.memory.find(x => x.id === b), 'note'); m.retired = o.now(); o.event('org.memory', PERSON, { id: b, change: 'retired', kind: m.kind }, { branch: m.branch }, { memory: m }); return wrap('memory', m); }
    if (a === 'playbooks' && c === 'run') { only(body, ['note', 'requestId']); const p = found(o.playbooks.find(x => x.id === b), 'playbook'); return { run: 'run_1', job: o.jobView(o.create(PERSON, p.steps[0])) }; }
    if (a === 'playbooks' && c === 'delete') { o.playbooks = o.playbooks.filter(x => x.id !== b); o.event('org.playbook', PERSON, { id: b, change: 'deleted' }, {}); return wrap('playbook', { id: b }); }
    if (a === 'playbooks') {
        only(body, ['branch', 'name', 'steps', 'enabled', 'version']);
        for (const s of body.steps) { only(s, ['title', 'goal', 'done_when', 'to_branch', 'to_agent', 'duty', 'priority']); if (!s.to_branch && !s.to_agent) throw new Refusal(400, 'missing', 'Every step needs a team or an agent.'); }
        let p = b && found(o.playbooks.find(x => x.id === b), 'playbook');
        if (p) { if (body.version !== p.version) throw new Refusal(409, 'stale', 'This playbook changed since you looked.'); Object.assign(p, body, { version: p.version + 1 }); }
        else { p = { id: o.id('pbk'), enabled: true, created: o.now(), updated: o.now(), ...body, version: 1 }; o.playbooks.push(p); }
        o.event('org.playbook', PERSON, { id: p.id, change: 'changed', name: p.name }, { branch: p.branch }, { playbook: p });
        return wrap('playbook', p);
    }
    if (a === 'pause') { only(body, ['paused', 'stop_running']); o.settings.company.paused = body.paused; o.event('org.settings', PERSON, { changed: ['company'] }, {}, { settings: o.settings }); return { paused: body.paused, running: [] }; }
    if (a === 'limits') {
        only(body, ['branch', 'off', 'accepted']);
        if (body.off && body.accepted !== true) throw new Refusal(400, 'accept_costs', 'Without limits agents can use a lot, and you carry all of it. Confirm that first.');
        const row = body.off ? { at: o.now(), by: 'owner', accepted: 'costs-1' } : null, x = body.branch === null ? null : found(o.branches.get(body.branch), 'branch');
        if (x) { x.limits_off = row; if (row) o.settings.limitsOff.branches[x.id] = row; else delete o.settings.limitsOff.branches[x.id]; o.event('org.branch', PERSON, { changed: ['limits_off'], off: body.off }, { branch: x.id }, { branch: x }); }
        else { o.settings.limitsOff.office = row; o.event('org.settings', PERSON, { changed: ['limitsOff'] }, {}, { settings: o.settings }); }
        return { settings: o.settings };
    }
    if (a === 'settings') { only(body, ['limits', 'turnsAtOnce', 'quietMinutes', 'writesPerHour', 'files']); Object.assign(o.settings.limits, body.limits); if (body.quietMinutes) o.settings.quietMinutes = body.quietMinutes; if (body.writesPerHour) o.settings.writesPerHour = body.writesPerHour; if (body.turnsAtOnce) o.settings.turnsAtOnce = body.turnsAtOnce; Object.assign(o.settings.files, body.files); o.event('org.settings', PERSON, { changed: Object.keys(body) }, {}, { settings: o.settings }); return wrap('settings', o.settings); }
    if (a === 'deliveries') { only(body, ['action']); const d = found(o.deliveries.find(x => x.id === b), 'delivery'); d.state = { delivered: 'delivered', resend: 'queued', cancel: 'cancelled' }[body.action]; o.event('org.delivery', PERSON, { id: b, state: d.state, reason: d.reason }, { agent: d.agent, job: d.job }, { delivery: d }); return wrap('delivery', d); }
    throw new Refusal(404, 'not_found', 'There is no such address in Teams.');
}

// ---------------------------------------------------------------- the server
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

// The office's own layout to go with dayCompany(): the same branches, and who is in them.
export const LAYOUT = { ...FIXTURES['/api/office-config'], branches: [{ id: 'HQ', name: 'Headquarters', emoji: '⚡', color: '#e0a800' }, { id: 'LAB', name: 'Research Lab', emoji: '🔬', color: '#3f8cff' }, { id: 'PRESS', name: 'Print and Publishing', emoji: '🖨️', color: '#3fb58b' }],
    agents: [['alpha', 'Alpha', 'HQ'], ['beta', 'Beta', 'LAB'], ['gamma', 'Gamma', 'LAB']].map(([id, name, branch]) => ({ id, statusKey: id, name, branch })) };

/** Starts the offline office around a company. fixtures: more or other answers for the page's own requests. */
export async function startOffice(company, { fixtures = {}, organization = true } = {}) {
    const answers = { ...FIXTURES, '/api/access/status': { protected: false, authenticated: true, viaLoopback: true, canManage: true }, ...fixtures }, sockets = new Set();
    const office = { company, practice: null, refused: [], requests: [], down: false, delay: 0, organization, passcode: false, signedIn: true, failNext: null, loseNext: 0,
        practiceView() { const p = office.practice; return p ? { exists: true, step: p.step, steps: PRACTICE_STEPS.length, waiting_for: p.waitingFor || null, ended: '', finished: p.step >= PRACTICE_STEPS.length } : { exists: false }; } };
    company.office = office;
    const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (office.down) { req.socket.destroy(); return; }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks), p = url.pathname;
        if (p.startsWith('/api/org/') && office.organization) {
            office.requests.push(req.method + ' ' + p.slice(9) + url.search);
            try {
                if (office.delay) await new Promise(r => setTimeout(r, office.delay));
                const parts = p.slice(9).split('/').map(decodeURIComponent);
                let o = office.company;
                // (with a passcode only a signed-in page is answered; /state says so and nothing else)
                if (office.passcode && !office.signedIn) {
                    if (parts[0] === 'state') return send(res, 200, { ok: true, available: true, can_manage: false, sign_in: true, passcode: true });
                    throw req.method === 'GET' ? new Refusal(403, 'sign_in_needed', 'Sign in on the office page to see the teams.') : new Refusal(403, 'forbidden', 'Only the office owner can change the teams (sign in on the office page).');
                }
                if (parts[0] === 'practice') { if (req.method === 'POST') practice(office, JSON.parse(raw).action); return send(res, 200, { ok: true, practice: office.practiceView() }); }
                if (url.searchParams.get('space') === 'practice') o = office.practice;
                if (!o) throw new Refusal(404, 'no_practice', 'There are no practice teams yet.');
                if (parts[0] === 'stream') return stream(o, req, res, url);
                if (office.failNext && req.method === office.failNext.method) { const f = office.failNext; office.failNext = null; throw new Refusal(f.status, f.error, f.message); }
                if (req.method === 'GET' && parts[0] === 'files') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' }); return res.end('file'); }
                if (req.method === 'GET') return send(res, 200, { ok: true, ...read(o, parts, url.searchParams) });
                if (!o.canManage) throw new Refusal(403, 'forbidden', 'Only the office owner can change the teams (sign in on the office page).');
                if (parts[0] === 'files') { const f = { id: o.id('fil'), job: url.searchParams.get('job'), name: url.searchParams.get('name'), mime: req.headers['content-type'], size: raw.length, by_kind: 'human', by: 'owner', created: o.now() }; o.files.push(f); o.event('org.file', PERSON, { id: f.id, name: f.name, size: f.size }, { job: f.job }, { file: f }); return send(res, 200, { ok: true, file: f }); }
                const body = JSON.parse(raw), known = body.requestId && o.requests.get(body.requestId);
                const answer = known || change(o, parts, body);
                if (body.requestId) o.requests.set(body.requestId, answer);
                o.log.push({ path: parts.join('/'), body, repeated: !!known });
                if (office.loseNext > 0) { office.loseNext -= 1; req.socket.destroy(); return; }
                return send(res, 200, { ok: true, ...answer });
            } catch (e) {
                if (!(e instanceof Refusal)) { console.error(e); return send(res, 500, { ok: false, error: 'broken', message: String(e) }); }
                return send(res, e.status, { ok: false, error: e.error, message: e.message });
            }
        }
        if (p === '/api/office-life/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.write('retry: 60000\n\n'); }
        // (a browser on another computer: not signed in means not signed in, see vo_access.RequestAccess.status)
        if (p === '/api/access/status' && office.passcode) return send(res, 200, { protected: true, authenticated: office.signedIn, viaLoopback: false, canManage: office.signedIn });
        if (Object.hasOwn(answers, p)) { const v = typeof answers[p] === 'function' ? answers[p](url) : answers[p]; return send(res, v?.__status || 200, v); }
        if (req.method !== 'GET' && req.method !== 'HEAD') { office.refused.push(req.method + ' ' + p); return send(res, 403, { ok: false, error: 'offline_office' }); }
        const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1)), file = path.resolve(APP, rel), type = TYPES[path.extname(file)];
        if (!file.startsWith(APP + path.sep) || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, {});
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(INTEGRATION.some(s => s.file === rel) && office.organization ? integrated(rel, fs.readFileSync(file, 'utf8')) : fs.readFileSync(file));
    });
    server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    let port = PORTS[0];
    for (; port <= PORTS[1]; port += 1) {
        const free = await new Promise((ok, no) => { server.once('error', e => (e.code === 'EADDRINUSE' ? ok(false) : no(e))); server.listen(port, '127.0.0.1', () => ok(true)); });
        if (free) break;
        server.removeAllListeners('error');
    }
    if (port > PORTS[1]) throw new Error('No free port from ' + PORTS.join(' to '));
    office.url = 'http://127.0.0.1:' + port;
    /** The office goes away: every connection breaks, and none is taken until up(). */
    office.goDown = () => { office.down = true; sockets.forEach(s => s.destroy()); };
    office.comeUp = () => { office.down = false; };
    /** Ends the page streams (a server that closed them), and makes the next one start over when resync is true. */
    office.dropStreams = (resync = false) => { for (const o of [office.company, office.practice].filter(Boolean)) { if (resync) { o.base = o.seq; o.ring = []; } o.streams.forEach(s => s.end()); o.streams.clear(); } };
    office.close = () => new Promise(r => { sockets.forEach(s => s.destroy()); server.close(r); });
    return office;
}
function stream(o, req, res, url) {
    const since = url.searchParams.get('since');
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.write('retry: 3000\n: seq ' + o.seq + '\n\n');
    if (since != null && Number(since) < o.base) res.write('data: ' + JSON.stringify({ type: 'resync', reason: 'history' }) + '\n\n');
    else o.ring.filter(f => since != null && f.seq > Number(since)).forEach(f => res.write('id: ' + f.seq + '\ndata: ' + JSON.stringify(f) + '\n\n'));
    o.streams.add(res);
    const beat = setInterval(() => res.write(': hb\n\n'), 15000);
    req.socket.on('close', () => { clearInterval(beat); o.streams.delete(res); });
}

// ---------------------------------------------------------------- companies to look at
/** A small company in the middle of its day: every state of a job, questions, a stopped conversation, a lost note. */
export function dayCompany() {
    const o = new OrgFixture();
    const at = ms => { o.clock = NOW - ms; };
    at(3 * DAY);
    o.addBranch('HQ', 'Headquarters', { emoji: '⚡', color: '#e0a800', lead: 'alpha', purpose: 'Plans the work and talks to customers.', duties: ['planning', 'customers'] });
    o.addBranch('LAB', 'Research Lab', { emoji: '🔬', color: '#3f8cff', lead: 'beta', purpose: 'Finds things out and checks facts.', duties: ['research', 'fact checking'], review: 'other' });
    o.addBranch('PRESS', 'Print and Publishing', { emoji: '🖨️', color: '#3fb58b', purpose: '', review: 'human', autonomy: 'ask' });
    o.addMember('alpha', 'Alpha', 'HQ', { emoji: '🤖', role: 'Front desk', duties: ['planning'] });
    o.addMember('beta', 'Beta', 'LAB', { emoji: '🦊', role: 'Head of research', duties: ['research'], providerKind: 'hermes' });
    o.addMember('gamma', 'Gamma', 'LAB', { emoji: '🐙', role: 'Fact checker', duties: ['fact checking'], providerKind: 'opencode' });
    o.addMember('delta', 'Delta', 'PRESS', { emoji: '🦉', role: 'Editor', duties: ['editing'] });
    o.addMember('echo', 'Echo', 'PRESS', { emoji: '🐝', state: 'not_invited' });
    o.addMember('fox', 'Fox', 'HQ', { emoji: '🐺', state: 'needs_attention', orientation: { reason: 'It answered with the wrong team lead twice.' } });
    const hq = o.thread('branch', { branch: 'HQ' });
    o.say(hq, PERSON, 'Good morning everybody!'); o.say(hq, agent('alpha'), 'Good morning. The newsletter goes out on Friday, I will ask the lab for the numbers.');
    // finished, with a full story to replay
    at(26 * HOUR);
    const done = o.create(agent('alpha'), { title: 'Collect the numbers for the newsletter', goal: 'Visitors, new customers and the three most read articles of this month. Please say where each number comes from.', done_when: 'Every number has a source.', to_branch: 'LAB', duty: 'research' });
    const talk = o.thread('job', { job: done.id });
    at(25.9 * HOUR); o.say(talk, agent('beta'), 'Do you want this month so far, or the last full month?', { mentions: ['alpha'], meta: { question: true } });
    at(25.8 * HOUR); o.say(talk, agent('alpha'), 'The last full month, please.');
    at(25.7 * HOUR); o.move(done, 'accepted', agent('beta')); at(25.6 * HOUR); o.move(done, 'working', agent('beta'));
    at(25 * HOUR); const q = o.ask('question', agent('beta'), 'May I use the paid statistics service?', 'It costs 2 euros once.', done); o.move(done, 'waiting', agent('beta'), { waiting: { kind: 'approval', on: q.id, note: '' } });
    at(24 * HOUR); o.answer(q, true, 'Yes, once.');
    at(22 * HOUR); o.move(done, 'review', agent('beta'), { result: 'Visitors: 4,812 (statistics service)\nNew customers: 36 (customer list)\nMost read: "Opening day", "Our bread", "Meet the team"' });
    at(21 * HOUR); o.move(done, 'working', agent('gamma'), { reason: 'The number of customers does not match the list.' });
    at(20 * HOUR); o.move(done, 'review', agent('beta'), { result: 'Visitors: 4,812 (statistics service)\nNew customers: 34 (customer list, counted again)\nMost read: "Opening day", "Our bread", "Meet the team"' });
    at(19 * HOUR); o.move(done, 'done', agent('gamma'));
    // one of each open state
    at(5 * HOUR);
    const working = o.create(PERSON, { title: 'Write the newsletter for Friday', goal: 'Half a page, friendly, with the numbers from the lab.', done_when: 'I can send it without changing anything.', to_agent: 'delta', priority: 'high' });
    at(4.8 * HOUR); o.move(working, 'accepted', agent('delta')); o.move(working, 'working', agent('delta')); o.say(o.thread('job', { job: working.id }), agent('delta'), 'I have a first draft. I am checking the names now.');
    at(4 * HOUR);
    const asks = o.create(PERSON, { title: 'Find a new supplier for flour', goal: 'Ours is closing at the end of the month.', to_branch: 'LAB', duty: 'research' });
    o.move(asks, 'accepted', agent('beta')); o.move(asks, 'working', agent('beta'));
    at(2 * HOUR); const pay = o.ask('question', agent('beta'), 'May I order a sample from two suppliers?', 'Together 18 euros. Without a sample I can only compare prices.', asks); o.move(asks, 'waiting', agent('beta'), { waiting: { kind: 'approval', on: pay.id, note: '' } });
    at(90 * MIN);
    const person = o.create(agent('alpha'), { title: 'Answer the letter from the city', goal: 'They ask when we can show them the new rooms.', to_agent: 'alpha' });
    o.move(person, 'accepted', agent('alpha')); o.move(person, 'working', agent('alpha')); o.say(o.thread('job', { job: person.id }), agent('alpha'), 'Which day suits you for the visit?'); o.move(person, 'waiting', agent('alpha'), { waiting: { kind: 'human', on: 'owner', note: 'Which day suits you for the visit?' } });
    at(80 * MIN);
    const start = o.create(agent('beta'), { title: 'Print the report of the lab', goal: 'Ten copies, both sides.', to_agent: 'delta' });
    at(70 * MIN);
    const stuck = o.create(PERSON, { title: 'Sort last year’s photos', goal: 'By month, and delete the blurred ones.', to_agent: 'gamma' });
    o.move(stuck, 'accepted', agent('gamma')); o.move(stuck, 'working', agent('gamma')); o.move(stuck, 'blocked', agent('gamma'), { reason: 'The folder is locked. I need somebody to open it.' });
    at(60 * MIN);
    const review = o.create(PERSON, { title: 'Design a sign for the door', goal: 'With our opening hours.', to_agent: 'delta' });
    o.move(review, 'accepted', agent('delta')); o.move(review, 'working', agent('delta')); o.move(review, 'review', agent('delta'), { result: 'The sign is ready: opening hours in large letters, the logo below.' });
    at(50 * MIN);
    const waits = o.create(agent('gamma'), { title: 'Check the names in the newsletter', goal: 'Compare them with the staff list.', to_agent: 'gamma' });
    o.move(waits, 'accepted', agent('gamma')); o.move(waits, 'waiting', agent('gamma'), { waiting: { kind: 'agent', on: 'delta', note: 'The draft of the newsletter.' } });
    at(45 * MIN); const nobody = o.create(PERSON, { title: 'Water the plants', goal: 'Twice a week.', to_branch: 'PRESS' });
    at(40 * MIN);
    const offered = o.create(PERSON, { title: 'Update the staff list', goal: 'Two people joined.', to_agent: 'alpha' });
    o.move(offered, 'accepted', agent('alpha')); o.save(offered, { offer: { to: 'gamma', by: 'alpha', note: 'You know the list best.', at: o.now() } }, agent('alpha'), 'offered'); o.event('org.handoff', agent('alpha'), { state: 'offered', to: 'gamma', by: 'alpha' }, { job: offered.id, branch: 'HQ' }, { handoff: o.jobView(offered) });
    at(30 * MIN);
    const direct = o.thread('direct', { a: 'agent:beta', b: 'human:owner' });
    o.say(direct, PERSON, 'How is the lab today?'); o.say(direct, agent('beta'), 'Quiet. I am waiting for your OK for the flour samples, then I can compare them.\n\nWhat I have so far:\n- **Mill Street**: cheapest, delivers on Mondays\n- **Three Brothers**: a little more, delivers every day\n\nTheir price list: https://example.com/prices');
    const pair = o.thread('direct', { a: 'agent:alpha', b: 'agent:gamma' });
    o.say(pair, agent('alpha'), 'Thank you!'); o.say(pair, agent('gamma'), 'You are welcome!'); pair.paused = true;
    o.approvals.push({ id: o.id('apr'), kind: 'thread', job: null, thread: pair.id, asked_by_kind: 'system', asked_by: 'office', branch: 'HQ', title: 'May Alpha and Gamma go on talking?', detail: '', data: {}, state: 'open', answer: '', answered_by: null, created: o.now(), answered: null });
    o.deliveries.push({ id: o.id('dlv'), agent: 'gamma', reason: 'mention', thread: hq.id, job: null, message: null, state: 'uncertain', attempts: 1, not_before: 0, run_id: null, error: 'The connection to its provider broke while the note was on the way.', created: o.now(), updated: o.now(), sent: o.now(), held: '', held_why: '' });
    o.memory.push({ id: o.id('mem'), branch: 'LAB', kind: 'decision', text: 'We only use numbers that have a source.', source_job: done.id, by_kind: 'agent', by: 'gamma', created: o.now(), retired: null }, { id: o.id('mem'), branch: 'LAB', kind: 'howto', text: 'The customer list is counted on the first of the month.', source_job: null, by_kind: 'human', by: 'owner', created: o.now() - DAY, retired: null });
    o.playbooks.push({ id: o.id('pbk'), branch: 'LAB', name: 'Monthly numbers', enabled: true, version: 1, created: o.now(), updated: o.now(), steps: [{ title: 'Collect the numbers', goal: 'Visitors and customers.', done_when: '', duty: 'research', priority: 'normal', to_branch: 'LAB' }, { title: 'Check them', goal: '', done_when: '', duty: '', priority: 'normal', to_agent: 'gamma' }, { title: 'Print the report', goal: '', done_when: '', duty: '', priority: 'normal', to_branch: 'PRESS' }] });
    o.files.push({ id: o.id('fil'), job: done.id, name: 'numbers.csv', mime: 'text/csv', size: 18233, by_kind: 'agent', by: 'beta', created: o.now() });
    o.clock = 0;
    o.named = { done, working, asks, person, start, stuck, review, waits, nobody, offered, hq, direct, pair, pay, talk };
    return o;
}
/** Nobody was invited yet. */
export function newCompany({ agents = 4 } = {}) {
    const o = new OrgFixture();
    o.addBranch('HQ', 'Headquarters', { emoji: '⚡', color: '#e0a800' });
    o.addBranch('LAB', 'Research Lab', { emoji: '🔬', color: '#3f8cff' });
    ['Alpha', 'Beta', 'Gamma', 'Delta', 'Echo', 'Fox'].slice(0, agents).forEach((n, i) => o.addMember(n.toLowerCase(), n, i % 2 ? 'LAB' : 'HQ', { emoji: ['🤖', '🦊', '🐙', '🦉', '🐝', '🐺'][i], state: 'not_invited' }));
    return o;
}
/** A big one: 40 branches, 200 agents, 5,000 jobs, and names as long as people make them. */
export function bigCompany({ branches = 40, agents = 200, jobs = 5000 } = {}) {
    const o = new OrgFixture(), long = 'Department for International Customer Relationships and Special Projects';
    for (let i = 0; i < branches; i += 1) o.addBranch('b' + i, i ? 'Branch ' + (i + 1) : long, { emoji: ['⚡', '🔬', '🎨', '📦', '🛎️'][i % 5], color: ['#e0a800', '#3f8cff', '#c774e8', '#3fb58b', '#e05d5d'][i % 5], purpose: i % 3 ? 'Purpose of branch ' + (i + 1) : '', lead: 'a' + i });
    for (let i = 0; i < agents; i += 1) o.addMember('a' + i, i ? 'Agent ' + (i + 1) : 'Maximiliane-Alexandra von Hohenzollern-Sigmaringen (Customer Support, Night Shift)', 'b' + (i % branches), { emoji: i % 4 ? '🤖' : '', role: 'Works on topic ' + (i % 17), duties: ['topic ' + (i % 17)] });
    const states = ['done', 'done', 'done', 'working', 'done', 'accepted', 'done', 'cancelled', 'done', 'requested'];
    for (let i = 0; i < jobs; i += 1) {
        const a = 'a' + (i % agents), at = NOW - (jobs - i) * 7 * MIN, state = i % 499 === 498 ? 'blocked' : states[i % states.length];
        const id = 'job_big' + String(i + 1).padStart(6, '0');
        o.jobs.set(id, { id, number: i + 1, title: i % 97 ? 'Job number ' + (i + 1) : 'A job with a very long title that somebody wrote because they wanted to explain everything in the title already ' + (i + 1), goal: 'Goal ' + (i + 1), done_when: '', from_kind: 'human', from_id: 'owner', from_branch: null, to_branch: 'b' + ((i % agents) % branches),
            owner_kind: 'agent', owner: a, reviewer_kind: null, reviewer: null, state, waiting_kind: null, waiting_on: null, waiting_note: '', reason: state === 'blocked' ? 'Something is in the way.' : '', duty: '', priority: 'normal', due: null, parent: null, playbook: null, run: null, step: null, result: state === 'done' ? 'Result ' + (i + 1) : '', offer: null, version: 3, created: at, updated: at + 5 * MIN, closed: state === 'done' ? at + 5 * MIN : null });
    }
    return o;
}

// ---------------------------------------------------------------- the practice recording (a short one)
const PRACTICE_STEPS = [
    p => p.say(p.thread('branch', { branch: 'practice-desk' }), agent('practice-robin'), 'Good morning! The bakery ordered a poster for its opening.'),
    p => { p.poster = p.create(agent('practice-robin'), { title: 'Design the bakery’s opening poster', goal: 'An A2 poster for Saturday.', to_branch: 'practice-studio', duty: 'posters' }); },
    p => { p.move(p.poster, 'accepted', agent('practice-sage')); p.move(p.poster, 'working', agent('practice-sage')); },
    p => { const q = p.ask('question', agent('practice-sage'), 'May we use gold ink on the poster?', 'It looks great and costs a little more.', p.poster); p.move(p.poster, 'waiting', agent('practice-sage'), { waiting: { kind: 'approval', on: q.id, note: '' } }); },
    p => p.move(p.poster, 'review', agent('practice-sage'), { result: 'The poster is ready: a loaf as the rising sun.' }),
    p => p.move(p.poster, 'done', agent('practice-wren')),
];
function practice(office, action) {
    if (action === 'remove') { office.practice?.streams.forEach(s => s.end()); office.practice = null; return; }
    if (action === 'start') {
        if (office.practice) return;
        const p = office.practice = new OrgFixture({ practice: true });
        p.office = office;
        p.addBranch('practice-desk', 'Front Desk', { emoji: '🛎️', color: '#4f8cff', lead: 'practice-robin', purpose: 'Takes orders and keeps customers posted.' });
        p.addBranch('practice-studio', 'Studio', { emoji: '🎨', color: '#c774e8', lead: 'practice-sage', purpose: 'Designs everything we print.', review: 'other' });
        p.addMember('practice-robin', 'Robin', 'practice-desk', { emoji: '🧑‍💼', role: 'Front desk lead', providerKind: 'practice' });
        p.addMember('practice-sage', 'Sage', 'practice-studio', { emoji: '🧑‍🎨', role: 'Designer', duties: ['posters'], providerKind: 'practice' });
        p.addMember('practice-wren', 'Wren', 'practice-studio', { emoji: '🧐', role: 'Proofreader', providerKind: 'practice' });
        Object.defineProperty(p, 'waitingFor', { get() { return this.approvals.find(a => a.state === 'open')?.id; } });
        return;
    }
    const p = office.practice;
    if (p.waitingFor || p.step >= PRACTICE_STEPS.length) return;
    PRACTICE_STEPS[p.step](p);
    p.step += 1;
}

// ---------------------------------------------------------------- a browser page on it
export async function openOffice(browser, office, { viewport = { width: 1440, height: 900 }, phone = false, preset = 'classic', theme = 'dark', zoom = 1, language = '', context: more = {}, wait = true } = {}) {
    const context = await browser.newContext({ viewport: zoom === 1 ? viewport : { width: Math.round(viewport.width / zoom), height: Math.round(viewport.height / zoom) }, deviceScaleFactor: zoom, isMobile: phone, hasTouch: phone, ...more });
    await context.addInitScript(([p, t, l]) => { try { localStorage.setItem('vo-ui-preset', p); localStorage.setItem('vo-ui-theme', t); if (l) localStorage.setItem('vo-ui-language', l); } catch { /* no storage */ } }, [preset, theme, language]);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    // (an error told to the person is an error of the test, unless the test expects it and takes it out)
    await page.exposeFunction('orgToldAnError', text => { errors.push('told the person: ' + text); });
    await page.addInitScript(() => new MutationObserver(all => all.forEach(m => m.addedNodes.forEach(n => { if (n.classList?.contains('vo-toast--error')) window.orgToldAnError(n.textContent); }))).observe(document, { childList: true, subtree: true }));
    await page.goto(office.url + '/', { waitUntil: 'domcontentloaded' });
    if (wait) await page.waitForFunction(() => window.agents && window.agents.length > 0 && window.VOOrg && window.VOOrg.client('office').state.status !== 'boot', null, { timeout: 30000 });
    return { context, page, errors };
}
/** Opens the Company window on a route and waits until it is still. */
export async function openCompany(page, route = {}) {
    await page.evaluate(r => window.VOOrg.open(r), route);
    await page.waitForFunction(() => window.VOOrg.isOpen && window.VOOrg.client(window.VOOrg.kind).state.status === 'ready');
    await settle(page);
}
export async function settle(page) {
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.vo-org-window .vo-org-loading')).some(n => n.getClientRects().length), null, { timeout: 15000 });
    await page.waitForTimeout(180);
}
export async function shot(page, name) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }
