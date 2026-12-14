import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {inflateSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {join} from 'node:path'

// Offline inventory only. A matching identifier does not prove playable input.
const catalog=JSON.parse(await readFile('builds/verification/flash-candidates-20261214.json','utf8'))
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
  report.push({file,sha256,source,directions,tokens})
}
assert.ok(report.some(g=>g.file==='Boxhead-2Play-Rooms.swf'&&g.directions.length===4))
await writeFile('builds/verification/boxhead-control-inventory.json',JSON.stringify(report,null,2)+'\n')
console.table(report.map(({file,directions,tokens})=>({file,directions:directions.length,matches:tokens.length})))
