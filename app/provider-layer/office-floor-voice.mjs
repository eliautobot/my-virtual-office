// Foreign provider runs are not account chat events. Only pass completed public
// assistant text to explicitly subscribed sockets with the same per-connection
// management rights required to observe that session. Never replay backlog.
export function floorVoice({chat,agents,connections,perms,clients}) {
  const runs=new Map();
  return e=>{
    if(!e?.runId)return;
    if(e.type==='run.start' && e.outside===true && e.connectionId && e.sessionKey){
      runs.set(e.runId,{conn:e.connectionId,session:e.sessionKey});
      if(runs.size>1024)runs.delete(runs.keys().next().value);
    }
    if(e.type!=='run.end')return;
    const r=runs.get(e.runId);runs.delete(e.runId);
    if(!r||e.status!=='ok'||!e.text?.trim()||r.conn!==e.connectionId||r.session!==e.sessionKey)return;
    const f=chat.floor.get(r.conn+'|'+r.session),a=f&&agents.get(f.a.id),c=a&&connections.get(a.connectionId);
    if(!a?.enabled||!c?.enabled||String(c.id)!==String(r.conn)||!chat.patches(a))return;
    const frame=JSON.stringify({t:'voice.floor',run:e.runId,agent:a.id,event:{type:'run.end',status:'ok',text:e.text}});
    for(const ws of clients)if(ws.readyState===1 && ws.floorVoice && ws.P?.account && perms.allowed(ws.P,'chat.use') && agents.canUse(ws.P,a) && connections.level(ws.P,c)==='manage')ws.send(frame);
  };
}
