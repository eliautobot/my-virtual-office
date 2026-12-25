/* The dance moves (v0.16): one rig per move and beat, drawn by the classic office (projected to its front, side and
   back views) and by the 3D office (bones) from the same numbers.

   A move is a function of the beat: frame(t, A) with t = beats into the move's cycle (0 <= t < beats) and
   A = { amp 0..1 (how big: the music's intensity and the dancer's energy), sx (shoulder half width, 12 or 10),
   seated }. It returns a rig in the dancer's own space (world px, the classic camera's scale):
     x = to the image right when the dancer faces you (its left hand side), y = forward (toward you), z = up;
     root [x, y, z]    the whole body (a jump lifts z; the moonwalk slides)
     turn              extra turn in whole turns (+0.25 = a quarter turn, the next view clockwise: front -> left)
     pelvis [x, y, z]  the hips over the feet (a bounce dips z, a hip sway moves x); the legs bend to reach the feet
     chest [x, y, z]   the upper body on the hips (a lean, a shimmy); twist = the shoulders' turn (whole turns)
     head [x, y, z]    the head on the shoulders (a nod)
     l, r              the arms (l = the image-left arm when facing you): h = the hand from its shoulder
                       [out, forward, up], pole = where the elbow points, hand = 'open' | 'fist' | 'point' | 'snap' | null,
                       behind = the arm passes behind the body (drawn before it); null = the arm as it is (seated: on
                       the lap or the desk)
     fl, fr            the feet in root space [x, y, z] (z 0 = on the floor), toe = -1 (on the toes, heel up) | 0 | 1
                       (heel down, toes up); null = the legs as they are (seated)
   Arms and legs are two-bone chains (ARM_U/ARM_F, LEG_U/LEG_L), solved here (ik), so the classic and the 3D look agree.
   Arm targets express the intent of a gesture. Fit them beside the head before solving;
   raising a hand must not change the length of either bone.

   window.VORadioMoves / module.exports. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VORadioMoves = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ARM_U = 6.5, ARM_F = 6.5, LEG_U = 5.2, LEG_L = 5.2;
  var SHOULDER_Z = 24, HIP_Z = 10, HIP_X = 4.5;
  var PI = Math.PI, TAU = PI * 2;

  // ---------------------------------------------------------------- beat shapes
  function frac(t) { return t - Math.floor(t); }
  /** 1 just on the beat, easing out over the beat: a hit (a nod, a dip) that lands with the music. */
  function hit(t) { var f = frac(t + 0.1); return f < 0.15 ? f / 0.15 : f < 0.7 ? 1 - (f - 0.15) / 0.55 : 0; }
  /** 0 on the beat, 1 between: a smooth rise and fall (a jump's height, peaking on the off-beat). */
  function air(t) { var f = frac(t); return Math.sin(f * PI); }
  /** Down on the beat: 1 on the beat, 0 on the off-beat (a bounce). */
  function dip(t) { return 0.5 + 0.5 * Math.cos(frac(t) * TAU); }
  /** Side to side over n beats (sin). */
  function sway(t, n) { return Math.sin(t / n * TAU); }
  /** A held pose that snaps on the beat (robot): the whole beat's index, a tiny settle after the snap. */
  function step(t) { return Math.floor(t + 0.02); }
  function ease(k) { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function L3(a, b, k) { return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]; }

  // ---------------------------------------------------------------- the rig
  var HANG = [0.5, 0.5, -12];
  function arm(h, pole, hand, behind) { return { h: h, pole: pole || [0, -1, -0.4], hand: hand || null, behind: !!behind }; }
  function base() {
    return {
      root: [0, 0, 0], turn: 0, pelvis: [0, 0, 0], chest: [0, 0, 0], twist: 0, head: [0, 0, 0],
      l: arm(HANG, [0.2, -1, 0]), r: arm(HANG, [0.2, -1, 0]),
      fl: { f: [-HIP_X, 0.5, 0], toe: 0 }, fr: { f: [HIP_X, 0.5, 0], toe: 0 },
      face: null
    };
  }
  // The high gestures were authored for an exaggerated overhead reach (up to 23).
  // Compress that range, rather than clamping it flat: the beat still lifts the
  // wrist. Ease out beside the hair as it rises, without a pop at the temple.
  function armTarget(h, sx, behind) {
    if (behind || h[2] <= 2) return h;
    var clear = (20 - sx) * ease((h[2] - 2) / 7);
    var up = h[2] <= 6 ? h[2] : 6 + (h[2] - 6) * 0.4;
    return [Math.max(h[0], clear), h[1], up];
  }
  // A hand at the brow has to get round the big head: this arm alone is a little longer (most of it points at the viewer).
  var ARM_NEAR = 9;
  // The shoulder goes up with a raised hand: more reach, the bones keep their length.
  function shrug(h, behind) { return behind || h[2] <= 2 ? 0 : 2 * ease((h[2] - 2) / 8); }
  // Common arm poses (hand from the shoulder: out, forward, up)
  var POSE = {
    bent: function (k, up) { return arm([2, 4 + (k || 0), -5 + (up || 0)], [0.6, -1, -1], 'fist'); },     // elbows at the sides, fists up in front
    hips: function () { return arm([-1.5, -0.5, -10.5], [1, 0.2, 0], 'fist'); },                          // hand on the hip, elbow out
    up: function (o) { return arm([3 + (o || 0), 0.5, 23], [1, 0, 0.2], 'open'); },                       // straight up, beside the head
    v: function (o) { return arm([8 + (o || 0), 1, 21], [1, 0, -0.2], 'open'); }                          // a high V
  };

  // ---------------------------------------------------------------- the moves
  // tier: 1 subtle .. 4 big / silly; styles: where it fits ('any' = everywhere); seated: 'yes' | 'no' | 'only';
  // still: allowed in Calm mode / reduced motion (subtle); silly: needs a dancer with a sense of humour (silly >= 3);
  // special: only asked for by name (the drop's jump, the working nod); beats: the cycle.
  var MOVES = [];
  function def(id, label, o, frame) { o.id = id; o.label = label; o.frame = frame; MOVES.push(o); }

  // 1. head nod: the head down on every beat, a deeper one on the one
  def('headnod', 'Head nod', { tier: 1, styles: ['any'], seated: 'yes', still: true, beats: 4, weight: 1.2 }, function (t, A) {
    var r = base(), k = hit(t) * (Math.floor(t) % 4 === 0 ? 1.25 : 1) * (0.6 + 0.6 * A.amp);
    r.head = [0, 0.8 * k, -1.6 * k]; r.chest = [0, 0.3 * k, -0.4 * k];
    if (A.seated) { r.l = null; r.r = null; }
    return r;
  });
  // 2. sway: the upper body from side to side over two beats, the arms loose
  def('sway', 'Sway', { tier: 1, styles: ['mellow', 'groove', 'latin', 'other'], seated: 'yes', still: true, beats: 4, weight: 1.2 }, function (t, A) {
    var r = base(), s = sway(t, 4) * (1.2 + 1.4 * A.amp);
    r.chest = [s, 0, -0.3 * Math.abs(s)]; r.head = [s * 0.5, 0, -0.5 * hit(t)]; r.pelvis = [-s * 0.35, 0, 0];
    r.l = arm([0.5 + Math.max(0, -s) * 0.8, 1.5, -11.5], [0.2, -1, 0]); r.r = arm([0.5 + Math.max(0, s) * 0.8, 1.5, -11.5], [0.2, -1, 0]);
    if (A.seated) { r.l = null; r.r = null; }
    return r;
  });
  // 3. foot tap: the toes of one foot tap the beat, a small nod
  def('foottap', 'Foot tap', { tier: 1, styles: ['any'], seated: 'no', still: true, beats: 2, weight: 1 }, function (t, A) {
    var r = base(), k = hit(t), up = Math.max(0, 1 - k * 1.6);      // the toes up between the beats, down on them
    r.fr = { f: [HIP_X + 1, 2, 1.6 * up], toe: up > 0.25 ? 1 : 0 };
    r.pelvis = [-0.4, 0, -0.3 * k];
    r.head = [0, 0.4 * k, -0.9 * k];
    r.r = arm([1.5, 1.5, -11 + 1.2 * up], [0.2, -1, 0], 'open');   // a hand pats the thigh with it
    return r;
  });
  // 4. finger snaps on 2 and 4, forearms up, the shoulders along
  def('snaps', 'Finger snaps', { tier: 1, styles: ['mellow', 'groove', 'other', 'latin'], seated: 'yes', still: true, beats: 4, weight: 1 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 4, onR = b === 1, onL = b === 3, k = hit(t);
    var up = 0.5 + A.amp;
    r.l = arm([3 + (onL ? 1.5 * k : 0), 3, -1 + up + (onL ? 1.5 * k : 0)], [0.6, -0.6, -1], onL && k > 0.4 ? 'snap' : 'fist');
    r.r = arm([3 + (onR ? 1.5 * k : 0), 3, -1 + up + (onR ? 1.5 * k : 0)], [0.6, -0.6, -1], onR && k > 0.4 ? 'snap' : 'fist');
    var s = sway(t, 4) * 0.8;
    r.chest = [s, 0, (onL || onR) ? -0.5 * k : 0]; r.head = [s * 0.5, 0.5 * k * (onL || onR ? 1 : 0.3), -1 * k * (onL || onR ? 1 : 0.3)];
    return r;
  });
  // 5. bounce: the knees give on every beat, the arms bent and loose
  def('bounce', 'Bounce', { tier: 2, styles: ['groove', 'dance', 'latin', 'other', 'rock'], seated: 'no', beats: 2, weight: 1.4 }, function (t, A) {
    var r = base(), d = dip(t) * (1.4 + 1.6 * A.amp), s = Math.floor(t) % 2 ? 1 : -1, k = hit(t);
    r.pelvis = [0.5 * s * k, 0, -d]; r.head = [0, 0.4 * k, -1 * k]; r.chest = [0.4 * s * k, 0, 0];
    // loose fists in front of the chest, one up as the other comes down
    r.l = arm([2.5, 4, -2.5 + (s > 0 ? 2.5 : 0) * k - d * 0.4], [0.7, -0.8, -1], 'fist');
    r.r = arm([2.5, 4, -2.5 + (s < 0 ? 2.5 : 0) * k - d * 0.4], [0.7, -0.8, -1], 'fist');
    r.fl.f = [-HIP_X - 1, 0.5, 0]; r.fr.f = [HIP_X + 1, 0.5, 0];
    return r;
  });
  // 6. two-step: out, together, out the other way, together
  def('twostep', 'Two-step', { tier: 2, styles: ['groove', 'mellow', 'latin', 'other'], seated: 'no', beats: 4, weight: 1.3 }, function (t, A) {
    var r = base(), w = 4.5 + 2 * A.amp, b = Math.floor(t) % 4, f = frac(t), mv = ease(f / 0.45), up = (1 - mv) * mv * 4 * 2.6;
    var lx = -HIP_X, rx = HIP_X, lz = 0, rz = 0;
    if (b === 0) { rx = HIP_X + w * mv; rz = up; }                          // the right foot steps out
    else if (b === 1) { rx = HIP_X + w; lx = -HIP_X + w * mv; lz = up; }    // the left joins it
    else if (b === 2) { rx = HIP_X + w; lx = -HIP_X + w - w * mv; lz = up; } // the left steps back out
    else { rx = HIP_X + w - w * mv; rz = up; }                              // the right joins it
    // weight over the stepping side, settling on each beat
    var cx = (lx + rx) / 2;
    r.root = [0, 0, 0]; r.fl = { f: [lx, 0.5, lz], toe: lz > 0.3 ? -1 : 0 }; r.fr = { f: [rx, 0.5, rz], toe: rz > 0.3 ? -1 : 0 };
    r.pelvis = [cx, 0, -dip(t) * (0.8 + 0.6 * A.amp)];
    r.chest = [cx * 0.2, 0, 0]; r.head = [0, 0.3 * hit(t), -0.6 * hit(t)];
    // the arms swing with the steps, out a little to the side the body goes
    var sw = sway(t, 4) * 2.5;
    r.l = arm([2 + Math.max(0, -sw), 2, -9 + Math.abs(sw) * 0.6], [0.4, -1, 0], 'fist'); r.r = arm([2 + Math.max(0, sw), 2, -9 + Math.abs(sw) * 0.6], [0.4, -1, 0], 'fist');
    return r;
  });
  // 7. clap on 2 and 4, a bounce on every beat
  def('clap24', 'Clap on 2 & 4', { tier: 2, styles: ['groove', 'latin', 'other', 'dance', 'mellow'], seated: 'yes', beats: 2, weight: 1.1 }, function (t, A) {
    var r = base(), f = frac(t), b = Math.floor(t) % 2, sx = A.sx || 12;
    var together = b === 1 ? (f < 0.12 ? ease(f / 0.12 + 0.6) : f < 0.35 ? 1 : 1 - ease((f - 0.35) / 0.4)) : (f > 0.85 ? ease((f - 0.85) / 0.15) * 0.6 : 0);
    var apart = 4.5 * (1 - together);
    var hx = -(sx - 1.5 - apart);
    r.l = arm([hx, 4, -1.5], [0.8, -0.5, -1], 'open'); r.r = arm([hx, 4, -1.5], [0.8, -0.5, -1], 'open');
    if (!A.seated) r.pelvis = [0, 0, -dip(t) * (0.8 + 1 * A.amp)];
    r.head = [0, 0.4 * hit(t), -0.8 * hit(t)];
    return r;
  });
  // 8. hip sway: hands on the hips, the hips swing from side to side
  def('hipsway', 'Hip sway', { tier: 2, styles: ['latin', 'mellow', 'groove'], seated: 'no', beats: 2, weight: 1 }, function (t, A) {
    var r = base(), s = sway(t, 2) * (1.6 + 1.6 * A.amp);
    r.pelvis = [s, 0, -0.6 * Math.abs(s) * 0.5]; r.chest = [-s * 0.45, 0, 0]; r.head = [-s * 0.2, 0, -0.5 * hit(t)];
    r.l = POSE.hips(); r.r = POSE.hips();
    r.fl.f = [-HIP_X - 1, 0.5, 0]; r.fr.f = [HIP_X + 1, 0.5, 0];
    return r;
  });
  // 9. shimmy: the shoulders shake on every half beat, hands loose and low
  def('shimmy', 'Shimmy', { tier: 2, styles: ['groove', 'latin', 'dance'], seated: 'yes', beats: 1, weight: 1 }, function (t, A) {
    var r = base(), q = Math.floor(t * 4) % 2 ? 1 : -1, k = 1.1 + 1.1 * A.amp;
    r.chest = [q * k, 0.6, -0.4]; r.twist = q * 0.035 * k; r.head = [-q * 0.4, 0.3, 0];
    r.l = arm([6, 3, -4 + 0.8 * q], [0.5, -0.5, -1], 'open'); r.r = arm([6, 3, -4 - 0.8 * q], [0.5, -0.5, -1], 'open');
    if (!A.seated) r.pelvis = [0, 0, -1 - dip(t) * 0.8];
    return r;
  });
  // 10. body roll: a wave from the head down to the hips over two beats
  def('bodyroll', 'Body roll', { tier: 3, styles: ['groove', 'dance', 'latin'], seated: 'no', beats: 2, weight: 1 }, function (t, A) {
    var r = base(), a = t / 2 * TAU, k = 1 + A.amp;
    r.head = [0, 1.6 * k * Math.sin(a), -0.9 * k * (1 + Math.cos(a)) * 0.5];
    r.chest = [0, 1.4 * k * Math.sin(a - 0.9), -0.8 * k * (1 + Math.cos(a - 0.9)) * 0.5];
    r.pelvis = [0, 1.4 * k * Math.sin(a - 1.8), -1.2 * k * (1 + Math.cos(a - 1.8)) * 0.5];
    r.l = arm([2, 4 + 2 * Math.sin(a - 1.2), -8 + 2 * Math.cos(a - 1.2)], [0.8, -1, -0.5], 'open');
    r.r = arm([2, 4 + 2 * Math.sin(a - 1.2), -8 + 2 * Math.cos(a - 1.2)], [0.8, -1, -0.5], 'open');
    return r;
  });
  // 11. running man: one knee up while the other foot slides back, switching every beat
  def('runningman', 'Running man', { tier: 3, styles: ['dance', 'groove'], seated: 'no', beats: 2, weight: 1.1 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 2, f = frac(t), k = 0.7 + 0.5 * A.amp;
    // on the beat: the raised foot stomps down in front and slides back; the back foot comes up to a knee lift
    var slide = ease(f / 0.9), lift = Math.sin(Math.min(1, f / 0.9) * PI);
    var A0 = { f: [-HIP_X, lerp(3, -3.5, slide) * k, 0], toe: slide > 0.4 ? -1 : 0 };
    var B0 = { f: [HIP_X, lerp(-3.5, 2.5, slide) * k, 4.5 * lift * k + (f > 0.5 ? 0 : 0)], toe: lift > 0.3 ? 0 : -1 };
    if (b === 0) { r.fl = A0; r.fr = B0; } else { r.fl = { f: [-HIP_X, B0.f[1], B0.f[2]], toe: B0.toe }; r.fr = { f: [HIP_X, A0.f[1], A0.f[2]], toe: A0.toe }; }
    r.pelvis = [0, 0.5, -1.2 - dip(t) * 0.8 * k]; r.chest = [0, 0.8, 0]; r.head = [0, 0.5 * hit(t), -0.8 * hit(t)];
    var pump = (b === 0 ? 1 : -1) * Math.cos(f * PI);
    r.l = arm([1.5, 3 + 2 * pump, -4 + 3 * pump], [0.4, -1, -0.8], 'fist'); r.r = arm([1.5, 3 - 2 * pump, -4 - 3 * pump], [0.4, -1, -0.8], 'fist');
    return r;
  });
  // 12. the robot: stiff 90 degree arms, a new pose on every beat, the head ticks
  def('robot', 'Robot', { tier: 3, styles: ['groove', 'dance', 'other'], seated: 'no', silly: false, beats: 4, weight: 0.8 }, function (t, A) {
    var r = base(), b = step(t) % 4, f = frac(t), settle = f < 0.08 ? (1 - f / 0.08) * 0.6 : 0;
    // upper arm out to the side, the forearm straight up or straight down from the elbow: stiff right angles
    var up = arm([7.5, 0.5, 7.5], [1, 0, -0.05], 'flat'), down = arm([7.5, 0.5, -7.5], [1, 0, 0.05], 'flat'), fwd = arm([2, 8, -3], [0.4, -0.2, -1], 'flat');
    if (b === 0) { r.l = down; r.r = down; r.head = [0, 0, 0]; }
    else if (b === 1) { r.l = down; r.r = up; r.head = [1.3, 0, 0]; r.twist = 0.04; }
    else if (b === 2) { r.l = fwd; r.r = fwd; r.head = [0, 0, 0.6]; }
    else { r.l = up; r.r = down; r.head = [-1.3, 0, 0]; r.twist = -0.04; }
    r.pelvis = [0, 0, -settle]; r.chest = [0, 0, -settle * 0.5];
    r.face = 'focused';
    return r;
  });
  // 13. fist pump: a fist punches up on every beat
  def('fistpump', 'Fist pump', { tier: 3, styles: ['dance', 'rock'], seated: 'yes', beats: 1, weight: 1.3 }, function (t, A) {
    var r = base(), k = hit(t), up = 0.75 + 0.25 * A.amp;
    r.r = arm(L3([4.5, 3, 2], [4, 1, 23 * up], k), [1, 0.1, -0.4], 'fist');
    r.l = A.seated ? null : POSE.hips();
    if (!A.seated) r.pelvis = [0, 0, -dip(t) * (1 + A.amp)];
    r.head = [0, 0.4 * k, -1.2 * k];
    r.face = 'happy';
    return r;
  });
  // 14. rave hands: both hands high, waving side to side
  def('ravehands', 'Rave hands', { tier: 3, styles: ['dance'], seated: 'yes', beats: 2, weight: 1.1 }, function (t, A) {
    var r = base(), s = sway(t, 2) * 3, k = hit(t);
    r.l = arm([9 - s, 1, 20 + k * 1.5], [1, 0, 0.1], 'open'); r.r = arm([9 + s, 1, 20 + k * 1.5], [1, 0, 0.1], 'open');
    r.chest = [s * 0.35, 0, 0]; r.head = [s * 0.25, 0, 0.5 - k];
    if (!A.seated) r.pelvis = [0, 0, -dip(t) * (1.2 + A.amp)];
    r.face = 'happy';
    return r;
  });
  // 15. shuffle: heel-toe kicks out to the sides on every half beat (the Melbourne shuffle)
  def('shuffle', 'Shuffle', { tier: 4, styles: ['dance'], seated: 'no', beats: 2, weight: 1 }, function (t, A) {
    var r = base(), h = Math.floor(t * 2) % 4, f = frac(t * 2), k = 0.7 + 0.5 * A.amp, kick = Math.sin(f * PI);
    // 0: the right foot kicks out, 1: back in (the left heel twists), 2: the left kicks, 3: back
    r.fl = { f: [-HIP_X - (h === 2 ? 4 * kick * k : h === 1 ? 1 : 0), 0.5 + (h === 2 ? 1.5 * kick : 0), h === 2 ? 2.5 * kick * k : 0], toe: h === 2 ? 1 : h === 1 ? -1 : 0 };
    r.fr = { f: [HIP_X + (h === 0 ? 4 * kick * k : h === 3 ? 1 : 0), 0.5 + (h === 0 ? 1.5 * kick : 0), h === 0 ? 2.5 * kick * k : 0], toe: h === 0 ? 1 : h === 3 ? -1 : 0 };
    r.pelvis = [(h === 0 ? -1 : h === 2 ? 1 : 0) * kick, 0, -1.5 - kick * 0.8];
    var s = h < 2 ? 1 : -1;
    r.l = arm([1.5 - 2.5 * s, 3, -6 + s], [0.4, -1, -0.8], 'fist'); r.r = arm([1.5 + 2.5 * s, 3, -6 - s], [0.4, -1, -0.8], 'fist');
    r.head = [0, 0.4, -0.8 * hit(t * 2)]; r.chest = [0, 0.6, 0];
    return r;
  });
  // 16. disco point: up across the sky, then down to the other hip (Saturday night)
  def('discopoint', 'Disco point', { tier: 3, styles: ['groove', 'dance'], seated: 'no', beats: 4, weight: 1.1 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 4, f = frac(t), sx = A.sx || 12, go = ease(f / 0.25);
    var upP = [9, 2, 16], downP = [-(sx + 3), 4, -9];
    if (b === 0) r.r = arm(L3(downP, upP, go), [1, 0, -0.3], 'point');
    else if (b === 1) r.r = arm(upP, [1, 0, -0.3], 'point');
    else if (b === 2) r.r = arm(L3(upP, downP, go), [1, -0.3, -0.5], 'point');
    else r.r = arm(downP, [1, -0.3, -0.5], 'point');
    var hiP = b === 0 || b === 1;
    var px = hiP ? 2 * ease(b === 0 ? go : 1) : 2 - 3 * ease(b === 2 ? go : 1);
    r.pelvis = [px * (0.7 + 0.4 * A.amp), 0, -0.6]; r.chest = [-px * 0.3, 0, 0]; r.head = [hiP ? 1 : -0.6, hiP ? -0.3 : 0.6, hiP ? 0.4 : -0.6];
    r.l = POSE.hips();
    r.fr.f = [HIP_X + 1.5, 1.5, 0]; r.fr.toe = -1;
    r.face = 'happy';
    return r;
  });
  // 17. salsa basic: forward, replace, together, hold; back, replace, together, hold (quick-quick-slow)
  def('salsa', 'Salsa step', { tier: 2, styles: ['latin'], seated: 'no', beats: 8, weight: 1.6 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 8, f = frac(t), mv = ease(f / 0.5), s = 3 + A.amp;
    var ly = 0.5, ry = 0.5;
    if (b === 0) ly = lerp(0.5, s, mv); else if (b === 1) ly = s; else if (b === 2) ly = lerp(s, 0.5, mv);
    else if (b === 4) ry = lerp(0.5, -s, mv); else if (b === 5) ry = -s; else if (b === 6) ry = lerp(-s, 0.5, mv);
    r.fl = { f: [-HIP_X, ly, 0], toe: b === 1 ? 0 : 0 }; r.fr = { f: [HIP_X, ry, 0], toe: b === 5 ? -1 : 0 };
    var hip = sway(t, 2) * (1.2 + A.amp);
    r.pelvis = [hip, (ly + ry - 1) * 0.35, -0.8]; r.chest = [-hip * 0.35, 0, 0];
    r.l = arm([4, 4, -1 + hip * 0.4], [0.8, -0.8, -1], 'open'); r.r = arm([4, 4, -1 - hip * 0.4], [0.8, -0.8, -1], 'open');
    r.head = [0, 0, -0.5 * hit(t)];
    r.face = 'happy';
    return r;
  });
  // 18. the sprinkler: a hand behind the head, the other arm ticks across like a garden sprinkler, then sweeps back
  def('sprinkler', 'Sprinkler', { tier: 4, styles: ['groove', 'dance', 'other'], seated: 'no', silly: true, beats: 4, weight: 0.9 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 4, f = frac(t), sx = A.sx || 12;
    // three ticks from out at the side to the front, then one sweep back out
    var pos = b < 3 ? (b + ease(Math.min(1, f / 0.12))) / 3 : 1 - ease(f / 0.7);
    var ang = lerp(0, 1.25, pos);                     // 0 = out at the side, 1.25 rad toward the front
    r.r = arm([12 * Math.cos(ang) + 0.5, 12 * Math.sin(ang), 1.5], [0, 0, -1], 'open');
    r.l = arm([-(sx - 7), -3, 15], [1, -0.4, 0.8], 'fist', true);   // the hand behind the head, the elbow up and out
    r.turn = -pos * 0.06; r.chest = [0, 0, -dip(t) * 0.5]; r.pelvis = [0, 0, -dip(t) * (0.8 + A.amp)];
    r.head = [0.8 * pos, 0, -0.5 * hit(t)];
    r.face = 'happy';
    return r;
  });
  // 19. the shopping cart: push the cart, grab something off a shelf, into the cart, push on
  def('shoppingcart', 'Shopping cart', { tier: 4, styles: ['groove', 'dance', 'other'], seated: 'no', silly: true, beats: 8, weight: 0.9 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 8, f = frac(t), side = b < 4 ? 1 : -1, bb = b % 4, sx = A.sx || 12;
    var push = arm([-(sx - 6), 8.5, -5], [0.4, -1, -0.6], 'fist');
    var reach = arm([11, 4.5, 3], [0.2, -0.4, -1], 'open');
    var drop = arm([-(sx - 4), 9, -3], [0.4, -1, -0.4], 'open');
    var grab = bb === 1 ? reach : bb === 2 ? (f < 0.5 ? reach : drop) : push;
    if (side > 0) { r.r = grab; r.l = push; } else { r.l = grab; r.r = push; }
    // a step forward and back with the pushes
    var st = bb === 0 || bb === 3 ? Math.sin(f * PI) * 1.5 : 0;
    r.fl = { f: [-HIP_X, 0.5 + (side > 0 ? st : 0), 0], toe: 0 }; r.fr = { f: [HIP_X, 0.5 + (side < 0 ? st : 0), 0], toe: 0 };
    r.chest = [bb === 1 || bb === 2 ? side * 1.2 : 0, 1, 0]; r.pelvis = [0, 0.4, -dip(t) * (0.8 + A.amp)];
    r.head = [bb === 1 ? side * 1.5 : 0, 0.5, -0.5 * hit(t)];
    r.face = 'happy';
    return r;
  });
  // 20. the floss: straight arms swing behind and in front of the hips, the hips the other way
  def('floss', 'Floss', { tier: 4, styles: ['groove', 'dance', 'other'], seated: 'no', silly: true, beats: 2, weight: 0.9 }, function (t, A) {
    var r = base(), h = Math.floor(t * 2) % 2, f = frac(t * 2), k = 0.85 + 0.3 * A.amp, sx = A.sx || 12;
    // straight arms swing to one side behind the hips, then to the other side in front of them; the hips go the
    // other way. toward = the side the arms swing to (+1 image right), front = in front of the body this count.
    var toward = h === 0 ? 1 : -1, front = h === 1, sw = ease(f / 0.35);
    var hipX = lerp(toward, -toward, sw) * 2.4 * k;      // from the last count's side to this one's
    // an arm on the side the arms swing to hangs out by the hip; the other one crosses the body to it
    var near = function (fr) { return arm([3.5, fr ? 3 : -3, -10.5], [0, fr ? 1 : -1, 0], 'fist', !fr); };
    var cross = function (fr) { return arm([-(sx + 2), fr ? 4 : -4, -9], [0, fr ? 1 : -1, 0], 'fist', !fr); };
    var swing = function (to, from) { return arm(L3(from.h, to.h, sw), to.pole, 'fist', sw > 0.5 ? to.behind : from.behind); };
    // this count: the arms to `toward`, front or behind; the last count: the other side, the other way round
    var rNow = toward > 0 ? near(front) : cross(front), lNow = toward > 0 ? cross(front) : near(front);
    var rWas = toward > 0 ? cross(!front) : near(!front), lWas = toward > 0 ? near(!front) : cross(!front);
    r.r = swing(rNow, rWas); r.l = swing(lNow, lWas);
    r.pelvis = [hipX, 0, -0.6]; r.chest = [hipX * 0.15, 0, 0]; r.head = [-hipX * 0.2, 0, -0.4 * hit(t * 2)];
    r.face = 'happy';
    return r;
  });
  // 21. the moonwalk, in profile: one foot up on its toes and planted on the floor (it stays where it is while the body
  // passes over it: its knee bends forward), the other flat, sliding back under the body twice as fast as the body
  // glides; on every beat they swap (the heel of the planted foot drops and it slides, the slid foot pops up onto its
  // toes). 3.5 beats of gliding backwards, a quick about-face on the toes, then 3.5 beats back the other way.
  def('moonwalk', 'Moonwalk', { tier: 4, styles: ['groove', 'dance', 'other'], seated: 'no', silly: true, beats: 8, weight: 0.8 }, function (t, A) {
    var r = base(), half = t < 4 ? 0 : 1, tt = t - half * 4, GLIDE = 3.5;
    var G = 28 * (0.8 + 0.2 * A.amp), stepLen = G / GLIDE;          // the glide of a half, the glide of one beat
    var face = half ? 0.25 : -0.25;                                 // facing image right first (turn -1/4), then image left
    var p = Math.min(1, tt / GLIDE);
    // root in the dancer's base frame: backwards, opposite to the facing (image left first), then back again
    r.root = [half ? lerp(-G / 2, G / 2, p) : lerp(G / 2, -G / 2, p), 0, 0];
    var fx = HIP_X - 1.5;                                           // the feet close together under the hips
    if (tt < GLIDE) {
      r.turn = face;
      var b = Math.floor(tt), f = frac(tt), d = stepLen / 2;
      var pop = f < 0.12 ? Math.sin(f / 0.12 * PI / 2) : 1;          // the heel pops up just on the beat
      // (relative to the gliding body, forward = +y) planted toes: -d -> +d over the beat (still on the floor);
      // the flat foot slides +d -> -d (2 steps back on the floor)
      var toe = { f: [0, lerp(-d, d, f), 1.4 * pop], toe: -1 }, flat = { f: [0, lerp(d, -d, f), 0], toe: 0 };
      var lf = b % 2 === 0;
      r.fl = lf ? flat : toe; r.fr = lf ? toe : flat;
      r.fl.f[0] = -fx; r.fr.f[0] = fx;
      // a dip of the shoulders on the beat, the body forward a little, the arms bent and swinging with the feet
      var k = dip(tt);
      r.pelvis = [0, -0.5, -1 - 0.5 * k]; r.chest = [0, 1.4, -0.4 * k]; r.head = [0, 0.6, -0.9 * k];
      var sw = (lf ? 1 : -1) * lerp(-1, 1, f) * 2;
      r.l = arm([1, 2.5 + sw, -8.5], [0.3, -1, -0.6], 'fist'); r.r = arm([1, 2.5 - sw, -8.5], [0.3, -1, -0.6], 'fist');
    } else {
      // the about-face: up on both toes, a half turn through facing the room, the arms in
      var q = (tt - GLIDE) / (4 - GLIDE), e = ease(q);
      r.turn = face - 2 * face * e;
      var nd = stepLen / 2, go = Math.max(0, (q - 0.6) / 0.4);       // the feet part again for the next glide
      r.fl = { f: [-fx, go * nd, 0.6], toe: -1 }; r.fr = { f: [fx, -go * nd, 0.6], toe: -1 };
      r.root[2] = 0.8 * Math.sin(q * PI);
      r.pelvis = [0, 0, -0.4]; r.chest = [0, 0.4, 0]; r.head = [0, 0, 0.3];
      r.l = arm([2, 3.5, -5], [0.5, -1, -0.8], 'fist'); r.r = arm([2, 3.5, -5], [0.5, -1, -0.8], 'fist');
    }
    r.face = 'focused';
    return r;
  });
  // 22. spin: two beats of bounce with the arms out, then a full turn on the spot
  def('spin', 'Spin', { tier: 3, styles: ['groove', 'dance', 'latin'], seated: 'no', beats: 4, weight: 0.7 }, function (t, A) {
    var r = base(), b = Math.floor(t) % 4, f = frac(t);
    var turn = b >= 2 ? ease((t % 4 - 2) / 1.8) : 0;
    r.turn = turn >= 1 ? 0 : turn;
    var out = b >= 2 ? 1 : 0.5;
    r.l = arm([10 * out + 1, 1, -4 + 6 * out], [0, 0, -1], 'open'); r.r = arm([10 * out + 1, 1, -4 + 6 * out], [0, 0, -1], 'open');
    r.pelvis = [0, 0, -dip(t) * (b >= 2 ? 0.3 : 1 + A.amp)];
    r.root = [0, 0, b >= 2 ? Math.sin(Math.min(1, (t % 4 - 2) / 1.8) * PI) * 1.2 : 0];
    r.fl.toe = b >= 2 ? -1 : 0; r.fr.toe = b >= 2 ? -1 : 0;
    r.face = 'happy';
    return r;
  });
  // 23. headbang: the head and shoulders slam forward on the beat, a wide stance
  def('headbang', 'Headbang', { tier: 3, styles: ['rock'], seated: 'yes', beats: 1, weight: 1.6 }, function (t, A) {
    // the head (and the chest after it) slams down on every beat and comes back up by the off-beat, a little past
    // upright: a full nod of the whole head, not a twitch
    var f = frac(t), c = 0.5 + 0.5 * Math.cos(f * TAU), d = Math.pow(c, 0.7), u = 1 - d, amp = 0.8 + 0.5 * A.amp;
    var r = base();
    r.head = [0, 3.4 * d * amp - 0.6 * u, -5.2 * d * amp + 1.1 * u]; r.chest = [0, 2.2 * d * amp, -1.6 * d * amp];
    if (!A.seated) {
      r.pelvis = [0, -0.6 * d, -1.4 - 0.8 * d];
      r.fl.f = [-HIP_X - 2, 0.5, 0]; r.fr.f = [HIP_X + 2, 0.5, 0];
      r.l = arm([2.5, 3, -7 + d], [0.6, -1, -0.3], 'fist'); r.r = arm([6, 2, 17 + 4 * d], [1, 0.2, -0.3], 'horns');   // the horns up, pumping
    } else { r.l = null; r.r = arm([6, 2, 16 + 4 * d], [1, 0.2, -0.3], 'horns'); }
    r.face = 'focused';
    return r;
  });
  // 24. air guitar: the fret hand out on the neck, the other strums, a lean back on the one
  def('airguitar', 'Air guitar', { tier: 3, styles: ['rock'], seated: 'yes', beats: 4, weight: 1.3 }, function (t, A) {
    var r = base(), sx = A.sx || 12, strum = Math.floor(t * 2) % 2, b = Math.floor(t) % 4, k = hit(t);
    r.l = arm([9, 4, 2 + (b === 0 ? 1.5 : 0)], [0.2, -0.6, -1], 'fist');                  // the neck hand out to the side, up the neck
    r.r = arm([-(sx - 5), 4, -6 + (strum ? 3 : -1) * (0.6 + 0.6 * A.amp)], [0.7, -0.6, -0.6], 'open'); // strumming across the belly
    var lean = b === 0 ? hit(t) : 0;
    r.chest = [0, -1.2 * lean, 0.4 * lean]; r.head = [0, 0.8 * k - 1.2 * lean, -1.2 * k + 0.6 * lean];
    if (!A.seated) { r.pelvis = [0, 0.4 * lean, -1.6]; r.fl.f = [-HIP_X - 2.5, 1.5, 0]; r.fr.f = [HIP_X + 2, -0.5, 0]; }
    r.face = 'focused';
    return r;
  });
  // 25. air drums: sticks on the hi-hat and the snare on the half beats, a crash at the end of the bar
  def('airdrums', 'Air drums', { tier: 3, styles: ['rock', 'groove'], seated: 'yes', beats: 4, weight: 1.1 }, function (t, A) {
    var r = base(), q = Math.floor(t * 2) % 8, f = frac(t * 2), k = 1 - ease(f / 0.5);
    var crash = q === 7;
    var lh = [1, 6, -2.5 + (q % 2 === 0 ? -2 * k : 2)], rh = [3, 6, -2.5 + (q % 2 === 1 ? -2 * k : 2)];
    if (crash) rh = [8, 4, 14 - 4 * k];
    r.l = arm(lh, [0.6, -1, -0.6], 'fist'); r.r = arm(rh, [0.8, -0.8, -0.6], 'fist');
    r.props = ['sticks'];
    r.head = [0, 0.5 * hit(t), -1.2 * hit(t)]; r.chest = [0, 0.5, 0];
    if (!A.seated) r.pelvis = [0, 0, -1.2 - dip(t) * 0.6];
    r.face = 'focused';
    return r;
  });
  // 26. pogo: straight up and down on every beat, arms down, a fist up now and then
  def('pogo', 'Pogo', { tier: 4, styles: ['rock', 'dance'], seated: 'no', beats: 2, weight: 1 }, function (t, A) {
    var r = base(), h = air(t) * (4.5 + 3.5 * A.amp), b = Math.floor(t) % 2;
    r.root = [0, 0, h];
    r.fl = { f: [-HIP_X + 1, 0.5, 0], toe: h > 1 ? -1 : 0 }; r.fr = { f: [HIP_X - 1, 0.5, 0], toe: h > 1 ? -1 : 0 };
    r.l = arm([1, 0.5, -11.5], [0.2, -1, 0], 'fist');
    r.r = b ? arm([2, 1.5, 12], [1, 0, 0.1], 'fist') : arm([1, 0.5, -11.5], [0.2, -1, 0], 'fist');
    r.pelvis = [0, 0, h < 0.6 ? -1.4 : 0]; r.head = [0, 0, h < 0.6 ? -0.8 : 0.3];
    r.face = 'happy';
    return r;
  });
  // 27. raise the roof: palms up, pushing the ceiling on every beat
  def('raiseroof', 'Raise the roof', { tier: 2, styles: ['groove', 'dance', 'other'], seated: 'yes', beats: 1, weight: 1 }, function (t, A) {
    var r = base(), k = hit(t), up = 0.6 + 0.4 * A.amp;
    r.l = arm([7, 1.5, 12 + 9 * k * up], [1, -0.2, -0.5], 'palm'); r.r = arm([7, 1.5, 12 + 9 * k * up], [1, -0.2, -0.5], 'palm');
    r.head = [0, 0.3 * k, -0.8 * k];
    if (!A.seated) r.pelvis = [0, 0, -dip(t) * (1 + A.amp)];
    r.face = 'happy';
    return r;
  });
  // 28. chair groove: in the chair, the shoulders roll from side to side, the head along
  def('chairgroove', 'Chair groove', { tier: 1, styles: ['any'], seated: 'only', still: true, beats: 2, weight: 1.6 }, function (t, A) {
    var r = base(), s = sway(t, 2) * (1 + 1.2 * A.amp), k = hit(t);
    r.chest = [s, 0, -0.6 * k]; r.twist = s * 0.015; r.head = [s * 0.4, 0.3 * k, -0.9 * k];
    r.l = null; r.r = null; r.fl = null; r.fr = null;
    return r;
  });
  // 29. pen drumming: two pens on the desk's edge, alternating on the half beats
  def('pendrum', 'Pen drumming', { tier: 2, styles: ['groove', 'rock', 'dance', 'other'], seated: 'only', beats: 2, weight: 1.3 }, function (t, A) {
    var r = base(), q = Math.floor(t * 2) % 4, f = frac(t * 2), k = 1 - ease(f / 0.45), sx = A.sx || 12;
    var hl = [-(sx - 9), 8, -3 + (q === 0 || q === 2 ? -1.8 * k : 1.2)], hr = [-(sx - 9), 8, -3 + (q === 1 ? -1.8 * k : q === 3 ? -1.4 * k : 1.2)];
    r.l = arm(hl, [0.5, -1, -0.5], 'fist'); r.r = arm(hr, [0.5, -1, -0.5], 'fist');
    r.props = ['pens'];
    r.head = [0, 0.4 * hit(t), -1 * hit(t)]; r.fl = null; r.fr = null;
    return r;
  });
  // 30. the cheer jump (the drop): everybody up with both hands high
  def('dropjump', 'Drop jump', { tier: 4, styles: ['any'], seated: 'yes', special: true, beats: 1, weight: 1 }, function (t, A) {
    var r = base(), h = air(t) * (A.seated ? 0 : 5 + 3 * A.amp);
    r.root = [0, 0, h];
    r.l = POSE.v(); r.r = POSE.v();
    r.fl.toe = h > 1 ? -1 : 0; r.fr.toe = h > 1 ? -1 : 0;
    r.pelvis = [0, 0, h < 0.5 ? -1.5 : 0]; r.head = [0, 0, h < 0.5 ? -0.8 : 0.4];
    if (A.seated) { r.fl = null; r.fr = null; r.chest = [0, 0, 1.5 * air(t)]; }
    r.face = 'happy';
    return r;
  });
  // the working nod: only the head, a pixel on the beat (working agents never stop work)
  def('worknod', 'Nod (working)', { tier: 1, styles: ['any'], seated: 'yes', special: true, still: true, beats: 2, weight: 1 }, function (t, A) {
    var r = base(), k = hit(t);
    r.head = [0, 0, -Math.round(k * 1.2 * (0.5 + 0.5 * A.amp))]; r.l = null; r.r = null; r.fl = null; r.fr = null; r.keepBody = true;
    return r;
  });

  var BY_ID = {};
  MOVES.forEach(function (m) { BY_ID[m.id] = m; });
  function spec(id) { return BY_ID[id] || null; }
  function pickable() { return MOVES.filter(function (m) { return !m.special; }); }

  // ---------------------------------------------------------------- mirroring (variety; some moves swap sides)
  function mirrorRig(r) {
    var o = JSON.parse(JSON.stringify(r));
    var nx = function (v) { return v ? [-v[0], v[1], v[2]] : v; };
    o.root = nx(r.root); o.pelvis = nx(r.pelvis); o.chest = nx(r.chest); o.head = nx(r.head);
    o.turn = -r.turn; o.twist = -r.twist;
    o.l = r.r ? JSON.parse(JSON.stringify(r.r)) : null; o.r = r.l ? JSON.parse(JSON.stringify(r.l)) : null;  // arms: out stays out
    o.fl = r.fr ? { f: nx(r.fr.f), toe: r.fr.toe } : null; o.fr = r.fl ? { f: nx(r.fl.f), toe: r.fl.toe } : null;
    return o;
  }
  /** A rig scaled toward the neutral pose (Calm / reduced motion: subtle; k 0..1). Roots, turns and jumps go. */
  function soften(r, k) {
    var b = base(), s = function (a, z) { return a && z ? [lerp(z[0], a[0], k), lerp(z[1], a[1], k), lerp(z[2], a[2], k)] : a; };
    r.root = [0, 0, 0]; r.turn = 0; r.twist *= k;
    r.pelvis = s(r.pelvis, b.pelvis); r.chest = s(r.chest, b.chest); r.head = s(r.head, b.head);
    ['l', 'r'].forEach(function (s0) { if (r[s0]) r[s0].h = s(r[s0].h, HANG.slice()); });
    ['fl', 'fr'].forEach(function (s0) { if (r[s0]) { r[s0].f = s(r[s0].f, b[s0].f); r[s0].toe = 0; } });
    return r;
  }

  // ---------------------------------------------------------------- inverse kinematics (two bones, fixed lengths)
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function mul(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function len(a) { return Math.sqrt(dot(a, a)); }
  /** The middle joint of a two-bone chain from A toward T (lengths l1, l2), bending toward pole. -> { m, e (the end,
   *  pulled in when T is out of reach) }. */
  function ik(A, T, l1, l2, pole) {
    var d = sub(T, A), dist = len(d);
    var maxR = l1 + l2 - 0.05, minR = Math.abs(l1 - l2) + 0.3;
    if (dist < 1e-6) { d = [0, 0, -1]; dist = 1e-6; }
    var u = mul(d, 1 / dist);
    var D = Math.max(minR, Math.min(maxR, dist));
    var a = (l1 * l1 - l2 * l2 + D * D) / (2 * D), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    var p = pole || [0, 1, 0];
    var pp = sub(p, mul(u, dot(p, u))), pl = len(pp);
    if (pl < 1e-4) { pp = Math.abs(u[2]) < 0.9 ? sub([0, 0, 1], mul(u, u[2])) : sub([0, 1, 0], mul(u, u[1])); pl = len(pp); }
    pp = mul(pp, 1 / pl);
    var m = add(add(A, mul(u, a)), mul(pp, h));
    return { m: m, e: add(A, mul(u, D)) };
  }

  /** A rig solved in the dancer's 3D space (before its turn): every joint absolute, z up from the floor.
   *  sx = shoulder half width (12 male, 10 female). -> { root, turn, twist, pelvis, chest, head, arms: [{side, s, e, h,
   *  hand, behind}] (side -1 = image left), legs: [{side, hip, k, f, toe}] | null, keepArms, keepLegs } */
  function solve3d(r, sx) {
    sx = sx || 12;
    var pel = r.pelvis || [0, 0, 0], ch = add(pel, r.chest || [0, 0, 0]);
    var out = { root: r.root || [0, 0, 0], turn: r.turn || 0, twist: r.twist || 0, pelvis: pel, chest: ch, head: add(ch, r.head || [0, 0, 0]),
      arms: [], legs: null, face: r.face || null, props: r.props || [] };
    var ca = Math.cos((r.twist || 0) * TAU), sa = Math.sin((r.twist || 0) * TAU);
    var tw = function (v) { return [v[0] * ca - v[1] * sa, v[0] * sa + v[1] * ca, v[2]]; };  // the shoulders' twist about the spine
    [['l', -1], ['r', 1]].forEach(function (s) {
      var a = r[s[0]];
      if (!a) return;
      var S = add(ch, tw([s[1] * sx, 0, SHOULDER_Z + (a.near ? 0 : shrug(a.h, a.behind))]));
      var hand = a.near ? a.h : armTarget(a.h, sx, a.behind);   // (near: a hand that belongs at the head, a salute)
      var T = add(S, tw([s[1] * hand[0], hand[1], hand[2]]));
      var pole = tw([s[1] * a.pole[0], a.pole[1], a.pole[2]]);
      var L = a.near ? ARM_NEAR : ARM_U, j = ik(S, T, L, L, pole);
      out.arms.push({ side: s[1], s: S, e: j.m, h: j.e, hand: a.hand, behind: a.behind, len: L });
    });
    out.keepArms = !r.l && !r.r;
    if (r.fl || r.fr) {
      out.legs = [];
      [['fl', -1], ['fr', 1]].forEach(function (s) {
        var L = r[s[0]] || base()[s[0]];
        var H = add(pel, [s[1] * HIP_X, 0, HIP_Z]);
        var F = L.f, j = ik(H, F, LEG_U, LEG_L, [s[1] * 0.25, 1, 0]);
        out.legs.push({ side: s[1], hip: H, k: j.m, f: j.e, toe: L.toe || 0 });
      });
    }
    out.keepLegs = !out.legs;
    return out;
  }

  // ---------------------------------------------------------------- the classic view
  // The classic body (Agent.draw): feet at y 0..5, hips y -10..-4, torso -22..-7, shoulders at (+-11 | +-10, -20),
  // head -38..-20. A rig point (x, y forward, z up) maps to the front view as (x * KX, Y0 - z * KZ + y * KY), forward
  // being a little lower on the 3/4 camera; from behind forward is a little higher and x is mirrored; in profile
  // forward is along the facing. Legs are squatter in the classic art (7 px for 10 world px).
  var KX = 0.9, KY = 0.3, KZ = 0.9, KZ_UP = 1, KLEG = 0.72, KF = 0.85, KY_FEET = 0.8;
  function armZ(dz) { return dz > 0 ? dz * KZ_UP : dz * KZ; }   // px up from the shoulder for a rig height above it
  var VIEWS = ['up', 'right', 'down', 'left'];
  function turnView(view, turn) {
    var q = Math.round((turn || 0) * 4);
    var i = VIEWS.indexOf(view || 'down');
    return VIEWS[(((i < 0 ? 2 : i) + q) % 4 + 4) % 4];
  }
  /** A solved rig (solve3d) for the classic art in `view` (the dancer's view before the move's turn): offsets and
   *  limb lines in body px, in draw order. fem: the classic female body (shoulders at +-10). */
  function frame2d(s, view, fem) {
    var v = turnView(view, s.turn), side = v === 'left' || v === 'right', back = v === 'up', dir = v === 'left' ? -1 : 1;
    var sx2 = fem ? 10 : 11;
    // rig point -> classic px (relative to the feet), by body region
    var P = function (p, kz, y0) {
      if (side) return [Math.round(dir * p[1] * KF), Math.round(y0 - p[2] * kz - (dir > 0 ? -p[0] : p[0]) * 0.18)];
      return [Math.round((back ? -p[0] : p[0]) * KX), Math.round(y0 - p[2] * kz + (back ? -p[1] : p[1]) * KY)];
    };
    var f = { view: v, side: side, back: back, dir: dir, arms: [], legs: null, keepArms: s.keepArms, keepLegs: s.keepLegs, face: s.face, props: s.props };
    // the whole body: a jump lifts it, a slide moves it; root is in the dancer's own frame before the move's turn
    // (view), turned onto the screen like the 3D figure (front 0, left +1/4 ... )
    var rt = s.root, bt = { down: 0, left: 1, up: 2, right: 3 }[view || 'down'] || 0;
    var wx = [rt[0], -rt[1], -rt[0], rt[1]][bt], wy = [rt[1], rt[0], -rt[1], -rt[0]][bt];
    f.jx = Math.round(wx * KX); f.jy = Math.round(-rt[2] + wy * KY);
    // the hips (pelvis) and the upper body (pelvis + chest), the head on top
    var pp = P(s.pelvis, 1, 0), cp = P(s.chest, 1, 0), hp = P(s.head, 1, 0);
    f.px = pp[0]; f.py = pp[1]; f.ux = cp[0]; f.uy = cp[1]; f.hx = hp[0] - cp[0]; f.hy = hp[1] - cp[1];
    // arms: shoulder, elbow, hand relative to the classic shoulder; in profile the near arm and the far one
    s.arms.forEach(function (a) {
      var rel = function (p) { return [p[0] - s.chest[0], p[1] - s.chest[1], p[2] - s.chest[2]]; };
      var S0 = rel(a.s), E0 = rel(a.e), H0 = rel(a.h);
      var shoulder, toPx;
      if (side) {
        // near = the arm on the camera's side: facing right that is the image-left arm (side -1)
        var near = (dir > 0) === (a.side < 0);
        shoulder = [0, -20];
        toPx = function (p) { return [Math.round(dir * p[1] * KF), Math.round(-20 - armZ(p[2] - SHOULDER_Z) + (near ? 1 : -1) * (Math.abs(p[0]) - Math.abs(S0[0])) * 0.25)]; };
        f.arms.push({ s: shoulder, e: toPx(E0), h: toPx(H0), hand: a.hand, behind: !near || a.behind, far: !near, side: a.side });
      } else {
        var img = back ? -a.side : a.side;   // which side of the image the arm is on
        shoulder = [img * sx2, -20];
        toPx = function (p) {
          var dx = (p[0] - S0[0]) * (back ? -1 : 1);
          return [Math.round(shoulder[0] + dx * KX), Math.round(-20 - armZ(p[2] - SHOULDER_Z) + (back ? -1 : 1) * (p[1] - S0[1]) * KY)];
        };
        f.arms.push({ s: shoulder, e: toPx(E0), h: toPx(H0), hand: a.hand, behind: back ? !a.behind && (H0[1] > 3) : a.behind, far: false, side: img });
      }
    });
    // legs: hip joint -> knee -> foot (relative to the feet's origin, the pelvis included)
    if (s.legs) {
      f.legs = s.legs.map(function (L) {
        var near = side ? (dir > 0) === (L.side < 0) : true;
        // a foot's forward / back is on the floor (the camera shows it almost 1:1); knees and hips lean less
        var lp = function (p, foot) {
          if (side) return [Math.round(dir * p[1] * KF), Math.round(3 - p[2] * KLEG - (near ? 0 : 1))];
          return [Math.round((back ? -p[0] : p[0]) * KX), Math.round(3 - p[2] * KLEG + (back ? -p[1] : p[1]) * (foot ? KY_FEET : KY))];
        };
        return { side: back ? -L.side : L.side, hip: lp(L.hip), k: lp(L.k), f: lp(L.f, true), toe: L.toe, far: !near };
      });
      if (side) f.legs.sort(function (a, b) { return (b.far ? 1 : 0) - (a.far ? 1 : 0); });
    }
    return f;
  }

  /** The rig of a move at beat t for a dancer: { move, rig (solve3d), cycle } — the one call the office makes.
   *  A = { amp, sx, seated, still, mirror }. */
  function pose(id, t, A) {
    var m = spec(id);
    if (!m) return null;
    A = A || {};
    var tt = ((t % m.beats) + m.beats) % m.beats;
    var r = m.frame(tt, { amp: A.still ? Math.min(0.3, A.amp || 0) : A.amp || 0.5, sx: A.sx || 12, seated: !!A.seated });
    if (A.mirror) r = mirrorRig(r);
    if (A.still) r = soften(r, 0.45);
    if (A.seated) { r.root = [0, 0, 0]; r.pelvis = [0, 0, 0]; r.fl = null; r.fr = null; r.turn = 0; }
    return solve3d(r, A.sx || 12);
  }

  return {
    MOVES: MOVES, spec: spec, pickable: pickable, pose: pose, solve3d: solve3d, frame2d: frame2d, turnView: turnView, ik: ik,
    mirrorRig: mirrorRig, soften: soften, base: base,
    shapes: { hit: hit, air: air, dip: dip, sway: sway, ease: ease },
    LIMBS: { ARM_U: ARM_U, ARM_F: ARM_F, LEG_U: LEG_U, LEG_L: LEG_L, SHOULDER_Z: SHOULDER_Z, HIP_Z: HIP_Z, HIP_X: HIP_X }
  };
});
