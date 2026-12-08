// Settings → Sound: the agents' voices have two volumes of their own — Office voices (agents speaking around the office,
// office-ambient.js) and Chat window voice (the chat window's Read aloud and voice mode, chat-voice.js) — each times
// General volume (0 with Mute). Checked on a fake Web Audio graph: where each Player's sound goes out, at what level,
// that a slider moved changes it at once, and the browser's own voice (speechSynthesis) at the same levels.
//   node --test tests/test_pl_voice_volumes.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const prefs = { master: 100, mute: false, officeVoices: 100, chatVoice: 100 };
const listeners = new Map();
class Node { constructor(kind) { this.kind = kind; this.to = []; this.links = []; } connect(n) { this.to.push(n); this.links.push(n); return n; } disconnect() { this.to = []; } }
class Gain extends Node { constructor() { super('gain'); this.gain = { value: 1, setTargetAtTime: v => { this.gain.value = v; } }; } }
class Ctx {
  constructor() { this.state = 'running'; this.currentTime = 0; this.destination = new Node('destination'); this.gains = []; }
  createGain() { const g = new Gain(); this.gains.push(g); return g; }
  createAnalyser() { const a = new Node('analyser'); a.fftSize = 512; a.getFloatTimeDomainData = () => {}; return a; }
  createStereoPanner() { const p = new Node('pan'); p.pan = { setTargetAtTime() {} }; return p; }
  createBufferSource() { const s = new Node('source'); s.start = () => setTimeout(() => s.onended?.(), 5); s.stop = () => {}; return s; }
  createBuffer() { return {}; }
  decodeAudioData(buf, ok) { ok({ duration: 0.1 }); }
  resume() { return Promise.resolve(); }
}
let ctx = null;
const spoken = [];
globalThis.window = {
  AudioContext: function () { ctx = new Ctx(); return ctx; },
  VOSound: { master: () => (prefs.mute ? 0 : prefs.master / 100), voices: k => (k === 'office' ? prefs.officeVoices : prefs.chatVoice) / 100 },
  addEventListener: (t, f) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(f); },
  removeEventListener: (t, f) => listeners.get(t)?.delete(f),
  dispatchEvent: e => { for (const f of listeners.get(e.type) || []) f(e); },
};
globalThis.speechSynthesis = window.speechSynthesis = { speak: u => { spoken.push(u); setTimeout(() => u.onend?.(), 1); }, cancel() {}, getVoices: () => [] };
globalThis.SpeechSynthesisUtterance = window.SpeechSynthesisUtterance = function (text) { this.text = text; };
const changed = () => window.dispatchEvent({ type: 'vo:office-volume' });

const { Player, voiceLevel, audioCtx, browserSay } = await import('../app/provider-layer/client/js/ui/voice.js');
/** The gain node a Player's sound reaches (walking source → … → an out channel). */
function outOf(node) { let n = node; for (let i = 0; i < 8 && n; i++) { if (n.out) return n; n = n.links[0]; } return null; }

test('each voice follows its own slider times General volume, Mute silences both', () => {
  Object.assign(prefs, { master: 80, officeVoices: 50, chatVoice: 25, mute: false });
  assert.equal(voiceLevel('office'), 0.4);
  assert.equal(voiceLevel('chat'), 0.2);
  assert.equal(voiceLevel(), 0.2, 'the chat window voice is the default');
  prefs.mute = true;
  assert.equal(voiceLevel('office') + voiceLevel('chat'), 0);
  Object.assign(prefs, { master: 100, officeVoices: 100, chatVoice: 100, mute: false });
});

test('an office voice and a chat voice go out through their own channel, at their own level', async () => {
  Object.assign(prefs, { master: 100, officeVoices: 30, chatVoice: 90 });
  const c = audioCtx();
  assert.ok(c === ctx);
  const outs = ctx.gains.slice(0, 2);
  for (const g of outs) { g.out = true; assert.equal(g.to[0], ctx.destination, 'each channel goes to the speakers'); }
  const seen = [];
  const orig = ctx.createBufferSource.bind(ctx);
  ctx.createBufferSource = () => { const s = orig(); seen.push(s); return s; };
  await new Player('ada', { kind: 'office' }).play({ audio: new ArrayBuffer(8), spatial: { gain: 0.5, pan: 0.2 } });
  await new Player('ada').play({ audio: new ArrayBuffer(8) });
  const officeOut = outOf(seen[0]), chatOut = outOf(seen[1]);
  assert.ok(officeOut && chatOut && officeOut !== chatOut, 'two different channels');
  assert.equal(officeOut.gain.value, 0.3, 'office voices at 30%');
  assert.equal(chatOut.gain.value, 0.9, 'chat window voice at 90%');
  // a slider moved: both channels follow at once, without a new sound
  Object.assign(prefs, { officeVoices: 0, chatVoice: 60, master: 50 });
  changed();
  assert.equal(officeOut.gain.value, 0);
  assert.equal(chatOut.gain.value, 0.3);
  Object.assign(prefs, { master: 100, officeVoices: 100, chatVoice: 100 });
  changed();
});

test("the browser's own voice speaks at the same levels, and stops when its slider goes to 0", async () => {
  Object.assign(prefs, { master: 100, officeVoices: 40, chatVoice: 70 });
  spoken.length = 0;
  await browserSay('Hello there.', { kind: 'office', spatial: { gain: 0.5 } });
  await browserSay('Hi.', {});
  assert.equal(spoken[0].volume, 0.2, 'office: 40% × its distance (0.5)');
  assert.equal(spoken[1].volume, 0.7, 'chat window: 70%');
  prefs.officeVoices = 0;
  spoken.length = 0;
  assert.equal(await browserSay('Not heard.', { kind: 'office' }), true);
  assert.equal(spoken.length, 0, 'at 0 nothing is said');
  Object.assign(prefs, { officeVoices: 100, chatVoice: 100 });
});
