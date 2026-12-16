import http from 'node:http';
import path from 'node:path';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {chromium,firefox} from 'playwright';

// Read-only package profiling. Instrumentation exists only in routed responses;
// neither the frozen SWF nor its web files are changed.
const root=path.resolve('local/private-games/rotate-racer');
const renderer=process.env.PROFILE_RENDERER||'';
const onlyBrowser=process.env.PROFILE_BROWSER||'';
const frames=Number(process.env.PROFILE_FRAMES||360);
const headed=process.env.PROFILE_HEADED==='1';
const chromiumChannel=process.env.PROFILE_CHROMIUM_CHANNEL||undefined;
const suffix=(renderer?'-'+renderer:'')+(headed?'-headed':'');
const mime={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.xml':'application/xml'};
const server=http.createServer(async(req,res)=>{
 try{
  const name=new URL(req.url,'http://localhost').pathname;
  if(name==='/'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><main style="width:550px"></main>')}
  const file=path.resolve(root,'.'+decodeURIComponent(name));
  if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end()}
  res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(await readFile(file));
 }catch{res.writeHead(404);res.end()}
});
await new Promise(resolve=>server.listen(19512,'127.0.0.1',resolve));
await mkdir('local/evidence',{recursive:true});
const reports=[];
try{
 for(const [name,type] of [['chromium',chromium],['firefox',firefox]]){
  if(onlyBrowser&&onlyBrowser!==name)continue;
  const browser=await type.launch({headless:!headed,...(name==='chromium'&&chromiumChannel?{channel:chromiumChannel}:{}),args:name==='chromium'?['--mute-audio','--disable-background-timer-throttling']:[]});
  try{
   let systemInfo;
   if(name==='chromium'){const c=await browser.newBrowserCDPSession();systemInfo=await c.send('SystemInfo.getInfo');await c.detach()}
   const page=await browser.newPage();
   const messages=[];
   page.on('pageerror',e=>console.log(name,'ERROR',e.message));
   page.on('console',m=>{messages.push(m.type()+': '+m.text().slice(0,600));if(m.text().includes('Used renderer:'))console.log(name,'RENDERER',m.text())});
   await page.route('**/runtime.mjs',async route=>{
    const response=await route.fetch();let source=await response.text();
    if(renderer)source=source.replace("autoplay:'on',",`preferredRenderer:${JSON.stringify(renderer)},autoplay:'on',`);
    source=source.replace('installRuffleClock({',`const wallNow=performance.now.bind(performance);window.__racerPerf=[];window.__racerContexts=[];
      const nativeContext=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...args){const context=nativeContext.call(this,type,...args);
        if(context&&String(type).startsWith('webgl')){const ext=context.getExtension('WEBGL_debug_renderer_info');window.__racerContexts.push({type,renderer:ext?context.getParameter(ext.UNMASKED_RENDERER_WEBGL):context.getParameter(context.RENDERER),vendor:ext?context.getParameter(ext.UNMASKED_VENDOR_WEBGL):context.getParameter(context.VENDOR),attributes:context.getContextAttributes()});}
        return context;};
      installRuffleClock({`);
    source=source.replace('const api=player.ruffle();',`const api=player.ruffle();
      const timedCall=(method,...args)=>{const start=wallNow();const result=api.callExternalInterface(method,...args);window.__racerPerf.push({method,ms:wallNow()-start,frame:globalThis.__ruffleClock.frame,length:typeof result==='string'?result.length:null});return result};
      window.__profileRawState=()=>timedCall('netplayState');
      const advanceTimed=()=>{const start=wallNow();__ruffleClock.advance(1);window.__racerPerf.push({method:'advance',ms:wallNow()-start,frame:__ruffleClock.frame})};`);
    source=source.replaceAll('api.callExternalInterface(', 'timedCall(');
    source=source.replace('const result=timedCall(method,...args);','const result=api.callExternalInterface(method,...args);');
    source=source.replaceAll('__ruffleClock.advance(1);','advanceTimed();');
    source=source.replace('const start=wallNow();advanceTimed();window.__racerPerf','const start=wallNow();__ruffleClock.advance(1);window.__racerPerf');
    await route.fulfill({response,body:source});
   });
   await page.goto('http://127.0.0.1:19512/');
   const init=await page.evaluate(async()=>{
    const {createGame}=await import('/netplay.mjs');
    window.game=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});
    const inner=document.querySelector('iframe').contentWindow;inner.__racerPerf=[];
    return {boot:game.bootFrames,length:game.inspect().length};
   }).catch(async error=>{console.log(name,'BOOT_MESSAGES',JSON.stringify(messages.slice(-25)));await page.screenshot({path:`local/evidence/rotate-racer-profile-${name}${suffix}-failed.png`});throw error});
   console.log(name,'INIT',JSON.stringify(init));
   let cdp;
   if(name==='chromium'){cdp=await page.context().newCDPSession(page);await cdp.send('Profiler.enable');await cdp.send('Profiler.setSamplingInterval',{interval:1000});await cdp.send('Profiler.start')}
   const samples=[];
   for(let from=1;from<=frames;from+=30){
    const sample=await page.evaluate(({from})=>{
     const times=[];
     for(let frame=from;frame<from+30;frame++){
      const masks=[frame<135?2:frame<150?6:frame<235?2:1,frame<175?2:frame<190?6:frame<285?2:1];
      const start=performance.now();game.step({frame,masks});times.push(performance.now()-start);
     }
     const frame=from+29,start=performance.now(),hash=game.stateHash(),hashMs=performance.now()-start;
     const state=game.inspect();
     return {frame,times,hash,hashMs,length:state.length,prefix:state.slice(0,150)};
    },{from});samples.push(sample);
    if(sample.frame%120===0)console.log(name,JSON.stringify({frame:sample.frame,stepMs:sample.times.reduce((a,b)=>a+b,0)/30,hashMs:sample.hashMs,length:sample.length}));
   }
   const raw=await page.evaluate(()=>{
    const inner=document.querySelector('iframe').contentWindow,values=[];
    for(let i=0;i<3;i++){const start=performance.now();const value=inner.__profileRawState();values.push({ms:performance.now()-start,length:value.length,equalsPrevious:i===0||value===window.lastRawState});window.lastRawState=value}
    return {values,events:inner.__racerPerf,state:window.lastRawState,contexts:inner.__racerContexts};
   });
   await page.screenshot({path:`local/evidence/rotate-racer-profile-${name}${suffix}.png`});
   if(cdp){const {profile}=await cdp.send('Profiler.stop');await writeFile(`local/evidence/rotate-racer-chromium${suffix}.cpuprofile`,JSON.stringify(profile));await cdp.detach()}
   await writeFile(`local/evidence/rotate-racer-profile-${name}${suffix}-state.txt`,raw.state);
   const events=raw.events,summary={};
   for(const method of new Set(events.map(e=>e.method))){const rows=events.filter(e=>e.method===method),sorted=rows.map(e=>e.ms).sort((a,b)=>a-b);summary[method]={count:rows.length,mean:sorted.reduce((a,b)=>a+b,0)/rows.length,p50:sorted[Math.floor(sorted.length*.5)],p95:sorted[Math.floor(sorted.length*.95)],max:sorted.at(-1)}}
   const report={name,browserVersion:browser.version(),channel:name==='chromium'?chromiumChannel:undefined,headed,frames,renderer:renderer||'default',init,samples,raw:raw.values,summary,events,systemInfo,contexts:raw.contexts};reports.push(report);
   console.log(name,'SUMMARY',JSON.stringify(summary),'RAW',JSON.stringify(raw.values));
   await writeFile(`local/evidence/rotate-racer-profile-${name}${suffix}.json`,JSON.stringify(report,null,2));
  }finally{await browser.close()}
 }
 await writeFile(`local/evidence/rotate-racer-profile${suffix}.json`,JSON.stringify(reports,null,2));
}finally{await new Promise(resolve=>server.close(resolve))}
