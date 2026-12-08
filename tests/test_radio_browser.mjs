// The Radio Studio in real Chrome, part of the normal suite (tests/run_all.sh): the classic 2D run of
// tests/radio/browser.mjs (Host-Caster's test double) and of tests/radio/realbundle.mjs (the real Host-Caster copy in
// app/apps/hostcaster/bundle, playing a song made by the test). Both skip cleanly without playwright-core or Chrome.
// The 3D runs: node tests/radio/browser.mjs 3d, node tests/radio/realbundle.mjs 3d (GPU flags: tools/radio-reel/gpu.mjs).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const [file, arg] of [['radio/browser.mjs', '2d'], ['radio/realbundle.mjs', '2d']]) {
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
