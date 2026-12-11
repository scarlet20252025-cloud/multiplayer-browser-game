// Real UI/input acceptance for the original-art Kingsoft Great Race web port.
// No game position, health, speed, progress, result or timer is injected.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
import {startGameLobby} from './start-game-lobby.mjs';

const {values}=parseArgs({options:{
  origin:{type:'string'},'private-root':{type:'string',default:'local/private-games'},
  port:{type:'string',default:'19650'},tag:{type:'string',default:''},
  headed:{type:'boolean',default:false},mixed:{type:'boolean',default:true},
  'chromium-channel':{type:'string'},'skip-escape':{type:'boolean',default:false},
  'skip-timeout':{type:'boolean',default:false},
}});
assert.match(values.tag,/^[a-z0-9-]*$/);
const suffix=values.tag?'-'+values.tag:'';
const evidence=path.resolve('local/evidence');
const temporary=await mkdtemp(path.join(os.tmpdir(),'great-race-qa-'));
const steps=[],errors=[],responses=[],gameObservations=[],consoleErrors=[];
let app,chrome,fox,peers=[];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const click=(page,selector)=>page.locator(selector).evaluate(element=>element.click());
const state=page=>page.evaluate(()=>window.raceQaState);
const wait=(page,predicate,arg,timeout=15000)=>page.waitForFunction(predicate,arg,{timeout,polling:30});
function isExpectedIcon404(url,status){
  if(status!==404||!app?.url)return false;
  try{
    const resource=new URL(url);
    return resource.origin===new URL(app.url).origin&&resource.pathname==='/favicon.ico'&&!resource.search&&!resource.hash;
  }catch{return false;}
}
async function record(name,detail={}){
  steps.push({name,at:new Date().toISOString(),...detail});
  console.log('PASS',name,JSON.stringify(detail));
}
async function attach(page,seat){
  page.setDefaultTimeout(30000);
  page.on('pageerror',error=>errors.push({seat,message:error.message}));
  page.on('console',message=>{
    if(message.type()!=='error')return;
    const text=message.text();
    const expectedTransport=/WebSocket|RECONNECT_TIMEOUT|ERR_INTERNET_DISCONNECTED/.test(text);
    const sourceUrl=message.location().url;
    const expectedIcon=isExpectedIcon404(sourceUrl,/\b404\b/.test(text)?404:null);
    consoleErrors.push({seat,message:text.slice(0,500),sourceUrl,expectedTransport,expectedIcon});
  });
  page.on('response',response=>{if(response.status()>=400&&!isExpectedIcon404(response.url(),response.status()))responses.push({seat,status:response.status(),path:new URL(response.url()).pathname});});
  await page.addInitScript(()=>{
    window.raceQaEvents=[];
    const Native=WebSocket;
    window.WebSocket=class extends Native{
      constructor(...args){
        super(...args);
        if(new URL(args[0],location.href).pathname!=='/typing-race')return;
        window.raceQaSocket=this;
        this.addEventListener('message',({data})=>{
          const message=JSON.parse(data);
          if(['welcome','race','ended'].includes(message.type)){
            window.raceQaState={...window.raceQaState,...message};
            window.raceQaEvents.push({type:message.type,phase:message.phase,paused:message.paused,round:message.round,
              revision:message.revision,winner:message.winner,reason:message.reason,elapsedMs:message.elapsedMs,
              players:message.players?.map(({seat,role,ready,cursor,speed,position,connected})=>({seat,role,ready,cursor,speed,position,connected}))});
          }else if(message.type==='typed'){
            const own=window.raceQaState?.players[window.raceQaState.seat];
            if(own)for(const key of ['cursor','totalCorrect','mistakes','lastSeq','cycles'])if(message[key]!==undefined)own[key]=message[key];
          }
          if(window.raceQaEvents.length>250)window.raceQaEvents.shift();
        });
      }
    };
  });
}
async function typeCharacter(page,char){
  await page.locator('#typing').focus();
  // Chromium and Firefox both dispatch ordinary insertText beforeinput here.
  await page.keyboard.insertText(char);
}
async function typeUntil(page,predicate,{timeout=20000,delay=50}={}){
  const end=Date.now()+timeout;let count=0;
  while(Date.now()<end){
    const current=await state(page);
    if(predicate(current))return count;
    assert.equal(current.phase,'playing','Typing unexpectedly left playing');
    const char=await page.evaluate(()=>{
      const cursor=Number(document.querySelector('#count').textContent.split('/')[0]);
      return Array.from(window.raceQaState.text)[cursor];
    });
    assert.equal(typeof char,'string');await typeCharacter(page,char);count++;await sleep(delay);
    if(count%250===0)console.log('TYPING',JSON.stringify({count,cursor:(await state(page)).players[current.seat].cursor}));
  }
  throw Error('Typing objective timed out after '+count+' ordinary characters');
}
async function begin(a,b){
  await click(a,'#ready');
  await wait(b,()=>window.raceQaState?.players[0].ready===true);
  await click(b,'#ready');
  await Promise.all([a,b].map(page=>wait(page,()=>window.raceQaState?.phase==='playing',undefined,10000)));
}
async function rematch(a,b){
  const previous=(await state(a)).round;
  await click(a,'#restart');
  await wait(b,()=>window.raceQaState?.restartVotes?.length===1);
  await click(b,'#restart');
  await Promise.all([a,b].map(page=>wait(page,round=>window.raceQaState?.round===round+1&&window.raceQaState.phase==='select',previous)));
  for(const page of [a,b]){
    const next=await state(page);assert.ok(next.players.every(player=>!player.ready&&player.cursor===0&&player.speed===0));
  }
  await record('two rematch votes reset preparation and progress',{round:previous+1});
}
try{
  await mkdir(evidence,{recursive:true});
  if(values.origin)app={url:values.origin,close:async()=>{}};
  else{
    const manifests=path.join(temporary,'manifests');await mkdir(manifests);
    const manifest=JSON.parse(await readFile('config/games/great-race.json','utf8'));manifest.listed=true;
    await writeFile(path.join(manifests,'great-race.json'),JSON.stringify(manifest));
    app=await startGameLobby({root:temporary,manifestsDir:manifests,shanyiRoot:path.resolve(values['private-root']),
      roomsFile:path.join(temporary,'rooms.json'),viewerPort:Number(values.port),lobbyPort:Number(values.port)+1});
  }
  chrome=await chromium.launch({headless:!values.headed,channel:values['chromium-channel'],args:[
    '--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  if(values.mixed)fox=await firefox.launch({headless:!values.headed,firefoxUserPrefs:{'media.volume_scale':'0'}});
  peers=[await chrome.newPage({viewport:{width:1366,height:900},deviceScaleFactor:1.25}),
    await (fox??chrome).newPage({viewport:{width:1366,height:900},deviceScaleFactor:1.25})];
  for(const [seat,page] of peers.entries())await attach(page,seat);
  const [a,b]=peers;
  const room='QA-typing-'+Date.now().toString(36),password='typing-browser-qa';
  async function dismiss(page){const profile=page.locator('[data-action="save-profile"]');if(await profile.isVisible())await click(page,'[data-action="save-profile"]');}
  await a.goto(app.url,{waitUntil:'domcontentloaded'});
  await a.locator('[data-action="focus-create"][data-game="great-race"]').waitFor();await dismiss(a);
  await click(a,'[data-action="focus-create"][data-game="great-race"]');
  await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);await click(a,'[data-action="create-room"]');
  await a.locator('.room-layout').waitFor();
  await b.goto(a.url(),{waitUntil:'domcontentloaded'});await dismiss(b);
  await b.locator('#join-password').fill(password);await click(b,'[data-action="confirm-join"]');await b.locator('.room-layout').waitFor();
  await record('unified lobby UI creates and joins private room',{room,origin:app.url,mixed:values.mixed});
  await click(a,'[data-action="level"][data-game="great-race"][data-level="0"]');
  await b.locator('[data-action="confirm-level"]').waitFor();await click(b,'[data-action="confirm-level"]');
  await Promise.all(peers.map(page=>page.waitForURL('**/great-race/index.html?*')));
  await Promise.all(peers.map(page=>page.locator('#ready:not(:disabled)').waitFor()));
  for(const page of peers){
    const url=new URL(page.url());assert.equal(url.hash,'');assert.ok(!url.searchParams.has('token'));
    const initial=await state(page);assert.equal(initial.phase,'select');assert.equal(initial.players.length,2);
    const geometry=await page.locator('#field').evaluate(canvas=>({width:canvas.width,height:canvas.height,cssWidth:canvas.getBoundingClientRect().width}));
    assert.ok(geometry.width>=800&&geometry.height>=600&&geometry.cssWidth>100);
  }
  await record('original asset preparation loads in both browsers with private URL tickets');
  await click(a,'button[data-role="thief"]');await wait(b,()=>window.raceQaState?.players[0].role==='thief'&&window.raceQaState.players[1].role==='police');
  await click(a,'button[data-role="police"]');await wait(b,()=>window.raceQaState?.players[0].role==='police'&&window.raceQaState.players[1].role==='thief');
  const article=(await state(a)).articles.reduce((best,item)=>item.length<best.length?item:best);
  await a.locator('#article').selectOption(String(article.id));await wait(b,id=>window.raceQaState?.articleId===id,String(article.id));
  await record('roles swap atomically and selected original article synchronizes',{articleId:article.id,length:article.length});
  await click(a,'#ready');await wait(b,()=>window.raceQaState?.players[0].ready===true);
  await a.reload({waitUntil:'domcontentloaded'});await a.locator('#ready:not(:disabled)').waitFor();
  assert.equal((await state(a)).players[0].ready,true);
  await click(b,'[data-vehicle="car"]');await wait(a,()=>window.raceQaState?.players[1].vehicle==='car');
  assert.equal((await state(a)).players[0].ready,true);
  await click(b,'[data-vehicle="bike"]');await wait(a,()=>window.raceQaState?.players[1].vehicle==='bike');
  await record('first ready survives refresh and other player vehicle change');
  await a.screenshot({path:path.join(evidence,'great-race-preparation'+suffix+'.png'),fullPage:true});
  await a.setViewportSize({width:390,height:844});await sleep(200);
  const mobile=await a.evaluate(()=>({width:innerWidth,documentWidth:document.documentElement.scrollWidth,
    stageWidth:document.querySelector('#stage').getBoundingClientRect().width,
    readyInsideScroll:document.querySelector('#ready').closest('.screen').scrollHeight>0}));
  assert.ok(mobile.documentWidth<=mobile.width+1);assert.ok(mobile.stageWidth>100);
  await a.locator('#ready').scrollIntoViewIfNeeded();await a.screenshot({path:path.join(evidence,'great-race-mobile'+suffix+'.png'),fullPage:true});
  await a.setViewportSize({width:1366,height:900});await record('mobile preparation fits width and ready remains reachable',mobile);
  await click(b,'#ready');await Promise.all(peers.map(page=>wait(page,()=>window.raceQaState?.phase==='playing',undefined,10000)));
  for(const page of peers)assert.ok((await state(page)).players.every(player=>player.ready));
  await record('second ready starts both peers without clearing first ready');
  const before=await state(a),wrong=Array.from(before.text)[0]==='~'?'#':'~';
  await typeCharacter(a,wrong);await wait(a,()=>window.raceQaState.players[0].mistakes===1);
  const rejected=await state(a);assert.equal(rejected.players[0].cursor,0);assert.equal(rejected.players[0].speed,0);
  await typeCharacter(a,Array.from(before.text)[0]);await wait(b,()=>window.raceQaState.players[0].cursor===1&&window.raceQaState.players[0].speed>0);
  await record('ordinary wrong key does not advance; correct key accelerates');
  await a.screenshot({path:path.join(evidence,'great-race-playing'+suffix+'.png'),fullPage:true});
  // Genuine transport interruption only; no application state is overwritten.
  await a.context().setOffline(true);await a.evaluate(()=>window.raceQaSocket.close());
  await wait(b,()=>window.raceQaState?.paused===true);
  const frozen=await state(b);await sleep(1500);const still=await state(b);
  assert.equal(still.elapsedMs,frozen.elapsedMs);assert.deepEqual(still.players.map(p=>p.position),frozen.players.map(p=>p.position));
  await a.context().setOffline(false);await a.reload({waitUntil:'domcontentloaded'});
  await Promise.all(peers.map(page=>wait(page,()=>window.raceQaState?.phase==='playing'&&!window.raceQaState.paused)));
  assert.equal((await state(a)).players[0].cursor,1);
  await record('disconnect freezes simulation and refresh restores same progress within grace');
  const typed=await typeUntil(a,current=>current.phase==='completed',{timeout:15000});
  await wait(b,()=>window.raceQaState?.phase==='completed');
  const caught=await state(a);assert.equal(caught.reason,'POLICE_CAPTURED');assert.equal(caught.winner,0);
  await a.locator('#restart').waitFor();await record('actual police typing produces capture and rematch UI',{typed,elapsedMs:caught.elapsedMs});
  await a.screenshot({path:path.join(evidence,'great-race-capture'+suffix+'.png'),fullPage:true});
  await rematch(a,b);
  if(!values['skip-escape']){
    await begin(a,b);
    const escapedChars=await typeUntil(b,current=>current.phase==='completed',{timeout:240000,delay:25});
    await wait(a,()=>window.raceQaState?.phase==='completed');
    const escaped=await state(b);assert.equal(escaped.reason,'THIEF_ESCAPED');assert.equal(escaped.winner,1);
    assert.equal(escaped.players[1].cursor,article.length);await record('actual thief completes full original article and escapes',{typed:escapedChars,length:article.length});
    await rematch(a,b);
  }
  if(!values['skip-timeout']){
    await begin(a,b);await a.context().setOffline(true);await a.evaluate(()=>window.raceQaSocket.close());
    await wait(b,()=>window.raceQaState?.phase==='ended',undefined,26000);
    assert.equal((await state(b)).reason,'MATCH_RECONNECT_TIMEOUT');
    await b.locator('#result-return').waitFor();await record('twenty second disconnect timeout ends cleanly with return action');
    await a.context().setOffline(false);
    for(const [seat,page] of peers.entries())gameObservations.push({seat,url:page.url(),
      ...(await page.evaluate(()=>({events:window.raceQaEvents,text:document.body.innerText.slice(-2000)})))});
    await click(b,'#result-return');await b.locator('.room-layout').waitFor();
    await click(a,'#return');await a.locator('.room-layout').waitFor();
    await record('both real return actions reconnect unified room');
  }
  assert.deepEqual(errors,[],'Unexpected browser exceptions');assert.deepEqual(responses,[],'Unexpected HTTP failures');
  assert.deepEqual(consoleErrors.filter(item=>!item.expectedTransport&&!item.expectedIcon),[],'Unexpected console errors');
  await record('browser console and resource requests clean');
}catch(error){
  errors.push({fatal:error.stack});
  for(const [seat,page] of peers.entries())await page.screenshot({path:path.join(evidence,`great-race-failure-${seat}${suffix}.png`),fullPage:true}).catch(()=>{});
  throw error;
}finally{
  const observations=[...gameObservations];
  for(const [seat,page] of peers.entries())observations.push({seat,url:page.url(),
    ...(await page.evaluate(()=>({events:window.raceQaEvents,text:document.body.innerText.slice(-2000)})).catch(error=>({error:error.message})))});
  await mkdir(evidence,{recursive:true});await writeFile(path.join(evidence,'great-race-browser'+suffix+'.json'),JSON.stringify({steps,errors,responses,consoleErrors,observations},null,2));
  // Public acceptance uses only this run's own authenticated UI seats to leave.
  // Normal empty-room retention/expiry remains the platform's responsibility.
  if(values.origin)for(const page of peers){
    await page.context().setOffline(false).catch(()=>{});
    if(new URL(page.url()).pathname==='/great-race/index.html')await click(page,'#return').catch(()=>{});
    await page.locator('.room-layout').waitFor({timeout:5000}).catch(()=>{});
    if(await page.locator('[data-action="leave"]').isVisible().catch(()=>false))await click(page,'[data-action="leave"]').catch(()=>{});
  }
  await fox?.close();await chrome?.close();await app?.close();await rm(temporary,{recursive:true,force:true});
}
