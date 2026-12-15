import {spawn} from 'node:child_process'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
if(!/^https?:/.test(process.argv[2]||''))throw Error('Provide lobby origin')
const profile=await mkdtemp(tmpdir()+'/bird-')
await writeFile(profile+'/user.js','user_pref("media.volume_scale","0.0");\nuser_pref("network.proxy.type",0);\nuser_pref("browser.shell.checkDefaultBrowser",false);')
const child=spawn('C:/Program Files/Mozilla Firefox/firefox.exe',['-no-remote','-headless','-profile',profile,'--remote-debugging-port','19682','about:blank'],{windowsHide:true,stdio:'ignore'})
try{
await wait(3000)
const sock=new WebSocket('ws://127.0.0.1:19682/session')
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
const a=(await cmd('browsingContext.getTree')).contexts[0].context,b=(await cmd('browsingContext.create',{type:'window'})).context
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
 console.log(key,trace.length,trace.slice(0,3),trace.at(-1),trace.find(r=>Math.abs(r[2]-trace[0][2])>3))
 await writeFile('local/native-'+key+'.json',JSON.stringify(trace))
 const shot=await cmd('browsingContext.captureScreenshot',{context})
 await writeFile('local/native-'+key+'.png',Buffer.from(shot.data,'base64'))
}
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
await cmd('session.end')
sock.close()
}finally{child.kill();await wait(1200);await rm(profile,{recursive:true,force:true,maxRetries:5})}
