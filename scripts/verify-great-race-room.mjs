// v8 real browser acceptance: preparation belongs to the unified room.
// Only UI actions, ordinary typing and a genuine transport interruption are used.
// Delaying one asset request verifies the cold-load barrier without changing game state.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
import {startGameLobby} from './start-game-lobby.mjs';

const {values}=parseArgs({options:{
  origin:{type:'string'},'private-root':{type:'string',default:'local/private-games-room'},
  port:{type:'string',default:'19660'},tag:{type:'string',default:''},
  headed:{type:'boolean',default:false},mixed:{type:'boolean',default:true},
  'chromium-channel':{type:'string'},'full-escape':{type:'boolean',default:false},
  'loading-return-only':{type:'boolean',default:false},
  'transient-resource-failure':{type:'boolean',default:false},
}});
assert.match(values.tag,/^[a-z0-9-]*$/);
assert.ok(!(values['loading-return-only']&&values['transient-resource-failure']),'Use the interrupted-load and recovery acceptance scenarios separately');
const suffix=values.tag?'-'+values.tag:'';
const evidence=path.resolve('local/evidence');
const temporary=await mkdtemp(path.join(os.tmpdir(),'great-race-room-qa-'));
const steps=[],errors=[],responses=[],consoleErrors=[],observations=[],wire=[];
let app,chrome,fox,peers=[],holdAssets=false,heldAsset=false,releaseAssets,controlledFailure;
const assetGate=new Promise(resolve=>{releaseAssets=resolve});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const click=(page,selector)=>page.locator(selector).evaluate(element=>element.click());
const state=page=>page.evaluate(()=>window.raceQaState);
const roomState=page=>page.evaluate(()=>window.roomQaState);
const wait=(page,predicate,arg,timeout=15000)=>page.waitForFunction(predicate,arg,{timeout,polling:30});
const role=value=>`[data-action="typing-role"][data-typing-role="${value}"]`;
const vehicle=value=>`[data-action="typing-vehicle"][data-typing-vehicle="${value}"]`;
const redact=value=>String(value).replace(/([?&#]token=)[a-f0-9]{48}/gi,'$1[redacted]');
function isExpectedIcon404(url,status){
  if(status!==404||!app?.url)return false;
  try{const resource=new URL(url);return resource.origin===new URL(app.url).origin&&resource.pathname==='/favicon.ico'&&!resource.search&&!resource.hash}catch{return false}
}
async function record(name,detail={}){steps.push({name,at:new Date().toISOString(),...detail});console.log('PASS',name,JSON.stringify(detail))}
async function attach(page,seat){
  page.setDefaultTimeout(30000);
  await page.exposeFunction('raceQaObserve',event=>wire.push({seat,...event}));
  page.on('pageerror',error=>errors.push({seat,message:error.message}));
  page.on('response',response=>{
    if(response.status()<400||isExpectedIcon404(response.url(),response.status()))return;
    if(controlledFailure&&!controlledFailure.observed&&controlledFailure.seat===seat&&response.status()===502&&response.url()===controlledFailure.url){controlledFailure.observed=true;return;}
    responses.push({seat,status:response.status(),path:new URL(response.url()).pathname});
  });
  page.on('console',message=>{
    if(message.type()!=='error')return;
    const text=message.text(),sourceUrl=message.location().url;
    consoleErrors.push({seat,message:redact(text.slice(0,500)),sourceUrl:redact(sourceUrl),
      expectedTransport:/WebSocket|RECONNECT_TIMEOUT|ERR_INTERNET_DISCONNECTED/.test(text),
      expectedControlled:Boolean(controlledFailure&&controlledFailure.seat===seat&&sourceUrl===controlledFailure.url&&/\b502\b/.test(text)),
      expectedIcon:isExpectedIcon404(sourceUrl,/\b404\b/.test(text)?404:null)});
  });
  await page.addInitScript(()=>{
    window.raceQaEvents=[];window.roomQaEvents=[];
    const Native=WebSocket;
    window.WebSocket=class extends Native{
      constructor(...args){
        super(...args);
        const route=new URL(args[0],location.href).pathname;
        const game=route==='/typing-race';
        if(game)window.raceQaSocket=this;
        this.addEventListener('message',({data})=>{
          let m;try{m=JSON.parse(data)}catch{return}
          if(!game){
            if(m.room&&['welcome','state'].includes(m.type)){
              window.roomQaState=m.room;
              if(m.type==='welcome')window.roomQaSeat=m.seat;
              window.roomQaEvents.push({type:m.type,phase:m.room.phase,settings:m.room.typingRaceSettings,
                players:m.room.seats?.map(p=>({seat:p.seat,connected:p.connected,typingRace:p.typingRace}))});
              if(window.roomQaEvents.length>100)window.roomQaEvents.shift();
            }
            return;
          }
          if(['welcome','race','ended'].includes(m.type)){
            window.raceQaState={...window.raceQaState,...m};
            const event={type:m.type,phase:m.phase,paused:m.paused,roomPrepared:m.roomPrepared,loadedSeats:m.loadedSeats,round:m.round,
              revision:m.revision,articleId:m.articleId,winner:m.winner,reason:m.reason,elapsedMs:m.elapsedMs,
              players:m.players?.map(({seat,role,vehicle,ready,cursor,speed,position,connected,loaded})=>({seat,role,vehicle,ready,cursor,speed,position,connected,loaded}))};
            window.raceQaEvents.push(event);window.raceQaObserve({direction:'receive',at:Date.now(),...event});
            if(window.raceQaEvents.length>250)window.raceQaEvents.shift();
          }else if(m.type==='typed'){
            const own=window.raceQaState?.players[window.raceQaState.seat];
            if(own)for(const key of ['cursor','totalCorrect','mistakes','lastSeq','cycles'])if(m[key]!==undefined)own[key]=m[key];
          }
        });
        if(game){
          const nativeSend=this.send.bind(this);
          this.send=data=>{
            try{const m=JSON.parse(data);if(m.type==='runtime-loaded')window.raceQaObserve({direction:'send',at:Date.now(),...m})}catch{}
            return nativeSend(data);
          };
        }
      }
    };
  });
}
async function dismiss(page){if(await page.locator('[data-action="save-profile"]').isVisible())await click(page,'[data-action="save-profile"]')}
async function waitRoom(page){await page.locator('#typing-ready:not(:disabled)').waitFor();await wait(page,()=>Boolean(window.roomQaState?.typingRaceSettings))}
async function waitReady(page,seat,ready){await wait(page,({seat,ready})=>window.roomQaState?.seats[seat]?.typingRace?.ready===ready,{seat,ready})}
async function captureObservations(label){for(const [seat,page] of peers.entries())observations.push({label,seat,url:page.url(),...await page.evaluate(()=>({room:window.roomQaState,roomEvents:window.roomQaEvents,game:window.raceQaState,events:window.raceQaEvents,text:document.body.innerText.slice(-2000)}))})}
async function typeCharacter(page,char){await page.locator('#typing').focus();await page.keyboard.insertText(char)}
async function typeUntilCapture(page){
  const deadline=Date.now()+20000;let typed=0;
  while(Date.now()<deadline){
    const current=await state(page);if(current.phase==='completed')return typed;
    assert.equal(current.phase,'playing');
    const char=await page.evaluate(()=>Array.from(window.raceQaState.text)[Number(document.querySelector('#count').textContent.split('/')[0])]);
    assert.equal(typeof char,'string');await typeCharacter(page,char);typed++;await sleep(50);
  }
  throw Error('Actual police typing did not capture within 20 seconds');
}
async function typeUntilEscape(page){
  const deadline=Date.now()+240000;let typed=0;
  while(Date.now()<deadline){
    const current=await state(page);if(current.phase==='completed')return typed;
    assert.equal(current.phase,'playing');
    const char=await page.evaluate(()=>Array.from(window.raceQaState.text)[Number(document.querySelector('#count').textContent.split('/')[0])]);
    assert.equal(typeof char,'string');await typeCharacter(page,char);typed++;await sleep(35);
    if(typed%250===0)console.log('TYPING',JSON.stringify({typed,cursor:(await state(page)).players[current.seat].cursor}));
  }
  throw Error('Actual thief typing did not complete the original article within four minutes');
}
async function bothPlaying(){await Promise.all(peers.map(page=>wait(page,()=>window.raceQaState?.phase==='playing'&&!window.raceQaState.paused,undefined,15000)))}
async function assertGamePreparation(expected){
  for(const page of peers){
    const s=await state(page),url=new URL(page.url());
    assert.equal(url.hash,'');assert.ok(!url.searchParams.has('token'));assert.equal(s.roomPrepared,true);
    assert.equal(String(s.articleId),String(expected.articleId));
    assert.deepEqual(s.players.map(p=>({role:p.role,vehicle:p.vehicle})),expected.players);
    assert.equal(await page.locator('#ready').count(),0,'There must be no second game-page ready button');
    assert.equal(await page.locator('#settings').count(),0,'There must be no second settings menu');
    const geometry=await page.locator('#field').evaluate(canvas=>({width:canvas.width,height:canvas.height,cssWidth:canvas.getBoundingClientRect().width}));
    assert.ok(geometry.width>=800&&geometry.height>=600&&geometry.cssWidth>100);
  }
}
try{
  await mkdir(evidence,{recursive:true});
  if(values.origin)app={url:values.origin,close:async()=>{}};
  else{
    const manifests=path.join(temporary,'manifests');await mkdir(manifests);
    const manifest=JSON.parse(await readFile('config/games/great-race.json','utf8'));manifest.listed=true;
    await writeFile(path.join(manifests,'great-race.json'),JSON.stringify(manifest));
    app=await startGameLobby({root:temporary,manifestsDir:manifests,shanyiRoot:path.resolve(values['private-root']),roomsFile:path.join(temporary,'rooms.json'),viewerPort:Number(values.port),lobbyPort:Number(values.port)+1});
  }
  chrome=await chromium.launch({headless:!values.headed,channel:values['chromium-channel'],args:['--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  if(values.mixed)fox=await firefox.launch({headless:!values.headed,firefoxUserPrefs:{'media.volume_scale':'0'}});
  peers=[await chrome.newPage({viewport:{width:1366,height:900},deviceScaleFactor:1.25}),await(fox??chrome).newPage({viewport:{width:1366,height:900},deviceScaleFactor:1.25})];
  for(const [seat,page] of peers.entries())await attach(page,seat);
  const [a,b]=peers;
  await b.route('**/great-race/assets/**',async route=>{
    if(controlledFailure&&route.request().url()===controlledFailure.url)controlledFailure.requests++;
    if(holdAssets&&!heldAsset&&new URL(b.url()).pathname==='/great-race/index.html'&&new URL(route.request().url()).pathname.endsWith('.png')){
      heldAsset=true;
      if(values['transient-resource-failure'])controlledFailure={seat:1,url:route.request().url(),status:502,requests:1,observed:false};
      await assetGate;
      if(controlledFailure){await route.fulfill({status:502,contentType:'text/plain',headers:{'cache-control':'no-store'},body:'QA controlled one-shot 502; all retries use the actual server.'});return;}
    }
    await route.continue();
  });
  const name='QA-typing-room-'+Date.now().toString(36),password='typing-room-browser-qa';
  await a.goto(app.url,{waitUntil:'domcontentloaded'});await a.locator('[data-action="focus-create"][data-game="great-race"]').waitFor();await dismiss(a);
  await click(a,'[data-action="focus-create"][data-game="great-race"]');await a.locator('#create-name').fill(name);await a.locator('#create-password').fill(password);await click(a,'[data-action="create-room"]');await waitRoom(a);
  await b.goto(a.url(),{waitUntil:'domcontentloaded'});await dismiss(b);await b.locator('#join-password').fill(password);await click(b,'[data-action="confirm-join"]');await waitRoom(b);
  await record('unified room created and joined through actual UI',{room:name,origin:app.url,mixed:values.mixed});
  await a.locator('.typing-sprite').first().waitFor();assert.equal(await a.locator('.typing-sprite').count(),4);
  await a.locator('.typing-sprite-placeholder').waitFor({state:'detached'});
  const room=await roomState(a),articles=room.typingRaceSettings.articles;
  assert.equal(articles.length,50);assert.ok((await a.locator('#typing-article-preview').innerText()).length>20);
  assert.equal(await a.locator('[data-action="level"][data-game="great-race"]').count(),0);
  await click(a,'#typing-ready');await waitReady(b,0,true);
  await a.reload({waitUntil:'domcontentloaded'});await waitRoom(a);await waitReady(a,0,true);
  await click(b,vehicle('car'));await wait(a,()=>window.roomQaState?.seats[1].typingRace.vehicle==='car');await waitReady(a,0,true);
  await record('first ready survives refresh and second player vehicle change');
  const nextArticle=values['full-escape']?articles.reduce((best,item)=>item.length<best.length?item:best):articles.find(item=>String(item.id)!==String(room.typingRaceSettings.articleId));
  assert.notEqual(String(nextArticle.id),String(room.typingRaceSettings.articleId),'Acceptance must exercise a shared article change');
  await b.locator('#typing-article').selectOption(String(nextArticle.id));
  await wait(a,id=>String(window.roomQaState?.typingRaceSettings.articleId)===id,String(nextArticle.id));
  assert.ok((await roomState(a)).seats.every(p=>!p.typingRace.ready));
  await click(b,'#typing-ready');await waitReady(a,1,true);await click(a,role('thief'));
  await wait(b,()=>window.roomQaState?.seats[0].typingRace.role==='thief'&&window.roomQaState.seats[1].typingRace.role==='police');
  assert.ok((await roomState(b)).seats.every(p=>!p.typingRace.ready));
  await click(a,role('police'));await wait(b,()=>window.roomQaState?.seats[0].typingRace.role==='police');
  await record('shared article and atomic role swap clear both readiness flags',{articleId:nextArticle.id});
  await a.screenshot({path:path.join(evidence,'great-race-room-preparation'+suffix+'.png'),fullPage:true});
  const prepared=await roomState(a),expected={articleId:prepared.typingRaceSettings.articleId,players:prepared.seats.map(p=>({role:p.typingRace.role,vehicle:p.typingRace.vehicle}))};
  await captureObservations('prepared-room');
  await click(a,'#typing-ready');await waitReady(b,0,true);holdAssets=true;await click(b,'#typing-ready');
  await Promise.all(peers.map(page=>page.waitForURL('**/great-race/index.html?*',{waitUntil:'domcontentloaded'})));
  await wait(a,()=>window.raceQaState?.roomPrepared===true&&window.raceQaState.phase==='loading');
  const heldDeadline=Date.now()+10000;while(!heldAsset&&Date.now()<heldDeadline)await sleep(30);assert.ok(heldAsset,'A cold original sprite request must be held');
  const loadedDeadline=Date.now()+10000;while(!wire.some(e=>e.seat===0&&e.direction==='send'&&e.type==='runtime-loaded')&&Date.now()<loadedDeadline)await sleep(30);
  assert.ok(wire.some(e=>e.seat===0&&e.direction==='send'&&e.type==='runtime-loaded'));
  await sleep(1000);
  assert.ok(!wire.some(e=>e.seat===1&&e.direction==='send'&&e.type==='runtime-loaded'));
  assert.ok(!wire.some(e=>e.direction==='receive'&&['countdown','playing'].includes(e.phase)),'Neither peer may start before both assets are loaded');
  await assertGamePreparation(expected);await captureObservations('asset-barrier-held');
  if(values['loading-return-only']){
    await click(a,'#return');await waitRoom(a);await wait(b,()=>window.raceQaState?.phase==='ended');
    await b.locator('#loader-mount > .game-loader').waitFor({state:'hidden'});await b.locator('#result-return').waitFor({state:'visible'});
    assert.equal((await state(b)).loadedSeats[1],false,'Other peer must still be missing its held original image');
    await captureObservations('ended-during-asset-load');
    await b.screenshot({path:path.join(evidence,'great-race-room-loading-ended'+suffix+'.png'),fullPage:true});
    await click(b,'#result-return');await waitRoom(b);releaseAssets();
    await record('leaving during asset load exposes ended action and both peers can return');
  }else{
  releaseAssets();await bothPlaying();await assertGamePreparation(expected);
  if(values['transient-resource-failure']){
    assert.equal(controlledFailure?.observed,true,'The controlled first PNG response must actually be 502');
    assert.ok(controlledFailure.requests>=2,'Client must request the failed original PNG again');
    await record('one controlled PNG 502 recovers through real successful retry',{path:new URL(controlledFailure.url).pathname,requests:controlledFailure.requests,failures:1});
  }
  const firstCountdown=wire.find(e=>e.direction==='receive'&&e.phase==='countdown');
  assert.ok(firstCountdown);assert.ok([0,1].every(seat=>wire.some(e=>e.seat===seat&&e.direction==='send'&&e.type==='runtime-loaded'&&e.at<=firstCountdown.at)));
  await record('both ready enter directly and loaded barrier gates countdown',{heldMs:1000,articleId:expected.articleId,players:expected.players});
  const initial=await state(a),wrong=Array.from(initial.text)[0]==='~'?'#':'~';await typeCharacter(a,wrong);await wait(a,()=>window.raceQaState.players[0].mistakes===1);assert.equal((await state(a)).players[0].cursor,0);
  await typeCharacter(a,Array.from(initial.text)[0]);await wait(b,()=>window.raceQaState.players[0].cursor===1);
  await a.context().setOffline(true);await a.evaluate(()=>window.raceQaSocket.close());await wait(b,()=>window.raceQaState?.paused===true);
  const frozen=await state(b);await sleep(1200);const still=await state(b);assert.equal(still.elapsedMs,frozen.elapsedMs);assert.deepEqual(still.players.map(p=>p.position),frozen.players.map(p=>p.position));
  await a.context().setOffline(false);await a.reload({waitUntil:'domcontentloaded'});await bothPlaying();assert.equal((await state(a)).players[0].cursor,1);await assertGamePreparation(expected);
  await record('game refresh reconnect restores settings and progress after freeze');
  await a.screenshot({path:path.join(evidence,'great-race-room-playing'+suffix+'.png'),fullPage:true});
  const typed=await typeUntilCapture(a);await wait(b,()=>window.raceQaState?.phase==='completed');assert.equal((await state(a)).reason,'POLICE_CAPTURED');assert.equal((await state(a)).winner,0);
  await captureObservations('captured');await a.screenshot({path:path.join(evidence,'great-race-room-capture'+suffix+'.png'),fullPage:true});await record('ordinary typing reaches actual police capture',{typed});
  await click(a,'#restart');await wait(b,()=>window.raceQaState?.restartVotes?.length===1);assert.equal(new URL(b.url()).pathname,'/great-race/index.html');
  await click(b,'#restart');await Promise.all(peers.map(page=>waitRoom(page)));
  for(const page of peers){const back=await roomState(page);assert.equal(String(back.typingRaceSettings.articleId),String(expected.articleId));assert.deepEqual(back.seats.map(p=>({role:p.typingRace.role,vehicle:p.typingRace.vehicle})),expected.players);assert.ok(back.seats.every(p=>!p.typingRace.ready))}
  await record('two rematch votes return to unified room preserving choices and clearing ready');
  await captureObservations('rematch-room');await a.screenshot({path:path.join(evidence,'great-race-room-rematch'+suffix+'.png'),fullPage:true});
  await click(a,'#typing-ready');await waitReady(b,0,true);await click(b,'#typing-ready');await Promise.all(peers.map(page=>page.waitForURL('**/great-race/index.html?*',{waitUntil:'domcontentloaded'})));await bothPlaying();await assertGamePreparation(expected);
  assert.ok((await state(a)).players.every(p=>p.cursor===0&&p.totalCorrect===0&&p.mistakes===0));
  await record('fresh ready consensus starts another clean match with retained choices');
  await captureObservations('second-match');
  if(values['full-escape']){
    const escapedCharacters=await typeUntilEscape(b);await wait(a,()=>window.raceQaState?.phase==='completed');
    const escaped=await state(b);assert.equal(escaped.reason,'THIEF_ESCAPED');assert.equal(escaped.winner,1);assert.equal(escaped.players[1].cursor,nextArticle.length);
    await record('selected original article and thief role produce full passage escape',{articleId:nextArticle.id,length:nextArticle.length,typed:escapedCharacters});
    await captureObservations('full-thief-escape');
  }
  }
  assert.deepEqual(errors,[],'Unexpected browser exceptions');assert.deepEqual(responses,[],'Unexpected HTTP failures');assert.deepEqual(consoleErrors.filter(item=>!item.expectedTransport&&!item.expectedIcon&&!item.expectedControlled),[],'Unexpected console errors');await record('browser exceptions and resource requests clean');
}catch(error){
  releaseAssets();
  errors.push({fatal:error.stack});
  for(const [seat,page]of peers.entries())await page.screenshot({path:path.join(evidence,`great-race-room-failure-${seat}${suffix}.png`),fullPage:true}).catch(()=>{});
  throw error;
}finally{
  releaseAssets();
  for(const [seat,page]of peers.entries())observations.push({label:'final',seat,url:page.url(),...await page.evaluate(()=>({room:window.roomQaState,game:window.raceQaState,roomEvents:window.roomQaEvents,events:window.raceQaEvents,text:document.body.innerText.slice(-2000)})).catch(error=>({error:error.message}))});
  await mkdir(evidence,{recursive:true});await writeFile(path.join(evidence,'great-race-room-browser'+suffix+'.json'),JSON.stringify({steps,errors,responses,consoleErrors,controlledFailure,wire,observations},(_key,value)=>typeof value==='string'?redact(value):value,2));
  if(values.origin)for(const page of peers){await page.context().setOffline(false).catch(()=>{});if(new URL(page.url()).pathname==='/great-race/index.html')await click(page,'#return').catch(()=>{});await page.locator('.room-layout').waitFor({timeout:5000}).catch(()=>{});if(await page.locator('[data-action="leave"]').isVisible().catch(()=>false))await click(page,'[data-action="leave"]').catch(()=>{})}
  await fox?.close();await chrome?.close();await app?.close();await rm(temporary,{recursive:true,force:true});
}
