// Standalone prototype server for the PvZ co-op bridge.
// One process = one room: one Windows/Edge host page and one browser guest.
// The lobby integration (server/pvz-match.mjs) will reuse the same message shapes.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {WebSocketServer} from 'ws'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, '../..')
const DEFAULT_GAME_DIR = path.join(REPO_ROOT, 'local', 'pvz-coop', 'game')

const MIME = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.png':'image/png', '.gif':'image/gif', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.webp':'image/webp', '.svg':'image/svg+xml', '.ico':'image/x-icon',
  '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.wav':'audio/wav', '.woff':'font/woff',
}

function safeJoin(base, rel) {
  const resolved = path.resolve(base, '.' + path.sep + rel.replace(/^\/+/, '').replace(/\\/g, '/'))
  return resolved === base || resolved.startsWith(base + path.sep) ? resolved : null
}

function sendJson(ws, value) {
  if (ws && ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) {
    try { ws.send(JSON.stringify(value)) } catch {}
  }
}

export async function launch({webPort = 0, host = '127.0.0.1', gameDir = DEFAULT_GAME_DIR} = {}) {
  const gameRoot = path.resolve(gameDir)
  const seats = {host: null, guest: null}
  const wss = new WebSocketServer({noServer: true, maxPayload: 64 * 1024})

  function presence() {
    return {
      type: 'presence',
      host: Boolean(seats.host?.ws?.readyState === 1),
      guest: Boolean(seats.guest?.ws?.readyState === 1),
      hostName: seats.host?.name || '房主',
      guestName: seats.guest?.name || '队友',
    }
  }
  function broadcastPresence() {
    for (const role of ['host', 'guest']) {
      const seat = seats[role]
      if (seat?.ws?.readyState === 1) sendJson(seat.ws, presence())
    }
  }

  const server = http.createServer((req, res) => {
    let url
    try { url = new URL(req.url, 'http://localhost') } catch { return res.writeHead(400).end() }
    if (url.pathname === '/healthz') {
      res.writeHead(200, {'Content-Type': MIME['.json'], 'Cache-Control': 'no-store'})
      return res.end(JSON.stringify({ok: true, host: presence().host, guest: presence().guest}))
    }
    let file = null
    if (url.pathname === '/' || url.pathname === '/guest' || url.pathname === '/guest.html') {
      file = path.join(HERE, 'guest.html')
    } else if (url.pathname.startsWith('/netplay/')) {
      file = safeJoin(HERE, url.pathname.slice('/netplay/'.length))
    } else if (url.pathname.startsWith('/game/')) {
      const rel = url.pathname.slice('/game/'.length)
      file = safeJoin(gameRoot, rel === '' ? 'index.html' : rel)
    } else if (url.pathname === '/favicon.ico') {
      return res.writeHead(204).end()
    }
    if (!file) return res.writeHead(404).end()
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return res.writeHead(404).end()
      const ext = path.extname(file).toLowerCase()
      if (url.pathname === '/game/' || url.pathname === '/game/index.html') {
        // Inject the host bridge script into the private game page.
        let html
        try { html = fs.readFileSync(file, 'utf8') } catch { return res.writeHead(500).end() }
        const tag = '<script src="/netplay/host.js"></script>'
        html = html.includes('</body>') ? html.replace('</body>', tag + '\n</body>') : html + tag
        res.writeHead(200, {'Content-Type': MIME['.html'], 'Cache-Control': 'no-store'})
        return res.end(html)
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': ext === '.js' || ext === '.css' || ext === '.html' ? 'no-store' : 'public, max-age=300',
      })
      fs.createReadStream(file).pipe(res)
    })
  })

  server.on('upgrade', (req, socket, head) => {
    let url
    try { url = new URL(req.url, 'http://localhost') } catch { return socket.destroy() }
    if (url.pathname !== '/ws') return socket.destroy()
    const role = url.searchParams.get('role')
    if (role !== 'host' && role !== 'guest') return socket.destroy()
    const id = (url.searchParams.get('id') || randomUUID()).slice(0, 64)
    const current = seats[role]
    if (current?.ws?.readyState === 1 && current.id !== id) {
      // One seat is occupied by another live tab. Reset it only after the
      // operator restarts the prototype; do not steal someone else's seat.
      return socket.destroy()
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const old = seats[role]
      if (old?.ws && old.ws !== ws) { try { old.ws.close(4001, 'replaced') } catch {} }
      seats[role] = {...old, id, ws, name: old?.name || (role === 'host' ? '房主' : '队友')}
      let count = 0, windowAt = Date.now()
      ws.on('message', (raw) => {
        if (seats[role]?.ws !== ws) return
        const now = Date.now()
        if (now - windowAt >= 1000) { windowAt = now; count = 0 }
        const limit = role === 'host' ? 90 : 50
        if (++count > limit) { try { ws.close(1008, 'rate') } catch {}; return }
        let msg
        try { msg = JSON.parse(String(raw)) } catch { return }
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return
        if (msg.type === 'hello') {
          const nm = typeof msg.name === 'string' ? Array.from(msg.name.trim()).slice(0, 24).join('') : ''
          if (nm) seats[role].name = nm
          broadcastPresence()
          return
        }
        const other = role === 'host' ? 'guest' : 'host'
        const peer = seats[other]
        if (peer?.ws?.readyState === 1) {
          const out = JSON.stringify(msg)
          if (out.length <= 60 * 1024) {
            try { peer.ws.send(out) } catch {}
          }
        }
      })
      ws.on('close', () => {
        if (seats[role]?.ws !== ws) return
        seats[role].ws = null
        broadcastPresence()
      })
      ws.on('error', () => { try { ws.terminate() } catch {} })
      sendJson(ws, presence())
      broadcastPresence()
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(webPort, host, () => resolve())
  })
  const port = server.address().port
  const origin = `http://${host}:${port}`
  return {
    port,
    origin,
    hostUrl: origin + '/game/index.html',
    guestUrl: origin + '/guest',
    close() {
      for (const role of ['host', 'guest']) {
        try { seats[role]?.ws?.close(1001) } catch {}
      }
      try { wss.close() } catch {}
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 17842)
  const host = process.env.HOST || '127.0.0.1'
  const lab = await launch({webPort: port, host})
  console.log(`PvZ co-op prototype`)
  console.log(`  host  (房主，网页里会注入 host.js): ${lab.hostUrl}`)
  console.log(`  guest (浏览器队友):                ${lab.guestUrl}`)
  console.log(`  health: ${lab.origin}/healthz`)
}
