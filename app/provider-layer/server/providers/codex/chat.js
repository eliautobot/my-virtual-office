// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The chat over one Codex connection (docs/CODEX_PROVIDER.md), inside the provider helper.
// - A chat is a Codex thread (its id is the session key here). This connection subscribes to a thread (thread/start for a
//   new chat, thread/resume for an existing one — again after every reconnect) and so hears every turn in it, whichever
//   of Codex's clients started it: its terminal app on the same background service, its desktop app, this office.
// - A run is one message: turn/start, its clientUserMessageId the run's id — the turn's first item (the person's message)
//   names it, so every turn is told apart from another client's. While a turn runs, a message "into the turn" is
//   turn/steer (it joins the running turn: its own run ends empty) and one "after it" goes into Codex's own queue
//   (thread/queue/add), which starts it as the next turn — the queue Codex's own app shows.
// - Codex's requests to its clients for a turn of ours (approvals, its questions, an MCP server's form) become that run's
//   approval and question cards; the first client to answer wins — when another one answers first (serverRequest/resolved),
//   the card closes here. A turn in a chat a page watches that isn't ours (another client's) is shown as it goes, its
//   cards too: the person may answer from here as from Codex's own app.
import { pageMessages } from '../../chat/history-pages.js';
import { mountedFiles, dropName, nativeBytes, fileEcho } from '../file-drop.js';
import path from 'node:path';
import { userTextOf, RunTranslator, approvalOf, decisionFor, questionsOf, answerFor, historyOf, sessionOf, isConversation, planOf, goalCard, STEP_TYPES } from './translate.js';

export const LAZY = '@new';
const DOWN_GRACE_MS = 120000;        // a run whose connection is down this long is ended as interrupted
const FOREIGN_QUIET_MS = 600000;     // another client's turn with nothing new this long is let go
const BUFFER_MS = 120000;            // events of a turn not yet told apart are kept this long
const BUFFER_MAX = 400;
const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']);
const QUESTIONS = new Set(['item/tool/requestUserInput', 'mcpServer/elicitation/request']);
const TURN_SCOPED = new Set(['turn/started', 'turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/mcpToolCall/progress',
  'item/plan/delta', 'turn/plan/updated', 'thread/tokenUsage/updated', 'model/rerouted', 'error', 'turn/diff/updated', 'thread/goal/updated']);
const MIDWAY = new Set(['item/agentMessage/delta', 'item/started', 'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta']);
const IMAGE = /^image\/(png|jpe?g|gif|webp|bmp)$/i;
/** Codex's permission profiles (permissionProfile/list: its built-in ones and any defined in its config) as the chat's
 *  presets, as its own app's /permissions offers them: what the agent may touch, and whether it asks first. Full access
 *  acts without asking (approvals: never), as Codex's own Full Access does; every other profile asks when it needs more. */
const BUILT_IN = {
  ':read-only': { id: 'read-only', label: 'Read only', hint: 'Reads files; asks before changing anything or going online.' },
  ':workspace': { id: 'workspace', label: 'Default', hint: 'Works in its folder on its own; asks before going outside it or online.' },
  ':danger-full-access': { id: 'full', label: 'Full access', hint: 'Acts without asking, on the whole computer and the network.', warn: true },
};
export function presetsOf(list) {
  const out = [];
  for (const p of (list && Array.isArray(list.data) ? list.data : [])) {
    if (!p || !p.id || p.allowed === false) continue;
    const b = BUILT_IN[p.id];
    const id = b ? b.id : `p-${String(p.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28)}`;
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(id) || out.some(x => x.id === id)) continue;
    out.push({ id, label: b ? b.label : str(p.description || p.id).slice(0, 40), hint: b ? b.hint : str(p.description || `Codex's ${p.id} profile`).slice(0, 160),
      profile: String(p.id), approvalPolicy: p.id === ':danger-full-access' ? 'never' : 'on-request', ...(b && b.warn ? { warn: true } : {}) });
  }
  return out;
}
/** Codex's collaboration modes (Default and Plan, as its app's Shift+Tab). */
export const MODES = Object.freeze([{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan' }]);
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
/** The built-in profile a thread's sandbox is, when Codex names no profile for it (its default). */
const SANDBOX_PROFILE = { readOnly: ':read-only', workspaceWrite: ':workspace', dangerFullAccess: ':danger-full-access' };
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
/** Which preset a thread's active permission profile and approval policy are (null: something set by hand in Codex). */
export function presetOf(presets, profile, approvalPolicy) {
  const id = profile && typeof profile === 'object' ? profile.id : profile;
  if (!id) return null;
  const p = (presets || []).find(x => x.profile === id && (typeof approvalPolicy !== 'string' || x.approvalPolicy === approvalPolicy || x.id !== 'full'));
  return p ? p.id : null;
}

export class CodexChat {
  /** @param {import('./link.js').CodexLink} link  @param {{ emit, kind, agentOf: (agentKey) => Promise<{ projectId, cwd }> }} o */
  constructor(link, { emit, kind, agentOf }) {
    this.link = link; this.emit = emit; this.kind = kind; this.agentOf = agentOf;
    this.subscribed = new Map();   // thread id → link gen it was subscribed on
    this.runs = new Map();         // run id → run
    this.byTurn = new Map();       // turn id → run id
    this.active = new Map();       // thread id → the turn running there now (any client's)
    this.buffer = new Map();       // turn id → { at, threadId, events: [[method, params]] } — not yet told apart
    this.asks = new Map();         // Codex's request id → { runId, method, params, gen, threadId, kind: 'approval'|'question', cardId }
    this.watched = new Map();      // thread id → { agentKey, agent, until, midway }
    this.foreign = new Map();      // thread id → { runId, tr, at, turnId, base }
    this.followed = new Set();     // the last turns of other clients that were followed: none is told twice
    this.items = new Map();        // item id → item (the steps an approval is about; bounded)
    this.usage = new Map();        // thread id → { used, size }
    this.plans = new Map();        // thread id → { steps, explanation, at }
    this.threadInfo = new Map();   // thread id → { projectId, cwd, model, effort, permissions, mode }
    this.downTimer = null; this.seq = 0;
  }

  // ---------------------------------------------------------------- the connection's own life
  onReady() {
    clearTimeout(this.downTimer); this.downTimer = null;
    // (subscriptions belong to a socket: a new one subscribes again to the chats with a run or a watcher)
    const want = new Set([...this.runs.values()].filter(r => !r.ended).map(r => r.threadId).concat([...this.watched.keys()]));
    for (const id of want) this.subscribe(id).then(() => this.catchUp(id)).catch(() => {});
  }
  onDown() {
    if (this.downTimer || ![...this.runs.values()].some(r => !r.ended)) return;
    this.downTimer = setTimeout(() => {
      this.downTimer = null;
      for (const [, r] of this.runs) if (!r.ended) r.tr.end('interrupted', { error: 'The connection to Codex was lost' });
    }, DOWN_GRACE_MS);
    this.downTimer.unref?.();
  }
  close(why) {
    clearTimeout(this.downTimer); this.downTimer = null;
    for (const [, r] of this.runs) if (!r.ended) r.tr.end('interrupted', { error: why });
    for (const [id, o] of this.foreign) { o.tr.end('interrupted', { error: why }); this.foreign.delete(id); }
  }
  /** After a reconnect: a run whose turn ended while the socket was down is finished from the thread's record. */
  async catchUp(threadId) {
    const runs = [...this.runs.values()].filter(r => r.threadId === threadId && !r.ended);
    if (!runs.length) return;
    const r = await this.link.request('thread/read', { threadId, includeTurns: true }).catch(() => null);
    const turns = r && r.thread && Array.isArray(r.thread.turns) ? r.thread.turns : [];
    for (const run of runs) {
      const t = run.turnId ? turns.find(x => x && x.id === run.turnId) : null;
      if (!t || t.status === 'inProgress') continue;
      for (const it of t.items || []) run.tr.feed('item/completed', { item: it, threadId, turnId: t.id });
      run.tr.feed('turn/completed', { threadId, turn: t });
    }
  }

  // ---------------------------------------------------------------- threads
  async subscribe(threadId) {
    if (this.subscribed.get(threadId) === this.link.gen) return;
    await this.presets().catch(() => []);
    const r = await this.link.request('thread/resume', { threadId, excludeTurns: true }).catch(e => {
      throw /no rollout found|thread not found/i.test(e.message || '') ? fail('not_found', 'This chat is no longer in Codex. It was probably deleted there.') : e;
    });
    this.subscribed.set(threadId, this.link.gen);
    this.remember(threadId, r);
    if (r && r.thread && r.thread.status && r.thread.status.type === 'active') {
      // (a turn already under way there: the next events tell which)
      this.activeUnknown = (this.activeUnknown || new Set()).add(threadId);
    }
  }
  remember(threadId, r) {
    if (!r) return;
    const t = r.thread || {};
    const was = this.threadInfo.get(threadId) || {};
    this.threadInfo.set(threadId, { ...was, projectId: t.projectId ?? was.projectId ?? null, cwd: str(r.cwd || t.cwd) || was.cwd || null,
      model: str(r.model || t.model) || was.model || null, effort: str(r.reasoningEffort || t.reasoningEffort) || was.effort || null,
      profile: (r.activePermissionProfile && r.activePermissionProfile.id) || SANDBOX_PROFILE[r.sandbox && r.sandbox.type] || was.profile || null, approval: typeof r.approvalPolicy === 'string' ? r.approvalPolicy : was.approval || null,
      permissions: presetOf(this.presetList, (r.activePermissionProfile && r.activePermissionProfile.id) || SANDBOX_PROFILE[r.sandbox && r.sandbox.type], r.approvalPolicy) ?? was.permissions ?? null,
      mode: r.collaborationMode && r.collaborationMode.mode ? str(r.collaborationMode.mode) : was.mode || null });
  }
  /** Codex's permission presets on this connection (read once per connection, again when asked). */
  async presets(fresh = false) {
    if (!fresh && this.presetList && this.presetGen === this.link.gen) return this.presetList;
    const r = await this.link.request('permissionProfile/list', {}).catch(() => null);
    this.presetList = presetsOf(r); this.presetGen = this.link.gen;
    return this.presetList;
  }
  /** What a thread or a turn takes for a permission preset: its profile and approval policy, Codex's own names. */
  async permissionParams(id) {
    if (!id) return {};
    const p = (await this.presets()).find(x => x.id === id);
    if (!p) throw fail('bad_request', 'Codex has no such permission preset here');
    return { permissions: p.profile, approvalPolicy: p.approvalPolicy };
  }
  async modeParams(mode, model, effort, threadId) {
    if (!MODES.some(m => m.id === mode)) return {};
    const info = this.threadInfo.get(threadId) || {};
    const m = model || info.model;
    if (!m) return {};
    return { collaborationMode: { mode, settings: { model: m, reasoning_effort: effort || info.effort || null, developer_instructions: null } } };
  }

  // ---------------------------------------------------------------- events
  onNotify(method, p) {
    const threadId = str(p.threadId || (p.thread && p.thread.id));
    if (method === 'serverRequest/resolved') { this.resolvedElsewhere(p.requestId); return; }
    if (method === 'thread/name/updated' && threadId) { this.native(threadId, { op: 'title', text: str(p.threadName) }); }
    if (method === 'thread/closed' && threadId) this.subscribed.delete(threadId);
    // (its goal: the progress card — on the run under way there, else to whoever has the chat open)
    if ((method === 'thread/goal/updated' || method === 'thread/goal/cleared') && threadId) {
      const card = goalCard(method === 'thread/goal/updated' ? p.goal : null);
      this.plans.set(threadId, { steps: card.steps, explanation: card.explanation, title: card.title, at: Date.now() });
      const turnId = str(p.turnId), run = (turnId && this.byTurn.get(turnId)) || [...this.runs.values()].find(r => r.threadId === threadId && !r.ended && r.turnId)?.id;
      if (!run || method === 'thread/goal/cleared') { try { this.emit({ kind: this.kind, connectionId: this.link.connectionId, sessionKey: threadId, type: 'session.card', steps: card.steps, markdown: card.explanation || '', updatedAt: Date.now() }); } catch { /* refused */ } return; }
      if (!p.turnId) { const r = this.runs.get(run); if (r) this.feed(r, method, p); return; }
    }
    if (!TURN_SCOPED.has(method) || !threadId) return;
    const turnId = str(p.turnId || (p.turn && p.turn.id));
    if (method === 'thread/tokenUsage/updated' && p.tokenUsage) {
      const u = p.tokenUsage, used = u.last && Number.isFinite(u.last.totalTokens) ? u.last.totalTokens : null;
      this.usage.set(threadId, { used, size: Number.isFinite(u.modelContextWindow) ? u.modelContextWindow : null });
    }
    if (method === 'turn/plan/updated') this.plans.set(threadId, { steps: planOf(p.plan), explanation: str(p.explanation), title: 'Plan', at: Date.now() });
    if (method === 'turn/started' && turnId) { this.active.set(threadId, turnId); this.activeUnknown?.delete(threadId); }
    if (method === 'turn/completed' && this.active.get(threadId) === turnId) this.active.delete(threadId);
    if (method === 'item/started' && p.item && STEP_KEEP.has(p.item.type)) this.keepItem(p.item);
    // which run this turn is: known, told now by the person's message's client id, or not yet
    let runId = turnId ? this.byTurn.get(turnId) : null;
    if (!runId && method === 'item/started' && p.item && p.item.type === 'userMessage' && p.item.clientId && this.runs.has(str(p.item.clientId))) {
      runId = str(p.item.clientId);
      this.bindTurn(runId, turnId);
    }
    // (a command of Codex's own — /compact — starts a turn with no message of the person's: the next one in its thread)
    if (!runId && method === 'turn/started' && turnId) {
      const claim = [...this.runs.values()].find(r => r.claimNext && r.threadId === threadId && !r.turnId && !r.ended);
      if (claim) { claim.claimNext = false; runId = claim.id; this.bindTurn(runId, turnId); }
    }
    if (runId) { const r = this.runs.get(runId); if (r && !r.ended) { this.feed(r, method, p); return; } }
    if (!turnId) return;
    // (not told apart yet: kept until the person's message, our own turn/start answer — or long enough to be another client's)
    let b = this.buffer.get(turnId);
    if (!b) { b = { at: Date.now(), threadId, events: [] }; this.buffer.set(turnId, b); this.prune(); }
    if (b.events.length < BUFFER_MAX) b.events.push([method, p]);
    // another client's turn: once its first message says so (or it has none of ours waiting), it is followed for a watcher
    const ours = [...this.runs.values()].some(r => r.threadId === threadId && !r.ended && !r.turnId);
    const clientId = method === 'item/started' && p.item && p.item.type === 'userMessage' ? str(p.item.clientId) : null;
    if (!ours || (clientId !== null && !this.runs.has(clientId))) this.observe(threadId, turnId);
  }
  prune() {
    const cut = Date.now() - BUFFER_MS;
    for (const [id, b] of this.buffer) if (b.at < cut) this.buffer.delete(id);
  }
  keepItem(item) {
    this.items.set(str(item.id), item);
    if (this.items.size > 500) this.items.delete(this.items.keys().next().value);
  }
  bindTurn(runId, turnId) {
    const r = this.runs.get(runId);
    if (!r || !turnId || r.turnId === turnId) return;
    r.turnId = turnId; r.started = true;
    this.byTurn.set(turnId, runId);
    // (the turn was being followed as another client's before it was told apart: it is this run's)
    const f = this.foreign.get(r.threadId);
    if (f && f.turnId === turnId) { this.foreign.delete(r.threadId); f.dropped = true; }
    const b = this.buffer.get(turnId);
    if (b) { this.buffer.delete(turnId); for (const [m, p] of b.events) this.feed(r, m, p); }
    // (a question or an approval of this turn that came first)
    for (const [rqId, a] of this.asks) if (!a.runId && a.turnId === turnId) this.attachAsk(r, rqId, a);
  }
  feed(r, method, p) {
    if (method === 'turn/started') r.tr.status('Thinking');
    const ended = r.tr.feed(method, p);
    if (ended && !r.ended) this.finishRun(r);
  }
  /** Another client's turn in a chat a page has open: followed for it under its own run id, as ours are. */
  observe(threadId, turnId) {
    const w = this.watched.get(threadId);
    if (!w) return;
    if (w.until < Date.now()) { this.unwatch({ sessionKey: threadId }); return; }
    let o = this.foreign.get(threadId);
    const now = Date.now();
    if (o && (o.turnId !== turnId || now - o.at > FOREIGN_QUIET_MS)) { if (!o.tr.ended) o.tr.end(now - o.at > FOREIGN_QUIET_MS ? 'error' : 'ok', { error: now - o.at > FOREIGN_QUIET_MS ? 'Lost track of this turn' : undefined }); this.foreign.delete(threadId); o = null; }
    if (!o) {
      const b = this.buffer.get(turnId);
      if (!b || (!b.events.some(([m]) => m === 'turn/started') && !(w.midway && b.events.some(([m]) => MIDWAY.has(m))))) return;
      o = this.begin(threadId, turnId, w, b.events.find(([m, p]) => m === 'item/started' && p.item && p.item.type === 'userMessage')?.[1].item);
      for (const [m, p] of b.events) this.feedForeign(o, m, p);
      for (const [rqId, a] of this.asks) if (!a.runId && a.turnId === turnId) this.attachAsk(o, rqId, a);
      return;
    }
    o.at = now;
    const b = this.buffer.get(turnId);
    if (b) { this.buffer.delete(turnId); for (const [m, p] of b.events) this.feedForeign(o, m, p); }
  }
  /** Another client's turn, followed from now on. */
  begin(threadId, turnId, w, said) {
    const runId = `x${Date.now().toString(36)}${(++this.seq).toString(36)}`, input = said ? userInput(said) : '';
    const base = { kind: this.kind, connectionId: this.link.connectionId, agentKey: String(w.agent || w.agentKey), sessionKey: threadId, runId };
    const o = { runId, turnId, at: Date.now(), base, approvals: new Map(), questions: new Map(), shown: new Set(), said: !!input };
    o.tr = new RunTranslator({ emit: e => { try { this.emit({ ...base, ...e }); } catch { /* the bus refused one */ } if (e.type === 'run.end') { this.foreign.delete(threadId); this.dropAsks(runId); } } });
    this.foreign.set(threadId, o);
    this.followed.add(turnId); if (this.followed.size > 200) this.followed.delete(this.followed.values().next().value);
    this.emit({ ...base, type: 'run.start', outside: true, ...(input ? { input } : {}) });
    this.buffer.delete(turnId);
    return o;
  }
  /** The office floor starts following a turn that is going on (Codex tells nobody of another client's: ./activity.js asks now and
   *  then): the steps it took before that, from the thread itself, each once; and its end, when it was over by then. */
  async catchUp(threadId) {
    const r = await this.link.request('thread/read', { threadId, includeTurns: true }, { timeoutMs: 20000 });
    const turn = (Array.isArray(r?.thread?.turns) ? r.thread.turns : []).at(-1), turnId = str(turn && turn.id), w = this.watched.get(threadId);
    if (!w || !turnId || this.byTurn.has(turnId) || [...this.runs.values()].some(x => x.threadId === threadId && !x.ended)) return;
    const items = Array.isArray(turn.items) ? turn.items : [], early = this.buffer.get(turnId)?.events || [];
    let o = this.foreign.get(threadId);
    if (!o) { if (this.followed.has(turnId)) return; o = this.begin(threadId, turnId, w, items.find(x => x && x.type === 'userMessage')); }
    if (o.turnId !== turnId) return;
    for (const item of items) if (item && STEP_TYPES.has(item.type)) this.feedForeign(o, item.status === 'inProgress' ? 'item/started' : 'item/completed', { item });
    for (const [m, p] of early) this.feedForeign(o, m, p);
    if (turn.status && turn.status !== 'inProgress') { for (const item of items) if (item?.type === 'agentMessage') this.feedForeign(o, 'item/completed', { item }); this.feedForeign(o, 'turn/completed', { turn }); }
  }
  /** One event of another client's turn: the person's message that started it, once it is known (the office floor's chat
   *  bubbles and the chat window show it — it comes after the turn's start), then the turn as ours are translated. */
  feedForeign(o, m, p) {
    if (!o.said && m === 'item/started' && p.item && p.item.type === 'userMessage') {
      const text = userInput(p.item);
      if (text) { o.said = true; try { this.emit({ ...o.base, type: 'run.input', text }); } catch { /* refused */ } }
    }
    o.tr.feed(m, p);
  }
  native(threadId, op) { try { this.emit({ kind: this.kind, connectionId: this.link.connectionId, sessionKey: threadId, type: 'session.native', ev: op }); } catch { /* not a provider with its own view */ } }

  // ---------------------------------------------------------------- what Codex asks its clients
  /** One of Codex's requests to this client. Returns true when it is ours to answer (an approval or a question for a turn
   *  this office runs or follows); anything else is left to Codex's other clients. */
  onRequest(rq) {
    const p = rq.params || {};
    const kind = APPROVALS.has(rq.method) ? 'approval' : QUESTIONS.has(rq.method) ? 'question' : null;
    if (!kind) return false;
    const threadId = str(p.threadId), turnId = str(p.turnId);
    const a = { runId: null, method: rq.method, params: p, gen: this.link.gen, threadId, turnId, kind };
    this.asks.set(String(rq.id), a);
    const runId = turnId && this.byTurn.get(turnId);
    const r = runId ? this.runs.get(runId) : null;
    if (r && !r.ended) { this.attachAsk(r, String(rq.id), a); return true; }
    const o = this.foreign.get(threadId);
    if (o && (o.turnId === turnId || !turnId)) { this.attachAsk(o, String(rq.id), a); return true; }
    // (a turn not told apart yet: attached when it is; another client's elsewhere: its own client answers it)
    return false;
  }
  attachAsk(r, rqId, a) {
    a.runId = r.id || r.runId;
    const out = e => { try { this.emit({ ...(r.base), ...e }); } catch { /* the bus refused it */ } };
    if (a.kind === 'approval') {
      const card = approvalOf(a.method, rqId, a.params, this.items.get(str(a.params.itemId)));
      if (!card) return;
      a.cardId = card.approvalId;
      r.approvals.set(card.approvalId, rqId);
      if (!r.shown.has(card.approvalId)) { r.shown.add(card.approvalId); r.tr.status('Waiting for your approval'); out(card); }
    } else {
      const questions = questionsOf(a.method, a.params);
      if (!questions.length) return;
      a.cardId = `q${rqId}`;
      r.questions.set(a.cardId, rqId);
      if (!r.shown.has(a.cardId)) { r.shown.add(a.cardId); r.tr.status('Waiting for your answer'); out({ type: 'question.requested', questionId: a.cardId, questions }); }
    }
  }
  /** Another of Codex's clients answered first (or Codex withdrew it: the turn stopped): its card closes here. */
  resolvedElsewhere(requestId) {
    const id = String(requestId);
    const a = this.asks.get(id);
    if (!a) return;
    this.asks.delete(id);
    if (a.answeredHere) return;
    const r = this.runs.get(a.runId) || [...this.foreign.values()].find(o => o.runId === a.runId);
    if (!r || !a.cardId) return;
    const out = e => { try { this.emit({ ...(r.base), ...e }); } catch { /* the bus refused it */ } };
    r.tr.lastPhase = null;
    if (a.kind === 'approval') { r.approvals.delete(a.cardId); out({ type: 'approval.resolved', approvalId: a.cardId, approved: false, decision: 'elsewhere' }); }
    else { r.questions.delete(a.cardId); out({ type: 'question.resolved', questionId: a.cardId, status: 'cancelled' }); }
  }
  dropAsks(runId) { for (const [id, a] of this.asks) if (a.runId === runId) this.asks.delete(id); }
  runOf(runId) { return this.runs.get(String(runId)) || [...this.foreign.values()].find(o => o.runId === String(runId)) || null; }

  // ---------------------------------------------------------------- what the chat asks
  /**
   * The person's message as a turn of the agent's thread (a new chat: a new thread, in the agent's project and folder).
   * p: { runId, agent, agentKey, sessionKey, input, attachments [{ name, mime, size, path }], model, effort, queue, rewind,
   * permissions, mode }. Resolves { runId, sessionKey } once Codex has it.
   */
  async run(p) {
    const l = this.link;
    // (nothing has gone to Codex yet, whatever is wrong with the connection: who sent this may safely send it again)
    await l.whenConnected().catch(e => { throw fail('not_sent', e.message, { fix: e.fix }); });
    const where = await this.agentOf(String(p.agentKey || ''));
    let threadId = p.sessionKey && p.sessionKey !== LAZY ? String(p.sessionKey) : null;
    const runId = String(p.runId);
    const text = String(p.input || '');
    const command = /^\/(compact|review)\b\s*([\s\S]*)$/.exec(text.trim());
    if (command && p.attachments?.length) throw fail('attachment_refused','Codex commands do not take attachments. Send a regular message with the files.');
    if (!threadId) {
      const r = await l.request('thread/start', { ...(where.cwd ? { cwd: where.cwd } : {}), ...(where.projectId ? { projectId: where.projectId } : {}),
        ...(p.model ? { model: String(p.model) } : {}), ...(await this.permissionParams(p.permissions)), serviceName: 'My Virtual Office' });
      if (!r || !r.thread || !r.thread.id) throw fail('provider_error', 'Codex did not start the chat');
      threadId = String(r.thread.id);
      this.subscribed.set(threadId, l.gen);
      this.remember(threadId, r);
    } else await this.subscribe(threadId);
    const base = { kind: this.kind, connectionId: l.connectionId, agentKey: String(p.agent || p.agentKey), sessionKey: threadId, runId };
    const r = { id: runId, threadId, base, started: false, ended: false, turnId: null, approvals: new Map(), questions: new Map(), shown: new Set(), tr: null };
    r.tr = new RunTranslator({ emit: e => this.fromRun(r, e) });
    if (p.model) r.tr.model = String(p.model);
    if (p.effort) r.tr.effort = String(p.effort);
    this.runs.set(runId, r);
    // (the run begins here, before anything Codex answers — its first steps may come before turn/start's own answer)
    let delivery, echo;
    let started = false;
    const begin = () => { if (!started) { started = true; this.emit({ ...base, type: 'run.start', ...(text ? { input: text } : {}) }); } };
    try {
      const running = this.active.get(threadId) || null;
      if (command) {
        // (Codex's own commands, as its app runs them: /compact summarizes the thread, /review reviews the changes)
        if (running) throw fail('busy', 'Codex is still answering in this chat; stop it or wait');
        begin();
        if (command[1] === 'compact') { r.claimNext = true; await l.request('thread/compact/start', { threadId }); }
        else {
          const what = command[2].trim();
          const out = await l.request('review/start', { threadId, target: what ? { type: 'custom', instructions: what } : { type: 'uncommittedChanges' }, delivery: 'inline' });
          if (out && out.turn && out.turn.id) this.bindTurn(runId, String(out.turn.id));
        }
        return { runId, sessionKey: threadId };
      }
      const counts = {native:0,shared:0};
      const input = await this.inputOf(threadId, text, p.attachments || [],p.canStageFiles,counts);
      if (counts.native+counts.shared) { delivery=counts; echo=fileEcho(userTextOf(input)); }
      if (running && p.queue === 'redirect') {
        // (into the running turn: it takes the words at its next step — the turn answers them; this message's run ends empty)
        await l.request('turn/steer', { threadId, expectedTurnId: running, input, clientUserMessageId: runId });
        begin();
        r.tr.ended = true;
        this.finishRun(r, { type: 'run.end', status: 'ok', text: '', steered: true });
        return { runId, sessionKey: threadId };
      }
      if (running) {
        // (after the running turn: Codex's own queue, which starts it next — the same list Codex's app shows and edits)
        await l.request('thread/queue/add', { threadId, input, clientUserMessageId: runId });
        r.queued = true;
        begin();
        return { runId, sessionKey: threadId, queued:true };
      }
      // (an edit, a checkpoint gone back to, an answer written again: Codex's thread rewound to before that turn, then this)
      if (Number.isInteger(p.rewind) && p.rewind >= 0) {
        const turns = await this.turnIds(threadId);
        if (turns[p.rewind]) await l.request('thread/revert', { threadId, beforeTurnId: turns[p.rewind] });
      }
      const prefs = await this.turnPrefs(threadId, p);
      begin();
      const out = await l.request('turn/start', { threadId, input, clientUserMessageId: runId, ...prefs });
      if (out && out.turn && out.turn.id) this.bindTurn(runId, String(out.turn.id));
      else if (delivery) throw fail('run_uncertain','Codex did not confirm this turn. Check the conversation before sending again.');
    } catch (e) {
      // (begun but not taken: it ends here with Codex's reason — the window shows it, nothing waits)
      if (started && !r.ended) { this.finishRun(r, { type: 'run.end', status: 'error', error: String(e.message || e).slice(0, 400) }); throw e; }
      this.drop(r); throw e;
    }
    return { runId, sessionKey: threadId, ...(delivery ? {fileDelivery:delivery,fileEcho:echo} : {}) };
  }
  /** What a turn carries beyond its words: the chat's model, thinking level, permissions and mode where they changed. */
  async turnPrefs(threadId, p) {
    const info = this.threadInfo.get(threadId) || {};
    const out = {};
    if (p.model && p.model !== info.model) out.model = String(p.model);
    if (p.effort && p.effort !== info.effort) out.effort = String(p.effort);
    if (p.permissions && p.permissions !== info.permissions) Object.assign(out, await this.permissionParams(p.permissions));
    if (p.mode && p.mode !== info.mode) Object.assign(out, await this.modeParams(p.mode, p.model, p.effort, threadId));
    if (Object.keys(out).length) this.threadInfo.set(threadId, { ...info, ...(out.model ? { model: out.model } : {}), ...(out.effort ? { effort: out.effort } : {}),
      ...(p.permissions && out.permissions ? { permissions: p.permissions, profile: out.permissions, approval: out.approvalPolicy } : {}), ...(out.collaborationMode ? { mode: p.mode } : {}) });
    return out;
  }
  async turnIds(threadId) {
    const r = await this.link.request('thread/read', { threadId, includeTurns: true }, { timeoutMs: 60000 });
    return (r && r.thread && Array.isArray(r.thread.turns) ? r.thread.turns : []).map(t => str(t && t.id));
  }
  /**
   * The person's message as Codex's input: its words, a skill named with $ (as Codex's app sends one), and the files —
   * written next to Codex (its own file service: on that machine, wherever it is) and given as a picture (localImage) or
   * named as a file it may read (mention, as @file in its app).
   */
  async inputOf(threadId, text, files, canStageFiles=false, counts={}) {
    const input = [];
    if (text) input.push({ type: 'text', text, text_elements: [] });
    const skills = await this.skillsIn(threadId, text);
    for (const s of skills) input.push({ type: 'skill', name: s.name, path: s.path });
    if (files.length) {
      if (!/^[a-z0-9_-]{1,200}$/i.test(threadId)) throw fail('attachment_refused','Codex did not provide a usable thread for files.');
      const link=this.link, frame=45*1048576, generation=link.gen;
      const large=files.filter(f=>f.size>frame);
      const check=async entry=>{
        const m=await link.request('fs/getMetadata',{path:entry.path});
        return generation===link.gen && m?.isDirectory===false && m.isFile===true && m.isSymlink===false && m.sizeBytes===entry.size;
      };
      const staged=await mountedFiles({files:large,canStageFiles,local:link.config?.mode==='local',
        prove:async ({path,secret})=>{
          const r=await link.request('fs/readFile',{path});
          return generation===link.gen && r?.dataBase64===Buffer.from(secret).toString('base64');
        },
        verify:async entries=>(await Promise.all(entries.map(check))).every(Boolean)});
      const home=link.info?.codexHome;
      const dir=home && path.posix.join(home.replaceAll('\\','/'),'tmp','my-virtual-office',threadId);
      if (large.length!==files.length) {
        if (!dir) throw fail('attachment_refused','Codex did not provide a file destination.');
        await link.request('fs/createDirectory',{path:dir,recursive:true});
      }
      for (const f of files) {
        let at;
        if (f.size>frame) at=staged.shift().path;
        else {
          const buf=await nativeBytes(f,frame);
          at=path.posix.join(dir,dropName(f));
          if (generation!==link.gen) throw fail('attachment_refused','Codex reconnected. Please send the file again.');
          await link.request('fs/writeFile',{path:at,dataBase64:buf.toString('base64')},{timeoutMs:120000});
          if (!await check({path:at,size:f.size})) throw fail('attachment_refused','Codex did not confirm the file size. No turn was sent.');
        }
        input.push(IMAGE.test(f.mime || '') && f.size<=frame ? { type:'localImage',path:at } : { type:'mention',name:String(f.name || 'file'),path:at });
      }
      counts.native=files.length-large.length;
      counts.shared=large.length;
    }
    return input;
  }
  async skillsIn(threadId, text) {
    const names = [...new Set([...str(text).matchAll(/(?:^|\s)\$([A-Za-z0-9][\w.-]{0,63})/g)].map(m => m[1]))];
    if (!names.length) return [];
    const info = this.threadInfo.get(threadId) || {};
    const r = await this.link.request('skills/list', { ...(info.cwd ? { cwds: [info.cwd] } : {}) }).catch(() => null);
    const all = (r && Array.isArray(r.data) ? r.data : []).flatMap(e => (Array.isArray(e.skills) ? e.skills : [])).filter(s => s && s.enabled !== false);
    return names.map(n => all.find(s => s.name === n)).filter(Boolean).map(s => ({ name: s.name, path: str(s.path) }));
  }
  fromRun(r, e) {
    if (e.type === 'run.end') { this.finishRun(r, e); return; }
    if (e.type === 'usage.update') this.usage.set(r.threadId, { used: e.used ?? null, size: e.size ?? null });
    try { this.emit({ ...r.base, ...e }); } catch { /* the bus refused one event */ }
  }
  finishRun(r, e = null) {
    if (r.ended && !(e && e.steered)) return;
    r.ended = true;
    this.dropAsks(r.id);
    if (e) { try { this.emit({ ...r.base, ...e }); } catch { /* the bus refused it */ } }
    this.drop(r);
  }
  drop(r) {
    this.runs.delete(r.id);
    if (r.turnId && this.byTurn.get(r.turnId) === r.id) this.byTurn.delete(r.turnId);
  }
  async stop({ runId }) {
    const r = this.runOf(runId);
    if (!r) return { ok: false };
    const threadId = r.threadId || (r.base && r.base.sessionKey);
    if (r.queued && !r.started) {
      // (still waiting in Codex's queue: taken out of it)
      const q = await this.link.request('thread/queue/list', { threadId }).catch(() => null);
      const sub = (q && Array.isArray(q.data) ? q.data : []).find(x => x && x.clientUserMessageId === r.id);
      if (sub) await this.link.request('thread/queue/delete', { threadId, queuedSubmissionId: sub.id });
      r.tr.end('stopped');
      return { ok: true };
    }
    const turnId = r.turnId || this.active.get(threadId);
    if (!turnId) return { ok: false };
    await this.link.request('turn/interrupt', { threadId, turnId });
    return { ok: true };
  }
  /** Answers an approval: allow once, for this chat, always (Codex's own rule for such commands), or deny. */
  async approve({ runId, approvalId, approved, decision }) {
    const r = this.runOf(runId);
    const rqId = r && r.approvals.get(String(approvalId));
    const a = rqId && this.asks.get(rqId);
    if (!r || !a) throw fail('not_found', 'That approval is no longer waiting');
    const option = ['allow-once', 'allow-session', 'allow-always', 'deny'].includes(decision) ? decision : approved ? 'allow-once' : 'deny';
    a.answeredHere = true;
    if (!this.link.respond(Number.isFinite(Number(rqId)) && String(Number(rqId)) === rqId ? Number(rqId) : rqId, decisionFor(a.method, a.params, option), a.gen)) {
      a.answeredHere = false;
      throw fail('not_found', 'Codex asked on a connection that has closed; it asks again if the turn still waits');
    }
    this.asks.delete(rqId); r.approvals.delete(String(approvalId)); r.tr.lastPhase = null;
    try { this.emit({ ...r.base, type: 'approval.resolved', approvalId: String(approvalId), approved: option !== 'deny', decision: option }); } catch { /* the bus refused it */ }
    return { ok: true, decision: option };
  }
  /** Answers Codex's questions ({ questionId: [choices or words] }), or declines them. */
  async answer({ runId, questionId, answers, cancel }) {
    const r = this.runOf(runId);
    const rqId = r && r.questions.get(String(questionId));
    const a = rqId && this.asks.get(rqId);
    if (!r || !a) throw fail('not_found', 'That question is no longer waiting');
    a.answeredHere = true;
    if (!this.link.respond(Number.isFinite(Number(rqId)) && String(Number(rqId)) === rqId ? Number(rqId) : rqId, answerFor(a.method, a.params, answers, cancel), a.gen)) {
      a.answeredHere = false;
      throw fail('not_found', 'Codex asked on a connection that has closed; it asks again if the turn still waits');
    }
    this.asks.delete(rqId); r.questions.delete(String(questionId)); r.tr.lastPhase = null;
    const secret = questionsOf(a.method, a.params).some(q => q.secret);
    const shown = !cancel && !secret ? Object.fromEntries(Object.entries(answers || {}).map(([k, v]) => [k, Array.isArray(v) ? v : [v]])) : undefined;
    try { this.emit({ ...r.base, type: 'question.resolved', questionId: String(questionId), status: cancel ? 'cancelled' : 'answered', ...(shown ? { answers: shown } : {}) }); } catch { /* refused */ }
    return { ok: true };
  }
  /** The thread's record as the chat window draws it, with its context use, model, thinking level, plan and settings. */
  async history({ sessionKey, historyPage }) {
    if (!sessionKey || sessionKey === LAZY) return { messages: [], authoritative: true };
    const r = await this.link.request('thread/read', { threadId: sessionKey, includeTurns: true }, { timeoutMs: 60000 });
    const t = r && r.thread;
    if (!t) throw fail('not_found', 'Codex has no such chat');
    const info = this.threadInfo.get(sessionKey) || {};
    this.threadInfo.set(sessionKey, { ...info, projectId: t.projectId ?? info.projectId ?? null, cwd: str(t.cwd) || info.cwd || null, model: str(t.model) || info.model || null, effort: str(t.reasoningEffort) || info.effort || null });
    const turns = Array.isArray(t.turns) ? t.turns : [];
    const messages = historyOf(turns);
    if (!this.plans.has(sessionKey)) await this.goalOf(sessionKey);
    const used = this.usage.get(sessionKey) || null;
    const plan = this.plans.get(sessionKey);
    const running = !!(t.status && t.status.type === 'active') || [...this.runs.values()].some(x => x.threadId === sessionKey && !x.ended);
    const now = this.threadInfo.get(sessionKey) || {};
    return { ...pageMessages(historyPage ? messages : messages.slice(-600), historyPage), authoritative: true, ...(used ? { usage: used } : {}), session: { model: now.model || null, effort: now.effort || null, permissions: now.permissions || null, mode: now.mode || null }, running,
      ...(plan && plan.steps.length ? { plan: { steps: plan.steps, markdown: plan.explanation || '' } } : {}), planCan: { refresh: false, dismiss: false } };
  }
  /** A thread's goal, read from Codex when the chat is opened (its progress card, as Codex's app shows it). */
  async goalOf(threadId) {
    const r = await this.link.request('thread/goal/get', { threadId }).catch(() => null);
    if (r && r.goal) { const card = goalCard(r.goal); this.plans.set(threadId, { steps: card.steps, explanation: card.explanation, title: card.title, at: Date.now() }); }
  }
  /** The agent's threads, newest first — every client's (its terminal app's, its desktop app's, this office's), not its
   *  helpers' or reviews'. */
  async sessions({ agentKey, limit = 100 }) {
    const where = await this.agentOf(String(agentKey || ''));
    const r = await this.link.request('thread/list', { projectId: where.projectId || null, archived: false, limit: Math.min(200, Math.max(1, limit)), sortKey: 'recency_at', sortDirection: 'desc' });
    const rows = (r && Array.isArray(r.data) ? r.data : []).filter(isConversation);
    for (const t of rows) if (!this.threadInfo.has(t.id)) this.threadInfo.set(t.id, { projectId: t.projectId ?? null, cwd: str(t.cwd) || null, model: str(t.model) || null, effort: str(t.reasoningEffort) || null });
    return { sessions: rows.map(sessionOf) };
  }
  /** A chat's name, model, thinking level, permissions or mode, set on Codex's thread (as its own app sets them). */
  async patchSession({ sessionKey, model, effort, label, permissions, mode }) {
    if (!sessionKey || sessionKey === LAZY) return { ok: false };
    if (label !== undefined) await this.link.request('thread/name/set', { threadId: sessionKey, name: String(label || '').slice(0, 200) });
    const upd = {};
    if (model) upd.model = String(model);
    if (effort) upd.effort = String(effort);
    if (permissions) Object.assign(upd, await this.permissionParams(permissions));
    if (mode) Object.assign(upd, await this.modeParams(mode, model, effort, sessionKey));
    if (Object.keys(upd).length) {
      await this.subscribe(sessionKey);
      await this.link.request('thread/settings/update', { threadId: sessionKey, ...upd });
      const info = this.threadInfo.get(sessionKey) || {};
      this.threadInfo.set(sessionKey, { ...info, ...(upd.model ? { model: upd.model } : {}), ...(upd.effort ? { effort: upd.effort } : {}),
        ...(permissions && upd.permissions ? { permissions, profile: upd.permissions, approval: upd.approvalPolicy } : {}), ...(upd.collaborationMode ? { mode } : {}) });
    }
    return { ok: true };
  }
  /** A new chat copied from this one through its `count`th turn (all of it without one): Codex's fork. */
  async branch({ sessionKey, count }) {
    if (!sessionKey || sessionKey === LAZY) throw fail('bad_request', 'Nothing to branch yet');
    let lastTurnId = null;
    if (count) { const ids = await this.turnIds(sessionKey); lastTurnId = ids[Math.max(0, Math.min(ids.length, Number(count)) - 1)] || null; }
    const r = await this.link.request('thread/fork', { threadId: sessionKey, ...(lastTurnId ? { lastTurnId } : {}), excludeTurns: true }, { timeoutMs: 60000 });
    if (!r || !r.thread || !r.thread.id) throw fail('provider_error', 'Codex did not make the branch');
    this.subscribed.set(String(r.thread.id), this.link.gen);
    this.remember(String(r.thread.id), r);
    return { sessionKey: String(r.thread.id), title: str(r.thread.name) };
  }
  async archive({ sessionKey }) {
    if (!sessionKey || sessionKey === LAZY) throw fail('bad_request', 'Nothing to archive yet');
    await this.link.request('thread/archive', { threadId: sessionKey });
    this.subscribed.delete(sessionKey);
    return { archived: true };
  }
  async deleteSession({ sessionKey }) {
    if (!sessionKey || sessionKey === LAZY) return { ok: true };
    await this.link.request('thread/delete', { threadId: sessionKey });
    this.subscribed.delete(sessionKey); this.threadInfo.delete(sessionKey); this.usage.delete(sessionKey); this.plans.delete(sessionKey);
    return { ok: true };
  }
  /** A page has a chat open: its turns are followed for it, whichever client starts them — a lease, renewed while it stays
   *  open (the office floor too: midway, a turn already going on). */
  async watch({ agentKey, agent, sessionKey, ms = 150000, midway = false }) {
    if (!sessionKey || sessionKey === LAZY) return { ok: false };
    const was = this.watched.get(sessionKey);
    this.watched.set(sessionKey, { agentKey: String(agentKey || ''), agent: String(agent || agentKey || ''), until: Math.max(was ? was.until : 0, Date.now() + Math.min(600000, ms)),
      midway: !!(midway || (was && was.midway)) });
    try { await this.subscribe(sessionKey); } catch (e) { this.watched.delete(sessionKey); throw e; }
    if (midway && !was) this.catchUp(sessionKey).catch(() => {});   // (what it cannot tell now comes with its next steps)
    return { ok: true };
  }
  async unwatch({ sessionKey }) {
    this.watched.delete(sessionKey);
    const busy = [...this.runs.values()].some(r => r.threadId === sessionKey && !r.ended);
    if (!busy && this.subscribed.has(sessionKey)) { this.subscribed.delete(sessionKey); this.link.request('thread/unsubscribe', { threadId: sessionKey }).catch(() => {}); }
    return { ok: true };
  }
  /** The commands Codex runs itself, for the composer's / menu (the rest of its app's commands are its app's own screens). */
  commands() {
    return { commands: [
      { name: 'compact', alias: '/compact', description: 'Summarize the conversation to free up context', category: 'Codex', args: [] },
      { name: 'review', alias: '/review', description: 'Review the uncommitted changes, or what you describe', category: 'Codex', args: [{ name: 'instructions', description: 'What to review (optional)', required: false }] },
    ] };
  }
  /** The permissions and mode a chat has, with every choice Codex offers (the chat window's Permissions button). */
  async permissions({ sessionKey }) {
    const presets = await this.presets();
    if (sessionKey && sessionKey !== LAZY && !(this.threadInfo.get(sessionKey) || {}).permissions) await this.subscribe(sessionKey).catch(() => {});
    const info = sessionKey && sessionKey !== LAZY ? (this.threadInfo.get(sessionKey) || {}) : {};
    return { mode: presetOf(presets, info.profile, info.approval) || info.permissions || null, options: presets.map(({ id, label, hint, warn }) => ({ id, label, hint, ...(warn ? { warn: true } : {}) })),
      modes: MODES, collaboration: info.mode || 'default' };
  }
}
const STEP_KEEP = new Set(['fileChange', 'commandExecution']);
const userInput = item => (Array.isArray(item.content) ? item.content : []).filter(c => c && c.type === 'text').map(c => str(c.text)).join('\n').slice(0, 2000);
