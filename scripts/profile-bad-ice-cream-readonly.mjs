// Timing-only HTTP instrumentation of the stable private package. No SWF,
// package web file, game state, renderer preference or API result is changed.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';
const root=path.resolve(process.env.BADICE_PROFILE_PACKAGE||'local/private-games/bad-ice-cream');
const frames=Number(process.env.BADICE_PROFILE_FRAMES||120),only=process.env.BADICE_PROFILE_BROWSER||'';
const headed=process.env.PROFILE_HEADED==='1',tag=process.env.BADICE_PROFILE_TAG||'';
assert.ok(!tag||/^[a-z0-9-]+$/.test(tag),'Invalid profile output tag');
const suffix=(tag?'-'+tag:'')+(headed?'-headed':'');
const chromiumChannel=process.env.PROFILE_CHROMIUM_CHANNEL||undefined;
const viewWidth=Number(process.env.BADICE_PROFILE_VIEW_WIDTH||550);
assert.ok(Number.isInteger(viewWidth)&&viewWidth>=128&&viewWidth<=2048,'Invalid profile viewport width');
const mime={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.xml':'application/xml'};
const build=await readFile(path.join(root,'build.mjs'),'utf8');
const selectedHost=build.match(/export const GAME_FILE=["'](host-[a-f0-9]{20}\.swf)["'];/)?.[1];
const expectedHost=process.env.BADICE_PROFILE_EXPECT_HOST||'host-bcaf634579e9b760175a.swf';
assert.equal(selectedHost,expectedHost,'Unexpected profile host; pass the exact candidate hash explicitly');
const server=http.createServer(async(req,res)=>{
 try{
  const name=new URL(req.url,'http://localhost').pathname;
  if(name==='/'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><main style="width:'+viewWidth+'px"></main>')}
  if(name==='/favicon.ico'){res.writeHead(204);return res.end()}
  const file=path.resolve(root,'.'+decodeURIComponent(name));if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end()}
  const data=await readFile(file);res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(data);
 }catch{res.writeHead(404);res.end()}
});
await new Promise(resolve=>server.listen(19525,'127.0.0.1',resolve));
await mkdir('local/evidence',{recursive:true});const reports=[];
try{
 for(const[name,type]of[['chromium',chromium],['firefox',firefox]]){
  if(only&&only!==name)continue;
  const browser=await type.launch({headless:!headed,...(name==='chromium'&&chromiumChannel?{channel:chromiumChannel}:{}),args:name==='chromium'?['--mute-audio','--disable-background-timer-throttling']:[]});
  try{
   let systemInfo;
   if(name==='chromium'){const c=await browser.newBrowserCDPSession();systemInfo=await c.send('SystemInfo.getInfo');await c.detach()}
   const page=await browser.newPage({viewport:{width:Math.max(800,viewWidth+32),height:Math.max(720,viewWidth+40)}}),messages=[];
   page.on('pageerror',e=>console.log(name,'ERROR',e.message));
   page.on('console',m=>{messages.push(m.text());if(m.text().includes('Used renderer:'))console.log(name,'RENDERER',m.text())});
   await page.route('**/runtime.mjs',async route=>{
    const response=await route.fetch();let source=await response.text();
    source=source.replace('installRuffleClock({',`const wallNow=performance.now.bind(performance);window.__badicePerf=[];window.__badiceGpu={};window.__badiceContexts=[];
      const nativeContext=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...args){
        const context=nativeContext.call(this,type,...args);
        if(context&&String(type).startsWith('webgl')){
          const ext=context.getExtension('WEBGL_debug_renderer_info');
          window.__badiceContexts.push({type,renderer:ext?context.getParameter(ext.UNMASKED_RENDERER_WEBGL):context.getParameter(context.RENDERER),vendor:ext?context.getParameter(ext.UNMASKED_VENDOR_WEBGL):context.getParameter(context.VENDOR),attributes:context.getContextAttributes()});
        }return context;
      };
      for(const [label,C]of [['gl',window.WebGLRenderingContext],['gl2',window.WebGL2RenderingContext]]){
        if(!C)continue;
        for(const method of ['readPixels','getBufferSubData','clientWaitSync','fenceSync','texImage2D','texSubImage2D']){
          const native=C.prototype[method];if(typeof native!=='function')continue;
          C.prototype[method]=function(...args){const t=wallNow();try{return native.apply(this,args)}finally{
            const key=label+'.'+method,row=window.__badiceGpu[key]??={count:0,totalMs:0,maxMs:0};
            const ms=wallNow()-t;row.count++;row.totalMs+=ms;row.maxMs=Math.max(row.maxMs,ms);
          }};
        }
      }
      installRuffleClock({`);
    source=source.replace('const api=player.ruffle();',`const api=player.ruffle();
      const timedCall=(method,...args)=>{const t=wallNow();const result=api.callExternalInterface(method,...args);window.__badicePerf.push({method,ms:wallNow()-t,frame:__ruffleClock.frame,length:typeof result==='string'?result.length:null});return result};
      window.__profileRawState=()=>timedCall('netplayState');
      const advanceTimed=()=>{const t=wallNow();__ruffleClock.advance(1);window.__badicePerf.push({method:'advance',ms:wallNow()-t,frame:__ruffleClock.frame})};`);
    source=source.replaceAll('api.callExternalInterface(','timedCall(').replace('const result=timedCall(method,...args);','const result=api.callExternalInterface(method,...args);');
    source=source.replaceAll('__ruffleClock.advance(1);','advanceTimed();').replace('const t=wallNow();advanceTimed();window.__badicePerf','const t=wallNow();__ruffleClock.advance(1);window.__badicePerf');
    await route.fulfill({response,body:source});
   });
   await page.goto('http://127.0.0.1:19525/');
   const init=await page.evaluate(async()=>{
    const{createGame}=await import('/netplay.mjs');window.game=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});
    const state=game.inspect(),inner=document.querySelector('iframe').contentWindow;
    inner.__badicePerf=[];inner.__badiceGpu={};
    const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2')||canvas.getContext('webgl');
    const debug=gl?.getExtension('WEBGL_debug_renderer_info');
    return{boot:game.bootFrames,length:state.length,glRenderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl?.getParameter(gl.RENDERER),glVendor:debug?gl.getParameter(debug.UNMASKED_VENDOR_WEBGL):gl?.getParameter(gl.VENDOR)};
   });
   console.log(name,'INIT',JSON.stringify(init));
   let cdp;
   if(name==='chromium'){cdp=await page.context().newCDPSession(page);await cdp.send('Profiler.enable');await cdp.send('Profiler.setSamplingInterval',{interval:1000});await cdp.send('Profiler.start')}
   const samples=[];
   for(let from=1;from<=frames;from+=30){
    const sample=await page.evaluate(({from,frames})=>{
     const times=[];
     for(let f=from;f<=Math.min(frames,from+29);f++){
      const masks=f<=60?[0,0]:[2|(f%30===0?16:0),1|(f%30===0?16:0)];
      const t=performance.now();game.step({frame:f,masks});times.push(performance.now()-t);
     }
     const t=performance.now(),hash=game.stateHash(),hashMs=performance.now()-t,state=game.inspect();
     return{frame:Math.min(frames,from+29),times,hash,hashMs,length:state.length,nativeFrame:Number(state.match(/frameNumber:(\d+)/)?.[1])};
    },{from,frames});samples.push(sample);console.log(name,'FRAME',JSON.stringify({frame:sample.frame,stepMs:sample.times.reduce((a,b)=>a+b,0)/sample.times.length,hashMs:sample.hashMs,length:sample.length,nativeFrame:sample.nativeFrame}));
   }
   const raw=await page.evaluate(()=>{
    const inner=document.querySelector('iframe').contentWindow,values=[];
    for(let i=0;i<3;i++){const t=performance.now(),state=inner.__profileRawState();values.push({ms:performance.now()-t,length:state.length,equalsPrevious:i===0||state===window.lastRawState});window.lastRawState=state}
    return{values,events:inner.__badicePerf,gpu:inner.__badiceGpu,contexts:inner.__badiceContexts};
   });
   let hotFunctions;
   if(cdp){
    const{profile}=await cdp.send('Profiler.stop');await cdp.detach();
    await writeFile(`local/evidence/badice-chromium${suffix}.cpuprofile`,JSON.stringify(profile));
    hotFunctions=profile.nodes.filter(n=>n.hitCount).sort((a,b)=>b.hitCount-a.hitCount).slice(0,30).map(n=>({name:n.callFrame.functionName,hits:n.hitCount,url:n.callFrame.url}));
   }
   const summary={};
   for(const method of new Set(raw.events.map(e=>e.method))){const rows=raw.events.filter(e=>e.method===method),s=rows.map(e=>e.ms).sort((a,b)=>a-b);summary[method]={count:rows.length,mean:s.reduce((a,b)=>a+b,0)/s.length,p50:s[Math.floor(s.length*.5)],p95:s[Math.floor(s.length*.95)],max:s.at(-1)}}
   const report={name,browserVersion:browser.version(),channel:name==='chromium'?chromiumChannel:undefined,frames,headed,viewWidth,init,systemInfo,samples,summary,raw:raw.values,gpu:raw.gpu,contexts:raw.contexts,hotFunctions,messages,packageRoot:root,package:selectedHost};
   reports.push(report);await writeFile(`local/evidence/badice-profile-${name}${suffix}.json`,JSON.stringify(report,null,2)+'\n');
   console.log(name,'SUMMARY',JSON.stringify(summary),'GPU',JSON.stringify(raw.gpu),'RAW',JSON.stringify(raw.values),'CONTEXTS',JSON.stringify(raw.contexts));
  }finally{await browser.close()}
 }
 await writeFile(`local/evidence/badice-profile${suffix}.json`,JSON.stringify(reports,null,2)+'\n');
}finally{await new Promise(resolve=>server.close(resolve))}
