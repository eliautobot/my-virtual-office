// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import { fail, incompatible } from '../remote.js';

const valid=(id,prefix)=>typeof id==='string' && id.startsWith(prefix) &&
  id.length>prefix.length && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
export const agentId=id=>valid(id,'agent-');
const missing=()=>fail('not_found','No such Letta conversation on this desk.');
function owned(c,agent,key) {
  // Do not accept "default" or "agent-…" as a conversation. Those use a different
  // routing mode in Letta. Never open another agent's session by guessing an ID.
  if (!valid(c?.id,'conv-') || c.agent_id!==agent || (key && c.id!==key)) throw missing();
  return c;
}
export async function getConversation(l,agent,id) {
  if (!agentId(agent) || !valid(id,'conv-')) throw missing();
  return owned(await l.request('/conversations/'+id),agent,id);
}
export async function createConversation(l,agent) {
  if (!agentId(agent)) throw missing();
  const c=await l.request('/conversations/?agent_id='+agent,{method:'POST',body:{}});
  return owned(c,agent);
}
function row(c) {
  return {key:c.id,title:(typeof c.summary==='string' && c.summary.trim().slice(0,120))||'Letta · '+c.id.slice(-8),
    updatedAt:Date.parse(c.last_message_at||c.updated_at||c.created_at)||0};
}
export async function sessions(l,{agentKey,sessionKey}) {
  if (sessionKey) return {sessions:[row(await getConversation(l,agentKey,sessionKey))]};
  const data=await l.request('/conversations/?agent_id='+agentKey+'&order=desc&limit=100');
  if (!Array.isArray(data)) throw incompatible();
  return {sessions:data.slice(0,100).map(c=>row(owned(c,agentKey)))};
}

function messageText(content) {
  if (typeof content==='string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(x=>x?.type==='text' && typeof x.text==='string').map(x=>x.text).join('');
}
export async function history(l,{agentKey,sessionKey}) {
  const c=await getConversation(l,agentKey,sessionKey);
  const items=await l.request('/conversations/'+c.id+'/messages?order=desc&limit=100');
  if (!Array.isArray(items)) throw incompatible();
  const messages=[];
  for (const m of items.slice().reverse()) {
    if ((m?.conversation_id && m.conversation_id!==c.id) || (m?.agent_id && m.agent_id!==agentKey)) throw missing();
    if (m?.message_type!=='user_message' && m?.message_type!=='assistant_message') continue;
    const text=messageText(m.content);
    if (text || (m.message_type==='user_message' && Array.isArray(m.content) && m.content.some(x=>x?.type==='image')))
      messages.push({role:m.message_type==='user_message'?'user':'assistant',text,ts:Date.parse(m.date||m.created_at)||0});
  }
  return {messages,authoritative:items.length<100};
}
