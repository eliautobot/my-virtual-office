// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Group chats in the chat window: a branch, or any agents a person put together, in one conversation.
//
// The record is the organization layer's (app/office_org/groups.py, /api/org/groups and /sessions), the same one the
// Company window shows: this file only draws it and asks for changes. Everybody in a group reads a message to all and
// answers in turn; @Name asks one. A group has sessions: each a conversation of its own, opened again where it stopped.
//
// It does what an agent's own chat does: files, pictures and videos both ways (everybody in the group gets them), dictation,
// answers read aloud, a live conversation (group-voice.js), what each agent does on its way to the answer and what it needs an
// OK for. What belongs to one agent stays in its own chat: its model, its effort, its slash commands.
//
//   groups            what groups there are: list(), find(key), watch(fn) (the stream is open while somebody watches)
//   editGroup(group)  the window that makes a group or changes one (branch-window.js draws it)
//   whereAsked(a, id) the group chat in which agent a waits for the answer to approval or question id
//   attach(host)      a chat window's group view: its session list, conversation and composer in place of an agent's
import { auth } from '../core/auth.js';
import { getJSON, post } from '../core/net.js';
import { h, esc } from '../core/util.js';
import { count, locale, names, onLanguage, said, t, tHtml } from '../core/i18n.js';
import { icon } from '../core/icons.js';
import { render } from './chat-md.js';
import { providerMark } from './agent-directory.js';
import { Rail } from './chat-rail.js';
import { FileTray, asMedia, filesHtml, libraryHtml, pasted, saveMarkdown } from './chat-files.js';
import { attach as attachVoice } from './office-voice.js';
import { groupTalk } from './group-voice.js';

const PAGE = 60, GROUP_MS = 4 * 60000, NEAR = 80, PAINT_MS = 80, STOP_MS = 12000;
const touch = () => matchMedia('(pointer: coarse)').matches;
const client = () => { try { return globalThis.VOOrg?.client ? globalThis.VOOrg.client('office') : null; } catch { return null; } };
const enc = encodeURIComponent;
const agents = n => count(n, '{n} agent', '{n} agents'), more = n => count(n, '{n} more', '{n} more');
const words = e => (e && e.message && !['unsure', 'offline'].includes(e.code) && e.status !== 0 ? said(e.message) : t(e && e.code === 'unsure' ? 'The office did not answer. Your message may have arrived: look before you send it again.'
  : e && (e.code === 'offline' || e.status === 0) ? 'The office cannot be reached right now.' : 'That did not work. Try again.'));
/** What to show of an answer that is still being written: never its closing block for the office, nor "nothing to add". */
const soFar = text => { const t = String(text || '').split(/\n?```mvo-actions/)[0].trim(); return /^["'*_(]*nothing( to( add?)?)?[.!"'*_)]*$/i.test(t) || 'nothing to add'.startsWith(t.toLowerCase()) ? '' : t; };
const day = ms => {
  const d = new Date(ms), now = new Date(), start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return ms >= start ? t('Today') : ms >= start - 86400000 ? t('Yesterday') : ms >= start - 6 * 86400000 ? t('Previous 7 days') : ms >= start - 29 * 86400000 ? t('Previous 30 days')
    : d.toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
};
const clock = ms => { const d = new Date(ms); return (d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) + ', ') + d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }); };

// ------------------------------------------------------------------------------------------------ what an agent's connection can do
// (m.can, from chat.js abilities: takes 'files', 'documents' (no video or sound), 'images' or 'none'; stop; erase. Null: not known)
/** What does not work with this agent here, in a few words each. */
function limits(m) {
  const can = m.can;
  if (!can || can.oneChat) return [];
  return [{ none: 'Takes no files', images: 'Takes pictures only', documents: 'Takes no video or sound', model: 'Its model decides which files it takes' }[can.takes],
    can.stop === false ? 'Cannot be stopped while it answers' : can.stop === 'late' ? 'Cannot be stopped during its first answer in a chat' : ''].filter(Boolean).map(x => t(x));
}
const gets = (can, f) => !can || ['files', 'model'].includes(can.takes) || (can.takes === 'images' ? /^image\/(png|jpeg|webp)$/.test(f.mime) : can.takes === 'documents' ? !/^(video|audio)\//.test(f.mime) : false);
/** Who will not get which of these files, before they are sent. */
function lacking(members, files) {
  const by = new Map();
  for (const m of members) {
    const no = files.filter(f => !gets(m.can, f)).map(f => f.name);
    if (no.length) { const k = no.length === files.length ? '' : names(no); by.set(k, [...(by.get(k) || []), m.name]); }
  }
  return [...by].map(([what, who]) => t(what ? '{who} will not get {files}.' : files.length === 1 ? '{who} will not get this file.' : '{who} will not get these files.', { who: names(who), files: what })).join(' ');
}
/** Whose provider keeps its own copy of a chat that is deleted here. */
function keepers(g) {
  const who = (g?.members || []).filter(m => m.can && !m.can.oneChat && !m.can.erase && m.why !== 'not_invited').map(m => m.name);
  return who.length ? ' ' + t(who.length === 1 ? '{names} keeps its own copy at its provider: the office cannot delete that one.' : '{names} keep their own copies at their providers: the office cannot delete those.', { names: names(who) }) : '';
}

// ------------------------------------------------------------------------------------------------ what groups there are
const G = { list: [], unable: {}, ready: false, paused: false, watchers: new Set(), stop: null, loader: null, mine: null };
function tell(change) { for (const fn of [...G.watchers]) { try { fn(change); } catch (e) { console.warn('[group chat]', e); } } }
function start(c) {
  G.loader = c.loader(() => c.get('groups'), d => { G.list = d.groups || []; G.unable = d.unable || {}; G.paused = !!d.paused; G.ready = true; tell({ type: 'groups' }); }, () => {});
  const off = c.on(ch => {
    const raw = ch.raw || {};
    if (ch.type === 'reload') { G.loader.run(); tell({ type: 'reload' }); }
    else if (ch.type === 'status') tell({ type: 'status' });
    else if (ch.type === 'org.group') {
      const key = raw.data?.group, at = G.list.findIndex(g => g.key === key);
      if (raw.group && at >= 0) G.list[at] = raw.group; else if (raw.group) G.list.push(raw.group); else if (at >= 0) G.list.splice(at, 1);
      tell({ type: 'group', key, group: raw.group || null, change: raw.data?.change });
    } else if (ch.type === 'org.session') tell({ type: 'session', id: raw.data?.session, group: raw.data?.group, session: raw.session || null, change: raw.data?.change });
    else if (ch.type === 'org.message') { G.loader.soon(900); tell({ type: 'message', thread: ch.threadId, message: raw.message || null }); }
    else if (ch.type === 'org.delivery' && raw.delivery?.reason === 'group') { G.loader.soon(900); tell({ type: 'turn', thread: raw.delivery.thread, turn: raw.delivery }); }
    else if (/^org\.(member|branch|settings)$/.test(ch.type)) G.loader.soon(400);
  });
  const again = () => setTimeout(() => G.loader?.run(), 1200);      // (the office's branches: the server looks at them once a second)
  addEventListener('vo:branches-changed', again);
  const release = c.hold();
  if (c.state.status === 'ready') G.loader.run();
  G.stop = () => { off(); release(); removeEventListener('vo:branches-changed', again); G.loader.stop(); G.loader = null; G.stop = null; G.ready = false; };
}
export const groups = {
  /** Whether this office has group chats and this person may use them. */
  on: () => { const c = client(); return !!c && !['missing', 'signin', 'unavailable'].includes(c.state.status); },
  can: () => { const c = client(); return !!c && c.state.status === 'ready' && c.state.canManage === true; },
  list: () => G.list,
  find: key => G.list.find(g => g.key === key) || null,
  ready: () => G.ready,
  /** Whether this page itself deleted the group. */
  deletedHere: key => G.mine === key,
  watch(fn) {
    const c = client();
    if (!c) return () => {};
    G.watchers.add(fn);
    if (!G.stop) start(c);
    return () => { if (!G.watchers.delete(fn) || G.watchers.size) return; setTimeout(() => { if (!G.watchers.size) G.stop?.(); }, 4000); };
  },
};
/** The window that makes a group (no group given) or changes one. Resolves the group, or null. */
export function editGroup(group = null) {
  const c = client();
  if (!c || !globalThis.VOBranches?.room) return Promise.resolve(null);
  return globalThis.VOBranches.room({
    group, unable: G.unable, others: G.list.filter(g => g.kind === 'group' && g.key !== group?.key).map(g => g.name),
    save: values => c.post('groups' + (group ? '/' + enc(group.id) : ''), values).then(d => d.group),
    words,
  });
}
export async function removeGroup(app, group) {
  const yes = await app.sure({ title: t('Delete "{name}"?', { name: group.name }), body: (group.sessions ? count(group.sessions, '{n} chat of this group will be deleted for good.', '{n} chats of this group will be deleted for good.') + ' ' : '') + t('The agents stay in the office, and what they did stays too.') + (group.sessions ? keepers(group) : ''), okLabel: t('Delete group'), danger: true });
  if (!yes) return false;
  G.mine = group.key;                // (this page says so itself: its windows need not)
  try { await client().post('groups/' + enc(group.key) + '/delete', {}, { rid: false }); app.toast?.(t('Deleted: {name}', { name: group.name }), 'good'); return true; } catch (e) { G.mine = null; app.toast?.(words(e), 'bad'); return false; }
}
/** The group chat in which this agent waits for the answer to an approval or a question (id): { group, session }, or null. */
export async function whereAsked(agent, id) {
  const c = client();
  if (!c || !groups.on()) return null;
  try {
    for (const g of (await c.get('groups')).groups) {
      if (!g.working.includes(agent)) continue;
      for (const s of (await c.get('groups/' + enc(g.key) + '/sessions')).sessions) {
        const t = s.turns.find(x => x.agent === agent && x.state === 'sending' && x.run_id);
        const events = t ? (await getJSON('/api/providers/runs/events?run=' + enc(t.run_id) + '&since=0')).events || [] : [];
        if (events.some(x => String(x.event.approvalId ?? x.event.questionId ?? '') === String(id))) return { group: g.key, session: s.id };
      }
    }
  } catch { /* its own chat then */ }
  return null;
}
/** Who is in a group, in a few words: what a picker's row says. */
export function groupLine(g) {
  const here = g.members.filter(m => !m.why).length;
  return !g.members.length ? t('Nobody works there yet') : g.kind === 'branch' && !here ? count(g.members.length, '{n} agent, nobody invited yet', '{n} agents, nobody invited yet')
    : count(g.members.length, '{n} agent: {names}', '{n} agents: {names}', { names: g.members.slice(0, 3).map(m => m.name).join(', ') + (g.members.length > 3 ? ' …' : '') });
}
export const groupFace = (g, cls = '') => '<span class="cg-tile ' + cls + '" data-noicon style="--cg-color:' + (/^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : '#6b7a99') + '">' + esc(g.emoji || '🏢') + '</span>';

// ------------------------------------------------------------------------------------------------ in a chat window
/**
 * host: { win (the .chatwin), app, popup(anchor, items, opts), closePop(), head(), changed(), said() (something came while it
 * was put away), drawer(on), narrow(), taken(session) (another window shows it: brought forward), and what draws an agent's
 * work (chat-window.js groupHost) }.
 */
export function attach(host) {
  const { app, win } = host, $ = s => win.querySelector(s);
  let V = null, unwatch = null, tick = 0, tray = null, lib = null, inLibrary = false;

  const side = h('<div class="cg-side"><button type="button" class="cw-nav cg-lib" aria-pressed="false" title="The files and pictures you\'ve sent"><span class="cw-nav-ic" aria-hidden="true">📚</span><span data-i18n>Library</span></button>'
    + '<div class="cw-view-head cg-lib-head" hidden><button type="button" class="btn icon small cg-back" title="Back to the chats" aria-label="Back to the chats">⟨</button><b class="cw-view-title" data-i18n>Library</b></div><label class="cw-search cg-search"><span aria-hidden="true">🔍</span><input type="search" placeholder="Search these chats" aria-label="Search the chats of this group" autocomplete="off"></label><div class="cg-list" role="list"></div></div>');
  const main = h('<div class="cg-main"><div class="cg-bar"></div><div class="cg-scroll cw-scroll"><button type="button" class="cw-earlier btn small" hidden>Load earlier messages</button><div class="cw-thread cg-thread" role="log" aria-live="polite" aria-relevant="additions"></div><div class="cg-turns"><div class="cg-lines" role="status" aria-live="polite"></div><div class="cg-live"></div><div class="cg-lines" role="status" aria-live="polite"></div></div></div>'
    + '<button type="button" class="cw-down cg-down hidden" title="Go to the latest" aria-label="Go to the latest">⬇</button>'
    + '<footer class="cw-foot"><div class="cg-say" role="alert" hidden></div><div class="cw-box"><div class="cg-at-menu" role="listbox" data-i18n aria-label="Who is meant" hidden></div><div class="cw-files hidden"></div><p class="cg-lacks" role="status" hidden></p>'
    + '<textarea class="cw-in cg-in" rows="1" placeholder="Message…" aria-label="Your message" enterkeyhint="send"></textarea>'
    + '<div class="cw-tools"><button type="button" class="cw-tool cw-attach" title="Attach files, pictures or videos: everybody here gets them" aria-label="Attach files">＋</button><input type="file" class="cw-file" multiple hidden><button type="button" class="cw-tool cg-at-btn" title="Ask one of them" aria-label="Ask one of them">@</button><span class="cg-hint" data-i18n>Everybody answers in turn. Type @ to ask one.</span><div class="cw-tools-r"><button type="button" class="cw-tool cw-vm-state hidden" aria-live="polite"></button>'
    + '<button type="button" class="cw-tool cw-mic" title="Dictate: say it, it is written here" aria-label="Dictate" aria-pressed="false">🎤</button><button type="button" class="cw-tool cw-vm" title="Voice mode: talk with all of them" aria-label="Voice mode">🎧</button><button type="button" class="cw-send cg-send" title="Send (Enter)" aria-label="Send">↑</button></div></div></div></footer></div>');
  $('.cw-side').append(side); $('.cw-main').append(main);
  const box = main.querySelector('.cg-scroll'), thread = main.querySelector('.cg-thread'), turnsEl = main.querySelector('.cg-turns'), input = main.querySelector('.cg-in'), sendB = main.querySelector('.cg-send');
  const say = main.querySelector('.cg-say'), menu = main.querySelector('.cg-at-menu'), older = main.querySelector('.cw-earlier'), down = main.querySelector('.cg-down'), list = side.querySelector('.cg-list'), find = side.querySelector('input');
  const [before, after] = turnsEl.querySelectorAll('.cg-lines'), liveEl = turnsEl.querySelector('.cg-live'), libB = side.querySelector('.cg-lib');

  const group = () => (V ? groups.find(V.key) || V.group : null);
  const member = key => group()?.members.find(m => m.agent === key) || null;
  const nameOf = key => member(key)?.name || app.officeName?.(key) || key;
  /** The agent as the chat's own agents are numbered (its voice, its own chat). Null: not there now. */
  const layerId = key => app.layerId?.(key) ?? null;
  const reachable = () => (group()?.members || []).filter(m => !m.why);
  const turns = kind => (V?.session?.turns || []).filter(t => (kind ? t.state === kind : true));
  const working = () => turns('sending').length > 0 || turns('queued').some(t => !t.held && !t.error);
  const draftKey = () => V.key + '|' + (V.sid || 'new');

  // ---------------------------------------------------------------- opening
  /** Shows the group's session (none named: the one used last; '@new': a new one). */
  async function show(key, sid = null, { draft = '' } = {}) {
    if (!unwatch) unwatch = groups.watch(heard);
    if (V) { keepDraft(); voice.reset(); if (V.key !== key) tray.clear(); }
    const tok = {};
    V = { tok, key, sid: sid === '@new' ? null : sid, session: null, group: groups.find(key), sessions: null, messages: new Map(), next: null, live: new Map(), drafts: V?.key === key ? V.drafts : new Map(), sending: null, posts: 0, stick: true, query: '', error: '', meant: new Map(), stopped: new Map() };
    inLibrary = false;
    if (draft) V.drafts.set(draftKey(), draft);
    find.value = '';
    paint(); host.head();
    try {
      const d = await client().get('groups/' + enc(key) + '/sessions');
      if (V?.tok !== tok) return;
      V.group = d.group; V.sessions = d.sessions;
      if (!sid) V.sid = V.sessions.find(s => !host.taken(s.id, true))?.id || null;
      else if (V.sid && !V.sessions.some(s => s.id === V.sid)) V.sid = null;       // (deleted meanwhile)
      if (V.sid) await load();
      if (V?.tok !== tok) return;
    } catch (e) { if (V?.tok !== tok) return; V.error = words(e); }
    paint(); fillDraft(); host.head(); host.changed();
    bottom();
    if (!touch()) input.focus();
  }
  async function load(before = null) {
    const tok = V.tok, sid = V.sid;
    const [d, s] = await Promise.all([client().get('threads/' + enc(sid) + '?limit=' + PAGE + (before ? '&before=' + before : '')), before ? null : client().get('sessions/' + enc(sid))]);
    if (V?.tok !== tok || V.sid !== sid) return;
    for (const m of d.messages) V.messages.set(m.id, m);
    if (before || V.next === null) V.next = d.next ?? 0;
    if (s) V.session = s.session;
  }
  async function pick(sid) {
    if (!V || sid === V.sid) return;
    if (host.taken(sid)) return;
    keepDraft(); voice.reset();
    Object.assign(V, { sid, session: null, messages: new Map(), next: null, live: new Map(), error: '', stick: true });
    paint(); fillDraft();
    if (sid) { try { await load(); } catch (e) { if (V) V.error = words(e); } }
    paint(); host.head(); host.changed(); bottom();
    if (!touch()) input.focus();
  }
  function fresh() {
    if (!V) return;
    if (inLibrary) showLibrary(false);
    if (V.sid === null && !V.messages.size) { input.focus(); return; }
    if (host.narrow()) host.drawer(false);
    pick(null);
  }
  function close() { if (V) keepDraft(); voice.close(); V = null; tray.clear(); rail.destroy(); unwatch?.(); unwatch = null; offLanguage(); clearInterval(tick); tick = 0; side.remove(); main.remove(); }

  // ---------------------------------------------------------------- what changes
  function heard(c) {
    if (!V) return;
    if (c.type === 'groups' || c.type === 'status') { V.group = groups.find(V.key) || V.group; paintBar(); paintFoot(); host.head(); return; }
    if (c.type === 'reload') { again(); return; }
    if (c.type === 'group' && c.key === V.key) {
      if (!c.group) { host.gone(V.group); return; }
      V.group = c.group; paintBar(); paintFoot(); host.head(); return;
    }
    if (c.type === 'session') {
      if (!V.sessions) return;
      if (!c.session) {
        if (!V.sessions.some(s => s.id === c.id)) return;
        V.sessions = V.sessions.filter(s => s.id !== c.id);
        if (c.id === V.sid) { V.sid = '-'; pick(null); }
      } else if (c.group === V.key) {
        const at = V.sessions.findIndex(s => s.id === c.id);
        if (at >= 0) V.sessions[at] = c.session; else V.sessions.unshift(c.session);
        if (c.id === V.sid) { V.session = c.session; settle(); paintTurns(); host.head(); }
      }
      paintSide(); return;
    }
    if (c.type === 'message') {
      const s = V.sessions?.find(x => x.id === c.thread);
      if (s && c.message) { s.last = c.message.at; s.messages += V.messages.has(c.message.id) ? 0 : 1; V.sessions.sort((a, b) => b.last - a.last); paintSide(); }
      if (c.thread !== V.sid) return;
      if (!c.message) { again(); return; }
      const known = V.messages.has(c.message.id);
      V.messages.set(c.message.id, c.message);
      if (c.message.author_kind === 'agent') { for (const L of V.live.values()) if (L.agent === c.message.author) L.said = true; if (!known) { host.said(); readNew(c.message); } }
      paintThread(); soonTurns(); return;
    }
    if (c.type === 'turn') {
      const s = V.sessions?.find(x => x.id === c.thread);
      if (s) { patchTurn(s, c.turn); paintSide(); }
      if (c.thread !== V.sid || !V.session) return;
      if (s !== V.session) patchTurn(V.session, c.turn);
      settle(); paintTurns(); paintFoot(); host.head(); soonTurns();
    }
  }
  function patchTurn(s, turn) {
    s.turns = (s.turns || []).filter(t => t.id !== turn.id);
    if (['queued', 'sending', 'failed', 'uncertain'].includes(turn.state)) { s.turns.push({ quiet: false, ...turn }); }
  }
  /** What the office says about this session's turns (who had nothing to add, whose turn is next), a moment after it changed. */
  let turnsT = 0;
  function soonTurns() {
    clearTimeout(turnsT);
    turnsT = setTimeout(async () => {
      const sid = V?.sid, tok = V?.tok, posts = V?.posts;
      if (!sid) return;
      try {
        const d = await client().get('sessions/' + enc(sid));
        if (V?.tok !== tok || V.sid !== sid) return;
        V.session = d.session; settle(); paintTurns(); paintFoot(); host.head();
        // (nobody is left to answer what was said last: this look at it is newer than the message)
        if (posts === V.posts && !V.sending && !working()) voice.onRun('round-end');
      } catch { if (voice.voiceMode && V?.tok === tok) turnsT = setTimeout(soonTurns, 2000); /* (else the next change asks again) */ }
    }, 250);
  }
  async function again() {
    const tok = V.tok;
    try {
      const d = await client().get('groups/' + enc(V.key) + '/sessions');
      if (V?.tok !== tok) return;
      V.group = d.group; V.sessions = d.sessions; V.error = '';
      if (V.sid && !d.sessions.some(s => s.id === V.sid)) { V.sid = '-'; pick(null); return; }
      if (V.sid) { await load(); if (V?.tok === tok) { settle(); soonTurns(); } }
    } catch (e) { if (V?.tok === tok && e.status === 404) { host.gone(V.group); return; } }
    if (V?.tok === tok) { paint(); host.head(); }
  }
  // ---------------------------------------------------------------- an agent's turn while it goes on
  /** What an agent does and writes now, by its turn: drawn as in its own chat (chat-window.js updateLive). */
  function liveOf(t) {
    let L = V.live.get(t.id);
    if (!L) {
      L = { id: t.id, run: t.run_id, agent: t.agent, name: nameOf(t.agent), raw: '', thinking: '', tools: [], approvals: [], questions: [], phase: '', since: 0, frames: 0, said: false, wake: null,
        from: Math.max(0, ...[...V.messages.values()].map(m => m.seq)), get text() { return soFar(this.raw); } };
      V.live.set(t.id, L);
      spoken(L, 'start');
      follow(L);
    }
    if (t.run_id && L.run !== t.run_id) { L.run = t.run_id; L.wake?.(); }
    return L;
  }
  /** A piece of an answer (the socket's frames, by the run that writes it). */
  function frame(m) {
    if (!V || !m.run || !(m.delta || m.event)) return;
    const t = turns('sending').find(x => x.run_id === m.run);
    if (!t) return;
    const L = liveOf(t);
    L.frames++;
    if (m.delta) {
      // (OpenClaw clears its words as it finishes, and before a step: they stay until others come in their place)
      if (m.delta.text && L.cleared) { L.raw = ''; L.cleared = false; }
      const was = L.raw.length;
      if (m.delta.replace && m.delta.text === '') L.cleared = true;
      else if (m.delta.replace && typeof m.delta.text === 'string') L.raw = m.delta.text;
      else if (m.delta.text) L.raw = host.join(L.raw, m.delta.text, m.delta.at);
      if (m.delta.thinking) L.thinking = host.join(L.thinking, m.delta.thinking, m.delta.tat);
      if (L.raw.length > was || (m.delta.replace && m.delta.text)) spoken(L, 'delta');
      else if (Number.isInteger(m.delta.at) && m.delta.at > L.raw.length) L.wake?.();      // (a gap: filled now)
    }
    if (m.event) happened(L, m.event, m.seq);
    paintLive();
  }
  function happened(L, e, seq) {
    if (seq) L.since = Math.max(L.since, seq);
    if (e.type === 'tool.start' && L.raw) spoken(L, 'boundary');       // (said before the step, not after it)
    if (!host.runEvent(L, e) || !/^(approval|question)\./.test(e.type)) return;
    host.head();
    if (voice.voiceMode && host.waitingOn(L) && !L.told) { L.told = true; app.toast?.(t('{name} needs your answer in the chat before it goes on.', { name: L.name }), '', 6000, '✋'); }
  }
  /** What the socket missed (the page came back, a gap): the events route, while the agent writes. */
  async function follow(L) {
    const live = V.live, here = () => V?.live === live && live.get(L.id) === L;
    await new Promise(go => { L.wake = go; setTimeout(go, 700); });
    while (here()) {
      if (L.run) {
        try {
          const d = await getJSON('/api/providers/runs/events?run=' + enc(L.run) + '&since=' + L.since);
          if (!here()) return;
          if (typeof d.thinking === 'string' && d.thinking.length > L.thinking.length) L.thinking = d.thinking;
          for (const x of d.events || []) happened(L, x.event, x.seq);
          if (typeof d.partial === 'string' && d.partial.length > L.raw.length) { L.raw = d.partial; spoken(L, 'delta'); }
          paintLive();
          if (d.done) soonTurns();
        } catch { /* asked again */ }
      }
      await new Promise(go => { L.wake = go; setTimeout(go, L.frames ? 3000 : 1200); });
    }
  }
  /** Turns that are over: what each came to is said, and drawn with the messages. */
  function settle() {
    for (const L of [...V.live.values()]) {
      if (turns('sending').some(t => t.id === L.id)) continue;
      V.live.delete(L.id); L.wake?.();
      const t = turns().find(x => x.id === L.id), bad = t && (t.state === 'failed' || t.state === 'uncertain');
      const said = [...V.messages.values()].filter(m => m.author_kind === 'agent' && m.author === L.agent && m.seq > L.from).sort((a, b) => a.seq - b.seq).map(m => m.text).filter(Boolean);
      spoken(L, 'end', { text: said.join('\n\n'), error: bad ? String(t.error || '').split('\n')[0].slice(0, 200) : null });
    }
  }
  const spoken = (L, type, info) => voice.onRun(type, { id: L.id, agent: L.agent, name: L.name, text: L.text }, info);

  // ---------------------------------------------------------------- the session list
  function paintSide() {
    if (!V) return;
    if (inLibrary) { const html = libraryHtml(lib); if (list._h !== html) { list._h = html; list.innerHTML = html; } return; }
    list._h = null;
    const rows = V.hits || V.sessions;
    if (!rows) { list.innerHTML = '<div class="cw-empty">' + tHtml('Loading…') + '</div>'; return; }
    const listed = rows.filter(s => s.messages || s.id === V.sid || s.title), shown = [...listed.filter(s => s.pinned), ...listed.filter(s => !s.pinned)];
    let html = '', last = null;
    for (const s of shown) {
      const d = s.pinned ? t('Pinned') : day(s.last);
      if (d !== last) { html += '<div class="cw-group">' + esc(d) + '</div>'; last = d; }
      const there = s.id !== V.sid && host.taken(s.id, true);
      const busy = (s.turns || []).some(t => t.state === 'sending'), wrong = (s.turns || []).some(t => t.state === 'failed' || t.state === 'uncertain') || s.paused;
      html += '<div class="cw-item' + (s.id === V.sid ? ' on' : '') + (busy ? ' working' : wrong ? ' waiting' : '') + (there ? ' elsewhere' : '') + '" role="listitem"><button type="button" class="cw-item-open" data-open="' + esc(s.id) + '">'
        + (busy || wrong ? '<span class="cw-item-w" role="img" aria-label="' + tHtml(busy ? 'Working' : 'Look at this one') + '"></span>' : '') + '<span class="cw-item-t" data-noicon>' + esc(s.title || t('New chat')) + '</span>' + (there ? '<span class="cw-item-win" data-i18n title="Open in another window" aria-label="Open in another window">' + icon('windows') + '</span>' : '') + '</button>'
        + '<button type="button" class="cw-item-more" data-more="' + esc(s.id) + '" title="Rename, pin, export or delete" aria-label="More for this chat" aria-haspopup="menu">⋯</button></div>';
    }
    list.innerHTML = html || '<div class="cw-empty">' + tHtml(V.hits ? 'No chat mentions that.' : 'The chats of this group will be listed here.') + '</div>';
  }
  const apart = e => (e.ctrlKey || e.metaKey || e.button === 1);
  list.addEventListener('auxclick', e => { const o = e.button === 1 && e.target.closest('[data-open]'); if (o) { e.preventDefault(); host.newWindow(o.dataset.open); } });
  list.addEventListener('click', e => {
    const put = e.target.closest('[data-attach]')?.dataset.attach, away = e.target.closest('[data-unfile]')?.dataset.unfile;
    if (put) { const f = lib.list.find(x => String(x.id) === put); if (f && !input.disabled) { tray.put([f]); if (host.narrow()) host.drawer(false); if (!touch()) input.focus(); } return; }
    if (away) { unfile(lib.list.find(x => String(x.id) === away)); return; }
    const more = e.target.closest('[data-more]'), open = e.target.closest('[data-open]');
    if (more) { const s = (V.hits || V.sessions).find(x => x.id === more.dataset.more); if (s) sessionMenu(more, s); return; }
    if (open && apart(e) && open.dataset.open !== V.sid) { host.newWindow(open.dataset.open); return; }
    if (open) { if (host.narrow()) host.drawer(false); pick(open.dataset.open); }
  });
  let findT = 0;
  find.addEventListener('input', () => {
    clearTimeout(findT);
    findT = setTimeout(async () => {
      if (!V) return;
      const q = find.value.trim(), tok = V.tok;
      V.query = q;
      if (!q) { V.hits = null; paintSide(); return; }
      try { const d = await client().get('groups/' + enc(V.key) + '/sessions?q=' + enc(q.slice(0, 200))); if (V?.tok === tok && V.query === q) { V.hits = d.sessions; paintSide(); } } catch (e) { app.toast?.(words(e), 'bad'); }
    }, 220);
  });
  function sessionMenu(anchor, s) {
    host.popup(anchor, [
      { label: t('Rename'), run: () => rename(s) },
      { label: t(s.pinned ? 'Unpin' : 'Pin to the top'), run: () => client().post('sessions/' + enc(s.id), { pinned: !s.pinned }, { rid: false }).catch(e => app.toast?.(words(e), 'bad')) },
      ...(s.id !== V.sid && !host.taken(s.id, true) ? [{ label: t('Open in a new window'), sub: t(host.canOpen() ? 'Beside this one' : 'Four chat windows are open: close one first'), disabled: !host.canOpen(), run: () => host.newWindow(s.id) }] : []),
      { label: t('Export as Markdown'), sub: t('Download this chat as a text file'), run: () => exportSession(s) },
      { sep: true },
      { label: t('Delete'), danger: true, run: () => remove(s) },
    ]);
  }
  async function exportSession(s) {
    const all = [], g = group(), when = ms => new Date(ms).toLocaleString(locale());
    try { let before = null; do { const d = await client().get('threads/' + enc(s.id) + '?limit=' + PAGE + (before ? '&before=' + before : '')); all.unshift(...d.messages); before = d.next; } while (before); }
    catch (e) { app.toast?.(words(e), 'bad'); return; }
    const out = ['# ' + (s.title || t('New chat')), '', t('A chat with {name} · exported {when}', { name: g?.name || t('Group chat'), when: when(Date.now()) }), ''];
    for (const m of all) {
      if (m.author_kind === 'system') continue;
      out.push('## ' + (m.author_kind === 'human' ? auth.account?.displayName || t('You') : nameOf(m.author)) + ' · ' + when(m.at), '');
      if (m.text) out.push(m.text, '');
      const files = [...(m.meta?.files || []), ...(m.meta?.media || [])];
      for (const f of files) out.push('- ' + t('Attached: {file}', { file: f.name }));
      if (files.length) out.push('');
    }
    saveMarkdown(s.title || g?.name, out);
  }

  // ---------------------------------------------------------------- the Library: every file sent in this office
  function showLibrary(on) {
    inLibrary = on;
    libB.classList.toggle('on', on); libB.setAttribute('aria-pressed', String(on));
    side.querySelector('.cg-lib-head').hidden = !on; side.querySelector('.cg-search').hidden = on;
    paintSide(); list.scrollTop = 0;
    if (on) loadLibrary();
  }
  async function loadLibrary() {
    try { const d = await getJSON('/api/chat/attachments'); lib = { list: d.attachments || [], used: d.used, max: d.quotaBytes ?? null }; } catch (e) { lib = { list: [], error: e.message }; }
    if (inLibrary) paintSide();
  }
  async function unfile(f) {
    if (!f || !await app.sure({ title: t('Delete "{name}"?', { name: f.name }), body: t('This removes the MVO copy from your Library and chats. Copies already sent to providers stay there.'), okLabel: t('Delete'), danger: true })) return;
    try { await post('/api/chat/attachments/delete', { id: f.id }); tray.forget(f.id); await loadLibrary(); } catch (e) { app.toast?.(e.message, 'bad'); }
  }
  libB.addEventListener('click', () => showLibrary(!inLibrary));
  side.querySelector('.cg-back').addEventListener('click', () => showLibrary(false));

  async function rename(s) {
    const title = await app.ask({ title: t('Rename this chat'), value: s.title || '' });
    if (!title || !String(title).trim()) return;
    try { await client().post('sessions/' + enc(s.id), { title: String(title).trim().slice(0, 60) }, { rid: false }); } catch (e) { app.toast?.(words(e), 'bad'); }
  }
  async function remove(s) {
    if (!await app.sure({ title: s.title ? t('Delete "{name}"?', { name: s.title }) : t('Delete this chat?'), body: t('The conversation is deleted for good, also from the agents\' own chats behind it. Files and work they did stay.') + keepers(group()), okLabel: t('Delete'), danger: true })) return;
    try { await client().post('sessions/' + enc(s.id) + '/delete', {}, { rid: false }); app.toast?.(t('Chat deleted'), 'good'); } catch (e) { app.toast?.(words(e), 'bad'); }
  }

  // ---------------------------------------------------------------- who is here
  const bar = main.querySelector('.cg-bar');
  function paintBar() {
    const g = group();
    if (!g) { bar.innerHTML = ''; return; }
    const out = g.members.filter(m => m.why === 'not_invited').length;
    const html = '<button type="button" class="cg-who-b" aria-haspopup="menu" title="Who is here"><span class="cg-faces">' + g.members.slice(0, 5).map(m => face(m, m.why ? 'is-out' : '')).join('') + '</span>'
      + '<span class="cg-who-n" data-noicon>' + esc(g.members.length ? names(g.members.slice(0, 3).map(m => m.name).concat(g.members.length > 3 ? [more(g.members.length - 3)] : [])) : t('Nobody works here yet')) + '</span><span class="cg-caret" aria-hidden="true">▾</span></button>'
      + (g.kind === 'branch' && groups.can() && !out && g.members.some(m => m.why === 'needs_attention') ? '<button type="button" class="btn small cg-invite">' + tHtml('Needs a look') + '</button>' : '')
      + (out && groups.can() ? '<button type="button" class="btn small cg-invite">' + (out === g.members.length ? tHtml('Invite them') : esc(count(out, 'Invite {n} more', 'Invite {n} more'))) + '</button>' : '');
    if (bar._h !== html) { bar._h = html; bar.innerHTML = html; portraits(bar); }
  }
  const face = (m, cls = '') => '<span class="cg-face ' + cls + '" data-avatar data-face="' + esc(m.agent) + '">' + esc(m.emoji || '🤖') + '</span>';
  /** Each agent as it looks in the office, where the office can draw it. */
  function portraits(root) { for (const el of root.querySelectorAll('[data-face]:not([data-drawn])')) { el.dataset.drawn = '1'; app.portrait?.(el.dataset.face, el); } }
  const WHY = { one_chat: 'Keeps one single chat, so it cannot be in a group chat. Talk to it there', not_invited: 'Not invited yet: gets no messages', not_ready: 'Finding its place: hears you as soon as it is ready', needs_attention: 'Did not confirm its place: look at it in Company', agent_paused: 'Paused', gone: 'Not in the office right now' };
  bar.addEventListener('click', e => {
    const g = group();
    if (!g) return;
    if (e.target.closest('.cg-invite')) { globalThis.VOOrg?.openBranch(g.id, 'people'); return; }
    const b = e.target.closest('.cg-who-b');
    if (!b) return;
    const rows = g.members.map(m => '<div class="cg-m' + (m.why ? ' is-out' : '') + '">' + face(m) + '<span class="cg-m-w"><b data-noicon>' + esc(m.name) + '</b><span class="cg-m-s">' + provider(m) + (m.lead ? '<span>' + tHtml('Leads the branch') + '</span>' : '') + '</span>'
      + (m.why ? '<span class="cg-m-why">' + (WHY[m.why] ? tHtml(WHY[m.why]) : '') + '</span>' : m.role ? '<span class="cg-m-why" data-noicon>' + esc(m.role) + '</span>' : '') + (!m.why && limits(m).length ? '<span class="cg-m-no">' + esc(limits(m).join(' · ')) + '</span>' : '') + '</span><span class="cg-m-b"><button type="button" class="btn small" data-ask="' + esc(m.agent) + '"' + (m.why ? ' hidden' : '') + ' data-i18n title="Ask only this one, here">Ask</button><button type="button" class="btn small" data-own="' + esc(m.agent) + '"' + (layerId(m.agent) === null ? ' hidden' : '') + ' data-i18n title="Its own chat, with its model and effort">Chat</button></span></div>').join('');
    const act = groups.can() ? (g.kind === 'branch' ? '<button type="button" class="cw-pi" data-do="branch"><span class="cw-pi-l" data-i18n>Edit branch</span></button><button type="button" class="cw-pi" data-do="company"><span class="cw-pi-l" data-i18n>Open in Company</span><span class="cw-pi-s" data-i18n>Jobs, people and rules of this branch</span></button>'
      : '<button type="button" class="cw-pi" data-do="edit"><span class="cw-pi-l" data-i18n>Edit group</span><span class="cw-pi-s" data-i18n>Name, look and who is in it</span></button><button type="button" class="cw-pi danger" data-do="delete"><span class="cw-pi-l" data-i18n>Delete group</span></button>') : '';
    host.popup(b, null, { cls: 'cg-pop', html: '<div class="cg-ms">' + (rows || '<div class="cw-empty">' + tHtml('Nobody works here yet.') + '</div>') + '</div>' + (act ? '<div class="cw-sep"></div>' + act : ''), wire: p => {
      portraits(p);
      p.onclick = ev => {
        const ask = ev.target.closest('[data-ask]')?.dataset.ask, own = ev.target.closest('[data-own]')?.dataset.own, what = ev.target.closest('[data-do]')?.dataset.do;
        if (!ask && !own && !what) return;
        host.closePop();
        if (own) { host.chatWith(layerId(own)); return; }
        if (ask) { V.meant.clear(); V.meant.set(ask, true); input.value = '@' + nameOf(ask) + ' ' + input.value.replace(/^@\S+\s?/, ''); input.focus(); grow(); paintSend(); }
        else if (what === 'branch') globalThis.VOBranches?.edit(g.id);
        else if (what === 'company') globalThis.VOOrg?.openBranch(g.id, 'talk');
        else if (what === 'edit') editGroup(g);
        else removeGroup(app, g);
      };
    } });
  });
  const provider = m => { const p = globalThis.VOOffice?.agentProvider?.(m.agent) || { kind: m.providerKind, label: m.providerKind }; return '<span class="cg-prov">' + providerMark(p.kind) + '<span>' + esc(p.label || '') + '</span></span>'; };

  // ---------------------------------------------------------------- the conversation
  function paintThread() {
    if (!V) return;
    const all = [...V.messages.values()].sort((a, b) => a.seq - b.seq), g = group();
    older.hidden = !V.next;
    if (V.error || (!all.length && !V.sending)) rail.set([]);
    if (V.error) { thread.replaceChildren(h('<div class="cw-msg sys bad"><span>' + esc(V.error) + '</span></div>')); return; }
    if (!all.length && !V.sending) {
      const loading = V.sid && !V.session;
      thread.replaceChildren(h(loading ? '<div class="cw-empty">' + tHtml('Loading…') + '</div>' : '<div class="cw-hello">' + (g ? groupFace(g, 'is-big') : '') + '<h2 data-noicon>' + esc(g?.name || '') + '</h2><p class="dim">' + (g ? helloLine(g) : '') + '</p></div>'));
      return;
    }
    const old = new Map([...thread.children].map(n => [n.dataset.key, n]));
    let at = null, before = null;
    const rows = all.map(m => {
      const joined = !!before && before.author_kind === m.author_kind && before.author === m.author && m.at - before.at < GROUP_MS;
      before = m;
      return { key: m.id, m, joined };
    });
    if (V.sending) rows.push({ key: 'sending', m: { author_kind: 'human', text: V.sending.text, meta: { files: V.sending.files }, at: Date.now() }, sending: true });
    for (const r of rows) {
      let n = old.get(r.key);
      const sig = (r.joined ? 'j' : '') + r.m.text.length;
      if (!n || n._sig !== sig) { const made = row(r); made.dataset.key = made.dataset.id = r.key; made._sig = sig; if (n) n.replaceWith(made); n = made; }
      old.delete(r.key);
      const next = at ? at.nextSibling : thread.firstChild;
      if (next !== n) thread.insertBefore(n, next);
      at = n;
    }
    for (const n of old.values()) n.remove();
    portraits(thread);
    rail.set(rows.filter(x => x.m.author_kind === 'human').map(x => ({ el: thread.querySelector('[data-key="' + CSS.escape(x.key) + '"]'), text: x.m.text || (x.m.meta?.files || []).map(f => f.name).join(', ') })));
    bottom();
  }
  function helloLine(g) {
    const here = g.members.filter(m => !m.why);
    if (!g.members.length) return tHtml(g.kind === 'branch' ? 'Nobody works in this branch yet. Put agents into it first.' : 'There is nobody in this group.');
    if (!here.length) return tHtml(g.kind === 'branch' ? 'Nobody in this branch is invited to the company yet, so nobody would answer.' : 'Nobody in this group can be reached right now.');
    const apart = g.members.filter(m => m.why === 'one_chat').map(m => m.name), some = here.slice(0, 4).map(m => m.name).concat(here.length > 4 ? [more(here.length - 4)] : []);
    return (here.length === 1 ? tHtml('{name} answers here.', { name: esc(here[0].name) }) : tHtml('Write to all of them at once. {names} answer one after another, and each reads what the others said.', { names: esc(names(some)) }))
      + (apart.length ? ' ' + tHtml(apart.length === 1 ? '{names} keeps one single chat, so it is not part of this.' : '{names} keep one single chat each, so they are not part of this.', { names: esc(names(apart)) }) : '');
  }
  const act = (a, title, sign) => '<button type="button" class="cw-ic" data-a="' + a + '" title="' + title + '" aria-label="' + title + '">' + sign + '</button>';
  function row({ m, joined, sending }) {
    const time = '<time datetime="' + new Date(m.at).toISOString() + '">' + esc(clock(m.at)) + '</time>', files = m.meta?.files || [], copy = m.text ? act('copy', 'Copy', '⧉') : '';
    let n;
    if (m.author_kind === 'human') {
      n = h('<div class="cw-msg user' + (sending ? ' is-sending' : '') + '">' + filesHtml(files) + (m.text ? '<div class="cw-bubble" data-noicon></div>' : '') + (sending ? '' : '<div class="cw-mact">' + act('again', 'Write it again', '✎') + copy + '</div>') + '</div>');
      const words = n.querySelector('.cw-bubble');
      if (words) { words.textContent = m.text; words.title = clock(m.at); }
    } else if (m.author_kind === 'agent') {
      const who = member(m.author) || { agent: m.author, name: nameOf(m.author), emoji: '🤖', providerKind: '' }, work = m.meta?.work, missing = m.meta?.missing || [];
      const steps = (work?.steps || []).map((x, k) => ({ ...x, id: m.id + ':' + (x.id ?? k) }));
      n = h('<div class="cw-msg assistant cg-msg' + (joined ? ' is-joined' : '') + '"><div class="cw-mav">' + (joined ? '' : face(who)) + '</div><div class="cw-mbody">'
        + (joined ? '' : '<div class="cg-head"><b data-noicon>' + esc(who.name) + '</b>' + provider(who) + time + host.metaLine(work) + '</div>') + (work ? host.workHtml({ ...work, steps }) : '')
        + (m.text ? '<div class="cw-md" data-noicon>' + render(m.text).html + '</div>' : '') + host.mediaHtml([...asMedia(files), ...(m.meta?.media || [])])
        + (missing.length ? '<div class="cg-missing">' + tHtml(missing.length === 1 ? '{name} did not get {files}. Its connection does not take this file.' : '{name} did not get {files}. Its connection does not take these files.', { name: esc(who.name), files: '<b data-noicon>' + esc(names(missing)) + '</b>' }) + '</div>' : '') + (m.meta?.late ? '<div class="cg-late">' + tHtml('Its connection cannot be stopped, so it finished this after you pressed Stop.') + '</div>' : '')
        + '</div><div class="cw-mact">' + copy + (m.text ? host.readBtn(m.id, voice) : '') + '</div></div>');
    } else return h('<div class="cw-msg sys"><span>' + esc(said(m.text)) + '</span></div>');
    for (const words of n.querySelectorAll('.cw-bubble, .cw-md')) mark(words);
    return n;
  }
  /** @Name of somebody in the group, marked. */
  function mark(root) {
    const all = (group()?.members || []).map(m => m.name).filter(Boolean).sort((a, b) => b.length - a.length).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!all.length || !root.textContent.includes('@')) return;
    const re = new RegExp('(^|[^\\w@./-])(@(?:' + all.join('|') + '))(?![\\w-])', 'gi'), walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), texts = [];
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('code, pre, a')) texts.push(walk.currentNode);
    for (const t of texts) {
      let from = 0, hit; const part = document.createDocumentFragment(); re.lastIndex = 0;
      while ((hit = re.exec(t.data))) {
        const s = hit.index + hit[1].length, tag = document.createElement('span');
        part.append(t.data.slice(from, s)); tag.className = 'cg-at'; tag.textContent = hit[2]; part.append(tag); from = s + hit[2].length;
      }
      if (from) { part.append(t.data.slice(from)); t.replaceWith(part); }
    }
  }
  thread.addEventListener('click', async e => {
    if (host.partClick(e, null)) return;
    const b = e.target.closest('[data-a]'), m = b && V.messages.get(b.closest('[data-key]')?.dataset.key);
    if (!m) return;
    if (b.dataset.a === 'copy') { if (await host.copyText(m.text)) { b.textContent = '✓'; setTimeout(() => { b.textContent = '⧉'; }, 1200); } else app.toast?.(t('Copying did not work here. Select the text instead.'), 'bad'); }
    else if (b.dataset.a === 'speak') voice.readAloud(aloud(m));
    else if (b.dataset.a === 'again') writeAgain(m);
  });
  for (const el of [thread, liveEl]) el.addEventListener('error', host.mediaFailed, true);
  /** A message of the person's back in the box, with its files, to be changed and sent again. */
  function writeAgain(m) {
    if (input.disabled) return;
    input.value = m.text; tray.put(m.meta?.files || []);
    for (const agent of m.mentions || []) V.meant.set(agent, true);
    grow(); paintSend(); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  older.addEventListener('click', async () => {
    const from = box.scrollHeight - box.scrollTop;
    older.disabled = true;
    try { await load(V.next); V.stick = false; paintThread(); box.scrollTop = box.scrollHeight - from; } catch (e) { app.toast?.(words(e), 'bad'); }
    older.disabled = false;
  });

  // ---------------------------------------------------------------- whose turn it is
  function paintTurns() {
    if (!V) return;
    const T = turns(), g = group();
    const line = (t, text, more = '', cls = '') => '<div class="cg-turn ' + cls + '" data-turn="' + esc(t.id) + '">' + face(member(t.agent) || { agent: t.agent, emoji: '🤖' }) + '<span class="cg-turn-t">' + text + '</span>' + more + '</div>';
    const about = (x, text, more = {}) => tHtml(text, { name: '<b data-noicon>' + esc(nameOf(x.agent)) + '</b>', ...more }), put = (el, out) => { const html = out.join(''); if (el._h === html) return false; el._h = html; el.innerHTML = html; portraits(el); return true; };
    const past = [];
    for (const x of T) {
      if (x.quiet) past.push(line(x, about(x, '{name} had nothing to add'), '', 'is-quiet'));
      else if (x.state === 'failed' || x.state === 'uncertain') past.push(line(x, about(x, x.state === 'failed' ? '{name} could not answer.' : x.run_id ? '{name} got this, but the office does not know how it ended.' : '{name} may not have got this.') + '<span class="cg-err" data-noicon>' + esc(String(x.error || '').split('\n')[0].slice(0, 300)) + '</span>', '<button type="button" class="btn small" data-again="' + esc(x.id) + '">' + tHtml('Ask again') + '</button>', 'is-bad'));
    }
    const now = T.filter(t => t.state === 'sending'), wait = T.filter(t => t.state === 'queued' && !t.held && !t.error), late = T.filter(t => t.state === 'queued' && !t.held && t.error), held = T.filter(t => t.state === 'queued' && t.held && t.held !== 'thread_limit');
    const next = [];
    if (wait.length) next.push('<div class="cg-next">' + tHtml(now.length ? 'Then {names}' : 'Next {names}', { names: '<span data-noicon>' + esc(names(wait.map(x => nameOf(x.agent)))) + '</span>' }) + '</div>');
    for (const x of late) next.push(line(x, about(x, '{name} cannot be reached. The office keeps trying.') + '<span class="cg-err" data-noicon>' + esc(String(x.error).split('\n')[0].slice(0, 300)) + '</span>', '', 'is-bad'));
    for (const x of held) next.push(line(x, about(x, { agent_paused: '{name} is paused and answers when it goes on', not_ready: '{name} answers as soon as it has found its place', needs_attention: '{name} did not confirm its place, so it cannot answer yet. Look at it in Company', gone: '{name} is not in the office right now' }[x.held] || '{name} waits: {why}', { why: esc(said(x.held_why || '')) }), '', 'is-quiet'));
    if (groups.ready() && G.paused && (wait.length || now.length)) next.push('<div class="cg-pause">' + tHtml('The company is paused, so nobody answers until you go on.') + '</div>');
    if (V.session?.paused) next.push('<div class="cg-pause"><span>' + tHtml('They talked for a while without you, so the office stopped them here.') + '</span><button type="button" class="btn small" data-go="1">' + tHtml('Let them go on') + '</button></div>');
    for (const x of now) liveOf(x);
    const changed = [put(before, past), put(after, next)].some(Boolean), drew = drawLive();
    turnsEl.classList.toggle('is-empty', !past.length && !next.length && !liveEl.childElementCount);
    if (changed || drew) bottom();
    clearInterval(tick); tick = now.length ? setInterval(paintTurns, 5000) : 0;
  }
  /** The answers being written, each with what its agent does meanwhile. */
  function drawLive() {
    const shown = turns('sending').map(x => ({ turn: x, L: V.live.get(x.id) })).filter(x => x.L && !x.L.said);
    let changed = false;
    for (const el of [...liveEl.children]) if (!shown.some(x => x.turn.id === el.dataset.turn)) { el.remove(); changed = true; }
    for (const { turn, L } of shown) {
      let el = [...liveEl.children].find(x => x.dataset.turn === turn.id);
      if (!el) {
        el = h('<div class="cw-msg assistant live cg-msg cg-now" data-turn="' + esc(turn.id) + '"><div class="cw-mav">' + face(member(turn.agent) || { agent: turn.agent, emoji: '🤖' }) + '</div><div class="cw-mbody"><div class="cg-head"><b data-noicon>' + esc(L.name) + '</b>'
          + '<span class="cg-doing"><span></span><span class="cw-dots" aria-hidden="true"><i></i><i></i><i></i></span></span><span class="cg-took"></span></div>' + host.liveParts + '</div></div>');
        liveEl.append(el); portraits(el); changed = true;
      }
      const took = turn.sent ? Math.round((orgNow() - turn.sent) / 1000) : 0, asks = host.waitingOn(L), stopped = V.stopped.get(turn.id), cannot = stopped && (member(turn.agent)?.can?.stop === false || Date.now() - stopped > STOP_MS);
      const doing = asks ? 'needs your answer' : cannot ? 'cannot be stopped and finishes its answer' : stopped ? 'is stopping' : L.tools.some(x => !x.done) ? 'is working' : L.text ? 'is writing' : 'is thinking';
      const set = (css, text) => { const x = el.querySelector(css); if (x.textContent !== text) x.textContent = text; };
      set('.cg-doing > span', t(doing)); set('.cg-took', took > 9 ? (took < 60 ? t('{n} s', { n: took }) : t('{n} min', { n: Math.floor(took / 60) })) : '');
      el.classList.toggle('is-asking', asks);
      host.updateLive(el, L);
    }
    return changed;
  }
  let drawT = 0, drawnAt = 0;
  function paintLive() {
    if (drawT) return;
    drawT = setTimeout(() => requestAnimationFrame(() => { drawT = 0; drawnAt = performance.now(); if (V) { drawLive(); bottom(); } }), Math.max(0, PAINT_MS - (performance.now() - drawnAt)));
  }
  const orgNow = () => globalThis.VOOrg?.now?.() ?? Date.now();
  turnsEl.addEventListener('click', async e => {
    const L = V.live.get(e.target.closest('.cg-now')?.dataset.turn);
    if (host.partClick(e, L, () => { paintLive(); host.head(); })) return;
    const again = e.target.closest('[data-again]')?.dataset.again, go = e.target.closest('[data-go]');
    if (!again && !go) return;
    e.target.closest('button').disabled = true;
    try {
      if (again) await client().post('deliveries/' + enc(again) + '/resolve', { action: 'resend' }, { rid: false });
      else await client().post('sessions/' + enc(V.sid) + '/go-on', {}, { rid: false });
    } catch (err) { app.toast?.(words(err), 'bad'); }
    soonTurns();
  });

  // ---------------------------------------------------------------- writing
  function paintFoot() {
    const can = groups.can(), g = group(), here = g?.members.some(m => !m.why || m.why === 'not_ready' || m.why === 'agent_paused');
    input.disabled = !can || !g || !here;
    input.placeholder = t(!g ? 'Message…' : !can ? 'Sign in on the office page to write here' : !g.members.length ? 'Nobody works here yet' : !here ? (g.kind === 'branch' ? 'Invite somebody first' : 'Nobody can be reached right now') : 'Message {name}…', { name: g?.name || '' });
    for (const css of ['.cg-at-btn', '.cw-attach', '.cw-mic', '.cw-vm']) main.querySelector(css).disabled = input.disabled;
    paintSend(); paintLacks();
  }
  function paintSend() {
    const some = !!input.value.trim() || !!tray?.any, stop = working() && !some;
    sendB.classList.toggle('stop', stop);
    if (sendB._s !== stop) { sendB._s = stop; sendB.textContent = stop ? '⏹' : '↑'; sendB.title = stop ? 'Stop: nobody else answers now' : 'Send (Enter)'; sendB.setAttribute('aria-label', stop ? 'Stop' : 'Send'); }
    sendB.disabled = stop ? false : input.disabled || !some || !!tray?.pending || !!V?.sending;
  }
  /** Said before it is sent: who will not get a file. */
  function paintLacks() {
    const files = tray?.files || [], text = files.length ? lacking(reachable(), files.map(f => ({ name: f.name, mime: f.mime || f.file?.type || '' }))) : '', n = main.querySelector('.cg-lacks');
    n.hidden = !text; if (n.textContent !== text) n.textContent = text;
  }
  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, Math.round(innerHeight * 0.38)) + 'px'; };
  function keepDraft() { if (V) { if (input.value.trim()) V.drafts.set(draftKey(), input.value); else V.drafts.delete(draftKey()); } }
  function fillDraft() { input.value = V?.drafts.get(draftKey()) || ''; grow(); paintSend(); }
  function tellUser(text) { say.hidden = !text; say.textContent = text || ''; }
  /** A message, typed or spoken, to this session (made first when there is none yet). Resolves the message as the office recorded
   *  it, null when the window shows something else by now; throws in the office's words. */
  async function deliver({ text, files = [], meant = [], spoken: talking = false }) {
    const tok = V.tok, what = JSON.stringify([text, files.map(f => f.id), talking]);
    let sid = V.sid;
    V.sending = { text, files }; V.stick = true;
    tellUser(''); paintThread(); paintSend();
    // (the same request id when it is sent again after a lost answer: a message arrives once)
    const rid = V.rid?.what === what ? V.rid : { what, id: globalThis.VOOrg.dom.requestId() };
    V.rid = rid;
    try {
      if (!sid) {
        const d = await client().post('groups/' + enc(V.key) + '/sessions', {}, { rid: rid.id + '-s' });
        sid = d.session.id;
        if (V?.tok === tok) { V.sid = sid; V.session = d.session; V.next = 0; if (!V.sessions?.some(s => s.id === sid)) V.sessions?.unshift(d.session); host.changed(); }
      }
      const { message } = await client().post('messages', { thread: sid, text, ...(meant.length ? { mentions: meant } : {}), ...(files.length ? { files } : {}), ...(talking ? { voice: true } : {}) }, { rid: rid.id });
      if (V?.tok !== tok) return null;
      V.sending = null; V.rid = null; V.posts++;
      if (V.sid === sid) V.messages.set(message.id, message);
      // (who is in no group chat is said once, on the empty page and in the list of who is here; here only when it was meant)
      const lost = message.not_woken.filter(x => x.why !== 'self' && (x.why !== 'one_chat' || !message.woke.length || message.mentions?.includes(x.agent)));
      const apart = lost.filter(x => x.why === 'one_chat').map(x => nameOf(x.agent));
      const lostNames = names(lost.map(x => nameOf(x.agent))), unseen = lost.filter(x => x.why === 'cannot_see').map(x => nameOf(x.agent));
      if (apart.length) tellUser(t(apart.length === 1 ? '{names} keeps one single chat, so it did not hear this. Write to it there.' : '{names} keep one single chat each, so they did not hear this. Write to them there.', { names: names(apart) }));
      else if (!message.woke.length) tellUser(!lost.length ? '' : t(unseen.length ? (lost.length === 1 ? '{names} is not in this group, so nobody was told.' : '{names} are not in this group, so nobody was told.') : lost.length === 1 ? 'Nobody was told: {names} is not invited yet.' : 'Nobody was told: {names} are not invited yet.', { names: lostNames }));
      else if (unseen.length) tellUser(t('{names} did not hear this: not in this group.', { names: names(unseen) }));
      paintThread(); paintSend(); soonTurns(); host.head(); host.changed();
      return message;
    } catch (e) {
      if (V?.tok !== tok) return null;
      V.sending = null; paintThread(); paintSend();
      throw new Error(words(e));
    }
  }
  async function send() {
    const text = input.value.trim();
    if (!V || V.sending || input.disabled || tray.pending || (!text && !tray.any)) return;
    const meant = [...V.meant].filter(([key]) => text.includes('@' + nameOf(key))).map(([key]) => key), files = tray.take();
    V.drafts.delete(draftKey());
    input.value = ''; grow(); closeAt();
    if (voice.voiceMode) voice.onRun('round');         // (written instead of said: the answers are spoken all the same)
    try { if (await deliver({ text, files, meant })) V.meant.clear(); }
    catch (e) {
      if (!input.value) { input.value = text; grow(); }
      tray.put(files); tellUser(e.message); paintSend();
      voice.onRun('round-end');
    }
  }
  async function stop() {
    if (!V?.sid) return;
    sendB.disabled = true;
    for (const t of turns('sending')) if (!V.stopped.has(t.id)) V.stopped.set(t.id, Date.now());
    try { const d = await client().post('sessions/' + enc(V.sid) + '/stop', {}, { rid: false }); if (V?.session?.id === d.session.id) V.session = d.session; paintTurns(); } catch (e) { app.toast?.(words(e), 'bad'); }
    paintSend(); soonTurns();
  }
  sendB.addEventListener('click', () => (sendB.classList.contains('stop') ? stop() : send()));
  input.addEventListener('input', () => { grow(); paintSend(); atMenu(); tellUser(''); host.changed(); });
  let blurT = 0;
  input.addEventListener('blur', () => { blurT = setTimeout(closeAt, 120); });
  input.addEventListener('focus', () => clearTimeout(blurT));
  input.addEventListener('paste', e => { const f = pasted(e); if (f.length) { e.preventDefault(); addFiles(f); } });
  main.querySelector('.cw-attach').addEventListener('click', () => main.querySelector('.cw-file').click());
  main.querySelector('.cw-file').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
  function addFiles(files) { if (files.length && !input.disabled) { tellUser(''); tray.add(files); } }
  input.addEventListener('keydown', e => {
    if (voice.dictating) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); voice.finishDictation(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); voice.cancelDictation(); return; }
    }
    if (e.key === 'ArrowUp' && !input.value && !tray.any && menu.hidden) { const last = [...V.messages.values()].filter(m => m.author_kind === 'human').sort((a, b) => b.seq - a.seq)[0]; if (last) { e.preventDefault(); writeAgain(last); return; } }
    if (!menu.hidden) {
      const items = [...menu.children], i = items.findIndex(b => b.getAttribute('aria-selected') === 'true');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); choose((i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && items[i]) { e.preventDefault(); insert(items[i].dataset.name); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAt(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  // (some phone keyboards send no Enter key, only the new line it would write)
  input.addEventListener('beforeinput', e => { if (e.inputType === 'insertLineBreak' && touch() && !e.isComposing && !voice.dictating) { e.preventDefault(); setTimeout(send, 0); } });
  main.querySelector('.cg-at-btn').addEventListener('click', () => { const c = input.selectionStart; input.setRangeText((c && !/\s/.test(input.value[c - 1]) ? ' ' : '') + '@', c, input.selectionEnd, 'end'); input.focus(); atMenu(); paintSend(); });
  function atMenu() {
    const hit = /(?:^|\s)@([^@\n]{0,40})$/.exec(input.value.slice(0, input.selectionStart)), q = hit ? hit[1].toLocaleLowerCase() : null;
    const found = q === null ? [] : (group()?.members || []).filter(m => m.why !== 'not_invited' && m.name.toLocaleLowerCase().startsWith(q));
    if (!found.length || (found.length === 1 && found[0].name.toLocaleLowerCase() === q)) { if (found.length) V.meant.set(found[0].agent, true); closeAt(); return; }
    menu.innerHTML = found.map((m, i) => '<button type="button" class="cg-at-row" role="option" tabindex="-1" aria-selected="' + (i === 0) + '" data-name="' + esc(m.agent) + '">' + face(m) + '<b data-noicon>' + esc(m.name) + '</b>' + provider(m) + '</button>').join('');
    menu.hidden = false; portraits(menu);
  }
  function choose(i) { [...menu.children].forEach((b, k) => b.setAttribute('aria-selected', String(k === i))); menu.children[i].scrollIntoView({ block: 'nearest' }); }
  function closeAt() { menu.hidden = true; menu.replaceChildren(); }
  function insert(key) { const c = input.selectionStart, from = input.value.slice(0, c).lastIndexOf('@'); V.meant.set(key, true); input.setRangeText('@' + nameOf(key) + ' ', from, c, 'end'); closeAt(); grow(); paintSend(); input.focus(); }
  menu.addEventListener('pointerdown', e => { const b = e.target.closest('[data-name]'); if (b) { e.preventDefault(); insert(b.dataset.name); } });

  // ---------------------------------------------------------------- aloud
  /** Whom a spoken sentence calls by name at its start ("Homer, what do you think?"): only that one is asked. */
  function called(text) {
    const said = text.replace(/^(hey|hi|hello|okay|ok|so|and)[\s,]+/i, '').toLocaleLowerCase();
    const one = [...reachable()].sort((a, b) => b.name.length - a.name.length).find(m => m.name && said.startsWith(m.name.toLocaleLowerCase()) && /^\s*[,.:!?–-]/.test(said.slice(m.name.length)));
    return one ? [one.agent] : [];
  }
  const aloud = m => ({ id: m.id, text: m.text, agent: layerId(m.author) }), toRead = [];
  let speaking = null;
  const voice = attachVoice({
    el: main, agentId: null, agent: null, autoRead: false, get session() { return V && { id: V.sid }; },
    input: () => input, grow: () => grow(), paintSend: () => paintSend(), toast: (m, kind = '', ms = 3800, ic) => app.toast?.(m, kind, ms, ic), focus: () => { if (!touch()) input.focus(); },
    claimVoice: () => host.claimVoice(), labelGlow: lv => host.labelGlow(speaking && layerId(speaking), lv),
    // a live conversation: what is said goes to everybody, and each answer is heard in its agent's own voice (group-voice.js)
    Talk: groupTalk, members: () => reachable().map(m => ({ agent: m.agent, lid: layerId(m.agent), name: m.name })),
    say: async text => { if (!V || input.disabled) throw new Error(t('Nobody can be reached right now.')); const m = await deliver({ text, meant: called(text), spoken: true }); return !!m?.woke.length; },
    stop: () => stop(), run: () => working(), catchUp: () => { for (const L of V.live.values()) { spoken(L, 'start'); spoken(L, 'delta'); } soonTurns(); },
    speaking: agent => { speaking = agent; for (const el of main.querySelectorAll('[data-face]')) el.classList.toggle('is-speaking', el.dataset.face === agent); },
    readDone: whole => { if (whole) setTimeout(readNext, 0); else toRead.length = 0; },
  });
  /** "Read every answer aloud" (Settings, Voice): the answers that come while this chat is open, one after another. */
  async function readNew(m) {
    if (!m.text || voice.voiceMode || voice.dictating || !await voice.readsAll()) return;
    toRead.push(m); readNext();
  }
  function readNext() {
    if (voice.readingId !== null || voice.voiceMode) return;
    const m = toRead.shift();
    if (m && V?.messages.get(m.id) === m) voice.readAloud(aloud(m)); else if (m) readNext();
  }
  tray = new FileTray(main.querySelector('.cw-files'), { toast: (text, kind) => app.toast?.(text, kind), changed: () => {
    paintSend(); paintLacks(); if (V) host.changed();
    if (inLibrary && tray?.files.some(f => f.status === 'ok' && !lib?.list.some(x => x.id === f.id))) loadLibrary();
  } });

  // ---------------------------------------------------------------- the view
  const rail = new Rail(box, main, { onJump: () => { if (V) V.stick = false; } });
  function bottom(smooth = false) { if (V?.stick) box.scrollTo({ top: V.messages.size || V.sending ? box.scrollHeight : 0, behavior: smooth ? 'smooth' : 'auto' }); }
  box.addEventListener('scroll', () => { if (V) { V.stick = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR; down.classList.toggle('hidden', V.stick); } }, { passive: true });
  down.addEventListener('click', () => { V.stick = true; bottom(true); });
  function paint() { paintBar(); paintSide(); paintThread(); paintTurns(); paintFoot(); }
  /** Another language: everything this file put together is drawn again (the page itself changes the fixed texts). */
  const offLanguage = onLanguage(() => {
    for (const el of [bar, list, before, after]) el._h = null;
    for (const el of thread.children) el._sig = null;
    if (V) { paint(); host.head(); }
  });

  return {
    show, close, frame, fresh, paint, bottom, addFiles,
    get key() { return V?.key || null; },
    get sid() { return V?.sid || null; },
    group,
    focus: () => { if (!touch()) input.focus(); },
    search: () => find.focus(),
    idle: () => !input.value.trim() && !tray.any && !V?.sending && !voice.voiceMode && !voice.dictating,
    get voiceMode() { return voice.voiceMode; },
    get voiceBusy() { return voice.voiceMode || voice.dictating || voice.readingId != null; },
    voiceOff: () => voice.reset(),
    /** Whose answer this is, while it is written (a part of its row). */
    liveRun: el => V?.live.get(el.closest('.cg-now')?.dataset.turn) || null,
    draft: () => input.value,
    /** What the window's header and its button say. */
    head() {
      const g = group(), now = turns('sending'), wait = now.length || turns('queued').some(t => !t.held && !t.error), asks = now.filter(t => V.live.has(t.id) && host.waitingOn(V.live.get(t.id)));
      const who = list => ({ names: names(list.map(x => nameOf(x.agent))) });
      const status = !g ? '' : asks.length ? t(asks.length === 1 ? '{names} needs your answer' : '{names} need your answer', who(asks)) : now.length ? t(now.length === 1 ? '{names} is writing' : '{names} are writing', who(now)) : t('Group chat') + ' · ' + agents(g.members.length);
      return { emoji: g?.emoji || '🏢', name: g?.name || t('Group chat'), title: V?.session?.title || '', status, working: !!wait, waiting: !!asks.length || turns().some(t => t.state === 'failed' || t.state === 'uncertain') || !!V?.session?.paused };
    },
  };
}
