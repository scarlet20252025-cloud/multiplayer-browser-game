import {installRuffleClock} from './ruffle-clock.mjs'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {resolve} from 'node:path'
const browser=await chromium.launch({channel:'msedge'})
try {
for(const name of ['stick-figure-badminton-2','Boxhead-2Play-Rooms']){
const hashes=await Promise.all([0,1].map(async id=>{
const fps=name.startsWith('Box')?50:60
const page=await browser.newPage({viewport:{width:720,height:540}})
await page.route('**/*',route=>{
 const url=new URL(route.request().url())
 if(url.host!=='test.local')return route.abort()
 const file=url.pathname.slice(1)
 if(!file)return route.fulfill({contentType:'text/html',body:'<style>body{margin:0}</style><script src="/ruffle.js"></script>'})
 if(!/^[\w.-]+\.(js|wasm|swf)$/.test(file))return route.abort()
 return route.fulfill({path:resolve(file==='game.swf'?'local/original-candidates/'+name+'.swf':'node_modules/@ruffle-rs/ruffle/'+file)})
})
page.on('pageerror',e=>console.log(e.message))
await page.addInitScript(installRuffleClock,{epochMs:1700000000000,randomSeed:1234,tickMs:1000/fps})
await page.goto('http://test.local/')
await page.evaluate(async()=>{
const p=window.RufflePlayer.newest().createPlayer()
document.body.append(p)
p.style='width:720px;height:540px'
await p.ruffle().load({url:'/game.swf',autoplay:'on',unmuteOverlay:'hidden',allowNetworking:'none'})

window.player=p
})
await page.waitForFunction(()=>window.player.metadata!==null,null,{polling:50,timeout:15000})
const hashes=[]
for(const [frames,click] of [[fps*18,null],[fps*10,fps===50?[350,288]:[360,427]],[fps*3,fps===50?null:[555,407]]]){
 if(click){
  await page.mouse.move(...click)
  await page.evaluate(()=>__ruffleClock.advance(3))
  await page.mouse.down()
  await page.evaluate(()=>__ruffleClock.advance(2))
  await page.mouse.up()
 }
 await page.evaluate(async n=>{
  while(n>0){
   const batch=1
   __ruffleClock.advance(batch)
   n-=batch
   await new Promise(r=>setTimeout(r,0))
  }
 },frames)
 await page.waitForTimeout(200)
 const png=await page.screenshot({path:'local/original-candidates/'+name+'-'+id+'-'+frames+'.png'})
 hashes.push(createHash('sha256').update(png).digest('hex'))
}
await page.close()
return hashes
}))
console.log(name,hashes)
}
} finally {await browser.close()}

