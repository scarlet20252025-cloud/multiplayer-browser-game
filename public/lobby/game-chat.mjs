/** Room chat for game pages. It reuses the lobby WebSocket with the token
 * already saved by the lobby tab; no second game protocol is introduced. */
const config = window.__GAME_CHAT__ ?? {};
const params = new URLSearchParams(location.search);
const roomName = params.get('room') ?? '';
const profileKey = 'fb-guest-profile';
const tokenKey = roomName ? 'fb-lobby-token:' + roomName : '';
const log = document.getElementById('game-chat-log');
const form = document.getElementById('game-chat-form');
const input = document.getElementById('game-chat-input');
const status = document.getElementById('game-chat-status');
if (!log || !form || !input) throw Error('game chat markup missing');
let ws = null, seat = null, closed = false, reconnectTimer = null;
// 席位配色按序号取，支持 P1..P4，不再假设只有两个玩家。
const SEAT_COLORS = ['#e67e22', '#3498db', '#9b59b6', '#16a085'];
const seatColor = value => Number.isInteger(value) && value >= 0 ? SEAT_COLORS[value % SEAT_COLORS.length] : '#7c8c85';
let profile = readProfile();
function readProfile() {
  try {
    const value = JSON.parse(localStorage.getItem(profileKey) || 'null');
    if (value && typeof value.name === 'string' && value.name.trim()) return value;
  } catch {}
  return {name: '游客', avatar: '🐟', bg: '#2ecc71'};
}
function readToken() {
  if (!tokenKey) return null;
  // The lobby tab and game page share an origin, so the seat credential stays
  // in sessionStorage. Never put the long-lived lobby token in the game URL:
  // it would be copied into history, referrers and shared links.
  try {
    const stored = JSON.parse(sessionStorage.getItem(tokenKey) || 'null');
    if (stored?.token) {
      if (Number.isInteger(stored.seat)) seat = stored.seat;
      return stored;
    }
  } catch {}
  return null;
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function timeText(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' :
    date.toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'});
}
function updateStatus() {
  if (!status) return;
  if (!config.wsUrl || !roomName || !readToken()?.token) {
    status.textContent = '聊天不可用（请从大厅进入）';
    status.style.color = '#e6b36a';
    return;
  }
  status.textContent = ws?.readyState === WebSocket.OPEN ? '已连接 · 房间聊天' : '正在连接…';
  status.style.color = '';
}
function renderMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  if (!list.length) {
    log.innerHTML = '<div class="game-chat-empty">还没有消息，打个招呼吧 👋</div>';
    return;
  }
  log.innerHTML = list.map(message => {
    const mine = message.seat === seat;
    const avatarBg = seatColor(message.seat);
    return `<div class="game-chat-msg ${mine ? 'mine' : ''}">
      <span class="game-chat-avatar" style="--bubble-avatar:${avatarBg}">${esc(message.avatar || '🐟')}</span>
      <div><div class="game-chat-meta"><b>${esc(message.name || ('玩家' + (message.seat + 1)))}</b><span>${timeText(message.at)}</span></div>
      <div class="game-chat-bubble">${esc(message.text)}</div></div></div>`;
  }).join('');
  log.scrollTop = log.scrollHeight;
}
function updateRoom(room) {
  if (!room) return;
  if (Number.isInteger(room.viewerSeat)) seat = room.viewerSeat;
  renderMessages(room.chat);
  if (status) {
    const online = Array.isArray(room.connected) ? room.connected.filter(Boolean).length : 0;
    status.textContent = '在线 ' + online + '/2 · 房间聊天';
    status.style.color = '';
  }
}
function connect() {
  if (closed || !config.wsUrl || !roomName) { updateStatus(); return; }
  const stored = readToken();
  if (!stored?.token) { updateStatus(); return; }
  try { ws?.close(); } catch {}
  const url = new URL(config.wsUrl);
  url.searchParams.set('token', stored.token);
  url.searchParams.set('presence', 'chat');
  ws = new WebSocket(url);
  updateStatus();
  ws.onopen = updateStatus;
  ws.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'welcome') {
      seat = message.seat;
      updateRoom(message.room);
      return;
    }
    if (message.type === 'state') {
      updateRoom(message.room);
      return;
    }
    if (message.type === 'session-ended') {
      if (status) status.textContent = '游戏会话已结束';
      return;
    }
    if (message.type === 'lobby-error') {
      if (['LOBBY_TOKEN_INVALID','LOBBY_TOKEN_EXPIRED'].includes(message.code)) {
        closed = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        try { ws?.close(); } catch {}
        if (status) {
          status.textContent = '聊天凭证已失效，请从大厅重新进入';
          status.style.color = '#e6b36a';
        }
        return;
      }
      if (status) status.textContent = message.message || message.code;
    }
  };
  ws.onclose = () => {
    updateStatus();
    if (!closed && !reconnectTimer) reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 1600);
  };
}
form.addEventListener('submit', event => {
  event.preventDefault();
  const text = String(input.value || '').trim();
  if (!text) return;
  if (ws?.readyState !== WebSocket.OPEN) {
    if (status) status.textContent = '聊天未连接';
    return;
  }
  ws.send(JSON.stringify({type: 'chat', text, name: profile.name, avatar: profile.avatar}));
  input.value = '';
});
window.addEventListener('pagehide', () => {
  closed = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try { ws?.close(); } catch {}
}, {once: true});
connect();
