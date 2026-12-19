import { chromium } from 'playwright';
const browser = await chromium.launch({headless:true, args:['--no-proxy-server','--autoplay-policy=no-user-gesture-required','--mute-audio']});
const ctx = await browser.newContext({viewport:{width:1280,height:720}});
const page = await ctx.newPage();
const logs=[]; page.on('console', m=>{ if(logs.length<20) logs.push(m.type()+': '+m.text().slice(0,200)); });
page.on('pageerror', e=>logs.push('PAGEERROR: '+String(e).slice(0,240)));
await page.goto('http://127.0.0.1:8124/', {waitUntil:'domcontentloaded', timeout:90000});
await page.waitForFunction(()=>window.cc && cc.director && cc.director.getScene && cc.director.getScene(), null, {timeout:60000});
await page.waitForTimeout(5000);
await page.evaluate(async()=>{
  const K = await System.import('chunks:///_virtual/KeyListener.ts');
  await K.KeyListener.GoToWorldmap();
  await new Promise(r=>setTimeout(r, 3500));
  await K.KeyListener.goToLevel(['egypt1'], [], false, false);
});
await page.waitForFunction(()=>cc.director.getScene()?.name==='inGameScene', null, {timeout:20000}).catch(()=>{});
await page.waitForTimeout(5000);
const r1 = await page.evaluate(async()=>{
  const r={};
  const C = await System.import('chunks:///_virtual/Cards.ts');
  r.cardKeys=Object.keys(C);
  const UI = await System.import('chunks:///_virtual/UI.ts');
  r.uiKeys=Object.keys(UI);
  const c=C.Cards.component;
  r.comp={maxSlot:c.maxSlotCount, CFs:c.CFs.length, seedChooser:!!c.seedChooser, scCFs:c.seedChooser?.CFs?.map(x=>x.Type).slice(0,30), currentPlantTypes:c.CurrentPlantTypes?.slice(0,20)};
  return r;
});
console.log('R1='+JSON.stringify(r1));
const r2 = await page.evaluate(async()=>{
  const r={}; const C = await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component;
  try{
    const avail=c.seedChooser.CFs.map(x=>x.Type);
    r.avail=avail.slice(0,40);
    const pick=['sunflower','peashooter','wallnut','potatomine','bloomerang','cabbagepult'].filter(t=>avail.includes(t));
    r.pick=pick;
    for(const t of pick){ const ca=c.addCardByPlantTypeFromSeedbank(t); }
    r.afterPick={CFs:c.CFs.map(x=>x.Type), startable:c.GameStartable()};
    const LC=await System.import('chunks:///_virtual/levelController.ts');
    LC.LevelPlay.component.letsRock();
    r.calledLetsRock=true;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400); }
  return r;
});
console.log('R2='+JSON.stringify(r2));
await page.waitForTimeout(4500);
const r3 = await page.evaluate(async()=>{
  const r={};
  try{
    const LC=await System.import('chunks:///_virtual/levelController.ts');
    const c=LC.LevelPlay.component;
    r.lp={started:c.gameStarted, letsRocked:LC.LevelPlay.letsRocked, rocked:c.rocked, gaming:c.gaming, wave:c.currentWave, waves:c.waveManagerProps.Waves.length};
    const SC=await System.import('chunks:///_virtual/SunCount.ts');
    r.sun=SC.SunCount.component.CurrentValue;
    const C = await System.import('chunks:///_virtual/Cards.ts');
    r.CFs=C.Cards.component.CFs.map(x=>({t:x.Type,cost:x.SUNCOST,type:x.Type}));
    const UI=await System.import('chunks:///_virtual/UI.ts');
    r.idx=UI.UIInGame.component.index;
    UI.UIInGame.component.tryChangingIndex(0);
    r.idx2=UI.UIInGame.component.index;
    const SQ=await System.import('chunks:///_virtual/Square.ts');
    r.lncHas=typeof SQ.Square.getLnC(2,2).PlaceUIPlant;
    SQ.Square.getLnC(2,2).PlaceUIPlant();
    r.calledPlace=true;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400); }
  return r;
});
console.log('R3='+JSON.stringify(r3));
await page.waitForTimeout(1500);
const r4 = await page.evaluate(async()=>{
  const r={};
  try{
    const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun=SC.SunCount.component.CurrentValue;
    const SQ=await System.import('chunks:///_virtual/Square.ts');
    r.lncPlants=SQ.Square.getLnC(2,2).getAllPlants().map(p=>({t:p.Plant_Type,hp:p.health,dead:p.dead,id:Object.keys(p).filter(k=>/id/i.test(k)).slice(0,5)}));
    const CM=await System.import('chunks:///_virtual/CharacterManager.ts');
    const cm=cc.find('CharacterManager').getComponent(CM.CharacterManager);
    r.pools={plants:cm.plantPool.length, zombies:cm.zombiePool.length, hypno:cm.hypnoZombiePool.length, sunPool:cm.sunPool?.length};
    r.firstPlant = cm.plantPool[0] ? Object.keys(cm.plantPool[0]).slice(0,40) : null;
    const D=await System.import('chunks:///_virtual/Droppings.ts');
    const dr=cc.find('Droppings').getComponent(D.Droppings);
    r.sunPool=dr?dr.sunPool.length:null;
    const PM=await System.import('chunks:///_virtual/ProjectileManager.ts');
    r.pmKeys=Object.keys(PM);
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400); }
  return r;
});
console.log('R4='+JSON.stringify(r4));
await page.screenshot({path:'local/pvz2-gardendless/dev/probe2.png'});
console.log('logs', logs.slice(0,10));
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,2500))]); process.exit(0);
