export async function createGame({mount,seed,levelId=0,tickRate=30,playerCount=2,signal,onProgress}) {
  if(tickRate!==30||playerCount!==2||!Number.isInteger(seed)||seed<0||seed>0xffffffff||
    !Number.isInteger(levelId)||levelId<0||levelId>=12)throw Error('DOUBLE_EDGED_INVALID_MATCH');
  const iframe=document.createElement('iframe');
  iframe.title='双刃战士游戏画面';
  iframe.tabIndex=-1;
  Object.assign(iframe.style,{width:'100%',aspectRatio:'550 / 400',border:'0',display:'block',pointerEvents:'none'});
  iframe.src=new URL('./movie.html',import.meta.url).href;
  let runtime;
  const dispose=()=>{runtime?.dispose();iframe.remove()};
  signal?.addEventListener('abort',dispose,{once:true});
  try {
    await new Promise((resolve,reject)=>{
      const finish=error=>{
        clearTimeout(timeout);
        signal?.removeEventListener('abort',aborted);
        error?reject(error):resolve();
      };
      const aborted=()=>finish(Error('GAME_LOAD_ABORTED'));
      const timeout=setTimeout(()=>finish(Error('DOUBLE_EDGED_FRAME_LOAD_TIMEOUT')),30000);
      signal?.addEventListener('abort',aborted,{once:true});
      iframe.onload=()=>finish(typeof iframe.contentWindow.createDoubleEdgedRuntime==='function'?null:Error('DOUBLE_EDGED_RUNTIME_LOAD_FAILED'));
      iframe.onerror=()=>finish(Error('DOUBLE_EDGED_FRAME_LOAD_FAILED'));
      mount.append(iframe);
    });
    if(signal?.aborted)throw Error('GAME_LOAD_ABORTED');
    runtime=await iframe.contentWindow.createDoubleEdgedRuntime({seed,levelId,signal,onProgress});
    const hash=()=>{
      let value=0x811c9dc5;
      for(const char of runtime.inspect())value=Math.imul(value^char.charCodeAt(0),0x01000193);
      return (value>>>0).toString(16).padStart(8,'0');
    };
    return {
      step:runtime.step,stateHash:hash,inspect:runtime.inspect,
      get bootFrames(){return runtime.bootFrames},
      resultLabel:()=>runtime.outcome===1?'合作通关':'挑战结束',
      campaignOutcome:()=>runtime.outcome===1?'success':runtime.outcome===2?'failure':undefined,
      bindings:{KeyA:1,ArrowLeft:1,KeyD:2,ArrowRight:2,KeyW:4,ArrowUp:4,KeyS:8,ArrowDown:8,Space:16,KeyJ:16,KeyK:32,KeyL:64},
      controlsHint:'W A S D / 方向键 移动 · J 攻击 · K 跳跃 · L 满能量必杀',
      dispose(){signal?.removeEventListener('abort',dispose);dispose()},
    };
  } catch(error){signal?.removeEventListener('abort',dispose);dispose();throw error}
}
