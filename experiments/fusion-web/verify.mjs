import {launch} from './bridge.mjs'
import net from 'node:net'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'

const lab=await launch({webPort:0,tcpPort:0})
const host=net.connect(lab.tcp,'127.0.0.1')
let browser
try{
  await once(host,'connect')
  const messages=[]
  let buf=Buffer.alloc(0)
  host.on('data',chunk=>{
    buf=Buffer.concat([buf,chunk])
    while(buf.length>=4 && buf.length>=4+buf.readUInt32BE()){
      const end=4+buf.readUInt32BE()
      messages.push(JSON.parse(buf.subarray(4,end)))
      buf=buf.subarray(end)
    }
  })
  function frame(t,p){
    const data=Buffer.from(JSON.stringify({t,p}))
    const size=Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    return Buffer.concat([size,data])
  }
  const hello=frame('hello',{version:2,name:'电脑测试端',room:'web-test'})
  host.write(hello.subarray(0,3))
  await wait(40)
  host.write(hello.subarray(3))
  browser=await chromium.launch({channel:'msedge',args:['--mute-audio']})
  const page=await browser.newPage({viewport:{width:1000,height:800}})
  page.setDefaultTimeout(4000)
  page.on('pageerror',console.error)
  await page.goto(lab.url)
  await page.getByText('等待房主选择关卡').waitFor()
  assert.equal(messages[0].p.you,1)
  assert.equal(messages.at(-1).p.players.length,2)
  const other=await browser.newPage()
  await other.goto(lab.url)
  await other.getByText('副机席位已占用').waitFor({timeout:3000})
  await other.close()
  host.write(Buffer.concat([frame('set_level',{level:1,mode:0}),frame('select',{card:1,max:1}),frame('ready',{ready:true})]))
  await page.getByText(/房主已准备/).waitFor()
  assert(await page.locator('#cards button').nth(1).isDisabled())
  assert(!messages.some(m=>m.t==='start'))
  await page.getByText(/豌豆射手/).click()
  await page.locator('#ready').click()
  await page.getByText('第 1 关').waitFor()
  assert.equal(messages.filter(m=>m.t==='start').length,1)
  host.write(Buffer.concat([frame('sun_set',{sun:250}),frame('state',{k:1,p:[[1,0,1,1]],w:2,m:8}),frame('zombie_spawn',{id:2,row:3,x:7})]))
  await page.locator('#field i').waitFor()
  await page.getByLabel('3行3列',{exact:true}).click()
  // The placement is pending until a host snapshot confirms it.
  await page.locator('#field button[title="等待电脑房主确认"]').waitFor()
  assert.deepEqual(messages.find(m=>m.t==='pl').p.c[0].slice(0,4),[2,2,2,0])
  assert.equal(messages.find(m=>m.t==='placed').p.sun,150)
  host.write(frame('state',{k:1,p:[[1,0,1,1],[2,2,2,0]]}))
  await page.locator('#field').getByText('豌豆射手').waitFor()
  if(process.argv.includes('--shots'))await page.screenshot({path:'local/fusion-p2.png'})
  await page.reload()
  await page.locator('#field').getByText('豌豆射手').waitFor()
  host.write(frame('state',{k:1,p:[]}))
  await page.locator('#field').getByText('豌豆射手').waitFor({state:'hidden'})
  await page.setViewportSize({width:375,height:760})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  host.write(frame('win',{}))
  await page.getByText('合作通关').waitFor()
  host.write(frame('end_level',{}))
  await page.getByText('等待房主选择关卡').waitFor()
  console.log('PASS: simulated TCP host + real Edge P2, framing, seat limit, selection, ready, placement, reload, full snapshot, mobile width, level end')
} finally {
  host.destroy()
  await browser?.close()
  lab.close()
}
