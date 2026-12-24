// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A live conversation with a group chat: chat-voice.js's own (the ear, the pauses, the status, the glow), for several
// voices. What the person says goes to the group; whoever answers is heard in its own voice, one after another in the order
// of the chat, each spoken while it is still being written and the next already thinks. When everybody is done and said, it
// listens again. A tap stops the voice and the round. Agents that would sound alike say their name first.
import { TurnSpeech, takeUnits } from './voice-core.js';
import { can, options, speak } from './voice.js';
import { said, t } from '../core/i18n.js';

/** Who sounds how: Map(agent -> { agent, lid, name, speak: 'server' | 'browser', browserVoice, language, rate, says }). says: the
 *  name an agent begins with, because another one here has the same voice. members: [{ agent, lid, name }]. */
export async function voicesOf(members) {
  const out = new Map(), heard = new Map();
  await Promise.all(members.map(async m => {
    let o = null;
    try { o = await options(m.lid); } catch { /* the server says on the first call */ }
    const s = o?.speak || {}, browser = s.source === 'browser';
    const v = { ...m, speak: browser ? (can.synth() ? 'browser' : 'none') : 'server', browserVoice: s.browserVoice || o?.prefs?.browserVoice || '', language: o?.listen?.language || o?.prefs?.listen?.language || '', rate: Number(s.speed) || 1, says: '' };
    v.sound = browser ? 'browser:' + v.browserVoice : (s.service?.id ?? s.service?.label ?? s.source ?? '') + ':' + (s.voice || '');
    out.set(m.agent, v);
    heard.set(v.sound, (heard.get(v.sound) || 0) + 1);
  }));
  for (const v of out.values()) if (heard.get(v.sound) > 1) v.says = v.name + '. ';
  return out;
}

/** Base: chat-voice.js's Conversation. The host is the group's (group-chat.js): members(), say(text) -> whether somebody answers,
 *  stop(), run() (somebody is at it), speaking(agent | null). Its events come through onRun(type, { id, agent, text }, info): start,
 *  delta, boundary and end of one agent's turn; round (the person wrote instead of speaking), round-end (nobody is left to answer). */
export const groupTalk = Base => class GroupTalk extends Base {
  constructor(host, ui, onEnd) {
    super(host, ui, onEnd);
    this.voices = new Map();
    this.queue.onPlay = info => {
      if (!this.turn || info.turn !== this.turn.n) return;
      this.player.agent = info.part.lid;                    // (its name at its desk glows)
      this.host.speaking(info.part.agent);
      this.set('speaking', t('{name} · tap to interrupt', { name: info.part.name }));
      this.pump();
    };
  }
  src() {
    const m = this.m, ear = m.listen === 'browser' ? t('the browser') : m.o?.listen?.service?.label || t('the voice service');
    this.ui.pill.title = t('Talk: they answer when you pause (a tap sends at once), one after another, each in its own voice · hears with {service}', { service: ear });
  }
  async start() {
    this.build(); this.set('starting'); this.wake();
    const [m, voices] = await Promise.all([this.modes(null), voicesOf(this.host.members())]);
    if (!this.on) return;
    this.voices = voices;
    this.m = { ...m, speak: [...voices.values()].every(v => v.speak === 'none') && voices.size ? 'none' : m.speak };
    if (document.hidden || this.muted) return this.pause();
    this.src();
    if (!this.m.listen) { this.note('This browser can\'t listen. Use Chrome, Edge or Safari, or add a voice service in Settings → Voice.'); this.set('paused', t('Type in the chat instead')); return; }
    if (this.m.speak === 'none') this.note('This browser can\'t speak: the answers are shown in the chat.');
    // (somebody is answering already: heard first)
    if (this.host.run()) { this.newTurn(); this.set('thinking'); this.host.catchUp?.(); return; }
    this.listen();
  }
  newTurn() {
    this.queue.stop(); this.abort.abort(); this.abort = new AbortController();
    this.turn = { n: (this.count = (this.count || 0) + 1), parts: [], fetching: 0, open: true };
    return this.turn;
  }
  async ask(text) {
    this.set('thinking');
    const T = this.newTurn(); this.updateBarge();
    try { if (!await this.host.say(text) && T === this.turn) { T.open = false; this.maybeDone(); } }
    catch (e) { if (T === this.turn) { this.turn = null; this.note(e.message); this.pause(); } }
  }
  /** One agent's turn in this round. */
  part(R) {
    let p = this.turn.parts.find(x => x.id === R.id);
    if (!p) {
      const v = this.voices.get(R.agent) || { agent: R.agent, lid: null, name: R.name || '', speak: 'browser', says: '' };
      this.turn.parts.push(p = { ...v, id: R.id, seg: new TurnSpeech(), units: [], first: true, ended: false });
    }
    return p;
  }
  onRun(type, R, info = {}) {
    if (!this.on || !this.m) return;
    if (type === 'round-end') { if (this.turn) { this.turn.open = false; for (const p of this.turn.parts) p.ended = true; this.pump(); } return; }
    if (type === 'round' || (type === 'start' && !this.turn)) {
      // (somebody who starts by itself, a late answer for one, never talks into what the person is saying)
      if (type === 'start' && ['heard', 'hearing'].includes(this.state)) return;
      this.stopEars(true); this.newTurn(); this.set('thinking');
      if (type === 'round') return;
    }
    if (!this.turn) return;
    const p = this.part(R);
    if (p.ended) return;
    if (type === 'delta' || type === 'boundary') this.say(p, R.text, type === 'boundary');
    else if (type === 'end') { if (info.error) this.note(t('{name} could not answer.', { name: p.name }) + ' ' + said(info.error)); this.say(p, info.text || '', true); p.ended = true; this.pump(); }
  }
  say(p, text, final) {
    if (!text) return;                          // (somebody without anything to add is not announced)
    p.units.push(...p.seg.feed(p.says + text, final));
    this.pump();
  }
  /** Asks for the next pieces' speech, in the order of the turns: nobody is heard before the one ahead has finished. */
  pump() {
    const T = this.turn;
    if (!T) return;
    for (const p of T.parts) {
      while (p.units.length && T.fetching < 2 && this.queue.waiting < 3) {
        const text = takeUnits(p.units, { first: p.first });
        p.first = false; T.fetching++;
        this.queue.add(this.speech(text, p).finally(() => { T.fetching--; if (this.turn === T) this.pump(); }), { turn: T.n, text, part: p });
      }
      if (p.units.length || !p.ended) break;
    }
    this.maybeDone();
  }
  async speech(text, p) {
    const own = { browserVoice: p.browserVoice, lang: p.language || this.m.language, rate: p.rate };
    if (p.speak === 'none') return null;
    if (p.speak === 'forced' || p.lid == null) return can.synth() ? { text: this.plain(text), ...own } : null;
    try {
      const r = await speak({ agent: p.lid, text }, this.abort.signal);
      if (r.browser) {
        if (r.reason && r.reason !== 'choice' && r.reason !== 'none') this.noteOnce('speak:' + r.reason, r.note);
        return can.synth() ? { text: r.text, ...own, browserVoice: r.browserVoice || own.browserVoice, rate: r.rate || own.rate } : null;
      }
      this.failures = 0;
      return r;
    } catch (e) {
      if (e.name === 'AbortError') return null;
      // (a busy or failing voice service: this piece in the browser's voice; after two in a row, the rest too)
      if (++this.failures >= 2) for (const v of [...this.voices.values(), ...(this.turn?.parts || [])]) if (v.speak === 'server') v.speak = can.synth() ? 'forced' : 'none';
      this.noteOnce('speak:fail', said(e.message) + '. ' + t('The browser\'s voice carries on.'));
      return can.synth() ? { text: this.plain(text), ...own } : null;
    }
  }
  maybeDone() {
    const T = this.turn;
    if (!T) return;
    if (T.open || T.fetching || !this.queue.idle || T.parts.some(p => p.units.length || !p.ended)) {
      if (this.queue.idle && this.state === 'speaking') { this.host.speaking(null); this.set('thinking'); }     // (the next one is still writing)
      return;
    }
    this.turn = null; this.host.speaking(null);
    if (this.on) this.listen();
  }
  /** A tap while they think or speak: quiet, nobody else answers, and it listens. */
  interrupt() {
    this.queue.stop(); this.abort.abort(); this.abort = new AbortController();
    this.turn = null; this.host.speaking(null);
    if (this.host.run()) this.host.stop();
    this.listen();
  }
  end() { if (this.on) this.host.speaking(null); super.end(); }
};
