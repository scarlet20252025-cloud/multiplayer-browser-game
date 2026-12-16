import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
const root=path.resolve('local/private-games/double-edged');
const mime={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.xml':'application/xml','.json':'application/json'};
const server=http.createServer(async(req,res)=>{
  try{
    const name=new URL(req.url,'http://localhost').pathname;
    if(name==='/'||name==='/__probe'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><main style="width:700px"></main>')}
    const file=path.resolve(root,'.'+decodeURIComponent(name));
    if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end()}
    const body=await readFile(file);res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(404);res.end('Not found')}
});
await new Promise(resolve=>server.listen(19510,'127.0.0.1',resolve));
const browser=await chromium.launch({args:['--mute-audio','--disable-background-timer-throttling']});
let second;
try{
  if(process.env.DOUBLE_EDGED_BROWSER==='mixed')second=await firefox.launch();
  const pages=await Promise.all([browser.newPage(),(second||browser).newPage()]);
  for(const [i,page] of pages.entries()){
    page.on('console',m=>{if(/DOUBLE_EDGED|ERROR/.test(m.text()))console.log('TRACE',i,m.text().slice(0,250))});
    page.on('pageerror',e=>console.log('PAGE_ERROR',i,e.message));
    await page.goto('http://127.0.0.1:19510/__probe');
    console.log('INITIAL',i,await page.evaluate(async()=>{
      const {createGame}=await import('/netplay.mjs');
      window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});
      return {boot:testGame.bootFrames,state:testGame.inspect().slice(0,300),length:testGame.inspect().length};
    }));
  }
  const samples=[],proofs=[];
  for(let frame=0;frame<=360;frame++){
    if(frame===120||frame===200)for(const page of pages)await page.evaluate(hidden=>{
      const doc=document.querySelector('iframe').contentDocument;Object.defineProperty(doc,'hidden',{configurable:true,get:()=>hidden});doc.dispatchEvent(new Event('visibilitychange'));
    },frame===120);
    const masks=frame<40?[2|(frame<20?16:0),2|(frame<20?16:0)]:frame<=100?[2,2]:[frame<200?2|(frame%30<15?16:32):16,frame<160?2|(frame%40<20?16:32):1|16];
    const pressed=frame===41?[32,32]:frame===101?[16,16]:[0,0];
    const pair=await Promise.all(pages.map(page=>page.evaluate(({frame,masks,pressed})=>{if(frame)testGame.step({frame,masks,pressed});return testGame.inspect()},{frame,masks,pressed})));
    if(pair[0]!==pair[1]){await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/double-edged-divergence.json',JSON.stringify({frame,pair},null,2));assert.fail('State differs at '+frame)}
    assert.ok(pair[0].startsWith('f='+frame+'|'));
    assert.ok(pair[0].includes('|game=main='+frame+'|'),'Original game loop stalled');
    proofs.push({p1:pair[0].match(/\|p1=([^|]+)/)[1].split(',').map(Number),p2:pair[0].match(/\|p2=([^|]+)/)[1].split(',').map(Number),enemies:Number(pair[0].match(/\|enemies=(\d+)/)[1]),enemyPos:pair[0].match(/\|enemyPos=([^|]*)/)[1]});
    if(frame%60===0){console.log('VERIFIED',frame);samples.push({frame,state:pair[0]})}
  }
  assert.ok(new Set(proofs.map(p=>p.p1[0])).size>20,'P1 did not move');
  assert.ok(new Set(proofs.map(p=>p.p2[0])).size>20,'P2 did not move');
  assert.ok(proofs.some(p=>p.p1[6]>0||p.p2[6]>0),'No original player attack occurred');
  assert.ok(proofs.some(p=>p.p1[1]!==0||p.p2[1]!==0),'No original jump occurred');
  assert.ok(proofs.slice(41,60).some(p=>p.p1[1]!==0&&p.p2[1]!==0),'Short jump tap was lost');
  assert.ok(proofs.some(p=>p.enemies>0),'No original enemies spawned');
  assert.ok(new Set(proofs.filter(p=>p.enemyPos).map(p=>p.enemyPos)).size>10,'No original enemy movement occurred');
  await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/double-edged-samples.json',JSON.stringify(samples,null,2));
  await pages[0].screenshot({path:'local/evidence/double-edged-lockstep.png'});
  console.log('PASS: 360 frames agree');
}finally{await second?.close();await browser.close();await new Promise(resolve=>server.close(resolve))}
