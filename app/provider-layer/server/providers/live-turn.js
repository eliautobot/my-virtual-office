// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// One turn as it is written: its words and thoughts, each in pieces with a name of its own, what waits for the person, what it
// cost. A finished piece replaces what was streamed of it, never the whole answer.
export class LiveTurn {
  constructor(emit) {
    Object.assign(this, { emit, items: new Map(), thoughts: new Map(), pending: new Map(), media: [], meter: {}, text: '', thinking: '', error: '', startedAt: Date.now() });
  }
  write(id, value, whole = false) {
    const was = this.items.get(id) || '', now = whole ? value : was + value;
    this.items.set(id, now);
    if (now === was) return;
    const next = [...this.items.values()].filter(Boolean).join('\n\n');
    if (next.startsWith(this.text)) this.emit({ type: 'run.delta', text: next.slice(this.text.length) }); else this.emit({ type: 'run.delta', replace: true, text: next });
    this.text = next;
  }
  think(id, value, whole = false) {
    const was = this.thoughts.get(id) || '', now = whole ? value : was + value;
    this.thoughts.set(id, now);
    if (now.length > was.length && now.startsWith(was)) this.emit({ type: 'run.delta', thinking: (was || !this.thinking ? '' : '\n\n') + now.slice(was.length) });
    this.thinking = [...this.thoughts.values()].filter(Boolean).join('\n\n');
  }
  ask(request) { const id = request.approvalId || request.questionId; if (!this.pending.has(id)) { this.pending.set(id, request); this.emit(request); } }
  /** An approval or question is over: decision is the office's word for the answer given, else it was withdrawn. */
  settle(id, { decision = 'cancelled', answers = null } = {}) {
    const ask = this.pending.get(id);
    if (!ask) return;
    this.pending.delete(id);
    if (ask.type === 'approval.requested') this.emit({ type: 'approval.resolved', approvalId: id, approved: decision.startsWith('allow-'), decision });
    else this.emit({ type: 'question.resolved', questionId: id, status: answers ? 'answered' : 'cancelled', ...(answers ? { answers: Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, Array.isArray(a) ? a : [String(a)]])) } : {}) });
  }
  /** How it ended, with all it brought. */
  end(status, more = {}) {
    for (const id of [...this.pending.keys()]) this.settle(id);
    this.emit({ type: 'run.end', status, text: this.text, ms: Date.now() - this.startedAt, ...(this.thinking ? { thinking: this.thinking } : {}), ...(this.media.length ? { media: this.media } : {}), ...this.meter, ...more });
  }
}
/** The person's answers to a form, rebuilt per question: [option values...] or null when one is missing or not a possible one. */
export function picked(value) { return (Array.isArray(value) ? value : [value]).filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean); }
/** A thinking level as the office names it: a provider's own id, readable. */
export const effortLabel = id => ({ none: 'Off', xhigh: 'Extra high' })[id] || id[0].toUpperCase() + id.slice(1);
