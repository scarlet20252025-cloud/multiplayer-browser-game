import {chromium,devices} from 'playwright'
import {startGameLobby} from './start-game-lobby.mjs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2])
const app=await startGameLobby({root,shanyiRoot:root,manifestsDir:resolve(root,'manifests'),viewerPort:18771,lobbyPort:18772})
const browser=await chromium.launch({channel:'msedge',args:['--mute-audio','--no-proxy-server']})
try{
 const page=await browser.newPage(devices['Pixel 7'])
 await page.goto(new URL('/badminton-two/index.html',app.url).href)
 let mode=''
 await page.route('**/badminton-two/runtime.mjs',async route=>{
  const res=await route.fetch()
  let body=await res.text()
  if(mode==='miss')body=body.replace('if(x){','if(x&&courtRecovery){')
  if(mode==='pixels')body=body.replace('let dark=0','let dark=-5000')
  await route.fulfill({response:res,body})
 })
 let baseline
 for(mode of ['normal','miss','pixels']){
  const out=await page.evaluate(async()=>{
   const {createGame}=await import('/badminton-two/netplay.mjs')
   const mount=document.querySelector('#match-stage')
   let retries=0
   const game=await createGame({mount,seed:1234,tickRate:60,levelId:0,playerCount:2,
    onProgress:p=>{if(p.title==='正在重新进入双人球场')retries++}})
   const initial=game.stateHash()
   for(let frame=1;frame<=90;frame++)game.step({frame,masks:[frame<45?2:16,frame<30?1:4]})
   const end=game.stateHash()
   game.dispose()
   return {initial,end,retries,frames:mount.querySelectorAll('iframe').length}
  })
  console.log(mode,out)
  baseline??=out
  assert.equal(out.initial,'17e3c2b4')
  assert.equal(out.end,baseline.end)
  assert.equal(out.retries,mode==='miss'?1:0)
  assert.equal(out.frames,0)
 }
}finally{await browser.close();await app.close()}
