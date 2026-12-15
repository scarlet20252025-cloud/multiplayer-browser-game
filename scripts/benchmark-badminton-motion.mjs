import http from 'node:http'
import {spawn} from 'node:child_process'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import {tmpdir} from 'node:os'
const root=resolve(process.argv[2]+'/badminton-two')
const profile=await mkdtemp(tmpdir()+'/rally-')
await writeFile(profile+'/user.js','user_pref("media.volume_scale", "0.0");\nuser_pref("network.proxy.type", 0);\nuser_pref("browser.shell.checkDefaultBrowser", false);')
const server=http.createServer(async(req,res)=>{
 if(req.method==='POST'){
  let data='';for await(const d of req)data+=d
  if(!data.startsWith("{"))process.exitCode=1;console.log(data);res.end();child.kill();server.close();clearTimeout(timer);return
 }
 if(req.url==='/'){
 res.setHeader('content-type','text/html');res.end(`<body><script type=module>
 try{
 let t=performance.now()
 const {createGame}=await import('/netplay.mjs')
 const game=await createGame({mount:document.body,tickRate:60,playerCount:2,seed:1234,levelId:0})
 const init=performance.now()-t,hash=game.stateHash(),samples=[],checks=[]
  const c=document.createElement('canvas');c.width=180;c.height=100
 const ctx=c.getContext('2d',{willReadFrequently:true})
 let last='',times=[],renders=0
 function sample(){
 const img=document.querySelector('[data-local-frame]')
 renders++
 if(img&&(img.width||img.naturalWidth))try{
 ctx.drawImage(img,0,300,360,200,0,0,180,100)
 const data=new Uint32Array(ctx.getImageData(0,0,180,100).data.buffer)
 let hash=0;for(let i=0;i<data.length;i+=7)hash=(hash*31+data[i])|0
 if(hash!==last){times.push(performance.now());last=hash}
 }catch{}
 requestAnimationFrame(sample)
 }
 sample()
 const start=performance.now()
 for(let frame=1;frame<=180;frame++){
 const masks=[frame%50<25?2:1,frame%35<20?16:0]; t=performance.now()
 game.step({frame,masks});samples.push(performance.now()-t)
 if(frame%30===0)checks.push(game.stateHash())
 await new Promise(r=>setTimeout(r,Math.max(0,start+frame*1000/60-performance.now())))
 }
 samples.sort((a,b)=>a-b)
 await fetch('/',{method:'POST',body:JSON.stringify({duration:performance.now()-start,renders,changes:times.length,gaps:times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>b-a).slice(0,10),init,hash,checks,avg:samples.reduce((a,b)=>a+b)/180,p95:samples[170],median:samples[90]})})
 }catch(e){await fetch('/',{method:'POST',body:String(e)})}</script>`);return}
 try{
 const f=resolve(root+req.url);if(!f.startsWith(root+'\\'))throw Error()
 let data=await readFile(f)
 if(req.url==='/runtime.mjs')data=data.toString().replace('player.volume=0.5','player.volume=0')
 res.setHeader('content-type',({'.wasm':'application/wasm','.js':'text/javascript','.mjs':'text/javascript','.html':'text/html'})[extname(f)]||'application/octet-stream')
 res.end(data)
 }catch{res.writeHead(404);res.end()}
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const child=spawn('C:/Program Files/Mozilla Firefox/firefox.exe',['-no-remote','-headless','-profile',profile,'http://127.0.0.1:'+server.address().port],{windowsHide:true,stdio:'ignore'})
const timer=setTimeout(()=>{child.kill();server.close();process.exitCode=1;console.error('timeout')},120000)
child.once('exit',async()=>{clearTimeout(timer);server.close();await rm(profile,{recursive:true,force:true,maxRetries:5})})
