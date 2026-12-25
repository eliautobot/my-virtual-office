// One headless Chrome for the browser suite, driven over a pipe (no debugging port, no extra package). Its profile and home are
// scratch folders and it can resolve no name: the lab's office on 127.0.0.1 is the only thing it can open.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

const PROGRAM = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export async function openChrome(base) {
  const home = mkdtempSync(path.join(base, 'chrome-'));
  const child = spawn(PROGRAM, ['--headless=new', '--no-sandbox', '--remote-debugging-pipe', '--user-data-dir=' + path.join(home, 'profile'),
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--disable-component-update',
    '--disable-extensions', '--mute-audio', '--force-prefers-reduced-motion', '--lang=en-US',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'],
  { env: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', TMPDIR: home }, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true });
  const waiting = new Map(), listeners = new Set();
  let next = 0, rest = '';
  child.stdio[4].on('data', (data) => {
    const parts = (rest + data).split('\0');
    rest = parts.pop();
    for (const part of parts) {
      const message = JSON.parse(part), call = waiting.get(message.id);
      if (call) {
        waiting.delete(message.id);
        if (message.error) call.fail(new Error(`${call.method}: ${message.error.message}`)); else call.done(message.result);
      } else for (const hear of listeners) hear(message);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    waiting.set(++next, { done, fail, method });
    child.stdio[3].write(JSON.stringify({ id: next, method, params, sessionId }) + '\0');
  });
  return {
    page: (url, options) => openPage({ send, listeners }, url, options),
    async close() {
      const gone = new Promise((done) => child.once('exit', done));
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      await gone;
      for (let i = 0; i < 20; i++) {   // (its helpers may still write for a moment)
        try { rmSync(home, { recursive: true, force: true }); return; } catch { await wait(200); }
      }
    },
  };
}

async function openPage({ send, listeners }, url, { width = 1280, height = 860, touch = false, alone = false, load = true } = {}) {
  // (alone: a browser session of its own, with its own cookies and connections, as another person's browser has)
  const session = alone ? { browserContextId: (await send('Target.createBrowserContext')).browserContextId } : {};
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true, ...session });   // (its own window: in sight, not a hidden tab)
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  const troubles = [], refused = [], streams = new Set();   // streams: the live ones the page holds now
  const streamOf = new Map();   // refused: everything the office answered with an error, its streams above all
  listeners.add((message) => {
    if (message.sessionId !== sessionId) return;
    const p = message.params;
    if (message.method === 'Runtime.exceptionThrown') troubles.push('exception: ' + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    if (message.method === 'Runtime.consoleAPICalled' && p.type === 'error') troubles.push('console: ' + p.args.map((a) => a.value ?? a.description).join(' '));
    if (message.method === 'Network.responseReceived' && p.response.status === 200 && p.response.mimeType === 'text/event-stream') {
      const name = new URL(p.response.url).pathname;
      streamOf.set(p.requestId, name);
      streams.add(name);
    }
    if (['Network.loadingFinished', 'Network.loadingFailed'].includes(message.method)) streams.delete(streamOf.get(p.requestId));
    if (message.method === 'Network.responseReceived' && p.response.status >= 400) refused.push(`${p.response.status} ${new URL(p.response.url).pathname}`);
    if (message.method === 'Network.responseReceived' && p.response.status >= 400 && p.response.url.includes('/api/org/')) troubles.push(`${p.response.status} ${p.response.url}`);
  });
  await Promise.all([call('Page.enable'), call('Runtime.enable'), call('Network.enable')]);
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
  if (touch) await call('Emulation.setTouchEmulationEnabled', { enabled: true });

  const page = {
    troubles, refused, streams,
    async run(expression) {
      const answer = await call('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
      if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
      return answer.result.value;
    },
    async until(what, expression, timeout = 20000) {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        last = await page.run(expression);
        if (last) return last;
        await wait(150);
      }
      throw new Error(`${what} did not happen in ${timeout / 1000} s; the window says: ${(await page.words()).slice(0, 900)}`);
    },
    async go(address) {
      await call('Page.navigate', { url: address });
      await page.until('the page to load', "return document.readyState === 'complete' && !!document.body && location.protocol !== 'about:'", 60000);
    },
    /** What a person reads in the company window. */
    words: () => page.run(FIND + "const w = companyWindow(); return w ? w.innerText.replace(/\\s+/g, ' ') : '(no company window)'"),
    /** A real mouse click on the one visible control with this name (its label or its words) in the window. */
    async click(name, { nth = 0, near = '' } = {}) {
      const spot = await page.until(`a control named ${name}`, `${FIND} return spotOf(${JSON.stringify(name.source)}, ${JSON.stringify(name.flags)}, ${nth}, ${JSON.stringify(near)})`);
      for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
      return spot.name;
    },
    /** A real mouse click on the first element of the page with this selector (and these words) that is in sight, holds still
     *  and is not covered: what a person can click. */
    async tap(css, words = '') {
      const spot = await page.until(`${css} ${words}`, `const e = [...document.querySelectorAll(${JSON.stringify(css)})].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled && getComputedStyle(e).visibility !== 'hidden' && (e.innerText || e.getAttribute('aria-label') || '').includes(${JSON.stringify(words)}); });
        if (!e) return null;
        e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        const at = () => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, was = at();
        await new Promise((done) => setTimeout(done, 90));
        const now = at(), top = document.elementFromPoint(now.x, now.y);
        return now.x === was.x && now.y === was.y && top && (e.contains(top) || top.contains(e)) ? now : null;`);
      for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
    },
    /** The mouse at a point of the page: moved there, or pressed and let go. */
    async point(x, y, press = false) {
      for (const type of press ? ['mousePressed', 'mouseReleased'] : ['mouseMoved']) await call('Input.dispatchMouseEvent', { type, x, y, ...(press ? { button: 'left', clickCount: 1 } : {}) });
    },
    async key(key, code = 'Key' + key.toUpperCase()) {
      for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, code, text: type === 'keyDown' && key.length === 1 ? key : undefined, windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : key === 'Escape' ? 27 : 13 });
    },
    async type(text) { await call('Input.insertText', { text }); },
    async picture(file) {
      const { data } = await call('Page.captureScreenshot', { format: 'png' });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() {
      await send('Target.closeTarget', { targetId });
      if (session.browserContextId) await send('Target.disposeBrowserContext', session);
    },
  };
  if (load) await page.go(url); else await call('Page.navigate', { url });
  return page;
}

// Runs in the page. The company window is found as a person would name it: the visible dialog or region called Company.
const FIND = `
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const nameOf = (e) => (e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ').trim() || e.innerText || e.title || '').replace(/\\s+/g, ' ').trim();
  const companyWindow = () => [...document.querySelectorAll('[role=dialog],[role=region],section,aside')].find((e) => seen(e) && /^company/i.test(nameOf(e)) && e.querySelector('[role=tab]'));
  const controls = (root) => [...root.querySelectorAll('button,a[href],[role=button],[role=tab],[role=option],[role=menuitem],input,textarea,select,summary')].filter((e) => seen(e) && !e.disabled);
  const spotOf = (source, flags, nth, near) => {
    const root = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(seen).filter((e) => e.getAttribute('aria-modal') === 'true').pop() || companyWindow();
    if (!root) return null;
    const wanted = new RegExp(source, flags);
    let hits = controls(root).filter((e) => wanted.test(nameOf(e)) || wanted.test(e.placeholder || ''));
    if (near) hits = hits.filter((e) => { for (let up = e; up && up !== root; up = up.parentElement) if (up.innerText && up.innerText.includes(near)) return true; return false; });
    const e = hits[nth];
    if (!e) return null;
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, name: nameOf(e) };
  };`;
export { FIND };
