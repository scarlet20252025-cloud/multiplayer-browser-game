import build from './build.mjs'
async function bounded(promise,ms,label){
 let timer
 try{
  return await Promise.race([promise,new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error(label()+'超时，请重试')),ms)
  })])
 }finally{clearTimeout(timer)}
}
export async function createGame(options){
 try{return await openMovie(options,false)}
 catch(error){
  if(build.tickRate!==60||error.code!=='COURT_NOT_READY'||options.signal?.aborted)throw error
  options.onProgress?.({phase:'initialize',title:'正在重新进入双人球场',detail:'正在使用兼容模式，保留当前席位。'})
  return openMovie(options,true)
 }
}
async function openMovie(options,courtRecovery){
 const {mount,tickRate,playerCount,signal}=options
 if(tickRate!==build.tickRate||playerCount!==2)throw Error('房间配置不匹配')
 const box=document.createElement('div')
 Object.assign(box.style,{width:'100%',aspectRatio:'4 / 3',position:'relative',overflow:'hidden'})
 const iframe=document.createElement('iframe')
 Object.assign(iframe.style,{width:'720px',height:'540px',aspectRatio:'4 / 3',position:'absolute',inset:'0',border:'0',pointerEvents:'none',transformOrigin:'0 0'})
 iframe.title=build.title
 iframe.tabIndex=-1
 const observer=new ResizeObserver(()=>{iframe.style.transform='scale('+box.clientWidth/720+')'})
 const lifetime=new AbortController()
 const dispose=()=>{lifetime.abort();observer.disconnect();box.remove()}
 signal?.throwIfAborted()
 signal?.addEventListener('abort',dispose,{once:true})
 try{
  const sport=tickRate===60
  let stage='加载游戏页面'
  if(sport)options.onProgress?.({phase:'cache',title:'正在打开球场',detail:'正在加载游戏页面和启动模块。'})
  const opened=new Promise((ok,fail)=>{
   iframe.onload=()=>ok()
   iframe.onerror=()=>fail(Error('游戏页面加载失败'))
   signal?.addEventListener('abort',()=>fail(signal.reason),{once:true})
   iframe.src=new URL('./movie.html',import.meta.url).href
   box.append(iframe)
   mount.append(box)
   if(!courtRecovery)observer.observe(box)
  })
  await (sport?bounded(opened,20000,()=>stage):opened)
  if(typeof iframe.contentWindow.startMovie!=='function')throw Error('启动模块未能加载，请重试')
  const started=iframe.contentWindow.startMovie({...options,courtRecovery,signal:lifetime.signal,onProgress:p=>{
   stage=p.title
   if(!lifetime.signal.aborted)options.onProgress?.(p)
  }})
  const game=await (sport?bounded(started,125000,()=>stage):started)
  if(courtRecovery)observer.observe(box)
  // Ruffle drops synthetic keys while unfocused. OS focus must only affect
  // physical input in the lobby, never the authoritative replay in this frame.
  const movie=iframe.contentDocument.querySelector('ruffle-player')
  iframe.contentWindow.addEventListener('focusout',event=>event.stopImmediatePropagation(),true)
  movie?.dispatchEvent(new iframe.contentWindow.FocusEvent('focusin',{bubbles:true}))
  // Firefox may composite both WebGL and accelerated 2D surfaces as black.
  // Copy inside the movie realm (same path as stateHash), then present a
  // decoded local image. Only one encode/decode can be pending at a time.
  if(/Firefox\//.test(navigator.userAgent)){
   const doc=iframe.contentDocument
   const source=doc.querySelector('ruffle-player')?.shadowRoot?.querySelector('canvas')
   const buffer=doc.createElement('canvas')
   buffer.width=720
   buffer.height=540
   const ctx=buffer.getContext('2d',{willReadFrequently:true,alpha:false})
   if(!source||!ctx)throw Error('无法初始化兼容显示')
   const fast=tickRate===60 ? document.createElement('canvas') : null
   const surface=fast?.getContext('2d',{willReadFrequently:true,alpha:false})
   if(surface){fast.width=720;fast.height=540}
   let display=surface?fast:new Image()
   display.alt=''
   display.dataset.localFrame='0'
   Object.assign(display.style,{position:'absolute',inset:'0',width:'100%',height:'100%',zIndex:'2',pointerEvents:'none'})
   box.append(display)
   let busy=false,previous,version=0,paint=null,latest=0
   const present=()=>{
    if(busy||document.hidden||lifetime.signal.aborted||!source.width||!source.height)return

    // Copy the preserved frame synchronously into the parent software
    // canvas. Avoid a JPEG round trip and never queue stale frames.
    if(display===fast){
     try{
      surface.drawImage(source,0,0,720,540)
      if(iframe.style.opacity!=='0')iframe.style.opacity='0'
      display.dataset.logicFrame=String(latest)
      display.dataset.localFrame=String(++version)
      return
     }catch{
      iframe.style.opacity=''
      const fallback=new Image()
      fallback.alt=''
      fallback.style.cssText=display.style.cssText
      display.replaceWith(fallback)
      display=fallback
     }
    }
    ctx.drawImage(source,0,0,720,540)
    busy=true
    buffer.toBlob(async blob=>{
     if(!blob||lifetime.signal.aborted){busy=false;return}
     const url=URL.createObjectURL(blob)
     try{
      const next=new Image()
      next.src=url
      await next.decode()
      if(lifetime.signal.aborted){URL.revokeObjectURL(url);return}
      display.src=url
      display.dataset.localFrame=String(++version)
      if(previous)URL.revokeObjectURL(previous)
      previous=url
     }catch{URL.revokeObjectURL(url)}
     finally{busy=false}
    },'image/jpeg',0.95)
   }
   const listen={signal:lifetime.signal}
   document.addEventListener('visibilitychange',present,listen)
   window.addEventListener('pageshow',present,listen)
   window.addEventListener('focus',present,listen)
   lifetime.signal.addEventListener('abort',()=>{
    if(paint!==null)cancelAnimationFrame(paint)
    if(previous)URL.revokeObjectURL(previous)
   },{once:true})
   const step=game.step
   game.step=message=>{
    const result=step(message)
    // Never put the simulation or ACK behind vsync. Only coalesce the
    // parent canvas copy, preserving every input and checkpoint.
    latest=message.frame
    if(!message.replay){
     if(display!==fast)present()
     else if(paint===null&&!document.hidden)paint=requestAnimationFrame(()=>{
      paint=null
      present()
     })
    }
    return result
   }
   present()
  }
  const bindings={KeyA:1,KeyD:2,KeyW:4,KeyS:8,ArrowLeft:1,ArrowRight:2,ArrowUp:4,ArrowDown:8,Space:16,KeyJ:16}
  if(tickRate===50)Object.assign(bindings,{KeyE:32,KeyQ:64})
  return {...game,bindings,dispose,controlsHint:tickRate===60?'A D 移动 · W 跳跃 · J 挥拍':'W A S D 移动 · 空格 / J 使用 · Q / E 切换'}
 }catch(e){dispose();throw e}
}
