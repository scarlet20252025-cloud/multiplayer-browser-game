import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import {fileURLToPath} from 'node:url'; import {chromium} from 'playwright';
const HERE=path.dirname(fileURLToPath(import.meta.url)); const ROOT=path.resolve(HERE,'..','..','private-games','pvz2-gardendless');
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav','.ttf':'font/ttf'};
const srv=http.createServer((req,res)=>{ const u=new URL(req.url,'http://x'); let f=path.join(ROOT,decodeURIComponent(u.pathname)); if(fs.existsSync(f)&&fs.statSync(f).isDirectory()) f=path.join(f,'index.html'); fs.readFile(f,(e,b)=>{ if(e){res.writeHead(404);res.end('nf');return;} res.writeHead(200,{'content-type':TYPES[path.extname(f)]||'application/octet-stream'}); res.end(b); }); });
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const port=srv.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server']});
const page=await browser.newPage({viewport:{width:1440,height:900}});
page.on('pageerror',e=>console.log('pageerror',String(e).slice(0,200)));
await page.goto(`http://127.0.0.1:${port}/index.html?room=1919&game=pvz2-gardendless&level=0&seat=0&names=测试|队友`,{waitUntil:'domcontentloaded'});
try{ await page.waitForFunction(()=>window.__coop && window.__coop.ready===true, null, {timeout:60000}); }catch(e){ console.log('ready timeout'); }
await new Promise(r=>setTimeout(r,800));
const out=await page.evaluate(()=>{
  const PP=JSON.parse(localStorage.getItem('PvZ2_PlayerProperties')||'null');
  const pp=Array.isArray(PP)?PP[0]:PP;
  const keys=Object.keys(pp||{});
  return {coopState:{phase:window.__coop?.state?.().phase, save:window.__coop?.state?.().save, warnings:(window.__coop?.state?.().warnings||[]).slice(-3), lane:window.__coop?.state?.().scene},
    ppKeys: keys.slice(0,40), coin:pp?.coin, gem:pp?.gem, ticket:pp?.ticket, worldkey:pp?.worldkey, forceLevel:pp?.forceLevel,
    features:pp?.features, tutorial:pp?.tutorial, levelProps:pp?.levelProps&&Object.fromEntries(Object.entries(pp.levelProps).slice(0,14)),
    worldProps:pp?.worldProps&&Object.assign({},pp.worldProps, {0:pp.worldProps[0],1:pp.worldProps[1],2:pp.worldProps[2],11:pp.worldProps[11],12:pp.worldProps[12],13:pp.worldProps[13]}),
    saveSchema: (()=>{try{return localStorage.getItem('PvZ2_Coop_SaveSchema')}catch{return null}})()};
});
console.log('STATE', JSON.stringify(out.coopState));
console.log('COIN/GEM/TICKET/KEY', JSON.stringify({coin:out.coin,gem:out.gem,ticket:out.ticket,worldkey:out.worldkey,forceLevel:out.forceLevel}));
console.log('FEATURES', JSON.stringify(out.features));
console.log('TUTORIAL', JSON.stringify(out.tutorial));
console.log('LEVELPROPS', JSON.stringify(out.levelProps));
console.log('WORLD0-2', JSON.stringify({w0:out.worldProps['0'],w1:out.worldProps['1'],w2:out.worldProps['2'],curWM:out.worldProps.currentWM,wcp:out.worldProps.worldChooserPos}));
console.log('SCHEMA', out.saveSchema, 'KEYS', JSON.stringify(out.ppKeys));
await page.screenshot({path:path.join(HERE,'shots','r6-save-lead.png')});
await browser.close(); srv.close();
