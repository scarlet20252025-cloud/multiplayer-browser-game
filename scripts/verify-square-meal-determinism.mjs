import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {chromium,firefox} from 'playwright';
import {writeFile,mkdir,copyFile,mkdtemp,rm} from 'node:fs/promises';
import {startGameLobby} from './start-game-lobby.mjs';

const temporary=await mkdtemp(path.join(os.tmpdir(),'square-meal-determinism-'));
let app,browser,secondaryBrowser;
try {
  const manifestsDir=path.join(temporary,'manifests');
  await mkdir(manifestsDir);
  await copyFile('config/games/retro-magic-monster.json',path.join(manifestsDir,'retro-magic-monster.json'));
  app=await startGameLobby({root:temporary,shanyiRoot:path.resolve('local/private-games'),manifestsDir,
    roomsFile:path.join(temporary,'rooms.json'),viewerPort:18987,lobbyPort:18988,ruffleDir:path.resolve('node_modules/@ruffle-rs/ruffle')});
  browser=await (process.env.SQUARE_MEAL_BROWSER==='firefox'?firefox:chromium).launch({headless:true,
    ...(process.env.SQUARE_MEAL_BROWSER==='firefox'?{}:{args:['--mute-audio','--disable-background-timer-throttling']})});
  if(process.env.SQUARE_MEAL_BROWSER==='mixed')secondaryBrowser=await firefox.launch({headless:true});
  const pages=await Promise.all([browser.newPage(),(secondaryBrowser??browser).newPage()]);
  const levelId=Number(process.env.SQUARE_MEAL_LEVEL||2)-1;
  const errors=[];
  for(const [i,page] of pages.entries()) {
    page.on('pageerror', e=>errors.push(e.message));
    await page.route('**/__square_probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main style="width:700px"></main>'}));
    if(i===1)await page.route('**/*.xml',async route=>{
      await new Promise(resolve=>setTimeout(resolve,350));await route.continue();
    });
    await page.goto(new URL('/__square_probe',app.url).href);
    console.log('INITIAL',i,await page.evaluate(async levelId=>{
      const {createGame}=await import('/square-meal/netplay.mjs');
      window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId});
      return {bootFrames:testGame.bootFrames,hash:testGame.stateHash()};
    },levelId));
  }
  const states=[];
  for(let frame=0;frame<=320;frame++) {
    if(frame===120||frame===200)for(const page of pages)await page.evaluate(hidden=>{
      const doc=document.querySelector('iframe').contentDocument;
      Object.defineProperty(doc,'hidden',{configurable:true,get:()=>hidden});
      doc.dispatchEvent(new Event('visibilitychange'));
    },frame===120);
    const masks=[frame<50?8:frame<100?1:frame<150?4:frame<200?2:16,frame<80?1:frame<160?8:frame<240?2:16];
    const pair=await Promise.all(pages.map(page=>page.evaluate(({frame,masks})=>{
      if(frame)testGame.step({frame,masks});
      return testGame.inspect();
    },{frame,masks})));
    states.push(pair);
    if(pair[0]!==pair[1]) {
      await mkdir('local/evidence',{recursive:true});
      await writeFile('local/evidence/square-meal-divergence.json',JSON.stringify({frame,pair},null,2));
      assert.fail(`Mismatch at frame ${frame}; see local/evidence/square-meal-divergence.json`);
    }
    assert.ok(pair[0].startsWith(`f=${frame}|`),'Counter must represent actual Flash frames');
    if(frame%100===0)console.log('VERIFIED',frame);
  }
  assert.match(states.at(-1)[0],/\|main=3\d\d\|/,'Engine must remain active through 300 frames');
  const entities=(s,name)=>s.split('|').find(x=>x.startsWith(name+':'));
  assert.notEqual(entities(states[0][0],'player'),entities(states[80][0],'player'),'P1 did not move');
  assert.notEqual(entities(states[0][0],'player2'),entities(states[100][0],'player2'),'P2 did not move');
  assert.notEqual(entities(states[0][0],'enemy1'),entities(states[150][0],'enemy1'),'Enemy simulation did not run');
  assert.ok(states.some(([s])=>/eating=true|spitting=true/.test(s)),'No attack occurred');
  assert.deepEqual(errors,[]);
  await mkdir('local/evidence',{recursive:true});
  await writeFile('local/evidence/square-meal-states.json',JSON.stringify(states));
  await pages[0].screenshot({path:'local/evidence/square-meal-determinism.png'});
  console.log('PASS: 320 input frames, two players, enemies, attacks, delayed XML and visibility changes agree');
} finally {await secondaryBrowser?.close();await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
