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
//   {"type":"room-save","data":D,"rev":R} - host-authoritative room save
//   {"type":"save-error","error":E}  - save rejected (host-only/save-invalid/
//                                      save-too-large/persist-failed)
// Text frames from clients must be valid JSON objects/arrays; the relay does
// not interpret their contents, except for the host save frame below.
//
// Room save channel (host authoritative, per room + game, persisted by the
// lobby through the injected callbacks):
//   host (seat 0) -> relay: {t:'save', data:<object|string>, rev:<number>}
//     * never forwarded to the guest as-is; only validated + persisted
//     * data must be a JSON-serializable object or a string, <= 200 KB
//       serialized; anything else gets {type:'save-error'} and is ignored
//     * onSave(data) is awaited; it may return {rev} (or a number) to set the
//       new revision, otherwise the relay increments (current rev + 1)
//     * after success the relay broadcasts {type:'room-save', data, rev} to
//       BOTH seats (host ack + guest apply)
//   guest -> relay: {t:'save', ...} is rejected with {type:'save-error',
//     error:'host-only'} and never persisted or broadcast
//   attach: each seat immediately receives the current save if one exists
//     (loadSave() on first use; latest in-memory save afterwards). The lobby
//     wires loadSave -> registry.getRoomBlob(room.key, gameId) and
//     onSave -> registry.setRoomBlob(room.key, gameId, data) -> {rev}.
// Other text/binary frames are relayed unchanged. Frames that arrive before
// the other seat connects are buffered (bounded) and flushed after
// peer-joined so the Hello/Welcome handshake cannot be lost.
import {WebSocket} from 'ws';

const MAX_MESSAGE_BYTES = 256 * 1024;
export const PVZ2_MAX_SAVE_BYTES = 200 * 1024;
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

/** Validate + normalize a save payload. Returns {ok:true,value} or {ok:false,error}. */
function validateSaveData(data) {
  if (typeof data === 'string') {
    if (Buffer.byteLength(data, 'utf8') > PVZ2_MAX_SAVE_BYTES)
      return {ok: false, error: 'save-too-large'};
    return {ok: true, value: data};
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data))
    return {ok: false, error: 'save-invalid'};
  let text;
  try { text = JSON.stringify(data); } catch { return {ok: false, error: 'save-invalid'}; }
  if (typeof text !== 'string') return {ok: false, error: 'save-invalid'};
  if (Buffer.byteLength(text, 'utf8') > PVZ2_MAX_SAVE_BYTES)
    return {ok: false, error: 'save-too-large'};
  let value;
  try { value = JSON.parse(text); } catch { return {ok: false, error: 'save-invalid'}; }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return {ok: false, error: 'save-invalid'};
  return {ok: true, value};
}

export function createPvz2Match({levelId = 0, playerNames = [], onEnd, loadSave, onSave} = {}) {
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
  // Latest room save (loaded from the lobby/registry or saved by the host).
  let currentSave = null; // {data, rev}
  let loadPromise = null;
  let saveChain = Promise.resolve();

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
    // Control frames (peer-joined/peer-left/room-save/save-error) are tiny and must not be
    // silently dropped under backpressure: dropping peer-joined left a client permanently
    // unpaired while the other seat saw it online. ws.send queues on the socket itself.
    if (ws?.readyState === WebSocket.OPEN) {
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

  // ---- room save channel --------------------------------------------------
  function ensureLoaded() {
    if (currentSave) return Promise.resolve(currentSave);
    if (typeof loadSave !== 'function') return Promise.resolve(null);
    if (!loadPromise) {
      loadPromise = Promise.resolve().then(() => loadSave()).then(saved => {
        if (saved && typeof saved === 'object' && 'data' in saved && saved.data !== undefined && saved.data !== null) {
          const rev = Number.isFinite(Number(saved.rev)) ? Number(saved.rev) : 0;
          if (!currentSave || rev > currentSave.rev) currentSave = {data: saved.data, rev};
        }
        return currentSave;
      }).catch(() => currentSave).finally(() => { loadPromise = null; });
    }
    return loadPromise;
  }
  function deliverSave(ws) {
    void ensureLoaded().then(saved => {
      if (!saved || ended) return;
      if (peers[0] === ws || peers[1] === ws)
        sendText(ws, {type: 'room-save', data: saved.data, rev: saved.rev});
    });
  }
  function broadcastSave(save) {
    for (const peer of peers)
      sendText(peer, {type: 'room-save', data: save.data, rev: save.rev});
  }
  function queueSave(ws, message) {
    if (ended) return;
    const checked = validateSaveData(message.data);
    if (!checked.ok) {
      sendText(ws, {type: 'save-error', error: checked.error});
      return;
    }
    saveChain = saveChain.then(async () => {
      if (ended) return;
      let rev = null;
      if (typeof onSave === 'function') {
        let result;
        try { result = await onSave(checked.value); }
        catch {
          // Only the host that sent the save gets the failure notice; nothing
          // is broadcast and the previous save stays current.
          sendText(ws, {type: 'save-error', error: 'persist-failed'});
          return;
        }
        if (typeof result === 'number' && Number.isFinite(result)) rev = result;
        else if (result && typeof result === 'object' && Number.isFinite(Number(result.rev))) rev = Number(result.rev);
      }
      if (!Number.isFinite(rev) || rev < 1) rev = (currentSave?.rev ?? 0) + 1;
      if (currentSave && Number.isFinite(currentSave.rev) && rev <= currentSave.rev)
        rev = currentSave.rev + 1;
      const saved = {data: checked.value, rev};
      currentSave = saved;
      broadcastSave(saved);
    }).catch(() => {});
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
      let parsed = null;
      if (!isBinary) {
        // Text frames carry JSON game events or the host save frame; reject
        // garbage early so a broken client cannot poison the other seat.
        try { parsed = JSON.parse(typeof data === 'string' ? data : data.toString('utf8')); }
        catch { return ws.close(1008, 'Invalid message'); }
        if (parsed === null || typeof parsed !== 'object')
          return ws.close(1008, 'Invalid message');
      }
      bytes += size;
      if (bytes > RATE_BYTES) return ws.close(1008, 'Rate limited');
      // Host-authoritative room save: handled here, never relayed as-is.
      if (!isBinary && parsed.t === 'save') {
        if (seat !== 0) { sendText(ws, {type: 'save-error', error: 'host-only'}); return; }
        queueSave(ws, parsed);
        return;
      }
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
    deliverSave(ws);
  }
  function inspect() {
    return {
      phase: ended ? 'ended' : 'active', levelId, names,
      connected: peers.map(peer => peer?.readyState === WebSocket.OPEN),
      paired,
      saveRev: currentSave?.rev ?? null,
      hasSave: Boolean(currentSave),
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
