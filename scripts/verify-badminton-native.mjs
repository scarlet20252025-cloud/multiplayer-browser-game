import {spawn} from 'node:child_process'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
if(!/^https?:/.test(process.argv[2]||''))throw Error('Provide lobby origin')
const independent=process.argv.includes('--independent')
const extended=process.argv.includes('--extended')
const duration=extended?16000:8000
const instances=[]
async function launch(port){
const profile=await mkdtemp(tmpdir()+'/bird-')
await writeFile(profile+'/user.js','user_pref("media.volume_scale","0.0");\nuser_pref("network.proxy.type",0);\nuser_pref("browser.shell.checkDefaultBrowser",false);')
const child=spawn('C:/Program Files/Mozilla Firefox/firefox.exe',['-no-remote','-headless','-profile',profile,'--remote-debugging-port',String(port),'about:blank'],{windowsHide:true,stdio:'ignore'})
instances.push({child,profile})
await wait(3000)
const sock=new WebSocket('ws://127.0.0.1:'+port+'/session')
await new Promise((r,j)=>{sock.onopen=r;sock.onerror=j})
let id=0
const pending=new Map()
sock.onmessage=e=>{let o=JSON.parse(e.data);pending.get(o.id)?.(o);pending.delete(o.id)}
const cmd=async(method,params={})=>{
 const reply=await new Promise(r=>{pending.set(++id,r);sock.send(JSON.stringify({method,params,id}))})
 if(reply.error)throw Error(reply.message)
 return reply.result
}
await cmd('session.new',{capabilities:{}})
if(extended)await cmd('script.addPreloadScript',{functionDeclaration:String(()=>{
 if(window!==top||location.pathname!=='/badminton-two/index.html')return
 const send=WebSocket.prototype.send
 const observed=new WeakSet()
 window.arrivals=[]
 WebSocket.prototype.send=function(...args){
  if(!observed.has(this)&&new URL(this.url).pathname==='/lockstep'){
   observed.add(this)
   this.addEventListener('message',({data})=>{
    if(!window.rallyStart)return
    const time=Math.round(performance.now()-window.rallyStart)
    const packet=JSON.parse(data)
    if(packet.type==='frame')arrivals.push([time,packet.frame])
   })
  }
  return send.apply(this,args)
 }
})})
return {cmd,sock,context:(await cmd('browsingContext.getTree')).contexts[0].context}
}
try{
const first=await launch(19682),second=independent?await launch(19683):first
const a=first.context,b=independent?second.context:(await first.cmd('browsingContext.create',{type:'window'})).context
const cmd=(method,params)=>([params.context,params.target?.context].includes(b)?second:first).cmd(method,params)
const ev=async(context,expression)=>(await cmd('script.evaluate',{target:{context},expression,awaitPromise:true})).result?.value
const go=(context,url)=>cmd('browsingContext.navigate',{context,url,wait:'complete'})
const click=async(c,s,value)=>{
 for(let i=0;i<200;i++){
 if(await ev(c,`(()=>{const el=document.querySelector('${s}');if(!el||el.disabled)return false;if(${value!==undefined}){el.value='${value}';el.dispatchEvent(new Event('input',{bubbles:true}))}else el.click();return true})()`))return
 await wait(100)
 }
 throw Error(s)
}
const room='NP-rally-'+Date.now().toString(36)
await go(a,process.argv[2])
await click(a,'[data-action="focus-create"][data-game="badminton-two"]')
await click(a,'#create-name',room)
await click(a,'#create-password','test-rally')
await click(a,'[data-action="create-room"]')
await click(a,'.room-layout')
await go(b,await ev(a,'location.href'))
await click(b,'#join-password','test-rally')
await click(b,'[data-action="confirm-join"]')
await click(b,'.room-layout')
await wait(800)
await click(a,'[data-action="level"][data-game="badminton-two"][data-level="0"]')
await click(b,'[data-action="confirm-level"]')
console.log('loading')
await Promise.all([a,b].map(async c=>{
 for(let i=0;i<180;i++){
 if(await ev(c,"+document.querySelector('[data-local-frame]')?.dataset.localFrame>10"))return
 await wait(500)
 }
 throw Error(await ev(c,'document.body.innerText'))
}))
const report={duration,targetHz:60,independent,origin:process.argv[2],responses:[],rallies:[]}
for(const [context,key] of [[b,'a'],[a,'d']]){
 await cmd('browsingContext.activate',{context})
 await ev(context,`(()=>{
 const img=document.querySelector('[data-local-frame]')
 const c=document.createElement('canvas');c.width=150;c.height=30
 const ctx=c.getContext('2d',{willReadFrequently:true})
 window.trace=[]
 function begin(){
 const t=performance.now()
 function tick(){
 const ms=Math.round(performance.now()-t)
 if(ms>1100)return
 ctx.drawImage(img,${key==='a'?390:30},370,300,60,0,0,150,30)
 const data=ctx.getImageData(0,0,150,30).data
 let sum=0,n=0
 for(let i=0;i<data.length;i+=4)if(data[i]>230&&data[i+1]>230&&data[i+2]>230){sum+=i/4%150;n++}
 trace.push([ms,+img.dataset.localFrame,Math.round(sum*2/n)])
 requestAnimationFrame(tick)
 }
 tick()
 }
 begin()
 })()`)
 await cmd('input.performActions',{context,actions:[{type:'key',id:'keys',actions:[{type:'keyDown',value:key},{type:'pause',duration:800},{type:'keyUp',value:key}]}]})
 await wait(400)
 const trace=JSON.parse(await ev(context,'JSON.stringify(trace)'))
 const first=trace.find(r=>r[2]!=null&&Math.abs(r[2]-trace[0][2])>3)
 if(!first||trace[0][2]==null)throw Error('No visible movement: '+key)
 report.responses.push({key,ms:first[0],trace})
 console.log(key,trace.length,trace.slice(0,3),trace.at(-1),trace.find(r=>Math.abs(r[2]-trace[0][2])>3))
 await writeFile('local/native-'+key+'.json',JSON.stringify(trace))
 const shot=await cmd('browsingContext.captureScreenshot',{context})
 await writeFile('local/native-'+key+'.png',Buffer.from(shot.data,'base64'))
}
// Read both visible presentation layers during a rally. Screenshot capture
// runs separately to avoid delaying the browser compositor while measuring.
for(const context of [a,b])await ev(context,`(()=>{
 const img=document.querySelector('[data-local-frame]')
 const c=document.createElement('canvas')
 c.width=120;c.height=75
 const ctx=c.getContext('2d',{willReadFrequently:true})
 window.rally=[];window.presentations=[]
 const start=window.rallyStart=performance.now()
 let last
 function poll(){
  const t=Math.round(performance.now()-start)
  if(t>=${duration})return
  presentations.push([t,+img.dataset.localFrame,Number(img.dataset.logicFrame)])
  ctx.drawImage(img,0,90,720,450,0,0,120,75)
  const pixels=new Uint32Array(ctx.getImageData(0,0,120,75).data.buffer)
  let hash=0
  for(const pixel of pixels)hash=Math.imul(hash^pixel,16777619)
  if(last!==hash)rally.push([t,Number(img.dataset.logicFrame??img.dataset.localFrame),hash])
  last=hash
  requestAnimationFrame(poll)
 }
 poll()
})()`)
if(independent){
 await Promise.all([a,b].map((context,i)=>{
  const actions=[]
  for(let j=0;j<Math.ceil(duration/345);j++){
   const keys=['j',((j+i)%2?'d':'a')]
   if(j%3===i)keys.push('w')
   for(const value of keys)actions.push({type:'keyDown',value})
   actions.push({type:'pause',duration:300})
   for(const value of keys)actions.push({type:'keyUp',value})
   actions.push({type:'pause',duration:45})
  }
  return cmd('input.performActions',{context,actions:[{type:'key',id:'keys',actions}]})
 }))
}else for(let i=0;i<Math.ceil(duration/345);i++){
 const context=i%2?b:a
 await cmd('browsingContext.activate',{context})
 const keys=['j',['a','d','d','a'][i%4],'w']
 const actions=keys.map(value=>({type:'keyDown',value}))
 await cmd('input.performActions',{context,actions:[{type:'key',id:'keys',actions:[...actions,{type:'pause',duration:335},...actions.map(x=>({...x,type:'keyUp'}))]}]})
}
for(const context of [a,b]){
 const frames=JSON.parse(await ev(context,'JSON.stringify(rally)'))
 const gaps=frames.map(([t],i)=>t-(i?frames[i-1][0]:0)).concat(duration-frames.at(-1)[0]).sort((a,b)=>a-b)
 const presentations=JSON.parse(await ev(context,'JSON.stringify(presentations)'))
 if(!presentations.every(p=>Number.isSafeInteger(p[2])))throw Error('Missing logical frame ID on Firefox mirror')
 const visible=new Set(presentations.map(row=>row[1])).size
 const submitted=presentations.at(-1)[1]-presentations[0][1]+1
 const logicHz=(presentations.at(-1)[2]-presentations[0][2])*1000/(presentations.at(-1)[0]-presentations[0][0])
 const stats={logicHz,submitted,visible,changes:frames.length,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1)}
 console.log(stats)
 if(frames.length<2)throw Error('Frozen rally')
 const arrivals=extended?JSON.parse(await ev(context,'JSON.stringify(arrivals)')).filter(([ms])=>ms<duration):undefined
 if(extended&&!arrivals.length)throw Error('No frame arrival trace')
 report.rallies.push({...stats,frames,presentations,arrivals})
}
if(independent){
 // Both isolated windows begin at the same presentation sequence number.
 const first=new Map(report.rallies[0].frames.map(([,id,hash])=>[id,hash]))
 const overlap=report.rallies[1].frames.filter(([,id])=>first.has(id))
 report.shared=overlap.length
 report.identical=overlap.filter(([,id,hash])=>first.get(id)===hash).length
 console.log('Matching visible frames',report.identical,'/',report.shared)
}
await writeFile('local/native-rally.json',JSON.stringify(report))
for(let i=0;i<8;i++){
 const context=i%2?b:a
 await cmd('browsingContext.activate',{context})
 const direction=['a','d','d','a'][i%4]
 const actions=['j',direction,'w'].map(value=>({type:'keyDown',value}))
 await cmd('input.performActions',{context,actions:[{type:'key',id:'keys',actions:[...actions,{type:'pause',duration:250},...actions.map(x=>({...x,type:'keyUp'}))]}]})
 const shot=await cmd('browsingContext.captureScreenshot',{context})
 await writeFile('local/rally-action-'+i+'.png',Buffer.from(shot.data,'base64'))
 console.log(i,await ev(context,"document.querySelector('[data-local-frame]')?.dataset.localFrame"))
}
for(const browser of new Set([first,second])){
 await browser.cmd('session.end')
 browser.sock.close()
}
}finally{
 for(const {child} of instances)child.kill()
 await wait(1200)
 for(const {profile} of instances)await rm(profile,{recursive:true,force:true,maxRetries:5})
}
