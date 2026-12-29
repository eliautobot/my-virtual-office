// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Codex → the universal chat (docs/CODEX_PROVIDER.md). Pure functions, fed Codex app server notifications and records as
// its v2 protocol defines them (`codex app-server generate-ts`): a turn's item events become the provider bus's events; a
// thread's turns become the chat window's messages; its model list, thread rows, approval requests and questions become
// what the window's pickers, lists and cards show. Each rule follows how Codex's own clients read the same thing.
// Nothing here talks to Codex.
import path from 'node:path';
import { replyNotice } from '../../chat/reply-text.js';
import { splitMedia, mergeMedia } from '../media-lines.js';
import { commandFiles, stepFiles } from '../step-files.js';

const OUT_MAX = 4000;
const clip = (s, n = OUT_MAX) => (s.length > n ? `${s.slice(0, n)}\n…` : s);
const str = v => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const json = v => { try { return JSON.stringify(v); } catch { return ''; } };
const firstLine = s => str(s).split('\n').map(x => x.trim()).find(Boolean) || '';

// ------------------------------------------------------------------ one step
/** A step's kind (the chat window's icon), from a Codex item: commands by what Codex parsed them to do. */
export function kindOf(item) {
  const t = item && item.type;
  if (t === 'commandExecution') {
    const acts = Array.isArray(item.commandActions) ? item.commandActions : [];
    if (acts.length && acts.every(a => a && a.type === 'read')) return 'read';
    if (acts.length && acts.every(a => a && (a.type === 'search' || a.type === 'listFiles'))) return 'search';
    return 'execute';
  }
  if (t === 'fileChange') {
    const ch = Array.isArray(item.changes) ? item.changes : [];
    if (ch.length && ch.every(c => c && c.kind && c.kind.type === 'delete')) return 'delete';
    if (ch.length && ch.every(c => c && c.kind && c.kind.type === 'update' && c.kind.move_path)) return 'move';
    return 'edit';
  }
  if (t === 'webSearch') return item.action && item.action.type === 'open_page' ? 'fetch' : 'search';
  if (t === 'imageView') return 'read';
  if (t === 'collabAgentToolCall' || t === 'subAgentActivity' || t === 'plan') return 'think';
  if (t === 'mcpToolCall' || t === 'dynamicToolCall') return /search/i.test(str(item.tool)) ? 'search' : /fetch|read|get|open/i.test(str(item.tool)) ? 'fetch' : 'other';
  return 'other';
}
const COLLAB = { spawnAgent: 'Start a helper agent', sendInput: 'Tell a helper agent', sendMessage: 'Message a helper agent', resumeAgent: 'Resume a helper agent',
  wait: 'Wait for helper agents', closeAgent: 'Close a helper agent', followupTask: 'Give a helper a follow-up', interruptAgent: 'Interrupt a helper agent', listAgents: 'List helper agents' };
/** What a step is called, in the person's words, as Codex's own app names it. */
export function titleOf(item) {
  const t = item && item.type;
  if (t === 'commandExecution') {
    const acts = Array.isArray(item.commandActions) ? item.commandActions : [];
    if (acts.length === 1) {
      const a = acts[0];
      if (a.type === 'read') return `Read ${a.name || path.basename(str(a.path))}`.slice(0, 120);
      if (a.type === 'listFiles') return `List ${a.path || 'files'}`.slice(0, 120);
      if (a.type === 'search') return `Search${a.query ? ` for ${a.query}` : ''}${a.path ? ` in ${a.path}` : ''}`.slice(0, 120);
    }
    if (acts.length > 1 && acts.every(a => a.type === 'read')) return `Read ${acts.length} files`;
    return item.source === 'userShell' || item.source === 'humanCommand' ? 'Your command' : 'Run a command';
  }
  if (t === 'fileChange') {
    const ch = Array.isArray(item.changes) ? item.changes : [];
    if (ch.length === 1) {
      const c = ch[0], name = path.basename(str(c.path));
      const k = c.kind && c.kind.type;
      return (k === 'add' ? `Create ${name}` : k === 'delete' ? `Delete ${name}` : c.kind && c.kind.move_path ? `Move ${name}` : `Edit ${name}`).slice(0, 120);
    }
    return ch.length ? `Edit ${ch.length} files` : 'Edit files';
  }
  if (t === 'mcpToolCall') return `${str(item.server)} · ${str(item.tool)}`.slice(0, 120);
  if (t === 'dynamicToolCall') return str(item.tool || 'Tool').slice(0, 120);
  if (t === 'webSearch') {
    const a = item.action || {};
    if (a.type === 'open_page') return `Open ${a.url || 'a page'}`.slice(0, 120);
    if (a.type === 'find_in_page') return `Find in ${a.url || 'the page'}`.slice(0, 120);
    return 'Search the web';
  }
  if (t === 'imageView') return `View ${path.basename(str(item.path)) || 'an image'}`.slice(0, 120);
  if (t === 'collabAgentToolCall') return COLLAB[item.tool] || 'Helper agents';
  if (t === 'imageGeneration') return 'Make an image';
  if (t === 'contextCompaction') return 'Compact the conversation';
  return str(t || 'Step');
}
/** What a step was given, as one line or a few: the command, the paths, the query. */
export function inputOf(item) {
  const t = item && item.type;
  if (t === 'commandExecution') return str(item.command);
  if (t === 'fileChange') return (Array.isArray(item.changes) ? item.changes : []).map(c => str(c.path)).filter(Boolean).slice(0, 20).join('\n');
  if (t === 'mcpToolCall' || t === 'dynamicToolCall') { const a = item.arguments; return a === undefined || a === null ? '' : typeof a === 'string' ? a : json(a).slice(0, 2000); }
  if (t === 'webSearch') { const a = item.action || {}; return str(item.query || a.query || (Array.isArray(a.queries) ? a.queries.join(' · ') : '') || a.url || ''); }
  if (t === 'imageView') return str(item.path);
  if (t === 'collabAgentToolCall') return str(item.prompt).slice(0, 2000);
  if (t === 'imageGeneration') return str(item.revisedPrompt);
  return '';
}
/** The files a step works on: its own changes and reads as Codex lists them; a command's by what Codex parsed it to read. */
export function filesOf(item) {
  const t = item && item.type, cwd = str(item && item.cwd);
  if (t === 'fileChange') return (Array.isArray(item.changes) ? item.changes : []).flatMap(c => [{ path: str(c?.path), op: c?.kind?.type === 'delete' ? 'delete' : 'write' }, ...(str(c?.kind?.move_path) ? [{ path: c.kind.move_path, op: 'write' }] : [])]);
  if (t === 'commandExecution') {
    const reads = (Array.isArray(item.commandActions) ? item.commandActions : []).filter(a => a && a.type === 'read' && str(a.path)).map(a => ({ path: a.path, op: 'read', cwd, guess: true }));
    return [...reads, ...commandFiles(shellLine(str(item.command)), cwd)];
  }
  if (t === 'imageView') return [{ path: str(item.path), op: 'read', cwd }];
  if (t === 'imageGeneration') return str(item.savedPath) ? [{ path: item.savedPath, op: 'write' }] : [];
  if (t === 'mcpToolCall' || t === 'dynamicToolCall') return stepFiles(str(item.tool), item.arguments, { cwd });
  return [];
}
/** A command as Codex runs it (bash -lc '…'), without its shell. */
const shellLine = line => { const m = /^(?:\S*\/)?(?:ba|z|da)?sh -l?c ([\s\S]+)$/.exec(line); if (!m) return line; const q = m[1].trim(); return /^'[\s\S]*'$/.test(q) ? q.slice(1, -1).replace(/'\\''/g, "'") : /^"[\s\S]*"$/.test(q) ? q.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : q; };
/** How a finished step went: its output, whether it went well, its exit code. */
export function resultOf(item) {
  const t = item && item.type;
  const failed = ['failed', 'declined', 'interrupted'].includes(str(item && item.status));
  if (t === 'commandExecution') {
    const exit = Number.isFinite(item.exitCode) ? item.exitCode : undefined;
    return { text: str(item.aggregatedOutput), ok: !failed && (exit === undefined || exit === 0), ...(exit !== undefined ? { exitCode: exit } : {}),
      ...(item.status === 'declined' ? { declined: true } : {}) };
  }
  if (t === 'fileChange') {
    const diffs = (Array.isArray(item.changes) ? item.changes : []).map(c => (str(c.diff) ? `${str(c.path)}\n${str(c.diff)}` : str(c.path))).join('\n\n');
    return { text: diffs, ok: !failed, ...(item.status === 'declined' ? { declined: true } : {}) };
  }
  if (t === 'mcpToolCall') {
    if (item.error) return { text: str(item.error.message || json(item.error)), ok: false };
    const content = item.result && Array.isArray(item.result.content) ? item.result.content : [];
    const text = content.map(c => (c && c.type === 'text' ? str(c.text) : c && c.type ? `[${c.type}]` : '')).filter(Boolean).join('\n') || (item.result && item.result.structuredContent ? json(item.result.structuredContent) : '');
    return { text, ok: !failed };
  }
  if (t === 'dynamicToolCall') {
    const text = (Array.isArray(item.contentItems) ? item.contentItems : []).map(c => str(c && (c.text || c.imageUrl))).filter(Boolean).join('\n');
    return { text, ok: !failed && item.success !== false };
  }
  if (t === 'webSearch') {
    const r = Array.isArray(item.results) ? item.results : [];
    return { text: r.slice(0, 10).map(x => [str(x && x.title), str(x && x.url)].filter(Boolean).join(' — ')).join('\n'), ok: !failed };
  }
  if (t === 'collabAgentToolCall') {
    const st = item.agentsStates && typeof item.agentsStates === 'object' ? Object.entries(item.agentsStates) : [];
    return { text: st.map(([id, s]) => `${id}: ${str(s && (s.status || s.state || json(s)))}${s && s.message ? ` — ${str(s.message)}` : ''}`).join('\n'), ok: !failed };
  }
  if (t === 'imageGeneration') return { text: item.savedPath ? `Saved to ${item.savedPath}` : str(item.failure), ok: !failed && !item.failure };
  return { text: '', ok: !failed };
}
/** The items that are steps in the chat window (the rest: the person's words, the answer's words, its reasoning). */
export const STEP_TYPES = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'collabAgentToolCall', 'imageGeneration']);

/** The text of the person's message (its text inputs; a skill or a file named as Codex's own app shows it). */
export function userTextOf(content) {
  return (Array.isArray(content) ? content : []).map(c => {
    if (!c || typeof c !== 'object') return '';
    if (c.type === 'text') return str(c.text);
    if (c.type === 'skill') return `$${str(c.name)}`;
    if (c.type === 'mention') return `@${str(c.name || c.path)}`;
    return '';
  }).filter(Boolean).join('\n');
}
/** The pictures of the person's message (the files Codex was given), as names. */
export const imagesOf = content => (Array.isArray(content) ? content : []).filter(c => c && (c.type === 'localImage' || c.type === 'image')).map(c => path.basename(str(c.path || c.url || 'image')));

// ------------------------------------------------------------------ one turn, live
const PLAN_STATUS = { pending: 'pending', inProgress: 'in_progress', completed: 'completed' };
/** Codex's goal for a thread (thread/goal: an objective it pursues across turns, with its status and what it has used) as
 *  the progress card: the objective as its one step, how it stands as the card's line. */
const GOAL_STEP = { active: 'in_progress', complete: 'completed' };
const GOAL_WORD = { active: 'Working on it', paused: 'Paused', blocked: 'Blocked', usageLimited: 'Stopped: usage limit', budgetLimited: 'Stopped: token budget', complete: 'Done' };
export function goalCard(goal) {
  if (!goal || !str(goal.objective)) return { title: 'Goal', steps: [], explanation: '' };
  const used = [Number.isFinite(goal.tokensUsed) && goal.tokensUsed ? `${Math.round(goal.tokensUsed / 1000)}k tokens${Number.isFinite(goal.tokenBudget) && goal.tokenBudget ? ` of ${Math.round(goal.tokenBudget / 1000)}k` : ''}` : '',
    Number.isFinite(goal.timeUsedSeconds) && goal.timeUsedSeconds >= 60 ? `${Math.round(goal.timeUsedSeconds / 60)} min` : ''].filter(Boolean).join(' · ');
  return { title: 'Goal', steps: [{ step: str(goal.objective).slice(0, 290), status: GOAL_STEP[goal.status] || 'pending' }],
    explanation: [GOAL_WORD[goal.status] || str(goal.status), used].filter(Boolean).join(' · ') };
}
export const planOf = steps => (Array.isArray(steps) ? steps : []).filter(s => s && str(s.step)).slice(0, 50).map(s => ({ step: str(s.step).slice(0, 290), status: PLAN_STATUS[s.status] || 'pending' }));

/**
 * One turn's translation: feed(method, params) takes a Codex notification that belongs to this turn and emits the universal
 * events through emit(e) (the adapter adds kind, connectionId, agentKey, sessionKey and runId). The answer is every agent
 * message of the turn — its commentary between steps, then its final words — joined as its history keeps them.
 */
export class RunTranslator {
  constructor({ emit }) {
    this.emit = emit; this.ended = false; this.lastPhase = null; this.t0 = Date.now();
    this.messages = new Map();       // item id → text so far (agent messages, in order of their start)
    this.order = [];                 // agent message item ids, in order
    this.thinking = ''; this.tools = new Map(); this.usage = null; this.model = null; this.effort = null; this.title = null;
    this.turnId = null; this.planned = false;
  }
  status(phase) {
    if (!phase || phase === this.lastPhase) return;
    this.lastPhase = phase;
    this.emit({ type: 'run.status', phase });
  }
  /** The answer so far: each agent message, a paragraph apart. */
  text() { return this.order.map(id => str(this.messages.get(id)).trim()).filter(Boolean).join('\n\n'); }
  feed(method, p = {}) {
    if (this.ended) return true;
    switch (method) {
      case 'turn/started': if (p.turn && p.turn.id) this.turnId = String(p.turn.id); this.status('Thinking'); break;
      case 'item/started': this.started(p.item || {}); break;
      case 'item/agentMessage/delta': this.delta(str(p.itemId), str(p.delta)); break;
      case 'item/reasoning/summaryTextDelta': this.think(str(p.delta)); break;
      case 'item/reasoning/summaryPartAdded': if (this.thinking) this.think('\n\n'); break;
      case 'item/reasoning/textDelta': if (!this.summaries) this.raw = (this.raw || '') + str(p.delta); break;
      case 'item/commandExecution/outputDelta': this.toolOut(str(p.itemId), str(p.delta)); break;
      case 'item/fileChange/outputDelta': this.toolOut(str(p.itemId), str(p.delta)); break;
      case 'item/mcpToolCall/progress': if (str(p.message)) this.toolOut(str(p.itemId), `${str(p.message)}\n`); break;
      case 'item/plan/delta': this.status('Writing a plan'); break;
      case 'item/completed': this.completed(p.item || {}); break;
      case 'turn/plan/updated': this.plan(p); break;
      case 'thread/goal/updated': { const g = goalCard(p.goal); this.emit({ type: 'plan.update', title: g.title, steps: g.steps, ...(g.explanation ? { explanation: g.explanation } : {}), updatedAt: Date.now() }); break; }
      case 'thread/tokenUsage/updated': this.tokens(p.tokenUsage); break;
      case 'thread/name/updated': if (str(p.threadName).trim()) this.title = str(p.threadName).trim().slice(0, 200); break;
      case 'model/rerouted': if (str(p.toModel)) { this.model = str(p.toModel); this.status(`Switched to ${str(p.toModel)}`); } break;
      case 'error': if (p.willRetry) this.status(`Retrying: ${firstLine(p.error && p.error.message).slice(0, 100)}`); else this.lastError = str(p.error && p.error.message); break;
      case 'turn/completed': this.complete(p.turn || {}); break;
      default: break;
    }
    return this.ended;
  }
  started(item) {
    const t = item.type, id = str(item.id);
    if (t === 'agentMessage') { if (!this.messages.has(id)) { this.messages.set(id, ''); this.order.push(id); } this.lastPhase = null; return; }
    if (t === 'reasoning') { this.status('Thinking'); return; }
    if (t === 'contextCompaction') { this.status('Compacting the conversation'); return; }
    if (t === 'plan') { this.status('Writing a plan'); return; }
    if (t === 'enteredReviewMode') { this.status('Reviewing'); return; }
    if (!STEP_TYPES.has(t) || !id || this.tools.has(id)) return;
    const input = inputOf(item);
    this.tools.set(id, { t0: Date.now(), item });
    this.lastPhase = null;
    this.emit({ type: 'tool.start', toolId: id, name: t, title: titleOf(item), toolKind: kindOf(item), ...(input ? { input } : {}), raw: json(item).slice(0, 4000), files: filesOf(item) });
  }
  delta(id, d) {
    if (!d) return;
    if (!this.messages.has(id)) { this.messages.set(id, ''); this.order.push(id); }
    // (a new message after an earlier one: a paragraph apart, as the answer is joined)
    const lead = !this.messages.get(id) && this.order.indexOf(id) > 0 && this.order.slice(0, this.order.indexOf(id)).some(x => str(this.messages.get(x)).trim()) ? '\n\n' : '';
    this.messages.set(id, this.messages.get(id) + d);
    this.lastPhase = null;
    this.emit({ type: 'run.delta', text: lead + d });
  }
  think(d) {
    if (!d) return;
    this.summaries = true;
    this.thinking += d;
    this.emit({ type: 'run.delta', thinking: d });
  }
  toolOut(id, d) {
    if (!d || !this.tools.has(id)) return;
    this.emit({ type: 'tool.update', toolId: id, text: d.slice(0, 4000) });
  }
  completed(item) {
    const t = item.type, id = str(item.id);
    if (t === 'agentMessage') {
      // (its final words win over what streamed)
      if (!this.messages.has(id)) { this.messages.set(id, ''); this.order.push(id); }
      this.preview = replyNotice(item);
      const was = str(this.messages.get(id)), final = str(item.text);
      if (final && final !== was) {
        if (final.startsWith(was)) this.delta(id, final.slice(was.length));
        else { this.messages.set(id, final); this.emit({ type: 'run.delta', text: this.text(), replace: true }); }
      }
      return;
    }
    if (t === 'reasoning') {
      // (a model whose summary did not stream: its summary whole)
      if (!this.summaries) { const s = (Array.isArray(item.summary) ? item.summary : []).map(str).filter(Boolean).join('\n\n'); if (s) this.think(s); }
      return;
    }
    if (t === 'plan' && str(item.text)) { this.planText = str(item.text); return; }
    if (!STEP_TYPES.has(t)) return;
    let tool = this.tools.get(id);
    if (!tool) { this.started(item); tool = this.tools.get(id); }
    if (!tool || tool.done) return;
    tool.done = true;
    const r = resultOf(item);
    const ms = Number.isFinite(item.durationMs) ? item.durationMs : Date.now() - tool.t0;
    this.emit({ type: 'tool.end', toolId: id, name: t, title: titleOf(item), ok: r.ok, status: r.declined ? 'declined' : r.ok ? 'completed' : 'failed', text: clip(r.text),
      ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), ms, ...(t === 'commandExecution' && str(item.cwd) ? { cwd: str(item.cwd) } : {}), ...(r.ok ? { files: filesOf(item) } : {}) });
  }
  plan(p) {
    this.planned = true;
    this.emit({ type: 'plan.update', title: 'Plan', steps: planOf(p.plan), ...(str(p.explanation) ? { explanation: str(p.explanation) } : {}), updatedAt: Date.now() });
  }
  tokens(u) {
    if (!u || typeof u !== 'object') return;
    this.usage = u;
    const used = u.last && Number.isFinite(u.last.totalTokens) ? u.last.totalTokens : null;
    const size = Number.isFinite(u.modelContextWindow) ? u.modelContextWindow : null;
    if (used !== null || size !== null) this.emit({ type: 'usage.update', ...(used !== null ? { used } : {}), ...(size !== null ? { size } : {}) });
  }
  complete(turn) {
    const s = str(turn.status);
    const status = s === 'interrupted' ? 'stopped' : s === 'failed' ? 'error' : 'ok';
    const error = status === 'error' ? (str(turn.error && turn.error.message) || this.lastError || 'Codex could not answer') : undefined;
    this.preview = replyNotice(turn) || this.preview;
    this.end(status, { error, ms: Number.isFinite(turn.durationMs) ? turn.durationMs : undefined });
  }
  end(status, { error, ms } = {}) {
    if (this.ended) return;
    this.ended = true;
    // (a turn that wrote a plan (Plan mode) answers with it)
    const text = this.text() || (this.planText ? this.planText : '');
    const sm = splitMedia(text);
    const e = { type: 'run.end', status, text: sm.text, ms: ms ?? Date.now() - this.t0 };
    if (this.preview) e.historyPreview = this.preview;
    if (sm.media.length) e.media = mergeMedia(sm.media);
    if (this.model) e.model = this.model;
    if (this.effort) e.effort = this.effort;
    if (this.thinking) e.thinking = this.thinking;
    const last = this.usage && this.usage.last;
    if (last && Number.isFinite(last.inputTokens)) e.tokensIn = last.inputTokens;
    if (last && Number.isFinite(last.outputTokens)) e.tokensOut = last.outputTokens;
    if (error) e.error = String(error).slice(0, 400);
    if (this.title) e.title = this.title.slice(0, 60);
    this.emit(e);
  }
}

// ------------------------------------------------------------------ what Codex asks the person
/** The universal answers to an approval, from what Codex offers (availableDecisions), in Codex's order; each with the
 *  decision Codex takes back. A decision the window has no button for (cancel: stop the turn) is left to Stop. */
export function choicesOf(method, p = {}) {
  const out = [];
  const add = (option, decision) => { if (!out.some(x => x.option === option)) out.push({ option, decision }); };
  if (method === 'item/permissions/requestApproval') {
    add('allow-once', { scope: 'turn' }); add('allow-session', { scope: 'session' }); add('deny', null);
    return out;
  }
  const offered = Array.isArray(p.availableDecisions) && p.availableDecisions.length ? p.availableDecisions
    : method === 'item/fileChange/requestApproval' ? ['accept', 'acceptForSession', 'decline'] : ['accept', 'acceptForSession', 'decline'];
  for (const d of offered) {
    if (d === 'accept') add('allow-once', 'accept');
    else if (d === 'acceptForSession') add('allow-session', 'acceptForSession');
    else if (d === 'decline') add('deny', 'decline');
    else if (d && typeof d === 'object' && d.acceptWithExecpolicyAmendment) add('allow-always', d);
    else if (d && typeof d === 'object' && d.applyNetworkPolicyAmendment) {
      const a = d.applyNetworkPolicyAmendment.network_policy_amendment || {};
      if (str(a.action) === 'allow' || !a.action) add('allow-always', d);
    }
  }
  if (!out.some(x => x.option === 'deny')) add('deny', 'decline');
  return out;
}
const permsText = perm => {
  const p = perm || {}, parts = [];
  if (p.network) parts.push(`Network: ${json(p.network).slice(0, 300)}`);
  if (p.fileSystem) parts.push(`Files: ${json(p.fileSystem).slice(0, 300)}`);
  return parts.join('\n');
};
/** One of Codex's approval requests as the chat's approval card (its id: the request's own). `item`: the step it is about,
 *  when it started already (a file change's paths). */
export function approvalOf(method, rqId, p = {}, item = null) {
  const choices = choicesOf(method, p);
  const base = { type: 'approval.requested', approvalId: `a${str(rqId)}`.slice(0, 190), options: choices.map(c => c.option) };
  if (method === 'item/commandExecution/requestApproval') {
    const net = p.networkApprovalContext;
    return { ...base, approvalKind: 'exec', tool: 'shell', title: net ? `Allow network access to ${str(net.host)}` : p.kind === 'writeStdin' ? 'Type into a running command' : 'Run a command',
      ...(str(p.command) ? { command: str(p.command) } : {}), ...(str(p.cwd) ? { cwd: str(p.cwd) } : {}),
      summary: [str(p.reason), p.additionalPermissions ? permsText(p.additionalPermissions) : ''].filter(Boolean).join('\n').slice(0, 1000) };
  }
  if (method === 'item/fileChange/requestApproval') {
    const files = item && Array.isArray(item.changes) ? item.changes.map(c => str(c.path)).filter(Boolean) : [];
    return { ...base, approvalKind: 'edit', tool: 'apply_patch', title: p.grantRoot ? `Allow changes in ${str(p.grantRoot)}` : files.length === 1 ? `Change ${path.basename(files[0])}` : files.length ? `Change ${files.length} files` : 'Change files',
      ...(files.length ? { command: files.slice(0, 20).join('\n') } : {}), summary: str(p.reason).slice(0, 1000) };
  }
  if (method === 'item/permissions/requestApproval') {
    return { ...base, approvalKind: 'permissions', tool: 'permissions', title: 'Allow more access', ...(str(p.cwd) ? { cwd: str(p.cwd) } : {}),
      summary: [str(p.reason), permsText(p.permissions)].filter(Boolean).join('\n').slice(0, 1000) };
  }
  return null;
}
/** The answer Codex takes for the decision the person made (one of choicesOf's options). */
export function decisionFor(method, p, option) {
  const c = choicesOf(method, p).find(x => x.option === option) || choicesOf(method, p).find(x => x.option === 'deny');
  if (method === 'item/permissions/requestApproval') return c.decision ? { permissions: p.permissions || {}, scope: c.decision.scope } : { permissions: {}, scope: 'turn' };
  return { decision: c.decision };
}
/** Codex's questions to the person (request_user_input: up to a few, each with options, a free answer or a secret one). */
export function questionsOf(method, p = {}) {
  if (method === 'item/tool/requestUserInput') {
    return (Array.isArray(p.questions) ? p.questions : []).slice(0, 5).filter(q => q && q.id && q.question).map(q => ({
      questionId: str(q.id).slice(0, 80), header: str(q.header).slice(0, 40), question: str(q.question),
      options: (Array.isArray(q.options) ? q.options : []).filter(o => o && str(o.label)).slice(0, 8).map(o => ({ label: str(o.label).slice(0, 200), ...(str(o.description) ? { description: str(o.description).slice(0, 500) } : {}) })),
      multiSelect: false, other: q.isOther === true || !(Array.isArray(q.options) && q.options.length), secret: q.isSecret === true }));
  }
  if (method === 'mcpServer/elicitation/request') {
    const title = `${str(p.serverName)} asks`;
    if (p.mode === 'form' || p.mode === 'openai/form' || p.mode === 'openaiForm') {
      const props = p.requestedSchema && typeof p.requestedSchema === 'object' && p.requestedSchema.properties ? Object.entries(p.requestedSchema.properties) : [];
      if (!props.length) return [{ questionId: 'confirm', header: title.slice(0, 40), question: str(p.message) || 'Allow it?', options: [{ label: 'Accept' }, { label: 'Decline' }], multiSelect: false, other: false }];
      return props.slice(0, 5).map(([k, s]) => ({ questionId: str(k).slice(0, 80), header: title.slice(0, 40), question: `${str(p.message) ? `${str(p.message)}\n` : ''}${str(s && (s.title || s.description)) || k}`,
        options: (Array.isArray(s && s.enum) ? s.enum : s && s.type === 'boolean' ? ['true', 'false'] : []).slice(0, 8).map(v => ({ label: str(v).slice(0, 200) })),
        multiSelect: false, other: !(s && (Array.isArray(s.enum) || s.type === 'boolean')), secret: /password|secret|token/i.test(str(s && s.format) + k) }));
    }
    if (p.mode === 'url') return [{ questionId: 'confirm', header: title.slice(0, 40), question: `${str(p.message)}\n${str(p.url)}`.trim(), options: [{ label: 'Done' }, { label: 'Decline' }], multiSelect: false, other: false }];
    return [{ questionId: 'confirm', header: title.slice(0, 40), question: str(p.message || p.description || p.title) || 'Allow it?', options: [{ label: 'Accept' }, { label: 'Decline' }], multiSelect: false, other: false }];
  }
  return [];
}
/** The person's answers ({ questionId: [choices or words] }) as the result Codex's request takes. */
export function answerFor(method, p, answers, cancel) {
  const list = v => (Array.isArray(v) ? v : [v]).map(x => str(x)).filter(Boolean);
  if (method === 'item/tool/requestUserInput') {
    if (cancel) return { answers: {} };
    return { answers: Object.fromEntries(Object.entries(answers || {}).map(([k, v]) => [k, { answers: list(v) }])) };
  }
  if (method === 'mcpServer/elicitation/request') {
    if (cancel) return { action: 'cancel', content: null, _meta: null };
    const a = answers || {};
    if (a.confirm !== undefined) { const v = list(a.confirm)[0] || ''; return { action: /^(decline)$/i.test(v) ? 'decline' : 'accept', content: null, _meta: null }; }
    const props = p.requestedSchema && p.requestedSchema.properties ? p.requestedSchema.properties : {};
    const content = {};
    for (const [k, v] of Object.entries(a)) {
      const s = props[k] || {}, x = list(v)[0];
      if (x === undefined) continue;
      content[k] = s.type === 'boolean' ? x === 'true' : (s.type === 'number' || s.type === 'integer') && Number.isFinite(Number(x)) ? Number(x) : x;
    }
    return { action: 'accept', content, _meta: null };
  }
  return {};
}

// ------------------------------------------------------------------ a thread's record
/**
 * A thread's turns (thread/read with its turns) as the chat window's messages: the person's message of each turn (meta.row:
 * that turn's place — what going back to it rewinds to), then the turn's answer — every agent message, its reasoning,
 * its steps with how each ended (meta.upto: the turns up to it — what a branch copies). A compaction is marked; a turn
 * that failed says why.
 */
export function historyOf(turns) {
  const out = [];
  (Array.isArray(turns) ? turns : []).forEach((turn, i) => {
    if (!turn || typeof turn !== 'object') return;
    const items = Array.isArray(turn.items) ? turn.items : [];
    const startTs = Number.isFinite(turn.startedAt) ? turn.startedAt * 1000 : null, endTs = Number.isFinite(turn.completedAt) ? turn.completedAt * 1000 : startTs;
    // (a turn is the person's message, then the answer; a message steered into the turn while it ran splits it there — the
    // answer so far, the person's words, the rest of the answer — as Codex's own app shows it)
    let ans = null, texts = [], said = false, any = false;
    const open = () => { ans = { role: 'assistant', text: '', ts: endTs, meta: { steps: [], thinking: '', media: [], upto: i + 1, turn: str(turn.id) } }; texts = []; };
    const close = () => {
      if (!ans) return;
      const sm = splitMedia(texts.join('\n\n'));
      ans.text = sm.text;
      ans.meta.media = mergeMedia([], sm.media);
      if (!ans.meta.steps.length) delete ans.meta.steps;
      if (!ans.meta.thinking) delete ans.meta.thinking;
      if (!ans.meta.media.length) delete ans.meta.media;
      if (ans.text || ans.meta.steps || ans.meta.thinking) { out.push(ans); any = true; }
      ans = null;
    };
    open();
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      if (it.type === 'userMessage') {
        const text = userTextOf(it.content), pics = imagesOf(it.content);
        const msg = { role: 'user', text: text || (pics.length ? `(${pics.join(', ')})` : ''), ts: startTs, meta: { turn: str(turn.id), ...(said ? { steered: true } : { row: i }) } };
        if (!said) { out.push(msg); said = true; continue; }
        close(); out.push(msg); open();
        continue;
      }
      if (it.type === 'agentMessage') {
        if (str(it.text).trim()) texts.push(str(it.text).trim());
        const notice = replyNotice(it) || replyNotice(turn);
        if (notice) ans.meta.historyPreview = notice;
        continue;
      }
      if (it.type === 'reasoning') { const s = (Array.isArray(it.summary) ? it.summary : []).map(str).filter(Boolean).join('\n\n'); if (s) ans.meta.thinking += (ans.meta.thinking ? '\n\n' : '') + s; continue; }
      if (it.type === 'plan' && str(it.text)) { if (!items.some(x => x && x.type === 'agentMessage' && str(x.text).trim())) texts.push(str(it.text)); continue; }
      if (it.type === 'contextCompaction') { close(); out.push({ role: 'system', text: 'The conversation was compacted here.', ts: startTs, status: 'compaction' }); open(); continue; }
      if (!STEP_TYPES.has(it.type)) continue;
      const r = resultOf(it);
      ans.meta.steps.push({ id: str(it.id), name: it.type, title: titleOf(it), kind: kindOf(it), input: inputOf(it), output: clip(r.text), ok: r.ok, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}) });
    }
    close();
    if (turn.status === 'failed') out.push({ role: 'system', text: str(turn.error && turn.error.message) || 'Codex could not answer', ts: endTs, status: 'failed' });
    else if (turn.status === 'interrupted' && !any) out.push({ role: 'system', text: 'Stopped before it answered.', ts: endTs, status: 'stopped' });
  });
  return out;
}

// ------------------------------------------------------------------ pickers and lists
const EFFORT_LABEL = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
const effortLabel = e => EFFORT_LABEL[e] || str(e).replace(/^\w/, c => c.toUpperCase());
/** Codex's model list (model/list) as the model picker's: the models it offers this account (hidden ones out), each with
 *  the reasoning levels it takes and its default level; the default model is the one Codex's config names, else Codex's. */
export function modelsOf(list, configModel = null) {
  const data = list && Array.isArray(list.data) ? list.data : [];
  const models = data.filter(m => m && m.id && !m.hidden).slice(0, 200).map(m => {
    const efforts = Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [];
    return { id: str(m.id), label: str(m.displayName || m.id), description: str(m.description).slice(0, 200), reasoning: efforts.length > 0, isDefault: !!m.isDefault,
      ...(Array.isArray(m.inputModalities) && m.inputModalities.includes('image') ? { images: true } : {}),
      ...(efforts.length ? { effort: efforts.map(e => ({ id: str(e.reasoningEffort), label: effortLabel(e.reasoningEffort), description: str(e.description).slice(0, 160) })) } : {}),
      ...(m.defaultReasoningEffort ? { effortDefault: str(m.defaultReasoningEffort) } : {}) };
  });
  const def = (configModel && models.find(m => m.id === configModel) ? configModel : null) || (models.find(m => m.isDefault) || {}).id || null;
  return { default: def, models };
}
/** Where a thread came from, in a word (cli, vscode, exec, the office's own …). */
export function sourceOf(t) {
  const s = t && t.source;
  if (typeof s === 'string') return s;
  if (s && typeof s === 'object') { const k = Object.keys(s)[0]; return k === 'custom' ? str(s.custom).slice(0, 40) : k || null; }
  return null;
}
/** A thread (thread/list, thread/read) as the chat list's row: its name (or the first words said), when it last changed. */
export function sessionOf(t) {
  // (a chat the office's older path started carries its relay header first: the words after it name the chat)
  const title = str(t.name).trim() || firstLine(str(t.preview).replace(/^\s*\[A2A[^\]]*\]\s*/, '')).slice(0, 80) || 'Chat';
  const at = Number.isFinite(t.recencyAt) ? t.recencyAt : Number.isFinite(t.updatedAt) ? t.updatedAt : t.createdAt;
  return { key: str(t.id), title: title.slice(0, 120), updatedAt: Number.isFinite(at) ? at * 1000 : null, model: t.model ? str(t.model) : null, source: sourceOf(t) };
}
/** Whether a thread is the person's own conversation (not a helper agent's, a review's or a compaction's). */
export function isConversation(t) {
  if (!t || t.ephemeral || t.parentThreadId || t.attachedToThreadId) return false;
  const s = t.source;
  return !(s && typeof s === 'object' && (s.subagent || s.internal));
}
