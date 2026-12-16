// Bounded recovery for transient same-origin original-resource failures.
const transient=new Set([408,425,429,500,502,503,504]);
export async function readResource(url,kind,{fetcher=globalThis.fetch,attempts=4,timeoutMs=10000,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),signal}={}){
  if(!['json','blob'].includes(kind)||!Number.isInteger(attempts)||attempts<1||attempts>4)throw new TypeError('Invalid resource request');
  for(let attempt=0;attempt<attempts;attempt++){
    signal?.throwIfAborted();
    try{
      const timeout=AbortSignal.timeout(timeoutMs),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
      const response=await fetcher(url,{signal:requestSignal,cache:attempt?'reload':'default'});
      if(!response.ok){
        await response.body?.cancel();
        throw Object.assign(Error('RESOURCE_HTTP_'+response.status),{retryable:transient.has(response.status)});
      }
      return await response[kind]();
    }catch(error){
      if(signal?.aborted||error.retryable===false||attempt===attempts-1)throw error;
      await wait(Math.min(1000,250*2**attempt));
    }
  }
}
