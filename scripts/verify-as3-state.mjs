import {chromium} from 'playwright';
import {spawnSync} from 'node:child_process';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
const root=process.cwd(),temporary=await mkdtemp(path.join(os.tmpdir(),'canonical-as3-'));
let browser,server;
try{
  const sdk=path.join(root,'local/tools/as3-probe/apache-flex-sdk-4.16.1-bin');
  const result=spawnSync('java',['-Dfile.encoding=UTF-8','-Dapplication.home='+sdk,'-cp',path.join(sdk,'lib/mxmlc.jar'),'flex2.tools.Mxmlc',
    '-load-config=','-compiler.omit-trace-statements=false','-target-player=11.1','-compiler.external-library-path='+path.join(sdk,'frameworks/libs/player/27.0/playerglobal.swc'),
    '-source-path='+path.join(root,'adapters/flash-netplay/as3'),'-output='+path.join(temporary,'probe.swf'),
    path.join(root,'experiments/flash-netplay/CanonicalStateProbe.as')],{encoding:'utf8',timeout:60000});
  if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr);
  const runtime=path.join(root,'node_modules/@ruffle-rs/ruffle');
  server=http.createServer(async(req,res)=>{
    try{
      if(req.url==='/'){res.setHeader('content-type','text/html');return res.end('<!doctype html><script src="/ruffle.js"></script><script>addEventListener("load",async()=>{const p=RufflePlayer.newest().createPlayer();document.body.append(p);await p.ruffle().load({url:"/probe.swf",autoplay:"on",unmuteOverlay:"hidden",logLevel:"info"})})</script>')}
      const name=req.url.slice(1);
      if(name.includes('/')||name.includes('..')){res.writeHead(404);return res.end()}
      res.setHeader('content-type',name.endsWith('.wasm')?'application/wasm':name.endsWith('.js')?'text/javascript':'application/octet-stream');
      res.end(await readFile(name==='probe.swf'?path.join(temporary,name):path.join(runtime,name)));
    }catch{res.writeHead(404);res.end()}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch();const page=await browser.newPage();
  const done=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('AS3 canonical probe timed out')),20000);
    page.on('console',message=>{if(message.text().includes('CANONICAL_STATE_PASS')){clearTimeout(timeout);resolve()}});
    page.on('pageerror',error=>{clearTimeout(timeout);reject(error)});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);await done;
  console.log('PASS: AS3 sealed/dynamic fields, sorted keys, cycles, arrays, limits, no accessors');
}finally{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());await rm(temporary,{recursive:true,force:true})}
