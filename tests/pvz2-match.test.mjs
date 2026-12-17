import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {WebSocket} from 'ws';
import {createPvz2Match} from '../server/pvz2-match.mjs';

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
