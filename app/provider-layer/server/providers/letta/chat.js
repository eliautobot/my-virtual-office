// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Letta v1 conversation messages: token SSE with step fallback, tool names and usage.
// Original PNG/JPEG/WebP only (4 images, 8 MiB combined); receipt on completed run.end.
// No /cancel: that operation targets *all* active runs for the conversation.
import { randomUUID } from 'node:crypto';
import { rememberText } from '../../chat/reply-text.js';
import { nativeBytes } from '../file-drop.js';
import { fail } from '../remote.js';
import { getConversation, createConversation } from './sessions.js';

const uploadBudget = 8 * 1024 * 1024;
const uncertain = 'Letta did not confirm completion. Check the native conversation before sending again.';
const rateLimit = 'Letta reported a rate limit. Wait and check the conversation before sending again.';
const incomplete = 'Letta did not complete this request. Check the native conversation.';
const busy = () => fail('busy', 'Letta is already working in this conversation.');
const unavailable = () => fail('unavailable', 'Could not confirm this Letta conversation. Check the connection and retry.');
const unsupported = () => fail('unsupported_file', 'Letta chat takes PNG, JPEG or WebP images only. Nothing was sent. Your originals remain in MVO.');
const count = n => Number.isSafeInteger(n) && n >= 0;

// Trust neither filename nor browser type when choosing the native image source.
function imageType(b) {
  if (b.length >= 33 && b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
      b.readUInt32BE(8) === 13 && b.toString('latin1',12,16) === 'IHDR') return 'image/png';
  if (b.length >= 12 && b[0] === 255 && b[1] === 216 && b[2] === 255 && b.at(-2) === 255 && b.at(-1) === 217) return 'image/jpeg';
  if (b.length >= 20 && b.toString('latin1',0,4) === 'RIFF' && b.readUInt32LE(4) + 8 === b.length &&
      /^WEBPVP8[ LX]$/.test(b.toString('latin1',8,16))) return 'image/webp';
  return null;
}

async function encode(input, files) {
  if (!Array.isArray(files)) throw unsupported();
  if (!files.length) return input;
  if (files.some(f => !count(f?.size) || !f.size || !['image/png','image/jpeg','image/webp'].includes(f.mime)))
    throw unsupported();
  if (files.length > 4 || files.reduce((total,f) => total + f.size,0) > uploadBudget)
    throw fail('too_large','Send up to four Letta images totaling 8 MiB. Nothing was sent. Your originals remain in MVO.');
  const parts = input.trim() ? [{type:'text',text:input}] : [];
  for (const f of files) {
    const b = await nativeBytes(f,uploadBudget);
    if (imageType(b) !== f.mime) throw unsupported();
    parts.push({type:'image',source:{type:'base64',media_type:f.mime,data:b.toString('base64')}});
  }
  return parts;
}

// Only assistant text goes to the chat. Never forward raw chunks, error bodies, reasoning,
// tool inputs/results, hidden annotations or echoed images, even when nested under content.
function publicText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('') : '';
}

function messageFor(e) {
  if (e?.status === 429 || e?.code === 'rate_limit') return rateLimit;
  if (e?.code === 'timeout') return 'Letta took too long to respond. Check the conversation before sending again.';
  if (e?.status === 401 || e?.status === 403) return 'Letta denied this request. Check the API key and agent permissions.';
  if (e?.status === 409) return 'Letta is busy in this conversation. Check the native chat.';
  if (e?.status === 404) return 'This Letta conversation or agent is no longer available.';
  if (e?.status === 413) return 'The Letta server rejected this message as too large. Your originals remain in MVO.';
  if (e?.status === 400 || e?.status === 422) return 'Letta rejected the message. Check the selected agent and its input capabilities.';
  return uncertain;
}

// SSE failures arrive as typed frames within a 200 response. Never echo the
// provider's message or detail; these can contain prompts and credentials.
function streamError(type) {
  switch (type) {
    case 'llm_rate_limit': return rateLimit;
    case 'llm_authentication': return 'Letta could not sign in to its model provider. Check model credentials in Letta.';
    case 'llm_timeout': return 'Letta’s model timed out. Check the conversation before sending again.';
    case 'llm_empty_response': return 'Letta’s model returned an empty response. Check the conversation before sending again.';
    case 'stream_incomplete': return uncertain;
    default: return incomplete;
  }
}

function outcome(r) {
  if (r.approval || r.reason === 'requires_approval') return {status:'error',error:'This run needs approval. Review it in Letta; MVO did not approve any action.'};
  if (r.reason === 'cancelled') return {status:'stopped'};
  if (r.reason === 'insufficient_credits') return {status:'error',error:'Letta reported insufficient credits.'};
  if (['max_steps','max_tokens_exceeded','context_window_overflow_in_system_prompt'].includes(r.reason))
    return {status:'error',error:'Letta reached a step or context limit.',historyPreview:'limit'};
  if (r.error || !['end_turn','tool_rule'].includes(r.reason))
    return {status:'error',error:r.error || incomplete};
  if (!r.partial.trim()) return {status:'error',error:'Letta finished without a public text reply. Check the native conversation.'};
  return {status:'ok', ...(r.images ? {fileDelivery:{native:r.images,shared:0}} : {})};
}

export class LettaChat {
  constructor(link) {
    this.link = link;
    this.controller = new AbortController();
    this.runs = new Map();
    this.current = new Set();
  }

  async run({agent,agentKey,runId,sessionKey,input='',attachments=[]}) {
    const existing = sessionKey != null && sessionKey !== '@new';
    if (typeof input !== 'string' || (!input.trim() && !attachments?.length))
      throw fail('bad_request','Write a message or attach a supported image.');
    if (this.controller.signal.aborted) throw unavailable();
    if (!runId || this.runs.has(runId) || (existing && this.current.has(sessionKey))) throw busy();
    const r = {agentKey,at:Date.now(),partial:'',tools:new Map(),images:attachments.length,
      base:{kind:'letta',connectionId:this.link.connectionId,agentKey:agent || agentKey,runId}};
    this.runs.set(runId,r);
    if (existing) this.current.add(sessionKey);
    try {
      // Check files before creating a remote conversation, and validate ownership again on every turn.
      const content = await encode(input,attachments);
      if (this.controller.signal.aborted) throw unavailable();
      const conversation = existing ? await getConversation(this.link,agentKey,sessionKey) :
        await createConversation(this.link,agentKey);
      const id = conversation?.id;
      if (this.controller.signal.aborted || typeof id !== 'string' || !/^conv-[A-Za-z0-9_-]{1,128}$/.test(id) ||
          conversation.agent_id !== agentKey || (existing && id !== sessionKey) ||
          Date.now() - r.at > (r.images ? 125000 : 20000)) throw unavailable();
      if (!existing && this.current.has(id)) throw busy();
      r.base.sessionKey = id;
      this.current.add(id);
      this.emit(r,{type:'run.start',input});
      this.send(r,content);
      return {runId,sessionKey:id};
    } catch (e) {
      this.runs.delete(runId);
      if (existing) this.current.delete(sessionKey);
      if (r.base.sessionKey) this.current.delete(r.base.sessionKey);
      throw e;
    }
  }

  async send(r,content) {
    try {
      const reply = await this.link.request('/conversations/'+r.base.sessionKey+'/messages',{
        method:'POST', signal:this.controller.signal, timeoutMs:15*60*1000,
        body:{messages:[{role:'user',content,otid:randomUUID()}],streaming:true,stream_tokens:true,background:false},
        onEvent:data=>{
          if (r.ended || r.done) return;
          if (data === '[DONE]') { r.done = true; return; }
          this.accept(r,JSON.parse(data));
        },
      });
      // A server may return a complete LettaResponse instead of streaming. Never retry the POST.
      if (reply != null && !r.frames && Array.isArray(reply.messages)) {
        for (const m of reply.messages) this.accept(r,m);
        this.accept(r,{message_type:'stop_reason',stop_reason:reply.stop_reason?.stop_reason ?? reply.stop_reason});
        if (reply.usage) this.usage(r,reply.usage);
        r.done = true;
      }
      this.end(r,r.done ? outcome(r) : {status:'error',error:r.error || uncertain});
    } catch (e) {
      this.end(r,{status:'error',error:r.error || messageFor(e)});
    }
  }

  accept(r,m) {
    if (r.ended) return;
    if (typeof m?.message_type !== 'string' || (m.run_id && r.nativeRun && m.run_id !== r.nativeRun) ||
        (m.conversation_id && m.conversation_id !== r.base.sessionKey) || (m.agent_id && m.agent_id !== r.agentKey))
      throw unavailable();
    r.frames = true;
    if (m.run_id) r.nativeRun = m.run_id;
    if (m.message_type === 'error_message' || m.is_err) {
      r.error ||= streamError(m.error_type);
      return;
    }
    if (r.error && m.message_type !== 'stop_reason') return;
    switch (m.message_type) {
      case 'assistant_message': {
        const text = publicText(m.content);
        if (!text) return;
        const separator = r.partial && r.messageId && m.id && m.id !== r.messageId ? '\n\n' : '';
        r.messageId = m.id;
        const part = rememberText(r,{text:separator+text});
        if (part) this.emit(r,{type:'run.delta',text:part});
        break;
      }
      case 'tool_call_message': {
        for (const t of Array.isArray(m.tool_calls) && m.tool_calls.length ? m.tool_calls : [m.tool_call || m.tool_calls]) {
          if (typeof t?.tool_call_id !== 'string' || !/^[\w.:-]{1,180}$/.test(t.tool_call_id) ||
              typeof t.name !== 'string' || !/^[\w.:-]{1,100}$/.test(t.name) || r.tools.has(t.tool_call_id)) continue;
          r.tools.set(t.tool_call_id,t.name);
          this.emit(r,{type:'tool.start',toolId:t.tool_call_id,name:t.name,title:t.name});
        }
        break;
      }
      case 'tool_return_message': {
        for (const t of Array.isArray(m.tool_returns) && m.tool_returns.length ? m.tool_returns : [m]) {
          const name = r.tools.get(t?.tool_call_id);
          if (!name) continue;
          r.tools.delete(t.tool_call_id);
          this.emit(r,{type:'tool.end',toolId:t.tool_call_id,name,ok:t.status === 'success'});
        }
        break;
      }
      case 'usage_statistics': this.usage(r,m); break;
      case 'approval_request_message': r.approval = true; break;
      case 'stop_reason': r.reason = m.stop_reason; break;
    }
  }

  usage(r,m) {
    if (count(m.prompt_tokens)) r.tokensIn = m.prompt_tokens;
    if (count(m.completion_tokens)) r.tokensOut = m.completion_tokens;
    if (count(m.context_tokens)) this.emit(r,{type:'usage.update',used:m.context_tokens});
  }

  emit(r,e) { this.link.emit({...r.base,...e}); }

  end(r,result) {
    if (r.ended || !r.base.sessionKey) return;
    r.ended = true;
    this.runs.delete(r.base.runId);
    this.current.delete(r.base.sessionKey);
    this.emit(r,{type:'run.end',ms:Date.now()-r.at,text:r.partial,tokensIn:r.tokensIn,tokensOut:r.tokensOut,
      ...(r.preview ? {historyPreview:'oversized'} : {}),...result});
  }

  close() {
    this.controller.abort();
    for (const r of this.runs.values()) this.end(r,{status:'interrupted',error:uncertain});
  }
}
