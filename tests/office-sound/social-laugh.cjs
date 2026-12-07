const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{const b=await chromium.launch({executablePath:'/usr/bin/google-chrome'});try{const p=await b.newPage();await p.goto(process.env.OFFICE_TEST_URL,{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>typeof playSocialLaugh==='function'&&window.VOOfficeFoley);
console.log(await p.evaluate(async()=>{
 const a={id:'test1',gender:'F'},c={id:'test2',gender:'M'},hits=[];agentMap[a.id]=a;agentMap[c.id]=c;
 const old=VOOfficeFoley.cue;VOOfficeFoley.cue=(n,x)=>{if(x===a||x===c)hits.push(n+':'+x.id)};
 const f={p1:a.id,p2:c.id,type:'laugh',timer:0,duration:120};socialInteractions.push(f);updateSocialInteractions();f.timer=12;updateSocialInteractions();f.type='joke';f.timer=99;updateSocialInteractions();
 playOfficeCheer(a);playOfficeCheer(c);playOfficeCheer(null);
 if(hits.join(',')!=='laugh-f-approved:test1,laugh-m-approved:test2,laugh-m-approved:test2,woohoo-f:test1,woohoo-m:test2')throw Error('Unapproved laugh or wrong speaker: '+hits);
 VOOfficeFoley.cue=old;socialInteractions.splice(socialInteractions.indexOf(f),1);delete agentMap[a.id];delete agentMap[c.id];
 const ctx=new AudioContext();let n=0;for(const name of ['laugh-f-approved','laugh-m-approved','woohoo-m','woohoo-f','seat-fabric','snack-spiral','toast-lever','toast-lift','cooler-pour','coffee-drip']){const r=await fetch('/office-sounds/'+name+'.mp3');if(!r.ok)throw Error(r.status);const buf=await ctx.decodeAudioData(await r.arrayBuffer());if(buf.duration<.15||!buf.getChannelData(0).some(v=>Math.abs(v)>.02))throw Error('silent');n++}await ctx.close();return {hits,clips:n};
}));}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
