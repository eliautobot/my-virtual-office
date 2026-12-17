// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import { remoteAdapter, fail, incompatible } from '../remote.js';
import { ZeroChat, validContext } from './chat.js';

function desk(method) {
  return (l,p)=>{
    if (p.agentKey && p.agentKey!=='main') throw fail('not_found','No such Agent Zero assistant.');
    return l.chat[method](p);
  };
}

export default remoteAdapter('agent-zero',{
  prefix:'/api',
  auth:key=>({'X-API-KEY':key}),
  validate({lifetime,profile,project}) {
    if (!Number.isInteger(Number(lifetime)) || lifetime<1 || lifetime>8760)
      throw fail('bad_request','Use a chat lifetime between 1 and 8760 whole hours.');
    for (const s of [profile,project]) if (s && (!/^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]{0,127}$/u.test(s) || s.trim()!==s))
      throw fail('bad_request','Use a profile or project name, not a path.');
  },
  async probe(l) {
    // This authenticated validation error is specific to api_log_get. No real context is selected,
    // created, reset or deleted. Never probe using a message, even if the address looks familiar.
    await l.request('/api_log_get',{method:'POST',body:{},expectError:{status:400,message:'context_id is required'}});
    return 'External API authorized · one assistant';
  },
  create:l=>new ZeroChat(l),
  agents:l=>({defaultId:'main',agents:[{id:'main',name:l.label,emoji:'🅰️',role:'Agent Zero assistant'}]}),
  operations:{
    run:desk('run'),history:desk('history'),sessions:desk('sessions'),
    async menu(l,{method,params}) {
      if (method!=='context.inspect') throw fail('unsupported','Unknown Agent Zero operation.');
      const id=params?.id;
      if (!validContext(id)) throw fail('bad_request','Enter the exact Agent Zero context ID.');
      const log=await l.chat.log(id,25);
      if (!Number.isSafeInteger(log.total_items) || log.total_items<log.items.length) throw incompatible();
      const headings={user:'User message',response:'Agent reply',tool:'Tool activity',info:'Update',warning:'Warning',error:'Error'};
      const items=log.items.slice(-25).map(x=>{
        const type=typeof x?.type==='string' && Object.hasOwn(headings,x.type)?x.type:'other';
        return {type,heading:headings[type]||'Activity',timestamp:Number.isFinite(x?.timestamp)?x.timestamp:null};
      });
      return {id,total:log.total_items,active:log.progress_active,returned:items.length,items};
    },
  },
});
