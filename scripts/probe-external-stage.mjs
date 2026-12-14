import {readFile,writeFile} from 'node:fs/promises'
import {chromium,firefox} from 'playwright'
import {loadGameManifests} from '../server/game-adapter.mjs'
import {resolve} from 'node:path'
const replay=process.argv.includes('--finish')?JSON.parse(await readFile(new URL('./boxhead-duel-replay.json',import.meta.url),'utf8')):null
const count=replay?replay.reduce((n,[length])=>n+length,0):Number(process.argv.find(a=>a.startsWith('--frames='))?.slice(9)??30)
if(!Number.isSafeInteger(count)||count<1||count>16000)throw Error('Invalid frame count')
const map=Number(process.argv.find(a=>a.startsWith('--map='))?.slice(6)??0)
const tap=Number(process.argv.find(a=>a.startsWith('--tap='))?.slice(6)??45)
const idle=process.argv.includes('--idle')
const isolate=process.argv.includes('--isolate')
const duel=process.argv.includes('--duel')
const root='local/external-stage'
const games=await loadGameManifests({dir:root+'/manifests'})
const browser=await chromium.launch({channel:'msedge'})
const other=process.argv.includes('--mixed')?await firefox.launch():null
try{
 for(const game of games){
  if(process.argv[2] && game.id!==process.argv[2])continue
  if(duel&&game.id!=='boxhead-two')throw Error('Duel requires boxhead-two')
  if(replay&&(!duel||isolate))throw Error('Use --duel --finish')
  if(isolate&&!duel&&!['boxhead-more','boxhead-rooms','boxhead-halloween'].includes(game.id))throw Error('Use --duel --isolate')
  const results=await Promise.all((isolate?[1,1,1]:[1,1.25]).map(async (deviceScaleFactor,variant)=>{
  const page=await (deviceScaleFactor===1?browser:other??browser).newPage({deviceScaleFactor:other?1:deviceScaleFactor,viewport:{width:720,height:540}})
  await page.route('**/*',route=>{
   const url=new URL(route.request().url())
   if(url.host!=='test.local')return route.abort()
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'})
   return route.fulfill({path:resolve(root,url.pathname.slice(1))})
  })
  await page.goto('http://test.local/')
  const profiler=process.argv.includes('--profile')&&deviceScaleFactor===1?await page.context().newCDPSession(page):null
  if(profiler){
   await profiler.send('Profiler.enable')
   await page.exposeFunction('startProfile',()=>profiler.send('Profiler.start'))
  }
  const faults=[]
  page.on('pageerror',error=>faults.push(error.message))
  page.on('console',message=>{
   if(message.text().includes('SecurityError:'))faults.push(message.text().slice(0,500))
  })
  const result=await page.evaluate(async ({game,count,duel,variant,isolate,replay,map,idle,tap})=>{
   const start=performance.now()
   const {createGame}=await import('/'+game.package.dir+'/netplay.mjs')
   window.game=await createGame({mount:document.body,tickRate:game.package.tickRate,playerCount:2,seed:1234,levelId:duel?1:map})
   await new Promise(resolve=>setTimeout(resolve,150))
   const initial=window.game.stateHash()
   const ms=performance.now()-start
   await window.startProfile?.()
   const hashes=[],inputs=[],steps=[]
   const frames=replay?.flatMap(([length,...pair])=>Array(length).fill(pair))
   for(let frame=1;frame<=count;frame++){
    const masks=idle?[0,0]:frames?frames[frame-1]:isolate?[variant===1?(duel?16:2):0,variant===2?16:0]:duel?(frame<15?[16,0]:frame<30?[0,16]:frame<45?[34,65]:[20,24]):frame<7?[0,0]:frame<24?[2,0]:game.id==='boxhead-halloween'?[0,frame===tap?16:0]:[0,1]
    inputs.push(masks)
    const t=performance.now()
    const outcome=window.game.step({frame,masks})
    steps.push(performance.now()-t)
    if(frames||idle){
     if(frame%30===0||outcome)hashes.push(window.game.stateHash())
     if(outcome)return {ms,initial,hashes,steps,frame,winner:outcome.winner}
     if(frame%6===0)await new Promise(resolve=>setTimeout(resolve,0))
     continue
    }
    hashes.push(window.game.stateHash())
    await new Promise(resolve=>setTimeout(resolve,16))
   }
   return {ms,initial,hashes,inputs,steps}
  },{game,count,duel,variant,isolate,replay,map,idle,tap}).catch(error=>{throw new Error([error.message,...new Set(faults)].join('\n'))})
  if(profiler){
   const {profile}=await profiler.send('Profiler.stop')
   await writeFile(root+'/'+game.id+'.cpuprofile',JSON.stringify(profile))
  }
  await page.screenshot({path:root+'/'+game.id+'-'+(map?map+'-':'')+(isolate?'variant'+variant:deviceScaleFactor)+'.png'})
  await page.close()
  return result
  }))
  if(isolate){
   const baseline=results[0]
   if(results.some(r=>r.initial!==baseline.initial))throw Error('Different initial states')
   const changed=results.slice(1).map(r=>r.hashes.findIndex((hash,i)=>hash!==baseline.hashes[i])+1)
   console.log('Separate actions vs idle',changed)
   await writeFile(root+'/'+game.id+'-actions.json',JSON.stringify(results,null,2))
   if(changed.includes(0)||results[1].hashes.join()===results[2].hashes.join())throw Error('Action ignored or shared')
   continue
  }
  if(replay){
   const summary=results.map(({frame,winner,initial,hashes})=>({frame,winner,initial,final:hashes.at(-1),checks:hashes.length}))
   console.log('Duel replay',summary)
   if(results.some(r=>r.winner!==0||r.frame!==5630||r.initial!==results[0].initial||r.hashes.join()!==results[0].hashes.join()))throw Error('Duel replay mismatch')
   await writeFile(root+'/duel-finish.json',JSON.stringify({mixed:Boolean(other),summary,hashes:results[0].hashes},null,2)+'\n')
   continue
  }
  const diff=results[0].hashes.findIndex((v,i)=>results[1].hashes[i]!==v)
  console.log(game.id,{frames:count,budgetMs:1000/game.package.tickRate,timing:results.map(({steps})=>{
   const mean=a=>a.reduce((sum,n)=>sum+n,0)/a.length
   const segment=Math.ceil(steps.length/4)
   return {spikes:steps.flatMap((ms,i)=>ms>250?[{frame:i+1,ms}]:[]).slice(0,10),averageMs:mean(steps),firstMs:mean(steps.slice(0,segment)),lastMs:mean(steps.slice(-segment)),p95Ms:[...steps].sort((a,b)=>a-b)[Math.ceil(steps.length*.95)-1]}
  }),diffFrame:diff<0?0:(diff+1)*(idle?30:1),end:results.map(r=>r.frame),initial:results.map(r=>r.initial)})
  await writeFile(root+'/'+game.id+(duel?'-duel':'')+'-frames.json',JSON.stringify(results,null,2))
  if(results[0].initial!==results[1].initial||results[0].hashes.join()!==results[1].hashes.join())throw Error('Frame disagreement')
 }
}finally{await other?.close();await browser.close()}
