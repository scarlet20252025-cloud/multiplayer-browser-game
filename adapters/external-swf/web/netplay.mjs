import build from './build.mjs'
export async function createGame(options){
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
  await new Promise((ok,fail)=>{
   iframe.onload=()=>ok()
   iframe.onerror=()=>fail(Error('游戏页面加载失败'))
   signal?.addEventListener('abort',()=>fail(signal.reason),{once:true})
   iframe.src=new URL('./movie.html',import.meta.url).href
   box.append(iframe)
   mount.append(box)
   observer.observe(box)
  })
  const game=await iframe.contentWindow.startMovie(options)
  // Firefox may stop compositing a scaled WebGL iframe after a tab switch.
  // Present the local backing buffer in an untransformed sibling canvas.
  // No extra movie ticks or network messages are generated.
  if(tickRate===50&&/Firefox\//.test(navigator.userAgent)){
   const source=iframe.contentDocument.querySelector('ruffle-player')?.shadowRoot?.querySelector('canvas')
   const display=document.createElement('canvas')
   display.width=720
   display.height=540
   Object.assign(display.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'})
   const context=display.getContext('2d')
   if(source&&context){
    const present=()=>{
     if(document.hidden||lifetime.signal.aborted||!source.width||!source.height)return
     context.drawImage(source,0,0,720,540)
    }
    box.append(display)
    const listen={signal:lifetime.signal}
    document.addEventListener('visibilitychange',present,listen)
    window.addEventListener('pageshow',present,listen)
    window.addEventListener('focus',present,listen)
    window.addEventListener('resize',present,listen)
    const step=game.step
    let scheduled=0
    game.step=message=>{
     const result=step(message)
     if(!message.replay&&!scheduled&&!document.hidden){
      scheduled=requestAnimationFrame(()=>{scheduled=0;present()})
     }
     return result
    }
    lifetime.signal.addEventListener('abort',()=>cancelAnimationFrame(scheduled),{once:true})
    present()
   }
  }
  const bindings={KeyA:1,KeyD:2,KeyW:4,KeyS:8,ArrowLeft:1,ArrowRight:2,ArrowUp:4,ArrowDown:8,Space:16,KeyJ:16}
  if(tickRate===50)Object.assign(bindings,{KeyE:32,KeyQ:64})
  return {...game,bindings,dispose,controlsHint:build.id==='boxhead-more'?'共控一个角色 · P1 方向键或 WASD 移动 · P2 空格或 J 操作，E / Q 选择 1 / 2':build.id==='badminton-two'?'A D 移动 · W 跳跃 · J 挥拍':'W A S D 移动 · 空格 / J 使用 · Q / E 切换'}
 }catch(e){dispose();throw e}
}
