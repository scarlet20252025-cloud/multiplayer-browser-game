import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'

function audit(t, hz, mismatch=false) {
  const dir=mkdtempSync(join(tmpdir(),'netplay-speed-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'rally.json')
  const rallies=[0,1].map(seat=>({
    submitted:31,visible:31,
    presentations:Array.from({length:31},(_,i)=>[i*1000/30,i,Math.round(i*hz/30)]),
    frames:[[0,0,18],[1000,hz,mismatch?seat:9]]
  }))
  writeFileSync(file,JSON.stringify({duration:1000,targetHz:60,rallies,responses:[{ms:50},{ms:65}]}))
  return spawnSync(process.execPath,['scripts/check-netplay-visual.mjs',file],{encoding:'utf8'})
}

test('30 display updates can present 60 simulation steps per second',t=>{
  const r=audit(t,60)
  assert.equal(r.status,0,r.stderr)
})
test('all presentations sampled still fails at 70 percent game speed',t=>{
  const r=audit(t,42)
  assert.equal(r.status,1)
  assert.match(r.stdout,/70.0/)
})
test('different images for the same logic frame fail',t=>{
  const r=audit(t,60,true)
  assert.equal(r.status,1)
  assert.match(r.stderr,/mismatch at 60/)
})
