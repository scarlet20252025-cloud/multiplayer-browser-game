import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'

const [root,out,...ids]=process.argv.slice(2)
assert.ok(root&&out&&ids.length,'Usage: node scripts/check-external-release.mjs <release> <report> <game ids...>')
const {hashes,inventory}=JSON.parse(await readFile(join(root,'inventory.json'),'utf8'))
const report={release:root,checkedAt:new Date().toISOString(),origins:{}}
for(const origin of ['http://10.13.24.1:8787','http://39.108.93.52:10011']){
 const get=async path=>{
  const response=await fetch(origin+'/'+path,{redirect:'error',signal:AbortSignal.timeout(90000)})
  assert.equal(response.status,200,path)
  return Buffer.from(await response.arrayBuffer())
 }
 const games=JSON.parse(await get('api/games')).games
 const checks=report.origins[origin]={}
 for(const id of ids){
  assert.match(id,/^[a-z0-9-]+$/)
  const entry=games.find(g=>g.id===id)
  assert.ok(entry,id)
  const local=JSON.parse(await readFile(join(root,id,'levels.json'),'utf8'))
  assert.deepEqual(entry.levels.map(l=>l.id),local.levels.map(l=>l.id))
  const paths=Object.keys(hashes).filter(p=>p.startsWith(id+'/')&&/\.(swf|wasm|mjs|js|html)$|\/levels\.json$/.test(p))
  assert.ok(paths.includes(id+'/'+inventory[id].sha+'.swf'))
  for(const ext of ['.wasm','/netplay.mjs','/runtime.mjs','/levels.json'])assert.ok(paths.some(p=>p.endsWith(ext)))
  const files={}
  for(const path of paths){
   const sha=createHash('sha256').update(await get(path)).digest('hex')
   assert.equal(sha,hashes[path],path)
   files[path]=sha
  }
  checks[id]={title:entry.title,levels:entry.levels.length,files}
  console.log(origin,id,entry.levels.length,paths.length)
 }
}
await writeFile(out,JSON.stringify(report,null,2)+'\n')
