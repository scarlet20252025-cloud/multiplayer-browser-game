import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { createTurnMatch } from '../server/turn-match.mjs'

function fixture(seats, onEnd) {
  let seed = 0
  return createTurnMatch({ seats, onEnd, nextSeed: () => ++seed, engine: {
    start: ({ roster, seed }) => ({ turn: roster[0].seat, state: { roster, seed, n: 0 } }),
    step({ state }, action) {
      if (action !== 'ok') return null
      return { turn: state.roster[++state.n]?.seat ?? null, state }
    },
    decide: () => 'ok',
    view: ({ n, seed }, seat) => ({ n, seed, privateSeat: seat })
  } })
}

for (const count of [1, 2, 3, 4, 5, 6]) {
  test('loopback turn match with ' + count + ' humans and unanimous restart', { timeout: 8000 }, async t => {
    const seats = Array.from({ length: count }, (_, i) => i)
    const match = fixture(seats)
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    const clients = []
    t.after(async () => {
      await match.close()
      for (const c of clients) c.terminate()
      server.close()
    })
    await once(server, 'listening')
    let next = 0
    server.on('connection', ws => match.attach(ws, next++))
    for (const id of seats) {
      const c = new WebSocket('ws://127.0.0.1:' + server.address().port)
      clients.push(c)
      c.on('message', raw => {
        const update = JSON.parse(raw)
        assert.equal(update.view.privateSeat, id)
        c.last = update
        c.emit('update')
      })
      await once(c, 'update')
    }
    async function wait(predicate) {
      await Promise.all(clients.map(async c => {
        while (!predicate(c.last)) await once(c, 'update')
      }))
    }
    await wait(p => p.phase === 'playing')
    const initial = clients[0].last.match
    for (const id of seats) {
      const c = clients[id]
      c.send(JSON.stringify({ type: 'action', action: 'ok', match: initial, revision: id }))
      await wait(p => p.revision >= id + 1)
    }
    await wait(p => p.phase === 'ended')
    for (const c of clients) {
      assert.equal(c.last.revision, Math.max(4, count))
      c.send(JSON.stringify({ type: 'rematch', match: initial, revision: c.last.revision }))
    }
    await wait(p => p.match !== initial)
    assert.equal(new Set(clients.map(c => c.last.match)).size, 1)
    for (const c of clients) {
      assert.equal(c.last.view.seed, 2)
      assert.equal(c.last.revision, 0)
      assert.deepEqual(c.last.votes, [])
    }
  })
}

test('unattached room expires once', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 })
  const events = []
  const match = fixture([0], code => events.push(code))
  t.mock.timers.tick(181000)
  assert.deepEqual(events, ['LOAD_TIMEOUT'])
  assert.equal(match.canAttach(0), false)
})
