import { chromium } from 'playwright';
const browser = await chromium.launch({headless:true, args:['--no-proxy-server','--autoplay-policy=no-user-gesture-required','--mute-audio']});
const ctx = await browser.newContext({viewport:{width:1280,height:720}});
const page = await ctx.newPage();
const logs=[]; page.on('console', m=>{ if(logs.length<30) logs.push(m.type()+': '+m.text().slice(0,200)); });
page.on('pageerror', e=>logs.push('PAGEERROR: '+String(e).slice(0,300)));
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
let ready=false;
for(let i=0;i<50;i++){
  await page.waitForTimeout(500);
  const s=await page.evaluate(async()=>{ try{
    const C=await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component;
    const LC=await System.import('chunks:///_virtual/levelController.ts'); const ctrl=LC.LevelPlay.component;
    if(c && !c.seedChooser && ctrl && i<3){}
    const ob=ctrl?.levelObjectiveShower;
    let continued=false;
    if(ob && ob.node && ob.node.active && !ob.faded && !ob.playingTween){ ob.continue(); continued=true; }
    return {max:c?.maxSlotCount, CFs:c?.CFs?.length, sc:!!c?.seedChooser, laid:c?.laid, objActive:!!ob?.node?.active, faded:ob?.faded, cont:continued};
  }catch(e){return {err:String(e)}} });
  if(i%3===0) console.log('poll',i,JSON.stringify(s));
  if(s.cont) console.log('continued objective at',i);
  if(s.max>0 && s.laid){ ready=true; console.log('READY',JSON.stringify(s)); break; }
}
console.log('ready',ready);
const r2=await page.evaluate(async()=>{ const r={}; try{
  const C=await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component;
  const avail=c.seedChooser.CFs.map(x=>x.Type); r.avail=avail;
  c.seedChooser.CFs.forEach(x=>{ if(c.CFs.length<c.maxSlotCount) c.addCardByPlantTypeFromSeedbank(x.Type); });
  r.after={max:c.maxSlotCount,CFs:c.CFs.map(x=>x.Type), startable:c.GameStartable()};
  const LC=await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); r.rocked=true;
}catch(e){r.err=String(e)+' '+(e.stack||'').slice(0,400)} return r; });
console.log('R2='+JSON.stringify(r2));
await page.waitForTimeout(4500);
const r3=await page.evaluate(async()=>{ const r={}; try{
  const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component;
  r.lp={started:c.gameStarted,gaming:c.gaming,wave:c.currentWave,waves:c.waveManagerProps.Waves.length};
  const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun=SC.SunCount.component.CurrentValue;
  const UI=await System.import('chunks:///_virtual/UI.ts'); UI.UIInGame.component.tryChangingIndex(0); r.idx=UI.UIInGame.component.index;
  const SQ=await System.import('chunks:///_virtual/Square.ts'); SQ.Square.getLnC(2,2).PlaceUIPlant(); r.placed=true;
  const CM=await System.import('chunks:///_virtual/CharacterManager.ts');
  const node=cc.find('Canvas/CharacterManager'); r.cmNode=!!node;
  if(node){ const cm=node.getComponent(CM.CharacterManager); r.cm=!!cm; r.cmKeys=Object.keys(cm).slice(0,40); r.exports=Object.keys(CM); }
  r.canvasChildren=cc.find('Canvas').children.map(x=>x.name).slice(0,30);
}catch(e){r.err=String(e)+' '+(e.stack||'').slice(0,300)} return r; });
console.log('R3='+JSON.stringify(r3));
await page.waitForTimeout(2000);
const r4=await page.evaluate(async()=>{ const r={}; try{
  const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun=SC.SunCount.component.CurrentValue;
  const SQ=await System.import('chunks:///_virtual/Square.ts'); r.lncPlants=SQ.Square.getLnC(2,2).getAllPlants().map(p=>({t:p.Plant_Type,hp:p.health}));
  const CM=await System.import('chunks:///_virtual/CharacterManager.ts'); const cm=cc.find('Canvas/CharacterManager').getComponent(CM.CharacterManager);
  const pl=cm.plantPool[0]; if(pl){ r.plantKeys=Object.keys(pl).slice().sort(); r.plant={type:pl.Plant_Type, hp:pl.health, x:pl.worldPositionX, y:pl.worldPositionY, dead:pl.dead, net:pl.__netId, db:!!pl.db, anim:pl.db?.armature?.animation?.lastAnimationName||pl.db?.animationName, node:pl.node?.name, pos: pl.node?.worldPosition, l:pl.plantInLnC?.lIndex, c:pl.plantInLnC?.cIndex}; }
  r.pools={plants:cm.plantPool.length,zombies:cm.zombiePool.length,hypno:cm.hypnoZombiePool.length,sunPool:cm.sunPool?.length};
  const D=await System.import('chunks:///_virtual/Droppings.ts'); r.dropExports=Object.keys(D);
  const dr=cc.find('Canvas/Droppings')||cc.find('Droppings'); r.drNode=!!dr;
  const PM=await System.import('chunks:///_virtual/ProjectileManager.ts'); r.pmExports=Object.keys(PM);
}catch(e){r.err=String(e)+' '+(e.stack||'').slice(0,300)} return r; });
console.log('R4='+JSON.stringify(r4));
await page.screenshot({path:'local/pvz2-gardendless/dev/probe4.png'});
console.log('logs', logs.filter(x=>x.includes('PAGEERROR')).slice(0,5));
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,2500))]); process.exit(0);
