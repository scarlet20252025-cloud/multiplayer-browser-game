import {readFile,writeFile} from 'node:fs/promises'
import {chromium,firefox} from 'playwright'
import {loadGameManifests} from '../server/game-adapter.mjs'
import {resolve} from 'node:path'
const replay=process.argv.includes('--finish')?JSON.parse(await readFile(new URL('./boxhead-duel-replay.json',import.meta.url),'utf8')):null
const count=replay?replay.reduce((n,[length])=>n+length,0):Number(process.argv.find(a=>a.startsWith('--frames='))?.slice(9)??30)
if(!Number.isSafeInteger(count)||count<1||count>10000)throw Error('Invalid frame count')
const movement=process.argv.includes('--movement')
const isolate=process.argv.includes('--isolate')
const duel=process.argv.includes('--duel')
const root=process.argv.find(a=>a.startsWith('--root='))?.slice(7)??'local/external-stage'
const games=await loadGameManifests({dir:root+'/manifests'})
const browser=await chromium.launch({channel:'msedge',args:['--mute-audio']})
const other=process.argv.includes('--mixed')?await firefox.launch({firefoxUserPrefs:{'media.volume_scale':'0.0'}}):null
try{
 for(const game of games){
  if(process.argv[2] && game.id!==process.argv[2])continue
  if(duel&&game.id!=='boxhead-two')throw Error('Duel requires boxhead-two')
  if(replay&&(!duel||isolate))throw Error('Use --duel --finish')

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
  const result=await page.evaluate(async ({game,count,duel,variant,isolate,replay,movement})=>{
   const start=performance.now()
   const {createGame}=await import('/'+game.package.dir+'/netplay.mjs')
   window.game=await createGame({mount:document.body,tickRate:game.package.tickRate,playerCount:2,seed:1234,levelId:duel?1:0})
   await new Promise(resolve=>setTimeout(resolve,150))
   const initial=window.game.stateHash()
   const ms=performance.now()-start
   await window.startProfile?.()
   const hashes=[],inputs=[],steps=[]
   const frames=replay?.flatMap(([length,...pair])=>Array(length).fill(pair))
   for(let frame=1;frame<=count;frame++){
    const masks=frames?frames[frame-1]:isolate?[variant===1?(movement?2:16):0,variant===2?(movement?1:16):0]:duel?(frame<15?[16,0]:frame<30?[0,16]:frame<45?[34,65]:[20,24]):frame<7?[0,0]:frame<24?[2,0]:[0,1]
    inputs.push(masks)
    const t=performance.now()
    const outcome=window.game.step({frame,masks})
    steps.push(performance.now()-t)
    if(frames){
     if(frame%30===0||outcome)hashes.push(window.game.stateHash())
     if(outcome)return {ms,initial,hashes,steps,frame,winner:outcome.winner}
     if(frame%6===0)await new Promise(resolve=>setTimeout(resolve,0))
     continue
    }
    hashes.push(window.game.stateHash())
    await new Promise(resolve=>setTimeout(resolve,16))
   }
   return {ms,initial,hashes,inputs,steps}
  },{game,count,duel,variant,isolate,replay,movement}).catch(error=>{throw new Error([error.message,...new Set(faults)].join('\n'))})
  if(profiler){
   const {profile}=await profiler.send('Profiler.stop')
   await writeFile(root+'/'+game.id+'.cpuprofile',JSON.stringify(profile))
  }
  await page.screenshot({path:root+'/'+game.id+'-'+(isolate?'variant'+variant:deviceScaleFactor)+'.png'})
  await page.close()
  return result
  }))
  if(isolate){
   if(movement){
    const page=await browser.newPage()
    const images=await Promise.all([0,1,2].map(async i=>(await readFile(root+'/'+game.id+'-variant'+i+'.png')).toString('base64')))
    const boxes=await page.evaluate(async ({images,duel})=>{
     const c=document.createElement('canvas')
     c.width=720;c.height=540
     const ctx=c.getContext('2d',{willReadFrequently:true})
     const [base,...active]=await Promise.all(images.map(async data=>{
      const img=new Image()
      img.src='data:image/png;base64,'+data
      await img.decode()
      ctx.drawImage(img,0,0)
      return ctx.getImageData(0,0,720,540).data
     }))
     return active.map(pixels=>{
      // In split screen both cameras can show both actors. Use the stationary
      // left view for the first 20 ticks and exclude the right camera's pan.
      let x0=720,y0=540,x1=0,y1=0,n=0
      for(let i=0;i<pixels.length;i+=4){
       if(Math.abs(pixels[i]-base[i])+Math.abs(pixels[i+1]-base[i+1])+Math.abs(pixels[i+2]-base[i+2])<30)continue
       const x=i/4%720,y=Math.floor(i/2880)
       if(duel&&x>=359)continue
       x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);n++
      }
      return {x0,y0,x1,y1,n}
     })
    },{images,duel})
    await page.close()
    const [a,b]=boxes
    if(a.n<100||b.n<100||!(a.x1<b.x0||b.x1<a.x0||a.y1<b.y0||b.y1<a.y0))throw Error('Movement must affect distinct character regions')
    if(duel&&!(a.x0>=90&&a.x1<180&&a.y0>=190&&a.y1<245&&b.x0>190&&b.x1<295&&b.y0>270&&b.y1<380))throw Error('Expected separate visible actors at spawn')
    console.log(game.id,boxes)
    await writeFile(root+'/'+game.id+'-movement.json',JSON.stringify({game:game.id,count,duel,boxes},null,2)+'\n')
   }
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
   if(results.some(r=>r.winner!==0||r.frame!==6600||r.initial!==results[0].initial||r.hashes.join()!==results[0].hashes.join()))throw Error('Duel replay mismatch')
   await writeFile(root+'/duel-finish.json',JSON.stringify({mixed:Boolean(other),summary,hashes:results[0].hashes},null,2)+'\n')
   continue
  }
  const diff=results[0].hashes.findIndex((v,i)=>results[1].hashes[i]!==v)
  console.log(game.id,{frames:count,budgetMs:1000/game.package.tickRate,timing:results.map(({steps})=>{
   const mean=a=>a.reduce((sum,n)=>sum+n,0)/a.length
   const segment=Math.ceil(count/4)
   return {averageMs:mean(steps),firstMs:mean(steps.slice(0,segment)),lastMs:mean(steps.slice(-segment)),p95Ms:[...steps].sort((a,b)=>a-b)[Math.ceil(count*.95)-1]}
  }),diffFrame:diff+1,initial:results.map(r=>r.initial)})
  await writeFile(root+'/'+game.id+(duel?'-duel':'')+'-frames.json',JSON.stringify(results,null,2))
  if(results[0].initial!==results[1].initial||results[0].hashes.join()!==results[1].hashes.join())throw Error('Frame disagreement')
 }
}finally{await other?.close();await browser.close()}
