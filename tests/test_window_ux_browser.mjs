// The office's floating windows moved and sized with a mouse and a finger, and the Host-Caster window's volume pill,
// in real Chrome on the fixture office: tests/apps/window-ux.mjs, part of the normal suite (tests/run_all.sh). Skips
// cleanly without playwright-core (PLAYWRIGHT_CORE_PATH) or Chrome.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [path.join(here, 'apps', 'window-ux.mjs')], { encoding: 'utf8', timeout: 15 * 60 * 1000 });
const lines = ((r.stdout || '') + (r.stderr || '')).trim().split('\n');
if (r.status !== 0) console.log(lines.filter((l) => !l.startsWith('PASS')).slice(-40).join('\n'));
else console.log(lines.filter((l) => /^(SKIP|window-ux:)/.test(l)).join('\n'));
process.exit(r.status === 0 ? 0 : 1);
