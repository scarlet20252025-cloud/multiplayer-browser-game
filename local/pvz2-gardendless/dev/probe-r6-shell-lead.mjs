import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import {fileURLToPath} from 'node:url'; import {chromium} from 'playwright';
const HERE=path.dirname(fileURLToPath(import.meta.url)); const ROOT=path.resolve(HERE,'..','..','private-games','pvz2-gardendless');
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav','.ttf':'font/ttf','.bin':'application/octet-stream','.wasm':'application/wasm'};
const srv=http.createServer((req,res)=>{ const u=new URL(req.url,'http://x'); let f=path.join(ROOT,decodeURIComponent(u.pathname)); if(fs.existsSync(f)&&fs.statSync(f).isDirectory()) f=path.join(f,'index.html'); fs.readFile(f,(e,b)=>{ if(e){res.writeHead(404);res.end('nf');return;} res.writeHead(200,{'content-type':TYPES[path.extname(f)]||'application/octet-stream'}); res.end(b); }); });
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const port=srv.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server']});
const page=await browser.newPage({viewport:{width:1440,height:900}}); page.on('console', m=>{ const t=m.text(); if (/\[coop\]/.test(t)) console.log('LOG', t.slice(0,180)); });
page.on('pageerror',e=>console.log('pageerror',String(e).slice(0,200)));
await page.goto(`http://127.0.0.1:${port}/index.html?room=1919&game=pvz2-gardendless&level=0&seat=0&names=测试|队友`,{waitUntil:'domcontentloaded'});
try{ await page.waitForFunction(()=>window.__coop && window.__coop.scene==='mainScene', null, {timeout:90000}); }catch(e){ console.log('scene wait fail', String(e).slice(0,150)); }
await page.waitForFunction(()=>window.__coop && window.__coop.ready===true, null, {timeout:30000}).catch(()=>{});
await new Promise(r=>setTimeout(r,2000));
const info=await page.evaluate(()=>{
  const c=document.querySelector('#GameCanvas'); const r=c.getBoundingClientRect(); const st=document.getElementById('pz-stage')?.getBoundingClientRect(); const body=document.body;
  return {scene:window.__coop?.scene, canvas:{rect:{x:r.x,y:r.y,w:r.width,h:r.height}, buf:{w:c.width,h:c.height}}, stage:st?{x:st.x,y:st.y,w:st.width,h:st.height}:null, body:{scrollH:body.scrollHeight, clientH:body.clientHeight, scrollW:body.scrollWidth, clientW:body.clientWidth}, hasShell:!!document.getElementById('pvz2-shell'), title:document.title, h1:document.querySelector('#pvz2-shell h1')?.textContent, debugBtn:!!document.getElementById('coop-debug-btn'), returnBtn:document.getElementById('pvz2-return-lobby')?.getBoundingClientRect()};
});
console.log(JSON.stringify(info,null,1));
const r=info.canvas.rect; await page.mouse.move(r.x+r.w*0.5, r.y+r.h*0.907); await page.mouse.down(); await page.mouse.up();
for (let i=0;i<6;i++){ await new Promise(r=>setTimeout(r,500)); console.log('scene', i, await page.evaluate(()=>window.__coop?.scene)); }
console.log('stateSync', JSON.stringify(await page.evaluate(()=>window.__coop?.state?.().sceneSync)));
await page.screenshot({path:path.join(HERE,'shots','r6-shell-lead.png')});
await browser.close(); srv.close();
