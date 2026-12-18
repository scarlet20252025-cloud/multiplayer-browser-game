import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {WebSocket} from 'ws';
import {createPvz2Match, PVZ2_MAX_SAVE_BYTES} from '../server/pvz2-match.mjs';

class Peer extends EventEmitter {
  constructor() {
    super();
    this.readyState = WebSocket.OPEN;
    this.bufferedAmount = 0;
    this.sent = [];
    this.closeCode = null;
  }
  send(data, options) {
    this.sent.push({data, binary: Boolean(options?.binary)});
  }
  close(code) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.closeCode = code;
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
  terminate() { this.close(); }
  ping() { this.emit('pong'); }
  binary(text) { this.emit('message', Buffer.from(text), true); }
  text(value) { this.emit('message', Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), false); }
  texts() { return this.sent.filter(item => !item.binary).map(item => JSON.parse(String(item.data))); }
  blobs() { return this.sent.filter(item => item.binary).map(item => item.data.toString()); }
}

test('pvz2 relay pairs both seats and forwards JSON text frames', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['向日葵队长', '豌豆射手']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  assert.equal(match.inspect().paired, true);
  assert.deepEqual(host.texts().map(item => item.type), ['peer-joined']);
  assert.deepEqual(guest.texts().map(item => item.type), ['peer-joined']);
  assert.equal(host.texts()[0].seat, 1);
  assert.equal(guest.texts()[0].seat, 0);
  guest.text({type: 'hello', protocol: 1, seat: 1});
  host.text({type: 'welcome', protocol: 1});
  const hostFrames = host.texts();
  const guestFrames = guest.texts();
  assert.deepEqual(hostFrames.slice(1), [{type: 'hello', protocol: 1, seat: 1}]);
  assert.deepEqual(guestFrames.slice(1), [{type: 'welcome', protocol: 1}]);
});

test('pvz2 relay forwards binary frames as well', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.binary('hello-bin');
  host.binary('welcome-bin');
  assert.deepEqual(host.blobs(), ['hello-bin']);
  assert.deepEqual(guest.blobs(), ['welcome-bin']);
});

test('pvz2 relay rejects malformed text frames with 1008', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.text('not json');
  assert.equal(guest.closeCode, 1008);
  const match2 = createPvz2Match({levelId: 0});
  const a = new Peer();
  const b = new Peer();
  match2.attach(a, 0);
  match2.attach(b, 1);
  b.text('"scalar"');
  assert.equal(b.closeCode, 1008);
  assert.equal(b.sent.length, 1, 'invalid frame is not forwarded');
});

test('pvz2 relay does not replay stale host frames to a reconnecting guest', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.text({type: 'hello'});
  host.text({type: 'welcome'});
  guest.close();
  assert.equal(match.inspect().paired, false);
  // Frames the host sent while the guest was away are buffered for the seat...
  host.text({type: 'stale-tick', n: 1});
  host.text({type: 'stale-tick', n: 2});
  const reconnected = new Peer();
  match.attach(reconnected, 1);
  // ...but a reconnecting seat must only see peer-joined, then fresh frames.
  assert.deepEqual(reconnected.texts().map(item => item.type), ['peer-joined']);
  assert.deepEqual(reconnected.texts().slice(1), []);
  reconnected.text({type: 'hello', again: true});
  assert.deepEqual(host.texts().slice(-1), [{type: 'hello', again: true}]);
  host.text({type: 'fresh-welcome'});
  assert.deepEqual(reconnected.texts().slice(1), [{type: 'fresh-welcome'}]);
  assert.equal(match.inspect().paired, true);
});

test('pvz2 relay keeps a guest Hello buffered when the guest connects before the host', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const guest = new Peer();
  match.attach(guest, 1);
  guest.text({type: 'hello'});
  assert.deepEqual(guest.texts(), []);
  const host = new Peer();
  match.attach(host, 0);
  assert.deepEqual(host.texts().slice(1), [{type: 'hello'}]);
  assert.deepEqual(guest.texts().map(item => item.type), ['peer-joined']);
});

test('pvz2 relay replaces an old socket for the same seat and notifies the other seat', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const oldGuest = new Peer();
  match.attach(host, 0);
  match.attach(oldGuest, 1);
  const newGuest = new Peer();
  match.attach(newGuest, 1);
  assert.equal(oldGuest.closeCode, 4000);
  assert.ok(host.texts().some(item => item.type === 'peer-left' && item.seat === 1));
  assert.ok(newGuest.texts().some(item => item.type === 'peer-joined' && item.seat === 0));
  newGuest.text({type: 'hello2'});
  assert.deepEqual(host.texts().slice(-1), [{type: 'hello2'}]);
});

test('pvz2 relay peer-left and session-closed control frames', async () => {
  const endings = [];
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'], onEnd: reason => endings.push(reason)});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.close();
  assert.ok(host.texts().some(item => item.type === 'peer-left' && item.seat === 1));
  await match.close();
  assert.deepEqual(endings, ['SESSION_ENDED']);
  assert.equal(host.closeCode, 1000);
  assert.equal(match.inspect().phase, 'ended');
  assert.equal(match.canAttach(0), false);
});

test('pvz2 relay rejects oversized frames', () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.text({type: 'blob', data: 'x'.repeat(300 * 1024)});
  assert.equal(guest.closeCode, 1008);
  assert.equal(host.texts().filter(item => item.type === 'blob').length, 0);
});

test('pvz2 relay heartbeat drops a silent peer and notifies the other seat', (t) => {
  t.mock.timers.enable({apis: ['setInterval']});
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  let terminated = false;
  guest.ping = () => {}; // a silent peer never answers the ping
  guest.terminate = () => { terminated = true; guest.close(); };
  // First heartbeat pings both (they were alive); the guest never answers.
  t.mock.timers.tick(10_000);
  assert.equal(terminated, false);
  t.mock.timers.tick(10_000);
  assert.equal(terminated, true);
  assert.ok(host.texts().some(item => item.type === 'peer-left'));
  t.after(() => match.close());
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, timeout = 1500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (predicate()) return;
    await sleep(5);
  }
  throw Error('waitFor timed out');
}
const ofType = (peer, type) => peer.texts().filter(item => item.type === type);

test('pvz2 relay persists host save, never relays the raw save frame, and broadcasts room-save to both seats', async () => {
  const saved = [];
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    onSave: async data => { saved.push(data); return {rev: saved.length}; }});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  host.text({t: 'save', data: {level: 'egypt1', plants: [{l: 2, c: 2}]}, rev: 0});
  await waitFor(() => ofType(host, 'room-save').length === 1);
  assert.deepEqual(saved, [{level: 'egypt1', plants: [{l: 2, c: 2}]}]);
  const ack = {type: 'room-save', data: {level: 'egypt1', plants: [{l: 2, c: 2}]}, rev: 1};
  assert.deepEqual(ofType(host, 'room-save'), [ack]);
  assert.deepEqual(ofType(guest, 'room-save'), [ack]);
  assert.equal(host.texts().some(item => item.t === 'save'), false, 'host gets no echo of the raw save frame');
  assert.equal(guest.texts().some(item => item.t === 'save'), false, 'guest must not receive the raw save frame');
  assert.equal(match.inspect().saveRev, 1);
  // A second save increments the revision (onSave returns 2 here).
  host.text({t: 'save', data: {level: 'egypt2'}, rev: 1});
  await waitFor(() => ofType(host, 'room-save').length === 2);
  assert.deepEqual(saved[1], {level: 'egypt2'});
  assert.equal(ofType(host, 'room-save')[1].rev, 2);
  assert.equal(ofType(guest, 'room-save')[1].rev, 2);
  assert.equal(ofType(guest, 'room-save')[1].data.level, 'egypt2');
  // Normal game frames still flow in both directions.
  guest.text({t: 'hello', seat: 1});
  await waitFor(() => host.texts().some(item => item.t === 'hello'));
});

test('pvz2 relay delivers the persisted save to each seat on attach via loadSave', async () => {
  let loads = 0;
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    loadSave: async () => { loads += 1; return {data: {level: 'pirate1', rev: 7}, rev: 7}; }});
  const host = new Peer();
  match.attach(host, 0);
  await waitFor(() => ofType(host, 'room-save').length === 1);
  assert.deepEqual(ofType(host, 'room-save'), [{type: 'room-save', data: {level: 'pirate1', rev: 7}, rev: 7}]);
  const guest = new Peer();
  match.attach(guest, 1);
  await waitFor(() => ofType(guest, 'room-save').length === 1);
  assert.deepEqual(ofType(guest, 'room-save'), [{type: 'room-save', data: {level: 'pirate1', rev: 7}, rev: 7}]);
  assert.ok(guest.texts().some(item => item.type === 'peer-joined'));
  assert.equal(loads, 1, 'loadSave is read once and then served from memory');

  // After a new save the memory copy is the source for newly attaching seats.
  const saves = [];
  const match2 = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    loadSave: () => ({data: {v: 'old'}, rev: 2}),
    onSave: async data => { saves.push(data); return {rev: 3}; }});
  const h2 = new Peer();
  match2.attach(h2, 0);
  await waitFor(() => ofType(h2, 'room-save').length === 1);
  h2.text({t: 'save', data: {v: 'new'}});
  await waitFor(() => ofType(h2, 'room-save').length === 2);
  const g2 = new Peer();
  match2.attach(g2, 1);
  await waitFor(() => ofType(g2, 'room-save').length === 1);
  assert.deepEqual(ofType(g2, 'room-save'), [{type: 'room-save', data: {v: 'new'}, rev: 3}]);
});

test('pvz2 relay rejects guest save frames without persisting or forwarding', async () => {
  const saved = [];
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    onSave: async data => { saved.push(data); return {rev: 1}; }});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.text({t: 'save', data: {cheat: true}, rev: 1});
  await waitFor(() => ofType(guest, 'save-error').length === 1);
  assert.deepEqual(ofType(guest, 'save-error'), [{type: 'save-error', error: 'host-only'}]);
  assert.deepEqual(saved, []);
  assert.deepEqual(ofType(host, 'save-error'), []);
  assert.deepEqual(ofType(host, 'room-save'), []);
  assert.equal(host.texts().some(item => item.t === 'save'), false);
  assert.equal(guest.texts().some(item => item.t === 'save'), false);
  assert.equal(ofType(guest, 'room-save').length, 0);
  assert.equal(match.inspect().saveRev, null);
});

test('pvz2 relay rejects invalid or oversized save data and keeps the previous save', async () => {
  const saved = [];
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    onSave: async data => { saved.push(data); return {rev: saved.length}; }});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  for (const data of [undefined, null, 42, [1, 2]]) {
    const before = ofType(host, 'save-error').length;
    host.text(data === undefined ? {t: 'save'} : {t: 'save', data});
    await waitFor(() => ofType(host, 'save-error').length === before + 1);
    assert.equal(ofType(host, 'save-error').at(-1).error, 'save-invalid');
  }
  assert.deepEqual(saved, []);
  assert.deepEqual(ofType(guest, 'room-save'), []);
  // Exactly the limit (string payload) is accepted; one byte more is rejected.
  const max = 'x'.repeat(PVZ2_MAX_SAVE_BYTES);
  host.text({t: 'save', data: max});
  await waitFor(() => ofType(host, 'room-save').length === 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0], max);
  assert.equal(ofType(host, 'room-save')[0].rev, 1);
  host.text({t: 'save', data: max + 'y'});
  await waitFor(() => ofType(host, 'save-error').length === 5);
  assert.equal(ofType(host, 'save-error').at(-1).error, 'save-too-large');
  assert.equal(saved.length, 1);
  assert.equal(ofType(host, 'room-save').length, 1);
  assert.equal(match.inspect().saveRev, 1);
  // An oversized object payload is rejected as well (serialized bytes > 200 KB).
  host.text({t: 'save', data: {payload: 'y'.repeat(PVZ2_MAX_SAVE_BYTES)}});
  await waitFor(() => ofType(host, 'save-error').length === 6);
  assert.equal(ofType(host, 'save-error').at(-1).error, 'save-too-large');
});

test('pvz2 relay reports persist-failed and does not broadcast when onSave throws', async () => {
  let calls = 0;
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest'],
    onSave: async () => { calls += 1; if (calls === 1) throw Error('disk full'); return {rev: 5}; }});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  host.text({t: 'save', data: {v: 1}});
  await waitFor(() => ofType(host, 'save-error').length === 1);
  assert.deepEqual(ofType(host, 'save-error'), [{type: 'save-error', error: 'persist-failed'}]);
  assert.deepEqual(ofType(guest, 'room-save'), []);
  assert.equal(match.inspect().saveRev, null);
  // Next save succeeds and rev comes from onSave.
  host.text({t: 'save', data: {v: 2}});
  await waitFor(() => ofType(host, 'room-save').length === 1);
  assert.deepEqual(ofType(host, 'room-save'), [{type: 'room-save', data: {v: 2}, rev: 5}]);
  assert.deepEqual(ofType(guest, 'room-save'), [{type: 'room-save', data: {v: 2}, rev: 5}]);
});

test('pvz2 relay increments rev itself when no onSave callback is wired and accepts string saves', async () => {
  const match = createPvz2Match({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  host.text({t: 'save', data: 'raw-save-string', rev: 0});
  await waitFor(() => ofType(host, 'room-save').length === 1);
  assert.deepEqual(ofType(host, 'room-save'), [{type: 'room-save', data: 'raw-save-string', rev: 1}]);
  host.text({t: 'save', data: {n: 2}, rev: 1});
  await waitFor(() => ofType(host, 'room-save').length === 2);
  assert.deepEqual(ofType(host, 'room-save')[1], {type: 'room-save', data: {n: 2}, rev: 2});
  assert.deepEqual(ofType(guest, 'room-save').map(item => item.rev), [1, 2]);
  // A host-provided stale rev never rewinds the server revision.
  host.text({t: 'save', data: {n: 3}, rev: 1});
  await waitFor(() => ofType(host, 'room-save').length === 3);
  assert.equal(ofType(host, 'room-save')[2].rev, 3);
});
