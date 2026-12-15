import {chromium} from 'playwright'
import {startGameLobby} from './start-game-lobby.mjs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2])
const app=process.argv[3]?{url:process.argv[3],close:async()=>{}}:await startGameLobby({root,shanyiRoot:root,manifestsDir:resolve(root,'manifests'),viewerPort:18771,lobbyPort:18772})
let browser
try{
 browser=await chromium.launch({channel:'msedge',args:['--mute-audio','--no-proxy-server']})
 const page=await browser.newPage()
 await page.goto(app.url)
 const load=()=>page.evaluate(async()=>{
  const {createGame}=await import('/badminton-two/netplay.mjs')
  const messages=new Set()
  const game=await createGame({mount:document.body,seed:1234,levelId:0,tickRate:60,playerCount:2,
   onProgress:({title,detail})=>messages.add(title+(detail?.includes('自动重试')?'重试':''))})
  const hash=game.stateHash()
  const timing=game?Array.from(document.querySelectorAll('iframe')).at(-1).contentWindow.performance.getEntriesByType('resource')
   .filter(x=>/\.(wasm|swf)$/.test(x.name)).map(x=>[x.name.split('/').pop(),x.transferSize]):[]
  game.dispose()
  return {hash,stages:[...messages],timing}
 })
 const cold=await load(), warm=await load()
 console.log(JSON.stringify({cold,warm}))
 assert.equal(cold.hash,warm.hash)
 assert.equal(warm.timing.length,2)
 assert(warm.timing.every(([,size])=>size===0))
 let requests=0
 await page.route('**/*.wasm',async route=>{
  if(++requests===1)return route.fulfill({status:502,body:'bad gateway'})
  if(requests===2)return route.fulfill({status:200,body:'truncated'})
  await route.continue()
 })
 const recovered=await load()
 console.log(JSON.stringify({requests,recovered}))
 assert.equal(requests,3)
 assert.equal(cold.hash,recovered.hash)
 await page.unroute('**/*.wasm')
 let stalls=0
 await page.route('**/*.swf',async route=>{
  if(++stalls===1)await new Promise(resolve=>setTimeout(resolve,14000))
  await route.continue().catch(()=>{})
 })
 const resumed=await load()
 console.log(JSON.stringify({stalls,resumed}))
 assert.equal(stalls,2)
 assert.equal(resumed.hash,cold.hash)
}finally{await browser?.close();await app.close()}
