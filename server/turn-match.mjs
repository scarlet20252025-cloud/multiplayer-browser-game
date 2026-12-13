import { createTurnSession, makeRoster } from './turn-session.mjs'

// Call attach only after the lobby has authenticated the private seat token.
export function createTurnMatch({ seats, engine, settings, nextSeed, onEnd }) {
  const humans = makeRoster(seats).filter(p => !p.cpu).map(p => p.seat)
  const peers = new Map()
  const votes = new Set()
  const start = () => createTurnSession({ seats: humans, engine, settings, seed: nextSeed() })
  let game = start()
  let deadline = Date.now() + 180000
  let finished = false
  let ended = false
  let probe = Date.now()
  const canAttach = seat => !ended && humans.includes(seat)
  function send(ws, packet) {
    if (ws.readyState !== 1) return
    if (ws.bufferedAmount > 262144) return ws.terminate()
    ws.send(JSON.stringify(packet))
  }
  function close(reason, notify = true) {
    if (ended) return
    ended = true
    clearInterval(timer)
    for (const { ws } of peers.values()) ws.close(1000, reason)
    peers.clear()
    if (notify) onEnd?.(reason)
  }
  function broadcast() {
    for (const [seat, { ws }] of peers) {
      const view = game.snapshot(seat)
      if (view.timedOut) return close('RECONNECT_TIMEOUT')
      if (!finished && view.phase === 'ended') {
        finished = true
        deadline = Date.now() + 60000
      }
      send(ws, { type: 'state', seat, ...view, votes: [...votes] })
    }
  }
  function guard(fn) {
    try { fn() } catch (error) {
      console.error('turn match failed', error)
      close('ENGINE_ERROR')
    }
  }
  function receive(peer, raw, binary) {
    const { seat, ws } = peer
    if (ended || peers.get(seat) !== peer) return
    if (Date.now() - peer.since >= 1000) {
      peer.since = Date.now()
      peer.count = 0
    }
    if (binary || raw.length > 4096 || ++peer.count > 30) return ws.close(1008, 'Invalid traffic')
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return ws.close(1007, 'Invalid JSON') }
    if (msg?.type === 'action' && !finished && game.submit(seat, ws, msg)) return broadcast()
    if (msg?.type === 'rematch' && finished && peers.size === humans.length) {
      const { match, revision } = game.snapshot(seat)
      if (msg.match === match && msg.revision === revision) {
        votes.add(seat)
        if (votes.size === humans.length) {
          game = start()
          for (const [id, p] of peers) game.connect(id, p.ws)
          finished = false
          deadline = null
          votes.clear()
        }
        return broadcast()
      }
    }
    send(ws, { type: 'rejected', ...game.snapshot(seat) })
  }
  function update() {
    const now = Date.now()
    if (deadline !== null && now >= deadline) return close(finished ? 'RESULT_TIMEOUT' : 'LOAD_TIMEOUT')
    if (now - probe >= 10000) {
      probe = now
      for (const p of peers.values()) {
        if (!p.alive) p.ws.terminate()
        else { p.alive = false; p.ws.ping() }
      }
    }
    if (finished) return
    if (peers.size < humans.length) {
      if (game.timedOut()) close('RECONNECT_TIMEOUT')
    } else if (game.tick()) broadcast()
  }
  const timer = setInterval(() => guard(update), 250)
  timer.unref()
  return {
    canAttach,
    attach(ws, seat) {
      if (!canAttach(seat)) return ws.close(1008, 'Seat unavailable')
      const previous = peers.get(seat)
      if (previous?.ws === ws) return
      guard(() => {
        if (!game.connect(seat, ws)) return ws.close(1008, 'Expired')
        const peer = { seat, ws, alive: true, since: Date.now(), count: 0 }
        peers.set(seat, peer)
        previous?.ws.close(4000, 'Seat superseded')
        if (!finished && peers.size === humans.length) deadline = null
        ws.on('pong', () => { peer.alive = true })
        ws.on('error', () => ws.terminate())
        ws.on('message', (raw, binary) => guard(() => receive(peer, raw, binary)))
        ws.once('close', () => guard(() => {
          if (peers.get(seat) !== peer || ended) return
          peers.delete(seat)
          votes.delete(seat)
          game.disconnect(seat, ws)
          broadcast()
        }))
        broadcast()
      })
    },
    close: async () => close('SESSION_ENDED', false)
  }
}
