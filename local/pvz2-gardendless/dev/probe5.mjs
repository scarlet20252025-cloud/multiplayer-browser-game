import { chromium } from 'playwright';
const browser = await chromium.launch({headless:true, args:['--no-proxy-server','--autoplay-policy=no-user-gesture-required','--mute-audio']});
const ctx = await browser.newContext({viewport:{width:1280,height:720}});
const page = await ctx.newPage();
const logs=[]; page.on('console', m=>{ logs.push(m.type()+': '+m.text().slice(0,200)); });
page.on('pageerror', e=>logs.push('PAGEERROR: '+String(e).slice(0,300)));
await page.goto('http://127.0.0.1:8124/', {waitUntil:'domcontentloaded', timeout:90000});
await page.waitForFunction(()=>window.cc && cc.director && cc.director.getScene && cc.director.getScene(), null, {timeout:60000});
await page.waitForTimeout(5000);
await page.evaluate(async()=>{
  const K = await System.import('chunks:///_virtual/KeyListener.ts');
  await K.KeyListener.GoToWorldmap(); await new Promise(r=>setTimeout(r, 3500));
  await K.KeyListener.goToLevel(['egypt1'], [], false, false);
});
await page.waitForFunction(()=>cc.director.getScene()?.name==='inGameScene', null, {timeout:20000}).catch(()=>{});
await page.waitForTimeout(3500);
const s1=await page.evaluate(async()=>{ const r={}; try{
  const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component;
  const UI=await System.import('chunks:///_virtual/UI.ts'); const C=await System.import('chunks:///_virtual/Cards.ts');
  r.lp={chooseCardMode:LC.LevelPlay.chooseCardMode, letsRocked:LC.LevelPlay.letsRocked, started:c.gameStarted, intro:!!c.levelIntroProps, introKeys:c.levelIntroProps?Object.keys(c.levelIntroProps).slice(0,20):null, zdisp:c.zombiesOnDisplayed.length, ztypes:c._zombieTypesToShow, objActive:!!c.levelObjectiveShower?.node?.active, preTips:UI.UIInGame.component.preStartTips?.length, narr:c.isIntroNarrating, airRaid:!!c.AirRaidChooser?.node?.active, difficulty:c.difficulty, levelProgress:c._levelProgressPercentage, gamedTime:c.gamedTime};
  r.cards={plantsCanBeChosen:C.Cards.component.plantsCanBeChosen?.slice(0,20), max:C.Cards.component.maxSlotCount};
  r.hasJudge=typeof c.judgeMoveCamera, hasMove=typeof c.moveCamera;
}catch(e){r.err=String(e)+' '+(e.stack||'').slice(0,300)} return r; });
console.log('S1='+JSON.stringify(s1));
const s2=await page.evaluate(async()=>{ const r={}; try{
  const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component;
  c.judgeMoveCamera(); r.calledJudge=true;
  await new Promise(r=>setTimeout(r,2500));
  const C=await System.import('chunks:///_virtual/Cards.ts');
  r.after={max:C.Cards.component.maxSlotCount, laid:C.Cards.component.laid, objActive:!!c.levelObjectiveShower?.node?.active, faded:c.levelObjectiveShower?.faded, zdisp:c.zombiesOnDisplayed.length, introNarr:c.isIntroNarrating};
}catch(e){r.err=String(e)+' '+(e.stack||'').slice(0,300)} return r; });
console.log('S2='+JSON.stringify(s2));
await page.waitForTimeout(3000);
const s3=await page.evaluate(async()=>{ const r={}; try{ const C=await System.import('chunks:///_virtual/Cards.ts'); r.cards={max:C.Cards.component.maxSlotCount, laid:C.Cards.component.laid, sc:!!C.Cards.component.seedChooser}; const LC=await System.import('chunks:///_virtual/levelController.ts'); r.started=LC.LevelPlay.component.gameStarted; }catch(e){r.err=String(e)} return r; });
console.log('S3='+JSON.stringify(s3));
console.log('LOGERRORS', logs.filter(x=>/error|PAGEERROR|unhandled/i.test(x)).slice(0,10));
await page.screenshot({path:'local/pvz2-gardendless/dev/probe5.png'});
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,2500))]); process.exit(0);
