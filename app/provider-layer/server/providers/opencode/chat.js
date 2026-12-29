// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Chats with OpenCode's agents: one office chat is one OpenCode session, whichever program looks at it. A message is taken once,
// however often it is sent (it has its own id); its turn is followed on the event stream, and how it ended is read from OpenCode's
// own record. A turn lasts while the agent or a helper it started is working: a helper's result comes back into the same answer.
import { randomInt, randomUUID } from 'node:crypto';
import { fail } from '../remote.js';
import { fileNote, nativeBytes, uploadFiles } from '../file-drop.js';
import { PAGE_BYTES } from '../../chat/history-pages.js';
import { KIND, part } from './link.js';
import { DECISIONS, Turn, answerOf, approvalOf, catalog, effortOf, errorOf, historyOf, list, mediaOf, num, owed, questionOf, refOf, sessionOf, splitRef, str, valid } from './translate.js';

const lazy = key => !key || key === '@new';
const later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const CHECK_MS = 12000, SETTLE_MS = 700, OFFLINE_GRACE_MS = 120000, CATALOG_MS = 60000, NATIVE_MAX = 20 * 1024 * 1024, TEXT_MAX = 256 * 1024, PAGE = 200, LONGEST = 4000, RECORD_BYTES = 96 * 1024 * 1024;
const TEXT_TYPES = /^text\/|^application\/(json|xml|yaml|x-yaml|toml|javascript|x-sh|sql|csv)$|\+(json|xml)$/;
const UNSURE = ['timeout', 'unreachable', 'offline', 'not_connected'];
const PROJECT = 'office-project';         // the key of a project's instructions among a chat's own
const DECLINED = 'The person declined this step.';
const gone = () => fail('not_found', 'OpenCode no longer has this chat.');
const lost = () => fail('not_found', 'This request is no longer waiting.');
const checked = id => { if (!valid(id)) throw gone(); return id; };
const at = (id, more = '') => '/api/session/' + part(checked(id)) + more;
const perSize = bytes => 20000 + Math.ceil(bytes / 250);
/** A message's own id, as OpenCode makes them: the time, then chance. */
const LETTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const messageId = () => 'msg_' + ((BigInt(Date.now()) * 4096n + 1n) & 0xffffffffffffn).toString(16).padStart(12, '0') + Array.from({ length: 14 }, () => LETTERS[randomInt(62)]).join('');

export class LinkChat {
  constructor(link, { emit }) {
    Object.assign(this, { link, emit, runs: new Map(), current: new Map(), watched: new Map(), infos: new Map(), working: new Set(), asks: new Map(), shown: new Map(), agents: [], stale: true });
  }

  // ── its agents ──
  /** Whoever a person can talk to there, the one OpenCode starts with first. Helpers and its own hidden agents are not. */
  async roster() {
    const rows = (await this.link.request('GET', '/api/agent', { here: true }))?.data;
    if (!Array.isArray(rows)) throw fail('incompatible', 'OpenCode returned an invalid list of agents.');
    this.agents = rows.filter(a => str(a?.id) && a.id.length <= 100 && a.mode !== 'subagent' && a.hidden !== true);
    this.first = this.agents[0]?.id || null;
    this.stale = false;
    return this.agents;
  }
  changed() { this.known = null; this.stale = true; }
  async agentOf(key) {
    if (this.stale || !this.agents.some(a => a.id === key)) await this.roster();
    const agent = this.agents.find(a => a.id === key);
    if (!agent) throw fail('not_found', 'OpenCode no longer has this agent.');
    return agent;
  }
  owner(info) { return this.agents.some(a => a.id === info?.agent) ? info.agent : this.first; }

  // ── sessions ──
  note(s) {
    if (!valid(s?.id)) return null;
    const info = { title: str(s.title), agent: str(s.agent), parent: valid(s.parentID) ? s.parentID : null, here: s.location?.directory === this.link.directory };
    this.infos.delete(s.id); this.infos.set(s.id, info);
    if (this.infos.size > 4000) this.infos.delete(this.infos.keys().next().value);
    return info;
  }
  /** Sessions heard of for the first time: whose they are. */
  async learn(ids) {
    for (const id of ids) for (let next = id, i = 0; valid(next) && i < 8 && !this.infos.has(next); i++) {
      const s = await this.link.request('GET', at(next)).then(x => x?.data, e => { if (e.code === 'not_found') return null; throw e; });
      next = (s ? this.note(s) : this.note({ id: next }))?.parent;
    }
  }
  /** The conversation a session belongs to: a helper's session is part of the one that started it. */
  root(id) { for (let i = 0; i < 8 && this.infos.get(id)?.parent; i++) id = this.infos.get(id).parent; return id; }
  async session(key, agentKey) {
    const s = (await this.link.request('GET', at(key)))?.data;
    if (s?.id !== key || s.parentID || s.location?.directory !== this.link.directory) throw gone();
    this.note(s);
    if (agentKey && this.owner(s) !== agentKey) throw gone();
    return s;
  }
  /** The sessions working now, of this folder or not. */
  async active() { const ids = Object.keys((await this.link.request('GET', '/api/session/active'))?.data || {}).filter(valid); await this.learn(ids); return ids; }
  async sessions({ agentKey, limit = 200 }) {
    await this.agentOf(agentKey);
    const rows = (await this.link.request('GET', '/api/session', { query: { directory: this.link.directory, parentID: 'null', archived: 'false', order: 'desc', limit: PAGE } }))?.data;
    if (!Array.isArray(rows)) throw fail('incompatible', 'OpenCode returned an invalid list of chats.');
    for (const s of rows) this.note(s);
    return { sessions: rows.filter(s => valid(s?.id) && !s.parentID && !s.time?.archived && s.location?.directory === this.link.directory && this.owner(s) === agentKey)
      .map(sessionOf).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, Math.min(PAGE, limit)) };
  }
  async patchSession({ agentKey, sessionKey: key, label }) {
    if (lazy(key)) return { ok: false };
    if (label !== undefined) { await this.session(key, agentKey); await this.link.request('PATCH', at(key), { body: { title: str(label).slice(0, 200) } }); }
    return { ok: true };          // (model and thinking level go with each message)
  }
  async archive({ agentKey, sessionKey: key }) {
    await this.session(key, agentKey);
    await this.link.request('PATCH', at(key), { body: { archived: true } });
    return { archived: true };
  }
  async deleteSession({ agentKey, sessionKey: key }) {
    if (lazy(key)) return { ok: true };
    await this.session(key, agentKey);
    await this.link.request('DELETE', at(key));
    this.unwatch({ sessionKey: key });
    return { ok: true, deleted: true };
  }
  /** A copy up to one of its answers (count: how many of the person's messages it keeps), or whole. */
  async branch({ agentKey, sessionKey: key, count }) {
    if (lazy(key)) throw fail('bad_request', 'Nothing to branch yet.');
    await this.session(key, agentKey);
    let before;
    if (count) {
      const rows = await this.rows(key, () => false);
      if (!rows.whole) throw fail('too_large', 'This chat is too long to branch from the middle. Branch the whole chat instead.');
      before = historyOf(rows.rows).filter(m => m.role === 'user')[count]?.id;
    }
    const copy = (await this.link.request('POST', at(key, '/fork'), { body: before ? { before } : {}, timeoutMs: 60000 }))?.data;
    if (!valid(copy?.id)) throw fail('unavailable', 'OpenCode did not make the copy.');
    this.note(copy);
    return { sessionKey: copy.id, title: str(copy.title) };
  }

  // ── its record ──
  /** One page, oldest first; next: where the page before it begins. */
  async page(key, limit, cursor) {
    let answer;
    try { answer = await this.link.request('GET', at(key, '/message'), { query: cursor ? { limit, cursor } : { limit, order: 'desc' }, timeoutMs: 60000, maxBytes: RECORD_BYTES }); }
    catch (e) { if (e.code !== 'too_large' || limit < 2) throw e; return this.page(key, limit >> 2 || 1, cursor); }      // (files are in the messages they came with)
    if (!Array.isArray(answer?.data)) throw fail('incompatible', 'OpenCode returned an invalid conversation.');
    return { rows: answer.data.reverse(), next: answer.data.length < limit ? null : str(answer.cursor?.next) || null };
  }
  /** Everything after the newest message begins() is true for; whole: all of it when there is none. */
  async rows(key, begins) {
    let rows = [], cursor = null;
    do {
      const p = await this.page(key, rows.length ? PAGE : 40, cursor), i = p.rows.findLastIndex(begins);
      rows = [...(i < 0 ? p.rows : p.rows.slice(i + 1)), ...rows];
      if (i >= 0) return { rows, start: p.rows[i] };
      cursor = p.next;
    } while (cursor && rows.length < LONGEST);
    return { rows, whole: !cursor };
  }
  async history({ agentKey, sessionKey: key, historyPage }) {
    if (lazy(key)) return { messages: [], authoritative: true };
    const info = await this.session(key, agentKey), before = historyPage?.before || null, from = new Map();
    let rows = [], cursor = before?.cursor || null, first = true, found = !before?.id;
    // (a page begins with a message of the person: the steps of an answer stay together)
    while (first || (cursor && (!rows.length || rows[0].type !== 'user'))) {
      const p = await this.page(key, first && !before ? PAGE : 60, cursor);
      let got = p.rows;
      if (!found) { const i = got.findIndex(m => m.id === before.id); found = i >= 0; got = found ? got.slice(0, i) : []; }
      for (const m of got) from.set(m.id, cursor);
      rows = [...got, ...rows]; cursor = p.next; first = false;
    }
    if (!found) return { messages: [], authoritative: true, historyPage: { reset: true } };
    const whole = !before && !cursor;
    let messages = historyOf(rows), next = cursor ? { cursor } : null, turn = 0;
    // (which turn of the chat each one is can only be said when all of it is here)
    if (whole) for (const m of messages) { if (m.role === 'user') m.meta = { ...m.meta, row: turn++ }; else if (m.role === 'assistant' && turn) m.meta.upto = turn; }
    for (let bytes = 0, i = messages.length - 1; historyPage && i > 0; i--) {
      bytes += Buffer.byteLength(JSON.stringify(messages[i]));
      if (bytes <= PAGE_BYTES || messages[i].role !== 'user') continue;
      next = { cursor: from.get(messages[i].id), id: messages[i].id };
      messages = messages.slice(i); break;
    }
    const running = (await this.active()).some(id => this.root(id) === key) || this.current.has(key);
    return { messages, authoritative: true, ...(historyPage ? { historyPage: { next } } : {}), running,
      session: { model: refOf(info.model) || refOf(rows.findLast(m => m.type === 'assistant')?.model), effort: effortOf(info.model?.variant) } };
  }
  async media({ agentKey, sessionKey: key, ref }) {
    const mid = str(ref?.artifactId).split('.')[0];
    if (!/^[A-Za-z]+_\w+\.[0-9a-f]{16}\.\d{1,3}$/.test(str(ref?.artifactId)) || !valid(mid)) throw fail('bad_request', 'Invalid file reference.');
    await this.session(key, agentKey);
    const m = (await this.link.request('GET', at(key, '/message/' + part(mid)), { timeoutMs: 60000, maxBytes: RECORD_BYTES }))?.data;
    for (const c of list(m?.content)) if (c?.type === 'tool') {
      const i = mediaOf(mid, c, c.state?.content).findIndex(x => x.ref.artifactId === ref.artifactId);
      if (i < 0) continue;
      const file = list(c.state.content).filter(x => x?.type === 'file')[Number(ref.artifactId.split('.')[2])], [head, data] = str(file.uri).split(/,(.*)/s);
      return { data: Buffer.from(/;base64$/.test(head) ? data : decodeURIComponent(data), /;base64$/.test(head) ? 'base64' : 'utf8').toString('base64'), mime: file.mime, name: str(file.name) || 'attachment' };
    }
    throw fail('not_found', 'OpenCode no longer has this file.');
  }

  // ── models and files ──
  async models() { const { all, first } = await this.catalog(); return { default: first, models: [...all.values()].map(m => m.view) }; }
  async catalog(force = false) {
    if (!force && this.known && Date.now() - this.known.at < CATALOG_MS) return this.known;
    const [models, providers, first] = await Promise.all([this.link.request('GET', '/api/model', { here: true }), this.link.request('GET', '/api/provider', { here: true }), this.link.request('GET', '/api/model/default', { here: true })]);
    if (!Array.isArray(models?.data)) throw fail('incompatible', 'OpenCode returned an invalid list of models.');
    return this.known = { all: catalog(models.data, providers?.data), first: refOf(first?.data), at: Date.now() };
  }
  /** A message's files: what the model takes goes with the message; anything else is put into the project folder, where the agent
   *  finds it (OpenCode drops a file the model cannot take from the message, and not always says so). */
  async files(files, takes, mayStage) {
    const native = [], rest = [];
    let bytes = 0;
    for (const f of list(files)) {
      const kind = /^image\/(png|jpeg|gif|webp)$/.test(f.mime) ? 'image' : f.mime === 'application/pdf' ? 'pdf' : /^(audio|video)\//.exec(f.mime)?.[1];
      const words = !kind && TEXT_TYPES.test(f.mime);
      if (!f.size || !(words ? f.size <= TEXT_MAX : kind && takes[kind]) || bytes + f.size > NATIVE_MAX) { rest.push(f); continue; }
      const data = await nativeBytes(f, NATIVE_MAX);
      if (words && (data.includes(0) || !data.equals(Buffer.from(data.toString('utf8'))))) { rest.push(f); continue; }
      bytes += f.size;
      native.push({ uri: 'data:' + (words ? 'text/plain' : f.mime) + ';base64,' + data.toString('base64'), name: f.name });
    }
    return { native, bytes, shared: rest.length, note: rest.length ? await this.stage(rest, mayStage) : '' };
  }
  async stage(files, mayStage) {
    const names = files.map(f => f.name).join(', ');
    if (mayStage !== true || !this.link.full) throw fail('unsupported_file', 'This model does not take ' + names + '. Choose a model that does, or send it as the manager of a connection with full access: it is then put into the project folder. Nothing was sent.');
    try {
      return fileNote(await uploadFiles({ files, write: async ({ path, size, stream }) => {
        const there = (await this.link.request('POST', '/api/experimental/fs/write', { here: true, query: { path }, upload: { size, stream }, timeoutMs: perSize(size) }))?.data?.path;
        if (!str(there)) throw fail('incompatible', 'OpenCode did not say where it put the file.');
        return there;
      } }));
    } catch (e) {
      if (e?.code === 'bad_attachment') throw e;
      throw fail('unsupported_file', 'This model does not take ' + names + ', and OpenCode did not put it into its project folder (' + e.message + '). Nothing was sent.');
    }
  }
  /** Its slash commands: OpenCode's own list, and /compact, which its server does by another call. */
  async commands() {
    const rows = list((await this.link.request('GET', '/api/command', { here: true }))?.data).filter(c => /^[\w./:-]{1,80}$/.test(str(c?.name)) && c.name !== 'compact');
    const view = (name, description, args) => ({ name, alias: '/' + name, description: str(description).slice(0, 300), category: 'OpenCode', args: args ? [{ name: 'text', description: 'What it is about (optional)', required: false }] : [] });
    return { commands: [view('compact', 'Shorten the conversation and go on with its summary'), ...rows.map(c => view(c.name, c.description, true))].slice(0, 200) };
  }

  // ── turns ──
  async run(p) {
    const agent = await this.agentOf(p.agentKey), fresh = lazy(p.sessionKey), info = fresh ? null : await this.session(p.sessionKey, agent.id);
    if (info && (this.current.has(info.id) || (await this.active()).some(id => this.root(id) === info.id))) throw fail('busy', 'OpenCode is still answering in this chat; stop it or wait.');
    // (without a choice of the person's, OpenCode takes the agent's own model or its default one)
    const chosen = p.model || refOf(info?.model), known = await this.catalog(!!chosen && !this.known?.all.has(chosen)), ref = chosen || refOf(agent.model) || known.first, model = known.all.get(ref);
    if (!model) throw fail('bad_model', ref ? 'OpenCode has no model ' + ref + ' any more. Choose another one.' : 'OpenCode has no model yet. Sign in to a model provider there.');
    const effort = p.effort || (p.model && p.model !== refOf(info?.model) ? null : effortOf(info?.model?.variant));
    if (effort && !model.view.effort?.some(e => e.id === effort)) throw fail('bad_effort', 'This model has no such thinking level. Choose another one.');
    const want = chosen || effort ? { ...splitRef(ref), ...(effort ? { variant: effort } : {}) } : null;
    const words = str(p.input), typed = /^\/([\w./:-]{1,80})(?:\s+([\s\S]*))?$/.exec(words.trim());
    const command = typed && (await this.commands()).commands.some(c => c.name === typed[1]) ? { name: typed[1], text: typed[2] || '' } : null, compact = command?.name === 'compact';
    if (compact && fresh) throw fail('bad_request', 'There is nothing to shorten yet.');
    if (!words.trim() && !list(p.attachments).length) throw fail('bad_request', 'Write something to send.');
    if (compact && list(p.attachments).length) throw fail('unsupported_file', 'This command takes no files. Nothing was sent.');
    const files = await this.files(p.attachments, model.takes, p.canStageFiles), text = files.note ? '\n\n' + files.note : '';

    const session = info || (await this.link.request('POST', '/api/session', { body: { agent: agent.id, location: { directory: this.link.directory }, ...(want ? { model: want } : {}) } }))?.data;
    if (!valid(session?.id)) throw fail('unavailable', 'OpenCode did not start the chat.');
    this.note({ ...session, agent: agent.id });
    const key = session.id;
    await this.instruct(key, str(p.project?.instructions).trim(), fresh);
    if (info && want && (refOf(want) !== refOf(info.model) || (want.variant || null) !== effortOf(info.model?.variant))) await this.link.request('POST', at(key, '/model'), { body: { model: want } });
    const last = command && !compact && info ? (await this.page(key, 1)).rows.at(-1)?.id || '' : '';
    if (this.current.has(key)) throw fail('busy', 'OpenCode is still answering in this chat; stop it or wait.');
    const r = this.register(agent.id, p.agent, key, String(p.runId));
    Object.assign(r, { last, compact, context: model.context, message: command && !compact ? null : messageId() });
    try {
      if (compact) await this.send(r, at(key, '/compact'), { id: r.message }, 0);
      else if (command) await this.send(r, at(key, '/command'), { name: command.name, text: command.text + text, ...(files.native.length ? { files: files.native } : {}) }, files.bytes);
      else await this.send(r, at(key, '/prompt'), { id: r.message, text: words + text, ...(files.native.length ? { files: files.native } : {}) }, files.bytes);
    } catch (e) {
      this.drop(r);
      if (e.sent) throw fail('run_uncertain', 'Lost contact with OpenCode while sending this message. Look at the chat before sending it again.');
      throw e;
    }
    this.out(r, { type: 'run.start', input: words });
    const early = r.early; r.early = null;
    for (const args of early) if (!r.done) this.feed(r, ...args);
    if (!r.done) this.checkSoon(r, CHECK_MS);
    return { runId: r.runId, sessionKey: key, ...(files.native.length + files.shared ? { fileDelivery: { native: files.native.length, shared: files.shared } } : {}) };
  }
  /** A project's instructions stand beside the conversation, under a key of their own: changed there when they change here. */
  async instruct(key, value, fresh) {
    const path = at(key, '/instructions/entries').replace('/api/session/', '/api/experimental/session/');
    if (!value && fresh) return;
    try {
      const was = list((await this.link.request('GET', path))?.data).find(x => x?.key === PROJECT)?.value;
      if (value && was !== value) await this.link.request('PUT', path + '/' + PROJECT, { body: { value } });
      if (!value && was !== undefined) await this.link.request('DELETE', path + '/' + PROJECT);
    } catch (e) { if (!value && e.code === 'not_found') return; throw ['not_found', 'bad_request', 'incompatible'].includes(e.code) ? fail('unavailable', 'This OpenCode did not take the project\'s instructions. Nothing was sent.') : e; }
  }
  /** Sends a message. One with an id of its own is sent again when no answer came: OpenCode takes it once. A command has none: whether
   *  it was taken is looked for in the record, and it is never sent again by itself. */
  async send(r, path, body, size) {
    for (let i = 0; ; i++) {
      try { await this.link.request('POST', path, { body, timeoutMs: perSize(size * 1.4) }); return; }
      catch (e) {
        if (!UNSURE.includes(e.code) || (!i && e.code === 'not_connected')) throw Object.assign(e, { sent: i > 0 });
        for (let n = 0; n < 60 && !this.link.connected && !this.link.stopper.signal.aborted; n++) await sleep(250);
        if (r.taken || (!r.message && this.link.connected && (await this.rows(r.key, m => m.id === r.last).catch(() => ({ rows: [] }))).rows.some(m => m.type === 'user'))) return;
        if (!r.message || i >= 2 || r.done) throw Object.assign(e, { sent: true });
      }
    }
  }
  register(agent, desk, key, runId, outside = false) {
    const r = { agent, key, runId, outside, base: { kind: KIND, connectionId: this.link.connectionId, agentKey: String(desk || agent), sessionKey: key, runId }, early: outside ? null : [], last: '', quiet: 0, failures: 0, done: false };
    r.turn = Object.assign(new Turn(e => this.out(r, e)), { folder: this.link.directory || '' });
    this.current.set(key, r); this.runs.set(runId, r);
    return r;
  }
  out(r, e) { if (!r.done) this.emit({ ...r.base, ...e }); }
  drop(r) { clearTimeout(r.timer); r.done = true; this.runs.delete(r.runId); if (this.current.get(r.key) === r) this.current.delete(r.key); }
  finish(r, status, error) {
    if (r.done) return;
    const title = this.infos.get(r.key)?.title;
    r.turn.end(status, { ...(error ? { error } : {}), ...(title ? { title } : {}) });
    this.drop(r);
    this.activity();
  }

  // ── what the server tells ──
  onEvent(type, p, created) {
    const id = type === 'form.created' ? p.form?.sessionID : p.sessionID;
    if (!valid(id)) return;
    if (type === 'session.created') this.note({ ...p, id });
    else if (type === 'session.renamed') { const info = this.infos.get(id); if (info) info.title = str(p.title); }
    else if (type === 'session.moved') this.infos.delete(id);
    else if (type === 'session.deleted') { this.working.delete(id); const r = this.current.get(id); if (r) this.finish(r, 'interrupted', 'This chat was deleted in OpenCode.'); this.activity(); return; }
    const started = type === 'session.execution.started', ended = /^session\.execution\.(succeeded|failed|interrupted)$/.test(type);
    if (started) this.working.add(id); else if (ended) this.working.delete(id);
    if (type === 'permission.asked') this.asks.set(p.id, { session: id, type, p });
    else if (type === 'form.created') this.asks.set(p.form.id, { session: id, type, p });
    else if (/^(permission\.replied|form\.(replied|cancelled))$/.test(type)) this.asks.delete(p.requestID || p.id);
    // (a session nobody spoke of yet: whose it is comes first)
    if (!this.infos.has(id) && (started || this.asks.has(p.id || p.form?.id))) { this.learn([id]).then(() => { if (this.working.has(id) || !started) this.told(id, type, p, created); }, () => {}); return; }
    this.told(id, type, p, created, ended);
  }
  told(id, type, p, created) {
    if (/^(session\.(created|execution\.)|permission\.|form\.)/.test(type)) this.activity();
    const root = this.root(id);
    let r = this.current.get(root);
    if (!r && this.follows(root) && (type === 'permission.asked' || type === 'form.created' || type === 'session.execution.started')) r = this.outside(root, (created || Date.now()) - 1);
    if (!r) return;
    if (r.early) { if (type === 'session.inbox.enqueued' && (r.message ? p.inboxID === r.message : p.item?.type === 'user')) r.taken = true; if (r.early.length < 5000) r.early.push([id, type, p]); return; }
    this.feed(r, id, type, p);
  }
  feed(r, id, type, p) {
    if (type === 'permission.asked') r.turn.ask(approvalOf(p));
    else if (type === 'form.created') { const q = questionOf(p.form); if (q) r.turn.ask(q); else this.out(r, { type: 'run.status', phase: 'OpenCode asks something this office cannot show. Answer it in OpenCode.' }); }
    else if (type === 'permission.replied') r.turn.settle(p.requestID, { decision: DECISIONS[p.reply] });
    else if (type === 'form.replied') r.turn.settle(p.id, { answers: p.answer });
    else if (type === 'form.cancelled') r.turn.settle(p.id);
    else if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) { if (id === r.key) r.reason = str(p.reason); this.checkSoon(r, 40); }
    if (id !== r.key) return;             // (a helper's own words and steps are its own; what it asks is the person's business)
    if (type === 'session.execution.started') { r.reason = ''; if (r.stopping) this.halt(r).catch(() => {}); }
    else if (type === 'session.retry.scheduled') this.out(r, { type: 'run.status', phase: 'Trying again: ' + (str(p.error?.message).slice(0, 300) || 'the model did not answer') });
    else if (type === 'session.compaction.started') this.out(r, { type: 'run.status', phase: 'Shortening the conversation' });
    r.turn.event(type, p, r.context);
  }

  // The event stream is the live view. How a turn stands is asked after its end, after a lost connection and every few seconds.
  checkSoon(r, ms) {
    if (r.done || !this.link.connected) return;
    const due = Date.now() + ms;
    if (r.timer && r.due <= due) return;
    clearTimeout(r.timer); r.due = due;
    r.timer = later(async () => {
      r.timer = null;
      if (r.done) return;
      if (r.checking) { r.again = true; return; }
      r.checking = true;
      let next = CHECK_MS;
      try { next = await this.reconcile(r) || CHECK_MS; r.failures = 0; }
      catch (e) { next = 2000; if (this.link.connected && (e.code === 'not_found' || ++r.failures >= 5)) this.finish(r, 'interrupted', e.message); }
      finally { r.checking = false; if (!r.done) this.checkSoon(r, r.again ? 40 : next); r.again = false; }
    }, ms);
  }
  /** Reads how a turn stands; ends it when nobody works on it any more. Returns when to look again. */
  async reconcile(r) {
    const active = (await this.active()).filter(id => this.root(id) === r.key);
    if (active.length) {
      r.quiet = 0;
      if (r.stopping) await this.halt(r, active);
      else if (r.stale) { const { rows } = await this.mine(r); if (!r.done) this.catchUp(r, rows); r.stale = false; }
      else if (!active.includes(r.key) && !r.turn.pending.size) this.out(r, { type: 'run.status', phase: 'Waiting for a helper' });
      return r.stopping ? SETTLE_MS : CHECK_MS;
    }
    const [{ rows, start }, inbox] = [await this.mine(r), list((await this.link.request('GET', at(r.key, '/inbox')))?.data)];
    if (r.done) return;
    this.catchUp(r, rows);
    const end = rows.at(-1)?.type === 'idle' ? rows.at(-1) : null, open = !end || inbox.length || owed(rows).length;
    // (nothing works, but the answer has no end or a helper's result is on its way: a moment more, then nobody writes it any longer)
    if (r.stopping ? ++r.quiet < 2 : open && ++r.quiet < 6) return SETTLE_MS;
    if (r.stopping) return this.finish(r, 'stopped');
    if (r.compact && start?.status === 'failed') return this.finish(r, 'error', 'OpenCode could not shorten this conversation: ' + errorOf(start.error));
    if (!end) return this.finish(r, 'interrupted', rows.length ? 'OpenCode ended without finishing its answer.' : 'OpenCode did not begin an answer.');
    if (end.outcome === 'failed') return this.finish(r, 'error', errorOf(end.error) || r.turn.error);
    if (end.outcome !== 'interrupted') return this.finish(r, 'ok');
    if (r.reason === 'shutdown') return this.finish(r, 'interrupted', 'OpenCode was closed while it answered.');
    if (r.reason === 'inactivity') return this.finish(r, 'error', 'The model stopped answering.');
    this.finish(r, 'stopped');
  }
  /** What the record holds of this turn. */
  mine(r) { return this.rows(r.key, r.message ? m => m.id === r.message : r.outside ? m => num(m.time?.created) <= r.since : m => m.id === r.last); }
  catchUp(r, rows) {
    if (r.outside && !r.said) { const first = rows.find(m => m.type === 'user'); if (first) { r.said = true; this.out(r, { type: 'run.input', text: str(first.text) }); } }
    for (const m of rows) if (m.type === 'assistant') r.turn.record(m, r.context);
  }
  /** Ends everything that works on a turn: the agent, and its helpers (whose end wakes the agent again: feed). */
  async halt(r, ids) {
    for (const id of new Set([r.key, ...(ids || [...this.working].filter(x => this.root(x) === r.key))])) await this.link.request('POST', at(id, '/interrupt')).catch(e => { if (e.code !== 'not_found') throw e; });
  }
  async stop({ runId }) {
    const r = this.runs.get(runId);
    if (!r) return { ok: false };
    r.stopping = true;
    try { await this.halt(r); } catch (e) { r.stopping = false; throw e; }
    this.checkSoon(r, 50);
    return { ok: true };
  }
  async approve({ runId, approvalId: id, approved, decision }) {
    const turn = this.runs.get(runId)?.turn, ask = turn?.pending.get(id), choice = decision || (approved === true ? 'allow-once' : 'deny');
    if (ask?.type !== 'approval.requested') throw lost();
    if (!ask.options.includes(choice)) throw fail('bad_request', 'Choose one of the answers offered.');
    const reply = Object.keys(DECISIONS).find(k => DECISIONS[k] === choice);
    // (with a word to it the agent goes on and says what it could not do; without one OpenCode ends the turn there)
    await this.link.request('POST', at(this.asks.get(id)?.session, '/permission/' + part(checked(id)) + '/reply'), { body: { decision: reply, ...(reply === 'reject' ? { message: DECLINED } : {}) } });
    turn.settle(id, { decision: choice });
    return { ok: true, decision: choice };
  }
  async answer({ runId, questionId: id, answers, cancel }) {
    const turn = this.runs.get(runId)?.turn, ask = turn?.pending.get(id), form = this.asks.get(id);
    if (ask?.type !== 'question.requested' || !form) throw lost();
    const path = at(form.session, '/form/' + part(checked(id)));
    if (cancel) { await this.link.request('DELETE', path); turn.settle(id); return { ok: true }; }
    const answer = answerOf(form.p.form, answers);
    if (!answer) throw fail('bad_request', 'Answer each of the questions.');
    await this.link.request('POST', path + '/reply', { body: { answer } });
    turn.settle(id, { answers: answer });
    return { ok: true };
  }

  // ── who is working, and turns somebody else started ──
  activity() {
    const now = new Map(this.agents.map(a => [a.id, { keys: [], waiting: [], helpers: 0, task: '' }])), asking = new Set([...this.asks.values()].map(a => this.root(a.session)));
    for (const id of this.working) {
      const root = this.root(id), info = this.infos.get(root), x = info?.here && now.get(this.owner(info));
      if (!x) continue;
      if (root !== id) x.helpers++;
      if (!x.keys.includes(root)) { x.keys.push(root); x.task ||= info.title || ''; if (asking.has(root)) x.waiting.push(root); }
    }
    for (const [agentKey, x] of now) {
      const base = { kind: KIND, connectionId: this.link.connectionId, agentKey }, was = this.shown.get(agentKey), sign = JSON.stringify(x);
      if (was?.sign === sign || (!was && !x.keys.length)) continue;
      this.shown.set(agentKey, { sign, helpers: x.helpers });
      this.emit({ ...base, type: 'agent.activity', active: x.keys.length > 0, sessions: x.keys.length, keys: x.keys, waiting: x.waiting, task: x.task });
      if ((was?.helpers || 0) !== x.helpers) this.emit({ ...base, type: 'agent.helpers', children: x.helpers });
    }
  }
  follows(key) { const w = this.watched.get(key); if (w && w.until < Date.now()) { this.watched.delete(key); return false; } return !!w; }
  outside(key, since) {
    const w = this.watched.get(key), r = this.register(w.agent, w.desk, key, randomUUID(), true);
    Object.assign(r, { since, stale: true });
    this.out(r, { type: 'run.start', outside: true });
    for (const a of this.asks.values()) if (this.root(a.session) === key) this.feed(r, a.session, a.type, a.p);
    this.checkSoon(r, 300);
    return r;
  }
  async watch({ agentKey, agent, sessionKey: key, ms = 150000 }) {
    if (lazy(key)) return { ok: false };
    await this.session(key, agentKey);
    const was = this.watched.get(key), working = (await this.active()).some(id => this.root(id) === key);
    this.watched.set(key, { agent: agentKey, desk: agent, until: Math.max(was?.until || 0, Date.now() + Math.min(600000, ms)) });
    if (!working || this.current.has(key)) return { ok: true };
    // (a turn already going on: everything after the end of the one before it is its own)
    const { start } = await this.rows(key, m => m.type === 'idle');
    if (!this.current.has(key) && this.follows(key)) this.outside(key, num(start?.time?.created));
    return { ok: true };
  }
  unwatch({ sessionKey }) {
    this.watched.delete(sessionKey);
    const r = this.current.get(sessionKey);
    if (r?.outside) this.finish(r, 'interrupted', 'No longer following this turn.');
    return { ok: true };
  }
  async onReady() {
    clearTimeout(this.offline);
    const [active] = await Promise.all([this.active(), this.roster()]);
    this.working = new Set(active);
    const [asked, forms] = await Promise.all([this.link.request('GET', '/api/permission/request', { here: true }), this.link.request('GET', '/api/form', { here: true })]), was = this.asks;
    this.asks = new Map([...list(asked?.data).map(p => [p.id, { session: p.sessionID, type: 'permission.asked', p }]), ...list(forms?.data).map(form => [form.id, { session: form.sessionID, type: 'form.created', p: { form } }])].filter(([, a]) => valid(a.session)));
    await this.learn([...this.asks.values()].map(a => a.session));
    for (const r of this.runs.values()) {
      r.stale = true;
      for (const id of [...r.turn.pending.keys()]) if (was.has(id) && !this.asks.has(id)) r.turn.settle(id);
      for (const a of this.asks.values()) if (this.root(a.session) === r.key && !r.early) this.feed(r, a.session, a.type, a.p);
      this.checkSoon(r, 100);
    }
    this.activity();
  }
  onDown() {
    this.working.clear(); this.activity();
    clearTimeout(this.offline);
    for (const r of this.runs.values()) { clearTimeout(r.timer); r.timer = null; }
    if (this.runs.size) this.offline = later(() => { for (const r of [...this.runs.values()]) this.finish(r, 'interrupted', 'OpenCode was disconnected.'); }, OFFLINE_GRACE_MS);
  }
  close(reason) {
    clearTimeout(this.offline);
    this.working.clear();
    for (const r of [...this.runs.values()]) this.finish(r, 'interrupted', reason);
    this.activity();
    this.watched.clear();
  }
}
