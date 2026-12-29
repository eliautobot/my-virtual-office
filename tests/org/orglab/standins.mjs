// Stand-ins for the three agent servers the lab cannot run for real: Letta (v1 agents and conversations, token stream), Agent
// Zero (its External API) and Paperclip (one board chat per agent). Each speaks the part of its documented API that the
// office's adapter uses and keeps conversations the way the real one does; the words come from the scripted model (model.py),
// which is given the whole conversation, as a real one would be. They take their first conversations from nothing: a restart
// forgets them all (the lab's way to lose a chat at the provider).
// node standins.mjs --model <url> --letta <port> --zero <port> --paper <port> --key <secret> --state <file>
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const arg = name => process.argv[process.argv.indexOf('--' + name) + 1], KEY = arg('key'), MODEL = arg('model');
const now = () => new Date().toISOString();
const was = existsSync(arg('state')) ? JSON.parse(readFileSync(arg('state'), 'utf8')) : null;      // (after a restart: the same agents)
const letta = { agent: was?.agent || 'agent-' + randomUUID(), conversations: new Map() }, zero = { contexts: new Map() };
const paper = { company: was?.paper.company || randomUUID(), agent: was?.paper.agent || randomUUID(), user: 'board-lab', issue: null, comments: [], attachments: [], runs: new Map() };
/** What a test looks at: which conversations each one holds, and every word in them. */
function keep() {
  const state = { agent: letta.agent, letta: [...letta.conversations.values()].map(c => ({ id: c.id, said: c.said.map(m => m.text) })), zero: [...zero.contexts.values()].map(c => ({ id: c.id, said: c.said.map(m => m.text) })),
    paper: { company: paper.company, agent: paper.agent, issue: paper.issue?.id || null, said: paper.comments.map(c => c.body) } };
  writeFileSync(arg('state') + '.new', JSON.stringify(state)); renameSync(arg('state') + '.new', arg('state'));
}
/** The next words of a conversation: said is [{ role, text, images }]. */
async function think(worker, said, signal) {
  const messages = said.map(m => ({ role: m.role, content: m.images?.length ? [{ type: 'text', text: m.text }, ...m.images.map(url => ({ type: 'image_url', image_url: { url } }))] : m.text }));
  const r = await fetch(MODEL + '/chat/completions', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'worker-' + worker, messages, tools: [{ type: 'function', function: { name: 'lab', parameters: {} } }] }) });
  if (!r.ok) throw new Error('model ' + r.status);
  return (await r.json()).choices[0].message.content;
}
const serve = (port, handler) => http.createServer(async (req, res) => {
  const json = (status, body) => { if (!res.headersSent && !res.destroyed) res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body)); };
  try {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks), form = /^multipart\//.test(req.headers['content-type'] || '');
    const u = new URL(req.url, 'http://lab'), answer = await handler({ req, res, path: u.pathname, q: u.searchParams, method: req.method, data: form ? raw : raw.length ? JSON.parse(raw) : null });
    if (answer) json(...answer);
  } catch (e) { console.error(req.method, req.url, e); json(500, { error: 'stand-in: ' + e.message }); }
  finally { keep(); }
}).listen(port, '127.0.0.1');

// ---------------------------------------------------------------- Letta
const lettaAgent = () => ({ id: letta.agent, name: 'Letty', agent_type: 'letta_v1_agent', model: 'lab/lab', description: 'Letta lab agent', llm_config: { context_window: 32768 }, tools: [] });
const lettaView = c => ({ id: c.id, agent_id: letta.agent, summary: c.summary, created_at: c.at, archived: false });
serve(arg('letta'), async ({ req, res, path, q, method, data }) => {
  if (req.headers.authorization !== 'Bearer ' + KEY) return [401, { detail: 'no' }];
  if (path === '/v1/agents/') return [200, q.has('after') ? [] : [lettaAgent()]];
  if (path === '/v1/agents/count') return [200, 1];
  if (path === '/v1/agents/' + letta.agent) return [200, lettaAgent()];
  if (path === '/v1/agents/' + letta.agent + '/core-memory/blocks') return [200, []];
  if (path === '/v1/runs/') return [200, []];
  if (path === '/v1/conversations/' && method === 'GET') return [200, q.get('agent_id') === letta.agent ? [...letta.conversations.values()].reverse().map(lettaView) : []];
  if (path === '/v1/conversations/' && method === 'POST') { const c = { id: 'conv-' + randomUUID(), at: now(), summary: '', said: [], log: [], run: null }; letta.conversations.set(c.id, c); return [200, lettaView(c)]; }
  const [, id, what] = /^\/v1\/conversations\/([^/]+)(?:\/(messages|cancel))?$/.exec(path) || [], c = letta.conversations.get(id);
  if (!c) return [404, { detail: 'Conversation not found' }];
  if (!what) { if (method === 'DELETE') { letta.conversations.delete(id); return [200, {}]; } return [200, lettaView(c)]; }
  if (what === 'cancel') { if (!c.run) return [400, { detail: 'No active runs' }]; const run = c.run; run.stop.abort(); return [200, { [run.id]: 'cancelled' }]; }
  if (method === 'GET') return [200, q.get('order') === 'asc' ? c.log : [...c.log].reverse()];
  const content = data.messages[0].content, parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const text = parts.filter(p => p.type === 'text').map(p => p.text).join(''), run = c.run = { id: 'run-' + randomUUID(), stop: new AbortController() };
  const said = (message_type, more) => { const m = { id: 'message-' + randomUUID(), date: now(), message_type, run_id: run.id, ...more }; return m; };
  c.summary ||= text.slice(0, 60); c.said.push({ role: 'user', text, images: parts.filter(p => p.type === 'image').map(p => 'data:' + p.source.media_type + ';base64,' + p.source.data) }); c.log.push(said('user_message', { content: text })); keep();
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = m => res.write('data: ' + JSON.stringify(m) + '\n\n');
  send(said('reasoning_message', { reasoning: 'hidden' }));
  let reason = 'end_turn';
  try {
    const answer = await think('letty', c.said, run.stop.signal), m = said('assistant_message', { content: answer });
    c.said.push({ role: 'assistant', text: answer }); c.log.push(m);
    for (let i = 0; i < answer.length; i += 40) send({ ...m, content: answer.slice(i, i + 40) });
  } catch (e) { reason = run.stop.signal.aborted ? 'cancelled' : 'error'; }
  c.run = null;
  send({ message_type: 'stop_reason', stop_reason: reason }); send({ message_type: 'usage_statistics', prompt_tokens: 9, completion_tokens: 3 }); res.end('data: [DONE]\n\n');
});

// ---------------------------------------------------------------- Agent Zero
serve(arg('zero'), async ({ req, path, data }) => {
  if (req.headers['x-api-key'] !== KEY) return [401, { error: 'no' }];
  // (its files, for the office's Agent PC: the real one gives any by its full path, and leaves out what is not there)
  if (path === '/api/api_files_get') return [200, Object.fromEntries((data?.paths || []).filter(p => p === '/a0/usr/workdir/lab-report.md').map(p => [p.split('/').pop(), Buffer.from('# From Zero\n').toString('base64')]))];
  if (!data?.context_id && path !== '/api/api_message') return [400, { error: 'context_id is required' }];
  let c = data.context_id ? zero.contexts.get(data.context_id) : null;
  if (data.context_id && !c) return [404, { error: 'Chat context not found' }];
  if (path === '/api/api_log_get') { const n = Math.min(c.log.length, data.length || 100); return [200, { context_id: c.id, log: { guid: c.guid, total_items: c.log.length, start_position: c.log.length - n, items: n ? c.log.slice(-n) : [], progress_active: !!c.run } }]; }
  if (path === '/api/api_terminate_chat') { zero.contexts.delete(c.id); c.run?.abort(); return [200, { success: true, message: 'Chat deleted successfully', context_id: c.id }]; }
  if (path !== '/api/api_message') return [404, { error: 'no' }];
  if (!c) { c = { id: 'Ctx' + randomUUID().slice(0, 8), guid: randomUUID(), said: [], log: [], run: null }; zero.contexts.set(c.id, c); }
  const log = (type, content, more) => c.log.push({ no: c.log.length, id: randomUUID(), type, content, agentno: 0, timestamp: Date.now() / 1000, ...more });
  const run = c.run = new AbortController();
  c.said.push({ role: 'user', text: data.message }); log('user', data.message, { kvps: { attachments: (data.attachments || []).map(a => a.filename) } }); keep();
  try { const response = await think('zero', c.said, run.signal); c.said.push({ role: 'assistant', text: response }); log('response', response); c.run = null; return [200, { context_id: c.id, response }]; }
  catch { c.run = null; return [500, { error: 'The chat was ended' }]; }
});

// ---------------------------------------------------------------- Paperclip
const paperAgent = () => ({ companyId: paper.company, id: paper.agent, name: 'Paper', title: 'Paperclip lab agent', status: 'idle', role: 'engineer', adapterType: 'codex_local', adapterConfig: {} });
serve(arg('paper'), async ({ req, path: p, q, method, data }) => {
  if (req.headers.authorization !== 'Bearer ' + KEY) return [401, { error: 'no' }];
  const C = '/api/companies/' + paper.company, live = () => [...paper.runs.values()].filter(r => r.status === 'running'), I = paper.issue && '/api/issues/' + paper.issue.id;
  const view = r => ({ id: r.id, companyId: paper.company, agentId: paper.agent, status: r.status, contextSnapshot: r.contextSnapshot });
  const comment = more => ({ companyId: paper.company, id: randomUUID(), issueId: paper.issue.id, origin: 'comment', createdAt: now(), ...more });
  if (p === '/api/cli-auth/me') return [200, { companyIds: [paper.company], source: 'board_key', userId: paper.user, keyId: 'key-lab', isInstanceAdmin: true }];
  if (p === C + '/agents') return [200, [paperAgent()]];
  if (p === C + '/chats') return [200, paper.issue ? [paper.issue] : []];
  if (p === C + '/chats/' + paper.agent) {
    if (method === 'POST') paper.issue ||= { companyId: paper.company, id: randomUUID(), title: 'Chat with Paper', conversationAgentId: paper.agent, conversationUserId: paper.user, conversationState: 'waiting', updatedAt: now() };
    return [method === 'POST' ? 201 : 200, paper.issue];
  }
  if (p === C + '/live-runs') return [200, live().map(view)];
  if (p.startsWith('/api/heartbeat-runs/')) {
    const [id, what] = p.slice('/api/heartbeat-runs/'.length).split('/'), r = paper.runs.get(id);
    if (!r) return [404, { error: 'no' }];
    if (what === 'events') return [200, []];
    if (what === 'cancel') { r.status = 'cancelled'; r.stop.abort(); }
    return [200, view(r)];
  }
  if (!I) return [404, { error: 'no' }];
  if (p === I + '/live-runs') return [200, live().map(view)];
  if (p === I + '/execution') { const r = [...paper.runs.values()].at(-1); return [200, r ? { runId: r.id, agentId: paper.agent } : null]; }
  if (p === I + '/attachments') return [200, paper.attachments];
  if (p === I + '/comments' && method === 'GET') { const from = q.has('after') ? paper.comments.findIndex(c => c.id === q.get('after')) + 1 : 0; return [200, q.get('order') === 'asc' ? paper.comments.slice(from) : [...paper.comments].reverse()]; }
  if (p !== I + '/comments' || method !== 'POST') return [404, { error: 'no' }];
  const receipt = comment({ authorType: 'user', authorUserId: paper.user, ...data }), r = { id: randomUUID(), status: 'running', stop: new AbortController(), contextSnapshot: { issueId: paper.issue.id, commentId: receipt.id, wakeCommentId: receipt.id } };
  paper.comments.push(receipt); paper.runs.set(r.id, r);
  think('paper', paper.comments.map(c => ({ role: c.authorType === 'user' ? 'user' : 'assistant', text: c.body })), r.stop.signal).then(body => { paper.comments.push(comment({ authorType: 'agent', authorAgentId: paper.agent, createdByRunId: r.id, body })); r.status = 'succeeded'; keep(); }, () => { if (r.status === 'running') r.status = 'failed'; });
  return [201, receipt];
});
keep();
console.log('stand-ins ready');
