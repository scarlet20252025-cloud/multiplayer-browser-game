import { randomUUID } from 'node:crypto'

// The room authenticates seats. Only the server adapter supplies game transitions.
export function makeRoster(seats) {
  if (!Array.isArray(seats) || seats.length < 1 || seats.length > 6 ||
      new Set(seats).size !== seats.length ||
      !Array.from(seats).every(s => Number.isInteger(s) && s >= 0 && s < 6)) {
    throw new RangeError('invalid seats')
  }
  const roster = seats.map(seat => ({ seat, cpu: false }))
  for (let seat = 0; roster.length < 4; seat++) {
    if (!seats.includes(seat)) roster.push({ seat, cpu: true })
  }
  return roster
}

export function createTurnSession({ seats, engine, seed, settings }) {
  const roster = makeRoster(seats)
  const humans = roster.filter(p => !p.cpu).map(p => p.seat)
  const match = randomUUID()
  const online = new Map()
  let revision = 0
  let deadline = null
  let closed = false
  function validate(result) {
    if (!result || (result.turn !== null && !roster.some(p => p.seat === result.turn)) ||
        result.state === undefined) throw new Error('invalid engine result')
    return structuredClone(result)
  }
  let current = validate(engine.start(structuredClone({ roster, seed, settings })))
  function expire() {
    if (deadline !== null && Date.now() >= deadline) closed = true
    return closed
  }
  function snapshot(seat) {
    if (!humans.includes(seat)) throw new Error('invalid seat')
    const ended = expire() || current.turn === null
    return { match, revision, roster: structuredClone(roster), turn: current.turn,
      phase: ended ? 'ended' : online.size === humans.length ? 'playing' : 'waiting',
      disconnected: humans.filter(s => !online.has(s)),
      timedOut: closed, view: structuredClone(engine.view(structuredClone(current.state), seat)) }
  }
  function commit(action) {
    const next = engine.step(structuredClone(current), structuredClone(action))
    if (!next) return false
    current = validate(next)
    revision++
    return true
  }
  return {
    snapshot,
    timedOut: expire,
    connect(seat, socket) {
      if (!socket || !humans.includes(seat) || expire()) return false
      online.set(seat, socket)
      if (online.size === humans.length) deadline = null
      return snapshot(seat)
    },
    disconnect(seat, socket) {
      if (!online.has(seat) || online.get(seat) !== socket) return
      online.delete(seat)
      if (current.turn !== null) deadline ??= Date.now() + 20000
    },
    submit(seat, socket, packet) {
      if (!socket || online.get(seat) !== socket || !packet || packet.match !== match ||
          packet.revision !== revision || current.turn !== seat ||
          online.size !== humans.length || expire()) return false
      return commit(packet.action)
    },
    // One decision per scheduler tick. Never spin until the next human turn.
    tick() {
      if (expire() || online.size !== humans.length ||
          !roster.some(p => p.cpu && p.seat === current.turn)) return false
      return commit(engine.decide(structuredClone(current)))
    }
  }
}
