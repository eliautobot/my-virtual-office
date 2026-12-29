// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Translation only: OpenCode's messages, events and models in the office's words. Fields are picked one by one; its raw records
// (which can hold prompts, file contents and settings) go no further.
import { createHash } from 'node:crypto';
import { LiveTurn, effortLabel, picked } from '../live-turn.js';
import { stepFiles } from '../step-files.js';

export const list = v => Array.isArray(v) ? v : [];
export const str = v => typeof v === 'string' ? v : '';
export const num = n => Number.isFinite(n) && n >= 0 ? n : 0;
/** One of OpenCode's ids (a copied chat's messages have a number after theirs). */
export const valid = id => typeof id === 'string' && /^[A-Za-z]{2,8}_\w{8,100}$/.test(id);
const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const KINDS = { read: 'read', skill: 'read', edit: 'edit', write: 'edit', patch: 'edit', apply_patch: 'edit', shell: 'execute', execute: 'execute', grep: 'search', glob: 'search', list: 'search',
  websearch: 'search', webfetch: 'fetch', subagent: 'think', question: 'think', todowrite: 'think' };
export const kindOf = tool => KINDS[str(tool).toLowerCase()] || 'other';
/** What a step works on: a command, a path, a pattern, an address. */
export function inputOf(input) {
  const i = obj(input);
  for (const k of ['command', 'path', 'filePath', 'pattern', 'url', 'query', 'description', 'name']) if (str(i[k])) return str(i[k]);
  return Object.keys(i).length ? JSON.stringify(i).slice(0, 2000) : '';
}
/** Why a turn failed, in OpenCode's own words where it has some. */
export function errorOf(e) {
  if (!e) return '';
  const said = str(e.message).replace(/\s+/g, ' ').trim();
  if (e.type === 'provider.auth') return 'OpenCode is not signed in to the model provider: sign in there.' + (said ? ' (' + said.slice(0, 300) + ')' : '');
  return said.slice(0, 1000) || str(e.type) || 'OpenCode could not finish this answer.';
}
export const stopped = e => e?.type === 'aborted';

// ── models ──
export const modelRef = (provider, model) => provider && model ? provider + '/' + model : null;
export const refOf = m => modelRef(str(m?.providerID), str(m?.id));
export function splitRef(ref) { const s = str(ref), at = s.indexOf('/'); return at > 0 && at < s.length - 1 ? { providerID: s.slice(0, at), id: s.slice(at + 1) } : null; }
/** The models that can chat: ref -> { view, takes, context }. */
export function catalog(models, providers) {
  const all = new Map(), names = new Map(list(providers).map(p => [p?.id, str(p?.name)]));
  for (const m of list(models)) {
    const ref = refOf(m), input = list(m?.capabilities?.input), output = list(m?.capabilities?.output);
    if (!ref || ref.length > 200 || m.enabled === false || m.status === 'deprecated' || (m.type && m.type !== 'chat') || (output.length && !output.includes('text'))) continue;
    const effort = list(m.variants).map(v => str(v?.id)).filter(v => /^[a-z][a-z0-9_-]{0,23}$/.test(v)).map(v => ({ id: v, label: effortLabel(v) }));
    all.set(ref, { view: { id: ref, label: (str(m.name) || m.id) + ' · ' + (names.get(m.providerID) || m.providerID), reasoning: effort.length > 0, ...(effort.length ? { effort } : {}) },
      takes: { image: input.includes('image'), pdf: input.includes('pdf'), audio: input.includes('audio'), video: input.includes('video') }, context: num(m.limit?.context) || null });
  }
  return all;
}
export const effortOf = v => str(v) && v !== 'default' ? v : null;

// ── chats and their record ──
export function sessionOf(s) {
  return { key: s.id, title: str(s.title).slice(0, 120) || 'Chat', updatedAt: num(s.time?.updated) || num(s.time?.created) || null, model: refOf(s.model), effort: effortOf(s.model?.variant) };
}
const mediaKind = mime => /^(image|video|audio)\//.exec(str(mime))?.[1] || 'file';
const mark = id => createHash('sha256').update(String(id)).digest('hex').slice(0, 16);
/** The files a step gave back (not what it read there itself). ref: where they are in the record. */
export function mediaOf(messageID, tool, content) {
  return tool.name === 'read' ? [] : list(content).filter(c => c?.type === 'file').flatMap((f, i) => !str(f.mime) || !/^data:/.test(str(f.uri)) ? []
    : [{ kind: mediaKind(f.mime), mime: f.mime, name: str(f.name) || 'attachment', ref: { artifactId: messageID + '.' + mark(tool.id) + '.' + i } }]);
}
const said = content => list(content).filter(c => c?.type === 'text').map(c => str(c.text)).join('\n');
export function stepOf(c) {
  const s = obj(c.state), done = ['completed', 'error', 'failed'].includes(s.status), ok = !s.error && s.status !== 'error' && s.status !== 'failed';
  return { id: str(c.id), name: str(c.name) || 'tool', title: str(c.name) || 'tool', kind: kindOf(c.name), input: inputOf(s.input), output: said(s.content) || str(s.error?.message), done, ok,
    ...(num(c.time?.completed) && num(c.time?.created) ? { ms: c.time.completed - (num(c.time.ran) || c.time.created) } : {}) };
}
/** Helpers of an answer whose result has not come back to it yet: it goes on by itself when it has (their session ids). */
export function owed(rows) {
  const out = new Map(), add = (id, n) => { if (valid(id)) out.set(id, (out.get(id) || 0) + n); };
  for (const m of list(rows)) {
    if (m?.type === 'assistant') for (const c of list(m.content)) if (c?.type === 'tool' && c.name === 'subagent' && c.state?.metadata?.status === 'running') add(c.state.metadata.sessionID, 1);
    if (m?.type === 'synthetic' && m.metadata?.source === 'subagent') add(m.metadata.childID, -1);
  }
  return [...out].filter(([, n]) => n > 0).map(([id]) => id);
}
/** The person's messages and the answers to them: OpenCode writes one message for every step of an answer, and one more where a
 *  helper came back with its result. */
export function historyOf(rows) {
  const out = [];
  let answer = null;
  const close = (status, error) => { if (!answer) return; if (status) answer.row.status = status; if (error) answer.row.meta.error = error; };
  for (const m of list(rows)) {
    if (!valid(m?.id)) continue;
    const ts = num(m.time?.created);
    if (m.type === 'user') {
      answer = null;
      const files = list(m.files).map(f => str(f?.name)).filter(Boolean), text = splitDrop(str(m.text)).text;
      if (text || files.length) out.push({ id: m.id, ts, role: 'user', text: text || '(' + files.join(', ') + ')' });
    } else if (m.type === 'synthetic') { if (m.metadata?.source !== 'subagent') answer = null; }
    else if (m.type === 'compaction' && m.status !== 'running') { answer = null; out.push({ id: m.id, ts, role: 'system', text: m.status === 'completed' ? 'OpenCode shortened this conversation.' : 'OpenCode could not shorten this conversation.', status: 'compaction' }); }
    else if (m.type === 'shell') { answer = null; out.push({ id: m.id, ts, role: 'system', text: 'Run in OpenCode: ' + str(m.command).slice(0, 2000) }); }
    else if (m.type === 'idle') close(m.outcome === 'failed' ? 'error' : m.outcome === 'interrupted' ? 'stopped' : null, m.outcome === 'failed' ? errorOf(m.error) : null);
    else if (m.type === 'assistant') {
      if (!answer) { answer = { row: { id: m.id, role: 'assistant', text: '', meta: { steps: [], media: [] } }, texts: [], thinking: [] }; out.push(answer); }
      const { row } = answer;
      row.id = m.id; row.ts = num(m.time?.completed) || ts;
      delete row.status; delete row.meta.error;
      for (const c of list(m.content)) {
        if (c?.type === 'text' && str(c.text)) answer.texts.push(c.text);
        else if (c?.type === 'reasoning' && str(c.text)) answer.thinking.push(c.text);
        else if (c?.type === 'tool') { row.meta.steps.push(stepOf(c)); row.meta.media.push(...mediaOf(m.id, c, c.state?.content)); }
      }
      if (refOf(m.model)) row.meta.model = refOf(m.model);
      if (m.error) close(stopped(m.error) ? 'stopped' : 'error', stopped(m.error) ? null : errorOf(m.error));
    }
  }
  return out.flatMap(x => {
    if (!x.row) return [x];
    x.row.text = x.texts.join('\n\n');
    if (x.thinking.length) x.row.meta.thinking = x.thinking.join('\n\n');
    for (const k of ['steps', 'media']) if (!x.row.meta[k].length) delete x.row.meta[k];
    if (!x.row.text && x.row.meta.error) x.row.text = x.row.meta.error;
    return x.row.text || x.row.meta.steps || x.row.meta.media || x.row.meta.thinking ? [x.row] : [];
  });
}
// (the note on files that were put into the project folder stands after the person's own words: file-drop.js fileNote)
const DROP = '\n\nMVO file delivery. ';
export function splitDrop(text) { const at = str(text).lastIndexOf(DROP); return at < 0 ? { text: str(text) } : { text: text.slice(0, at), note: text.slice(at + 2) }; }

// ── what it asks ──
/** An approval as the office shows it. OpenCode's "always" is kept for the project (save: what it would cover from then on). */
export function approvalOf(p) {
  const files = list(p.metadata?.files), resources = list(p.resources).map(str).filter(Boolean), saves = list(p.save).map(str).filter(Boolean);
  const diff = files.map(f => str(f?.patch)).filter(Boolean).join('\n');
  return { type: 'approval.requested', approvalId: p.id, tool: str(p.action) || 'tool', approvalKind: kindOf(p.action), title: 'OpenCode · ' + (str(p.action) || 'permission'), command: resources.join('\n').slice(0, 4000),
    ...(diff || str(p.message) ? { summary: (diff || p.message).slice(0, 4000) } : {}), options: ['allow-once', ...(saves.length ? ['allow-always'] : []), 'deny'] };
}
/** OpenCode's answers to an approval, in the office's words. */
export const DECISIONS = Object.freeze({ once: 'allow-once', always: 'allow-always', reject: 'deny' });
const YES = ['Yes', 'No'];
/** A form as questions, or null where the office cannot ask it: fields that depend on each other, a page to visit, too many. */
export function questionOf(form) {
  const fields = list(form.fields).filter(f => f?.hidden !== true), questions = [];
  if (!fields.length || fields.length > 5 || !valid(form.id)) return null;
  for (const f of fields) {
    const options = f.type === 'boolean' ? YES.map(label => ({ label })) : list(f.options).map(o => ({ label: str(o?.label) || str(o?.value), description: str(o?.description) })).filter(o => o.label);
    if (!str(f.key) || f.key.length > 80 || !['string', 'number', 'integer', 'boolean', 'multiselect'].includes(f.type) || list(f.when).length || options.length > 8) return null;
    const free = f.type !== 'boolean' && (f.custom === true || !options.length), header = str(f.title), words = str(f.description) || header || str(form.title);
    if (!words) return null;
    questions.push({ questionId: f.key, header, question: words, multiSelect: f.type === 'multiselect', other: free, options });
  }
  return { type: 'question.requested', questionId: form.id, questions };
}
/** The person's answers in the form's own values; null: one is missing or not a possible one. */
export function answerOf(form, answers) {
  const out = {};
  for (const f of list(form.fields).filter(x => x?.hidden !== true)) {
    const said = picked(answers?.[f.key]);
    if (!said.length) { if (f.required === false) continue; return null; }
    if (f.type !== 'multiselect' && said.length > 1) return null;
    const options = list(f.options), values = said.map(v => options.find(o => (str(o?.label) || o?.value) === v)?.value ?? (options.length && f.custom !== true ? null : v));
    if (values.includes(null)) return null;
    if (f.type === 'boolean') { if (!YES.includes(values[0])) return null; out[f.key] = values[0] === 'Yes'; }
    else if (f.type === 'number' || f.type === 'integer') { const n = Number(values[0]); if (!Number.isFinite(n) || (f.type === 'integer' && !Number.isInteger(n))) return null; out[f.key] = n; }
    else out[f.key] = f.type === 'multiselect' ? values : values[0];
  }
  return out;
}
const planOf = input => list(input?.todos).filter(t => str(t?.content) && t.status !== 'cancelled').map(t => ({ step: t.content, status: ['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending' }));

/** One turn as it happens. */
export class Turn extends LiveTurn {
  tools = new Map();
  used = new Map();
  event(type, p, context) {
    const id = p.assistantMessageID, item = id + '.' + p.ordinal;
    if (type === 'session.step.started') { if (refOf(p.model)) this.meter.model = refOf(p.model); }
    else if (type === 'session.text.started') this.write(item, '', true);        // (a step tried again begins its words again)
    else if (type === 'session.text.delta') this.write(item, str(p.delta), false);
    else if (type === 'session.text.ended') this.write(item, str(p.text), true);
    else if (type === 'session.reasoning.delta') this.think(item, str(p.delta), false);
    else if (type === 'session.reasoning.ended') this.think(item, str(p.text), true);
    else if (type === 'session.tool.input.started') this.tools.set(p.id, { name: str(p.name) });
    else if (type === 'session.tool.called') this.tool(id, { id: p.id, name: this.tools.get(p.id)?.name, state: { status: 'running', input: p.input } });
    else if (type === 'session.tool.success' || type === 'session.tool.failed') this.tool(id, { id: p.id, name: this.tools.get(p.id)?.name, state: { status: type.endsWith('failed') ? 'error' : 'completed', input: this.tools.get(p.id)?.input, content: p.content, metadata: p.metadata, error: p.error } });
    else if (type === 'session.step.ended' || type === 'session.step.failed') this.usage(id, p.tokens, p.cost, context);
    if (type === 'session.step.failed' || type === 'session.execution.failed') { if (!stopped(p.error)) this.error = errorOf(p.error); }
    else if (type === 'session.step.ended') this.error = '';
  }
  /** The same from the record: what the event stream missed. */
  record(m, context) {
    if (refOf(m.model)) this.meter.model = refOf(m.model);
    const at = { text: 0, reasoning: 0 };
    for (const c of list(m.content)) {
      if (c?.type === 'text') this.write(m.id + '.' + at.text++, str(c.text), true);
      else if (c?.type === 'reasoning') this.think(m.id + '.' + at.reasoning++, str(c.text), true);
      else if (c?.type === 'tool') this.tool(m.id, c);
    }
    this.usage(m.id, m.tokens, m.cost, context);
    this.error = m.error && !stopped(m.error) ? errorOf(m.error) : '';
  }
  usage(id, t, cost, context) {
    const all = num(t?.input) + num(t?.output) + num(t?.reasoning) + num(t?.cache?.read) + num(t?.cache?.write);
    if (!all) return;
    const fresh = !this.used.has(id);
    this.used.set(id, { in: num(t.input) + num(t.cache?.read) + num(t.cache?.write), out: num(t.output) + num(t.reasoning), cost: num(cost) });
    const sum = k => [...this.used.values()].reduce((n, x) => n + x[k], 0);
    Object.assign(this.meter, { tokensIn: sum('in'), tokensOut: sum('out'), ...(sum('cost') ? { cost: Math.round(sum('cost') * 1e6) } : {}) });
    if (fresh) this.emit({ type: 'usage.update', used: all, ...(context ? { size: context } : {}) });
  }
  tool(messageID, c) {
    const was = this.tools.get(c.id) || {}, s = obj(c.state), step = stepOf(c);
    if (!str(c.id) || was.done || !['running', 'completed', 'error', 'failed'].includes(s.status)) return;
    if (!was.shown) {
      this.emit({ type: 'tool.start', toolId: c.id, name: step.name, title: step.title, toolKind: step.kind, input: step.input, raw: JSON.stringify(obj(s.input)), files: stepFiles(step.name, obj(s.input), { kind: step.kind, cwd: this.folder || '' }) });
      if (c.name === 'todowrite' && planOf(s.input).length) this.emit({ type: 'plan.update', steps: planOf(s.input) });
    }
    this.tools.set(c.id, { name: step.name, input: s.input, shown: true, done: step.done, at: was.at || Date.now() });
    if (!step.done) return;
    this.emit({ type: 'tool.end', toolId: c.id, name: step.name, title: step.title, ok: step.ok, status: step.ok ? 'completed' : 'failed', text: step.output, ms: step.ms ?? Date.now() - (was.at || Date.now()), ...(Number.isFinite(s.metadata?.exit) ? { exitCode: s.metadata.exit } : {}),
      ...(step.ok ? { files: stepFiles(step.name, obj(s.input), { kind: step.kind, cwd: this.folder || '', result: obj(s.metadata) }) } : {}) });
    this.media.push(...mediaOf(messageID, c, s.content));
  }
}
