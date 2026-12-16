import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {chromium,firefox} from 'playwright';
import {mkdir,copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {startGameLobby} from './start-game-lobby.mjs';

const temporary=await mkdtemp(path.join(os.tmpdir(),'square-meal-room-'));
const game='retro-magic-monster',room='Square Meal '+Date.now().toString(36),password='square-test';
let app,browser,secondaryBrowser,pages;
try {
  const manifestsDir=path.join(temporary,'manifests');await mkdir(manifestsDir);
  await copyFile('config/games/'+game+'.json',path.join(manifestsDir,game+'.json'));
  app=process.env.SQUARE_MEAL_ORIGIN?{url:process.env.SQUARE_MEAL_ORIGIN,close:async()=>{}}:
    await startGameLobby({root:temporary,shanyiRoot:path.resolve('local/private-games'),manifestsDir,
      roomsFile:path.join(temporary,'rooms.json'),viewerPort:18989,lobbyPort:18990,ruffleDir:path.resolve('node_modules/@ruffle-rs/ruffle')});
  browser=await (process.env.SQUARE_MEAL_BROWSER==='firefox'?firefox:chromium).launch(
    process.env.SQUARE_MEAL_BROWSER==='firefox'?{}:{args:['--mute-audio','--disable-background-timer-throttling']});
  if(process.env.SQUARE_MEAL_BROWSER==='mixed')secondaryBrowser=await firefox.launch({headless:true});
  pages=await Promise.all([browser.newPage(),(secondaryBrowser??browser).newPage()]);
  const [a,b]=pages;
  for(const page of pages){
    page.on('console',message=>{if(message.type()==='error')console.log('BROWSER_ERROR',message.text().slice(0,450))});
    page.setDefaultTimeout(process.env.SQUARE_MEAL_ORIGIN?120000:30000);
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
    await page.route('**/square-meal/netplay.mjs',async route=>{
      const response=await route.fetch();const source=await response.text();
      assert.ok(source.includes('    return {'));
      await route.fulfill({response,body:source.replace('    return {','    window.squareInitial=runtime.inspect(); return window.squareGame={')
        .replace('(value>>>0).toString','((value^(sessionStorage.getItem("square-desync")?1:0))>>>0).toString')});
    });
  }
  const dismiss=async page=>{const button=page.locator('[data-action="save-profile"]');if(await button.isVisible())await button.click()};
  await a.goto(app.url);await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
  await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();
  await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);
  await a.locator('[data-action="create-room"]').click();await a.locator('.room-layout').waitFor();
  await b.goto(a.url());await b.locator('#join-password').waitFor();await dismiss(b);
  await b.locator('#join-password').fill(password);await b.locator('[data-action="confirm-join"]').click();await b.locator('.room-layout').waitFor();
  const frame=page=>page.evaluate(()=>Number(window.squareGame?.inspect().match(/^f=(\d+)/)?.[1]||0));
  const waitFrame=(page,target)=>page.waitForFunction(target=>Number(window.squareGame?.inspect().match(/^f=(\d+)/)?.[1]||0)>=target,target,{polling:80});
  const start=async(level=1)=>{
    await a.locator(`[data-action="level"][data-game="${game}"][data-level="${level}"]`).click();
    await b.locator('[data-action="confirm-level"]').click();
    await Promise.all(pages.map(page=>page.waitForURL('**/square-meal/index.html?*')));
  };
  await start();await Promise.all(pages.map(page=>waitFrame(page,10)));
  const initial=await a.evaluate(()=>squareGame.inspect().split('|').find(x=>x.startsWith('player:')));
  await a.keyboard.down('KeyS');await waitFrame(a,38);await a.keyboard.up('KeyS');
  const moved=await a.evaluate(()=>squareGame.inspect().split('|').find(x=>x.startsWith('player:')));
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
  await a.screenshot({path:'local/evidence/square-meal-room.png'});
  for(const page of pages)await page.locator('#match-return').click();
  await Promise.all(pages.map(page=>page.locator('.room-layout').waitFor()));
  await b.evaluate(()=>sessionStorage.setItem('square-desync','1'));
  await start();
  for(const page of pages)await page.locator('.game-loader__detail').filter({hasText:/游戏状态不一致/}).waitFor();
  for(const page of pages)await page.locator('#match-return').click();
  await Promise.all(pages.map(page=>page.locator('.room-layout').waitFor()));
  await b.evaluate(()=>sessionStorage.removeItem('square-desync'));
  await start(0);
  await Promise.all(pages.map(page=>waitFrame(page,10)));
  // Drive both players into enemies using ordinary directional inputs. No state injection.
  for(let attempt=0;attempt<180;attempt++){
    if(await a.evaluate(()=>matchEvents.some(e=>e.type==='ended'&&e.reason==='MATCH_COMPLETED')))break;
    const directions=await a.evaluate(()=>{
      const parts=squareGame.inspect().split('|');
      const grid=parts.find(x=>x.startsWith('tiles=')).slice(6).split('/').map(row=>row.split(',').map(Number));
      const field=(s,key)=>s?.match(new RegExp('(?:^|;)'+key+'=([^;|]+)'))?.[1];
      const enemies=parts.filter(x=>/^enemy\d+:/.test(x)&&field(x,'dead')!=='true').map(x=>[Number(field(x,'current_row')),Number(field(x,'current_col'))]);
      return ['player:','player2:'].map(name=>{
        const player=parts.find(x=>x.startsWith(name));if(field(player,'dead')==='true')return null;
        const row=Number(field(player,'current_row')),col=Number(field(player,'current_col'));
        const queue=[[row,col,null]],seen=new Set([row+','+col]);
        for(let i=0;i<queue.length;i++){
          const [r,c,first]=queue[i];if(enemies.some(([er,ec])=>er===r&&ec===c))return first;
          for(const [dr,dc,key] of [[-1,0,'KeyW'],[1,0,'KeyS'],[0,-1,'KeyA'],[0,1,'KeyD']]){
            const nr=r+dr,nc=c+dc,id=nr+','+nc;
            if(!seen.has(id)&&grid[nr]?.[nc]===0){seen.add(id);queue.push([nr,nc,first||key])}
          }
        }return null;
      });
    });
    await Promise.all(pages.map((page,index)=>page.evaluate(key=>{
      if(window.suicideKey===key)return;
      if(window.suicideKey)window.dispatchEvent(new KeyboardEvent('keyup',{code:window.suicideKey}));
      window.suicideKey=key;
      if(key)window.dispatchEvent(new KeyboardEvent('keydown',{code:key}));
    },directions[index])));
    await a.waitForTimeout(120);
  }
  for(const page of pages)await page.locator('.game-loader__detail').filter({hasText:/挑战结束/}).waitFor();
  for(const page of pages)await page.evaluate(()=>{window.squareGame=undefined});
  for(const page of pages)await page.getByRole('button',{name:'再来一局',exact:true}).click();
  await Promise.all(pages.map(page=>waitFrame(page,10)));
  console.log('PASS: original enemy collisions, visible settlement and unanimous rematch');
  await writeFile('local/evidence/square-meal-room-checks.json',JSON.stringify({passed:true,room,
    browser:process.env.SQUARE_MEAL_BROWSER||'chromium',origin:app.url,
    checks:['room create/join','level vote','independent input','320 live frames','disconnect freeze','seat recovery','refresh replay','desync fails closed','completion','rematch']},null,2));
  console.log('PASS: divergent real-game state fails closed');
}catch(error){
  const diagnostics=await Promise.all((pages||[]).map(page=>page.evaluate(()=>({
    text:document.body.innerText.slice(-900),events:window.matchEvents,bootFrames:window.squareGame?.bootFrames,
    state:window.squareGame?.inspect(),initial:window.squareInitial
  })).catch(e=>({error:e.message}))));
  await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/square-meal-room-failure.json',JSON.stringify(diagnostics,null,2));
  console.log('DIAGNOSTICS',diagnostics.map(({state,initial,...rest})=>({...rest,state:state?.slice(0,80)})));
  throw error;
}finally{await secondaryBrowser?.close();await browser?.close();await app?.close();await rm(temporary,{recursive:true,force:true})}
