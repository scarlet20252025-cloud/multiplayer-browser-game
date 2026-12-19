import { chromium } from 'playwright';
const browser = await chromium.launch({headless:true, args:['--no-proxy-server','--autoplay-policy=no-user-gesture-required','--mute-audio']});
const ctx = await browser.newContext({viewport:{width:1280,height:720}});
const page = await ctx.newPage();
const logs=[]; page.on('console', m=>{ if(logs.length<30) logs.push(m.type()+': '+m.text().slice(0,220)); });
page.on('pageerror', e=>logs.push('PAGEERROR: '+String(e).slice(0,300)));
await page.goto('http://127.0.0.1:8124/', {waitUntil:'domcontentloaded', timeout:90000});
await page.waitForFunction(()=>window.cc && cc.director && cc.director.getScene && cc.director.getScene(), null, {timeout:60000});
await page.waitForTimeout(6000);
console.log('scene initial', await page.evaluate(()=>cc.director.getScene()?.name));
await page.mouse.click(1100, 130).catch(()=>{});
await page.waitForTimeout(600);
const enter = await page.evaluate(async()=>{
  const r={};
  try{
    const K = await System.import('chunks:///_virtual/KeyListener.ts');
    await K.KeyListener.GoToWorldmap();
    await new Promise(res=>setTimeout(res, 4000));
    r.sceneAfterWM = cc.director.getScene()?.name;
    await K.KeyListener.goToLevel(['egypt1'], [], false, false);
    r.entered=true;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,500); }
  return r;
});
console.log('enter', JSON.stringify(enter));
await page.waitForTimeout(6000);
const state = await page.evaluate(async()=>{
  const r={};
  try{
    r.scene=cc.director.getScene()?.name;
    const LC=await System.import('chunks:///_virtual/levelController.ts');
    const c=LC.LevelPlay.component;
    r.lp={started:c?.gameStarted, gaming:c?.gaming, letsRocked:LC.LevelPlay.letsRocked, chosenMode:LC.LevelPlay.chooseCardMode, name:c?.levelNameString, waves:c?.waveManagerProps?.Waves?.length, award: LC.LevelPlay.awardScene};
    const Cards=await System.import('chunks:///_virtual/Cards.ts');
    r.cards={CFs:Cards.Cards?.CFs?.length, cs: Cards.Cards?.component? true:false};
    const UI=await System.import('chunks:///_virtual/UI.ts');
    r.ui={idx:UI.UIInGame.component?.index, comp:!!UI.UIInGame.component};
    const Keys=Object.keys(c||{});
    r.levelDefKeys = c?.levelDefinition ? Object.keys(c.levelDefinition).slice(0,40) : null;
    r.ctrlKeys = Keys.filter(k=>/choos|Seed|Rock|Card|Mower|Plant/i.test(k)).slice(0,40);
    r.def = c?.levelDefinition ? {Name:c.levelDefinition.Name, StageModule:c.levelDefinition.StageModule, SeedChooser:c.levelDefinition.SeedChooserMode??c.levelDefinition.SeedChooser, id:c.levelDefinition.LevelNameID} : null;
  }catch(e){ r.err=String(e)+' '+(e.stack||'').slice(0,500); }
  return r;
});
console.log('STATE='+JSON.stringify(state));
await page.screenshot({path:'local/pvz2-gardendless/dev/probe1.png'});
console.log('logs', logs.slice(0,15));
await Promise.race([browser.close(), new Promise(r=>setTimeout(r,3000))]); process.exit(0);
