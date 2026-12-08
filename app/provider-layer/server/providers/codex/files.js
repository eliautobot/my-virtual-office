// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A Codex agent's own computer in its owner's PC (docs/features/agent-pc.md §4.1): the machine Codex runs on, through
// Codex's own file service (its app server's fs/*: what Codex's own apps use to read and write there) — on this computer
// or another. A fixed set of operations; changes only for a connection with Full access (adapter.js). Paths are absolute
// on that machine; none given lists the agent's own folder (its project's root, else Codex's home folder there).
import path from 'node:path';

const fail = (code, message) => Object.assign(new Error(message), { code });
const pth = p => String(p ?? '').slice(0, 2000);
const MAX_READ = 34 * 1048576;
const MIME = { '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.py': 'text/x-python',
  '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.toml': 'text/plain', '.yaml': 'text/plain', '.yml': 'text/plain', '.sh': 'text/x-shellscript', '.csv': 'text/csv' };
const mimeOf = p => MIME[path.extname(String(p)).toLowerCase()] || 'application/octet-stream';
const abs = p => /^(\/|[A-Za-z]:[\\/])/.test(p);
const join = (dir, name) => (/^[A-Za-z]:[\\/]/.test(dir) ? `${dir.replace(/[\\/]+$/, '')}\\${name}` : path.posix.join(dir, name));
const parentOf = p => { const s = String(p).replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i > 0 ? s.slice(0, i) : i === 0 ? '/' : null; };

export async function filesCall(link, op, p = {}, { root = null } = {}) {
  await link.whenConnected();
  const at = x => { const v = pth(x || root || (link.info && link.info.codexHome && parentOf(link.info.codexHome)) || ''); if (!abs(v)) throw fail('bad_request', 'A full path on the Codex computer, please'); return v; };
  switch (op) {
    case 'list': {
      const dir = at(p.path);
      const r = await link.request('fs/readDirectory', { path: dir });
      const entries = (r && Array.isArray(r.entries) ? r.entries : []).slice(0, 2000);
      const meta = await Promise.all(entries.slice(0, 300).map(e => link.request('fs/getMetadata', { path: join(dir, e.fileName) }).catch(() => null)));
      return { path: dir, parent: parentOf(dir), root: root || null, total: entries.length,
        entries: entries.map((e, i) => ({ name: e.fileName, path: join(dir, e.fileName), dir: !!e.isDirectory, size: meta[i] && Number.isFinite(meta[i].sizeBytes) ? meta[i].sizeBytes : null,
          modified: meta[i] && Number.isFinite(meta[i].modifiedAtMs) ? meta[i].modifiedAtMs : null, mime: e.isDirectory ? null : mimeOf(e.fileName) })) };
    }
    case 'read': {
      const file = at(p.path);
      const m = await link.request('fs/getMetadata', { path: file });
      if (m && m.isDirectory) throw fail('bad_request', 'That is a folder');
      if (m && Number.isFinite(m.sizeBytes) && m.sizeBytes > MAX_READ) throw fail('too_large', 'That file is too large to open from here');
      const r = await link.request('fs/readFile', { path: file }, { timeoutMs: 60000 });
      return { name: path.basename(file), path: file, size: m && Number.isFinite(m.sizeBytes) ? m.sizeBytes : null, mime: mimeOf(file), encoding: 'base64', content: String(r && r.dataBase64 || '') };
    }
    case 'write': {
      if (typeof p.content !== 'string') throw fail('bad_request', 'Send the file');
      const file = at(p.path);
      const data = p.encoding === 'base64' ? p.content : Buffer.from(p.content, 'utf8').toString('base64');
      if (data.length > MAX_READ) throw fail('too_large', 'That file is too large to send to Codex from here');
      if (p.overwrite === false) { const exists = await link.request('fs/getMetadata', { path: file }).then(() => true, () => false); if (exists) throw fail('conflict', 'A file of that name is there already'); }
      await link.request('fs/writeFile', { path: file, dataBase64: data }, { timeoutMs: 120000 });
      return { ok: true, path: file };
    }
    case 'mkdir': { const dir = at(p.path); await link.request('fs/createDirectory', { path: dir, recursive: true }); return { ok: true, path: dir }; }
    case 'remove': { await link.request('fs/remove', { path: at(p.path), recursive: p.recursive === true, force: false }); return { ok: true }; }
    default: throw fail('unsupported', `There is no file call ${op}`);
  }
}
