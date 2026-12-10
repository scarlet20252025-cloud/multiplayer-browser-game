import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const root=path.resolve('local/private-games/double-edged');
const mime={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.xml':'application/xml'};
const server=http.createServer(async(req,res)=>{
 try{
  const name=new URL(req.url,'http://localhost').pathname;
  if(name==='/'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><main style="width:700px"></main>')}
  const file=path.resolve(root,'.'+decodeURIComponent(name));if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end()}
  res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(await readFile(file));
 }catch{res.writeHead(404);res.end()}
});
await new Promise(resolve=>server.listen(19511,'127.0.0.1',resolve));
const browser=await chromium.launch({args:['--mute-audio','--disable-background-timer-throttling']});
try{
 const page=await browser.newPage();
 page.on('console',m=>{if(m.type()==='error')console.log('BROWSER_ERROR',m.text().slice(0,300))});
 await page.goto('http://127.0.0.1:19511/');
 await page.evaluate(async()=>{const {createGame}=await import('/netplay.mjs');window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});window.frame=0});
 let outcome;
 const samples=[];
 for(let batch=0;batch<60;batch++){
  const result=await page.evaluate(()=>{
   let result;
   for(let i=0;i<120&&!result;i++){
    frame++;
    // The first enemy speaks. Attack must remain held until its text finishes;
    // confirming earlier has no effect in the original SpeechBubble.hide().
    result=testGame.step({frame,masks:frame<=600?[2|((frame>=120&&frame<360)?16:0),2|((frame>=120&&frame<360)?16:0)]:[0,0]});
   }
   return {frame,result,label:result?testGame.resultLabel():null,proof:testGame.inspect().split('|#')[0]};
  });
  samples.push(result);
  if(batch%2===0||result.result)console.log(JSON.stringify(result));
  if(result.result){outcome=result;break}
 }
 await mkdir('local/evidence',{recursive:true});
 await writeFile('local/evidence/double-edged-ending.json',JSON.stringify({outcome,samples},null,2));
 assert.ok(outcome,'No original game ending within 7200 normal-input frames');
 assert.equal(outcome.label,'\u6311\u6218\u7ed3\u675f');
 const p1=outcome.proof.match(/\|p1=([^|]+)/)[1].split(',').map(Number);
 const p2=outcome.proof.match(/\|p2=([^|]+)/)[1].split(',').map(Number);
 assert.ok(p1[3]<=0&&p2[3]<=0,'Both original player health values must have reached zero');
 await page.screenshot({path:'local/evidence/double-edged-ending.png'});
 console.log('PASS: native enemies defeated both players and original game returned a terminal loss');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
