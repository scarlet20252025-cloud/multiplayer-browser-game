// Authority / lifecycle regression for the fusion-web bridge, without a browser.
// A simulated native TCP host and a raw WebSocket web seat drive bridge.mjs.
import {launch} from './bridge.mjs'
import net from 'node:net'
import assert from 'node:assert/strict'
import {WebSocket} from 'ws'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'

const lab=await launch({webPort:0,tcpPort:0,graceMs:700,pendingMs:400})
const host=net.connect(lab.tcp,'127.0.0.1')
const hostMessages=[]
let hostBuf=Buffer.alloc(0)
host.on('data',chunk=>{
  hostBuf=Buffer.concat([hostBuf,chunk])
  while(hostBuf.length>=4&&hostBuf.length>=4+hostBuf.readUInt32BE()){
    const end=4+hostBuf.readUInt32BE()
    hostMessages.push(JSON.parse(hostBuf.subarray(4,end)))
    hostBuf=hostBuf.subarray(end)
  }
})
host.on('error',()=>{})
function frame(t,p){
  const data=Buffer.from(JSON.stringify({t,p}))
  const size=Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  return Buffer.concat([size,data])
}
const hsend=(t,p={})=>host.write(frame(t,p))
async function until(check,label,ms=3000){
  const end=Date.now()+ms
  while(Date.now()<end){ if(check()) return; await wait(20) }
  throw new Error('timeout: '+label)
}
const u=new URL(lab.url)
const wsUrl='ws://'+u.host+'/pair/'+lab.url.split('#')[1]
const webOrigin='http://'+u.host
let web,webStates=[]
let closed=null
function connectWeb(){
  webStates=[]
  web=new WebSocket(wsUrl,{origin:webOrigin})
  web.on('message',data=>{ webStates.push(JSON.parse(data)) })
  web.on('close',(code)=>{ closed=code })
  web.on('error',()=>{})
  return new Promise((resolve,reject)=>{
    web.once('open',resolve); web.once('error',reject)
  })
}
const webState=()=>webStates.at(-1)||{}
const wsend=data=>web.send(JSON.stringify(data))
const hostCount=pred=>hostMessages.filter(pred).length

try{
  await once(host,'connect')
  hsend('hello',{version:2,name:'电脑测试端',room:'authority-test'})
  await until(()=>hostMessages.some(m=>m.t==='welcome'),'welcome')
  await connectWeb()
  await until(()=>webState().room==='authority-test','web seat paired')
  assert.equal(webState().players?.length??0,0) // players stay a native message
  assert.equal(webState().phase,'lobby')

  // ---- selection / ready / start once ----
  hsend('set_level',{level:1,mode:0})
  await until(()=>webState().phase==='selecting','set_level')
  hsend('select',{card:1,max:1})
  await until(()=>webState().hostCards?.[1]===1,'host selected card')
  hsend('ready',{ready:true})
  await until(()=>webState().ready?.[0]===true,'host ready')
  assert.equal(hostCount(m=>m.t==='ready'&&m.p.id===2),0)
  wsend({action:'pick',card:0,op:'p1'})
  await until(()=>webState().picked?.includes(0),'web picked card')
  wsend({action:'pick',card:3,op:'p1b'})
  await until(()=>webState().picked?.includes(3),'web picked second card')
  wsend({action:'ready',op:'r1'})
  await until(()=>webState().phase==='playing','playing after both ready')
  assert.equal(hostCount(m=>m.t==='start'),1)

  // ---- web placement is pending until a host snapshot confirms it ----
  hsend('sun_set',{sun:250})
  hsend('state',{k:1,p:[[1,0,1,1]],w:2,m:8})
  await until(()=>webState().synced===true&&webState().plants?.length===1,'initial snapshot')
  const placedBefore=hostCount(m=>m.t==='placed')
  wsend({action:'plant',card:0,x:2,y:2,op:'plant-a'})
  await until(()=>webState().pending?.length===1,'pending placement')
  assert.equal(hostCount(m=>m.t==='placed'),placedBefore+1)
  assert.deepEqual(hostMessages.find(m=>m.t==='pl').p.c[0].slice(0,4),[2,2,2,0])
  assert.equal(hostMessages.find(m=>m.t==='placed'&&m.p.id==='2p2').p.sun,150)
  assert.equal(webState().plants.length,1,'unconfirmed plant must not enter confirmed list')
  assert.equal(webState().pending[0].x,2)
  // Same operation id again is ignored (no second place / second charge).
  wsend({action:'plant',card:0,x:2,y:2,op:'plant-a'})
  await wait(80)
  assert.equal(hostCount(m=>m.t==='placed'),placedBefore+1)
  assert.equal(webState().sun,150)
  // A different click on the same cell is refused while pending.
  wsend({action:'plant',card:0,x:2,y:2,op:'plant-b'})
  await until(()=>webState().note?.includes('待确认'),'same-cell pending refusal')
  assert.equal(hostCount(m=>m.t==='placed'),placedBefore+1)
  // Host's own placement on that cell is denied while the web op is pending.
  const denialsBefore=hostCount(m=>m.t==='place_denied')
  hsend('place',{cell:'2,2',plant:2,cost:100,id:'h1'})
  await until(()=>hostCount(m=>m.t==='place_denied')===denialsBefore+1,'host place denied on pending cell')
  assert.equal(hostMessages.at(-1).p.reason,'occupied')
  assert.equal(webState().sun,150)
  // Confirmation arrives through a host snapshot.
  hsend('state',{k:1,p:[[1,0,1,1],[2,2,2,0]],w:2,m:8})
  await until(()=>webState().pending?.length===0&&webState().plants?.length===2,'confirmed snapshot')
  // The card is still on cooldown after a confirmed placement.
  wsend({action:'plant',card:0,x:3,y:2,op:'plant-c'})
  await until(()=>webState().note?.includes('冷却'),'cooldown refusal')
  assert.equal(hostCount(m=>m.t==='placed'),placedBefore+1)

  // ---- insufficient sun ----
  hsend('sun_set',{sun:30})
  await until(()=>webState().sun===30,'sun lowered')
  wsend({action:'plant',card:0,x:4,y:2,op:'plant-d'})
  await until(()=>webState().note?.includes('阳光不足'),'insufficient sun refusal')
  assert.equal(hostCount(m=>m.t==='placed'),placedBefore+1)

  // ---- host rejection rolls back sun + cooldown exactly once ----
  hsend('sun_set',{sun:250})
  await until(()=>webState().sun===250,'sun restored')
  wsend({action:'plant',card:3,x:4,y:0,op:'reject-a'})
  await until(()=>webState().pending?.length===1,'pending for rejection')
  const rejectId=webState().pending[0].id
  assert.equal(webState().sun,200)
  assert(webState().until[3]>0,'cooldown started at accept')
  hsend('place_denied',{id:rejectId,reason:'test-denied'})
  await until(()=>webState().pending?.length===0,'rejected rollback')
  assert.equal(webState().sun,250,'sun refunded once')
  assert.equal(webState().until[3],0,'cooldown restored')
  hsend('place_denied',{id:rejectId,reason:'duplicate'})
  await wait(80)
  assert.equal(webState().sun,250,'a duplicate denial must not refund twice')

  // ---- unanswered placement expires and rolls back ----
  wsend({action:'plant',card:3,x:4,y:0,op:'expire-a'})
  await until(()=>webState().pending?.length===1,'pending for expiry')
  assert.equal(webState().sun,200)
  await until(()=>webState().pending?.length===0&&webState().sun===250,'expiry rollback',3000)
  assert(webState().note?.includes('撤销'),'expiry notice: '+webState().note)
  assert.equal(webState().until[3],0,'cooldown restored after expiry')

  // ---- an in-progress round survives a short web disconnect ----
  hsend('end_level',{})
  await until(()=>webState().phase==='lobby','back to lobby')
  hsend('set_level',{level:2,mode:0})
  await until(()=>webState().phase==='selecting','second level selecting')
  hsend('select',{card:1,max:1})
  hsend('ready',{ready:true})
  await until(()=>webState().ready?.[0]===true,'host ready on level 2')
  web.close()
  await wait(150)
  assert.equal(hostCount(m=>m.t==='start'),1,'no new start while web is away')
  closed=null
  await connectWeb()
  await until(()=>webState().phase==='selecting'&&webState().level===2,'reconnect sees selecting')
  assert.equal(webState().ready[0],true)
  assert.equal(webState().ready[1],false)
  wsend({action:'pick',card:0,op:'p2'})
  await until(()=>webState().picked?.includes(0),'web picked level 2 card')
  wsend({action:'ready',op:'r2'})
  await until(()=>webState().phase==='playing','level 2 playing')
  assert.equal(hostCount(m=>m.t==='start'),2)

  // ---- a longer disconnect removes the peer and resets the round ----
  hsend('sun_set',{sun:125})
  await until(()=>webState().sun===125,'sun for timeout test')
  closed=null
  web.close()
  await wait(1100)
  assert.equal(hostCount(m=>m.t==='players'&&m.p.players.length===1)>0,true,'host got 1-player players frame after grace')
  await connectWeb()
  await until(()=>webState().room==='authority-test','web reconnects after grace')
  assert.equal(webState().phase,'lobby','round reset after grace')
  assert.equal(webState().sun,0)

  // ---- consecutive levels reset round state (no stale plants/pending) ----
  hsend('set_level',{level:3,mode:0})
  await until(()=>webState().phase==='selecting'&&webState().level===3,'level 3 selecting')
  hsend('select',{card:1,max:1}); hsend('ready',{ready:true})
  await until(()=>webState().ready?.[0]===true,'level 3 host ready')
  wsend({action:'pick',card:0,op:'p3'}); await until(()=>webState().picked?.includes(0),'level 3 pick')
  wsend({action:'ready',op:'r3'})
  await until(()=>webState().phase==='playing','level 3 playing')
  hsend('sun_set',{sun:250}); hsend('state',{k:1,p:[[1,0,1,1]],w:1,m:3})
  await until(()=>webState().sun===250&&webState().plants?.length===1,'level 3 snapshot')
  hsend('win',{})
  await until(()=>webState().phase==='win','win state')
  hsend('end_level',{})
  await until(()=>webState().phase==='lobby','end level to lobby')
  assert.equal(webState().plants.length,0,'plants cleared after end_level')
  assert.equal(webState().pending.length,0,'pending cleared after end_level')

  // ---- a second web seat is refused; host exit closes the web seat ----
  const other=new WebSocket(wsUrl,{origin:webOrigin})
  const otherClose=await new Promise(resolve=>other.once('close',resolve))
  assert.equal(otherClose,4001,'occupied seat rejected')
  hsend('end_level',{})
  host.destroy()
  await until(()=>closed===4002,'web closed when host leaves')
  console.log('PASS: fusion bridge authority (pending/confirm/rollback/dedupe/cooldown/expiry), reconnect grace and multiple levels')
} finally {
  web?.terminate()
  host.destroy()
  lab.close()
}
