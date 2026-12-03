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
  assert(['run','jump','brake','jump-brake','air-brake','double-jump','goto','goto-teleport','level-chain','flight'].includes(TRACE_MODE),
    'unknown Shanyi trace mode: '+TRACE_MODE);
  const traceStartFrame=Number(await page.evaluate(()=>window.__shanyi.call('shanyiTraceStart')));
  assert(Number.isFinite(traceStartFrame),'SWF frame trace did not start');
  // Diagnostic entry for levels >= 5 (Path B of the 2026-12-01 task). This is NOT normal
  // progression: it writes Conf.nowConf.currentLevel, returns to MainPage through the on-screen
  // return button, then presses start, which builds Level<currentLevel>. Recorded in the report.
  let diagnosticStart=null;
  const startLevel=Number(process.env.E2E_SHANYI_START_LEVEL||'1');
  if(startLevel>1&&(TRACE_MODE==='level-chain'||TRACE_MODE==='flight')){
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
    const readPage=()=>page.evaluate(()=>window.__shanyi.queryPage());
    const waitForPage=async(expected,maxSteps=30)=>{
      let current=String(await readPage());
      for(let i=0;i<maxSteps&&current!==expected;i++){
        await page.waitForTimeout(300);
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
      await page.evaluate(level=>window.__shanyi.call('shanyiSetCurrentLevel',level),target);
      let back=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','returnButton'));
      let mainPage=await waitForPage('MainPage',10);
      if(mainPage!=='MainPage'){
        back=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','returnButton'));
        mainPage=await waitForPage('MainPage',20);
      }
      const cont=await page.evaluate(()=>window.__shanyi.call('shanyiClickPageChild','continueButton'));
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
    const flightTest=async()=>{
      const iceState=()=>peerForIce.evaluate(()=>window.__shanyi.call('shanyiHeroState',1));
      const confAtStart=await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'));
      // The wing pickup can leave IceMan mid-air; the jump-edge test only works from the ground.
      const landing=[];
      for(let i=0;i<14;i++){
        const raw=String(await iceState());
        const parts=raw.split(',').map(Number);
        landing.push({t:i*250,state:raw});
        if(Number.isFinite(parts[3])&&Math.abs(parts[3])<0.3&&i>1)break;
        await peerForIce.waitForTimeout(250);
      }
      const sample=async(list,t0)=>list.push({t:Date.now()-t0,state:await iceState()});
      await peerForIce.waitForTimeout(900);
      // 对照组：单跳后不按住，自由下落，vy 应持续增大。
      const control=[];
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,true),38);
      await peerForIce.waitForTimeout(120);
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,false),38);
      let t0=Date.now();
      for(let i=0;i<14;i++){await peerForIce.waitForTimeout(120);await sample(control,t0);}
      await peerForIce.waitForTimeout(900);
      // 实验组：起跳+二段跳（复用已验证的 120ms 按压/600ms 间隔时序），随后持续按住 ArrowUp 约2秒。
      const jumpTrace=[];
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,true),38);
      await peerForIce.waitForTimeout(120);
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,false),38);
      t0=Date.now();
      for(let i=0;i<5;i++){await peerForIce.waitForTimeout(120);await sample(jumpTrace,t0);}
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,true),38);
      await peerForIce.waitForTimeout(120);
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,false),38);
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,true),38);
      const flight=[];
      const holdStart=Date.now();
      for(let i=0;i<17;i++){await peerForIce.waitForTimeout(120);await sample(flight,holdStart);}
      await peerForIce.evaluate(code=>window.__shanyi.call('shanyiKey',code,false),38);
      const release=[];
      t0=Date.now();
      for(let i=0;i<6;i++){await peerForIce.waitForTimeout(120);await sample(release,t0);}
      const vyOf=list=>list.map(s=>String(s.state).split(',').map(Number)[3]).filter(Number.isFinite);
      const controlVy=vyOf(control),flightVy=vyOf(flight),releaseVy=vyOf(release);
      const maxOf=arr=>arr.length?Math.max(...arr):null;
      const minOf=arr=>arr.length?Math.min(...arr):null;
      return {landing,control,jumpTrace,flight,release,conf:{before:confAtStart,
        after:await peerForIce.evaluate(()=>window.__shanyi.call('shanyiConf'))},summary:{
        controlMaxFallVy:maxOf(controlVy),flightMaxFallVy:maxOf(flightVy),
        flightMinVy:minOf(flightVy),releaseMaxFallVy:maxOf(releaseVy),
        flightHoverSamples:flightVy.filter(v=>Math.abs(v)<1).length,
        flightSamples:flightVy.length}};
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
      for(const t of tryList.slice(0,5)){
        const tx=Number.isFinite(t.bx)?t.bx+t.bw/2:t.x;
        const ty=Number.isFinite(t.by)?t.by+t.bh/2:t.y;
        const steps=await teleportBoth(tx,ty);
        await page.waitForTimeout(900);
        lines=await readChildrenLines();
        dlg=findChildClass(lines,'Dialogue2');
        if(dlg.length){phase.triggerUsed=t.line;phase.triggerTarget={x:tx,y:ty};
          phase.triggerSteps=steps;break;}
        phase.triggerSteps=(phase.triggerSteps||[]).concat(steps);
      }
      phase.dialogue={appeared:dlg.length>0,line:dlg[0]?dlg[0].line:null};
      // B. 点击画布中心推进 Dialogue2，直到对话 MC 被 Util.remove 移除（=boss 已激活）。
      const box=await page.locator('canvas').first().boundingBox();
      const cx=box.x+box.width/2,cy=box.y+box.height/2;
      const clicks=[];
      for(let i=0;i<16;i++){
        const d=findChildClass(await readChildrenLines(),'Dialogue2');
        if(!d.length){clicks.push({i,done:true});break;}
        await page.mouse.click(cx,cy,{delay:60});
        await page.waitForTimeout(420);
        clicks.push({i,clicked:true});
      }
      phase.dialogue.clicks=clicks;
      await page.waitForTimeout(600);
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
      phase.icePark=await teleportIceOnly(iceSpawn.x,iceSpawn.y);
      await page.waitForTimeout(400);
      if(process.env.E2E_SHANYI_L4_LASER==='1'){
        // Ray-shooter strategy: press the physical button with FireMan, pick the beam that crosses
        // the boss, then repeat press/release until blood reaches 0 and ga10 opens.
        phase.laser=await laserBossAttempt();
        console.log('[e2e] Level4 laser result killed',phase.laser.killed,
          'blood',phase.laser.bloodStart,'->',phase.laser.bloodEnd,
          'chosen',JSON.stringify(phase.laser.chosen),'stopped',phase.laser.stopped);
        if(phase.laser.killed){
          // die() runs sprite frame 118 at frameRate 15 (~8s) before ga10.jihuo flips and boss1 removes.
          for(let k=0;k<60;k++){
            await page.waitForTimeout(300);
            const objText=await page.evaluate(()=>window.__shanyi.call('shanyiObjectives'));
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
    let iceWingCount=0;
    let consecutiveFailures=0;
    for(let step=0;step<20;step++){
      if(Date.now()-chainStart>Number(process.env.E2E_SHANYI_CHAIN_BUDGET_MS||12*60*1000)){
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
          wingRecord.flightTest=await flightTest();
          chain.flight=wingRecord.flightTest;
          console.log('[e2e] chain flight summary',JSON.stringify(chain.flight.summary));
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
      // Level2 满地钉（伸缩地钉发射器），地面直线传送会踩钉致死（两次实测切到 UpLoadScorePage=game over）。
      // 先在高空（goto 顶上方 80px）水平移到 goto 左侧，再垂直落入区域，避开地面钉阵。
      if(state.page==='Level2'){
        const highY=goto.y-80;
        const liftSteps=await teleportBoth(goto.x+30,highY);
        const dropSteps=await teleportBoth(goto.x+30,goto.y+gotoH-25);
        await page.waitForTimeout(700);
        const after=await readChainState();
        const afterGoto=parseObjectives(after.objectives).find(p=>p.kind==='goto');
        attempts.push({targetY:'high-approach',highY,liftSteps,dropSteps,page:after.page,
          haveHeros:afterGoto?.haveHeros??false,delayTime:afterGoto?.delayTime??null,
          fire:after.fire,ice:after.ice,fireFlags:after.fireFlags,iceFlags:after.iceFlags});
        if(after.page!==state.page||(afterGoto&&(afterGoto.haveHeros||afterGoto.delayTime<50)))
          entered=true;
      }
      for(const cy of candidates){
        if(entered)break;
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
      // Level5 实测进入时就 haveHeros=true、delayTime=2715（约 90s @30fps），所以等待长度要按
      // 实际 delayTime 反推，否则 9.6s 的固定窗口会把它误判成卡关。
      const delayFrames=Number.isFinite(goto.delayTime)?goto.delayTime:50;
      const settleMax=Math.max(32,Math.min(420,Math.ceil((delayFrames/30*1000)/300)+40));
      const settle=[];
      for(let i=0;i<settleMax;i++){
        await page.waitForTimeout(300);
        const s=await readChainState();
        settle.push({t:(i+1)*300,page:s.page,objectives:s.objectives});
        if(s.page!==state.page){
          record.transitionReached=true;record.reachedPage=s.page;
          // 切关瞬间立即读新关快照并拾翼：翼对象只在切关后短暂存在于 objectives/children，
          // 等到下一轮迭代（700ms 后）再读会漏掉（Level2 第一枚冰翼实测漏检）。
          const snap=await readChainState();
          record.nextObjectives=snap.objectives;
          record.nextTargets=await collectTargets();
          for(const wing of parseObjectives(snap.objectives)
            .filter(p=>p.kind==='wing'&&p.type==='ice'&&Number.isFinite(p.x))){
            const pickup=await pickupIceWing(wing);
            if(pickup.picked)iceWingCount++;
            const wingRecord={level:snap.page,line:wing.line,x:wing.x,y:wing.y,
              picked:pickup.picked,iceWingIndex:pickup.picked?iceWingCount:null,
              steps:pickup.steps,early:true,confBefore:pickup.confBefore,confAfter:pickup.confAfter};
            chain.wings.push(wingRecord);
            console.log('[e2e] chain wing(early)',snap.page,wing.line,'picked',pickup.picked,'index',iceWingCount);
            if(pickup.picked&&/girlCanFly=true/.test(String(pickup.confAfter))&&!chain.flight){
              wingRecord.flightTest=await flightTest();
              chain.flight=wingRecord.flightTest;
              console.log('[e2e] chain flight summary',JSON.stringify(chain.flight.summary));
            }
          }
          break;
        }
      }
      record.settle=settle;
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
      secondIceWing:secondIceWing?{level:secondIceWing.level,x:secondIceWing.x,y:secondIceWing.y,
        line:secondIceWing.line}:null,
      summary:{levelsVisited:chain.levels.length,
        transitions:chain.levels.filter(l=>l.transitionReached).length,
        iceWingsPicked:chain.wings.filter(w=>w.picked).length,
        bossDefeated:chain.boss?chain.boss.jihuoTrue:false,
        bossStompAttempts:chain.boss?chain.boss.attempts.length:0,
        secondIceWingLevel:secondIceWing?secondIceWing.level:null,
        flightSummary:chain.flight?chain.flight.summary:null}};
    // 新报告文件，不覆盖旧 shanyi-level-chain-report.json。
    const chainPath=path.join(REPO_ROOT,'local','tmp','shanyi-level-chain-boss-report.json');
    await writeFile(chainPath,JSON.stringify(chainReport,null,2)+'\n','utf8');
    console.log('[e2e] level chain boss report',chainPath);
    console.log('[e2e] level chain summary',JSON.stringify(chainReport.summary));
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
