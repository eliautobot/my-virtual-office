// Chrome flags for the 3D renderer: the machine's graphics card through ANGLE when there is one (/dev/dri), else the
// browser's own software renderer (slow: the 3D look still draws, the office's simulation runs slower).
import fs from 'node:fs';
export function gpuArgs() {
  if (process.env.RADIO_GPU === '0') return [];
  let dri = false;
  try { dri = fs.readdirSync('/dev/dri').some((f) => /^renderD/.test(f)); } catch { dri = false; }
  return dri ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'] : [];
}
