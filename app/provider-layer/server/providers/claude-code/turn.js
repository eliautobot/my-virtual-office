// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One SDK query per office turn, with a durable Claude session id. The account-scoped office transcript is the
// history in the window: never enumerate a login's other terminal sessions or parse private Claude transcript files.
import { replyNotice } from '../../chat/reply-text.js';
import { randomUUID } from 'node:crypto';
import { denied, eligible, fail, options } from './runtime.js';
import { stepFiles } from '../step-files.js';

const ASK_MS = 3 * 60 * 1000;
const TOOL_KIND = { Read: 'read', Edit: 'edit', Write: 'edit', Glob: 'search', Grep: 'search' };
const count = n => Number.isFinite(n) && n >= 0 ? n : 0;
const used = u => count(u?.input_tokens) + count(u?.cache_read_input_tokens) + count(u?.cache_creation_input_tokens) + count(u?.output_tokens);
const hook = (permissionDecision, permissionDecisionReason) =>
  ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });

export class Turn {
  constructor(link, p, emit, done) {
    this.link = link;
    this.emit = emit;
    this.done = done;
    this.ctrl = new AbortController();
    this.pending = new Map();
    this.tools = new Map();
    this.resume = p.sessionKey !== '@new';
    this.key = this.resume ? p.sessionKey : randomUUID();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(this.key)) throw fail('bad_session', 'Start a new Claude Code chat.');
    this.model = p.model || link.models.default;
    this.effort = p.effort;
    const model = link.models.models.find(m => m.id === this.model);
    if (!model) throw fail('bad_model', 'Choose an available Claude model, or use the default.');
    if (this.effort && !model.effort?.some(e => e.id === this.effort)) throw fail('bad_effort', 'Choose an effort offered for this model or reset effort to default.');
    this.text = '';
    this.current = '';
    this.ended = false;
    this.started = Date.now();
  }

  async ask(name, input, { signal } = {}) {
    if (!await eligible(this.link.work, name, input) || this.ended || signal?.aborted) return denied('Outside the approved workspace or file access.');
    const command = JSON.stringify(input, null, 2);
    // Never ask someone to approve an unseen part of an edit. The bus caps this field at 4000 characters.
    if (command.length > 4000) return denied('Split this operation into smaller changes so the entire request can be reviewed.');
    const approvalId = randomUUID();
    const allowed = await new Promise(resolve => {
      const abort = () => decide(false);
      const timer = setTimeout(abort, ASK_MS);
      const decide = yes => {
        if (!this.pending.delete(approvalId)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.emit({ type: 'approval.resolved', approvalId, approved: yes, decision: yes ? 'allow-once' : 'deny' });
        resolve(yes);
      };
      this.pending.set(approvalId, decide);
      signal?.addEventListener('abort', abort, { once: true });
      this.emit({ type: 'approval.requested', approvalId, tool: name, approvalKind: TOOL_KIND[name],
        options: ['allow-once', 'deny'], title: 'Claude Code · ' + name, command, cwd: this.link.work.cwd,
        summary: 'One operation only. No response means deny.', expiresAt: Date.now() + ASK_MS });
    });
    return allowed && !this.ended && !signal?.aborted && await eligible(this.link.work, name, input)
      ? { behavior: 'allow', updatedInput: input } : denied('Not approved by the workspace owner.');
  }

  approve({ approvalId, decision, approved }) {
    const decide = this.pending.get(approvalId);
    if (!decide || (decision && !['allow-once', 'deny'].includes(decision))) throw fail('bad_approval', 'That approval is no longer available.');
    decide(approved === true && (!decision || decision === 'allow-once'));
    return { ok: true };
  }

  async start(content) {
    const w = this.link.work;
    const opts = { ...options(w, this.ctrl),
      ...(this.resume ? { resume: this.key } : { sessionId: this.key }),
      ...(this.model === 'default' ? {} : { model: this.model }), ...(this.effort ? { effort: this.effort } : {}) };
    // canUseTool alone is insufficient: default mode can approve reads locally. Force a decision on every
    // permitted call, block unknown tools and fail closed if the SDK cannot install this hook.
    if (w.tools.length) {
      opts.hooks = { PreToolUse: [{ onFailure: 'block', hooks: [async e =>
        await eligible(w, e.tool_name, e.tool_input) ? hook('ask', 'Confirm this operation in the office.') : hook('deny', 'Not an allowed workspace operation.')] }] };
      opts.canUseTool = (...args) => this.ask(...args);
    }
    async function* prompt() { yield { type: 'user', parent_tool_use_id: null, session_id: '', message: { role: 'user', content } }; }
    this.timer = setTimeout(() => this.finish('error', 'Claude Code timed out. Check the workspace before retrying.'), 30 * 60 * 1000);
    try {
      this.query = this.link.sdk.query({ prompt: prompt(), options: opts });
      for await (const item of this.query) {
        if (this.ended) return;
        if (item.session_id && item.session_id !== this.key) return this.finish('error', 'Claude Code returned another session. Start a new chat.');
        this.accept(item);
        if (this.ended) return;
      }
      this.finish('error', 'Claude Code closed before the answer finished.');
    } catch {
      this.finish('error', this.resume ? 'Could not resume this Claude Code chat. Check the connection and workspace, or start a new chat.' : 'Claude Code could not complete this request. Check the connection and model.');
    }
  }

  // The SDK sends partial events, a completed assistant block and finally a result. Show each word only once.
  delta(s) {
    if (!s) return;
    this.current += s;
    const next = (this.separator || '') + s;
    this.separator = '';
    this.text += next;
    // The shared event bus owns Unicode-safe packet boundaries.
    this.emit({ type: 'run.delta', text: next });
  }
  accept(item) {
    const e = item.event, m = item.message;
    if (item.type === 'stream_event') {
      if (e?.type === 'message_start') {
        this.model = e.message?.model || this.model;
        this.input = used(e.message?.usage);
        if (this.input) this.emit({ type: 'usage.update', used: this.input });
      } else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') this.delta(e.delta.text);
    } else if (item.type === 'assistant') {
      if (item.error) { this.problem = item.error; return; }
      this.model = m?.model || this.model;
      this.preview = replyNotice(m);
      if (m?.usage) this.input = used(m.usage);
      for (const b of m?.content || []) {
        if (b.type === 'text' && b.text) {
          if (!this.current || b.text.startsWith(this.current)) this.delta(b.text.slice(this.current.length));
          this.current = ''; this.separator = '\n\n';
        } else if (b.type === 'tool_use' && b.id && !this.tools.has(b.id)) {
          this.tools.set(b.id, b.name);
          this.emit({ type: 'tool.start', toolId: b.id, name: b.name, toolKind: TOOL_KIND[b.name] || 'other',
            title: b.name, input: String(b.input?.file_path || b.input?.path || b.input?.pattern || ''),
            files: stepFiles(b.name, b.input, { cwd: this.link.work?.cwd || '' }) });
        }
      }
    } else if (item.type === 'user' && Array.isArray(m?.content)) {
      for (const b of m.content) if (b.type === 'tool_result') this.toolDone(b.tool_use_id, !b.is_error);
    } else if (item.type === 'result') {
      if (item.is_error || item.subtype !== 'success' || this.problem) {
        const error = { authentication_failed: 'Anthropic rejected the key. Edit the connection.', billing_error: 'Check the available API credits in Anthropic Console.',
          rate_limit: 'Claude is rate limited. Try again later.', invalid_request: 'Claude rejected this request. Check the model and attachments.' }[this.problem];
        return this.finish('error', error || (item.subtype === 'error_max_turns' ? 'Claude Code reached the step limit.' : 'Claude Code returned an error. Check the connection and model.'));
      }
      // Some SDKs end a stream with only a result. Fill a missing suffix, but
      // never append the same block twice or mix a different result into it.
      if (item.result && (!this.text || (this.current && item.result.startsWith(this.current)))) {
        this.delta(item.result.slice(this.current.length));
      }
      const info = item.modelUsage?.[this.model] || Object.values(item.modelUsage || {})[0];
      this.emit({ type: 'usage.update', used: this.input || used(item.usage), ...(info?.contextWindow ? { size: info.contextWindow } : {}) });
      this.finish('ok', null, item);
    }
  }
  toolDone(toolId, ok) {
    const name = this.tools.get(toolId);
    if (!name) return;
    this.tools.delete(toolId);
    this.emit({ type: 'tool.end', toolId, name, ok, status: ok ? 'completed' : 'failed', text: ok ? 'Completed' : 'Not completed' });
  }
  finish(status, error = null, item = {}) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer);
    for (const decide of this.pending.values()) decide(false);
    for (const id of this.tools.keys()) this.toolDone(id, false);
    if (status !== 'ok') this.ctrl.abort();
    try { this.query?.close(); } catch { /* already closed */ }
    this.done();
    const usage = item.usage;
    const notice = replyNotice(item) || this.preview;
    this.emit({ type: 'run.end', status, text: this.text, ...(notice ? { historyPreview: notice } : {}), ...(error ? { error } : {}),
      model: this.model, ...(this.effort ? { effort: this.effort } : {}), ms: Date.now() - this.started,
      ...(usage ? { tokensIn: count(usage.input_tokens), tokensOut: count(usage.output_tokens) } : {}),
      ...(Number.isFinite(item.total_cost_usd) ? { cost: Math.round(item.total_cost_usd * 1e6) } : {}) });
  }
}
