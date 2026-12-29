// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files a nanobot agent works on, through the gateway's own file preview for a chat (what nanobot's own page opens a file with):
// texts and pictures, in the folder nanobot lets the chat see. It takes no file back.
import fs from 'node:fs/promises';
import { chatOnly, fail } from '../pc-files.js';

export class NanobotSource {
  label = 'nanobot';
  pace = 5000;   // (it cannot be asked whether a file changed: every look fetches it)
  constructor(ask, { config }) { Object.assign(this, { ask, root: '', locked: chatOnly(config) }); }
  async read(file) {
    const r = await this.ask(file).catch(e => {
      if (e.status === 415) throw fail('unsupported', 'nanobot only sends texts and pictures.');
      if (e.status === 413) throw fail('too_large', 'nanobot does not send files this large.');
      if (e.status === 403) throw fail('outside', 'nanobot does not show files outside its workspace.');
      throw e;
    });
    const at = typeof r?.path === 'string' ? r.path : file;
    if (r?.kind === 'image') { const m = /^data:([\w./+-]+);base64,(.*)$/s.exec(String(r.data_url || '')); if (m) return { data: Buffer.from(m[2], 'base64'), mime: m[1], path: at }; }
    if (typeof r?.content !== 'string') throw fail('unsupported', 'nanobot did not send the file.');
    if (r.truncated) { this.part = { text: r.content, size: r.size }; throw fail('too_large', 'nanobot does not send files this large.'); }
    return { data: Buffer.from(r.content), path: at };
  }
  /** A longer text the office sees itself is the same one when its size and everything nanobot sent of it are. */
  async same(_file, here) {
    if (!this.part) return false;
    const head = Buffer.from(this.part.text), h = await fs.open(here, 'r');
    try { const b = Buffer.alloc(head.length), { bytesRead } = await h.read(b, 0, b.length, 0); return (await h.stat()).size === this.part.size && bytesRead > 1024 && b.subarray(0, bytesRead - 4).equals(head.subarray(0, bytesRead - 4)); } finally { await h.close(); }
  }
}
