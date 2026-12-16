// PvZ co-op prototype · host bridge (injected into the private game page by server.mjs).
// The host browser runs the original JS game as the authoritative simulation; the guest
// renders snapshots and sends intents (select/ready/plant/shovel/sun/cursor/hover).
(function () {
  'use strict'
  if (window.__pvzNetHost) return
  window.__pvzNetHost = true

  const params = new URLSearchParams(location.search)
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || ''
  const names = (params.get('names') || '').split('|')
  const LEVEL = Number(params.get('level') || 0)
  const MAX_CARDS = 10
  const HOST_NAME = (names[0] || '房主').slice(0, 24)
  const ORIG_LETS_GO = window.LetsGO

  const state = {
    ws: null, open: false, peerOnline: false,
    hostName: HOST_NAME, guestName: (names[1] || '队友').slice(0, 24),
    phase: 'idle', level: 0, hostReady: false, guestReady: false,
    guestSel: new Set(), guestCards: [], started: false,
    peerCursor: null, peerHover: null,
    notice: '', noticeUntil: 0,
    autoStarted: false, ended: false,
  }
  window.__npCoopHost = state
  let cursorSeq = 0, hoverSeq = 0
  let lastCursor = null, lastCursorAt = 0, lastHoverKey = '', lastHoverAt = 0

  const send = (msg) => {
    if (state.ws && state.ws.readyState === 1 && state.ws.bufferedAmount < 256 * 1024) {
      try { state.ws.send(JSON.stringify(msg)) } catch {}
    }
  }
  function notify(text) {
    state.notice = String(text || '').slice(0, 80)
    state.noticeUntil = Date.now() + 2500
    updateBar()
    send({type: 'notice', text: state.notice})
  }
  function publish() {
    if (!state.open) return
    const snap = snapshot()
    if (snap) send(snap)
    updateBar()
  }
  let publishScheduled = false
  function publishSoon() {
    if (publishScheduled) return
    publishScheduled = true
    setTimeout(() => { publishScheduled = false; publish() }, 0)
  }

  // ---- game state readers -------------------------------------------------
  // InheritO() classes do not set prototype.constructor to the leaf class, so
  // walk the prototype chain for the leaf EName instead of using .constructor.
  function enameOf(obj) {
    try {
      let p = Object.getPrototypeOf(obj)
      while (p && p !== Object.prototype) {
        if (typeof p.EName === 'string') return p.EName
        p = Object.getPrototypeOf(p)
      }
    } catch {}
    return ''
  }
  function slotArray(row, col) {
    const out = []
    for (let k = 0; k < 4; k++) out.push(window.oGd && oGd.$ ? oGd.$[row + '_' + col + '_' + k] : undefined)
    return out
  }
  function readPlants() {
    const out = []
    if (typeof $P === 'undefined' || !$P) return out
    for (const k in $P) {
      const q = $P[k]
      if (!q || typeof q !== 'object' || q.R === undefined) continue
      const en = enameOf(q)
      if (!en) continue
      if (q.C < 1 || q.C > oS.C || q.R < 0 || q.R >= oS.R) continue
      out.push({id: String(q.id || k), e: en, r: q.R, c: q.C,
        x: Math.round(q.pixelLeft || 0), y: Math.round(q.pixelTop || 0),
        hp: Math.max(0, Math.round(q.HP || 0))})
    }
    return out
  }
  function readZombies() {
    const out = []
    if (typeof $Z === 'undefined' || !$Z) return out
    for (const k in $Z) {
      const z = $Z[k]
      if (!z || typeof z !== 'object' || z.R === undefined) continue
      const en = enameOf(z)
      if (!en) continue
      out.push({id: String(z.id || k), e: en, r: z.R,
        x: Math.round(z.X || 0), y: Math.round(z.pixelTop || 0),
        hp: Math.max(0, Math.round(z.HP || 0))})
    }
    return out
  }
  function readMowers() {
    const out = []
    if (typeof $P === 'undefined' || !$P) return out
    for (const k in $P) {
      const q = $P[k]
      if (!q || typeof q !== 'object' || q.R === undefined) continue
      const en = enameOf(q)
      if (!en || (en !== 'oLawnCleaner' && en !== 'oCleaner')) continue
      out.push({id: String(q.id || k), e: en, r: q.R, c: q.C,
        x: Math.round(q.pixelLeft || 0), y: Math.round(q.pixelTop || 0)})
    }
    return out
  }
  // Projectile images are per-plant DOM elements (BulletEle); read the ones the
  // game currently shows. Good enough for a visual mirror, not a second simulation.
  function readBullets() {
    const out = []
    if (typeof $P === 'undefined' || !$P) return out
    for (const k in $P) {
      const p = $P[k]
      if (!p || typeof p !== 'object') continue
      const b = p.BulletEle
      if (!b || b.nodeType !== 1) continue
      if (b.style.visibility === 'hidden' || b.style.display === 'none') continue
      const x = parseFloat(b.style.left), y = parseFloat(b.style.top)
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      const src = b.getAttribute('src') || ''
      if (!src) continue
      out.push({id: String(p.id || k) + ':b', x: Math.round(x), y: Math.round(y), src, z: Math.round(Number(b.style.zIndex) || 0)})
    }
    return out
  }
  function readSuns() {
    const out = []
    if (typeof ArSun === 'undefined' || !ArSun) return out
    for (const id in ArSun) {
      const s = ArSun[id]
      if (!s || !s.C) continue
      const el = document.getElementById(id)
      if (!el) continue
      const x = parseFloat(el.style.left), y = parseFloat(el.style.top)
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      out.push({id, x: Math.round(x), y: Math.round(y), n: s.N})
    }
    return out
  }
  function hostSelected() {
    if (typeof ArPCard === 'undefined' || !ArPCard) return []
    return Object.keys(ArPCard).filter(k => ArPCard[k] && ArPCard[k].Select)
  }
  function snapshot() {
    if (!window.oS) return null
    const s = oS
    const base = {type: 'state', v: 1, phase: state.phase, level: s.Lvl || state.level, title: s.LevelName || '',
      rows: s.R || 0, cols: s.C || 0, sun: s.SunNum | 0,
      hostReady: state.hostReady, guestReady: state.guestReady, maxCards: MAX_CARDS,
      gridX: [], gridY: [], bg: s.backgroundImage || '', bgLeft: -115,
      hostName: state.hostName, guestName: state.guestName,
      pool: [], hostSel: [], guestSel: [], hostCards: [], guestCards: [],
      plants: [], zombies: [], suns: [], mowers: [], bullets: [], flags: null}
    try {
      for (let c = 1; c <= s.C; c++) base.gridX.push(GetX(c))
      for (let r = 0; r < s.R; r++) base.gridY.push(GetY(r))
    } catch {}
    if (state.phase === 'select') {
      base.pool = Object.keys(ArPCard || {}).filter(k => ArPCard[k] && ArPCard[k].PName && ArPCard[k].PName.prototype.CanSelect !== 0)
      base.hostSel = hostSelected()
      base.guestSel = [...state.guestSel]
    }
    if (state.phase === 'playing' || state.phase === 'win' || state.phase === 'lose') {
      base.hostCards = (window.ArCard || []).map(c => ({e: c.PName.prototype.EName, ready: !!c.CDReady}))
      base.guestCards = state.guestCards.map(c => ({e: c.e, ready: Date.now() >= c.readyAt,
        cd: Math.max(0, Math.ceil((c.readyAt - Date.now()) / 1000))}))
      base.plants = readPlants()
      base.zombies = readZombies()
      base.suns = readSuns()
      base.mowers = readMowers()
      base.bullets = readBullets()
      try { base.flags = {num: oP.FlagNum | 0, cur: oP.FlagZombies | 0, remain: oP.NumZombies | 0} } catch {}
    }
    return base
  }

  // ---- level / select / start --------------------------------------------
  function startLevel(n) {
    const level = Number(n)
    if (!Number.isInteger(level)) return
    state.level = level
    state.phase = 'loading'
    state.hostReady = false
    state.guestReady = false
    state.started = false
    state.guestSel.clear()
    state.guestCards = []
    state.peerCursor = null
    state.peerHover = null
    hideOverlayElements()
    try { SelectModal(level) } catch (e) { state.lastError = String((e && e.stack) || e); notify('进入关卡失败: ' + (e && e.message || e)) }
    publish()
  }

  function wrapFlagToEnd() {
    try {
      if (typeof oP.FlagToEnd === 'function' && !oP.FlagToEnd.__npWrapped) {
        const orig = oP.FlagToEnd
        const wrapped = function () {
          if (state.phase === 'playing') { state.phase = 'win'; publish() }
          return orig.apply(this, arguments)
        }
        wrapped.__npWrapped = true
        oP.FlagToEnd = wrapped
      }
    } catch {}
  }

  function startGame() {
    if (state.started) return
    state.started = true
    try {
      state.guestCards = [...state.guestSel].map(e => {
        const PName = ArPCard[e] && ArPCard[e].PName
        const cool = Number(PName && PName.prototype && PName.prototype.coolTime) || 0
        const initial = (cool === 0 || cool === 7.5) ? 0 : (cool === 30 ? 20000 : 35000)
        return {e, PName, coolTime: cool, readyAt: Date.now() + initial}
      })
    } catch { state.guestCards = [] }
    state.phase = 'playing'
    publish()
    try {
      if (typeof oS.ScrollBack === 'function' && typeof ORIG_LETS_GO === 'function') oS.ScrollBack(ORIG_LETS_GO)
      else if (typeof ORIG_LETS_GO === 'function') ORIG_LETS_GO()
    } catch (e) { notify('开始关卡失败: ' + (e && e.message || e)) }
  }

  function hostReadyClick() {
    if (state.phase !== 'select') return
    if (!state.hostReady) {
      if (hostSelected().length === 0) { notify('先选择至少一张植物卡'); return }
      state.hostReady = true
      publish()
      if (state.guestReady) startGame()
    } else {
      state.hostReady = false
      publish()
    }
    updateBar()
  }

  function guestSelect(e) {
    if (state.phase !== 'select') return
    if (state.guestReady) { notify('已准备，请先取消准备'); return }
    const card = ArPCard && ArPCard[e]
    if (!card || !card.PName || card.PName.prototype.CanSelect === 0) return
    if (state.guestSel.has(e)) {
      state.guestSel.delete(e)
    } else {
      if (card.Select) { notify('房主已选这张卡'); return }
      if (state.guestSel.size >= MAX_CARDS) { notify('最多选择 ' + MAX_CARDS + ' 张卡'); return }
      state.guestSel.add(e)
    }
    publish()
  }

  function guestReady(ready) {
    if (state.phase !== 'select') return
    if (ready && state.guestSel.size === 0) { notify('请先选择至少一张植物卡'); publish(); return }
    state.guestReady = !!ready
    publish()
    if (state.guestReady && state.hostReady) startGame()
  }

  function handleGuestPlant(m) {
    if (state.phase !== 'playing') return notify('对局尚未开始')
    const card = state.guestCards.find(c => c.e === m.e)
    if (!card) return notify('这张卡不在你的卡组里')
    if (Date.now() < card.readyAt) return notify('卡牌还在冷却')
    const row = m.row | 0, col = m.col | 0
    if (row < 0 || row >= oS.R || col < 1 || col > oS.C) return notify('位置无效')
    const proto = card.PName.prototype
    if (oS.SunNum < proto.SunNum) return notify('阳光不足')
    const slots = slotArray(row, col)
    let can = false
    try { can = !!proto.CanGrow(slots, row, col) } catch {}
    if (!can) return notify('这里不能种植')
    const PName = card.PName
    ;(new PName()).Birth(GetX(col), GetY(row), row, col, slots)
    oS.SunNum -= proto.SunNum
    try { if (window.ESSunNum) ESSunNum.innerHTML = oS.SunNum } catch {}
    if (card.coolTime) card.readyAt = Date.now() + card.coolTime * 1000
    try { if (typeof MonitorCard === 'function') MonitorCard() } catch {}
    publish()
  }
  function handleGuestShovel(m) {
    if (state.phase !== 'playing') return
    const row = m.row | 0, col = m.col | 0
    if (row < 0 || row >= oS.R || col < 1 || col > oS.C) return
    const slots = slotArray(row, col)
    const plant = slots[1] || slots[2] || slots[3] || slots[0]
    state.lastShovel = {row, col, slots: slots.map(Boolean), plant: plant ? enameOf(plant) : ''}
    if (!plant) return notify('这里没有植物')
    try { ShovelPlant([slots, plant]) } catch (e) { notify('铲除失败') }
    publish()
  }
  function handleGuestSun(m) {
    if (state.phase !== 'playing') return
    const s = ArSun && ArSun[m.id]
    if (!s || !s.C) return
    try { ClickSun(m.id) } catch {}
    publish()
  }

  // ---- websocket ----------------------------------------------------------
  function onMessage(m) {
    if (!m || typeof m !== 'object') return
    switch (m.type) {
      case 'welcome':
        if (m.seat !== 0) { notify('这个席位不是房主'); }
        break
      case 'ended':
        state.ended = true
        notify('对局已结束')
        hideOverlayElements()
        updateBar(); break
      case 'presence':
        state.peerOnline = !!m.guest
        if (typeof m.hostName === 'string' && m.hostName) state.hostName = m.hostName.slice(0, 24)
        state.guestName = typeof m.guestName === 'string' && m.guestName ? m.guestName : '队友'
        updateBar(); break
      case 'select': guestSelect(String(m.e || '')); break
      case 'ready': guestReady(!!m.ready); break
      case 'plant': handleGuestPlant(m); break
      case 'shovel': handleGuestShovel(m); break
      case 'sun': handleGuestSun(m); break
      case 'cursor':
        if (Number.isInteger(m.c) && Number.isInteger(m.r)) state.peerCursor = {c: m.c, r: m.r, at: Date.now()}
        break
      case 'hover':
        state.peerHover = {t: typeof m.t === 'string' ? m.t : '', c: m.c | 0, r: m.r | 0, ok: !!m.ok, at: Date.now()}
        break
      case 'hello':
        if (typeof m.name === 'string' && m.name) { state.guestName = m.name.slice(0, 24); updateBar() }
        break
      default: break
    }
  }
  function connect() {
    if (state.ended) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(proto + '://' + location.host + '/pvz-coop?token=' + encodeURIComponent(token))
    state.ws = ws
    ws.onopen = () => {
      state.open = true
      publish()
      // The lobby fixed the level before this page was entered; start it once.
      // Wait until the game's initial menu level has created its audio objects:
      // SelectModal() -> StopMusic() throws if called before oAudio is populated.
      if (!state.autoStarted) {
        const openedAt = Date.now()
        const tryStart = () => {
          if (state.autoStarted || !state.open) return
          const menuReady = !!(window.oAudio && Object.keys(window.oAudio).length > 0 && window.oS && oS.LoadMusic &&
            typeof window.EBody !== 'undefined' && typeof window.EElement !== 'undefined')
          if (menuReady || Date.now() - openedAt > 5000) {
            // The original menu level (level/0.js) defines EBody/EElement and audio;
            // if it has not run yet, install the same two globals so mouse handling works.
            try {
              if (typeof window.EBody === 'undefined') window.EBody = document.body
              if (typeof window.EElement === 'undefined') window.EElement = document.documentElement
            } catch {}
            state.autoStarted = true
            if (Number.isInteger(LEVEL) && LEVEL > 0) startLevel(LEVEL)
            else notify('缺少关卡参数')
          } else setTimeout(tryStart, 100)
        }
        setTimeout(tryStart, 100)
      }
    }
    ws.onclose = () => {
      if (state.ws !== ws) return
      state.open = false; state.peerOnline = false
      updateBar()
      if (!state.ended) setTimeout(connect, 1200)
    }
    ws.onerror = () => {}
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(String(ev.data)) } catch { return }
      onMessage(m)
    }
  }

  // ---- mouse: own cursor + hover sent to guest ---------------------------
  function cellFromEvent(ev) {
    if (!window.oS || state.phase !== 'playing') return null
    const off = (typeof EDAlloffsetLeft !== 'undefined' ? EDAlloffsetLeft : (document.getElementById('dAll')?.offsetLeft || 0)) + (document.body.scrollLeft || 0)
    const x = ev.clientX - off
    const y = ev.clientY + (document.body.scrollTop || 0)
    if (typeof GetC !== 'function' || typeof GetR !== 'function') return null
    if (y < 0 || x < 0) return null
    const c = GetC(x), r = GetR(y)
    if (!(c >= 1 && c <= oS.C && r >= 0 && r < oS.R)) return null
    return {c, r}
  }
  function ownHover(cell) {
    if (state.phase !== 'playing' || !cell) return null
    if (!(window.oS.Chose === 1)) return null
    const card = window.ArCard && ArCard[oS.ChoseCard]
    if (!card) return null
    const proto = card.PName.prototype, e = proto.EName
    if (oS.SunNum < proto.SunNum) return {e, c: cell.c, r: cell.r, ok: false}
    const slots = slotArray(cell.r, cell.c)
    let ok = false
    try { ok = !!proto.CanGrow(slots, cell.r, cell.c) } catch {}
    return {e, c: cell.c, r: cell.r, ok}
  }
  function sendCursor(cell) {
    if (!state.open) return
    if (cell) { send({type: 'cursor', c: cell.c, r: cell.r, seq: ++cursorSeq}); lastCursor = {c: cell.c, r: cell.r}; lastCursorAt = Date.now() }
    else if (lastCursor) { send({type: 'cursor', c: -1, r: -1, seq: ++cursorSeq}); lastCursor = null; lastCursorAt = Date.now() }
  }
  function sendHover(hv) {
    if (!state.open) return
    const key = hv ? (hv.e + ':' + hv.c + ',' + hv.r + ':' + (hv.ok ? 1 : 0)) : ''
    if (key !== lastHoverKey || Date.now() - lastHoverAt >= 1500) {
      send({type: 'hover', t: hv ? hv.e : -1, c: hv ? hv.c : -1, r: hv ? hv.r : -1, ok: hv && hv.ok ? 1 : 0, seq: ++hoverSeq})
      lastHoverKey = key; lastHoverAt = Date.now()
    }
  }
  document.addEventListener('mousemove', (ev) => {
    if (state.phase !== 'playing') { sendCursor(null); sendHover(null); return }
    const cell = cellFromEvent(ev)
    sendCursor(cell)
    sendHover(ownHover(cell))
  })
  document.addEventListener('mouseleave', () => { sendCursor(null); sendHover(null) })
  setInterval(() => {
    if (!state.open || state.phase !== 'playing') return
    if (lastCursor && Date.now() - lastCursorAt >= 1000) sendCursor(lastCursor)
    if (lastHoverKey && Date.now() - lastHoverAt >= 1500) {
      const [e, cr, ok] = lastHoverKey.split(':'); const [c, r] = cr.split(',').map(Number)
      send({type: 'hover', t: e, c, r, ok: ok === '1' ? 1 : 0, seq: ++hoverSeq}); lastHoverAt = Date.now()
    }
  }, 500)

  // ---- host-side overlay for guest cursor + guest hover ghost ------------
  let layer = null, peerCursorEl = null, peerGhostEl = null, peerGhostImg = null
  function ensureLayer() {
    const host = document.getElementById('dPZ') || document.querySelector('.WindowFrame')
    if (!host) return
    if (!layer || !layer.isConnected) {
      layer = document.createElement('div')
      layer.id = 'npLayer'
      layer.style.cssText = 'position:absolute;left:0;top:0;width:900px;height:600px;pointer-events:none;z-index:99999;'
      host.appendChild(layer)
    }
    if (!peerCursorEl) {
      peerCursorEl = document.createElement('div')
      peerCursorEl.id = 'npPeerCursor'
      peerCursorEl.style.cssText = 'position:absolute;display:none;transform:translate(-50%,-100%);pointer-events:none;font:700 14px system-ui;color:#ffe066;text-shadow:0 0 3px #000,0 1px 2px #000;white-space:nowrap;text-align:center;'
      peerCursorEl.innerHTML = '<div style="font-size:16px;line-height:14px">▼</div><div class="np-name"></div>'
      layer.appendChild(peerCursorEl)
    }
    if (!peerGhostEl) {
      peerGhostEl = document.createElement('div')
      peerGhostEl.id = 'npPeerGhost'
      peerGhostEl.style.cssText = 'position:absolute;display:none;pointer-events:none;'
      peerGhostImg = document.createElement('img')
      peerGhostImg.style.cssText = 'position:absolute;left:0;top:0;opacity:.5;outline:2px solid #7dff7a;outline-offset:2px;border-radius:6px;'
      peerGhostEl.appendChild(peerGhostImg)
      layer.appendChild(peerGhostEl)
    }
  }
  function hideOverlayElements() {
    if (peerCursorEl) peerCursorEl.style.display = 'none'
    if (peerGhostEl) peerGhostEl.style.display = 'none'
  }
  function updateOverlays() {
    if (state.phase !== 'playing' || !window.oS) return hideOverlayElements()
    ensureLayer()
    if (!layer) return
    const now = Date.now()
    const pc = state.peerCursor
    if (peerCursorEl) {
      if (pc && now - pc.at < 3000 && pc.c >= 1 && pc.c <= oS.C && pc.r >= 0 && pc.r < oS.R) {
        try {
          const x = GetX(pc.c), y = GetY(pc.r)
          peerCursorEl.style.display = 'block'
          peerCursorEl.style.left = x + 'px'
          peerCursorEl.style.top = (y - 14) + 'px'
          peerCursorEl.querySelector('.np-name').textContent = state.guestName || '队友'
          peerCursorEl.style.color = '#ffe066'
        } catch { peerCursorEl.style.display = 'none' }
      } else peerCursorEl.style.display = 'none'
    }
    const ph = state.peerHover
    if (peerGhostEl && peerGhostImg) {
      if (ph && now - ph.at < 3500 && ph.t && ph.c >= 1 && ph.c <= oS.C && ph.r >= 0 && ph.r < oS.R) {
        try {
          const cls = window.ArPCard && ArPCard[ph.t] && ArPCard[ph.t].PName
          if (!cls) throw Error('unknown card')
          const proto = cls.prototype
          const slots = slotArray(ph.r, ph.c)
          const dx = proto.GetDX ? proto.GetDX() : -proto.width / 2
          const dy = proto.GetDY ? proto.GetDY(ph.r, ph.c, slots) : -15
          const x = GetX(ph.c) + dx
          const y = GetY(ph.r) - proto.height + dy
          peerGhostImg.src = proto.PicArr[proto.StaticGif] || proto.PicArr[proto.NormalGif] || ''
          peerGhostImg.style.width = (proto.width || '') + 'px'
          peerGhostImg.style.height = ''
          peerGhostEl.style.display = 'block'
          peerGhostEl.style.left = x + 'px'
          peerGhostEl.style.top = y + 'px'
          peerGhostImg.style.outlineColor = ph.ok ? '#7dff7a' : '#ff8a7a'
        } catch { peerGhostEl.style.display = 'none' }
      } else peerGhostEl.style.display = 'none'
    }
  }

  // ---- select-phase UI sync ---------------------------------------------
  function syncSelectUI() {
    if (state.phase !== 'select') return
    try {
      for (const e of Object.keys(ArPCard || {})) {
        const el = document.getElementById('Card' + e)
        if (!el) continue
        const taken = state.guestSel.has(e)
        el.style.opacity = taken ? '0.35' : ''
        el.style.filter = taken ? 'grayscale(1)' : ''
        el.title = taken ? '队友已选' : ''
      }
      const btn = document.getElementById('btnOK')
      if (btn) btn.value = state.hostReady ? '取消准备' : '准备'
    } catch {}
  }

  // ---- control bar --------------------------------------------------------
  let bar, barState, barNote, backBtn
  function ensureBar() {
    if (bar) return
    bar = document.createElement('div')
    bar.id = 'npBar'
    bar.innerHTML =
      '<style>#npBar{position:fixed;left:50%;bottom:8px;transform:translateX(-50%);z-index:99999;display:flex;gap:8px;align-items:center;' +
      'background:#10231de6;color:#fff3c4;padding:6px 12px;border-radius:12px;font:14px/1.4 system-ui;box-shadow:0 2px 10px #0008;max-width:96vw;flex-wrap:wrap}' +
      '#npBar button{font:inherit;border-radius:8px;border:0;padding:4px 10px;cursor:pointer;background:#ffd25e;color:#26321a;font-weight:700}' +
      '#npBar #npNote{color:#ffb3a6;max-width:38vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '#npDot{width:9px;height:9px;border-radius:50%;background:#f66;display:inline-block}#npDot.on{background:#6ef07a}</style>' +
      '<span id="npDot"></span><span id="npState">未连接</span>' +
      '<button id="npBack" type="button">返回大厅</button><span id="npNote"></span>'
    document.body.appendChild(bar)
    barState = bar.querySelector('#npState')
    barNote = bar.querySelector('#npNote')
    backBtn = bar.querySelector('#npBack')
    backBtn.addEventListener('click', () => {
      try { send({type: 'leave'}) } catch {}
      history.back()
    })
  }
  function updateBar() {
    ensureBar()
    const dot = bar.querySelector('#npDot')
    dot.classList.toggle('on', state.open && state.peerOnline)
    let text
    if (state.ended) text = '对局已结束'
    else if (!state.open) text = '连接已断开，正在重连…'
    else if (!state.peerOnline) text = '等待队友进入…'
    else {
      const phase = {idle: '未开始', loading: '加载关卡…', select: '选卡中', playing: '对局中', win: '通关', lose: '失败', ended: '已结束'}[state.phase] || state.phase
      text = state.peerOnline ? ('队友在线 · ' + phase) : ('等待队友进入… · ' + phase)
    }
    if (barState.textContent !== text) barState.textContent = text
    barNote.textContent = Date.now() < state.noticeUntil ? state.notice : ''
  }

  // ---- game hooks ---------------------------------------------------------
  function hookGame() {
    if (typeof window.GameOver === 'function' && !window.GameOver.__npWrapped) {
      const orig = window.GameOver
      const wrapped = function () {
        if (state.phase === 'playing') { state.phase = 'lose'; publish() }
        return orig.apply(this, arguments)
      }
      wrapped.__npWrapped = true
      window.GameOver = wrapped
    }
    // The level-select DOM is cloned by SelectModal; the live button may still
    // carry the inline onclick (oS.ScrollBack(LetsGO)). Wrap LetsGO as a safety
    // net so such a click becomes the ready gate instead of starting natively.
    if (typeof window.LetsGO === 'function' && !window.LetsGO.__npWrapped) {
      const origLetsGo = window.LetsGO
      const wrappedLetsGo = function () {
        if (state.phase === 'select') { hostReadyClick(); return }
        return origLetsGo.apply(this, arguments)
      }
      wrappedLetsGo.__npWrapped = true
      window.LetsGO = wrappedLetsGo
    }
    if (typeof window.SelectCard === 'function' && !window.SelectCard.__npWrapped) {
      const orig = window.SelectCard
      const wrapped = function (e) {
        if (state.phase === 'select') {
          if (state.hostReady) { notify('已准备，等待队友'); return }
          if (state.guestSel.has(e)) { notify('队友已选择这张卡'); return }
        }
        const r = orig.apply(this, arguments)
        if (state.phase === 'select') {
          try { if (hostSelected().length === 0) state.hostReady = false } catch {}
          publishSoon()
        }
        return r
      }
      wrapped.__npWrapped = true
      window.SelectCard = wrapped
    }
    const btn = document.getElementById('btnOK')
    if (btn && !btn.__npHooked) {
      btn.__npHooked = true
      // Replace the inline onclick (oS.ScrollBack(LetsGO)) entirely: the host's
      // "开战!" button becomes the co-op ready toggle until both sides are ready.
      btn.onclick = (ev) => {
        if (ev && ev.preventDefault) ev.preventDefault()
        if (state.phase === 'select') hostReadyClick()
        return false
      }
    }
  }

  // ---- main polling loop --------------------------------------------------
  setInterval(() => {
    if (!window.oS) return
    try {
      // Re-hook after SelectModal replaces EDAll with its clone; the live
      // #btnOK can otherwise keep the original inline ScrollBack(LetsGO).
      hookGame()
      if (state.phase === 'loading') {
        const sel = document.getElementById('dSelectCard')
        if (Number(oS.Lvl) === state.level && sel && sel.style.visibility === 'visible' &&
            typeof ArPCard !== 'undefined' && Object.keys(ArPCard).length > 0) {
          state.phase = 'select'
          state.hostReady = false; state.guestReady = false
          state.guestSel.clear()
          wrapFlagToEnd()
          syncSelectUI()
          publish()
        }
      } else if (state.phase === 'select') {
        syncSelectUI()
      }
      updateOverlays()
      if (state.open) publish()
    } catch (e) { /* never break the game because of the bridge */ }
  }, 100)

  // ---- boot ---------------------------------------------------------------
  function boot() {
    ensureBar()
    hookGame()
    updateBar()
    connect()
    // Game globals are loaded synchronously before this injected script; hook again
    // in case inline code redefines something during InitGame.
    setTimeout(hookGame, 800)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
