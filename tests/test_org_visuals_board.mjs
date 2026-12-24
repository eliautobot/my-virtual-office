// The Branch Board as a piece of furniture: in the catalog with its types and colours, placed by a click in Edit office
// with the nearest branch on it, given another branch, turned, recoloured, changed to another type, copied, saved and
// loaded again; drawn inside its box at every turn; nobody's seat or walk is under it; a model for 3D in every type.
// Headless Chrome on the fixture office of test_org_visuals_lib.mjs. Skips without a browser.
// Run: PLAYWRIGHT_CORE_PATH=... node tests/test_org_visuals_board.mjs
import assert from 'node:assert/strict';
import { findChrome, launch, loadPlaywright, makeOffice, openPage, shot, skip, sleep, startOffice, tell } from './test_org_visuals_lib.mjs';

const NAME = 'test_org_visuals_board', playwright = loadPlaywright();
if (!playwright) skip(NAME, 'playwright-core is not installed (set PLAYWRIGHT_CORE_PATH)');
if (!findChrome()) skip(NAME, 'Chrome/Chromium was not found (set CHROME_PATH)');
let passed = 0;
const pass = name => { passed++; console.log('[PASS] ' + name); };

const browser = await launch(playwright);
try {
  const server = await startOffice(makeOffice({ n: 12, boards: false }));
  try {
    const { context, page, errors } = await openPage(browser, server, { mode: '2d' });

    // --- the piece itself: every type at every turn stays in its box, off the seats, with a look of its own ---
    const art = await page.evaluate(() => {
      const out = [];
      FURNITURE_VARIANTS.branchBoard.forEach(row => [0, 90, 180, 270].forEach(rotation => {
        const it = Object.assign({ id: 'p', x: 300, y: 300, branchId: 'ENG' }, _mkSplit(row.key).variant ? { variant: row.id } : {}, { type: 'branchBoard' }, rotation ? { rotation } : {});
        const c = document.createElement('canvas'); c.width = c.height = 600; const g = c.getContext('2d'), was = window.ctx; window.ctx = g;
        try { drawFurnitureItem(it, { staticOnly: true }); } finally { window.ctx = was; }
        const d = g.getImageData(0, 0, 600, 600).data, r = _getItemWorldRect(it); let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0, sum = 0;
        for (let y = 0; y < 600; y++) for (let x = 0; x < 600; x++) { const o = (y * 600 + x) * 4; if (d[o + 3] >= 200) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); sum = (sum * 31 + d[o] + d[o + 1] * 3 + d[o + 2] * 7) % 1000003; } }
        const foot = _itemFootprints(it), stand = _itemStandWorld(it)[0];
        out.push({ key: row.key, rotation, art: [x0, y0, x1, y1], box: [r.x, r.y, r.x + r.w, r.y + r.h], sum, foot: foot.length, standClear: !foot.some(f => stand.x > f.x && stand.x < f.x + f.w && stand.y > f.y && stand.y < f.y + f.h) });
      }));
      return out;
    });
    assert.equal(art.length, 12);
    for (const a of art) {
      assert.ok(a.art[0] >= a.box[0] - 2 && a.art[1] >= a.box[1] - 2 && a.art[2] <= a.box[2] + 2 && a.art[3] <= a.box[3] + 2, `${a.key} at ${a.rotation}: drawn ${a.art} in ${a.box}`);
      assert.ok(a.foot >= 1 && a.standClear, a.key + ': a footprint, and room to stand in front of it');
    }
    assert.equal(new Set(art.map(a => a.sum)).size, 12, 'every type looks different at every turn');
    pass('three types, four turns: drawn in the box, a footprint, a place to stand');

    // --- Edit office: find it, its types, place it ---
    await page.evaluate(() => toggleEditMode()); await page.waitForFunction(() => editMode && document.querySelector('.catalog-item[data-type="branchBoard"]'));
    const tile = await page.evaluate(() => { const t = document.querySelector('.catalog-item[data-type="branchBoard"]'), b = t.querySelector('.catalog-variant-toggle'); b.click();
      const list = document.getElementById('catalog-variants-branchBoard'); return { label: t.querySelector('.catalog-label').textContent, count: b.querySelector('.catalog-variant-count').textContent, cards: Array.from(list.querySelectorAll('.catalog-variant')).map(c => [c.dataset.type, c.querySelector('.catalog-variant-facts').textContent]) }; });
    assert.equal(tile.label, 'Branch Board'); assert.equal(tile.count, '3');
    assert.deepEqual(tile.cards, [['branchBoard', '1.5 × 0.4 tiles'], ['branchBoard~cork', '1.5 × 0.4 tiles'], ['branchBoard~screen', '1.5 × 0.3 tiles']]);
    await shot(page, 'board-catalog');
    const placed = await page.evaluate(() => {
      const put = (key, x, y) => { _selectCatalogItem(key); const n = officeConfig.furniture.length; handleEditClick(x, y); const f = officeConfig.furniture[officeConfig.furniture.length - 1]; if (placingType) _cancelPlacement(); return officeConfig.furniture.length > n ? { ...f } : null; };
      window.__put = put; return [put('branchBoard~cork', 230, 160), put('branchBoard', 560, 160)];
    });
    assert.equal(placed[0].variant, 'cork'); assert.equal(placed[0].branchId, 'ENG', 'the branch it stands with'); assert.equal(placed[1].branchId, 'OPS', 'the next one the branch near it');
    // on a desk or a seat it does not go
    const why = await page.evaluate(() => { const d = officeConfig.furniture.find(f => f.type === 'desk'); return [_placementProblem('branchBoard', d.x - 30, d.y - 40, 0, null), _placementProblem('branchBoard', d.x - 30, d.y - 19, 0, null)]; });
    assert.ok(why[0] && why[1], 'refused on a desk and on its seat: ' + why);
    pass('Edit office: in the catalog with its types, placed with the branch it stands by, refused on desks and seats');

    // --- its toolbar: branch, type, colour, turn, copy ---
    const id = placed[1].id;
    await page.evaluate(id => { _selectEditGroup([id], []); _updateFloatingToolbarPosition(); }, id); await sleep(150);
    const bar = await page.evaluate(() => Object.fromEntries(['ftb-branch-btn', 'ftb-variant-btn', 'ftb-color-btn', 'ftb-rotate-btn'].map(b => [b, !document.getElementById(b).hidden])));
    assert.deepEqual(bar, { 'ftb-branch-btn': true, 'ftb-variant-btn': true, 'ftb-color-btn': true, 'ftb-rotate-btn': true });
    const menu = await page.evaluate(() => { document.getElementById('ftb-branch-btn').click(); return Array.from(document.querySelectorAll('#branch-assign-menu .vo-ed-menu-item')).map(b => b.textContent.trim()); });
    assert.deepEqual(menu, ['Engineering', 'Operations', 'Business', 'Office'], 'every branch, no \'Unassigned\'');
    await shot(page, 'board-toolbar');
    await page.evaluate(() => { document.querySelectorAll('#branch-assign-menu .vo-ed-menu-item')[2].click(); });
    const edited = await page.evaluate(id => { const f = officeConfig.furniture.find(x => x.id === id), a = _setItemVariant(f, 'branchBoard~screen'), b = _setItemColor(f, 'walnut'); _rotateFurnitureItem(f); return { a, b, f: { ...f }, name: _furnitureItemName(f), undo: typeof _undoStack !== 'undefined' ? _undoStack.length : -1 }; }, id);
    assert.ok(edited.a && edited.b); assert.deepEqual([edited.f.branchId, edited.f.variant, edited.f.color, edited.f.rotation], ['BIZ', 'screen', 'walnut', 90]); assert.equal(edited.name, 'board Business');
    pass('toolbar: branch, type, colour and turn');

    // --- saved and loaded ---
    await page.waitForFunction(() => !window.VOSave || !VOSave.pending || !VOSave.pending()).catch(() => {}); await sleep(1500);
    assert.ok(server.stats.saved, 'the layout was saved');
    const saved = server.stats.saved.furniture.find(f => f.id === id); assert.deepEqual([saved.branchId, saved.variant, saved.color, saved.rotation], ['BIZ', 'screen', 'walnut', 90]);
    await page.evaluate(() => toggleEditMode());
    server.office.config = { ...server.office.config, ...server.stats.saved }; await context.close();
    const again = await openPage(browser, server, { mode: '2d' });
    const back = await again.page.evaluate(id => ({ ...officeConfig.furniture.find(f => f.id === id) }), id); assert.deepEqual([back.branchId, back.variant, back.color, back.rotation], ['BIZ', 'screen', 'walnut', 90]);
    pass('saved, and the same after a reload');

    // --- its numbers, live ---
    const cork = placed[0].id, face = () => again.page.evaluate(id => { const f = officeConfig.furniture.find(x => x.id === id), i = _branchBoardInfo(f); return [i.name, i.level, i.open, i.waiting, i.blocked, i.done]; }, cork);
    assert.deepEqual(await face(), ['Engineering', '', null, null, null, null], 'nothing known: nothing made up');
    const px = () => again.page.evaluate(id => { const f = officeConfig.furniture.find(x => x.id === id), p = VOLifeHost.worldToCanvas(f.x, f.y), s = VOLifeHost.scale(); return Array.from(canvas.getContext('2d').getImageData(p.x * DPR, p.y * DPR, 60 * s * DPR, 38 * s * DPR).data).reduce((a, v, i) => (a * 31 + v * (i % 7 + 1)) % 1000003, 7); }, cork);
    const before = await px(); await tell(server, again.page, { type: 'branch.health', branch: 'ENG', level: 'stuck', open: 4, waiting: 1, blocked: 2, done: 130 }); await sleep(2500);
    assert.deepEqual(await face(), ['Engineering', 'stuck', 4, 1, 2, 130]); assert.notEqual(await px(), before, 'painted again');
    assert.deepEqual(errors.concat(again.errors), []); await again.context.close();
    pass('its numbers come from the events, and are painted when they change');

    // --- 3D: a model for every type (never the stand-in), the face as a sheet of its own ---
    server.office.config.furniture = server.office.config.furniture.filter(f => f.type !== 'branchBoard').concat([undefined, 'cork', 'screen'].map((variant, i) => ({ id: 'b' + i, type: 'branchBoard', x: 120 + i * 160, y: 110, branchId: ['ENG', 'OPS', 'BIZ'][i], ...(variant ? { variant } : {}) })));
    for (const mode of ['3d', '3dhi-smooth']) {
      const p = await openPage(browser, server, { mode });
      await tell(server, p.page, { type: 'branch.health', branch: 'ENG', level: 'busy', open: 4 }); await sleep(600);
      const m = await p.page.evaluate(() => { const S = VOStack, keys = Object.keys(S.state.meshes).filter(k => S.state.meshes[k].alive);
        return { boards: keys.filter(k => k.startsWith('f|branchBoard')).length, standIn: keys.filter(k => k.includes('stand-in')).length, faces: keys.filter(k => k.startsWith('org|face|')),
          curved: S.highForm ? [undefined, 'cork', 'screen'].map(v => { const g = S.highForm({ owner: 'f|branchBoard', form: { type: 'branchBoard', variant: v }, n: 1, ox: 0, oy: 0, oz: 0, w: 1, d: 1 }, 1, 512); return !!(g && g.norm && g.idx.length > 600); }) : null }; });
      assert.equal(m.boards, 3); assert.equal(m.standIn, 0); assert.ok(m.faces.length >= 3 && m.faces.some(k => k.includes('Engineering/')), 'faces: ' + m.faces);
      if (mode === '3dhi-smooth') assert.deepEqual(m.curved, [true, true, true], 'curved forms');
      assert.deepEqual(p.errors, []); await shot(p.page, 'boards-' + mode); await p.context.close();
    }
    pass('3D: a model for each type and curved forms in Smooth');
  } finally { await server.close(); }
} finally { await browser.close(); }
console.log(passed + ' passed');
