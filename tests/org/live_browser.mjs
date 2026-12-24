// The story as the person at the screen lives it (needs the integrated build): real Chrome, real clicks, real lab agents.
// Nothing here calls a human route: what the person does goes through the page. The agents act through their own door.
//
// Run: tests/tools/org-lab.sh test browser      (pictures in $ORG_LAB_HOME/browser)
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIND, openChrome } from './orglab/chrome.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { ORG_URL, ORG_LAB_ROOT, ORG_LAB_MODEL, ORG_LAB_HOME = '/tmp/mvo-org-qa' } = process.env;
if (!ORG_URL || !ORG_LAB_ROOT || !ORG_LAB_MODEL) { console.error('run this with tests/tools/org-lab.sh test browser'); process.exit(2); }
if (!/^http:\/\/127\.0\.0\.1:19\d\d\d$/.test(ORG_URL)) { console.error(`refusing ${ORG_URL}: only a lab on this machine`); process.exit(2); }
const SHOTS = path.join(ORG_LAB_HOME, 'browser');
mkdirSync(SHOTS, { recursive: true });
const PAGES = 20, TABS = 4, tag = 'BROWSER' + Math.random().toString(36).slice(2, 8).toUpperCase();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

let failed = 0;
async function check(name, body) {
  try { await body(); console.log(`ok   ${name}`); return true; } catch (error) { failed++; console.log(`FAIL ${name}\n     ${String(error.stack || error).split('\n').slice(0, 4).join('\n     ')}`); return false; }
}
function must(truth, words) { if (!truth) throw new Error(words); }

const team = JSON.parse(execFileSync('python3', [path.join(HERE, 'orglab', 'setup_team.py')], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 300000 }));
async function act(worker, tool, args) {
  const reply = await fetch(`${ORG_URL}/api/org/agent/${tool}`, { method: 'POST', body: JSON.stringify(args),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + team[worker].agentKey } });
  const body = await reply.json();
  must(reply.ok, `${worker} ${tool}: ${reply.status} ${JSON.stringify(body)}`);
  return body;
}

const chrome = await openChrome(ORG_LAB_HOME);
const title = `Check the riser plan ${tag}`, evil = `<img src=x onerror="window.__owned=1"><b>${tag}</b>`;
let page, job;
try {
  page = await chrome.page(ORG_URL);
  await check('key O opens the company window, with its four parts', async () => {
    await page.until('the office to be ready', 'return !!(window.VOOrg && document.querySelector("canvas"))', 60000);
    await wait(1500);
    await page.key('o');
    await page.until('the window', `${FIND} return !!companyWindow()`);
    const tabs = await page.run(`${FIND} return [...companyWindow().querySelectorAll('[role=tab]')].filter(seen).map(nameOf)`);
    for (const name of ['Company', 'Branches', 'Jobs', 'Inbox']) must(tabs.some((t) => t.startsWith(name)), `no tab ${name}: ${tabs}`);
    await page.picture(path.join(SHOTS, '1-company.png'));
  });

  await check('a job an agent asks for appears without a reload', async () => {
    await page.click(/^jobs/i);
    await act('main', 'request_work', { title, goal: 'Look for wrong slopes', done_when: 'Every node was looked at', to_agent: team.astra.key });
    await page.until('the new job on the page', `${FIND} return companyWindow().innerText.includes(${JSON.stringify(title)})`, 10000);
  });

  await check('the job says who has it, what it waits on and what was said', async () => {
    const seen = await act('astra', 'look_around', {});
    job = JSON.stringify(seen).match(/job_[A-Za-z0-9]+/g).pop();
    await act('astra', 'answer_work', { job, answer: 'accept' });
    await act('astra', 'update_work', { job, state: 'working' });
    await act('astra', 'send_message', { job, text: evil });
    await act('main', 'share_file', { job, name: 'riser-plan.txt', text: 'node 12: 3 %' });
    await act('astra', 'update_work', { job, state: 'waiting', waiting_kind: 'agent', waiting_on: team.main.key, note: 'Which standard applies?' });
    await page.click(new RegExp(tag));
    for (const words of [team.astra.name, team.main.name, 'Which standard applies?', tag]) await shows(page, words);
    await page.picture(path.join(SHOTS, '2-job.png'));
    await page.click(/^files/i);
    await shows(page, 'riser-plan.txt');
    await page.click(/^conversation/i);
  });

  await check('what others wrote is shown as text, never run', async () => {
    await page.until('the message as text', `${FIND} return companyWindow().innerText.includes('<img src=x onerror=')`, 10000);
    must(!(await page.run('return window.__owned')), 'a message ran as code in the page');
    must(!(await page.run(`${FIND} return !!companyWindow().querySelector('img[src="x"]')`)), 'a message became an element of the page');
  });

  await check('a question for a person reaches the inbox, and the answer the agent', async () => {
    await act('astra', 'update_work', { job, state: 'working' });
    await act('astra', 'ask_person', { job, title: `May I order the valve ${tag}?`, detail: 'It costs 500.' });
    await page.click(/^inbox/i);
    await page.click(/^waiting for you/i);
    await shows(page, `May I order the valve ${tag}?`);
    await page.picture(path.join(SHOTS, '3-question.png'));
    await page.click(/^(yes|approve|ok)\b/i, { near: `May I order the valve ${tag}?` });
    await wait(800);
    const again = await page.run(`${FIND} return !!spotOf('^(send|yes|approve|confirm)\\\\b', 'i', 0, 'May I order the valve ${tag}?')`);
    if (again) await page.click(/^(send|yes|approve|confirm)\b/i, { near: `May I order the valve ${tag}?` });   // (a form with room for a word)
    const note = await noteFor('astra', `May I order the valve ${tag}?`);
    must(/yes|approved/i.test(note), `the agent was not told yes: ${note.slice(-600)}`);
  });

  await check('review by somebody else, then done, live on the page', async () => {
    await act('astra', 'update_work', { job, state: 'review', result: 'Node 12 has the wrong slope.' });
    const reviewer = (await noteHolder(`Check the riser plan ${tag}`, ['vega', 'ops']));
    await act(reviewer, 'update_work', { job, state: 'done', result: 'Checked: node 12 has the wrong slope.' });
    await page.click(/^jobs/i);
    await page.until('the finished job', `${FIND} return /done|finished/i.test(companyWindow().innerText)`, 15000);
  });

  await check('a reload shows the same company', async () => {
    await page.go(ORG_URL);
    await page.until('the office to be ready', 'return !!window.VOOrg', 60000);
    await page.run(`window.VOOrg.openJob(${JSON.stringify(job)})`);
    for (const words of [title, 'node 12 has the wrong slope']) await shows(page, words);
    await page.click(/^files/i);
    await shows(page, 'riser-plan.txt');
    must(!(await page.run('return window.__owned')), 'a message ran as code after the reload');
  });

  await check('on a phone it fits, and every control is big enough for a finger', async () => {
    const phone = await chrome.page(ORG_URL, { width: 390, height: 800, touch: true });
    await phone.until('the office to be ready', 'return !!window.VOOrg', 60000);
    await phone.run(`window.VOOrg.openJob(${JSON.stringify(job)})`);
    await phone.until('the job', `${FIND} return (companyWindow()?.innerText || '').includes('${tag}')`, 15000);
    await wait(600);
    await phone.picture(path.join(SHOTS, '4-phone.png'));
    const report = await phone.run(`${FIND} const w = companyWindow(), r = w.getBoundingClientRect();
      return { left: r.left, right: r.right, wide: document.documentElement.scrollWidth, inner: [...w.querySelectorAll('*')].filter((e) => seen(e) && e.getBoundingClientRect().right > 391).length,
        small: controls(w).filter((e) => { const b = e.getBoundingClientRect(); return (b.height < 43.5 || b.width < 43.5) && !(e.tagName === 'A' && getComputedStyle(e).display === 'inline'); }).map((e) => nameOf(e) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)) }`);
    must(report.left >= -1 && report.right <= 391 && report.wide <= 391, `the window does not fit 390 px: ${JSON.stringify(report)}`);
    must(!report.small.length, `controls smaller than 44 px: ${report.small.slice(0, 12).join('; ')}`);
    must(!phone.troubles.length, phone.troubles.slice(0, 5).join(' | '));
    await phone.close();
  });

  await check(`${PAGES} people, each in a browser of their own, all see a new job`, () => allSee(PAGES, true));
  await check(`one person with ${TABS} tabs of the office sees it in each of them`, () => allSee(TABS, false));

  await check('no error on the page all the while', async () => { must(!page.troubles.length, page.troubles.slice(0, 6).join(' | ')); });
} finally {
  await chrome.close();
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

/** These words stand in the company window (whatever their case). */
async function shows(where, words, timeout = 15000) {
  await where.until(`"${words}" in the window`, `${FIND} return (companyWindow()?.innerText || '').toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`, timeout);
}

async function noteFor(worker, words, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const { rows } = await (await fetch(`${ORG_LAB_MODEL}/lab/log?worker=${worker}&notes=1`)).json();
    const hit = rows.find((row) => row.first && row.text.includes(words));
    if (hit) return hit.text;
    await wait(300);
  }
  throw new Error(`${worker} got no note with "${words}" in ${timeout / 1000} s`);
}

/** Open pages, ask for a job, and every page must show it. alone: each page has its own browser session, so its own share of
 *  connections; tabs of one browser share six of them for one address, and every live stream keeps one. */
async function allSee(count, alone) {
  const pages = [], news = `For ${count} pages ${tag}`, late = [];
  try {
    for (let n = 0; n < count; n++) {
      const one = await chrome.page(ORG_URL, { alone, load: false });
      pages.push(one);
      if (n % 5 === 4 || n === count - 1) await Promise.all(pages.slice(-(n % 5 + 1)).map((p) => p.until('the office to be ready', 'return !!window.VOOrg', 90000).catch((e) => late.push(String(e).slice(0, 80)))));
    }
    await Promise.all(pages.map((p) => p.run("if (window.VOOrg) window.VOOrg.open({ tab: 'jobs', section: 'open' })")));
    await wait(3000);
    await act('main', 'request_work', { title: news, goal: 'Be seen', done_when: 'Seen', to_agent: team.vega.key });
    const begun = Date.now(), deaf = [];
    await Promise.all(pages.map((p, n) => p.until('the job', `${FIND} return (companyWindow()?.innerText || '').includes(${JSON.stringify(news)})`, 25000).catch(() => deaf.push(n))));
    if (deaf.length) {
      const told = [];
      for (const n of deaf.slice(0, 3)) told.push(`page ${n}: streams held ${pages[n].streams.size}, refused ${pages[n].refused.slice(0, 3).join(' ') || 'nothing'}, says: ${(await pages[n].words()).slice(0, 120)}`);
      throw new Error(`${deaf.length} of ${count} pages never showed it (${late.length} did not even load). ${told.join(' || ')}`);
    }
    console.log(`     every page showed it within ${((Date.now() - begun) / 1000).toFixed(1)} s; live streams of one page: ${[...pages[0].streams].join(' ')}`);
  } finally {
    for (const p of pages) await p.close();
  }
}

async function noteHolder(words, workers) {
  return Promise.any(workers.map((worker) => noteFor(worker, words).then(() => worker)));
}
