// The Radio Studio in real Chrome, part of the normal suite (tests/run_all.sh), classic 2D:
//   tests/radio/browser.mjs       Host-Caster's test double;
//   tests/radio/realbundle.mjs    the real Host-Caster copy in app/apps/hostcaster/bundle (on its own, a song made here);
//   tests/radio/real-account.mjs  the real copy signed in to a Host-Caster lab with a lab account, on a lab office
//                                 server from this tree (needs the Host-Caster checkout HC_REPO; skips without it);
//   tests/radio/dance-sim.mjs     how much the office dances per Office life setting, 30 virtual minutes.
// Each skips cleanly without playwright-core or Chrome. The 3D runs: the same files with the argument 3d.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const [file, arg] of [['radio/browser.mjs', '2d'], ['radio/realbundle.mjs', '2d'], ['radio/real-account.mjs', '2d'], ['radio/dance-sim.mjs', '30']]) {
  const r = spawnSync(process.execPath, [path.join(here, file), arg], { encoding: 'utf8', timeout: 15 * 60 * 1000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const lines = out.trim().split('\n');
  if (r.status !== 0) {
    failed++;
    console.log(lines.filter((l) => !l.startsWith('PASS')).slice(-30).join('\n'));
  }
  console.log(lines[lines.length - 1]);
}
console.log(failed ? `test_radio_browser: ${failed} run(s) failed` : 'test_radio_browser: all runs passed');
process.exit(failed ? 1 : 0);
