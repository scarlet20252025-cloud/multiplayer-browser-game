import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {parseArgs} from 'node:util';
import {mkdir,readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
import {startGameLobby} from './start-game-lobby.mjs';
const {values}=parseArgs({options:{direct:{type:'boolean'},map:{type:'string'},tabs:{type:'boolean'},duel:{type:'boolean'},settlement:{type:'boolean'},game:{type:'string'},origin:{type:'string'},mixed:{type:'boolean',default:true},port:{type:'string',default:'19610'},'private-root':{type:'string',default:'local/private-games'}}});
const definitions={
 'boxhead-two':{dir:'boxhead-two',rate:50,external:true},
 'badminton-two':{dir:'badminton-two',rate:60,external:true},
 'retro-magic-monster':{dir:'square-meal',rate:25},
 'retro-double-edged':{dir:'double-edged',rate:30},
 'retro-bad-ice-cream':{dir:'bad-ice-cream',rate:30},
 'retro-chaos-faction':{dir:'chaos-faction',rate:35},
 'retro-rotate-racer':{dir:'rotate-racer',rate:25},
};
const game=values.game,definition=definitions[game];
assert.ok(definition,'Choose a supported --game');
if(values.duel)assert.equal(game,'boxhead-two')
const scripted=values.duel&&values.settlement
const tape=scripted?JSON.parse(await readFile(new URL('./boxhead-duel-replay.json',import.meta.url),'utf8')):null
const level=values.duel?1:Number(values.map??0);
const evidenceId=game+(values.duel?'-duel':level?'-map'+level:'');
const room='NP-'+game.slice(6,12)+'-'+Date.now().toString(36),password='retro-acceptance';
const temporary=await mkdtemp(path.join(os.tmpdir(),'retro-room-'));
let app,browser,other,pages;
try{
 const manifestsDir=path.join(temporary,'manifests');await mkdir(manifestsDir);
 const manifest=JSON.parse(await readFile((definition.external?path.join(values['private-root'],'manifests')+'/':'config/games/')+game+'.json','utf8'));
 Object.assign(manifest,{runtime:'browser-lockstep',adapter:'frame-lockstep',listed:true,capabilities:{lockstep:true,levelVote:true}});
 manifest.package={...manifest.package,dir:definition.dir,entry:'index.html',levels:'levels.json',bridge:'netplay.mjs',tickRate:definition.rate,
   templeId:game,storagePrefix:game+'-lockstep'};
 await writeFile(path.join(manifestsDir,game+'.json'),JSON.stringify(manifest));
 app=values.origin?{url:values.origin,close:async()=>{}}:await startGameLobby({root:temporary,shanyiRoot:path.resolve(values['private-root']),manifestsDir,
   roomsFile:path.join(temporary,'rooms.json'),viewerPort:Number(values.port),lobbyPort:Number(values.port)+1});
 const direct={firefoxUserPrefs:{'media.volume_scale':'0.0',...(values.direct?{'network.proxy.type':0}:{})}}
 browser=values.tabs?await firefox.launch(direct):await chromium.launch({channel:definition.external?'msedge':undefined,args:[...(values.direct?['--no-proxy-server']:[]),'--mute-audio','--disable-background-timer-throttling']});
 if(values.mixed&&!values.tabs)other=await firefox.launch(direct);
 pages=values.tabs?[await (await browser.newContext({viewport:{width:1500,height:900}})).newPage()]:[await browser.newPage(),await(other??browser).newPage()];if(values.tabs)pages.push(await pages[0].context().newPage());const[a,b]=pages;
 for(const page of pages){
  page.setDefaultTimeout(definition.external?180000:120000);
  page.on('pageerror',e=>console.log('PAGE_ERROR',e.message));
  page.on('console',m=>{if(m.text().startsWith('duel-frame'))console.log(m.text());if(m.type()==='error')console.log('BROWSER_ERROR',m.text().replace(/([?&]token=)[^&\s"]+/gi,'$1[redacted]').slice(0,350))});
  if(definition.external)await page.route('**/'+definition.dir+'/runtime.mjs',async route=>{
   const response=await route.fetch()
   await route.fulfill({response,body:(await response.text()).replace('player.volume=0.5','player.volume=0')})
  })
  await page.addInitScript(tape=>{
   window.retroEvents=[];const Native=WebSocket;
   window.WebSocket=class extends Native{constructor(...args){super(...args);if(new URL(args[0],location.href).pathname==='/lockstep'){
    if(tape){
     let seat,round=0,mask=0,lead,received=0
     const frames=tape.flatMap(([count,...pair])=>Array(count).fill(pair))
     // Delay only acks that would allow the server to cross an input boundary.
     // Send the new input before releasing those acks on the same socket.
     const pending=[]
     const flush=()=>{
      while(pending.length&&pending[0].until<=received)super.send(pending.shift().data)
     }
     this.send=data=>{
      const m=JSON.parse(data)
      if(round!==1||m.type!=='ack')return super.send(data)
      const boundary=m.frame+lead-1
      const change=frames[boundary]?.[seat]!==frames[boundary-1]?.[seat]
      pending.push({data,until:change?boundary:0})
      flush()
     }
     this.addEventListener('message',event=>{
      const m=JSON.parse(event.data)
      if(m.type==='welcome'){
       seat=m.seat
       lead=window.testLead=m.maxFrameLead
       // No input is accepted before start. Keep the first flight neutral
       // so startup RTT cannot determine the first movement frame.
       frames.fill([0,0],0,lead)
      }
      if(m.type==='start')round++
      if(round!==1||!['start','frame'].includes(m.type))return
      const frame=m.frame??0
      if(frame&&m.masks[seat]!==mask)(window.missedInputs??=[]).push(frame)
      const next=frames[frame]?.[seat]??0
      if(next!==mask)this.send(JSON.stringify({type:'input',mask:next}))
      mask=next
      received=frame
      flush()
      if(frame%500===0)console.log('duel-frame',frame)
     })
    }
    window.retroSocket=this;this.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.type!=='frame')window.retroEvents.push(m)});
   }}};
  },tape);
  await page.route('**/'+definition.dir+'/netplay.mjs',async route=>{
   const response=await route.fetch(),source=await response.text();
   const wrapper=`\nconst testFactory=createGame;createGame=async options=>{const g=await testFactory(options);window.retroGame=g;window.retroFrame=0;window.retroHashes={};window.retroTimings=[];const step=g.step,hash=g.stateHash;g.step=m=>{const t=performance.now();const result=step.call(g,m);window.retroTimings.push(['step',m.frame,performance.now()-t]);window.retroFrame=m.frame;if(options.tickRate>=50&&m.frame<=30){(window.firstInputs??=[]).push([m.frame,m.masks,m.pressed]);if(m.frame===30)window.firstImage=document.querySelector('iframe').contentDocument.querySelector('ruffle-player').shadowRoot.querySelector('canvas').toDataURL()}return result};g.stateHash=()=>{const t=performance.now();const value=hash.call(g);if(!window.retroFrame){window.firstImage=document.querySelector("iframe").contentDocument.querySelector("ruffle-player").shadowRoot.querySelector("canvas").toDataURL();window.firstLevel=options.levelId};window.retroTimings.push(['hash',window.retroFrame,performance.now()-t]);window.retroHashes[window.retroFrame]=value;return sessionStorage.getItem('retro-force-desync')?((parseInt(value.slice(0,8),16)^1)>>>0).toString(16).padStart(8,'0'):value};return g};`;
   await route.fulfill({response,body:source+wrapper});
  });
 }
 const dismiss=async page=>{const save=page.locator('[data-action="save-profile"]');if(await save.isVisible())await save.click()};
 await a.goto(app.url);await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
 await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();
 await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);await a.locator('[data-action="create-room"]').click();
 await a.locator('.room-layout').waitFor();await b.goto(a.url());await b.locator('#join-password').waitFor();await dismiss(b);
 await b.locator('#join-password').fill(password);await b.locator('[data-action="confirm-join"]').click();await b.locator('.room-layout').waitFor();
 const waitFrame=(page,n)=>page.waitForFunction(n=>{
  if(window.retroEvents?.some(event=>event.type==='ended'))throw Error('Session ended before frame '+n)
  return window.retroFrame>=n
 },n,{polling:80});
 const start=async(play=true)=>{
  await a.locator(`[data-action="level"][data-game="${game}"][data-level="${level}"]`).click();await b.locator('[data-action="confirm-level"]').click();
  await Promise.all(pages.map(p=>p.waitForURL('**/'+definition.dir+'/index.html?*')));
  for(const p of pages)assert.equal(new URL(p.url()).searchParams.get('level'),String(level));
  if(play)await Promise.all(pages.map(p=>waitFrame(p,5)));
 };
 const returnBoth=async()=>{for(const p of pages)await p.locator('#match-return').click();await Promise.all(pages.map(p=>p.locator('.room-layout').waitFor()))};
 await start();
 if(game==='badminton-two'){
  const leads=await Promise.all(pages.map(page=>page.evaluate(()=>retroEvents.find(e=>e.type==='welcome')?.maxFrameLead)))
  assert.deepEqual(leads,[manifest.package.maxFrameLead,manifest.package.maxFrameLead])
  console.log('Confirmed frame lead limits',leads)
 }
 if(values.tabs){
  const samples=[]
  await mkdir('local/evidence',{recursive:true})
  if(game==='badminton-two')for(const page of pages)await page.evaluate(left=>{
   const c=document.createElement('canvas')
   c.width=150;c.height=30
   const ctx=c.getContext('2d',{willReadFrequently:true})
   window.motion=[]
   window.trackMotion=()=>{
    const start=performance.now()
    function sample(){
     const ms=Math.round(performance.now()-start)
     if(ms>5000)return
     const img=document.querySelector('[data-local-frame]')
     if(!img)return
     ctx.drawImage(img,left?30:390,370,300,60,0,0,150,30)
     const data=ctx.getImageData(0,0,150,30).data
     let sum=0,n=0
     for(let i=0;i<data.length;i+=4){
      if(data[i]>230&&data[i+1]>230&&data[i+2]>230){sum+=(i/4)%150;n++}
     }
     if(n)motion.push([retroFrame,ms,Math.round(sum*2/n)])
     requestAnimationFrame(sample)
    }
    sample()
   }
  },page===a)
  for(const [index,p] of [b,a,b,a,b,a].entries()){
   await p.bringToFront()
   // Simulate the compositor dropping the original iframe, keeping its backing store live.
   await p.locator('#match-stage iframe').evaluate(el=>{el.style.opacity='0'})
   await p.waitForFunction(()=>Number(document.querySelector('#match-stage [data-local-frame]')?.dataset.localFrame)>1)
   await p.setViewportSize({width:index<2?1500:1190,height:index<2?900:720})
   const move=p===a?'KeyD':'KeyA'
   if(index>=4&&game==='badminton-two')await p.evaluate(()=>window.trackMotion())
   if(index>=4)await p.keyboard.down(move)
   await waitFrame(p,(await p.evaluate(()=>retroFrame))+25)
   const png=await p.locator('#match-stage').screenshot()
   if(index>=4)await p.keyboard.up(move)
   if(game==='badminton-two'){
    await writeFile('local/evidence/rally-'+index+'.png',png)
    if(index>=4){
     const trace=await p.evaluate(()=>window.motion)
     const first=trace.find(row=>Math.abs(row[2]-trace[0][2])>=4)
     console.log('response',first,'samples',trace.length)
     assert.ok(first,'No visible player movement')
     await writeFile('local/evidence/rally-'+index+'.json',JSON.stringify(trace))
    }
   }
   const sample=await p.evaluate(async base64=>{
    const img=new Image()
    img.src='data:image/png;base64,'+base64
    await img.decode()
    const c=document.createElement('canvas')
    c.width=80;c.height=60
    const ctx=c.getContext('2d')
    ctx.drawImage(img,0,0,80,60)
    const pixels=ctx.getImageData(0,0,80,60).data
    let lit=0
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]+pixels[i+1]+pixels[i+2]>150)lit++
    return {frame:retroFrame,lit:lit/4800,width:img.width,height:img.height}
   },png.toString('base64'))
   const digest=createHash('sha256').update(png).digest('hex')
   if(index>=4)assert.notEqual(samples[index-2].digest,digest,'Frozen game surface')
   samples.push({...sample,digest})
   console.log('TAB',index,sample)
   assert.ok(sample.lit>.35&&sample.lit<.995,'Blank game surface')
  }
  await returnBoth()
  await mkdir('local/evidence',{recursive:true})
  await writeFile('local/evidence/'+evidenceId+'-tabs.json',JSON.stringify({origin:app.url,samples},null,2)+'\n')
 }else if(values.settlement){
  assert.ok(['boxhead-two','badminton-two'].includes(game))
  if(game==='badminton-two')await a.evaluate(()=>{
   let down=false
   const timer=setInterval(()=>{
    if(!window.retroGame||document.body.innerText.includes('已结算')){clearInterval(timer);return}
    down=!down
    window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code:'KeyJ'}))
   },300)
  })
  const retry=p=>p.getByRole('button',{name:/再来一局/})
  await Promise.all(pages.map(p=>retry(p).waitFor({timeout:800000})))
  const settled=await Promise.all(pages.map(p=>p.evaluate(label=>({frame:retroFrame,hash:retroHashes[retroFrame],label:document.body.innerText.includes(label)}),(scripted||game==='badminton-two')?'P1 获胜':'合作挑战结束')))
  assert.deepEqual(settled[0],settled[1])
  if(scripted)for(const p of pages){
   assert.equal(await p.evaluate(()=>testLead),manifest.package.maxFrameLead)
   assert.deepEqual(await p.evaluate(()=>window.missedInputs??[]),[])
  }
  assert.ok(settled[0].hash&&settled[0].label&&settled[0].frame>0)
  const initial=await a.evaluate(()=>retroHashes[0])
  await retry(a).click()
  await b.getByRole('button',{name:/再来一局 1\/2/}).click()
  await Promise.all(pages.map(p=>p.waitForFunction(end=>window.retroFrame>=60&&window.retroFrame<end,settled[0].frame)))
  const replay=await Promise.all(pages.map(p=>p.evaluate(()=>retroHashes[60])))
  assert.ok(replay[0]);assert.equal(replay[0],replay[1])
  if(scripted)for(const p of pages)assert.equal(await p.evaluate(()=>retroHashes[0]),initial,'Arena changed on rematch')
  await returnBoth()
  const record={game,level,origin:app.url,mixed:values.mixed,scripted:Boolean(scripted),maxFrameLead:manifest.package.maxFrameLead,settled,initial,replay,returned:true}
  await mkdir('local/evidence',{recursive:true})
  await writeFile('local/evidence/'+evidenceId+'-settlement.json',JSON.stringify(record,null,2)+'\n')
  console.log('PASS settlement and retry',JSON.stringify(record))
 }else{
 await a.keyboard.down('KeyD');await waitFrame(a,23);await a.keyboard.up('KeyD');
 await b.keyboard.down('KeyA');await waitFrame(b,43);await b.keyboard.up('KeyA');
 await a.evaluate(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyJ'}));window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyJ'}))});
 await waitFrame(a,70);
 for(const p of pages)await p.evaluate(()=>{const d=document.querySelector('iframe').contentDocument;Object.defineProperty(d,'hidden',{configurable:true,get:()=>true});d.dispatchEvent(new Event('visibilitychange'))});
 await Promise.all(pages.map(p=>waitFrame(p,180)));
 for(const p of pages)await p.evaluate(()=>{const d=document.querySelector('iframe').contentDocument;Object.defineProperty(d,'hidden',{configurable:true,get:()=>false});d.dispatchEvent(new Event('visibilitychange'))});
 await Promise.all(pages.map(p=>waitFrame(p,320)));
 const hashes=await Promise.all(pages.map(p=>p.evaluate(()=>retroHashes)));
 for(let n=0;n<=300;n+=30){assert.equal(hashes[0][n],hashes[1][n],'Mismatch at '+n);assert.ok(hashes[0][n],'Missing checkpoint '+n)}
 const liveTimings=await Promise.all(pages.map(p=>p.evaluate(()=>{
  const summarize=kind=>{const values=retroTimings.filter(t=>t[0]===kind).map(t=>t[2]).sort((a,b)=>a-b);return {
   samples:values.length,meanMs:values.reduce((a,b)=>a+b,0)/values.length,p95Ms:values[Math.floor(values.length*.95)],maxMs:values.at(-1)}};
  return {step:summarize('step'),checkpoint:summarize('hash')};
 })));
 console.log('TIMINGS',JSON.stringify(liveTimings));
 console.log('PASS',game,'320 live frames, mixed browsers, inputs and hide/show');
 const before=await a.evaluate(()=>retroEvents.length);
 await b.context().setOffline(true);await b.evaluate(()=>retroSocket.close(4001,'Acceptance disconnect'));
 await a.waitForFunction(i=>retroEvents.slice(i).some(e=>e.type==='paused'),before,{polling:80});
 const paused=await a.evaluate(()=>retroFrame);await a.waitForTimeout(300);assert.equal(await a.evaluate(()=>retroFrame),paused);
 await b.context().setOffline(false);await Promise.all(pages.map(p=>waitFrame(p,paused+4)));
 const refresh=await a.evaluate(()=>retroFrame);await b.reload();await Promise.all(pages.map(p=>waitFrame(p,refresh+8)));
 console.log('PASS',game,'disconnect freeze/recovery and full refresh replay');
 await mkdir('local/evidence',{recursive:true});await a.screenshot({path:'local/evidence/'+evidenceId+'-room.png'});
 await returnBoth();await b.evaluate(()=>sessionStorage.setItem('retro-force-desync','1'));await start(false);
 for(const p of pages)await p.locator('.game-loader__detail').filter({hasText:/游戏状态不一致/}).waitFor();
 await returnBoth();
 const report={passed:true,game,level,room,origin:app.url,mixed:values.mixed,liveTimings,checks:['room create/join','level vote','320 frames','input','visibility','short tap','freeze/recovery','refresh replay','desync','return to room']};
 await writeFile('local/evidence/'+evidenceId+'-room-checks.json',JSON.stringify(report,null,2)+'\n');
 console.log('PASS',game,'desync fail-closed, return and room cleanup');
 }
}catch(error){
 await mkdir('local/evidence',{recursive:true});
 if(definition.external)for(const [i,p] of (pages??[]).entries()){
  const data=await p.evaluate(()=>({level:window.firstLevel,image:window.firstImage,inputs:window.firstInputs,hashes:window.retroHashes})).catch(()=>null)
  if(data?.image){
   await writeFile('local/evidence/'+evidenceId+'-f30-'+i+'.png',Buffer.from(data.image.split(',')[1],'base64'))
   delete data.image
   await writeFile('local/evidence/'+evidenceId+'-f30-'+i+'.json',JSON.stringify(data))
  }
 }
 const diagnostics=await Promise.all((pages||[]).map(p=>p.evaluate(()=>{
  let state;try{state=String(window.retroGame?.inspect?.()).slice(0,2000)}catch(error){state=error.message}
  return {text:document.body.innerText.slice(-1200),events:window.retroEvents,frame:window.retroFrame,state,
    timings:window.retroTimings?.slice(-25)};
 }).catch(e=>({error:e.message}))));
 await writeFile('local/evidence/'+evidenceId+'-room-failure.json',JSON.stringify(diagnostics,null,2));console.log('FAILED',game,diagnostics);throw error;
}finally{await other?.close();await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
