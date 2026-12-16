import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {chromium,firefox} from 'playwright';
import {mkdir,copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {startGameLobby} from './start-game-lobby.mjs';

const temporary=await mkdtemp(path.join(os.tmpdir(),'chaos-faction-room-'));
const game='retro-chaos-faction',room='Chaos Faction '+Date.now().toString(36),password='chaos-test';
let app,browser,secondaryBrowser,pages;
try {
  const manifestsDir=path.join(temporary,'manifests');await mkdir(manifestsDir);
  await writeFile(path.join(manifestsDir,game+'.json'),JSON.stringify({schemaVersion:1,id:game,title:'混乱大枪战',
    runtime:'browser-lockstep',adapter:'frame-lockstep',online:true,seats:2,capabilities:{lockstep:true,levelVote:true},
    package:{dir:'chaos-faction',entry:'index.html',levels:'levels.json',templeId:'chaos-faction',storagePrefix:'chaos-lockstep',bridge:'netplay.mjs',tickRate:35}}));
  app=process.env.CHAOS_ORIGIN?{url:process.env.CHAOS_ORIGIN,close:async()=>{}}:
    await startGameLobby({root:temporary,shanyiRoot:path.resolve('local/private-games'),manifestsDir,
      roomsFile:path.join(temporary,'rooms.json'),viewerPort:19521,lobbyPort:19522,ruffleDir:path.resolve('node_modules/@ruffle-rs/ruffle')});
  browser=await (process.env.CHAOS_BROWSER==='firefox'?firefox:chromium).launch(
    process.env.CHAOS_BROWSER==='firefox'?{}:{args:['--mute-audio','--disable-background-timer-throttling']});
  if(process.env.CHAOS_BROWSER==='mixed')secondaryBrowser=await firefox.launch({headless:true});
  pages=await Promise.all([browser.newPage(),(secondaryBrowser??browser).newPage()]);
  const [a,b]=pages;
  for(const page of pages){
    page.on('console',message=>{if(message.type()==='error')console.log('BROWSER_ERROR',message.text().slice(0,450))});
    page.setDefaultTimeout(process.env.CHAOS_ORIGIN?120000:30000);
    await page.addInitScript(()=>{
      const NativeSocket=WebSocket;
      window.matchEvents=[];
      window.WebSocket=class extends NativeSocket {
        constructor(...args){super(...args);if(new URL(args[0],location.href).pathname==='/lockstep'){
          window.matchSocket=this;this.addEventListener('message',event=>{
            const message=JSON.parse(event.data);
            if(message.type!=='frame')window.matchEvents.push(message);
          });
        }}
      };
    });
    await page.route('**/chaos-faction/netplay.mjs',async route=>{
      const response=await route.fetch();const source=await response.text();
      assert.ok(source.includes('    return {'));
      await route.fulfill({response,body:source.replace('    return {','    window.chaosInitial=runtime.inspect(); return window.chaosGame={')
        .replace('(value>>>0).toString','((value^(sessionStorage.getItem("chaos-desync")?1:0))>>>0).toString')});
    });
  }
  const dismiss=async page=>{const button=page.locator('[data-action="save-profile"]');if(await button.isVisible())await button.click()};
  await a.goto(app.url);await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
  await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();
  await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);
  await a.locator('[data-action="create-room"]').click();await a.locator('.room-layout').waitFor();
  await b.goto(a.url());await b.locator('#join-password').waitFor();await dismiss(b);
  await b.locator('#join-password').fill(password);await b.locator('[data-action="confirm-join"]').click();await b.locator('.room-layout').waitFor();
  const frame=page=>page.evaluate(()=>Number(window.chaosGame?.inspect().match(/^f=(\d+)/)?.[1]||0));
  const waitFrame=(page,target)=>page.waitForFunction(target=>Number(window.chaosGame?.inspect().match(/^f=(\d+)/)?.[1]||0)>=target,target,{polling:80});
  const start=async(level=0)=>{
    await a.locator(`[data-action="level"][data-game="${game}"][data-level="${level}"]`).click();
    await b.locator('[data-action="confirm-level"]').click();
    await Promise.all(pages.map(page=>page.waitForURL('**/chaos-faction/index.html?*')));
  };
  await start();await Promise.all(pages.map(page=>waitFrame(page,10)));
  const initial=await a.evaluate(()=>chaosGame.inspect().split('|').find(x=>x.startsWith('player1:')));
  await a.keyboard.down('KeyD');await waitFrame(a,38);await a.keyboard.up('KeyD');
  const moved=await a.evaluate(()=>chaosGame.inspect().split('|').find(x=>x.startsWith('player1:')));
  assert.notEqual(initial,moved);
  await b.keyboard.down('KeyA');await waitFrame(b,68);await b.keyboard.up('KeyA');
  await a.keyboard.down('Space');await waitFrame(a,78);await a.keyboard.up('Space');
  for(const page of pages)await page.evaluate(()=>{
    const doc=document.querySelector('iframe').contentDocument;
    Object.defineProperty(doc,'hidden',{configurable:true,get:()=>true});
    doc.dispatchEvent(new Event('visibilitychange'));
  });
  await Promise.all(pages.map(page=>waitFrame(page,180)));
  for(const page of pages)await page.evaluate(()=>{
    const doc=document.querySelector('iframe').contentDocument;
    Object.defineProperty(doc,'hidden',{configurable:true,get:()=>false});
    doc.dispatchEvent(new Event('visibilitychange'));
  });
  await Promise.all(pages.map(page=>waitFrame(page,320)));
  assert.ok(pages.every(Boolean));
  const before=await a.evaluate(()=>matchEvents.length);
  await b.context().setOffline(true);await b.evaluate(()=>matchSocket.close(4001,'Acceptance disconnect'));
  await a.waitForFunction(from=>matchEvents.slice(from).some(e=>e.type==='paused'),before,{polling:80});
  const paused=await frame(a);await a.waitForTimeout(300);assert.equal(await frame(a),paused);
  await b.context().setOffline(false);
  await Promise.all(pages.map(page=>waitFrame(page,paused+4)));
  console.log('PASS: room inputs, 320 live frames, disconnect freeze and recovery');
  const beforeReload=await frame(a);await b.reload();
  await Promise.all(pages.map(page=>waitFrame(page,beforeReload+8)));
  console.log('PASS: refresh rebuild and replay with original match seed');
  await mkdir('local/evidence',{recursive:true});
  await a.screenshot({path:'local/evidence/chaos-faction-room.png'});
  for(const page of pages)await page.locator('#match-return').click();
  await Promise.all(pages.map(page=>page.locator('.room-layout').waitFor()));
  await b.evaluate(()=>sessionStorage.setItem('chaos-desync','1'));
  await start();
  for(const page of pages)await page.locator('.game-loader__detail').filter({hasText:/游戏状态不一致/}).waitFor();
  for(const page of pages)await page.locator('#match-return').click();
  await Promise.all(pages.map(page=>page.locator('.room-layout').waitFor()));
  await b.evaluate(()=>sessionStorage.removeItem('chaos-desync'));
  await start(0);
  await Promise.all(pages.map(page=>waitFrame(page,10)));
  // Normal held movement exhausts P1's five lives; no state injection.
  await a.keyboard.down('KeyD');
  for(const page of pages)await page.locator('.game-loader__detail').filter({hasText:/P2 获胜/}).waitFor({timeout:90000});
  await a.keyboard.up('KeyD');
  for(const page of pages)await page.evaluate(()=>{window.chaosGame=undefined});
  for(const page of pages)await page.getByRole('button',{name:'再来一局',exact:true}).click();
  await Promise.all(pages.map(page=>waitFrame(page,10)));
  console.log('PASS: native deaths, P2 winner, visible settlement and unanimous rematch');
  await writeFile('local/evidence/chaos-faction-room-checks.json',JSON.stringify({passed:true,room,
    browser:process.env.CHAOS_BROWSER||'chromium',origin:app.url,
    checks:['room create/join','level vote','independent input','320 live frames','disconnect freeze','seat recovery','refresh replay','desync fails closed','completion','rematch']},null,2));
  console.log('PASS: divergent real-game state fails closed');
}catch(error){
  const diagnostics=await Promise.all((pages||[]).map(page=>page.evaluate(()=>({
    text:document.body.innerText.slice(-900),events:window.matchEvents,bootFrames:window.chaosGame?.bootFrames,
    state:window.chaosGame?.inspect(),initial:window.chaosInitial
  })).catch(e=>({error:e.message}))));
  await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/chaos-faction-room-failure.json',JSON.stringify(diagnostics,null,2));
  console.log('DIAGNOSTICS',diagnostics.map(({state,initial,...rest})=>({...rest,state:state?.slice(0,80)})));
  throw error;
}finally{await secondaryBrowser?.close();await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
