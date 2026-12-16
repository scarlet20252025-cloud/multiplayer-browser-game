import {chromium} from 'playwright'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'msedge',args:['--mute-audio','--no-proxy-server']})
const variants=['temple','shanyi','tank','fighter','glorton','badminton-two','boxhead-two','retro-double-edged','retro-magic-monster','retro-bad-ice-cream','retro-rotate-racer','retro-chaos-faction','bomb-it-7']
try{
 for(const mobile of [false,true]){
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:mobile,isMobile:mobile})
  await page.route('http://controls.test/**',route=>{
   const file=new URL(route.request().url()).pathname.slice(1)
   if(['touch.mjs','touch.css','arena.css','bvn33-carnival.css'].includes(file))
    return route.fulfill({path:resolve(file.startsWith('bvn')?'scripts':'public/tank-arena',file)})
   return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}#match-view,#game-center,#game,.board,.glorton-stage{aspect-ratio:1.6;width:100%;background:#211c45}.match-layout,.battle-center,#arena,.glorton-local-hud,.game-has-sidebars{display:grid;gap:8px}.game-has-sidebars #game-center{grid-column:1/-1;justify-self:center}</style><body></body>'})
  })
  page.setDefaultTimeout(2500)
  for(const variant of mobile?variants:['fighter']){
   await page.goto('http://controls.test/')
   await page.evaluate(async variant=>{
    const {mountTouchControls}=await import('/touch.mjs')
    window.inputs=[]
    const host=document.createElement('main')
    document.body.append(host)
    let anchor
    if(variant==='tank'){
     host.className='battle-center'
     host.innerHTML='<div class="battle-field"><div class="board"></div><div class="stats-panel"></div></div>'
    }else if(variant==='fighter'){
     host.id='arena';host.className='bvn-touch';host.innerHTML='<div id="game"></div>'
    }else if(variant==='glorton'){
     host.className='glorton-local-hud';host.innerHTML='<div class="glorton-stage" data-mode="battle"></div>'
    }else if(['temple','shanyi'].includes(variant)){
     document.body.className='game-has-sidebars'
     document.body.innerHTML='<div id="game-center"></div>'
     anchor=document.body.firstChild
    }else{
     host.className='match-layout';host.innerHTML='<div id="match-view" data-playing></div>'
    }
    mountTouchControls(anchor||host.firstChild,variant,codes=>inputs.push([...codes]))
   },variant)
   if(!mobile){assert.equal(await page.locator('.match-touch').count(),0);continue}
   await page.waitForSelector('.match-touch')
   for(const [width,height] of [[320,640],[390,844],[568,320],[844,390]]){
    await page.setViewportSize({width,height})
    const bad=await page.evaluate(()=>{
     const field=document.querySelector('#game-center,.board,#match-view,.glorton-stage,#game').getBoundingClientRect()
     return [...document.querySelectorAll('[data-touch-code]')].filter(b=>{
      const r=b.getBoundingClientRect()
      return r.left<-.5||r.right>innerWidth+.5||r.width<43||r.height<43||r.bottom>innerHeight||
       (r.left<field.right&&r.right>field.left&&r.top<field.bottom&&r.bottom>field.top)
     }).map(b=>b.textContent)
    })
    assert.deepEqual(bad,[],variant+' '+width+' '+bad)
   }
   const cdp=await page.context().newCDPSession(page)
   const point=async(sel,id)=>{const r=await page.locator(sel).boundingBox();return {x:r.x+r.width/2,y:r.y+r.height/2,id}}
   const press=(type,...touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints})
   const left=await point('[data-touch-code=KeyA]',1),right=await point('[data-touch-code=KeyD]',1),act=await point('.touch-primary',2)
   await press('touchStart',left)
   await press('touchStart',left,act)
   await press('touchMove',right,act)
   await press('touchEnd')
   const inputs=await page.evaluate(()=>inputs)
   assert.ok(inputs.some(x=>x.includes('KeyA')&&x.length===2)&&inputs.some(x=>x.includes('KeyD')&&x.length===2),variant+JSON.stringify(inputs))
   assert.deepEqual(inputs.at(-1),[])
   await press('touchStart',left)
   await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
   assert.deepEqual(await page.evaluate(()=>inputs.at(-1)),[])
   await press('touchCancel')
   await cdp.detach()
   console.log(variant,'ok')
  }
 }
}finally{await browser.close()}
