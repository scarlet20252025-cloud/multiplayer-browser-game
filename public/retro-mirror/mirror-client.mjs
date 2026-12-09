/**
 * 经典 Flash · 双端输入镜像客户端。
 *
 * 每个标签页各自用 Ruffle 运行同一份原版 SWF；按键在本地注入后经镜像房间
 * 转发给对端注入。没有 WebRTC、没有画面传输、没有服务端模拟。
 * 菜单由各自操作（联机房间只镜像键盘；鼠标点击是 Ruffle 的本地真实事件）。
 */
const query = new URLSearchParams(location.search);
const gameId = query.get('game') || 'retro-double-edged';
const room = query.get('room') || '';
const rawWs = query.get('ws') || '';
const token = query.get('token') || '';
const seatParam = query.get('seat');
const seatNames = (query.get('names') || '').split('|').filter(Boolean);

const GAME_CONFIGS = {
  'retro-double-edged': {
    swf: 'double-edged-4399-lockstep.swf', title: '双刃战士',
    p1: '←→↑↓ + < >', p2: 'WASD + G/H',
    note: 'P1 操作菜单进关：Enter → 2 → Enter。',
  },
  'retro-bad-ice-cream': {
    swf: 'bad-ice-cream-key8.swf', title: '坏蛋冰淇淋',
    p1: '←→↑↓ + Space', p2: 'WASD + F',
    note: 'P1 操作菜单进关：Enter → Enter → 2 → Enter → 1。',
  },
  'retro-rotate-racer': {
    swf: 'rotate-racer-replace.swf', title: '双人旋转赛车',
    p1: '←→ + ↑', p2: 'A/D + W',
    note: 'P1 操作菜单进关：Enter → 2 → 1。',
  },
  'retro-chaos-faction': {
    swf: 'chaos-faction-lockstep.swf', title: '混乱大枪战',
    p1: '←→↑↓ + Z/X', p2: 'WASD + T/Y',
    note: '菜单每个按钮点两次；P1 用键盘 Enter 逐步进关。',
  },
  'retro-magic-monster': {
    swf: 'magic-monster-lockstep.swf', title: '神奇小妖怪',
    p1: '←→↑↓ + Space', p2: 'WASD + Ctrl',
    note: '菜单是鼠标点击：两端各自点（点击不镜像）。',
  },
  'retro-dino-run': {
    h5: '/g/dino-quake-h5/index.html', width: 1031, height: 580, title: '地震小恐龙',
    p1: '←→ + ↑', p2: 'A/D + Space',
    note: 'H5 版，两端各自运行；菜单由 P1 操作。',
  },
};
const config = GAME_CONFIGS[gameId] || GAME_CONFIGS['retro-double-edged'];

// 服务端权威模式（?authority=http://host:8890）：桌面端只发输入、收坐标覆写，
// 客户端 SWF 要用带 authority 轮询逻辑的「客户端版」产物，不能用 lockstep 版。
const authorityBase = (query.get('authority') || '').replace(/\/$/, '');
const AUTHORITY_SWFS = {
  'retro-double-edged': 'double-edged-4399-drive12.swf',
  'retro-bad-ice-cream': 'bad-ice-cream-proj4.swf',
  'retro-rotate-racer': 'rotate-racer-client1.swf',
  'retro-chaos-faction': 'chaos-faction-client1.swf',
  'retro-magic-monster': 'magic-monster-client1.swf',
};
if (authorityBase && AUTHORITY_SWFS[gameId]) config.swf = AUTHORITY_SWFS[gameId];

const statusEl = document.getElementById('retro-status');
const peerEl = document.getElementById('retro-peer');
const roomEl = document.getElementById('retro-room');
const titleEl = document.getElementById('retro-title');
const keysEl = document.getElementById('retro-keys');
const bootEl = document.getElementById('retro-boot');
const backButton = document.getElementById('retro-back');

const seat = seatParam !== null && /^\d{1,2}$/.test(seatParam) ? Number(seatParam) : null;
const seatLabel = value => Number.isInteger(value) ? 'P' + (value + 1) : '未分配';
const playerName = value => Number.isInteger(value) && seatNames[value] ? seatNames[value] : seatLabel(value);
const myLabel = seatLabel(seat);

titleEl.textContent = config.title;
document.title = config.title + ' · 经典 Flash';
roomEl.textContent = room ? '房间：' + room : '';
keysEl.innerHTML = 'P1 <b>' + config.p1 + '</b><br>P2 <b>' + config.p2 + '</b><br>' + config.note;

if (backButton) backButton.addEventListener('click', () => {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'return.request' }));
    setStatus('wait', '已请求返回大厅，等待对方确认…');
  } else {
    location.href = '/';
  }
});

const KEY_NAMES = {
  8: 'Backspace', 9: 'Tab', 13: 'Enter', 16: 'Shift', 17: 'Control', 18: 'Alt',
  27: 'Escape', 32: ' ', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown',
  65: 'a', 66: 'b', 67: 'c', 68: 'd', 69: 'e', 70: 'f', 71: 'g', 72: 'h', 73: 'i', 74: 'j',
  75: 'k', 76: 'l', 77: 'm', 78: 'n', 79: 'o', 80: 'p', 81: 'q', 82: 'r', 83: 's', 84: 't',
  85: 'u', 86: 'v', 87: 'w', 88: 'x', 89: 'y', 90: 'z', 186: ';', 188: ',', 190: '.', 191: '/',
};
const keyName = code => KEY_NAMES[code] ?? (code >= 48 && code <= 57 ? String.fromCharCode(code) : '');

function setStatus(kind, text) {
  statusEl.className = kind || '';
  statusEl.textContent = text;
}

let player = null;
let call = null;
// 纠偏：由 SWF 补丁暴露的 ExternalInterface 回调（retroState/retroApply）。
const CORRECTION = {
  'retro-bad-ice-cream': { threshold: 1.5 },
};
function correctionActive() { return Boolean(call) && Boolean(CORRECTION[gameId]) && bothReady; }
async function readCorrectionState() {
  if (!call) return null;
  try {
    const raw = await call('retroState');
    if (typeof raw !== 'string' || raw === 'none' || raw.startsWith('error:')) return null;
    return raw.split(';').map(part => part.split(',').map(Number));
  } catch { return null; }
}
async function applyCorrection(which, x, y) {
  if (!call) return;
  try { await call('retroApply', which, x, y); } catch {}
}
let h5Window = null;
let ws = null;
let inputEnabled = false;
let peerConnected = false;
let bothReady = false;
let peerInputs = 0;
let closed = false;

// 自动化/排障用：只读快照，不暴露连接对象。
window.__mirrorState = () => ({
  seat, bothReady, peerConnected, peerInputs,
  inputEnabled, ws: ws?.readyState ?? null,
});

function injectKey(code, down) {
  const type = down ? 'keydown' : 'keyup';
  const event = new KeyboardEvent(type, {
    key: keyName(code), code: keyName(code),
    bubbles: true, composed: true, cancelable: true,
  });
  // 构造器会忽略 keyCode/which，必须显式定义（Flash 侧按 keyCode 判断）。
  Object.defineProperty(event, 'keyCode', { get: () => code });
  Object.defineProperty(event, 'which', { get: () => code });
  if (h5Window) {
    h5Window.dispatchEvent(event);
    return;
  }
  const canvas = player?.shadowRoot?.querySelector('canvas');
  if (canvas) canvas.dispatchEvent(event);
}

// 输入镜像与纠偏都由 SWF 内部的 HTTP 轮询完成（Ruffle 0.7.1 不接受合成
// KeyboardEvent），页面不再拦截或转发键盘。

function reachableWs(raw) {
  if (typeof raw !== 'string' || !/^wss?:\/\//.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (['127.0.0.1', 'localhost', '::1'].includes(url.hostname) &&
        !['127.0.0.1', 'localhost', '::1'].includes(location.hostname)) {
      url.hostname = location.hostname;
    }
    return url.href;
  } catch { return ''; }
}

function connectMirror() {
  const base = reachableWs(rawWs);
  if (!base) { setStatus('bad', '缺少联机地址，请从房间大厅进入'); return; }
  const url = new URL(base);
  if (token) url.searchParams.set('token', token);
  if (seat !== null) url.searchParams.set('seat', String(seat));
  ws = new WebSocket(url.href);
  ws.onopen = () => {
    setStatus('wait', '已连接房间，等待另一端的游戏页…');
    ws.send(JSON.stringify({ type: 'presence', page: 'game' }));
  };
  ws.onmessage = async event => {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'welcome') {
      peerConnected = message.peerConnected === true;
      bothReady = message.bothReady === true;
      updatePeer();
      if (bothReady) setStatus('ready', '双方就绪 · ' + myLabel + ' · 按键已镜像');
      else setStatus('wait', myLabel + ' 已就位，等待另一端…');
      return;
    }
    if (message.type === 'ready-state') {
      bothReady = message.bothReady === true;
      updatePeer();
      if (bothReady) {
        inputEnabled = true;
        setStatus('ready', '双方就绪 · ' + myLabel + ' · 按键已镜像');
      }
      return;
    }
    if (message.type === 'peer-connection') {
      peerConnected = message.connected === true;
      updatePeer();
      return;
    }
    if (message.type === 'peer-hero-state') {
      if (!correctionActive()) return;
      const other = seat === 0 ? 1 : 0;
      const parts = await readCorrectionState();
      const local = parts?.[other];
      if (!local || !local.every(Number.isFinite)) return;
      const dx = local[0] - Number(message.x);
      const dy = local[1] - Number(message.y);
      if (Math.hypot(dx, dy) > CORRECTION[gameId].threshold) {
        await applyCorrection(other, Number(message.x), Number(message.y));
      }
      return;
    }
    if (message.type === 'peer-input') {
      peerInputs++;
      injectKey(Number(message.code), message.down === true);
      return;
    }
    if (message.type === 'peer-input-batch') {
      peerInputs += (message.edges || []).length;
      for (const edge of message.edges || []) injectKey(Number(edge.code), edge.down === true);
      return;
    }
    if (message.type === 'peer-presence') return;
    if (message.type === 'return-request') {
      const who = playerName(message.requestedBy);
      if (window.confirm(who + ' 请求返回大厅，同意吗？')) {
        ws.send(JSON.stringify({ type: 'return.confirm' }));
      } else {
        ws.send(JSON.stringify({ type: 'return.cancel' }));
      }
      return;
    }
    if (message.type === 'return-approved') {
      setStatus('ready', '已同意返回大厅…');
      setTimeout(() => { location.href = '/'; }, 600);
      return;
    }
    if (message.type === 'return-cancelled' || message.type === 'return-state') {
      if (statusEl.classList.contains('wait')) setStatus('wait', '返回请求已取消');
      return;
    }
    if (message.type === 'mirror-error') {
      setStatus('bad', message.message || message.code || '镜像服务报错');
      if (message.code === 'ROOM_FULL') setTimeout(() => { location.href = '/'; }, 1500);
    }
  };
  ws.onclose = () => {
    if (closed) return;
    setStatus('bad', '镜像连接断开，正在重连…');
    setTimeout(connectMirror, 900);
  };
}

function updatePeer() {
  if (!peerEl) return;
  if (!Number.isInteger(seat)) { peerEl.textContent = ''; return; }
  const otherSeat = seat === 0 ? 1 : 0;
  peerEl.textContent = peerConnected
    ? '对端 ' + playerName(otherSeat) + ' 在线'
    : '等待 ' + playerName(otherSeat) + ' 进入';
}

function sendReady() {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ready' }));
}

async function bootFlash() {
  const ruffle = window.RufflePlayer?.newest?.();
  if (!ruffle) throw Error('RufflePlayer 未加载');
  player = ruffle.createPlayer();
  player.style.display = 'block';
  // Ruffle 的 volume 范围是 0-1（传 50 会被钳到 1），统一 50%。
  player.volume = 0.5;
  document.getElementById('player').appendChild(player);
  player.config = {
    autoplay: 'on', unmuteOverlay: 'hidden', allowScriptAccess: 'always',
    allowNetworking: 'internal', letterbox: 'on', scale: 'showAll', logLevel: 'info',
  };
  const swfUrl = new URL('/g/' + config.swf, location.origin);
  await player.load({ url: swfUrl.href, base: new URL('.', swfUrl).href, parameters: { seat: String(seat ?? 0), room, authority: authorityBase } });
  player.volume = 0.5;
  setTimeout(() => { if (player) player.volume = 0.5; }, 1500);


  await new Promise(resolve => setTimeout(resolve, 200));
  const instance = player.ruffle?.();
  if (instance?.callExternalInterface) call = (name, ...args) => instance.callExternalInterface(name, ...args);
  const meta = player.metadata || {};
  const width = Number(meta.width) || 550;
  const height = Number(meta.height) || 400;
  const stage = document.getElementById('stage');
  stage.style.width = width + 'px';
  stage.style.height = height + 'px';
  player.style.width = '100%';
  player.style.height = '100%';
  sizeStage(width, height);
  startPixelHash();
  startAuthoritySync();
  player.shadowRoot?.querySelector('canvas')?.addEventListener('pointerdown', () => {
    // 真实点击落在 canvas 上，Ruffle 自己处理；这里只保证回焦。
    window.focus();
  });
}

async function bootH5() {
  // H5 游戏自己管理画布：iframe 直接铺满中间区域（绕开 #stage 的 overflow
  // 裁剪与缩放），OpenFL 会按 iframe 尺寸自适应。
  const center = document.getElementById('game-center');
  const frame = document.createElement('iframe');
  // 先挂 load 监听再设 src，否则快速加载时 load 可能早于监听导致永远 await。
  const loaded = new Promise(resolve => {
    frame.addEventListener('load', resolve, { once: true });
  });
  frame.src = config.h5;
  frame.style.width = '100%';
  frame.style.height = '100%';
  frame.style.border = '0';
  frame.style.display = 'block';
  frame.style.background = '#000';
  center.appendChild(frame);
  await loaded;
  await new Promise(resolve => setTimeout(resolve, 4000));
  h5Window = frame.contentWindow;
  startAuthoritySync();
  startH5Sync();
  startPixelHash();
}

// H5 服务端权威模式：服务端 headless 跑同一份 H5，200ms 上报
// "game:dino/p1:x,y;p2:-"，这里解析后写回本地 Starling 里的 hero 坐标。
function dinoLevel() {
  try {
    const hx = h5Window && h5Window.__retroHx;
    if (!hx) return null;
    const S = hx['starling.core.Starling'];
    const cur = S && (S.sCurrent || (S.get_current && S.get_current()));
    const st = cur && cur.__root && cur.__root.levelState;
    return (st && st.level) || null;
  } catch { return null; }
}
function applyDinoAuthority(state) {
  if (typeof state !== 'string') return;
  const match = /p1:(-?[\d.]+),(-?[\d.]+)[^|]*\|p2:(?:(-?[\d.]+),(-?[\d.]+)|-)/.exec(state)
    || /p1:(-?[\d.]+),(-?[\d.]+);p2:(?:(-?[\d.]+),(-?[\d.]+)|-)/.exec(state);
  if (!match) return;
  const lvl = dinoLevel();
  if (!lvl) return;
  const p1x = Number(match[1]);
  const p1y = Number(match[2]);
  const p2x = match[3] ? Number(match[3]) : NaN;
  const p2y = match[4] ? Number(match[4]) : NaN;
  try {
    if (Number.isFinite(p1x) && lvl.hero1) { lvl.hero1.xPos = p1x; lvl.hero1.yPos = p1y; }
    if (Number.isFinite(p2x) && lvl.hero2) { lvl.hero2.xPos = p2x; lvl.hero2.yPos = p2y; }
    const h1 = lvl.hero1;
    const local = h1 && Number.isFinite(Number(h1.xPos))
      ? (Math.round(Number(h1.xPos) * 10) / 10) + ',' + (Math.round(Number(h1.yPos) * 10) / 10)
      : '-';
    console.log('RETRO_H5_AUTH_APPLIED ' + state + ' local=' + local);
  } catch (error) {
    console.log('RETRO_H5_AUTH_APPLY_ERR ' + (error?.message || error));
  }
}
window.__applyAuthorityState = applyDinoAuthority;

// H5（OpenFL）页面级输入镜像：监听 iframe 内的键盘边沿，经 /lockstep 转发，
// 对端边沿用合成 KeyboardEvent 注入 iframe。OpenFL 不检查 isTrusted。
function startH5Sync() {
  const win = h5Window;
  if (!win) return;
  const edges = [];
  // 服务端权威模式：按键直接发给 headless 主机（/authority/input），
  // 画面由 /authority/state 轮询写回，不再走 lockstep 对端镜像。
  const authorityMode = Boolean(new URLSearchParams(location.search).get('authority'));
  try {
    win.addEventListener('keydown', e => {
      if (!(e.keyCode > 0)) return;
      if (authorityMode) { window.__authoritySubmit?.(e.keyCode, true); return; }
      edges.push(e.keyCode + 'd');
    }, true);
    win.addEventListener('keyup', e => {
      if (!(e.keyCode > 0)) return;
      if (authorityMode) { window.__authoritySubmit?.(e.keyCode, false); return; }
      edges.push(e.keyCode + 'u');
    }, true);
  } catch (err) {
    return;
  }
  if (authorityMode) return;
  setInterval(async () => {
    if (!room) return;
    const mine = edges.join(',');
    edges.length = 0;
    try {
      const res = await fetch('/retro-mirror/lockstep?room=' + encodeURIComponent(room) + '&seat=' + (seat ?? 0) + '&edges=' + encodeURIComponent(mine), { cache: 'no-store' });
      const body = await res.text();
      const peer = body.split('|')[0];
      if (!peer) return;
      for (const token of peer.split(',')) {
        if (token.length < 2) continue;
        const type = token.slice(-1);
        const code = Number(token.slice(0, -1));
        if (!code) continue;
        const ev = new KeyboardEvent(type === 'd' ? 'keydown' : 'keyup', {
          keyCode: code, which: code, bubbles: true, cancelable: true,
        });
        win.dispatchEvent(ev);
      }
    } catch {}
  }, 50);
}

function sizeStage(width, height) {
  const stage = document.getElementById('stage');
  const center = document.getElementById('game-center');
  const availW = Math.max(320, center.clientWidth - 24);
  const availH = Math.max(240, center.clientHeight - 24);
  const scale = Math.min(availW / width, availH / height, 1.6);
  stage.style.width = Math.round(width * scale) + 'px';
  stage.style.height = Math.round(height * scale) + 'px';
}

// 服务端权威模式（?authority=1）：本地只发输入给 headless 主机，并轮询它算出的状态。
// 状态里带角色坐标时，通过 SWF 补丁的 retroApply 覆写本地角色，保持两端同一画面。
let authorityTimer = null;
function startAuthoritySync() {
  if (authorityTimer || !room) return;
  const authority = new URLSearchParams(location.search).get('authority');
  if (!authority) return;
  const base = authority.replace(/\/$/, '');
  authorityTimer = setInterval(async () => {
    try {
      const stateRes = await fetch(base + '/authority/state?room=' + encodeURIComponent(room), {cache: 'no-store'});
      const state = await stateRes.json();
      if (state && state.state) {
        if (typeof window.__applyAuthorityState === 'function') {
          window.__applyAuthorityState(state.state);
        } else if (typeof call === 'function') {
          // Flash 客户端：把原始 JSON 推进 SWF（ExternalInterface 回调 retroPushState）。
          try { Promise.resolve(call('retroPushState', JSON.stringify(state))).catch(() => {}); } catch {}
        }
      }
    } catch {}
  }, 200);
  window.__authoritySubmit = (code, down) => {
    fetch(base + '/authority/input?room=' + encodeURIComponent(room) + '&code=' + code + '&down=' + (down ? 1 : 0), {cache: 'no-store'}).catch(() => {});
  };
}

// 画面像素摘要：每 1 秒把 canvas 转成 JPEG 后算 hash 上报。
// 页面级取样，不依赖 SWF 内部对象；两端 hash 一致就说明画面逐像素同步。
let pixelHashTimer = null;
function startPixelHash() {
  if (pixelHashTimer) return;
  pixelHashTimer = setInterval(async () => {
    try {
      const canvas = h5Window?.document?.querySelector('canvas') || player?.shadowRoot?.querySelector('canvas');
      if (!canvas || !room) return;
      const data = canvas.toDataURL('image/jpeg', 0.3);
      let h = 5381;
      for (let i = 0; i < data.length; i += 32) h = ((h * 33) ^ data.charCodeAt(i)) >>> 0;
      await fetch('/retro-mirror/lockstep?room=' + encodeURIComponent(room) + '&seat=' + (seat ?? 0) + '&hash=' + h.toString(16), { cache: 'no-store' });
    } catch {}
  }, 1000);
}
window.addEventListener('resize', () => {
  const stage = document.getElementById('stage');
  if (stage && config) sizeStage(Number(stage.dataset.w) || 550, Number(stage.dataset.h) || 400);
});

console.log('RETRO_MIRROR_INIT base=' + authorityBase + ' room=' + room + ' game=' + gameId);
// AS2 游戏（chaos/mm）在 Ruffle AVM1 里收不到 CDP 键盘，需要页面把按键边沿转发给权威主机。
// 权威模式下页面统一转发键盘边沿：AS2 收不到 CDP 键盘，AS3 在客户端冻结后轮询停止、
// 自己的 edges 队列也发不出去。页面转发对两者都幂等。
if (authorityBase && room) {
  const submit = (code, down) => {
    fetch(authorityBase + '/authority/input?room=' + encodeURIComponent(room) + '&code=' + code + '&down=' + (down ? 1 : 0), {cache: 'no-store'}).catch(() => {});
  };
  const onDown = e => { if (!e.repeat) { console.log('RETRO_KEY_FWD down ' + e.keyCode); submit(e.keyCode, true); } };
  const onUp = e => { console.log('RETRO_KEY_FWD up ' + e.keyCode); submit(e.keyCode, false); };
  const targets = [window, document, document.getElementById('game-center'), document.getElementById('stage')].filter(Boolean);
  for (const t of targets) {
    t.addEventListener('keydown', onDown, true);
    t.addEventListener('keyup', onUp, true);
  }
  console.log('RETRO_KEY_FWD_WIRED targets=' + targets.length);
}

// 服务端权威房间由大厅在「开始对局」时创建、在房间结束时关闭；
// 客户端页面只做轮询和输入上报，不能自己 start/stop（否则两个页面会互相把房间停掉）。

(async () => {
  try {
    if (config.h5) await bootH5();
    else {
      await bootFlash();
      const meta = player?.metadata || {};
      const stage = document.getElementById('stage');
      stage.dataset.w = String(Number(meta.width) || 550);
      stage.dataset.h = String(Number(meta.height) || 400);
      sizeStage(Number(stage.dataset.w), Number(stage.dataset.h));
    }
    bootEl?.setAttribute('hidden', '');
    // 服务端权威模式不需要房间 WS 镜像：状态轮询与输入上报都由 authority 通道负责。
    if (authorityBase) {
      setStatus('ok', '服务端权威模式：已连接 ' + authorityBase);
    } else {
      setStatus('wait', '游戏已加载，等待另一端…');
      connectMirror();
    }
    sendReady();
    setTimeout(sendReady, 1200);
    setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'presence', page: 'game' }));
    }, 3000);
    setInterval(async () => {
      if (!correctionActive() || ws?.readyState !== WebSocket.OPEN || seat === null) return;
      const parts = await readCorrectionState();
      const mine = parts?.[seat];
      if (!mine || !mine.every(Number.isFinite)) return;
      ws.send(JSON.stringify({ type: 'hero-state', x: mine[0], y: mine[1], vx: 0, vy: 0 }));
    }, 250);
  } catch (error) {
    setStatus('bad', '启动失败：' + (error?.message || error));
  }
})();

window.addEventListener('beforeunload', () => { closed = true; try { ws?.close(); } catch {} });