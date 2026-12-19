import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import {fileURLToPath} from 'node:url'; import {chromium} from 'playwright';
const HERE=path.dirname(fileURLToPath(import.meta.url)); const ROOT=path.resolve(HERE,'..','..','private-games','pvz2-gardendless');
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav','.ttf':'font/ttf'};
const srv=http.createServer((req,res)=>{ const u=new URL(req.url,'http://x'); let f=path.join(ROOT,decodeURIComponent(u.pathname)); if(fs.existsSync(f)&&fs.statSync(f).isDirectory()) f=path.join(f,'index.html'); fs.readFile(f,(e,b)=>{ if(e){res.writeHead(404);res.end('nf');return;} res.writeHead(200,{'content-type':TYPES[path.extname(f)]||'application/octet-stream'}); res.end(b); }); });
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const port=srv.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server']});
const page=await browser.newPage({viewport:{width:1440,height:900}});
await page.goto(`http://127.0.0.1:${port}/index.html?room=1919&game=pvz2-gardendless&level=0&seat=0&names=测试|队友`,{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>window.__coop && window.__coop.scene==='mainScene', null, {timeout:90000});
await new Promise(r=>setTimeout(r,2000));
const info=await page.evaluate(async()=>{
  const v=cc.view.getVisibleSize(); const n=cc.find('Canvas/PlayButton'); const wp=n.worldPosition;
  const cv=document.getElementById('GameCanvas'); const r=cv.getBoundingClientRect();
  // cocos world position has y up from bottom-left; visible size in design units
  const x=r.left + (wp.x/v.width)*r.width; const y=r.top + (1 - wp.y/v.height)*r.height;
  return {world:{x:wp.x,y:wp.y}, visible:{w:v.width,h:v.height}, client:{x,y}, rect:{l:r.left,t:r.top,w:r.width,h:r.height}, buf:{w:cv.width,h:cv.height}, dpr:devicePixelRatio};
});
console.log(JSON.stringify(info));
await page.mouse.move(info.client.x, info.client.y); await new Promise(r=>setTimeout(r,200));
await page.mouse.down(); await new Promise(r=>setTimeout(r,90)); await page.mouse.up();
await new Promise(r=>setTimeout(r,2500));
console.log('scene after click:', await page.evaluate(()=>window.__coop?.scene));
await browser.close(); srv.close();
