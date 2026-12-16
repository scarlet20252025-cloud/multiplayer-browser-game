import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
const pack=path.resolve('local/private-games/chaos-faction');
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.json':'application/json'};
const server=http.createServer(async(req,res)=>{
  try{let p=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(p==='/__probe'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><main style="width:900px"></main>');return}
    const file=path.resolve(pack,'.'+p);if(!file.startsWith(pack+path.sep))throw Error('Denied');
    const body=await readFile(file);res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(404);res.end()}
});
await new Promise(resolve=>server.listen(19520,'127.0.0.1',resolve));
let browser,secondBrowser;
try{
  browser=await (process.env.CHAOS_BROWSER==='firefox'?firefox:chromium).launch(process.env.CHAOS_BROWSER==='firefox'?{}:{args:['--mute-audio','--disable-background-timer-throttling']});
  if(process.env.CHAOS_BROWSER==='mixed')secondBrowser=await firefox.launch();
  const pages=[await browser.newPage(),await (secondBrowser??browser).newPage()];
  for(const [i,page] of pages.entries()){
    page.on('console',message=>{if(/CHAOS|ERROR|WARN/.test(message.text()))console.log('LOG',i,message.text().slice(0,280))});
    page.on('pageerror',error=>console.log('ERROR',error.message));
    await page.goto('http://127.0.0.1:19520/__probe');
    console.log('BOOT',i,await page.evaluate(async()=>{
      const {createGame}=await import('/netplay.mjs');window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});
      return {hash:testGame.stateHash(),frames:testGame.bootFrames,state:testGame.inspect().slice(0,500)};
    }));
  }
  const snapshots=[];
  for(let frame=0;frame<=360;frame++){
    if(frame===120||frame===200)for(const page of pages)await page.evaluate(hidden=>{
      const doc=document.querySelector('iframe').contentDocument;Object.defineProperty(doc,'hidden',{configurable:true,get:()=>hidden});doc.dispatchEvent(new Event('visibilitychange'));
    },frame===120);
    const masks=frame<90?[2,1]:frame<160?[4,4]:frame<240?[17,18]:frame<310?[32,32]:[0,0];
    const pair=await Promise.all(pages.map(page=>page.evaluate(({frame,masks})=>{if(frame)testGame.step({frame,masks});return testGame.inspect()},{frame,masks})));
    snapshots.push(pair);
    if(pair[0]!==pair[1]){
      await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/chaos-faction-mismatch.json',JSON.stringify({frame,pair},null,2));
      assert.fail('Mismatch at frame '+frame);
    }
    assert.ok(pair[0].startsWith('f='+frame+'|'));
    if(frame%60===0)console.log('FRAME',frame,pair[0].slice(0,120));
  }
  const entity=(s,name)=>s.split('|').find(x=>x.startsWith(name+':'));
  const position=(s,n)=>Number(entity(s,n).match(/:x=([^;]+)/)?.[1]);
  assert.ok(position(snapshots[80][0],'player1')>position(snapshots[0][0],'player1')+50,'P1 did not move right');
  assert.ok(position(snapshots[80][0],'player2')<position(snapshots[0][0],'player2')-50,'P2 did not move left');
  assert.ok(snapshots.some(([s])=>/weaponammo=[0-8](?:;|\|)/.test(entity(s,'player1'))),'No ammunition was fired');
  assert.ok(snapshots.some(([s])=>/\|depth4\d{3}:/.test(s)),'Dynamic world objects were not captured');
  await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/chaos-faction-states.json',JSON.stringify(snapshots));
  await pages[0].screenshot({path:'local/evidence/chaos-faction-determinism.png'});
  if(process.env.CHAOS_FINISH){
    let ended=false;
    for(let frame=361;frame<=1800&&!ended;frame+=10){
      const pair=await Promise.all(pages.map(page=>page.evaluate(start=>{
        let result,last=start;
        for(let f=start;f<start+10;f++){result=testGame.step({frame:f,masks:[2,1]});last=f;if(result)break}
        return {result,state:testGame.inspect(),frame:last};
      },frame)));
      assert.deepEqual(pair[0],pair[1],'Ending/replay states differ');
      if(pair[0].result){ended=true;console.log('NATIVE_RESULT',pair[0].frame,pair[0].result)}
    }
    assert.equal(ended,true,'Native game did not end after exhausting lives');
  }
  console.log('PASS Chaos Faction 360 input frames including real movement, firing, dynamic objects and visibility changes');
}finally{await secondBrowser?.close();await browser?.close();await new Promise(resolve=>server.close(resolve))}
