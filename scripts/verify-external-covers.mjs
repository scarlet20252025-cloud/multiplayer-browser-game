import {firefox} from 'playwright'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const browser=await firefox.launch({firefoxUserPrefs:{'media.volume_scale':'0.0','network.proxy.type':0}})
const results=[]
async function open(origin){
 const p=await browser.newPage({viewport:{width:1440,height:900}})
 p.setDefaultTimeout(15000)
 await p.goto(origin)
 await p.locator('.game-card').first().waitFor()
 const save=p.locator('[data-action="save-profile"]')
 if(await save.isVisible())await save.click()
 return p
}
async function check(img,id){
 await img.scrollIntoViewIfNeeded()
 const dimensions=await img.evaluate(async el=>{
  await el.decode()
  return [el.naturalWidth,el.naturalHeight,el.clientWidth,el.clientHeight]
 })
 assert.ok(dimensions.every(v=>v>0))
 assert.equal(await img.getAttribute('src'),'/__lobby__/art/covers/'+id+'.webp')
 return dimensions
}
try{
 for(const origin of ['http://10.13.24.1:8787','http://39.108.93.52:10011']){
  for(const id of ['badminton-two','boxhead-two']){
   const p=await open(origin)
   const path='art/covers/'+id+'.webp'
   const bytes=Buffer.from(await (await fetch(origin+'/__lobby__/'+path)).arrayBuffer())
   assert.ok(bytes.equals(await readFile('public/lobby/'+path)))
   const sha=createHash('sha256').update(bytes).digest('hex')
   const card=await check(p.locator('.game-card[data-game="'+id+'"] .card-art'),id)
   const name='cv'+Date.now().toString(36)
   await p.locator('[data-action="focus-create"][data-game="'+id+'"]').click()
   await p.locator('#create-name').fill(name)
   await p.locator('#create-password').fill('cover-check-'+Date.now())
   await p.locator('[data-action="create-room"]').click()
   await p.locator('.room-layout').waitFor()
   try{
    const banner=await check(p.locator('.room-banner-art'),id)
    const guest=await open(origin)
    const thumbnail=await check(guest.locator('.catalog-room').filter({hasText:name}).locator('.room-thumbnail img'),id)
    await guest.close()
    results.push({origin,id,sha,card,banner,thumbnail})
    console.log('PASS',origin,id)
   }finally{
    await p.locator('[data-action="leave"]').click()
    await p.locator('.game-card').first().waitFor()
    await p.close()
   }
  }
 }
 await writeFile('builds/verification/external-covers-live.json',JSON.stringify(results,null,2)+'\n')
}finally{await browser.close()}
