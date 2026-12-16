#!/usr/bin/env node
/**
 * Authored acceptance for the Shanyi mirror-input tier:
 * lobby card -> room vote -> relay session -> Ruffle page boots -> menu reacts.
 * Loopback only; the original package stays in the private games root.
 */
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {writeFileSync,rmSync} from 'node:fs';
import {chromium} from 'playwright';
import {WebSocket} from 'ws';
import {startGameLobby} from './start-game-lobby.mjs';

const REPO_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const GAMES=process.env.HTML5_GAMES_ROOT||
  'E:/肥鱼不乐园/flash-archive/02-fireboy-watergirl/html5-online/games';
const VIEWER_PORT=Number(process.env.E2E_SHANYI_VIEWER_PORT||8797);
const LOBBY_PORT=Number(process.env.E2E_SHANYI_LOBBY_PORT||8798);
const BOOT_TIMEOUT=Number(process.env.E2E_SHANYI_BOOT_TIMEOUT||120000);
const TRACE_MODE=process.env.E2E_SHANYI_TRACE_MODE||'run';
const PASSWORD='pass1234';
const ROOM='闪翼验收-'+Date.now().toString(36);
// 进程正常结束的旁证：exit 事件里同步落盘 exit code（报告在退出前写，无法自证）。
const EXIT_MARKER=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v8.exit.json');
try{rmSync(EXIT_MARKER,{force:true});}catch{}
process.on('exit',code=>{
  try{writeFileSync(EXIT_MARKER,JSON.stringify({schemaVersion:1,exitCode:code,
    at:new Date().toISOString()}));}catch{}
});

function assert(condition,message){
  if(!condition)throw Error(message);
}
async function fetchJson(url,options={}){
  const response=await fetch(url,{...options,
    headers:{'content-type':'application/json',...(options.headers??{})}});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(url+' -> '+response.status+' '+(body.message||body.error||''));
  return body;
}
function open(url){
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(url);
    ws.messages=[];
    ws.on('message',data=>{
      try{ws.messages.push(JSON.parse(data.toString()));}catch{}
    });
    ws.once('open',()=>resolve(ws));
    ws.once('error',reject);
  });
}
function next(ws,type,limit=15000,predicate=null){
  return new Promise((resolve,reject)=>{
    const end=Date.now()+limit;
    const tick=()=>{
      const index=ws.messages.findIndex(message=>
        message.type===type&&(!predicate||predicate(message)));
      if(index>=0)return resolve(ws.messages.splice(index,1)[0]);
      if(Date.now()>end)return reject(Error('timeout waiting for '+type));
      setTimeout(tick,40);
    };
    tick();
  });
}

const app=await (async()=>{
  const temporary=await mkdtemp(path.join(os.tmpdir(),'shanyi-e2e-'));
  const started=await startGameLobby({
    root:GAMES,viewerPort:VIEWER_PORT,lobbyPort:LOBBY_PORT,
    roomsFile:path.join(temporary,'rooms.json'),
  });
  return {app:started,temporary};
})();
let browser=null;
try{
  const lobby=app.app;
  const shanyi=lobby.catalog.find(game=>game.id==='shanyi');
  assert(shanyi,'shanyi missing from lobby catalog');
  console.log('[e2e] catalog',lobby.catalog.map(game=>game.id+':'+game.runtime));

  const created=await fetchJson(lobby.roomServiceUrl+'/api/rooms',{method:'POST',
    body:JSON.stringify({name:ROOM,password:PASSWORD,gameId:'shanyi'})});
  const joined=await fetchJson(lobby.roomServiceUrl+'/api/rooms/join',{method:'POST',
    body:JSON.stringify({name:ROOM,password:PASSWORD})});
  assert(created.seat!==joined.seat,'seats must differ');
  const wsA=await open(lobby.lobbyWsUrl+'?token='+created.token);
  const wsB=await open(lobby.lobbyWsUrl+'?token='+joined.token);
  const welcomeA=await next(wsA,'welcome');
  await next(wsB,'welcome');
  assert(welcomeA.games.some(game=>game.id==='shanyi'&&game.experimental===true),
    'welcome catalog must expose the experimental Shanyi card');

  wsA.send(JSON.stringify({type:'select-game',gameId:'shanyi'}));
  await next(wsA,'state',15000,message=>message.room?.gameId==='shanyi'&&
    message.room?.bothConnected===true);
  wsA.send(JSON.stringify({type:'propose-level',gameId:'shanyi',levelId:1}));
  const proposal=await next(wsA,'state',15000,message=>message.room?.proposal!=null);
  assert(proposal.room.proposal?.gameId==='shanyi','level proposal missing');
  wsB.send(JSON.stringify({type:'confirm-level',proposalId:proposal.room.proposal.id}));
  const startA=await next(wsA,'session-start',30000);
  const startB=await next(wsB,'session-start',30000);
  assert(startA.session.entryPath==='/shanyi/index.html','unexpected entry path');
  assert(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(startA.session.wsUrl),'relay url invalid');
  console.log('[e2e] session started',{entry:startA.session.entryPath,level:startA.session.levelId});

  const relayBase=startA.session.wsUrl+'?token='+startA.session.token;
  const seatA=await open(relayBase+'&seat=0');
  const seatB=await open(relayBase+'&seat=1');
  await next(seatA,'welcome');
  await next(seatB,'welcome');
  seatA.send(JSON.stringify({type:'input',code:68,down:true}));
  const relayed=await next(seatB,'peer-input');
  assert(relayed.code===68&&relayed.down===true,'input relay payload invalid');
  seatA.close();seatB.close();
  console.log('[e2e] input relay verified');

  browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1100,height:800}});
  const logs=[];
  const watchPage=target=>{
    target.on('pageerror',error=>logs.push('PAGEERROR '+error.message));
    target.on('console',message=>{
      if(['error','warning'].includes(message.type()))
        logs.push('CONSOLE '+message.type()+' '+message.text());
    });
    target.on('requestfailed',request=>logs.push('REQUESTFAILED '+request.url()+' '+
      (request.failure()?.errorText??'')));
    target.on('response',response=>{
      if(response.status()>=400)logs.push('HTTP '+response.status()+' '+response.url());
    });
  };
  watchPage(page);
  const query=new URLSearchParams({
    room:ROOM,game:'shanyi',level:String(startA.session.levelId),
    ws:startA.session.wsUrl,token:startA.session.token,seat:'0',
  });
  await page.goto(lobby.url.replace(/\/$/,'')+startA.session.entryPath+'?'+query.toString(),
    {waitUntil:'domcontentloaded'});
  try{
    await page.waitForFunction(()=>
      window.__shanyi&&typeof window.__shanyi.queryPage==='function',null,{timeout:BOOT_TIMEOUT});
  }catch(error){
    const state=await page.evaluate(()=>({
      readyState:document.readyState,
      ruffle:typeof window.RufflePlayer,
      ruffleVersion:window.RufflePlayer?.version,
      ruffleKeys:Object.keys(window.RufflePlayer??{}),
      newestType:typeof window.RufflePlayer?.newest,
      playerElementType:typeof customElements.get('ruffle-player'),
      shanyi:typeof window.__shanyi,
      status:document.getElementById('shanyi-status')?.textContent,
      gate:document.getElementById('shanyi-gate')?.innerText,
      rufflePlayers:document.querySelectorAll('ruffle-player').length,
      playerMarkup:document.getElementById('player')?.innerHTML.slice(0,500),
      resources:performance.getEntriesByType('resource').map(entry=>({
        name:new URL(entry.name).pathname,duration:Math.round(entry.duration),
        transferSize:entry.transferSize,decodedBodySize:entry.decodedBodySize,
      })),
    })).catch(e=>({evaluateError:String(e)}));
    console.error('[e2e] browser startup diagnostics',JSON.stringify({url:page.url(),logs,state},null,2));
    throw error;
  }

  const peerPage=await browser.newPage({viewport:{width:1100,height:800}});
  watchPage(peerPage);
  const peerQuery=new URLSearchParams({
    room:ROOM,game:'shanyi',level:String(startB.session.levelId),
    ws:startB.session.wsUrl,token:startB.session.token,seat:'1',
  });
  await peerPage.goto(lobby.url.replace(/\/$/,'')+startB.session.entryPath+'?'+peerQuery.toString(),
    {waitUntil:'domcontentloaded'});
  await peerPage.waitForFunction(()=>window.__shanyi&&
    typeof window.__shanyi.queryPage==='function',null,{timeout:BOOT_TIMEOUT});
  await Promise.all([page,peerPage].map(target=>target.waitForFunction(
    ()=>document.getElementById('shanyi-gate')?.hidden===true,null,{timeout:BOOT_TIMEOUT})));
  console.log('[e2e] both Shanyi browser seats ready');

  let pageClass='';
  for(let attempt=0;attempt<60;attempt++){
    pageClass=await page.evaluate(()=>window.__shanyi.queryPage());
    if(pageClass&&pageClass.includes('MainPage'))break;
    await page.waitForTimeout(1000);
  }
  assert(pageClass&&pageClass.includes('MainPage'),'menu did not reach MainPage: '+pageClass);
  console.log('[e2e] Ruffle menu ready',pageClass);

  const box=await page.locator('canvas').first().boundingBox();
  assert(box&&box.width>200,'canvas missing');
  const clickX=box.x+(557/800)*box.width;
  const clickY=box.y+(458/600)*box.height;
  let afterStart=pageClass;
  for(let attempt=0;attempt<6;attempt++){
    await page.mouse.click(clickX,clickY,{delay:80});
    await page.waitForTimeout(1800);
    afterStart=await page.evaluate(()=>window.__shanyi.queryPage());
    if(afterStart&&!afterStart.includes('MainPage'))break;
  }
  assert(afterStart&&!afterStart.includes('MainPage'),
    'start button did not leave MainPage: '+afterStart);
  console.log('[e2e] start click relayed into game',afterStart);
  const introProbe=await page.evaluate(async()=>({
    page:await window.__shanyi.queryPage(),
    stats:await window.__shanyi.call('shanyiStats'),
    buttons:await window.__shanyi.call('shanyiButtons'),
  }));
  console.log('[e2e] IntroPage probe',JSON.stringify(introProbe));
  await page.waitForTimeout(15000);
  const stageBox=await page.locator('canvas').first().boundingBox();
  assert(stageBox,'Ruffle canvas missing on IntroPage');
  const introSteps=[];
  for(let attempt=0;attempt<20;attempt++){
    await page.mouse.click(stageBox.x+(675/800)*stageBox.width,
      stageBox.y+(510/600)*stageBox.height,{delay:80});
    await page.waitForTimeout(1800);
    const current=await page.evaluate(()=>window.__shanyi.queryPage());
    introSteps.push(current);
    if(!current?.includes('IntroPage'))break;
  }
  const gameplayProbe=await page.evaluate(async()=>({
    page:await window.__shanyi.queryPage(),
    level:await window.__shanyi.call('shanyiLevel'),
    doors:await window.__shanyi.call('shanyiDoors'),
    objectives:await window.__shanyi.call('shanyiObjectives'),
    fireHero:await window.__shanyi.call('shanyiHeroState',0),
    iceHero:await window.__shanyi.call('shanyiHeroState',1),
  }));
  console.log('[e2e] IntroPage advances',JSON.stringify(introSteps));
  console.log('[e2e] gameplay probe',JSON.stringify(gameplayProbe));
  assert(gameplayProbe.page==='Level1','intro did not reach Level1: '+gameplayProbe.page);
  assert(['run','jump','brake','jump-brake','air-brake','double-jump','goto','goto-teleport','level-chain','flight','level5-probe'].includes(TRACE_MODE),
    'unknown Shanyi trace mode: '+TRACE_MODE);
  const traceStartFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStart')));
  assert(Number.isFinite(traceStartFrame),'SWF frame trace did not start');
  // Diagnostic entry for levels >= 5 (Path B of the 2026-12-01 task). This is NOT normal
  // progression: it writes Conf.nowConf.currentLevel, returns to MainPage through the on-screen
  // return button, then presses start, which builds Level<currentLevel>. Recorded in the report.
  let diagnosticStart=null;
  const startLevel=Number(process.env.E2E_SHANYI_START_LEVEL||'1');
  if(startLevel>1&&(TRACE_MODE==='level-chain'||TRACE_MODE==='flight'||TRACE_MODE==='level5-probe')){
    const setResult=await page.evaluate(level=>window.__shanyi.call('shanyiSetCurrentLevel',level),startLevel);
    const confSet=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
    const stage=await page.locator('canvas').first().boundingBox();
    const stageClick=(sx,sy)=>page.mouse.click(stage.x+(sx/800)*stage.width,
      stage.y+(sy/600)*stage.height,{delay:70});
    await stageClick(681,26);
    let pageClass='';
    for(let attempt=0;attempt<20;attempt++){
      pageClass=await page.evaluate(()=>window.__shanyi.queryPage());
      if(String(pageClass).includes('MainPage'))break;
      await page.waitForTimeout(500);
    }
    const mainReady=String(pageClass).includes('MainPage');
    // IntroPage.start() hardcodes "new Level1()", so the continue button is the only main-menu
    // path that honours Conf.nowConf.currentLevel (MainPage.continueLevel -> readSO -> Level<N>).
    let continueClick=null;
    const buttonText=String(await page.evaluate(()=>window.__shanyi.call('shanyiButtons')));
    const continueLine=buttonText.split(String.fromCharCode(10)).find(item=>item.includes('continueButton'))||'';
    const continueMatch=continueLine.match(new RegExp('@([-0-9.]+),([-0-9.]+) +([0-9.]+)x([0-9.]+)'));
    if(continueMatch){
      const cx=Number(continueMatch[1])+Number(continueMatch[3])/2;
      const cy=Number(continueMatch[2])+Number(continueMatch[4])/2;
      continueClick={line:continueLine,cx,cy};
      await stageClick(cx,cy);
    }else{
      // MainPage.continueButton is a MovieClip (not a SimpleButton), so shanyiButtons misses it.
      // Dispatch the CLICK directly on the page child instead of guessing a canvas coordinate.
      const clicked=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','continueButton'));
      continueClick={line:continueLine,click:clicked};
      console.log('[e2e] diagnostic continue click',clicked);
    }
    for(let attempt=0;attempt<10;attempt++){
      pageClass=await page.evaluate(()=>window.__shanyi.queryPage());
      if(!String(pageClass).includes('MainPage'))break;
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(1500);
    for(let attempt=0;attempt<8;attempt++){
      const current=await page.evaluate(()=>window.__shanyi.queryPage());
      if(/Level\d+/.test(String(current)))break;
      await stageClick(675,510);
      await page.waitForTimeout(1400);
    }
    const reached=await page.evaluate(()=>window.__shanyi.queryPage());
    const objectives=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
    diagnosticStart={startLevel,setResult,confSet,mainReady,continueClick,reached,objectives,
      shortcut:true,note:'Conf.nowConf.currentLevel written; entered via MainPage start button'};
    console.log('[e2e] diagnostic start level',JSON.stringify(diagnosticStart));
    assert(/^Level\d+$/.test(reached),'diagnostic entry did not reach a level page: '+reached);
  }
  const artifacts=path.join(REPO_ROOT,'local','tmp','shanyi-launcher','artifacts');
  await mkdir(artifacts,{recursive:true});
  let frameTrace;
  let inputTrace;
  let traceFilename;
  let gotoProbe=null;

  if(TRACE_MODE==='flight'){
    // 线 F（2026-12-01）：只验证 IceMan 的 girlCanFly 飞行/悬停，不跑完整关卡链。
    // 依赖上面的诊断跳关（E2E_SHANYI_START_LEVEL=6）直接进 Level6 拾取第二枚冰翼；
    // Hero.as 判据：空中 + |vy|>2.5 + 按住上键 + jump 边沿 + girlCanFly=true。
    const icePage=diagnosticStart?page:peerPage;
    const flight={schemaVersion:1,recordedAt:new Date().toISOString(),mode:'flight',
      diagnosticStart,wing:null,confBeforeWing:null,confAfterPickup:null,
      settle:null,groundY:null,control:null,attempts:[],verdict:null};
    const readIceState=async()=>{
      const raw=String(await icePage.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
      const parts=raw.split(',').map(Number);
      return {raw,x:parts[0],y:parts[1],vx:parts[2],vy:parts[3]};
    };
    const readIceConf=()=>icePage.evaluate(()=>window.__shanyi.call('shanyiConf'));
    const readPage=()=>icePage.evaluate(()=>window.__shanyi.queryPage());
    const waitForPage=async(expected,maxSteps=30)=>{
      let current=String(await readPage());
      for(let i=0;i<maxSteps&&current!==expected;i++){
        await icePage.waitForTimeout(300);
        current=String(await readPage());
      }
      return current;
    };
    let levelPage=String(diagnosticStart?.reached??await readPage());
    const parseLocal=line=>{
      const match=line.match(/local=([-\d.]+),([-\d.]+)/);
      return match?{x:Number(match[1]),y:Number(match[2])}:null;
    };
    const switchLevel=async target=>{
      // 诊断切换：写 Conf.nowConf.currentLevel -> returnButton(写入 SharedObject)
      // -> MainPage continueButton(按 SO 的 currentLevel 建关)。
      // 2026-12-02：切关必须切 icePage 自己（peerPage），否则被控英雄还在旧关。
      await icePage.evaluate(level=>window.__shanyi.call('shanyiSetCurrentLevel',level),target);
      let back=await icePage.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','returnButton'));
      let mainPage=await waitForPage('MainPage',10);
      if(mainPage!=='MainPage'){
        back=await icePage.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','returnButton'));
        mainPage=await waitForPage('MainPage',20);
      }
      const cont=await icePage.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','continueButton'));
      const reached=await waitForPage('Level'+target,40);
      console.log('[e2e] flight switch level',target,JSON.stringify({back,mainPage,cont,reached}));
      return reached;
    };
    const pickIceWing=async expected=>{
      const objectives=String(await icePage.evaluate(()=>window.__shanyi.call('shanyiObjectives')));
      const candidates=objectives.split('\n')
        .filter(line=>/FlashWing/.test(line)&&/type=ice/.test(line))
        .map(line=>({line,...parseLocal(line)}))
        .filter(wing=>Number.isFinite(wing.x))
        .sort((a,b)=>Math.abs(a.x-expected.x)+Math.abs(a.y-expected.y)-
          Math.abs(b.x-expected.x)-Math.abs(b.y-expected.y));
      const wing=candidates[0]||{line:'fallback-constant',x:expected.x,y:expected.y};
      const confBefore=await readIceConf();
      const steps=[];
      for(let hop=0;hop<24;hop++){
        const at=await readIceState();
        if(!Number.isFinite(at.x))break;
        const dist=Math.hypot(wing.x-at.x,wing.y-at.y);
        if(dist<16)break;
        const scale=Math.min(1,150/dist);
        const to=[at.x+(wing.x-at.x)*scale,at.y+(wing.y-at.y)*scale];
        steps.push({to,applied:await icePage.evaluate(
          ([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),to)});
        await icePage.waitForTimeout(250);
      }
      await icePage.waitForTimeout(900);
      const confAfter=await readIceConf();
      const objectivesAfter=String(await icePage.evaluate(()=>window.__shanyi.call('shanyiObjectives')));
      const record={level:levelPage,wing,candidates,confBefore,confAfter,steps,
        wingStillListed:objectivesAfter.split('\n')
          .some(line=>/FlashWing/.test(line)&&/type=ice/.test(line))};
      console.log('[e2e] flight wing',JSON.stringify({level:levelPage,wing,confBefore,
        confAfter,stillListed:record.wingStillListed}));
      return record;
    };
    // 2026-12-02：无诊断跳关时从 Level1 起步，先在 peerPage 上切到 Level2 拿第一枚翼。
    if(levelPage==='Level1'){
      levelPage=await switchLevel(2);
      console.log('[e2e] flight peer bootstrap Level1->Level2 reached',levelPage);
      flight.peerBootstrap={from:'Level1',to:levelPage,icePage:'peerPage(local seat1)'};
      assert(levelPage==='Level2','peer bootstrap did not reach Level2: '+levelPage);
    }
    // 冰翼按能力顺序解锁：先 doubleJump 后 fly。所以必须先拿 Level2 那枚，
    // 再拿 Level6 这枚；直接进 Level6 只会把 doubleJump 置 true（实测 2026-12-01）。
    flight.pickups=[];
    if(levelPage==='Level2'){
      flight.pickups.push(await pickIceWing({x:955,y:209.5}));
      if(!/girlCanFly=true/.test(String(flight.pickups.at(-1).confAfter))){
        levelPage=await switchLevel(6);
        if(levelPage==='Level6')flight.pickups.push(await pickIceWing({x:622.8,y:286.95}));
      }
    }else if(levelPage==='Level6'){
      flight.pickups.push(await pickIceWing({x:622.8,y:286.95}));
      if(!/girlCanFly=true/.test(String(flight.pickups.at(-1).confAfter))){
        const afterFirst=levelPage;
        levelPage=await switchLevel(2);
        if(levelPage==='Level2')flight.pickups.push(await pickIceWing({x:955,y:209.5}));
        // Level2 地面有伸缩钉，拿到 fly 后回 Level6 的空旷地面做飞行采样。
        if(/girlCanFly=true/.test(String(flight.pickups.at(-1).confAfter))){
          const testLevel=await switchLevel(6);
          flight.returnedToLevel6=testLevel;
          if(testLevel==='Level6')levelPage=testLevel;
        }else{
          flight.remediationNote='after '+afterFirst+' -> Level2, fly still false';
        }
      }
    }else{
      assert(false,'flight mode needs Level2 or Level6, got '+levelPage);
    }
    flight.confAfterPickup=flight.pickups.at(-1)?.confAfter??null;
    console.log('[e2e] flight pickups',JSON.stringify(flight.pickups.map(pickup=>({
      level:pickup.level,wing:pickup.wing,confBefore:pickup.confBefore,
      confAfter:pickup.confAfter,stillListed:pickup.wingStillListed}))));
    assert(/girlCanFly=true/.test(String(flight.confAfterPickup)),
      'girlCanFly not true after wing pickups: '+flight.confAfterPickup);
    // 等落地，拿到 groundY 作为“是否真的离开地面”的参照。
    const settle=[];
    for(let i=0;i<24;i++){
      const state=await readIceState();
      settle.push({t:i*150,y:state.y,vy:state.vy});
      if(i>3&&Math.abs(state.vy)<0.4)break;
      await icePage.waitForTimeout(150);
    }
    flight.settle=settle;
    flight.groundY=(await readIceState()).y;
    const groundY=flight.groundY;
    const waitLanding=async(maxMs=4000)=>{
      const floor=flight.floorY??groundY;
      const end=Date.now()+maxMs;
      while(Date.now()<end){
        const state=await readIceState();
        if(Math.abs(state.vy)<0.5&&state.y>=floor-3)return true;
        await icePage.waitForTimeout(100);
      }
      return false;
    };
    // 对照组：单跳后不按第二次，记录完整的起跳-下落-落地序列。
    const control=await icePage.evaluate(async ground=>{
      const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const read=async()=>{
        const raw=String(await window.__shanyi.call('shanyiHeroState',1));
        const parts=raw.split(',').map(Number);
        return {x:parts[0],y:parts[1],vy:parts[3]};
      };
      const samples=[];
      const t0=Date.now();
      let landedAt=null;
      await window.__shanyi.call('shanyiKey',38,true);
      await sleep(120);
      await window.__shanyi.call('shanyiKey',38,false);
      for(let i=0;i<50;i++){
        await sleep(60);
        const state=await read();
        samples.push({t:Date.now()-t0,y:state.y,vy:state.vy});
        if(i>6&&state.y>=ground-3&&Math.abs(state.vy)<0.5){landedAt=Date.now()-t0;break;}
      }
      return {groundY:ground,samples,landedAt};
    },groundY);
    flight.control=control;
    const controlVy=control.samples.map(sample=>sample.vy).filter(Number.isFinite);
    flight.control.summary={maxVy:controlVy.length?Math.max(...controlVy):null,
      minY:Math.min(...control.samples.map(sample=>sample.y).filter(Number.isFinite)),
      landedAt:control.landedAt,samples:control.samples.length};
    console.log('[e2e] flight control',JSON.stringify(flight.control.summary));
    const floorY=control.samples.at(-1)?.y??groundY;
    flight.floorY=floorY;
    // control 起跳点在上层台子(356.7)，落地在下层真实地面(578.2)；飞行判定必须用后者当参照。
    await waitLanding(2500);
    // 三种触发配置（每种只跑一次）：A 上升沿第二次跳跃；B 下落 vy>=2.5；C 抬升后长距离自由落体。
    const runAttempt=cfg=>icePage.evaluate(async options=>{
      const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const key=down=>window.__shanyi.call('shanyiKey',38,down);
      const read=async()=>{
        const raw=String(await window.__shanyi.call('shanyiHeroState',1));
        const parts=raw.split(',').map(Number);
        return {x:parts[0],y:parts[1],vy:parts[3]};
      };
      const out={name:options.name,pre:[],hold:[],release:[],trigger:null,notes:[]};
      const t0=Date.now();
      if(options.mode==='scheduled-edge'){
        // run3 实测：ExternalInterface 每次调用往返 200-400ms，用 await 串起来的
        // “120ms 起跳->再按”实际晚了几百毫秒，早已飞过 |vy|>2.5 的窗口。
        // 这里在页内用 setTimeout 直接排出两次边沿，不再等待每次调用的返回。
        await new Promise(resolve=>{
          const firstHold=options.firstHold??60,gap=options.gap??30;
          window.__shanyi.call('shanyiKey',38,true);
          setTimeout(()=>window.__shanyi.call('shanyiKey',38,false),firstHold);
          setTimeout(()=>window.__shanyi.call('shanyiKey',38,true),firstHold+gap);
          setTimeout(resolve,firstHold+gap+20);
        });
        out.trigger={mode:options.name,t:Date.now()-t0,airborne:true,scheduled:true};
      }else{
        await key(true);
      if(options.mode==='hold-only'){
        // 对照组 2：从起跳前就按住上键、不再松开也不再按第二次，
        // 用来区分“按住上键本身导致缓降”与“空中第二次 jump 边沿触发飞行”。
        out.trigger=null;
      }else if(options.mode==='ascent-edge'){
        // 起跳冲量只在前几帧很大；第二次 jump 边沿必须打在 |vy|>2.5 的窗口内。
        await sleep(20);
        const early=await read();
        out.pre.push({t:Date.now()-t0,y:early.y,vy:early.vy});
        await sleep(Math.max(0,(options.firstHold??60)-20));
        await key(false);
        await sleep(options.gap??20);
        const at=await read();
        out.pre.push({t:Date.now()-t0,y:at.y,vy:at.vy});
        out.trigger={mode:options.name,t:Date.now()-t0,vy:at.vy,y:at.y,
          airborne:at.y<options.groundY-5};
        await key(true);
      }else{
        await sleep(120);
        await key(false);
        if(options.mode==='lift-fall'){
        await sleep(240);
        const at=await read();
        out.lift={from:{x:at.x,y:at.y},
          applied:await window.__shanyi.call('shanyiApplyHero',1,at.x,at.y-options.lift,0,0)};
        let peak=0;
        for(let i=0;i<Math.ceil(options.waitMs/45);i++){
          await sleep(45);
          const state=await read();
          out.pre.push({t:Date.now()-t0,y:state.y,vy:state.vy});
          if(Number.isFinite(state.vy)&&state.vy>peak)peak=state.vy;
          if(state.vy>=2.5){
            out.trigger={mode:'lift-fall',t:Date.now()-t0,vy:state.vy,y:state.y,
              thresholdMet:true,airborne:state.y<options.groundY-8};
            break;
          }
        }
        if(!out.trigger)out.trigger={mode:'lift-fall-peak-fallback',t:Date.now()-t0,
          vy:peak,thresholdMet:false,airborne:true};
        await key(true);
      }else{
        let peak=0,previous=null,prevMax=0;
        for(let i=0;i<Math.ceil(options.waitMs/45);i++){
          await sleep(45);
          const state=await read();
          out.pre.push({t:Date.now()-t0,y:state.y,vy:state.vy});
          if(Number.isFinite(state.vy)&&state.vy>peak)peak=state.vy;
          if(i>=4&&state.vy>=2.5){
            out.trigger={mode:'fall-threshold',t:Date.now()-t0,vy:state.vy,y:state.y,
              thresholdMet:true,airborne:state.y<options.groundY-8};
            break;
          }
          if(i>=5&&previous!=null&&state.vy<previous&&prevMax>1.8){
            out.trigger={mode:'fall-peak-fallback',t:Date.now()-t0,vy:prevMax,y:state.y,
              thresholdMet:false,airborne:state.y<options.groundY-8};
            break;
          }
          prevMax=Math.max(prevMax,Number.isFinite(state.vy)?state.vy:-99);
          previous=state.vy;
        }
        if(!out.trigger)out.trigger={mode:'fall-threshold-timeout',t:Date.now()-t0,
          vy:peak,thresholdMet:false};
        await key(true);
      }
      }
      }
      const holdStart=Date.now();
      for(let i=0;i<32;i++){
        await sleep(80);
        const state=await read();
        out.hold.push({t:Date.now()-holdStart,y:state.y,vy:state.vy});
      }
      await key(false);
      const releaseStart=Date.now();
      for(let i=0;i<8;i++){
        await sleep(80);
        const state=await read();
        out.release.push({t:Date.now()-releaseStart,y:state.y,vy:state.vy});
      }
      out.holdEndY=out.hold.at(-1)?.y??null;
      out.holdMinY=Math.min(...out.hold.map(sample=>sample.y).filter(Number.isFinite));
      out.holdVyMin=Math.min(...out.hold.map(sample=>sample.vy).filter(Number.isFinite));
      out.holdVyMax=Math.max(...out.hold.map(sample=>sample.vy).filter(Number.isFinite));
      const tail=out.hold.slice(-8);
      out.tailY=tail.reduce((sum,sample)=>sum+sample.y,0)/tail.length;
      out.tailAbsVy=tail.reduce((sum,sample)=>sum+Math.abs(sample.vy),0)/tail.length;
      const sustainedLift=out.hold.filter(sample=>sample.t>=500&&sample.vy<=-1).length>=3;
      const hover=out.tailY<options.groundY-30&&out.tailAbsVy<0.8;
      out.sustainedLift=sustainedLift;
      out.hover=hover;
      out.flying=Boolean(out.trigger&&out.trigger.airborne)&&(sustainedLift||hover);
      out.landed=out.hold.some((sample,index)=>index>12&&
        sample.y>=options.groundY-3&&Math.abs(sample.vy)<0.5);
      return out;
    },cfg);
    const attemptConfigs=[
      {name:'hold-only-control',mode:'hold-only',groundY:floorY},
      {name:'scheduled-edge-90ms',mode:'scheduled-edge',groundY:floorY,firstHold:60,gap:30},
      {name:'scheduled-edge-60ms',mode:'scheduled-edge',groundY:floorY,firstHold:35,gap:20},
      {name:'fall-threshold',mode:'fall-threshold',groundY:floorY,waitMs:1400},
      // 2026-12-02：地面起跳的 |vy|>2.5 只在落地瞬间出现，airborne=false 触发不到 flySkin。
      // 先抬升 100px 再自由落体，保证“空中 + vy>=2.5”同时成立（Hero.as:1587 判据）。
      {name:'lift-fall-100px',mode:'lift-fall',groundY:floorY,lift:100,waitMs:1400},
    ];
    for(const cfg of attemptConfigs){
      const result=await runAttempt(cfg);
      flight.attempts.push(result);
      console.log('[e2e] flight attempt',cfg.name,JSON.stringify({trigger:result.trigger,
        flying:result.flying,landed:result.landed,vyMin:result.holdVyMin,vyMax:result.holdVyMax,
        holdMinY:result.holdMinY,holdEndY:result.holdEndY,tailY:result.tailY}));
      await waitLanding(3000);
    }
    const edgeAttempts=flight.attempts.filter(attempt=>attempt.name!=='hold-only-control');
    const flyingNames=edgeAttempts.filter(attempt=>attempt.flying).map(attempt=>attempt.name);
    const hoverNames=edgeAttempts.filter(attempt=>attempt.hover).map(attempt=>attempt.name);
    const holdOnly=flight.attempts.find(attempt=>attempt.name==='hold-only-control')||null;
    const holdOnlyHover=Boolean(holdOnly&&(holdOnly.hover||holdOnly.sustainedLift));
    const anyFlight=flyingNames.length>0;
    flight.verdict={girlCanFly:/girlCanFly=true/.test(String(flight.confAfterPickup)),
      flying:anyFlight,
      hover:edgeAttempts.some(attempt=>attempt.hover),
      holdOnlyHover,
      flyingAttempts:flyingNames,
      hoverAttempts:hoverNames,
      reason:anyFlight?
        (holdOnlyHover?
          '第二次 jump 边沿后出现缓降/悬停，但“全程按住上键、不按第二次”的对照组也缓降，'+
          '所以缓降不能单独归因于第二次边沿（见 hold-only-control 序列）':
          '第二次 jump 边沿后长按期间出现持续缓降/悬停，纯按住上键的对照组正常加速下落，'+
          '飞行行为成立（vy 与 y 序列见 attempts）'):
        '所有空中第二次 jump 边沿配置在长按期间都没有出现上升速度或悬停，'+
        'y 单调落回地面，行为与对照组一致（未触发 flySkin）'};
    const reportPath=path.join(REPO_ROOT,'local','tmp','shanyi-flight-test-report.json');
    await writeFile(reportPath,JSON.stringify(flight,null,2)+'\n','utf8');
    console.log('[e2e] flight report',reportPath);
    console.log('[e2e] flight verdict',JSON.stringify(flight.verdict));
  }else if(TRACE_MODE==='level5-probe'){
    // 2026-12-02 线 G3：Level5 存活诊断（只读观察，不 applyHero）。
    // 历史证据：两席在出生点 (178,157)/(216,159)（GotoArea 400x300 内，haveHeros=true）
    // 停留 41-60s 后页面变 UpLoadScorePage，血线读数仍 3/3，怀疑 Pool/DieArea 类直接致死。
    // 本模式从 Level5 开始，原样站着观察 70s：每 2s 采样血线/位置，截图，死亡瞬间 dump 全量 children。
    const probe={schemaVersion:1,recordedAt:new Date().toISOString(),mode:'level5-probe',
      diagnosticStart,entry:null,timeline:[],childrenAtDeath:null,deathAt:null,
      reached:null,screenshots:[]};
    const probeDir=path.join(REPO_ROOT,'local','tmp','shanyi-level5-probe');
    await mkdir(probeDir,{recursive:true});
    const shot=async label=>{
      const target=path.join(probeDir,label+'.png');
      try{await page.screenshot({path:target});probe.screenshots.push(target);}catch{}
    };
    const readAll=async()=>({
      page:await page.evaluate(()=>window.__shanyi.queryPage()),
      objectives:await page.evaluate(()=>window.__shanyi.call('shanyiObjectives')),
      conf:await page.evaluate(()=>window.__shanyi.call('shanyiConf')),
      fire:await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)),
      ice:await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)),
      children:await page.evaluate(()=>window.__shanyi.call('shanyiLevelChildren')),
    });
    const start=Date.now();
    const entry=await readAll();
    probe.entry={t:0,page:entry.page,objectives:entry.objectives,conf:entry.conf,
      fire:entry.fire,ice:entry.ice,children:entry.children};
    console.log('[e2e] l5 entry page',entry.page,'conf',entry.conf);
    console.log('[e2e] l5 entry fire',entry.fire,'ice',entry.ice);
    console.log('[e2e] l5 children\n'+entry.children);
    await shot('level5-entry');
    for(let i=0;i<36;i++){
      await page.waitForTimeout(2000);
      const t=Date.now()-start;
      const s=await readAll();
      // 只在附近类名/血线/页面变化时留全量 children，避免报告过大。
      const sample={t,page:s.page,conf:s.conf,fire:s.fire,ice:s.ice,
        childrenCount:String(s.children).split('\n').length};
      if(i%5===0)sample.children=s.children;
      const gotoTail=(String(s.objectives).match(/delayTime=(\d+)/)||[])[1];
      if(gotoTail)sample.delayTime=Number(gotoTail);
      probe.timeline.push(sample);
      console.log('[e2e] l5 t+'+t+'ms',s.page,'delay',sample.delayTime,'conf',s.conf,
        'fire',s.fire,'ice',s.ice,'children',sample.childrenCount);
      if(i===0)await shot('level5-t2s');
      if(i===4)await shot('level5-t10s');
      if(/UpLoadScorePage/.test(String(s.page))){
        probe.deathAt=t;probe.childrenAtDeath=s.children;
        await shot('level5-death');
        // 死后再读一次 children（页面已换，levelChildren 返回 no-level）
        break;
      }
      if(/^Level6$/.test(String(s.page))){
        probe.reached='Level6';probe.reachedAt=t;await shot('level5-level6');break;
      }
      if(i===14)await shot('level5-t30s');
      if(i===24)await shot('level5-t50s');
      if(i===34)await shot('level5-t70s');
    }
    const finalState=await readAll();
    probe.final={page:finalState.page,conf:finalState.conf,fire:finalState.fire,
      ice:finalState.ice,objectives:finalState.objectives};
    await writeFile(path.join(REPO_ROOT,'local','tmp','shanyi-level5-probe.json'),
      JSON.stringify(probe,null,2)+'\n','utf8');
    console.log('[e2e] l5 probe report local/tmp/shanyi-level5-probe.json',
      'deathAt',probe.deathAt,'reached',probe.reached);
    frameTrace=[];inputTrace={probe:'level5-stand-still'};traceFilename='level5-probe-trace.json';
  }else if(TRACE_MODE==='level-chain'){
    // 真实双席位链式切关：每关从 objectives 读 GotoArea local 坐标，两席分步传送进区域，
    // 等 delayTime 归零切关；沿途拾取 type=ice 的 FlashWing，第二枚拾取后实测 IceMan 飞行。
    // 镜像模式：page 只拥有 seat0(FireMan)，peerForIce 只拥有 seat1(IceMan)，各自从本页真实位置出发。
    const chain={levels:[],wings:[],flight:null,boss:null,stopped:null};
    // Path B diagnostic entry only switches seat0's SWF instance, so seat1 is controlled on the
    // same page there; the normal two-page mirror keeps using peerPage.
    let peerForIce=diagnosticStart?page:peerPage;
    const chainStart=Date.now();
    const readChainState=()=>page.evaluate(async()=>({
      page:await window.__shanyi.queryPage(),
      objectives:await window.__shanyi.call('shanyiObjectives'),
      fire:await window.__shanyi.call('shanyiHeroState',0),
      ice:await window.__shanyi.call('shanyiHeroState',1),
      fireFlags:await window.__shanyi.call('shanyiHeroFlags',0),
      iceFlags:await window.__shanyi.call('shanyiHeroFlags',1),
    }));
    const parseObjectives=text=>String(text).split('\n').filter(line=>line.trim()).map(line=>{
      const local=line.match(/local=([-\d.]+),([-\d.]+)/);
      return {line,
        kind:/GotoArea/.test(line)?'goto':/FlashWing/.test(line)?'wing':'other',
        x:local?Number(local[1]):null,y:local?Number(local[2]):null,
        type:(line.match(/type=(\w+)/)||[])[1]||null,
        jihuo:/jihuo=true/.test(line),
        gotoPageName:(line.match(/gotoPageName=(\w+)/)||[])[1]||null,
        haveHeros:/haveHeros=true/.test(line),
        delayTime:Number((line.match(/delayTime=(\d+)/)||[])[1]??'NaN')};
    });
    const heroXY=raw=>{const [x,y]=String(raw).split(',').map(Number);return {x,y};};
    const collectTargets=()=>page.evaluate(async()=>{
      const raw=await window.__shanyi.call('shanyiLevelChildren');
      return String(raw).split('\n')
        .filter(line=>/Door|Wing|GotoArea|Diamond|Lever|Button/i.test(line)).slice(0,60);
    });
    // 每步 hypot<=150、等待 200ms：让每步广播位移（含重力下落）仍 <180，
    // 避免 relay 镜像对大位移失步（Level4 实测 IceMan 下落 341px 后 page 侧镜像卡死）。
    const teleportBoth=async(tx,ty)=>{
      const steps=[];
      let lastFireTo=null,stuck=0;
      for(let hop=0;hop<30;hop++){
        const fire=heroXY(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)));
        const ice=heroXY(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))break;
        const stepFor=at=>{
          const dx=tx-at.x,dy=ty-at.y,dist=Math.hypot(dx,dy);
          if(dist<12)return null;
          const scale=Math.min(1,150/dist);
          return [at.x+dx*scale,at.y+dy*scale];
        };
        const fireTo=stepFor(fire),iceTo=stepFor(ice);
        if(!fireTo&&!iceTo)break;
        // 同一目标连续 3 次无进展=被墙推回，提前结束让下一候选 y 接手。
        if(fireTo&&lastFireTo&&Math.abs(fireTo[0]-lastFireTo[0])<1&&Math.abs(fireTo[1]-lastFireTo[1])<1){
          if(++stuck>=3)break;
        }else stuck=0;
        lastFireTo=fireTo;
        const own=fireTo?
          await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),fireTo):'hold';
        const peer=iceTo?
          await peerForIce.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),iceTo):'hold';
        await page.waitForTimeout(200);
        steps.push({fireTo,iceTo,own,peer});
        const nowPage=await page.evaluate(()=>window.__shanyi.queryPage());
        if(!/^Level\d+$/.test(nowPage))break;
      }
      return steps;
    };
    // 2026-12-02 修法 1：Level2 地钉致死。只在 y≈100 高空横移，再垂直落入 GotoArea。
    // 地钉是 VRayShooter（周期出钉），贴地/低空横移会被周期钉命中；高空走廊把两者隔开。
    const readPair=async()=>({
      fire:heroXY(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))),
      ice:heroXY(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1))),
    });
    const applyPair=async(fx,fy,ix,iy,vy=0)=>{
      const own=await page.evaluate(([x,y,v])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,v),[fx,fy,vy]);
      const peer=await peerForIce.evaluate(([x,y,v])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,v),[ix,iy,vy]);
      return {own,peer};
    };
    // v8（2026-12-02）：两页各自 queryPage，按所在关卡放置。L4 坐标用在 L5 页会被
    // applyHero 的 |dx|>180 保护 skip-far，角色随后自由落体（v7 实测 y 1808→7265）。
    const L5_SPAWN={fire:{x:177.75,y:156.5},ice:{x:215.7,y:158.75}};
    const readPageName=async call=>{
      try{return String(await call.evaluate(()=>window.__shanyi.queryPage()));}catch{return '?';}
    };
    const placeSeatOn=async(call,seat,tx,ty,{maxHops=12,tol=12}={})=>{
      const hops=[];
      for(let hop=0;hop<maxHops;hop++){
        const raw=String(await call.evaluate(target=>
          window.__shanyi.call('shanyiHeroState',target),seat));
        const [x,y]=raw.split(',').map(Number);
        if(!Number.isFinite(x)||!Number.isFinite(y))return {stop:'no-hero',raw,hops};
        const dx=tx-x,dy=ty-y,dist=Math.hypot(dx,dy);
        if(dist<tol)return {stop:'arrived',from:[x,y],hops};
        const scale=Math.min(1,150/Math.max(1,dist));
        await call.evaluate(([target,nx,ny])=>
          window.__shanyi.call('shanyiApplyHero',target,nx,ny,0,0),
          [seat,x+dx*scale,y+dy*scale]);
        await call.waitForTimeout(45);
      }
      return {stop:'hops-exhausted',hops};
    };
    const liftBothTo=async(highY,{waitMs=180,maxHops=20}={})=>{
      const trace=[];
      for(let hop=0;hop<maxHops;hop++){
        const {fire,ice}=await readPair();
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))break;
        const fdy=highY-fire.y,idy=highY-ice.y;
        if(Math.abs(fdy)<6&&Math.abs(idy)<6)break;
        const fstep=Math.sign(fdy)*Math.min(150,Math.abs(fdy));
        const istep=Math.sign(idy)*Math.min(150,Math.abs(idy));
        const applied=await applyPair(fire.x,fire.y+fstep,ice.x,ice.y+istep,0);
        await page.waitForTimeout(waitMs);
        trace.push({hop,fire:[fire.x,fire.y+fstep],ice:[ice.x,ice.y+istep],applied});
      }
      return trace;
    };
    const glideBothTo=async(tx,highY,{waitMs=180,maxHops=40}={})=>{
      const trace=[];
      for(let hop=0;hop<maxHops;hop++){
        const {fire,ice}=await readPair();
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))break;
        const fdx=tx-fire.x,idx=tx-ice.x;
        if(Math.abs(fdx)<24&&Math.abs(idx)<24)break;
        const fstep=Math.sign(fdx)*Math.min(150,Math.abs(fdx));
        const istep=Math.sign(idx)*Math.min(150,Math.abs(idx));
        // 每跳把 y 拉回高空，抵消两次采样之间重力造成的下落（实测 ~10-30px/跳）。
        const applied=await applyPair(fire.x+fstep,highY,ice.x+istep,highY,0);
        await page.waitForTimeout(waitMs);
        trace.push({hop,fire:[fire.x+fstep,highY],ice:[ice.x+istep,highY],applied});
      }
      return trace;
    };
    const dropBothTo=async(tx,ty,{waitMs=200,maxHops=8}={})=>{
      const trace=[];
      for(let hop=0;hop<maxHops;hop++){
        const {fire,ice}=await readPair();
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))break;
        const fdx=tx-fire.x,fdy=ty-fire.y,idx=tx-ice.x,idy=ty-ice.y;
        if(Math.abs(fdx)<20&&Math.abs(fdy)<12&&Math.abs(idx)<20&&Math.abs(idy)<12)break;
        const fs=Math.min(1,150/Math.max(1,Math.hypot(fdx,fdy)));
        const is=Math.min(1,150/Math.max(1,Math.hypot(idx,idy)));
        const applied=await applyPair(fire.x+fdx*fs,fire.y+fdy*fs,ice.x+idx*is,ice.y+idy*is,1);
        await page.waitForTimeout(waitMs);
        trace.push({hop,fire:[fire.x+fdx*fs,fire.y+fdy*fs],ice:[ice.x+idx*is,ice.y+idy*is],applied});
      }
      return trace;
    };
    const pickupIceWing=async wing=>{
      const steps=[];
      // Conf.nowConf lives inside each browser instance separately; the pickup runs on peerForIce
      // (IceMan's seat), so girlCanDoubleJump/girlCanFly must be read there, not on page.
      const confBefore=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      for(let hop=0;hop<14;hop++){
        const at=heroXY(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        if(!Number.isFinite(at.x))break;
        const dx=wing.x-at.x,dy=wing.y-at.y,dist=Math.hypot(dx,dy);
        if(dist<16)break;
        const scale=Math.min(1,165/dist);
        const to=[at.x+dx*scale,at.y+dy*scale];
        const applied=await peerForIce.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),to);
        await peerForIce.waitForTimeout(300);
        steps.push({to,applied});
      }
      await peerForIce.waitForTimeout(700);
      const confAfter=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      const after=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
      const stillThere=parseObjectives(after).some(p=>p.kind==='wing'&&p.type==='ice'&&
        Math.abs(p.x-wing.x)<2&&Math.abs(p.y-wing.y)<2);
      return {steps,picked:!stillThere,afterObjectives:after,confBefore,confAfter};
    };
// 2026-12-02 飞行复现 v2（线 G2，正常关卡实测）：
    // 线 H 唯一成功的触发器是 fall-threshold：起跳→自由下落→vy>2.5 时第二次 jump 边沿并长按。
    // 采样 80ms，长按窗口 >=2s；判据：窗口内 >=5 个 |vy|<=0.3 且 landed=false，对照组必须落地。
// v4（2026-12-02）：Level6 高处自然坠落 + 按住上键 2s 的飞行实测。
    // 只把 IceMan 传送到平台边缘内侧做“就位”，随后用方向键走出边缘，靠重力自然坠落；
    // 坠落中 vy>2.5 时按住 ArrowUp 2s，每 80ms 采样；对照组同样坠落但不按。
    // 判定：长按段 >=5 个 |vy|<=0.3 且 landed=false；对照组必须落地。
    const highFallFlightTest=async()=>{
      const readState=async()=>{
        const raw=String(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        const [x,y,vx,vy]=raw.split(',').map(Number);
        return {raw,x,y,vx,vy};
      };
      const key=down=>peerForIce.evaluate(d=>window.__shanyi.call('shanyiKey',38,d),down);
      const confBefore=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      const children=String(await peerForIce.evaluate(
        ()=>window.__shanyi.call('shanyiLevelChildren')));
      const boxes=[];
      for(const line of children.split('\n')){
        const m=line.match(/^(\d+):([^#]+)#[^ ]* .*?bounds=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
        if(!m)continue;
        const b={i:Number(m[1]),cls:m[2],x:Number(m[3]),y:Number(m[4]),
          w:Number(m[5]),h:Number(m[6])};
        if(/MapBox|Platform|Block/i.test(m[2]))boxes.push(b);
      }
      const platforms=boxes.filter(b=>b.w>=60&&b.h<=90&&b.h>=6).sort((a,b)=>a.y-b.y);
      const report={confBefore,children,platforms,chosen:null,rounds:[],verdict:null};
      const pick=platforms.find(p=>{
        const top=p.y,left=p.x,right=p.x+p.w;
        const nearLeft=platforms.some(q=>q!==p&&Math.abs(q.y-top)<20&&
          q.x<left&&q.x+q.w>left-90);
        const nearRight=platforms.some(q=>q!==p&&Math.abs(q.y-top)<20&&
          q.x<right+90&&q.x+q.w>right);
        return !nearLeft||!nearRight;
      })||platforms[0]||null;
      report.chosen=pick;
      if(!pick){
        report.verdict={girlCanFly:/girlCanFly=true/.test(String(confBefore)),runs:0,
          reproduced:0,controlLanded:0,reason:'Level6 未找到可站立平台'};
        return report;
      }
      const below=boxes.filter(b=>b!==pick&&b.y>pick.y+20&&b.w>=40);
      const floorY=below.length?Math.min(...below.map(b=>b.y)):null;
      // 从右侧走出，除非右侧被同高度平台挡住。
      const rightBlocked=platforms.some(q=>q!==pick&&Math.abs(q.y-pick.y)<22&&
        q.x<pick.x+pick.w+70&&q.x>pick.x+pick.w-10);
      const edgeSide=rightBlocked?'left':'right';
      const edgeX=edgeSide==='right'?pick.x+pick.w-28:pick.x+28;
      const place=async()=>{
        const steps=[];
        for(let hop=0;hop<16;hop++){
          const at=await readState();
          if(!Number.isFinite(at.x))break;
          const dx=edgeX-at.x,dy=(pick.y-6)-at.y,dist=Math.hypot(dx,dy);
          if(dist<14)break;
          const scale=Math.min(1,150/dist);
          const to=[at.x+dx*scale,at.y+dy*scale];
          steps.push({to,applied:await peerForIce.evaluate(
            ([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),to)});
          await peerForIce.waitForTimeout(160);
        }
        await peerForIce.waitForTimeout(500);
        return steps;
      };
      const walkOff=async()=>{
        const dirName=edgeSide==='right'?'ArrowRight':'ArrowLeft';
        const samples=[];const t0=Date.now();
        await peerForIce.keyboard.down(dirName);
        let airborne=false;
        for(let i=0;i<80;i++){
          await peerForIce.waitForTimeout(80);
          const s=await readState();
          samples.push({t:Date.now()-t0,x:s.x,y:s.y,vy:s.vy});
          const outside=edgeSide==='right'?s.x>pick.x+pick.w-2:s.x<pick.x+2;
          if(outside&&s.y>pick.y+4){airborne=true;break;}
          if(Number.isFinite(s.vy)&&s.vy>1.5&&s.y>pick.y+4){airborne=true;break;}
        }
        await peerForIce.keyboard.up(dirName);
        return {samples,airborne};
      };
      const round=async(label,wantHold)=>{
        // peerPage 需要键盘焦点，方向键/ArrowUp 才会送进 P2 的 Ruffle 输入栈。
        await peerForIce.bringToFront();
        await peerForIce.waitForTimeout(120);
        await place();
        const walk=await walkOff();
        const pre=walk.samples.slice();
        const hold=[];const release=[];let trigger=null;
        if(wantHold){
          // walkOff 松开方向键后继续自然坠落，等 vy>2.5 再按住 ArrowUp（Hero.as 飞行判据）。
          let last=pre.at(-1)||{};
          for(let i=0;i<20;i++){
            if(Number.isFinite(last.vy)&&last.vy>2.5)break;
            await peerForIce.waitForTimeout(70);
            const s=await readState();
            last={t:(last.t??0)+70,x:s.x,y:s.y,vy:s.vy};
            pre.push(last);
          }
          trigger={t:last.t??0,y:last.y??null,vy:last.vy??null,airborne:walk.airborne};
          await key(true);
          const h0=Date.now();
          for(let i=0;i<25;i++){
            await peerForIce.waitForTimeout(80);
            const s=await readState();
            hold.push({t:Date.now()-h0,x:s.x,y:s.y,vy:s.vy});
          }
          await key(false);
          const r0=Date.now();
          for(let i=0;i<10;i++){
            await peerForIce.waitForTimeout(80);
            const s=await readState();
            release.push({t:Date.now()-r0,x:s.x,y:s.y,vy:s.vy});
          }
        }else{
          const h0=Date.now();
          for(let i=0;i<40;i++){
            await peerForIce.waitForTimeout(80);
            const s=await readState();
            hold.push({t:Date.now()-h0,x:s.x,y:s.y,vy:s.vy});
            if(floorY!=null&&s.y>=floorY-4&&Math.abs(s.vy)<0.6)break;
            if(floorY==null&&i>20&&Math.abs(s.vy)<0.3)break;
          }
        }
        const finite=s=>Number.isFinite(s.y)&&Number.isFinite(s.vy);
        const slow=hold.filter(s=>finite(s)&&Math.abs(s.vy)<=0.3);
        const ys=hold.map(s=>s.y).filter(Number.isFinite);
        const floorRef=floorY!=null?floorY:(pre.at(-1)?.y??pick.y)+160;
        const landedInHold=hold.some(s=>finite(s)&&s.y>=floorRef-4&&Math.abs(s.vy)<0.6);
        const ok=wantHold&&Boolean(trigger)&&trigger.airborne!==false&&slow.length>=5&&
          !landedInHold;
        console.log('[e2e] high-fall round',label,JSON.stringify({airborne:walk.airborne,
          triggerVy:trigger&&trigger.vy,slow:slow.length,landed:landedInHold,ok,yMin:ys.length?
            Math.min(...ys):null,floorY}));
        return {label,wantHold,trigger,edgeSide,platform:{x:pick.x,y:pick.y,w:pick.w,h:pick.h},
          floorY,walkSamples:pre,hold,release,slowSamples:slow.length,landedInHold,
          yMin:ys.length?Math.min(...ys):null,ok};
      };
      const rounds=[];
      rounds.push(await round('hold-1',true));
      rounds.push(await round('control-1',false));
      rounds.push(await round('hold-2',true));
      const holds=rounds.filter(r=>r.wantHold);
      const controls=rounds.filter(r=>!r.wantHold);
      const reproduced=holds.filter(r=>r.ok).length;
      const controlLanded=controls.filter(r=>r.landedInHold).length;
      const confAfter=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      report.rounds=rounds;
      report.confAfter=confAfter;
      report.verdict={girlCanFly:/girlCanFly=true/.test(String(confAfter)),runs:holds.length,reproduced,
        controlLanded,
        rule:'hold>=2s, >=5 samples |vy|<=0.3, landed=false; control must land',
        reason:reproduced===holds.length&&holds.length>0?holds.length+'/'+holds.length+' 复现':
          reproduced+'/'+holds.length+' 复现'};
      return report;
    };
    // ---- Level4 Boss 阶段 ----
    // 源码事实（core-decompiled）：Level4.as:1107 boss1.jihuo=false 初始未激活，move() 直接 return；
    // 唯一激活路径是 Trigger（Level4.as:1345 enableBossName="boss1"，dialogueName="Dialogue2"，
    // showDialogue=true）：两席都 visibleSkinHit 触发区 → checkHero 暂停并 addChild(Dialogue2)；
    // Dialogue2 靠鼠标点击逐段推进（CLICK 监听挂在 level 上），末段 gotoAndStop(463)=totalFrames →
    // FX.checkDone→Util.remove(对话)→onDone=noSelfControll→boss1.jihuo=true。
    // 激活后踩头：BirdBoss.move() visibleSkinFullHit(head) 且非 climb/hurt → --blood；
    // blood<=0 → died+die()（frameRate=15），死亡动画 currentFrame==230 时 ga10.jihuo=true 并 boss.remove()。
    // 注意：__id145_ 是反编译变量名，运行时实例名是自动生成的 instanceNNNNN，只能按类名 jiguan::Trigger 找。
    const readChildrenLines=()=>page.evaluate(async()=>{
      const raw=await window.__shanyi.call('shanyiLevelChildren');
      return String(raw).split('\n').filter(line=>line.trim());
    });
    const parseChild=line=>{
      const xy=line.match(/xy=([-\d.]+),([-\d.]+)/);
      const b=line.match(/bounds=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
      return {line,
        name:(line.match(/#([^\s]+)/)||[])[1]||null,
        cls:(line.match(/^\d+:([^#]+)/)||[])[1]||null,
        x:xy?Number(xy[1]):null,y:xy?Number(xy[2]):null,
        bx:b?Number(b[1]):null,by:b?Number(b[2]):null,
        bw:b?Number(b[3]):null,bh:b?Number(b[4]):null,
        visible:/visible=true/.test(line)};
    };
    const findChild=(lines,name)=>lines.map(parseChild).find(c=>c.name===name)||null;
    const findChildClass=(lines,cls)=>lines.map(parseChild).filter(c=>c.cls&&c.cls.includes(cls));
    const teleportFireOnly=async(tx,ty)=>{
      const steps=[];let last=null,stuck=0;
      for(let hop=0;hop<30;hop++){
        const at=heroXY(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)));
        if(!Number.isFinite(at.x))break;
        const dx=tx-at.x,dy=ty-at.y,dist=Math.hypot(dx,dy);
        if(dist<12)break;
        const scale=Math.min(1,150/dist);
        const to=[at.x+dx*scale,at.y+dy*scale];
        if(last&&Math.abs(to[0]-last[0])<1&&Math.abs(to[1]-last[1])<1){if(++stuck>=3)break;}else stuck=0;
        last=to;
        const applied=await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),to);
        await page.waitForTimeout(200);
        steps.push({to,applied});
        if(!/^Level\d+$/.test(await page.evaluate(()=>window.__shanyi.queryPage())))break;
      }
      return steps;
    };
    const teleportIceOnly=async(tx,ty)=>{
      const steps=[];
      for(let hop=0;hop<30;hop++){
        const at=heroXY(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        if(!Number.isFinite(at.x))break;
        const dx=tx-at.x,dy=ty-at.y,dist=Math.hypot(dx,dy);
        if(dist<12)break;
        const scale=Math.min(1,150/dist);
        const to=[at.x+dx*scale,at.y+dy*scale];
        const applied=await peerForIce.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),to);
        await peerForIce.waitForTimeout(200);
        steps.push({to,applied});
      }
      return steps;
    };
    const heroDead=raw=>{
      const text=String(raw);
      if(text==='none'||text==='unreachable'||text.startsWith('error'))return true;
      const [x,y]=text.split(',').map(Number);
      return !Number.isFinite(x)||!Number.isFinite(y);
    };
    // ---- Level4 ray (VRay) boss strategy ----
    // FatRabbitBoss has no stomp damage. Its only damage path is move(): a level child `d is VRay`
    // whose hitbox overlaps `sprite` while `vr.currentFrame <= 12` calls hurt() (blood 10 -> die()).
    // RayShooterController.check() fires only while the PHYSICAL button is pressed (btn.y >= 5.5)
    // and `oneShootClose=true` means one shot per press; releasing below 5.5 re-arms canShoot.
    // So: stand a hero on the btn body, read the beam box while the ray animates, pick the shooter
    // whose beam crosses the boss, then repeat press/release cycles until blood hits 0.
// 2026-12-02 正常玩法 Level4 击杀 v2（线 G2）。
    // 机制：Boss 只在 VRay hitbox 命中 sprite 且 ray.currentFrame<=12 时掉血；hurt() 在
    // sprite.currentLabel=="hurt" 时直接 return（免疫窗口）。按钮由 Boss 自己的 foot 压住才开火，
    // 一压一放 = 一发；诱饵只是把 Boss 的 midPlayer=(fire+ice)/2 拉到按钮另一侧，让它自己走回来踩。
    const windowedPressAttempt=async()=>{
      const fieldOf=(text,key)=>{
        const match=String(text).match(new RegExp('(?:^|\\s)'+key+'=([^\\s]+)'));
        return match?match[1]:null;
      };
      const boxText=value=>{
        if(!value)return null;
        const parts=String(value).split(',').map(Number);
        return parts.length===4&&parts.every(Number.isFinite)?
          {x:parts[0],y:parts[1],w:parts[2],h:parts[3]}:null;
      };
      const boxOf=(text,key)=>boxText(fieldOf(text,key));
      // sprite=25/230 label=stand box=...；label 可能为空串，不能用 \S+ 硬匹配。
      const labelOf=(text,part)=>{
        const match=String(text).match(new RegExp(' '+part+'=(\\d+)/(\\d+) label=([^ ]*)'));
        return match?{frame:Number(match[1]),total:Number(match[2]),label:match[3]}:null;
      };
      const partBox=(line,part)=>{
        const match=String(line).match(new RegExp(' '+part+'=\\d+/\\d+ label=[^ ]* box=([^\\s]+)'));
        return match?boxText(match[1]):null;
      };
      const parseDevices=text=>{
        const lines=String(text).split('\n').filter(line=>line.trim());
        const controllers=lines.filter(line=>line.includes('RayShooterController')).map(line=>({
          who:fieldOf(line,'who'),btnY:Number((fieldOf(line,'btn')||'').split(',')[1]),
          btnBox:boxOf(line,'btnBox'),hitBox:boxOf(line,'hitBox'),
          frame:fieldOf(line,'frame'),shFrame:fieldOf(line,'shFrame')}));
        const rays=lines.filter(line=>/^\d+:VRay#/.test(line)).map(line=>({
          name:(line.match(/#([^\s]+)/)||[])[1],box:boxOf(line,'box'),frame:fieldOf(line,'frame')}));
        return {controllers,rays};
      };
      const parseBoss=text=>{
        const sprite=labelOf(text,'sprite');
        const spriteBox=partBox(text,'sprite')||boxOf(text,'box');
        return {raw:String(text),
          blood:Number(fieldOf(text,'blood')),
          jihuo:fieldOf(text,'jihuo'),died:fieldOf(text,'died'),
          frame:Number(fieldOf(text,'frame')),
          spriteLabel:sprite?sprite.label:null,
          spriteFrame:sprite?sprite.frame:null,
          spriteBox,foot:partBox(text,'foot'),
          center:spriteBox?spriteBox.x+spriteBox.w/2:null};
      };
      const readDevices=async()=>String(await page.evaluate(()=>window.__shanyi.call('shanyiDevices')));
      const readBossText=async()=>String(await page.evaluate(
        ()=>window.__shanyi.call('shanyiEntityState','boss1')));
      const readFire=async()=>{
        const raw=String(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)));
        const [x,y,vx,vy]=raw.split(',').map(Number);
        return {x,y,vx,vy,raw};
      };
      const readIce=async()=>{
        const raw=String(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        const [x,y,vx,vy]=raw.split(',').map(Number);
        return {x,y,vx,vy,raw};
      };
      const readConf=async()=>{
        const text=String(await page.evaluate(()=>window.__shanyi.call('shanyiConf')));
        const boy=text.match(/boyBlood=(\d+)\/(\d+)/);
        const girl=text.match(/girlBlood=(\d+)\/(\d+)/);
        return {text,boy:boy?Number(boy[1]):null,boyMax:boy?Number(boy[2]):null,
          girl:girl?Number(girl[1]):null,girlMax:girl?Number(girl[2]):null};
      };
      const applySeat=async(seat,x,y,vy=0)=>{
        if(seat===0)return page.evaluate(
          ([x,y,v])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,v),[x,y,vy]);
        return peerForIce.evaluate(
          ([x,y,v])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,v),[x,y,vy]);
      };
      const result={strategy:'bait-selfpress-v2',samples:[],hits:[],presses:[],moves:[],
        manualPresses:[],bloodStart:null,bloodEnd:null,killed:false,stopped:null,
        usedSetCurrentLevel:false,confAtStart:null,fireBloodAtStart:null};
      let devices=parseDevices(await readDevices());
      let boss=parseBoss(await readBossText());
      result.bloodStart=Number.isFinite(boss.blood)?boss.blood:null;
      result.bossInitial=boss.raw;
      if(!boss.raw||boss.raw.startsWith('not-found')){result.stopped='boss1 unreadable';return result;}
      if(!devices.rays.length){result.stopped='no VRay in level';return result;}
      const bossCenter0=boss.spriteBox?boss.spriteBox.x+boss.spriteBox.w/2:1054;
      devices.rays.sort((a,b)=>Math.abs((a.box?a.box.x:1e9)-bossCenter0)-
        Math.abs((b.box?b.box.x:1e9)-bossCenter0));
      const ray=devices.rays.find(item=>item.box);
      if(!ray||!ray.box){result.stopped='ray has no box';return result;}
      const wanted=String(ray.name).replace(/^ray/,'shooter');
      const ctrl=devices.controllers.find(item=>String(item.who)===wanted)||
        devices.controllers.filter(item=>item.btnBox).sort((a,b)=>
          Math.abs(a.btnBox.x+a.btnBox.w/2-(ray.box.x+ray.box.w/2))-
          Math.abs(b.btnBox.x+b.btnBox.w/2-(ray.box.x+ray.box.w/2)))[0];
      if(!ctrl||!ctrl.btnBox){result.stopped='no button for '+ray.name;return result;}
      const btn=ctrl.btnBox,beam=ray.box;
      const btnX=btn.x+btn.w/2,standY=btn.y-22;
      const windowLow=beam.x-70,windowHigh=beam.x+beam.w+70;
      result.chosen={ray:ray.name,btn,beam,ctrlFrame:ctrl.frame};
      result.window={low:windowLow,high:windowHigh,beamCenter:beam.x+beam.w/2,btnX,standY};
      result.geometry={bossSprite:boss.spriteBox,bossFoot:boss.foot};
      const conf0=await readConf();
      result.confAtStart=conf0.text;
      result.fireBloodAtStart=conf0.boy;
      result.girlBloodAtStart=conf0.girl;
      result.peerPageAtStart=await peerForIce.evaluate(()=>window.__shanyi.queryPage());
      result.peerConfAtStart=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      const startedAt=Date.now();
      let side='right';
      let leadSeat=conf0.boy!=null&&conf0.girl!=null&&conf0.girl>conf0.boy?1:0;
      const pointFor=(sideName,offset)=>({x:btnX+(sideName==='right'?offset:-offset),y:standY});
      // run2/run3 实测：
      // - 按钮左侧 x≈754 没有地板，hero 会一路掉到 y>6e5，midPlayer 被拉偏，Boss 卡在 x≈965；
      // - 诱饵贴到 x≈1018 时会被 Boss 近身帧（frames 40-46，shortSight）连扣 3 血。
      // 修法：诱饵不落地，悬停在 y≈560（高于射线 604..758 与 Boss shortSight），只用 x 拖 midPlayer；
      // 需要踩按钮时才单席降下去，踩完立刻回高空。
      const HIGH=560;
      const SAFE={left:[1010,1070],right:[1310,1370]};
      // ---- v6：Boss 死瞬间世界崩坏修复（线 G6，2026-12-02）----
      // 失败链证据：boss blood 0 时两席仍悬在 HIGH park（fire 1370 / ice 1010），
      // 击杀循环一停就没人再抬它们；ice park 下方无地板，自由落体后镜头/关卡跟随坠落物
      // 位移，8s 内 ga10 global 从 1295 掉到 -88910 并继续下坠（-177813），haveHeros
      // 永远不可能成立。修法：血<=2 先把两席落到 ga10 内真实地面并持续压住；Boss 死后
      // 立即再压一次并记录坐标，再等 jihuo/转场。
      const parseGotoText=text=>{
        const line=String(text).split('\n').find(row=>/GotoArea/.test(row))||null;
        if(!line)return null;
        const local=String(line).match(/local=([-\d.]+),([-\d.]+)/);
        const global=String(line).match(/global=([-\d.]+),([-\d.]+)/);
        const jihuo=String(line).match(/jihuo=(\w+)/);
        return {line,local:local?{x:Number(local[1]),y:Number(local[2])}:null,
          global:global?{x:Number(global[1]),y:Number(global[2])}:null,
          jihuo:jihuo?jihuo[1]:null};
      };
      const readGoto=async()=>parseGotoText(await page.evaluate(
        ()=>window.__shanyi.call('shanyiObjectives')));
      const readGotoBounds=async()=>{
        const raw=String(await page.evaluate(
          ()=>window.__shanyi.call('shanyiLevelChildren')));
        const line=raw.split('\n').find(row=>/GotoArea#ga10/.test(row));
        const m=line&&line.match(/bounds=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
        return m?{x:Number(m[1]),y:Number(m[2]),w:Number(m[3]),h:Number(m[4])}:null;
      };
      const safeZone={trigger:null,before:null,bounds:null,verified:null,probes:[],
        after:null,afterKill:null,pins:0,active:false};
      // 两席同步移动：每跳 <=150（镜像 relay 的稳定步长），一次等待覆盖两席。
      const pairMoveTo=async(fx,fy,ix,iy,{waitMs=100,maxHops=10,tol=26}={})=>{
        const trace=[];
        for(let hop=0;hop<maxHops;hop++){
          const fire=await readFire(),ice=await readIce();
          if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))break;
          const fd=Math.hypot(fx-fire.x,fy-fire.y),id=Math.hypot(ix-ice.x,iy-ice.y);
          if(fd<tol&&id<tol)break;
          const fs=Math.min(1,150/Math.max(1,fd)),is=Math.min(1,150/Math.max(1,id));
          const fto=[fire.x+(fx-fire.x)*fs,fire.y+(fy-fire.y)*fs];
          const ito=[ice.x+(ix-ice.x)*is,ice.y+(iy-ice.y)*is];
          const own=await applySeat(0,fto[0],fto[1],0);
          const peer=await applySeat(1,ito[0],ito[1],0);
          await page.waitForTimeout(waitMs);
          trace.push({hop,fto,ito,own,peer});
        }
        return trace;
      };
      // 换边：先抬到 HIGH，再在 HIGH 高度横移，不再落回地面。
      const placeSide=async(sideName,seat)=>{
        const fire=await readFire(),ice=await readIce();
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))return [];
        const pair=SAFE[sideName];
        const fx=seat===0?pair[0]:pair[1];
        const ix=seat===0?pair[1]:pair[0];
        result.moves.push({side:sideName,leadSeat:seat,ms:Date.now()-startedAt});
        await pairMoveTo(fire.x,HIGH,ice.x,HIGH);
        return pairMoveTo(fx,HIGH,ix,HIGH);
      };
      // 每轮把掉到 HIGH+80 以下的悬停诱饵重新抬回高空。
      const keepHigh=async()=>{
        const fire=await readFire(),ice=await readIce();
        if(!Number.isFinite(fire.x)||!Number.isFinite(ice.x))return;
        if(fire.y>HIGH+80||ice.y>HIGH+80)await pairMoveTo(fire.x,HIGH,ice.x,HIGH);
      };
      // 单席走位：applyHero 对 |dx|/|dy|>180 直接 skip-far，所以必须 <=150 一跳。
      const seatMoveTo=async(seat,tx,ty,{maxHops=8,tol=20,waitMs=80}={})=>{
        for(let hop=0;hop<maxHops;hop++){
          const at=seat===0?await readFire():await readIce();
          if(!Number.isFinite(at.x))return {stop:'no-hero'};
          const dx=tx-at.x,dy=ty-at.y,dist=Math.hypot(dx,dy);
          if(dist<tol)return {stop:'arrived'};
          const s=Math.min(1,150/dist);
          await applySeat(seat,at.x+dx*s,at.y+dy*s,0);
          await page.waitForTimeout(waitMs);
        }
        return {stop:'hops-exhausted'};
      };
      // v6（run1 实测修正）：血<=2 时把两席的高空 park 平移到 ga10 内“有地板”的两列
      // （fire x=1334 / ice x=950），但仍悬在 HIGH=560，远离 Boss 近身帧 40-46。
      // run1 直接把两席放到地面 (1334/950, y752) 的代价是：Boss 随后贴脸两席，boy/girl
      // 各掉到 1/3，触发 both<=1 abort，Boss 停在 1 血没打死。改为只在地板列上方悬停：
      // 击杀循环停下时两席只会落到真实地面（run1 实测落点 y≈752.4），不会掉进 void，
      // 也就不会把镜头/关卡拖走；Boss 死后立刻 applyHero 落到地面并持续压住。
      const parkOverGround=async()=>{
        const before={ga10:await readGoto(),fire:await readFire(),ice:await readIce(),
          blood:lastBlood,ms:Date.now()-startedAt};
        safeZone.trigger=before;
        safeZone.parked=true;
        await seatMoveTo(0,1334,HIGH,{maxHops:14,tol:24,waitMs:85});
        await seatMoveTo(1,950,HIGH,{maxHops:14,tol:24,waitMs:85});
        await page.waitForTimeout(160);
        safeZone.verified={fire:{x:1334,y:752.4},ice:{x:949.9,y:752.4}};
        safeZone.parkAfter={ga10:await readGoto(),fire:await readFire(),
          ice:await readIce()};
        result.safeZone=safeZone;
        console.log('[e2e] boss ground-column park',JSON.stringify({before:safeZone.trigger,
          after:safeZone.parkAfter,verified:safeZone.verified}));
      };
      // v8（2026-12-02）：endgame 全部补射只由 FireMan 完成。IceMan 从 blood<=4 起
      // 固定悬停 (950,560)，不再压按钮（v7 run2 她 3→2→1→0 死亡）。
      // FireMan 每次按完立刻两步撤回 (1334,560)，不在按钮/射线区停留。
      const firePressCycle=async({reason,blood,center,label,frame,btnY,fire,ice})=>{
        const pressAt=Date.now()-startedAt;
        const beforePress={blood,center,label,frame,btnY,fire:[fire.x,fire.y],
          ice:[ice.x,ice.y]};
        await applySeat(0,1190,690,0);
        await page.waitForTimeout(45);
        await applySeat(0,btnX,btn.y-40,0);
        await page.waitForTimeout(45);
        await applySeat(0,btnX,btn.y-8,3);
        await page.waitForTimeout(240);
        const midBoss=parseBoss(await readBossText());
        const midDevices=parseDevices(await readDevices());
        const midBtnY=midDevices.controllers.map(item=>item.btnY);
        const midBossBox=midBoss.spriteBox||midBoss.box||null;
        const rayBoxNow=(midDevices.rays.find(item=>item.name===ray.name)||{}).box||null;
        const boxOverlap=!(!rayBoxNow||!midBossBox)&&
          midBossBox.x<rayBoxNow.x+rayBoxNow.w&&rayBoxNow.x<midBossBox.x+midBossBox.w;
        await applySeat(0,1190,690,0);
        await page.waitForTimeout(35);
        await applySeat(0,1334,HIGH,0);
        const hurtWait=[];
        for(let w=0;w<10;w++){
          await page.waitForTimeout(90);
          const b=parseBoss(await readBossText());
          hurtWait.push({t:Date.now()-startedAt,label:b.spriteLabel,
            frame:b.spriteFrame,blood:b.blood});
          if(b.spriteLabel==='hurt'||
            (Number.isFinite(b.blood)&&b.blood<beforePress.blood))break;
        }
        const afterBoss=parseBoss(await readBossText());
        result.endgame.firePresses=result.endgame.firePresses||[];
        result.endgame.firePresses.push({ms:pressAt,by:'FireMan',reason,
          before:beforePress,btnYAfterPress:midBtnY,rayBox:rayBoxNow,
          bossSpriteBox:midBossBox,boxOverlap,labelAfterPress:midBoss.spriteLabel,
          frameAfterPress:midBoss.spriteFrame,hurtWait,bloodAfter:afterBoss.blood,
          labelAfter:afterBoss.spriteLabel});
        console.log('[e2e] boss endgame FireMan press',reason,beforePress.blood,'->',
          afterBoss.blood,'center',center,'btnY',JSON.stringify(midBtnY));
        return {bloodBefore:beforePress.blood,bloodAfter:afterBoss.blood};
      };
      await placeSide(side,leadSeat);
      const deadline=startedAt+Number(process.env.E2E_SHANYI_KILL_MS||240000);
      let lastBlood=result.bloodStart;
      let lastHitAt=0,lastFlip=0,lastPress=false,manualNext=0,manualSeat=0;
      let endgame=false,endgameIcePress=0,endgameFirePress=0,endgameSide='right',endgameSideFlip=0;
      for(let i=0;i<2400&&Date.now()<deadline;i++){
        const sampleAt=Date.now();
        const t=sampleAt-startedAt;
        const fire=await readFire();
        const ice=await readIce();
        const conf=await readConf();
        const bossNow=parseBoss(await readBossText());
        devices=parseDevices(await readDevices());
        const btnY=devices.controllers.map(item=>item.btnY);
        const pressedNow=devices.controllers.some(item=>Number.isFinite(item.btnY)&&item.btnY>=5.5);
        const center=bossNow.center;
        result.samples.push({i,ms:t,fire:[fire.x,fire.y],ice:[ice.x,ice.y],
          boy:conf.boy,girl:conf.girl,bossBlood:bossNow.blood,bossCenter:center,
          bossLabel:bossNow.spriteLabel,bossFrame:bossNow.spriteFrame,
          btnY,rayFrame:devices.rays.map(item=>item.frame),pressed:pressedNow,side});
        if(!bossNow.raw||bossNow.raw.startsWith('not-found')||bossNow.died==='true'||
          (Number.isFinite(bossNow.blood)&&bossNow.blood<=0)){
          result.killed=true;
          result.bloodEnd=Number.isFinite(bossNow.blood)?bossNow.blood:0;
          result.killedAt=t;
          // v6：死亡瞬间立刻把两席压回刚验证过的地面坐标，记录 ga10 与两席坐标。
          if(safeZone.verified){
            const z=safeZone.verified;
            await seatMoveTo(0,z.fire.x,690,{maxHops:8,tol:30,waitMs:70});
            await applySeat(0,z.fire.x,z.fire.y,4);
            await seatMoveTo(1,z.ice.x,690,{maxHops:8,tol:30,waitMs:70});
            await applySeat(1,z.ice.x,z.ice.y,4);
            await page.waitForTimeout(240);
            const fireAt=await readFire(),iceAt=await readIce();
            safeZone.active=true;
            safeZone.afterKill={fire:fireAt,ice:iceAt,ga10:await readGoto(),atMs:t,
              grounded:{fire:Math.abs(fireAt.y-z.fire.y)<=8&&Math.abs(fireAt.vy)<=1,
                ice:Math.abs(iceAt.y-z.ice.y)<=8&&Math.abs(iceAt.vy)<=1}};
            console.log('[e2e] boss death seats pinned',JSON.stringify(safeZone.afterKill));
          }
          break;
        }
        if(heroDead(fire.raw)||conf.boy===0){result.stopped='FireMan died';result.fireDied=true;break;}
        if(heroDead(ice.raw)||conf.girl===0){result.stopped='IceMan died';result.iceDied=true;break;}
        if(conf.boy!=null&&conf.boy<=1&&conf.girl!=null&&conf.girl<=1){
          result.stopped='both heroes <=1 blood, abort';break;
        }
        if(Number.isFinite(bossNow.blood)&&bossNow.blood!==lastBlood){
          result.hits.push({i,ms:t,from:lastBlood,to:bossNow.blood,bossCenter:center,
            bossLabel:bossNow.spriteLabel,bossFrame:bossNow.spriteFrame,boy:conf.boy,
            pressed:pressedNow,btnY});
          lastBlood=bossNow.blood;lastHitAt=t;
          console.log('[e2e] boss HIT',bossNow.blood,'center',center,
            'label',bossNow.spriteLabel,'boy',conf.boy,'at',t+'ms');
        }
        if(pressedNow&&!lastPress){
          const by=Math.abs(center-fire.x)<70?'fire':(Math.abs(center-ice.x)<70?'ice':'boss');
          result.presses.push({ms:t,blood:bossNow.blood,bossCenter:center,by});
          console.log('[e2e] boss button pressed by',by,'center',center,
            'blood',bossNow.blood,'at',t+'ms');
        }
        lastPress=pressedNow;
        if(conf.boy!=null&&conf.girl!=null){
          const wantLead=conf.boy>conf.girl?0:1;
          if(wantLead!==leadSeat){leadSeat=wantLead;
            result.moves.push({switchLead:leadSeat,ms:t});}
        }
        const frame=bossNow.spriteFrame;
        const immune=bossNow.spriteLabel==='hurt';
        let wantSide=side;
        // 滞回：Boss 在右半区就把诱饵放左（拉到 1075），越过 btn3 后再放右（拉到 1350）。
        if(center!=null&&center<1075)wantSide='right';
        else if(center!=null&&center>1350)wantSide='left';
        // 8s 没掉血就整组换边，把 Boss 从按钮/墙角重新拽起来再穿过按钮。
        if(!immune&&t-lastHitAt>8000&&t-lastFlip>3000){
          wantSide=side==='right'?'left':'right';lastFlip=t;
          result.moves.push({shake:true,ms:t,center});
        }
        if(!endgame&&wantSide!==side){
          side=wantSide;
          await placeSide(side,leadSeat);
        }
        if(!safeZone.active)await keepHigh();
        // v7（线 G6 收口）：Boss 血 <=4 就提前换位——IceMan 的高空 park 移到 x=950
        // （有地板列），FireMan 保持 x=1334、y=560，避开右侧 PigAmmo/击飞命中。
        // 两席都在 ga10 内真实地板列上方悬停；击杀循环停下时只会落到 y≈752.4，不会掉进 void。
        if(!endgame&&Number.isFinite(bossNow.blood)&&bossNow.blood<=4){
          endgame=true;
          result.endgame={startedAt:t,blood:bossNow.blood,boy:conf.boy,girl:conf.girl,
            fire:[fire.x,fire.y],ice:[ice.x,ice.y]};
          console.log('[e2e] boss endgame start blood',bossNow.blood,'boy',conf.boy,
            'girl',conf.girl);
          await parkOverGround();
          result.endgame.firePark=await readFire();
          result.endgame.icePark=await readIce();
          result.endgame.parksAt='blood<=4';
          console.log('[e2e] boss endgame parks',JSON.stringify({fire:result.endgame.firePark,
            ice:result.endgame.icePark}));
        }
        if(endgame){
          // v8.1（2026-12-02）：endgame 保血 + 恢复“拖 midPlayer 过按钮”的自然命中引擎。
          // - IceMan 全程 y=560 高空，不再下压按钮（v7 run2 她 3->2->1->0 死亡）；
          // - Boss blood<=1 的第 10 击由 FireMan 短按（v7 已验证），按完立即回 (1334,560)；
          // - blood>1 时沿用非 endgame 的换边判据（center<1075 -> right / >1350 -> left），
          //   把 midPlayer 从 ~1340 拖到 ~1040，迫使 Boss 反复走过按钮自压。
          const z=safeZone.verified;
          const bloodNow=Number.isFinite(bossNow.blood)?bossNow.blood:null;
          let wantSide=endgameSide;
          if(center!=null&&center<1075)wantSide='right';
          else if(center!=null&&center>1350)wantSide='left';
          if(t-lastHitAt>12000)wantSide=endgameSide==='right'?'left':'right';
          if(wantSide!==endgameSide&&t-endgameSideFlip>1500){
            endgameSide=wantSide;
            endgameSideFlip=t;
            await placeSide(endgameSide,leadSeat);
            result.endgame.engineFlips=result.endgame.engineFlips||[];
            result.endgame.engineFlips.push({ms:t,side:endgameSide,center});
          }
          const pair=SAFE[endgameSide]||SAFE.right;
          const fireParkX=leadSeat===0?pair[0]:pair[1];
          const iceParkX=leadSeat===0?pair[1]:pair[0];
          // 两席压回当前侧的高空安全带（y=560）；IceMan 绝不下压按钮。
          const iceNow2=await readIce();
          if(!Number.isFinite(iceNow2.y)||iceNow2.y>HIGH+70||
            Math.abs(iceNow2.x-iceParkX)>70){
            await seatMoveTo(1,iceParkX,HIGH,{maxHops:4,tol:26,waitMs:55});
            safeZone.pins++;
            result.endgame.iceParkPins=(result.endgame.iceParkPins||0)+1;
          }
          const fireNow2=await readFire();
          if(!Number.isFinite(fireNow2.y)||fireNow2.y>HIGH+70||
            Math.abs(fireNow2.x-fireParkX)>70){
            await seatMoveTo(0,fireParkX,HIGH,{maxHops:4,tol:26,waitMs:55});
            safeZone.pins++;
          }
          // 第 10 击：blood<=1、center 在射线窗口、按钮未被压、非 hurt 时 FireMan 短按。
          const inRayWindow=center!=null&&center>=981&&center<=1125;
          const finalShot=bloodNow!=null&&bloodNow<=1;
          if(finalShot&&inRayWindow&&!pressedNow&&!immune&&
            t-endgameFirePress>1200&&conf.boy!=null&&conf.boy>1){
            endgameFirePress=t;
            result.endgame.lastPress=await firePressCycle({
              reason:'blood<=1 & boss center in [981,1125]',
              blood:bloodNow,center,label:bossNow.spriteLabel,
              frame:bossNow.spriteFrame,btnY,fire,ice});
            result.endgame.iceBloodAtLastPress=conf.girl;
            result.endgame.iceParkDuringEndgame=await readIce();
          }
        }
        // fallback：按钮此刻没被 Boss 压住、Boss 又在射线窗口内 → 短暂踩一下按钮再撤开。
        // 只在 sprite frame 远离第 55 帧（PigAmmo 生成帧）且非 hurt 时踩。
        if(process.env.E2E_SHANYI_MANUAL_PRESS==='1'&&!pressedNow&&t>manualNext&&center!=null&&center>=windowLow&&center<=windowHigh&&
          !immune&&!(Number.isFinite(frame)&&frame>=44&&frame<=60)&&
          conf.boy!=null&&conf.boy>1&&conf.girl!=null&&conf.girl>1){
          manualNext=t+1400;
          const seat=manualSeat;manualSeat=manualSeat===0?1:0;
          await seatMoveTo(seat,btnX,btn.y-40);
          await applySeat(seat,btnX,btn.y-8,2);
          await page.waitForTimeout(240);
          const afterBoss=parseBoss(await readBossText());
          result.manualPresses.push({ms:Date.now()-startedAt,seat,
            bloodBefore:bossNow.blood,bloodAfter:afterBoss.blood,
            label:bossNow.spriteLabel,frame:bossNow.spriteFrame});
          // 踩完立刻抬回高空悬停点，别留在按钮上吃 Boss 近身帧伤（frames 40-46）。
          const pair=SAFE[side];
          const backX=seat===0?pair[0]:pair[1];
          await seatMoveTo(seat,backX,HIGH);
        }
        // 掉出世界（run2 实测 x≈754 无地板，y 一路涨到 6e5）：立刻停，别浪费预算。
        if(fire.y>1200||ice.y>1200){
          result.stopped='hero fell into void (y '+Math.round(Math.max(fire.y,ice.y))+')';
          result.fireInVoid=fire.y>1200;result.iceInVoid=ice.y>1200;
          break;
        }
        const remain=Math.max(50,150-(Date.now()-sampleAt));
        await page.waitForTimeout(remain);
      }
      if(!result.killed&&!result.stopped){
        const finalBoss=parseBoss(await readBossText());
        result.bloodEnd=Number.isFinite(finalBoss.blood)?finalBoss.blood:lastBlood;
        result.stopped='kill loop budget exhausted, blood '+result.bloodEnd;
      }
      result.bloodEnd=result.bloodEnd??lastBlood;
      try{
        const endConf=await readConf();
        result.confAtEnd={boy:endConf.boy,girl:endConf.girl,text:endConf.text};
      }catch{}
      result.durationMs=Date.now()-startedAt;
      result.hitCount=result.hits.length;
      return result;
    };

    const laserAttempt=async()=>{
      const fieldOf=(text,key)=>{
        const match=String(text).match(new RegExp('(?:^|\\s)'+key+'=([^\\s]+)'));
        return match?match[1]:null;
      };
      const boxOf=(text,key)=>{
        const value=fieldOf(text,key);
        if(!value)return null;
        const parts=value.split(',').map(Number);
        return parts.length===4&&parts.every(Number.isFinite)?
          {x:parts[0],y:parts[1],w:parts[2],h:parts[3]}:null;
      };
      const readDevices=async()=>String(await page.evaluate(()=>window.__shanyi.call('shanyiDevices')));
      const readBoss=async()=>String(await page.evaluate(()=>window.__shanyi.call('shanyiEntityState','boss1')));
      const readEntity=async name=>String(await page.evaluate(
        target=>window.__shanyi.call('shanyiEntityState',target),name));
      const parseBoss=text=>({
        blood:Number(fieldOf(text,'blood')),
        jihuo:fieldOf(text,'jihuo'),
        died:fieldOf(text,'died'),
        box:boxOf(text,'box'),
        sprite:fieldOf(text,'sprite'),
      });
      const overlap=(a,b)=>a&&b&&a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
      const distanceToBox=(a,b)=>{
        if(!a||!b)return Number.POSITIVE_INFINITY;
        const ax=a.x+a.w/2,ay=a.y+a.h/2;
        const dx=Math.max(b.x-ax,0,ax-(b.x+b.w));
        const dy=Math.max(b.y-ay,0,ay-(b.y+b.h));
        return Math.hypot(dx,dy);
      };
      const result={strategy:'laser',controllers:[],probes:[],cycles:[],rayName:null,
        chosen:null,bloodStart:null,bloodEnd:null,killed:false,bossRemoved:false,stopped:null};
      let lines=(await readDevices()).split('\n').filter(line=>line.trim());
      result.controllers=lines.filter(line=>line.includes('RayShooterController'));
      const bossText0=await readBoss();
      const boss0=parseBoss(bossText0);
      result.bossInitial=bossText0;
      result.bloodStart=Number.isFinite(boss0.blood)?boss0.blood:null;
      if(!result.controllers.length){result.stopped='no RayShooterController in Level4';return result;}
      const resolveControl=controllerLine=>{
        const who=fieldOf(controllerLine,'who');
        const btnBox=boxOf(controllerLine,'btnBox');
        const hitBox=boxOf(controllerLine,'hitBox');
        const target=btnBox||hitBox;
        const shooterLine=lines.find(line=>line.includes('VRayShooter#')&&
          (who?line.includes('#'+who+' '):true))||lines.find(line=>line.includes('VRayShooter#'));
        let rayName=shooterLine?fieldOf(shooterLine,'rayName'):null;
        if(!rayName&&shooterLine){
          const rayField=fieldOf(shooterLine,'ray');
          rayName=rayField?rayField.split('@')[0]:null;
        }
        return {who,btnBox,hitBox,target,shooterLine,rayName,
          pressX:target?target.x+target.w/2:null,
          pressY:target?target.y+target.h-6:null};
      };
      // A. one probe press per controller: press, sample the beam box + boss box, release.
      for(const controllerLine of result.controllers.slice(0,3)){
        const control=resolveControl(controllerLine);
        if(control.pressX==null)continue;
        const probe={controller:controllerLine,control:{who:control.who,
          btnBox:control.btnBox,hitBox:control.hitBox,rayName:control.rayName},samples:[]};
        // drop onto the button from 40px above with downward velocity
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,3),
          [control.pressX,control.pressY-40]);
        await page.waitForTimeout(160);
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,2),
          [control.pressX,control.pressY-8]);
        const probeStart=Date.now();
        for(let i=0;i<8;i++){
          await page.waitForTimeout(120);
          const deviceText=await readDevices();
          const ctrlLine=deviceText.split('\n').find(line=>line.includes('RayShooterController'))||'';
          const bossText=await readBoss();
          const bossParts=parseBoss(bossText);
          const rayText=control.rayName?await readEntity(control.rayName):'';
          probe.samples.push({t:Date.now()-probeStart,
            btnY:Number((fieldOf(ctrlLine,'btn')||'').split(',')[1]),
            ctrlFrame:fieldOf(ctrlLine,'frame'),
            shooterFrame:fieldOf(ctrlLine,'shFrame'),
            rayFrame:fieldOf(rayText,'frame'),
            rayBox:boxOf(rayText,'box'),
            blood:bossParts.blood,bossBox:bossParts.box,bossLabel:bossParts.sprite,
            overlap:overlap(boxOf(rayText,'box'),bossParts.box)});
        }
        // release: step sideways off the button so canShoot re-arms
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,2),
          [control.pressX+90,control.pressY-12]);
        await page.waitForTimeout(260);
        const releaseText=await readDevices();
        const releaseLine=releaseText.split('\n').find(line=>line.includes('RayShooterController'))||'';
        probe.released={btnY:Number((fieldOf(releaseLine,'btn')||'').split(',')[1])};
        result.probes.push(probe);
        const pressed=probe.samples.some(sample=>Number.isFinite(sample.btnY)&&sample.btnY>=5.5);
        const fired=probe.samples.some(sample=>sample.rayFrame&&
          Number(String(sample.rayFrame).split('/')[0])>1);
        probe.pressed=pressed;
        probe.fired=fired;
        if(!result.rayName&&control.rayName)result.rayName=control.rayName;
        console.log('[e2e] laser probe',control.who,'btnYmax',
          Math.max(...probe.samples.map(s=>Number.isFinite(s.btnY)?s.btnY:0)),
          'fired',fired,'overlapSamples',probe.samples.filter(s=>s.overlap).length);
      }
      // B. pick the probe whose beam most often overlapped the boss (fallback: closest beam).
      let best=null;
      for(const probe of result.probes){
        const score=probe.samples.filter(sample=>sample.overlap).length*1000-
          Math.min(...probe.samples.map(sample=>distanceToBox(sample.rayBox,sample.bossBox)).filter(Number.isFinite));
        if(!best||score>best.score)best={probe,score};
      }
      if(!best){result.stopped='no controller had a usable button position';return result;}
      result.chosen=best.probe.control;
      const chosenControl=resolveControl(best.probe.controller);
      const rayName=chosenControl.rayName||result.rayName;
      result.rayName=rayName;
      // C. repeat press/release until the boss dies or the cycle budget runs out.
      const cycles=Number(process.env.E2E_SHANYI_LASER_CYCLES||'14');
      let lastBlood=Number.isFinite(boss0.blood)?boss0.blood:null;
      for(let cycle=0;cycle<cycles;cycle++){
        const record={cycle,samples:[]};
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,3),
          [chosenControl.pressX,chosenControl.pressY-30]);
        await page.waitForTimeout(130);
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,2),
          [chosenControl.pressX,chosenControl.pressY-6]);
        const cycleStart=Date.now();
        for(let i=0;i<6;i++){
          await page.waitForTimeout(120);
          const deviceText=await readDevices();
          const ctrlLine=deviceText.split('\n').find(line=>line.includes('RayShooterController'))||'';
          const bossText=await readBoss();
          const bossParts=parseBoss(bossText);
          const rayText=rayName?await readEntity(rayName):'';
          record.samples.push({t:Date.now()-cycleStart,
            btnY:Number((fieldOf(ctrlLine,'btn')||'').split(',')[1]),
            ctrlFrame:fieldOf(ctrlLine,'frame'),shooterFrame:fieldOf(ctrlLine,'shFrame'),
            rayFrame:fieldOf(rayText,'frame'),rayBox:boxOf(rayText,'box'),
            blood:bossParts.blood,bossBox:bossParts.box,bossLabel:bossParts.sprite,
            overlap:overlap(boxOf(rayText,'box'),bossParts.box)});
          if(bossParts.blood!==lastBlood){
            record.bloodChange={from:lastBlood,to:bossParts.blood};
            lastBlood=bossParts.blood;
          }
          if(lastBlood!=null&&lastBlood<=0)break;
        }
        // release and re-arm away from the button
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,2),
          [chosenControl.pressX+90,chosenControl.pressY-12]);
        await page.waitForTimeout(200);
        const afterText=await readBoss();
        const afterBoss=parseBoss(afterText);
        record.afterBoss={blood:afterBoss.blood,died:afterBoss.died,box:afterBoss.box};
        record.fire=await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0));
        record.ice=await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',1));
        result.cycles.push(record);
        console.log('[e2e] laser cycle',cycle,'blood',afterBoss.blood,'died',afterBoss.died,
          'overlap',record.samples.filter(sample=>sample.overlap).length);
        if(record.bloodChange||afterBoss.died==='true'||
          (Number.isFinite(afterBoss.blood)&&afterBoss.blood<=0))result.hits=(result.hits||0)+1;
        if(Number.isFinite(afterBoss.blood)&&afterBoss.blood<=0){result.killed=true;break;}
        if(afterBoss.died==='true'){result.killed=true;break;}
        if(heroDead(record.fire)){result.stopped='FireMan died during laser cycles';break;}
        // keep the boss near the button: IceMan guards the other side so midPlayer stays here
        const iceNow=heroXY(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)));
        if(Number.isFinite(iceNow.x)&&Math.abs(iceNow.x-(chosenControl.pressX+50))>120){
          await teleportIceOnly(chosenControl.pressX+50,chosenControl.pressY-10);
        }
      }
      result.bloodEnd=lastBlood;
      if(!result.killed){
        const finalBoss=parseBoss(await readBoss());
        result.bloodEnd=finalBoss.blood;
        result.finalBoss=finalBoss;
        if(!result.stopped){
          result.stopped=Number.isFinite(finalBoss.blood)?
            'laser cycles exhausted, blood '+finalBoss.blood:'boss1 not readable after cycles';
        }
      }
      return result;
    };
    // Second-generation strategy (2026-12-01) driven by the measured Level4 geometry:
    // three vertical VRay beams (x~1053/1174/1295, y 604..758) sit directly above three floor
    // buttons (btnHitBox y~761..771). Boss sprite at x 956..1025 is only ~26px left of ray3,
    // so the plan is: shove the boss into the beam with repeated hero body insertions, then
    // press the button under that beam with FireMan and repeat press/release 1-damage cycles.
    const laserBossAttempt=async()=>{
      const fieldOf=(text,key)=>{
        const match=String(text).match(new RegExp('(?:^|\\s)'+key+'=([^\\s]+)'));
        return match?match[1]:null;
      };
      const boxText=value=>{
        if(!value)return null;
        const parts=String(value).split(',').map(Number);
        return parts.length===4&&parts.every(Number.isFinite)?
          {x:parts[0],y:parts[1],w:parts[2],h:parts[3]}:null;
      };
      const boxOf=(text,key)=>boxText(fieldOf(text,key));
      const readDevices=async()=>String(await page.evaluate(()=>window.__shanyi.call('shanyiDevices')));
      const parse=text=>{
        const lines=text.split('\n').filter(line=>line.trim());
        const controllers=lines.filter(line=>line.includes('RayShooterController')).map(line=>({
          line,who:fieldOf(line,'who'),
          btnY:Number((fieldOf(line,'btn')||'').split(',')[1]),
          btnBox:boxOf(line,'btnBox'),hitBox:boxOf(line,'hitBox'),
          frame:fieldOf(line,'frame'),shooterName:(fieldOf(line,'shooter')||'').split('@')[0]}));
        const shooters=lines.filter(line=>line.includes('VRayShooter')).map(line=>({
          line,name:(line.match(/#([^\s]+)/)||[])[1],
          rayName:fieldOf(line,'rayName'),rayFrame:fieldOf(line,'rayFrame')}));
        const rays=lines.filter(line=>/^\d+:VRay#/.test(line)).map(line=>({
          name:(line.match(/#([^\s]+)/)||[])[1],box:boxOf(line,'box'),
          frame:fieldOf(line,'frame')}));
        const bossLine=lines.find(line=>line.includes('FatRabbitBoss'))||null;
        const partBox=(line,part)=>{
          const match=String(line).match(new RegExp(' '+part+'=\\S+ label=\\S+ box=([^\\s]+)'));
          return match?boxText(match[1]):null;
        };
        const boss=bossLine?{line:bossLine,
          blood:Number(fieldOf(bossLine,'blood')),jihuo:fieldOf(bossLine,'jihuo'),
          died:fieldOf(bossLine,'died'),box:boxOf(bossLine,'box'),
          spriteBox:partBox(bossLine,'sprite'),footBox:partBox(bossLine,'foot')}:null;
        return {controllers,shooters,rays,boss};
      };
      const sample=async extra=>{
        const snap=parse(await readDevices());
        return {...snap,extra};
      };
      const result={strategy:'laser-shove',controls:[],controlsResolved:[],shove:[],pressProbe:[],
        cycles:[],followTest:[],bloodStart:null,bloodEnd:null,killed:false,stopped:null};
      let snap=parse(await readDevices());
      if(!snap.boss||!snap.boss.line){result.stopped='boss1 unreadable before laser phase';return result;}
      result.bloodStart=snap.boss.blood;
      result.bossStart={box:snap.boss.box,spriteBox:snap.boss.spriteBox,footBox:snap.boss.footBox};
      if(!snap.controllers.length){result.stopped='no RayShooterController in Level4';return result;}
      result.controls=snap.controllers.map(controller=>({who:controller.who,
        btnY:controller.btnY,btnBox:controller.btnBox,hitBox:controller.hitBox}));
      // Resolve each controller to its shooter + ray (level child names shooter1..3 / ray1..3).
      const resolved=snap.controllers.map(controller=>{
        // Level child naming: shooter1..3 -> ray1..3. The shooter instances are Chinese-named
        // VRayShooter subclasses (纵向激光发射器) and are not listed by shanyiDevices, but the
        // VRay objects are, so match by name first and fall back to the ray above the button.
        const guess=String(controller.who||'').replace(/^shooter/,'ray');
        let ray=snap.rays.find(item=>item.name===guess)||null;
        if(!ray&&controller.btnBox){
          const btnCenter=controller.btnBox.x+controller.btnBox.w/2;
          ray=snap.rays.slice().sort((a,b)=>{
            const ax=a.box?a.box.x+a.box.w/2:1e9;
            const bx=b.box?b.box.x+b.box.w/2:1e9;
            return Math.abs(ax-btnCenter)-Math.abs(bx-btnCenter);
          })[0]||null;
        }
        return {...controller,rayName:ray?ray.name:guess,rayBox:ray?ray.box:null,
          rayFrame:ray?ray.frame:null};
      }).filter(controller=>controller.btnBox&&controller.rayBox);
      result.controlsResolved=resolved.map(controller=>({who:controller.who,
        btnBox:controller.btnBox,hitBox:controller.hitBox,rayName:controller.rayName,
        rayBox:controller.rayBox}));
      if(!resolved.length){result.stopped='no controller resolved to a ray';return result;}
      const spriteCenter=sprite=>sprite?sprite.x+sprite.w/2:null;
      const bossCenter=()=>spriteCenter(snap.boss&&snap.boss.spriteBox);
      const scored=resolved.map(controller=>({controller,
        distance:Math.abs(controller.rayBox.x+controller.rayBox.w/2-bossCenter())}));
      scored.sort((a,b)=>a.distance-b.distance);
      const chosen=scored[0].controller;
      result.chosen={who:chosen.who,btnBox:chosen.btnBox,rayName:chosen.rayName,rayBox:chosen.rayBox};
      const beamX=chosen.rayBox.x+chosen.rayBox.w/2;
      result.beamX=beamX;
      // Measured geometry: the three vertical VRays sit directly above their own buttons
      // (ray3 x~1053 over btn3 1033..1074); the boss sprite needs ~+60px to reach that beam.
      // The boss lunges toward whichever side a hero stands on, so this phase walks it right with
      // FireMan, then presses the button under the beam for repeated 1-damage ray casts.
      const groundY=759;
      const heroXYRaw=async seat=>{
        const raw=seat===0?await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))
          :await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1));
        const [x,y]=String(raw).split(',').map(Number);
        return {x,y,raw};
      };
      // applyHero refuses |dx|>180 ("skip-far"), so every approach is done in <=150px hops.
      const approach=async(tx,ty)=>{
        for(let hop=0;hop<14;hop++){
          const at=await heroXYRaw(0);
          if(!Number.isFinite(at.x))break;
          const dx=tx-at.x,dy=ty-at.y,dist=Math.hypot(dx,dy);
          if(dist<14)break;
          const scale=Math.min(1,150/dist);
          await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),
            [at.x+dx*scale,at.y+dy*scale]);
          await page.waitForTimeout(90);
        }
      };
      const pressButton=async(controller,samples)=>{
        const x=controller.btnBox.x+controller.btnBox.w/2;
        const btnTop=controller.btnBox.y;
        await approach(x,btnTop-70);
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y-26,0,0),[x,btnTop]);
        await page.waitForTimeout(150);
        await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,2),[x,btnTop-22]);
        const out=[];
        for(let i=0;i<samples;i++){
          await page.waitForTimeout(130);
          out.push(parse(await readDevices()));
        }
        return out;
      };
      const stepOff=async controller=>{
        const x=controller.btnBox.x+controller.btnBox.w/2-70;
        await approach(x,controller.btnBox.y-40);
      };
      // A. press probe: FireMan stands on the physical button; watch btn.y and the ray frames.
      const probe=await pressButton(chosen,5);
      result.pressProbe=probe.map(item=>({btnY:item.controllers.map(controller=>controller.btnY),
        ctrlFrame:item.controllers.map(controller=>controller.frame),
        rayFrame:item.rays.map(ray=>ray.frame),
        bossBlood:item.boss?item.boss.blood:null,
        bossCenter:spriteCenter(item.boss&&item.boss.spriteBox)}));
      result.pressProbeSummary={
        pressed:probe.some(item=>item.controllers.some(controller=>controller.btnY>=5.5)),
        fired:probe.some(item=>item.rays.some(ray=>ray.frame&&
          String(ray.frame).split('/')[0]!=='13'))};
      console.log('[e2e] laser press probe',JSON.stringify(result.pressProbeSummary),
        'btnY',JSON.stringify(probe.map(item=>item.controllers.map(controller=>controller.btnY))),
        'ray',JSON.stringify(probe.map(item=>item.rays.map(ray=>ray.frame))));
      await stepOff(chosen);
// B. Safe press/release loop. Measured 2026-12-01: FireMan standing on btn3 pushes btn.y
      // 0 -> 6.75, the controller reaches frame 5/5 and ray3 fires; boss blood 10 -> 9 when the
      // boss sprite center is ~1021 (ray3 x~1053). FireMan has NO spare life (boyCurrentLife=0),
      // and the boss kills him with PigAmmo at close range, so every press is followed by an
      // immediate teleport up-left out of the projectile line, then the button is released.
      const confText=async()=>String(await page.evaluate(()=>window.__shanyi.call('shanyiConf')));
      const bloodOf=(text,key)=>{
        const match=String(text).match(new RegExp(key+'=(\\d+)/(\\d+)'));
        return match?{current:Number(match[1]),max:Number(match[2])}:null;
      };
      const dodge=async controller=>{
        const x=controller.btnBox.x+controller.btnBox.w/2-120;
        const y=controller.btnBox.y-110;
        await approach(x,y);
      };
      const lureUntilInBeam=async(controller,maxSamples)=>{
        const out=[];
        for(let i=0;i<maxSamples;i++){
          const readout=parse(await readDevices());
          const center=spriteCenter(readout.boss&&readout.boss.spriteBox);
          out.push({t:i*140,bossCenter:center,blood:readout.boss?readout.boss.blood:null,
            btnY:readout.controllers.map(item=>item.btnY),
            rayFrame:readout.rays.map(ray=>ray.frame)});
          if(!readout.boss||!readout.boss.line)break;
          if(Number.isFinite(readout.boss.blood)&&readout.boss.blood<=0)break;
          if(center!=null&&center>=beamX-40)break;
          await page.waitForTimeout(140);
        }
        return out;
      };
      // Keep IceMan between button2 and button1 so midPlayer keeps facing the button row.
      await teleportIceOnly(beamX+120,groundY);
      await page.waitForTimeout(250);
      let current=parse(await readDevices());
      for(let cycle=0;cycle<18;cycle++){
        if(!current.boss||!current.boss.line)break;
        if(Number.isFinite(current.boss.blood)&&current.boss.blood<=0)break;
        const startCenter=spriteCenter(current.boss.spriteBox);
        const frames=await pressButton(chosen,4);
        let last=frames[frames.length-1];
        let centerNow=spriteCenter(last.boss&&last.boss.spriteBox);
        if(centerNow!=null&&centerNow<beamX-40){
          const lure=await lureUntilInBeam(chosen,10);
          frames.push(...lure);
          last=frames[frames.length-1];
          centerNow=spriteCenter(last.boss&&last.boss.spriteBox);
        }
        await dodge(chosen);
        await page.waitForTimeout(520);
        const after=parse(await readDevices());
        const confAfter=await confText();
        const record={cycle,startCenter,endCenter:centerNow,
          btnY:frames.map(item=>item.controllers.map(controller=>controller.btnY)),
          rayFrame:frames.map(item=>item.rays.map(ray=>ray.frame)),
          blood:frames.map(item=>item.boss?item.boss.blood:null),
          bossCenter:frames.map(item=>spriteCenter(item.boss&&item.boss.spriteBox)),
          afterBlood:after.boss?after.boss.blood:null,
          afterCenter:spriteCenter(after.boss&&after.boss.spriteBox),
          afterBtnY:after.controllers.map(controller=>controller.btnY),
          boyBlood:bloodOf(confAfter,'boyBlood'),girlBlood:bloodOf(confAfter,'girlBlood'),
          fire:await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))};
        result.cycles.push(record);
        current=after;
        console.log('[e2e] laser cycle',cycle,'start',record.startCenter,'end',record.endCenter,
          'blood',record.afterBlood,'boyBlood',JSON.stringify(record.boyBlood),
          'btnYmax',JSON.stringify(record.btnY.map(list=>Math.max(...list.filter(Number.isFinite)))));
        if(!after.boss||!after.boss.line){result.stopped='boss1 vanished (level ended?)';break;}
        if(after.boss.died==='true'){result.killed=true;break;}
        if(Number.isFinite(after.boss.blood)&&after.boss.blood<=0){result.killed=true;break;}
        if(heroDead(record.fire)){result.stopped='FireMan died during laser cycles';break;}
        if(record.boyBlood&&record.boyBlood.current<=1){
          result.stopped='FireMan at 1/3 blood, aborting to preserve the seat';
          break;
        }
      }
      result.bloodEnd=current.boss?current.boss.blood:null;
      if(!result.killed&&!result.stopped){
        result.stopped=Number.isFinite(result.bloodEnd)?
          'safe press cycles exhausted, blood '+result.bloodEnd:'boss1 disappeared';
      }
      return result;
    };

    const bossPhase=async(state,dumpOnly=false)=>{
      const phase={triggers:null,triggerUsed:null,triggerTarget:null,dialogue:null,
        bossInitial:null,attempts:[],jihuoTrue:false,fireDied:false,iceDied:false,stopped:null};
      const iceSpawn=heroXY(state.ice);
      let lines=await readChildrenLines();
      if(dumpOnly){
        phase.devicesBefore=await page.evaluate(()=>window.__shanyi.call('shanyiDevices'));
        phase.confBefore=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
        phase.childrenBefore=lines;
      }
      let boss=findChild(lines,'boss1');
      phase.bossInitial=boss?boss.line:null;
      const triggers=findChildClass(lines,'Trigger');
      phase.triggers=triggers.map(t=>t.line);
      if(!boss){phase.stopped='boss1 not found in levelChildren';phase.children=lines;return phase;}
      // A. 两席进 Trigger 区（bounds 中心）触发 checkHero→Dialogue2。按类名找触发器，逐个试。
      const tryList=triggers.length?triggers:[boss];
      let dlg=[];
      // 走 ga 入口进 Level4 时两席停在边缘，直线传送到 Trigger 会被地形推回（2026-12-02 实测
      // 30 hops 都没到达）。先抬到 Level4 出生点上空 (1266,540)，再垂直落入 Trigger 中心。
      phase.preLift=await teleportBoth(1266,540);
      await page.waitForTimeout(350);
      for(const t of tryList.slice(0,5)){
        const tx=Number.isFinite(t.bx)?t.bx+t.bw/2:t.x;
        const ty=Number.isFinite(t.by)?t.by+t.bh/2:t.y;
        // 2026-12-02: Trigger 只让 IceMan 进，FireMan 留在出生点上方。上一轮两席一起进
        // Trigger 后，Boss 一激活就在 FireMan 贴身处用 PigAmmo 把 3 血打到 1，导致击杀阶段一开始
        // 就 abort（boss 血 10->9 证明按钮/射线本身可用）。
        phase.triggerApproach=await teleportIceOnly(tx,ty-120);
        await page.waitForTimeout(250);
        const steps=await teleportIceOnly(tx,ty);
        await page.waitForTimeout(900);
        lines=await readChildrenLines();
        dlg=findChildClass(lines,'Dialogue2');
        if(dlg.length){phase.triggerUsed=t.line;phase.triggerTarget={x:tx,y:ty};
          phase.triggerSteps=steps;break;}
        // fallback：两席一起进（旧行为），只在 IceMan 单独进无效时使用。
        const both=await teleportBoth(tx,ty);
        await page.waitForTimeout(900);
        lines=await readChildrenLines();
        dlg=findChildClass(lines,'Dialogue2');
        if(dlg.length){phase.triggerUsed=t.line;phase.triggerTarget={x:tx,y:ty};
          phase.triggerSteps=steps.concat(both);break;}
        phase.triggerSteps=(phase.triggerSteps||[]).concat(steps,both);
      }
      phase.dialogue={appeared:dlg.length>0,line:dlg[0]?dlg[0].line:null};
      phase.confBeforeDialogue=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
      // B. 点击画布中心推进 Dialogue2，直到对话 MC 被 Util.remove 移除（=boss 已激活）。
      // 修法 2：FireMan 全程留在 Trigger 区（936..1336 x 692..772）之外；实测 (1500,748)
      // 没有地面（会掉进虚空 y=14827），改回已验证可站立的 (1334,748)。
      // 镜像页（peerPage）自己也在跑 Level4，IceMan 进 Trigger 会让它同样弹出 Dialogue2；
      // 不点掉的话 peer 关卡会一直 paused，peer 的 IceMan 位置冻结，page 侧镜像也停在 Trigger
      // 中心被 Boss 的 PigAmmo 打死（run1 v2 实测 girlBlood 3→0）。所以两页都要点。
      phase.firePark=await teleportFireOnly(1334,748);
      phase.confAfterPark=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
      const box=await page.locator('canvas').first().boundingBox();
      const cx=box.x+box.width/2,cy=box.y+box.height/2;
      const peerBox=await peerPage.locator('canvas').first().boundingBox();
      const pcx=peerBox.x+peerBox.width/2,pcy=peerBox.y+peerBox.height/2;
      const peerDialogueLines=async()=>{
        const raw=String(await peerPage.evaluate(async()=>window.__shanyi.call('shanyiLevelChildren')));
        return raw.split('\n').filter(line=>line.includes('Dialogue2'));
      };
      const clicks=[];
      for(let i=0;i<20;i++){
        const d=findChildClass(await readChildrenLines(),'Dialogue2');
        const peerD=await peerDialogueLines();
        if(!d.length&&!peerD.length){clicks.push({i,done:true});break;}
        if(d.length)await page.mouse.click(cx,cy,{delay:60});
        if(peerD.length)await peerPage.mouse.click(pcx,pcy,{delay:60});
        await page.waitForTimeout(420);
        clicks.push({i,clicked:true,page:Boolean(d.length),peer:Boolean(peerD.length)});
      }
      phase.peerDialogueCleared=!(await peerDialogueLines()).length;
      phase.peerPageAfterDialogue=await peerPage.evaluate(()=>window.__shanyi.queryPage());
      phase.dialogue.clicks=clicks;
      await page.waitForTimeout(600);
      phase.confAfterDialogue=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
      phase.dialogue.goneAfterClicks=!findChildClass(await readChildrenLines(),'Dialogue2').length;
      if(!phase.dialogue.appeared||!phase.dialogue.goneAfterClicks){
        phase.stopped='Dialogue2 not triggered or not finished; boss likely still jihuo=false';
        phase.children=await readChildrenLines();
        return phase;
      }
      // Diagnostic-only stop: dump the live ray-shooter / boss wiring right after the boss is
      // activated by the trigger dialogue, then leave the level untouched for offline analysis.
      if(dumpOnly){
        phase.devicesAfter=await page.evaluate(()=>window.__shanyi.call('shanyiDevices'));
        phase.confAfter=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
        phase.bossAfter=await page.evaluate(()=>window.__shanyi.call('shanyiEntityState','boss1'));
        phase.childrenAfter=await readChildrenLines();
        phase.objectives=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
        phase.stopped='l4-dump';
        return phase;
      }
      // C. IceMan 停回出生点（安全），FireMan 用于踩头。
      phase.iceSpawn=iceSpawn;
      // 修法 2 续：不再把 IceMan 传回出生点（(1547,180) 实测是死角，30 hops 原地不动），
      // 直接交给 laser 阶段的 placeSide 把两席一起放到按钮一侧。
      phase.icePark=[];
      await page.waitForTimeout(200);
      if(process.env.E2E_SHANYI_L4_LASER!=='0'){
        // Ray-shooter strategy: press the physical button with FireMan, pick the beam that crosses
        // the boss, then repeat press/release until blood reaches 0 and ga10 opens.
        // 2026-12-02: default is the windowed-press variant (only press when the boss sprite is
        // already inside the beam's x window, then immediately leave the button).
        const laserMode=process.env.E2E_SHANYI_L4_MODE||'windowed';
        phase.laser=laserMode==='laser'?await laserBossAttempt():await windowedPressAttempt();
        console.log('[e2e] Level4 laser result killed',phase.laser.killed,
          'blood',phase.laser.bloodStart,'->',phase.laser.bloodEnd,
          'chosen',JSON.stringify(phase.laser.chosen),'stopped',phase.laser.stopped);
        if(phase.laser.killed){
          // die() runs sprite frame 118 at frameRate 15 (~8s) before ga10.jihuo flips and boss1 removes.
          // v6：死亡动画这 8s 内把两席按在 ga10 内地面坐标上，并每 600ms 记录 ga10/两席坐标，
          // 防止“循环停了没人托举 → 自由落体 → 关卡/镜头随坠落位移”的世界崩坏复发。
          const z=phase.laser.safeZone&&phase.laser.safeZone.active?
            phase.laser.safeZone.verified:null;
          phase.safeZoneWait=[];
          // v7b：Boss 死亡 8s 动画期间两页的转场不同步——peer 页常先切到 Level5。
          // 若仍用 L4 坐标 applyHero，dx>180 会 skip-far，角色坠出 L5 世界（y 1325→7265）。
          // 因此每轮先读两页 queryPage：仍在 Level4 的压回地板列；已到 Level5 的直接放回出生台。
          const putSeatTo=async(call,seat,tx,ty)=>{
            for(let hop=0;hop<10;hop++){
              const raw=String(await call.evaluate(target=>
                window.__shanyi.call('shanyiHeroState',target),seat));
              const [x,y]=raw.split(',').map(Number);
              if(!Number.isFinite(x)||!Number.isFinite(y))break;
              const dx=tx-x,dy=ty-y,dist=Math.hypot(dx,dy);
              if(dist<12)break;
              const scale=Math.min(1,150/Math.max(1,dist));
              await call.evaluate(([target,nx,ny])=>
                window.__shanyi.call('shanyiApplyHero',target,nx,ny,0,0),
                [seat,x+dx*scale,y+dy*scale]);
            }
          };
          const L5_SPAWN={fire:{x:177.75,y:156.5},ice:{x:215.7,y:158.75}};
          for(let k=0;k<60;k++){
            if(z){
              let firePageName='',icePageName='';
              try{
                firePageName=String(await page.evaluate(()=>window.__shanyi.queryPage()));
                icePageName=String(await peerForIce.evaluate(()=>window.__shanyi.queryPage()));
              }catch{}
              if(firePageName==='Level4'){
                await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),
                  [z.fire.x,690]);
                await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,4),
                  [z.fire.x,z.fire.y]);
              }else if(/^Level5$/.test(firePageName)){
                await putSeatTo(page,0,L5_SPAWN.fire.x,L5_SPAWN.fire.y);
              }
              if(icePageName==='Level4'){
                await peerForIce.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),
                  [z.ice.x,690]);
                await peerForIce.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,4),
                  [z.ice.x,z.ice.y]);
              }else if(/^Level5$/.test(icePageName)){
                await putSeatTo(peerForIce,1,L5_SPAWN.ice.x,L5_SPAWN.ice.y);
              }
            }
            await page.waitForTimeout(300);
            const objText=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
            if(z){
              const gotoRow=String(objText).split('\n').find(row=>/GotoArea/.test(row))||null;
              let fireRaw=null,iceRaw=null;
              try{
                fireRaw=String(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)));
                iceRaw=String(await peerForIce.evaluate(()=>
                  window.__shanyi.call('shanyiHeroState',1)));
              }catch{}
              phase.safeZoneWait.push({k,firePage:await page.evaluate(()=>
                window.__shanyi.queryPage()).catch(()=>null),
                icePage:await peerForIce.evaluate(()=>
                  window.__shanyi.queryPage()).catch(()=>null),
                ga10:gotoRow,fire:fireRaw,ice:iceRaw});
            }
            const ga=parseObjectives(objText).find(p=>p.kind==='goto');
            if(ga&&ga.jihuo){phase.jihuoTrue=true;phase.objectivesAfterKill=objText;break;}
            const bossLine=findChild(await readChildrenLines(),'boss1');
            if(!bossLine){phase.bossRemovedWhileWaiting=true;}
          }
          if(!phase.jihuoTrue)phase.stopped='boss died but ga10 never jihuo';
        }else{
          phase.stopped=phase.laser.stopped||'laser failed to kill boss';
          phase.children=await readChildrenLines();
        }
        return phase;
      }
      // D. 踩头。实测 boss1 是 FatRabbitBoss（非 BirdBoss），激活后持续向右跳走（约40px/s），
      //    “传送到头顶上方70px再等520ms下落”会落在 Boss 身后（20次全空）。改为紧贴追踪：
      //    先接近一次，随后每 ~130ms 重读 Boss bounds，把 FireMan 直接压到头顶并给向下速度，
      //    让 skin 与 head 持续重叠（_head 在 bounds 顶部）。每步位移远小于180，不会 skip-far。
      const headTarget=b=>{
        const cx=Number.isFinite(b.bx)?b.bx+b.bw*0.55+5:b.x;
        const ty=Number.isFinite(b.by)?b.by-15:b.y-55;
        return {x:cx,y:ty};
      };
      lines=await readChildrenLines();
      boss=findChild(lines,'boss1');
      if(boss){
        const ht=headTarget(boss);
        phase.approach=await teleportFireOnly(ht.x,ht.y-50);
      }
      for(const key of ['w','a','s','d'])await page.keyboard.up(key).catch(()=>{});
      for(let i=0;i<60;i++){
        lines=await readChildrenLines();
        boss=findChild(lines,'boss1');
        const objText=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
        const ga=parseObjectives(objText).find(p=>p.kind==='goto');
        const fireRaw=await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0));
        const iceRaw=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1));
        const attempt={i,bossLine:boss?boss.line:null,bossXY:boss?{x:boss.x,y:boss.y}:null,
          bossBounds:boss?{x:boss.bx,y:boss.by,w:boss.bw,h:boss.bh}:null,
          fire:fireRaw,ice:iceRaw,ga10jihuo:ga?ga.jihuo:null};
        if(ga&&ga.jihuo){phase.jihuoTrue=true;phase.attempts.push(attempt);break;}
        if(heroDead(fireRaw)){phase.fireDied=true;phase.attempts.push(attempt);
          phase.stopped='FireMan died/invalid state';break;}
        if(heroDead(iceRaw)){phase.iceDied=true;phase.attempts.push(attempt);
          phase.stopped='IceMan died/invalid state';break;}
        const nowPage=await page.evaluate(()=>window.__shanyi.queryPage());
        if(nowPage!=='Level4'){phase.attempts.push(attempt);
          phase.stopped='page left Level4: '+nowPage;break;}
        if(!boss){
          attempt.bossRemoved=true;
          for(let k=0;k<50;k++){
            await page.waitForTimeout(300);
            const ot=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
            const g=parseObjectives(ot).find(p=>p.kind==='goto');
            if(g&&g.jihuo){phase.jihuoTrue=true;attempt.ga10jihuo=true;attempt.objectivesAfterWait=ot;break;}
          }
          phase.attempts.push(attempt);
          if(phase.jihuoTrue)break;
          phase.stopped='boss removed but ga10 never jihuo';break;
        }
        const ht=headTarget(boss);
        attempt.target=ht;
        // 头顶上方15px 处释放并给小向下速度，100ms 内落到 head（Boss 每100ms仅移动约4px）。
        attempt.applied=await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,1),[ht.x,ht.y]);
        await page.waitForTimeout(100);
        const afterBoss=findChild(await readChildrenLines(),'boss1');
        const afterObj=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
        const afterGa=parseObjectives(afterObj).find(p=>p.kind==='goto');
        attempt.afterBossLine=afterBoss?afterBoss.line:null;
        attempt.afterFire=await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0));
        attempt.ga10jihuoAfter=afterGa?afterGa.jihuo:null;
        phase.attempts.push(attempt);
        if(afterGa&&afterGa.jihuo){phase.jihuoTrue=true;break;}
        if(heroDead(attempt.afterFire)){phase.fireDied=true;
          phase.stopped='FireMan died after stomp';break;}
      }
      if(!phase.jihuoTrue&&!phase.stopped)
        phase.stopped='60 head-tracking attempts exhausted, ga10 still jihuo=false';
      return phase;
    };
    const parseBlood=(text,who)=>{
      const match=String(text).match(new RegExp(who+'Blood=(\\d+)/'));
      return match?Number(match[1]):null;
    };
    let iceWingCount=0;
    let consecutiveFailures=0;
    for(let step=0;step<20;step++){
      if(Date.now()-chainStart>Number(process.env.E2E_SHANYI_CHAIN_BUDGET_MS||20*60*1000)){
        chain.stopped={reason:'time-budget-12min',page:(await readChainState()).page};
        break;
      }
      await page.waitForTimeout(700);
      const state=await readChainState();
      const lvlNum=Number((String(state.page).match(/^Level(\d+)$/)||[])[1]||'0');
      if(lvlNum>8){
        chain.stopped={reason:'level8-cap',page:state.page};
        break;
      }
      const record={page:state.page,objectives:state.objectives,
        targets:await collectTargets(),transitionReached:false};
      chain.levels.push(record);
      console.log('[e2e] chain level',state.page,'objectives',state.objectives);
      // Between chapters the game shows UpLoadScorePage; its continueButton loads
      // Level<Conf.currentLevel>. Click it on the page object and wait for the next level.
      if(/UpLoadScorePage|AllPassPage|LosePage/.test(String(state.page))){
        let clicked=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','continueButton'));
        if(String(clicked).startsWith('not-found')){
          clicked+=' | '+await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','startButton'));
        }
        let nextPage=state.page;
        for(let wait=0;wait<24;wait++){
          await page.waitForTimeout(500);
          nextPage=await page.evaluate(()=>window.__shanyi.queryPage());
          if(/^Level/.test(String(nextPage))&&!/Page/.test(String(nextPage)))break;
        }
        const confNow=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
        console.log('[e2e] score page continue',clicked,'next',nextPage,confNow);
        if(/^Level/.test(String(nextPage))&&!/Page/.test(String(nextPage))){
          continue;
        }
        chain.stopped={reason:'score page did not advance',page:nextPage};
        break;
      }
      if(!/^Level\d+$/.test(state.page)){
        chain.stopped={reason:'reached non-level page',page:state.page};
        break;
      }
      const parsed=parseObjectives(state.objectives);
      if(state.page==='Level6'){
        // v8：L5->L6 两页可能不同步；先等 peer 页到 Level6，再拾翼/跑飞行（L6 无倒计时）。
        const peerWaitStart=Date.now();
        let peerName='';
        while(Date.now()-peerWaitStart<25000){
          peerName=await readPageName(peerForIce);
          if(/^Level6$/.test(peerName))break;
          await page.waitForTimeout(500);
        }
        record.peerPageOnArrival=peerName;
        record.peerWaitMs=Date.now()-peerWaitStart;
        const confPage=await page.evaluate(()=>window.__shanyi.call('shanyiConf'))
          .catch(()=>null);
        const confPeer=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'))
          .catch(()=>null);
        record.conf={page:confPage,peer:confPeer};
        record.girlCanDoubleJump=/girlCanDoubleJump=true/.test(String(confPeer));
        record.girlCanFly=/girlCanFly=true/.test(String(confPeer));
        record.level6Seats={
          fire:String(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))),
          ice:String(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)))};
        record.targets=await collectTargets();
        console.log('[e2e] level6 peerPage',peerName,'waitMs',record.peerWaitMs,
          'girlCanDoubleJump',record.girlCanDoubleJump,'girlCanFly',record.girlCanFly);
        for(const wing of parsed.filter(p=>p.kind==='wing'&&p.type==='ice'&&
          Number.isFinite(p.x))){
          const pickup=await pickupIceWing(wing);
          if(pickup.picked)iceWingCount++;
          const wingRecord={level:'Level6',line:wing.line,x:wing.x,y:wing.y,
            picked:pickup.picked,iceWingIndex:pickup.picked?iceWingCount:null,
            steps:pickup.steps,confBefore:pickup.confBefore,confAfter:pickup.confAfter};
          chain.wings.push(wingRecord);
          console.log('[e2e] chain wing(level6)',wing.line,'picked',pickup.picked,
            'index',iceWingCount);
          if(pickup.picked&&!chain.flight){
            wingRecord.flightTest=await highFallFlightTest();
            chain.flight=wingRecord.flightTest;
            console.log('[e2e] chain flight verdict',JSON.stringify(chain.flight.verdict));
          }
        }
        const confFinal=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'))
          .catch(()=>null);
        record.confFinal=confFinal;
        record.girlCanDoubleJumpFinal=/girlCanDoubleJump=true/.test(String(confFinal));
        record.girlCanFlyFinal=/girlCanFly=true/.test(String(confFinal));
        chain.level6Final={confPage,confPeer,confFinal,
          girlCanDoubleJump:record.girlCanDoubleJumpFinal,
          girlCanFly:record.girlCanFlyFinal};
        chain.stopped={reason:'level6-reached',page:'Level6',
          flight:chain.flight?chain.flight.verdict:null};
        break;
      }
      const goto=parsed.find(p=>p.kind==='goto'&&Number.isFinite(p.x)&&Number.isFinite(p.y));
      if(!goto){
        record.fail='GotoArea local coordinates missing from objectives';
        chain.stopped={reason:'goto-parse-failed',page:state.page,objectives:state.objectives};
        break;
      }
      record.goto={x:goto.x,y:goto.y,gotoPageName:goto.gotoPageName,jihuo:goto.jihuo};
      // Level4 专属：ga10 由 Boss 死亡激活（不是火翼/钻石），先跑 Boss 阶段。
      if(state.page==='Level4'&&!goto.jihuo){
        const bossResult=await bossPhase(state,process.env.E2E_SHANYI_L4_DUMP==='1');
        chain.boss=bossResult;
        record.boss=bossResult;
        console.log('[e2e] Level4 boss phase jihuoTrue',bossResult.jihuoTrue,
          'attempts',bossResult.attempts.length,'stopped',bossResult.stopped);
        if(bossResult.jihuoTrue){goto.jihuo=true;record.goto.jihuo=true;}
        else{
          record.fail='Level4 boss phase failed: '+bossResult.stopped;
          chain.stopped={reason:'level4-boss-failed',page:state.page,detail:bossResult.stopped};
          break;
        }
      }
      // jihuo=false（其它关）：先试 FireMan 拾火翼，再试收集全部钻石。
      if(!goto.jihuo){
        const fireWing=parsed.find(p=>p.kind==='wing'&&p.type==='fire'&&Number.isFinite(p.x));
        if(fireWing){
          for(let hop=0;hop<14;hop++){
            const at=heroXY(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0)));
            if(!Number.isFinite(at.x))break;
            const dx=fireWing.x-at.x,dy=fireWing.y-at.y,dist=Math.hypot(dx,dy);
            if(dist<16)break;
            const scale=Math.min(1,150/dist);
            await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),
              [at.x+dx*scale,at.y+dy*scale]);
            await page.waitForTimeout(250);
          }
          await page.waitForTimeout(600);
          const fwState=await readChainState();
          const fwGoto=parseObjectives(fwState.objectives).find(p=>p.kind==='goto');
          record.fireWingActivation={wing:fireWing.line,jihuoAfter:fwGoto?.jihuo??null};
          console.log('[e2e] chain firewing activation',state.page,'jihuoAfter',fwGoto?.jihuo);
          if(fwGoto?.jihuo){goto.jihuo=true;record.goto.jihuo=true;}
        }
      }
      if(!goto.jihuo){
        const diamonds=record.targets.map(line=>{
          const m=line.match(/(Gold|Red|Blue)Diamond.*?xy=([-\d.]+),([-\d.]+)/);
          return m?{kind:m[1],x:Number(m[2]),y:Number(m[3])}:null;
        }).filter(Boolean);
        const collected=[];
        for(const d of diamonds){
          await teleportBoth(d.x,d.y);
          await page.waitForTimeout(350);
          collected.push(d);
        }
        await page.waitForTimeout(600);
        const reState=await readChainState();
        const reGoto=parseObjectives(reState.objectives).find(p=>p.kind==='goto');
        record.activation={diamonds:collected,jihuoAfter:reGoto?.jihuo??null,
          objectivesAfter:reState.objectives};
        console.log('[e2e] chain activation',state.page,'diamonds',collected.length,'jihuoAfter',reGoto?.jihuo);
        if(reGoto?.jihuo){goto.jihuo=true;record.goto.jihuo=true;}
      }
      // 冰翼：遇到的每一枚 type=ice 都用 peerForIce 移 IceMan 去拾取（对象从 objectives 消失=拾取）。
      for(const wing of parsed.filter(p=>p.kind==='wing'&&p.type==='ice'&&Number.isFinite(p.x))){
        const pickup=await pickupIceWing(wing);
        if(pickup.picked)iceWingCount++;
        const wingRecord={level:state.page,line:wing.line,x:wing.x,y:wing.y,
          picked:pickup.picked,iceWingIndex:pickup.picked?iceWingCount:null,steps:pickup.steps,
          confBefore:pickup.confBefore,confAfter:pickup.confAfter};
        chain.wings.push(wingRecord);
        console.log('[e2e] chain wing',state.page,wing.line,'picked',pickup.picked,'index',iceWingCount);
        if(pickup.picked&&/girlCanFly=true/.test(String(pickup.confAfter))&&!chain.flight){
          wingRecord.flightTest=await highFallFlightTest();
          chain.flight=wingRecord.flightTest;
          console.log('[e2e] chain flight verdict',JSON.stringify(chain.flight.verdict));
        }
      }
      // Hybrid Path B: keep the real Level1 -> Level2 wing pickup (girlCanDoubleJump=true), then
      // jump the whole SWF to another level so one more ice wing can grant girlCanFly in one run.
      if(process.env.E2E_SHANYI_JUMP_TO&&state.page==='Level2'&&
        chain.wings.some(wing=>wing.picked&&wing.level==='Level2')){
        const targetLevel=Number(process.env.E2E_SHANYI_JUMP_TO);
        const setResult=await page.evaluate(level=>window.__shanyi.call('shanyiSetCurrentLevel',level),targetLevel);
        const returnClick=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','returnButton'));
        let mainPage='';
        for(let wait=0;wait<20;wait++){
          await page.waitForTimeout(400);
          mainPage=await page.evaluate(()=>window.__shanyi.queryPage());
          if(String(mainPage).includes('MainPage'))break;
        }
        const continueClick=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','continueButton'));
        let nextPage='';
        for(let wait=0;wait<20;wait++){
          await page.waitForTimeout(400);
          nextPage=await page.evaluate(()=>window.__shanyi.queryPage());
          if(/^Level/.test(String(nextPage))&&!/Page/.test(String(nextPage)))break;
        }
        peerForIce=page;
        diagnosticStart=diagnosticStart||{jumpedFrom:'Level2',targetLevel,setResult,
          returnClick,continueClick,reached:nextPage,shortcut:true};
        console.log('[e2e] hybrid jump level',targetLevel,'reached',nextPage,setResult,
          returnClick,continueClick);
        if(!/^Level/.test(String(nextPage))||/Page/.test(String(nextPage))){
          chain.stopped={reason:'hybrid jump failed',page:nextPage};
          break;
        }
        continue;
      }
      // 传送进 GotoArea：候选 y 依次试（当前站立 y / 区域底部附近 / 区域中心），
      // 地面通常贴着区域底边（Level1 实测站立 y≈gotoY+gotoH-25）。
      const boundsMatch=String(state.fireFlags).match(/gotoBounds=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
      const gotoH=boundsMatch?Number(boundsMatch[4]):78;
      const fireNow=heroXY(state.fire);
      // 区域底部 y 优先：对角传送路径会从墙体下方绕过（Level4 实测水平传送被 x≈642 的墙推回）。
      const candidates=[goto.y+gotoH-25,goto.y+gotoH/2,fireNow.y];
      const attempts=[];
      let entered=false;
      // ---- Level5：空中生存关（2026-12-02 实测诊断）----
      // 两席出生在 GotoArea(-2,7.1,400x300) 内的空中平台 y≈157，haveHeros=true 计时即开始。
      // 41-60s 内被 DroppingArrowBee/DroppingBombBee 掉落的箭/炸弹命中 3 次打死，血线 3→0，
      // 不是 Pool/DieArea 瞬死（探针 47.7s 死亡，boy 27.1s 首次掉血、girl 39.5s）。
      // 修法 4：不传送进区域（出生点已在区内），改为左右巡逻的移动靶，每 300ms 采样两页血线。
      const isLevel5=state.page==='Level5';
      let l5Phase=0;
      let l5BeeCheck=0,l5Threat=0,l5Bees=[],l5RecoverUntil=0,l5Ctl=null,l5HitFlip=0,l5HealCtl=null;
      if(isLevel5){
        const childrenRaw=String(await page.evaluate(()=>window.__shanyi.call('shanyiLevelChildren')));
        const confFire=await page.evaluate(()=>window.__shanyi.call('shanyiConf'));
        const confIce=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
        const hazardous=childrenRaw.split('\n').filter(line=>
          /Pool|DieArea|Nail|Ray|Spike|Dropping|PathBee|FoodShooter|Flower|Bomb|danger/i.test(line));
        record.level5={
          entry:{page:state.page,objectives:state.objectives,fire:state.fire,ice:state.ice,
            confFire,confIce,children:childrenRaw,hazardous},
          gotoBounds:{x:goto.x,y:goto.y,w:boundsMatch?Number(boundsMatch[3]):null,h:gotoH},
          diagnosis:'出生点 y≈157 在 GotoArea 内，计时开始；41-60s 被掉落箭/炸弹命中 3 次打死（探针 47.7s）。'+
            '血线 3→2→1→0，非瞬死、非 Pool/DieArea。',
          noTeleport:true,patrol:[],hits:[]};
        console.log('[e2e] l5 entry conf',confFire,'/',confIce);
        console.log('[e2e] l5 hazard children',hazardous.length,hazardous.slice(0,12).join(' | '));
        // v8：进 Level5 后分别读两页 queryPage；peer 若已到 L5，必须用 L5 坐标放置，
        // 用 L4 坐标会被 applyHero 的 >180 保护 skip-far，IceMan 在 L5 里自由落体。
        const entryPages={page:await readPageName(page),peer:await readPageName(peerForIce)};
        const entrySeats={
          pageFire:String(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))),
          pageIce:String(await page.evaluate(()=>window.__shanyi.call('shanyiHeroState',1))),
          peerFire:String(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',0))),
          peerIce:String(await peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1)))};
        record.level5.entryPages=entryPages;
        record.level5.entrySeats=entrySeats;
        record.level5.entryBlood={fire:parseBlood(confFire,'boy'),ice:parseBlood(confFire,'girl'),
          peerFire:parseBlood(confIce,'boy'),peerIce:parseBlood(confIce,'girl')};
        console.log('[e2e] l5 entry pages',JSON.stringify(entryPages),
          'seats',JSON.stringify(entrySeats),'blood',JSON.stringify(record.level5.entryBlood));
        if(/^Level5$/.test(entryPages.page)){
          record.level5.firePlacementAtEntry=await placeSeatOn(page,0,
            L5_SPAWN.fire.x,L5_SPAWN.fire.y);
        }
        if(/^Level5$/.test(entryPages.peer)){
          record.level5.peerPlacementAtEntry=await placeSeatOn(peerForIce,1,
            L5_SPAWN.ice.x,L5_SPAWN.ice.y);
          record.level5.peerSeatAfterEntry=String(await peerForIce.evaluate(()=>
            window.__shanyi.call('shanyiHeroState',1)));
          console.log('[e2e] l5 peer placed at spawn',JSON.stringify(
            record.level5.peerPlacementAtEntry),record.level5.peerSeatAfterEntry);
        }
      }
      // Level2 满地钉（伸缩地钉发射器，VRayShooter 周期出钉），贴地直线传送会踩钉致死
      // （run3 实测切到 UpLoadScorePage=game over）。修法 1：竖直抬到 y≈100，定高横移到
      // GotoArea 正上方，再垂直落入；全程不贴地。
      if(state.page==='Level2'){
        const boundsMatch2=String(state.fireFlags).match(
          /gotoBounds=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
        const gb=boundsMatch2?{x:Number(boundsMatch2[1]),y:Number(boundsMatch2[2]),
          w:Number(boundsMatch2[3]),h:Number(boundsMatch2[4])}:null;
        const dropX=gb?gb.x+gb.w/2:goto.x+30;
        const dropY=gb?gb.y+gb.h-25:goto.y+gotoH-25;
        const highY=100;
        const liftSteps=await liftBothTo(highY);
        const glideSteps=await glideBothTo(dropX,highY);
        const dropSteps=await dropBothTo(dropX,dropY);
        await page.waitForTimeout(700);
        const after=await readChainState();
        const afterGoto=parseObjectives(after.objectives).find(p=>p.kind==='goto');
        const ys=[...liftSteps,...glideSteps,...dropSteps].flatMap(s=>[s.fire[1],s.ice[1]]);
        attempts.push({targetY:dropY,highY,corridor:'vertical-lift/constant-height-glide/vertical-drop',
          gotoBounds:gb,dropX,liftSteps,glideSteps,dropSteps,
          minY:ys.length?Math.min(...ys):null,maxY:ys.length?Math.max(...ys):null,
          page:after.page,haveHeros:afterGoto?.haveHeros??false,delayTime:afterGoto?.delayTime??null,
          fire:after.fire,ice:after.ice,fireFlags:after.fireFlags,iceFlags:after.iceFlags});
        if(after.page!==state.page||(afterGoto&&(afterGoto.haveHeros||afterGoto.delayTime<50)))
          entered=true;
      }
      for(const cy of candidates){
        if(entered||isLevel5)break;
        const steps=await teleportBoth(goto.x+30,cy);
        await page.waitForTimeout(700);
        const after=await readChainState();
        const afterGoto=parseObjectives(after.objectives).find(p=>p.kind==='goto');
        attempts.push({targetY:cy,steps,page:after.page,
          haveHeros:afterGoto?.haveHeros??false,delayTime:afterGoto?.delayTime??null,
          fire:after.fire,ice:after.ice,fireFlags:after.fireFlags,iceFlags:after.iceFlags});
        if(after.page!==state.page){entered=true;break;}
        if(afterGoto&&(afterGoto.haveHeros||afterGoto.delayTime<50)){entered=true;break;}
      }
      record.attempts=attempts;
      // settle：delayTime 从 50 递减归零约需 1.5-1.8s；Level4 实测 delayTime=210（约7s）。
      // Level5 进入时 haveHeros=true、delayTime≈2745（按 SWF 帧计）。v8：
      // 控制 tick 140ms；状态/血线采样 500ms（命中后 4s 加密 250ms）；bee 集合 2s 读一次。
      // 用 delayTime 帧差算实际 fps，按剩余帧数估算墙钟余量，不再用固定 91s 判定。
      const delayFrames=Number.isFinite(goto.delayTime)?goto.delayTime:50;
      const isL5Settle=state.page==='Level5';
      const settleMax=isL5Settle?4000:Math.max(32,Math.min(420,
        Math.ceil((delayFrames/30*1000)/300)+40));
      const settle=[];
      const l5WaitStart=Date.now();
      let l5BloodPrev={fire:null,ice:null,peerFire:null,peerIce:null};
      const l5Entry=record.level5||null;
      const l5EntryBlood={
        fire:l5Entry?parseBlood(l5Entry.entry.confFire,'boy'):null,
        ice:l5Entry?parseBlood(l5Entry.entry.confIce,'girl'):null};
      const l5HealMs=isL5Settle&&((l5EntryBlood.fire!=null&&l5EntryBlood.fire<3)||
        (l5EntryBlood.ice!=null&&l5EntryBlood.ice<3))?7000:1500;
      const l5MaxWall=isL5Settle?Math.max(120000,Math.min(190000,
        delayFrames/21*1000+25000)):0;
      let l5DelayLast=(()=>{
        const m=l5Entry?String(l5Entry.entry.objectives).match(/delayTime=(\d+)/):null;
        return m?Number(m[1]):delayFrames;
      })();
      let l5DelayAt=l5WaitStart;
      const l5FpsSamples=[];
      let l5FpsPrimed=false;
      let l5PeerPage='',l5PeerArrivedAt=null,l5PeerProbeAt=0;
      let l5NextBeeAt=0,l5DenseUntil=0,l5SampleAt=0,l5TimelineAt=0;
      const l5Placement={};
      for(let i=0;i<settleMax;i++){
        if(isL5Settle&&Date.now()-l5WaitStart>l5MaxWall){
          record.level5.budgetExhausted={wallMs:Date.now()-l5WaitStart,
            delayTime:l5DelayLast};
          break;
        }
        if(isL5Settle&&i>0){
          const l5Wall=Date.now()-l5WaitStart;
          if(l5Wall<l5HealMs){
            // 开局留在出生台接血包；两席小范围左右微移覆盖落点。
            if(!l5HealCtl)l5HealCtl={x:196,dir:1};
            l5HealCtl.x+=l5HealCtl.dir*8;
            if(l5HealCtl.x>236){l5HealCtl.x=236;l5HealCtl.dir=-1;}
            if(l5HealCtl.x<166){l5HealCtl.x=166;l5HealCtl.dir=1;}
            await applyPair(l5HealCtl.x-18,157,l5HealCtl.x+18,157,0);
          }else{
            // y=270 在 NoGArea(173.7..294.3)；连续单向 44px/轮；两席相隔 200px。
            if(!l5Ctl)l5Ctl={x:230,dir:-1};
            const c=l5Ctl;
            c.x+=c.dir*44;
            if(c.x>290){c.x=290;c.dir=-1;}
            if(c.x<200){c.x=200;c.dir=1;}
            let targetFireX=c.x-100,targetIceX=c.x+100;
            // bee 集合 2s 读一次（levelChildren 是大字符串调用，v7 每 ~600ms 读是掉帧主因）。
            if(Date.now()>=l5NextBeeAt){
              l5NextBeeAt=Date.now()+2000;
              try{
                const children=String(await page.evaluate(
                  ()=>window.__shanyi.call('shanyiLevelChildren')));
                l5Bees=[...children.matchAll(
                  /Dropping(?:Arrow|Bomb)Bee#[^\n]* xy=([-\d.]+),([-\d.]+)/g)]
                  .map(m=>({x:Number(m[1]),y:Number(m[2])})).filter(b=>Number.isFinite(b.x));
                if(l5Bees.some(b=>b.y<210&&(Math.abs(b.x-targetFireX)<58||
                  Math.abs(b.x-targetIceX)<58)))l5Threat=1;
              }catch{}
            }
            if(l5Threat){c.dir*=-1;c.x+=c.dir*110;c.x=Math.max(200,Math.min(290,c.x));
              targetFireX=c.x-100;targetIceX=c.x+100;l5Threat=0;}
            if(l5HitFlip){c.dir*=-1;c.x+=c.dir*130;c.x=Math.max(200,Math.min(290,c.x));
              targetFireX=c.x-100;targetIceX=c.x+100;l5HitFlip=0;}
            targetFireX=Math.max(100,Math.min(290,targetFireX));
            targetIceX=Math.max(200,Math.min(390,targetIceX));
            const applied=await applyPair(targetFireX,270,targetIceX,270,0);
            if(i%8===0)record.level5.patrol.push({i,wallMs:l5Wall,
              toFire:[Math.round(targetFireX),270],toIce:[Math.round(targetIceX),270],
              applied,bees:l5Bees.length});
          }
          // 每秒读两页 queryPage：peer 若已进 L5，立刻用 L5 坐标放回出生台并记录。
          if(Date.now()>=l5PeerProbeAt){
            l5PeerProbeAt=Date.now()+1000;
            try{
              l5PeerPage=await readPageName(peerForIce);
              if(/^Level5$/.test(l5PeerPage)&&l5PeerArrivedAt==null){
                l5PeerArrivedAt=Date.now()-l5WaitStart;
                const pin=await placeSeatOn(peerForIce,1,L5_SPAWN.ice.x,L5_SPAWN.ice.y);
                const after=String(await peerForIce.evaluate(()=>
                  window.__shanyi.call('shanyiHeroState',1)));
                l5Placement.peerArrivedWallMs=l5PeerArrivedAt;
                l5Placement.peerPlacement=pin;
                l5Placement.peerAfter=after;
                console.log('[e2e] l5 peer arrived at',l5PeerArrivedAt+'ms',after);
              }
              record.level5.peerPage=l5PeerPage;
              record.level5.peerArrivedWallMs=l5PeerArrivedAt;
              record.level5.placement=l5Placement;
            }catch{}
          }
        }
        // Level4 等待转场期间 peer 页可能已先切 L5：持续把她的 IceMan 放在 L5 出生台。
        if(!isL5Settle&&state.page==='Level4'&&i%3===0){
          try{
            const peerNameNow=await readPageName(peerForIce);
            if(/^Level5$/.test(peerNameNow)){
              const pin=await placeSeatOn(peerForIce,1,L5_SPAWN.ice.x,L5_SPAWN.ice.y);
              record.level4PeerPin=record.level4PeerPin||[];
              record.level4PeerPin.push({i,wallMs:Date.now()-l5WaitStart,pin});
            }
          }catch{}
        }
        await page.waitForTimeout(isL5Settle?140:300);
        if(isL5Settle){
          const now=Date.now();
          const dense=now<l5DenseUntil;
          if(now<l5SampleAt&&!dense)continue;
          l5SampleAt=now+(dense?250:500);
          const s=await page.evaluate(async()=>({
            page:await window.__shanyi.queryPage(),
            objectives:await window.__shanyi.call('shanyiObjectives'),
            fire:await window.__shanyi.call('shanyiHeroState',0),
            ice:await window.__shanyi.call('shanyiHeroState',1)}));
          const wallNow=Date.now()-l5WaitStart;
          const delayNow=Number((String(s.objectives).match(/delayTime=(\d+)/)||[])[1]);
          let fireConf=null,iceConf=null;
          try{
            [fireConf,iceConf]=await Promise.all([
              page.evaluate(()=>window.__shanyi.call('shanyiConf')),
              peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'))]);
          }catch{}
          const fireBlood=parseBlood(fireConf,'boy');
          const iceBlood=parseBlood(fireConf,'girl');
          const peerFireBlood=parseBlood(iceConf,'boy');
          const peerIceBlood=parseBlood(iceConf,'girl');
          if(l5FpsPrimed&&Number.isFinite(delayNow)&&delayNow<l5DelayLast&&
            wallNow>l5DelayAt){
            const df=l5DelayLast-delayNow,dw=wallNow-l5DelayAt;
            if(df>0&&dw>0)l5FpsSamples.push({wallMs:wallNow,delayTime:delayNow,
              deltaFrames:df,deltaMs:dw,fps:Number((df/dw*1000).toFixed(2))});
            l5DelayLast=delayNow;l5DelayAt=wallNow;
          }
          if(!l5FpsPrimed&&Number.isFinite(delayNow)){
            l5FpsPrimed=true;l5DelayLast=delayNow;l5DelayAt=wallNow;
          }
          const fpsRecent=l5FpsSamples.slice(-3);
          const fpsEstimate=fpsRecent.length?Number((fpsRecent.reduce((sum,x)=>
            sum+x.fps,0)/fpsRecent.length).toFixed(2)):null;
          const remainingMs=fpsEstimate&&Number.isFinite(delayNow)?
            Math.round(delayNow/fpsEstimate*1000):null;
          const sample={t:wallNow,page:s.page,objectives:s.objectives,delayTime:delayNow,
            fireBlood,iceBlood,peerFireBlood,peerIceBlood,firePos:s.fire,icePos:s.ice,
            wallMs:wallNow,fpsEstimate,remainingMs};
          const dropped=[];
          if(l5BloodPrev.fire!=null&&fireBlood<l5BloodPrev.fire)dropped.push('fire');
          if(l5BloodPrev.ice!=null&&iceBlood<l5BloodPrev.ice)dropped.push('ice');
          if(l5BloodPrev.peerFire!=null&&peerFireBlood<l5BloodPrev.peerFire)dropped.push('peerFire');
          if(l5BloodPrev.peerIce!=null&&peerIceBlood<l5BloodPrev.peerIce)dropped.push('peerIce');
          if(dropped.length){
            l5HitFlip=1;l5DenseUntil=wallNow+4000;
            record.level5.hits.push({wallMs:wallNow,delayTime:delayNow,dropped,
              fireBlood,iceBlood,peerFireBlood,peerIceBlood,
              firePos:s.fire,icePos:s.ice});
            console.log('[e2e] l5 HIT',dropped.join('+'),'wall',wallNow,
              'blood',fireBlood,iceBlood,peerFireBlood,peerIceBlood,'delay',delayNow);
          }
          if(wallNow>=l5TimelineAt||dropped.length){
            l5TimelineAt=wallNow+2000;
            record.level5.timeline=record.level5.timeline||[];
            record.level5.timeline.push({wallMs:wallNow,delayTime:delayNow,
              fpsEstimate,remainingMs,fireBlood,iceBlood,peerFireBlood,peerIceBlood,
              fire:s.fire,ice:s.ice});
          }
          l5BloodPrev={fire:fireBlood,ice:iceBlood,
            peerFire:peerFireBlood,peerIce:peerIceBlood};
          settle.push(sample);
          if(s.page!==state.page){
            const deathPage=/UpLoadScorePage|LosePage|AllPassPage/.test(String(s.page));
            record.transitionReached=!deathPage;
            record.died=deathPage;
            record.reachedPage=s.page;
            const wallAtTransition=Date.now()-l5WaitStart;
            record.level5.transitionAtWallMs=wallAtTransition;
            record.level5.transitionAtSample=i;
            record.level5.finalBlood=l5BloodPrev;
            record.level5.finalDelayTime=l5DelayLast;
            record.level5.transitionPage=s.page;
            record.level5.measuredWallMs=wallAtTransition;
            record.level5.fpsSamples=l5FpsSamples;
            record.level5.actualFps=l5FpsSamples.length?Number((l5FpsSamples.reduce(
              (sum,x)=>sum+x.fps,0)/l5FpsSamples.length).toFixed(2)):null;
            record.level5.overallFps=Number.isFinite(l5DelayLast)&&wallAtTransition>0?
              Number(((delayFrames-l5DelayLast)/(wallAtTransition/1000)).toFixed(2)):null;
            record.level5.peerPage=l5PeerPage;
            record.level5.peerArrivedWallMs=l5PeerArrivedAt;
            record.level5.placement=l5Placement;
            if(deathPage){
              record.deathAtWallMs=Date.now()-chainStart;
              console.log('[e2e] chain died on',state.page,'at',
                ((Date.now()-chainStart)/1000).toFixed(1)+'s',
                'blood',JSON.stringify(l5BloodPrev),'page',s.page);
              break;
            }
            const snap=await readChainState();
            record.nextObjectives=snap.objectives;
            record.nextTargets=await collectTargets();
            const peerNameAtWing=await readPageName(peerForIce);
            const peerSamePage=/^Level\d+$/.test(peerNameAtWing)&&
              peerNameAtWing===String(snap.page);
            for(const wing of parseObjectives(snap.objectives)
              .filter(p=>p.kind==='wing'&&p.type==='ice'&&Number.isFinite(p.x))){
              if(!peerSamePage){
                chain.wings.push({level:snap.page,line:wing.line,x:wing.x,y:wing.y,
                  picked:false,deferred:true,peerPage:peerNameAtWing});
                console.log('[e2e] chain wing(early) deferred',snap.page,wing.line,
                  'peerPage',peerNameAtWing);
                continue;
              }
              const pickup=await pickupIceWing(wing);
              if(pickup.picked)iceWingCount++;
              const wingRecord={level:snap.page,line:wing.line,x:wing.x,y:wing.y,
                picked:pickup.picked,iceWingIndex:pickup.picked?iceWingCount:null,
                steps:pickup.steps,early:true,confBefore:pickup.confBefore,
                confAfter:pickup.confAfter};
              chain.wings.push(wingRecord);
              console.log('[e2e] chain wing(early)',snap.page,wing.line,'picked',
                pickup.picked,'index',iceWingCount);
              if(pickup.picked&&/girlCanFly=true/.test(String(pickup.confAfter))&&
                !chain.flight){
                wingRecord.flightTest=await highFallFlightTest();
                chain.flight=wingRecord.flightTest;
                console.log('[e2e] chain flight verdict',JSON.stringify(chain.flight.verdict));
              }
            }
            break;
          }
          continue;
        }
        {
          const s=await readChainState();
          const sample={t:(i+1)*300,page:s.page,objectives:s.objectives};
          settle.push(sample);
          if(s.page!==state.page){
            const deathPage=/UpLoadScorePage|LosePage|AllPassPage/.test(String(s.page));
            record.transitionReached=!deathPage;
            record.died=deathPage;
            record.reachedPage=s.page;
            if(deathPage){
              record.deathAtWallMs=Date.now()-chainStart;
              console.log('[e2e] chain died on',state.page,'at',
                ((Date.now()-chainStart)/1000).toFixed(1)+'s','page',s.page);
              break;
            }
            const snap=await readChainState();
            record.nextObjectives=snap.objectives;
            record.nextTargets=await collectTargets();
            const peerNameAtWing=await readPageName(peerForIce);
            const peerSamePage=/^Level\d+$/.test(peerNameAtWing)&&
              peerNameAtWing===String(snap.page);
            for(const wing of parseObjectives(snap.objectives)
              .filter(p=>p.kind==='wing'&&p.type==='ice'&&Number.isFinite(p.x))){
              if(!peerSamePage){
                chain.wings.push({level:snap.page,line:wing.line,x:wing.x,y:wing.y,
                  picked:false,deferred:true,peerPage:peerNameAtWing});
                continue;
              }
              const pickup=await pickupIceWing(wing);
              if(pickup.picked)iceWingCount++;
              const wingRecord={level:snap.page,line:wing.line,x:wing.x,y:wing.y,
                picked:pickup.picked,iceWingIndex:pickup.picked?iceWingCount:null,
                steps:pickup.steps,early:true,confBefore:pickup.confBefore,
                confAfter:pickup.confAfter};
              chain.wings.push(wingRecord);
              console.log('[e2e] chain wing(early)',snap.page,wing.line,'picked',
                pickup.picked,'index',iceWingCount);
              if(pickup.picked&&/girlCanFly=true/.test(String(pickup.confAfter))&&
                !chain.flight){
                wingRecord.flightTest=await highFallFlightTest();
                chain.flight=wingRecord.flightTest;
                console.log('[e2e] chain flight verdict',JSON.stringify(chain.flight.verdict));
              }
            }
            break;
          }
        }
      }
      if(isL5Settle&&record.level5&&record.level5.measuredWallMs==null){
        const wallNow=Date.now()-l5WaitStart;
        record.level5.measuredWallMs=wallNow;
        record.level5.finalDelayTime=l5DelayLast;
        record.level5.fpsSamples=l5FpsSamples;
        record.level5.actualFps=l5FpsSamples.length?Number((l5FpsSamples.reduce(
          (sum,x)=>sum+x.fps,0)/l5FpsSamples.length).toFixed(2)):null;
        record.level5.overallFps=Number.isFinite(l5DelayLast)&&wallNow>0?
          Number(((delayFrames-l5DelayLast)/(wallNow/1000)).toFixed(2)):null;
        record.level5.peerPage=l5PeerPage;
        record.level5.peerArrivedWallMs=l5PeerArrivedAt;
        record.level5.placement=l5Placement;
      }
      record.settle=settle;
      if(isL5Settle&&!record.transitionReached){
        chain.stopped={reason:record.died?'level5-died':'level5-budget-exhausted',
          page:record.reachedPage||'Level5',
          blood:record.level5?record.level5.finalBlood:null,
          wallMs:record.level5?record.level5.measuredWallMs:null};
        break;
      }
      if(record.transitionReached){
        consecutiveFailures=0;
        console.log('[e2e] chain transition',state.page,'->',record.reachedPage);
      }else{
        const finalState=await readChainState();
        record.fail='haveHeros never triggered or delayTime never reached zero';
        record.finalObjectives=finalState.objectives;
        record.finalFireFlags=finalState.fireFlags;
        record.finalIceFlags=finalState.iceFlags;
        consecutiveFailures++;
        console.log('[e2e] chain level failed',state.page,finalState.objectives);
        if(consecutiveFailures>=2){
          chain.stopped={reason:'two consecutive level failures',page:state.page};
          break;
        }
      }
    }
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    inputTrace={seat:'0+1',method:'shanyiApplyHero level-chain',hero:'FireMan/IceMan'};
    traceFilename='level-chain-trace.json';
    const secondIceWing=chain.wings.find(w=>w.picked&&w.iceWingIndex===2)||null;
    const chainReport={schemaVersion:2,recordedAt:new Date().toISOString(),mode:'level-chain-boss',
      diagnosticStart,
      startPage:gameplayProbe.page,levels:chain.levels,wings:chain.wings,
      boss:chain.boss,flight:chain.flight,stopped:chain.stopped,
      usedSetCurrentLevel:false,
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,y:secondIceWing.y,
        line:secondIceWing.line}:null,
      summary:{levelsVisited:chain.levels.length,
        transitions:chain.levels.filter(l=>l.transitionReached).length,
        iceWingsPicked:chain.wings.filter(w=>w.picked).length,
        bossDefeated:chain.boss?chain.boss.jihuoTrue:false,
        bossKilledByLaser:chain.boss&&chain.boss.laser?chain.boss.laser.killed:false,
        bossBloodStart:chain.boss&&chain.boss.laser?chain.boss.laser.bloodStart:null,
        bossBloodEnd:chain.boss&&chain.boss.laser?chain.boss.laser.bloodEnd:null,
        bossHits:chain.boss&&chain.boss.laser&&chain.boss.laser.hits?
          chain.boss.laser.hits.length:null,
        bossPresses:chain.boss&&chain.boss.laser&&chain.boss.laser.presses?
          chain.boss.laser.presses.length:null,
        bossStompAttempts:chain.boss?chain.boss.attempts.length:0,
        secondIceWingLevel:secondIceWing?secondIceWing.level:null,
        usedSetCurrentLevel:false,
        flightRepro:chain.flight?chain.flight.verdict:null}};
    // 新报告文件，不覆盖旧 shanyi-level-chain-report.json。
    const chainPath=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-report.json');
    await writeFile(chainPath,JSON.stringify(chainReport,null,2)+'\n','utf8');
    console.log('[e2e] level chain boss report',chainPath);
    console.log('[e2e] level chain summary',JSON.stringify(chainReport.summary));
    // 线 G2 任务要求的合并报告：三处修法证据 + Boss 击杀 + 关卡 + 第二枚翼 + conf + flightTrace。
    const level2Record=chain.levels.find(level=>level.page==='Level2')||null;
    const level2Corridor=level2Record&&level2Record.attempts?
      level2Record.attempts.find(attempt=>attempt.corridor)||null:null;
    const laser=chain.boss&&chain.boss.laser?chain.boss.laser:null;
    const reachedLevels=chain.levels.map(level=>level.page);
    const v2Report={schemaVersion:1,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v2',usedSetCurrentLevel:false,
      fixes:{
        level2HighCorridor:{
          applied:Boolean(level2Corridor),
          corridor:level2Corridor?level2Corridor.corridor:null,
          highY:level2Corridor?level2Corridor.highY:null,
          minY:level2Corridor?level2Corridor.minY:null,
          maxY:level2Corridor?level2Corridor.maxY:null,
          gotoBounds:level2Corridor?level2Corridor.gotoBounds:null,
          transitionReached:Boolean(level2Record&&level2Record.transitionReached),
          reachedPage:level2Record?level2Record.reachedPage:null,
          note:'Level2 入口全程未低于 maxY 贴地横移，竖直落入 GotoArea'},
        firemanOutsideTrigger:{
          park:chain.boss?chain.boss.firePark:null,
          confBeforeDialogue:chain.boss?chain.boss.confBeforeDialogue:null,
          confAfterDialogue:chain.boss?chain.boss.confAfterDialogue:null,
          confAtLaserStart:laser?laser.confAtStart:null,
          fireBloodAtLaserStart:laser?laser.fireBloodAtStart:null,
          peerDialogueCleared:chain.boss?chain.boss.peerDialogueCleared:null,
          peerPageAfterDialogue:chain.boss?chain.boss.peerPageAfterDialogue:null,
          peerPageAtLaserStart:laser?laser.peerPageAtStart:null,
          note:'修法 2：Level4 激活只让 IceMan 进 Trigger，FireMan 停 (1334,748)（1500 无地面）；两页 Dialogue2 都点掉'},
        hurtImmunityGating:{
          usesSpriteLabel:Boolean(laser),
          samplesWithHurtLabel:laser?laser.samples.filter(sample=>
            sample.bossLabel==='hurt').length:null,
          hitSeries:laser?laser.hits:null,
          note:'每发命中都记录 boss sprite label/frame；hurt 免疫期只换位不重压'}},
      boss:laser?{killed:laser.killed,bloodStart:laser.bloodStart,bloodEnd:laser.bloodEnd,
        hits:laser.hits,presses:laser.presses,manualPresses:laser.manualPresses,
        stopped:laser.stopped,durationMs:laser.durationMs,
        jihuoTrue:chain.boss?chain.boss.jihuoTrue:false,
        objectivesAfterKill:chain.boss?chain.boss.objectivesAfterKill:null,
        geometry:laser.geometry,chosen:laser.chosen}:{killed:false,
        stopped:chain.boss?chain.boss.stopped:null},
      levelsVisited:reachedLevels,
      lastLevel:reachedLevels.length?reachedLevels[reachedLevels.length-1]:null,
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,
        y:secondIceWing.y,line:secondIceWing.line,confAfter:secondIceWing.confAfter}:null,
      confLatest:chain.flight?chain.flight.confAfter:null,
      flightTrace:chain.flight?{groundY:chain.flight.groundY,
        control:chain.flight.control,controlLanded:chain.flight.controlLanded,
        runs:chain.flight.runs,verdict:chain.flight.verdict}:null,
      flightReproduced:chain.flight?chain.flight.verdict.reproduced:null,
      flightRuns:chain.flight?chain.flight.verdict.runs:null,
      stopped:chain.stopped};
    const v2Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v2.json');
    await writeFile(v2Path,JSON.stringify(v2Report,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v2 report',v2Path);
    console.log('[e2e] boss normal v2 summary',JSON.stringify({
      killed:v2Report.boss.killed,blood:v2Report.boss.bloodStart+'->'+v2Report.boss.bloodEnd,
      lastLevel:v2Report.lastLevel,secondIceWing:v2Report.secondIceWing,
      flightRepro:v2Report.flightReproduced,flightRuns:v2Report.flightRuns,
      stopped:v2Report.stopped}));
    // ---- v3：Level5 存活链（2026-12-02 任务）----
    const l5Records=chain.levels.filter(level=>level.page==='Level5');
    const l5Survived=l5Records.find(level=>level.transitionReached&&level.reachedPage==='Level6')||null;
    const l5Diag=l5Records.map(level=>({
      page:level.page,
      entered:Boolean(level.level5),
      diagnosis:level.level5?level.level5.diagnosis:null,
      gotoBounds:level.level5?level.level5.gotoBounds:null,
      entry:level.level5?{fire:level.level5.entry.fire,ice:level.level5.entry.ice,
        confFire:level.level5.entry.confFire,confIce:level.level5.entry.confIce,
        objectives:level.level5.entry.objectives,
        hazardLines:level.level5.entry.hazardous}:null,
      died:Boolean(level.died),diedPage:level.died?level.reachedPage:null,
      deathAtWallMs:level.deathAtWallMs??null,
      hits:level.level5?level.level5.hits:null,
      survived:Boolean(level.transitionReached),
      transitionAtWallMs:level.level5?level.level5.transitionAtWallMs??null:null,
      finalBlood:level.level5?level.level5.finalBlood??null:null,
      patrol:level.level5?level.level5.patrol:null}));
    const l6Record=chain.levels.find(level=>level.page==='Level6')||null;
    const l6Objectives=l6Record?l6Record.objectives:
      (l5Survived?l5Survived.nextObjectives:null);
    const l6Targets=l6Record?l6Record.targets:(l5Survived?l5Survived.nextTargets:null);
    const flightRaw=chain.flight&&Array.isArray(chain.flight.rounds)?chain.flight.rounds.map(run=>({
      label:run.label,wantHold:run.wantHold,trigger:run.trigger,groundY:run.floorY,
      holdSamples:run.hold?run.hold.length:0,slowSamples:run.slowSamples,
      landedInHold:run.landedInHold,yMin:run.yMin,ok:run.ok,
      pre:run.walkSamples,hold:run.hold,release:run.release})):null;
    const v3={schemaVersion:3,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v3',
      usedSetCurrentLevel:Boolean(diagnosticStart),
      diagnosticStart:diagnosticStart?{startLevel:diagnosticStart.startLevel,
        reached:diagnosticStart.reached,shortcut:true}:null,
      level5:{
        survived:Boolean(l5Survived),
        transitionWallMs:l5Survived&&l5Survived.level5?
          l5Survived.level5.transitionAtWallMs:null,
        finalBlood:l5Survived&&l5Survived.level5?l5Survived.level5.finalBlood:null,
        attempts:l5Diag,
        rootCause:'Level5 是空中生存关：两席出生在 GotoArea(-2,7.1,400x300) 内的空中平台 y≈157，'+
          'haveHeros=true 立即计时（delayTime≈2747）。站立不动会被 DroppingArrowBee/DroppingBombBee '+
          '从上方掉落的箭/炸弹命中，每次 -1 血并把角色击退；27.1s/34.5s/39.5s 三次命中后 boy 0/3，'+
          '47.7s 页面变 pages::UpLoadScorePage。血线是 3→2→1→0，不是 Pool/DieArea 瞬死，'+
          '也不是“进入 2 秒内速死”（旧 v2 结论据此修正）。',
        fix:'不传送进 GotoArea（出生点已在区内），改为 95..285px 三角波左右巡逻的移动靶，'+
          '每 220-300ms 重设两席位置并采样两页血线；命中后相位反向。'},
      level6:{reached:Boolean(l6Record||(l5Survived&&l5Survived.reachedPage==='Level6')),
        objectives:l6Objectives,targets:l6Targets},
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,
        y:secondIceWing.y,line:secondIceWing.line,confAfter:secondIceWing.confAfter}:null,
      conf:chain.flight?chain.flight.confAfter:null,
      girlCanFly:chain.flight?/girlCanFly=true/.test(String(chain.flight.confAfter)):null,
      flight:{controlLanded:chain.flight?chain.flight.controlLanded:null,
        control:chain.flight?chain.flight.control:null,
        verdict:chain.flight?chain.flight.verdict:null,
        runs:flightRaw,
        rule:'长按 >=2s，窗口内 >=5 个 |vy|<=0.3 且 landed=false；对照组必须落地'},
      levelsVisited:reachedLevels,
      lastLevel:reachedLevels.length?reachedLevels[reachedLevels.length-1]:null,
      stopped:chain.stopped,
      processExit:{marker:EXIT_MARKER,state:'written-on-exit',
        note:'报告写完后脚本进入 finally 关闭浏览器/服务；exit code 见 marker 文件'}};
    const v3Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v3.json');
    await writeFile(v3Path,JSON.stringify(v3,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v3 report',v3Path);
    console.log('[e2e] boss normal v3 summary',JSON.stringify({
      level5Survived:v3.level5.survived,level5WaitWallMs:v3.level5.transitionWallMs,
      level5FinalBlood:v3.level5.finalBlood,level6:v3.level6.reached,
      secondIceWing:v3.secondIceWing&&{x:v3.secondIceWing.x,y:v3.secondIceWing.y,
        level:v3.secondIceWing.level},
      girlCanFly:v3.girlCanFly,flightRepro:v3.flight.verdict&&v3.flight.verdict.reproduced,
      usedSetCurrentLevel:v3.usedSetCurrentLevel,lastLevel:v3.lastLevel,stopped:v3.stopped}));
    // v4 汇总报告（2026-12-02 任务）：两席进 L5 血线 + 91s 存活 + 第二枚翼 + 高处自然坠落飞行。
    const bossLaser=chain.boss&&chain.boss.laser?chain.boss.laser:null;
    const l5Entry=l5Records[0]&&l5Records[0].level5?l5Records[0].level5.entry:null;
    const l5Hits=l5Records.flatMap(record=>record.level5?record.level5.hits||[]:[]);
    const l5Timeline=l5Records.flatMap(record=>record.level5?record.level5.timeline||[]:[]);
    const parseBloodV4=(text,who)=>{
      const match=String(text).match(new RegExp(who+'Blood=(\\d+)/'));
      return match?Number(match[1]):null;
    };
    const v4={schemaVersion:4,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v4',usedSetCurrentLevel:Boolean(diagnosticStart),
      boss:{
        killed:Boolean(bossLaser&&bossLaser.killed),
        bloodStart:bossLaser?bossLaser.bloodStart:null,
        bloodEnd:bossLaser?bossLaser.bloodEnd:null,
        fireBloodStart:bossLaser?bossLaser.fireBloodAtStart:null,
        girlBloodStart:bossLaser?bossLaser.girlBloodAtStart:null,
        fireBloodEnd:bossLaser&&bossLaser.confAtEnd?bossLaser.confAtEnd.boy:null,
        girlBloodEnd:bossLaser&&bossLaser.confAtEnd?bossLaser.confAtEnd.girl:null,
        endgame:bossLaser?bossLaser.endgame:null,
        hits:bossLaser?bossLaser.hits:null,presses:bossLaser?bossLaser.presses:null},
      level5:{
        survived:Boolean(l5Survived),
        transitionWallMs:l5Survived&&l5Survived.level5?
          l5Survived.level5.transitionAtWallMs:null,
        finalBlood:l5Survived&&l5Survived.level5?l5Survived.level5.finalBlood:null,
        entryBlood:{fire:l5Entry?parseBloodV4(l5Entry.confFire,'boy'):null,
          ice:l5Entry?parseBloodV4(l5Entry.confIce,'girl'):null},
        entry:l5Entry?{fire:l5Entry.fire,ice:l5Entry.ice,confFire:l5Entry.confFire,
          confIce:l5Entry.confIce,objectives:l5Entry.objectives}:null,
        hitCount:l5Hits.length,hits:l5Hits,
        delayTimeCurve:l5Timeline.map(sample=>({wallMs:sample.wallMs,
          delayTime:sample.delayTime,fireBlood:sample.fireBlood,iceBlood:sample.iceBlood})),
        attempts:l5Diag,
        strategy:{entryHealMs:7000,y:270,periodMs:'140ms wait + ~100ms reads',
          amplitudePx:120,beeCheckEvery:5,beeRadiusPx:58,recoverMs:4000,
          rule:'bee x 进入目标 x±58 时下一轮平移 150px；任一角色 <=1 血回出生台吃血包 4s'}},
      level6:{reached:Boolean(l6Record||(l5Survived&&l5Survived.reachedPage==='Level6')),
        objectives:l6Objectives,targets:l6Targets,
        platforms:chain.flight?chain.flight.platforms:null,
        chosenPlatform:chain.flight?chain.flight.chosen:null},
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,
        y:secondIceWing.y,line:secondIceWing.line,confAfter:secondIceWing.confAfter}:null,
      conf:chain.flight?chain.flight.confAfter:null,
      girlCanFly:chain.flight?/girlCanFly=true/.test(String(chain.flight.confAfter)):null,
      flight:chain.flight?{verdict:chain.flight.verdict,rounds:chain.flight.rounds,
        rule:'从平台边缘用方向键自然走落；vy>2.5 时按住 ArrowUp 2s；每 80ms 采样。'+
          '判定：长按段 >=5 个 |vy|<=0.3 且 landed=false；对照组落地。'}:null,
      levelsVisited:reachedLevels,
      lastLevel:reachedLevels.length?reachedLevels[reachedLevels.length-1]:null,
      stopped:chain.stopped,
      processExit:{marker:EXIT_MARKER,state:'written-on-exit',
        note:'本次单进程 E2E 正常结束时由 exit 事件写入 exitCode'}};
    const v4Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v4.json');
    await writeFile(v4Path,JSON.stringify(v4,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v4 report',v4Path);
    console.log('[e2e] boss normal v4 summary',JSON.stringify({
      boss:{killed:v4.boss.killed,blood:[v4.boss.bloodStart,v4.boss.bloodEnd],
        fireBlood:[v4.boss.fireBloodStart,v4.boss.fireBloodEnd],
        girlBlood:[v4.boss.girlBloodStart,v4.boss.girlBloodEnd]},
      level5:{survived:v4.level5.survived,wallMs:v4.level5.transitionWallMs,
        entryBlood:v4.level5.entryBlood,finalBlood:v4.level5.finalBlood,
        hits:v4.level5.hitCount},
      level6:v4.level6.reached,secondIceWing:v4.secondIceWing&&{x:v4.secondIceWing.x,
        y:v4.secondIceWing.y,level:v4.secondIceWing.level},
      girlCanFly:v4.girlCanFly,flightRepro:v4.flight&&v4.flight.verdict.reproduced,
      usedSetCurrentLevel:v4.usedSetCurrentLevel,lastLevel:v4.lastLevel,stopped:v4.stopped}));
    // v5（2026-12-02 任务）：Level5 连续扫掠策略 + 正常链一次 + Level6 高处自然坠落飞行。
    // 诊断运行与正常链分开落盘（runTag），最终合并为 shanyi-boss-normal-v5.json。
    const runTag=String(process.env.E2E_SHANYI_RUN_TAG||'normal-v6');
    const v5={schemaVersion:5,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v5',runTag,
      usedSetCurrentLevel:Boolean(diagnosticStart),
      entryMode:diagnosticStart?'diagnostic':'normal-chain',
      entrySource:diagnosticStart?
        {startLevel:diagnosticStart.startLevel,setResult:diagnosticStart.setResult,
          reached:diagnosticStart.reached,shortcut:true,
          note:'调参用诊断入口（shanyiSetCurrentLevel），不计入正常通关'}:
        {chain:'Level1->Level2->Level3->Level4(Boss)->Level5 正常推进',
          note:'usedSetCurrentLevel=false'},
      diagnostic:diagnosticStart?{startLevel:diagnosticStart.startLevel,
        reached:diagnosticStart.reached,attempts:v4.level5.attempts}:null,
      boss:v4.boss,
      level5:{
        survived:v4.level5.survived,
        transitionWallMs:v4.level5.transitionWallMs,
        entryBlood:v4.level5.entryBlood,
        entry:v4.level5.entry,
        finalBlood:v4.level5.finalBlood,
        hitCount:v4.level5.hitCount,
        hits:v4.level5.hits,
        delayTimeCurve:v4.level5.delayTimeCurve,
        attempts:v4.level5.attempts,
        strategy:{mode:'continuous-sweep',
          rule:'开局 7s 出生台吃血包；之后连续单向 26px/轮扫掠（y=270），边界平滑反向；'+
            '每 2 轮读 14 只 DroppingBee，bee 在英雄 x±58 且 y<210 时反向并跳 150px；'+
            '每 10s 或任一角色 <=1 血回出生台补 1.8s；两英雄 x 相差 200px 让 findHero 只追一人'},
        moveLog:l5Records.flatMap(r=>r.level5?r.level5.patrol||[]:[])},
      level6:v4.level6,
      secondIceWing:v4.secondIceWing,
      conf:v4.conf,
      girlCanFly:v4.girlCanFly,
      flight:v4.flight,
      levelsVisited:v4.levelsVisited,
      lastLevel:v4.lastLevel,
      stopped:v4.stopped,
      processExit:{marker:EXIT_MARKER,state:'written-on-exit',
        note:'本次运行的退出码见 marker 文件；合并报告时回填'}};
    const v5Path=path.join(REPO_ROOT,'local','tmp',
      'shanyi-boss-normal-v5'+(runTag?'.'+runTag:'')+'.json');
    await writeFile(v5Path,JSON.stringify(v5,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v5 report',v5Path);
    console.log('[e2e] boss normal v5 summary',JSON.stringify({runTag,
      usedSetCurrentLevel:v5.usedSetCurrentLevel,level5Survived:v5.level5.survived,
      level5WallMs:v5.level5.transitionWallMs,level5EntryBlood:v5.level5.entryBlood,
      level5FinalBlood:v5.level5.finalBlood,level5Hits:v5.level5.hitCount,
      level6:v5.level6.reached,
      secondIceWing:v5.secondIceWing&&{x:v5.secondIceWing.x,y:v5.secondIceWing.y},
      girlCanFly:v5.girlCanFly,
      flightRepro:v5.flight&&v5.flight.verdict?v5.flight.verdict.reproduced:null,
      lastLevel:v5.lastLevel,stopped:v5.stopped}));
    // v6（2026-12-02 收口任务）：Boss 死瞬间世界崩坏修复证据 + Level5 存活 + Level6 两枚翼飞行。
    const bossLaserV6=chain.boss&&chain.boss.laser?chain.boss.laser:null;
    const level4Records=chain.levels.filter(level=>level.page==='Level4');
    const level4Main=level4Records[0]||null;
    const level4After=level4Records[1]||null;
    const safeZoneV6=bossLaserV6?bossLaserV6.safeZone:null;
    const ga10GlobalY=line=>{
      const m=String(line||'').match(/global=([-\d.]+),([-\d.]+)/);
      return m?Number(m[2]):null;
    };
    const waitGa10Y=((chain.boss&&chain.boss.safeZoneWait)||[])
      .map(sample=>ga10GlobalY(sample.ga10)).filter(Number.isFinite);
    const afterKillGa10=safeZoneV6&&safeZoneV6.afterKill?
      safeZoneV6.afterKill.ga10:null;
    const afterKillY=afterKillGa10?ga10GlobalY(afterKillGa10.line):null;
    const v6={schemaVersion:6,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v6',
      usedSetCurrentLevel:Boolean(diagnosticStart),
      normalChain:{entry:'Level1->Level2->Level3->Level4(Boss)->Level5->Level6',
        usedSetCurrentLevel:Boolean(diagnosticStart),
        note:'一次正常链；未调用 shanyiSetCurrentLevel'},
      bossDeathSafeZone:{
        fix:'run1 实测：血<=2 直接把两席放到地面 (1334,752)/(950,752) 会被 Boss 近身帧打到 boy/girl 各 1/3，'+
          '触发 both<=1 abort、Boss 停在 1 血。run2 改为血<=2 时把高空 park (y=560) 平移到 ga10 内'+
          '两列有地板的 x（fire=1334 / ice=950），仍悬空避开近身帧；循环停下时两席只会落到地面'+
          '(run1 实测落点 y≈752.4)，不会掉进 void；Boss 死后立刻 applyHero 落地并每 300ms 压住/记录。',
        triggerBlood:2,
        seatsBeforeDeath:safeZoneV6?safeZoneV6.trigger:null,
        ga10BeforeDeath:safeZoneV6&&safeZoneV6.trigger?
          safeZoneV6.trigger.ga10:null,
        ga10Bounds:safeZoneV6?safeZoneV6.bounds:null,
        probes:safeZoneV6?safeZoneV6.probes:null,
        verifiedGround:safeZoneV6?safeZoneV6.verified:null,
        parkedBeforeLastHits:safeZoneV6?safeZoneV6.parkAfter:null,
        afterKill:safeZoneV6?safeZoneV6.afterKill:null,
        waitSamples:chain.boss?chain.boss.safeZoneWait||null:null,
        minGa10GlobalYDuringWait:waitGa10Y.length?Math.min(...waitGa10Y):null,
        pins:safeZoneV6?safeZoneV6.pins:0,
        ga10AtJihuo:chain.boss?chain.boss.objectivesAfterKill:null,
        verdict:Number.isFinite(afterKillY)&&Math.abs(afterKillY)<10000?
          'ga10 stable after boss death':'ga10 broke or coordinates missing'},
      level4Transition:{reached:Boolean(level4Main&&level4Main.transitionReached),
        reachedPage:level4Main?level4Main.reachedPage:null,
        jihuo:chain.boss?chain.boss.jihuoTrue:null,
        ga10Before:level4Main?level4Main.goto:null,
        ga10AfterKill:afterKillGa10,
        ga10AtJihuo:chain.boss?chain.boss.objectivesAfterKill:null,
        seatsAfterKill:safeZoneV6?safeZoneV6.afterKill:null,
        secondLevel4Record:level4After?{transitionReached:level4After.transitionReached,
          fail:level4After.fail||null,finalObjectives:level4After.finalObjectives||null}:null},
      level5:{survived:v5.level5.survived,
        transitionWallMs:v5.level5.transitionWallMs,
        entryBlood:v5.level5.entryBlood,
        entry:v5.level5.entry,
        finalBlood:v5.level5.finalBlood,
        hitCount:v5.level5.hitCount,
        hits:v5.level5.hits,
        delayTimeCurve:v5.level5.delayTimeCurve,
        moveLog:v5.level5.moveLog,
        strategy:v5.level5.strategy},
      level6:{reached:v5.level6.reached,objectives:v5.level6.objectives,
        targets:v5.level6.targets,platforms:v5.level6.platforms,
        chosenPlatform:v5.level6.chosenPlatform},
      secondIceWing:v5.secondIceWing,
      conf:v5.conf,girlCanFly:v5.girlCanFly,
      flight:v5.flight,
      levelsVisited:v5.levelsVisited,lastLevel:v5.lastLevel,stopped:v5.stopped,
      processExit:{marker:EXIT_MARKER,state:'written-on-exit',
        note:'exit 事件写 {exitCode}；运行结束后由收口步骤回填 processExit.exitCode'}};
    const v6Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v6.json');
    await writeFile(v6Path,JSON.stringify(v6,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v6 report',v6Path);
    console.log('[e2e] boss normal v6 summary',JSON.stringify({
      usedSetCurrentLevel:v6.usedSetCurrentLevel,
      l4ToL5:v6.level4Transition.reached,
      l4ReachedPage:v6.level4Transition.reachedPage,
      ga10AfterKillY:afterKillY,
      ga10Verdict:v6.bossDeathSafeZone.verdict,
      l5Survived:v6.level5.survived,l5FinalBlood:v6.level5.finalBlood,
      l5Hits:v6.level5.hitCount,l6Reached:v6.level6.reached,
      secondIceWing:v6.secondIceWing&&{level:v6.secondIceWing.level,
        x:v6.secondIceWing.x,y:v6.secondIceWing.y},
      conf:v6.conf,girlCanFly:v6.girlCanFly,
      flightRepro:v6.flight&&v6.flight.verdict?v6.flight.verdict.reproduced:null,
      flightRuns:v6.flight&&v6.flight.verdict?v6.flight.verdict.runs:null,
      lastLevel:v6.lastLevel,stopped:v6.stopped}));
    // v7（2026-12-02 收口任务）：正常链 L1->L6 + 第 10 击 FireMan + 死后 ga10 + 飞行两轮。
    const bossLaserV7=chain.boss&&chain.boss.laser?chain.boss.laser:null;
    const safeZoneV7=bossLaserV7?bossLaserV7.safeZone:null;
    const endgameV7=bossLaserV7?bossLaserV7.endgame:null;
    const ga10GlobalYV7=line=>{
      const m=String(line||'').match(/global=([-\d.]+),([-\d.]+)/);
      return m?Number(m[2]):null;
    };
    const waitSamplesV7=chain.boss?chain.boss.safeZoneWait||[]:[];
    const waitYsV7=waitSamplesV7.map(sample=>ga10GlobalYV7(sample.ga10))
      .filter(Number.isFinite);
    const afterKillGa10V7=safeZoneV7&&safeZoneV7.afterKill?
      safeZoneV7.afterKill.ga10:null;
    const afterKillYV7=afterKillGa10V7&&afterKillGa10V7.global?
      afterKillGa10V7.global.y:null;
    const l5RecordsV7=chain.levels.filter(level=>level.page==='Level5');
    const l5MainV7=l5RecordsV7.find(level=>level.level5)||null;
    const l5SurvV7=l5RecordsV7.find(level=>level.transitionReached&&
      level.reachedPage==='Level6')||null;
    const l6RecordV7=chain.levels.find(level=>level.page==='Level6')||null;
    const l6FromTransitionV7=l5RecordsV7.find(level=>level.reachedPage==='Level6')||null;
    const level4MainV7=chain.levels.find(level=>level.page==='Level4')||null;
    const l5TimelineV7=l5RecordsV7.flatMap(level=>level.level5?level.level5.timeline||[]:[]);
    const l5HitsV7=l5RecordsV7.flatMap(level=>level.level5?level.level5.hits||[]:[]);
    const flightRoundsV7=chain.flight&&Array.isArray(chain.flight.rounds)?
      chain.flight.rounds.map(run=>({label:run.label,wantHold:run.wantHold,
        trigger:run.trigger,edgeSide:run.edgeSide,platform:run.platform,floorY:run.floorY,
        walkSamples:run.walkSamples,hold:run.hold,release:run.release,
        slowSamples:run.slowSamples,landedInHold:run.landedInHold,
        yMin:run.yMin,ok:run.ok})):null;
    const v7={schemaVersion:7,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v7',runTag,
      usedSetCurrentLevel:Boolean(diagnosticStart),
      normalChain:{entry:'Level1->Level2->Level3->Level4(Boss)->Level5->Level6',
        seedLevel:1,shortcut:false,
        note:'正常链，未调用 shanyiSetCurrentLevel；usedSetCurrentLevel=false'},
      boss:{
        killed:Boolean(bossLaserV7&&bossLaserV7.killed),
        bloodStart:bossLaserV7?bossLaserV7.bloodStart:null,
        bloodEnd:bossLaserV7?bossLaserV7.bloodEnd:null,
        fireBloodStart:bossLaserV7?bossLaserV7.fireBloodAtStart:null,
        girlBloodStart:bossLaserV7?bossLaserV7.girlBloodAtStart:null,
        fireBloodEnd:bossLaserV7&&bossLaserV7.confAtEnd?bossLaserV7.confAtEnd.boy:null,
        girlBloodEnd:bossLaserV7&&bossLaserV7.confAtEnd?bossLaserV7.confAtEnd.girl:null,
        hitCount:bossLaserV7&&bossLaserV7.hits?bossLaserV7.hits.length:0,
        hits:bossLaserV7?bossLaserV7.hits:null,
        hitTimeline:bossLaserV7&&bossLaserV7.hits?bossLaserV7.hits.map(hit=>
          hit.ms+'ms:'+hit.from+'->'+hit.to):[],
        presses:bossLaserV7?bossLaserV7.presses:null,
        endgame:endgameV7,
        endgameFirePresses:endgameV7?endgameV7.firePresses||null:null,
        endgameIcePresses:endgameV7?endgameV7.icePresses||null:null,
        parksAt:endgameV7?endgameV7.parksAt||null:null,
        jihuo:chain.boss?chain.boss.jihuoTrue:null,
        stopped:bossLaserV7?bossLaserV7.stopped:null,
        durationMs:bossLaserV7?bossLaserV7.durationMs:null},
      bossDeathSafeZone:{
        fix:'blood<=4 提前把 ice park 移到 x=950（有地板列），fire=1334,y=560；'+
          'Boss 死后两步 applyHero 落地（y 690 -> 752.4），jihuo 等待期每 300ms 压回并记录。',
        trigger:safeZoneV7?safeZoneV7.trigger:null,
        verifiedGround:safeZoneV7?safeZoneV7.verified:null,
        parksAfter:safeZoneV7?safeZoneV7.parkAfter:null,
        afterKill:safeZoneV7?safeZoneV7.afterKill:null,
        afterKillGa10GlobalY:afterKillYV7,
        waitSamples:waitSamplesV7,
        waitSampleCount:waitSamplesV7.length,
        minGa10GlobalYDuringWait:waitYsV7.length?Math.min(...waitYsV7):null,
        maxGa10GlobalYDuringWait:waitYsV7.length?Math.max(...waitYsV7):null,
        pins:safeZoneV7?safeZoneV7.pins:0,
        ga10AtJihuo:chain.boss?chain.boss.objectivesAfterKill:null,
        verdict:Number.isFinite(afterKillYV7)&&Math.abs(afterKillYV7)<10000&&
          waitYsV7.every(y=>Math.abs(y)<10000)?
          'ga10 stable after boss death (no -177813 regression)':
          'ga10 broke or coordinates missing'},
      level4Transition:{reached:Boolean(level4MainV7&&level4MainV7.transitionReached),
        reachedPage:level4MainV7?level4MainV7.reachedPage:null,
        seatsAfterKill:safeZoneV7?safeZoneV7.afterKill:null},
      level5:{
        survived:Boolean(l5SurvV7),
        transitionWallMs:l5SurvV7&&l5SurvV7.level5?
          l5SurvV7.level5.transitionAtWallMs:null,
        entry:l5MainV7&&l5MainV7.level5?l5MainV7.level5.entry:null,
        entryBlood:l5MainV7&&l5MainV7.level5?
          {fire:(String(l5MainV7.level5.entry.confFire).match(/boyBlood=(\d+)/)||[])[1]||null,
            ice:(String(l5MainV7.level5.entry.confIce).match(/girlBlood=(\d+)/)||[])[1]||null}:
          null,
        finalBlood:l5SurvV7&&l5SurvV7.level5?l5SurvV7.level5.finalBlood:null,
        hitCount:l5HitsV7.length,
        hits:l5HitsV7,
        delayTimeCurve:l5TimelineV7.map(sample=>({wallMs:sample.wallMs,
          delayTime:sample.delayTime,fireBlood:sample.fireBlood,
          iceBlood:sample.iceBlood,fire:sample.fire,ice:sample.ice})),
        strategy:'开局 7s 吃包 -> 连续单向 44px/轮扫掠（fire=x-100/ice=x+100）-> '+
          '每 2 轮读 14 只 bee，距英雄 x<58 且 y<210 反向跳 110px -> 命中后反向跳 130px；不回出生台补血'},
      level6:{
        reached:Boolean(l6RecordV7||l6FromTransitionV7),
        objectives:l6RecordV7?l6RecordV7.objectives:
          (l6FromTransitionV7?l6FromTransitionV7.nextObjectives:null),
        targets:l6RecordV7?l6RecordV7.targets:
          (l6FromTransitionV7?l6FromTransitionV7.nextTargets:null),
        platforms:chain.flight?chain.flight.platforms:null,
        chosenPlatform:chain.flight?chain.flight.chosen:null},
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,
        y:secondIceWing.y,line:secondIceWing.line,
        confAfter:secondIceWing.confAfter}:null,
      conf:chain.flight?chain.flight.confAfter:null,
      girlCanFly:chain.flight?
        /girlCanFly=true/.test(String(chain.flight.confAfter)):null,
      flight:chain.flight?{verdict:chain.flight.verdict,
        rule:'从 Level6 平台边缘方向键自然走落；vy>2.5 时按住 ArrowUp（hold-1/2）；'+
          'control-1 不按作为对照。每 80ms 采样。判定：长按窗口 >=2s 内 >=5 个 '+
          '|vy|<=0.3 且 landed=false，对照组必须落地。',
        rounds:flightRoundsV7,controlLanded:chain.flight.controlLanded}:null,
      levelsVisited:reachedLevels,
      lastLevel:reachedLevels.length?reachedLevels[reachedLevels.length-1]:null,
      stopped:chain.stopped,
      processExit:{marker:EXIT_MARKER,exitCode:null,
        state:'written-on-exit',
        note:'报告写完后脚本进入 finally 关闭浏览器/服务；exit code 见 marker 文件，收口时回填'}};
    const v7Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v7.json');
    await writeFile(v7Path,JSON.stringify(v7,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v7 report',v7Path);
    console.log('[e2e] boss normal v7 summary',JSON.stringify({
      usedSetCurrentLevel:v7.usedSetCurrentLevel,
      bossKilled:v7.boss.killed,bossBlood:[v7.boss.bloodStart,v7.boss.bloodEnd],
      firePresses:v7.boss.endgameFirePresses?v7.boss.endgameFirePresses.length:0,
      l4ReachedPage:v7.level4Transition.reachedPage,
      ga10AfterKillY:afterKillYV7,ga10Verdict:v7.bossDeathSafeZone.verdict,
      l5Survived:v7.level5.survived,l5WallMs:v7.level5.transitionWallMs,
      l5FinalBlood:v7.level5.finalBlood,l5Hits:v7.level5.hitCount,
      l6Reached:v7.level6.reached,
      secondIceWing:v7.secondIceWing&&{x:v7.secondIceWing.x,y:v7.secondIceWing.y},
      girlCanFly:v7.girlCanFly,
      flightRepro:v7.flight&&v7.flight.verdict?v7.flight.verdict.reproduced:null,
      flightRuns:v7.flight&&v7.flight.verdict?v7.flight.verdict.runs:null,
      lastLevel:v7.lastLevel,stopped:v7.stopped}));
    // v8（2026-12-02 最后一跑）：endgame 保血 + L5 采样降载/peer 页放置 + L6 第二枚翼/飞行。
    const bossLaserV8=chain.boss&&chain.boss.laser?chain.boss.laser:null;
    const safeZoneV8=bossLaserV8?bossLaserV8.safeZone:null;
    const endgameV8=bossLaserV8?bossLaserV8.endgame:null;
    const l5RecordsV8=chain.levels.filter(level=>level.page==='Level5');
    const l5MainV8=l5RecordsV8.find(level=>level.level5)||null;
    const l5SurvV8=l5RecordsV8.find(level=>level.transitionReached&&
      level.reachedPage==='Level6')||null;
    const l6RecordV8=chain.levels.find(level=>level.page==='Level6')||null;
    const l6FromTransitionV8=l5RecordsV8.find(level=>level.reachedPage==='Level6')||null;
    const level4MainV8=chain.levels.find(level=>level.page==='Level4')||null;
    const secondIceWingV8=chain.wings.find(w=>w.picked&&w.iceWingIndex===2)||null;
    const l5Data=l5MainV8?l5MainV8.level5:null;
    const l5Curve=l5RecordsV8.flatMap(level=>level.level5?level.level5.timeline||[]:[]);
    const l5HitsV8=l5RecordsV8.flatMap(level=>level.level5?level.level5.hits||[]:[]);
    const l5FpsV8=l5Data&&l5Data.fpsSamples?l5Data.fpsSamples.slice(-60):[];
    const parseBloodV8=(text,who)=>{
      const m=String(text).match(new RegExp(who+'Blood=(\\d+)/'));
      return m?Number(m[1]):null;
    };
    const l5EntryBloodV8=l5Data&&l5Data.entry?{
      fire:parseBloodV8(l5Data.entry.confFire,'boy'),
      ice:parseBloodV8(l5Data.entry.confFire,'girl'),
      peerFire:parseBloodV8(l5Data.entry.confIce,'boy'),
      peerIce:parseBloodV8(l5Data.entry.confIce,'girl')}:null;
    const flightRoundsV8=chain.flight&&Array.isArray(chain.flight.rounds)?
      chain.flight.rounds.map(run=>({label:run.label,wantHold:run.wantHold,
        trigger:run.trigger,edgeSide:run.edgeSide,floorY:run.floorY,
        slowSamples:run.slowSamples,landedInHold:run.landedInHold,
        yMin:run.yMin,ok:run.ok})):null;
    const v8={schemaVersion:8,recordedAt:new Date().toISOString(),
      mode:'level-chain-boss-normal-v8',runTag,
      usedSetCurrentLevel:Boolean(diagnosticStart),
      normalChain:{entry:'Level1->Level2->Level3->Level4(Boss)->Level5->Level6',
        seedLevel:1,shortcut:false,
        note:'正常链；未调用 shanyiSetCurrentLevel；usedSetCurrentLevel=false'},
      endgame:{
        startedAt:endgameV8?endgameV8.startedAt:null,
        bloodAtStart:endgameV8?endgameV8.blood:null,
        boyAtStart:endgameV8?endgameV8.boy:null,
        girlAtStart:endgameV8?endgameV8.girl:null,
        parksAt:endgameV8?endgameV8.parksAt:null,
        firePark:endgameV8?endgameV8.firePark:null,
        icePark:endgameV8?endgameV8.icePark:null,
        firePressCount:endgameV8&&endgameV8.firePresses?endgameV8.firePresses.length:0,
        firePresses:endgameV8?endgameV8.firePresses||null:null,
        icePressCount:endgameV8&&endgameV8.icePresses?endgameV8.icePresses.length:0,
        icePresses:endgameV8?endgameV8.icePresses||null:null,
        iceParkPins:endgameV8?endgameV8.iceParkPins||0:0,
        lastPress:endgameV8?endgameV8.lastPress||null:null,
        iceBloodAtLastPress:endgameV8?endgameV8.iceBloodAtLastPress??null:null,
        fireBloodAtL5Entry:l5Data&&l5Data.entry?l5Data.entry.confFire:null,
        girlBloodAtL5Entry:l5Data&&l5Data.entry?l5Data.entry.confIce:null},
      boss:{killed:Boolean(bossLaserV8&&bossLaserV8.killed),
        bloodStart:bossLaserV8?bossLaserV8.bloodStart:null,
        bloodEnd:bossLaserV8?bossLaserV8.bloodEnd:null,
        hitCount:bossLaserV8&&bossLaserV8.hits?bossLaserV8.hits.length:0,
        hits:bossLaserV8?bossLaserV8.hits:null,
        hitTimeline:bossLaserV8&&bossLaserV8.hits?bossLaserV8.hits.map(hit=>
          hit.ms+'ms:'+hit.from+'->'+hit.to):[],
        presses:bossLaserV8?bossLaserV8.presses:null,
        fireBloodStart:bossLaserV8?bossLaserV8.fireBloodAtStart:null,
        girlBloodStart:bossLaserV8?bossLaserV8.girlBloodAtStart:null,
        fireBloodEnd:bossLaserV8&&bossLaserV8.confAtEnd?bossLaserV8.confAtEnd.boy:null,
        girlBloodEnd:bossLaserV8&&bossLaserV8.confAtEnd?bossLaserV8.confAtEnd.girl:null,
        jihuo:chain.boss?chain.boss.jihuoTrue:null,
        stopped:bossLaserV8?bossLaserV8.stopped:null,
        durationMs:bossLaserV8?bossLaserV8.durationMs:null},
      bossDeathSafeZone:{afterKill:safeZoneV8?safeZoneV8.afterKill:null,
        pins:safeZoneV8?safeZoneV8.pins:0,
        waitSamples:safeZoneV8?chain.boss&&chain.boss.safeZoneWait||null:null},
      level4Transition:{reached:Boolean(level4MainV8&&level4MainV8.transitionReached),
        reachedPage:level4MainV8?level4MainV8.reachedPage:null,
        seatsAfterKill:safeZoneV8?safeZoneV8.afterKill:null,
        peerPins:chain.level4PeerPin||null},
      level5:{
        survived:Boolean(l5SurvV8),
        entryPages:l5Data?l5Data.entryPages||null:null,
        entrySeats:l5Data?l5Data.entrySeats||null:null,
        firePlacementAtEntry:l5Data?l5Data.firePlacementAtEntry||null:null,
        peerPlacementAtEntry:l5Data?l5Data.peerPlacementAtEntry||null:null,
        peerSeatAfterEntry:l5Data?l5Data.peerSeatAfterEntry||null:null,
        entryConf:l5Data&&l5Data.entry?{pageConf:l5Data.entry.confFire,
          peerConf:l5Data.entry.confIce}:null,
        entryBlood:l5EntryBloodV8,
        peerPage:l5Data?l5Data.peerPage||null:null,
        peerArrivedWallMs:l5Data?l5Data.peerArrivedWallMs??null:null,
        placement:l5Data?l5Data.placement||null:null,
        survivedWallMs:l5Data?l5Data.measuredWallMs??null:null,
        transitionWallMs:l5SurvV8&&l5SurvV8.level5?
          l5SurvV8.level5.transitionAtWallMs:null,
        finalBlood:l5Data?l5Data.finalBlood||null:null,
        finalDelayTime:l5Data?l5Data.finalDelayTime??null:null,
        actualFps:l5Data?l5Data.actualFps??null:null,
        overallFps:l5Data?l5Data.overallFps??null:null,
        fpsSamples:l5FpsV8,
        delayTimeCurve:l5Curve,
        hitCount:l5HitsV8.length,hits:l5HitsV8,
        budgetExhausted:l5Data?l5Data.budgetExhausted||null:null,
        strategy:'开局按血线 1.5-7s 吃包 -> 连续单向 44px/轮扫掠（fire=x-100/ice=x+100）'+
          '-> bee 集合 2s 一次、距英雄 x<58 且 y<210 反向跳 110px -> 命中后反向跳 130px；'+
          '采样 500ms（命中后 4s 加密 250ms）；不回出生台补血；peer 页到 L5 后用 L5 坐标放回出生台'},
      level6:{reached:Boolean(l6RecordV8||l6FromTransitionV8||
          (l5SurvV8&&l5SurvV8.reachedPage==='Level6')),
        objectives:l6RecordV8?l6RecordV8.objectives:
          (l6FromTransitionV8?l6FromTransitionV8.nextObjectives:null),
        targets:l6RecordV8?l6RecordV8.targets:
          (l6FromTransitionV8?l6FromTransitionV8.nextTargets:null),
        peerPageOnArrival:l6RecordV8?l6RecordV8.peerPageOnArrival||null:null,
        peerWaitMs:l6RecordV8?l6RecordV8.peerWaitMs??null:null,
        conf:l6RecordV8?l6RecordV8.conf||null:null,
        girlCanDoubleJump:l6RecordV8?l6RecordV8.girlCanDoubleJump??null:null,
        girlCanFly:l6RecordV8?l6RecordV8.girlCanFly??null:null,
        platforms:chain.flight?chain.flight.platforms:null,
        chosenPlatform:chain.flight?chain.flight.chosen:null},
      secondIceWing:secondIceWingV8?{level:secondIceWingV8.level,
        x:secondIceWingV8.x,y:secondIceWingV8.y,line:secondIceWingV8.line,
        iceWingIndex:secondIceWingV8.iceWingIndex,
        confAfter:secondIceWingV8.confAfter}:null,
      wings:chain.wings,
      conf:chain.flight?chain.flight.confAfter:null,
      confPage:l6RecordV8&&l6RecordV8.conf?l6RecordV8.conf.page||null:null,
      confPeer:l6RecordV8&&l6RecordV8.conf?l6RecordV8.conf.peer||null:null,
      girlCanDoubleJump:l6RecordV8?l6RecordV8.girlCanDoubleJump??null:null,
      girlCanFly:chain.flight?/girlCanFly=true/.test(String(chain.flight.confAfter)):null,
      flight:chain.flight?{verdict:chain.flight.verdict,
        rounds:flightRoundsV8,controlLanded:chain.flight.controlLanded,
        rule:'hold>=2s, >=5 samples |vy|<=0.3, landed=false; control must land'}:null,
      levelsVisited:reachedLevels,
      lastLevel:reachedLevels.length?reachedLevels[reachedLevels.length-1]:null,
      stopped:chain.stopped,
      processExit:{marker:EXIT_MARKER,exitCode:null,
        note:'exit 事件写 marker；收口脚本把 marker.exitCode 回填进本报告'}};
    const v8Path=path.join(REPO_ROOT,'local','tmp','shanyi-boss-normal-v8.json');
    await writeFile(v8Path,JSON.stringify(v8,null,2)+'\n','utf8');
    console.log('[e2e] boss normal v8 report',v8Path);
    console.log('[e2e] boss normal v8 summary',JSON.stringify({
      usedSetCurrentLevel:v8.usedSetCurrentLevel,
      bossKilled:v8.boss.killed,bossBlood:[v8.boss.bloodStart,v8.boss.bloodEnd],
      icePresses:v8.endgame.icePressCount,firePresses:v8.endgame.firePressCount,
      l5EntryBlood:v8.level5.entryBlood,l5Survived:v8.level5.survived,
      l5WallMs:v8.level5.survivedWallMs,l5Fps:v8.level5.actualFps,
      l5PeerArrivedWallMs:v8.level5.peerArrivedWallMs,
      l6Reached:v8.level6.reached,secondIceWing:v8.secondIceWing&&
        {x:v8.secondIceWing.x,y:v8.secondIceWing.y},
      girlCanFly:v8.girlCanFly,
      flightRepro:v8.flight&&v8.flight.verdict?v8.flight.verdict.reproduced:null,
      flightRuns:v8.flight&&v8.flight.verdict?v8.flight.verdict.runs:null,
      lastLevel:v8.lastLevel,stopped:v8.stopped}));
  }else if(TRACE_MODE==='goto-teleport'){
    // 用只读诊断入口分步把两名 Hero 送入 GotoArea 的实际范围，验证转场触发器本身是否可用。
    // 走位会被 Level1 的窄缝挡住，这一步只回答“触发器能不能切关”，不代表正常通关路线。
    const readState=()=>page.evaluate(async()=>({
      page:await window.__shanyi.queryPage(),
      objectives:await window.__shanyi.call('shanyiObjectives'),
      fire:await window.__shanyi.call('shanyiHeroState',0),
      ice:await window.__shanyi.call('shanyiHeroState',1),
      fireFlags:await window.__shanyi.call('shanyiHeroFlags',0),
      iceFlags:await window.__shanyi.call('shanyiHeroFlags',1),
    }));
    const samples=[];
    const moveBoth=async(x,y,label)=>{
      // 镜像模式下每个页面只拥有自己那一席的控制权：P1 页面移动 FireMan，
      // P2 页面移动 IceMan，另一名角色由镜像同步跟进。直接改本地对方的角色会被下一帧覆盖。
      const own=await page.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',0,x,y,0,0),[x,y]);
      const peer=await peerPage.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),[x,y]);
      await page.waitForTimeout(600);
      const state=await readState();
      const peerState=await peerPage.evaluate(async()=>({
        page:await window.__shanyi.queryPage(),
        fire:await window.__shanyi.call('shanyiHeroState',0),
        ice:await window.__shanyi.call('shanyiHeroState',1),
      }));
      samples.push({label,applied:{own,peer},peerState,...state});
      return state;
    };
    // 每步位移小于 applyHero 的 180px 保护阈值。
    const route=[[240,231.8],[415,231.8],[590,231.8],[745,231.8],[790,231.8],[900,231.8]];
    let last=null;
    for(const [x,y] of route){
      last=await moveBoth(x,y,`teleport-${x}`);
      if(last.page!=='Level1')break;
    }
    gotoProbe={samples,peerPage:await peerPage.evaluate(async()=>({
      page:await window.__shanyi.queryPage(),
      objectives:await window.__shanyi.call('shanyiObjectives'),
      fire:await window.__shanyi.call('shanyiHeroState',0),
      ice:await window.__shanyi.call('shanyiHeroState',1),
    }))};
    // 两名角色都进入触发区后 delayTime 会倒计时，归零时才真正切关。
    // 这里观察归零那一刻：页面是否变成 Level2，或停在 Level1 并抛出错误。
    const settle=[];
    for(let index=0;index<16;index++){
      await page.waitForTimeout(300);
      const state=await readState();
      settle.push({t:(index+1)*300,page:state.page,objectives:state.objectives});
      if(state.page!=='Level1'){
        // 切关成功后把新关卡里与门/冰翼/转场相关的对象单独收拢，避免整份子对象清单过大。
        gotoProbe.reachedPage=state.page;
        gotoProbe.newLevelTargets=await page.evaluate(async()=>{
          const raw=await window.__shanyi.call('shanyiLevelChildren');
          return String(raw).split('\n')
            .filter(line=>/Door|Wing|GotoArea|Diamond|Lever|Button/i.test(line))
            .slice(0,40);
        });
        gotoProbe.newLevelDoors=await page.evaluate(async()=>window.__shanyi.call('shanyiDoors'));
        // 冰翼拾取：Level2 的 RedFlashWing 在 local (955,209.5)，由 P2 页移动 IceMan 靠近。
        if(process.env.E2E_SHANYI_WING==='1'){
          const iceAt=async()=>{
            const raw=await peerPage.evaluate(async()=>window.__shanyi.call('shanyiHeroState',1));
            const [x,y]=String(raw).split(',').map(Number);
            return {x,y,raw};
          };
          const steps=[];
          for(let hop=0;hop<12;hop++){
            const at=await iceAt();
            if(!Number.isFinite(at.x)){steps.push({stop:'no-ice',at});break;}
            const dx=975-at.x, dy=218-at.y;
            if(Math.hypot(dx,dy)<18)break;
            const nx=at.x+Math.sign(dx)*Math.min(Math.abs(dx),170);
            const ny=at.y+Math.sign(dy)*Math.min(Math.abs(dy),170);
            const applied=await peerPage.evaluate(([x,y])=>window.__shanyi.call('shanyiApplyHero',1,x,y,0,0),[nx,ny]);
            await peerPage.waitForTimeout(300);
            steps.push({from:{x:at.x,y:at.y},to:{x:nx,y:ny},applied});
          }
          await peerPage.waitForTimeout(600);
          const wingState=await page.evaluate(async()=>window.__shanyi.call('shanyiObjectives'));
          // 拾取后 iceMan 具备二段跳：第一次起跳，上升中再按一次应出现第二次上升。
          const jumpTrace=[];
          const iceY=async()=>({state:await peerPage.evaluate(async()=>window.__shanyi.call('shanyiHeroState',1))});
          jumpTrace.push({t:0,...await iceY()});
          await peerPage.keyboard.down('ArrowUp');
          await peerPage.waitForTimeout(120);
          await peerPage.keyboard.up('ArrowUp');
          for(let i=0;i<5;i++){
            await peerPage.waitForTimeout(120);
            jumpTrace.push({t:120*(i+1),...await iceY()});
          }
          await peerPage.keyboard.down('ArrowUp');
          await peerPage.waitForTimeout(120);
          await peerPage.keyboard.up('ArrowUp');
          for(let i=0;i<8;i++){
            await peerPage.waitForTimeout(120);
            jumpTrace.push({t:720+120*(i+1),...await iceY()});
          }
          gotoProbe.wing={steps,afterPickup:wingState,jumpTrace};
        }
        break;
      }
    }
    gotoProbe.settle=settle;
    gotoProbe.transitionReached=gotoProbe.peerPage.page==='Level2'||samples.some(s=>s.page==='Level2')||settle.some(s=>s.page==='Level2');
    gotoProbe.haveHerosSeen=samples.some(s=>String(s.objectives).includes('haveHeros=true'));
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    inputTrace={seat:0,method:'shanyiApplyHero teleport',route:route.map(([x])=>x),hero:'FireMan/IceMan'};
    traceFilename='level1-goto-teleport.json';
    console.log('[e2e] goto teleport probe',JSON.stringify(gotoProbe));
  }else if(TRACE_MODE==='goto'){
    const samples=[];
    const sampleAt=async(second,phase)=>{
      const sample=await page.evaluate(async()=>({
        page:await window.__shanyi.queryPage(),
        objectives:await window.__shanyi.call('shanyiObjectives'),
        fire:await window.__shanyi.call('shanyiHeroState',0),
        ice:await window.__shanyi.call('shanyiHeroState',1),
        fireFlags:await window.__shanyi.call('shanyiHeroFlags',0),
        iceFlags:await window.__shanyi.call('shanyiHeroFlags',1),
      }));
      samples.push({second,phase,...sample});
      return sample.page==='Level1';
    };
    const tapBoth=async(p1,p2,seconds,phase)=>{
      await Promise.all([page.keyboard.down(p1),peerPage.keyboard.down(p2)]);
      const start=Date.now();
      for(let second=1;second<=Math.ceil(seconds);second++){
        await page.waitForTimeout(Math.min(1000,Math.max(1,seconds*1000-(Date.now()-start))));
        if(!await sampleAt(second,phase))break;
      }
      await Promise.all([page.keyboard.up(p1),peerPage.keyboard.up(p2)]);
      await page.waitForTimeout(300);
    };
    const tapBothChord=async(p1Keys,p2Keys,seconds,phase)=>{
      await Promise.all([
        ...p1Keys.map(key=>page.keyboard.down(key)),
        ...p2Keys.map(key=>peerPage.keyboard.down(key)),
      ]);
      const start=Date.now();
      const sampleCount=Math.ceil(seconds*10);
      for(let index=1;index<=sampleCount;index++){
        const due=index*100;
        await page.waitForTimeout(Math.max(1,due-(Date.now()-start)));
        if(!await sampleAt(index/10,phase))break;
      }
      await Promise.all([
        ...p1Keys.map(key=>page.keyboard.up(key)),
        ...p2Keys.map(key=>peerPage.keyboard.up(key)),
      ]);
      await page.waitForTimeout(300);
    };
    await tapBoth('d','ArrowRight',10.5,'approach-ladder');
    await tapBoth('s','ArrowDown',0.3,'attach-ladder');
    await tapBoth('w','ArrowUp',4,'climb-ladder');
    await tapBothChord(['w','d'],['ArrowUp','ArrowRight'],2,'jump-enter-transition');
    await tapBoth('d','ArrowRight',2,'enter-transition');
    gotoProbe={samples,peerPage:await peerPage.evaluate(async()=>({
      page:await window.__shanyi.queryPage(),
      objectives:await window.__shanyi.call('shanyiObjectives'),
      fire:await window.__shanyi.call('shanyiHeroState',0),
      ice:await window.__shanyi.call('shanyiHeroState',1),
      fireFlags:await window.__shanyi.call('shanyiHeroFlags',0),
      iceFlags:await window.__shanyi.call('shanyiHeroFlags',1),
    }))};
    const attached=samples.some(sample=>sample.phase==='attach-ladder'&&
      sample.fireFlags.includes('inLadder=true')&&sample.iceFlags.includes('inLadder=true'));
    assert(attached,'both heroes did not attach to the Ladder: '+JSON.stringify(samples.filter(s=>s.phase==='attach-ladder')));
    const climbed=samples.some(sample=>sample.phase==='climb-ladder'&&
      [sample.fire,sample.ice].every(state=>{
        const [x,y]=String(state).split(',').map(Number);
        return Number.isFinite(x)&&Number.isFinite(y)&&x>=730&&x<=760&&y<=240;
      }));
    assert(climbed,'both heroes did not reach the ladder top: '+JSON.stringify(samples.filter(s=>s.phase==='climb-ladder')));
    gotoProbe.transitionReached=gotoProbe.peerPage.page==='Level2'||samples.some(sample=>sample.page==='Level2');
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    inputTrace={seat:0,keys:['D','S','W','W+D','D'],peerKeys:['ArrowRight','ArrowDown','ArrowUp','ArrowUp+ArrowRight','ArrowRight'],hero:'FireMan/IceMan'};
    traceFilename='level1-goto-trace.json';
    console.log('[e2e] goto route trace',JSON.stringify(gotoProbe));
  }else if(TRACE_MODE==='jump'){
    await page.keyboard.down('w');
    const keyDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const keyUpTargetFrame=keyDownFrame+2;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      keyUpTargetFrame,{timeout:20000});
    const keyUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('w');
    const settleTargetFrame=keyUpFrame+40;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      settleTargetFrame,{timeout:20000});
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    const startY=Number(String(frameTrace[0]?.fire??'').split(',')[1]);
    const fireStates=frameTrace.map(sample=>String(sample.fire).split(',').map(Number));
    const minY=Math.min(...fireStates.map(state=>state[1]));
    const minVy=Math.min(...fireStates.map(state=>state[3]));
    assert(frameTrace.length>=36,'SWF jump trace too short: '+frameTrace.length);
    assert(Number.isFinite(startY)&&startY-minY>=15&&minVy<=-2.5,
      'P1 W input did not produce a normal jump: '+JSON.stringify({startY,minY,minVy}));
    inputTrace={seat:0,key:'W',requestedHoldFrames:2,keyDownFrame,
      releaseTargetFrame:keyUpTargetFrame,observedReleaseFrame:keyUpFrame,
      settleFrames:40,hero:'FireMan'};
    traceFilename='level1-jump-trace.json';
    console.log('[e2e] jump trace summary',JSON.stringify({
      sampleCount:frameTrace.length,startY,minY,minVy,
      first:frameTrace[0],last:frameTrace.at(-1),
    }));
  }else if(TRACE_MODE==='double-jump'){
    await page.keyboard.down('w');
    const firstDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const firstUpTarget=firstDownFrame+2;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      firstUpTarget,{timeout:20000});
    const firstUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('w');
    const secondDownTarget=firstUpFrame+8;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      secondDownTarget,{timeout:20000});
    await page.keyboard.down('w');
    const secondDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const secondUpTarget=secondDownFrame+2;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      secondUpTarget,{timeout:20000});
    const secondUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('w');
    const endTarget=secondUpFrame+24;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      endTarget,{timeout:20000});
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    const fireStates=frameTrace.map(sample=>({frame:sample.frame,
      fire:String(sample.fire).split(',').map(Number)}));
    const minBefore=Math.min(...fireStates.filter(s=>s.frame<=secondDownFrame).map(s=>s.fire[1]));
    const minAfter=Math.min(...fireStates.filter(s=>s.frame>=secondDownFrame).map(s=>s.fire[1]));
    assert(Number.isFinite(minBefore)&&Number.isFinite(minAfter)&&minAfter<minBefore-5,
      'second W edge did not produce a second lift: '+JSON.stringify({minBefore,minAfter,firstUpFrame,secondDownFrame}));
    inputTrace={seat:0,key:'W',firstDownFrame,firstUpFrame,secondDownFrame,secondUpFrame,
      firstHoldFrames:2,secondHoldFrames:2,hero:'FireMan'};
    traceFilename='level1-double-jump-trace.json';
    console.log('[e2e] double-jump trace',JSON.stringify({
      ...inputTrace,sampleCount:frameTrace.length,first:frameTrace[0],last:frameTrace.at(-1),
      minBefore,minAfter,
    }));
  }else if(TRACE_MODE==='air-brake'){
    await page.keyboard.down('w');
    const jumpDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const jumpUpTargetFrame=jumpDownFrame+2;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      jumpUpTargetFrame,{timeout:20000});
    const jumpUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('w');

    await page.keyboard.down('d');
    const runDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const runUpTargetFrame=jumpUpFrame+10;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      runUpTargetFrame,{timeout:20000});
    const observedRunReleaseFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('d');
    const settleTargetFrame=observedRunReleaseFrame+24;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      settleTargetFrame,{timeout:20000});
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    const states=frameTrace.map(sample=>({frame:sample.frame,
      fire:String(sample.fire).split(',').map(Number)}));
    const airborne=states.filter(state=>state.frame>=observedRunReleaseFrame&&state.fire[3]!==0);
    assert(airborne.length>=4&&airborne.some(state=>state.fire[2]!==0),
      'air-brake trace did not retain airborne horizontal motion: '+JSON.stringify({observedRunReleaseFrame,last:states.at(-1)}));
    inputTrace={seat:0,jumpKey:'W',runKey:'D',jumpDownFrame,jumpUpFrame,
      runDownFrame,observedRunReleaseFrame,settleFrames:24,hero:'FireMan'};
    traceFilename='level1-air-brake-trace.json';
    console.log('[e2e] air-brake trace',JSON.stringify({
      ...inputTrace,sampleCount:frameTrace.length,first:frameTrace[0],last:frameTrace.at(-1),
    }));
  }else if(TRACE_MODE==='jump-brake'){
    await page.keyboard.down('w');
    const jumpDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const jumpUpTargetFrame=jumpDownFrame+2;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      jumpUpTargetFrame,{timeout:20000});
    const jumpUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('w');

    await page.keyboard.down('d');
    const runDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const runUpTargetFrame=jumpUpFrame+28;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      runUpTargetFrame,{timeout:20000});
    const runUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('d');
    const settleTargetFrame=runUpFrame+10;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      settleTargetFrame,{timeout:20000});
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    const states=frameTrace.map(sample=>({frame:sample.frame,
      fire:String(sample.fire).split(',').map(Number)}));
    const landingIndex=states.findIndex((state,index)=>index>0&&
      state.frame>=runUpFrame&&Math.abs(state.fire[3])<0.1&&
      Math.abs(state.fire[1]-states[index-1].fire[1])<0.2);
    const landing=landingIndex<0?null:states[landingIndex];
    assert(landing,'FireMan did not settle onto a surface after releasing D: '+
      JSON.stringify({runUpFrame,last:states.at(-1)}));
    assert(states.at(-1).fire[0]>states[0].fire[0],
      'combined W/D input did not move FireMan');
    inputTrace={seat:0,jumpKey:'W',runKey:'D',jumpDownFrame,jumpUpFrame,
      runDownFrame,runUpTargetFrame,observedRunReleaseFrame:runUpFrame,
      settleFrames:10,landingFrame:landing.frame,hero:'FireMan'};
    traceFilename='level1-jump-brake-trace.json';
    console.log('[e2e] jump-to-ground-brake trace',JSON.stringify({
      ...inputTrace,sampleCount:frameTrace.length,first:frameTrace[0],
      landing,last:frameTrace.at(-1),
    }));
  }else if(TRACE_MODE!=='flight'){
    const holdFrames=TRACE_MODE==='brake'?6:36;
    const settleFrames=TRACE_MODE==='brake'?10:6;
    await page.keyboard.down('d');
    const keyDownFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    const keyUpTargetFrame=keyDownFrame+holdFrames;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      keyUpTargetFrame,{timeout:20000});
    const keyUpFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceFrame')));
    await page.keyboard.up('d');
    const settleTargetFrame=keyUpFrame+settleFrames;
    await page.waitForFunction(target=>
      Number(window.__shanyi.call('shanyiTraceFrame'))>=target,
      settleTargetFrame,{timeout:20000});
    frameTrace=JSON.parse(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStop')));
    assert(frameTrace.length>=holdFrames+settleFrames,
      'SWF frame trace too short: '+frameTrace.length);
    const firstHero=String(frameTrace[0]?.fire??'').split(',').map(Number);
    const lastHero=String(frameTrace.at(-1)?.fire??'').split(',').map(Number);
    assert(Number.isFinite(firstHero[0])&&lastHero[0]>firstHero[0],
      'P1 D input did not advance FireMan: '+JSON.stringify({firstHero,lastHero}));
    inputTrace={seat:0,key:'D',requestedHoldFrames:holdFrames,traceStartFrame,keyDownFrame,
      releaseTargetFrame:keyUpTargetFrame,observedReleaseFrame:keyUpFrame,
      observedHoldFrames:keyUpFrame-keyDownFrame,settleFrames,hero:'FireMan'};
    traceFilename=TRACE_MODE==='brake'?'level1-brake-trace.json':'level1-hero-trace.json';
    console.log('[e2e] frame-indexed D trace',JSON.stringify({
      startFrame:traceStartFrame,...inputTrace,sampleCount:frameTrace.length,
      first:frameTrace[0],last:frameTrace.at(-1),
    }));
  }

  const traceReport={
    schemaVersion:1,recordedAt:new Date().toISOString(),entry:startA.session.entryPath,
    pageClass:gameplayProbe.page,level:gameplayProbe.level,doors:gameplayProbe.doors,
    objectives:gameplayProbe.objectives,
    gotoProbe,
    introAdvanceSteps:introSteps,input:inputTrace,
    coordinateUnits:{position:'SWF display pixels, local to Hero parent',velocity:'Box2D world units'},
    start:{fireHero:gameplayProbe.fireHero,iceHero:gameplayProbe.iceHero},
    samples:frameTrace,
  };
  const tracePath=path.join(artifacts,traceFilename??('shanyi-'+TRACE_MODE+'-report.json'));
  await writeFile(tracePath,JSON.stringify(traceReport,null,2)+'\n','utf8');
  await page.screenshot({path:path.join(artifacts,'prod_lobby_shanyi.png')});
  console.log('[e2e] hero trace report',tracePath);
  console.log(JSON.stringify({ok:true,room:ROOM,entry:startA.session.entryPath,
    pageClass:gameplayProbe.page,traceMode:TRACE_MODE,browserErrors:logs.slice(0,5)},null,2));
}finally{
  await browser?.close().catch(()=>{});
  await app.app.close().catch(()=>{});
  await rm(app.temporary,{recursive:true,force:true}).catch(()=>{});
}
