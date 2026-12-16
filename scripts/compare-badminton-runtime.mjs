import {chromium} from 'playwright'
import {resolve, relative, isAbsolute} from 'node:path'
import assert from 'node:assert/strict'

// Both directories contain badminton-two/. Only swap its runtime/ subtree.
const [baseline,candidate]=process.argv.slice(2)
assert(baseline && candidate,'Pass baseline and candidate private roots')
const browser=await chromium.launch({channel:'msedge',args:['--mute-audio']})
try {
  const runs=await Promise.all([baseline,candidate].map(async root=>{
    const page=await browser.newPage({viewport:{width:720,height:540}})
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.host!=='test.local')return route.abort()
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<body></body>'})
      const base=url.pathname.startsWith('/badminton-two/runtime/')?root:candidate
      const file=resolve(base,url.pathname.slice(1))
      const rel=relative(base,file)
      if(isAbsolute(rel)||rel.startsWith('..'))return route.abort()
      return route.fulfill({path:file})
    })
    await page.goto('http://test.local/')
    return page.evaluate(async()=>{
      const {createGame}=await import('/badminton-two/netplay.mjs')
      const g=await createGame({mount:document.body,tickRate:60,playerCount:2,seed:1234,levelId:0})
      const hashes=[g.stateHash()],steps=[],results=[]
      for(let frame=1;frame<=1200;frame++){
        const masks=[(frame%42<21?2:1)|(frame%25<15?20:0),(frame%38<19?1:2)|(frame%28<15?20:0)]
        const start=performance.now()
        const result=g.step({frame,masks,pressed:[0,0]})
        steps.push(performance.now()-start)
        hashes.push(g.stateHash())
        if(result)results.push([frame,result.winner])
        if(frame%15===0)await new Promise(r=>setTimeout(r,0))
      }
      const mean=a=>a.reduce((sum,n)=>sum+n,0)/a.length
      return {hashes,results,ms:[mean(steps.slice(0,300)),mean(steps),mean(steps.slice(-300))]}
    })
  }))
  const difference=runs[0].hashes.findIndex((v,i)=>runs[1].hashes[i]!==v)
  console.log(JSON.stringify({frames:1200,difference,firstMeanLastMs:runs.map(r=>r.ms),outcomes:runs.map(r=>r.results)}))
  assert.equal(difference,-1)
  assert.deepEqual(runs[0].results,runs[1].results)
}finally{await browser.close()}
