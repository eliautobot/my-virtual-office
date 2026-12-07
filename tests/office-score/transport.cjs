// Deterministic transport check: real score code, virtual clock/decode/output.
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');let hour=5,min=0,sim=0,paths=[],started=[],knob=[],click;
const doc={addEventListener:(n,f)=>{if(n==='click')click=f},getElementById:()=>null};
const ctx={get currentTime(){return sim},state:'running',createBufferSource(){return {connect(){},disconnect(){},start(t,off){started.push({t,off,node:this})},stop(t){this.end=t??sim}}},createGain(){return {gain:{cancelScheduledValues(){},setValueAtTime(){},linearRampToValueAtTime(v,t){knob.push([v,t])}},connect(){},disconnect(){}}},decodeAudioData:async id=>({duration:score.catalog.find(x=>x.id===id).seconds})};
const w={};vm.runInNewContext(fs.readFileSync(process.argv[2],'utf8'),{window:w,document:doc,Date:class{getHours(){return hour}getMinutes(){return min}},AbortController,performance:{now:()=>sim*1000},fetch:async url=>{paths.push(url);return {ok:true,arrayBuffer:async()=>url.split('/').at(-1).replace(/(-focus)?\.mp3$/,'')}}});
const score=w.VOScore,step=async(on=true)=>{score.tick(ctx,{},on);await new Promise(r=>setImmediate(r))};
(async()=>{assert.deepEqual([4.99,5,7,11,14,18,22,23.9,0].map(x=>score.phase(x)),['night','dawn','morning','midday','afternoon','evening','night','night','night']);
await step(false);assert.equal(paths.length,0);await step();assert.equal(started.length,1);sim=2;await step(false);assert.equal(score.inspect().playing,null);await step();assert.equal(paths.length,1);assert(started.at(-1).off>1);
let ids=[],versions=[];for(let i=0;i<9;i++){let v=started.at(-1);ids.push(score.inspect().playing);sim=v.t+v.node.buffer.duration-v.off-6;await step();assert(started.at(-1)!==v);assert(started.at(-1).t<v.node.end||i===4||i===3||i===8);sim=started.at(-1).t+2;versions.push(score.inspect().version)}
assert(versions.includes('focus'));assert(ids.every((x,i)=>!i||ids[i-1]!==x));for(let i=0;i<9;i+=3)assert.equal(new Set(ids.slice(i,i+3)).size,3);
for(hour of [7,11,14,18,22,5]){let before=started.length;await step();assert.equal(started.length,before+1);assert(started.at(-1).t-sim<13);sim=started.at(-1).t+3;assert.equal(score.catalog.find(x=>x.title===score.inspect().playing).phase,score.phase(hour))}
console.log('six boundaries, nine rotations, shuffle, focus, crossfade, pause/resume passed')})().catch(e=>{console.error(e);process.exitCode=1});
