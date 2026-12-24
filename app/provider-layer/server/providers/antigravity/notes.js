// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// What Antigravity does not keep of a chat for others: the name a person gave it here, its model, thinking level and mode, that it
// was removed here, and when each message was sent and answered. One small file for each connection, beside the office's other data.
import fs from 'node:fs';
import path from 'node:path';

const CHATS = 2000;
export class Notes {
  constructor(root, connectionId) {
    this.file = root && /^[\w-]{1,80}$/.test(connectionId) ? path.join(root, 'antigravity', connectionId + '.json') : null;
    this.chats = new Map();
    try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(this.file, 'utf8')).chats || {})) if (v && typeof v === 'object') this.chats.set(k, v); } catch { /* none yet */ }
  }
  of(key) { return this.chats.get(key) || {}; }
  set(key, more) {
    const all = Object.fromEntries(Object.entries({ ...this.of(key), ...more }).filter(([, v]) => v !== null && v !== undefined));
    this.chats.delete(key); this.chats.set(key, all);
    if (this.chats.size > CHATS) this.chats.delete(this.chats.keys().next().value);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify({ chats: Object.fromEntries(this.chats) }), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* kept until the office ends */ }
  }
  forget() { this.chats.clear(); if (this.file) try { fs.rmSync(this.file, { force: true }); } catch { /* gone */ } }
}
