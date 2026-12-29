// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// The files an Agent Zero agent works on, through its External API (POST /api_files_get): any file by its full path. It takes none back.
import { chatOnly, fail } from '../pc-files.js';

export class ZeroSource {
  label = 'Agent Zero';
  pace = 5000;   // (it cannot be asked whether a file changed: every look fetches it)
  constructor(link) { Object.assign(this, { link, root: '', locked: chatOnly(link.config) }); }
  async read(file, ctx, max) {
    if (!/^(\/|[A-Za-z]:[\\/])/.test(file)) throw fail('bad_request', 'This file is no longer there.');
    const r = await this.link.request('/api_files_get', { method: 'POST', body: { paths: [file] }, timeoutMs: 120000, maxBytes: Math.ceil(max * 1.4) });
    const data = r && typeof r === 'object' && !Array.isArray(r) ? r[file.split(/[\\/]/).pop()] : undefined;
    if (typeof data !== 'string') throw fail('not_found', 'This file is no longer there.');
    return { data: Buffer.from(data, 'base64') };
  }
}
/** The files an answer names: Agent Zero does not say what its steps work on, only its words do ("saved to /a0/usr/…"). */
export function answerFiles(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/(?:^|[\s("'`\]\[<=:])(?:(?:img|file):\/\/)?(\/a0\/[^\s"'`<>()\[\]|*]+\.[A-Za-z0-9]{1,8})(?=$|[\s"'`)\]>,.;:!?])/g)) out.push({ path: m[1], op: 'write', guess: true });
  return out;
}
