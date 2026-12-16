// PvZ co-op prototype · guest browser client.
// Loads only the original class/asset metadata (Cfunction/CPlants/CZombie), never
// runs the game loop. All game truth comes from the host's snapshots.
(function () {
  'use strict'
  const el = (id) => document.getElementById(id)
  const params = new URLSearchParams(location.search)
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || ''
  const seat = Number(params.get('seat') ?? '1')
  if (seat === 0) { location.replace('host.html' + location.search + location.hash); return }
  const names = (params.get('names') || '').split('|')
  const guestName = (names[1] || params.get('name') || '队友').slice(0, 24)

  const CLASSES = {}
  for (const k of Object.keys(window)) {
    try {
      const v = window[k]
      if (typeof v === 'function' && v.prototype && v.prototype.EName) CLASSES[v.prototype.EName] = v
    } catch {}
  }
  const protoOf = (e) => (CLASSES[e] ? CLASSES[e].prototype : null)

  const stage = el('stage'), stageWrap = el('stageWrap'), ground = el('ground')
  const plantsLayer = el('layer-plants'), zombiesLayer = el('layer-zombies')
  const mowersLayer = el('layer-mowers'), bulletsLayer = el('layer-bullets')
  const sunsLayer = el('layer-suns'), markersLayer = el('layer-markers')
  const overlay = el('overlay'), overlayText = el('overlayText')

  const state = {
    ws: null, open: false, hostOnline: false,
    snap: null, selectedCard: null, shovelMode: false,
    peerCursor: null, peerHover: null, hoverCell: null,
    notice: '', noticeUntil: 0, scale: 1, lastSnapAt: 0, ended: false,
  }
  let seq = 0
  window.__npCoopGuest = state

  const plantEls = new Map(), zombieEls = new Map(), sunEls = new Map()
  const mowerEls = new Map(), bulletEls = new Map()
  let ownGhost = null, peerGhost = null, peerCursorEl = null
  let cardButtons = new Map(), cardsSignature = ''

  function asset(p) {
    if (!p) return ''
    if (/^(?:https?:|data:|\/)/.test(p)) return p
    return p.replace(/^\.?\//, '')
  }
  function send(msg) {
    const ws = state.ws
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(msg)) } catch {} }
  }
  function notice(text) {
    state.notice = String(text || '').slice(0, 90)
    state.noticeUntil = Date.now() + 2500
    el('note').textContent = state.notice
  }

  // ---- geometry -----------------------------------------------------------
  function fit() {
    const availW = Math.max(240, Math.min(window.innerWidth - 16, 980))
    const availH = Math.max(180, window.innerHeight - 250)
    const s = Math.max(0.28, Math.min(availW / 900, availH / 600, 1.2))
    state.scale = s
    stage.style.transform = 'scale(' + s + ')'
    stageWrap.style.width = (900 * s) + 'px'
    stageWrap.style.height = (600 * s) + 'px'
  }
  window.addEventListener('resize', fit)

  const COL_STARTS = [140, 220, 295, 379, 460, 540, 625, 695, 775]
  function colAtX(x) {
    if (x < 140 || x >= 855) return -1
    let c = 1
    for (let i = 0; i < COL_STARTS.length; i++) if (x >= COL_STARTS[i]) c = i + 1
    return c
  }
  function rowAtY(y) {
    if (y < 86) return 0
    if (y < 181) return 1
    if (y < 281) return 2
    if (y < 386) return 3
    if (y < 476) return 4
    return 5
  }
  function stagePoint(ev) {
    const r = stage.getBoundingClientRect()
    return {x: (ev.clientX - r.left) * (900 / r.width), y: (ev.clientY - r.top) * (600 / r.height)}
  }
  function cellFromEvent(ev) {
    const s = state.snap
    if (!s || !s.cols || !s.rows) return null
    const p = stagePoint(ev)
    const c = colAtX(p.x), r = rowAtY(p.y)
    if (!(c >= 1 && c <= s.cols && r >= 0 && r < s.rows)) return null
    return {c, r}
  }
  function cellCenter(c, r) {
    const s = state.snap || {gridX: [], gridY: []}
    return {x: (s.gridX[c - 1] ?? (187 + (c - 1) * 80)), y: (s.gridY[r] ?? (75 + r * 100))}
  }

  // ---- mouse: send own cursor + hover; draw own ghost ---------------------
  let lastCursor = null, lastCursorAt = 0, lastHoverKey = '', lastHoverAt = 0
  function sendCursor(cell) {
    if (!state.open) return
    const key = cell ? cell.c + ',' + cell.r : ''
    const curKey = lastCursor ? lastCursor.c + ',' + lastCursor.r : ''
    if (key !== curKey || Date.now() - lastCursorAt >= 60) {
      send(cell ? {type: 'cursor', c: cell.c, r: cell.r, seq: ++seq} : {type: 'cursor', c: -1, r: -1, seq: ++seq})
      lastCursor = cell ? {c: cell.c, r: cell.r} : null
      lastCursorAt = Date.now()
    }
  }
  function hoverOk(e, cell) {
    const s = state.snap
    if (!s || !cell) return false
    if (s.sun < (protoOf(e)?.SunNum || 0)) return false
    const card = (s.guestCards || []).find(c => c.e === e)
    if (!card || card.cd > 0) return false
    return !(s.plants || []).some(p => p.r === cell.r && p.c === cell.c)
  }
  function sendHover(hv) {
    if (!state.open) return
    const key = hv ? (hv.e + ':' + hv.c + ',' + hv.r + ':' + (hv.ok ? 1 : 0)) : ''
    if (key !== lastHoverKey || Date.now() - lastHoverAt >= 1200) {
      if (hv) send({type: 'hover', t: hv.e, c: hv.c, r: hv.r, ok: hv.ok ? 1 : 0, seq: ++seq})
      else send({type: 'hover', t: -1, c: -1, r: -1, ok: 0, seq: ++seq})
      lastHoverKey = key; lastHoverAt = Date.now()
    }
  }
  function onMove(ev) {
    const s = state.snap
    const playing = s && s.phase === 'playing'
    const cell = playing ? cellFromEvent(ev) : null
    state.hoverCell = cell
    sendCursor(cell)
    if (cell && state.selectedCard && !state.shovelMode) {
      sendHover({e: state.selectedCard, c: cell.c, r: cell.r, ok: hoverOk(state.selectedCard, cell)})
    } else sendHover(null)
    drawMarkers()
  }
  stage.addEventListener('mousemove', onMove)
  stage.addEventListener('mouseleave', () => {
    state.hoverCell = null
    sendCursor(null); sendHover(null); drawMarkers()
  })
  stage.addEventListener('click', (ev) => {
    const s = state.snap
    state.lastClick = {hasSnap: !!s, phase: s && s.phase, shovelMode: state.shovelMode, target: ev.target && (ev.target.id || ev.target.className || ev.target.tagName)}
    if (!s || s.phase !== 'playing') return
    const cell = cellFromEvent(ev)
    if (!cell) return
    if (state.shovelMode) {
      send({type: 'shovel', row: cell.r, col: cell.c, seq: ++seq})
      state.shovelMode = false
      el('shovelBtn').classList.remove('active')
      return
    }
    if (state.selectedCard) {
      send({type: 'plant', e: state.selectedCard, row: cell.r, col: cell.c, seq: ++seq})
      state.selectedCard = null
      cardsSignature = '' // force card highlight refresh
      render()
    }
  })
  setInterval(() => {
    if (!state.open || !state.snap || state.snap.phase !== 'playing') return
    if (lastCursor && Date.now() - lastCursorAt >= 1000) sendCursor(lastCursor)
    if (lastHoverKey && Date.now() - lastHoverAt >= 1200) {
      const [e, cr, ok] = lastHoverKey.split(':')
      const [c, r] = cr.split(',').map(Number)
      send({type: 'hover', t: e, c, r, ok: ok === '1' ? 1 : 0, seq: ++seq})
      lastHoverAt = Date.now()
    }
  }, 500)

  // ---- element rendering --------------------------------------------------
  function renderGround(s) {
    if (s.bg && ground.dataset.bg !== s.bg) {
      ground.dataset.bg = s.bg
      ground.style.backgroundImage = 'url("' + asset(s.bg) + '")'
    }
    ground.style.left = (Number.isFinite(s.bgLeft) ? s.bgLeft : -115) + 'px'
  }
  function renderEntities(s) {
    renderGround(s)
    // Plants
    const plantSeen = new Set()
    for (const p of s.plants || []) {
      plantSeen.add(p.id)
      let img = plantEls.get(p.id)
      if (!img) {
        img = document.createElement('img'); img.draggable = false; img.dataset.e = p.e
        plantsLayer.appendChild(img); plantEls.set(p.id, img)
        const proto = protoOf(p.e)
        img.src = proto ? asset(proto.PicArr[proto.NormalGif] || proto.PicArr[1] || proto.PicArr[0]) : ''
      }
      img.style.left = p.x + 'px'
      img.style.top = p.y + 'px'
      img.style.zIndex = String(10 + Math.max(0, p.r) * 3)
    }
    for (const [k, n] of plantEls) if (!plantSeen.has(k)) { n.remove(); plantEls.delete(k) }

    // Zombies
    const zombieSeen = new Set()
    for (const z of s.zombies || []) {
      zombieSeen.add(z.id)
      let img = zombieEls.get(z.id)
      if (!img) {
        img = document.createElement('img'); img.draggable = false
        zombiesLayer.appendChild(img); zombieEls.set(z.id, img)
        const proto = protoOf(z.e)
        img.src = proto ? asset(proto.PicArr[proto.NormalGif] || proto.PicArr[1] || proto.PicArr[0]) : ''
      }
      img.style.left = z.x + 'px'
      img.style.top = z.y + 'px'
      img.style.zIndex = String(11 + Math.max(0, z.r) * 3)
    }
    for (const [k, n] of zombieEls) if (!zombieSeen.has(k)) { n.remove(); zombieEls.delete(k) }

    // Lawn mowers (host $P entries with oLawnCleaner/oCleaner)
    const mowerSeen = new Set()
    for (const m of s.mowers || []) {
      mowerSeen.add(m.id)
      let img = mowerEls.get(m.id)
      if (!img) {
        img = document.createElement('img'); img.draggable = false
        const proto = protoOf(m.e)
        img.src = proto ? asset(proto.PicArr[proto.StaticGif] || proto.PicArr[proto.NormalGif] || proto.PicArr[0]) : ''
        mowersLayer.appendChild(img); mowerEls.set(m.id, img)
      }
      img.style.left = m.x + 'px'
      img.style.top = m.y + 'px'
    }
    for (const [k, n] of mowerEls) if (!mowerSeen.has(k)) { n.remove(); mowerEls.delete(k) }

    // Projectiles (host per-plant BulletEle snapshots)
    const bulletSeen = new Set()
    for (const b of s.bullets || []) {
      bulletSeen.add(b.id)
      let img = bulletEls.get(b.id)
      if (!img) {
        img = document.createElement('img'); img.draggable = false
        bulletsLayer.appendChild(img); bulletEls.set(b.id, img)
      }
      if (img.dataset.src !== b.src) { img.dataset.src = b.src; img.src = asset(b.src) }
      img.style.left = b.x + 'px'
      img.style.top = b.y + 'px'
      img.style.zIndex = String(50 + (b.z || 0))
    }
    for (const [k, n] of bulletEls) if (!bulletSeen.has(k)) { n.remove(); bulletEls.delete(k) }

    // Suns
    const sunSeen = new Set()
    for (const sun of s.suns || []) {
      sunSeen.add(sun.id)
      let img = sunEls.get(sun.id)
      if (!img) {
        img = document.createElement('img'); img.draggable = false
        img.src = '/game/images/interface/Sun.gif'
        img.addEventListener('click', (ev) => { ev.stopPropagation(); send({type: 'sun', id: sun.id}) })
        sunsLayer.appendChild(img); sunEls.set(sun.id, img)
      }
      img.dataset.id = sun.id
      img.style.left = sun.x + 'px'
      img.style.top = sun.y + 'px'
      const size = sun.n === 25 ? 78 : sun.n === 15 ? 46 : 100
      img.style.width = size + 'px'; img.style.height = size + 'px'
    }
    for (const [k, n] of sunEls) if (!sunSeen.has(k)) { n.remove(); sunEls.delete(k) }
  }

  function makeGhost(cls, ok) {
    const img = document.createElement('img')
    img.className = 'ghost'
    img.draggable = false
    img.style.outlineColor = ok ? '#7dff7a' : '#ff8a7a'
    return img
  }
  function placeGhost(node, e, cell, ok) {
    const proto = protoOf(e)
    if (!proto || !proto.PicArr || !cell) { node.style.display = 'none'; return }
    const src = asset(proto.PicArr[proto.StaticGif] || proto.PicArr[proto.NormalGif] || proto.PicArr[0])
    if (node.dataset.src !== src) { node.dataset.src = src; node.src = src; node.style.width = (proto.width || '') + 'px' }
    const center = cellCenter(cell.c, cell.r)
    const dx = typeof proto.GetDX === 'function' ? proto.GetDX() : -(proto.width || 0) / 2
    const dy = typeof proto.GetDY === 'function' ? proto.GetDY(cell.r, cell.c, []) : -15
    node.style.display = 'block'
    node.style.left = (center.x + dx) + 'px'
    node.style.top = (center.y - (proto.height || 0) + dy) + 'px'
    node.style.outlineColor = ok ? '#7dff7a' : '#ff8a7a'
  }

  function drawMarkers() {
    if (!document.getElementById('npOwnGhost')) {
      const own = makeGhost(null, true); own.id = 'npOwnGhost'; own.style.display = 'none'
      markersLayer.appendChild(own); ownGhost = own
      const ghost = makeGhost(null, true); ghost.id = 'npPeerGhost'; ghost.style.display = 'none'
      markersLayer.appendChild(ghost); peerGhost = ghost
      peerCursorEl = document.createElement('div')
      peerCursorEl.className = 'cursorTag'; peerCursorEl.id = 'npPeerCursor'; peerCursorEl.style.display = 'none'
      peerCursorEl.style.color = '#8fe0ff'
      peerCursorEl.innerHTML = '<span class="arrow">▼</span><span class="tag"></span>'
      markersLayer.appendChild(peerCursorEl)
    }
    const s = state.snap
    if (!s || s.phase !== 'playing') {
      ownGhost.style.display = 'none'; peerGhost.style.display = 'none'; peerCursorEl.style.display = 'none'
      return
    }
    const now = Date.now()
    // Own ghost
    if (state.selectedCard && !state.shovelMode && state.hoverCell) {
      placeGhost(ownGhost, state.selectedCard, state.hoverCell, hoverOk(state.selectedCard, state.hoverCell))
    } else ownGhost.style.display = 'none'
    // Host's hover ghost
    const ph = state.peerHover
    if (ph && ph.t && now - ph.at < 3500 && ph.c >= 1 && ph.c <= s.cols && ph.r >= 0 && ph.r < s.rows) {
      placeGhost(peerGhost, ph.t, {c: ph.c, r: ph.r}, ph.ok)
    } else peerGhost.style.display = 'none'
    // Host's cursor
    const pc = state.peerCursor
    if (pc && now - pc.at < 3000 && pc.c >= 1 && pc.c <= s.cols && pc.r >= 0 && pc.r < s.rows) {
      const center = cellCenter(pc.c, pc.r)
      peerCursorEl.style.display = 'block'
      peerCursorEl.style.left = center.x + 'px'
      peerCursorEl.style.top = (center.y - 8) + 'px'
      peerCursorEl.querySelector('.tag').textContent = s.hostName || '房主'
    } else peerCursorEl.style.display = 'none'
  }

  // ---- cards / HUD --------------------------------------------------------
  function cardProto(e) { return protoOf(e) }
  function rebuildCards() {
    const cards = el('cards')
    cards.innerHTML = ''
    cardButtons = new Map()
  }
  function syncCards(s) {
    const mode = s.phase === 'select' ? 'select' : s.phase === 'playing' || s.phase === 'win' || s.phase === 'lose' ? 'play' : 'none'
    let keys = []
    if (mode === 'select') keys = s.pool || []
    else if (mode === 'play') keys = (s.guestCards || []).map(c => c.e)
    const sig = mode + '|' + keys.join(',')
    if (sig !== cardsSignature) {
      cardsSignature = sig
      rebuildCards()
      for (const e of keys) {
        const proto = cardProto(e)
        const btn = document.createElement('button')
        btn.type = 'button'; btn.className = 'card'; btn.dataset.e = e
        btn.innerHTML = '<img alt=""><span class="nm"></span><span class="cost"></span><span class="cd"></span>'
        if (proto) {
          btn.querySelector('img').src = asset(proto.PicArr?.[proto.CardGif] || proto.PicArr?.[0] || proto.PicArr?.[1] || '')
          btn.querySelector('.nm').textContent = proto.CName || e
          btn.querySelector('.cost').textContent = '☀ ' + (proto.SunNum ?? '')
        } else btn.querySelector('.nm').textContent = e
        btn.addEventListener('click', () => {
          const snap = state.snap
          if (!snap) return
          if (snap.phase === 'select') {
            if (snap.guestReady) { notice('已准备，先点“已准备”取消'); return }
            send({type: 'select', e})
          } else if (snap.phase === 'playing') {
            state.selectedCard = state.selectedCard === e ? null : e
            state.shovelMode = false
            el('shovelBtn').classList.remove('active')
            render()
          }
        })
        el('cards').appendChild(btn)
        cardButtons.set(e, btn)
      }
    }
    for (const e of keys) {
      const btn = cardButtons.get(e); if (!btn) continue
      const cdNode = btn.querySelector('.cd')
      if (mode === 'select') {
        const picked = (s.guestSel || []).includes(e)
        const taken = (s.hostSel || []).includes(e)
        btn.classList.toggle('picked', picked)
        btn.classList.toggle('taken', taken && !picked)
        btn.disabled = (taken && !picked) || !!s.guestReady
        btn.title = taken && !picked ? '房主已选这张卡' : ''
        cdNode.textContent = taken && !picked ? '房主已选' : (picked ? '已选' : '')
      } else {
        const card = (s.guestCards || []).find(c => c.e === e) || {}
        const cost = cardProto(e)?.SunNum || 0
        const cd = card.cd || 0
        const can = cd <= 0 && s.sun >= cost
        btn.disabled = !can || s.phase !== 'playing'
        btn.classList.toggle('sel', state.selectedCard === e)
        cdNode.textContent = cd > 0 ? ('冷却 ' + cd + 's') : ''
      }
    }
  }
  function renderHud(s) {
    el('levelName').textContent = s.title ? (s.title + (s.level ? ' · 关卡 ' + s.level : '')) : (s.level ? '关卡 ' + s.level : '等待房主进入关卡…')
    const playing = s.phase === 'playing' || s.phase === 'win' || s.phase === 'lose'
    el('sunWrap').hidden = !playing
    el('sunNum').textContent = String(s.sun ?? 0)
    const waveEl = el('waveWrap')
    if (playing && s.flags) {
      waveEl.hidden = false
      waveEl.textContent = '第 ' + Math.min(s.flags.cur || 0, s.flags.num || 0) + ' / ' + (s.flags.num || 0) + ' 波'
    } else waveEl.hidden = true
    const readyBtn = el('readyBtn')
    if (s.phase === 'select') {
      readyBtn.hidden = false
      readyBtn.textContent = s.guestReady ? '已准备（点击取消）' : '准备'
      readyBtn.disabled = !s.guestReady && (s.guestSel || []).length === 0
    } else readyBtn.hidden = true
    el('shovelBtn').hidden = s.phase !== 'playing'
    el('shovelBtn').classList.toggle('active', state.shovelMode)
    let status = ''
    if (state.ended) status = '对局已结束'
    else if (!state.open) status = '连接已断开，正在重连…'
    else if (!s) status = '等待房主开始…'
    else if (!state.hostOnline) status = '房主不在线'
    else if (s.phase === 'select') status = '选卡：你已选 ' + (s.guestSel || []).length + ' 张' + (s.guestReady ? '（已准备）' : '') + ' · 房主已选 ' + (s.hostSel || []).length + ' 张'
    else if (s.phase === 'playing') status = '对局中：点击卡片，再点草地种植' + (s.guestCards.length ? '' : '（你本局未选卡，只能观战）')
    else if (s.phase === 'win') status = '合作通关！'
    else if (s.phase === 'lose') status = '挑战失败'
    else status = '等待房主进入关卡…'
    el('status').textContent = status
    el('note').textContent = Date.now() < state.noticeUntil ? state.notice : ''
  }
  function renderOverlay(s) {
    let text = null
    if (state.ended) text = '对局已结束，请返回大厅'
    else if (!state.open) text = '连接已断开，正在重连…'
    else if (!s) text = '已连接，正在等待房主进入关卡…'
    else if (!state.hostOnline) text = '房主不在线，请稍候…'
    else if (s.phase === 'idle' || s.phase === 'loading') text = '等待房主进入关卡…\n（进入后这里会显示选卡界面）'
    else if (s.phase === 'win') text = '合作通关！\n等待房主选择下一关'
    else if (s.phase === 'lose') text = '挑战失败…\n等待房主重新开始'
    overlay.hidden = !text
    if (text) overlayText.textContent = text
  }
  function render() {
    const s = state.snap
    if (s) {
      renderEntities(s)
      syncCards(s)
      renderHud(s)
    }
    drawMarkers()
    renderOverlay(s)
  }

  // ---- websocket ----------------------------------------------------------
  function onMessage(m) {
    if (!m || typeof m !== 'object') return
    if (m.type === 'ended') {
      state.ended = true; state.open = false; state.hostOnline = false
      notice('对局已结束'); render()
      return
    }
    if (m.type === 'welcome') {
      if (m.guestName) state.guestName = m.guestName
      return
    }
    if (m.type === 'state') {
      state.snap = m
      state.lastSnapAt = Date.now()
      if (m.phase !== 'playing') { state.selectedCard = null; state.shovelMode = false }
      if (!Array.isArray(m.plants)) m.plants = []
      if (!Array.isArray(m.zombies)) m.zombies = []
      if (!Array.isArray(m.suns)) m.suns = []
      if (!Array.isArray(m.mowers)) m.mowers = []
      if (!Array.isArray(m.bullets)) m.bullets = []
      if (!Array.isArray(m.pool)) m.pool = []
      if (!Array.isArray(m.guestSel)) m.guestSel = []
      if (!Array.isArray(m.hostSel)) m.hostSel = []
      if (!Array.isArray(m.guestCards)) m.guestCards = []
      render()
    } else if (m.type === 'presence') {
      state.hostOnline = !!m.host
      render()
    } else if (m.type === 'notice') {
      notice(m.text)
    } else if (m.type === 'cursor') {
      if (Number.isInteger(m.c) && Number.isInteger(m.r)) state.peerCursor = {c: m.c, r: m.r, at: Date.now()}
      drawMarkers()
    } else if (m.type === 'hover') {
      state.peerHover = {t: typeof m.t === 'string' ? m.t : '', c: m.c | 0, r: m.r | 0, ok: !!m.ok, at: Date.now()}
      drawMarkers()
    }
  }
  function connect() {
    if (state.ended) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(proto + '://' + location.host + '/pvz-coop?token=' + encodeURIComponent(token))
    state.ws = ws
    ws.onopen = () => {
      state.open = true
      renderOverlay(state.snap)
    }
    ws.onclose = () => {
      if (state.ws !== ws) return
      state.open = false; state.hostOnline = false
      renderOverlay(state.snap)
      if (!state.ended) setTimeout(connect, 1200)
    }
    ws.onerror = () => {}
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(String(ev.data)) } catch { return } onMessage(m) }
  }

  el('readyBtn').addEventListener('click', () => {
    const s = state.snap
    if (!s || s.phase !== 'select') return
    if (!s.guestReady && (s.guestSel || []).length === 0) { notice('先选择至少一张卡片'); return }
    send({type: 'ready', ready: !s.guestReady})
  })
  el('shovelBtn').addEventListener('click', () => {
    if (state.snap?.phase !== 'playing') return
    state.shovelMode = !state.shovelMode
    state.selectedCard = null
    el('shovelBtn').classList.toggle('active', state.shovelMode)
    render()
  })

  el('backBtn').addEventListener('click', () => {
    try { send({type: 'leave'}) } catch {}
    history.back()
  })

  fit()
  render()
  connect()
})()
