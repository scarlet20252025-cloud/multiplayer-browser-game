// Original-engine loss acceptance. Inputs only; no game fields or flags are changed.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
const pack=path.resolve(process.env.BADICE_END_PACK||'local/private-games/bad-ice-cream');
const port=Number(process.env.BADICE_END_PORT||19525);
// Native level 4 has an ice-breaker enemy. Level 1's ice barriers otherwise
// prevent an idle death fixture. Override to investigate another native map.
const levelId=Number(process.env.BADICE_END_LEVEL||3);
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.swf':'application/x-shockwave-flash'};
const server=http.createServer(async(req,res)=>{
 try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(pathname==='/__probe'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><main style="width:550px"></main>');return}
  const file=path.resolve(pack,'.'+pathname);if(!file.startsWith(pack+path.sep))throw Error('Denied');
  const data=await readFile(file);res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(data);
 }catch{res.writeHead(404);res.end()}
});
await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
let browser,secondBrowser;
const checkpoints=[];
const nativeErrors=[];
try{
 browser=await chromium.launch({headless:true,args:['--mute-audio']});
 if(process.env.BADICE_END_BROWSER==='mixed')secondBrowser=await firefox.launch({headless:true});
 const pages=[await browser.newPage(),await(secondBrowser??browser).newPage()];
 for(const[i,page]of pages.entries()){
  page.on('pageerror',e=>console.log('PAGEERROR',i,e.message));
  page.on('console',m=>{if(/Error #|ERROR|error:|panicked/.test(m.text())){
   nativeErrors.push({seat:i,message:m.text()});console.log('CONSOLE',i,m.text().slice(0,600));
  }});
  await page.goto(`http://127.0.0.1:${port}/__probe`);
  await page.evaluate(async levelId=>{
   const{createGame}=await import('/netplay.mjs');
   window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId});
  },levelId);
 }
 // Batch only API calls to the untouched package. Never change coordinates,
 // private fields, clocks, native end flags, or native popup state.
 const sample=async(start,count)=>Promise.all(pages.map(page=>page.evaluate(({start,count})=>{
  let result=null,last=start-1;
  for(let f=start;f<start+count;f++){
   // First wait for a natural enemy collision. If still alive, ordinary
   // cardinal movement and brief ice-wall actions expose paths to enemies.
   const dirs=[4,1,8,2],direction=dirs[Math.floor((f-901)/120)%4];
   const masks=f<=900?[0,0]:[direction|(f%45===0?16:0),direction|(f%45===0?16:0)];
   result=testGame.step({frame:f,masks});last=f;
   if(result)break;
  }
  const state=testGame.inspect();
  const native=document.querySelector('iframe').contentDocument.querySelector('ruffle-player').ruffle();
  return{frame:last,result,status:native.callExternalInterface('netplayStatus'),label:testGame.resultLabel(),state};
 },{start,count})));
 function summary(p){
  const players=[1,2].map(n=>{
   const text=p.state.slice(p.state.indexOf(`player${n}:`));
   return{dead:text.match(/netplayPrivate_Player:[^{]*\{dead:(true|false)/)?.[1],position:text.match(/\{x=([^,]+),y=([^,]+)/)?.slice(1)};
  });
  return{frame:p.frame,status:p.status,result:p.result,players,ended:/ended:true/.test(p.state),popup:p.state.split('|popup=')[1]?.split('|')[0],nativeFrame:Number(p.state.match(/frameNumber:(\d+)/)?.[1])};
 }
 let end;
 for(let start=1;start<=3600;start+=60){
  const pair=await sample(start,60);assert.deepEqual(pair[0],pair[1],`Dual original state mismatch at ${pair[0].frame}`);
  const point=summary(pair[0]);checkpoints.push(point);console.log('CHECKPOINT',JSON.stringify(point));
  if(pair[0].result){end=pair[0];break}
 }
 if(!end){
  await mkdir('local/evidence',{recursive:true});
  await writeFile(`local/evidence/badice-ending-unconfirmed-level-${levelId+1}.json`,JSON.stringify({passed:false,levelId,seed:12345,checkpoints},null,2)+'\n');
 }
 assert.ok(end,'No native loss within 3600 ordinary-input frames');
 const ending=summary(end);
 assert.equal(end.status,2,'Native netplayStatus must identify failed, not completed');
 assert.equal(ending.popup,'failed');assert.equal(ending.ended,true);
 assert.deepEqual(ending.players.map(p=>p.dead),['true','true'],'Both original players must really be dead');
 assert.equal(end.label,'挑战结束');
 // Native game world may pause while its failure popup is open. Network host
 // frames must nevertheless keep advancing, and status must remain failed.
 const after=await sample(end.frame+1,1);assert.deepEqual(after[0],after[1]);
 assert.equal(after[0].frame,end.frame+1);assert.ok(after[0].state.startsWith(`f=${end.frame+1}|`));
 assert.equal(after[0].status,2);
 await mkdir('local/evidence',{recursive:true});
 await pages[0].screenshot({path:'local/evidence/badice-ending.png'});
 await writeFile('local/evidence/badice-ending.json',JSON.stringify({passed:true,scope:'Native death, status and host-frame progress; not certification of original popup rendering',levelId,seed:12345,browser:process.env.BADICE_END_BROWSER||'chromium',ending,after:summary(after[0]),nativeErrors,checkpoints},null,2)+'\n');
 await writeFile('local/evidence/badice-ending-states.json',JSON.stringify({end:end.state,after:after[0].state}));
 console.log('PASS original death / failure status / post-ending host frame');
}finally{
 await secondBrowser?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));
}
