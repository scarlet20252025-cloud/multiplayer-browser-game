import {firefox} from 'playwright'
import {startGameLobby} from './start-game-lobby.mjs'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const tmp=await mkdtemp(join(tmpdir(),'temple-test-'))
const app=await startGameLobby({root:process.argv[2],viewerPort:19884,lobbyPort:19885,roomsFile:join(tmp,'rooms.json')})
const browser=await firefox.launch({firefoxUserPrefs:{'media.volume_scale':'0.0','network.proxy.type':0}})
const a=await browser.newPage(),b=await browser.newPage({viewport:{width:390,height:844}})
try{
 for(const p of [a,b]){p.setDefaultTimeout(4500);p.on('pageerror',e=>console.log(e.message))}
 await a.goto(app.url)
 await a.click('.game-create[data-game="forest"]')
 assert.equal(await a.locator('#create-game option:has-text("森林冰火人")').count(),1)
 assert.equal(await a.locator('.game-card[data-game="ice"]').count(),0)
 await a.fill('#create-name','test123')
 await a.fill('#create-password','test123')
 await a.press('#create-password','Enter')
 await a.waitForSelector('.temple-choice')
 await b.goto(new URL('/?room=test123',app.url).href)
 await b.fill('#join-password','test123')
 await b.click('[data-action="confirm-join"]')
 await b.waitForSelector('.temple-choice')
 for(const p of [a,b]){
  await p.waitForFunction(()=>[...document.querySelectorAll('.temple-preview')].filter(img=>img.naturalWidth).length===4)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 for(const id of ['forest','light','ice','crystal']){
  await a.click('.temple-choice[data-game="'+id+'"]')
  await b.waitForSelector('.level-card[data-game="'+id+'"]')
  console.log(id,await b.locator('.level-card').count())
  if(id==='crystal')break
  await b.click('[data-action="temple"]')
 }
 await b.locator('.level-card').first().click()
 await a.waitForSelector('[data-action="confirm-level"]')
 assert.match(await a.innerText('.dialog'),/水晶神庙/)
 await a.click('[data-action="confirm-level"]')
 await Promise.all([a,b].map(p=>p.waitForURL(/crystal/, {timeout:15000})))
 console.log('both entered crystal')
}catch(e){for(const p of [a,b])console.log((await p.innerText('body')).slice(0,260));throw e}
finally{await browser.close();await app.close();await rm(tmp,{recursive:true,force:true})}
