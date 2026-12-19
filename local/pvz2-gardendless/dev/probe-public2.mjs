import {chromium} from 'playwright';
const t0=Date.now();
const browser = await chromium.launch({channel:'msedge', headless:true, args:['--mute-audio','--no-proxy-server','--autoplay-policy=no-user-gesture-required']});
const page = await browser.newPage({viewport:{width:1280,height:720}});
let bytes=0, req=0, fails=0;
page.on('response', async r=>{ try{ const b=await r.body(); bytes+=b.length; req++; if(r.status()>=400) console.log('HTTP',r.status(),r.url().slice(-80)); }catch{} });
page.on('requestfailed', r=>{ fails++; if(fails<8) console.log('FAIL', r.failure()?.errorText, r.url().slice(-80)); });
page.on('pageerror', e=>console.log('PAGEERROR', String(e).slice(0,200)));
await page.goto('http://39.108.93.52:10011/pvz2-gardendless/index.html?room=probe&game=pvz2-gardendless&level=0&seat=0&names=A%7CB#token=000000000000000000000000000000000000000000000000', {waitUntil:'domcontentloaded', timeout:60000}).catch(e=>console.log('GOTO ERR', String(e).slice(0,160)));
let last='';
for(let i=0;i<50;i++){
  await page.waitForTimeout(3000);
  const s=await page.evaluate(()=>({scene:window.cc?.director?.getScene?.()?.name||null, coop:window.__coop?.state?.()||null, title:document.title})).catch(e=>({err:String(e)}));
  const t=((Date.now()-t0)/1000).toFixed(0);
  const line=`t=${t} scene=${s.scene} coop=${s.coop?JSON.stringify({phase:s.coop.phase,ws:s.coop.wsState,ready:s.coop.ready}).slice(0,120):'-'} req=${req} bytes=${(bytes/1048576).toFixed(0)}MB`;
  if(line.split(' ')[1]!==last||i%5===0) console.log(line);
  last=line.split(' ')[1];
  if(s.coop && s.coop.scene==='mainScene' && i>2) { if(i>4) break; }
  if(s.scene==='inGameScene') break;
}
console.log('DONE', ((Date.now()-t0)/1000).toFixed(0),'s req',req,'MB',(bytes/1048576).toFixed(0),'fails',fails);
await browser.close().catch(()=>{}); process.exit(0);
