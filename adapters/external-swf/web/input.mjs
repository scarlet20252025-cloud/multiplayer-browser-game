export function movieInput(player, sport, shared=false) {
  const canvas = player.shadowRoot.querySelector('canvas')
  if (!canvas) throw Error('Missing movie canvas')
  const directions = [['KeyA','KeyD','KeyW','KeyS'],['ArrowLeft','ArrowRight','ArrowUp','ArrowDown']]
  const controls = shared ? [directions[1],[null,null,null,null,'Space','Digit1','Digit2']] : sport ? directions : [
    [...directions[1],'Slash','Period','Comma'],
    [...directions[0],'Space','KeyE','KeyQ']
  ]
  const punctuation={Slash:['/',191],Period:['.',190],Comma:[',',188],Space:[' ',32]}
  const active = new Set()
  function emit(code,down) {
    const key = code.startsWith('Digit') ? code.slice(5) : punctuation[code]?.[0] ?? (code.startsWith('Key') ? code.slice(3).toLowerCase() : code)
    const keyCode = code.startsWith('Digit') ? key.charCodeAt(0) : punctuation[code]?.[1] ?? ({ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40})[code] ?? code.charCodeAt(3)
    canvas.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{
      bubbles:true,composed:true,cancelable:true,code,key,keyCode,which:keyCode
    }))
  }
  function apply(masks,pressed=[0,0]) {
    const next=new Set()
    for(let i=0;i<2;i++){
      const mask=masks[i]|pressed[i]
      controls[i].forEach((code,index)=>{
        if(code && (mask & (1<<index)))next.add(code)
      })
      if(sport && (mask&16))next.add(controls[i][3])
    }
    for(const code of active)if(!next.has(code)){emit(code,false);active.delete(code)}
    for(const code of next)if(!active.has(code)){emit(code,true);active.add(code)}
  }
  function pointer(type,x,y){
    const box=canvas.getBoundingClientRect()
    const down=type==='pointerdown'
    canvas.dispatchEvent(new PointerEvent(type,{
      bubbles:true,composed:true,cancelable:true,pointerType:'mouse',pointerId:1,isPrimary:true,
      clientX:box.left+x*box.width/720,clientY:box.top+y*box.height/540,
      button:type==='pointermove'?-1:0,buttons:down?1:0
    }))
  }
  return {apply,pointer}
}
