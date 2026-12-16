import {probeNetwork} from './probe-external-network.mjs'
import {installRuffleClock} from './ruffle-clock.mjs'
import {movieInput} from '../adapters/external-swf/web/input.mjs'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {resolve} from 'node:path'
const browser=await chromium.launch({channel:'msedge'})
try {
for(const name of ['Boxhead-2Play-Rooms','stick-figure-badminton-2']){
const pages=[]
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
await page.evaluate('window.input=('+movieInput.toString()+')(player,'+(fps===60)+')')
const hashes=[]
const sequence=fps===50
 ? [[1350,null],[200,[320,285]],[201,[320,285]]]
 : [[1080,null],[600,[360,427]],[180,[555,407]],[61,[240,155]],[62,[360,155]],[360,[360,435]],[240,[360,449]]]
sequence.push([40,null,['d','ArrowLeft']],[30,null,['w','ArrowUp']],[20,null,fps===60?['s','ArrowDown']:['a','ArrowRight']],[120,null,[]])
let held=[]
for(const [frames,click,keys] of sequence){
 if(id===1 && keys){
  await page.evaluate(([a,b])=>input.apply([a,b]),frames===40?(fps===60?[2,1]:[1,2]):frames===30?[4,4]:frames===20?(fps===60?[16,16]:[2,1]):[0,0])
 }else if(keys){
  for(const key of held)await page.keyboard.up(key)
  for(const key of keys)await page.keyboard.down(key)
  held=keys
 }
 if(id===1 && click){
  await page.evaluate(([x,y])=>{
   input.pointer('pointermove',x,y)
   __ruffleClock.advance(3)
   input.pointer('pointerdown',x,y)
   __ruffleClock.advance(2)
   input.pointer('pointerup',x,y)
  },click)
 }else if(click){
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
pages[id]=page
return hashes
}))
if(process.argv.includes("--network"))await probeNetwork(pages,name.startsWith("Box")?50:60)
await Promise.all(pages.map(page=>page.close()))
console.log(name,hashes[0].map((hash,i)=>[i,hash===hashes[1][i]]))
}
} finally {await browser.close()}




