// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Chats with Antigravity: one office chat is one Antigravity conversation of the connection's folder, the same its terminal
// program shows. It is opened for each use and closed after it, so whatever another program did there in between is seen first.
import { createHash, randomUUID } from 'node:crypto';
import { fileNote, nativeBytes, uploadFiles } from '../file-drop.js';
import { pageMessages } from '../../chat/history-pages.js';
import { KIND, fail, fileUri } from './link.js';
import { Turn, answerOf, approvalOf, historyOf, list, num, questionOf, settingsOf, str } from './translate.js';

export const AGENT = 'main';
const lazy = key => !key || key === '@new';
const ID = /^[0-9a-fA-F-]{36}$/;
const MEDIA_MAX = 20 * 1024 * 1024, MEDIA_ALL = 30 * 1024 * 1024, TEXT_MAX = 256 * 1024;      // (its own limits for what a message carries)
const FIRST_SIGN_MS = 1500, STOP_MS = 15000;
const TEXT_TYPES = /^text\/|^application\/(json|xml|yaml|x-yaml|toml|javascript|x-sh|sql|csv)$|\+(json|xml)$/;
const CAREFUL = new Set(['default', 'plan']);      // (modes in which it asks before it changes anything)
const gone = () => fail('not_found', 'Antigravity no longer has this chat.');
const lost = () => fail('not_found', 'This request is no longer waiting.');
const hash = s => createHash('sha256').update(s).digest('base64url').slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class LinkChat {
  constructor(link, { emit, notes }) { Object.assign(this, { link, emit, notes, runs: new Map(), current: new Map(), listeners: new Map(), lines: new Map(), asks: new Map(), shown: '' }); }

  // ── one after the other in each chat ──
  line(key, work) {
    const before = this.lines.get(key) || Promise.resolve(), mine = before.catch(() => {}).then(work);
    this.lines.set(key, mine);
    mine.catch(() => {}).finally(() => { if (this.lines.get(key) === mine) this.lines.delete(key); });
    return mine;
  }
  where(extra = {}) { return { cwd: this.link.folder, mcpServers: [], ...(this.link.full ? { additionalDirectories: [this.link.inbox] } : {}), ...extra }; }
  /** Opens a conversation as it stands on disk now, with everything said in it. */
  async load(key, extra) {
    const updates = [];
    this.listeners.set(key, u => updates.push(u));
    try { return { result: await this.link.rpc('session/load', { sessionId: key, ...this.where(extra) }), updates }; }
    catch (e) { throw e.code === 'not_found' ? gone() : e; }
    finally { this.listeners.delete(key); }
  }
  close(key) { return this.link.rpc('session/close', { sessionId: key }).catch(() => {}); }
  /** Whether a chat is one of this folder's: as its own list has it. */
  async listed() {
    const rows = [];
    for (let cursor, i = 0; i < 40; i++) {
      const page = await this.link.rpc('session/list', { cwd: this.link.folder, ...(cursor ? { cursor } : {}) });
      rows.push(...list(page?.sessions).filter(s => ID.test(str(s?.sessionId))));
      cursor = str(page?.nextCursor);
      if (!cursor) break;
    }
    return rows;
  }
  async known(key) {
    if (!ID.test(str(key))) throw gone();
    const row = (await this.listed()).find(s => s.sessionId === key);
    if (!row || this.notes.of(key).hidden) throw gone();
    return row;
  }

  // ── sessions ──
  async sessions({ limit = 200 }) {
    const rows = await this.link.use(() => this.listed());
    return { sessions: rows.map(s => ({ s, own: this.notes.of(s.sessionId) })).filter(x => !x.own.hidden)
      .map(({ s, own }) => ({ key: s.sessionId, title: own.title || str(s.title).slice(0, 120) || 'Chat', updatedAt: Date.parse(s.updatedAt) || null, model: own.model || null, effort: own.effort || null }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, Math.min(500, limit)) };
  }
  /** Antigravity keeps no name, model or mode of a chat for others: they are kept here, and set each time the chat is used. */
  async patchSession({ sessionKey: key, label, model, effort, permissions }) {
    if (lazy(key)) return { ok: false };
    if (!ID.test(str(key))) throw gone();
    if (permissions) this.mode(permissions);
    if (model) this.model(model, effort);
    this.notes.set(key, { ...(label !== undefined ? { title: str(label).slice(0, 200) } : {}), ...(model !== undefined ? { model: model || null, effort: effort || null } : effort !== undefined ? { effort: effort || null } : {}), ...(permissions ? { mode: permissions } : {}) });
    const now = this.notes.of(key);
    return { ok: true, ...(model !== undefined || effort !== undefined ? { session: { model: now.model || null, effort: now.effort || null } } : {}) };
  }
  /** It cannot be deleted there: it is no longer shown here. */
  async deleteSession({ sessionKey: key }) {
    if (lazy(key)) return { ok: true };
    if (this.current.has(key)) throw fail('busy', 'Antigravity is still answering in this chat; stop it first.');
    await this.link.use(() => this.known(key));
    this.notes.set(key, { hidden: true });
    return { ok: true, deleted: false };
  }
  async branch({ sessionKey: key, count }) {
    if (lazy(key)) throw fail('bad_request', 'Nothing to branch yet.');
    if (count) throw fail('unsupported', 'Antigravity copies a whole chat only.');
    if (this.current.has(key)) throw fail('busy', 'Antigravity is still answering in this chat; wait for it.');
    return this.link.use(() => this.line(key, async () => {
      const row = await this.known(key), copy = str((await this.link.rpc('session/fork', { sessionId: key, ...this.where() }))?.sessionId);
      if (!ID.test(copy)) throw fail('unavailable', 'Antigravity did not make the copy.');
      await this.close(copy);
      const own = this.notes.of(key), title = own.title || str(row.title);
      this.notes.set(copy, { ...own, title: (title + ' (copy)').slice(0, 200) });
      return { sessionKey: copy, title: (title + ' (copy)').slice(0, 200) };
    }));
  }
  async history({ sessionKey: key, historyPage }) {
    if (lazy(key)) return { messages: [], authoritative: true };
    if (!ID.test(str(key))) throw gone();
    const run = this.current.get(key), own = this.notes.of(key);
    // (a chat that is being answered is not opened a second time: what was in it before, and the question)
    const { messages } = run ? { messages: [...run.before, ...(run.words ? [{ id: 'q' + run.turn, role: 'user', ts: run.sent, text: run.words, turn: run.turn }] : [])] }
      : await this.link.use(() => this.line(key, async () => {
        const row = await this.known(key), { updates } = await this.load(key);
        await this.close(key);
        const read = this.read(key, updates), last = read.messages.at(-1);
        if (last && !last.ts && Date.parse(row.updatedAt)) last.ts = Date.parse(row.updatedAt);
        return read;
      }));
    return { ...pageMessages(messages.map(({ turn, ...m }) => m), historyPage), authoritative: true, running: this.current.has(key), session: { model: own.model || this.link.offers.model, effort: own.effort || null } };
  }
  read(key, updates) { const own = this.notes.of(key); return historyOf(updates, (turn, words) => { const t = own.turns?.find(x => x[0] === turn); return t && (words === undefined || t[1] === hash(words)) ? { sent: t[2], done: t[3] } : null; }); }
  async media({ sessionKey: key, ref }) {
    if (!ID.test(str(key)) || !/^[0-9a-f]{16}\.\d{1,3}$/.test(str(ref?.artifactId))) throw fail('bad_request', 'Invalid file reference.');
    if (this.current.has(key)) throw fail('busy', 'Antigravity is still answering in this chat; open the file when it is done.');
    const file = await this.link.use(() => this.line(key, async () => { await this.known(key); const { updates } = await this.load(key); await this.close(key); return this.read(key, updates).files.get(ref.artifactId); }));
    if (!file) throw fail('not_found', 'Antigravity no longer has this file.');
    return { data: file.data, mime: file.mime, name: file.name };
  }

  // ── models, modes, commands, files ──
  models() { const { models, model } = this.link.offers; return { default: model, models: [...models.values()] }; }
  model(ref, effort) {
    const model = this.link.offers.models.get(ref);
    if (!model) throw fail('bad_model', 'Antigravity has no model ' + ref + ' any more. Choose another one.');
    if (effort && !model.effort?.some(e => e.id === effort)) throw fail('bad_effort', 'This model has no such thinking level. Choose another one.');
    return model;
  }
  modes() { return this.link.offers.modes.filter(m => this.link.full || CAREFUL.has(m.id)); }
  mode(id) { if (!this.modes().some(m => m.id === id)) throw fail(this.link.offers.modes.some(m => m.id === id) ? 'forbidden' : 'bad_request', this.link.full ? 'Antigravity has no such mode here.' : 'This connection is for chat only: Antigravity asks before it changes anything.'); return id; }
  permissions({ sessionKey: key }) {
    return { mode: (!lazy(key) && this.notes.of(key).mode) || this.modes()[0]?.id || null, options: this.modes().map(m => ({ id: m.id, label: m.label, hint: m.hint, ...(CAREFUL.has(m.id) ? {} : { warn: true }) })) };
  }
  commands() {
    const rows = list(this.link.commands).filter(c => /^[\w./:-]{1,80}$/.test(str(c?.name)));
    return { commands: rows.slice(0, 200).map(c => ({ name: c.name, alias: '/' + c.name, description: str(c.description).slice(0, 300), category: 'Antigravity', args: [{ name: 'text', description: str(c.input?.hint) || 'What it is about (optional)', required: false }] })) };
  }
  /** A message's files: pictures, sound, video and PDFs go with it; anything else is put where its agent can open it (apart: all
   *  of them are, after Antigravity refused one in the message: a film it cannot read, a cut off PDF). */
  async files(files, mayStage, apart = false) {
    const blocks = [], rest = [];
    let bytes = 0;
    for (const f of list(files)) {
      const kind = /^image\/(png|jpeg|gif|webp)$/.test(f.mime) ? 'image' : /^audio\//.test(f.mime) ? 'audio' : /^video\//.test(f.mime) || f.mime === 'application/pdf' ? 'resource' : null;
      if (apart || !kind || !f.size || f.size > MEDIA_MAX || bytes + f.size > MEDIA_ALL) { rest.push(f); continue; }
      const data = (await nativeBytes(f, MEDIA_MAX)).toString('base64');
      bytes += f.size;
      blocks.push(kind === 'resource' ? { type: 'resource', resource: { uri: 'file:///' + encodeURIComponent(f.name), mimeType: f.mime, blob: data } } : { type: kind, mimeType: f.mime, data });
    }
    const native = blocks.length;
    if (!rest.length) return { blocks, native, shared: 0 };
    if (mayStage === true && this.link.full) {
      const made = await uploadFiles({ files: rest, write: f => this.link.write(f) }).catch(e => { throw e?.code === 'bad_attachment' ? e : fail('unsupported_file', 'Could not put ' + rest.map(f => f.name).join(', ') + ' where Antigravity can open it (' + e.message + '). Nothing was sent.'); });
      return { blocks: [...blocks, ...made.map(f => ({ type: 'resource_link', uri: fileUri(f.path), name: f.name, size: f.size }))], native, shared: made.length, note: fileNote(made) };
    }
    // (without the right to put files there: a text can still be read out to it)
    const other = rest.filter(f => !(TEXT_TYPES.test(f.mime) && f.size <= TEXT_MAX));
    if (other.length) throw fail('unsupported_file', 'Antigravity takes ' + other.map(f => f.name).join(', ') + ' only from the manager of a connection with full access: it is then put into the office\'s own folder on that computer. Nothing was sent.');
    for (const f of rest) blocks.push({ type: 'resource', resource: { uri: 'attachment:///' + encodeURIComponent(f.name), mimeType: 'text/plain', text: (await nativeBytes(f, TEXT_MAX)).toString('utf8') } });
    return { blocks, native: native + rest.length, shared: 0 };
  }

  // ── turns ──
  async run(p) {
    if (p.agentKey !== AGENT) throw fail('not_found', 'Antigravity has no such agent.');
    const fresh = lazy(p.sessionKey), words = str(p.input);
    if (!fresh && this.current.has(p.sessionKey)) throw fail('busy', 'Antigravity is still answering in this chat; stop it or wait.');
    if (!words.trim() && !list(p.attachments).length) throw fail('bad_request', 'Write something to send.');
    await this.link.ready();
    const own = fresh ? {} : this.notes.of(p.sessionKey), model = p.model || own.model || null, effort = p.effort || (p.model && p.model !== own.model ? null : own.effort) || null, mode = p.permissions || own.mode || null;
    if (model || effort) this.model(model || this.link.offers.model, effort);
    if (mode) this.mode(mode);
    const files = await this.files(p.attachments, p.canStageFiles);
    let began;
    const started = new Promise((resolve, reject) => { began = { resolve, reject }; });
    // (the program stays up, and the chat open, until the turn is over)
    this.link.use(async () => {
      if (fresh) return this.turn(p, null, { words, files, model, effort, mode }, began);
      if (this.current.has(p.sessionKey)) throw fail('busy', 'Antigravity is still answering in this chat; stop it or wait.');
      return this.line(p.sessionKey, () => this.turn(p, p.sessionKey, { words, files, model, effort, mode }, began));
    }).catch(began.reject);
    return { ...await started, ...(files.native + files.shared ? { fileDelivery: { native: files.native, shared: files.shared } } : {}) };
  }
  async turn(p, had, { words, files, model, effort, mode }, began) {
    const says = str(p.project?.instructions).trim(), extra = says ? { _meta: { antigravity: { systemPrompt: { append: says } } } } : {};
    let key = had, r = null, opened = false;
    try {
      if (had) await this.known(had);
      const { result, updates } = had ? await this.load(had, extra) : { result: await this.link.rpc('session/new', this.where(extra)), updates: [] };
      opened = true;
      key ??= str(result?.sessionId);
      if (!ID.test(key)) throw fail('unavailable', 'Antigravity did not start the chat.');
      let now = settingsOf(result);
      for (const [id, value] of [['model', model], ['thought_level', effort], ['mode', mode]]) if (value && now[id]?.value !== value) now = settingsOf(await this.link.rpc('session/set_config_option', { sessionId: key, configId: id, value }));
      const before = this.read(key, updates);
      r = this.register(p, key);
      Object.assign(r, { before: before.messages, turn: before.turns, words, model: now.model?.value || null });
      if (now.model?.value) r.turnOf.meter.model = now.model.value;
      let first;
      const sign = new Promise(done => { first = done; });
      this.listeners.set(key, u => { if (/^(agent_|tool_)/.test(u.sessionUpdate)) first(); if (!r.done) r.turnOf.update(u); });
      // (it does not say that it took a message: its first word does, or that it did not refuse it)
      const ask = async () => { const answer = this.link.rpc('session/prompt', { sessionId: key, prompt: [...(words ? [{ type: 'text', text: words }] : []), ...files.blocks] }, 0); r.sent = Date.now(); return { answer, early: await Promise.race([answer.then(result => ({ result }), error => ({ error })), sign, sleep(FIRST_SIGN_MS)]) }; };
      let { answer, early } = await ask();
      if (early?.error?.code === 'refused' && files.native && p.canStageFiles === true && this.link.full) {
        Object.assign(files, await this.files(p.attachments, true, true));
        ({ answer, early } = await ask());
      }
      if (early?.error?.code === 'refused') throw fail(files.native ? 'unsupported_file' : 'provider_error', 'Antigravity did not take this message: ' + early.error.message + '. Nothing was sent.');
      this.notes.set(key, { ...(model ? { model } : {}), ...(model || effort ? { effort } : {}), ...(mode ? { mode } : {}) });
      this.out(r, { type: 'run.start', input: words });
      r.ready();
      this.activity();
      began.resolve({ runId: r.runId, sessionKey: key });
      let result2 = null, error = null;
      try { result2 = await answer; } catch (e) { error = e; }
      await this.over(r, result2, error);
    } catch (e) {
      if (r) this.drop(r);
      began.reject(e);
    } finally {
      this.listeners.delete(key);
      if (opened && key) await this.close(key);
      if (r && !r.done) this.finish(r);
    }
  }
  register(p, key) {
    const r = { runId: String(p.runId), key, desk: String(p.agent || p.agentKey), base: { kind: KIND, connectionId: this.link.connectionId, agentKey: String(p.agent || p.agentKey), sessionKey: key, runId: String(p.runId) }, held: [], before: [], turn: 0, words: '', sent: Date.now(), done: false };
    r.turnOf = Object.assign(new Turn(e => this.out(r, e)), { folder: this.link.folder || '' });
    // (nothing of a turn is told before its start is)
    r.ready = () => { const held = r.held; r.held = null; for (const e of held) if (e.type !== 'run.start') this.emit({ ...r.base, ...e }); };
    this.current.set(key, r); this.runs.set(r.runId, r);
    return r;
  }
  out(r, e) { if (r.done) return; if (r.held && e.type !== 'run.start') r.held.push(e); else this.emit({ ...r.base, ...e }); }
  drop(r) { clearTimeout(r.timer); r.done = true; this.runs.delete(r.runId); if (this.current.get(r.key) === r) this.current.delete(r.key); this.withdraw(r); this.activity(); }
  /** How it ended, worked out before the chat is closed; told after it, so the next message finds it closed. */
  async over(r, result, error) {
    const t = r.turnOf, usage = result?.usage, why = str(result?.stopReason);
    if (usage) Object.assign(t.meter, { tokensIn: num(usage.inputTokens) + num(usage.cachedReadTokens) + num(usage.cachedWriteTokens), tokensOut: num(usage.outputTokens) + num(usage.thoughtTokens) });
    r.how = r.stopping || why === 'cancelled' ? ['stopped'] : error ? [['not_connected', 'ended', 'provider_error', 'unreachable'].includes(error.code) ? 'interrupted' : 'error', error.message]
      : t.error ? ['error', t.error] : why === 'max_tokens' ? ['error', 'The answer reached the model\'s length limit.'] : why === 'refusal' ? ['error', 'The model refused to answer.'] : why === 'max_turn_requests' ? ['error', 'Antigravity stopped after too many steps in one answer.']
      : r.denied && !t.text ? ['stopped'] : ['ok'];                    // (a step that was denied ends its turn there)
    if (error) return;
    const row = (await this.listed().catch(() => [])).find(s => s.sessionId === r.key);
    if (row) r.title = str(row.title);
  }
  finish(r) {
    const [status, error] = r.how || ['interrupted', 'Antigravity ended while it answered.'], own = this.notes.of(r.key), done = Date.now();
    this.notes.set(r.key, { turns: [...(own.turns || []).filter(t => t[0] < r.turn), [r.turn, hash(r.words), r.sent, done]].slice(-500) });
    r.turnOf.end(status, { ...(error ? { error } : {}), ...(own.title || r.title ? { title: own.title || r.title } : {}) });
    this.drop(r);
  }

  // ── what it tells and asks ──
  onNote(method, p) { if (method === 'session/update' && p.update) this.listeners.get(p.sessionId)?.(p.update); }
  onRequest(id, method, p) {
    const r = this.current.get(p.sessionId);
    if (!r || r.done || !['session/request_permission', 'elicitation/create'].includes(method)) return false;
    const key = randomUUID();
    if (r.stopping) { this.reply(id, method, null); return true; }
    if (method === 'session/request_permission') {
      const { ask, choices } = approvalOf(key, p);
      this.asks.set(key, { id, method, run: r, choices });
      r.turnOf.ask(ask);
    } else {
      const ask = questionOf(key, p);
      if (!ask) { this.reply(id, method, null); this.out(r, { type: 'run.status', phase: 'Antigravity asked something this office cannot show. It goes on without an answer.' }); return true; }
      this.asks.set(key, { id, method, run: r, form: p });
      r.turnOf.ask(ask);
    }
    this.activity();
    return true;
  }
  reply(id, method, answer) { return this.link.send({ id, result: method === 'elicitation/create' ? (answer ? { action: 'accept', content: answer } : { action: 'cancel' }) : { outcome: answer ? { outcome: 'selected', optionId: answer } : { outcome: 'cancelled' } } }); }
  withdraw(r) { for (const [key, a] of this.asks) if (a.run === r) { this.asks.delete(key); this.reply(a.id, a.method, null); } }
  async stop({ runId }) {
    const r = this.runs.get(runId);
    if (!r) return { ok: false };
    r.stopping = true;
    if (!this.link.send({ method: 'session/cancel', params: { sessionId: r.key } })) { r.stopping = false; throw fail('not_connected', 'Antigravity is not running.'); }
    for (const id of [...r.turnOf.pending.keys()]) r.turnOf.settle(id);
    this.withdraw(r);
    // (one that does not heed it is ended with its process)
    r.timer = setTimeout(() => { this.close(r.key).then(() => { if (!r.done) { r.how = ['stopped']; this.finish(r); } }); }, STOP_MS);
    r.timer.unref?.();
    return { ok: true };
  }
  async approve({ runId, approvalId: key, approved, decision }) {
    const a = this.asks.get(key), choice = decision || (approved === true ? 'allow-once' : 'deny');
    if (!a?.choices || a.run.runId !== runId) throw lost();
    if (!(choice in a.choices)) throw fail('bad_request', 'Choose one of the answers offered.');
    this.asks.delete(key);
    if (choice === 'deny') a.run.denied = true;
    if (!this.reply(a.id, a.method, a.choices[choice])) throw fail('not_connected', 'Antigravity is not running.');
    a.run.turnOf.settle(key, { decision: choice });
    this.activity();
    return { ok: true, decision: choice };
  }
  async answer({ runId, questionId: key, answers, cancel }) {
    const a = this.asks.get(key);
    if (!a?.form || a.run.runId !== runId) throw lost();
    const said = cancel ? null : answerOf(a.form, answers);
    if (!cancel && !said) throw fail('bad_request', 'Answer each of the questions.');
    this.asks.delete(key);
    if (!this.reply(a.id, a.method, said)) throw fail('not_connected', 'Antigravity is not running.');
    a.run.turnOf.settle(key, cancel ? {} : { answers });
    this.activity();
    return { ok: true };
  }

  // ── who is working ──
  activity() {
    const runs = [...this.current.values()].filter(r => !r.done), waiting = [...new Set([...this.asks.values()].map(a => a.run.key))];
    const e = { type: 'agent.activity', agentKey: AGENT, active: runs.length > 0, sessions: runs.length, keys: runs.map(r => r.key), waiting, task: runs[0]?.words.slice(0, 200) || '' }, sign = JSON.stringify(e);
    if (sign === this.shown || (!this.shown && !runs.length)) return;
    this.shown = sign;
    this.emit({ kind: KIND, connectionId: this.link.connectionId, ...e });
  }
  onDown() { this.asks.clear(); }                 // (each turn ends with its own unanswered call: turn)
  end(reason) { for (const r of [...this.runs.values()]) { r.how = ['interrupted', reason]; this.finish(r); } }
}
