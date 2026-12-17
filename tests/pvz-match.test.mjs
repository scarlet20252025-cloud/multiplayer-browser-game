import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {WebSocket} from 'ws';
import {createPvzMatch} from '../server/pvz-match.mjs';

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
  texts() { return this.sent.filter(item => !item.binary).map(item => JSON.parse(item.data)); }
  blobs() { return this.sent.filter(item => item.binary).map(item => item.data.toString()); }
}

test('pvz relay pairs both seats and forwards binary frames', () => {
  const match = createPvzMatch({levelId: 0, playerNames: ['向日葵队长', '豌豆射手']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  assert.equal(match.inspect().paired, true);
  assert.deepEqual(host.texts().map(item => item.type), ['peer-joined']);
  assert.deepEqual(guest.texts().map(item => item.type), ['peer-joined']);
  guest.binary('hello');
  assert.deepEqual(host.blobs(), ['hello']);
  host.binary('welcome');
  assert.deepEqual(guest.blobs(), ['welcome']);
});

test('pvz relay does not replay stale host frames to a reconnecting guest', () => {
  const match = createPvzMatch({levelId: 0, playerNames: ['Host', 'Guest']});
  const host = new Peer();
  const guest = new Peer();
  match.attach(host, 0);
  match.attach(guest, 1);
  guest.binary('hello');
  host.binary('welcome');
  guest.close();
  assert.equal(match.inspect().paired, false);
  // Frames the host sent while the guest was away are buffered for the seat...
  host.binary('stale-tick-1');
  host.binary('stale-tick-2');
  const reconnected = new Peer();
  match.attach(reconnected, 1);
  // ...but a reconnecting seat must only see peer-joined, then fresh frames.
  assert.deepEqual(reconnected.texts().map(item => item.type), ['peer-joined']);
  assert.deepEqual(reconnected.blobs(), []);
  reconnected.binary('hello-again');
  assert.deepEqual(host.blobs(), ['hello', 'hello-again']);
  host.binary('fresh-welcome');
  assert.deepEqual(reconnected.blobs(), ['fresh-welcome']);
  assert.equal(match.inspect().paired, true);
});

test('pvz relay keeps a guest Hello buffered when the guest connects before the host', () => {
  const match = createPvzMatch({levelId: 0, playerNames: ['Host', 'Guest']});
  const guest = new Peer();
  match.attach(guest, 1);
  guest.binary('hello');
  assert.deepEqual(guest.blobs(), []);
  const host = new Peer();
  match.attach(host, 0);
  assert.deepEqual(host.blobs(), ['hello']);
  assert.deepEqual(guest.texts().map(item => item.type), ['peer-joined']);
});

test('pvz relay heartbeat drops a silent peer and notifies the other seat', (t) => {
  t.mock.timers.enable({apis: ['setInterval']});
  const match = createPvzMatch({levelId: 0, playerNames: ['Host', 'Guest']});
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
