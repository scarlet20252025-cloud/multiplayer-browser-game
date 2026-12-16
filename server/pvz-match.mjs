// PvZ co-op match: a two-seat relay with host/guest presence.
//
// Seat 0 (host) owns the simulation in its browser and sends full snapshots and
// cursor/hover updates. Seat 1 (guest) sends select/ready/plant/shovel/sun and
// its own cursor/hover. The server validates transport-level facts only
// (JSON shape, size, rate), forwards messages between the two seats, and keeps
// the session alive through short disconnects.
import {WebSocket} from 'ws';
import {PVZ_PROTOCOL} from '../adapters/pvz-coop/protocol.mjs';

const MAX_MESSAGE_BYTES = 96 * 1024;
const RATE_LIMITS = Object.freeze([120, 60]); // host, guest messages per second
const EMPTY_END_MS = 60_000;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanName = (value, fallback) => {
  const name = typeof value === 'string' ? Array.from(value.trim()).slice(0, 24).join('') : '';
  return name || fallback;
};

export function createPvzMatch({levelId = 0, playerNames = [], onEnd} = {}) {
  const names = [cleanName(playerNames[0], '房主'), cleanName(playerNames[1], '队友')];
  const peers = [null, null];
  let ended = false;
  let emptyTimer = null;

  function send(ws, message) {
    if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount < 512 * 1024) {
      try { ws.send(JSON.stringify(message)); } catch {}
    }
  }
  function presence() {
    return {
      type: 'presence', protocol: PVZ_PROTOCOL,
      host: peers[0]?.ws?.readyState === WebSocket.OPEN,
      guest: peers[1]?.ws?.readyState === WebSocket.OPEN,
      hostName: names[0], guestName: names[1], levelId,
    };
  }
  function broadcastPresence() {
    for (const peer of peers) send(peer?.ws, presence());
  }
  function cancelEmptyTimer() {
    if (emptyTimer) { clearTimeout(emptyTimer); emptyTimer = null; }
  }
  function scheduleEmptyTimer() {
    if (peers.some(peer => peer?.ws?.readyState === WebSocket.OPEN)) return cancelEmptyTimer();
    if (emptyTimer) return;
    emptyTimer = setTimeout(() => {
      emptyTimer = null;
      if (!peers.some(peer => peer?.ws?.readyState === WebSocket.OPEN)) end('PLAYERS_LEFT');
    }, EMPTY_END_MS);
    emptyTimer.unref?.();
  }
  function end(reason, notify = true) {
    if (ended) return;
    ended = true;
    cancelEmptyTimer();
    if (notify) for (const peer of peers) send(peer?.ws, {type: 'ended', reason});
    for (const peer of peers) { try { peer?.ws?.close(1000, 'Match ended'); } catch {} }
    try { onEnd?.(reason); } catch {}
  }
  function receive(peer, raw, binary) {
    if (ended || peers[peer.seat] !== peer) return;
    if (binary || Buffer.byteLength(raw) > MAX_MESSAGE_BYTES) return peer.ws.close(1008, 'Invalid message');
    const now = Date.now();
    if (now - peer.windowAt >= 1000) { peer.windowAt = now; peer.count = 0; }
    if (++peer.count > RATE_LIMITS[peer.seat]) return peer.ws.close(1008, 'Rate limited');
    let message;
    try { message = JSON.parse(String(raw)); } catch { return peer.ws.close(1008, 'Invalid message'); }
    if (!plain(message) || typeof message.type !== 'string' || message.type.length > 40) return peer.ws.close(1008, 'Invalid message');
    if (message.type === 'ping') {
      send(peer.ws, {type: 'pong', id: message.id, serverNow: Date.now(), seat: peer.seat});
      return;
    }
    if (message.type === 'leave') return end('PLAYERS_LEFT');
    // Names are server-side facts from the room; never let one peer rename another.
    if (message.type === 'hello') return;
    const target = peers[peer.seat === 0 ? 1 : 0];
    if (target?.ws?.readyState === WebSocket.OPEN && target.ws.bufferedAmount < 512 * 1024) {
      try { target.ws.send(String(raw)); } catch {}
    }
  }
  return {
    canAttach: seat => !ended && Number.isInteger(seat) && seat >= 0 && seat < 2,
    attach(ws, seat) {
      if (!this.canAttach(seat)) return ws.close(1008, 'Seat unavailable');
      const previous = peers[seat];
      const peer = {seat, ws, windowAt: Date.now(), count: 0};
      peers[seat] = peer;
      if (previous && previous.ws !== ws) { try { previous.ws.close(4000, 'Seat superseded'); } catch {} }
      cancelEmptyTimer();
      ws.on('message', (raw, binary) => receive(peer, raw, binary));
      ws.on('close', () => {
        if (peers[seat] !== peer) return;
        peers[seat] = null;
        broadcastPresence();
        scheduleEmptyTimer();
      });
      ws.on('error', () => { try { ws.terminate(); } catch {} });
      send(ws, {type: 'welcome', protocol: PVZ_PROTOCOL, seat, levelId, hostName: names[0], guestName: names[1]});
      broadcastPresence();
    },
    async close() { end('SESSION_ENDED', false); },
    inspect: () => ({
      phase: ended ? 'ended' : 'active', levelId, names,
      connected: peers.map(peer => Boolean(peer?.ws?.readyState === WebSocket.OPEN)),
    }),
  };
}
