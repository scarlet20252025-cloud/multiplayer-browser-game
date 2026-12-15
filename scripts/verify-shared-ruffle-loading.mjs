import {chromium,firefox} from 'playwright'
import {startGameLobby} from './start-game-lobby.mjs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2])
const app=process.argv[3]?{url:process.argv[3],close:async()=>{}}:await startGameLobby({root,shanyiRoot:root,viewerPort:18771,lobbyPort:18772})
try{
 for(const engine of ['firefox','edge']){
  const browser=engine==='firefox'?await firefox.launch({firefoxUserPrefs:{'media.volume_scale':'0.0','network.proxy.type':0}}):
   await chromium.launch({channel:'msedge',args:['--mute-audio','--no-proxy-server']})
  try{
   const page=await browser.newPage()
   await page.goto(app.url)
   let previous
   for(const dir of ['square-meal','bad-ice-cream','double-edged','rotate-racer','chaos-faction','boxhead-two','boxhead-two']){
    const result=await page.evaluate(async dir=>{
     const {createGame}=await import('/'+dir+'/netplay.mjs')
     const game=await createGame({mount:document.body,seed:1234,levelId:0,playerCount:2,...(dir==='boxhead-two'?{tickRate:50}:{})})
     const timing=Array.from(document.querySelectorAll('iframe')).at(-1).contentWindow.performance.getEntriesByType('resource')
      .filter(x=>/\.(wasm|swf)$/.test(x.name)).map(x=>[new URL(x.name).pathname,x.transferSize,x.decodedBodySize])
     const hash=game.stateHash()
     game.dispose()
     return {hash,timing}
    },dir)
    console.log(JSON.stringify({engine,dir,...result}))
    const wasm=result.timing.find(x=>x[0].endsWith('.wasm'))
    assert.ok(wasm?.[2]>14000000)
    if(previous)assert.equal(wasm[1],0)
    if(previous?.dir===dir){
     assert.equal(result.hash,previous.hash)
     assert.equal(result.timing.find(x=>x[0].endsWith('.swf'))[1],0)
    }
    previous={dir,...result}
   }
  }finally{await browser.close()}
 }
}finally{await app.close()}
