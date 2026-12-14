import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {inflateSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {join} from 'node:path'

// Offline inventory only. A matching identifier does not prove playable input.
const catalog=JSON.parse(await readFile('builds/verification/flash-candidates-20261214.json','utf8'))
// Parse linkage records instead of treating a name in a constant pool as a player.
function inspectPlayerLinks(raw){
  const players=[1,2].map(seat=>({seat,exports:[],initializers:[],referenceBlocks:0}))
  let pos=Math.ceil((5+4*(raw[0]>>>3))/8)+4
  while(pos<raw.length){
    const header=raw.readUInt16LE(pos)
    pos+=2
    const type=header>>>6
    let size=header&63
    if(size===63){size=raw.readUInt32LE(pos);pos+=4}
    assert.ok(pos+size<=raw.length)
    if(type===0)break
    const body=raw.subarray(pos,pos+size)
    pos+=size
    if(type===56){
      let offset=2
      for(let i=0;i<body.readUInt16LE(0);i++){
        const id=body.readUInt16LE(offset)
        const end=body.indexOf(0,offset+2)
        assert.ok(end>=offset+2)
        const name=body.toString('latin1',offset+2,end)
        for(const player of players){
          if(name==='World_Init_Player'+player.seat||name.endsWith('.CWorld_Init_Player'+player.seat))
            player.exports.push({id,name})
        }
        offset=end+1
      }
    }else if(type===59){
      for(const player of players){
        if(body.includes('CWorld_Init_Player'+player.seat)){
          player.referenceBlocks++
          if(player.exports.some(e=>e.id===body.readUInt16LE(0)))player.initializers.push(body.readUInt16LE(0))
        }
      }
    }
  }
  return players
}
const report=[]
for(const {file,sha256,source} of catalog.filter(g=>g.file.startsWith('Boxhead'))){
  const bytes=await readFile(join(process.argv[2]??'local/original-candidates',file))
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sha256,file)
  const signature=bytes.toString('ascii',0,3)
  assert.ok(['CWS','FWS'].includes(signature),file)
  const raw=signature==='CWS'?inflateSync(bytes.subarray(8),{maxOutputLength:64*1024*1024}):bytes.subarray(8)
  assert.equal(raw.length+8,bytes.readUInt32LE(4),file)
  const text=raw.toString('latin1')
  const tokens=[...new Set(text.match(/[a-z_]*(?:player_?2|2player|twoplayer|cooperative|deathmatch|multiplayer)[_a-z0-9]*/gi)??[])].sort()
  const directions=['Left','Right','Up','Down'].filter(d=>tokens.includes('_Player2_KeyMove'+d))
  report.push({file,sha256,source,directions,tokens,players:inspectPlayerLinks(raw)})
}
assert.ok(report.some(g=>g.file==='Boxhead-2Play-Rooms.swf'&&g.directions.length===4))
await writeFile('builds/verification/boxhead-control-inventory.json',JSON.stringify(report,null,2)+'\n')
console.table(report.map(({file,directions,tokens})=>({file,directions:directions.length,matches:tokens.length})))
