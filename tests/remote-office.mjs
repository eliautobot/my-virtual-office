// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Run an isolated office, real provider helper + proxy against a loopback native API double.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import http from 'node:http';

export async function remoteOffice(kind,config,handler,test) {
  const key=randomUUID(), children=[], errors=[];
  const server=http.createServer(async(req,res)=>{
    try {
      const chunks=[];
      for await (const x of req) chunks.push(x);
      const binary=req.headers['content-type']?.startsWith('multipart/form-data;');
      const data=binary?Buffer.concat(chunks):chunks.length?JSON.parse(Buffer.concat(chunks)):null;
      const [status,body]=await handler({key,req,res,data});
      res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(body));
    } catch (e) { errors.push(e); res.writeHead(500).end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  async function until(fn, label) {
    const limit = Date.now() + 35000;
    while (Date.now() < limit) {
      for (const c of children) assert(!c.error && c.proc.exitCode == null && !c.proc.signalCode,
        c.error?.message || c.name + ' exited before ' + label);
      const result = await fn();
      if (result) return result;
      await wait(120);
    }
    throw Error('Timed out waiting for ' + label);
  }
  async function launch(name, python, fixture) {
    const home = await mkdtemp(join(tmpdir(), 'office-api-'));
    const script = fileURLToPath(new URL('fixtures/' + fixture, import.meta.url));
    const proc = spawn(python, ['-B', '-u', script], {
      cwd: home, env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, VO_UPDATE_CHECK: '0', LOGURU_LEVEL: 'WARNING',
        PYTHONPATH:process.env.PYTHONPATH }, stdio: ['pipe', 'pipe', 'inherit'],
    });
    const c = { name, proc, home };
    children.push(c);
    c.end = new Promise(done => proc.once('close', done));
    proc.once('error', e => { c.error = e; });
    createInterface({input:proc.stdout}).on('line', line => {
      if (line.startsWith('PORT=')) c.url = 'http://127.0.0.1:' + Number(line.slice(5));
      if (line === 'RESTARTED') c.restarted = true;
    });
    proc.stdin.on('error', e => { c.error = e; });
    await until(() => c.url, name);
    return c;
  }
  try {
    const office = await launch('office', 'python3', 'mausbot/office.py');
    async function call(path, body, status = 200) {
      const raw = Buffer.isBuffer(body);
      const res = await fetch(office.url + '/api/' + path, { method: body ? 'POST' : 'GET', redirect: 'error',
        headers:{ 'Content-Type':raw ? 'application/octet-stream' : 'application/json' },
        body:raw ? body : JSON.stringify(body), signal:AbortSignal.timeout(30000) });
      const text = await res.text();
      assert(!text.includes(key), 'credential in office response');
      assert.equal(res.status, status, path + ' ' + res.status + ': ' + text.slice(0,220));
      return JSON.parse(text);
    }
    const list = () => call('agent-providers');
    assert((await list()).kinds.some(k => k.id === kind && k.implemented && k.addable));
    const { id } = await call('connections', { kind:kind, scope:'installation', label:'Lab',
      config:{ url,...config }, secrets:{secret:key} });
    const ready = () => until(async () => {
      const p = (await list()).providers.find(x => x.id === id);
      if (p?.status?.state === 'error') throw Error(p.status.detail);
      return p?.status?.state === 'connected' && p.agents.length && p;
    }, 'agent desk');
    const p = await ready();
    const agent = p.agents[0].id;
    const menu = (method, params = {}, status) => call('agent-providers/call', { id, method, params }, status);
    const { session: { id:session } } = await call('chat-sessions/create', { agent, label:'Lab' });
    const send = (input, opts) => call('providers/runs', { agent, session, input, ...opts });
    async function finish({runId}, status = 'ok') {
      const events = await until(async () => {
        const batch = await call('providers/runs/events?run=' + runId + '&since=0');
        return batch.done && batch.events.map(e => e.event);
      }, 'native reply');
      const ends = events.filter(e => e.type === 'run.end');
      assert.equal(ends.length, 1);
      assert.equal(ends[0].status,status,ends[0].error);
      return ends[0];
    }
    await test({id,agent,session,menu,call,list,ready,p,finish,send,url,until});
    await call('agent-providers/remove',{id});
    assert(!(await list()).providers.some(c=>c.id===id));
  } finally {
    server.close();
    server.closeAllConnections();
    for (const c of children.reverse()) {
      c.proc.stdin.end();
      const timer = setTimeout(() => c.proc.kill('SIGKILL'), 10000);
      await c.end;
      clearTimeout(timer);
      await rm(c.home, {recursive:true,force:true,maxRetries:3});
    }
  }
  if (errors.length) throw errors[0];
}
