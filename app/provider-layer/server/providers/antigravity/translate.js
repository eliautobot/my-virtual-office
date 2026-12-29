// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Translation only: Antigravity's Agent Client Protocol messages in the office's words. Fields are picked one by one; its raw
// messages (which can hold prompts and file contents) go no further.
import { createHash } from 'node:crypto';
import { LiveTurn, effortLabel, picked } from '../live-turn.js';
import { acpFiles, stepFiles, toolOp } from '../step-files.js';

export const list = v => Array.isArray(v) ? v : [];
export const str = v => typeof v === 'string' ? v : '';
export const num = n => Number.isFinite(n) && n >= 0 ? n : 0;
const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch']);
const THINKS = new Set(['ask_question', 'update_steps', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'manage_task', 'send_message', 'schedule']);
const title = name => { const s = str(name).replaceAll('_', ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : 'Step'; };

// ── what it offers ──
const option = (result, id) => list(result?.configOptions).find(o => o?.id === id);
/** Its models with the thinking levels of each (it lists every pair: "gemini-4-neon-high"), and its modes. */
export function offersOf(result) {
  const pairs = list(result?.models?.availableModels).map(m => str(m?.modelId)), bases = list(option(result, 'model')?.options).filter(o => str(o?.value) && o.value.length <= 200), models = new Map();
  for (const o of bases) {
    const longer = bases.filter(x => x.value !== o.value && x.value.startsWith(o.value + '-')).map(x => x.value);
    const levels = pairs.filter(p => p.startsWith(o.value + '-') && !longer.some(x => p === x || p.startsWith(x + '-'))).map(p => p.slice(o.value.length + 1)).filter(l => /^[a-z]{2,12}$/.test(l));
    models.set(o.value, { id: o.value, label: str(o.name) || o.value, reasoning: levels.length > 0, ...(levels.length ? { effort: LEVELS.filter(l => levels.includes(l)).concat(levels.filter(l => !LEVELS.includes(l))).map(l => ({ id: l, label: effortLabel(l) })) } : {}) });
  }
  return { models, model: str(option(result, 'model')?.currentValue) || null, modes: list(option(result, 'mode')?.options).filter(o => /^[a-z][a-z-]{1,30}$/.test(str(o?.value))).map(o => ({ id: o.value, label: str(o.name) || o.value, hint: str(o.description) || str(list(result?.modes?.availableModes).find(m => m?.id === o.value)?.description) })) };
}
const LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
/** What a chat is set to now: { model, thought_level, mode }. */
export const settingsOf = result => Object.fromEntries(list(result?.configOptions).filter(o => str(o?.id)).map(o => [o.id, { value: str(o.currentValue), options: list(o.options).map(x => str(x?.value)) }]));

// ── steps ──
const textOf = c => c?.type === 'content' ? str(c.content?.text) : c?.type === 'diff' ? str(c.path) + '\n' + [...(str(c.oldText) ? c.oldText.replace(/\n$/, '').split('\n').map(l => '- ' + l) : []), ...str(c.newText).replace(/\n$/, '').split('\n').map(l => '+ ' + l)].join('\n') : '';
export function stepOf(u) {
  const out = obj(u.rawOutput), name = str(u.name) || str(u.kind) || 'step', input = obj(u.rawInput);
  return { id: str(u.toolCallId), name, title: /^Run [a-z_]+$/.test(str(u.title)) ? title(name) : str(u.title) || title(name), kind: THINKS.has(name) ? 'think' : KINDS.has(u.kind) ? u.kind : 'other',
    input: str(input.CommandLine) || str(input.Path) || str(input.query) || str(input.Prompt) || (Object.keys(input).length ? JSON.stringify(input).slice(0, 2000) : ''), raw: input,
    output: list(u.content).map(textOf).filter(Boolean).join('\n') || str(out.output) || str(u.rawOutput), done: ['completed', 'failed'].includes(u.status), ok: u.status !== 'failed', ...(Number.isInteger(out.exit_code) ? { exitCode: out.exit_code } : {}) };
}
const mark = id => createHash('sha256').update(String(id)).digest('hex').slice(0, 16);
/** Pictures, sound and files a step gave back, with their data: ref -> { view, data }. */
export function mediaOf(u) {
  return list(u.content).map(c => c?.content).filter(c => ['image', 'audio'].includes(c?.type) && str(c.data) && /^[\w.+-]+\/[\w.+-]+$/.test(str(c.mimeType)))
    .map((c, i) => ({ view: { kind: c.type, mime: c.mimeType, name: c.type + '-' + (i + 1) + '.' + c.mimeType.split('/')[1].replace(/\W.*/, ''), ref: { artifactId: mark(u.toolCallId) + '.' + i } }, data: c.data }));
}
/** Its list of steps, as it keeps it itself or as the protocol's own plan. */
export const planOf = u => (u.sessionUpdate === 'plan' ? list(u.entries).map(e => ({ step: str(e?.content), status: e?.status })) : u.name === 'update_steps' ? list(u.rawInput?.steps).filter(s => s?.status !== 'skipped').map(s => ({ step: str(s?.title), status: { done: 'completed', in_progress: 'in_progress', failed: 'completed' }[s?.status] || 'pending' })) : [])
  .filter(s => s.step);

// ── what went wrong ──
// (a failed answer is told in the chat itself, as a line of the program's own: there is no other sign of it)
const NOTICE = /^\s*⚠ agent executor error: ([\s\S]*)$/;
export function noticeOf(text) {
  const said = NOTICE.exec(str(text))?.[1].replace(/\s+/g, ' ').trim();
  if (!said) return '';
  const api = /Error (\d{3}), Message: (.*?), Status: (\w*)/.exec(said);
  if (!api) return said.slice(0, 1000);
  return ({ 401: 'Google refused the sign-in: ', 403: 'Google does not allow this account the request: ', 429: 'The account\'s limit is reached: ' }[api[1]] || '') + api[2].slice(0, 900);
}

// ── its record ──
/** The messages of a chat as it tells them when a chat is loaded. times: when the office sent and got each (see chat.js). */
export function historyOf(updates, times = () => null) {
  const out = [], files = new Map();
  let answer = null, asked = null, turns = 0;
  for (const u of list(updates)) {
    const kind = u?.sessionUpdate, c = u?.content;
    if (kind === 'user_message_chunk') {
      // (a text that was attached is told as words again, with its address before them)
      const read = c?.type === 'text' ? /^\nContent of (\S+):\n/.exec(str(c.text))?.[1] : null;
      const text = c?.type === 'text' && !read ? str(c.text) : '', name = read ? nameOf(read) : c?.type === 'text' ? '' : str(c?.name) || nameOf(c?.uri || c?.resource?.uri) || (c?.type === 'image' ? 'picture' : c?.type || '');
      // (a command it knows stands apart from the words after it)
      if (text && asked?.text && !asked.names.length && /^\/\S+$/.test(asked.text) && /^\s/.test(text)) { asked.text += text; continue; }
      if (!asked || answer || text && (asked.text || asked.names.length)) { asked = { text: '', names: [], turn: turns++ }; out.push({ asked }); }
      answer = null;
      if (text) asked.text = text; else if (name) asked.names.push(name);
      continue;
    }
    if (!['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(kind)) continue;
    if (!answer) { answer = { texts: new Map(), thoughts: new Map(), steps: new Map(), media: [], turn: turns - 1 }; out.push({ answer }); }
    if (kind === 'agent_message_chunk') {
      const wrong = noticeOf(c?.text);
      if (wrong) answer.error = wrong; else if (str(c?.text)) answer.texts.set(u.messageId, (answer.texts.get(u.messageId) || '') + c.text);
    } else if (kind === 'agent_thought_chunk') answer.thoughts.set(u.messageId, (answer.thoughts.get(u.messageId) || '') + str(c?.text));
    else { answer.steps.set(u.toolCallId, { ...answer.steps.get(u.toolCallId), ...u }); }
  }
  const messages = out.flatMap(({ asked: q, answer: a }) => {
    if (q) return q.text || q.names.length ? [{ id: 'q' + q.turn, role: 'user', text: q.text || '(' + q.names.join(', ') + ')', ...(times(q.turn, q.text)?.sent ? { ts: times(q.turn, q.text).sent } : {}), turn: q.turn }] : [];
    const text = join(a.texts), thinking = join(a.thoughts), steps = [...a.steps.values()].map(stepOf), media = [];
    for (const u of a.steps.values()) for (const m of mediaOf(u)) { media.push(m.view); files.set(m.view.ref.artifactId, { mime: m.view.mime, name: m.view.name, data: m.data }); }
    if (!text && !thinking && !steps.length && !a.error) return [];
    const at = times(a.turn)?.done;
    return [{ id: 'a' + a.turn, role: 'assistant', text: text || a.error || '', ...(at ? { ts: at } : {}), ...(a.error ? { status: 'error' } : {}), turn: a.turn, meta: { ...(a.error ? { error: a.error } : {}), ...(thinking ? { thinking } : {}), ...(steps.length ? { steps: steps.map(({ raw, ...s }) => s) } : {}), ...(media.length ? { media } : {}) } }];
  });
  return { messages, files, turns };
}
function nameOf(uri) { const last = str(uri).split('/').at(-1); try { return decodeURIComponent(last); } catch { return last; } }
const join = map => [...map.values()].map(s => s.replace(/^\n+/, '')).filter(Boolean).join('\n\n');

// ── what it asks ──
const ANSWERS = { allow_once: 'allow-once', allow_always: 'allow-always', reject_once: 'deny' };
/** An approval, and which of its options each answer of the office stands for. */
export function approvalOf(id, p) {
  const u = obj(p.toolCall), step = stepOf(u), choices = {};
  for (const o of list(p.options)) if (ANSWERS[o?.kind] && str(o.optionId)) choices[ANSWERS[o.kind]] ??= o.optionId;
  if (!choices.deny) choices.deny = null;
  const why = str(u.rawInput?.toolSummary) || (u.kind === 'edit' ? step.output : '');
  return { choices, ask: { type: 'approval.requested', approvalId: id, tool: step.name, approvalKind: step.kind, title: 'Antigravity · ' + title(step.name), command: (str(u.rawInput?.CommandLine) || list(u.locations).map(l => str(l?.path)).filter(Boolean).join('\n') || step.input || step.title).slice(0, 4000),
    ...(why ? { summary: why.slice(0, 4000) } : {}), options: ['allow-once', 'allow-always', 'deny'].filter(k => k in choices) } };
}
const optionsOf = f => list(f.oneOf || f.anyOf || f.items?.oneOf || f.items?.anyOf).map(o => ({ value: o?.const, label: str(o?.title) || String(o?.const ?? '') })).concat(list(f.enum || f.items?.enum).map((v, i) => ({ value: v, label: str(list(f.enumNames)[i]) || String(v) })));
const fieldsOf = p => { const all = obj(obj(p.requestedSchema).properties); return Object.entries(all).filter(([k]) => !(k.endsWith('_other') && all[k.slice(0, -6)])).map(([key, f]) => ({ key, f: obj(f), other: all[key + '_other'] ? key + '_other' : null, options: f?.type === 'boolean' ? [{ value: true, label: 'Yes' }, { value: false, label: 'No' }] : optionsOf(obj(f)) })); };
/** A form it asks to be filled in, as questions; null where the office cannot show it. */
export function questionOf(id, p) {
  const fields = fieldsOf(p);
  if ((p.mode || 'form') !== 'form' || !fields.length || fields.length > 5) return null;
  if (fields.some(x => x.key.length > 80 || !['string', 'number', 'integer', 'boolean', 'array'].includes(x.f.type) || x.options.length > 8 || (x.f.type === 'array' && !x.options.length))) return null;
  return { type: 'question.requested', questionId: id, questions: fields.map(x => ({ questionId: x.key, header: '', question: str(x.f.title) || str(x.f.description) || str(p.message) || x.key, multiSelect: x.f.type === 'array', other: !!x.other || !x.options.length, options: x.options.map(o => ({ label: o.label })) })) };
}
/** The person's answers as the form's own values; null: one is missing or not a possible one. */
export function answerOf(p, answers) {
  const out = {}, need = list(obj(p.requestedSchema).required);
  for (const x of fieldsOf(p)) {
    const said = picked(answers?.[x.key]), known = said.map(v => x.options.find(o => o.label === v)), own = said.filter((v, i) => !known[i]);
    if (!said.length) { if (need.includes(x.key) || x.options.length || x.other) return null; continue; }
    if (x.f.type !== 'array' && said.length > 1) return null;
    if (own.length && x.options.length && !x.other) return null;
    if (own.length && x.other) out[x.other] = own.join(', ');
    const values = x.options.length ? known.filter(Boolean).map(o => o.value) : said;
    if (!values.length) continue;
    if (['number', 'integer'].includes(x.f.type)) { const n = Number(values[0]); if (!Number.isFinite(n) || (x.f.type === 'integer' && !Number.isInteger(n))) return null; out[x.key] = n; }
    else out[x.key] = x.f.type === 'array' ? values : values[0];
  }
  return out;
}

/** One turn as it happens. */
export class Turn extends LiveTurn {
  tools = new Map();
  update(u) {
    const kind = u.sessionUpdate, text = str(u.content?.text);
    if (kind === 'agent_message_chunk') {
      const wrong = noticeOf(text), id = str(u.messageId) || 'text';
      if (wrong) { this.error = wrong; return; }
      this.error = '';
      this.write(id, this.items.get(id) ? text : text.replace(/^\n+/, ''));
    } else if (kind === 'agent_thought_chunk') this.think(str(u.messageId) || 'thought', text);
    else if (kind === 'tool_call' || kind === 'tool_call_update') this.tool(u);
    else if (kind === 'usage_update') { if (num(u.used)) this.emit({ type: 'usage.update', used: num(u.used), ...(num(u.size) ? { size: num(u.size) } : {}) }); }
    const steps = planOf(u), sign = JSON.stringify(steps);
    if (steps.length && sign !== this.plan) { this.plan = sign; this.emit({ type: 'plan.update', steps }); }
  }
  /** What it works on: what the protocol names itself (locations, diffs), then its arguments. */
  filesOf(u, step) {
    const does = toolOp(step.name, step.kind);
    return [...(does ? acpFiles(u, does.op) : []), ...stepFiles(step.name, step.raw, { kind: step.kind, cwd: this.folder || '' })];
  }
  tool(u) {
    const id = str(u.toolCallId), was = this.tools.get(id);
    if (!id || was?.done) return;
    const all = { ...was?.all, ...u }, step = stepOf(all);
    this.tools.set(id, { all, done: step.done, at: was?.at || Date.now() });
    if (!was) this.emit({ type: 'tool.start', toolId: id, name: step.name, title: step.title, toolKind: step.kind, input: step.input, raw: JSON.stringify(step.raw), files: this.filesOf(all, step) });
    if (!step.done) return;
    this.emit({ type: 'tool.end', toolId: id, name: step.name, title: step.title, ok: step.ok, status: step.ok ? 'completed' : 'failed', text: step.output, ms: Date.now() - (was?.at || Date.now()), ...(step.exitCode !== undefined ? { exitCode: step.exitCode } : {}), ...(step.ok ? { files: this.filesOf(all, step) } : {}) });
    this.media.push(...mediaOf(all).map(m => m.view));
  }
}
