import {EventEmitter} from 'node:events'
import {createLockstepMatch} from '../server/lockstep-match.mjs'
import {isCheckpoint} from '../public/lockstep/protocol.mjs'
import assert from 'node:assert/strict'
const run=(maxFrameLead,delay)=>new Promise((resolve,reject)=>{
 const match=createLockstepMatch({levelId:0,tickRate:60,maxFrameLead,onEnd:reason=>{if(!done)reject(Error(reason))}})
 const timeout=setTimeout(()=>{reject(Error("Benchmark timed out"));match.close()},15000)
 let done=false, peak=0
 const arrivals=[]
 class Peer extends EventEmitter {
  readyState=1
  bufferedAmount=0
  ack=0
  close(){}
  message(type,data){this.emit('message',Buffer.from(JSON.stringify({type,...data})),false)}
  send(raw){
   const {type,frame}=JSON.parse(raw)
   if(type!=='frame')return
   if(this===players[1]){
    peak=Math.max(peak,frame-this.ack)
    arrivals.push(performance.now())
   }
   setTimeout(()=>{
    if(done)return
    this.ack=frame
    this.message('ack',{frame,...(isCheckpoint(frame)?{hash:'00000001'}:{})})
    if(this===players[1]&&frame===181){
     clearTimeout(timeout)
     done=true
     match.close()
     const gaps=arrivals.slice(1,181).map((v,i)=>v-arrivals[i]).sort((a,b)=>a-b)
     assert.ok(peak<=maxFrameLead)
     resolve({maxFrameLead,delay,peak,fps:+(180000/(arrivals[180]-arrivals[0])).toFixed(2),p95GapMs:+gaps[170].toFixed(2)})
    }
   },this===players[1]?delay:12)
  }
 }
 const players=[new Peer(),new Peer()]
 players.forEach((p,i)=>match.attach(p,i))
 players.forEach(p=>p.message('ready',{hash:'00000000'}))
})
console.log(JSON.stringify(await Promise.all([25,59,76].flatMap(delay=>[3,5].map(lead=>run(lead,delay)))),null,2))
