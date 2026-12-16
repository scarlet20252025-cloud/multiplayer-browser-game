import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnSession, makeRoster } from '../server/turn-session.mjs'

// Counter fixture deliberately exercises repeated turns and private views.
function session() {
  return createTurnSession({ seats: [0, 3], engine: {
    start: () => ({ turn: 0, state: { n: 0, secret: 1 } }),
    view: ({ n }, seat) => ({ n, seat }),
    decide: () => 'advance',
    step({ state }, action) {
      state.n++
      if (action !== 'advance') return null
      return { turn: [0, 0, 1, 2, 3, null][state.n], state }
    }
  } })
}
const send = (s, seat, socket, action = 'advance') =>
  s.submit(seat, socket, { ...s.snapshot(seat), action })

test('one to six humans, sparse seats and no duplicate CPU seat', () => {
  for (let n = 1; n <= 6; n++) {
    const r = makeRoster([5, 2, 1, 4, 3, 0].slice(0, n))
    assert.equal(r.length, Math.max(n, 4))
    assert.equal(new Set(r.map(p => p.seat)).size, r.length)
    assert.equal(r.filter(p => !p.cpu).length, n)
  }
  for (const bad of [[], [0, 0], [6], [-1], [1.5]]) assert.throws(() => makeRoster(bad))
})

test('authoritative turn, rejected mutations, duplicate and cross-match packets, CPU, finish', () => {
  const s = session()
  const first = s.connect(0, 'a')
  assert.equal(send(s, 0, 'a'), false)
  assert.equal(s.connect(1, 'bot'), false)
  s.connect(3, 'b')
  assert.equal(send(s, 3, 'b'), false)
  assert.equal(send(s, 0, 'a', 'bad'), false)
  assert.deepEqual(s.snapshot(0).view, { n: 0, seat: 0 })
  assert.equal(s.submit(0, 'a', { ...session().snapshot(0), action: 'advance' }), false)
  assert.ok(send(s, 0, 'a'))
  assert.equal(s.submit(0, 'a', { ...first, action: 'advance' }), false)
  assert.ok(send(s, 0, 'a'))
  assert.ok(s.tick())
  s.disconnect(3, 'b')
  assert.equal(s.tick(), false)
  assert.deepEqual(s.connect(3, 'c').view, { n: 3, seat: 3 })
  assert.ok(s.tick())
  assert.ok(send(s, 3, 'c'))
  assert.equal(s.snapshot(0).phase, 'ended')
  assert.equal(s.tick(), false)
})

test('replaced socket cannot act or disconnect its successor, timeout is final', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const s = session()
  s.connect(0, 'a')
  s.connect(3, 'b')
  s.connect(0, 'c')
  s.disconnect(0, 'a')
  assert.equal(send(s, 0, 'a'), false)
  assert.ok(send(s, 0, 'c'))
  s.disconnect(3, 'b')
  t.mock.timers.tick(19999)
  assert.ok(s.connect(3, 'd'))
  s.disconnect(3, 'd')
  t.mock.timers.tick(20000)
  assert.equal(s.connect(3, 'e'), false)
  assert.ok(s.snapshot(0).timedOut)
})

test('loopback WebSocket clients converge after disconnect and resume', { timeout: 5000 }, async t => {
  const { WebSocket, WebSocketServer } = await import('ws')
  const { once } = await import('node:events')
  const s = session()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const clients = []
  t.after(() => {
    for (const c of clients) c.terminate()
    for (const c of server.clients) c.terminate()
    server.close()
  })
  await once(server, 'listening')
  const slots = [0, 3, 3]
  server.on('connection', socket => {
    const seat = slots.shift()
    s.connect(seat, socket)
    socket.on('close', () => s.disconnect(seat, socket))
    socket.on('message', bytes => {
      const packet = JSON.parse(bytes)
      const accepted = s.submit(seat, socket, packet)
      socket.send(JSON.stringify({ accepted, ...s.snapshot(seat) }))
    })
  })
  async function join() {
    const c = new WebSocket('ws://127.0.0.1:' + server.address().port)
    clients.push(c)
    await once(c, 'open')
    return c
  }
  async function request(c, packet = {}) {
    const reply = once(c, 'message')
    c.send(JSON.stringify(packet))
    return JSON.parse((await reply)[0])
  }
  const a = await join()
  const b = await join()
  const initial = await request(a)
  const advanced = await request(a, { ...initial, action: 'advance' })
  assert.equal(advanced.accepted, true)
  const closed = once([...server.clients][1], 'close')
  b.close()
  await closed
  const paused = await request(a, { ...advanced, action: 'advance' })
  assert.equal(paused.phase, 'waiting')
  assert.equal(paused.accepted, false)
  const replacement = await join()
  const restored = await request(replacement)
  assert.equal(restored.revision, advanced.revision)
  assert.equal(restored.view.n, 1)
  assert.equal(restored.phase, 'playing')
  assert.ok((await request(a, { ...advanced, action: 'advance' })).accepted)
  assert.equal((await request(replacement)).view.n, 2)
})
