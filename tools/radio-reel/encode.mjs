// Frames in, mp4 out: PNG frames piped into ffmpeg (H.264, yuv420p, crisp nearest-neighbour scaling), then muxed with
// a WAV click track (click.mjs) so the beats can be heard against the picture.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const FFMPEG = process.env.FFMPEG || (fs.existsSync('/home/eliubuntu/.local/bin/ffmpeg') ? '/home/eliubuntu/.local/bin/ffmpeg' : 'ffmpeg');

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg ' + code + ': ' + err.slice(-1500)))));
  });
}

export class Encoder {
  /** out: the .mp4; fps; scale: an integer upscale (nearest neighbour) applied to every frame. */
  constructor(out, fps, scale = 1) {
    this.out = out; this.fps = fps; this.n = 0;
    this.tmp = path.join(os.tmpdir(), 'radio-reel-' + process.pid + '-' + path.basename(out, '.mp4') + '.mp4');
    const vf = scale > 1 ? ['-vf', `scale=iw*${scale}:ih*${scale}:flags=neighbor`] : [];
    this.proc = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-', ...vf,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', this.tmp], { stdio: ['pipe', 'ignore', 'pipe'] });
    this.err = '';
    this.proc.stderr.on('data', (d) => { this.err += d; });
    this.done = new Promise((resolve, reject) => this.proc.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg ' + c + ': ' + this.err.slice(-1500))))));
  }
  async push(png) {
    this.n++;
    if (!this.proc.stdin.write(png)) await new Promise((r) => this.proc.stdin.once('drain', r));
  }
  /** Close the video and mux the WAV (a Buffer) in; returns the seconds of video. */
  async finish(wav) {
    this.proc.stdin.end();
    await this.done;
    if (wav) {
      const w = this.tmp.replace(/\.mp4$/, '.wav');
      fs.writeFileSync(w, wav);
      await run(['-y', '-loglevel', 'error', '-i', this.tmp, '-i', w, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', this.out]);
      fs.rmSync(w, { force: true });
      fs.rmSync(this.tmp, { force: true });
    } else {
      fs.renameSync(this.tmp, this.out);
    }
    return this.n / this.fps;
  }
}

/** A contact sheet of an mp4: one frame every `every` seconds, `cols` across, each scaled to `w` wide. */
export async function contactSheet(mp4, png, { every = 1, cols = 6, w = 320, start = 0 } = {}) {
  const dur = await probeDuration(mp4) || 60;
  const rows = Math.max(1, Math.ceil((dur - start) / every / cols));
  // the frame at the middle of each step (not the first: a segment's first frame is its caption change)
  await run(['-y', '-loglevel', 'error', '-ss', String(start + every / 2), '-i', mp4, '-vf', `fps=1/${every},scale=${w}:-1:flags=neighbor,tile=${cols}x${rows}:padding=4:margin=4:color=0x20232a`, '-frames:v', '1', '-update', '1', png]);
}

export async function probeDuration(mp4) {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, ['-i', mp4], { stdio: ['ignore', 'ignore', 'pipe'] });
    let e = '';
    p.stderr.on('data', (d) => { e += d; });
    p.on('close', () => { const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(e); resolve(m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : null); });
  });
}
