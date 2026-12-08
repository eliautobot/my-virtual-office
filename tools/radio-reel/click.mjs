// A drum click for the review reels: a 16-bit mono WAV whose beats fall exactly where the reel's dancers hit theirs.
//   clickTrack([{ dur, bpm, first, style }]) -> Buffer
//   dur: seconds; bpm: tempo (null = silence); first: seconds from the segment start to its first beat (default 0);
//   style: 'mellow' (soft kick on 1 and 3, rim on 2 and 4), 'rock' (kick 1/3, snare 2/4, eighth hats),
//          anything else (four-on-the-floor kick with an off-beat hat).
const SR = 44100;

function kick(buf, at, gain) {
  const n = Math.floor(0.28 * SR);
  for (let i = 0; i < n && at + i < buf.length; i++) {
    const t = i / SR, f = 48 + 110 * Math.exp(-t * 32);
    const ph = 2 * Math.PI * (48 * t + (110 / 32) * (1 - Math.exp(-t * 32)));
    buf[at + i] += gain * Math.sin(ph) * Math.exp(-t * 9) * (f > 0 ? 1 : 0);
  }
}
function noise(buf, at, gain, len, decay, seed) {
  let s = seed | 0 || 1;
  const n = Math.floor(len * SR);
  for (let i = 0; i < n && at + i < buf.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const r = (s / 0x7fffffff) * 2 - 1, t = i / SR;
    buf[at + i] += gain * r * Math.exp(-t * decay);
  }
}
function snare(buf, at, gain) {
  noise(buf, at, gain * 0.7, 0.18, 22, at);
  const n = Math.floor(0.12 * SR);
  for (let i = 0; i < n && at + i < buf.length; i++) { const t = i / SR; buf[at + i] += gain * 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30); }
}
function hat(buf, at, gain) {
  // a crude high-passed burst: noise minus its own short average
  const n = Math.floor(0.05 * SR);
  let s = (at * 7 + 3) | 1, prev = 0;
  for (let i = 0; i < n && at + i < buf.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const r = (s / 0x7fffffff) * 2 - 1, hp = r - prev; prev = r;
    buf[at + i] += gain * 0.5 * hp * Math.exp(-(i / SR) * 70);
  }
}

export function clickTrack(segments) {
  const total = segments.reduce((s, g) => s + g.dur, 0);
  const buf = new Float32Array(Math.ceil(total * SR) + SR);
  let t0 = 0;
  for (const g of segments) {
    if (g.bpm) {
      const period = 60 / g.bpm;
      let k = 0;
      for (let tb = g.first || 0; tb < g.dur - 1e-6; tb += period / 2, k++) {
        const at = Math.round((t0 + tb) * SR), onBeat = k % 2 === 0, beat = Math.floor(k / 2) % 4;
        const lv = g.level != null ? g.level : 1;
        if (g.style === 'mellow') {
          if (onBeat && (beat === 0 || beat === 2)) kick(buf, at, 0.45 * lv);
          if (onBeat && (beat === 1 || beat === 3)) noise(buf, at, 0.12 * lv, 0.04, 90, at);
        } else if (g.style === 'rock') {
          if (onBeat && (beat === 0 || beat === 2)) kick(buf, at, 0.7 * lv);
          if (onBeat && (beat === 1 || beat === 3)) snare(buf, at, 0.6 * lv);
          hat(buf, at, 0.28 * lv);
        } else {
          if (onBeat) kick(buf, at, 0.75 * lv);
          else hat(buf, at, 0.35 * lv);
          if (onBeat && (beat === 1 || beat === 3)) noise(buf, at, 0.18 * lv, 0.08, 40, at + 9);
        }
      }
    }
    t0 += g.dur;
  }
  const n = Math.ceil(total * SR);
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Math.tanh(buf[i]) * 30000))), 44 + i * 2);
  return out;
}
