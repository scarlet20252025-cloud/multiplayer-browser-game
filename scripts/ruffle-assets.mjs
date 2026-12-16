// Shared by the six pinned Ruffle 0.7.1 packages only. No game state is shared.
// Keep only an allowlisted path hint. The browser owns the bytes and eviction.
const runtimePath=/^\/(?:bad-ice-cream|square-meal|double-edged|rotate-racer|chaos-faction|boxhead-two)\/runtime\/(172de42e6619eac8f371|878d548199cddef07035)\.wasm$/
const sizes={ '172de42e6619eac8f371':14302754,'878d548199cddef07035':14227884 }

export async function fetchGameAsset(fetchFile,request,signal,onProgress=()=>{}){
  const url=new URL(request.url)
  const local=url.origin===location.origin && request.method==='GET' && !url.search
  const id=local && runtimePath.exec(url.pathname)?.[1]
  const label=id?'播放器':local && url.pathname.endsWith('.swf')?'游戏文件':''
  const key='netplay:runtime:0.7.1:'+id
  let hint
  if(id){
    try{
      const path=parent.localStorage.getItem(key)
      if(path!==url.pathname && runtimePath.exec(path)?.[1]===id)hint=path
    }catch{} // Private browsing may disable storage.
  }
  // A cache-only miss must never require another game to be installed.
  for(let attempt=hint?-1:0; ;attempt++){
    const abort=new AbortController()
    const cancel=()=>abort.abort()
    const signals=[request.signal,signal].filter(Boolean)
    if(signals.some(s=>s.aborted))throw new DOMException('Load cancelled','AbortError')
    for(const s of signals)s.addEventListener('abort',cancel,{once:true})
    let timer,reader
    const arm=()=>{clearTimeout(timer);timer=setTimeout(cancel,attempt<0?2500:15000)}
    let loaded=0,last=-Infinity
    const show=(detail,total)=>{
      if(label)onProgress({phase:'download',title:'正在加载'+label,detail,loaded,total})
    }
    try{
      arm()
      show(attempt<0?'正在检查已下载的播放器。':attempt?'网络中断，正在重试 '+attempt+'/2。':'正在读取资源。')
      const response=await fetchFile(attempt<0?new URL(hint,location.origin):request,{
        signal:abort.signal,...(attempt<0?{mode:'same-origin',cache:'only-if-cached',redirect:'error'}:
          attempt?{cache:'reload'}:{})
      })
      if(!response.ok)throw Error('HTTP '+response.status)
      const total=sizes[id]||Number(response.headers.get('x-uncompressed-length')||
        (!response.headers.get('content-encoding')&&response.headers.get('content-length')))||undefined
      // Ruffle needs the original response URL and body. Finish reading a
      // clone before releasing the fixed-clock startup barrier.
      reader=response.clone().body?.getReader()
      while(reader){
        const {done,value}=await reader.read()
        if(done)break
        if(!loaded&&id&&(value.length>=4)&&(value[0]!==0||value[1]!==97||value[2]!==115||value[3]!==109))
          throw Error('播放器格式异常')
        loaded+=value.byteLength
        arm()
        const now=parent.performance.now()
        if(now-last>150){
          show(attempt<0?'正在复用本机播放器。':'正在读取并校验资源。',total)
          last=now
        }
      }
      if(label && total && total!==loaded)throw Error('文件不完整')
      if(id&&attempt>=0){try{parent.localStorage.setItem(key,url.pathname)}catch{}}
      show(attempt<0?'已复用本机播放器。':'读取完成。',total)
      return response
    }catch(error){
      cancel()
      reader?.cancel().catch(()=>{})
      if(signals.some(s=>s.aborted)||!label)throw error
      if(attempt>=2)throw Error(label+'加载失败（'+(error.name==='AbortError'?'连接超时':error.message)+'），请重试。')
    }finally{
      clearTimeout(timer)
      for(const s of signals)s.removeEventListener('abort',cancel)
    }
    if(attempt>=0)await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)))
  }
}
