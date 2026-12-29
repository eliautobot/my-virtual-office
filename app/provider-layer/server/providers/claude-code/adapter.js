// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A connection owns a desk and a private Claude Code home. SDK queries exist only during discovery and active turns.
import { BUILTIN_MANIFESTS } from '../manifest.js';
import { blocksOf, checkAccount, fail, initialize, loadRuntime, modelsOf, signature, workspace } from './runtime.js';
import { Turn } from './turn.js';
import { CHAT_ONLY, LocalSource, pcFiles } from '../pc-files.js';

const kind = 'claude-code';
const manifest = BUILTIN_MANIFESTS.find(m => m.id === kind);
const offline = () => fail('not_connected', 'Reconnect Claude Code in Agent Providers.');
const ready = s => s?.state === 'connected';

export function createClaudeAdapter({ root = process.env.VO_PROVIDER_DATA, runtime = loadRuntime, account = checkAccount } = {}) {
  let host;
  const links = new Map();
  const find = p => links.get(String(p.connectionId));
  const emit = (l, e) => host.emit({ kind, connectionId: l.id, ...e });
  function update(l, status) {
    if (links.get(l.id) !== l) return;
    l.status = status;
    emit(l, { type: 'provider.status', ...status });
    if (ready(status)) emit(l, { type: 'provider.connected' });
  }
  function close(p) {
    const l = find(p);
    if (!l) return;
    links.delete(l.id);
    l.ctrl.abort();
    for (const run of l.runs.values()) run.finish('stopped', 'Claude Code was disconnected.');
    emit(l, { type: 'provider.disconnected', reason: 'Connection closed.' });
  }
  async function check(l, p) {
    try {
      const sdk = await runtime();
      const work = await workspace(p, root);
      const [init, catalog] = await Promise.all([initialize(sdk, work, l.ctrl), account(work.env.ANTHROPIC_API_KEY, l.ctrl.signal)]);
      if (find(p) !== l) return;
      const models = modelsOf(init, catalog);
      Object.assign(l, { sdk, work, models });
      update(l, { state: 'connected', version: init.claude_code_version || '', detail: 'Runtime started and model access verified. No prompt sent.' });
    } catch (e) {
      l.ctrl.abort();
      update(l, { state: 'error', code: e.safe ? e.code : 'setup_failed',
        detail: e.safe ? e.message : 'Unable to prepare the private Claude Code workspace.',
        fix: e.safe ? e.fix : 'Check that the office can write to its own data folder.' });
    }
  }
  function connect(p, force = false) {
    const prev = find(p), key = signature(p);
    if (prev?.key === key && (!force || prev.status.state === 'connecting')) return prev;
    if (prev?.runs.size && force && prev.key === key) throw fail('busy', 'Wait for the active chat before testing this connection.');
    close(p);
    const l = { id: String(p.connectionId), key, runs: new Map(), ctrl: new AbortController() };
    links.set(l.id, l);
    update(l, { state: 'connecting' });
    l.pending = check(l, p);
    return l;
  }
  async function link(p) {
    const l = find(p);
    if (!l || l.key !== signature(p)) throw offline();
    await l.pending;
    if (find(p) !== l || !ready(l.status)) throw offline();
    return l;
  }
  function running(p) {
    const run = find(p)?.runs.get(p.runId);
    if (!run) throw fail('not_found', 'No such active Claude Code turn.');
    return run;
  }
  const adapter = {
    manifest,
    attach(h) { host = h; },
    shutdown() { for (const connectionId of links.keys()) close({ connectionId }); },
    connect(p) {
      const prev = find(p), l = connect(p);
      // A label or desk-name change needs a fresh roster, not an interrupted turn or a new login.
      if (prev === l && ready(l.status)) emit(l, { type: 'provider.status', ...l.status });
      return l.status;
    },
    disconnect(p) { close(p); return { ok: true }; },
    forget(p) { close(p); return { unpaired: false }; },
    status(p) { return find(p)?.status || { state: 'offline' }; },
    async test(p) {
      const l = connect(p, true);
      await l.pending;
      if (find(p) !== l) throw offline();
      return ready(l.status) ? { ok: true, ...l.status } : { ok: false, ...l.status, error: l.status.detail };
    },
    refresh(p) { return adapter.test(p); },
    async agents(p) {
      await link(p);
      const label = p.label && !/^claude code$/i.test(p.label) ? 'Claude · ' + p.label : 'Claude Code';
      const name = (p.config?.agentName?.trim() || label).slice(0, 32);
      return { defaultId: 'main', agents: [{ id: 'main', name, role: 'Claude Code agent' }] };
    },
    async discover(p) { return { ok: true, agents: (await adapter.agents(p)).agents.map(a => ({ nativeId: a.id, name: a.name })) }; },
    async models(p) { return (await link(p)).models; },
    async menu(p) {
      if (p.method !== 'workspace.info') throw fail('bad_method', 'Unknown Claude Code action.');
      const l = await link(p);
      return { version: l.status.version, access: l.work.access, folder: l.work.privateFolder ? null : l.work.cwd,
        tools: l.work.tools, models: l.models.models, active: l.runs.size };
    },
    /** The files its agent works on, for the office's Agent PC (../pc-files.js, ./pc-files.js): { op, params, sessionKey }. */
    async pcFiles(p) {
      const { work } = await link(p);
      // (it works right here, in its own folders only: its project, and what was sent to it in a chat)
      const source = new LocalSource({ label: 'Claude Code', root: work.cwd, folders: work.inbox ? [work.inbox] : [], only: true, write: work.access === 'edit' });
      if (work.access !== 'edit') source.locked = CHAT_ONLY;
      return pcFiles().call(p.connectionId, source, String(p.op || ''), p.params || {});
    },
    async run(p) {
      const l = await link(p);
      if (p.agentKey !== 'main' || !p.runId) throw fail('bad_agent', 'No such Claude Code desk.');
      if (l.runs.has(p.runId) || [...l.runs.values()].some(t => t.key === p.sessionKey)) throw fail('busy', 'This Claude Code chat is still answering.');
      let content;
      try { content = await blocksOf(p,l.work); }
      catch (e) {
        if (['drop_space','attachment_refused'].includes(e.code)) throw fail(e.code,e.message);
        throw e.safe ? e : fail('bad_attachment', 'Could not read the attachment. Attach it again.');
      }
      if (find(p) !== l) throw offline();
      if (l.runs.has(p.runId) || [...l.runs.values()].some(t => t.key === p.sessionKey)) throw fail('busy', 'This Claude Code chat is still answering.');
      const base = { agentKey: String(p.agent || p.agentKey), runId: p.runId };
      const send = e => emit(l, { ...base, ...e });
      const turn = new Turn(l, p, send, () => {
        l.runs.delete(p.runId);
        if (turn.problem === 'authentication_failed' && ready(l.status)) {
          update(l, { state: 'error', code: 'bad_credentials', detail: 'Anthropic rejected this API key.', fix: 'Edit the connection and check its Console key.' });
          emit(l, { type: 'provider.disconnected', reason: 'Authentication failed.' });
        }
      });
      base.sessionKey = turn.key;
      l.runs.set(p.runId, turn);
      send({ type: 'run.start', input: p.input || '' });
      void turn.start(content);
      return { sessionKey: turn.key };
    },
    stop(p) { running(p).finish('stopped'); return { ok: true }; },
    approve(p) { return running(p).approve(p); },
    // These are office-created sessions, not all sessions on the computer. Chat stores preferences and pages
    // its own account-scoped mirror, including attachments and errors. Session ids only ever come from that DB.
    sessions() { return { sessions: [] }; },
    history() { return { messages: [] }; },
    patchSession() { return { ok: true }; },  // model and effort come with each next turn
    limits() { return {}; },
  };
  return adapter;
}

export default createClaudeAdapter();
