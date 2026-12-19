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
// poll for seed chooser ready
const t0=Date.now(); let ready=false;
for(let i=0;i<40;i++){
  await page.waitForTimeout(500);
  const s=await page.evaluate(async()=>{ try{ const C=await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component; return {max:c.maxSlotCount, CFs:c.CFs.length, sc:!!c.seedChooser, laid:c.laid, chooser:c.seedChooser?.CFs?.map(x=>x.Type), lp: (await System.import('chunks:///_virtual/levelController.ts')).LevelPlay}; }catch(e){return {err:String(e)}} });
  if(i%4===0) console.log('poll',i,(Date.now()-t0)/1000,JSON.stringify(s).slice(0,200));
  if(s.max>0 && s.sc){ ready=true; console.log('READY at', (Date.now()-t0)/1000, JSON.stringify(s).slice(0,240)); break; }
}
console.log('ready',ready);
const r2 = await page.evaluate(async()=>{
  const r={}; try{
    const C=await System.import('chunks:///_virtual/Cards.ts'); const c=C.Cards.component;
    r.before={max:c.maxSlotCount,CFs:c.CFs.length, laid:c.laid};
    const avail=c.seedChooser.CFs.map(x=>x.Type);
    r.avail=avail;
    for(const t of avail){ c.addCardByPlantTypeFromSeedbank(t); }
    r.after={max:c.maxSlotCount,CFs:c.CFs.map(x=>x.Type), startable:c.GameStartable()};
    const LC=await System.import('chunks:///_virtual/levelController.ts');
    LC.LevelPlay.component.letsRock();
    r.rocked=LC.LevelPlay.component.rocked;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400); }
  return r;
});
console.log('R2='+JSON.stringify(r2));
await page.waitForTimeout(5000);
const r3=await page.evaluate(async()=>{
  const r={}; try{
    const LC=await System.import('chunks:///_virtual/levelController.ts'); const c=LC.LevelPlay.component;
    r.lp={started:c.gameStarted, gaming:c.gaming, rocked:c.rocked, letsRocked:LC.LevelPlay.letsRocked, wave:c.currentWave};
    const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun=SC.SunCount.component.CurrentValue;
    const UI=await System.import('chunks:///_virtual/UI.ts'); r.idx=UI.UIInGame.component.index;
    UI.UIInGame.component.tryChangingIndex(0); r.idx2=UI.UIInGame.component.index;
    const SQ=await System.import('chunks:///_virtual/Square.ts');
    SQ.Square.getLnC(2,2).PlaceUIPlant();
    r.called=true;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,400); }
  return r;
});
console.log('R3='+JSON.stringify(r3));
await page.waitForTimeout(1800);
const r4=await page.evaluate(async()=>{
  const r={}; try{
    const SC=await System.import('chunks:///_virtual/SunCount.ts'); r.sun=SC.SunCount.component.CurrentValue;
    const SQ=await System.import('chunks:///_virtual/Square.ts'); r.plants=SQ.Square.getLnC(2,2).getAllPlants().map(p=>({t:p.Plant_Type,hp:p.health}));
    const CM=await System.import('chunks:///_virtual/CharacterManager.ts');
    const node=cc.find('Canvas/CharacterManager')||cc.find('CharacterManager');
    r.node=!!node; const cm=node?.getComponent(CM.CharacterManager); r.cm=!!cm;
    r.pools=cm?{plants:cm.plantPool.length,zombies:cm.zombiePool.length,suns:cm.sunPool?.length}:null;
    const dr = cc.find('Droppings'); r.dr=!!dr;
    const pm = cc.find('ProjectileManager'); r.pm=!!pm;
    r.keys = Object.keys(cc.director.getScene()?.children||{}).length;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,300); }
  return r;
});
console.log('R4='+JSON.stringify(r4));
await page.screenshot({path:'local/pvz2-gardendless/dev/probe3.png'});
console.log('logs', logs.filter(x=>x.includes('PAGEERROR')||x.includes('error')).slice(0,8));
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,2500))]); process.exit(0);
