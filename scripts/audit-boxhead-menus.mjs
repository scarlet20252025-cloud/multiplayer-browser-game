import {chromium} from 'playwright'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {resolve,basename} from 'node:path'
const root='local/boxhead-audit'
await mkdir(root,{recursive:true})
const games=JSON.parse(await readFile('builds/verification/flash-candidates-20261214.json','utf8')).filter(g=>g.file.startsWith('Boxhead'))
const browser=await chromium.launch({channel:'msedge',args:['--mute-audio']})
async function audit(game){
 const {file,sha256}=game
 const movie=await readFile('local/original-candidates/'+file)
 if(createHash('sha256').update(movie).digest('hex')!==sha256)throw Error('Wrong file '+file)
 const page=await browser.newPage({viewport:{width:720,height:540}})
 const errors=new Set()
 page.on('pageerror',e=>errors.add(e.message.slice(0,160)))
 page.on('console',m=>{if(m.type()==='error'||m.text().includes('ERROR'))errors.add(m.text().split('color:')[0].slice(0,150))})
 await page.route('**/*',route=>{
  const u=new URL(route.request().url())
  if(u.host!=='audit.local')return route.abort()
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<body style="margin:0;background:black"><script src="/ruffle.js"></script>'})
  if(u.pathname==='/game.swf')return route.fulfill({body:movie,contentType:'application/x-shockwave-flash'})
  const name=basename(u.pathname)
  if(!/^[a-z0-9._-]+\.(wasm|js)$/i.test(name))return route.abort()
  return route.fulfill({path:resolve('node_modules/@ruffle-rs/ruffle',name)})
 })
 try{
  await page.goto('http://audit.local/')
  await page.evaluate(async()=>{
   const p=RufflePlayer.newest().createPlayer()
   p.style.cssText='width:720px;height:540px;display:block'
   document.body.append(p)
   await p.ruffle().load({url:'game.swf',allowScriptAccess:false,allowNetworking:'internal',autoplay:'on',unmuteOverlay:'hidden'})
   p.volume=0
  })
  const samples=[]
  for(const delay of [6000,18000]){
   await page.waitForTimeout(delay)
   const png=await page.screenshot({path:root+'/'+file+'-'+delay+'.png'})
   samples.push(createHash('sha256').update(png).digest('hex'))
  }
  const click={
   'Boxhead':[250,330],'Boxhead-The-Rooms':[230,280],
   'Boxhead-More-Rooms':[240,250],'Boxhead-The-Zombie-Wars':[350,450],
   'Boxhead-2Play-Rooms':[350,288],'Boxhead-the-Nightmare-Biever-and-Baby':[360,465]
  }[file.slice(0,-4)] ?? [360,485]
  await page.mouse.move(...click)
  await page.waitForTimeout(250)
  await page.mouse.click(...click,{delay:120})
  await page.waitForTimeout(/Nightmare|Wars/.test(file)?24000:4600)
  const play=/Nightmare/.test(file)?[360,260]:/Wars/.test(file)?[350,338]:null
  if(play){
   await page.mouse.move(...play)
   await page.waitForTimeout(250)
   await page.mouse.click(...play,{delay:120})
   await page.waitForTimeout(5500)
  }
  const menu=await page.screenshot({path:root+'/'+file+'-menu.png'})
  console.log(file,errors.size)
  return {file,sha256,samples,click,play,menuHash:createHash('sha256').update(menu).digest('hex'),errors:[...errors].slice(0,4)}
 }finally{await page.close()}
}
const records=[]
try{
 for(let i=0;i<games.length;i+=4)records.push(...await Promise.all(games.slice(i,i+4).map(audit)))
 await writeFile(root+'/results.json',JSON.stringify(records,null,2))
}finally{await browser.close()}

