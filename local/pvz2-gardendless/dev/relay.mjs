#!/usr/bin/env node
// Minimal two-seat WebSocket relay for the PvZ2 Gardendless co-op prototype.
// Usage: node local/pvz2-gardendless/dev/relay.mjs [port] [--host 127.0.0.1] [--verbose]
//
// Pairing: clients connect with ?room=<room>&seat=0|1 (or tokens "0"/"1").
// Same seat reconnecting replaces the old socket (optionally with ?replace=1 off).
// All text/binary frames from one seat are forwarded verbatim to the other seat.
// Control frames injected by the relay (no `t` field, so they never collide with
// coop.js data frames):
//   { type: 'peer-joined', seat, peerSeat, paired }
//   { type: 'peer-left',   seat, peerSeat }
//   { type: 'session-closed', reason }
//   { type: 'room-save', data, rev }        (round 4: per-room save blob, host-authoritative)
//   { type: 'save-error', error }           (host-only | save-invalid | save-too-large)
// Round-4 room save: host sends {t:'save', data, rev}; the relay keeps the normalized blob
// per room (memory), assigns rev = old+1, broadcasts {type:'room-save', data, rev} to both
// seats and re-sends it to any newly attached seat. Guest {t:'save'} is rejected host-only.
import { WebSocketServer } from 'ws';
const MAX_SAVE_BYTES = 200 * 1024;

const args = process.argv.slice(2);
const port = Number(args.find(a => /^\d+$/.test(a)) || process.env.PORT || 8790);
const hostIdx = args.indexOf('--host');
const host = hostIdx >= 0 ? args[hostIdx + 1] : '127.0.0.1';
const verbose = args.includes('--verbose');

/** @type {Map<string, {seats: Record<string, import('ws').WebSocket|null>}>} */
const rooms = new Map();

function log(...a) { if (verbose) console.log(new Date().toISOString().slice(11, 23), ...a); }

function roomOf(key) {
  let r = rooms.get(key);
  if (!r) { r = { seats: { '0': null, '1': null }, save: null }; rooms.set(key, r); }
  return r;
}

function tryHandleSave(room, roomKey, ws, seat, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return false; }
  if (!m || typeof m !== 'object' || m.t !== 'save') return false;
  if (seat !== '0') { send(ws, { type: 'save-error', error: 'host-only' }); return true; }
  const data = m.data;
  const isObj = data && typeof data === 'object' && !Array.isArray(data);
  if (typeof data !== 'string' && !isObj) { send(ws, { type: 'save-error', error: 'save-invalid' }); return true; }
  let normalized;
  try { normalized = typeof data === 'string' ? data : JSON.parse(JSON.stringify(data)); }
  catch { send(ws, { type: 'save-error', error: 'save-invalid' }); return true; }
  const bytes = Buffer.byteLength(typeof normalized === 'string' ? normalized : JSON.stringify(normalized), 'utf8');
  if (bytes > MAX_SAVE_BYTES) { send(ws, { type: 'save-error', error: 'save-too-large' }); return true; }
  const prev = room.save ? room.save.rev : 0;
  const rev = prev + 1;
  room.save = { data: normalized, rev };
  const frame = { type: 'room-save', data: normalized, rev };
  for (const s of ['0', '1']) send(room.seats[s], frame);
  log('room-save', roomKey, 'rev', rev, 'bytes', bytes);
  return true;
}

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
  }
}

function otherSeat(seat) { return seat === '0' ? '1' : '0'; }

const wss = new WebSocketServer({ host, port });
wss.on('connection', (ws, req) => {
  let u;
  try { u = new URL(req.url, 'http://relay'); } catch { ws.close(4400, 'bad url'); return; }
  const roomKey = u.searchParams.get('room') || u.searchParams.get('r') || 'default';
  let seat = u.searchParams.get('seat') || u.searchParams.get('s');
  if (seat !== '0' && seat !== '1') {
    // Derive seat from a token that ends with/contains 0/1, else take the free seat.
    const tok = u.searchParams.get('token') || '';
    if (/^0$/.test(tok)) seat = '0';
    else if (/^1$/.test(tok)) seat = '1';
    else {
      const room = roomOf(roomKey);
      seat = room.seats['0'] ? '1' : '0';
    }
  }
  const room = roomOf(roomKey);
  const peerSeat = otherSeat(seat);
  const prev = room.seats[seat];
  if (prev && prev !== ws) {
    // Same seat reconnected: tell the stale socket the session is closed, then drop it.
    send(prev, { type: 'session-closed', reason: 'replaced', seat });
    try { prev.close(4001, 'replaced by new connection'); } catch { /* ignore */ }
  }
  room.seats[seat] = ws;
  ws.meta = { roomKey, seat, peerSeat };
  log('join', roomKey, 'seat', seat, 'peer?', !!room.seats[peerSeat]);

  const peer = room.seats[peerSeat];
  send(ws, { type: 'peer-joined', seat, peerSeat, paired: !!peer });
  if (peer) send(peer, { type: 'peer-joined', seat, peerSeat: seat, paired: true });
  // Any seat attaching to a room that already has a save gets the current blob immediately.
  if (room.save) send(ws, { type: 'room-save', data: room.save.data, rev: room.save.rev });

  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      try { if (tryHandleSave(room, roomKey, ws, seat, Buffer.isBuffer(data) ? data.toString('utf8') : String(data))) return; } catch (e) { log('save handle error', e.message); }
    }
    const p = room.seats[peerSeat];
    if (p && p.readyState === p.OPEN) {
      try { p.send(data, { binary: isBinary }); } catch (e) { log('forward error', e.message); }
    } else {
      log('drop frame (no peer)', roomKey, seat);
    }
  });

  ws.on('close', () => {
    if (room.seats[seat] === ws) {
      room.seats[seat] = null;
      const p = room.seats[peerSeat];
      if (p) send(p, { type: 'peer-left', seat, peerSeat });
      if (!room.seats['0'] && !room.seats['1']) rooms.delete(roomKey);
      log('leave', roomKey, 'seat', seat);
    }
  });
  ws.on('error', e => log('ws error', e.message));
});

wss.on('listening', () => {
  console.log(`coop relay listening on ws://${host}:${port}/`);
});

function shutdown() {
  for (const room of rooms.values()) {
    for (const ws of Object.values(room.seats)) {
      if (ws) { send(ws, { type: 'session-closed', reason: 'server-shutdown' }); try { ws.close(1001, 'shutdown'); } catch { /* ignore */ } }
    }
  }
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
