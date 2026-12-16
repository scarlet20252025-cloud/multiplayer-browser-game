// Read-only real-room latency instrumentation. Route wrappers preserve original
// input, state, hashes and return values. Optional peer delay is explicitly a QA
// load fixture, not a production change. Native-position probes are sparse and
// their synchronous inspect cost is recorded separately from the response time.
import assert from 'node:assert/strict';import path from 'node:path';import os from 'node:os';
import{parseArgs}from'node:util';import{mkdir,mkdtemp,readFile,writeFile,rm}from'node:fs/promises';
import{chromium}from'playwright';import{startGameLobby}from'./start-game-lobby.mjs';
const{values}=parseArgs({options:{game:{type:'string'},origin:{type:'string'},lead:{type:'string'},tag:{type:'string',default:'local'},'slow-ms':{type:'string',default:'50'},'private-root':{type:'string'},'package-dir':{type:'string'},'tap-only':{type:'boolean',default:false}}});
const defs={'retro-magic-monster':{dir:'square-meal',kind:'square',level:1,rate:25},'retro-bad-ice-cream':{dir:'bad-ice-cream',kind:'badice',level:0,rate:30}};
assert.ok(!values.game||defs[values.game]);assert.match(values.tag,/^[a-z0-9-]+$/);
function installLatencyInstrumentation(){
 const now=()=>performance.timeOrigin+performance.now();
 window.latency={frames:[],hashes:[],receives:[],sends:[],keys:[],controls:[],probes:[],frame:0,slowMs:0,receiveByFrame:{}};
 const nativeSocket=WebSocket;
 window.WebSocket=class extends nativeSocket{
  constructor(...args){super(...args);if(new URL(args[0],location.href).pathname==='/lockstep'){
   window.latencySocket=this;
   this.addEventListener('message',event=>{const t=now(),m=JSON.parse(event.data);if(m.type==='frame'){
    const row={at:t,frame:m.frame,masks:m.masks,pressed:m.pressed,ack:latency.lastAck??0};latency.receives.push(row);latency.receiveByFrame[m.frame]=row;
   }else latency.controls.push({at:t,...m})});
  }}
  send(data){let m;try{m=JSON.parse(data)}catch{};if(m&&this===window.latencySocket){latency.sends.push({at:now(),...m});if(m.type==='ack')latency.lastAck=m.frame}return super.send(data)}
 };
 for(const type of['keydown','keyup'])window.addEventListener(type,event=>latency.keys.push({at:now(),type,code:event.code,frame:latency.frame}),true);
 const positions=(state,kind)=>kind==='square'?[1,2].map(n=>{
  const text=state.split('|').find(v=>v.startsWith((n===1?'player':'player2')+':'));
  const m=text?.match(/:x=([^;]+);y=([^;]+)/);return m?[Number(m[1]),Number(m[2])]:null;
 }):[1,2].map(n=>{const text=state.slice(state.indexOf('player'+n+':'));const m=text.match(/\{x=([^,]+),y=([^,]+)/);return m?[Number(m[1]),Number(m[2])]:null});
 window.attachLatencyGame=(g,kind)=>{
  window.latencyGame=g;const nativeStep=g.step,nativeHash=g.stateHash;
  g.step=message=>{
   const start=now(),slow=latency.slowMs;if(slow){const until=performance.now()+slow;while(performance.now()<until){}}
   const nativeStart=now(),result=nativeStep.call(g,message),end=now();latency.frame=message.frame;
   const row={frame:message.frame,start,nativeStart,end,stepMs:end-nativeStart,fixtureMs:nativeStart-start,receiveAt:latency.receiveByFrame[message.frame]?.at,probe:false};
   const p=latency.probe;
   if(p&&!p.closed){
    row.probe=true;
    if(p.firstApplied===undefined&&((message.masks[p.seat]|message.pressed[p.seat])&p.bit))p.firstApplied={frame:message.frame,at:end,masks:message.masks,pressed:message.pressed};
    if(p.firstApplied&&!p.response&&message.frame-p.firstApplied.frame<=2){
     const t=now(),state=g.inspect(),readEnd=now(),pos=positions(state,kind)[p.seat];
     p.reads.push({frame:message.frame,ms:readEnd-t});
     if(pos&&p.baseline&&Math.hypot(pos[0]-p.baseline[0],pos[1]-p.baseline[1])>.01)p.response={frame:message.frame,at:end,position:pos,proofReadEnd:readEnd};
    }
   }
   latency.frames.push(row);return result;
  };
  g.stateHash=()=>{const start=now(),hash=nativeHash.call(g);latency.hashes.push({frame:latency.frame,start,end:now(),ms:now()-start,hash,probe:!!latency.probe&&!latency.probe.closed});return hash};
  window.prepareLatencyProbe=({id,seat,bit,code})=>{
   const t=now(),state=g.inspect(),end=now();
   const p={id,seat,bit,code,baseline:positions(state,kind)[seat],preparedAt:end,baselineInspectMs:end-t,startFrame:latency.frame,reads:[]};
   latency.probe=p;latency.probes.push(p);return p;
  };
  window.closeLatencyProbe=()=>{const p=latency.probe;if(p){const t=now();p.finalPosition=positions(g.inspect(),kind)[p.seat];p.finalInspectMs=now()-t;p.endFrame=latency.frame;p.closed=true}return p};
  return g;
 };
}
const q=(a,p)=>a.length?[...a].sort((a,b)=>a-b)[Math.min(a.length-1,Math.floor(a.length*p))]:null;
const stats=a=>({count:a.length,mean:a.reduce((x,y)=>x+y,0)/Math.max(1,a.length),p50:q(a,.5),p95:q(a,.95),max:a.length?Math.max(...a):null});
await mkdir('local/evidence',{recursive:true});
for(const game of values.game?[values.game]:Object.keys(defs)){
 const d={...defs[game],...(values['package-dir']?{dir:values['package-dir']}:{} )},temporary=await mkdtemp(path.join(os.tmpdir(),'input-latency-')),room='Latency-'+d.kind+'-'+Date.now().toString(36),password='latency-qa';
 let app,browser,pages;const wire=[[],[]],errors=[],started=Date.now();
 try{
  const manifestsDir=path.join(temporary,'manifests');await mkdir(manifestsDir);
  const manifest=JSON.parse(await readFile('config/games/'+game+'.json','utf8'));
  if(values['package-dir'])manifest.package.dir=d.dir;
  if(values.lead)manifest.package.maxFrameLead=Number(values.lead);
  await writeFile(path.join(manifestsDir,game+'.json'),JSON.stringify(manifest));
  app=values.origin?{url:values.origin.endsWith('/')?values.origin:values.origin+'/',close:async()=>{}}:await startGameLobby({root:temporary,shanyiRoot:path.resolve(values['private-root']||'local/private-games'),manifestsDir,roomsFile:path.join(temporary,'rooms.json'),viewerPort:19525,lobbyPort:19526});
  browser=await chromium.launch({headless:false,channel:'msedge',args:['--mute-audio','--disable-background-timer-throttling']});
  pages=[await browser.newPage(),await browser.newPage()];const[a,b]=pages;
  for(const[i,page]of pages.entries()){
   page.setDefaultTimeout(120000);page.on('pageerror',e=>errors.push({seat:i,error:e.message}));
   page.on('console',m=>{if(m.type()==='error')errors.push({seat:i,error:m.text()})});
   await page.addInitScript(installLatencyInstrumentation);
   const cdp=await page.context().newCDPSession(page);await cdp.send('Network.enable');const ids=new Set();
   cdp.on('Network.webSocketCreated',m=>{if(new URL(m.url).pathname==='/lockstep')ids.add(m.requestId)});
   for(const[name,direction]of[['Network.webSocketFrameReceived','in'],['Network.webSocketFrameSent','out']])cdp.on(name,m=>{
    if(!ids.has(m.requestId))return;try{const data=JSON.parse(m.response.payloadData);wire[i].push({direction,timestamp:m.timestamp,...data})}catch{}
   });
   await page.route('**/'+d.dir+'/netplay.mjs',async route=>{const response=await route.fetch();const source=await response.text();await route.fulfill({response,body:source+'\nconst latencyFactory=createGame;createGame=async options=>attachLatencyGame(await latencyFactory(options),'+JSON.stringify(d.kind)+');\n'})});
  }
  const dismiss=async p=>{const button=p.locator('[data-action="save-profile"]');if(await button.isVisible())await button.click()};
  await a.goto(app.url);await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
  await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);await a.locator('[data-action="create-room"]').click();await a.locator('.room-layout').waitFor();
  await b.goto(a.url());await b.locator('#join-password').waitFor();await dismiss(b);await b.locator('#join-password').fill(password);await b.locator('[data-action="confirm-join"]').click();await b.locator('.room-layout').waitFor();
  await a.locator(`[data-action="level"][data-game="${game}"][data-level="${d.level}"]`).click();await b.locator('[data-action="confirm-level"]').click();
  await Promise.all(pages.map(p=>p.waitForURL('**/'+d.dir+'/index.html?*')));
  const waitFrame=(p,f)=>p.waitForFunction(f=>latency.frame>=f,f,{polling:50,timeout:90000});
  const baselineEnd=values['tap-only']?30:120;
  await Promise.all(pages.map(p=>waitFrame(p,baselineEnd)));
  console.log('BASELINE',game,await Promise.all(pages.map(p=>p.evaluate(()=>({frame:latency.frame,fps:document.querySelector('#match-fps').textContent})))));
  let probeId=0;
  async function probe(seat,code,bit,tap=false,slow=false){
   const id=++probeId;await Promise.all(pages.map(p=>p.evaluate(args=>prepareLatencyProbe(args),{id,seat,code,bit})));
   const p=pages[seat];await p.evaluate(({code,tap})=>{window.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true}));if(tap)window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true}))},{code,tap});
   const from=await p.evaluate(()=>latency.frame);
   await Promise.all(pages.map(p=>waitFrame(p,from+8)));
   if(!tap)await p.evaluate(code=>window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true})),code);
   const result=await Promise.all(pages.map(p=>p.evaluate(()=>closeLatencyProbe())));
   await Promise.all(pages.map(p=>waitFrame(p,from+18)));
   console.log('PROBE',game,JSON.stringify({id,seat,tap,slow,results:result.map(r=>({first:r.firstApplied?.frame,response:r.response?.frame,moved:r.finalPosition&&r.baseline?Math.hypot(r.finalPosition[0]-r.baseline[0],r.finalPosition[1]-r.baseline[1]):null,reads:r.reads}))}));
   return result;
  }
  const forward=d.kind==='square'?['KeyS',8]:['KeyW',4],back=d.kind==='square'?['KeyW',4]:['KeyS',8];
  // Native BadIce level 1 places the living P2 directly to P1's right.
  // A normal held right input must remain blocked by original checkWalkable.
  if(values['tap-only']&&d.kind==='badice'){
   const blocked=await probe(0,'KeyD',2);
   assert.ok(blocked.every(p=>p.baseline&&p.finalPosition&&Math.hypot(p.finalPosition[0]-p.baseline[0],p.finalPosition[1]-p.baseline[1])<.01),'BadIce must retain living-player collision');
  }
  await probe(0,...forward);await probe(0,...back);
  await probe(0,...forward,true);await probe(0,...back,true);
  if(!values['tap-only']){
   await b.evaluate(ms=>latency.slowMs=ms,Number(values['slow-ms']));
   let from=await b.evaluate(()=>latency.frame);await Promise.all(pages.map(p=>waitFrame(p,from+35)));
   await probe(1,...forward,false,true);await probe(1,...back,false,true);await probe(1,...forward,true,true);
   await b.evaluate(()=>latency.slowMs=0);
  }
  const raw=await Promise.all(pages.map(p=>p.evaluate(()=>latency)));
  const summaries=raw.map((r,seat)=>{
   const baseline=r.frames.filter(f=>f.frame>=10&&f.frame<=baselineEnd-5),receives=r.receives.filter(f=>f.frame>=10&&f.frame<=baselineEnd-5);
   const deltas=receives.slice(1).map((x,i)=>x.at-receives[i].at);
   const wireFrames=wire[seat].filter(x=>x.direction==='in'&&x.type==='frame');
   const matched=wireFrames.map(w=>({frame:w.frame,delta:r.receiveByFrame[w.frame]?.at-w.timestamp*1000})).filter(x=>Number.isFinite(x.delta));
   const reference=matched.length?Math.min(...matched.map(x=>x.delta)):0;
   const inputs=raw.flatMap((source,sender)=>source.probes.filter(p=>p.seat===sender).map(p=>{
    const key=source.keys.find(k=>k.type==='keydown'&&k.code===p.code&&k.at>=p.preparedAt),observed=r.probes.find(x=>x.id===p.id);
    const send=source.sends.find(m=>m.type==='input'&&(m.mask&p.bit)&&m.at>=p.preparedAt);
    const sentWire=wire[sender].find(m=>m.direction==='out'&&m.type==='input'&&(m.mask&p.bit)&&m.timestamp*1000>=((send?.at??0)-reference)-100);
    const receivedWire=observed?.firstApplied?wireFrames.find(m=>m.frame===observed.firstApplied.frame):undefined;
    return{id:p.id,sender,observer:seat,code:p.code,keyFrame:key?.frame,firstInputAheadFrames:observed?.firstApplied&&key?observed.firstApplied.frame-key.frame:null,keyToSendMs:send&&key?send.at-key.at:null,keyToFirstAppliedMs:observed?.firstApplied&&key?observed.firstApplied.at-key.at:null,
     keyToNativeMovementMs:observed?.response&&key?observed.response.at-key.at:null,nativeExtraFrames:observed?.response&&observed.firstApplied?observed.response.frame-observed.firstApplied.frame:null,
     firstApplied:observed?.firstApplied,response:observed?.response,probeInspectMs:observed?.reads?.reduce((a,b)=>a+b.ms,0),baseline:p.baseline,finalPosition:observed?.finalPosition,
     cdpSendToFirstInputFrameMs:sentWire&&receivedWire?(receivedWire.timestamp-sentWire.timestamp)*1000:null};
   }));
   return{seat,baselineStepMs:stats(baseline.map(x=>x.stepMs)),baselineCheckpointMs:stats(r.hashes.filter(x=>x.frame>0&&x.frame<=baselineEnd-5).map(x=>x.ms)),baselineFrameIntervalsMs:stats(deltas),
    baselineObservedFps:deltas.length?1000/(deltas.reduce((a,b)=>a+b,0)/deltas.length):null,
    allStepMs:stats(r.frames.map(x=>x.stepMs)),allCheckpointMs:stats(r.hashes.map(x=>x.ms)),
    receiveToStepStartMs:stats(r.frames.filter(x=>x.receiveAt).map(x=>x.start-x.receiveAt)),
    arrivalAheadOfLastAck:stats(r.receives.map(x=>x.frame-x.ack)),
    cdpToJsQueueExtraLowerBoundMs:stats(matched.map(x=>x.delta-reference)),inputs};
  });
  await writeFile(`local/evidence/input-latency-${d.kind}-${values.tag}.json`,JSON.stringify({game,room,origin:app.url,tag:values.tag,privateRoot:values['private-root']??null,packageDir:d.dir,tapOnly:values['tap-only'],lead:values.lead??'deployed/default',slowPeerMs:values['tap-only']?0:Number(values['slow-ms']),browser:browser.version(),elapsedMs:Date.now()-started,summaries,raw,wire,errors,
   limits:['Sparse position inspect is synchronous and separately reported; second/third sampled response frames include prior probe overhead.','CDP/JS queue estimate is excess over minimum observed clock offset, not an OS packet arrival measurement.','Intentional slow-peer fixture is test-only; baseline pacing excludes it and position probes.']},null,2)+'\n');
  console.log('LATENCY_SUMMARY',game,JSON.stringify(summaries.map(({inputs,...s})=>({...s,inputs:inputs.map(x=>({id:x.id,sender:x.sender,observer:x.observer,nativeMs:x.keyToNativeMovementMs,inputMs:x.keyToFirstAppliedMs,inspectMs:x.probeInspectMs,cdpMs:x.cdpSendToFirstInputFrameMs}))}))));
  for(const p of pages)await p.locator('#match-return').click();
 }finally{await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
}
