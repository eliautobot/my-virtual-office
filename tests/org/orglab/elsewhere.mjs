// Somebody else's program at work with an agent of the lab, while the office only looks on: a client of its own (this tree's adapter
// of that provider, with a connection and data of its own) starts one turn in a new chat and waits for its end. It has to run in the
// lab's network:   nsenter -t <a process of the lab> -U -n --preserve-credentials node elsewhere.mjs <kind> '<json>'
//   json: { agentKey, input, config, secrets }     prints { ended, session, files } or { error }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const [kind, said] = process.argv.slice(2), p = JSON.parse(said), data = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-elsewhere-'));
process.env.VO_PROVIDER_DATA = data;
const { default: adapter } = await import('../../../app/provider-layer/server/providers/' + kind + '/adapter.js');
const kept = {}, base = () => ({ connectionId: 'elsewhere', label: 'Elsewhere', allowPrivate: true, config: p.config, secrets: { ...p.secrets, ...kept } });
let end, state = ''; const ended = new Promise(r => { end = r; }), runId = randomUUID(), names = [];
adapter.attach({ emit: e => {
  if (e.type === 'provider.status') state = e.state;
  if (e.runId === runId && e.type === 'tool.start') names.push(e.name);
  if (e.runId === runId && e.type === 'approval.requested') adapter.approve({ ...base(), agentKey: p.agentKey, runId, approvalId: e.approvalId, approved: true, decision: 'allow-once' }).catch(() => {});
  if (e.runId === runId && e.type === 'run.end') end(e);
}, persist: (_id, field, value) => { kept[field] = value; } });
const quit = async (out, code) => { console.log(JSON.stringify(out)); await Promise.race([adapter.shutdown?.(), new Promise(r => setTimeout(r, 2000))]).catch(() => {}); fs.rmSync(data, { recursive: true, force: true }); process.exit(code); };
try {
  for (let i = 0; i < 60 && state !== 'connected'; i++) { await adapter.connect?.(base()).catch(() => {}); await new Promise(r => setTimeout(r, 300)); }
  const r = await adapter.run({ ...base(), agentKey: p.agentKey, sessionKey: '@new', runId, input: p.input, text: p.input });
  const e = await Promise.race([ended, new Promise((_r, no) => setTimeout(() => no(new Error('no end in 60 s')), 60000))]);
  await quit({ ended: e.status, session: r?.sessionKey || e.sessionKey || '', steps: names, ...(e.error ? { error: e.error } : {}) }, 0);
} catch (e) { await quit({ error: String(e?.message || e) }, 1); }
