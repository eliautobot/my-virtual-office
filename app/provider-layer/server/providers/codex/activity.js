// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// What a Codex connection's agents are doing, whichever of Codex's clients started it (docs/CODEX_PROVIDER.md: presence).
// Codex's background service knows every thread it has loaded and how each stands (idle, active — waiting on an approval
// or on the person's answer —, or an error): its terminal app's, its desktop app's and this office's turns alike. Read when
// a turn starts or ends in a thread this connection follows, and every POLL_MS while connected; per agent (the general
// Codex agent, each Codex project) working or not, in which chats, and how many helper agents it has at work, to the bus.
const SETTLE_MS = 300;
const POLL_MS = 8000;

export class CodexActivity {
  /** @param {import('./link.js').CodexLink} link  @param {{ emit, kind, agentOfThread: (thread) => string }} o */
  constructor(link, { emit, kind, agentOfThread }) {
    Object.assign(this, { link, emit, kind, agentOfThread });
    this.sent = new Map(); this.helpers = new Map(); this.timer = null; this.poll = null; this.reading = false; this.again = false;
  }
  onReady() {
    clearInterval(this.poll);
    this.poll = setInterval(() => this.soon(), POLL_MS); this.poll.unref?.();
    this.soon();
  }
  onDown() { clearInterval(this.poll); this.poll = null; clearTimeout(this.timer); this.timer = null; this.report(new Map(), new Map()); }
  onNotify(method) { if (method === 'turn/started' || method === 'turn/completed' || method === 'thread/status/changed' || method === 'thread/started') this.soon(); }
  soon() { if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.read().catch(() => {}); }, SETTLE_MS); this.timer.unref?.(); } }
  async read() {
    if (this.reading) { this.again = true; return; }
    if (!this.link.ready) return;
    this.reading = true;
    try {
      const loaded = await this.link.request('thread/loaded/list', {}, { timeoutMs: 10000 }).catch(() => null);
      const ids = (loaded && Array.isArray(loaded.data) ? loaded.data : []).map(String).slice(0, 100);
      const by = new Map(), kids = new Map();
      await Promise.all(ids.map(async id => {
        const r = await this.link.request('thread/read', { threadId: id, includeTurns: false }, { timeoutMs: 10000 }).catch(() => null);
        const t = r && r.thread;
        if (!t || t.ephemeral || !t.status || t.status.type !== 'active') return;
        const flags = Array.isArray(t.status.activeFlags) ? t.status.activeFlags : [];
        const sub = !!(t.parentThreadId || (t.source && typeof t.source === 'object' && (t.source.subagent || t.source.internal)));
        if (sub) {
          // (a helper agent at work: its parent's agent's intern)
          const parent = t.parentThreadId ? await this.link.request('thread/read', { threadId: t.parentThreadId, includeTurns: false }, { timeoutMs: 10000 }).catch(() => null) : null;
          const owner = this.agentOfThread((parent && parent.thread) || t);
          kids.set(owner, (kids.get(owner) || 0) + 1);
          return;
        }
        const agent = this.agentOfThread(t);
        const x = by.get(agent) || { keys: new Set(), waiting: new Set(), title: '', sources: {} };
        x.keys.add(String(t.id));
        if (flags.includes('waitingOnApproval') || flags.includes('waitingOnUserInput')) x.waiting.add(String(t.id));
        if (!x.title) x.title = String(t.name || '').trim() || String(t.preview || '').split('\n').find(s => s.trim()) || '';
        const src = typeof t.source === 'string' ? t.source : '';
        if (src) x.sources[String(t.id)] = src;
        by.set(agent, x);
      }));
      this.report(by, kids);
    } finally {
      this.reading = false;
      if (this.again) { this.again = false; this.soon(); }
    }
  }
  report(by, kids) {
    for (const agent of new Set([...by.keys(), ...this.sent.keys()])) {
      const x = by.get(agent), keys = x ? [...x.keys].sort() : [], waiting = x ? [...x.waiting].sort() : [];
      const sources = x ? Object.fromEntries(keys.filter(k => x.sources[k]).map(k => [k, x.sources[k]])) : {};
      const sig = x ? `${keys.join(' ')}|${waiting.join(' ')}|${x.title}|${JSON.stringify(sources)}` : '';
      if ((this.sent.get(agent) || '') === sig) continue;
      if (x) this.sent.set(agent, sig); else this.sent.delete(agent);
      try {
        this.emit({ type: 'agent.activity', kind: this.kind, connectionId: this.link.connectionId, agentKey: agent, active: !!x, sessions: keys.length, keys, ...(waiting.length ? { waiting } : {}),
          ...(Object.keys(sources).length ? { sources } : {}), ...(x && x.title ? { task: `Working on “${x.title.slice(0, 80)}”` } : {}) });
      } catch { /* the bus refused one event */ }
    }
    for (const agent of new Set([...kids.keys(), ...this.helpers.keys()])) {
      const n = kids.get(agent) || 0;
      if ((this.helpers.get(agent) || 0) === n) continue;
      if (n) this.helpers.set(agent, n); else this.helpers.delete(agent);
      try { this.emit({ type: 'agent.helpers', kind: this.kind, connectionId: this.link.connectionId, agentKey: agent, children: n }); } catch { /* refused */ }
    }
  }
}
