import { chromium } from 'playwright';
const browser = await chromium.launch({headless:true, args:['--no-proxy-server','--autoplay-policy=no-user-gesture-required','--mute-audio']});
const ctx = await browser.newContext({viewport:{width:1280,height:720}});
const page = await ctx.newPage();
const logs=[]; page.on('console', m=>{ logs.push(m.type()+': '+m.text().slice(0,200)); });
page.on('pageerror', e=>logs.push('PAGEERROR: '+String(e).slice(0,300)));
await page.goto('http://127.0.0.1:8124/', {waitUntil:'domcontentloaded', timeout:90000});
await page.waitForFunction(()=>window.cc && cc.director && cc.director.getScene && cc.director.getScene(), null, {timeout:60000});
await page.waitForTimeout(5000);
await page.mouse.click(1044,124).catch(()=>{}); await page.waitForTimeout(400);
await page.evaluate(async()=>{
  const K = await System.import('chunks:///_virtual/KeyListener.ts');
  await K.KeyListener.GoToWorldmap(); await new Promise(r=>setTimeout(r, 3500));
  await K.KeyListener.goToLevel(['egypt1'], [], false, false);
});
await page.waitForFunction(()=>cc.director.getScene()?.name==='inGameScene', null, {timeout:20000}).catch(()=>{});
await page.waitForTimeout(3000);
// drive past intro narration & camera to seed chooser
let max=0, laid=false;
for(let i=0;i<30;i++){
  await page.waitForTimeout(500);
  const s=await page.evaluate(async(first)=>{ const r={}; try{
    const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component;
    const C=await System.import('chunks:///_virtual/Cards.ts'); const cards=C.Cards.component;
    if(c && c.levelObjectiveShower?.node?.active && !c.levelObjectiveShower.faded) c.levelObjectiveShower.continue();
    if(first) c.judgeMoveCamera();
    r.max=cards?.maxSlotCount; r.laid=cards?.laid; r.intro=c?.isIntroNarrating; r.zdisp=c?.zombiesOnDisplayed?.length; r.started=c?.gameStarted;
  }catch(e){ r.err=String(e) } return r; }, i===0);
  if(i%4===0) console.log('poll',i,JSON.stringify(s));
  if(s.max>0 && s.laid){ max=s.max; laid=true; break; }
}
console.log('chooser ready', max, laid);
const r2=await page.evaluate(async()=>{ const r={}; try{
  const C=await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component;
  r.avail=c.seedChooser.CFs.map(x=>x.Type);
  for(const cf of [...c.seedChooser.CFs]){ if(c.CFs.length<c.maxSlotCount) c.addCardByPlantTypeFromSeedbank(cf.Type); }
  r.CFs=c.CFs.map(x=>x.Type); r.startable=c.GameStartable();
  const LC=await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); r.rocked=LC.LevelPlay.component.rocked;
}catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400) } return r; });
console.log('R2='+JSON.stringify(r2));
let started=false;
for(let i=0;i<30;i++){
  await page.waitForTimeout(500);
  const s=await page.evaluate(async()=>{ const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component; return {started:c.gameStarted,gaming:c.gaming,wave:c.currentWave}; });
  if(s.started){ started=true; console.log('STARTED at',i,JSON.stringify(s)); break; }
}
console.log('started',started);
if(started){
  const r3=await page.evaluate(async()=>{ const r={}; try{
    const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun0=SC.SunCount.component.CurrentValue;
    const UI=await System.import('chunks:///_virtual/UI.ts'); UI.UIInGame.component.tryChangingIndex(0); r.idx=UI.UIInGame.component.index;
    const SQ=await System.import('chunks:///_virtual/Square.ts'); SQ.Square.getLnC(2,2).PlaceUIPlant(); r.placed=true;
    await new Promise(r=>setTimeout(r,800));
    r.sun1=SC.SunCount.component.CurrentValue;
    r.plants=SQ.Square.getLnC(2,2).getAllPlants().map(p=>({t:p.Plant_Type,hp:p.health}));
    const CM=await System.import('chunks:///_virtual/CharacterManager.ts');
    r.cmNodeFound=['Canvas/CharacterManager','Canvas/FrontYard/CharacterManager','CharacterManager'].map(p=>!!cc.find(p));
    const canvas=cc.find('Canvas'); r.children=canvas.children.map(x=>x.name).filter(n=>/Character|Drop|Project|Lawn|FrontYard/i.test(n));
    r.pm=!!(cc.find('Canvas/ProjectileManager')||cc.find('ProjectileManager'));
    // look up CharacterManager component anywhere via scene traversal names
    let found=null; const walk=(n,d)=>{ if(found||d>6||!n) return; if(/CharacterManager/i.test(n.name)) found=n; (n.children||[]).forEach(ch=>walk(ch,d+1)); }; walk(cc.director.getScene(),0); r.cmFound=!!found; r.cmPath=found?found.name:null;
    if(found){ const cm=found.getComponent(CM.CharacterManager); r.cm=!!cm; r.pools=cm?{plants:cm.plantPool.length,zombies:cm.zombiePool.length,sunPool:cm.sunPool?.length}:null; const pl=cm?.plantPool?.[0]; if(pl){ r.plantKeys=Object.keys(pl).sort().slice(0,80); r.plant={type:pl.Plant_Type,hp:pl.health,dead:pl.dead,db:!!pl.db,x:pl.node?.worldPosition?.x,y:pl.node?.worldPosition?.y}; } }
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400) } return r; });
  console.log('R3='+JSON.stringify(r3));
  await page.waitForTimeout(1500);
  await page.screenshot({path:'dev/probe6.png'});
}
console.log('LOGS_ERR', logs.filter(x=>/PAGEERROR|error/i.test(x)).slice(0,8));
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,2500))]); process.exit(0);
