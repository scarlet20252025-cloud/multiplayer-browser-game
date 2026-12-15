import {installRuffleClock} from './clock.mjs'
import {movieInput} from './input.mjs'
import build from './build.mjs'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
window.startMovie=async ({seed,levelId,signal,onProgress,courtRecovery=false})=>{
 // Pin the backing store independently of browser zoom and monitor DPI.
 Object.defineProperty(window,'devicePixelRatio',{value:1,configurable:true})
 // Menu clicks focus the movie. Physical keys must go through the lobby.
 for(const type of ['keydown','keyup']){
  window.addEventListener(type,event=>{
   if(!event.isTrusted)return
   event.stopImmediatePropagation()
   const forwarded=new parent.KeyboardEvent(type,{
    code:event.code,key:event.key,repeat:event.repeat,ctrlKey:event.ctrlKey,
    altKey:event.altKey,shiftKey:event.shiftKey,metaKey:event.metaKey,cancelable:true
   })
   if(!parent.dispatchEvent(forwarded))event.preventDefault()
  },true)
 }
 window.addEventListener('blur',()=>parent.dispatchEvent(new parent.Event('blur')))
 const sport=build.tickRate===60
 // Boxhead persists its last arena. Start each isolated movie with Ruffle's
 // in-memory backend so relative menu clicks replay from the same selection.
 if(!sport)Object.defineProperty(window,'localStorage',{value:null,configurable:true})
 document.addEventListener('visibilitychange',e=>e.stopImmediatePropagation(),true)
 installRuffleClock({epochMs:1700000000000,randomSeed:seed,tickMs:1000/build.tickRate})
 // Hash the original draw sequence before platform-specific rasterization.
 // This iframe owns its Canvas prototype. Keep the last complete draw when
 // the movie advances without painting a new frame.
 let drawHash=2166136261,drawCount=0,reset=true
 if(sport){
  const proto=CanvasRenderingContext2D.prototype
  const set=proto.setTransform
  proto.setTransform=function(a,b,c,d,x,y){
   if(arguments.length===6){
    if(reset){drawHash=2166136261;drawCount=0;reset=false}
    drawCount++
    for(const v of arguments)drawHash=Math.imul(drawHash^Math.round(v*65536),16777619)
   }
   return set.apply(this,arguments)
  }
 }
 // Checkpoints may be read after the browser has presented the frame.
 const getContext=HTMLCanvasElement.prototype.getContext
 HTMLCanvasElement.prototype.getContext=function(type,options){
  // The Firefox badminton mirror and score probe both read from this surface.
  if(sport&&type==='2d'&&(courtRecovery||/Firefox\//.test(navigator.userAgent)))
   return getContext.call(this,type,{...options,willReadFrequently:true})
  return getContext.call(this,type,type.includes('webgl')?{...options,preserveDrawingBuffer:true}:options)
 }
 // Keep the isolated movie offline except for its local runtime and SWF.
 const localFetch=window.fetch.bind(window)
 const shared=sport?null:await import('./assets.mjs')
 let assetFailure
 const report=(title,detail)=>onProgress?.({phase:'initialize',title,detail})
 window.fetch=async (input,init)=>{
  const request=new Request(input,init)
  if(new URL(request.url).origin!==location.origin)return new Response(null,{status:403})
  if(shared){
   try{return await shared.fetchGameAsset(localFetch,new Request(request,{redirect:'error'}),signal,onProgress)}
   catch(error){assetFailure=error;throw error}
  }
  const asset=sport&&build.assets?.find(a=>new URL(a.original,import.meta.url).href===request.url)
  if(asset){
   try{
    const response=await downloadAsset(asset,localFetch,signal,onProgress)
    report(asset.original.endsWith('.wasm')?'正在编译播放器':'正在解析游戏文件','首次在此设备启动可能需要一些时间。')
    return response
   }catch(error){assetFailure=error;throw error}
  }
  return localFetch(request,{redirect:'error'})
 }
 if(sport)onProgress?.({phase:'cache',title:'正在加载播放器脚本',detail:'正在建立本地运行环境。'})
 const script=document.createElement('script')
 script.src='./runtime/ruffle.js'
 await new Promise((ok,fail)=>{
  const timer=sport?setTimeout(()=>fail(Error('播放器脚本加载超时，请重试')),20000):null
  script.onload=()=>{clearTimeout(timer);ok()}
  script.onerror=()=>{clearTimeout(timer);fail(Error('播放器脚本加载失败'))}
  document.head.append(script)
 })
 const player=RufflePlayer.newest().createPlayer()
 document.body.append(player)
 if(sport)onProgress?.({phase:'download',title:'正在启动播放器',detail:'正在检查浏览器兼容性。'})
 try{
  await player.ruffle().load({...(sport?{preferredRenderer:'canvas'}:{}),url:build.file,autoplay:'on',unmuteOverlay:'hidden',allowNetworking:sport?'internal':'none',allowScriptAccess:false})
 }catch(error){
  if(assetFailure)throw assetFailure
  if(sport&&error?.name==='CompileError')throw Error('此浏览器无法编译播放器，请更新 Firefox 或 Edge 后重试。')
  throw error
 }
 player.volume=0.5
 for(let i=0;!player.metadata;i++){
  if(assetFailure)throw assetFailure
  signal?.throwIfAborted()
  if(i>1500)throw Error('游戏加载超时')
  await wait(50)
 }
 if(sport)report('正在进入双人游戏','正在载入球场和双方角色。')
 const input=movieInput(player,sport,courtRecovery)
 const sequence=sport?[[900],[400,360,427],[75,555,407],[25,240,155],[25,360,155],[75,360,435],[60,360,449]]
 // In the first duel arena Ruffle draws the cameras but omits both actors.
 :levelId===1?[[1050],[70,320,321],[60,627,255],[110,320,280]]
 :[[1050],[70,320,285],[95,320,285]]
 const total=sequence.reduce((sum,[n])=>sum+n,0)
 let loaded=0
 // Yield without the nested timer clamp. Keep every original clock tick.
 const channel=sport?new MessageChannel():null
 const yieldBoot=()=>channel?new Promise(resolve=>{
  channel.port1.onmessage=()=>resolve()
  channel.port2.postMessage(null)
 }):wait(0)
 try{
  for(const [ticks,x,y] of sequence){
   if(x){
    // Let the browser commit layout without advancing either peer's clock.
    if(courtRecovery)await wait(16)
    input.pointer('pointermove',x,y)
    __ruffleClock.advance(3)
    input.pointer('pointerdown',x,y)
    __ruffleClock.advance(2)
    input.pointer('pointerup',x,y)
   }
   for(let i=0;i<ticks;i++){
    signal?.throwIfAborted()
    reset=true
    __ruffleClock.advance(1)
    if(++loaded%60===0)onProgress?.({phase:'initialize',title:'正在进入双人游戏',detail:'准备进度 '+Math.floor(loaded*100/total)+'%'})
    if(i%4===0)await yieldBoot()
   }
  }
 }finally{
  channel?.port1.close()
  channel?.port2.close()
 }
 const source=player.shadowRoot.querySelector('canvas')
 if(sport){
  cacheCourt(source)
  // Detect changes in the actual paths too (e.g. digits at a fixed position).
  const screen=source.getContext('2d')
  const fill=screen.fill,paths=new WeakMap()
  let serial=0
  screen.fill=function(path){
   if(path instanceof Path2D){
    if(!paths.has(path))paths.set(path,++serial)
    drawHash=Math.imul(drawHash^paths.get(path),16777619)
   }
   return fill.apply(this,arguments)
  }
 }
 const buffer=document.createElement('canvas')
 buffer.width=720
 buffer.height=540
 const ctx=buffer.getContext('2d',{willReadFrequently:true})
 if(sport){
  // The first rally starts with a red 0-0 display on a dark panel.
  ctx.drawImage(source,source.width*320/720,source.height*52/540,source.width*80/720,source.height*30/540,0,0,80,30)
  const panel=ctx.getImageData(0,0,80,30).data
  const red=[0,0,0]
  let dark=0
  for(let i=0;i<panel.length;i+=4){
   const x=i/4%80
   if(panel[i]>150&&panel[i+1]<80&&panel[i+2]<80)red[x<28?0:x<52?1:2]++
   if(panel[i]<50&&panel[i+1]<50&&panel[i+2]<50)dark++
  }
  // Some mobile browsers alter canvas readback. The pinned court has the
  // same draw sequence before rasterization on Chromium, Firefox and WebKit.
  const signature=(drawHash>>>0).toString(16).padStart(8,'0')
  if((dark<1400||red.some(n=>n<8))&&signature!=='17e3c2b4'){
   const error=Error('双人球场未就绪，请重试（'+signature+'）')
   error.code='COURT_NOT_READY'
   throw error
  }
 }
 function stateHash(){
  if(sport){
   if(!drawCount)throw Error('球场渲染未就绪')
   ctx.drawImage(source,0,0,8,6)
   if(!ctx.getImageData(0,0,8,6).data.some((v,i)=>i%4!==3&&v>50))throw Error('无法读取球场画面')
   return (drawHash>>>0).toString(16).padStart(8,'0')
  }
  ctx.drawImage(source,0,0)
  const bytes=ctx.getImageData(0,0,720,540).data
  let hash=2166136261,lit=0
  for(let i=0;i<bytes.length;i+=20){
   const pixel=(bytes[i]>>4)*256+(bytes[i+1]>>4)*16+(bytes[i+2]>>4)
   if(pixel)lit++
   hash=Math.imul(hash^pixel,16777619)
  }
  if(!lit)throw Error('无法读取游戏画面')
  return (hash>>>0).toString(16).padStart(8,'0')
 }
 // The original red scoreboard replaces the score with P1 WINS or P2 WINS.
 // Confirm the P and trailing S before identifying the central digit segment.
 function courtWinner(){
  ctx.drawImage(source,309,55,103,24,0,0,103,24)
  const data=ctx.getImageData(0,0,103,24).data
  function red(x,y,w,h){
   let n=0
   for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
    const k=(j*103+i)*4
    if(data[k]>150&&data[k+1]<80&&data[k+2]<80)n++
   }
   return n
  }
  if(red(37,2,21,20)<50||red(84,1,19,22)<60)return
  if(red(2,3,5,17)>23&&red(23,3,4,7)>9&&red(22,14,6,7)>9&&red(17,10,8,4)<5)return 0
  if(red(0,3,2,17)>17&&red(27,3,5,7)>9&&red(18,10,11,4)>9&&red(16,14,5,7)>9)return 1
 }
 let previousWinner
 // Compare contrast in the four fixed score-page labels, ignoring score and name.
 function coopScorePage(){
  ctx.drawImage(source,290,239,140,147,0,0,140,147)
  const data=ctx.getImageData(0,0,140,147).data
  for(const [left,top,w,h] of [[10,0,120,26],[0,61,140,24],[0,92,140,23],[43,124,54,23]]){
   let ink=0,white=0
   for(let y=top;y<top+h;y++)for(let x=left;x<left+w;x++){
    const i=(y*140+x)*4
    if(data[i]<75&&data[i+1]<75&&data[i+2]<75)ink++
    if(data[i]>225&&data[i+1]>225&&data[i+2]>225)white++
   }
   if(ink<w*h*.065||ink>w*h*.2||white<w*h*.32)return false
  }
  return true
 }
 // Default duel ends at ten deaths. The left counter is P2, the right P1.
 // Require a stable counter and the original winner screen before reporting.
 let candidate,confirmed,winChecks=0
 function duelResult(){
  ctx.drawImage(source,0,0)
  function ten(x){
   const data=ctx.getImageData(x,86,22,18).data
   const columns=new Uint8Array(22)
   for(let i=0;i<data.length;i+=4)if(data[i]>160)columns[(i/4)%22]++
   return columns[1]<3&&columns[5]>10&&columns[6]>10&&columns[8]<5&&
    columns[12]>7&&columns[13]>8&&columns[16]<7&&columns[18]>8&&columns[19]>8
  }
  const left=ten(137),right=ten(641)
  if(left!==right){
   const winner=left?0:1
   if(candidate===winner)confirmed=winner
   candidate=winner
  }else candidate=undefined
  if(confirmed===undefined)return
  function label(x,y,w,h,minBlack,minWhite){
   const data=ctx.getImageData(x,y,w,h).data
   let black=0,white=0
   for(let i=0;i<data.length;i+=4){
    if(data[i]<60&&data[i+1]<60&&data[i+2]<60)black++
    if(data[i]>225&&data[i+1]>225&&data[i+2]>225)white++
   }
   return black>=minBlack&&white>=minWhite
  }
  const visible=label(206,294,156,34,1200,640)&&label(402,294,107,34,900,440)&&
   label(290,351,140,23,170,1200)&&label(330,382,60,27,78,500)
  winChecks=visible?winChecks+1:0
  if(winChecks>=2)return {winner:confirmed}
 }
 let frame=0,scoreChecks=0
 const coop=!sport&&Number(levelId)===0
 return {stateHash,resultLabel:()=>coop?'合作挑战结束':undefined,step(message){
  if(message.frame!==++frame)throw Error('帧序错误')
  reset=true
  input.apply(message.masks,message.pressed)
  __ruffleClock.advance(1)
  if(sport&&frame%15===0){
   const winner=courtWinner()
   if(winner!==undefined&&winner===previousWinner)return {winner}
   previousWinner=winner
  }
  if(!sport&&!coop&&frame%10===0)return duelResult()
  if(coop&&frame%25===0){
   scoreChecks=coopScorePage()?scoreChecks+1:0
   if(scoreChecks>=2)return {winner:null}
  }
 }}
}

// Reuse only the two fixed bitmap paths (wall and floor). Keep the rest of
// the display list live, including shadows, trails, score and the players.
function cacheCourt(source){
 const context=source.getContext('2d')
 const fill=context.fill
 const layers=new Map()
 context.fill=function(path,rule){
  const style=this.fillStyle
  if(!(style instanceof CanvasPattern)||!(path instanceof Path2D)||
     this.globalCompositeOperation!=='source-over')return fill.apply(this,arguments)
  const m=this.getTransform()
  const wall=Math.abs(m.e-360.05)<0.01&&m.f===294.75
  const floor=Math.abs(m.e-311.55)<0.01&&Math.abs(m.f-473.05)<0.01
  if(!wall&&!floor)return fill.apply(this,arguments)
  const filter=this.filter
  const matrix=filter==='none'?'':document.querySelector('feColorMatrix')?.getAttribute('values')
  const key=[m.a,m.b,m.c,m.d,m.e,m.f,this.globalAlpha,this.imageSmoothingEnabled,filter,matrix,rule].join('|')
  let entry=layers.get(wall)
  if(!entry||entry.path!==path||entry.key!==key||entry.style!==style){
   const canvas=entry?.canvas??document.createElement('canvas')
   canvas.width=source.width
   canvas.height=source.height
   const layer=canvas.getContext('2d')
   layer.setTransform(m)
   layer.fillStyle=style
   layer.filter=filter
   layer.globalAlpha=this.globalAlpha
   layer.imageSmoothingEnabled=this.imageSmoothingEnabled
   fill.apply(layer,arguments)
   entry={key,style,path,canvas}
   layers.set(wall,entry)
  }
  this.save()
  this.resetTransform()
  this.filter='none'
  this.globalAlpha=1
  this.drawImage(entry.canvas,0,0)
  this.restore()
 }
}

// The game clock is frozen during setup. Use the outer wall clock for progress.
async function downloadAsset(asset,fetchFile,signal,onProgress){
 const {size,label,url,original}=asset
 for(let attempt=0;attempt<3;attempt++){
  signal?.throwIfAborted()
  const controller=new AbortController()
  const stop=()=>controller.abort()
  signal?.addEventListener('abort',stop,{once:true})
  let timer,loaded=0,last=-Infinity
  const arm=()=>{clearTimeout(timer);timer=setTimeout(stop,12000)}
  const progress=()=>{
   const now=parent.performance.now()
   if(loaded<size&&now-last<150)return
   last=now
   onProgress?.({phase:'download',title:'正在加载'+label,loaded,total:size,
    detail:(attempt?'连接中断，自动重试 '+attempt+'/2。':'')+'已读取 '+Math.floor(loaded*100/size)+'%'})
  }
  try{
   arm()
   progress()
   const response=await fetchFile(new URL(attempt===2?original:url,import.meta.url),{
    redirect:'error',signal:controller.signal,cache:attempt?'reload':'default'
   })
   if(!response.ok)throw Error('HTTP '+response.status)
   const reader=response.body.getReader()
   const chunks=[]
   for(;;){
    const {done,value}=await reader.read()
    if(done)break
    arm()
    loaded+=value.byteLength
    if(loaded>size)throw Error('文件大小异常')
    chunks.push(value)
    progress()
   }
   if(loaded!==size)throw Error('文件不完整')
   const result=new Response(new Blob(chunks),{headers:{'content-type':original.endsWith('.wasm')?'application/wasm':'application/x-shockwave-flash','content-length':String(size)}})
   Object.defineProperty(result,'url',{value:new URL(original,import.meta.url).href})
   return result
  }catch(error){
   stop()
   signal?.throwIfAborted()
   if(attempt===2)throw Error(label+'下载失败（'+(error.name==='AbortError'?'长时间未收到数据':error.message)+'），请重试。')
  }finally{
   clearTimeout(timer)
   signal?.removeEventListener('abort',stop)
  }
  await wait(400*(attempt+1))
 }
}
