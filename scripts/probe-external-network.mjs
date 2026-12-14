import {WebSocketServer,WebSocket} from 'ws'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {createLockstepMatch} from '../server/lockstep-match.mjs'
import {isCheckpoint} from '../public/lockstep/protocol.mjs'

export async function probeNetwork(pages,tickRate){
 const match=createLockstepMatch({tickRate,levelId:0,maxFrameLead:1,onEnd:reason=>console.log(reason)})
 const server=new WebSocketServer({host:'127.0.0.1',port:0})
 let seat=0
 server.on('connection',ws=>match.attach(ws,seat++))
 await once(server,'listening')
 const sockets=[]
 const hash=async page=>createHash('sha256').update(await page.screenshot()).digest('hex')
 const received=[new Set(),new Set()]
 try{
  for(const [id,page] of pages.entries()){
   const ws=new WebSocket('ws://127.0.0.1:'+server.address().port)
   sockets.push(ws)
   await once(ws,'open')
  }
  const done=pages.map((page,id)=>new Promise((resolve,reject)=>{
   const ws=sockets[id]
   const send=data=>ws.send(JSON.stringify(data))
   const timer=setTimeout(()=>reject(Error('timeout')),60000)
   timer.unref()
   ws.on('message',async raw=>{
    try{
     const m=JSON.parse(raw)
     if(m.type==='start')send({type:'input',mask:id?2:1})
     if(m.type==='ended'||m.type==='end')throw Error(raw.toString())
     if(m.type!=='frame')return
     received[id].add(m.masks.join(','))
     await page.evaluate(({masks,pressed})=>{
      input.apply(masks,pressed)
      __ruffleClock.advance(1)
     },m)
     if(m.frame===20)send({type:'input',mask:id?4:0})
     if(m.frame===35)send({type:'input',mask:0})
     send({type:'ack',frame:m.frame,hash:isCheckpoint(m.frame)?await hash(page):undefined})
     if(m.frame===61){clearTimeout(timer);resolve()}
    }catch(e){reject(e)}
   })
   ws.on('close',()=>reject(Error('closed before frame 61')))
  }))
  await Promise.all(pages.map(async(page,i)=>sockets[i].send(JSON.stringify({type:'ready',hash:await hash(page)}))))
  await Promise.all(done)
  for(const masks of received)if(!masks.has('1,2')||!masks.has('0,4'))throw Error('seat input missing')
  console.log('confirmed 60 frames',received)
 }finally{
  await match.close()
  for(const ws of sockets)ws.terminate()
  server.close()
 }
}

