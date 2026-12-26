// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// A scripted OpenAI Responses API stand-in for the Codex adapter's lab test (tests/test_pl_codex_lab.mjs): a real Codex app
// server whose model provider is this server answers turns without an account or any cost. What it answers depends on the
// last thing the person said: "MOCK say <words>", "MOCK think", "MOCK shell <command>", "MOCK escalate <command>" (a
// command outside the sandbox: Codex asks first), "MOCK patch <file>", "MOCK goal <objective>", "MOCK ask" (Plan mode),
// "MOCK slow <ms per piece>", "MOCK level" (the model and level it was asked with), "MOCK fail". Codex 0.174 gives its model its tools through "code mode" (one exec tool that
// runs JavaScript calling tools.exec_command, tools.apply_patch, tools.create_goal …): those are what this calls.
// Run: PORT=<port> LOG=<file> node mock-responses.mjs
import http from 'node:http';
import fs from 'node:fs';
const PORT = Number(process.env.PORT || 18431), LOG = process.env.LOG || null;
let n = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function lastUser(input) {
  for (let i = input.length - 1; i >= 0; i--) { const it = input[i]; if (it && it.role === 'user' && it.type !== 'function_call_output') { const c = Array.isArray(it.content) ? it.content : []; const t = c.map(x => x.text || '').join(' '); if (t.trim()) return { text: t, index: i }; } }
  return { text: '', index: -1 };
}
http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  let j = {}; try { j = JSON.parse(body || '{}'); } catch {}
  const input = Array.isArray(j.input) ? j.input : [];
  const toolDefs = [...(j.tools || [])];
  for (const it of (Array.isArray(j.input) ? j.input : [])) if (it && it.type === 'additional_tools' && Array.isArray(it.tools)) for (const ns of it.tools) toolDefs.push(...(Array.isArray(ns.tools) ? ns.tools : [ns]));
  const tools = toolDefs.map(t => t.name || t.type);
  const codeMode = tools.includes('exec') && !tools.includes('exec_command');
  const u = lastUser(input);
  const after = input.slice(u.index + 1);
  const outputs = after.filter(x => x && (x.type === 'function_call_output' || x.type === 'custom_tool_call_output'));
  const id = `resp_${++n}`;
  if (LOG) fs.appendFileSync(LOG, JSON.stringify({ n, url: req.url, model: j.model, tools, user: u.text.slice(-200), outputs: outputs.length, instr: String(j.instructions || '').slice(0, 80) }) + '\n');
  if (!req.url.includes('responses')) { res.writeHead(404); res.end('{}'); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 1200, input_tokens_details: { cached_tokens: 0 }, output_tokens: 40, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 1240 };
  const say = async (text, { slow = 0, chunks = 6 } = {}) => {
    const mid = `msg_${n}`;
    ev('response.output_item.added', { output_index: 0, item: { type: 'message', role: 'assistant', id: mid, content: [] } });
    const parts = text.match(new RegExp(`.{1,${Math.max(1, Math.ceil(text.length / chunks))}}`, 'gs')) || [text];
    for (const p of parts) { ev('response.output_text.delta', { item_id: mid, output_index: 0, content_index: 0, delta: p }); if (slow) await sleep(slow); }
    ev('response.output_item.done', { output_index: 0, item: { type: 'message', role: 'assistant', id: mid, content: [{ type: 'output_text', text, annotations: [] }] } });
  };
  const call = (name, args) => ev('response.output_item.done', { output_index: 0, item: { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name, arguments: JSON.stringify(args) } });
  const code = js => ev('response.output_item.done', { output_index: 0, item: { type: 'custom_tool_call', id: `ct_${n}`, call_id: `call_${n}`, name: 'exec', input: js } });
  const done = () => { ev('response.completed', { response: { id, usage } }); res.end(); };
  ev('response.created', { response: { id } });
  const t = u.text;
  // (Codex's own side requests: a title, a summary for a compaction)
  if (/title|summar/i.test(String(j.instructions || '')) && !/MOCK/.test(t)) { await say('Mock title'); return done(); }
  const m = /MOCK\s+(\w+)\s*([\s\S]*)$/.exec(t);
  const verb = m ? m[1] : 'say', arg = m ? m[2].trim() : t.slice(0, 80);
  const execTool = tools.includes('exec_command') ? 'exec_command' : tools.includes('shell_command') ? 'shell_command' : 'shell';
  if (codeMode && !outputs.length && ['shell', 'plan', 'patch', 'escalate', 'goal'].includes(verb)) {
    if (verb === 'goal') code(`await tools.create_goal({ objective: ${JSON.stringify(arg || 'Ship the fix')} });\ntext('goal set');`);
    if (verb === 'shell') code(`const r = await tools.exec_command({ cmd: ${JSON.stringify(arg || 'echo hi')} });\ntext(r);`);
    if (verb === 'escalate') code(`const r = await tools.exec_command({ cmd: ${JSON.stringify(arg || 'true')}, sandbox_permissions: 'require_escalated', justification: 'The test needs to write outside the workspace' });\ntext(r);`);
    if (verb === 'plan') code(`await tools.update_plan({ explanation: 'Mock plan', plan: [{ step: 'Read the code', status: 'completed' }, { step: 'Write the fix', status: 'in_progress' }, { step: 'Test it', status: 'pending' }] });\ntext('planned');`);
    if (verb === 'patch') code(`const r = await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${arg || 'mock-note.txt'}\n+hello from the mock\n*** End Patch\n`)});\ntext(r);`);
    return done();
  }
  if (codeMode && outputs.length && ['shell', 'plan', 'patch', 'escalate', 'goal'].includes(verb)) { const o = outputs[outputs.length - 1]; const out = Array.isArray(o.output) ? o.output.map(x => x.text || '').join(' ') : String(o.output || ''); await say(`Done ${verb}. Output: ${out.slice(0, 160)}`); return done(); }
  if (verb === 'shell' && !outputs.length) { call(execTool, execTool === 'exec_command' ? { cmd: arg || 'echo hi' } : execTool === 'shell_command' ? { command: arg || 'echo hi' } : { command: ['bash', '-lc', arg || 'echo hi'] }); return done(); }
  if (verb === 'shell') { const o = outputs[outputs.length - 1]; await say(`Ran it. Output: ${String(o.output && (o.output.content || o.output) || '').slice(0, 120)}`); return done(); }
  if (verb === 'plan' && !outputs.length) { call('update_plan', { explanation: 'Mock plan', plan: [{ step: 'Read the code', status: 'completed' }, { step: 'Write the fix', status: 'in_progress' }, { step: 'Test it', status: 'pending' }] }); return done(); }
  if (verb === 'plan') { await say('Plan updated.'); return done(); }
  if (verb === 'ask' && !outputs.length && tools.includes('request_user_input')) { call('request_user_input', { questions: [{ id: 'color', header: 'Color', question: 'Which color?', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }] }); return done(); }
  if (verb === 'ask') { const o = outputs[outputs.length - 1]; await say(`You answered: ${o ? String(o.output && (o.output.content || o.output) || '').slice(0, 200) : '(no question tool here)'}`); return done(); }
  if (verb === 'patch' && !outputs.length) {
    const patch = `*** Begin Patch\n*** Add File: ${arg || 'mock-note.txt'}\n+hello from the mock\n*** End Patch\n`;
    if (tools.includes('apply_patch')) ev('response.output_item.done', { output_index: 0, item: { type: 'custom_tool_call', id: `ct_${n}`, call_id: `call_${n}`, name: 'apply_patch', input: patch } });
    else call(execTool, execTool === 'exec_command' ? { cmd: `apply_patch <<'EOF'\n${patch}EOF` } : { command: ['apply_patch', patch] });
    return done();
  }
  if (verb === 'patch') { await say('Patched.'); return done(); }
  if (verb === 'think') {
    const rid = `rs_${n}`;
    ev('response.output_item.added', { output_index: 0, item: { type: 'reasoning', id: rid, summary: [] } });
    ev('response.reasoning_summary_part.added', { item_id: rid, output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } });
    for (const p of ['**Considering** ', 'the question ', 'carefully.']) ev('response.reasoning_summary_text.delta', { item_id: rid, output_index: 0, summary_index: 0, delta: p });
    ev('response.output_item.done', { output_index: 0, item: { type: 'reasoning', id: rid, summary: [{ type: 'summary_text', text: '**Considering** the question carefully.' }] } });
    await say('Thought about it: 42.'); return done();
  }
  if (verb === 'level') { await say(j.model + ' at ' + (j.reasoning && j.reasoning.effort)); return done(); }
  if (verb === 'slow') { await say(`Slow answer ${'word '.repeat(60)}end.`, { slow: Number(arg) || 120, chunks: 60 }); return done(); }
  if (verb === 'fail') { ev('response.failed', { response: { id, error: { code: 'server_error', message: 'Mock failure' } } }); res.end(); return; }
  await say(verb === 'say' ? (arg || 'ok') : `Echo: ${t.slice(0, 200)}`); return done();
}).listen(PORT, '127.0.0.1', () => console.log(`mock on ${PORT}`));
