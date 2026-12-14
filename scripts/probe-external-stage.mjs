import {chromium} from 'playwright'
import {loadGameManifests} from '../server/game-adapter.mjs'
import {resolve} from 'node:path'
const root='local/external-stage'
const games=await loadGameManifests({dir:root+'/manifests'})
const browser=await chromium.launch({channel:'msedge'})
try{
 for(const game of games){
  const page=await browser.newPage({viewport:{width:720,height:540}})
  await page.route('**/*',route=>{
   const url=new URL(route.request().url())
   if(url.host!=='test.local')return route.abort()
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'})
   return route.fulfill({path:resolve(root,url.pathname.slice(1))})
  })
  await page.goto('http://test.local/')
  console.log(game.id,await page.evaluate(async game=>{
   const start=performance.now()
   const {createGame}=await import('/'+game.package.dir+'/netplay.mjs')
   window.game=await createGame({mount:document.body,tickRate:game.package.tickRate,playerCount:2,seed:1234,levelId:0})
   await new Promise(resolve=>setTimeout(resolve,150))
   const initial=window.game.stateHash()
   return {ms:performance.now()-start,initial,hashes:[1,2,3].map(frame=>{
    window.game.step({frame,masks:[1,2]})
    return window.game.stateHash()
   })}
  },game))
  await page.screenshot({path:root+'/'+game.id+'.png'})
  await page.close()
 }
}finally{await browser.close()}
