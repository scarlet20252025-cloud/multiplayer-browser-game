import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';
import{mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';
import{chromium}from'playwright';import{startGameLobby}from'./start-game-lobby.mjs';
const tmp=await mkdtemp(path.join(os.tmpdir(),'badice-netplay-'));let app,browser;
try{
 const manifestsDir=path.join(tmp,'manifests');await mkdir(manifestsDir);
 await writeFile(path.join(manifestsDir,'badice.json'),JSON.stringify({schemaVersion:1,id:'retro-bad-ice-cream',title:'坏蛋冰淇淋',runtime:'browser-lockstep',adapter:'frame-lockstep',online:true,seats:2,capabilities:{lockstep:true,levelVote:true},package:{dir:'bad-ice-cream',entry:'index.html',levels:'levels.json',templeId:'badice',storagePrefix:'badice-lockstep',bridge:'netplay.mjs',tickRate:30}}));
 app=await startGameLobby({root:tmp,shanyiRoot:path.resolve('local/private-games'),manifestsDir,roomsFile:path.join(tmp,'rooms.json'),viewerPort:19530,lobbyPort:19531});
 browser=await chromium.launch({headless:true,args:['--mute-audio']});const pages=[await browser.newPage(),await browser.newPage()];
 for(const[i,page]of pages.entries()){
  page.on('console',m=>{if(/BAD_|error:|Error #/i.test(m.text()))console.log('CONSOLE',i,m.text().slice(0,550))});page.on('pageerror',e=>console.log('PAGEERROR',e.message));
  page.on('requestfailed',r=>console.log('REQUEST_FAILED',r.url(),r.failure()));
  await page.route('**/__badice_probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main style="width:550px"></main>'}));
  await page.goto(app.url+'__badice_probe');
  console.log('INITIAL',i,await page.evaluate(async()=>{const{createGame}=await import('/bad-ice-cream/netplay.mjs');window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId:1});return{boot:testGame.bootFrames,state:testGame.inspect().slice(0,200)}}));
 }
 const states=[];
 for(let frame=0;frame<=340;frame++){
  const masks=[frame<35?16:frame<95?2:frame<155?8:frame<215?1:frame<275?4:16,frame<35?16:frame<95?1:frame<155?4:frame<215?2:frame<275?8:16];
  const pair=await Promise.all(pages.map(p=>p.evaluate(({frame,masks})=>{if(frame)testGame.step({frame,masks});return testGame.inspect()},{frame,masks})));
  if(pair[0]!==pair[1]){await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/badice-divergence.json',JSON.stringify({frame,pair},null,2));assert.fail('Mismatch '+frame)}
  states.push(pair[0]);if(frame%100===0)console.log('FRAME',frame,pair[0].slice(pair[0].indexOf('player1:'),pair[0].indexOf('player1:')+160));
 }
 assert.equal(Number(states[340].match(/frameNumber:(\d+)/)[1]),Number(states[0].match(/frameNumber:(\d+)/)[1])+340);assert.ok(states.some(state=>state.includes('DownBreak')),'Both original skill animations must execute');assert.match(states[340],/netplayPrivate_Player/);assert.match(states[340],/shootFrameTimer:/);assert.ok(new Set(states.map(state=>state.match(/player1:[^{}]*\{x=([^,]+),y=([^,]+)/)?.slice(1).join(','))).size>10,'P1 must move');
 await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/badice-states.json',JSON.stringify(states));await pages[0].screenshot({path:'local/evidence/badice-netplay.png'});console.log('PASS 340 frames');
}finally{await browser?.close();await app?.close();await rm(tmp,{recursive:true,force:true})}
