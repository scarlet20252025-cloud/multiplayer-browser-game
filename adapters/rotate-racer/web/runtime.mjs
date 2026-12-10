import {installRuffleClock} from './clock.mjs';
import {GAME_FILE,ORIGINAL_FILE} from './build.mjs';

// This module runs only in an isolated iframe. Socket/UI clocks stay native.
export async function createRuntime({seed,levelId,signal,onProgress=()=>{}}) {
  let nativeFailure;
  for(const method of ['error','warn']){
    const report=console[method].bind(console);
    console[method]=(...args)=>{
      const message=args.map(String).join(' ');
      if(/Error #\d+|panicked|Error dispatching event/.test(message))nativeFailure??=message;
      report(...args);
    };
  }
  const assertNative=()=>{if(nativeFailure)throw Error('ROTATE_RACER_NATIVE_ERROR: '+nativeFailure)};
  // The network clock owns simulation. Ruffle otherwise pauses on tab hiding,
  // while queued network frames keep arriving and then fail the frame check.
  // Keep this guard inside the movie iframe; the parent still clears held keys.
  document.addEventListener('visibilitychange',event=>event.stopImmediatePropagation(),true);
  installRuffleClock({epochMs:1700000000000+seed,tickMs:1000/25,constantDate:true,randomSeed:seed});
  // SaveFunctions consumes random numbers differently when a SharedObject exists.
  // Every replay must boot from the same empty save, without clearing user storage.
  const saves=new Map();
  const storage={getItem:key=>saves.get(String(key))??null,setItem:(key,value)=>saves.set(String(key),String(value)),
    removeItem:key=>saves.delete(String(key)),clear:()=>saves.clear(),key:index=>[...saves.keys()][index]??null};
  Object.defineProperty(window,'localStorage',{value:new Proxy(storage,{
    get:(target,key)=>key==='length'?saves.size:key in target?target[key]:saves.get(key),
    set:(_target,key,value)=>{saves.set(key,String(value));return true},
    deleteProperty:(_target,key)=>saves.delete(key),
    ownKeys:()=>[...saves.keys()],
    getOwnPropertyDescriptor:()=>({enumerable:true,configurable:true}),
  })});
  const pending=new Set();
  const nativeFetch=window.fetch.bind(window);
  window.fetch=(input,options)=>{
    const request=(async()=>{
      const resource=new Request(input,options);
      const combined=AbortSignal.any([resource.signal,AbortSignal.timeout(60000),...(signal?[signal]:[])]);
      if(new URL(resource.url).origin!==location.origin)return new Response('',{status:204});
      const response=await nativeFetch(new Request(resource,{signal:combined}));
      if(!response.ok)throw Error('ROTATE_RACER_RESOURCE_HTTP_'+response.status);
      // Wait for the body as well: a response header is not a resource barrier.
      const reader=response.clone().body?.getReader();
      if(reader){
        let loaded=0;
        const total=Number(response.headers.get('x-uncompressed-length')||response.headers.get('content-length'))||undefined;
        const report=/\.(?:wasm|swf)(?:\?|$)/.test(resource.url);
        while(true){
          const {done,value}=await reader.read();if(done)break;
          loaded+=value.byteLength;
          if(report)onProgress({phase:'download',title:'正在加载游戏资源',detail:'正在下载并解码游戏运行环境。',loaded,total});
        }
      }
      return response;
    })();
    pending.add(request);
    request.finally(()=>pending.delete(request)).catch(()=>{});
    return request;
  };
  const script=document.createElement('script');
  script.src=new URL('./runtime/ruffle.js',import.meta.url).href;
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('RUFFLE_LOAD_TIMEOUT')),30000);
    script.onload=()=>{clearTimeout(timeout);resolve()};
    script.onerror=()=>{clearTimeout(timeout);reject(Error('RUFFLE_LOAD_FAILED'))};
    document.head.append(script);
  });
  const player=RufflePlayer.newest().createPlayer();
  document.body.append(player);
  const api=player.ruffle();
  let bridgeReady=false,ready=false,frame=0;
  onProgress({phase:'download',title:'正在加载游戏资源',detail:'正在准备原版游戏运行环境。'});
  await api.load({url:new URL('./'+GAME_FILE,import.meta.url).href,base:new URL('./',import.meta.url).href,
    parameters:{originalUrl:new URL('./'+ORIGINAL_FILE,import.meta.url).href},
    autoplay:'on',allowScriptAccess:true,allowNetworking:'all',unmuteOverlay:'hidden',logLevel:'info',letterbox:'on'});
  player.volume=0.5;
  onProgress({phase:'initialize',title:'正在初始化游戏',detail:'正在启动原版游戏引擎。'});
  api.traceObserver=message=>{
    if(message==='ROTATE_RACER_BRIDGE_READY')bridgeReady=true;
    if(message==='ROTATE_RACER_READY')ready=true;
  };
  async function bootTick() {
    if(signal?.aborted)throw Error('GAME_LOAD_ABORTED');
    __ruffleClock.advance(1);
    // Let WASM's resource futures settle without advancing Flash's clock.
    await new Promise(resolve=>setTimeout(resolve,0));
    assertNative();
    while(pending.size)await Promise.all([...pending]);
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  for(let i=0;i<200&&!bridgeReady;i++)await bootTick();
  if(!bridgeReady)throw Error('ROTATE_RACER_BRIDGE_TIMEOUT');
  if(api.callExternalInterface('netplayEnter',seed,levelId+1)!==true)throw Error('ROTATE_RACER_ENTER_FAILED');
  for(let i=0;i<200&&!ready;i++)await bootTick();
  if(!ready)throw Error('ROTATE_RACER_INITIALIZATION_TIMEOUT');
  __ruffleClock.resumeWallClock();
  let lastState=api.callExternalInterface('netplayState');
  if(typeof lastState!=='string'||!lastState.startsWith('f=0|'))throw Error('ROTATE_RACER_INVALID_INITIAL_STATE');
  return {
    step({frame:next,masks,pressed=[0,0],replay=false}) {
      if(next!==frame+1||masks.length!==2)throw Error('ROTATE_RACER_FRAME_ORDER');
      assertNative();
      // Only paint is suppressed during deterministic history replay. Native
      // physics, input, frame advancement and every state checkpoint still run.
      if(api.callExternalInterface('netplayPaint',!replay)!==true)throw Error('ROTATE_RACER_PAINT_MODE_FAILED');
      const input=masks.map((mask,seat)=>mask|(pressed[seat]&4));
      if(api.callExternalInterface('netplayInput',...input)!==true)throw Error('ROTATE_RACER_INPUT_FAILED');
      __ruffleClock.advance(1);
      frame=next;
      lastState=null;
      const status=api.callExternalInterface('netplayStatus');
      assertNative();
      if(status!==0&&status!==1&&status!==2)throw Error('ROTATE_RACER_INVALID_STATUS');
      return status===0?undefined:{winner:status-1};
    },
    inspect() {
      lastState??=api.callExternalInterface('netplayState');
      if(typeof lastState!=='string'||!lastState.startsWith(`f=${frame}|native=${frame+1}|`))throw Error('ROTATE_RACER_CLOCK_STALLED');
      return lastState;
    },
    get outcome(){return api.callExternalInterface('netplayStatus')},
    get bootFrames(){return __ruffleClock.frame-frame},
    dispose(){player.remove()},
  };
}
