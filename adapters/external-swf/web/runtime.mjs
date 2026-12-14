import {installRuffleClock} from './clock.mjs'
import {movieInput} from './input.mjs'
import build from './build.mjs'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
window.startMovie=async ({seed,levelId,signal,onProgress})=>{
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
 const sport=build.id==='badminton-two'
 const rooms=build.id==='boxhead-rooms'
 const halloween=build.id==='boxhead-halloween'
 const shared=rooms||halloween||build.id==='boxhead-more'
 document.addEventListener('visibilitychange',e=>e.stopImmediatePropagation(),true)
 installRuffleClock({epochMs:1700000000000,randomSeed:seed,tickMs:1000/build.tickRate})
 // Checkpoints may be read after the browser has presented the frame.
 const getContext=HTMLCanvasElement.prototype.getContext
 HTMLCanvasElement.prototype.getContext=function(type,options){
  return getContext.call(this,type,type.includes('webgl')?{...options,preserveDrawingBuffer:true}:options)
 }
 // Keep the isolated movie offline except for its local runtime and SWF.
 const localFetch=window.fetch.bind(window)
 window.fetch=async (input,init)=>{
  const request=new Request(input,init)
  if(new URL(request.url).origin!==location.origin)return new Response(null,{status:403})
  return localFetch(request,{redirect:'error'})
 }
 const script=document.createElement('script')
 script.src='./runtime/ruffle.js'
 await new Promise((ok,fail)=>{
  script.onload=ok
  script.onerror=()=>fail(Error('播放器加载失败'))
  document.head.append(script)
 })
 const player=RufflePlayer.newest().createPlayer()
 document.body.append(player)
 await player.ruffle().load({url:build.file,autoplay:'on',unmuteOverlay:'hidden',allowNetworking:sport?'internal':'none',allowScriptAccess:false})
 player.volume=0.5
 for(let i=0;!player.metadata;i++){
  signal?.throwIfAborted()
  if(i>1500)throw Error('游戏加载超时')
  await wait(50)
 }
 const input=movieInput(player,sport,shared)
 if(shared&&(!Number.isInteger(levelId)||levelId<0||levelId>(rooms?4:halloween?0:7)))throw Error('地图编号无效')
 const sequence=rooms?[[850],[80,230,280],[80,80+140*levelId,225]]
 // The original scene has a one-off stall on tick 185, even when idle.
 // Finish this initial transition before both browsers signal ready.
 :halloween?[[960],[90,250,330],[1,'start'],[186]]
 :shared?[[1050],[90,240,250],[100,125+157*(levelId%4),levelId<4?135:350]]:sport?[[900],[400,360,427],[75,555,407],[25,240,155],[25,360,155],[75,360,435],[60,360,449]]
 :[[1050],[70,320,levelId===1?321:285],[95,320,285]]
 const total=sequence.reduce((sum,[n])=>sum+n,0)
 let loaded=0
 for(const [ticks,x,y] of sequence){
  if(x==='start')input.apply([0,16])
  else if(x){
   input.pointer('pointermove',x,y)
   __ruffleClock.advance(3)
   input.pointer('pointerdown',x,y)
   __ruffleClock.advance(2)
   input.pointer('pointerup',x,y)
  }
  if(halloween&&!x)input.apply([0,0])
  for(let i=0;i<ticks;i++){
   signal?.throwIfAborted()
   __ruffleClock.advance(1)
   if(++loaded%60===0)onProgress?.({phase:'initialize',title:'正在进入双人游戏',detail:'准备进度 '+Math.floor(loaded*100/total)+'%'})
   if(i%4===0)await wait(0)
  }
 }
 const source=player.shadowRoot.querySelector('canvas')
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
  if(dark<1400||red.some(n=>n<8))throw Error('未能进入双人球场，请重试')
 }
 let darkSince=null
 function stateHash(){
  ctx.drawImage(source,0,0)
  const bytes=ctx.getImageData(0,0,720,540).data
  let hash=2166136261,lit=0
  for(let i=0;i<bytes.length;i+=20){
   const pixel=(bytes[i]>>4)*256+(bytes[i+1]>>4)*16+(bytes[i+2]>>4)
   if(pixel)lit++
   hash=Math.imul(hash^pixel,16777619)
  }
  // Halloween fades fully to black before its name-entry screen. Still hash
  // that frame so a one-sided graphics failure cannot silently pass.
  if(lit)darkSince=null
  else{
   darkSince??=frame
   if(!halloween||!frame||frame-darkSince>=30)throw Error('无法读取游戏画面')
  }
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
  const labels=halloween?[[48,89,152,26],[10,159,230,26],[0,241,60,28],[55,285,140,27]]
   :rooms?[[15,0,220,26],[10,112,230,26],[0,194,60,28],[55,238,140,27]]
   :shared?[[5,0,171,19],[0,76,185,20],[3,142,42,21],[60,177,84,20]]:[[10,0,120,26],[0,61,140,24],[0,92,140,23],[43,124,54,23]]
  const [sx,sy,w0,h0]=halloween?[235,193,240,312]:rooms?[235,193,240,265]:shared?[270,202,185,200]:[290,239,140,147]
  ctx.drawImage(source,sx,sy,w0,h0,0,0,w0,h0)
  const data=ctx.getImageData(0,0,w0,h0).data
  for(const [left,top,w,h] of labels){
   let ink=0,white=0
   for(let y=top;y<top+h;y++)for(let x=left;x<left+w;x++){
    const i=(y*w0+x)*4
    if(data[i]<75&&data[i+1]<75&&data[i+2]<75)ink++
    if(data[i]>225&&data[i+1]>225&&data[i+2]>225)white++
   }
   if(ink<w*h*.065||ink>w*h*(shared ? .25 : .2)||white<w*h*.32)return false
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
 const coop=shared||(!sport&&Number(levelId)===0)
 return {stateHash,resultLabel:()=>coop?'合作挑战结束':undefined,step(message){
  if(message.frame!==++frame)throw Error('帧序错误')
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
