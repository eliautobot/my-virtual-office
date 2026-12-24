// A live conversation with a group chat (app/provider-layer/client/js/ui/group-voice.js): who is heard, in which order, when it
// listens again, and what a tap does. The ear and the sound are stand-ins; no page, no server, no microphone.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const asked = [], options = {};
globalThis.window = globalThis;
globalThis.document = { hidden: false };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.speechSynthesis = { getVoices: () => [], addEventListener() {} };
globalThis.addEventListener ??= () => {};
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
let speech = () => new Response(new Uint8Array(8), { status: 200, headers: { 'content-type': 'audio/wav' } });
globalThis.fetch = async (url, init) => {
  const at = new URL(url, 'http://office.test');
  if (at.pathname === '/api/voice/options') return Response.json(options[at.searchParams.get('agent')] || { speak: { source: 'installation', service: { id: 1 }, voice: 'v' + at.searchParams.get('agent') } });
  if (at.pathname === '/api/voice/speak') { const body = JSON.parse(init.body); asked.push(body); return speech(body); }
  throw new Error('unexpected ' + url);
};
const { groupTalk, voicesOf } = await import('../app/provider-layer/client/js/ui/group-voice.js');
const tick = () => new Promise(done => setTimeout(done, 5));

/** chat-voice.js's Conversation, as far as a group's uses it: a queue that plays when the test says so. */
class Base {
  constructor(host, ui, onEnd) {
    Object.assign(this, { host, ui, onEnd, on: false, state: 'starting', muted: false, turn: null, failures: 0, told: new Set(), abort: new AbortController(), player: { agent: null }, said: [] });
    const self = this;
    this.queue = { items: [], playing: null, get waiting() { return this.items.length; }, get idle() { return !this.playing && !this.items.length; },
      add(promise, info) { this.items.push({ promise, info }); this.next(); },
      async next() { if (this.playing || !this.items.length) return; const it = this.playing = this.items.shift(), v = await it.promise; if (this.playing !== it) return; if (!v) { this.playing = null; if (this.items.length) this.next(); else self.maybeDone(); return; } self.said.push(it.info.part.name + ': ' + it.info.text); this.onPlay(it.info); },
      done() { this.playing = null; if (this.items.length) this.next(); else self.maybeDone(); }, stop() { this.items = []; this.playing = null; } };
  }
  modes() { return { listen: 'server', speak: 'server', language: '' }; }
  plain(text) { return text; }
  build() { this.on = true; } wake() {} pause() { this.state = 'paused'; } updateBarge() {} stopEars() {}
  set(state, sub = '') { this.state = state; this.sub = sub; }
  note(text) { this.said.push('(' + text + ')'); } noteOnce(key, text) { if (!this.told.has(key)) { this.told.add(key); this.note(text); } }
  listen() { this.state = 'listening'; }
  end() { this.on = false; this.onEnd?.(); }
}
async function talk({ members = [['ada', 1], ['ben', 2]], woke = true, running = false } = {}) {
  asked.length = 0;
  const host = { sent: [], stops: 0, speaker: null, members: () => members.map(([agent, lid]) => ({ agent, lid, name: agent[0].toUpperCase() + agent.slice(1) })), say: async text => { host.sent.push(text); return woke; }, stop() { host.stops++; }, run: () => running, speaking(agent) { host.speaker = agent; } };
  const t = new (groupTalk(Base))(host, { pill: {} }, () => {});
  await t.start();
  const R = (agent, text = '') => ({ id: 'turn-' + agent, agent, name: agent, text });
  return { t, host, R, async drain() { for (let i = 0; i < 40; i++) { await tick(); if (t.queue.playing) t.queue.done(); else if (t.queue.idle) break; } } };
}

test('everybody is heard in turn, each while it is written, and it listens again when all are done', async () => {
  const { t, host, R, drain } = await talk();
  assert.equal(t.state, 'listening');
  await t.ask('How is it going?');
  assert.deepEqual(host.sent, ['How is it going?']);
  t.onRun('start', R('ada'));
  t.onRun('delta', R('ada', 'All is well. I am still writing'));
  await tick();
  assert.deepEqual([t.state, t.sub, host.speaker, t.player.agent], ['speaking', 'Ada · tap to interrupt', 'ada', 1]);
  // Ben is quick: he waits until Ada has finished
  t.onRun('start', R('ben')); t.onRun('end', R('ben'), { text: 'Fine here too.' });
  await drain();
  assert.deepEqual(t.said, ['Ada: All is well.']);
  assert.equal(t.state, 'thinking');
  t.onRun('end', R('ada'), { text: 'All is well. I am still writing this.' });
  t.onRun('round-end');
  await drain();
  assert.deepEqual(t.said, ['Ada: All is well.', 'Ada: I am still writing this.', 'Ben: Fine here too.']);
  assert.deepEqual([t.state, host.speaker], ['listening', null]);
  assert.deepEqual(asked.map(x => x.agent), [1, 1, 2]);
});

test('nobody has anything to add, or nobody is told: it listens again at once', async () => {
  const a = await talk();
  await a.t.ask('Hm'); a.t.onRun('start', a.R('ada')); a.t.onRun('end', a.R('ada'), { text: '' });
  assert.equal(a.t.state, 'thinking', 'Ben may still answer');
  a.t.onRun('round-end');
  assert.deepEqual([a.t.state, a.t.said], ['listening', []]);
  const b = await talk({ woke: false });
  await b.t.ask('Hm');
  assert.equal(b.t.state, 'listening');
});

test('a tap is silence: the round stops and it listens', async () => {
  const { t, host, R, drain } = await talk({ running: true });
  await t.ask('Tell me everything');
  t.onRun('start', R('ada')); t.onRun('delta', R('ada', 'One. Two. Three and more. '));
  await tick();
  assert.equal(t.state, 'speaking');
  t.interrupt();
  assert.deepEqual([t.state, host.stops, host.speaker, t.queue.idle], ['listening', 1, null, true]);
  t.onRun('end', R('ada'), { text: 'One. Two. Three and more. Four.' });
  await drain();
  assert.equal(t.state, 'listening', 'what comes late stays silent');
});

test('one that could not answer is named, and the others go on', async () => {
  const { t, R, drain } = await talk();
  await t.ask('Well?');
  t.onRun('start', R('ada')); t.onRun('end', R('ada'), { text: '', error: 'It is out of credit.' });
  t.onRun('start', R('ben')); t.onRun('end', R('ben'), { text: 'I can.' }); t.onRun('round-end');
  await drain();
  assert.deepEqual(t.said, ['(Ada could not answer. It is out of credit.)', 'Ben: I can.']);
  assert.equal(t.state, 'listening');
});

test('an agent that begins by itself is heard, but never talks into the person', async () => {
  const { t, R, drain } = await talk();
  t.state = 'heard';
  t.onRun('start', R('ada')); t.onRun('delta', R('ada', 'By the way. '));
  assert.equal(t.turn, null);
  t.state = 'listening';
  t.onRun('start', R('ben')); t.onRun('end', R('ben'), { text: 'One more thing.' }); t.onRun('round-end');
  await drain();
  assert.deepEqual(t.said, ['Ben: One more thing.']);
});

test('agents with the same voice say their name first', async () => {
  options[8] = options[9] = { speak: { source: 'installation', service: { id: 1 }, voice: 'same' } };
  const voices = await voicesOf([{ agent: 'ada', lid: 8, name: 'Ada' }, { agent: 'ben', lid: 9, name: 'Ben' }, { agent: 'cy', lid: 10, name: 'Cy' }]);
  assert.deepEqual([...voices.values()].map(v => v.says), ['Ada. ', 'Ben. ', '']);
});
