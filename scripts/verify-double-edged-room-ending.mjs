// Real room, real 30 Hz transport: natural CPU loss and unanimous rematch.
// The frozen original package is read-only. Instrumentation observes API calls;
// it never sets health, seed, coordinates, status, clocks, or terminal flags.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir,readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {chromium} from 'playwright';
import {startGameLobby} from './start-game-lobby.mjs';
const game='retro-double-edged',temporary=await mkdtemp(path.join(os.tmpdir(),'double-ending-room-'));
const room='DoubleEnding-'+Date.now().toString(36),password='ending-acceptance';
let app,browser,pages;
const startedAt=Date.now(),browserErrors=[];
try{
 const build=await readFile('local/private-games/double-edged/build.mjs','utf8');
 assert.ok(build.includes('8fbf6e23a99d79276ad63e05f9aff7ae1c7a034f284ca007dbbea79bc7832e2b'),'Unexpected frozen Double Edged build');
 const manifestsDir=path.join(temporary,'manifests');await mkdir(manifestsDir);
 const manifest=JSON.parse(await readFile(`config/games/${game}.json`,'utf8'));
 await writeFile(path.join(manifestsDir,game+'.json'),JSON.stringify(manifest));
 app=await startGameLobby({root:temporary,shanyiRoot:path.resolve('local/private-games'),manifestsDir,
  roomsFile:path.join(temporary,'rooms.json'),viewerPort:19525,lobbyPort:19526});
 browser=await chromium.launch({headless:true,args:['--mute-audio','--disable-background-timer-throttling']});
 pages=[await browser.newPage(),await browser.newPage()];const[a,b]=pages;
 for(const[i,page]of pages.entries()){
  page.setDefaultTimeout(90000);
  page.on('pageerror',e=>{browserErrors.push({seat:i,error:e.message});console.log('PAGEERROR',i,e.message)});
  page.on('console',m=>{if(m.type()==='error'){browserErrors.push({seat:i,error:m.text()});console.log('BROWSER_ERROR',i,m.text().slice(0,500))}});
  await page.addInitScript(()=>{
   const Native=WebSocket;window.doubleEndingEvents=[];
   window.WebSocket=class extends Native{constructor(...args){super(...args);if(new URL(args[0],location.href).pathname==='/lockstep'){
    this.addEventListener('message',event=>{const message=JSON.parse(event.data);if(message.type!=='frame')window.doubleEndingEvents.push(message)});
   }}};
  });
  await page.route('**/double-edged/netplay.mjs',async route=>{
   const response=await route.fetch(),source=await response.text();
   await route.fulfill({response,body:source+`
const endingFactory=createGame;
createGame=async options=>{
 const g=await endingFactory(options);window.doubleEndingRound=(window.doubleEndingRound||0)+1;
 window.doubleEndingFrame=0;window.doubleEndingSamples=[];window.doubleEndingHashes={};
 window.doubleEndingTerminals??=[];
 const nativeStep=g.step,nativeHash=g.stateHash;
 g.step=message=>{
  const result=nativeStep.call(g,message);window.doubleEndingFrame=message.frame;
  if(message.frame%300===0||result){const state=g.inspect();
   const sample={frame:message.frame,proof:state.split('|#')[0]};window.doubleEndingSamples.push(sample);
   if(result)window.doubleEndingTerminals.push({round:window.doubleEndingRound,...sample,result,label:g.resultLabel(),state});
  }return result;
 };
 g.stateHash=()=>{const hash=nativeHash.call(g);window.doubleEndingHashes[window.doubleEndingFrame]=hash;return hash};
 return g;
};`});
  });
 }
 const dismiss=async page=>{const button=page.locator('[data-action="save-profile"]');if(await button.isVisible())await button.click()};
 await a.goto(app.url);await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
 await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();
 await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);
 await a.locator('[data-action="create-room"]').click();await a.locator('.room-layout').waitFor();
 await b.goto(a.url());await b.locator('#join-password').waitFor();await dismiss(b);
 await b.locator('#join-password').fill(password);await b.locator('[data-action="confirm-join"]').click();await b.locator('.room-layout').waitFor();
 await a.locator(`[data-action="level"][data-game="${game}"][data-level="0"]`).click();
 await b.locator('[data-action="confirm-level"]').click();
 await Promise.all(pages.map(page=>page.waitForURL('**/double-edged/index.html?*')));
 const waitFrame=(page,n)=>page.waitForFunction(n=>window.doubleEndingFrame>=n,n,{polling:80,timeout:300000});
 const keys=async(code,down)=>Promise.all(pages.map(page=>page.evaluate(({code,down})=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code,bubbles:true})),{code,down})));
 await Promise.all(pages.map(page=>waitFrame(page,5)));
 await keys('KeyD',true);
 await Promise.all(pages.map(page=>waitFrame(page,120)));await keys('KeyJ',true);
 await Promise.all(pages.map(page=>waitFrame(page,360)));await keys('KeyJ',false);
 await Promise.all(pages.map(page=>waitFrame(page,600)));await keys('KeyD',false);
 console.log('NORMAL_INPUT_DONE',await a.evaluate(()=>doubleEndingSamples));
 const resultLocator=page=>page.locator('.game-loader__detail').filter({hasText:/挑战结束/});
 await Promise.all(pages.map(page=>resultLocator(page).waitFor({timeout:300000})));
 const terminal=await Promise.all(pages.map(page=>page.evaluate(()=>({terminals:doubleEndingTerminals,hashes:doubleEndingHashes,events:doubleEndingEvents,samples:doubleEndingSamples,round:doubleEndingRound,frame:doubleEndingFrame}))));
 assert.equal(terminal[0].terminals.length,1);assert.equal(terminal[1].terminals.length,1);
 assert.deepEqual(terminal[0].terminals[0],terminal[1].terminals[0],'Native terminal states differ');
 const end=terminal[0].terminals[0];assert.equal(end.label,'挑战结束');
 for(const n of[1,2]){
  const stats=end.proof.match(new RegExp('\\|p'+n+'=([^|]+)'))?.[1].split(',').map(Number);
  assert.ok(stats&&stats[3]<=0,`P${n} was not naturally defeated`);
 }
 for(const[frame,hash]of Object.entries(terminal[0].hashes))assert.equal(hash,terminal[1].hashes[frame],`Mismatch ${frame}`);
 await mkdir('local/evidence',{recursive:true});
 await a.screenshot({path:'local/evidence/double-edged-room-ending.png'});
 console.log('NATIVE_FAILURE',JSON.stringify({frame:end.frame,proof:end.proof}));
 await a.getByRole('button',{name:'再来一局',exact:true}).click();
 await Promise.all(pages.map(page=>page.waitForFunction(()=>doubleEndingEvents.some(e=>e.type==='rematch-votes'&&e.votes===1),null,{polling:80})));
 await a.waitForTimeout(1200);
 for(const page of pages){
  const waiting=await page.evaluate(()=>({round:doubleEndingRound,frame:doubleEndingFrame,next:doubleEndingEvents.filter(e=>e.type==='welcome'&&e.nextRound).length}));
  assert.deepEqual(waiting,{round:1,frame:end.frame,next:0},'One vote incorrectly restarted the match');
  await resultLocator(page).waitFor();
 }
 await a.screenshot({path:'local/evidence/double-edged-room-one-vote.png'});
 await b.getByRole('button',{name:'再来一局',exact:true}).click();
 await Promise.all(pages.map(page=>page.waitForFunction(()=>doubleEndingRound===2&&doubleEndingFrame>=15,null,{polling:80,timeout:120000})));
 const rematch=await Promise.all(pages.map(page=>page.evaluate(()=>({round:doubleEndingRound,frame:doubleEndingFrame,welcomes:doubleEndingEvents.filter(e=>e.type==='welcome'),events:doubleEndingEvents.filter(e=>e.type!=='ack')}))));
 assert.ok(rematch.every(p=>p.round===2&&p.welcomes.some(e=>e.nextRound)));
 await a.screenshot({path:'local/evidence/double-edged-room-rematch.png'});
 await writeFile('local/evidence/double-edged-room-ending.json',JSON.stringify({passed:true,game,gameSha256:'8fbf6e23a99d79276ad63e05f9aff7ae1c7a034f284ca007dbbea79bc7832e2b',room,origin:app.url,elapsedMs:Date.now()-startedAt,
  checks:['real room create/join','native movement and speech confirmation','native CPU defeats both players','matching full terminal state','visible loss settlement','one vote stays completed','unanimous vote starts fresh round'],terminal,rematch,browserErrors},null,2)+'\n');
 for(const page of pages)await page.locator('#match-return').click();
 console.log('PASS real-room natural loss and unanimous rematch');
}catch(error){
 await mkdir('local/evidence',{recursive:true});
 const diagnostics=await Promise.all((pages||[]).map(page=>page.evaluate(()=>({text:document.body.innerText.slice(-1400),frame:window.doubleEndingFrame,round:window.doubleEndingRound,events:window.doubleEndingEvents,samples:window.doubleEndingSamples,terminals:window.doubleEndingTerminals})).catch(e=>({error:e.message}))));
 await writeFile('local/evidence/double-edged-room-ending-failure.json',JSON.stringify({error:error.message,diagnostics,browserErrors},null,2));throw error;
}finally{await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
