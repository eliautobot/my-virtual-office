/* Organization layer, the parts without a page (contract sections 4, 5 and 9): what the server's records mean.
 *
 * The server speaks in the names of its tables (done_when, to_branch...). normalize.* turns every record into one
 * shape for the screens, in this one place. The rest answers a person's questions from recorded facts only:
 * facts(job) who has it, why, what it waits on and what happens next; canMove(from, to) what may be done with it;
 * eventLine(event) one line of the timeline; replay(events) the steps of a replay and what the office acts out.
 * Texts are [key, values] pairs of text.js, so every caller can say them in the interface language.
 * No DOM here: tests/test_org_ui_model.mjs runs it in node. */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- the state machine (contract section 4)
  var MOVES = {
    requested: ['accepted', 'declined', 'cancelled'],
    accepted: ['working', 'waiting', 'blocked', 'declined', 'cancelled'],
    working: ['waiting', 'review', 'blocked', 'done', 'failed', 'cancelled'],
    waiting: ['working', 'blocked', 'failed', 'cancelled'],
    review: ['done', 'working', 'cancelled'],
    blocked: ['working', 'waiting', 'failed', 'cancelled'],
    failed: ['working', 'cancelled'],
    done: [], declined: [], cancelled: []
  };
  var STATES = Object.keys(MOVES);
  var FINAL = { done: 1, declined: 1, cancelled: 1 };
  var REOPEN = { done: 1, declined: 1 };
  // (state -> its words and its icon: never told apart by colour alone)
  var STATE_LOOK = {
    requested: { text: 'stateRequested', icon: 'paper', tone: 'info' },
    accepted: { text: 'stateAccepted', icon: 'apply', tone: 'info' },
    working: { text: 'stateWorking', icon: 'pulse', tone: 'work' },
    waiting: { text: 'stateWaiting', icon: 'hourglass', tone: 'wait' },
    review: { text: 'stateReview', icon: 'search', tone: 'wait' },
    blocked: { text: 'stateBlocked', icon: 'warn', tone: 'bad' },
    done: { text: 'stateDone', icon: 'check', tone: 'good' },
    declined: { text: 'stateDeclined', icon: 'undo', tone: 'off' },
    failed: { text: 'stateFailed', icon: 'close', tone: 'bad' },
    cancelled: { text: 'stateCancelled', icon: 'stop', tone: 'off' }
  };
  var HEALTH_LOOK = {
    calm: { text: 'healthCalm', icon: 'check', tone: 'good' },
    busy: { text: 'healthBusy', icon: 'pulse', tone: 'work' },
    stuck: { text: 'healthStuck', icon: 'warn', tone: 'bad' },
    needs: { text: 'healthNeeds', icon: 'wave', tone: 'wait' }
  };
  var NO_LIMITS_LOOK = { text: 'noLimits', icon: 'warn', tone: 'wait' };
  var MEMBER_LOOK = {
    not_invited: { text: 'memberNotInvited', icon: 'plus', tone: 'off' },
    invited: { text: 'memberInvited', icon: 'paper', tone: 'info' },
    orienting: { text: 'memberOrienting', icon: 'book', tone: 'info' },
    ready: { text: 'memberReady', icon: 'check', tone: 'good' },
    needs_attention: { text: 'memberAttention', icon: 'warn', tone: 'bad' },
    paused: { text: 'memberPaused', icon: 'pause', tone: 'wait' }
  };
  var QUIET_LOOK = { text: 'quietChip', icon: 'clock', tone: 'wait' };
  function look(table, state) { return table[state] || { text: 'stateUnknown', icon: 'help', tone: 'off' }; }

  // ---------------------------------------------------------------- records -> one shape
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function str(v) { return v == null ? '' : String(v); }
  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function list(v) { return Array.isArray(v) ? v : []; }

  function branch(o) {
    o = o || {};
    var health = isObj(o.health) ? o.health : { level: o.health };
    return {
      id: str(o.id), name: str(o.name) || str(o.id), emoji: str(o.emoji), color: str(o.color), purpose: str(o.purpose),
      duties: list(o.duties).map(str), lead: str(o.lead), accepts: str(o.accepts) || 'anyone', listed: list(o.accepts_list).map(str),
      autonomy: str(o.autonomy) || 'limits', review: str(o.review) || 'none', strict: o.duty_rule === 'strict', limits: isObj(o.limits) ? o.limits : {}, noLimits: isObj(o.limits_off) ? num(o.limits_off.at) : 0,
      health: HEALTH_LOOK[health.level] ? health.level : '', open: num(health.open), working: num(health.working),
      waiting: num(health.waiting) + num(health.review), stuck: num(health.blocked) + num(health.failed), quiet: num(health.quiet), done: num(health.done), updated: num(o.updated)
    };
  }
  function member(o) {
    o = o || {};
    var state = str(o.state) || 'not_invited', orientation = isObj(o.orientation) ? o.orientation : {};
    return {
      key: str(o.agent), name: str(o.name) || str(o.agent), emoji: str(o.emoji), provider: str(o.providerKind), branch: str(o.branch), role: str(o.role), duties: list(o.duties).map(str),
      state: o.paused && state !== 'not_invited' ? 'paused' : state, invited: state !== 'not_invited', paused: !!o.paused, lead: !!o.is_lead,
      why: str(orientation.reason), gone: o.in_office === false, oneChat: isObj(o.caps) && o.caps.oneChat === true, updated: num(o.updated)
    };
  }
  function approval(o) {
    o = o || {};
    return { id: str(o.id), job: str(o.job), thread: str(o.thread), branch: str(o.branch), byKind: str(o.asked_by_kind), by: str(o.asked_by), title: str(o.title), detail: str(o.detail), state: str(o.state) || 'open', kind: str(o.kind) || 'question',
      answer: str(o.answer), answeredBy: str(o.answered_by), created: num(o.created), answered: num(o.answered) };
  }
  function handoff(o) {
    return isObj(o) && o.to ? { to: str(o.to), by: str(o.by), note: str(o.note), at: num(o.at) } : null;
  }
  function job(o) {
    o = o || {};
    var open = list(o.approvals).map(approval).filter(function (a) { return a.state === 'open'; });
    return {
      id: str(o.id), number: num(o.number), title: str(o.title), goal: str(o.goal), doneWhen: str(o.done_when),
      from: { kind: str(o.from_kind), id: str(o.from_id), branch: str(o.from_branch) }, toBranch: str(o.to_branch), owner: str(o.owner), ownerKind: str(o.owner_kind) || 'agent', reviewer: str(o.reviewer), reviewerKind: str(o.reviewer_kind) || 'agent',
      state: str(o.state) || 'requested', waiting: { kind: str(o.waiting_kind), on: str(o.waiting_on), note: str(o.waiting_note) }, reason: str(o.reason),
      priority: str(o.priority) || 'normal', due: num(o.due), parent: str(o.parent), duty: str(o.duty), playbook: str(o.playbook), step: o.step == null ? null : num(o.step),
      result: str(o.result), review: str(o.review), version: num(o.version), created: num(o.created), updated: num(o.updated), closed: num(o.closed), thread: str(o.thread),
      approval: open[0] || null, needsOk: !!o.needs_ok, quiet: o.quiet === true, quietSince: num(o.quiet_since), handoff: handoff(o.offer), ownerGone: !!o.owner_gone,
      remarks: list(o.deliveries).reduce(function (all, d) { all[str(d.id)] = str(d.error); return all; }, {}),
      children: list(o.children).map(function (c) { return { id: str(c.id), number: num(c.number), title: str(c.title), state: str(c.state) }; })
    };
  }
  function thread(o) {
    o = o || {};
    return { id: str(o.id), kind: str(o.kind) || 'direct', branch: str(o.branch), job: str(o.job), title: str(o.job_title), session: str(o.title), number: num(o.job_number), created: num(o.created), last: num(o.last), paused: !!o.paused,
      preview: isObj(o.last_message) ? str(o.last_message.text) : '', people: list(o.parties).filter(function (p) { return p.kind === 'agent'; }).map(function (p) { return str(p.id); }),
      mine: list(o.parties).some(function (p) { return p.kind === 'human'; }) };
  }
  function message(o) {
    o = o || {};
    return { id: str(o.id), seq: num(o.seq), thread: str(o.thread), kind: str(o.author_kind) || 'agent', author: str(o.author), text: str(o.text), mentions: list(o.mentions).map(str), replyTo: str(o.reply_to),
      job: str(o.job), at: num(o.at), meta: isObj(o.meta) ? o.meta : {}, woke: list(o.woke).map(str), notWoken: list(o.not_woken) };
  }
  function file(o) {
    o = o || {};
    return { id: str(o.id), job: str(o.job), name: str(o.name), mime: str(o.mime), size: num(o.size), byKind: str(o.by_kind), by: str(o.by), created: num(o.created) };
  }
  function memory(o) {
    o = o || {};
    return { id: str(o.id), branch: str(o.branch), kind: str(o.kind) || 'fact', text: str(o.text), job: str(o.source_job), byKind: str(o.by_kind), by: str(o.by),
      created: num(o.created), retired: num(o.retired) };
  }
  function playbook(o) {
    o = o || {};
    return { id: str(o.id), branch: str(o.branch), name: str(o.name), enabled: o.enabled !== false && o.enabled !== 0, version: num(o.version), updated: num(o.updated),
      steps: list(o.steps).map(function (s) { s = isObj(s) ? s : { title: s }; return { title: str(s.title), goal: str(s.goal), doneWhen: str(s.done_when), branch: str(s.to_branch), agent: str(s.to_agent), duty: str(s.duty), priority: str(s.priority) }; }) };
  }
  function delivery(o) {
    o = o || {};
    return { id: str(o.id), agent: str(o.agent), reason: str(o.reason), thread: str(o.thread), job: str(o.job), state: str(o.state), attempts: num(o.attempts), error: str(o.error), held: str(o.held_why),
      created: num(o.created), updated: num(o.updated) };
  }
  function event(o) {
    o = o || {};
    return { seq: num(o.seq), at: num(o.at), type: str(o.type), actorKind: str(o.actor_kind), actor: str(o.actor), job: str(isObj(o.job) ? o.job.id : o.job), thread: str(o.thread), branch: str(o.branch), agent: str(o.agent),
      data: isObj(o.data) ? o.data : {}, message: isObj(o.message) ? message(o.message) : null };
  }
  /** One thing only a person can settle (service._needs). */
  function need(o) {
    o = o || {};
    return { kind: str(o.kind), id: str(o.id), title: str(o.title), since: num(o.since), job: str(o.job), thread: str(o.thread), branch: str(o.branch), agent: str(o.agent), detail: str(o.detail), ask: str(o.approval), delivery: str(o.delivery) };
  }

  // ---------------------------------------------------------------- what may be done with a job now
  /** The contract's moves, and what a person may open again. */
  function canMove(from, to) { return (MOVES[from] || []).indexOf(to) >= 0 || (to === 'requested' && !!REOPEN[from]); }
  function isOpen(j) { return !FINAL[j.state]; }
  /** A person has to do something before this job goes on. */
  function needsYou(j) {
    if (!isOpen(j)) return false;
    return !!(j.approval || j.needsOk || j.ownerGone || j.quiet || unassigned(j) || (j.state === 'waiting' && (j.waiting.kind === 'human' || j.waiting.kind === 'approval')) ||
      (j.state === 'review' && byPerson(j.reviewerKind, j.reviewer)) || j.state === 'failed');
  }
  function byPerson(kind, id) { return !id || kind === 'human'; }
  /** Nobody is moving it, and that is all it waits for: a question to the person comes first. */
  function isQuiet(j) {
    return j.quiet && isOpen(j) && !!j.owner && !j.approval && !j.needsOk && !j.ownerGone && j.state !== 'failed' && !(j.state === 'review' && byPerson(j.reviewerKind, j.reviewer)) &&
      !(j.state === 'waiting' && (j.waiting.kind === 'human' || j.waiting.kind === 'approval'));
  }
  /** Nobody could be found for it: a person chooses (contract section 4, routing). */
  function unassigned(j) { return !j.owner && isOpen(j); }

  // ---------------------------------------------------------------- the four answers of a job page
  // ctx: { name(kind, id) -> a name to show, branch(id) -> a branch name, review(id) -> who checks a branch's work,
  //        when(ms) -> a time to show }
  function facts(j, ctx) {
    var owner = !j.owner ? '' : j.ownerKind === 'human' ? ['you'] : ctx.name('agent', j.owner), team = j.toBranch ? ctx.branch(j.toBranch) : '';
    var asker = j.from.kind === 'human' || !j.from.id ? ['you'] : ctx.name(j.from.kind, j.from.id);
    var reviewer = byPerson(j.reviewerKind, j.reviewer) ? '' : ctx.name('agent', j.reviewer);
    var mine = j.ownerKind === 'human' && !!j.owner, holder = mine ? ['youMid'] : owner || team, who, waiting, next, tone = '';

    if (j.handoff && owner) who = ['whoOffered', { name: holder, to: ctx.name('agent', j.handoff.to) }];
    else if (mine) who = j.state === 'done' ? ['whoYouDid'] : ['whoYou'];
    else if (owner && j.state === 'done') who = team ? ['whoDidIn', { name: owner, branch: team }] : ['whoDid', { name: owner }];
    else if (owner) who = team ? ['whoIn', { name: owner, branch: team }] : ['whoHas', { name: owner }];
    else who = team ? ['whoNobodyIn', { branch: team }] : ['whoNobody'];

    var why = j.from.branch && j.from.kind === 'agent' ? ['whyAskedIn', { name: asker, branch: ctx.branch(j.from.branch) }] : ['whyAsked', { name: asker }];

    if (j.approval && j.approval.kind === 'review') { waiting = ['waitReviewYou']; next = ['nextReviewYou', { owner: holder }]; tone = 'you'; }
    else if (j.approval || j.needsOk) { waiting = ['waitApproval']; next = ['nextApproval_' + (j.approval ? j.approval.kind : 'start'), { name: owner || team }]; tone = 'you'; }
    else if (j.ownerGone && isOpen(j)) { waiting = ['waitGone', { name: owner }]; next = ['nextOwner']; tone = 'you'; }
    else if (unassigned(j)) { waiting = ['waitOwner']; next = ['nextOwner']; tone = 'you'; }
    // (nothing happened on it for a while and nobody else is asked for anything: contract section 4, "Quiet")
    else if (isQuiet(j)) { waiting = j.quietSince ? ['waitQuietSince', { time: ctx.when(j.quietSince) }] : ['waitQuiet']; next = mine ? ['nextYours'] : ['nextQuiet', { name: owner || team }]; tone = 'you'; }
    else if (j.handoff) { waiting = ['waitHandoff', { name: ctx.name('agent', j.handoff.to) }]; next = ['nextHandoff', { name: ctx.name('agent', j.handoff.to), owner: holder }]; }
    else if (j.state === 'requested') {
      waiting = mine ? ['waitYou'] : ['waitAnswer', { name: owner }];
      next = mine ? ['nextRequestedYou'] : ['nextRequested', { name: owner }];
      if (mine) tone = 'you';
    } else if (mine && (j.state === 'accepted' || j.state === 'working')) { waiting = ['waitNothing']; next = ['nextYours']; }
    else if (j.state === 'accepted') { waiting = ['waitNothing']; next = ['nextAccepted', { name: owner || team }]; }
    else if (j.state === 'working') {
      waiting = ['waitNothing'];
      var check = j.review || ctx.review(j.toBranch);     // (the rule a job brought along stays with it)
      next = check === 'other' ? ['nextWorkingReview', { name: owner || team }] : check === 'human' ? ['nextWorkingYou', { name: owner || team }] : ['nextWorking', { name: owner || team }];
    } else if (j.state === 'waiting') {
      var on = j.waiting.on, kind = j.waiting.kind;
      if (kind === 'human' || kind === 'approval') { waiting = ['waitYou']; next = ['nextWaitYou', { name: owner || team }]; tone = 'you'; }
      else if (kind === 'time') { var at = num(on) ? ctx.when(num(on)) : on; waiting = ['waitTime', { time: at }]; next = ['nextWaitTime', { name: owner || team, time: at }]; }
      else { var who2 = kind === 'branch' ? ctx.branch(on) : ctx.name('agent', on); waiting = ['waitOn', { name: who2 }]; next = ['nextWaitOn', { name: owner || team, on: who2 }]; }
    } else if (j.state === 'review') {
      if (byPerson(j.reviewerKind, j.reviewer)) { waiting = ['waitReviewYou']; next = ['nextReviewYou', { owner: holder }]; tone = 'you'; }
      else { waiting = ['waitReview', { name: reviewer }]; next = ['nextReview', { name: reviewer, owner: holder }]; }
    } else if (j.state === 'blocked') { waiting = ['waitBlocked']; next = ['nextBlocked', { name: owner || team }]; tone = 'bad'; }
    else if (j.state === 'failed') { waiting = ['waitFailed']; next = ['nextFailed']; tone = 'you'; }
    else if (j.state === 'done') { waiting = ['waitOver']; next = ['nextDone']; }
    else if (j.state === 'declined') { waiting = ['waitOver']; next = ['nextDeclined']; }
    else if (j.state === 'cancelled') { waiting = ['waitOver']; next = ['nextCancelled']; }
    else { waiting = ['waitNothing']; next = ['nextUnknown']; }

    return [{ id: 'who', text: who }, { id: 'why', text: why, note: j.goal },
      { id: 'waiting', text: waiting, note: j.approval ? j.approval.title : j.reason || j.waiting.note, tone: tone }, { id: 'next', text: next }];
  }
  /** One short line under a job in a list: what it waits on, else who has it. */
  function jobLine(j, ctx) {
    if (isQuiet(j)) return ['lineQuiet'];
    if (needsYou(j)) return [unassigned(j) || j.ownerGone ? 'lineChoose' : j.state === 'review' ? 'lineCheck' : j.state === 'failed' ? 'lineFailed' : 'lineYou'];
    if (isOpen(j) && j.handoff) return ['lineOffered', { name: ctx.name('agent', j.handoff.to) }];
    if (j.state === 'waiting') return j.waiting.kind === 'time' ? ['lineUntil', { time: ctx.when(num(j.waiting.on)) }] : ['lineWaits', { name: waitName(ctx, j.waiting.kind, j.waiting.on) }];
    if (j.state === 'review') return ['lineReview', { name: ctx.name('agent', j.reviewer) }];
    if (j.state === 'blocked') return ['lineBlocked', { reason: j.reason }];
    if (j.state === 'requested' && j.ownerKind === 'agent') return ['lineAsked', { name: ctx.name('agent', j.owner) }];
    return facts(j, ctx)[0].text;
  }
  function waitName(ctx, kind, on) {
    if (kind === 'branch') return ctx.branch(on);
    if (kind === 'agent') return ctx.name('agent', on);
    return kind === 'time' ? ctx.when(num(on)) : ['youMid'];
  }

  // ---------------------------------------------------------------- the timeline
  // (a handover is told by its own events, a review by the job's: the same thing is not shown twice)
  var TOLD_ELSEWHERE = { offered: 1, offer_withdrawn: 1, accepted_handoff: 1, declined_handoff: 1 };
  var QUIET = { queued: 1, sending: 1, cancelled: 1 };
  function inTimeline(e) {
    if (e.type === 'org.job') return !TOLD_ELSEWHERE[e.data.change];
    if (e.type === 'org.approval') return e.data.kind !== 'review';
    if (e.type === 'org.delivery') return !QUIET[e.data.state];
    if (e.type === 'org.message') return e.actorKind !== 'system';
    return true;
  }
  /** One recorded event as a line: { icon, tone, text: [key, values], note }. An event type a newer office added still
   *  gets a line: it happened. remarks: { note id: what the office wrote about a note to an agent } of the job. */
  function eventLine(e, ctx, remarks) {
    var d = e.data, who = e.actorKind === 'human' ? ['you'] : e.actorKind === 'system' || !e.actor ? ['theOffice'] : ctx.name(e.actorKind, e.actor), note = str(d.reason || d.note), state = str(d.state);
    if (e.type === 'org.job') {
      var to = str(d.to), l = look(STATE_LOOK, to), owner = !d.owner ? '' : d.owner_kind === 'human' ? ['youMid'] : ctx.name('agent', d.owner), text;
      if (d.change === 'taken_over') return { icon: 'refresh', tone: 'info', text: ['evTakeover', { who: who, name: owner }], note: note };
      if (d.change === 'requested') text = owner ? ['evRequestedFrom', { who: who, name: owner }] : ['evRequested', { who: who }];
      else if (to === 'requested') text = ['evReopened', { who: who }];
      else if (d.change === 'progress') { text = e.actorKind === 'human' ? ['evProgressYou'] : ['evProgress', { who: who }]; l = STATE_LOOK.working; }
      else if (d.change === 'wait_ended') { text = ['evResumed']; l = STATE_LOOK.working; }
      else if (d.from === 'review' && to === 'working') { text = ['evSentBack', { who: who }]; l = STATE_LOOK.declined; }
      else if (to === 'waiting' && d.waiting_kind === 'time') text = ['evWaitingTime', { who: who, time: waitName(ctx, 'time', str(d.waiting_on)) }];
      else if (to === 'waiting') text = ['evWaiting', { who: who, name: waitName(ctx, str(d.waiting_kind), str(d.waiting_on)) }];
      else text = STATE_LOOK[to] ? ['ev_' + to, { who: who }] : ['evChanged', { who: who }];
      return { icon: l.icon, tone: l.tone, text: text, note: note || str(d.result) };
    }
    if (e.type === 'org.handoff') {
      var target = ctx.name('agent', str(d.to));
      if (state === 'accepted') return { icon: 'apply', tone: 'info', text: ['evHandoffAccepted', { name: target }], note: note };
      if (state === 'declined') return { icon: 'undo', tone: 'off', text: ['evHandoffDeclined', { name: target }], note: note };
      if (state === 'withdrawn') return { icon: 'undo', tone: 'off', text: ['evHandoffWithdrawn', { name: target }], note: note };
      return { icon: 'paper', tone: 'info', text: ['evHandoffOffered', { who: who, name: target }], note: note };
    }
    if (e.type === 'org.approval') {
      if (state === 'approved') return { icon: 'check', tone: 'good', text: ['evApproved', { who: who }], note: str(d.answer) };
      if (state === 'declined') return { icon: 'close', tone: 'bad', text: ['evNotApproved', { who: who }], note: str(d.answer) };
      if (state === 'withdrawn') return { icon: 'undo', tone: 'off', text: ['evApprovalWithdrawn'], note: '' };
      return { icon: 'shield', tone: 'wait', text: ['evApprovalAsked', { who: who }], note: '' };
    }
    if (e.type === 'org.message') return { icon: 'chat', tone: 'off', text: [e.message && e.message.meta.question ? 'evQuestion' : e.message && e.message.meta.nudge ? 'evNudge' : 'evMessage', { who: who }], note: e.message ? e.message.text : '' };
    if (e.type === 'org.file') return { icon: 'file', tone: 'off', text: ['evFile', { who: who }], note: str(d.name) };
    if (e.type === 'org.memory') return { icon: 'note', tone: 'off', text: ['evMemory', { who: who }], note: '' };
    if (e.type === 'org.delivery') {
      var name = ctx.name('agent', e.agent), remark = (remarks && remarks[str(d.id)]) || '';   // (also a note that arrived can have one)
      if (state === 'uncertain') return { icon: 'help', tone: 'wait', text: ['evDeliveryUncertain', { name: name }], note: remark };
      if (state === 'failed') return { icon: 'close', tone: 'bad', text: ['evDeliveryFailed', { name: name }], note: remark };
      return { icon: 'check', tone: 'off', text: ['evDelivered', { name: name }], note: remark };
    }
    return { icon: 'info', tone: 'off', text: ['evOther', { who: who }], note: note };
  }

  // ---------------------------------------------------------------- replay
  /** What Office life showed for this event (contract section 9; the names of office_life/events.py), or null. */
  function lifeEvent(e, before, after) {
    var d = e.data, to = str(d.to), type = null, out = { job: e.job, number: after.number, branch: after.branch, at: e.at, agent: after.owner };
    if (e.type === 'org.job') {
      if (d.change === 'requested' || d.change === 'reopened') { type = 'work.request'; out.agent = e.actorKind === 'agent' ? e.actor : ''; out.to = after.owner; }
      else if (d.from === to) type = null;
      else if (to === 'accepted') { type = 'work.accept'; out.to = before.asker; }
      else if (to === 'declined') { type = 'work.decline'; out.to = before.asker; }
      else if (to === 'done') { type = 'work.done'; out.to = before.asker; }
      else if (to === 'waiting') { type = 'work.wait'; out.on = str(d.waiting_on); out.onKind = str(d.waiting_kind); }
      else if (to === 'review') { type = 'work.review'; out.to = after.reviewer; }
      else if (to === 'blocked') type = 'work.blocked';
      else if (d.from === 'waiting' || d.from === 'review' || d.from === 'blocked') type = 'work.wait.end';
    } else if (e.type === 'org.handoff') {
      if (d.state === 'offered') { type = 'work.handoff'; out.to = str(d.to); }
      else if (d.state === 'accepted' || d.state === 'declined') { type = d.state === 'accepted' ? 'work.accept' : 'work.decline'; out.agent = str(d.to); out.to = before.owner; }
    } else if (e.type === 'org.message' && e.message && e.message.meta.question && e.actorKind === 'agent') { type = 'work.question'; out.agent = e.actor; out.to = e.message.mentions[0] || ''; }
    if (!type) return null;
    out.type = type;
    Object.keys(out).forEach(function (k) { if (!out[k] || (k === 'to' && out.to === out.agent)) delete out[k]; });
    return out;
  }
  /** The steps of a replay, from the job's recorded events: each with the job as it stood after it, so a step back or a
   *  jump shows the same thing as playing up to there. */
  function replay(events, j) {
    var now = { number: j.number, branch: j.toBranch, asker: j.from.kind === 'agent' ? j.from.id : '', state: '', owner: '', reviewer: '', waiting: null }, steps = [], last = 0;
    // (an event may not say who checked: only the last check of a job that still names its reviewer is known)
    if ((j.state === 'review' || j.state === 'done') && j.reviewerKind === 'agent') events.forEach(function (e) { if (e.type === 'org.job' && e.data.to === 'review') last = Math.max(last, e.seq); });
    events.slice().sort(function (a, b) { return a.seq - b.seq; }).forEach(function (e) {
      var before = Object.assign({}, now), d = e.data;
      if (e.type === 'org.job') {
        if (d.owner !== undefined) now.owner = d.owner_kind === 'agent' ? str(d.owner) : '';
        if (STATE_LOOK[d.to]) { now.state = d.to; now.waiting = d.to === 'waiting' ? { kind: str(d.waiting_kind), on: str(d.waiting_on) } : null; }
        if (e.branch) now.branch = e.branch;
        if (d.to === 'review') now.reviewer = d.reviewer !== undefined ? str(d.reviewer) : e.seq === last ? j.reviewer : '';
      }
      if (!inTimeline(e)) return;
      var after = Object.assign({}, now);
      steps.push({ event: e, after: after, life: lifeEvent(e, before, after) });
    });
    return steps;
  }
  /** How long a step stays on screen, from the time that really passed after it: short gaps stay short, a night does
   *  not take a night. */
  function stepMs(gap, speed) {
    var ms = 900 + Math.min(1700, Math.sqrt(Math.max(0, gap) / 1000) * 60);
    return Math.max(180, Math.round(ms / (speed || 1)));
  }

  var api = {
    MOVES: MOVES, STATES: STATES, FINAL: FINAL, STATE_LOOK: STATE_LOOK, HEALTH_LOOK: HEALTH_LOOK, NO_LIMITS_LOOK: NO_LIMITS_LOOK, MEMBER_LOOK: MEMBER_LOOK, QUIET_LOOK: QUIET_LOOK, look: look,
    normalize: { branch: branch, member: member, job: job, thread: thread, message: message, file: file, memory: memory, playbook: playbook, delivery: delivery, event: event, need: need },
    canMove: canMove, isOpen: isOpen, needsYou: needsYou, isQuiet: isQuiet, unassigned: unassigned, facts: facts, jobLine: jobLine, eventLine: eventLine,
    replay: replay, stepMs: stepMs
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.VOOrg = root.VOOrg || {};
  root.VOOrg.model = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
