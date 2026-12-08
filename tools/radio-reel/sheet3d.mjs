// The dance moves, 3D look: per move, a row of dancers each caught at a phase of the move (the office's own 3D
// renderer and figures on the fixture office), photographed at several turns of the diorama. For reviewing the moves.
//   PLAYWRIGHT_CORE_PATH=... node tools/radio-reel/sheet3d.mjs <outdir/> [moves=id,id] [yaws=-30,60,150] [phases=6]
// Writes <outdir>/<move>@<yaw>.png (compose them with tools/radio-reel/compose.py).
import fs from 'node:fs';
import { loadPlaywright, findChrome, openOffice } from '../../tests/radio/lib.mjs';
import { gpuArgs } from './gpu.mjs';

const [outDir, movesArg, yawsArg, phasesArg] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const pw = loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'].concat(gpuArgs()) });
try {
  const N = Number(phasesArg || 6);
  const { page, errors } = await openOffice(browser, { agents: N, studio: false, graphics: '3d', viewport: { width: 1280, height: 720 } });
  await page.waitForFunction(() => window.VOStack && window.VOStack.on && window.VOStack.on(), null, { timeout: 30000 });
  const ids = movesArg ? movesArg.split(',') : await page.evaluate(() => window.VORadioMoves.MOVES.map((m) => m.id));
  const yaws = (yawsArg || '-30,60,150').split(',').map(Number);
  // the stage: N agents in a row on open floor, still (no simulation), each a phase of the move
  await page.evaluate((n) => {
    officeConfig.furniture = officeConfig.furniture.filter((f) => f.type !== 'desk');
    _invalidateStaticLayer(); buildCollisionGrid();
    agents.forEach((a, i) => {
      a.update = function () {};
      Object.assign(a, { x: 560 + i * 46, y: 470, targetX: 560 + i * 46, targetY: 470, _prevTargetX: 560 + i * 46, _prevTargetY: 470, isSitting: false,
        state: 'idle', idleAction: null, desk: { x: 560 + i * 46, y: 470 }, faceDir: 1, carryItem: null, _path: null });
    });
    window.__stage = { x: 560 + (n - 1) * 23, y: 450 };
  }, N);
  for (const id of ids) {
    await page.evaluate(([id, n]) => {
      const m = window.VORadioMoves.spec(id);
      agents.forEach((a, i) => { a._dancePreview = { move: id, t: i * m.beats / n, still: false }; a.isSitting = false; });
    }, [id, N]);
    for (const y of yaws) {
      await page.evaluate((yd) => {
        window.VOStack.setYaw(yd * Math.PI / 180);
        camera.zoom = 2.2; camera.x = window.__stage.x - W / 2; camera.y = window.__stage.y - H / 2; _cameraUserMoved(); clampCamera(); _markSceneDirty();
      }, y);
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${outDir}/${id}@${y}.png`, clip: { x: 160, y: 110, width: 860, height: 460 } });
    }
  }
  console.log('done', ids.length, 'moves; errors:', JSON.stringify(errors.slice(0, 5)));
} finally { await browser.close(); }
