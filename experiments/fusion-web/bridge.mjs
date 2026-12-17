import net from 'node:net'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'

// Local, single Windows host. No arbitrary TCP targets or raw browser packets.
const deck = [
  { name:'豌豆射手', cost:100, cd:7500 },
  { name:'向日葵', cost:50, cd:7500 },
  { name:'樱桃炸弹', cost:150, cd:50000 },
  { name:'坚果墙', cost:50, cd:30000 }
]
const int = Number.isSafeInteger
function readFrames(socket, receive) {
  let buf = Buffer.alloc(0)
  socket.on('data', chunk => {
    buf = Buffer.concat([buf,chunk])
    try {
      while (buf.length >= 4) {
        const size = buf.readUInt32BE()
        if (!size || size > 65536) return socket.destroy()
        if (buf.length < size + 4) break
        const {t,p} = JSON.parse(buf.subarray(4,4+size))
        buf = buf.subarray(4+size)
        if (typeof t !== 'string') return socket.destroy()
        receive(t,p ?? {})
      }
    } catch { socket.destroy() }
  })
}
function round(phase='lobby', level=null) {
  return {phase,level,sun:0,wave:0,total:0,ready:[false,false],picked:[],hostCards:{},
    plants:new Map(), enemies:new Map(), until:[0,0,0,0], synced:false, seq:0,
    // Web placements stay here until a host snapshot confirms them.
    pending:new Map(), ops:new Set()}
}
export async function launch({tcpPort=27831, webPort=17841, bind='127.0.0.1', graceMs=20000, pendingMs=3000}={}) {
  const html = readFileSync(new URL('./index.html',import.meta.url))
  const key = randomBytes(18).toString('hex')
  const server = http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'")
    if(req.url!=='/') return res.writeHead(404).end()
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html)
  })
  const ws = new WebSocketServer({noServer:true,maxPayload:512})
  server.on('upgrade',(req,socket,head)=>{
    if(req.headers.host!==bind+':'+server.address().port || req.headers.origin!=='http://'+req.headers.host || req.url!=='/pair/'+key)
      return socket.destroy()
    ws.handleUpgrade(req,socket,head,peer=>ws.emit('connection',peer))
  })
  let host, peer, name, room, r=round(), dirty=false, grace
  function send(t,p={}) {
    if (!host || host.destroyed) return
    const body=Buffer.from(JSON.stringify({t,p}))
    const len=Buffer.alloc(4)
    len.writeUInt32BE(body.length)
    if (host.writableLength > 262144) return host.destroy()
    host.write(Buffer.concat([len,body]))
  }
  function players() {
    const players=[{id:1,name,ready:r.ready[0]}]
    if(peer) players.push({id:2,name:'网页队友',ready:r.ready[1]})
    return {host:1,players}
  }
  function publish(note='') {
    dirty=false
    if(!peer || peer.readyState!==1 || peer.bufferedAmount>131072) return
    peer.send(JSON.stringify({...r,room,name,note,deck,plants:[...r.plants.values()],
      pending:[...r.pending.values()].map(({id,card,x,y,cost})=>({id,card,x,y,cost})),
      enemies:[...r.enemies.values()],until:r.until.map(t=>Math.max(0,t-Date.now()))}))
  }
  function ready(i) {
    if(r.phase!=='selecting' || r.ready[i]) return
    r.ready[i]=true
    send('ready',{id:i+1,ready:true})
    if(r.ready.every(Boolean)) { r.phase='playing'; send('start') }
    publish()
  }
  function sun(value) {
    if(!int(value)) return
    r.sun=Math.max(0,Math.min(999999,value))
    send('sun',{sun:r.sun})
    dirty=true
  }
  const cellOf = value => {
    if (typeof value !== 'string') return null
    const [x,y] = value.split(',').map(Number)
    return int(x)&&int(y) ? [x,y] : null
  }
  const pendingAt = (x,y) => [...r.pending.values()].find(op=>op.x===x&&op.y===y) || null
  const confirmedAt = (x,y) => [...r.plants.values()].some(a=>a[1]===x&&a[2]===y)
  function confirmPending() {
    for (const [opId,op] of [...r.pending]) {
      const byId = r.plants.get(op.plantId)
      const byCell = [...r.plants.values()].some(a=>a[1]===op.x&&a[2]===op.y&&a[3]===op.card)
      if (byId || byCell) r.pending.delete(opId)
    }
  }
  // Settle a web placement that the host did not accept. Every pending op is
  // removed before touching sun/cooldown, so a second rejection (or an expiry
  // after a rejection) is a no-op and cannot refund twice.
  function rollbackPending(opId, note) {
    const op = r.pending.get(opId)
    if (!op) return
    r.pending.delete(opId)
    r.sun = Math.min(999999, r.sun + op.cost)
    if (![...r.pending.values()].some(o=>o.card===op.card) && r.until[op.card]===op.until)
      r.until[op.card] = op.prevUntil
    publish(note)
  }
  function native(t,p) {
    if(t==='set_level' && (peer||grace)) {
      r=round('selecting',p.level)
      send('level',{...p,by:1})
    } else if(t==='end_level') {
      r=round()
      send('level_end',{by:1})
    } else if(t==='ready' && p.ready) ready(0)
    else if(t==='win'||t==='lose') {
      r.phase=t
      send(t,{...p,by:1})
    } else if((t==='select'||t==='unselect') && r.phase==='selecting' && int(p.card)) {
      const count=r.hostCards[p.card]||0
      if(t==='select' && (r.picked.includes(p.card)||count>=(p.max||1)))
        return send('select_denied',{card:p.card})
      r.hostCards[p.card]=Math.max(0,count+(t==='select'?1:-1))
      send('selected',{card:p.card,count:r.hostCards[p.card],by:1})
    } else if(r.phase==='playing') {
      if(t==='sun_set') {sun(p.sun); r.synced=true}
      if(t==='sun_delta') sun(r.sun+p.delta)
      if(t==='place') {
        if(!int(p.cost)||p.cost<0||p.cost>r.sun)
          return send('place_denied',{id:p.id,reason:'sun'})
        const cell = cellOf(p.cell)
        if (cell && (pendingAt(cell[0],cell[1]) || confirmedAt(cell[0],cell[1])))
          return send('place_denied',{id:p.id,reason:'occupied'})
        r.sun-=p.cost
        send('placed',{...p,by:1,sun:r.sun})
      }
      if(t==='place_denied' && typeof p.id==='string')
        rollbackPending(p.id,'房主拒绝：'+(p.reason||'无法放置'))
      if(t==='state') {
        if(p.k===1) r.plants.clear()
        for(const a of p.p||[]) r.plants.set(a[0],a)
        r.wave=p.w??r.wave
        r.total=p.m??r.total
        confirmPending()
      }
      if(t==='pl') {
        for(const a of p.d||[]) r.plants.delete(a[0])
        for(const a of [...p.c||[],...p.u||[]]) r.plants.set(a[0],a)
        confirmPending()
      }
      if(t==='zombie_spawn') r.enemies.set(p.id,{id:p.id,row:p.row,x:p.x})
      if(t==='zombie_die') r.enemies.delete(p.id)
      if(t==='zombie_row' && r.enemies.has(p.id)) r.enemies.get(p.id).row=p.row
      if(t==='zombies') {
        const seen=new Set()
        for(const [id,x] of p.z||[]) {
          seen.add(id)
          if(r.enemies.has(id)) r.enemies.get(id).x=x/100
        }
        if(p.k===1) for(const id of r.enemies.keys()) if(!seen.has(id)) r.enemies.delete(id)
      }
    }
    dirty=true
  }
  function browser(socket, data) {
    if (peer!==socket || !host || !room) return
    const {action,card,x,y,op} = data || {}
    if (action!=='ready' && action!=='pick' && action!=='plant') return
    let opKey = typeof op==='string' && op ? op.slice(0,64) : ''
    if (opKey) {
      // Operation ids make a retried click (or a duplicated delivery) idempotent.
      if (r.ops.has(opKey)) return
      r.ops.add(opKey)
      if (r.ops.size>512) r.ops.delete(r.ops.values().next().value)
    }
    if(action==='ready') return ready(1)
    if(!int(card)||!deck[card]) return
    if(action==='pick' && r.phase==='selecting'&&!r.ready[1]) {
      if(r.hostCards[card]) return publish('房主已选这张卡')
      const add=!r.picked.includes(card)
      r.picked=add?[...r.picked,card]:r.picked.filter(n=>n!==card)
      send('selected',{by:2,card,count:Number(add)})
      return publish()
    }
    if(action!=='plant'||r.phase!=='playing'||!r.synced||!r.picked.includes(card)) return
    if(!int(x)||!int(y)||x<0||y<0||x>=9||y>=5) return
    if (pendingAt(x,y)) return publish('此格有待确认的种植')
    if (confirmedAt(x,y)) return publish('此格已有植物')
    const {cost,cd}=deck[card]
    if (r.sun<cost) return publish('阳光不足')
    const prevUntil=r.until[card]
    if (prevUntil>Date.now()) return publish('卡片还在冷却')
    const id=r.seq+=2
    const opId='2p'+id
    r.until[card]=Date.now()+cd
    r.sun-=cost
    r.pending.set(opId,{id:opId,plantId:id,card,x,y,cost,at:Date.now(),prevUntil,until:r.until[card]})
    // Web seat uses even ids. Leave HP override off, let Unity apply defaults.
    const record=[id,x,y,card,0,0,0,0,0,-1,0,-1]
    send('placed',{by:2,cell:x+','+y,plant:card,cost,id:opId,lv:0,sun:r.sun})
    send('pl',{by:2,c:[record]})
    publish('已发送种植，等待房主快照确认')
  }
  ws.on('connection',socket=>{
    if(peer) return socket.close(4001,'occupied')
    clearTimeout(grace)
    grace=undefined
    peer=socket
    let count=0, since=Date.now()
    if(host) send('players',players())
    publish()
    socket.on('error',()=>socket.terminate())
    socket.on('message',data=>{
      if(peer!==socket) return
      if(Date.now()-since>=1000) {since=Date.now();count=0}
      if(++count>40) return socket.close(1008)
      try{browser(socket,JSON.parse(data))}catch{socket.close(1007)}
    })
    socket.on('close',()=>{
      if(peer!==socket) return
      peer=null
      // Keep the native seat during a browser refresh.
      if(!host) return
      const owner=host
      grace=setTimeout(()=>{
        if(owner!==host||peer) return
        grace=undefined
        r=round()
        send('players',players())
      },graceMs).unref()
    })
  })
  const tcp=net.createServer(socket=>{
    socket.on('error',()=>socket.destroy())
    socket.setNoDelay(true)
    socket.setTimeout(5000,()=>socket.destroy())
    readFrames(socket,(t,p)=>{
      if(host===socket) return native(t,p)
      if(host||t!=='hello'||p.version!==2||!p.room) return socket.destroy()
      socket.setTimeout(0)
      host=socket
      name=String(p.name||'房主').slice(0,24)
      room=String(p.room).slice(0,48)
      send('welcome',{you:1,phase:'lobby',sun:0,...players()})
      publish()
    })
    socket.on('close',()=>{
      if(host!==socket) return
      clearTimeout(grace)
      grace=undefined
      host=name=room=undefined
      r=round()
      publish('电脑端已离开')
      peer?.close(4002,'host left')
    })
  })
  const tick=setInterval(()=>{
    if (r.pending.size) {
      const now=Date.now()
      for (const [opId,op] of [...r.pending])
        if (now-op.at>pendingMs) rollbackPending(opId,'房主未确认，已撤销本次种植')
    }
    if(dirty) publish()
  },80)
  const ping=setInterval(()=>send('ping'),5000)
  const close=()=>{
    clearInterval(tick); clearInterval(ping); clearTimeout(grace)
    host?.destroy(); peer?.terminate(); ws.close(); tcp.close(); server.close()
  }
  function listen(s,port,ip) {
    return new Promise((resolve,reject)=>s.once('error',reject).listen(port,ip,resolve))
  }
  try {
    await listen(tcp,tcpPort,'127.0.0.1')
    await listen(server,webPort,bind)
  } catch(e) {close(); throw e}
  return {close,tcp:tcp.address().port,url:'http://'+bind+':'+server.address().port+'/#'+key}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const bind=process.env.FUSION_BIND||'127.0.0.1'
  if(!net.isIPv4(bind)||! /^(127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(bind)) throw Error('仅支持本机或内网 IPv4')
  const lab=await launch({bind})
  console.log('电脑端 127.0.0.1:'+lab.tcp+'   网页副机 '+lab.url)
}
