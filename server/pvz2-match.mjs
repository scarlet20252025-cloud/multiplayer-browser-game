// PvZ2 Gardendless co-op match relay.
//
// Both seats run the complete static Cocos build in the browser. Seat 0 is the
// host: the in-page adapter (coop.js) runs the authoritative simulation and
// validates semantic actions; seat 1 is the guest mirroring structured frames.
// This server never parses the game protocol; it pairs the two WebSockets of a
// room, relays text frames (JSON control/game events) and binary frames, and
// sends tiny text control frames:
//   {"type":"peer-joined","seat":N}  - other seat became available
//   {"type":"peer-left","seat":N}    - other seat disconnected
//   {"type":"session-closed"}        - the lobby session ended
// Text frames from clients must be valid JSON objects/arrays; the relay does
// not interpret their contents. Frames that arrive before the other seat
// connects are buffered (bounded) and flushed after peer-joined so the
// Hello/Welcome handshake cannot be lost.
import {WebSocket} from 'ws';

const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_PENDING_BYTES = 512 * 1024;
const RATE_MESSAGES = 900;
const RATE_BYTES = 6 * 1024 * 1024;
const EMPTY_END_MS = 60_000;
// Application-level heartbeat: browser WebSockets answer ping frames at the
// protocol level (JS cannot see them), so an unresponsive peer is detected even
// when the game is idle in a menu and no frames flow.
const HEARTBEAT_MS = 10_000;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanName = (value, fallback) => {
  const name = typeof value === 'string' ? Array.from(value.trim()).slice(0, 24).join('') : '';
  return name || fallback;
};

export function createPvz2Match({levelId = 0, playerNames = [], onEnd} = {}) {
  const names = [cleanName(playerNames[0], 'Host'), cleanName(playerNames[1], 'Guest')];
  const peers = [null, null];
  const pending = [[], []]; // {data, binary} frames not sent yet because other seat was absent
  const pendingBytes = [0, 0];
  let ended = false;
  let paired = false;
  let emptyTimer = null;
  let heartbeatTimer = null;
  const alive = [true, true];
  const everAttached = [false, false];

  function clearHeartbeatIfIdle() {
    if (heartbeatTimer && !peers[0] && !peers[1]) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }
  function ensureHeartbeat() {
    if (heartbeatTimer || ended) return;
    heartbeatTimer = setInterval(() => {
      if (ended) return;
      for (let seat = 0; seat < 2; seat++) {
        const ws = peers[seat];
        if (!ws || ws.readyState !== WebSocket.OPEN) continue;
        if (!alive[seat]) {
          // No pong since the last ping: drop the dead socket; the close handler
          // notifies the other seat with peer-left and keeps its lobby seat.
          try { ws.terminate(); } catch {}
          continue;
        }
        alive[seat] = false;
        try { ws.ping(); } catch {}
      }
      clearHeartbeatIfIdle();
    }, HEARTBEAT_MS);
    heartbeatTimer.unref?.();
  }

  function sendText(ws, message) {
    if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount < 512 * 1024) {
      try { ws.send(JSON.stringify(message)); } catch {}
    }
  }
  function sendFrame(ws, frame) {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    const limit = frame.binary ? 2 * 1024 * 1024 : 512 * 1024;
    if (ws.bufferedAmount >= limit) return false;
    try {
      if (frame.binary) ws.send(frame.data, {binary: true});
      else ws.send(String(frame.data), {binary: false});
      return true;
    } catch {
      return false;
    }
  }
  function flushPending(seat) {
    const other = peers[1 - seat];
    if (!other) return;
    for (const frame of pending[seat]) sendFrame(other, frame);
    pending[seat] = [];
    pendingBytes[seat] = 0;
  }
  function tryPair() {
    if (paired || ended) return;
    if (!peers[0] || !peers[1]) return;
    if (peers[0].readyState !== WebSocket.OPEN || peers[1].readyState !== WebSocket.OPEN) return;
    paired = true;
    // Control frames first, then any frames queued before pairing.
    sendText(peers[0], {type: 'peer-joined', seat: 1});
    sendText(peers[1], {type: 'peer-joined', seat: 0});
    flushPending(0);
    flushPending(1);
  }
  function cancelEmptyTimer() {
    if (emptyTimer) { clearTimeout(emptyTimer); emptyTimer = null; }
  }
  function scheduleEmptyTimer() {
    if (peers.some(peer => peer?.readyState === WebSocket.OPEN)) return cancelEmptyTimer();
    if (emptyTimer) return;
    emptyTimer = setTimeout(() => {
      emptyTimer = null;
      if (!peers.some(peer => peer?.readyState === WebSocket.OPEN)) end('PLAYERS_LEFT');
    }, EMPTY_END_MS);
    emptyTimer.unref?.();
  }
  function end(reason, notify = true) {
    if (ended) return;
    ended = true;
    cancelEmptyTimer();
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    for (const peer of peers) {
      if (!peer) continue;
      if (notify) sendText(peer, {type: 'session-closed', reason});
      try { peer.close(1000, 'Match ended'); } catch {}
    }
    peers[0] = peers[1] = null;
    pending[0] = []; pending[1] = [];
    pendingBytes[0] = pendingBytes[1] = 0;
    try { onEnd?.(reason); } catch {}
  }
  function attach(ws, seat) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= 2)
      return ws.close(1008, 'Seat unavailable');
    if (ended) return ws.close(1000, 'Match ended');
    const reattaching = everAttached[seat];
    // One live socket per seat. A reconnecting browser replaces its old socket.
    const previous = peers[seat];
    if (previous && previous !== ws) {
      peers[seat] = null;
      paired = false;
      try { previous.close(4000, 'Seat superseded'); } catch {}
      const other = peers[1 - seat];
      if (other) sendText(other, {type: 'peer-left', seat});
    }
    peers[seat] = ws;
    paired = false;
    pending[seat] = [];
    pendingBytes[seat] = 0;
    // A seat that already took part in this match is reconnecting: drop the
    // frames the other seat queued while this seat was away (old-session
    // ticks/events). The new connection starts with a fresh handshake;
    // replaying stale frames before it makes the game client treat the stream
    // as invalid.
    if (reattaching) {
      pending[1 - seat] = [];
      pendingBytes[1 - seat] = 0;
    }
    everAttached[seat] = true;
    alive[seat] = true;
    cancelEmptyTimer();
    ensureHeartbeat();
    let windowAt = Date.now(), messages = 0, bytes = 0;
    ws.on('message', (data, isBinary) => {
      if (ended || peers[seat] !== ws) return;
      const now = Date.now();
      if (now - windowAt >= 1000) { windowAt = now; messages = 0; bytes = 0; }
      if (++messages > RATE_MESSAGES) return ws.close(1008, 'Rate limited');
      const size = typeof data === 'string' ? Buffer.byteLength(data) : (data?.length ?? 0);
      if (!size || size > MAX_MESSAGE_BYTES) return ws.close(1008, 'Invalid message');
      if (!isBinary) {
        // Text frames carry JSON game events; reject garbage early so a broken
        // client cannot poison the other seat. The relay never reads the fields.
        let parsed;
        try { parsed = JSON.parse(typeof data === 'string' ? data : data.toString('utf8')); }
        catch { return ws.close(1008, 'Invalid message'); }
        if (parsed === null || typeof parsed !== 'object')
          return ws.close(1008, 'Invalid message');
      }
      bytes += size;
      if (bytes > RATE_BYTES) return ws.close(1008, 'Rate limited');
      const frame = isBinary ? {data, binary: true} : {data: typeof data === 'string' ? data : data.toString('utf8'), binary: false};
      const other = peers[1 - seat];
      if (paired && other && other.readyState === WebSocket.OPEN) {
        if (!sendFrame(other, frame)) ws.close(1013, 'Peer backlog');
        return;
      }
      if (pendingBytes[seat] + size > MAX_PENDING_BYTES) return ws.close(1013, 'Peer backlog');
      pending[seat].push(frame);
      pendingBytes[seat] += size;
      tryPair();
    });
    ws.on('close', () => {
      if (peers[seat] !== ws) return;
      peers[seat] = null;
      paired = false;
      pending[seat] = [];
      pendingBytes[seat] = 0;
      const other = peers[1 - seat];
      if (other) sendText(other, {type: 'peer-left', seat});
      scheduleEmptyTimer();
      clearHeartbeatIfIdle();
    });
    ws.on('error', () => { try { ws.terminate(); } catch {} });
    ws.on('pong', () => { if (peers[seat] === ws) alive[seat] = true; });
    tryPair();
  }
  function inspect() {
    return {
      phase: ended ? 'ended' : 'active', levelId, names,
      connected: peers.map(peer => peer?.readyState === WebSocket.OPEN),
      paired,
    };
  }
  return {
    canAttach: seat => !ended && Number.isInteger(seat) && seat >= 0 && seat < 2,
    attach,
    async close() { end('SESSION_ENDED', false); },
    inspect,
  };
}

export {plain}; // retained for tests that imported the previous helper
