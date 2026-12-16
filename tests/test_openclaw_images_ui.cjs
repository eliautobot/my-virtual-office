// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Standalone browser test. Never visit or call a real provider.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const root = path.resolve(__dirname, '../app/provider-layer/client');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR42mP8z8DAwMAAAAYIAQFyPMoyAAAAAElFTkSuQmCC';

(async () => {
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome', headless:true });
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({viewport:{width,height:780},acceptDownloads:true});
      const errors = [];
      page.setDefaultTimeout(5000);
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'office.invalid') { errors.push(url.hostname);return route.abort(); }
        if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/css/oc-office.css"><main></main>'});
        if (!/^\/(?:css|js)\/[\w./-]+$/.test(url.pathname)) return route.abort();
        return route.fulfill({path:path.join(root,url.pathname)});
      });
      await page.goto('https://office.invalid/');
      await page.evaluate(async png => {
        const { workspace } = await import('/js/ui/providers/openclaw-workspace.js');
        const file = 'design/diagram.html';
        window.eventsSeen = [];
        window.response = {previewKind:'image',mimeType:'image/png',content:png,size:atob(png).length,
          url:'https://private.invalid/', editable:true, stamp:'invalid'};
        const ctx = { access:'full', supports:()=>true, call:async (method,params) => {
          window.eventsSeen.push(method);
          if (method === 'session.inspect') return {rows:[{name:file,path:file}]};
          if (method === 'session.readFile' && params.path === file) return window.response;
          throw new Error(method);
        }};
        await workspace(document.querySelector('main'),ctx,{key:'agent:demo:test',agentId:'demo',sessionId:'sid'},'files');
      }, png);
      const click = name => page.locator('[data-ws="'+name+'"]').click();
      await click('view');
      const panel = page.locator('.oc-editor');
      await panel.getByText(/2 × 1 .*Read only/).waitFor();
      assert.equal(await panel.locator('textarea,[data-ws=edit]').count(),0);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      const [download] = await Promise.all([page.waitForEvent('download'),click('download')]);
      assert.equal(download.suggestedFilename(),'diagram.png');
      assert.deepEqual(await fs.readFile(await download.path()),Buffer.from(png,'base64'));
      assert.deepEqual(await page.evaluate(()=>window.eventsSeen),['session.inspect','session.readFile']);
      await page.evaluate(()=>{window.response.content='A'.repeat(window.response.content.length);});
      await click('reload');
      await panel.getByRole('alert').waitFor();
      assert.ok(await panel.locator('[data-ws=download]').isDisabled());
      await page.evaluate(()=>{window.response.mimeType='image/svg+xml';});
      await click('reload');
      await panel.getByText('Unsupported image preview.').waitFor();
      assert.equal(await panel.locator('img,[data-ws=download]').count(),0);
      await click('back');
      await page.locator('[data-ws=view]').waitFor();
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('Workspace image preview, local download and format guards passed at '+width+' px');
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
