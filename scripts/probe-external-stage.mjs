import {writeFile} from 'node:fs/promises'
import {chromium,firefox} from 'playwright'
import {loadGameManifests} from '../server/game-adapter.mjs'
import {resolve} from 'node:path'
const count=Number(process.argv.find(a=>a.startsWith('--frames='))?.slice(9)??30)
if(!Number.isSafeInteger(count)||count<1||count>10000)throw Error('Invalid frame count')
const root='local/external-stage'
const games=await loadGameManifests({dir:root+'/manifests'})
const browser=await chromium.launch({channel:'msedge'})
const other=process.argv.includes('--mixed')?await firefox.launch():null
try{
 for(const game of games){
  if(process.argv[2] && game.id!==process.argv[2])continue
  const results=await Promise.all([1,1.25].map(async deviceScaleFactor=>{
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
  const result=await page.evaluate(async ({game,count})=>{
   const start=performance.now()
   const {createGame}=await import('/'+game.package.dir+'/netplay.mjs')
   window.game=await createGame({mount:document.body,tickRate:game.package.tickRate,playerCount:2,seed:1234,levelId:0})
   await new Promise(resolve=>setTimeout(resolve,150))
   const initial=window.game.stateHash()
   const ms=performance.now()-start
   await window.startProfile?.()
   const hashes=[],inputs=[],steps=[]
   for(let frame=1;frame<=count;frame++){
    const masks=frame<7?[0,0]:frame<24?[2,0]:[0,1]
    inputs.push(masks)
    const t=performance.now()
    window.game.step({frame,masks})
    steps.push(performance.now()-t)
    hashes.push(window.game.stateHash())
    await new Promise(resolve=>setTimeout(resolve,16))
   }
   return {ms,initial,hashes,inputs,steps}
  },{game,count}).catch(error=>{throw new Error([error.message,...new Set(faults)].join('\n'))})
  if(profiler){
   const {profile}=await profiler.send('Profiler.stop')
   await writeFile(root+'/'+game.id+'.cpuprofile',JSON.stringify(profile))
  }
  await page.screenshot({path:root+'/'+game.id+'-'+deviceScaleFactor+'.png'})
  await page.close()
  return result
  }))
  const diff=results[0].hashes.findIndex((v,i)=>results[1].hashes[i]!==v)
  console.log(game.id,{frames:count,budgetMs:1000/game.package.tickRate,timing:results.map(({steps})=>{
   const mean=a=>a.reduce((sum,n)=>sum+n,0)/a.length
   const segment=Math.ceil(count/4)
   return {averageMs:mean(steps),firstMs:mean(steps.slice(0,segment)),lastMs:mean(steps.slice(-segment)),p95Ms:[...steps].sort((a,b)=>a-b)[Math.ceil(count*.95)-1]}
  }),diffFrame:diff+1,initial:results.map(r=>r.initial)})
  await writeFile(root+'/'+game.id+'-frames.json',JSON.stringify(results,null,2))
  if(results[0].initial!==results[1].initial||results[0].hashes.join()!==results[1].hashes.join())throw Error('Frame disagreement')
 }
}finally{await other?.close();await browser.close()}
