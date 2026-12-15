// Offline audit of two synchronized, visually identical playfields.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const files = process.argv.slice(2)
assert(files.length, 'Pass one or more dual-seat visual JSON reports')
const times = []
let total = 0, pairs = 0
for (const file of files) {
  const { responses, rallies, duration, targetHz } = JSON.parse(readFileSync(file, 'utf8'))
  assert(responses?.length >= 2 && rallies?.length === 2, file)
  for (const { ms } of responses) {
    assert(Number.isFinite(ms) && ms >= 0, file + ' invalid response')
    times.push(ms)
  }
  const maps = rallies.map(({ submitted, visible, frames, presentations }, seat) => {
    const label = file + ' P' + (seat + 1)
    assert(Number.isSafeInteger(submitted) && submitted > 0, label + ' missing submission counters')
    assert.equal(visible, submitted, label + ' missed presentation samples')
    assert(frames.length >= 2 && frames.length <= visible, label + ' invalid motion sample')
    total += submitted
    const gaps = [frames[0][0]]
    const map = new Map()
    for (const [i, [ms, id, hash]] of frames.entries()) {
      assert(Number.isFinite(ms) && Number.isSafeInteger(id) && Number.isSafeInteger(hash), label)
      if (i) {
        const [prev, seq] = frames[i - 1]
        assert(ms >= prev && id > seq, label + ' nonmonotonic trace')
        gaps.push(ms - prev)
      }
      map.set(id, hash)
    }
    if (duration) gaps.push(duration - frames.at(-1)[0])
    gaps.sort((a, b) => a - b)
    if (targetHz) {
      const elapsed = presentations.at(-1)[0] - presentations[0][0]
      assert(presentations.every(p => Number.isSafeInteger(p[2])), label + ' missing logic IDs')
      assert(elapsed > 0 && elapsed >= duration * 0.9, label + ' insufficient motion coverage')
      const hz = (presentations.at(-1)[2] - presentations[0][2]) * 1000 / elapsed
      console.log(label, 'logic Hz', hz.toFixed(2), 'speed %', (100 * hz / targetHz).toFixed(1))
      if (Math.abs(hz / targetHz - 1) > 0.05) process.exitCode = 1
    } else console.warn(label + ' historical: no targetHz, speed unverified')
    console.log(label, 'changes', map.size, 'P95/max ms', gaps[Math.floor(gaps.length * .95)], gaps.at(-1))
    return map
  })
  let common = 0
  for (const [id, hash] of maps[0]) {
    if (!maps[1].has(id)) continue
    assert.equal(maps[1].get(id), hash, file + ' mismatch at ' + id)
    common++
  }
  assert(common, file + ' no comparable samples')
  pairs += common
  console.log('comparable', common, 'responses ms', responses.map(r => r.ms))
}
times.sort((a, b) => a - b)
const mid = times.length / 2
console.log({ total, pairs, medianMs: (times[Math.floor(mid)] + times[Math.ceil(mid) - 1]) / 2 })
